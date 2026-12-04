// SSR State · © 2026 bugkachu. Made by bugkachu.
// Мінімальний gRPC-клієнт без залежностей: protobuf-кодек, server reflection, unary-виклики по HTTP/2.
// Поблажливий до неповних схем (як Postman): тип, якого сервер не віддав, не валить виклик —
// такі поля показуються сирими, з номерами полів замість назв (#1, #2…).
'use strict';

const http2 = require('node:http2');

// ---------------------------------------------------------------- wire format
class Reader {
  constructor(buf) { this.buf = buf; this.pos = 0; }
  eof() { return this.pos >= this.buf.length; }
  varint() {
    let result = 0n, shift = 0n;
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error('truncated varint');
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('varint too long');
    }
  }
  bytes(n) {
    if (this.pos + n > this.buf.length) throw new Error('truncated message');
    const b = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }
  lenDelim() { return this.bytes(Number(this.varint())); }
  skip(wt) {
    if (wt === 0) this.varint();
    else if (wt === 1) this.bytes(8);
    else if (wt === 2) this.lenDelim();
    else if (wt === 5) this.bytes(4);
    else throw new Error('unsupported wire type ' + wt);
  }
}

class Writer {
  constructor() { this.parts = []; }
  varint(v) {
    v = BigInt.asUintN(64, BigInt(v));
    const out = [];
    do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
    this.parts.push(Buffer.from(out));
  }
  tag(num, wt) { this.varint((BigInt(num) << 3n) | BigInt(wt)); }
  raw(buf) { this.parts.push(buf); }
  lenDelim(buf) { this.varint(buf.length); this.raw(buf); }
  finish() { return Buffer.concat(this.parts); }
}

const T = { DOUBLE: 1, FLOAT: 2, INT64: 3, UINT64: 4, INT32: 5, FIXED64: 6, FIXED32: 7, BOOL: 8, STRING: 9,
  GROUP: 10, MESSAGE: 11, BYTES: 12, UINT32: 13, ENUM: 14, SFIXED32: 15, SFIXED64: 16, SINT32: 17, SINT64: 18 };
const WIRE = { 1: 1, 2: 5, 3: 0, 4: 0, 5: 0, 6: 1, 7: 5, 8: 0, 9: 2, 10: 3, 11: 2, 12: 2, 13: 0, 14: 0, 15: 5, 16: 1, 17: 0, 18: 0 };
const PACKABLE = (t) => t !== T.STRING && t !== T.BYTES && t !== T.MESSAGE && t !== T.GROUP;
const IS64 = (t) => t === T.INT64 || t === T.UINT64 || t === T.FIXED64 || t === T.SFIXED64 || t === T.SINT64;
const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

function toBig(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? 1n : 0n;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^-?\d+$/.test(s)) throw new Error(`"${v}" — не ціле число`);
    return BigInt(s);
  }
  if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v));
  throw new Error(`${JSON.stringify(v)} — не число`);
}

function readScalar(r, type) {
  switch (type) {
    case T.INT64: return BigInt.asIntN(64, r.varint()).toString();
    case T.UINT64: return BigInt.asUintN(64, r.varint()).toString();
    case T.INT32: case T.ENUM: return Number(BigInt.asIntN(32, r.varint()));
    case T.UINT32: return Number(BigInt.asUintN(32, r.varint()));
    case T.BOOL: return r.varint() !== 0n;
    case T.SINT32: { const v = r.varint(); return Number(BigInt.asIntN(32, (v >> 1n) ^ -(v & 1n))); }
    case T.SINT64: { const v = r.varint(); return BigInt.asIntN(64, (v >> 1n) ^ -(v & 1n)).toString(); }
    case T.DOUBLE: return r.bytes(8).readDoubleLE(0);
    case T.FLOAT: return parseFloat(r.bytes(4).readFloatLE(0).toPrecision(7));
    case T.FIXED64: return r.bytes(8).readBigUInt64LE(0).toString();
    case T.SFIXED64: return r.bytes(8).readBigInt64LE(0).toString();
    case T.FIXED32: return r.bytes(4).readUInt32LE(0);
    case T.SFIXED32: return r.bytes(4).readInt32LE(0);
    case T.STRING: return r.lenDelim().toString('utf8');
    case T.BYTES: return Buffer.from(r.lenDelim());
    default: throw new Error('unsupported field type ' + type);
  }
}

