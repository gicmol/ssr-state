// SSR State · © 2026 bugkachu. Made by bugkachu.
// Спільна логіка для HTTP-моста і native-моста: op + параметри → результат
'use strict';

const grpc = require('./grpc-client');
const updater = require('./updater');

const OPS = {
  list: grpc.listMethods,
  call: grpc.callMethod,
  template: grpc.requestTemplate,
};

async function dispatch(op, o = {}) {
  if (op === 'health') return { ok: true, engine: `node ${process.version}`, version: updater.localVersion() };
  if (op === 'checkUpdate') return updater.checkUpdate();
  if (op === 'applyUpdate') return updater.applyUpdate();
  const handler = OPS[op];
  if (!handler) return { ok: false, error: `unknown op ${op}` };
  if (!o.url) return { ok: false, error: 'Вкажи URL gRPC-сервісу в налаштуваннях (⚙)' };
  if (op !== 'list' && !o.method) return { ok: false, error: 'method обовʼязковий' };
  try {
    return await handler(o);
  } catch (e) {
    return { ok: false, error: e.message, status: e.grpc, warnings: [] };
  }
}

module.exports = { dispatch };
