#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/unknown-lists-vectors.json: A LIST THIS VERSION DOESN'T KNOW is carried along and never deleted
 * (Dev Hub, Dec 25), for the Mac's and the iPhone's ports.
 *   names  lib/store-validate.js isUnknownList(name)
 *   books  normalizeStoreSnapshot(book).normalized: the lists still there
 *   saves  lib/sync.js: the book as last seen, then as saved; the deletions written (stampChanges)
 *   cloud  lib/sync.js applyDeltas(book, change): the rows afterwards. A deletion that ARRIVES is still applied:
 *          the version that knows the list wrote it.
 *
 *   node scripts/write-unknown-lists-vectors.js [--check]
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const V = require('../lib/store-validate.js');
const S = require('../lib/sync.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'unknown-lists-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));
const row = (id, x) => ({ id, rev: 1, updatedAt: '2026-12-20T10:00:00.000Z', ...x });

const NAMES = [
  ['libraryMarks', true], ['x2', true], ['_later', true], ['a_b', true],
  ['printLog', false], ['tombstones', false], ['stockMoves', false], ['settings', false],
  ['printerCompletions', false], ['__refused', false], ['__proto__', false], ['constructor', false], ['', false], ['two words', false], ['2x', false],
];
const BOOKS = [
  { name: 'a newer list stays, whole', book: { printFiles: [row('F1')], libraryMarks: [row('m1', { marks: { a: [1] } })] }, for: { printFiles: ['F1'], libraryMarks: ['m1'] } },
  { name: 'an empty one stays too', book: { libraryMarks: [] }, for: { libraryMarks: [] } },
  { name: 'not a list: left out', book: { printFiles: [row('F1')], libraryMarks: { a: 1 } }, for: { printFiles: ['F1'] } },
  { name: 'the app\'s own marks are no list', book: { printFiles: [row('F1')], __refused: [{ id: 'r' }] }, for: { printFiles: ['F1'] } },
];
const SAVES = [
  { name: 'the whole newer list is gone from the save: no deletion', was: { libraryMarks: [row('m1'), row('m2')] }, saved: {}, for: [] },
  { name: 'one row of it is gone: no deletion', was: { libraryMarks: [row('m1'), row('m2')] }, saved: { libraryMarks: [row('m1')] }, for: [] },
  { name: 'a list this version knows: deleted as before', was: { clients: [row('c1')], libraryMarks: [row('m1')] }, saved: { clients: [], libraryMarks: [] }, for: ['clients:c1'] },
];
const CLOUD = [
  { name: 'a new row of a newer list is taken', book: { libraryMarks: [] }, change: { deltas: [{ collection: 'libraryMarks', id: 'm1', rev: 1, updatedAt: '2026-12-20T10:00:00.000Z', record: row('m1') }], tombstones: [] }, for: ['m1'] },
  { name: 'the list was not in the book yet', book: {}, change: { deltas: [{ collection: 'libraryMarks', id: 'm1', rev: 1, updatedAt: '2026-12-20T10:00:00.000Z', record: row('m1') }], tombstones: [] }, for: ['m1'] },
  { name: 'a deletion that arrives is applied', book: { libraryMarks: [row('m1'), row('m2')] }, change: { deltas: [], tombstones: [{ collection: 'libraryMarks', id: 'm1', rev: 2, deletedAt: '2026-12-21T10:00:00.000Z' }] }, for: ['m2'] },
];

function build() {
  const names = NAMES.map(([name, unknown]) => { assert.strictEqual(V.isUnknownList(name), unknown, name); return { name, unknown }; });
  const books = BOOKS.map(({ for: want, ...c }) => {
    const { normalized } = V.normalizeStoreSnapshot(clone(c.book)), got = {};
    for (const k of Object.keys(normalized)) if (Array.isArray(normalized[k])) got[k] = normalized[k].map((r) => r.id);
    assert.deepStrictEqual(got, want, c.name);
    for (const k of Object.keys(got)) assert.deepStrictEqual(normalized[k], c.book[k], c.name + ': rows whole');
    return { ...c, want };
  });
  const saves = SAVES.map(({ for: want, ...c }, i) => {
    S.setScope('unknown-' + i);
    S.seedIndex(clone({ tombstones: [], ...c.was }));
    const next = clone({ tombstones: [], ...c.saved });
    S.stampChanges(next);
    assert.deepStrictEqual(next.tombstones.map((t) => t.collection + ':' + t.id), want, c.name);
    return { ...c, want };
  });
  const cloud = CLOUD.map(({ for: want, ...c }, i) => {
    S.setScope('unknown-cloud-' + i);
    const book = clone({ tombstones: [], ...c.book });
    S.seedIndex(book);
    S.applyDeltas(book, clone({ cursor: null, ...c.change }));
    assert.deepStrictEqual((book.libraryMarks || []).map((r) => r.id), want, c.name);
    return { ...c, want };
  });
  return { about: 'A list this version does not know: carried along whole, never deleted by this version. names: is it such a list (a list the app knows, its settings and its own __marks are not). books: the lists, by row id, still there after a load. saves: a book last seen as `was` and saved as `saved` writes these deletions. cloud: the rows of libraryMarks after a change arrived. Written by scripts/write-unknown-lists-vectors.js; do not edit by hand.', names, books, saves, cloud };
}
const text = JSON.stringify(build(), null, 1) + '\n';
if (process.argv.includes('--check')) {
  if (!fs.existsSync(OUT) || fs.readFileSync(OUT, 'utf8') !== text) { console.error('unknown-lists-vectors.json is stale: run node scripts/write-unknown-lists-vectors.js'); process.exit(1); }
} else { fs.writeFileSync(OUT, text); console.log('wrote ' + path.relative(process.cwd(), OUT)); }