function writeScalar(w, type, v) {
  switch (type) {
    case T.INT64: case T.UINT64: case T.INT32: case T.UINT32: case T.ENUM:
      return w.varint(toBig(v));
    case T.BOOL: return w.varint(v === true || v === 'true' || v === 1 || v === '1' ? 1 : 0);
    case T.SINT32: { const n = toBig(v); return w.varint(BigInt.asUintN(32, (n << 1n) ^ (n >> 31n))); }
    case T.SINT64: { const n = toBig(v); return w.varint(BigInt.asUintN(64, (n << 1n) ^ (n >> 63n))); }
    case T.DOUBLE: { const b = Buffer.alloc(8); b.writeDoubleLE(Number(v)); return w.raw(b); }
    case T.FLOAT: { const b = Buffer.alloc(4); b.writeFloatLE(Number(v)); return w.raw(b); }
    case T.FIXED64: { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt.asUintN(64, toBig(v))); return w.raw(b); }
    case T.SFIXED64: { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt.asIntN(64, toBig(v))); return w.raw(b); }
    case T.FIXED32: { const b = Buffer.alloc(4); b.writeUInt32LE(Number(toBig(v)) >>> 0); return w.raw(b); }
    case T.SFIXED32: { const b = Buffer.alloc(4); b.writeInt32LE(Number(toBig(v)) | 0); return w.raw(b); }
    case T.STRING: return w.lenDelim(Buffer.from(String(v), 'utf8'));
    case T.BYTES: return w.lenDelim(Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'base64'));
    default: throw new Error('unsupported field type ' + type);
  }
}

// Розбір без схеми: { "#номер": значення }
const PRINTABLE = /^[\t\n\r\x20-\x7e -￿]*$/;
function rawStrict(buf) {
  const r = new Reader(buf), out = {};
  while (!r.eof()) {
    const key = r.varint(), num = Number(key >> 3n), wt = Number(key & 7n);
    if (num <= 0) throw new Error('bad field number');
    let v;
    if (wt === 0) v = r.varint().toString();
    else if (wt === 1) v = r.bytes(8).readBigUInt64LE(0).toString();
    else if (wt === 5) v = r.bytes(4).readUInt32LE(0);
    else if (wt === 2) v = rawValue(r.lenDelim());
    else throw new Error('bad wire type');
    const k = '#' + num;
    out[k] = k in out ? [].concat(out[k], v) : v;
  }
  return out;
}
function rawValue(b) {
  const s = b.toString('utf8');
  if (s.length && PRINTABLE.test(s) && !s.includes('�')) return s;
  try { return rawStrict(b); } catch { return b.toString('base64'); }
}
function rawDecode(buf) { try { return rawStrict(buf); } catch { return buf.toString('base64'); } }
function readUnknown(r, wt) {
  if (wt === 0) return r.varint().toString();
  if (wt === 1) return r.bytes(8).readBigUInt64LE(0).toString();
  if (wt === 5) return r.bytes(4).readUInt32LE(0);
  if (wt === 2) return rawValue(r.lenDelim());
  throw new Error('unsupported wire type ' + wt);
}

// ---------------------------------------------------------------- registry
class Registry {
  constructor() { this.types = new Map(); this.files = new Map(); this.services = new Map(); }

  addType(t) { this.types.set(t.fullName, t); }

  addFile(fd) {
    if (!fd || !fd.name || this.files.has(fd.name)) return false;
    this.files.set(fd.name, fd);
    const pkg = fd.package || '';
    const join = (a, b) => (a ? `${a}.${b}` : b);
    const addEnum = (e, prefix) => {
      const full = join(prefix, e.name);
      this.types.set(full, { kind: 'enum', fullName: full, values: (e.value || []).map((v) => ({ name: v.name, number: v.number || 0 })) });
    };
    const addMsg = (m, prefix) => {
      const full = join(prefix, m.name);
      this.types.set(full, {
        kind: 'message', fullName: full, file: fd.name,
        mapEntry: !!(m.options && m.options.mapEntry),
        fields: (m.field || []).map((f) => ({
          name: f.name, jsonName: f.jsonName || camel(f.name), number: f.number, type: f.type || 0,
          label: f.label || 1, typeName: f.typeName, oneofIndex: f.oneofIndex,
          proto3Optional: !!f.proto3Optional, scope: full,
        })),
      });
      for (const n of m.nestedType || []) addMsg(n, full);
      for (const e of m.enumType || []) addEnum(e, full);
    };
    for (const m of fd.messageType || []) addMsg(m, pkg);
    for (const e of fd.enumType || []) addEnum(e, pkg);
    for (const s of fd.service || []) {
      const full = join(pkg, s.name);
      this.services.set(full, {
        fullName: full, scope: pkg,
        methods: (s.method || []).map((m) => ({
          name: m.name, inputType: m.inputType, outputType: m.outputType,
          clientStreaming: !!m.clientStreaming, serverStreaming: !!m.serverStreaming,
        })),
      });
    }
    return true;
  }

