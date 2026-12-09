'use strict';
/**
 * The "Not duplicates" vectors are what the lib says today. The Mac's Swift
 * LibraryHealth is held to the same file (LibraryNotDuplicatesVectorTests).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { build } = require('../scripts/library-not-duplicates-vectors.js');
const H = require('../lib/library-health.js');

test('test/fixtures/library-not-duplicates-vectors.json is what the lib says', () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/library-not-duplicates-vectors.json'), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(build())));
});

test('a dismissed cluster leaves Library Health; a new look-alike brings it back', () => {
  const KEY = '1000:5000.0:60x40x30';
  const m = (id, hash, extra = {}) => ({ id, title: id, presence: 'here', contentHash: hash, geometryKey: KEY, ...extra });
  const marks = H.markNotDuplicates({}, ['L', 'R']);
  const after = [m('L', 'h1', { notDuplicateOf: marks.L }), m('R', 'h2', { notDuplicateOf: marks.R })];
  assert.equal(H.groups(after).find((g) => g.kind === 'looksSame'), undefined);
  const joined = after.concat([m('N', 'h3')]);
  assert.deepEqual(H.groups(joined).find((g) => g.kind === 'looksSame').clusters, [['L', 'R', 'N']]);
  // Undo: back in the list.
  const undone = H.unmarkNotDuplicates({ L: marks.L, R: marks.R }, ['L', 'R']);
  assert.deepEqual(H.groups([m('L', 'h1', { notDuplicateOf: undone.L }), m('R', 'h2', { notDuplicateOf: undone.R })])
    .find((g) => g.kind === 'looksSame').clusters, [['L', 'R']]);
});
