(() => {
  'use strict';
  const LS_KEY = 'rff_state_v4';
  const DB = 1;            // always db1
  const PREFIX = 'form:';  // form keys
  // enum PaymentRequisiteType (without the PAYMENT_REQUISITE_TYPE_ prefix). Unknown values are shown as numbers.
  const PR_NAMES = {
    0: 'UNSPECIFIED', 1: 'BANK_ACCOUNT', 2: 'BANK', 3: 'CREDIT_CARD', 4: 'EMAIL', 5: 'IDENTIFICATION',
    6: 'PHONE', 7: 'VOUCHER', 8: 'WALLET', 9: 'TAX', 10: 'UNKNOWN'
  };
  const prName = p => (PR_NAMES[p] !== undefined ? PR_NAMES[p] : String(p));

  // ---------- state ----------
  // req / pr / ne: { name: 'in' | 'out' } — click cycles off → in (green) → out (red) → off
  const def = { server: '', text: '', req: {}, reqEmpty: false, pr: {}, flags: {}, ne: {}, vo: {} };
  let st = Object.assign({}, def, load());
  ['req', 'pr', 'ne', 'flags', 'vo'].forEach(k => { if (!st[k] || typeof st[k] !== 'object' || Array.isArray(st[k])) st[k] = {}; });
  if (!st.server) { try { const old = JSON.parse(localStorage.getItem('rff_state_v3')); if (old && old.server) st.server = old.server; } catch (e) {} }
  // several Redis Commanders, each with a name: st.servers = [{ name, url }], st.cur = index of the active one
  const hostOf = u => { try { return new URL(/^https?:\/\//.test(u) ? u : 'https://' + u).hostname; } catch (e) { return u || ''; } };
  if (!Array.isArray(st.servers)) st.servers = st.server ? [{ name: hostOf(st.server), url: st.server }] : [];
  delete st.server;
  if (!(st.cur >= 0 && st.cur < st.servers.length)) st.cur = 0;
  const cur = () => st.servers[st.cur] || { name: '', url: '' };
  const srvName = s => (s.name || '').trim() || hostOf(s.url) || 'unnamed';
  const cache = {};   // url → loaded data, so switching back is instant
  let data = [];
  let meta = { req: [], pr: [], flags: [], objKeys: [], vo: [], hasFields: false };   // flags: [{ path: 'behavior.isBlank', label: 'isBlank' }, ...]
  let selected = null;
  let conn = '';

  function load() { try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch (e) { return {}; } }
  function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) {} }
  function base() { let s = (cur().url || '').trim(); if (!s) return ''; if (!/^https?:\/\//.test(s)) s = 'https://' + s; return s.replace(/\/*$/, '/'); }
  // host permission for the given Redis Commander URL (requested once, when the URL is entered)
  const originPattern = () => { try { return new URL(base()).origin + '/*'; } catch (e) { return ''; } };
  const hasAccess = () => chrome.permissions.contains({ origins: [originPattern()] });
  const askAccess = async () => {
    try { return await chrome.permissions.request({ origins: [originPattern()] }); }
    catch (e) { return false; }   // DevTools panel may not be allowed to show the permission prompt
  };
  // opened as a DevTools tab (devtools.js) or as a normal browser tab
  const PANEL = new URLSearchParams(location.search).has('panel');
  if (PANEL) {
    const theme = new URLSearchParams(location.search).get('theme');
    document.body.classList.add('panel', theme === 'dark' ? 'dark' : 'light');
  }
  function openTab() {
    const url = new URL('app.html', location.href).href;
    if (chrome.tabs && chrome.tabs.create) chrome.tabs.create({ url }); else window.open(url, '_blank');
  }

  // ---------- api (Redis Commander) ----------
  // Requests go through the extension's service worker: inside DevTools this page is an embedded frame,
  // and Chrome does not send the Redis Commander login cookies from there ("Failed to fetch").
  async function fetchText(url) {
    let res = null;
    try { res = await chrome.runtime.sendMessage({ type: 'redis-fetch', url }); } catch (e) {}
    if (res) return res;
    const r = await fetch(url, { credentials: 'include' });   // fallback: no service worker
    return { ok: r.ok, status: r.status, url: r.url, redirected: r.redirected, text: await r.text() };
  }
  async function api(path) {
    const url = base() + path;
    const r = await fetchText(url);
    if (r.error) throw new Error(r.error + ' — ' + url);
    const moved = r.redirected && r.url && new URL(r.url).origin !== new URL(url).origin;
    if (moved) throw new Error('redirected to ' + r.url + ' — open Redis Commander in this browser and log in');
    if (!r.ok) throw new Error(r.status + ' ' + path);
    try { return JSON.parse(r.text); }
    catch (e) { throw new Error('not JSON from ' + path + ' (login page?) — open Redis Commander in this browser and log in'); }
  }
  async function findDb() {
    const j = await api('connections');
    const c = (j.connections || []).find(c => c.options && Number(c.options.db) === DB);
    if (!c) throw new Error('db' + DB + ' not found in Redis Commander');
    return c.conId;
  }
  async function listKeys() {
    const j = await api('apiv2/keystree/' + encodeURIComponent(conn) + '/' + encodeURIComponent(PREFIX) + '?absolute=false');
    return (j.data || []).filter(d => d.rel !== 'folder' && !d.children).map(d => d.keyName);
  }
  async function getKey(key) {
    const j = await api('apiv2/key/' + encodeURIComponent(conn) + '/' + encodeURIComponent(key));
    return j.value;
  }
  async function pool(items, n, fn) {
    const out = new Array(items.length); let i = 0;
    await Promise.all(Array.from({ length: n }, async () => {
      while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
    }));
    return out;
  }

  // ---------- helpers ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
  const reqKeys = v => Object.keys(v.requisites || {});
  const boolHtml = v => (typeof v === 'boolean' ? `<span class="b-${v}">${v}</span>` : `<span class="muted">${v === undefined ? '—' : esc(v)}</span>`);
  const isEmptyVal = x => (Array.isArray(x) ? !x.length : !Object.keys(x).length);
  // for every key in the JSON that holds an object/array: was it ever empty / ever non-empty in this form
  function objKeyStats(v) {
    const nonEmpty = new Set(), empty = new Set();
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      const arr = Array.isArray(o);
      for (const k of Object.keys(o)) {
        const x = o[k];
        if (!arr && x && typeof x === 'object') (isEmptyVal(x) ? empty : nonEmpty).add(k);
        walk(x);
      }
    })(v);
    return { nonEmpty, empty };
  }
  // every field that has "viewOptions": { isHiddenField, isSecured, predefinedValue, ... }
  // → [{ req: 'wallet', field: 'walletType', opts: {...} }]
  function viewFields(v) {
    const out = [];
    (function walk(o, path) {
      if (!o || typeof o !== 'object') return;
      if (!Array.isArray(o) && o.viewOptions && typeof o.viewOptions === 'object') {
        const i = path.indexOf('requisites');
        out.push({ req: i >= 0 ? path[i + 1] : '', field: path[path.length - 1], opts: o.viewOptions });
      }
      for (const k of Object.keys(o)) if (k !== 'viewOptions') walk(o[k], path.concat(k));
    })(v, []);
    return out;
  }
  const PREDEF = 'predefinedValue';
  // viewOptions keys that are "on" somewhere in the form: boolean keys that are true + predefinedValue if present
  function voKeys(fields) {
    const on = new Set();
    fields.forEach(f => Object.keys(f.opts).forEach(k => {
      if (f.opts[k] === true) on.add(k);
      if (k === PREDEF && f.opts[k] !== undefined && f.opts[k] !== '') on.add(PREDEF);
    }));
    return on;
  }
  // fields worth showing in the table: hidden ones and those with a predefined value
  const shownFields = d => d.fields.filter(f => f.opts.isHiddenField || f.opts[PREDEF] !== undefined);
  const fieldLabel = f => f.field + (f.opts[PREDEF] !== undefined ? ' = ' + f.opts[PREDEF] : '');

  // boolean fields inside behavior (isBlank, ...) and at top level (isNoAmount, ...) are picked up automatically
  function boolPaths(v) {
    const out = [];
    Object.keys(v.behavior || {}).forEach(k => { if (typeof v.behavior[k] === 'boolean') out.push('behavior.' + k); });
    Object.keys(v).forEach(k => { if (typeof v[k] === 'boolean') out.push(k); });
    return out;
  }

  // ---------- JSON query ----------
  // Terms separated by ";" must all match:
  //   text                 raw JSON contains text (spaces after : and , are ignored)
  //   !text                raw JSON does not contain text
  //   "key": value         some "key" anywhere equals value      (value: {} [] true 8 "x" or bare word)
  //   "key": not value     some "key" anywhere is not equal to value   (also: key != value)
  //   !"key": value        no "key" anywhere equals value
  const norm = s => s.toLowerCase().replace(/\s*([:,])\s*/g, '$1');
  function parseVal(s) { s = s.trim(); try { return JSON.parse(s); } catch (e) { return /^[\w.@+-]+$/.test(s) ? s : undefined; } }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b) || (typeof a !== 'object' && typeof b !== 'object' && String(a).toLowerCase() === String(b).toLowerCase());
  function valuesOf(v, key) {
    const out = [];
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      for (const k of Object.keys(o)) { if (!Array.isArray(o) && k === key) out.push(o[k]); walk(o[k]); }
    })(v);
    return out;
  }
  function compileTerm(t) {
    let neg = false;
    t = t.trim(); if (!t) return null;
    if (t[0] === '!') { neg = true; t = t.slice(1).trim(); }
    const m = t.match(/^"?([\w$.-]+)"?\s*(?:(!=)|:\s*(not)\s+|[:=])\s*([\s\S]+)$/i);
    if (m) {
      const key = m[1], not = !!(m[2] || m[3]), val = parseVal(m[4]);
      if (val !== undefined) {
        const test = d => valuesOf(d.v, key).some(x => (not ? !same(x, val) : same(x, val)));
        return neg ? d => !test(d) : test;
      }
    }
    const needle = norm(t);
    return neg ? d => !d.norm.includes(needle) : d => d.norm.includes(needle);
  }
  let qText = null, qFns = [];
  function query() {
    if (qText !== st.text) { qText = st.text; qFns = (st.text || '').split(';').map(compileTerm).filter(Boolean); }
    return qFns;
  }

  // ---------- filtering ----------
  function filtered() {
    const q = query();
    return data.filter(d => {
      const v = d.v, have = reqKeys(v);
      if (!q.every(fn => fn(d))) return false;
      if (st.chg === 'new' && !d.isNew) return false;
      if (st.chg === 'changed' && !d.changed) return false;
      for (const k in st.req) if (have.includes(k) !== (st.req[k] === 'in')) return false;      // ✓ must have / ✕ must not have
      const prIn = Object.keys(st.pr).filter(p => st.pr[p] === 'in'), pv = String(v.paymentRequisite);
      if (prIn.length && !prIn.includes(pv)) return false;                                       // ✓ any of the green ones
      if (st.pr[pv] === 'out') return false;                                                    // ✕ excluded
      for (const k in st.ne) if (d.nonEmpty.has(k) !== (st.ne[k] === 'in')) return false;       // ✓ filled / ✕ empty or missing
      for (const k in st.vo) if (d.vo.has(k) !== (st.vo[k] === 'in')) return false;             // ✓ some field has it / ✕ none
      if (st.reqEmpty && have.length) return false;           // "requisites": {}
      for (const p in st.flags) if (String(getPath(v, p)) !== st.flags[p]) return false;
      return true;
    });
  }
  const count = pred => data.filter(d => pred(d.v)).length;

  // ---------- events ----------
  // button / Enter is a user gesture, so the host permission can be requested here
  async function connect() {
    save(); updateLink();
    if (!base()) { openSrvBox(); return showMsg('Add a Redis Commander: a name and its URL.'); }
    if (!(await hasAccess()) && !(await askAccess())) {
      if (PANEL) return showMsg('Access to this URL is required. Open the filter in a tab, click Connect and allow access once, then come back here.', true);
      return showMsg('Access to this URL is required to load data.');
    }
    loadAll();
  }
  $('reload').onclick = connect;
  function showMsg(t, withTabBtn) {
    $('list').innerHTML = `<div class="msg">${esc(t)}${withTabBtn ? '<br><br><button id="openTab">Open in tab ↗</button>' : ''}</div>`;
    $('cnt').textContent = '—';
    if (withTabBtn) $('openTab').onclick = openTab;
  }
  $('text').addEventListener('input', () => { st.text = $('text').value; save(); renderList(); updateToggle(); });
  $('auto').checked = st.auto !== false;
  $('auto').onchange = e => { st.auto = e.target.checked; save(); };
  $('reset').onclick = () => {
    Object.assign(st, { text: '', req: {}, reqEmpty: false, pr: {}, flags: {}, ne: {}, vo: {}, chg: '' });
    save(); renderFilters(); renderChanges(); renderList();
  };
  $('copy').onclick = () => navigator.clipboard.writeText(filtered().map(d => d.name).join('\n')).then(() => flash('Copied'));
  $('copyJson').onclick = () => {
    const d = data.find(x => x.name === selected); if (!d) return;
    navigator.clipboard.writeText(d.v.__invalid ? d.raw : JSON.stringify(d.v, null, 2)).then(() => flash('JSON copied'));
  };
  $('expandAll').onclick = () => document.querySelectorAll('#json details').forEach(x => (x.open = true));
  $('collapseAll').onclick = () => document.querySelectorAll('#json details').forEach((x, i) => (x.open = i === 0));
  $('csv').onclick = () => {
    const head = ['tile', 'requisites', 'hidden_requisites', 'paymentRequisite', 'hidden_or_predefined_fields'].concat(meta.flags.map(f => f.label));
    const rows = [head].concat(filtered().map(d => {
      const r = d.v.requisites || {};
      return [d.name,
        Object.keys(r).filter(k => !(r[k] && r[k].hidden)).join(' '),
        Object.keys(r).filter(k => r[k] && r[k].hidden).join(' '),
        prName(d.v.paymentRequisite),
        shownFields(d).map(f => f.req + '.' + fieldLabel(f) + (f.opts.isHiddenField ? ' (hidden)' : '')).join('; ')].concat(meta.flags.map(f => getPath(d.v, f.path)));
    }));
    const csv = '﻿' + rows.map(r => r.map(c => '"' + String(c === undefined ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'forms.csv'; a.click();
  };

  function flash(t) { const c = $('cnt'); const o = c.textContent; c.textContent = t; setTimeout(() => (c.textContent = o), 900); }
  function updateLink() { const b = base(); $('openRc').href = b || '#'; $('openRc').hidden = !b; document.title = (st.servers.length > 1 ? srvName(cur()) + ' · ' : '') + 'Redis Forms'; }

  // ---------- load ----------
  let loading = false;
  // ---------- what's new since "Seen" ----------
  // st.seen[url] = { tile: hash of its JSON } — the baseline; on the very first load of a Redis it is the current state
  const hash = str => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
  let gone = [];
  function markChanges(url) {
    if (!st.seen || typeof st.seen !== 'object') st.seen = {};
    if (!st.seen[url]) { st.seen[url] = {}; data.forEach(d => (st.seen[url][d.name] = d.hash)); save(); }
    const b = st.seen[url];
    data.forEach(d => { d.isNew = !(d.name in b); d.changed = !d.isNew && b[d.name] !== d.hash; });
    const have = new Set(data.map(d => d.name));
    gone = Object.keys(b).filter(n => !have.has(n));
  }
  function renderChanges() {
    const nNew = data.filter(d => d.isNew).length, nCh = data.filter(d => d.changed).length;
    if (!nNew && !nCh && st.chg) st.chg = '';
    $('chg').innerHTML = (nNew ? `<span class="chg new ${st.chg === 'new' ? 'on' : ''}" data-c="new" title="Tiles that appeared since you clicked Seen — click to show only them">NEW ${nNew}</span>` : '') +
      (nCh ? `<span class="chg changed ${st.chg === 'changed' ? 'on' : ''}" data-c="changed" title="Tiles whose JSON changed since you clicked Seen — click to show only them">changed ${nCh}</span>` : '') +
      (gone.length ? `<span class="chg gone" title="${esc(gone.join(', '))}">removed ${gone.length}</span>` : '') +
      (nNew || nCh || gone.length ? '<button id="seen" title="Remember the current state: NEW / changed marks are cleared">✓ Seen</button>' : '');
    document.querySelectorAll('#chg .chg[data-c]').forEach(el => el.onclick = () => { st.chg = st.chg === el.dataset.c ? '' : el.dataset.c; save(); renderChanges(); renderList(); });
    if ($('seen')) $('seen').onclick = () => {
      const url = base(); st.seen[url] = {}; data.forEach(d => (st.seen[url][d.name] = d.hash));
      st.chg = ''; save(); markChanges(url); renderChanges(); renderList();
    };
  }

  // auto refresh: every 5 minutes while the page is visible, without the "Loading…" screen
  const AUTO_MS = 5 * 60 * 1000;
  setInterval(() => { if (st.auto !== false && !document.hidden && base() && data.length) loadAll(true); }, AUTO_MS);

  async function loadAll(silent) {
    if (loading) return; loading = true;
    if (!silent) $('list').innerHTML = '<div class="msg">Loading…</div>';
    const url = base();
    try {
      conn = await findDb();
      const names = await listKeys();
      data = await pool(names, 8, async n => {
        const raw = await getKey(PREFIX + n);
        let v; try { v = JSON.parse(raw); } catch (e) { v = { __invalid: true }; }
        const s = objKeyStats(v), fields = viewFields(v);
        return { name: n, v, raw: String(raw), norm: norm(String(raw)), hash: hash(String(raw)), nonEmpty: s.nonEmpty, empty: s.empty, fields, vo: voKeys(fields) };
      });
      if (url !== base()) { loading = false; return loadAll(); }   // switched to another Redis while loading
      cache[url] = data;
      markChanges(url);
      buildMeta(); renderFilters(); renderChanges(); renderList();
      if (silent) flash('Updated ' + new Date().toTimeString().slice(0, 5));
      if (selected) showJson(selected);
    } catch (e) {
      if (url !== base()) { loading = false; return loadAll(); }
      if (silent) return flash('Auto refresh failed');
      $('list').innerHTML = `<div class="err">Failed to load data: ${esc(e.message)}<br><span class="muted">Check the Redis Commander URL above and your network access (VPN).</span></div>`;
    } finally { loading = false; }
  }

  function buildMeta() {
    const req = {}, pr = {}, flags = {}, objKeys = {}, vo = {};
    data.forEach(d => d.vo.forEach(k => (vo[k] = 1)));
    meta.vo = Object.keys(vo).sort((a, b) => (a === PREDEF) - (b === PREDEF) || a.localeCompare(b));
    meta.hasFields = data.some(d => shownFields(d).length);
    data.forEach(d => { d.empty.forEach(k => (objKeys[k] = 1)); d.nonEmpty.forEach(k => (objKeys[k] = 1)); });
    data.forEach(({ v }) => {
      reqKeys(v).forEach(k => (req[k] = 1));
      if (v.paymentRequisite !== undefined) pr[v.paymentRequisite] = 1;
      boolPaths(v).forEach(p => (flags[p] = 1));
    });
    meta.req = Object.keys(req).sort();
    meta.pr = Object.keys(pr).sort((a, b) => a - b);
    meta.flags = Object.keys(flags)
      .sort((a, b) => (a.startsWith('behavior.') === b.startsWith('behavior.') ? a.localeCompare(b) : a.startsWith('behavior.') ? -1 : 1))
      .map(p => ({ path: p, label: p.replace(/^behavior\./, '') }));
    meta.objKeys = Object.keys(objKeys).filter(k => k !== 'requisites').sort();   // keys that hold an object/array
    // drop saved filters that no longer exist in the data
    Object.keys(st.req).forEach(k => { if (!req[k]) delete st.req[k]; });
    Object.keys(st.pr).forEach(p => { if (pr[p] === undefined) delete st.pr[p]; });
    Object.keys(st.ne).forEach(k => { if (!objKeys[k]) delete st.ne[k]; });
    Object.keys(st.flags).forEach(p => { if (!flags[p]) delete st.flags[p]; });
    Object.keys(st.vo).forEach(k => { if (!vo[k]) delete st.vo[k]; });
    save();
  }

  // ---------- render ----------
  function renderFilters() {
    $('text').value = st.text;
    updateToggle();

    const cycle = (obj, k) => { if (!obj[k]) obj[k] = 'in'; else if (obj[k] === 'in') obj[k] = 'out'; else delete obj[k]; };
    const mark = state => (state === 'in' ? '✓ ' : state === 'out' ? '✕ ' : '');
    const rerender = () => { save(); renderFilters(); renderList(); };

    // requisites: multi-select dropdown, each item off → ✓ must have → ✕ must not have → off
    msDrop('req', meta.req.map(k => ({ k, label: k, state: st.req[k] || '', count: count(v => reqKeys(v).includes(k)) }))
      .concat([{ k: '__empty', label: '{} no requisites', state: st.reqEmpty ? 'on' : '', count: count(v => !reqKeys(v).length), title: '"requisites": {}' }]),
      k => { if (k === '__empty') st.reqEmpty = !st.reqEmpty; else cycle(st.req, k); rerender(); },
      () => { st.req = {}; st.reqEmpty = false; rerender(); });

    // paymentRequisite: ✓ = one of the green values, ✕ = not this value
    msDrop('pr', meta.pr.map(p => ({ k: p, label: prName(p), title: p, state: st.pr[p] || '', count: count(v => String(v.paymentRequisite) === p) })),
      k => { cycle(st.pr, k); rerender(); },
      () => { st.pr = {}; rerender(); });

    // not empty: keys picked from "+ key"; ✓ = has a non-empty value somewhere, ✕ = empty or missing; × removes the key
    const filled = k => data.filter(d => d.nonEmpty.has(k)).length;
    $('ne').innerHTML = Object.keys(st.ne).map(k => {
      const s = st.ne[k], n = s === 'in' ? filled(k) : data.length - filled(k);
      return `<span class="chip ${s}" data-k="${esc(k)}" title="${s === 'in' ? 'not empty' : 'empty or missing'} — click to switch">${mark(s)}${esc(k)}<small>${n}</small><span class="del" data-del="${esc(k)}" title="remove">×</span></span>`;
    }).join('');
    document.querySelectorAll('#ne .chip').forEach(el => el.onclick = e => {
      const k = el.dataset.k;
      if (e.target.dataset.del) delete st.ne[k]; else st.ne[k] = st.ne[k] === 'in' ? 'out' : 'in';
      rerender();
    });
    const rest = meta.objKeys.filter(k => !st.ne[k]);
    $('neAdd').innerHTML = `<option value="">${Object.keys(st.ne).length ? '+ another key' : '+ key'}</option>` +
      rest.map(k => `<option value="${esc(k)}">${esc(k)} — filled in ${filled(k)}</option>`).join('');
    $('neAdd').hidden = !rest.length;
    $('neAdd').onchange = e => { const k = e.target.value; if (!k) return; st.ne[k] = 'in'; rerender(); };

    // viewOptions: isHiddenField / isSecured / predefinedValue ... — ✓ some field in the form has it, ✕ no field has it
    $('voRow').hidden = !meta.vo.length;
    msDrop('vo', meta.vo.map(k => {
      const n = data.filter(d => d.vo.has(k)).length;
      return { k, label: k, state: st.vo[k] || '', count: n,
        title: k === PREDEF ? 'some field has viewOptions.predefinedValue' : 'some field has viewOptions.' + k + ': true' };
    }), k => { cycle(st.vo, k); rerender(); }, () => { st.vo = {}; rerender(); });

    // isBlank, isNoAmount, ... — one row each, true / false only; clicking the active value clears it
    $('flags').innerHTML = meta.flags.map(({ path, label }) => {
      const cur = st.flags[path];
      const opts = ['true', 'false'].map(val =>
        `<span class="${cur === val ? 'on' : ''}" data-f="${esc(path)}" data-v="${val}">${val}<small>${count(v => String(getPath(v, path)) === val)}</small></span>`).join('');
      return `<div class="frow"><label title="${esc(path)}">${esc(label)}</label><div class="row"><span class="seg">${opts}</span></div></div>`;
    }).join('');
    document.querySelectorAll('#flags .seg span').forEach(el => el.onclick = () => {
      const f = el.dataset.f, val = el.dataset.v;
      if (st.flags[f] === val) delete st.flags[f]; else st.flags[f] = val;
      save(); renderFilters(); renderList();
    });
  }

  function renderList() {
    const rows = filtered();
    $('cnt').textContent = `${rows.length} of ${data.length}`;
    if (!rows.length) { $('list').innerHTML = '<div class="msg">Nothing found</div>'; return; }
    const head = ['tile', 'requisites', 'paymentRequisite'].concat(meta.hasFields ? ['hidden / predefined'] : [], meta.flags.map(f => f.label));
    $('list').innerHTML = `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
      rows.map(d => {
        const r = d.v.requisites || {};
        const rq = Object.keys(r).map(k => {
          const h = r[k] && r[k].hidden;
          return `<span class="rq ${h ? 'h' : ''}" title="hidden: ${!!h}">${esc(k)}</span>`;
        }).join('') || '<span class="muted">{}</span>';
        const flags = meta.flags.map(f => `<td>${boolHtml(getPath(d.v, f.path))}</td>`).join('');
        const fl = !meta.hasFields ? '' : `<td class="fds">${shownFields(d).map(f =>
          `<span class="fd ${f.opts.isHiddenField ? 'h' : ''}" title="${esc(f.req + '.' + f.field)}${f.opts.isHiddenField ? ' · isHiddenField' : ''}${f.opts[PREDEF] !== undefined ? ' · predefinedValue: ' + esc(JSON.stringify(f.opts[PREDEF])) : ''}">${esc(fieldLabel(f))}</span>`).join('') || '<span class="muted">—</span>'}</td>`;
        return `<tr class="r ${selected === d.name ? 'sel' : ''}" data-n="${esc(d.name)}"><td class="n">${esc(d.name)}${d.isNew ? '<span class="tb new">NEW</span>' : d.changed ? '<span class="tb changed">changed</span>' : ''}</td><td class="rqs">${rq}</td><td title="${esc(d.v.paymentRequisite)}">${esc(prName(d.v.paymentRequisite))}</td>${fl}${flags}</tr>`;
      }).join('')}</tbody></table>`;
    document.querySelectorAll('tr.r').forEach(tr => tr.onclick = () => {
      selected = tr.dataset.n;
      document.querySelectorAll('tr.sel').forEach(x => x.classList.remove('sel'));
      tr.classList.add('sel');
      showJson(selected);
    });
  }

  function showJson(name) {
    const d = data.find(x => x.name === name); if (!d) return;
    $('jsonTitle').textContent = PREFIX + name;
    $('jsonBtns').hidden = false;
    $('json').innerHTML = d.v.__invalid ? `<span class="j-str">${esc(d.raw)}</span>` : jsonTree(d.v, null, 0, true);
  }

  // JSON tree: objects/arrays are collapsible (<details>), values are color-coded.
  function jsonTree(v, key, depth, last) {
    const comma = last ? '' : '<span class="j-p">,</span>';
    const k = key === null ? '' : `<span class="j-key">${esc(JSON.stringify(key))}</span><span class="j-p">: </span>`;
    if (v !== null && typeof v === 'object') {
      const arr = Array.isArray(v);
      const entries = arr ? v.map((x, i) => [i, x]) : Object.entries(v);
      const [o, c] = arr ? ['[', ']'] : ['{', '}'];
      if (!entries.length) return `<div class="leaf">${k}<span class="j-p">${o}${c}</span>${comma}</div>`;
      const n = entries.length + (arr ? (entries.length === 1 ? ' item' : ' items') : (entries.length === 1 ? ' key' : ' keys'));
      const kids = entries.map(([kk, x], i) => jsonTree(x, arr ? null : kk, depth + 1, i === entries.length - 1)).join('');
      return `<details${depth < 3 ? ' open' : ''}><summary>${k}<span class="j-p">${o}</span><span class="close"><span class="j-p"> … ${c}</span><span class="j-cnt">${n}</span>${comma}</span></summary><div class="kids">${kids}</div><div class="end j-p">${c}${comma}</div></details>`;
    }
    let val;
    if (typeof v === 'string') val = `<span class="j-str">${esc(JSON.stringify(v))}</span>`;
    else if (typeof v === 'number') val = `<span class="j-num">${v}</span>`;
    else if (typeof v === 'boolean') val = `<span class="j-${v}">${v}</span>`;
    else val = `<span class="j-null">null</span>`;
    return `<div class="leaf">${k}${val}${comma}</div>`;
  }

  // ---------- multi-select dropdown ----------
  // Button shows "All" or the picked values; the list opens in a floating popover (not clipped by the filters box).
  // Item click: off → ✓ include → ✕ exclude → off ("on" for plain toggles). "All" clears the filter.
  const drops = {};
  let openDrop = null;
  const pop = document.createElement('div');
  pop.className = 'ms-pop'; pop.hidden = true; document.body.appendChild(pop);
  const markOf = s => (s === 'in' ? '✓' : s === 'out' ? '✕' : s === 'on' ? '●' : '');
  function msDrop(id, items, onPick, onAll) {
    drops[id] = { items, onPick, onAll };
    const sel = items.filter(i => i.state);
    $(id).innerHTML = `<button type="button" class="ms-btn ${openDrop === id ? 'open' : ''}">${
      sel.length ? sel.map(i => `<span class="ms-t ${i.state}">${markOf(i.state)} ${esc(i.label)}</span>`).join('') : '<span class="ms-all">All</span>'
    }<span class="ms-car">▾</span></button>`;
    $(id).firstChild.onclick = e => { e.stopPropagation(); openDrop === id ? closeDrop() : showDrop(id); };
    if (openDrop === id) showDrop(id);
  }
  function showDrop(id) {
    if (openDrop && openDrop !== id) { const b = $(openDrop) && $(openDrop).firstChild; if (b) b.classList.remove('open'); }
    openDrop = id;
    const { items } = drops[id], btn = $(id).firstChild, any = items.some(i => i.state);
    btn.classList.add('open');
    pop.innerHTML = `<div class="ms-item ms-allrow ${any ? '' : 'cur'}" data-all="1"><span class="ms-box">${any ? '' : '●'}</span><span class="ms-l">All</span><small>${data.length}</small></div>` +
      items.map(i => `<div class="ms-item ${i.state}" data-k="${esc(i.k)}" title="${esc(i.title || i.label)}"><span class="ms-box">${markOf(i.state)}</span><span class="ms-l">${esc(i.label)}</span><small>${i.count}</small></div>`).join('') +
      '<div class="ms-hint">click: ✓ include → ✕ exclude → off</div>';
    pop.hidden = false;
    // place under the button, or above it when there is no room below
    const r = btn.getBoundingClientRect(), w = Math.max(r.width, 200);
    pop.style.minWidth = w + 'px';
    pop.style.left = Math.max(4, Math.min(r.left, innerWidth - pop.offsetWidth - 4)) + 'px';
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    if (below >= 160 || below >= above) { pop.style.top = (r.bottom + 2) + 'px'; pop.style.bottom = ''; pop.style.maxHeight = below + 'px'; }
    else { pop.style.top = ''; pop.style.bottom = (innerHeight - r.top + 2) + 'px'; pop.style.maxHeight = above + 'px'; }
  }
  function closeDrop() {
    if (!openDrop) return;
    const b = $(openDrop) && $(openDrop).firstChild; if (b) b.classList.remove('open');
    openDrop = null; pop.hidden = true;
  }
  pop.addEventListener('mousedown', e => e.stopPropagation());
  pop.addEventListener('click', e => {
    const it = e.target.closest('.ms-item'); if (!it || !openDrop) return;
    const d = drops[openDrop];
    if (it.dataset.all) d.onAll(); else d.onPick(it.dataset.k);
  });
  document.addEventListener('mousedown', closeDrop);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrop(); });
  addEventListener('resize', closeDrop);
  document.querySelector('.filters').addEventListener('scroll', closeDrop);

  // ---------- several Redis Commanders ----------
  function renderSrvSel() {
    $('srvSel').innerHTML = st.servers.map((s, i) => `<option value="${i}" ${i === st.cur ? 'selected' : ''} title="${esc(s.url)}">${esc(srvName(s))}</option>`).join('') +
      `<option value="__edit">${st.servers.length ? '✎ Manage…' : '+ Add Redis…'}</option>`;
    $('srvSel').title = cur().url || 'Redis Commander';
  }
  function renderSrvRows() {
    $('srvRows').innerHTML = st.servers.map((s, i) => `<div class="srv-row ${i === st.cur ? 'cur' : ''}" data-i="${i}">
      <input type="text" class="srv-name" placeholder="Name, e.g. stage" value="${esc(s.name || '')}">
      <input type="text" class="srv-url" placeholder="https://redis-commander…/" value="${esc(s.url || '')}">
      <button class="srv-del" title="Remove">×</button></div>`).join('') || '<div class="muted">No Redis yet — add one.</div>';
  }
  function openSrvBox() {
    if (!st.servers.length) { st.servers.push({ name: '', url: '' }); st.cur = 0; save(); renderSrvSel(); }
    renderSrvRows(); $('srvBox').hidden = false;
    const empty = document.querySelector('#srvRows .srv-name'); if (empty && !empty.value) empty.focus();
  }
  let urlBeforeEdit = '';
  $('srvEdit').onclick = () => { if ($('srvBox').hidden) { urlBeforeEdit = base(); openSrvBox(); } else $('srvDone').click(); };
  $('srvRows').addEventListener('input', e => {
    const row = e.target.closest('.srv-row'); if (!row) return;
    const s = st.servers[+row.dataset.i];
    if (e.target.classList.contains('srv-name')) s.name = e.target.value; else s.url = e.target.value;
    save(); renderSrvSel(); updateLink();
  });
  $('srvRows').addEventListener('click', e => {
    if (!e.target.classList.contains('srv-del')) return;
    const i = +e.target.closest('.srv-row').dataset.i;
    st.servers.splice(i, 1);
    if (st.cur > i || st.cur >= st.servers.length) st.cur = Math.max(0, st.cur - 1);
    save(); renderSrvRows(); renderSrvSel(); updateLink();
  });
  $('srvRows').addEventListener('keydown', e => { if (e.key === 'Enter') $('srvDone').click(); });
  $('srvAdd').onclick = () => {
    st.servers.push({ name: '', url: '' }); st.cur = st.servers.length - 1;
    save(); renderSrvRows(); renderSrvSel();
    const rows = document.querySelectorAll('#srvRows .srv-name'); rows[rows.length - 1].focus();
  };
  $('srvDone').onclick = () => {
    st.servers = st.servers.filter(s => (s.url || '').trim());
    if (st.cur >= st.servers.length) st.cur = Math.max(0, st.servers.length - 1);
    save(); $('srvBox').hidden = true; renderSrvSel(); updateLink();
    if (base() && base() !== urlBeforeEdit) switchTo(st.cur);
  };
  $('srvSel').onchange = e => {
    if (e.target.value === '__edit') { renderSrvSel(); urlBeforeEdit = base(); return openSrvBox(); }
    switchTo(+e.target.value);
  };
  function switchTo(i) {
    st.cur = i; save(); renderSrvSel(); updateLink(); closeDrop();
    selected = null; $('json').innerHTML = ''; $('jsonTitle').textContent = 'Select a row'; $('jsonBtns').hidden = true;
    data = cache[base()] || [];
    gone = []; if (data.length) markChanges(base());
    buildMeta(); renderFilters(); renderChanges(); renderList();
    connect();   // select change is a user gesture: the host permission can be asked here
  }

  // the standalone tab and the DevTools panel share localStorage: pick up the Redis list edited in the other one
  window.addEventListener('storage', e => {
    if (e.key !== LS_KEY) return;
    const s2 = load();
    if (JSON.stringify(s2.servers || []) === JSON.stringify(st.servers)) return;
    st.servers = s2.servers || []; if (st.cur >= st.servers.length) st.cur = 0;
    renderSrvSel(); updateLink();
  });
  // access granted in the other window → load here too
  if (chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(() => { if (!data.length && base()) hasAccess().then(ok => ok && loadAll()); });

  // ---------- DevTools panel: filters toggle + splitter ----------
  function activeFilters() {
    return Object.keys(st.req).length + Object.keys(st.pr).length + Object.keys(st.ne).length +
      Object.keys(st.flags).length + Object.keys(st.vo).length + (st.reqEmpty ? 1 : 0) + ((st.text || '').trim() ? 1 : 0);
  }
  function updateToggle() {
    if (!PANEL) return;
    const n = activeFilters();
    $('fToggle').innerHTML = (st.fClosed ? '▸' : '▾') + ' Filters' + (n ? `<span class="badge">${n}</span>` : '');
    document.body.classList.toggle('fclosed', !!st.fClosed);
  }
  if (PANEL) {
    $('reload').textContent = '⟳ Connect'; $('reload').title = 'Connect / refresh';
    $('openRc').textContent = 'Redis Commander ↗';
    $('copy').textContent = 'Copy'; $('copy').title = 'Copy tile names';
    $('fToggle').onclick = () => { st.fClosed = !st.fClosed; save(); updateToggle(); };
    // splitter between the table and JSON: horizontal when side-by-side, vertical when stacked
    const applySplit = () => {
      if (st.rw) document.body.style.setProperty('--rw', st.rw + 'px');
      if (st.rh) document.body.style.setProperty('--rh', st.rh + 'px');
    };
    applySplit();
    $('split').addEventListener('mousedown', e => {
      e.preventDefault();
      const main = document.querySelector('.main'), box = main.getBoundingClientRect();
      const stacked = getComputedStyle(main).flexDirection === 'column';
      $('split').classList.add('drag');
      const move = ev => {
        if (stacked) st.rh = Math.round(Math.min(Math.max(box.bottom - ev.clientY, 80), box.height - 80));
        else st.rw = Math.round(Math.min(Math.max(box.right - ev.clientX, 200), box.width - 260));
        applySplit();
      };
      const up = () => { $('split').classList.remove('drag'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); save(); };
      addEventListener('mousemove', move); addEventListener('mouseup', up);
    });
  }
  updateToggle();

  renderSrvSel(); updateLink();
  (async () => {
    if (!base()) { openSrvBox(); return showMsg('Add a Redis Commander: a name and its URL, then Done.'); }
    if (!(await hasAccess())) return showMsg('Click Connect to allow access to this URL.', PANEL);
    loadAll();
  })();
})();
