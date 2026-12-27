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

test('page with a token loads usage and ledger, then renders the active view', async () => {
  const usage = { tenant_id: 'acme', tier: 'sandbox', limits: { rps: 1, burst: 5, daily_units: 1000 }, totals: { calls: 1, cost_units: 1 }, by_operation: [], daily_quota: { limit: 1000, used: 1, remaining: 999, resets_at: 'x' }, recent: [] };
  const events = [{ tenant_seq: 1, tenant_id: 'acme', context_id: 'ctx-a', kind: 'context.snapshot', at: 't', payload: { id: 'ctx-a', product_vertical: 'work_queue' }, prev_hash: '0'.repeat(64), hash: 'h' }];
  const p = await boot({ token: 'tok', routes: {
    '/usage': { body: usage }, '/ledger': { body: { events } },
    '/ui/risk-frontier': { status: 404, body: { error: 'not found' } },
  } });
  assert.match(p.els.dpUsage.innerHTML, /SANDBOX/);
  assert.match(p.els.dpContext.innerHTML, /ctx-a/);
  assert.match(p.els.dpView.innerHTML, /No Kelly verdict recorded/);
  assert.deepEqual(p.calls.map((c) => c.url.split('?')[0]), ['/api/v1/decision/usage', '/api/v1/decision/ledger', '/api/v1/decision/ui/risk-frontier']);
  assert.ok(p.calls.every((c) => c.init.headers.Authorization === 'Bearer tok'));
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
