// SSR State · © 2026 bugkachu. Made by bugkachu.
'use strict';
/* global GrpcDiff, chrome */

// ---------- налаштування ----------
const DEFAULT_WATCH = [{
  method: '/example.checkout.v1.StateService/GetState',
  request: { checkoutId: '{{checkoutId}}', userIp: '{{userIp}}', userAgent: '{{userAgent}}' },
}];
const DEFAULTS = {
  bridge: 'http://127.0.0.1:7777',
  url: '',
  bearer: '',
  insecure: '0',
  userIp: '',
  manualCheckoutId: '',
  checkoutRe: '(?<![A-Za-z0-9])(?:cm\\d*|[a-z])_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
  headers: '',
  watch: JSON.stringify(DEFAULT_WATCH, null, 2),
  envs: '[]',
  logTemplates: '',
  auto: '1',
  autoBridge: '1',
  onlyChanges: '0',
  showActions: '1',
  grpcUa: '',
};
const OLD_CHECKOUT_RE = ['cm\\d*_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '(?:cm\\d*|a)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '(?<![A-Za-z0-9])(?:cm\\d*|a)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'];
const REQUIRED = new Set(['bridge', 'checkoutRe', 'watch']);
const S = new Proxy({}, {
  get: (_, k) => {
    let v = null;
    try { v = localStorage.getItem('gsc.' + k); } catch {}
    // Порожні обовʼязкові поля → значення за замовчуванням
    if (v === null || (v.trim() === '' && REQUIRED.has(k))) return DEFAULTS[k];
    if (k === 'checkoutRe' && OLD_CHECKOUT_RE.includes(v)) return DEFAULTS[k];
    return v;
  },
  set: (_, k, v) => { try { localStorage.setItem('gsc.' + k, v); } catch {} return true; },
});

const $ = (s) => document.querySelector(s);
const isDevtools = !!(window.chrome && chrome.devtools && chrome.devtools.inspectedWindow);
if (isDevtools && chrome.devtools.panels.themeName === 'dark') document.documentElement.classList.add('dark');

