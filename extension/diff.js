// SSR State · © 2026 bugkachu. Made by bugkachu.
// Глибокий diff двох JSON-відповідей. Масиви об'єктів зіставляє за ключем
// (id / code / key / uuid / name, у т.ч. на рівень глибше: tile.code), інакше — за індексом.
(function (root) {
  'use strict';
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const KEYS = ['id', 'code', 'key', 'uuid', 'name'];
  const getPath = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);

  function candidatePaths(item) {
    const out = [];
    for (const k of KEYS) if (k in item) out.push(k);
    for (const k of Object.keys(item)) if (isObj(item[k])) for (const kk of KEYS) if (kk in item[k]) out.push(k + '.' + kk);
    return out;
  }

  function detectKey(a, b) {
    const all = a.concat(b);
    if (!all.length || !all.every(isObj)) return null;
    for (const p of candidatePaths(all[0])) {
      const ok = [a, b].every((arr) => {
        const seen = new Set();
        for (const it of arr) {
          const v = getPath(it, p);
          if (v == null || typeof v === 'object' || seen.has(v)) return false;
          seen.add(v);
        }
        return true;
      });
      if (ok) return p;
    }
    return null;
  }

  function mark(v, status) {
    if (Array.isArray(v)) return { type: 'arr', status, raw: v, children: v.map((x, i) => ({ key: i, node: mark(x, status) })) };
    if (isObj(v)) return { type: 'obj', status, raw: v, children: Object.keys(v).map((k) => ({ key: k, node: mark(v[k], status) })) };
    return { type: 'val', status, value: v };
  }

  const settle = (n) => { n.status = n.children.every((c) => c.node.status === 'same') ? 'same' : 'inner'; return n; };

  function diff(a, b) {
    if (a === undefined) return mark(b, 'added');
    if (b === undefined) return mark(a, 'removed');

    if (isObj(a) && isObj(b)) {
      const keys = Object.keys(b).concat(Object.keys(a).filter((k) => !(k in b)));
      return settle({ type: 'obj', raw: b, children: keys.map((k) => ({ key: k, node: diff(a[k], b[k]) })) });
    }

    if (Array.isArray(a) && Array.isArray(b)) {
      const kp = detectKey(a, b);
      const children = [];
      if (kp) {
        const byKey = new Map(a.map((x) => [getPath(x, kp), x]));
        const inB = new Set();
        for (const x of b) {
          const k = getPath(x, kp);
          inB.add(k);
          children.push({ key: k, label: `${kp}=${k}`, node: diff(byKey.get(k), x) });
        }
        for (const x of a) {
          const k = getPath(x, kp);
          if (!inB.has(k)) children.push({ key: k, label: `${kp}=${k}`, node: mark(x, 'removed') });
        }
      } else {
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
          children.push({ key: i, node: diff(i < a.length ? a[i] : undefined, i < b.length ? b[i] : undefined) });
        }
      }
      return settle({ type: 'arr', raw: b, keyPath: kp, lenFrom: a.length, lenTo: b.length, children });
    }

    if (a === b) return { type: 'val', status: 'same', value: b };
    if (typeof a === 'object' || typeof b === 'object') {
      // Змінився тип (обʼєкт ↔ значення) — показуємо як заміну цілком
      return { type: 'val', status: 'changed', old: a, value: b, replaced: true };
    }
    return { type: 'val', status: 'changed', old: a, value: b };
  }

  const seg = (c, isRoot) =>
    c.label ? `[${c.label}]` : typeof c.key === 'number' ? `[${c.key}]` : (isRoot ? '' : '.') + c.key;

  /** Плаский список змін: [{ path, status, old, value }] */
  function changes(node, path = '', out = []) {
    if (node.status === 'same') return out;
    if (node.status !== 'inner') {
      out.push({ path: path || '(root)', status: node.status, old: node.old, value: node.type === 'val' ? node.value : node.raw });
      return out;
    }
    for (const c of node.children) changes(c.node, path + seg(c, !path), out);
    return out;
  }

  function counts(list) {
    const r = { added: 0, removed: 0, changed: 0 };
    for (const c of list) r[c.status]++;
    return r;
  }

  const api = { diff, changes, counts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GrpcDiff = api;
})(typeof self !== 'undefined' ? self : this);
