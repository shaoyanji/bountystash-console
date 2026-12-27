import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/contact-worker.js';

const ENV = { BOUNTYSTASH_API: 'https://backend.example.test/', ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } };
const TOKEN = 'Bearer tenant-token-0123456789';

function withUpstream(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function call(path, { method = 'GET', headers = {}, env = ENV } = {}) {
  return worker.fetch(new Request('https://console.example.test' + path, { method, headers }), env);
}

const ALLOWED = [
  '/api/v1/decision/contexts',
  '/api/v1/decision/contexts?vertical=work_queue',
  '/api/v1/decision/contexts?vertical=cve_terminal',
  '/api/v1/decision/contexts?vertical=energy_ppa',
  '/api/v1/decision/contexts?vertical=eval_pipeline',
  '/api/v1/decision/ledger?vertical=eval_pipeline',
  '/api/v1/decision/ledger?context_id=ctx-1&vertical=work_queue&after=3&limit=50',
  '/api/v1/decision/ledger',
  '/api/v1/decision/ledger?context_id=ctx-1&after=12&limit=500',
  '/api/v1/decision/ui/risk-frontier?context_id=ctx-1',
  '/api/v1/decision/ui/reliability-curve?context_id=ctx.1_a',
  '/api/v1/decision/ui/capacity-heatmap',
  '/api/v1/decision/models/ctx-1/latest',
  '/api/v1/decision/usage',
  '/api/v1/decision/usage?recent=200',
];

for (const path of ALLOWED) {
  test('allowed GET ' + path, async () => {
    const up = withUpstream(() => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
    try {
      const res = await call(path, { headers: { authorization: TOKEN, cookie: 'a=b', origin: 'https://evil.example.test' } });
      assert.equal(res.status, 200);
      assert.equal(up.calls.length, 1);
      assert.equal(up.calls[0].url, 'https://backend.example.test' + path);
      assert.equal(up.calls[0].init.method, 'GET');
      assert.equal(up.calls[0].init.headers.authorization, TOKEN);
      assert.equal(up.calls[0].init.headers.cookie, undefined);
      assert.equal(up.calls[0].init.headers.origin, undefined);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    } finally { up.restore(); }
  });
}

for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
  for (const path of ['/api/v1/decision/usage', '/api/v1/decision/ledger', '/api/v1/decision/contexts', '/api/v1/decision/kelly/evaluate', '/api/v1/decision/outcomes']) {
    test(method + ' ' + path + ' is refused without reaching the backend', async () => {
      const up = withUpstream(() => new Response('x'));
      try {
        const res = await call(path, { method });
        assert.ok([404, 405].includes(res.status), 'status ' + res.status);
        if (res.status === 405) assert.equal(res.headers.get('allow'), 'GET');
        assert.equal(up.calls.length, 0);
      } finally { up.restore(); }
    });
  }
}

test('POST /contexts is 405 with Allow: GET', async () => {
  const up = withUpstream(() => new Response('x'));
  try {
    const res = await call('/api/v1/decision/contexts', { method: 'POST' });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET');
    assert.equal(up.calls.length, 0);
  } finally { up.restore(); }
});

test('HEAD on an allowed path is refused', async () => {
  const up = withUpstream(() => new Response('x'));
  try {
    const res = await call('/api/v1/decision/usage', { method: 'HEAD' });
    assert.equal(res.status, 405);
    assert.equal(up.calls.length, 0);
  } finally { up.restore(); }
});

const DISALLOWED = [
  '/api/v1/decision/contexts/ctx-1',
  '/api/v1/decision/contexts/',
  '/api/v1/decision/',
  '/api/v1/decision',
  '/api/v1/decision/contexts/ctx-1',
  '/api/v1/decision/agents/capacity',
  '/api/v1/decision/agents/delegate-plan',
  '/api/v1/decision/models/build',
  '/api/v1/decision/models/ctx-1/other',
  '/api/v1/decision/usage/extra',
  '/api/v1/decision/ledger/extra',
  '/api/v1/decision/ui/unknown',
  '/mcp/decision',
];
for (const path of DISALLOWED) {
  test('disallowed path is not proxied: ' + path, async () => {
    const up = withUpstream(() => new Response('x'));
    try {
      const res = await call(path);
      assert.equal(up.calls.length, 0);
      if (path.startsWith('/api/v1/decision/')) assert.ok([400, 404].includes(res.status));
    } finally { up.restore(); }
  });
}

const TRAVERSAL = [
  '/api/v1/decision/models/../../../../admin/latest',
  '/api/v1/decision/models/%2e%2e/latest',
  '/api/v1/decision/models/..%2fadmin/latest',
  '/api/v1/decision/models/%2E%2E%2Fusage/latest',
  '/api/v1/decision/ledger/..%5cadmin',
  '/api/v1/decision//usage',
  '/api/v1/decision/usage%00',
  '/api/v1/decision/models/ctx%2F1/latest',
  '/api/v1/decision/ui/../../../admin',
];
for (const path of TRAVERSAL) {
  test('traversal is not proxied to a non-decision path: ' + path, async () => {
    const up = withUpstream(() => new Response('{}'));
    try {
      await call(path);
      for (const c of up.calls) {
        const u = new URL(c.url);
        assert.ok(u.pathname.startsWith('/api/v1/decision/'), c.url);
        assert.ok(!/%|\.\.|\/\//.test(u.pathname), c.url);
      }
    } finally { up.restore(); }
  });
}

test('traversal outside the prefix falls through to assets, never the backend', async () => {
  const up = withUpstream(() => new Response('backend'));
  try {
    const res = await call('/api/v1/decision/ui/../../../admin');
    assert.equal(up.calls.length, 0);
    assert.equal(await res.text(), 'asset');
  } finally { up.restore(); }
});

for (const path of [
  '/api/v1/decision/contexts?vertical=other',
  '/api/v1/decision/contexts?vertical=',
  '/api/v1/decision/contexts?vertical=WORK_QUEUE',
  '/api/v1/decision/contexts?vertical=work_queue&vertical=cve_terminal',
  '/api/v1/decision/contexts?limit=5',
  '/api/v1/decision/contexts?context_id=a',
  '/api/v1/decision/ledger?vertical=nope',
  '/api/v1/decision/ledger?vertical=work_queue&vertical=work_queue',
  '/api/v1/decision/ui/risk-frontier?context_id=a&vertical=work_queue',
  '/api/v1/decision/ledger?limit=501',
  '/api/v1/decision/ledger?limit=abc',
  '/api/v1/decision/ledger?after=-1',
  '/api/v1/decision/ledger?context_id=../x',
  '/api/v1/decision/ledger?foo=bar',
  '/api/v1/decision/ledger?limit=1&limit=2',
  '/api/v1/decision/usage?recent=201',
  '/api/v1/decision/ui/capacity-heatmap?context_id=a',
  '/api/v1/decision/ui/risk-frontier',
  '/api/v1/decision/ui/reliability-curve?context_id=' + 'a'.repeat(65),
]) {
  test('bad query is rejected with 400: ' + path.slice(0, 70), async () => {
    const up = withUpstream(() => new Response('x'));
    try {
      const res = await call(path);
      assert.equal(res.status, 400);
      assert.equal(up.calls.length, 0);
    } finally { up.restore(); }
  });
}

test('no backend configured answers 404 JSON', async () => {
  const res = await call('/api/v1/decision/usage', { env: { ASSETS: ENV.ASSETS } });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'decision plane not configured' });
});