// ---------- утиліти ----------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : String(c));
  return n;
}
const fmtClock = (t) => new Date(t).toLocaleTimeString('uk-UA', { hour12: false });
const fmtTime = (t) => {
  const d = new Date(t);
  return d.toLocaleTimeString('uk-UA', { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0');
};
const splitMethod = (p = '') => { const m = p.replace(/^\//, '').split('/'); return { svc: (m[0] || '').split('.').pop(), mth: m[1] || p, full: m[0] }; };
const short = (v, n = 90) => { const s = v === undefined ? '—' : JSON.stringify(v); return s.length > n ? s.slice(0, n) + '…' : s; };

function copy(text, btn) {
  const ta = el('textarea');
  ta.value = text;
  document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  const o = btn.textContent; btn.textContent = '✓'; setTimeout(() => (btn.textContent = o), 900);
}

function parseHeaders(text) {
  const h = {};
  for (const line of String(text).split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return h;
}
// Metadata до запиту: UA з тулбара + рядки з ⚙ → Додатково (рядки з налаштувань мають перевагу)
const callHeaders = () => ({ ...(S.grpcUa ? { 'user-agent': S.grpcUa } : {}), ...parseHeaders(S.headers) });
const list = (s) => String(s).split(',').map((x) => x.trim()).filter(Boolean);

function fillTemplate(v, vars) {
  if (typeof v === 'string') {
    const whole = v.match(/^\{\{(\w+)\}\}$/);
    if (whole) return vars[whole[1]] ?? '';
    return v.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
  }
  if (Array.isArray(v)) return v.map((x) => fillTemplate(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillTemplate(x, vars)]));
  return v;
}

// Дані зі сторінки: checkoutId (з URL або HTML) і userAgent
const ID_LIKE = /^(?:cm\d*|[a-z])_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function pageVars() {
  const v = await readPageVars();
  if (S.manualCheckoutId) v.checkoutId = S.manualCheckoutId;
  showCheckoutId(v.checkoutId, !!S.manualCheckoutId);
  if (v.pageUrl !== undefined) lastPageUrl = v.pageUrl;
  showEnv(lastPageUrl);
  return v;
}

// checkoutId поточної сторінки (без окремої пігулки в тулбарі — видно в підказках кнопок логів)
let pageCheckoutId = '';
function showCheckoutId(id) {
  pageCheckoutId = id || '';
  rememberLogCheckoutId(id);
  renderLogBar();
}

function readPageVars() {
  return new Promise((resolve) => {
    if (!isDevtools) {
      // поза DevTools (тести): та сама логіка пошуку ID в адресі
      const u = window.__testPageUrl || '';
      let m = null;
      try { m = decodeURIComponent(u).match(new RegExp(S.checkoutRe, 'i')); } catch {}
      return resolve({ userAgent: navigator.userAgent, pageUrl: u, checkoutId: m ? m[0] : '' });
    }
    const expr = `(function(){var re=new RegExp(${JSON.stringify(S.checkoutRe)},'i');
      var dec=function(u){try{return decodeURIComponent(u)}catch(e){return u}};
      var srcs=[dec(location.href)];
      document.querySelectorAll('iframe[src]').forEach(function(f){srcs.push(dec(f.src))});
      srcs.push(document.documentElement.outerHTML);
      for(var i=0;i<srcs.length;i++){var m=srcs[i].match(re);if(m)return {checkoutId:m[0],userAgent:navigator.userAgent,pageUrl:location.href};}
      return {checkoutId:'',userAgent:navigator.userAgent,pageUrl:location.href};})()`;
    chrome.devtools.inspectedWindow.eval(expr, (res, err) => resolve(err ? {} : res));
  });
}

// ---------- середовища: адреса сторінки → gRPC URL + токен ----------
// envs: [{ name, grpcUrl, token, insecure, sites: ['https://checkout.example.com', 'https://checkout-pr-*.example.com'] }]
function loadEnvs() { try { const v = JSON.parse(S.envs); return Array.isArray(v) ? v : []; } catch { return []; } }

function siteMatches(pattern, pageUrl) {
  let p = String(pattern || '').trim().replace(/\/+$/, '');
  if (!p || !pageUrl) return false;
  const hasScheme = /^[a-z]+:\/\//i.test(p);
  const target = hasScheme ? pageUrl : pageUrl.replace(/^[a-z]+:\/\//i, '');
  const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '(?=$|[/?#:])', 'i');
  return re.test(target);
}

function envForUrl(pageUrl, envs = loadEnvs()) {
  return envs.find((e) => (e.sites || []).some((x) => siteMatches(x, pageUrl))) || null;
}

let lastPageUrl = '';
function connFor(pageUrl) {
  const env = envForUrl(pageUrl);
  return env ? { env: env.name || 'без назви', url: env.grpcUrl, bearer: env.token, insecure: !!env.insecure } : null;
}

function showEnv(pageUrl) {
  const c = connFor(pageUrl), chip = $('#envChip');
  if (!chip) return;
  if (c) {
    chip.textContent = `env: ${c.env}`;
    chip.className = 'pill ok';
    chip.title = `Середовище «${c.env}»\ngRPC: ${c.url}`;
  } else {
    chip.textContent = 'env: —';
    chip.className = 'pill bad';
    chip.title = pageUrl ? `${originOf(pageUrl)} не належить жодному середовищу — клік, щоб додати` : 'Адреса сторінки невідома';
  }
  showEnvPrompt(pageUrl);
}

const originOf = (u) => { try { return new URL(u).origin; } catch { return u || ''; } };

// Нова адреса без середовища — питаємо, куди її додати
const dismissedOrigins = new Set();
function showEnvPrompt(pageUrl) {
  const bar = $('#envPrompt');
  const origin = originOf(pageUrl);
  const show = /^https?:/i.test(origin) && !connFor(pageUrl) && !dismissedOrigins.has(origin);
  bar.hidden = !show;
  if (!show) return;
  bar.textContent = '';
  const envs = loadEnvs();
  bar.append(
    el('span', {}, el('code', {}, origin), ' не належить жодному середовищу. ', envs.length ? 'Додати до:' : ''),
    ...envs.map((e) => el('button', { class: 'mini', onclick: () => addSiteToEnv(e.name, origin) }, e.name || 'без назви')),
    el('button', { class: 'mini', onclick: () => {
      if ($('#settings').hidden) openSettings();
      const card = envCard({ sites: [origin] });
      $('#envList').append(card);
      card.querySelector('.e-name').focus();
    } }, '+ нове середовище'),
    el('button', { class: 'mini ghost', title: 'Не питати для цієї адреси', onclick: () => { dismissedOrigins.add(origin); bar.hidden = true; } }, '×'));
}

function addSiteToEnv(name, origin) {
  const envs = loadEnvs();
  const env = envs.find((e) => e.name === name);
  if (!env) return;
  env.sites = [...new Set([...(env.sites || []), origin])];
  S.envs = JSON.stringify(envs);
  showEnv(lastPageUrl);
  addNote('nav', `✓ ${origin} додано до середовища «${name}»`);
  if (!$('#settings').hidden) renderEnvEditor();
}

// ---------- стан полотна ----------
const lastBy = new Map(); // `${source}|${method}` -> останній response
let seq = 0;

function grpcurlCmd(e) {
  const parts = ['grpcurl', '-emit-defaults'];
  const url = e.url || '';
  let target = url || '$GRPC_HOST';
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(url) ? url : 'https://' + url);
    const tls = u.protocol === 'https:';
    target = `${u.hostname}:${u.port || (tls ? 443 : 80)}`;
    if (!tls) parts.push('-plaintext');
  } catch {}
  if (S.insecure === '1') parts.push('-insecure');
  parts.push('-H', `'authorization: Bearer '"$TOKEN"`);
  for (const [k, v] of Object.entries(callHeaders())) parts.push('-H', `'${k}: ${v}'`);
  if (e.request !== undefined) parts.push('-d', `'${JSON.stringify(e.request).replace(/'/g, `'\\''`)}'`);
  parts.push(target, e.method.replace(/^\//, ''));
  return parts.join(' ');
}

// ---------- рендер дерева ----------
function valSpan(v) {
  const cls = v === null ? 'v-null' : typeof v === 'string' ? 'v-s' : typeof v === 'number' ? 'v-n' : typeof v === 'boolean' ? 'v-b' : '';
  return el('span', { class: cls }, v === undefined ? '—' : JSON.stringify(v));
}

function keyLabel(c, parentType) {
  if (c.label) return el('span', { class: 'k' }, `[${c.label}]`);
  if (parentType === 'arr') return el('span', { class: 'k' }, `[${c.key}]`);
  return el('span', { class: 'k' }, JSON.stringify(String(c.key)));
}

function renderNode(c, parentType, depth, path, hasPrev) {
  const n = c.node;
  const myPath = path + (c.label ? `[${c.label}]` : parentType === 'arr' ? `[${c.key}]` : (path ? '.' : '') + c.key);
  const st = 't-' + n.status;

  if (n.type === 'val') {
    const row = el('div', { class: `leaf ${st}`, 'data-path': myPath }, c.root ? null : keyLabel(c, parentType), c.root ? null : ': ');
    if (n.status === 'changed') row.append(el('span', { class: 'old' }, valSpan(n.old)), el('span', { class: 'to' }, '→'), valSpan(n.value));
    else row.append(valSpan(n.value));
    return row;
  }

  const size = n.children.length;
  const lenNote = n.type === 'arr' && hasPrev && n.lenFrom !== n.lenTo ? el('span', { class: 'len' }, ` довжина ${n.lenFrom} → ${n.lenTo}`) : null;
  const preview = el('span', { class: 'preview' }, n.type === 'arr' ? ` [${size}]` : ` {${size}}`);
  // Змінене, нове й видалене — розгорнуте повністю; незмінене — згорнуте
  const open = hasPrev ? n.status !== 'same' : depth < 1;
  const det = el('details', { class: st, 'data-path': myPath, open },
    el('summary', {}, c.root ? el('span', { class: 'k' }, c.key) : keyLabel(c, parentType), preview, lenNote));
  const fill = () => {
    if (det.dataset.filled) return;
    det.dataset.filled = '1';
    const kids = el('div', { class: 'kids' });
    for (const ch of n.children) kids.append(renderNode(ch, n.type, depth + 1, myPath, hasPrev));
    det.append(kids);
  };
  if (open) fill(); else det.addEventListener('toggle', fill);
  return det;
}

function revealPath(root, path) {
  const tree = root.querySelector('.resp-tree');
  if (!tree) return;
  tree.closest('details.section').open = true;
  for (let i = 0; i < 20; i++) {
    for (const d of tree.querySelectorAll('details')) {
      const p = d.dataset.path;
      if (p && path.startsWith(p) && !d.open) { d.open = true; d.dispatchEvent(new Event('toggle')); }
    }
  }
  const target = [...tree.querySelectorAll('[data-path]')].find((x) => x.dataset.path === path);
  if (target) {
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1500);
  }
}

// ---------- потік (ліворуч) ----------
const listEl = $('#list');
const items = new Map(); // id → { kind, row, data }
let selectedId = null, unseen = 0;

const listNearBottom = () => listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 40;

function pushRow(row, item) {
  const follow = listNearBottom();
  if (item) {
    item.id = ++seq;
    item.row = row;
    row.dataset.id = item.id;
    items.set(item.id, item);
    row.addEventListener('click', () => (selectedId === item.id ? closeDetails() : select(item.id)));
  }
  listEl.append(row);
  $('#empty').hidden = true;
  applyFilter(row);
  if (follow) listEl.scrollTop = listEl.scrollHeight;
  else if (item && item.kind === 'grpc') { unseen++; renderJump(); }
  if (Search.q) refreshSearch();
}

function renderJump() {
  const b = $('#jump');
  b.hidden = unseen === 0;
  b.textContent = `↓ ${unseen} ${unseen === 1 ? 'новий' : unseen < 5 ? 'нові' : 'нових'}`;
}
function jumpToLatest() { unseen = 0; renderJump(); listEl.scrollTop = listEl.scrollHeight; }
listEl.addEventListener('scroll', () => { if (unseen && listNearBottom()) { unseen = 0; renderJump(); } });

// ---------- записи gRPC ----------
function badgesFor(it) {
  if (!it.ok) return [];
  if (!it.hasPrev) return [el('span', { class: 'badge nochg' }, 'перший')];
  if (!it.chs.length) return [el('span', { class: 'badge nochg' }, 'без змін')];
  return [it.cnt.changed ? el('span', { class: 'badge changed' }, `~${it.cnt.changed}`) : null,
    it.cnt.added ? el('span', { class: 'badge added' }, `+${it.cnt.added}`) : null,
    it.cnt.removed ? el('span', { class: 'badge removed' }, `−${it.cnt.removed}`) : null].filter(Boolean);
}

function addEntry(e) {
  // Порівнюємо лише з попередньою відповіддю того ж середовища, checkout і методу
  const key = [e.source, e.env || '', (e.request && e.request.checkoutId) || '', e.method].join('|');
  const prev = e.ok ? lastBy.get(key) : undefined;
  const it = { kind: 'grpc', ...e, hasPrev: prev !== undefined };
  it.orderId = e.ok ? findOrderId(e.response) : '';
  if (it.orderId) rememberOrderId(it.orderId, e.request && e.request.checkoutId);
  it.d = GrpcDiff.diff(it.hasPrev ? prev : e.response, e.response);
  it.chs = it.hasPrev ? GrpcDiff.changes(it.d) : [];
  it.cnt = GrpcDiff.counts(it.chs);
  if (e.ok) lastBy.set(key, e.response);

  const { svc, mth, full } = splitMethod(e.method);
  const dur = e.durationMs != null ? `${Math.round(e.durationMs)}` : e.duration ? String(e.duration).replace(/ms$/, '') : '';
  const row = el('div', { class: `row grpc${e.ok ? '' : ' failed'}`, 'data-method': e.method.toLowerCase(), title: `${full}/${mth} · ${fmtTime(e.time)}${dur ? ` · ${dur} ms` : ''}` },
    el('span', { class: 'c-time' }, fmtClock(e.time)),
    el('span', { class: 'c-tag' }, el('span', { class: `tag ${e.source}` }, e.source === 'live' ? 'live' : 'log')),
    el('span', { class: 'c-name' }, el('b', {}, mth)),
    el('span', { class: 'c-st ' + (e.ok ? 'st-ok' : 'st-err') }, e.ok ? 'OK' : e.status?.name || 'ERROR'),
    el('span', { class: 'c-badges' }, ...badgesFor(it)));
  pushRow(row, it);
}

// ---------- запити сторінки (як у Network) ----------
const shortUrl = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };

function addAction(evt) {
  const st = Number(evt.httpStatus) || 0;
  const stCls = st >= 400 ? 'st-err' : st >= 300 ? 'st-redirect' : st ? 'st-ok' : '';
  let redirect = '';
  if (evt.redirectURL) {
    let other = false;
    try { other = new URL(evt.redirectURL, evt.url).host !== new URL(evt.url).host; } catch {}
    redirect = other ? evt.redirectURL : shortUrl(evt.redirectURL);
  }
  const row = el('div', { class: 'row action', 'data-url': String(evt.url).toLowerCase(), title: `${evt.url} · ${fmtTime(evt.time)}` },
    el('span', { class: 'c-time' }, fmtClock(evt.time)),
    el('span', { class: 'c-tag' }, el('span', { class: 'm' }, evt.method)),
    el('span', { class: 'c-name' }, shortUrl(evt.url), redirect ? el('span', { class: 'redir' }, `  → ${redirect}`) : null),
    el('span', { class: 'c-st ' + stCls }, String(st || '')),
    el('span', { class: 'c-badges muted' }, evt.type === 'document' ? 'page' : evt.type || ''));
  pushRow(row, { kind: 'action', ...evt });
}

const addNote = (cls, text) => pushRow(el('div', { class: `note ${cls}` }, text));

// ---------- логи в OpenSearch ----------
// Шаблон: «Назва | URL | #колір» (колір необовʼязковий), місце для ID — {{checkoutId}}.
// Справжній ID у вставленій лінці замінюємо на змінну.
const COLOR_RE = /^#[0-9a-f]{6}$/i;
function parseLogTemplates(text) {
  return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
    const parts = l.split(' | ');
    if (parts.length === 1) return { name: `Логи ${i + 1}`, url: l, color: '' };
    const color = parts.length > 2 && COLOR_RE.test(parts[parts.length - 1].trim()) ? parts.pop().trim() : '';
    return { name: parts.shift().trim(), url: parts.join(' | ').trim(), color };
  }).filter((t) => /^https?:\/\//i.test(t.url));
}

// Текст на кольоровій кнопці: темний на світлому, білий на темному
function textOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#202124' : '#fff';
}

const LINK_VARS = ['checkoutId', 'orderId'];
const usedVars = (url) => LINK_VARS.filter((k) => url.includes(`{{${k}}}`));

// Дати в лінці: {{today}} — 04.12.2026, {{todayIso}} — 2026-12-04 (сьогодні на момент кліку)
function dateVars(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return { today: `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`, todayIso: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` };
}

function templatize(url) {
  // у лінках ID часто стоїть одразу після %22 чи %2F, тож перевірку «перед ID нема літери/цифри» тут прибираємо
  if (!url.includes('{{checkoutId}}')) url = url.replace(new RegExp(S.checkoutRe.replace(/^\(\?<![^)]*\)/, ''), 'gi'), '{{checkoutId}}');
  // лінка на ордер в адмінці: відомий orderId, інакше щось схоже на uuid
  if (!url.includes('{{orderId}}')) {
    if (lastOrder.id && url.includes(lastOrder.id)) url = url.split(lastOrder.id).join('{{orderId}}');
    else url = url.replace(/[a-z]{0,4}[0-9a-f]{6,}(?:-[0-9a-f]{4,}){3,4}/i, '{{orderId}}');
  }
  // конкретні дати → сьогоднішня
  return url.replace(/(?<!\d)\d{2}\.\d{2}\.\d{4}(?!\d)/g, '{{today}}').replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, '{{todayIso}}');
}

