import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
const D = createRequire(import.meta.url)('../src/decision-core.js');

const subtle = globalThis.crypto.subtle;
const ZERO = '0'.repeat(64);

// ---- fixtures (synthetic, no real tenants or secrets) -----------------------

function chain(specs) {
  let prev = ZERO;
  return specs.map((s, i) => {
    const ev = { tenant_seq: i + 1, tenant_id: 'acme', context_id: s.ctx, kind: s.kind, at: '2026-01-01T00:00:0' + i + 'Z', payload: s.payload, prev_hash: prev };
    const raw = JSON.stringify(s.payload);
    ev.hash = createHash('sha256').update(`${prev}|${ev.tenant_seq}|acme|${s.ctx}|${s.kind}|${ev.at}|${raw}`).digest('hex');
    prev = ev.hash;
    return ev;
  });
}
const verdict = { decision: 'HEDGE', raw_kelly: 0.4, optimal_kelly: 0.38, adjusted_kelly: 0.12, shrink_factor: 0.5, approved_budget_usd: 1200.5, approved_token_budget: 60000, binding_constraint: 'cvar' };
const LEDGER = chain([
  { ctx: 'ctx-a', kind: 'context.snapshot', payload: { id: 'ctx-a', product_vertical: 'work_queue', bankroll_usd: 10000, version: 1 } },
  { ctx: 'ctx-b', kind: 'context.snapshot', payload: { id: 'ctx-b', product_vertical: 'cve_terminal', bankroll_usd: 5000, version: 1 } },
  { ctx: 'ctx-a', kind: 'kelly.verdict', payload: { verdict, params: { eps_ruin: 0.2, sigma_p2: 0.02 }, outcomes: [{ p: 0.6, r: 1 }, { p: 0.4, r: -0.8 }] } },
  { ctx: 'ctx-a', kind: 'delegation.plan', payload: { kelly_decision: 'HEDGE', plan: { mode: 'DELEGATE', reason: 'ok', c_req_bits_per_s: 10, c_self_bits_per_s: 4, fanout: 2, gross_capacity_bits_per_s: 20, coordination_loss_bits_per_s: 3, net_capacity_bits_per_s: 17, allocations: [{ agent_id: 'a1', effort: 1, cost_usd: 2, rate_bits_per_s: 10, share_bits: 6 }, { agent_id: 'a2', effort: 1, cost_usd: 2, rate_bits_per_s: 7, share_bits: 2 }] } } },
  { ctx: 'ctx-a', kind: 'outcome.recorded', payload: { score: 0.7, label: true } },
]);
const ledgerText = (events = LEDGER) => JSON.stringify({ events });

const FRONTIER = { points: [0, 0.1, 0.2, 0.3, 0.4, 0.5].map((f, i) => ({ f, expected_log_growth: [0, 0.03, 0.05, 0.04, 0.01, -0.03][i], cvar: f * 0.4 })), raw_kelly: 0.4, adjusted_kelly: 0.12, d_max: 0.1, f_max: 0.5, decision: 'HEDGE' };
const RELIABILITY = { method: 'isotonic', bins: [{ lo: 0, hi: 0.5, n: 20, mean_pred: 0.3, observed: 0.25 }, { lo: 0.5, hi: 1, n: 30, mean_pred: 0.8, observed: 0.85 }, { lo: 0, hi: 0, n: 0, mean_pred: 0, observed: 0 }], ece_raw: 0.08, ece_calibrated: 0.02, brier_raw: 0.2, brier_calibrated: 0.17, n: 50, model_digest: 'ab'.repeat(32) };
const MODEL = { digest: 'ab'.repeat(32), trace_count: 50, policy: { sigma_p2: 0.0123, kind: 'binary', calibrator: { method: 'isotonic' } }, metrics: { ood_active: true, ood_distance: 4.2, base_rate: 0.5 } };
const HEATMAP = { cells: [
  { agent_id: 'a1', task_class: 'code', snr: 3, bits_per_token: 2, telemetry: { accuracy: 0.9, grounding: 0.8, hallucination: 0.1, retry: 0.05, ece: 0.02, n: 10 } },
  { agent_id: 'a1', task_class: 'review', snr: 1, bits_per_token: 1, telemetry: { accuracy: 0.7, grounding: 0.7, hallucination: 0.2, retry: 0.1, ece: 0.05, n: 4 } },
  { agent_id: 'a2', task_class: 'code', snr: 7, bits_per_token: 3, telemetry: { accuracy: 0.95, grounding: 0.9, hallucination: 0.05, retry: 0.02, ece: 0.01, n: 8 } },
] };
const USAGE = { tenant_id: 'acme', tier: 'desk', limits: { rps: 5, burst: 30, daily_units: 50000 }, period: { from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' }, totals: { calls: 9, cost_units: 12500 }, by_operation: [{ operation: 'rest:ledger', tool_name: '', calls: 4, cost_units: 4, errors: 0 }, { operation: 'rest:kelly', tool_name: 'kelly_evaluate_decision', calls: 5, cost_units: 10, errors: 1 }], daily_quota: { limit: 50000, used: 12500, remaining: 37500, resets_at: '2026-01-02T00:00:00Z' }, recent: [] };

function mockFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const path = url.split('?')[0].replace('/api/v1/decision', '');
    const r = routes[path] || { status: 404, body: 'page not found\n', raw: true };
    const body = r.raw ? r.body : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status || 200, headers: r.headers || {} });
  };
  f.calls = calls;
  return f;
}
const client = (f, token = 'tok') => D.createClient({ fetch: f, getToken: () => token });