  // Правила protobuf (від найближчої області видимості назовні) + пошук за суфіксом, як запасний
  resolveName(name, scope) {
    if (!name) return null;
    if (name.startsWith('.')) {
      const n = name.slice(1);
      return this.types.has(n) ? n : this.suffixMatch(n);
    }
    const parts = scope ? scope.split('.') : [];
    for (let i = parts.length; i >= 0; i--) {
      const cand = parts.slice(0, i).concat(name).join('.');
      if (this.types.has(cand)) return cand;
    }
    return this.suffixMatch(name);
  }
  suffixMatch(n) {
    for (const k of this.types.keys()) if (k === n || k.endsWith('.' + n)) return k;
    return null;
  }

  /** Розвʼязує посилання на типи. Повертає список нерозвʼязаних [{name, scope}]. */
  link() {
    const missing = new Map();
    for (const t of this.types.values()) {
      if (t.kind !== 'message') continue;
      t.byNum = new Map();
      t.byKey = new Map();
      for (const f of t.fields) {
        t.byNum.set(f.number, f);
        t.byKey.set(f.jsonName, f);
        t.byKey.set(f.name, f);
        if (f.typeName && (f.type === T.MESSAGE || f.type === T.ENUM || f.type === T.GROUP || !f.type)) {
          f.resolved = this.resolveName(f.typeName, f.scope);
          if (f.resolved) {
            const kind = this.types.get(f.resolved).kind;
            if (!f.type || f.type === T.MESSAGE || f.type === T.ENUM) f.type = kind === 'enum' ? T.ENUM : T.MESSAGE;
          } else {
            missing.set(f.typeName, { name: f.typeName.replace(/^\./, ''), scope: f.scope });
            if (!f.type) f.type = T.MESSAGE;
          }
        } else if (!f.type) f.type = T.MESSAGE;
      }
    }
    return [...missing.values()];
  }

  isMap(f) { return f.label === 3 && f.type === T.MESSAGE && f.resolved && this.types.get(f.resolved).mapEntry; }

  outScalar(v, f, opts) {
    if (f.type === T.ENUM) {
      const e = f.resolved && this.types.get(f.resolved);
      const hit = e && e.values.find((x) => x.number === v);
      return hit ? hit.name : v;
    }
    if (f.type === T.BYTES && !opts.rawBytes) return v.toString('base64');
    return v;
  }

  defaultOf(f) {
    switch (f.type) {
      case T.STRING: case T.BYTES: return '';
      case T.BOOL: return false;
      case T.MESSAGE: case T.GROUP: return null;
      case T.ENUM: {
        const e = f.resolved && this.types.get(f.resolved);
        const z = e && (e.values.find((x) => x.number === 0) || e.values[0]);
        return z ? z.name : 0;
      }
      default: return IS64(f.type) ? '0' : 0;
    }
  }

