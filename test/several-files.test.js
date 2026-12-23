/**
 * A print of several files is never priced, weighed or timed as its first file
 * (found Dec 23 2026; since 3.7.0 the head's 20 g were the whole figure's).
 * lib/part-from-print-file.js severalFiles; vectors shared with the Mac and phone.
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PF = require('../lib/part-from-print-file.js');
const Parts = require('../lib/print-file-parts.js');
const { build } = require('../scripts/write-several-files-vectors.js');
const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/several-files-vectors.json'), 'utf8'));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the vectors are what lib/ says today', () => {
  assert.deepEqual(vectors, JSON.parse(JSON.stringify(build())), 'the rule changed: run node scripts/write-several-files-vectors.js; the Mac and phone ports move with it');
});

test('several files: no weight, time or price anywhere; one file: as before', () => {
  assert.ok(vectors.cases.some((c) => c.files === 3) && vectors.cases.some((c) => c.files === 0 && c.quote.ok));
  for (const c of vectors.cases.filter((x) => x.files)) {
    assert.deepEqual([c.part.printWeight, c.part.printTime], [null, null], c.name);
    assert.ok(c.part.missing.includes('printWeight') && c.part.missing.includes('printTime'), c.name);
    assert.deepEqual(c.phone, { files: c.files, estimable: false, printTimeMins: null, grams: null, plates: 0, colourGrams: c.phone.colourGrams.map(() => null) }, c.name);
    assert.deepEqual(c.quote, { ok: false, reason: 'several-files', files: c.files, grams: null, hours: null, exact: null }, c.name);
    assert.deepEqual(c.ranges, { minutes: null, grams: null }, c.name);
  }
  const one = vectors.cases.find((c) => c.name === 'one file in the list');
  assert.deepEqual([one.part.printWeight, one.part.printTime, one.phone.files, one.quote.grams, one.quote.exact], [20, 1, null, 20, true]);
});

test('it counts files as lib/print-file-parts.js does', () => {
  for (const c of vectors.cases) assert.equal(c.files, Parts.isMultiPart(c.rec) ? Parts.partsOf(c.rec).length : 0, c.name);
  for (const r of [null, {}, { files: 'x' }, { files: [] }]) assert.equal(PF.severalFiles(r), 0);
});

test('what was typed by hand stays, and the person is told', () => {
  const rec = vectors.cases.find((c) => c.files === 3).rec;
  const patch = PF.partPatch(rec);
  const typed = { printWeight: 61.5, printTime: 3.25 };
  PF.autoFill(typed, patch);
  assert.deepEqual([typed.printWeight, typed.printTime], [61.5, 3.25]);
  Object.assign(typed, patch.fields);   // the editor's own "fill" button
  assert.deepEqual([typed.printWeight, typed.printTime], [61.5, 3.25]);
  const empty = { printWeight: 0, printTime: 0 };
  PF.autoFill(empty, patch);
  assert.deepEqual([empty.printWeight, empty.printTime], [0, 0]);
  assert.equal(PF.describe(patch, (k, v) => `${k}|${v && v.n}`), 'pf.several_files|3');
  assert.equal(PF.describe(patch), "This print has 3 files, and Khayt can't add them up yet. Enter the weight and time for all of them.");
});

test('the card, the health check, the colour planner and the product editor ask the rule', () => {
  const card = read('renderer/printfiles.js');
  assert.match(card, /const tm = several \? '' : fmtTime/);
  assert.match(card, /p\.filamentGrams && !several/);
  assert.match(card, /const p = severalFiles\(r\) \? \{\} : r\.parsed/);
  assert.match(card, /plates\.length < 2 \|\| severalFiles\(rec\)/);
  assert.match(read('renderer/color-planner.js'), /if \(!rec \|\| severalFiles\(rec\)/);
  assert.match(read('renderer/inventory.js'), /patch\.files && !\(num\(part\.printWeight\)/);
  for (const page of ['index', 'bedready']) assert.match(read(`renderer/${page}.html`), /lib\/part-from-print-file\.js/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) assert.match(read(`renderer/locales/${l}.js`), /"pf\.several_files": ".*\{n\}/, l);
});
