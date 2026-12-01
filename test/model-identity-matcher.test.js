'use strict';
// lib/model-identity.js matcher: findMatches for many candidates against one
// library, indexed once (desktop hang plan D: a library card asked findMatches
// per card, 120 × 16k records a repaint). The answer must be findMatches'.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const M = require('../lib/model-identity');

test('same answer as findMatches: exact, look-alike, never itself, content wins over geometry', () => {
  const recs = [
    { id: 'a', contentHash: 'h1', geometryKey: 'g1' },
    { id: 'b', contentHash: 'h1', geometryKey: 'g2' },
    { id: 'c', contentHash: 'h2', geometryKey: 'g1' },
    { id: 'd', geometryKey: 'g1' },
    null, 'x',
  ];
  const match = M.matcher(recs);
  for (const c of [recs[0], recs[2], { contentHash: 'h1' }, { geometryKey: 'g1' }, { id: 'zz', contentHash: 'h9', geometryKey: 'g9' }, {}, null]) {
    assert.deepEqual(match(c), M.findMatches(recs, c), JSON.stringify(c));
  }
  const a = match(recs[0]);
  assert.deepEqual(a.exact.map((r) => r.id), ['b'], 'b shares the bytes; a is not its own twin');
  assert.deepEqual(a.similar.map((r) => r.id), ['c', 'd'], 'c and d share the shape only');
});

test('random libraries: 20,000 libraries × 4 candidates, no difference from findMatches', () => {
  let seed = 9; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  for (let k = 0; k < 20000; k++) {
    const recs = [];
    const n = Math.floor(rnd() * 12);
    for (let i = 0; i < n; i++) recs.push(rnd() < 0.05 ? null : { id: pick(['a', 'b', 'c', 'd']), contentHash: pick(['h1', 'h2', undefined, '']), geometryKey: pick(['g1', 'g2', undefined, '']) });
    const match = M.matcher(recs);
    for (let j = 0; j < 4; j++) {
      const c = rnd() < 0.1 ? null : { id: pick(['a', 'b', 'x', undefined]), contentHash: pick(['h1', 'h2', undefined]), geometryKey: pick(['g1', 'g2', undefined]) };
      assert.deepEqual(match(c), M.findMatches(recs, c));
    }
  }
});

test('16k records, 120 cards: one index, each lookup reads only its matches', () => {
  const recs = Array.from({ length: 16000 }, (_, i) => ({ id: 'PF-' + i, contentHash: 'h' + (i % 15990), geometryKey: 'g' + (i % 8000) }));
  const match = M.matcher(recs);
  const r = match(recs[5]);
  assert.deepEqual(r.exact.map((x) => x.id), ['PF-15995']);
  assert.deepEqual(r.similar.map((x) => x.id), ['PF-8005']);
});

test('the library draws its cards with ONE index per render, dropped after it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'printfiles.js'), 'utf8');
  assert.match(src, /<div class="pf-grid">\$\{cardsWithOneIndex\(painted\)\}<\/div>/);
  assert.match(src, /_dupMatch = mi && typeof mi\.matcher === 'function' \? mi\.matcher\(printFiles \|\| \[\]\) : null;\s*try \{ return recs\.map\(cardHtml\)\.join\(''\); \} finally \{ _dupMatch = null; \}/);
  assert.match(src, /if \(_dupMatch\) return _dupMatch\(rec\);\s*return mi\.findMatches\(printFiles \|\| \[\], rec\);/);
});
