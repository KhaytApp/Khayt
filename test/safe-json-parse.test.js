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

test('a deeply nested document does not overflow the walk', () => {
  const deep = '['.repeat(5000) + '{"__proto__":1,"k":2}' + ']'.repeat(5000);
  let v = safeJsonParse(deep);
  for (let i = 0; i < 5000; i++) v = v[0];
  assert.deepEqual(v, { k: 2 });
});