  /** opts: { defaults: заповнювати відсутні поля (як grpcurl -emit-defaults), rawBytes: bytes як Buffer } */
  decodeMessage(buf, typeName, opts = {}) {
    const t = this.types.get(typeName);
    if (!t || t.kind !== 'message') return rawDecode(buf);
    if (!t.byNum) this.link();
    const out = {};
    const r = new Reader(buf);
    while (!r.eof()) {
      const key = r.varint(), num = Number(key >> 3n), wt = Number(key & 7n);
      const f = t.byNum.get(num);
      if (!f || f.type === T.GROUP || wt === 3 || wt === 4) {
        if (wt === 3 || wt === 4) throw new Error('groups are not supported');
        const k = '#' + num, v = readUnknown(r, wt);
        out[k] = k in out ? [].concat(out[k], v) : v;
        continue;
      }
      const vals = [];
      if (f.type === T.MESSAGE) {
        const b = r.lenDelim();
        vals.push(f.resolved ? this.decodeMessage(b, f.resolved, opts) : rawDecode(b));
      } else if (wt === 2 && PACKABLE(f.type)) {
        const sub = new Reader(r.lenDelim());
        while (!sub.eof()) vals.push(this.outScalar(readScalar(sub, f.type), f, opts));
      } else {
        vals.push(this.outScalar(readScalar(r, f.type), f, opts));
      }
      if (f.label === 3) {
        if (this.isMap(f)) {
          const m = (out[f.jsonName] ??= {});
          for (const e of vals) m[String(e.key ?? '')] = e.value ?? null;
        } else (out[f.jsonName] ??= []).push(...vals);
      } else out[f.jsonName] = vals[vals.length - 1];
    }
    if (opts.defaults) {
      for (const f of t.fields) {
        if (f.jsonName in out) continue;
        if (f.label === 3) out[f.jsonName] = this.isMap(f) ? {} : [];
        else if (f.oneofIndex !== undefined) continue; // oneof / proto3 optional: немає — значить не задано
        else out[f.jsonName] = this.defaultOf(f);
      }
    }
    return out;
  }

  encodeMessage(obj, typeName) {
    const t = this.types.get(typeName);
    if (!t || t.kind !== 'message') throw new Error(`Невідомий тип ${typeName}`);
    if (!t.byKey) this.link();
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`${typeName}: очікувався JSON-обʼєкт`);
    const w = new Writer();
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue;
      const f = t.byKey.get(k);
      if (!f) {
        const names = t.fields.map((x) => x.jsonName).join(', ');
        throw new Error(`Поля "${k}" немає в ${typeName.split('.').pop()}. Є: ${names}`);
      }
      try {
        if (f.label === 3) {
          if (this.isMap(f)) {
            for (const [mk, mv] of Object.entries(v)) {
              w.tag(f.number, 2);
              w.lenDelim(this.encodeMessage({ key: mk, value: mv }, f.resolved));
            }
            continue;
          }
          const arr = Array.isArray(v) ? v : [v];
          if (PACKABLE(f.type)) {
            if (!arr.length) continue;
            const sub = new Writer();
            for (const x of arr) writeScalar(sub, f.type, this.enumIn(f, x));
            w.tag(f.number, 2);
            w.lenDelim(sub.finish());
          } else for (const x of arr) this.writeOne(w, f, x);
        } else this.writeOne(w, f, v);
      } catch (e) {
        throw new Error(e.message.includes('поле') || e.message.includes('Поля') ? e.message : `Поле "${k}": ${e.message}`);
      }
    }
    return w.finish();
  }

  enumIn(f, v) {
    if (f.type !== T.ENUM || typeof v !== 'string' || /^-?\d+$/.test(v)) return v;
    const e = f.resolved && this.types.get(f.resolved);
    const hit = e && e.values.find((x) => x.name === v);
    if (!hit) throw new Error(`"${v}" — немає такого значення. Є: ${e ? e.values.map((x) => x.name).join(', ') : '?'}`);
    return hit.number;
  }

  writeOne(w, f, v) {
    if (f.type === T.MESSAGE) {
      if (!f.resolved) throw new Error(`тип ${f.typeName} сервер не віддав через reflection — поле не можна заповнити`);
      w.tag(f.number, 2);
      w.lenDelim(this.encodeMessage(v, f.resolved));
    } else {
      w.tag(f.number, WIRE[f.type]);
      writeScalar(w, f.type, this.enumIn(f, v));
    }
  }

  /** Шаблон запиту: усі поля зі значеннями за замовчуванням */
  template(typeName, depth = 0, seen = new Set()) {
    const t = this.types.get(typeName);
    if (!t || t.kind !== 'message' || depth > 4 || seen.has(typeName)) return {};
    if (!t.byKey) this.link();
    const next = new Set(seen).add(typeName);
    const out = {};
    for (const f of t.fields) {
      if (f.label === 3) out[f.jsonName] = this.isMap(f) ? {} : [];
      else if (f.type === T.MESSAGE) out[f.jsonName] = f.resolved ? this.template(f.resolved, depth + 1, next) : null;
      else out[f.jsonName] = this.defaultOf(f);
    }
    return out;
  }
}