test('unreachable backend answers 502', async () => {
  const up = withUpstream(() => { throw new Error('boom'); });
  try {
    const res = await call('/api/v1/decision/usage');
    assert.equal(res.status, 502);
  } finally { up.restore(); }
});

test('malformed Authorization is dropped, not forwarded', async () => {
  const up = withUpstream(() => new Response('unauthorized\n', { status: 401 }));
  try {
    for (const bad of ['Basic abc', 'Bearer ', 'Bearer a b', 'Bearer ' + 'x'.repeat(600)]) {
      await call('/api/v1/decision/usage', { headers: { authorization: bad } });
    }
    for (const c of up.calls) assert.equal(c.init.headers.authorization, undefined);
  } finally { up.restore(); }
});

for (const status of [401, 403, 404, 429]) {
  test('status ' + status + ' propagates', async () => {
    const up = withUpstream(() => new Response('{"error":"x"}\n', { status, headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer realm="r"', 'set-cookie': 'a=b' } }));
    try {
      const res = await call('/api/v1/decision/usage', { headers: { authorization: TOKEN } });
      assert.equal(res.status, status);
      assert.equal(res.headers.get('set-cookie'), null);
      assert.equal(res.headers.get('www-authenticate'), 'Bearer realm="r"');
    } finally { up.restore(); }
  });
}

test('429 keeps Retry-After and X-RateLimit-* headers and body', async () => {
  const up = withUpstream(() => new Response('{"error":"rate limit exceeded","reason":"rate","retry_after_seconds":3}\n', {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '3', 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767225600' },
  }));
  try {
    const res = await call('/api/v1/decision/ledger', { headers: { authorization: TOKEN } });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '3');
    assert.equal(res.headers.get('x-ratelimit-limit'), '5');
    assert.equal(res.headers.get('x-ratelimit-remaining'), '0');
    assert.equal(res.headers.get('x-ratelimit-reset'), '1767225600');
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.deepEqual(await res.json(), { error: 'rate limit exceeded', reason: 'rate', retry_after_seconds: 3 });
  } finally { up.restore(); }
});

test('existing routes keep working', async () => {
  const up = withUpstream(() => new Response('{"v":1}', { status: 200 }));
  try {
    const res = await call('/api/status');
    assert.equal(res.status, 200);
    assert.equal(up.calls[0].url, 'https://backend.example.test/api/status');
    assert.equal(up.calls[0].init.headers.authorization, undefined);
    const get = await call('/api/contact', { method: 'GET' });
    assert.equal(get.status, 405);
  } finally { up.restore(); }
});
