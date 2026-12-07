'use strict';
// Seven days' grace for phones still on the PIN (item 67). The vectors are the Mac lane's file, byte
// for byte (test/fixtures/pin-phone-grace-vectors.json, also in the Mac's item-67 PR).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const G = require('../lib/pin-phone-grace.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pin-phone-grace-vectors.json'), 'utf8'));

test('every request case: asToday or 401, and the x-khayt-pair-by value', () => {
  assert.ok(V.cases.length >= 11);
  for (const c of V.cases) {
    const d = G.decide({ headers: c.headers, now: c.now, until: V.pinPhonesUntil });
    assert.equal(d.answer, c.expect.answer, c.name);
    assert.equal(d.pairBy, c.expect.pairBy, c.name);
    if (c.expect.body === 'afterBody') assert.deepEqual(G.afterBody(V.pinPhonesUntil), V.afterBody, c.name);
  }
});

test('every stamp case: written once, never later, the earlier of two, nothing with code pairing off', () => {
  assert.ok(V.stamp.length >= 5);
  for (const c of V.stamp) assert.equal(G.stamp(c), c.expect, c.name);
});

test('the build a phone names', () => {
  assert.equal(G.buildOf('KhaytCompanion/202612022324 CFNetwork/3826.500.111 Darwin/25.0.0'), '202612022324');
  assert.equal(G.buildOf('curl/8.7.1'), null);
});
