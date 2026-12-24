'use strict';
/** Copies that differ only in what Khayt or Meta noted are nobody's lost work (lib/sync.js onlyNoted; Dev Hub, Dec 24 2026). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../scripts/write-own-notes-vectors.js');
const V = require('./fixtures/own-notes-vectors.json');

test('the shared cases, each either way round', () => {
  assert.ok(V.cases.filter((c) => c.only).length >= 8 && V.cases.filter((c) => !c.only).length >= 10);
  for (const c of V.cases) assert.deepEqual(run(c), [c.only, c.only], c.why);
});