// ---- client -----------------------------------------------------------------

test('client sends bearer token, GET, no cookies, exact paths and query', async () => {
  const f = mockFetch({ '/usage': { body: USAGE }, '/ledger': { body: '{"events":[]}', raw: true }, '/ui/risk-frontier': { body: FRONTIER }, '/ui/reliability-curve': { body: RELIABILITY }, '/models/ctx-a/latest': { body: MODEL }, '/ui/capacity-heatmap': { body: HEATMAP } });
  const c = client(f);
  await c.usage(20); await c.ledgerPage(5, 100); await c.riskFrontier('ctx-a'); await c.reliability('ctx-a'); await c.latestModel('ctx-a'); await c.heatmap();
  assert.deepEqual(f.calls.map((x) => x.url), [
    '/api/v1/decision/usage?recent=20',
    '/api/v1/decision/ledger?after=5&limit=100',
    '/api/v1/decision/ui/risk-frontier?context_id=ctx-a',
    '/api/v1/decision/ui/reliability-curve?context_id=ctx-a',
    '/api/v1/decision/models/ctx-a/latest',
    '/api/v1/decision/ui/capacity-heatmap',
  ]);
  for (const c of f.calls) {
    assert.equal(c.init.method, 'GET');
    assert.equal(c.init.headers.Authorization, 'Bearer tok');
    assert.equal(c.init.credentials, 'omit');
  }
  assert.ok(!f.calls[0].url.includes('tok'));
});

test('client omits Authorization without a token', async () => {
  const f = mockFetch({ '/usage': { body: USAGE } });
  await client(f, '').usage();
  assert.equal(f.calls[0].init.headers.Authorization, undefined);
});

test('error classification: 401 403 404 429 and network', async () => {
  const mk = (status, body, headers) => client(mockFetch({ '/usage': { status, body, headers } })).usage();
  assert.equal((await mk(401, 'unauthorized\n')).error.kind, 'unauthorized');
  assert.equal((await mk(403, 'origin not allowed\n')).error.kind, 'forbidden');
  assert.equal((await mk(404, { error: 'not found' })).error.kind, 'not_found');
  assert.equal((await mk(404, { error: 'decision plane not configured' })).error.kind, 'not_mounted');
  assert.equal((await mk(404, '404 page not found\n')).error.kind, 'not_mounted');
  assert.equal((await mk(422, { error: 'recent must be an integer in [0,200]' })).error.kind, 'invalid');
  assert.equal((await mk(500, { error: 'internal error' })).error.kind, 'server');
  const net = await D.createClient({ fetch: async () => { throw new Error('x'); } }).usage();
  assert.equal(net.error.kind, 'network');
});

