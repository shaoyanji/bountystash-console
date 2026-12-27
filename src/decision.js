(function () {
  'use strict';
  var D = window.DecisionCore;
  var $ = function (id) { return document.getElementById(id); };
  var TOKEN_KEY = 'decisionToken';

  function getToken() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(v) { try { if (v) sessionStorage.setItem(TOKEN_KEY, v); else sessionStorage.removeItem(TOKEN_KEY); } catch (e) {} }

  var client = D.createClient({ fetch: window.fetch.bind(window), getToken: getToken });
  var state = { tab: 'risk', ledger: null, chain: null, cache: {}, ctx: '' };

  function setHtml(id, html) { $(id).innerHTML = html; }
  function loading(msg) { setHtml('dpView', '<p class="muted mono">' + D.esc(msg) + '</p>'); }

  function fillSelect(sel, items, keep, allLabel) {
    var html = allLabel ? '<option value="">' + D.esc(allLabel) + '</option>' : '';
    items.forEach(function (i) { html += '<option value="' + D.esc(i.value) + '">' + D.esc(i.label) + '</option>'; });
    sel.innerHTML = html;
    if (keep && items.some(function (i) { return i.value === keep; })) sel.value = keep;
    else sel.value = allLabel || !items.length ? '' : items[0].value;
  }

  function contexts() {
    var all = state.ledger && state.ledger.ok ? D.contextsOf(state.ledger.data.events) : [];
    var v = $('dpVertical').value;
    return all.filter(function (c) { return !v || c.vertical === v; });
  }

  function refreshSelectors() {
    fillSelect($('dpVertical'), D.VERTICALS.map(function (v) { return { value: v, label: v }; }), $('dpVertical').value, 'all');
    var list = contexts();
    fillSelect($('dpContext'), list.map(function (c) { return { value: c.id, label: c.id + (c.vertical ? ' · ' + c.vertical : '') }; }), state.ctx);
    state.ctx = $('dpContext').value || '';
    fillSelect($('dpKind'), D.KINDS.map(function (k) { return { value: k, label: k }; }), $('dpKind').value, 'all');
  }

  async function loadUsage() {
    setHtml('dpUsage', '<p class="muted mono">Loading usage…</p>');
    var r = await client.usage(20);
    setHtml('dpUsage', D.renderUsage(r));
    return r;
  }

  async function loadLedger() {
    var r = await client.ledger(10);
    state.ledger = r;
    state.chain = null;
    if (r.ok) state.chain = await D.verifyChain(r.data.events, window.crypto && window.crypto.subtle);
    refreshSelectors();
    return r;
  }

  async function render() {
    var tab = state.tab;
    $('dpKindWrap').hidden = $('dpOrderWrap').hidden = tab !== 'ledger';
    $('dpContextWrap').hidden = tab === 'capacity' || tab === 'ledger';
    if (!getToken()) { setHtml('dpView', D.renderError({ status: 401, error: { kind: 'unauthorized' } })); return; }
    if (!state.ledger) { loading('Loading ledger…'); await loadLedger(); }
    if (tab === 'ledger') {
      setHtml('dpView', D.renderLedger(state.ledger, {
        vertical: $('dpVertical').value, kind: $('dpKind').value, asc: $('dpOrder').value === 'asc', chain: state.chain,
      }));
      return;
    }
    if (tab === 'capacity') {
      loading('Loading capacity…');
      var h = await client.heatmap();
      var plan = state.ledger.ok ? D.planOverlay(state.ledger.data.events) : null;
      setHtml('dpView', D.renderHeatmap(h, plan));
      return;
    }
    if (!state.ledger.ok) { setHtml('dpView', D.renderError(state.ledger)); return; }
    var id = $('dpContext').value;
    if (!id) { setHtml('dpView', D.renderError({ error: { kind: 'not_found' } }, 'No contexts in the ledger for this vertical.')); return; }
    loading('Loading…');
    if (tab === 'risk') {
      var fr = await client.riskFrontier(id);
      var ctx = contexts().filter(function (c) { return c.id === id; })[0];
      var ov = fr.ok ? D.riskOverlay(state.ledger.data.events, id, fr.data) : null;
      setHtml('dpView', D.renderRiskFrontier(fr, ov, ctx));
    } else {
      var rel = await client.reliability(id);
      var model = rel.ok ? await client.latestModel(id) : null;
      setHtml('dpView', D.renderCalibration(rel, model));
    }
  }

  async function connect() {
    state.ledger = null;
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
      if (id === 'dpVertical') { refreshSelectors(); }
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
    state.ledger = null;
    setHtml('dpUsage', '<p class="muted mono">Waiting for a tenant token.</p>');
    render();
  });

  refreshSelectors();
  if (getToken()) connect(); else render();
})();