// Самоопис: descriptor.proto і reflection.proto (лише потрібні поля)
const META = new Registry();
function metaMsg(fullName, fields, extra = {}) {
  META.addType({
    kind: 'message', fullName, ...extra,
    fields: fields.map(([name, number, type, label, typeName]) => ({
      name, jsonName: camel(name), number, type, label: label || 1, scope: fullName,
      typeName: typeName ? '.' + typeName : undefined,
    })),
  });
}
const GP = 'google.protobuf.';
metaMsg(GP + 'FileDescriptorProto', [['name', 1, 9], ['package', 2, 9], ['dependency', 3, 9, 3],
  ['message_type', 4, 11, 3, GP + 'DescriptorProto'], ['enum_type', 5, 11, 3, GP + 'EnumDescriptorProto'],
  ['service', 6, 11, 3, GP + 'ServiceDescriptorProto'], ['syntax', 12, 9]]);
metaMsg(GP + 'DescriptorProto', [['name', 1, 9], ['field', 2, 11, 3, GP + 'FieldDescriptorProto'],
  ['nested_type', 3, 11, 3, GP + 'DescriptorProto'], ['enum_type', 4, 11, 3, GP + 'EnumDescriptorProto'],
  ['options', 7, 11, 1, GP + 'MessageOptions'], ['oneof_decl', 8, 11, 3, GP + 'OneofDescriptorProto']]);
metaMsg(GP + 'FieldDescriptorProto', [['name', 1, 9], ['number', 3, 5], ['label', 4, 5], ['type', 5, 5],
  ['type_name', 6, 9], ['oneof_index', 9, 5], ['json_name', 10, 9], ['proto3_optional', 17, 8]]);
metaMsg(GP + 'OneofDescriptorProto', [['name', 1, 9]]);
metaMsg(GP + 'MessageOptions', [['map_entry', 7, 8]]);
metaMsg(GP + 'EnumDescriptorProto', [['name', 1, 9], ['value', 2, 11, 3, GP + 'EnumValueDescriptorProto']]);
metaMsg(GP + 'EnumValueDescriptorProto', [['name', 1, 9], ['number', 2, 5]]);
metaMsg(GP + 'ServiceDescriptorProto', [['name', 1, 9], ['method', 2, 11, 3, GP + 'MethodDescriptorProto']]);
metaMsg(GP + 'MethodDescriptorProto', [['name', 1, 9], ['input_type', 2, 9], ['output_type', 3, 9],
  ['client_streaming', 5, 8], ['server_streaming', 6, 8]]);
const RF = 'grpc.reflection.v1.';
metaMsg(RF + 'ServerReflectionRequest', [['host', 1, 9], ['file_by_filename', 3, 9], ['file_containing_symbol', 4, 9], ['list_services', 7, 9]]);
metaMsg(RF + 'ServerReflectionResponse', [['valid_host', 1, 9], ['original_request', 2, 11, 1, RF + 'ServerReflectionRequest'],
  ['file_descriptor_response', 4, 11, 1, RF + 'FileDescriptorResponse'], ['list_services_response', 6, 11, 1, RF + 'ListServiceResponse'],
  ['error_response', 7, 11, 1, RF + 'ErrorResponse']]);
metaMsg(RF + 'FileDescriptorResponse', [['file_descriptor_proto', 1, 12, 3]]);
metaMsg(RF + 'ListServiceResponse', [['service', 1, 11, 3, RF + 'ServiceResponse']]);
metaMsg(RF + 'ServiceResponse', [['name', 1, 9]]);
metaMsg(RF + 'ErrorResponse', [['error_code', 1, 5], ['error_message', 2, 9]]);
META.link();

// ---------------------------------------------------------------- transport
const STATUS = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS',
  'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED',
  'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED'];