test('429 exposes Retry-After and X-RateLimit-* plus body reason', async () => {
  const r = await client(mockFetch({ '/usage': { status: 429, body: { error: 'daily quota exceeded', reason: 'quota', retry_after_seconds: 3600 }, headers: { 'Retry-After': '3600', 'X-RateLimit-Limit': '1000', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '1767312000' } } })).usage();
  assert.equal(r.error.kind, 'rate_limited');
  assert.equal(r.error.reason, 'quota');
  assert.deepEqual(r.rate, { retryAfter: 3600, limit: 1000, remaining: 0, reset: 1767312000 });
});

test('usage parser keeps backend field names and tolerates junk', async () => {
  const u = D.parseUsage(USAGE);
  assert.equal(u.daily_quota.remaining, 37500);
  assert.equal(u.by_operation[1].tool_name, 'kelly_evaluate_decision');
  const e = D.parseUsage({ by_operation: 'x', daily_quota: null });
  assert.deepEqual(e.by_operation, []);
  assert.equal(e.daily_quota.limit, 0);
});

test('feed parsers map backend names', () => {
  assert.equal(D.parseFrontier(FRONTIER).points[2].growth, 0.05);
  assert.equal(D.parseReliability(RELIABILITY).model_digest, 'ab'.repeat(32));
  const m = D.parseModel(MODEL);
  assert.equal(m.sigma_p2, 0.0123); assert.equal(m.ood_active, true);
  assert.equal(D.parseHeatmap(HEATMAP).cells[2].bits_per_token, 3);
  assert.equal(D.parseHeatmap(HEATMAP).cells[0].bandwidth, null);
});

test('ledger reader pages by tenant_seq cursor until a short page', async () => {
  const page = (from, n) => ({ events: Array.from({ length: n }, (_, i) => ({ tenant_seq: from + i, tenant_id: 'acme', context_id: 'c', kind: 'outcome.recorded', at: 't', payload: {}, prev_hash: 'p', hash: 'h' })) });
  const seen = [];
  const f = async (url) => {
    seen.push(url);
    const after = Number(new URL(url, 'https://x').searchParams.get('after'));
    return new Response(JSON.stringify(after === 0 ? page(1, 500) : page(501, 3)), { status: 200 });
  };
  const r = await D.createClient({ fetch: f, getToken: () => 't' }).ledger(5);
  assert.equal(r.data.events.length, 503);
  assert.equal(r.data.truncated, false);
  assert.ok(seen[1].includes('after=500'));
});

// ---- ledger chain ------------------------------------------------------------

test('payload spans keep the exact source text, including escapes', () => {
  const raw = '{"events":[{"tenant_seq":1,"tenant_id":"t","context_id":"c","kind":"k","at":"a","payload":{"s":"a\\u003cb } \\" ]","n":1e-7},"prev_hash":"p","hash":"h"}]}';
  const { events } = D.parseLedgerText(raw);
  assert.equal(events[0].raw_payload, '{"s":"a\\u003cb } \\" ]","n":1e-7}');
  assert.equal(events[0].payload.n, 1e-7);
});

test('verified chain', async () => {
  const { events } = D.parseLedgerText(ledgerText());
  const v = await D.verifyChain(events, subtle);
  assert.equal(v.status, 'verified');
  assert.equal(v.checked, 5);
  assert.equal(v.partial, false);
});

test('tampered payload is linked but not verified; broken link is broken', async () => {
  const bad = structuredClone(LEDGER);
  bad[2].payload.verdict.decision = 'EXECUTE';
  let v = await D.verifyChain(D.parseLedgerText(ledgerText(bad)).events, subtle);
  assert.equal(v.status, 'linked');
  assert.deepEqual(v.hashMismatches, [3]);
  const cut = structuredClone(LEDGER);
  cut[3].prev_hash = 'f'.repeat(64);
  v = await D.verifyChain(D.parseLedgerText(ledgerText(cut)).events, subtle);
  assert.equal(v.status, 'broken');
  assert.deepEqual(v.linkBreaks, [4]);
  const g = structuredClone(LEDGER); g[0].prev_hash = '1'.repeat(64);
  assert.equal((await D.verifyChain(D.parseLedgerText(ledgerText(g)).events, subtle)).status, 'broken');
});

