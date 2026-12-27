(function () {
  'use strict';
  var D = window.DecisionCore;
  var $ = function (id) { return document.getElementById(id); };
  var TOKEN_KEY = 'decisionToken';

  function getToken() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(v) { try { if (v) sessionStorage.setItem(TOKEN_KEY, v); else sessionStorage.removeItem(TOKEN_KEY); } catch (e) {} }

  var client = D.createClient({ fetch: window.fetch.bind(window), getToken: getToken });
  // ledger is cached per vertical key; contexts per vertical key. Feeds load per tab.
  var state = { tab: 'risk', ledgers: {}, contexts: {}, ctx: '' };

  function setHtml(id, html) { $(id).innerHTML = html; }
  function loading(msg) { setHtml('dpView', '<p class="muted mono">' + D.esc(msg) + '</p>'); }

  function fillSelect(sel, items, keep, allLabel) {
    var html = allLabel ? '<option value="">' + D.esc(allLabel) + '</option>' : '';
    items.forEach(function (i) { html += '<option value="' + D.esc(i.value) + '">' + D.esc(i.label) + '</option>'; });
    sel.innerHTML = html;
    if (keep && items.some(function (i) { return i.value === keep; })) sel.value = keep;
    else sel.value = allLabel || !items.length ? '' : items[0].value;
  }

  function vertical() { return $('dpVertical').value || ''; }
  function ctxList() { var r = state.contexts[vertical()]; return r && r.ok ? r.data.contexts : []; }
  function currentCtx() { var id = $('dpContext').value; return ctxList().filter(function (c) { return c.id === id; })[0] || null; }

  function refreshSelectors() {
    fillSelect($('dpVertical'), D.VERTICALS.map(function (v) { return { value: v, label: v }; }), vertical(), 'all');
    fillSelect($('dpContext'), ctxList().map(function (c) {
      return { value: c.id, label: c.id + (c.vertical ? ' · ' + c.vertical : '') + (c.latest_decision ? ' · ' + c.latest_decision : '') };
    }), state.ctx);
    state.ctx = $('dpContext').value || '';
    fillSelect($('dpKind'), D.KINDS.map(function (k) { return { value: k, label: k }; }), $('dpKind').value, 'all');
  }

  async function loadUsage() {
    setHtml('dpUsage', '<p class="muted mono">Loading usage…</p>');
    var r = await client.usage(20);
    setHtml('dpUsage', D.renderUsage(r));
    return r;
  }

  /** The ledger for the active vertical filter, loaded once and verified. */
  async function ledgerFor(v) {
    if (state.ledgers[v]) return state.ledgers[v];
    var r = await client.ledger(10, v);
    var chain = r.ok ? await D.verifyChain(r.data.events, window.crypto && window.crypto.subtle) : null;
    state.ledgers[v] = { res: r, chain: chain };
    return state.ledgers[v];
  }

  /** GET /contexts; an older backend without that route falls back to the ledger. */
  async function loadContexts(v) {
    var r = await client.contexts(v);
    var older = !r.ok && (r.error.kind === 'not_mounted' || r.status === 405);
    if (older) {
      var l = await ledgerFor('');
      if (l.res.ok) {
        var list = D.contextsOf(l.res.data.events).filter(function (c) { return !v || c.vertical === v; });
        r = { ok: true, status: 200, error: null, rate: l.res.rate, data: { contexts: list.map(function (c) {
          return { id: c.id, vertical: c.vertical, bankroll: c.bankroll, version: 0, has_model: undefined, has_verdict: undefined, latest_decision: '', updated_at: '', linked_work_id: '', linked_cve_id: '' };
        }) } };
      }
    }
    state.contexts[v] = r;
    refreshSelectors();
    return r;
  }

  async function render() {
    var tab = state.tab;
    $('dpKindWrap').hidden = $('dpOrderWrap').hidden = tab !== 'ledger';
    $('dpContextWrap').hidden = tab === 'capacity' || tab === 'ledger';
    if (!getToken()) { setHtml('dpView', D.renderError({ status: 401, error: { kind: 'unauthorized' } })); return; }
    var v = vertical();
    if (tab === 'ledger') {
      loading('Loading ledger…');
      var l = await ledgerFor(v);
      setHtml('dpView', D.renderLedger(l.res, { vertical: v, serverVertical: !!v, kind: $('dpKind').value, asc: $('dpOrder').value === 'asc', chain: l.chain }));
      return;
    }
    if (tab === 'capacity') {
      loading('Loading capacity…');
      var h = await client.heatmap();
      var fallback = null;
      if (h.ok && !h.data.latest_plan && h.data.cells.length) {
        var lg = await ledgerFor('');
        fallback = lg.res.ok ? D.planOverlay(lg.res.data.events) : null;
      }
      setHtml('dpView', D.renderHeatmap(h, fallback));
      return;
    }
    if (!state.contexts[v]) { loading('Loading contexts…'); await loadContexts(v); }
    var cr = state.contexts[v];
    if ($('dpContext').value) state.ctx = $('dpContext').value;
    refreshSelectors();
    if (!cr.ok) { setHtml('dpView', D.renderError(cr)); return; }
    var id = $('dpContext').value;
    if (!id) { setHtml('dpView', D.renderError({ error: { kind: 'not_found' } }, 'No contexts for this vertical.')); return; }
    loading('Loading…');
    var ctx = currentCtx();
    if (tab === 'risk') {
      var fr = await client.riskFrontier(id);
      var events = null;
      // The ledger is read only when an older backend left gate details out of the feed.
      if (fr.ok && fr.data.approved_budget_usd === null && fr.data.binding_constraint === null) {
        var lr = await ledgerFor('');
        events = lr.res.ok ? lr.res.data.events : null;
      }
      var ov = fr.ok ? D.riskOverlay(events, id, fr.data) : null;
      setHtml('dpView', D.renderRiskFrontier(fr, ov, ctx) );
    } else {
      var rel = await client.reliability(id);
      var model = null;
      // /models/{id}/latest is a fallback for backends whose reliability feed lacks sigma_p2 / OOD.
      if (rel.ok && !D.reliabilityEnriched(rel.data)) model = await client.latestModel(id);
      setHtml('dpView', D.renderCalibration(rel, model, ctx));
    }
  }

  async function connect() {
    state.ledgers = {}; state.contexts = {};
    var u = await loadUsage();
    if (u.error && (u.error.kind === 'unauthorized' || u.error.kind === 'forbidden' || u.error.kind === 'not_mounted' || u.error.kind === 'rate_limited')) {
      setHtml('dpView', D.renderError(u));
      return;
    }
    await render();
  }

  document.querySelectorAll('.dp-tabs [role=tab]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.tab = b.getAttribute('data-view');
      document.querySelectorAll('.dp-tabs [role=tab]').forEach(function (o) { o.setAttribute('aria-selected', o === b ? 'true' : 'false'); });
      render();
    });
  });
  ['dpVertical', 'dpContext', 'dpKind', 'dpOrder'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      if (id === 'dpVertical') { state.ctx = ''; }
      render();
    });
  });
  $('dpRefresh').addEventListener('click', function () { connect(); });
  $('dpTokenForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = $('dpToken').value.trim();
    $('dpToken').value = '';
    if (v) setToken(v);
    connect();
  });
  $('dpForget').addEventListener('click', function () {
    setToken('');
    state.ledgers = {}; state.contexts = {};
    setHtml('dpUsage', '<p class="muted mono">Waiting for a tenant token.</p>');
    render();
  });

  refreshSelectors();
  if (getToken()) connect(); else render();
})();
