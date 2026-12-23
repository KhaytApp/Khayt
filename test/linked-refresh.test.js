'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/linked-refresh');
const V = require('./fixtures/linked-refresh-vectors.json');

const plain = (v) => JSON.parse(JSON.stringify(v));
for (const c of V.look) test('look: ' + c.name, () => assert.deepEqual(R.look(c), c.want));
for (const c of V.settled) test('settled: ' + c.name, () => assert.equal(R.settled(c.first, c.second), c.want));
for (const c of V.behind) test('behind: ' + c.name, () => assert.equal(R.behind(c.record, c.was, c.now, c.platform), c.want));
for (const c of V.moved) test('moved: ' + c.name, () => assert.deepEqual(R.moved(c.missing, c.fresh, c.taken, c.platform), c.want));
for (const c of V.relocated) test('relocated: ' + c.name, () => {
  const before = plain(c.record);
  assert.deepEqual(plain(R.relocated(c.record, c.path, c.platform)), c.want);
  assert.deepEqual(c.record, before, 'the record given is not changed');
});
for (const c of V.refreshed) test('refreshed: ' + c.name, () => {
  const before = plain(c.record);
  assert.deepEqual(plain(R.refreshed(c.record, c.read)), c.want);
  assert.deepEqual(c.record, before, 'the record given is not changed');
  if (c.want) assert.equal(R.refreshed(c.want, c.read), null, 'read once more: nothing left to write');
});
