'use strict';
/**
 * Which filament presets Khayt takes by itself, and what a person may choose when it takes none (Dev Hub,
 * Dec 24 2026). By order alone a slice could get a silk, a foaming or a carbon-filled preset: other heat, other flow.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/slicer-presets.js');
const { pick, list } = require('../scripts/write-filament-by-hand-vectors.js');
const V = require('./fixtures/filament-by-hand-vectors.json');

test('what makes a preset special', () => {
  assert.ok(Object.keys(V.words).length >= 35);
  for (const [name, want] of Object.entries(V.words)) assert.equal(P.specialWord(name), want, name);
});
for (const c of V.picks) test(`picks: ${c.why}`, () => assert.deepEqual(pick(c), c.want));
for (const c of V.choices) test(`choices: ${c.why}`, () => assert.deepEqual(list(c), c.want));
test('another material than the job\'s is confirmed once; one Khayt can\'t read isn\'t asked about', () => {
  for (const c of V.confirm) assert.equal(P.handChoiceDiffers(c.job, c.chosen), c.want, `${c.job} / ${c.chosen}`);
});
