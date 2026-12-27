import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.js')], { cwd: ROOT, stdio: 'ignore' });
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');

test('both home pages stay inside the 14 KB gzip budget', () => {
  for (const p of ['dist/index.html', 'dist/de/index.html']) {
    assert.ok(zlib.gzipSync(read(p)).length <= 14 * 1024, p);
  }
});

test('home pages link to the Decision Plane page', () => {
  for (const p of ['dist/index.html', 'dist/de/index.html']) assert.match(read(p), /href="\/decision\/"/);
});

test('decision page is built with every slot filled and parseable scripts', () => {
  const html = read('dist/decision/index.html');
  assert.doesNotMatch(html, /\{\{[A-Z_]+\}\}/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 4);
  for (const s of scripts) new vm.Script(s);
  for (const id of ['dpUsage', 'dpView', 'dpToken', 'dpVertical', 'dpContext', 'dpKind', 'dpOrder', 'dpRefresh', 'dpForget', 'dpTokenForm']) assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('var(--accent)'), 'uses the console design tokens');
});

test('worker is copied verbatim into dist', () => {
  assert.equal(read('dist/_worker.js'), read('src/contact-worker.js'));
});

// ---- DOM wiring against a minimal fake document ----------------------------------

function el(extra) {
  const listeners = {};
  return { innerHTML: '', value: '', hidden: false, attrs: {}, listeners,
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
    getAttribute(k) { return this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; }, ...extra };
}

async function boot({ token, routes }) {
  const ids = ['dpUsage', 'dpView', 'dpToken', 'dpVertical', 'dpContext', 'dpKind', 'dpOrder', 'dpRefresh', 'dpForget', 'dpTokenForm', 'dpKindWrap', 'dpOrderWrap', 'dpContextWrap'];
  const els = Object.fromEntries(ids.map((i) => [i, el()]));
  els.dpOrder.value = 'desc';
  const tabs = ['risk', 'calibration', 'capacity', 'ledger'].map((v) => el({ attrs: { 'data-view': v, 'aria-selected': v === 'risk' ? 'true' : 'false' } }));
  const store = new Map(token ? [['decisionToken', token]] : []);
  const calls = [];
  const sandbox = {
    document: { getElementById: (i) => els[i], querySelectorAll: () => tabs },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    fetch: async (url, init) => {
      calls.push({ url, init });
      const r = routes[url.split('?')[0].replace('/api/v1/decision', '')] || { status: 404, body: '404 page not found\n' };
      return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status || 200, headers: r.headers || {} });
    },
    crypto: globalThis.crypto, console, Response, TextEncoder,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('src/decision-core.js'), sandbox);
  vm.runInContext(read('src/decision.js'), sandbox);
  await new Promise((r) => setTimeout(r, 50));
  return { els, tabs, calls, store };
}

test('page without a token asks for one and makes no requests', async () => {
  const p = await boot({ routes: {} });
  assert.match(p.els.dpView.innerHTML, /Tenant token required/);
  assert.equal(p.calls.length, 0);
});

const USAGE = { tenant_id: 'acme', tier: 'sandbox', limits: { rps: 1, burst: 5, daily_units: 1000 }, totals: { calls: 1, cost_units: 1 }, by_operation: [], daily_quota: { limit: 1000, used: 1, remaining: 999, resets_at: 'x' }, recent: [] };
const CONTEXTS = { contexts: [{ id: 'ctx-a', product_vertical: 'work_queue', bankroll_usd: 100, version: 1, has_model: true, has_verdict: true, latest_decision: 'EXECUTE', updated_at: 't' }] };
const FRONTIER = { points: [{ f: 0, expected_log_growth: 0, cvar: 0 }, { f: 0.5, expected_log_growth: 0.02, cvar: 0.1 }], raw_kelly: 0.3, adjusted_kelly: 0.1, d_max: 0.2, f_max: 0.5, decision: 'EXECUTE', approved_budget_usd: 55.5, approved_token_budget: 1000, binding_constraint: 'f_max' };
const REL = { method: 'isotonic', bins: [{ lo: 0, hi: 1, n: 5, mean_pred: 0.5, observed: 0.5 }], n: 5, model_digest: 'ab'.repeat(32), sigma_p2: 0.01, ood_active: false };
const HEAT = { cells: [{ agent_id: 'a1', task_class: 'code', snr: 3, bits_per_token: 2, telemetry: {}, capacity_bits_per_s: 9 }], latest_plan: { mode: 'DELEGATE', coord_guard: 'ACCEPT', c_req_bits_per_s: 1, net_capacity_bits_per_s: 2, allocations: [] } };
const paths = (p) => p.calls.map((c) => c.url.replace('/api/v1/decision', ''));
const click = async (p, i) => { for (const f of p.tabs[i].listeners.click) f(); await new Promise((r) => setTimeout(r, 50)); };

test('startup loads usage and contexts only, then the risk view from enriched feeds (no ledger)', async () => {
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { body: CONTEXTS }, '/ui/risk-frontier': { body: FRONTIER } } });
  assert.match(p.els.dpUsage.innerHTML, /SANDBOX/);
  assert.match(p.els.dpContext.innerHTML, /ctx-a/);
  assert.deepEqual(paths(p), ['/usage?recent=20', '/contexts', '/ui/risk-frontier?context_id=ctx-a']);
  assert.match(p.els.dpView.innerHTML, /55\.50/);
  assert.match(p.els.dpView.innerHTML, /verdict EXECUTE/);
  assert.ok(p.calls.length <= 5);
  assert.ok(p.calls.every((c) => c.init.headers.Authorization === 'Bearer tok'));
});

