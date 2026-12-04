// Фейковий gRPC-сервер з «битим» reflection, як у checkout-gateway:
// Payment.statusDetails → відносний тип "common.v1.StatusDetails", файл без import на нього.
// Плюс тип ghost.v1.Ghost, якого reflection не віддає взагалі.
const http2 = require('node:http2');
const { Registry, META, T, GP, RF, camel } = require('../bridge/grpc-client');
const F = (name, number, type, label = 1, typeName, extra = {}) => ({ name, number, type, label, jsonName: camel(name), ...(typeName ? { typeName } : {}), ...extra });

const fileA = { name: 'example/checkout/v1/state.proto', package: 'example.checkout.v1', syntax: 'proto3',
  // dependency навмисно порожній — як у вашого сервера
  messageType: [
    { name: 'GetStateRequest', field: [F('checkout_id', 1, 9), F('user_ip', 2, 9), F('user_agent', 3, 9)] },
    { name: 'GetStateResponse', field: [F('state', 1, 11, 1, 'State')] },
    { name: 'State', field: [F('checkout', 1, 11, 1, '.example.checkout.v1.Checkout'), F('payment', 2, 11, 1, 'Payment'),
      F('tiles', 3, 11, 3, 'Tile'), F('meta', 4, 11, 3, 'State.MetaEntry'), F('big', 5, 3), F('ghost', 6, 11, 1, 'ghost.v1.Ghost')],
      nestedType: [{ name: 'MetaEntry', field: [F('key', 1, 9), F('value', 2, 9)], options: { mapEntry: true } }] },
    { name: 'Checkout', field: [F('language', 1, 9), F('iframe', 2, 8), F('device', 3, 14, 1, 'Device'), F('neg', 4, 5)] },
    { name: 'Payment', field: [F('currency', 1, 9), F('status_details', 2, 11, 1, 'common.v1.StatusDetails'),
      F('amount', 3, 9, 1, undefined, { proto3Optional: true, oneofIndex: 0 })], oneofDecl: [{ name: '_amount' }] },
    { name: 'Tile', field: [F('tile', 1, 11, 1, 'TileInfo')] },
    { name: 'TileInfo', field: [F('code', 1, 9), F('is_selected', 2, 8), F('points', 3, 9, 3), F('weights', 4, 5, 3)] },
  ],
  enumType: [{ name: 'Device', value: [{ name: 'DEVICE_UNKNOWN', number: 0 }, { name: 'DESKTOP', number: 1 }, { name: 'MOBILE', number: 2 }] }],
  service: [{ name: 'StateService', method: [
    { name: 'GetState', inputType: '.example.checkout.v1.GetStateRequest', outputType: '.example.checkout.v1.GetStateResponse' },
    { name: 'UpdateState', inputType: 'GetStateRequest', outputType: 'GetStateResponse' }] }],
};
const fileB = { name: 'common/v1/status.proto', package: 'common.v1', messageType: [{ name: 'StatusDetails', field: [F('code', 1, 9), F('reason', 2, 9)] }] };
const fileGhost = { name: 'ghost/v1/ghost.proto', package: 'ghost.v1', messageType: [{ name: 'Ghost', field: [F('boo', 1, 9), F('n', 2, 5)] }] };

const server = new Registry();
[fileA, fileB, fileGhost].forEach((f) => server.addFile(f));
server.link();
const fdBytes = (fd) => META.encodeMessage(fd, GP + 'FileDescriptorProto');
const SYMBOLS = { 'example.checkout.v1.StateService': fileA, 'example.checkout.v1.GetStateRequest': fileA, 'common.v1.StatusDetails': fileB };
let n = 0;

function reply(stream, status, frames, message = '') {
  stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
  stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(status), ...(message ? { 'grpc-message': encodeURIComponent(message) } : {}) }));
  const out = frames.map((f) => { const h = Buffer.alloc(5); h.writeUInt32BE(f.length, 1); return Buffer.concat([h, f]); });
  stream.end(Buffer.concat(out));
}

const srv = http2.createSecureServer({ key: require('fs').readFileSync(__dirname + '/key.pem'), cert: require('fs').readFileSync(__dirname + '/cert.pem') });
srv.on('stream', (stream, headers) => {
  const chunks = [];
  stream.on('data', (d) => chunks.push(d));
  stream.on('end', () => {
    const buf = Buffer.concat(chunks), msg = buf.subarray(5, 5 + (buf.length >= 5 ? buf.readUInt32BE(1) : 0));
    const path = headers[':path'];
    if (headers.authorization !== 'Bearer test-token') return reply(stream, 16, [], 'bad token');
    if (path === '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo') {
      const req = META.decodeMessage(msg, RF + 'ServerReflectionRequest');
      let resp;
      if ('listServices' in req) resp = { listServicesResponse: { service: [{ name: 'example.checkout.v1.StateService' }, { name: 'grpc.reflection.v1.ServerReflection' }] } };
      else if (req.fileContainingSymbol && SYMBOLS[req.fileContainingSymbol]) resp = { fileDescriptorResponse: { fileDescriptorProto: [fdBytes(SYMBOLS[req.fileContainingSymbol])] } };
      else if (req.fileByFilename === fileB.name) resp = { fileDescriptorResponse: { fileDescriptorProto: [fdBytes(fileB)] } };
      else resp = { errorResponse: { errorCode: 5, errorMessage: 'not found: ' + JSON.stringify(req) } };
      console.log('reflection', JSON.stringify(req));
      return reply(stream, 0, [META.encodeMessage(resp, RF + 'ServerReflectionResponse')]);
    }
    if (path === '/example.checkout.v1.StateService/GetState') {
      const req = server.decodeMessage(msg, 'example.checkout.v1.GetStateRequest');
      if (!req.checkoutId) return reply(stream, 3, [], 'checkoutId required');
      const k = n++;
      const state = {
        checkout: { language: k >= 2 ? 'de' : 'en', iframe: false, device: 'DESKTOP', neg: -5 },
        payment: { currency: 'USD', statusDetails: { code: 'OK', reason: 'ok ' + req.checkoutId }, ...(k >= 1 ? { amount: '30.00' } : {}) },
        tiles: [{ tile: { code: 'bank_cards', isSelected: false, points: ['30.00', '100.00'], weights: [1, 2, 300] } },
                { tile: { code: 'blik', isSelected: k >= 1, points: ['100.00'], weights: [] } }],
        meta: { ua: req.userAgent, ip: req.userIp },
        big: '9007199254740993',
        ghost: { boo: 'привіт', n: 7 },
      };
      return reply(stream, 0, [server.encodeMessage({ state }, 'example.checkout.v1.GetStateResponse')]);
    }
    reply(stream, 12, [], 'unknown method ' + path);
  });
});
srv.listen(Number(process.env.PORT) || 50051, '127.0.0.1', () => console.log('fake grpc on', srv.address().port));