// ---------- orderId: uuid платежу з відповіді GetState ----------
// Будь-який обʼєкт (на будь-якій глибині, у масиві чи ні), де є uuid і платіжні поля; беремо найсвіжіший
const ORDER_KEYS = ['amount', 'invoice', 'currency', 'status', 'exponent', 'isEditableAmount', 'cascadable'];
function findOrderId(resp) {
  let best = null, n = 0;
  const ts = (o) => {
    const c = o && o.created;
    if (c && typeof c === 'object') return Number(c.seconds) || 0;
    const t = Date.parse(c || '');
    return Number.isNaN(t) ? 0 : t / 1000;
  };
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 20) return;
    if (!Array.isArray(v)) {
      const id = v.uuid ?? v.UUID ?? v.Uuid;
      if (typeof id === 'string' && id && ORDER_KEYS.some((k) => k in v)) {
        const c = { id, t: ts(v), i: n++ };
        if (!best || c.t > best.t || (c.t === best.t && c.i >= best.i)) best = c;
      }
    }
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  let r = resp;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch {} }
  walk(r, 0);
  return best ? best.id : '';
}

// Останній знайдений orderId: живе, доки не знайдеться новий (як і checkoutId для логів)
let lastOrder = { id: '', checkoutId: '' };
try { lastOrder = { ...lastOrder, ...JSON.parse(localStorage.getItem('gsc.lastOrder') || '{}') }; } catch {}

function rememberOrderId(id, checkoutId) {
  if (!id || id === lastOrder.id) return;
  lastOrder = { id, checkoutId: checkoutId || '' };
  try { localStorage.setItem('gsc.lastOrder', JSON.stringify(lastOrder)); } catch {}
  renderLogBar();
}

// Останній знайдений checkoutId для кнопок логів: не зникає, коли сторінка без ID
// (success, редирект на провайдера), а перезаписується лише наступним знайденим checkout.
let logCheckoutId = '';
try { logCheckoutId = localStorage.getItem('gsc.logCheckoutId') || ''; } catch {}

function rememberLogCheckoutId(id) {
  if (!id || id === logCheckoutId) return;
  logCheckoutId = id;
  try { localStorage.setItem('gsc.logCheckoutId', id); } catch {}
}

function currentCheckoutId() { return pageCheckoutId; }

function openLogs(t, ids) {
  // ID підставляємо як є (вони з безпечних символів), щоб не зламати кодування решти лінки
  let url = t.url;
  for (const k of usedVars(url)) { if (!ids[k]) return; url = url.split(`{{${k}}}`).join(ids[k]); }
  for (const [k, v] of Object.entries(dateVars())) url = url.split(`{{${k}}}`).join(v);
  window.open(url, '_blank');
}

// Кнопки логів/адмінки: по одній на кожен шаблон; активна, коли відомі всі ID з її лінки
function logButtons(ids) {
  return parseLogTemplates(S.logTemplates).map((t) => {
    const need = usedVars(t.url);
    const missing = need.filter((k) => !ids[k]);
    const b = el('button', { class: 'logs',
      title: missing.length ? `${missing.join(', ')} невідомий` : `${t.name}: ${need.map((k) => ids[k]).join(' · ')}` }, t.name);
    if (t.color) { b.style.background = b.style.borderColor = t.color; b.style.color = textOn(t.color); }
    b.disabled = !need.length || missing.length > 0;
    b.onclick = (ev) => { ev.stopPropagation(); openLogs(t, ids); };
    return b;
  });
}