test('window that does not start at genesis is partial', async () => {
  const v = await D.verifyChain(D.parseLedgerText(ledgerText(LEDGER.slice(2))).events, subtle);
  assert.equal(v.status, 'verified');
  assert.equal(v.partial, true);
  assert.equal((await D.verifyChain([], subtle)).status, 'empty');
});

// ---- views: usage strip --------------------------------------------------------

const ok = (data, extra) => ({ ok: true, status: 200, data, error: null, rate: {}, ...extra });
const fail = (status, error, rate) => ({ ok: false, status, data: null, error, rate: rate || {} });

test('usage strip populated', () => {
  const html = D.renderUsage(ok(D.parseUsage(USAGE)));
  assert.match(html, /DESK/);
  assert.match(html, /12500 \/ 50000 units used/);
  assert.match(html, /<strong>37500<\/strong> remaining/);
  assert.match(html, /width:25%/);
  assert.match(html, /kelly_evaluate_decision/);
});
test('usage strip empty and full states', () => {
  const empty = D.parseUsage({ ...USAGE, by_operation: [], daily_quota: { limit: 1000, used: 1000, remaining: 0, resets_at: 'x' }, tier: 'sandbox' });
  const html = D.renderUsage(ok(empty));
  assert.match(html, /No metered calls today/);
  assert.match(html, /dp-bar-full/);
  assert.match(html, /SANDBOX/);
});
test('usage strip 404 / 401 / 403 / 429', () => {
  assert.match(D.renderUsage(fail(404, { kind: 'not_mounted', message: '' })), /Decision Plane not available[\s\S]*BOUNTYSTASH_DECISION_TOKENS/);
  assert.match(D.renderUsage(fail(401, { kind: 'unauthorized' })), /Tenant token required \(401\)/);
  assert.match(D.renderUsage(fail(403, { kind: 'forbidden' })), /Access denied \(403\)/);
  const html = D.renderUsage(fail(429, { kind: 'rate_limited', reason: 'quota' }, { retryAfter: 120, limit: 1000, remaining: 0, reset: 1767312000 }));
  assert.match(html, /Daily quota reached \(429\)/);
  assert.match(html, /Retry-After 120s/);
  assert.match(html, /window resets 2026-01-02T00:00:00Z/);
});

// ---- views: risk frontier --------------------------------------------------------

test('risk frontier populated', () => {
  const fr = D.parseFrontier(FRONTIER);
  const events = D.parseLedgerText(ledgerText()).events;
  const ov = D.riskOverlay(events, 'ctx-a', fr);
  assert.equal(ov.binding, 'cvar');
  assert.ok(Math.abs(ov.ruin_barrier - 1) < 1e-9); // (1-0.2)/0.8
  assert.ok(Math.abs(ov.cvar_cap - 0.25) < 1e-9);  // cvar = 0.4 f crosses 0.1 at f=0.25
  const html = D.renderRiskFrontier(ok(fr), ov, D.contextsOf(events)[0]);
  assert.match(html, /<svg/);
  assert.match(html, /dp-v-hedge/);
  assert.match(html, /Approved USD[\s\S]*1200\.50/);
  assert.match(html, /60000/);
  assert.match(html, /dp-m-adj/);
  assert.match(html, /dp-shade/);
  assert.equal(html, D.renderRiskFrontier(ok(fr), ov, D.contextsOf(events)[0]), 'deterministic');
});
test('risk frontier states', () => {
  const emptyFr = ok(D.parseFrontier({ points: [], decision: 'ABSTAIN' }));
  assert.match(D.renderRiskFrontier(emptyFr, { }, null), /Empty frontier/);
  assert.match(D.renderRiskFrontier(fail(404, { kind: 'not_found' }), null, null), /No Kelly verdict recorded/);
  assert.match(D.renderRiskFrontier(fail(404, { kind: 'not_mounted' }), null, null), /not available/);
  assert.match(D.renderRiskFrontier(fail(401, { kind: 'unauthorized' }), null, null), /401/);
  assert.match(D.renderRiskFrontier(fail(429, { kind: 'rate_limited', reason: 'rate' }, { retryAfter: 2 }), null, null), /Rate limit reached \(429\)[\s\S]*Retry-After 2s/);
});
test('verdict badges cover all four verdicts', () => {
  const fr = D.parseFrontier(FRONTIER);
  for (const v of D.VERDICTS) {
    const html = D.renderRiskFrontier(ok({ ...fr, decision: v }), { decision: v, hasVerdict: false, ruin_barrier: null, cvar_cap: null, binding: null, budget_usd: null, budget_tokens: null }, null);
    assert.match(html, new RegExp('dp-v-' + v.toLowerCase().replace(/_/g, '-')));
    assert.match(html, /Verdict details not in the retrieved ledger window/);
  }
});