/** https://host[:port] → TLS · http://host[:port] → без TLS · host[:port] → TLS, порт 443 */
function parseTarget(url) {
  let raw = String(url || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('URL порожній');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'https://' + raw;
  const u = new URL(raw.replace(/^grpcs:/i, 'https:').replace(/^grpc:/i, 'http:'));
  const tls = u.protocol === 'https:';
  const port = u.port || (tls ? 443 : 80);
  return { origin: `${tls ? 'https' : 'http'}://${u.hostname}:${port}`, authority: `${u.hostname}:${port}`, tls };
}

function buildMetadata(o) {
  const md = {};
  for (const [k, v] of Object.entries(o.headers || {})) md[k.toLowerCase()] = String(v);
  const token = String(o.bearer || '').trim().replace(/^Bearer\s+/i, '');
  if (token) md.authorization = `Bearer ${token}`;
  for (const [k, v] of Object.entries(md)) {
    if (/[^\x20-\x7e]/.test(v)) {
      throw new Error(k === 'authorization'
        ? 'Токен містить недопустимі символи (кирилиця, пробіли чи перенос рядка?). Встав токен ще раз.'
        : `Metadata "${k}" містить недопустимі символи`);
    }
  }
  return md;
}

function connect(target, insecure, timeoutMs) {
  return new Promise((resolve, reject) => {
    const s = http2.connect(target.origin, { rejectUnauthorized: !insecure });
    const to = setTimeout(() => { s.destroy(); reject(new Error(`Не вдалося підключитися до ${target.authority} за ${timeoutMs / 1000} с (мережа, VPN, порт?)`)); }, timeoutMs);
    s.once('connect', () => { clearTimeout(to); s.on('error', () => {}); resolve(s); });
    s.once('error', (e) => {
      clearTimeout(to);
      const hint = /self.signed|certificate/i.test(e.message) ? ' — спробуй увімкнути insecure' : '';
      reject(new Error(`Помилка підключення до ${target.authority}: ${e.message}${hint}`));
    });
  });
}

function grpcCall(session, path, messages, md, timeoutMs) {
  return new Promise((resolve) => {
    let req;
    try {
      req = session.request({
        ':method': 'POST', ':path': path, 'content-type': 'application/grpc', te: 'trailers',
        'grpc-accept-encoding': 'identity', 'user-agent': 'ssr-state/0.4.0 (by bugkachu)',
        'grpc-timeout': `${Math.max(1, Math.ceil(timeoutMs / 1000))}S`, ...md,
      });
    } catch (e) {
      return resolve({ status: 14, message: e.message, frames: [] });
    }
    const chunks = [];
    let head = {}, trailers = {}, done = false;
    const finish = (extra) => {
      if (done) return;
      done = true;
      clearTimeout(to);
      const buf = Buffer.concat(chunks), frames = [];
      for (let p = 0; p + 5 <= buf.length;) {
        const len = buf.readUInt32BE(p + 1);
        if (buf[p] === 1) return resolve({ status: 12, message: 'сервер стиснув відповідь — не підтримується', frames: [] });
        frames.push(buf.subarray(p + 5, p + 5 + len));
        p += 5 + len;
      }
      const http = head[':status'];
      const st = trailers['grpc-status'] ?? head['grpc-status'];
      let status, message = trailers['grpc-message'] ?? head['grpc-message'] ?? '';
      if (st !== undefined) status = Number(st);
      else if (extra) { status = extra.status; message = extra.message; }
      else if (http && http !== 200) { status = http === 401 ? 16 : http === 403 ? 7 : http === 404 ? 12 : 14; message = `HTTP ${http}`; }
      else { status = 2; message = 'відповідь без grpc-status'; }
      try { message = decodeURIComponent(message); } catch {}
      resolve({ status, message, frames, http });
    };
    const to = setTimeout(() => { try { req.close(http2.constants.NGHTTP2_CANCEL); } catch {} finish({ status: 4, message: 'таймаут' }); }, timeoutMs);
    req.on('response', (h) => { head = h; });
    req.on('trailers', (h) => { trailers = h; });
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => finish());
    req.on('close', () => finish());
    req.on('error', (e) => finish({ status: 14, message: e.message }));
    for (const m of messages) {
      const hdr = Buffer.alloc(5);
      hdr.writeUInt32BE(m.length, 1);
      req.write(Buffer.concat([hdr, m]));
    }
    req.end();
  });
}

function grpcError(r, prefix) {
  const name = STATUS[r.status] || String(r.status);
  const e = new Error(`${prefix ? prefix + ': ' : ''}${name}${r.message ? ' — ' + r.message : ''}`);
  e.grpc = { code: r.status, name, details: r.message };
  return e;
}

// ---------------------------------------------------------------- reflection
const REFLECTION_PATHS = ['/grpc.reflection.v1.ServerReflection/ServerReflectionInfo',
  '/grpc.reflection.v1alpha.ServerReflection/ServerReflectionInfo'];

