#!/usr/bin/env node
// SSR State · © 2026 bugkachu. Made by bugkachu.
// Локальний міст: вкладка DevTools → цей сервер → gRPC-сервіс (HTTP/2, server reflection).
// Без залежностей, потрібен лише Node.js 18+. grpcurl не потрібен.
// Слухає тільки 127.0.0.1 і приймає запити лише від розширень Chrome.
// Запуск: node bridge/grpc-bridge.js
'use strict';

const http = require('node:http');
const { dispatch } = require('./dispatch');

const PORT = Number(process.env.PORT) || 7777;

function send(res, status, obj, origin) {
  if (res.headersSent) return;
  const h = { 'Content-Type': 'application/json' };
  if (origin) h['Access-Control-Allow-Origin'] = origin;
  res.writeHead(status, h);
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 5e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

const ROUTES = new Set(['/list', '/call', '/template', '/checkUpdate', '/applyUpdate']);

http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  // Сторінки з інтернету теж можуть стукати на localhost — їх відсікаємо
  if (origin && !origin.startsWith('chrome-extension://')) return send(res, 403, { error: 'forbidden origin' });

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, GET',
      'Access-Control-Allow-Headers': 'content-type',
    });
    return res.end();
  }

  if (req.method === 'GET' && req.url === '/health') {
    return send(res, 200, { ok: true, engine: `node ${process.version}, http2` }, origin);
  }

  if (req.method !== 'POST' || !ROUTES.has(req.url)) return send(res, 404, { error: 'not found' }, origin);

  const t0 = Date.now();
  let o;
  try { o = await readJson(req); } catch (e) { return send(res, 400, { ok: false, error: e.message }, origin); }
  const r = await dispatch(req.url.slice(1), o);
  // Після оновлення код моста на диску новий — підкажемо перезапустити термінальний міст
  if (req.url === '/applyUpdate' && r.ok) r.restartBridge = true;
  const what = req.url === '/list' ? 'list' : `${req.url.slice(1)} ${o.method}`;
  console.log(`${new Date().toISOString()}  ${what}  ${r.ok ? 'OK' : 'ERROR: ' + r.error}  ${Date.now() - t0}ms`);
  send(res, 200, r, origin);
}).on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\nПорт ${PORT} зайнятий — схоже, міст уже запущений в іншому вікні.`);
    console.error('Зупини його (Ctrl + C там) або виконай: pkill -f grpc-bridge.js\n');
  } else console.error(e);
  process.exit(1);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`gRPC bridge слухає http://127.0.0.1:${PORT}  (node ${process.version})`);
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) console.error(`⚠ Потрібен Node.js 18+, у тебе ${process.version}. Онови: brew install node`);
});
