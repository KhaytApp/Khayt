'use strict';
/**
 * lib/library-dedupe.js — keep one copy of a model, delete the others, and
 * relink everything that used them (Library Health's compare, Dec 3). The
 * spec's tests: every reference type relinked; Undo puts everything back; a
 * model another computer links cannot be deleted; a Looks-the-same group is
 * never preselected; the last copy cannot be deleted.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../lib/library-dedupe.js');

const book = () => ({
  settings: { printLibrary: { locatedHere: ['A', 'B', 'X'] } },
  printFiles: [
    { id: 'A', name: 'Gear_housing_v3.3mf', contentHash: 'h1', tags: ['gearbox'], notes: 'Keep dry',
      setups: [{ id: 'sA' }], addedAt: '2026-03-12', timesPrinted: 2 },
    { id: 'B', name: 'Gear_housing_v3 (1).3mf', contentHash: 'h1', tags: ['gearbox', 'PETG'], notes: 'Client: Najd',
      setups: [{ id: 'sB' }], group: 'Downloads', category: 'Mechanical', printNextAt: '2026-12-01', timesPrinted: 1,
      lastPrinted: '2026-12-02', makerrunListing: { slug: 'gear' } },
    { id: 'C', name: 'gear-housing-final.3mf', contentHash: 'h1', addedAt: '2026-06-08' },
    { id: 'X', name: 'Other.stl', supersededBy: 'B' },
  ],
  printLog: [
    { id: 'J1', status: 'completed', parts: [{ printFileId: 'B', setupId: 'sB', plate: 1 }, { printFileId: 'X' }] },
    { id: 'Q1', status: 'quote', quoteFile: { printFileId: 'B', name: 'Gear_housing_v3 (1).3mf' }, parts: [{ printFileId: 'A', setupId: 'sA' }] },
    { id: 'J2', status: 'pending', parts: [{ printFileId: 'X' }] },
  ],
  products: [{ id: 'P1', parts: [{ printFileId: 'B' }] }, { id: 'P2', parts: [{ printFileId: 'X' }] }],
});

test('every reference to a deleted copy points at the kept one, and nothing else moves', () => {
  const r = D.apply(book(), { keepId: 'A', deleteIds: ['B'] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = r.store;
  const j1 = s.printLog.find((j) => j.id === 'J1');
  assert.equal(j1.parts[0].printFileId, 'A', 'a job part');
  assert.equal(j1.parts[0].setupId, undefined, 'a profile of the deleted copy is not kept on a part that now names A');
  assert.equal(j1.parts[0].plate, 1);
  assert.equal(j1.parts[1].printFileId, 'X', 'another model is untouched');
  const q1 = s.printLog.find((j) => j.id === 'Q1');
  assert.equal(q1.quoteFile.printFileId, 'A', "a quote's file");
  assert.equal(q1.parts[0].setupId, 'sA', "the kept model's own profile stays");
  assert.equal(s.products.find((p) => p.id === 'P1').parts[0].printFileId, 'A', 'a catalogue product');
  assert.equal(s.printFiles.find((f) => f.id === 'X').supersededBy, 'A', 'a model superseded by the deleted copy');
  assert.deepEqual(s.settings.printLibrary.locatedHere, ['A', 'X'], 'the deleted copy no longer lives here');
  assert.deepEqual(s.printFiles.map((f) => f.id), ['A', 'C', 'X'], 'the deleted copy leaves the library');
  assert.deepEqual(r.removed.map((f) => f.id), ['B']);
  assert.deepEqual(r.plan.relinks, { jobs: 2, parts: 1, quoteFiles: 1, products: 1, superseded: 1 });
  // A dangling reference anywhere would be the bug this exists for.
  const json = JSON.stringify(s);
  assert.ok(!/"printFileId":"B"/.test(json) && !/"supersededBy":"B"/.test(json), 'a reference to B was left behind');
});

test('brought across: tags, notes, the folder, Print next, the counters and the MakerRun listing', () => {
  const s = D.apply(book(), { keepId: 'A', deleteIds: ['B'] }).store;
  const a = s.printFiles.find((f) => f.id === 'A');
  assert.deepEqual(a.tags, ['gearbox', 'PETG']);
  assert.equal(a.notes, 'Keep dry\nClient: Najd');
  assert.equal(a.group, 'Downloads');
  assert.equal(a.category, 'Mechanical');
  assert.equal(a.printNextAt, '2026-12-01');
  assert.equal(a.timesPrinted, 3);
  assert.equal(a.lastPrinted, '2026-12-02');
  assert.deepEqual(a.makerrunListing, { slug: 'gear' }, 'a listing moves with its model');
  // Switched off: only the listing moves.
  const off = D.apply(book(), { keepId: 'A', deleteIds: ['B'], bringAcross: false }).store.printFiles.find((f) => f.id === 'A');
  assert.deepEqual(off.tags, ['gearbox']);
  assert.equal(off.group, undefined);
  assert.deepEqual(off.makerrunListing, { slug: 'gear' });
});

test('Undo puts every model and every link back as it was, and keeps what the book gained since', () => {
  const before = book();
  const applied = D.apply(before, { keepId: 'A', deleteIds: ['B', 'C'] });
  const later = JSON.parse(JSON.stringify(applied.store));
  later.printLog.push({ id: 'J9', status: 'pending', parts: [{ printFileId: 'A' }] });
  const back = D.restore(later, applied);
  const strip = (s) => JSON.stringify({ ...s, printLog: s.printLog.filter((j) => j.id !== 'J9'),
    printFiles: [...s.printFiles].sort((x, y) => (x.id < y.id ? -1 : 1)) });
  assert.equal(strip(back), strip(before), 'Undo did not put the book back');
  assert.ok(back.printLog.some((j) => j.id === 'J9'), 'Undo threw away a job made since');
});

test('a copy another computer links is never deleted from here', () => {
  const r = D.apply(book(), { keepId: 'A', deleteIds: ['B', 'C'] }, { linkedElsewhere: ['C'] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'lives_elsewhere');
  assert.deepEqual(r.ids, ['C']);
  const s = D.suggest(book(), ['A', 'B', 'C'], 'sameFile', { A: { prints: 5 } }, { linkedElsewhere: ['C'] });
  assert.deepEqual(s, { keepId: 'A', deleteIds: ['B'] }, 'the suggestion leaves it as Keep');
});

test('the last copy can never be deleted, nor a copy the book does not have', () => {
  assert.equal(D.plan(book(), { keepId: 'A', deleteIds: ['A'] }).code, 'keep_is_deleted');
  assert.equal(D.plan(book(), { keepId: 'A', deleteIds: [] }).code, 'nothing_to_delete');
  assert.equal(D.plan(book(), { keepId: 'Z', deleteIds: ['A'] }).code, 'keep_missing');
  assert.equal(D.plan(book(), { keepId: 'A', deleteIds: ['Q'] }).code, 'delete_missing');
});

test('two listings cannot become one: the shop decides', () => {
  const b = book();
  b.printFiles[0].makerrunListing = { slug: 'a' };
  const r = D.plan(b, { keepId: 'A', deleteIds: ['B'] });
  assert.equal(r.code, 'listings_conflict');
  assert.deepEqual(r.conflicts, [{ id: 'B', code: 'two_makerrun_listings' }]);
});

test('the suggestion: Same file keeps the most used (prints, then jobs, then oldest); Looks the same suggests nothing', () => {
  const ids = ['A', 'B', 'C'];
  assert.deepEqual(D.suggest(book(), ids, 'sameFile', { B: { prints: 3 }, A: { prints: 1 } }), { keepId: 'B', deleteIds: ['A', 'C'] });
  assert.deepEqual(D.suggest(book(), ids, 'sameFile', { A: { jobs: 1 }, C: { jobs: 4 } }), { keepId: 'C', deleteIds: ['A', 'B'] });
  assert.deepEqual(D.suggest(book(), ['C', 'A'], 'sameFile', {}), { keepId: 'A', deleteIds: ['C'] }, 'the oldest');
  assert.deepEqual(D.suggest(book(), ids, 'looksSame', { A: { prints: 9 } }), { keepId: null, deleteIds: [] },
    'a Looks-the-same group is never preselected');
});