async function reflect(ctx, request) {
  const body = META.encodeMessage(request, RF + 'ServerReflectionRequest');
  const paths = ctx.reflPath ? [ctx.reflPath] : REFLECTION_PATHS;
  let last;
  for (const p of paths) {
    const r = await grpcCall(ctx.session, p, [body], ctx.md, ctx.timeoutMs);
    if (r.status === 12 && !ctx.reflPath) { last = r; continue; }
    if (r.status !== 0) throw grpcError(r, 'reflection');
    ctx.reflPath = p;
    if (!r.frames.length) throw new Error('reflection: порожня відповідь');
    const resp = META.decodeMessage(r.frames[0], RF + 'ServerReflectionResponse', { rawBytes: true });
    if (resp.errorResponse) {
      const e = new Error(resp.errorResponse.errorMessage || `reflection error ${resp.errorResponse.errorCode}`);
      e.notFound = resp.errorResponse.errorCode === 5;
      throw e;
    }
    return resp;
  }
  throw grpcError(last, 'reflection не ввімкнений на сервері');
}

async function listServices(ctx) {
  const resp = await reflect(ctx, { listServices: '' });
  return ((resp.listServicesResponse && resp.listServicesResponse.service) || []).map((s) => s.name)
    .filter((n) => !n.startsWith('grpc.reflection.'));
}

async function loadSchema(ctx, symbols) {
  const reg = new Registry();
  const tried = new Set();
  const addFiles = (resp) => {
    let n = 0;
    for (const b of (resp.fileDescriptorResponse && resp.fileDescriptorResponse.fileDescriptorProto) || []) {
      if (reg.addFile(META.decodeMessage(b, GP + 'FileDescriptorProto'))) n++;
    }
    return n;
  };
  const ask = async (req) => {
    const key = JSON.stringify(req);
    if (tried.has(key)) return 0;
    tried.add(key);
    try { return addFiles(await reflect(ctx, req)); } catch (e) {
      if (!e.notFound && !/reflection/.test(e.message)) ctx.warnings.push(e.message);
      if (e.grpc && (e.grpc.code === 16 || e.grpc.code === 7 || e.grpc.code === 14)) throw e; // доступ / мережа — далі немає сенсу
      return 0;
    }
  };

  for (const s of symbols) await ask({ fileContainingSymbol: s });

  for (let round = 0; round < 8; round++) {
    let progress = 0;
    const deps = new Set();
    for (const fd of reg.files.values()) for (const d of fd.dependency || []) if (!reg.files.has(d)) deps.add(d);
    for (const d of deps) progress += await ask({ fileByFilename: d });
    for (const m of reg.link()) {
      // Сервер не вказав залежність — питаємо тип напряму, перебираючи області видимості
      // спершу назва як є (найчастіше це вже повне імʼя), потім від найближчої області видимості
      const parts = m.scope ? m.scope.split('.') : [];
      const cands = [m.name];
      for (let i = parts.length; i > 0; i--) cands.push(parts.slice(0, i).concat(m.name).join('.'));
      for (const c of cands) {
        const got = await ask({ fileContainingSymbol: c });
        if (got) { progress += got; break; }
      }
    }
    if (!progress) break;
  }
  const missing = reg.link();
  if (missing.length) {
    ctx.warnings.push(`Сервер не віддав типи: ${missing.map((m) => m.name).join(', ')}. Ці поля показано сирими (#номер поля).`);
  }
  return reg;
}

// ---------------------------------------------------------------- API для моста
const schemaCache = new Map(); // key → { reg, services, at }
const CACHE_MS = 10 * 60 * 1000;

async function withSession(o, fn) {
  const target = parseTarget(o.url);
  const timeoutMs = (Number(o.timeoutSec) || 30) * 1000;
  const md = buildMetadata(o);
  const session = await connect(target, !!o.insecure, Math.min(timeoutMs, 10000));
  const ctx = { session, md, timeoutMs, warnings: [], target };
  try { return await fn(ctx); } finally { session.close(); }
}

const cacheKey = (o) => [String(o.url || '').trim(), String(o.bearer || '').trim().replace(/^Bearer\s+/i, ''), o.insecure ? 1 : 0].join('|');

async function getSchema(ctx, o, needService) {
  const key = cacheKey(o);
  let c = schemaCache.get(key);
  if (o.refresh || !c || Date.now() - c.at > CACHE_MS || (needService && !c.reg.services.has(needService))) {
    const services = needService ? [needService] : await listServices(ctx);
    const reg = await loadSchema(ctx, services);
    c = { reg, services: needService ? [...new Set([...(c ? c.services : []), needService])] : services, at: Date.now(), warnings: ctx.warnings.slice() };
    schemaCache.set(key, c);
  } else ctx.warnings.push(...(c.warnings || []));
  return c;
}

