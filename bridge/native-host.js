// SSR State · © 2026 bugkachu. Made by bugkachu.
// Native messaging host: Chrome запускає цей процес сам, коли відкривається вкладка SSR State,
// і закриває, коли закриваються DevTools. Протокол: 4 байти довжини (LE) + JSON, через stdin/stdout.
// УВАГА: нічого не писати в stdout, крім повідомлень протоколу — логи йдуть у stderr.
'use strict';

const { dispatch } = require('./dispatch');

const MAX_OUT = 1024 * 1024; // Chrome приймає від host не більше 1 МБ на повідомлення

function send(obj) {
  let body = Buffer.from(JSON.stringify(obj), 'utf8');
  if (body.length > MAX_OUT) {
    body = Buffer.from(JSON.stringify({ id: obj.id, result: { ok: false, error: `Відповідь завелика для native-моста (${Math.round(body.length / 1024)} КБ > 1 МБ). Запусти HTTP-міст: node bridge/grpc-bridge.js` } }), 'utf8');
  }
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

async function handle(msg) {
  const t0 = Date.now();
  const result = await dispatch(msg.op, msg.payload);
  process.stderr.write(`${new Date().toISOString()} ${msg.op} ${msg.payload && msg.payload.method || ''} ${result.ok ? 'OK' : 'ERROR: ' + result.error} ${Date.now() - t0}ms\n`);
  send({ id: msg.id, result });
  if (msg.op === 'applyUpdate' && result.ok) setTimeout(() => process.exit(0), 300);
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32LE(0);
    if (buf.length < 4 + len) break;
    const raw = buf.subarray(4, 4 + len).toString('utf8');
    buf = buf.subarray(4 + len);
    let msg;
    try { msg = JSON.parse(raw); } catch { continue; }
    handle(msg).catch((e) => send({ id: msg.id, result: { ok: false, error: e.message } }));
  }
});
// Chrome закрив з'єднання (DevTools закрито або натиснуто «вимкнути міст») — виходимо
process.stdin.on('end', () => process.exit(0));
process.on('uncaughtException', (e) => process.stderr.write(`uncaught: ${e.stack}\n`));
