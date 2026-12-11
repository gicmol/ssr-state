// SSR State · © 2026 bugkachu. Made by bugkachu.
// Живе, поки відкриті DevTools: ловить дії сторінки навіть до відкриття вкладки.
const SKIP_TYPES = new Set(['image', 'stylesheet', 'script', 'font', 'media', 'manifest', 'ping', 'websocket']);
const SKIP_URL = /\.(js|mjs|css|map|png|jpe?g|gif|svg|ico|woff2?|ttf|webp)(\?|$)/i;

let panelWin = null;
const buffer = [];

function emit(evt) {
  if (panelWin && panelWin.ingest) panelWin.ingest(evt);
  else { buffer.push(evt); if (buffer.length > 300) buffer.shift(); }
}

chrome.devtools.network.onRequestFinished.addListener((req) => {
  const type = req._resourceType || '';
  if (SKIP_TYPES.has(type) || SKIP_URL.test(req.request.url)) return;
  if (req.request.url.startsWith('data:')) return;
  emit({
    kind: 'action',
    method: req.request.method,
    url: req.request.url,
    type,
    httpStatus: req.response.status,
    redirectURL: req.response.redirectURL || '',
    time: Date.parse(req.startedDateTime) || Date.now(),
  });
});

chrome.devtools.network.onNavigated.addListener((url) => emit({ kind: 'nav', url, time: Date.now() }));

// Шлях до panel.html відносно кореня розширення: працює і коли встановлено
// папку grpc-devtools, і коли grpc-devtools/extension
const PANEL = location.pathname.replace(/^\//, '').replace(/devtools\.html$/, 'panel.html');

chrome.devtools.panels.create('SSR State', '', PANEL, (panel) => {
  panel.onShown.addListener((win) => {
    if (panelWin === win) return;
    panelWin = win;
    while (buffer.length) win.ingest(buffer.shift());
  });
  // Cmd/Ctrl+F: рядок пошуку малюють самі DevTools, а шукати мусить вкладка
  panel.onSearch.addListener((action, query) => {
    if (panelWin && panelWin.panelSearch) panelWin.panelSearch(action, query);
  });
});

// Друга вкладка: Redis Forms — фільтр form:* ключів з Redis Commander (extension/redis/)
const REDIS = PANEL.replace(/panel\.html$/, 'redis/app.html');
const REDIS_THEME = chrome.devtools.panels.themeName === 'dark' ? 'dark' : 'light';
chrome.devtools.panels.create('Redis Forms', '', REDIS + '?panel=1&theme=' + REDIS_THEME);
