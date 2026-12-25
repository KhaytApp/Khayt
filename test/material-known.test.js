'use strict';
/**
 * The material a slice goes by (Dev Hub, Dec 24 2026): Khayt's own catalogue names it when the spool's name
 * doesn't, and when neither the job nor the printer names one, Khayt asks instead of taking PLA.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { withMaterial } = require('../lib/filament-catalog.js');
const V = require('./fixtures/catalog-material-vectors.json');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

for (const c of V.cases) test(c.why, () => assert.equal(withMaterial(V.catalog, c.name), c.want));

// A blend like PC-ABS is no one material: refused, and chosen by hand.
test('the shipped catalogue names more materials than the names alone', () => {
  const cat = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'filament-catalog.json'), 'utf8'));
  const kind = require('../lib/loaded-colours.js').kind;
  const label = (f) => `${f.b} ${f.n} – Black`;
  const mute = cat.filaments.filter((f) => !kind(label(f)) && kind(f.m) && !/support|PC.ABS|ABS.PC|PLA PETG/i.test(label(f)));
  assert.ok(mute.length > 30, String(mute.length));
  const left = mute.filter((f) => !kind(withMaterial(cat, label(f))));
  assert.deepEqual(left.map(label), []);
});

test('main: the slice, the heads and the sheet all go by the known material, and the question has its words', () => {
  assert.match(main, /async function runSlice\([^\n]*\n  material = knownMaterial\(material\);/);
  assert.equal((main.match(/material: knownMaterial\(material\)/g) || []).length, 2);
  assert.match(main, /heady\.ask === 'material'\) return Object\.assign\(\{ stop: true \}, askMaterial\(heady\.heads\)\)/);
});