// Другий рядок панелі: кнопки не зникають, коли вікно вузьке, — переносяться
function renderLogBar() {
  const bar = $('#logBtns');
  if (!bar) return;
  bar.textContent = '';
  const id = currentCheckoutId() || logCheckoutId;
  const btns = logButtons({ checkoutId: id, orderId: lastOrder.id });
  // ID не з поточної сторінки — підказуємо, що лінка веде на попередній checkout
  if (id && !currentCheckoutId()) btns.forEach((b) => { if (!b.disabled && b.title.includes(id)) b.title += ' (останній знайдений checkout)'; });
  bar.append(...btns);
  $('#logBar').hidden = !btns.length;
}

// ---------- деталі (праворуч) ----------
const detailsEl = $('#details'), dHead = $('#dHead'), dBody = $('#dBody');

function select(id) {
  const it = items.get(id);
  if (!it) return;
  if (selectedId != null && items.get(selectedId)) items.get(selectedId).row.classList.remove('selected');
  selectedId = id;
  it.row.classList.add('selected');
  document.body.classList.add('with-details');
  detailsEl.hidden = $('#split').hidden = false;
  renderDetails(it);
}

function closeDetails() {
  if (selectedId != null && items.get(selectedId)) items.get(selectedId).row.classList.remove('selected');
  selectedId = null;
  document.body.classList.remove('with-details');
  detailsEl.hidden = $('#split').hidden = true;
  if (Search.q) refreshSearch();
}

function renderDetails(it) {
  dHead.textContent = '';
  dBody.textContent = '';
  dBody.scrollTop = 0;
  detailsEl.classList.toggle('has-prev', !!it.hasPrev);
  const close = el('button', { class: 'close', title: 'Закрити (Esc)', onclick: closeDetails }, '×');

  if (it.kind === 'action') {
    dHead.append(el('span', { class: 'd-title' }, `${it.method} ${shortUrl(it.url)}`), close);
    const kv = [['URL', it.url], ['Метод', it.method], ['Статус', String(it.httpStatus || '')], ['Тип', it.type || ''],
      ['Редирект на', it.redirectURL || ''], ['Час', fmtTime(it.time)]].filter(([, v]) => v);
    dBody.append(el('div', { class: 'kv' }, ...kv.flatMap(([k, v]) => [el('span', { class: 'muted' }, k), el('span', { class: 'mono' }, v)])));
    if (Search.q) refreshSearch();
    return;
  }

  const { svc, mth, full } = splitMethod(it.method);
  const bReq = el('button', { title: 'Скопіювати request JSON', onclick: () => copy(JSON.stringify(it.request, null, 2), bReq) }, 'req');
  const bResp = el('button', { title: 'Скопіювати response JSON', onclick: () => copy(JSON.stringify(it.response, null, 2), bResp) }, 'resp');
  const bCurl = el('button', { title: 'Скопіювати як grpcurl', onclick: () => copy(grpcurlCmd(it), bCurl) }, 'grpcurl');
  dHead.append(...[
    el('span', { class: 'd-title', title: full + '/' + mth }, el('span', { class: 'svc' }, svc + '/'), el('b', {}, mth)),
    el('span', { class: it.ok ? 'st-ok' : 'st-err' }, it.ok ? 'OK' : it.status?.name || 'ERROR'),
    it.env ? el('span', { class: 'tag env', title: it.url || '' }, it.env) : null,
    el('span', { class: 'muted' }, fmtTime(it.time) + (it.durationMs != null ? ` · ${Math.round(it.durationMs)} ms` : it.duration ? ` · ${it.duration}` : '')),
    ...badgesFor(it),
    el('span', { class: 'd-actions' }, bReq, bResp, bCurl), close].filter(Boolean));

  if (!it.ok) {
    dBody.append(el('div', { class: 'errbox' }, it.status?.details || it.error || 'Помилка'));
    if (it.command) dBody.append(el('div', { class: 'cmdbox' }, 'Команда: ', el('code', {}, it.command)));
  }
  if (it.warnings && it.warnings.length) dBody.append(el('div', { class: 'warnbox' }, it.warnings.join('\n')));

  if (it.chs.length) {
    const lst = el('div', { class: 'chlist' });
    for (const c of it.chs) {
      const sym = c.status === 'added' ? '+' : c.status === 'removed' ? '−' : '~';
      const val = c.status === 'changed' ? `${short(c.old, 40)} → ${short(c.value, 60)}` : short(c.value);
      lst.append(el('div', { class: `ch ${c.status}`, title: 'Показати в дереві', onclick: () => revealPath(dBody, c.path) },
        el('span', { class: 'sym' }, sym), el('span', {}, c.path), el('span', { class: 'val' }, val)));
    }
    dBody.append(lst);
  }
  if (it.request !== undefined) {
    const rq = el('details', { class: 'section' }, el('summary', {}, 'Request'));
    rq.append(el('div', { class: 'tree' }, renderNode({ key: 'request', root: true, node: GrpcDiff.diff(it.request, it.request) }, 'obj', 0, '', false)));
    dBody.append(rq);
  }
  if (it.response !== undefined) {
    const rs = el('details', { class: 'section', open: true }, el('summary', {}, 'Response'));
    const tree = el('div', { class: 'tree resp-tree' });
    if (it.d.type === 'val') tree.append(renderNode({ key: 'response', root: true, node: it.d }, 'obj', 0, '', it.hasPrev));
    else for (const ch of it.d.children) tree.append(renderNode(ch, it.d.type, 0, '', it.hasPrev));
    rs.append(tree);
    dBody.append(rs);
  }
  if (Search.q) refreshSearch(true);
}

// ---------- пошук Cmd/Ctrl+F (рядок пошуку самих DevTools → devtools.js → сюди) ----------
const Search = { q: '', ranges: [], i: -1, timer: null };
const hasHL = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';

// Шляхи в дереві (як data-path у renderNode), де ключ чи значення містить запит
function matchPaths(c, parentType, path, q, out) {
  const n = c.node;
  const myPath = path + (c.label ? `[${c.label}]` : parentType === 'arr' ? `[${c.key}]` : (path ? '.' : '') + c.key);
  const keyHit = !c.root && String(c.label ?? c.key).toLowerCase().includes(q);
  if (n.type === 'val') {
    const vals = n.status === 'changed' ? [n.value, n.old] : [n.value];
    if (keyHit || vals.some((v) => v !== undefined && JSON.stringify(v).toLowerCase().includes(q))) out.push(myPath);
    return out;
  }
  if (keyHit) out.push(myPath);
  for (const ch of n.children) matchPaths(ch, n.type, myPath, q, out);
  return out;
}

// Згорнуті гілки з входженнями розгортаємо, щоб їх було видно й можна було підсвітити
function expandMatches(q) {
  const it = items.get(selectedId);
  if (!it || it.kind !== 'grpc' || detailsEl.hidden) return;
  const sections = [...dBody.querySelectorAll('details.section')];
  const plan = [];
  if (it.request !== undefined) plan.push(matchPaths({ key: 'request', root: true, node: GrpcDiff.diff(it.request, it.request) }, 'obj', '', q, []));
  if (it.response !== undefined) {
    plan.push(it.d.type === 'val' ? matchPaths({ key: 'response', root: true, node: it.d }, 'obj', '', q, [])
      : it.d.children.flatMap((ch) => matchPaths(ch, it.d.type, '', q, [])));
  }
  plan.forEach((paths, k) => {
    const sec = sections[k];
    if (!sec || !paths.length || paths.length > 300) return;
    sec.open = true;
    for (let round = 0; round < 30; round++) {
      let opened = 0;
      for (const d of sec.querySelectorAll('.tree details:not([open])')) {
        const p = d.dataset.path;
        if (p && paths.some((x) => x !== p && x.startsWith(p))) { d.open = true; d.dispatchEvent(new Event('toggle')); opened++; }
      }
      if (!opened) break;
    }
  });
}