// ---- views: calibration -------------------------------------------------------------

test('calibration populated', () => {
  const html = D.renderCalibration(ok(D.parseReliability(RELIABILITY)), ok(D.parseModel(MODEL)));
  assert.match(html, /y = x/);
  assert.match(html, /dp-diag/);
  assert.equal((html.match(/<circle/g) || []).length, 2, 'empty bins are not plotted');
  assert.match(html, /Brier raw[\s\S]*0\.2000 → 0\.1700/);
  assert.match(html, /ECE raw[\s\S]*0\.0800 → 0\.0200/);
  assert.match(html, /OOD INFLATION ACTIVE/);
  assert.match(html, /0\.01230/);
  assert.ok(html.includes('ab'.repeat(32)));
});
test('calibration states', () => {
  const noBins = D.renderCalibration(ok(D.parseReliability({ ...RELIABILITY, bins: [] })), null);
  assert.match(noBins, /no populated reliability bins/);
  assert.match(D.renderCalibration(fail(404, { kind: 'not_found' })), /No decision model built/);
  assert.match(D.renderCalibration(fail(404, { kind: 'not_mounted' })), /not available/);
  assert.match(D.renderCalibration(fail(403, { kind: 'forbidden' })), /403/);
  assert.match(D.renderCalibration(fail(401, { kind: 'unauthorized' })), /401/);
  assert.match(D.renderCalibration(fail(429, { kind: 'rate_limited' }, { retryAfter: 9 })), /Retry-After 9s/);
  assert.match(D.renderCalibration(ok(D.parseReliability(RELIABILITY)), fail(429, { kind: 'rate_limited' })), /Model details unavailable \(rate_limited\)/);
});

// ---- views: heatmap -------------------------------------------------------------------

test('heatmap populated with plan overlay', () => {
  const events = D.parseLedgerText(ledgerText()).events;
  const plan = D.planOverlay(events);
  assert.equal(plan.accepted, true);
  assert.ok(Math.abs(plan.allocations[0].share - 0.75) < 1e-9);
  const html = D.renderHeatmap(ok(D.parseHeatmap(HEATMAP)), plan);
  assert.match(html, /<th>code<\/th><th>review<\/th>/);
  assert.match(html, /<b>3\.00<\/b>/);
  assert.match(html, /75\.0%/);
  assert.match(html, /ΔC_coord guard: ACCEPT \(DELEGATE\)/);
  assert.match(html, /n\/a/);
  assert.match(html, /class="dp-cell-empty"/); // a2 has no review cell
});
test('heatmap guard rejects when mode is LOCAL or net falls short', () => {
  const base = { allocations: [], context_id: 'c', mode: 'LOCAL', reason: 'self suffices', c_req: 10, c_self: 12, gross: 0, coord_loss: 0, net: 0, fanout: 0 };
  const html = D.renderHeatmap(ok(D.parseHeatmap(HEATMAP)), { ...base, accepted: false });
  assert.match(html, /ΔC_coord guard: REJECT \(LOCAL\)/);
  assert.match(html, /self suffices/);
  const optional = D.parseHeatmap({ cells: [{ ...HEATMAP.cells[0], bandwidth_tok_per_s: 40, rho_ctx: 0.25, queue_depth: 3 }] });
  const h2 = D.renderHeatmap(ok(optional), null);
  assert.match(h2, /40\.0/); assert.match(h2, /25\.0%/); assert.match(h2, /no delegation plan/);
});
test('heatmap states', () => {
  assert.match(D.renderHeatmap(ok({ cells: [] }), null), /No agent telemetry/);
  assert.match(D.renderHeatmap(fail(404, { kind: 'not_mounted' }), null), /not available/);
  assert.match(D.renderHeatmap(fail(401, { kind: 'unauthorized' }), null), /401/);
  assert.match(D.renderHeatmap(fail(429, { kind: 'rate_limited', reason: 'rate' }, { retryAfter: 1 }), null), /429/);
});

