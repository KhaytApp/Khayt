'use strict';
// #3134: the per-job money figures the Mac now works out natively are held to these vectors, and the
// vectors to the shared rule they were written from.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const V = require('./fixtures/order-figures-vectors.json');

test('the vectors are what lib works out today', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-order-figures-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('the cases the port promised are all there', () => {
  const names = V.cases.map((c) => c.name).join('\n');
  for (const want of ['inclusive', 'exclusive', 'stamped', 'credited', 'currency', 'quote', 'carried', 'cost']) {
    assert.match(names, new RegExp(want), want);
  }
  assert.ok(V.cases.reduce((s, c) => s + Object.keys(c.expect).length, 0) >= 60);
});