function collectRanges(q) {
  const out = [];
  const roots = [listEl, ...(detailsEl.hidden ? [] : [dHead, dBody])];
  for (const root of roots) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const p = t.parentElement;
      if (!p || !p.getClientRects().length) continue; // сховане фільтром чи в згорнутому вузлі
      const s = t.data.toLowerCase();
      for (let i = s.indexOf(q); i >= 0; i = s.indexOf(q, i + q.length)) {
        const r = new Range(); r.setStart(t, i); r.setEnd(t, i + q.length); out.push(r);
      }
    }
  }
  return out;
}

function paintSearch() {
  const info = $('#searchInfo');
  info.hidden = !Search.q;
  info.textContent = Search.ranges.length ? `${Search.i + 1} / ${Search.ranges.length}` : 'не знайдено';
  if (!hasHL) return;
  if (Search.ranges.length) CSS.highlights.set('ssr-search', new Highlight(...Search.ranges)); else CSS.highlights.delete('ssr-search');
  const cur = Search.ranges[Search.i];
  if (cur) CSS.highlights.set('ssr-search-cur', new Highlight(cur)); else CSS.highlights.delete('ssr-search-cur');
}

function scrollToCurrent() {
  const cur = Search.ranges[Search.i];
  if (cur && cur.startContainer.parentElement) cur.startContainer.parentElement.scrollIntoView({ block: 'nearest' });
}

function runSearch(query) {
  Search.q = String(query || '').trim().toLowerCase();
  if (!Search.q) return clearSearch();
  expandMatches(Search.q);
  Search.ranges = collectRanges(Search.q);
  Search.i = Search.ranges.length ? 0 : -1;
  paintSearch();
  scrollToCurrent();
}

// Після нових рядків чи відкриття іншого запису — перераховуємо, не стрибаючи по екрану
function refreshSearch(expand = false) {
  clearTimeout(Search.timer);
  Search.timer = setTimeout(() => {
    if (!Search.q) return;
    if (expand) expandMatches(Search.q);
    Search.ranges = collectRanges(Search.q);
    Search.i = Search.ranges.length ? Math.min(Math.max(Search.i, 0), Search.ranges.length - 1) : -1;
    paintSearch();
  }, 120);
}

function stepSearch(dir) {
  if (!Search.ranges.length) return;
  Search.i = (Search.i + dir + Search.ranges.length) % Search.ranges.length;
  paintSearch();
  scrollToCurrent();
}

function clearSearch() {
  Search.q = ''; Search.ranges = []; Search.i = -1;
  if (hasHL) { CSS.highlights.delete('ssr-search'); CSS.highlights.delete('ssr-search-cur'); }
  $('#searchInfo').hidden = true;
}

window.panelSearch = (action, query) => {
  if (action === 'performSearch') runSearch(query);
  else if (action === 'nextSearchResult') stepSearch(1);
  else if (action === 'previousSearchResult') stepSearch(-1);
  else if (action === 'cancelSearch') clearSearch();
};