test('risk view reads the ledger only when the feed lacks gate details', async () => {
  const old = { ...FRONTIER }; delete old.approved_budget_usd; delete old.binding_constraint;
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { body: CONTEXTS }, '/ui/risk-frontier': { body: old }, '/ledger': { body: { events: [] } } } });
  assert.ok(paths(p).some((u) => u.startsWith('/ledger')));
});

test('missing frontier shows the empty state', async () => {
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { body: CONTEXTS }, '/ui/risk-frontier': { status: 404, body: { error: 'not found' } } } });
  assert.match(p.els.dpView.innerHTML, /No Kelly verdict recorded/);
});

test('calibration tab skips /models/{id}/latest when the feed has sigma_p2 and OOD fields', async () => {
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { body: CONTEXTS }, '/ui/risk-frontier': { body: FRONTIER }, '/ui/reliability-curve': { body: REL }, '/models/ctx-a/latest': { body: {} } } });
  await click(p, 1);
  assert.ok(paths(p).some((u) => u.startsWith('/ui/reliability-curve')));
  assert.ok(!paths(p).some((u) => u.includes('/models/')));
  assert.match(p.els.dpView.innerHTML, /0\.01000/);
});

test('calibration tab falls back to /models/{id}/latest for an older feed', async () => {
  const old = { ...REL }; delete old.sigma_p2; delete old.ood_active;
  const model = { digest: 'x', policy: { sigma_p2: 0.2, calibrator: {} }, metrics: { ood_active: true } };
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { body: CONTEXTS }, '/ui/risk-frontier': { body: FRONTIER }, '/ui/reliability-curve': { body: old }, '/models/ctx-a/latest': { body: model } } });
  await click(p, 1);
  assert.ok(paths(p).includes('/models/ctx-a/latest'));
  assert.match(p.els.dpView.innerHTML, /OOD INFLATION ACTIVE/);
});

test('capacity tab uses latest_plan and does not read the ledger', async () => {
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { body: CONTEXTS }, '/ui/risk-frontier': { body: FRONTIER }, '/ui/capacity-heatmap': { body: HEAT } } });
  await click(p, 2);
  assert.match(p.els.dpView.innerHTML, /guard: ACCEPT/);
  assert.ok(!paths(p).some((u) => u.startsWith('/ledger')));
});

test('ledger tab sends ?vertical= when a vertical is selected and says the view is filtered', async () => {
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { body: CONTEXTS }, '/ui/risk-frontier': { body: FRONTIER }, '/ledger': { body: { events: [] } } } });
  p.els.dpVertical.value = 'work_queue';
  for (const f of p.els.dpVertical.listeners.change) f();
  await new Promise((r) => setTimeout(r, 50));
  await click(p, 3);
  const urls = paths(p);
  assert.ok(urls.includes('/contexts?vertical=work_queue'), urls.join(' '));
  assert.ok(urls.some((u) => u.startsWith('/ledger?vertical=work_queue')), urls.join(' '));
});

test('an older backend without GET /contexts falls back to ledger-derived contexts', async () => {
  const events = [{ tenant_seq: 1, tenant_id: 'acme', context_id: 'ctx-z', kind: 'context.snapshot', at: 't', payload: { id: 'ctx-z', product_vertical: 'eval_pipeline' }, prev_hash: '0'.repeat(64), hash: 'h' }];
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { status: 405, body: 'Method Not Allowed\n' }, '/ledger': { body: { events } }, '/ui/risk-frontier': { body: FRONTIER } } });
  assert.match(p.els.dpContext.innerHTML, /ctx-z/);
  assert.match(p.els.dpView.innerHTML, /55\.50/);
});

test('contexts 429 shows Retry-After', async () => {
  const p = await boot({ token: 'tok', routes: { '/usage': { body: USAGE }, '/contexts': { status: 429, body: { error: 'rate limit exceeded', reason: 'rate' }, headers: { 'Retry-After': '4' } } } });
  assert.match(p.els.dpView.innerHTML, /Retry-After 4s/);
});

test('a 401 on usage stops further requests and shows the token prompt', async () => {
  const p = await boot({ token: 'bad', routes: { '/usage': { status: 401, body: 'unauthorized\n' } } });
  assert.match(p.els.dpUsage.innerHTML, /401/);
  assert.match(p.els.dpView.innerHTML, /401/);
  assert.equal(p.calls.length, 1);
});

test('a 429 on usage shows Retry-After and stops', async () => {
  const p = await boot({ token: 't', routes: { '/usage': { status: 429, body: { error: 'rate limit exceeded', reason: 'rate', retry_after_seconds: 2 }, headers: { 'Retry-After': '2' } } } });
  assert.match(p.els.dpUsage.innerHTML, /Retry-After 2s/);
  assert.equal(p.calls.length, 1);
});

test('forget clears the token from the tab', async () => {
  const p = await boot({ token: 'tok', routes: { '/usage': { status: 401, body: 'x' } } });
  for (const f of p.els.dpForget.listeners.click) f();
  assert.equal(p.store.has('decisionToken'), false);
});
