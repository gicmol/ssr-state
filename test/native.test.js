const { spawn } = require('child_process');
const p = spawn(__dirname + '/../bridge/native-host.sh');
let buf = Buffer.alloc(0); const waiters = new Map();
p.stdout.on('data', d => { buf = Buffer.concat([buf, d]); while (buf.length >= 4) { const n = buf.readUInt32LE(0); if (buf.length < 4 + n) break; const m = JSON.parse(buf.subarray(4, 4 + n)); buf = buf.subarray(4 + n); waiters.get(m.id)(m.result); } });
let id = 0;
const ask = (op, payload) => new Promise(r => { const i = ++id; waiters.set(i, r); const b = Buffer.from(JSON.stringify({ id: i, op, payload })); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); p.stdin.write(Buffer.concat([h, b])); });
(async () => {
  const conn = { url: 'http://127.0.0.1:50051', bearer: 'test-token' };
  console.log('health', await ask('health'));
  const l = await ask('list', conn); console.log('list', l.ok, l.services[0].methods);
  const c = await ask('call', { ...conn, method: '/example.checkout.v1.StateService/GetState', request: { checkoutId: 'cm1_native' } });
  console.log('call', c.ok, c.response.state.payment);
  p.stdin.end();
  p.on('exit', code => console.log('host exited on stdin close, code', code));
})();