// Клавіатура, як у Network: ↑/↓ — сусідній рядок, Esc — закрити деталі
document.addEventListener('keydown', (ev) => {
  if (ev.target.closest('input, textarea') || document.querySelector('.drawer:not([hidden])')) return;
  if (ev.key === 'Escape') { if (selectedId != null) closeDetails(); else jumpToLatest(); return; }
  if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
  const rows = [...listEl.querySelectorAll('.row')].filter((r) => r.offsetParent !== null);
  if (!rows.length) return;
  ev.preventDefault();
  const i = rows.findIndex((r) => Number(r.dataset.id) === selectedId);
  const next = rows[i < 0 ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
  select(Number(next.dataset.id));
  next.scrollIntoView({ block: 'nearest' });
});

// Межа між потоком і деталями — тягнеться мишею
(() => {
  const split = $('#split');
  const setW = (w) => document.documentElement.style.setProperty('--listw', `${w}px`);
  const clamp = (w) => Math.max(220, Math.min(window.innerWidth - 260, w));
  const apply = () => setW(clamp(Number(S.listW) || Math.round(window.innerWidth * 0.42)));
  apply();
  window.addEventListener('resize', apply);
  split.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    const move = (e) => setW(clamp(e.clientX));
    const up = (e) => { S.listW = String(Math.round(clamp(e.clientX))); document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
})();

// ---------- виклики через міст ----------
let inflight = false, queued = false;

async function callWatched(reason) {
  if (inflight) { queued = true; return; }
  inflight = true;
  try {
    let watch;
    try { watch = JSON.parse(S.watch); } catch { throw new Error('Налаштування: «Методи» — некоректний JSON'); }
    const pv = await pageVars();
    const vars = { userIp: S.userIp, orderId: lastOrder.id, ...pv };
    const conn = connFor(lastPageUrl);
    if (!conn) throw new Error(`${originOf(lastPageUrl) || 'Ця сторінка'} не належить жодному середовищу — додай її в ⚙ → Середовища`);
    for (const w of [].concat(watch)) {
      // Звичайна сторінка (редирект на success/провайдера тощо) — checkoutId немає, тож і викликати нічого
      if (!vars.checkoutId && JSON.stringify(w.request ?? {}).includes('{{checkoutId}}')) {
        if (reason !== 'manual') {
          // той самий рядок підряд не повторюємо
          const prevNote = [...listEl.children].reverse().find((n) => !n.classList.contains('action'));
          if (!prevNote || !prevNote.classList.contains('skip')) addNote('skip', `${splitMethod(w.method).mth} не викликано: на сторінці немає checkoutId`);
          continue;
        }
      }
      const request = fillTemplate(w.request ?? {}, vars);
      const t0 = Date.now();
      const r = await bridgeRequest('call', {
        url: conn.url, bearer: conn.bearer, insecure: conn.insecure,
        headers: callHeaders(), method: w.method, request,
      });
      addEntry({
        source: 'live', time: t0, method: r.method || w.method, request, reason, env: conn.env, url: conn.url,
        ok: !!r.ok, response: r.response, status: r.status, error: r.error, durationMs: r.durationMs, command: r.command, warnings: r.warnings,
      });
    }
  } catch (err) {
    addNote('err', err.message);
  } finally {
    inflight = false;
    if (queued) { queued = false; callWatched('queued'); }
  }
}

let debounce = null;
const scheduleAuto = (reason) => {
  if (S.auto !== '1') return;
  clearTimeout(debounce);
  debounce = setTimeout(() => callWatched(reason), 400); // кілька запитів від одного кліку → один виклик
};

// ---------- міст: native (Chrome запускає сам) або HTTP (запущений у терміналі) ----------
const hasRuntime = !!(window.chrome && chrome.runtime && chrome.runtime.id && chrome.runtime.connect);
const Bridge = { port: null, native: { running: false, starting: false, error: '' }, http: null, wanted: false, seq: 0, waiters: new Map() };

function connectBg() {
  if (!hasRuntime) return;
  try { Bridge.port = chrome.runtime.connect({ name: 'panel' }); } catch { Bridge.port = null; return; }
  Bridge.port.onMessage.addListener((m) => {
    if (m.type === 'state') {
      Bridge.native = m;
      if (m.running) checkForUpdate();
      if (!m.running && !m.starting) checkHttp(); else renderBridge();
      return;
    }
    const w = Bridge.waiters.get(m.id);
    if (w) { Bridge.waiters.delete(m.id); w(m.result); }
  });
  Bridge.port.onDisconnect.addListener(() => {
    // service worker перезапустився — підключаємось знову
    Bridge.port = null;
    Bridge.native = { running: false, starting: false, error: '' };
    renderBridge();
    setTimeout(() => { connectBg(); if (Bridge.wanted) startBridge(); }, 1000);
  });
}
function startBridge() { Bridge.wanted = true; if (Bridge.port) Bridge.port.postMessage({ type: 'start' }); }
function stopBridge() { Bridge.wanted = false; if (Bridge.port) Bridge.port.postMessage({ type: 'stop' }); }

async function waitStarting(ms) {
  for (let t = 0; t < ms && Bridge.native.starting; t += 100) await new Promise((r) => setTimeout(r, 100));
}

const httpBase = () => (S.bridge || DEFAULTS.bridge).replace(/\/$/, '');

async function bridgeRequest(op, payload) {
  if (Bridge.native.starting) await waitStarting(5000);
  if (Bridge.native.running && Bridge.port) {
    return new Promise((resolve) => {
      const id = ++Bridge.seq;
      const to = setTimeout(() => { Bridge.waiters.delete(id); resolve({ ok: false, error: 'Міст не відповів за 60 с' }); }, 60000);
      Bridge.waiters.set(id, (r) => { clearTimeout(to); resolve(r); });
      Bridge.port.postMessage({ type: 'rpc', id, op, payload });
    });
  }
  try {
    const r = await (await fetch(`${httpBase()}/${op}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })).json();
    Bridge.http = true;
    renderBridge();
    return r;
  } catch {
    Bridge.http = false;
    renderBridge();
    return { ok: false, error: bridgeHint() };
  }
}

function bridgeHint() {
  if (Bridge.native.error === 'not-installed') return 'Міст не встановлено. Один раз запусти ./install.sh у папці grpc-devtools — далі він запускатиметься сам.';
  if (hasRuntime && !Bridge.wanted) return 'Міст вимкнено — натисни кнопку «міст» угорі праворуч.';
  if (Bridge.native.error) return `Міст не запустився: ${Bridge.native.error}`;
  return `Міст недоступний (${httpBase()}). Запусти ./install.sh або вручну: node bridge/grpc-bridge.js`;
}

async function checkHttp() {
  try { Bridge.http = !!(await (await fetch(`${httpBase()}/health`)).json()).ok; } catch { Bridge.http = false; }
  renderBridge();
  if (Bridge.http) checkForUpdate();
}

function renderBridge() {
  const p = $('#bridgeState');
  let text, cls, title;
  if (Bridge.native.running) { text = 'міст: вкл'; cls = 'ok'; title = `Міст запущено Chrome (${Bridge.native.engine || 'node'}). Клік — вимкнути`; }
  else if (Bridge.native.starting) { text = 'міст: …'; cls = ''; title = 'Запускаю міст'; }
  else if (Bridge.http) { text = 'міст: термінал'; cls = 'ok'; title = `Міст, запущений вручну (${httpBase()})`; }
  else if (Bridge.native.error === 'not-installed') { text = 'міст: не встановлено'; cls = 'bad'; title = 'Один раз запусти ./install.sh у папці grpc-devtools'; }
  else if (hasRuntime) { text = 'міст: вимк'; cls = 'off'; title = 'Клік — увімкнути міст' + (Bridge.native.error ? ` (${Bridge.native.error})` : ''); }
  else { text = Bridge.http === false ? 'міст: нема' : 'міст: ?'; cls = Bridge.http === false ? 'bad' : ''; title = bridgeHint(); }
  p.textContent = text;
  p.className = 'pill ' + cls;
  p.title = title;
  // Працює — не відволікаємо; видно лише коли міст вимкнено чи недоступний
  p.hidden = cls === 'ok';
}

// ---------- оновлення з git ----------
let updateChecked = 0;
async function checkForUpdate(force = false) {
  if (!force && Date.now() - updateChecked < 6 * 3600 * 1000) return;
  updateChecked = Date.now();
  const r = await bridgeRequest('checkUpdate', {});
  const bar = $('#updateBar');
  if (!r.ok || !r.git || !r.behind) { bar.hidden = true; return; }
  bar.textContent = '';
  bar.append(el('span', {}, `Є оновлення SSR State v${r.remote} (зараз v${r.local}).`),
    el('button', { class: 'primary upd', onclick: applyUpdate }, '⟳ Оновити'),
    el('button', { class: 'mini ghost', title: 'Нагадати пізніше', onclick: () => { bar.hidden = true; } }, '×'));
  bar.hidden = false;
}

async function applyUpdate() {
  const bar = $('#updateBar');
  bar.textContent = 'Оновлюю…';
  const r = await bridgeRequest('applyUpdate', {});
  if (!r.ok) { bar.textContent = `Не вдалося оновити: ${r.error}`; return; }
  bar.textContent = `Оновлено до v${r.version}. ${r.restartBridge ? 'Перезапусти міст у терміналі, потім ' : ''}закрий і знову відкрий DevTools.` +
    (r.stashed ? ` Твої локальні зміни (${r.stashed}) відкладено: повернути — git stash pop у папці SSR State.` : '');
  // Перезавантажуємо розширення, щоб Chrome підхопив нові файли
  if (hasRuntime && chrome.runtime.reload) setTimeout(() => chrome.runtime.reload(), 1500);
}

$('#bridgeState').onclick = () => {
  if (!hasRuntime) return checkHttp();
  if (Bridge.native.running || Bridge.native.starting) stopBridge(); else startBridge();
};

// ---------- події від devtools.js ----------
window.ingest = (evt) => {
  if (evt.kind === 'nav') {
    addNote('nav', `↻ ${fmtClock(evt.time)}  ${evt.url}`);
    setTimeout(pageVars, 500);
    return;
  }
  addAction(evt);
  const st = Number(evt.httpStatus) || 0;
  // На редирект (3xx) не викликаємо — дочекаємось сторінки, куди він веде
  if (st >= 300 && st < 400) return;
  scheduleAuto(`${evt.method} ${shortUrl(evt.url)}`);
};

// ---------- імпорт з логів ----------
function parseLogLines(text) {
  const out = [], errors = [];
  text.split('\n').forEach((line, i) => {
    line = line.trim();
    if (!line) return;
    const start = line.indexOf('{');
    if (start < 0) return errors.push(i + 1);
    let o;
    try { o = JSON.parse(line.slice(start)); } catch { return errors.push(i + 1); }
    if (typeof o.message === 'string' && o.message.trim().startsWith('{')) {
      try { o = { ...JSON.parse(o.message), '@timestamp': o['@timestamp'] ?? o.timestamp }; } catch {}
    }
    if (!o.grpc_method) return errors.push(i + 1);
    const ts = Date.parse(o['@timestamp'] || o.timestamp || o.time || '') || Date.now();
    out.push({
      source: 'log', time: ts, method: o.grpc_method, request: o.grpc_request, response: o.grpc_response,
      duration: o.duration, ok: !o.grpc_error && !o.error, error: o.grpc_error || o.error,
    });
  });
  out.sort((a, b) => a.time - b.time);
  return { out, errors };
}

// ---------- редактор логів ----------
function logRow(t = {}) {
  const name = el('input', { class: 'l-name', placeholder: 'Назва кнопки, напр. Checkout' });
  name.value = t.name || '';
  // Колір кнопки: порожньо — звичайна сіра; ↺ повертає без кольору
  const color = el('input', { type: 'color', class: 'l-color', title: 'Колір кнопки' });
  const reset = el('button', { type: 'button', class: 'mini ghost l-reset', title: 'Без кольору' }, '↺');
  const setColor = (c) => { color.value = c || '#8a8a8a'; color.dataset.unset = c ? '' : '1'; reset.hidden = !c; };
  color.addEventListener('input', () => { color.dataset.unset = ''; reset.hidden = false; });
  reset.onclick = () => setColor('');
  setColor(t.color);
  const url = el('input', { class: 'l-url', placeholder: 'https://logs.example.com/search?q={{checkoutId}}  або  https://admin.example.com/orders/{{orderId}}  — можна справжню лінку з ID, дати стануть {{today}}' });
  url.value = t.url || '';
  return el('div', { class: 'l-row' }, name, el('span', { class: 'l-colorbox' }, color, reset), url,
    el('button', { type: 'button', class: 'mini danger', title: 'Прибрати', onclick: (ev) => ev.target.closest('.l-row').remove() }, '×'));
}
function renderLogEditor() {
  const box = $('#logList');
  box.textContent = '';
  const ts = parseLogTemplates(S.logTemplates);
  (ts.length ? ts : [{}]).forEach((t) => box.append(logRow(t)));
}
const readLogEditor = () => [...document.querySelectorAll('#logList .l-row')]
  .map((r) => {
    const c = r.querySelector('.l-color');
    return { name: r.querySelector('.l-name').value.trim(), url: templatize(r.querySelector('.l-url').value.trim()), color: c.dataset.unset ? '' : c.value };
  })
  .filter((t) => t.name || t.url);
$('#logAdd').onclick = () => { $('#logList').append(logRow()); $('#logList').lastChild.querySelector('input').focus(); };

// ---------- редактор середовищ ----------
function siteRow(value = '') {
  const inp = el('input', { class: 'e-site', placeholder: 'https://checkout.example.com  (можна з *: https://checkout-pr-*.example.com)' });
  inp.value = value;
  return el('div', { class: 'e-siterow' }, inp, el('button', { type: 'button', class: 'mini', title: 'Прибрати', onclick: (ev) => ev.target.closest('.e-siterow').remove() }, '×'));
}

function envCard(env = {}) {
  const v = (cls, val, attrs = {}) => { const i = el('input', { class: cls, ...attrs }); i.value = val || ''; return i; };
  const sites = el('div', { class: 'e-sites' }, ...(env.sites && env.sites.length ? env.sites : ['']).map(siteRow));
  const status = el('span', { class: 'e-status muted' });
  const hosts = (env.sites || []).map((x) => x.replace(/^[a-z]+:\/\//i, ''));
  const summaryText = () => {
    const name = card.querySelector('.e-name').value.trim() || 'без назви';
    const ss = [...card.querySelectorAll('.e-site')].map((i) => i.value.trim().replace(/^[a-z]+:\/\//i, '')).filter(Boolean);
    return `${name} · ${ss[0] || 'немає сторінок'}${ss.length > 1 ? ` +${ss.length - 1}` : ''}`;
  };
  const sum = el('summary', {}, el('span', { class: 'e-sum' }, `${env.name || 'без назви'} · ${hosts[0] || 'немає сторінок'}${hosts.length > 1 ? ` +${hosts.length - 1}` : ''}`));
  // Заведене середовище — згорнуте в один рядок; нове чи неповне — відкрите
  const complete = env.name && env.grpcUrl && hosts.length;
  const card = el('details', { class: 'env-card', open: !complete }, sum,
    el('div', { class: 'e-grid' },
      v('e-name', env.name, { placeholder: 'Назва, напр. Rel', title: 'Назва середовища' }),
      v('e-url', env.grpcUrl, { placeholder: 'gRPC URL, напр. https://grpc.example.com:443', title: 'gRPC URL' }),
      v('e-token', env.token, { type: 'password', placeholder: 'Bearer токен', title: 'Bearer токен (без слова Bearer)' }),
      el('label', { class: 'row', title: 'Не перевіряти TLS-сертифікат' }, (() => { const c = el('input', { type: 'checkbox', class: 'e-insecure' }); c.checked = !!env.insecure; return c; })(), ' insecure'),
      el('button', { type: 'button', class: 'mini danger', title: 'Видалити середовище', onclick: () => card.remove() }, '×')),
    el('div', { class: 'muted small' }, 'Сторінки:'),
    sites,
    el('div', { class: 'e-actions' },
      el('button', { type: 'button', class: 'mini', onclick: () => { sites.append(siteRow()); sites.lastChild.querySelector('input').focus(); } }, '+ сторінка'),
      el('button', { type: 'button', class: 'mini', onclick: async () => {
        const e = readCard(card);
        status.textContent = 'Перевіряю…';
        const r = await bridgeRequest('list', { url: e.grpcUrl, bearer: e.token, insecure: e.insecure, refresh: true });
        status.textContent = r.ok ? `✓ ${r.services.length} сервіс(ів), ${r.services.reduce((n, x) => n + x.methods.length, 0)} методів` : `✗ ${r.error}`;
        status.className = 'e-status ' + (r.ok ? 'ok' : 'err');
      } }, 'перевірити'),
      status));
  card.addEventListener('input', () => { sum.firstChild.textContent = summaryText(); });
  return card;
}

function readCard(card) {
  return {
    name: card.querySelector('.e-name').value.trim(),
    grpcUrl: card.querySelector('.e-url').value.trim(),
    token: card.querySelector('.e-token').value.trim().replace(/^Bearer\s+/i, ''),
    insecure: card.querySelector('.e-insecure').checked,
    sites: [...card.querySelectorAll('.e-site')].map((i) => i.value.trim().replace(/\/+$/, '')).filter(Boolean),
  };
}
const readEnvEditor = () => [...document.querySelectorAll('#envList .env-card')].map(readCard)
  .filter((e) => e.name || e.grpcUrl || e.token || e.sites.length);

function renderEnvEditor() {
  const box = $('#envList');
  box.textContent = '';
  const envs = loadEnvs();
  for (const e of envs) box.append(envCard(e));
  if (!envs.length) $('#envAdd').click();
}
$('#envAdd').onclick = () => {
  // нове середовище одразу з адресою поточної сторінки, якщо вона ще нікому не належить
  let origin = '';
  try { origin = new URL(lastPageUrl).origin; } catch {}
  const card = envCard({ sites: origin && !envForUrl(lastPageUrl, readEnvEditor()) ? [origin] : [] });
  $('#envList').append(card);
  card.querySelector('.e-name').focus();
};

// ---------- тулбар і налаштування ----------
const FIELDS = ['userIp', 'manualCheckoutId', 'checkoutRe', 'headers', 'watch'];
function openSettings() {
  for (const f of FIELDS) $('#s_' + f).value = S[f];
  renderEnvEditor();
  renderLogEditor();
  showMethodNow();
  $('#s_methods').textContent = ''; $('#s_listMsg').textContent = '';
  $('#s_err').textContent = '';
  $('#settings').hidden = !$('#settings').hidden;
  $('#import').hidden = true;
}
$('#settingsBtn').onclick = openSettings;
$('#s_save').onclick = () => {
  try { JSON.parse($('#s_watch').value); } catch (e) { $('#s_err').textContent = 'Методи: некоректний JSON — ' + e.message; return; }
  // Вставили сам ID у поле шаблону — переносимо в «checkoutId вручну», шаблон повертаємо стандартний
  const reVal = $('#s_checkoutRe').value.trim();
  if (ID_LIKE.test(reVal)) {
    if (!$('#s_manualCheckoutId').value.trim()) $('#s_manualCheckoutId').value = reVal;
    $('#s_checkoutRe').value = DEFAULTS.checkoutRe;
  }
  try { new RegExp($('#s_checkoutRe').value); } catch (e) { $('#s_err').textContent = 'Regex: ' + e.message; return; }
  // Логи: справжній ID у вставленій лінці → {{checkoutId}}
  const logs = readLogEditor();
  const noName = logs.find((t) => !t.name);
  if (noName) { $('#s_err').textContent = 'У кожного логу має бути назва кнопки'; return; }
  const noId = logs.find((t) => !/^https?:\/\//i.test(t.url) || !usedVars(t.url).length);
  if (noId) { $('#s_err').textContent = `«${noId.name}»: потрібна лінка, де є {{checkoutId}} чи {{orderId}} (або справжній ID)`; return; }
  S.logTemplates = logs.map((t) => `${t.name} | ${t.url}${t.color ? ` | ${t.color}` : ''}`).join('\n');
  const envs = readEnvEditor();
  const noUrl = envs.find((e) => !e.grpcUrl);
  if (noUrl) { $('#s_err').textContent = `Середовище «${noUrl.name || 'без назви'}»: вкажи gRPC URL`; return; }
  const noSites = envs.find((e) => !e.sites.length);
  if (noSites) { $('#s_err').textContent = `Середовище «${noSites.name || 'без назви'}»: додай хоча б одну сторінку`; return; }
  S.envs = JSON.stringify(envs);
  showEnv(lastPageUrl);
  for (const f of FIELDS) S[f] = $('#s_' + f).value.trim();
  syncIp();
  $('#settings').hidden = true;
  if (!Bridge.native.running) checkHttp();
  pageVars();
  renderLogBar();
  if (selectedId != null) renderDetails(items.get(selectedId));
};

const VAR_FIELDS = { checkoutId: '{{checkoutId}}', userIp: '{{userIp}}', userAgent: '{{userAgent}}', orderId: '{{orderId}}' };
function withVars(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, k in VAR_FIELDS && (v === '' || v == null) ? VAR_FIELDS[k] : withVars(v)]));
}
const bridgePost = (path, payload) => bridgeRequest(path.replace(/^\//, ''), payload);

// ---------- вибір методу з reflection ----------
// Підключення — середовище відкритої сторінки (з редактора, ще до збереження), інакше перше
function formConn() {
  const envs = readEnvEditor();
  const env = envForUrl(lastPageUrl, envs) || envs[0];
  return env ? { url: env.grpcUrl, bearer: env.token, insecure: env.insecure, headers: parseHeaders($('#s_headers').value), refresh: true, env: env.name } : null;
}

function showMethodNow() {
  let w = [];
  try { w = [].concat(JSON.parse($('#s_watch').value)); } catch {}
  $('#s_methodNow').textContent = w.length ? w.map((x) => String(x.method).split('/').slice(-2).join('/')).join(', ') : 'не обрано';
}

$('#s_list').onclick = async () => {
  const box = $('#s_methods'), msg = $('#s_listMsg');
  const conn = formConn();
  box.textContent = '';
  if (!conn || !conn.url) { msg.textContent = 'Спершу заповни середовище (gRPC URL і токен)'; return; }
  msg.textContent = `Питаю сервер (${conn.env || 'середовище'})…`;
  const r = await bridgeRequest('list', conn);
  if (!r.ok) { msg.textContent = r.error; return; }
  msg.textContent = 'Клікни метод:';
  let current = [];
  try { current = [].concat(JSON.parse($('#s_watch').value)).map((x) => x.method); } catch {}
  for (const sv of r.services) {
    box.append(el('div', { class: 'svc-h' }, sv.service.split('.').pop()));
    for (const m of sv.methods) {
      const path = '/' + m.replace(/\.(\w+)$/, '/$1');
      const row = el('div', { class: 'mrow' + (current.includes(path) ? ' in' : ''), title: path }, path.split('/').pop());
      row.onclick = async () => {
        msg.textContent = 'Беру шаблон запиту…';
        let request = {};
        const t = await bridgeRequest('template', { ...conn, method: path });
        if (t.ok) request = withVars(t.request);
        $('#s_watch').value = JSON.stringify([{ method: path, request }], null, 2);
        showMethodNow();
        box.querySelectorAll('.mrow.in').forEach((x) => x.classList.remove('in'));
        row.classList.add('in');
        msg.textContent = `Обрано ${path.split('/').pop()} — натисни «Зберегти»`;
      };
      box.append(row);
    }
  }
};

$('#s_watch').addEventListener('input', showMethodNow);
$('#importBtn').onclick = () => { $('#import').hidden = !$('#import').hidden; $('#settings').hidden = true; $('#importErr').textContent = ''; };
$('#importGo').onclick = () => {
  const { out, errors } = parseLogLines($('#importText').value);
  out.forEach(addEntry);
  $('#importErr').textContent = errors.length ? `Пропущено рядки: ${errors.join(', ')}` : '';
  if (out.length && !errors.length) { $('#importText').value = ''; $('#import').hidden = true; }
};

$('#callNow').onclick = () => callWatched('manual');
$('#jump').onclick = jumpToLatest;
// версія в підписі — з manifest.json
try { const v = chrome.runtime.getManifest().version; $('#creditVer').firstChild.textContent = `SSR State v${v} · made by `; } catch {}
$('#envChip').onclick = () => { if ($('#settings').hidden) openSettings(); };
$('#clear').onclick = () => { closeDetails(); listEl.textContent = ''; items.clear(); lastBy.clear(); unseen = 0; renderJump(); $('#empty').hidden = false; if (Search.q) refreshSearch(); };

function bindToggle(id, key, cls) {
  const box = $('#' + id);
  box.checked = S[key] === '1';
  const apply = () => { S[key] = box.checked ? '1' : '0'; if (cls) document.body.classList.toggle(cls.name, cls.on === box.checked); };
  box.onchange = apply; apply();
}
bindToggle('auto', 'auto');
bindToggle('onlyChanges', 'onlyChanges', { name: 'only-changes', on: true });
bindToggle('showActions', 'showActions', { name: 'hide-actions', on: false });

// user-agent у тулбарі — будь-який текст; порожньо — вбудований ssr-state/…
// (перехід зі старого перемикача «UA як SSR»)
try { if (localStorage.getItem('gsc.ssrUa') === '1' && localStorage.getItem('gsc.grpcUa') === null) S.grpcUa = 'grpc-node-js/1.14.7'; localStorage.removeItem('gsc.ssrUa'); } catch {}
$('#tbUa').value = S.grpcUa;
$('#tbUa').addEventListener('input', (e) => { S.grpcUa = e.target.value.trim(); });
$('#tbUa').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); $('#callNow').click(); } });

// userIp у тулбарі — те саме значення, що в ⚙ → Додатково
const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+:[0-9a-f:.]*$/i;
function syncIp() {
  const box = $('#tbIp'), v = S.userIp;
  if (document.activeElement !== box) box.value = v;
  box.classList.toggle('bad', !!v && !IP_RE.test(v));
  if (!$('#settings').hidden) $('#s_userIp').value = v;
}
$('#tbIp').addEventListener('input', (e) => {
  S.userIp = e.target.value.trim();
  e.target.classList.toggle('bad', !!S.userIp && !IP_RE.test(S.userIp));
  if (!$('#settings').hidden) $('#s_userIp').value = S.userIp;
});
$('#tbIp').addEventListener('change', syncIp);
$('#tbIp').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); $('#callNow').click(); } });
syncIp();

function applyFilter(only) {
  const f = $('#filter').value.trim().toLowerCase();
  const rows = only ? [only] : listEl.querySelectorAll('.row');
  for (const r of rows) {
    const hay = r.dataset.method || r.dataset.url || '';
    r.classList.toggle('hidden-by-filter', !!f && !hay.includes(f));
  }
}
$('#filter').oninput = () => { applyFilter(); if (Search.q) refreshSearch(); };
$('#showActions').addEventListener('change', () => { if (Search.q) refreshSearch(); });
$('#onlyChanges').addEventListener('change', () => { if (Search.q) refreshSearch(); });

pageVars();
connectBg();
if (hasRuntime && S.autoBridge === '1') startBridge(); else checkHttp();
renderBridge();

// --- ВАШ НОВИЙ КОД ДЛЯ КНОПКИ "Get IP" ---
const btn = document.getElementById('btn');
const out = document.getElementById('out');

if (btn && out) {
  btn.addEventListener('click', async () => {
    try {
      const res = await fetch('http://127.0.0.1:3111/ip');
      const data = await res.json();

      if (data.ok) {
         out.textContent = 'IP підставлено'

        // 1. Беремо IP з масиву list (перший елемент)
        const ipFromList = data.list && data.list.length > 0 ? data.list[0].ip : '';
        if (ipFromList) {
          const tbIp = document.getElementById('tbIp');
          if (tbIp) {
            tbIp.value = ipFromList;
            S.userIp = ipFromList; // Оновлюємо внутрішній стан розширення!
          }
        }

        // 2. Беремо User-Agent (він є в data.userAgent, якщо ви оновили server.js)
        if (data.userAgent) {
          const tbUa = document.getElementById('tbUa');
          if (tbUa) {
            tbUa.value = data.userAgent;
            S.grpcUa = data.userAgent; // Оновлюємо внутрішній стан!
          }
        }
      } else {
        out.textContent = 'Помилка сервера: ' + data.error;
      }
    } catch (err) {
      out.textContent = "Помилка з'єднання: " + err.message;
    }
  });
}