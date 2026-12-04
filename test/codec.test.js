// Еталонні байти з документації protobuf (encoding guide) — незалежна перевірка кодека
const assert = require('node:assert');
const { Registry, T } = require('../bridge/grpc-client');
const reg = new Registry();
const F = (name, number, type, label = 1) => ({ name, number, type, label, jsonName: name });
reg.addFile({ name: 't.proto', package: 't', messageType: [
  { name: 'A', field: [F('a', 1, T.INT32)] },
  { name: 'B', field: [F('b', 2, T.STRING)] },
  { name: 'P', field: [F('d', 4, T.INT32, 3)] },
  { name: 'S', field: [F('s', 1, T.SINT32)] },
  { name: 'Fl', field: [F('f', 1, T.FLOAT)] },
  { name: 'I64', field: [F('x', 1, T.INT64)] },
]});
reg.link();
const hex = (b) => b.toString('hex');
const cases = [
  ['t.A', { a: 150 }, '089601'],
  ['t.B', { b: 'testing' }, '120774657374696e67'],
  ['t.A', { a: -1 }, '08ffffffffffffffffff01'],
  ['t.P', { d: [3, 270, 86942] }, '2206038e029ea705'],
  ['t.S', { s: -1 }, '0801'],
  ['t.S', { s: 1 }, '0802'],
  ['t.Fl', { f: 1.5 }, '0d0000c03f'],
  ['t.I64', { x: '-2' }, '08feffffffffffffffff01'],
];
for (const [type, obj, want] of cases) {
  const got = hex(reg.encodeMessage(obj, type));
  assert.strictEqual(got, want, `${type} ${JSON.stringify(obj)}: ${got} != ${want}`);
  const back = reg.decodeMessage(Buffer.from(want, 'hex'), type);
  assert.deepStrictEqual(back, obj, `decode ${type}: ${JSON.stringify(back)}`);
}
// непакований repeated теж має читатись
assert.deepStrictEqual(reg.decodeMessage(Buffer.from('2003208e02', 'hex'), 't.P'), { d: [3, 270] });
console.log(`codec: ${cases.length + 1} еталонних перевірок пройдено`);