function findMethod(reg, method) {
  const path = '/' + String(method).replace(/^\//, '');
  const [svc, name] = path.slice(1).split('/');
  if (!svc || !name) throw new Error(`Метод має бути у форматі /пакет.Сервіс/Метод, а не "${method}"`);
  return { path, svc, name };
}

async function listMethods(o) {
  return withSession(o, async (ctx) => {
    const services = await listServices(ctx);
    const reg = await loadSchema(ctx, services);
    schemaCache.set(cacheKey(o), { reg, services, at: Date.now(), warnings: ctx.warnings.slice() });
    return {
      ok: true,
      warnings: ctx.warnings,
      services: services.map((s) => ({
        service: s,
        methods: ((reg.services.get(s) || {}).methods || []).map((m) => `${s}.${m.name}`),
      })),
    };
  });
}

// Повна назва сервісу в налаштуваннях може бути прикладом чи застарілою — тоді шукаємо
// на сервері сервіс з тією ж короткою назвою (StateService), у якому є потрібний метод.
const aliases = new Map(); // cacheKey|svc → справжня назва сервісу

async function resolveMethod(ctx, o) {
  let { path, svc, name } = findMethod(null, o.method);
  const aliasKey = cacheKey(o) + '|' + svc;
  if (aliases.has(aliasKey)) svc = aliases.get(aliasKey);
  let { reg } = await getSchema(ctx, o, svc);
  let service = reg.services.get(svc);
  if (!service) {
    const shortName = svc.split('.').pop();
    const all = await listServices(ctx);
    for (const cand of all.filter((x) => x.split('.').pop() === shortName)) {
      ({ reg } = await getSchema(ctx, o, cand));
      const sv = reg.services.get(cand);
      if (sv && sv.methods.some((m) => m.name === name)) { service = sv; svc = cand; aliases.set(aliasKey, cand); break; }
    }
  }
  if (!service) throw new Error(`Сервіс ${svc.split('.').pop()} з методом ${name} не знайдено через reflection`);
  path = `/${svc}/${name}`;
  const m = service.methods.find((x) => x.name === name);
  if (!m) throw new Error(`Методу ${name} немає в ${svc}. Є: ${service.methods.map((x) => x.name).join(', ')}`);
  if (m.clientStreaming || m.serverStreaming) throw new Error(`${name} — стрімінговий метод, підтримуються лише звичайні (unary)`);
  const inType = reg.resolveName(m.inputType, service.scope);
  const outType = reg.resolveName(m.outputType, service.scope);
  if (!inType) throw new Error(`Тип запиту ${m.inputType} сервер не віддав через reflection`);
  return { reg, path, inType, outType };
}

async function callMethod(o) {
  return withSession(o, async (ctx) => {
    const { reg, path, inType, outType } = await resolveMethod(ctx, o);
    const body = reg.encodeMessage(o.request || {}, inType);
    const t0 = process.hrtime.bigint();
    const r = await grpcCall(ctx.session, path, [body], ctx.md, ctx.timeoutMs);
    const durationMs = Number(process.hrtime.bigint() - t0) / 1e6;
    const decode = (b) => (outType ? reg.decodeMessage(b, outType, { defaults: true }) : rawDecode(b));
    const response = !r.frames.length ? null : r.frames.length === 1 ? decode(r.frames[0]) : r.frames.map(decode);
    const name = STATUS[r.status] || String(r.status);
    return {
      ok: r.status === 0,
      response,
      status: { code: r.status, name, details: r.message || '' },
      error: r.status === 0 ? undefined : `${name}${r.message ? ': ' + r.message : ''}`,
      durationMs,
      command: `gRPC ${ctx.target.authority} ${path}`,
      method: path,
      warnings: ctx.warnings,
    };
  });
}

async function requestTemplate(o) {
  return withSession(o, async (ctx) => {
    const { reg, path, inType } = await resolveMethod(ctx, o);
    return { ok: true, method: path, request: reg.template(inType), warnings: ctx.warnings };
  });
}

module.exports = {
  listMethods, callMethod, requestTemplate, parseTarget,
  // для тестів
  Registry, META, Reader, Writer, T, GP, RF, camel, grpcCall, rawDecode,
};
