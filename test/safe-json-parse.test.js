'use strict';
// lib/safe-json.js: the store, the updater manifest and ZATCA's JSON go through it.
// Since Nov 30 it parses and then removes the keys, instead of a reviver per value;
// what a caller gets must not change.
const test = require('node:test');
const assert = require('node:assert/strict');
const { safeJsonParse } = require('../lib/safe-json');

test('__proto__, constructor and prototype are removed at every depth, arrays included', () => {
  const v = safeJsonParse('{"a":1,"__proto__":{"x":1},"b":{"constructor":{"prototype":2},"c":[{"prototype":3,"d":4}]}}');
  assert.deepEqual(Object.keys(v), ['a', 'b']);
  assert.deepEqual(Object.keys(v.b), ['c']);
  assert.deepEqual(v.b.c, [{ d: 4 }]);
  assert.equal(Object.getPrototypeOf(v), Object.prototype, 'no prototype was set');
  assert.equal(({}).x, undefined, 'nothing reached Object.prototype');
});

test('escaped spellings of the keys are the same keys, and removed', () => {
  const v = safeJsonParse('{"\\u005f_proto__":{"polluted":true},"constr\\u0075ctor":1,"ok":2}');
  assert.deepEqual(Object.keys(v), ['ok']);
  assert.equal(({}).polluted, undefined);
});

test('everything else is kept as JSON.parse gives it; the strings are only data', () => {
  const text = '{"a":[1,"__proto__",null,{"b":true}],"proto":"x","toString":"y","":0}';
  assert.deepEqual(safeJsonParse(text), JSON.parse(text));
});

test('invalid JSON throws, as JSON.parse does', () => {
  assert.throws(() => safeJsonParse('{"a":'), SyntaxError);
  assert.throws(() => safeJsonParse(''), SyntaxError);
});

test('depth: up to MAX_DEPTH is read (keys stripped down there too); deeper is refused with a RangeError, as the old reviver refused it', () => {
  const { MAX_DEPTH } = require('../lib/safe-json');
  assert.equal(MAX_DEPTH, 1000);
  const ok = '['.repeat(MAX_DEPTH) + '{"__proto__":1,"k":2}' + ']'.repeat(MAX_DEPTH);
  let v = safeJsonParse(ok);
  for (let i = 0; i < MAX_DEPTH; i++) v = v[0];
  assert.deepEqual(v, { k: 2 });
  // 5,000 deep: the reviver overflowed its stack here (RangeError); refused the same way.
  assert.throws(() => safeJsonParse('['.repeat(5000) + ']'.repeat(5000)), RangeError);
  assert.throws(() => safeJsonParse('{"a":'.repeat(MAX_DEPTH + 2) + '1' + '}'.repeat(MAX_DEPTH + 2)), RangeError);
});

test('wide: 200,000 values in one array and one object are read in one pass', () => {
  const arr = '[' + Array.from({ length: 200000 }, (_, i) => '{"i":' + i + '}').join(',') + ']';
  assert.equal(safeJsonParse(arr).length, 200000);
  const obj = '{' + Array.from({ length: 200000 }, (_, i) => '"k' + i + '":' + i).join(',') + '}';
  assert.equal(Object.keys(safeJsonParse(obj)).length, 200000);
});