// ---- views: ledger ------------------------------------------------------------------------

test('ledger populated, filters, ordering, chain banner, expandable payload', async () => {
  const events = D.parseLedgerText(ledgerText()).events;
  const chain = await D.verifyChain(events, subtle);
  const res = ok({ events, truncated: false });
  const all = D.renderLedger(res, { chain });
  assert.match(all, /CHAIN VERIFIED/);
  assert.match(all, /<details><summary>payload<\/summary>/);
  assert.ok(all.indexOf('kelly.verdict') < all.indexOf('context.snapshot'), 'newest first by default');
  const asc = D.renderLedger(res, { asc: true });
  assert.ok(asc.indexOf('context.snapshot') < asc.indexOf('outcome.recorded'));
  const cve = D.renderLedger(res, { vertical: 'cve_terminal' });
  assert.match(cve, /ctx-b/); assert.doesNotMatch(cve, /ctx-a/);
  const kind = D.renderLedger(res, { kind: 'delegation.plan' });
  assert.match(kind, /DELEGATE/); assert.doesNotMatch(kind, /context\.snapshot/);
  assert.match(D.renderLedger(res, { vertical: 'energy_ppa' }), /No matching records/);
});
test('ledger chain banners', async () => {
  const events = D.parseLedgerText(ledgerText()).events;
  assert.match(D.renderChain({ status: 'broken', checked: 5, linkBreaks: [4], hashMismatches: [], partial: false }), /CHAIN BROKEN[\s\S]*seq 4/);
  assert.match(D.renderChain({ status: 'linked', checked: 5, linkBreaks: [], hashMismatches: [3], partial: true }), /CHAIN LINKED[\s\S]*genesis/);
  assert.match(D.renderChain(await D.verifyChain([], subtle)), /NO CHAIN/);
  assert.ok(events.length === 5);
});
test('ledger states', () => {
  assert.match(D.renderLedger(ok({ events: [], truncated: false })), /Ledger empty/);
  assert.match(D.renderLedger(fail(404, { kind: 'not_mounted' })), /not available/);
  assert.match(D.renderLedger(fail(401, { kind: 'unauthorized' })), /401/);
  assert.match(D.renderLedger(fail(429, { kind: 'rate_limited', reason: 'rate' }, { retryAfter: 4 })), /Retry-After 4s/);
  assert.match(D.renderLedger(ok({ events: D.parseLedgerText(ledgerText()).events, truncated: true })), /Showing the first 5 events/);
});

test('untrusted values are HTML-escaped', () => {
  const evil = chain([{ ctx: 'c', kind: 'context.snapshot', payload: { id: 'c', product_vertical: '<img src=x onerror=alert(1)>' } }]);
  const events = D.parseLedgerText(ledgerText(evil)).events;
  const html = D.renderLedger(ok({ events, truncated: false }), {});
  assert.doesNotMatch(html, /<img/);
  const u = D.renderUsage(ok(D.parseUsage({ ...USAGE, tenant_id: '<script>x</script>' })));
  assert.doesNotMatch(u, /<script>/);
  assert.doesNotMatch(D.renderError(fail(500, { kind: 'server', message: '<b>x</b>' })), /<b>/);
});

test('contextsOf lists contexts with verticals', () => {
  const ctxs = D.contextsOf(D.parseLedgerText(ledgerText()).events);
  assert.deepEqual(ctxs.map((c) => [c.id, c.vertical]), [['ctx-a', 'work_queue'], ['ctx-b', 'cve_terminal']]);
});
