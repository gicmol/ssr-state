// SSR State · © 2026 bugkachu. Made by bugkachu.
// Service worker: тримає зʼєднання з native-мостом.
// Вкладка SSR State підключається сюди; коли закриваються всі DevTools з цією вкладкою — міст зупиняється.
'use strict';

const HOST = 'com.grpc_state_canvas.bridge';
const panels = new Set();
const pending = new Map(); // nativeId → { port, id }
let native = null;
let state = { running: false, starting: false, error: '' };
let seq = 0;

function broadcast() {
  for (const p of panels) { try { p.postMessage({ type: 'state', ...state }); } catch {} }
}

function startNative() {
  if (native) return;
  state = { running: false, starting: true, error: '' };
  broadcast();
  try {
    native = chrome.runtime.connectNative(HOST);
  } catch (e) {
    native = null;
    state = { running: false, starting: false, error: e.message };
    return broadcast();
  }
  const myNative = native;
  myNative.onMessage.addListener((m) => {
    if (m.id === 0) { // відповідь на перевірку здоровʼя
      state = { running: true, starting: false, error: '', engine: m.result && m.result.engine };
      return broadcast();
    }
    const w = pending.get(m.id);
    if (!w) return;
    pending.delete(m.id);
    try { w.port.postMessage({ id: w.id, result: m.result }); } catch {}
  });
  myNative.onDisconnect.addListener(() => {
    const err = (chrome.runtime.lastError && chrome.runtime.lastError.message) || '';
    if (native === myNative) native = null;
    for (const [, w] of pending) { try { w.port.postMessage({ id: w.id, result: { ok: false, error: 'Міст зупинився' + (err ? `: ${err}` : '') } }); } catch {} }
    pending.clear();
    state = { running: false, starting: false, error: /not found/i.test(err) ? 'not-installed' : err };
    broadcast();
  });
  myNative.postMessage({ id: 0, op: 'health' });
}

function stopNative() {
  if (!native) return;
  const n = native;
  native = null;
  try { n.disconnect(); } catch {}
  state = { running: false, starting: false, error: '' };
  broadcast();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'panel') return;
  panels.add(port);
  port.postMessage({ type: 'state', ...state });
  port.onMessage.addListener((m) => {
    if (m.type === 'start') return startNative();
    if (m.type === 'stop') return stopNative();
    if (m.type === 'rpc') {
      if (!native) return port.postMessage({ id: m.id, result: { ok: false, error: 'Міст вимкнено' } });
      const nid = ++seq;
      pending.set(nid, { port, id: m.id });
      native.postMessage({ id: nid, op: m.op, payload: m.payload });
    }
  });
  port.onDisconnect.addListener(() => {
    panels.delete(port);
    for (const [k, w] of pending) if (w.port === port) pending.delete(k);
    if (!panels.size) stopNative(); // DevTools закрито — міст більше не потрібен
  });
});

// Іконка розширення (або Alt+Shift+F) відкриває Redis Forms окремою вкладкою браузера.
// Якщо вона вже відкрита — перемикає на неї.
const REDIS_URL = chrome.runtime.getURL(location.pathname.replace(/^\//, '').replace(/background\.js$/, 'redis/app.html'));
chrome.action.onClicked.addListener(async () => {
  const [tab] = await chrome.tabs.query({ url: REDIS_URL });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: REDIS_URL });
  }
});
