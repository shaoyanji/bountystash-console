/**
 * Decision Plane console core: API client, response parsing, ledger chain
 * verification and deterministic SVG/HTML renderers. No dependencies. The same
 * file is inlined into /decision/ by scripts/build.js and required by tests.
 *
 * Routes are the GET routes of internal/mcp/decision/http.go (bountystash,
 * branch feat/decision-saas-kelly-shannon), reached through the Worker's
 * /api/v1/decision/ allowlist.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DecisionCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var BASE = '/api/v1/decision';
  var VERTICALS = ['work_queue', 'cve_terminal', 'energy_ppa', 'eval_pipeline'];
  var KINDS = ['context.snapshot', 'model.built', 'kelly.verdict', 'delegation.plan', 'outcome.recorded'];
  var VERDICTS = ['EXECUTE', 'HEDGE', 'ESCALATE_HUMAN', 'ABSTAIN'];
  var TIERS = ['sandbox', 'desk', 'enterprise'];
  var ZERO_HASH = new Array(65).join('0');

  // ---- helpers ------------------------------------------------------------

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }
  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : (d === undefined ? 0 : d); }
  function opt(o, k) { return typeof o[k] === 'number' && isFinite(o[k]) ? o[k] : null; }
  function str(v) { return typeof v === 'string' ? v : ''; }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  function fx(v, n) { return typeof v === 'number' && isFinite(v) ? v.toFixed(n === undefined ? 3 : n) : '—'; }
  function pct(v) { return typeof v === 'number' && isFinite(v) ? (v * 100).toFixed(1) + '%' : '—'; }
  function clamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
  function short(h) { h = str(h); return h.length > 16 ? h.slice(0, 8) + '…' + h.slice(-6) : h; }

  // ---- client -------------------------------------------------------------

  /**
   * Result of every call: { ok, status, data, error, rate }.
   * error.kind: not_mounted | unauthorized | forbidden | rate_limited |
   * not_found | invalid | server | network.
   */
  function classify(status, body) {
    var message = body && typeof body.error === 'string' ? body.error : '';
    if (status === 401) return { kind: 'unauthorized', message: message || 'unauthorized' };
    if (status === 403) return { kind: 'forbidden', message: message || 'forbidden' };
    if (status === 429) {
      return {
        kind: 'rate_limited', message: message || 'rate limit exceeded',
        reason: body && typeof body.reason === 'string' ? body.reason : '',
        retryAfterBody: body && typeof body.retry_after_seconds === 'number' ? body.retry_after_seconds : null,
      };
    }
    if (status === 404) {
      // The backend answers a missing resource with {"error":"not found"}; any
      // other 404 means the route itself is absent (plane not mounted, or no
      // backend configured at the Worker).
      if (message === 'not found' || message === 'unknown tool') return { kind: 'not_found', message: message };
      return { kind: 'not_mounted', message: message || 'decision plane not available' };
    }
    if (status === 400 || status === 422) return { kind: 'invalid', message: message || 'invalid request' };
    return { kind: 'server', message: message || 'HTTP ' + status };
  }

  function rateOf(headers) {
    var get = function (n) { return headers && headers.get ? headers.get(n) : null; };
    var n = function (v) { return v === null || v === '' || isNaN(Number(v)) ? null : Number(v); };
    return {
      retryAfter: n(get('Retry-After')),
      limit: n(get('X-RateLimit-Limit')),
      remaining: n(get('X-RateLimit-Remaining')),
      reset: n(get('X-RateLimit-Reset')),
    };
  }

  function qs(params) {
    var parts = [];
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v !== undefined && v !== null && v !== '') parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  function createClient(opts) {
    var doFetch = opts.fetch;
    var getToken = opts.getToken || function () { return ''; };
    var base = opts.base === undefined ? '' : opts.base;

    async function request(path, params, parse) {
      var headers = { Accept: 'application/json' };
      var token = getToken();
      if (token) headers.Authorization = 'Bearer ' + token;
      var res;
      try {
        res = await doFetch(base + BASE + path + qs(params), { method: 'GET', headers: headers, cache: 'no-store', credentials: 'omit' });
      } catch (e) {
        return { ok: false, status: 0, data: null, rate: rateOf(null), error: { kind: 'network', message: 'request failed' } };
      }
      var rate = rateOf(res.headers);
      var text = '';
      try { text = await res.text(); } catch (e) { text = ''; }
      if (!res.ok) {
        var body = null;
        try { body = JSON.parse(text); } catch (e) { body = null; }
        return { ok: false, status: res.status, data: null, rate: rate, error: classify(res.status, body) };
      }
      try {
        return { ok: true, status: res.status, data: parse(text), rate: rate, error: null };
      } catch (e) {
        return { ok: false, status: res.status, data: null, rate: rate, error: { kind: 'server', message: 'unreadable response' } };
      }
    }

    function json(parser) { return function (text) { return parser(JSON.parse(text)); }; }

    return {
      usage: function (recent) { return request('/usage', { recent: recent }, json(parseUsage)); },
      contexts: function (vertical) { return request('/contexts', { vertical: vertical }, json(parseContexts)); },
      riskFrontier: function (id) { return request('/ui/risk-frontier', { context_id: id }, json(parseFrontier)); },
      reliability: function (id) { return request('/ui/reliability-curve', { context_id: id }, json(parseReliability)); },
      latestModel: function (id) { return request('/models/' + encodeURIComponent(id) + '/latest', {}, json(parseModel)); },
      heatmap: function () { return request('/ui/capacity-heatmap', {}, json(parseHeatmap)); },
      ledgerPage: function (after, limit, vertical) { return request('/ledger', { vertical: vertical, after: after || 0, limit: limit || 500 }, parseLedgerText); },
      /** Reads the tenant ledger (optionally one vertical) by cursor; stops at maxPages. */
      ledger: async function (maxPages, vertical) {
        var events = [], after = 0, truncated = false, last = null;
        for (var i = 0; i < (maxPages || 10); i++) {
          var r = await this.ledgerPage(after, 500, vertical);
          if (!r.ok) return events.length ? { ok: true, status: 200, data: { events: events, truncated: true }, rate: r.rate, error: null } : r;
          last = r;
          events = events.concat(r.data.events);
          if (r.data.events.length < 500) return { ok: true, status: 200, data: { events: events, truncated: false }, rate: r.rate, error: null };
          after = r.data.events[r.data.events.length - 1].tenant_seq;
          truncated = true;
        }
        return { ok: true, status: 200, data: { events: events, truncated: truncated }, rate: last.rate, error: null };
      },
    };
  }

  // ---- parsers ------------------------------------------------------------

  function parseUsage(j) {
    j = obj(j);
    var daily = obj(j.daily_quota), limits = obj(j.limits), totals = obj(j.totals), period = obj(j.period);
    return {
      tenant_id: str(j.tenant_id),
      tier: str(j.tier),
      limits: { rps: num(limits.rps), burst: num(limits.burst), daily_units: num(limits.daily_units) },
      period: { from: str(period.from), to: str(period.to) },
      totals: { calls: num(totals.calls), cost_units: num(totals.cost_units) },
      by_operation: arr(j.by_operation).map(function (o) {
        o = obj(o);
        return { operation: str(o.operation), tool_name: str(o.tool_name), calls: num(o.calls), cost_units: num(o.cost_units), errors: num(o.errors) };
      }),
      daily_quota: { limit: num(daily.limit), used: num(daily.used), remaining: num(daily.remaining), resets_at: str(daily.resets_at) },
      recent: arr(j.recent).map(function (e) {
        e = obj(e);
        return { operation: str(e.operation), tool_name: str(e.tool_name), status_code: num(e.status_code), cost_units: num(e.cost_units), recorded_at: str(e.recorded_at) };
      }),
    };
  }

  function parseContexts(j) {
    return {
      contexts: arr(obj(j).contexts).map(function (c) {
        c = obj(c);
        return {
          id: str(c.id), vertical: str(c.product_vertical), bankroll: opt(c, 'bankroll_usd'), version: num(c.version),
          sha256: str(c.content_sha256), linked_work_id: str(c.linked_work_id), linked_cve_id: str(c.linked_cve_id),
          has_model: c.has_model === true, model_digest: str(c.model_digest),
          has_verdict: c.has_verdict === true, latest_decision: str(c.latest_decision), updated_at: str(c.updated_at),
        };
      }),
    };
  }

  /** Enriched fields are null when an older backend omits them. */
  function parseFrontier(j) {
    j = obj(j);
    return {
      points: arr(j.points).map(function (p) { p = obj(p); return { f: num(p.f), growth: num(p.expected_log_growth), cvar: num(p.cvar) }; }),
      raw_kelly: num(j.raw_kelly), adjusted_kelly: num(j.adjusted_kelly),
      d_max: num(j.d_max), f_max: num(j.f_max), decision: str(j.decision),
      context_id: str(j.context_id), product_vertical: str(j.product_vertical), model_digest: str(j.model_digest),
      optimal_kelly: opt(j, 'optimal_kelly'), shrink_factor: opt(j, 'shrink_factor'),
      expected_log_growth: opt(j, 'expected_log_growth'), cvar95: opt(j, 'cvar95'),
      approved_budget_usd: opt(j, 'approved_budget_usd'), approved_token_budget: opt(j, 'approved_token_budget'),
      bankroll_usd: opt(j, 'bankroll_usd'), human_approval_usd: opt(j, 'human_approval_usd'),
      binding_constraint: str(j.binding_constraint) || null,
      eps_ruin: opt(j, 'eps_ruin'), ruin_margin: opt(j, 'ruin_margin'), ruin_barrier: opt(j, 'ruin_barrier'),
      skewness: opt(j, 'skewness'), excess_kurtosis: opt(j, 'excess_kurtosis'), rationale_hash: str(j.rationale_hash),
    };
  }

  function parseReliability(j) {
    j = obj(j);
    return {
      method: str(j.method),
      bins: arr(j.bins).map(function (b) {
        b = obj(b);
        return { lo: num(b.lo), hi: num(b.hi), n: num(b.n), mean_pred: num(b.mean_pred), observed: num(b.observed) };
      }),
      ece_raw: num(j.ece_raw, null), ece_calibrated: num(j.ece_calibrated, null),
      brier_raw: num(j.brier_raw, null), brier_calibrated: num(j.brier_calibrated, null),
      n: num(j.n), model_digest: str(j.model_digest),
      context_id: str(j.context_id), product_vertical: str(j.product_vertical), kind: str(j.kind),
      sigma_p2: opt(j, 'sigma_p2'), ood_active: typeof j.ood_active === 'boolean' ? j.ood_active : null,
      ood_distance: opt(j, 'ood_distance'), ood_threshold: opt(j, 'ood_threshold'), n_min: opt(j, 'n_min'),
      base_rate: opt(j, 'base_rate'), posterior_mean: opt(j, 'posterior_mean'), trace_count: opt(j, 'trace_count'),
    };
  }

  /** True when the reliability feed already carries sigma_p2 and the OOD fields. */
  function reliabilityEnriched(r) { return !!r && r.sigma_p2 !== null && r.ood_active !== null; }

  function parseModel(j) {
    j = obj(j);
    var policy = obj(j.policy), metrics = obj(j.metrics), cal = obj(policy.calibrator);
    return {
      digest: str(j.digest), trace_count: num(j.trace_count),
      sigma_p2: num(policy.sigma_p2, null), kind: str(policy.kind),
      calibrator: str(cal.method),
      ood_active: metrics.ood_active === true, ood_distance: num(metrics.ood_distance, null),
      base_rate: num(metrics.base_rate, null),
    };
  }

  function guardOf(mode, net, req) { return mode === 'LOCAL' ? 'LOCAL' : mode === 'DELEGATE' && net >= req ? 'ACCEPT' : 'REJECT'; }

  function normPlan(p) {
    var allocs = arr(p.allocations).map(function (a) {
      a = obj(a);
      return { agent_id: str(a.agent_id), effort: num(a.effort), cost_usd: num(a.cost_usd), rate: num(a.rate_bits_per_s), share_bits: num(a.share_bits) };
    });
    var total = allocs.reduce(function (t, a) { return t + a.share_bits; }, 0);
    allocs.forEach(function (a) { a.share = total > 0 ? a.share_bits / total : 0; });
    var mode = str(p.mode), net = num(p.net_capacity_bits_per_s), req = num(p.c_req_bits_per_s);
    return {
      context_id: str(p.context_id), task_class: str(p.task_class), at: str(p.at), mode: mode, reason: str(p.reason),
      kelly_decision: str(p.kelly_decision), c_req: req, c_self: num(p.c_self_bits_per_s), gross: num(p.gross_capacity_bits_per_s),
      coord_loss: num(p.coordination_loss_bits_per_s), net: net, fanout: num(p.fanout), total_cost: opt(p, 'total_cost_usd'),
      guard: str(p.coord_guard) || guardOf(mode, net, req), allocations: allocs,
    };
  }

  function parseHeatmap(j) {
    j = obj(j);
    return {
      cells: arr(j.cells).map(function (c) {
        c = obj(c);
        var t = obj(c.telemetry);
        return {
          agent_id: str(c.agent_id), task_class: str(c.task_class),
          snr: num(c.snr), bits_per_token: num(c.bits_per_token),
          telemetry: { accuracy: num(t.accuracy), grounding: num(t.grounding), hallucination: num(t.hallucination), retry: num(t.retry), ece: num(t.ece), n: num(t.n) },
          // Channel and allocation fields exist only on cells a delegation plan has touched.
          tier: str(c.tier) || null,
          bandwidth: opt(c, 'bandwidth_tok_per_s'), capacity: opt(c, 'capacity_bits_per_s'),
          rho: opt(c, 'rho_ctx'), queue_depth: opt(c, 'queue_depth'),
          alloc_effort: opt(c, 'allocation_effort'), alloc_share_bits: opt(c, 'allocation_share_bits'),
          alloc_rate: opt(c, 'allocation_rate_bits_per_s'), alloc_cost: opt(c, 'allocation_cost_usd'),
        };
      }),
      latest_plan: j.latest_plan && typeof j.latest_plan === 'object' ? normPlan(j.latest_plan) : null,
    };
  }

  // ---- ledger: raw payload spans + chain verification ----------------------

  function skipWs(t, i) { while (i < t.length && ' \t\r\n'.indexOf(t[i]) >= 0) i++; return i; }
  function skipString(t, i) {
    i++;
    while (i < t.length) {
      if (t[i] === '\\') i += 2;
      else if (t[i] === '"') return i + 1;
      else i++;
    }
    throw new Error('unterminated string');
  }
  function skipValue(t, i) {
    i = skipWs(t, i);
    var c = t[i];
    if (c === '"') return skipString(t, i);
    if (c === '{' || c === '[') {
      var depth = 0;
      for (; i < t.length; i++) {
        var ch = t[i];
        if (ch === '"') { i = skipString(t, i) - 1; continue; }
        if (ch === '{' || ch === '[') depth++;
        else if (ch === '}' || ch === ']') { depth--; if (depth === 0) return i + 1; }
      }
      throw new Error('unterminated value');
    }
    while (i < t.length && ',}] \t\r\n'.indexOf(t[i]) < 0) i++;
    return i;
  }
  /** Iterates the members of the object starting at t[i]; fn(key, start, end). */
  function eachMember(t, i, fn) {
    i = skipWs(t, i);
    if (t[i] !== '{') throw new Error('object expected');
    i = skipWs(t, i + 1);
    while (t[i] !== '}') {
      var kEnd = skipString(t, i);
      var key = JSON.parse(t.slice(i, kEnd));
      i = skipWs(t, kEnd);
      if (t[i] !== ':') throw new Error('colon expected');
      var vStart = skipWs(t, i + 1);
      var vEnd = skipValue(t, vStart);
      fn(key, vStart, vEnd);
      i = skipWs(t, vEnd);
      if (t[i] === ',') i = skipWs(t, i + 1);
    }
  }

  /** Parses the ledger response and keeps each payload's exact source text for hashing. */
  function parseLedgerText(text) {
    var events = [];
    eachMember(text, 0, function (key, s, e) {
      if (key !== 'events' || text[s] !== '[') return;
      var i = skipWs(text, s + 1);
      while (text[i] !== ']') {
        var end = skipValue(text, i);
        var ev = JSON.parse(text.slice(i, end));
        var rawPayload = 'null';
        eachMember(text, i, function (k, ps, pe) { if (k === 'payload') rawPayload = text.slice(ps, pe); });
        events.push({
          tenant_seq: num(ev.tenant_seq), tenant_id: str(ev.tenant_id), context_id: str(ev.context_id),
          kind: str(ev.kind), at: str(ev.at), payload: ev.payload === undefined ? null : ev.payload,
          raw_payload: rawPayload, prev_hash: str(ev.prev_hash), hash: str(ev.hash),
        });
        i = skipWs(text, end);
        if (text[i] === ',') i = skipWs(text, i + 1);
      }
    });
    return { events: events };
  }

  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  async function chainHash(ev, subtle) {
    var head = ev.prev_hash + '|' + ev.tenant_seq + '|' + ev.tenant_id + '|' + ev.context_id + '|' + ev.kind + '|' + ev.at + '|';
    return hex(await subtle.digest('SHA-256', new TextEncoder().encode(head + ev.raw_payload)));
  }

  /**
   * Verifies the retrieved window. Linkage (consecutive tenant_seq values must
   * carry prev_hash == previous hash, and seq 1 must start from 64 zeros) is
   * authoritative. The SHA-256 recompute over the payload text is reported
   * separately, because a store that re-serialises JSON changes those bytes.
   * status: empty | verified | linked | broken.
   */
  async function verifyChain(events, subtle) {
    var sorted = events.slice().sort(function (a, b) { return a.tenant_seq - b.tenant_seq; });
    if (!sorted.length) return { status: 'empty', checked: 0, linkBreaks: [], hashMismatches: [], partial: false };
    var linkBreaks = [], hashMismatches = [], prev = null;
    for (var i = 0; i < sorted.length; i++) {
      var ev = sorted[i];
      if (ev.tenant_seq === 1 && ev.prev_hash !== ZERO_HASH) linkBreaks.push(ev.tenant_seq);
      else if (prev && ev.tenant_seq === prev.tenant_seq + 1 && ev.prev_hash !== prev.hash) linkBreaks.push(ev.tenant_seq);
      else if (prev && ev.tenant_seq === prev.tenant_seq) linkBreaks.push(ev.tenant_seq);
      if (subtle && (await chainHash(ev, subtle)) !== ev.hash) hashMismatches.push(ev.tenant_seq);
      prev = ev;
    }
    var gaps = false;
    for (var j = 1; j < sorted.length; j++) if (sorted[j].tenant_seq !== sorted[j - 1].tenant_seq + 1) gaps = true;
    var status = linkBreaks.length ? 'broken' : hashMismatches.length ? 'linked' : 'verified';
    return { status: status, checked: sorted.length, linkBreaks: linkBreaks, hashMismatches: hashMismatches, partial: sorted[0].tenant_seq !== 1 || gaps };
  }

  // ---- view models ----------------------------------------------------------

  /** Contexts by id, from context.snapshot events (latest snapshot wins). */
  function contextsOf(events) {
    var map = {};
    events.forEach(function (e) {
      if (e.kind !== 'context.snapshot') return;
      var p = obj(e.payload);
      var id = str(p.id) || e.context_id;
      map[id] = { id: id, vertical: str(p.product_vertical), bankroll: num(p.bankroll_usd, null), seq: e.tenant_seq };
    });
    return Object.keys(map).sort().map(function (k) { return map[k]; });
  }

  function verticalOfEvent(e, ctxs) {
    for (var i = 0; i < ctxs.length; i++) if (ctxs[i].id === e.context_id) return ctxs[i].vertical;
    return '';
  }

  function latestOf(events, kind, ctxId) {
    var found = null;
    events.forEach(function (e) {
      if (e.kind === kind && (!ctxId || e.context_id === ctxId) && (!found || e.tenant_seq > found.tenant_seq)) found = e;
    });
    return found;
  }

  /**
   * Gate details for the frontier. The enriched /ui/risk-frontier fields win;
   * the latest kelly.verdict ledger payload fills in only what an older
   * backend left out. `events` may be null when the ledger was not loaded.
   */
  function riskOverlay(events, ctxId, frontier) {
    var ev = events ? latestOf(events, 'kelly.verdict', ctxId) : null;
    var p = ev ? obj(ev.payload) : {};
    var v = obj(p.verdict), params = obj(p.params);
    var minR = null;
    arr(p.outcomes).forEach(function (o) { o = obj(o); if (typeof o.r === 'number' && (minR === null || o.r < minR)) minR = o.r; });
    var ruin = frontier.ruin_barrier;
    if (ruin === null && minR !== null && minR < 0 && typeof params.eps_ruin === 'number') ruin = (1 - params.eps_ruin) / -minR;
    var cvarCap = null;
    if (frontier.d_max > 0) {
      for (var i = 0; i < frontier.points.length; i++) {
        if (frontier.points[i].cvar > frontier.d_max) {
          var a = frontier.points[i - 1], b = frontier.points[i];
          cvarCap = a && b.cvar !== a.cvar ? a.f + (b.f - a.f) * (frontier.d_max - a.cvar) / (b.cvar - a.cvar) : b.f;
          break;
        }
      }
    }
    function pick(feed, ledger) { return feed !== null && feed !== undefined ? feed : (typeof ledger === 'number' ? ledger : null); }
    var enriched = frontier.approved_budget_usd !== null || frontier.binding_constraint !== null;
    return {
      hasVerdict: enriched || !!ev,
      source: enriched ? 'feed' : ev ? 'ledger' : 'none',
      decision: frontier.decision || str(v.decision),
      optimal_kelly: pick(frontier.optimal_kelly, v.optimal_kelly),
      shrink: pick(frontier.shrink_factor, v.shrink_factor),
      binding: frontier.binding_constraint || str(v.binding_constraint) || null,
      budget_usd: pick(frontier.approved_budget_usd, v.approved_budget_usd),
      budget_tokens: pick(frontier.approved_token_budget, v.approved_token_budget),
      bankroll: pick(frontier.bankroll_usd, params.bankroll_usd),
      human_approval_usd: pick(frontier.human_approval_usd, params.human_approval_usd),
      eps_ruin: pick(frontier.eps_ruin, params.eps_ruin),
      ruin_margin: pick(frontier.ruin_margin, v.ruin_margin),
      expected_log_growth: pick(frontier.expected_log_growth, v.expected_log_growth),
      cvar95: pick(frontier.cvar95, v.cvar95),
      skewness: pick(frontier.skewness, v.skewness),
      excess_kurtosis: pick(frontier.excess_kurtosis, v.excess_kurtosis),
      rationale_hash: frontier.rationale_hash || str(v.rationale_hash),
      ruin_barrier: ruin, cvar_cap: cvarCap,
      sigma_p2: typeof params.sigma_p2 === 'number' ? params.sigma_p2 : null,
    };
  }

  /** Fallback only: latest delegation.plan ledger event in the shape of latest_plan. */
  function planOverlay(events) {
    var ev = latestOf(events, 'delegation.plan');
    if (!ev) return null;
    var pl = obj(ev.payload);
    var p = obj(pl.plan);
    return normPlan({
      context_id: ev.context_id, task_class: pl.task_class, at: ev.at, kelly_decision: pl.kelly_decision,
      mode: p.mode, reason: p.reason, c_req_bits_per_s: p.c_req_bits_per_s, c_self_bits_per_s: p.c_self_bits_per_s,
      gross_capacity_bits_per_s: p.gross_capacity_bits_per_s, coordination_loss_bits_per_s: p.coordination_loss_bits_per_s,
      net_capacity_bits_per_s: p.net_capacity_bits_per_s, fanout: p.fanout, total_cost_usd: p.total_cost_usd, allocations: p.allocations,
    });
  }

  // ---- SVG / HTML renderers --------------------------------------------------

  var W = 560, H = 320, PAD = { l: 48, r: 16, t: 14, b: 34 };

  function scale(min, max, a, b) {
    var span = max - min || 1;
    return function (v) { return a + (v - min) / span * (b - a); };
  }
  function f1(x) { return (Math.round(x * 10) / 10).toString(); }
  function axisFrame(xs, ys, xl, yl) {
    var out = '<rect x="' + PAD.l + '" y="' + PAD.t + '" width="' + (W - PAD.l - PAD.r) + '" height="' + (H - PAD.t - PAD.b) + '" fill="none" stroke="var(--border)"/>';
    [0, 0.5, 1].forEach(function (t) {
      var x = PAD.l + t * (W - PAD.l - PAD.r);
      out += '<text x="' + f1(x) + '" y="' + (H - PAD.b + 14) + '" class="ax" text-anchor="middle">' + esc(xs(t)) + '</text>';
      var y = H - PAD.b - t * (H - PAD.t - PAD.b);
      out += '<text x="' + (PAD.l - 6) + '" y="' + f1(y + 3) + '" class="ax" text-anchor="end">' + esc(ys(t)) + '</text>';
    });
    out += '<text x="' + (W / 2) + '" y="' + (H - 4) + '" class="ax" text-anchor="middle">' + esc(xl) + '</text>';
    out += '<text x="12" y="' + (H / 2) + '" class="ax" text-anchor="middle" transform="rotate(-90 12 ' + (H / 2) + ')">' + esc(yl) + '</text>';
    return out;
  }

  function notice(kind, title, body) {
    return '<div class="dp-notice dp-' + esc(kind) + '" role="status"><strong>' + esc(title) + '</strong><span>' + esc(body) + '</span></div>';
  }

  function rateText(rate) {
    var parts = [];
    if (rate && rate.retryAfter !== null && rate.retryAfter !== undefined) parts.push('Retry-After ' + rate.retryAfter + 's');
    if (rate && rate.limit !== null && rate.limit !== undefined) parts.push('limit ' + rate.limit);
    if (rate && rate.remaining !== null && rate.remaining !== undefined) parts.push('remaining ' + rate.remaining);
    if (rate && rate.reset) parts.push('window resets ' + new Date(rate.reset * 1000).toISOString().replace('.000Z', 'Z'));
    return parts.join(' · ');
  }

  /** Shared error panel for every view. */
  function renderError(result, what) {
    var e = result.error || { kind: 'server', message: '' };
    switch (e.kind) {
      case 'not_mounted':
        return notice('muted', 'Decision Plane not available', 'The backend does not serve /api/v1/decision/. Set BOUNTYSTASH_DECISION_TOKENS on the backend and BOUNTYSTASH_API on the Worker. (HTTP ' + result.status + ')');
      case 'unauthorized':
        return notice('warn', 'Tenant token required (401)', 'Missing or invalid bearer token. Enter a tenant token above.');
      case 'forbidden':
        return notice('warn', 'Access denied (403)', 'The token or request origin is not permitted for this tenant.');
      case 'rate_limited':
        var why = e.reason === 'quota' ? 'Daily quota reached' : e.reason === 'rate' ? 'Rate limit reached' : 'Rate limited';
        var extra = rateText(result.rate);
        if (!extra && e.retryAfterBody !== null && e.retryAfterBody !== undefined) extra = 'Retry-After ' + e.retryAfterBody + 's';
        return notice('warn', why + ' (429)', (extra || 'Try again shortly.') + (e.reason === 'quota' ? ' Quota resets at the next UTC midnight.' : ''));
      case 'not_found':
        return notice('muted', 'No data yet', what || 'Nothing recorded for this selection.');
      case 'network':
        return notice('warn', 'Network error', 'The request did not complete.');
      default:
        return notice('warn', 'Request failed', e.message || 'Unexpected response.');
    }
  }

  function verdictBadge(d) {
    var cls = VERDICTS.indexOf(d) >= 0 ? d.toLowerCase().replace(/_/g, '-') : 'none';
    return '<span class="dp-verdict dp-v-' + cls + '">' + esc(d || 'NO VERDICT') + '</span>';
  }

  function kv(rows) {
    return '<dl class="dp-kv">' + rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + r[1] + '</dd></div>'; }).join('') + '</dl>';
  }

  /** Usage & tier strip. */
  function renderUsage(result) {
    if (!result.ok) return renderError(result);
    var u = result.data, d = u.daily_quota;
    var used = d.limit > 0 ? clamp(d.used / d.limit, 0, 1) : 0;
    var tier = TIERS.indexOf(u.tier) >= 0 ? u.tier : 'unknown';
    var level = used >= 1 ? 'full' : used >= 0.8 ? 'high' : 'ok';
    var html = '<div class="dp-usage-head"><span class="dp-tier dp-tier-' + esc(tier) + '">' + esc(tier.toUpperCase()) + '</span>' +
      '<span class="mono">tenant ' + esc(u.tenant_id) + '</span>' +
      '<span class="mono muted">' + esc(u.limits.rps) + ' rps · burst ' + esc(u.limits.burst) + '</span></div>' +
      '<div class="dp-bar dp-bar-' + level + '" role="progressbar" aria-valuemin="0" aria-valuemax="' + esc(d.limit) + '" aria-valuenow="' + esc(d.used) + '" aria-label="Daily quota used"><i style="width:' + f1(used * 100) + '%"></i></div>' +
      '<p class="mono dp-quota-line">' + esc(d.used) + ' / ' + esc(d.limit) + ' units used · <strong>' + esc(d.remaining) + '</strong> remaining · resets ' + esc(d.resets_at || '—') + '</p>';
    if (u.by_operation.length) {
      html += '<table class="dp-table"><thead><tr><th>Operation</th><th>Tool</th><th>Calls</th><th>Units</th><th>Errors</th></tr></thead><tbody>' +
        u.by_operation.map(function (o) {
          return '<tr><td>' + esc(o.operation) + '</td><td>' + esc(o.tool_name || '—') + '</td><td>' + esc(o.calls) + '</td><td>' + esc(o.cost_units) + '</td><td>' + esc(o.errors) + '</td></tr>';
        }).join('') + '</tbody></table>';
    } else {
      html += '<p class="muted mono">No metered calls today.</p>';
    }
    return html;
  }

  /** Risk frontier: expected log-growth against stake fraction. */
  function renderRiskFrontier(frontierRes, overlay, ctx) {
    if (!frontierRes.ok) return renderError(frontierRes, 'No Kelly verdict recorded for this context. Call kelly_evaluate_decision first.');
    var fr = frontierRes.data;
    if (!fr.points.length) return notice('muted', 'Empty frontier', 'The feed returned no points.');
    var xMax = Math.max.apply(null, fr.points.map(function (p) { return p.f; })) || 1;
    var gs = fr.points.map(function (p) { return p.growth; });
    var yMin = Math.min(0, Math.min.apply(null, gs)), yMax = Math.max(0, Math.max.apply(null, gs));
    if (yMax === yMin) yMax = yMin + 1e-9;
    var sx = scale(0, xMax, PAD.l, W - PAD.r), sy = scale(yMin, yMax, H - PAD.b, PAD.t);
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="dp-svg" role="img" aria-label="Expected log-growth versus stake fraction">';
    svg += axisFrame(function (t) { return fx(t * xMax, 2); }, function (t) { return fx(yMin + t * (yMax - yMin), 3); }, 'stake fraction f', 'E[log growth]');
    // shade the region where CVaR exceeds the cap
    if (fr.d_max > 0) {
      var over = null;
      fr.points.forEach(function (p) { if (p.cvar > fr.d_max && over === null) over = p.f; });
      if (over !== null) svg += '<rect x="' + f1(sx(over)) + '" y="' + PAD.t + '" width="' + f1(sx(xMax) - sx(over)) + '" height="' + (H - PAD.t - PAD.b) + '" class="dp-shade"><title>CVaR above cap</title></rect>';
    }
    svg += '<line x1="' + PAD.l + '" x2="' + (W - PAD.r) + '" y1="' + f1(sy(0)) + '" y2="' + f1(sy(0)) + '" class="dp-zero"/>';
    svg += '<polyline fill="none" class="dp-curve" points="' + fr.points.map(function (p) { return f1(sx(p.f)) + ',' + f1(sy(p.growth)); }).join(' ') + '"/>';
    function vline(x, cls, label, row) {
      if (x === null || x === undefined || !isFinite(x) || x < 0 || x > xMax) return '';
      return '<line x1="' + f1(sx(x)) + '" x2="' + f1(sx(x)) + '" y1="' + PAD.t + '" y2="' + (H - PAD.b) + '" class="' + cls + '"/>' +
        '<text x="' + f1(sx(x) + 3) + '" y="' + (PAD.t + 10 + row * 11) + '" class="ax">' + esc(label) + '</text>';
    }
    svg += vline(fr.raw_kelly, 'dp-m-raw', 'raw', 0);
    svg += vline(fr.adjusted_kelly, 'dp-m-adj', 'adjusted', 1);
    svg += vline(fr.f_max, 'dp-m-fmax', 'f_max', 2);
    svg += vline(overlay.ruin_barrier, 'dp-m-ruin', 'ruin', 3);
    svg += vline(overlay.cvar_cap, 'dp-m-cvar', 'cvar cap', 4);
    svg += '</svg>';
    var usd = function (v) { return v === null || v === undefined ? 'n/a' : esc(v.toFixed(2)); };
    var rows = [
      ['Verdict', verdictBadge(overlay.decision || fr.decision)],
      ['Raw Kelly f*', fx(fr.raw_kelly, 4)],
      ['Optimal Kelly', overlay.optimal_kelly === null ? 'n/a' : fx(overlay.optimal_kelly, 4)],
      ['Adjusted Kelly', fx(fr.adjusted_kelly, 4)],
      ['Shrink factor', overlay.shrink === null ? 'n/a' : fx(overlay.shrink, 3)],
      ['Ruin barrier', overlay.ruin_barrier === null ? 'n/a' : fx(overlay.ruin_barrier, 4)],
      ['ε ruin · margin', (overlay.eps_ruin === null ? 'n/a' : fx(overlay.eps_ruin, 3)) + ' · ' + (overlay.ruin_margin === null ? 'n/a' : fx(overlay.ruin_margin, 3))],
      ['CVaR cap (d_max ' + fx(fr.d_max, 3) + ')', overlay.cvar_cap === null ? 'not reached' : fx(overlay.cvar_cap, 4)],
      ['CVaR95', overlay.cvar95 === null ? 'n/a' : fx(overlay.cvar95, 4)],
      ['E[log growth]', overlay.expected_log_growth === null ? 'n/a' : fx(overlay.expected_log_growth, 5)],
      ['Skew · excess kurtosis', (overlay.skewness === null ? 'n/a' : fx(overlay.skewness, 2)) + ' · ' + (overlay.excess_kurtosis === null ? 'n/a' : fx(overlay.excess_kurtosis, 2))],
      ['f_max', fx(fr.f_max, 3)],
      ['Binding constraint', esc(overlay.binding || 'n/a')],
      ['Bankroll USD', usd(overlay.bankroll)],
      ['Human approval above USD', overlay.human_approval_usd ? usd(overlay.human_approval_usd) : overlay.human_approval_usd === 0 ? 'disabled' : 'n/a'],
      ['Approved USD', usd(overlay.budget_usd)],
      ['Approved tokens', overlay.budget_tokens === null ? 'n/a' : esc(overlay.budget_tokens)],
    ];
    if (fr.model_digest) rows.push(['Model SHA-256', '<code class="dp-digest" title="' + esc(fr.model_digest) + '">' + esc(short(fr.model_digest)) + '</code>']);
    if (overlay.rationale_hash) rows.push(['Rationale hash', '<code class="dp-digest" title="' + esc(overlay.rationale_hash) + '">' + esc(short(overlay.rationale_hash)) + '</code>']);
    var legend = '<p class="dp-legend mono"><i class="dp-sw dp-m-raw"></i>raw <i class="dp-sw dp-m-adj"></i>adjusted <i class="dp-sw dp-m-fmax"></i>f_max <i class="dp-sw dp-m-ruin"></i>ruin <i class="dp-sw dp-m-cvar"></i>cvar cap <i class="dp-sw dp-shade-sw"></i>cvar &gt; cap</p>';
    var note = overlay.hasVerdict ? '' : '<p class="muted mono">Verdict details not in the retrieved ledger window; ruin barrier and budgets unavailable.</p>';
    return '<div class="dp-grid">' + svg + kv(rows) + '</div>' + legend + note + renderContextHeader(ctx || (fr.context_id ? { id: fr.context_id, vertical: fr.product_vertical } : null));
  }

  /** Context summary line: vertical, bankroll, version, model/verdict flags, links. */
  function renderContextHeader(c) {
    if (!c) return '';
    var bits = [];
    if (c.vertical) bits.push(esc(c.vertical));
    if (typeof c.bankroll === 'number') bits.push('bankroll ' + esc(c.bankroll.toFixed(2)) + ' USD');
    if (c.version) bits.push('v' + esc(c.version));
    if (c.has_model !== undefined) bits.push(c.has_model ? 'model ✓' : 'no model');
    if (c.has_verdict !== undefined) bits.push(c.has_verdict ? 'verdict ' + esc(c.latest_decision || '✓') : 'no verdict');
    if (c.updated_at) bits.push('updated ' + esc(c.updated_at));
    if (c.linked_work_id) bits.push('work ' + esc(c.linked_work_id));
    if (c.linked_cve_id) bits.push('cve ' + esc(c.linked_cve_id));
    return '<p class="dp-ctx mono muted">context <strong>' + esc(c.id) + '</strong> · ' + bits.join(' · ') + '</p>';
  }

  /** Merges the enriched reliability fields with the /models/{id}/latest fallback. */
  function calibrationModel(r, modelRes) {
    var m = modelRes && modelRes.ok ? modelRes.data : null;
    if (reliabilityEnriched(r)) {
      return { sigma_p2: r.sigma_p2, ood_active: r.ood_active, ood_distance: r.ood_distance, ood_threshold: r.ood_threshold, n_min: r.n_min,
        base_rate: r.base_rate, posterior_mean: r.posterior_mean, trace_count: r.trace_count, kind: r.kind };
    }
    if (!m) return null;
    return { sigma_p2: m.sigma_p2, ood_active: m.ood_active, ood_distance: m.ood_distance, ood_threshold: null, n_min: null,
      base_rate: m.base_rate, posterior_mean: null, trace_count: m.trace_count, kind: m.kind };
  }

  /** Reliability diagram plus calibration metrics. modelRes is only a fallback. */
  function renderCalibration(relRes, modelRes, ctx) {
    if (!relRes.ok) return renderError(relRes, 'No decision model built for this context. Call decision_model_build first.');
    var r = relRes.data;
    var bins = r.bins.filter(function (b) { return b.n > 0; });
    var maxN = Math.max.apply(null, [1].concat(bins.map(function (b) { return b.n; })));
    var sx = scale(0, 1, PAD.l, W - PAD.r), sy = scale(0, 1, H - PAD.b, PAD.t);
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="dp-svg" role="img" aria-label="Reliability diagram">';
    svg += axisFrame(function (t) { return fx(t, 1); }, function (t) { return fx(t, 1); }, 'predicted probability', 'observed frequency');
    svg += '<line x1="' + f1(sx(0)) + '" y1="' + f1(sy(0)) + '" x2="' + f1(sx(1)) + '" y2="' + f1(sy(1)) + '" class="dp-diag"/>';
    if (bins.length) {
      svg += '<polyline fill="none" class="dp-curve" points="' + bins.map(function (b) { return f1(sx(b.mean_pred)) + ',' + f1(sy(b.observed)); }).join(' ') + '"/>';
      bins.forEach(function (b) {
        svg += '<circle cx="' + f1(sx(b.mean_pred)) + '" cy="' + f1(sy(b.observed)) + '" r="' + f1(3 + 6 * Math.sqrt(b.n / maxN)) + '" class="dp-pt"><title>' +
          esc('[' + fx(b.lo, 2) + ', ' + fx(b.hi, 2) + ') n=' + b.n + ' pred ' + fx(b.mean_pred, 3) + ' obs ' + fx(b.observed, 3)) + '</title></circle>';
      });
    }
    svg += '</svg>';
    var m = calibrationModel(r, modelRes);
    var dist = m && m.ood_distance !== null ? ' d=' + fx(m.ood_distance, 2) + (m.ood_threshold !== null ? ' / ' + fx(m.ood_threshold, 2) : '') : '';
    var ood = !m ? 'n/a' : m.ood_active ? '<span class="dp-flag dp-flag-warn">OOD INFLATION ACTIVE</span>' + dist : '<span class="dp-flag">in distribution</span>' + dist;
    var nf = function (v, d) { return v === null || v === undefined ? 'n/a' : fx(v, d); };
    var rows = [
      ['Method', esc(r.method || 'n/a')],
      ['Model kind', esc((m && m.kind) || r.kind || 'n/a')],
      ['Samples n', esc(r.n)],
      ['Traces · n_min', m ? esc(m.trace_count === null ? 'n/a' : m.trace_count) + ' · ' + esc(m.n_min === null ? 'n/a' : m.n_min) : 'n/a'],
      ['Brier raw → cal', fx(r.brier_raw, 4) + ' → ' + fx(r.brier_calibrated, 4)],
      ['ECE raw → cal', fx(r.ece_raw, 4) + ' → ' + fx(r.ece_calibrated, 4)],
      ['Epistemic variance σ²ₚ', m ? nf(m.sigma_p2, 5) : 'n/a'],
      ['OOD', ood],
      ['Base rate · posterior mean', m ? nf(m.base_rate, 3) + ' · ' + nf(m.posterior_mean, 3) : 'n/a'],
      ['Model SHA-256', '<code class="dp-digest" title="' + esc(r.model_digest) + '">' + esc(r.model_digest || 'n/a') + '</code>'],
    ];
    var empty = bins.length ? '' : '<p class="muted mono">The model has no populated reliability bins yet.</p>';
    var missing = !m && modelRes && !modelRes.ok ? '<p class="muted mono">Model details unavailable (' + esc(modelRes.error ? modelRes.error.kind : 'error') + ').</p>' : '';
    return '<div class="dp-grid">' + svg + kv(rows) + '</div><p class="dp-legend mono"><i class="dp-sw dp-diag-sw"></i>y = x (perfect calibration) <i class="dp-sw dp-m-raw"></i>observed per bin (radius ∝ √n)</p>' + empty + missing +
      renderContextHeader(ctx || (r.context_id ? { id: r.context_id, vertical: r.product_vertical } : null));
  }

  function heatColor(v, max) {
    var t = max > 0 ? clamp(v / max, 0, 1) : 0;
    return 'color-mix(in srgb, var(--accent) ' + Math.round(t * 85 + 5) + '%, var(--surface))';
  }

  /**
   * Agents × task classes heatmap; colour is log2(1+SNR). Channel and
   * allocation numbers come from each cell and the top-level latest_plan.
   * `fallbackPlan` (from the ledger) is used only when latest_plan is absent.
   */
  function renderHeatmap(res, fallbackPlan) {
    if (!res.ok) return renderError(res, 'No telemetry recorded yet.');
    var cells = res.data.cells, plan = res.data.latest_plan || fallbackPlan || null;
    if (!cells.length) return notice('muted', 'No agent telemetry', 'Record outcomes with agent telemetry to populate the matrix.');
    var agents = [], classes = [], at = {}, max = 0;
    cells.forEach(function (c) {
      if (agents.indexOf(c.agent_id) < 0) agents.push(c.agent_id);
      if (classes.indexOf(c.task_class) < 0) classes.push(c.task_class);
      at[c.agent_id + '\u0000' + c.task_class] = c;
      max = Math.max(max, c.bits_per_token);
    });
    agents.sort(); classes.sort();
    // Water-filling share per agent: allocation_share_bits of its cells, else the plan's allocation.
    var bits = {}, totalBits = 0;
    cells.forEach(function (c) {
      if (c.alloc_share_bits !== null && bits[c.agent_id] === undefined) { bits[c.agent_id] = c.alloc_share_bits; totalBits += c.alloc_share_bits; }
    });
    var planShare = {};
    if (plan) plan.allocations.forEach(function (a) { planShare[a.agent_id] = a.share; });
    var na = '<span class="muted">n/a</span>';
    var val = function (v, f) { return v === null || v === undefined ? na : esc(f(v)); };
    var head = '<tr><th>Agent</th><th>tier</th>' + classes.map(function (k) { return '<th>' + esc(k) + '</th>'; }).join('') + '<th>B<sub>i</sub> tok/s</th><th>ρ ctx</th><th>queue</th><th>effort</th><th>cost USD</th><th>share</th></tr>';
    var body = agents.map(function (a) {
      var mine = cells.filter(function (c) { return c.agent_id === a; });
      var pickv = function (key) { for (var i = 0; i < mine.length; i++) if (mine[i][key] !== null) return mine[i][key]; return null; };
      var row = '<tr><th scope="row">' + esc(a) + '</th><td>' + val(pickv('tier'), String) + '</td>';
      classes.forEach(function (k) {
        var c = at[a + '\u0000' + k];
        if (!c) { row += '<td class="dp-cell-empty">·</td>'; return; }
        var tip = 'SNR ' + fx(c.snr, 2) + ' · acc ' + fx(c.telemetry.accuracy, 2) + ' · grounding ' + fx(c.telemetry.grounding, 2) + ' · halluc ' + fx(c.telemetry.hallucination, 2) + ' · retry ' + fx(c.telemetry.retry, 2) + ' · ece ' + fx(c.telemetry.ece, 2) + ' · n ' + c.telemetry.n +
          (c.capacity !== null ? ' · C ' + fx(c.capacity, 2) + ' bit/s' : '') +
          (c.alloc_rate !== null ? ' · alloc rate ' + fx(c.alloc_rate, 2) + ' bit/s' : '');
        row += '<td class="dp-cell" style="background:' + heatColor(c.bits_per_token, max) + '" title="' + esc(tip) + '"><b>' + fx(c.bits_per_token, 2) + '</b><small>SNR ' + fx(c.snr, 1) + '</small>' +
          '<small>' + (c.capacity === null ? 'C n/a' : 'C ' + fx(c.capacity, 1)) + '</small></td>';
      });
      var share = bits[a] !== undefined && totalBits > 0 ? bits[a] / totalBits : planShare[a] !== undefined ? planShare[a] : null;
      row += '<td>' + val(pickv('bandwidth'), function (v) { return fx(v, 1); }) + '</td><td>' + val(pickv('rho'), pct) + '</td><td>' + val(pickv('queue_depth'), String) + '</td>' +
        '<td>' + val(pickv('alloc_effort'), function (v) { return fx(v, 2); }) + '</td><td>' + val(pickv('alloc_cost'), function (v) { return fx(v, 2); }) + '</td>' +
        '<td>' + (share === null ? na : '<span class="dp-share"><i style="width:' + f1(share * 100) + '%"></i></span> ' + pct(share)) + '</td></tr>';
      return row;
    }).join('');
    return '<div class="dp-scroll"><table class="dp-table dp-heat"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="muted mono">Cell: log₂(1+SNR) bits per token, SNR = acc·grounding / (halluc+retry+ECE+0.001), and channel capacity C<sub>i,k</sub> in bit/s. Columns after the classes come from recorded delegation plans; n/a means no plan has touched that agent.</p>' + renderPlan(plan);
  }

  function renderPlan(plan) {
    if (!plan) return notice('muted', 'Coordination guard: no delegation plan', 'Run subagent_delegate_plan to see ΔC_coord, shares and fan-out.');
    var cls = plan.guard === 'ACCEPT' ? 'ok' : plan.guard === 'LOCAL' ? 'muted' : 'warn';
    var allocs = plan.allocations.length ? '<table class="dp-table"><thead><tr><th>Agent</th><th>effort w</th><th>rate bit/s</th><th>share bits</th><th>share</th><th>cost USD</th></tr></thead><tbody>' +
      plan.allocations.map(function (a) {
        return '<tr><td>' + esc(a.agent_id) + '</td><td>' + fx(a.effort, 3) + '</td><td>' + fx(a.rate, 2) + '</td><td>' + fx(a.share_bits, 2) + '</td><td>' + pct(a.share) + '</td><td>' + fx(a.cost_usd, 2) + '</td></tr>';
      }).join('') + '</tbody></table>' : '';
    return '<div class="dp-notice dp-' + cls + '"><strong>ΔC_coord guard: ' + esc(plan.guard) + ' (' + esc(plan.mode) + ')</strong>' +
      '<span class="mono">gross ' + fx(plan.gross, 2) + ' − coord ' + fx(plan.coord_loss, 2) + ' = net ' + fx(plan.net, 2) + ' bit/s · required ' + fx(plan.c_req, 2) + ' · self ' + fx(plan.c_self, 2) + ' · fan-out ' + esc(plan.fanout) +
      (plan.total_cost === null ? '' : ' · total cost ' + fx(plan.total_cost, 2) + ' USD') + '</span>' +
      '<span class="mono muted">context ' + esc(plan.context_id || '—') + (plan.task_class ? ' · task class ' + esc(plan.task_class) : '') + (plan.kelly_decision ? ' · Kelly ' + esc(plan.kelly_decision) : '') + (plan.at ? ' · ' + esc(plan.at) : '') + '</span>' +
      (plan.reason ? '<span>' + esc(plan.reason) + '</span>' : '') + '</div>' + allocs;
  }

  function summarize(e) {
    var p = obj(e.payload);
    switch (e.kind) {
      case 'context.snapshot': return (str(p.product_vertical) || 'context') + ' v' + num(p.version) + ' · bankroll ' + fx(num(p.bankroll_usd, null), 0);
      case 'model.built': return 'model ' + short(str(p.digest)) + ' · n=' + num(p.trace_count);
      case 'kelly.verdict': var v = obj(p.verdict); return str(v.decision) + ' · adj ' + fx(num(v.adjusted_kelly, null), 4) + ' · ' + str(v.binding_constraint);
      case 'delegation.plan': return str(obj(p.plan).mode) + ' · ' + str(p.kelly_decision);
      case 'outcome.recorded': return 'score ' + fx(num(p.score, null), 3) + ' · label ' + String(p.label);
      default: return '';
    }
  }

  /** Ledger table; filters are applied here, not on the server. */
  function renderLedger(res, opts) {
    opts = opts || {};
    if (!res.ok) return renderError(res, 'The ledger is empty.');
    var events = res.data.events, ctxs = contextsOf(events);
    var rows = events.filter(function (e) {
      if (opts.vertical && !opts.serverVertical && verticalOfEvent(e, ctxs) !== opts.vertical) return false;
      if (opts.kind && e.kind !== opts.kind) return false;
      if (opts.contextId && e.context_id !== opts.contextId) return false;
      return true;
    }).sort(function (a, b) { return opts.asc ? a.tenant_seq - b.tenant_seq : b.tenant_seq - a.tenant_seq; });
    var chain = opts.chain ? renderChain(opts.chain, { vertical: opts.serverVertical ? opts.vertical : '' }) : '';
    var trunc = res.data.truncated ? '<p class="muted mono">Showing the first ' + events.length + ' events; older pages beyond the read limit are not loaded.</p>' : '';
    if (!events.length) return chain + notice('muted', 'Ledger empty', 'No decision records for this tenant yet.');
    if (!rows.length) return chain + notice('muted', 'No matching records', 'No ledger events match the current filters.');
    var body = rows.map(function (e) {
      var v = verticalOfEvent(e, ctxs);
      return '<tr><td class="mono">' + esc(e.tenant_seq) + '</td><td class="mono">' + esc(e.at) + '</td><td><span class="badge">' + esc(e.kind) + '</span></td><td>' + esc(v || '—') + '</td><td class="mono">' + esc(e.context_id) + '</td><td>' + esc(summarize(e)) + '</td>' +
        '<td class="mono" title="' + esc(e.hash) + '">' + esc(short(e.hash)) + '</td></tr>' +
        '<tr class="dp-detail"><td colspan="7"><details><summary>payload</summary><dl class="dp-kv"><div><dt>prev_hash</dt><dd><code>' + esc(e.prev_hash) + '</code></dd></div><div><dt>hash</dt><dd><code>' + esc(e.hash) + '</code></dd></div></dl><pre>' + esc(JSON.stringify(e.payload, null, 2)) + '</pre></details></td></tr>';
    }).join('');
    return chain + '<div class="dp-scroll"><table class="dp-table dp-ledger"><thead><tr><th>Seq</th><th>At</th><th>Kind</th><th>Vertical</th><th>Context</th><th>Summary</th><th>Hash</th></tr></thead><tbody>' + body + '</tbody></table></div>' + trunc;
  }

  function renderChain(c, o) {
    o = o || {};
    var map = {
      verified: ['ok', 'CHAIN VERIFIED', 'links and SHA-256 recomputed for ' + c.checked + ' records'],
      linked: ['warn', 'CHAIN LINKED', 'prev_hash links are intact for ' + c.checked + ' records; payload digests could not be reproduced from the response text (' + c.hashMismatches.length + ' differ)'],
      broken: ['bad', 'CHAIN BROKEN', 'link break at seq ' + c.linkBreaks.slice(0, 5).join(', ')],
      empty: ['muted', 'NO CHAIN', 'no records'],
    };
    var m = map[c.status] || map.empty;
    return '<div class="dp-notice dp-' + m[0] + '" role="status"><strong>' + m[1] + '</strong><span>' + esc(m[2]) + (o.vertical && c.status !== 'empty' ? ' · filtered to ' + esc(o.vertical) + ': links are checked only between consecutive tenant_seq values, so other verticals\' records are absent by design' : c.partial && c.status !== 'empty' ? ' · window does not start at genesis or has gaps' : '') + '</span></div>';
  }

  return {
    VERTICALS: VERTICALS, KINDS: KINDS, VERDICTS: VERDICTS, TIERS: TIERS, ZERO_HASH: ZERO_HASH,
    esc: esc, classify: classify, rateOf: rateOf, createClient: createClient,
    parseUsage: parseUsage, parseFrontier: parseFrontier, parseReliability: parseReliability,
    parseModel: parseModel, parseHeatmap: parseHeatmap, parseContexts: parseContexts, reliabilityEnriched: reliabilityEnriched,
    calibrationModel: calibrationModel, renderContextHeader: renderContextHeader, renderPlan: renderPlan, parseLedgerText: parseLedgerText,
    chainHash: chainHash, verifyChain: verifyChain,
    contextsOf: contextsOf, riskOverlay: riskOverlay, planOverlay: planOverlay,
    renderError: renderError, renderUsage: renderUsage, renderRiskFrontier: renderRiskFrontier,
    renderCalibration: renderCalibration, renderHeatmap: renderHeatmap, renderLedger: renderLedger,
    renderChain: renderChain,
  };
});
