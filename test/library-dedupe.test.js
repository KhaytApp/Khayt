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
  // Under its own ids (the host decides); the book comes back exactly.
  const { store: back, ids } = D.restore(later, applied, {});
  assert.deepEqual(ids, { B: 'B', C: 'C' });
  // Compared as values: key order, and the order of locatedHere, are not the book.
  // A restored copy also names the copy it was (`restoredFrom`, #2952 review: Undo runs once only).
  const strip = (s) => ({ ...s, printLog: s.printLog.filter((j) => j.id !== 'J9'),
    printFiles: [...s.printFiles].map(({ restoredFrom, ...f }) => f).sort((x, y) => (x.id < y.id ? -1 : 1)),
    settings: { printLibrary: { locatedHere: [...s.settings.printLibrary.locatedHere].sort() } } });
  assert.deepEqual(strip(back), strip(before), 'Undo did not put the book back');
  assert.equal(back.printLog.find((j) => j.id === 'J9').parts[0].printFileId, 'A',
    'Undo threw away, or moved, a job made since');
});

test('Undo under new ids: the copies come back renamed and every link they get back names the new id', () => {
  const applied = D.apply(book(), { keepId: 'A', deleteIds: ['B'] });
  const { store: back, ids } = D.restore(applied.store, applied, { B: 'B2' });
  assert.deepEqual(ids, { B: 'B2' });
  assert.ok(back.printFiles.some((f) => f.id === 'B2') && !back.printFiles.some((f) => f.id === 'B'));
  assert.equal(back.printLog.find((j) => j.id === 'J1').parts[0].printFileId, 'B2');
  assert.equal(back.printLog.find((j) => j.id === 'J1').parts[0].setupId, 'sB', 'the dropped profile comes back');
  assert.equal(back.printLog.find((j) => j.id === 'Q1').quoteFile.printFileId, 'B2');
  assert.equal(back.products.find((p) => p.id === 'P1').parts[0].printFileId, 'B2');
  assert.equal(back.printFiles.find((f) => f.id === 'X').supersededBy, 'B2');
  assert.ok(back.settings.printLibrary.locatedHere.includes('B2'));
  // Nothing LINKS to the deleted id any more; only the restored copy's own restoredFrom names it.
  assert.equal(back.printFiles.find((f) => f.id === 'B2').restoredFrom, 'B');
  const unmarked = { ...back, printFiles: back.printFiles.map(({ restoredFrom, ...f }) => f) };
  assert.ok(!/"B"/.test(JSON.stringify(unmarked)), 'something still names the deleted id');
});

test('Undo reverses only what the merge changed: an edit made since is kept (#2952 read, H2)', () => {
  const applied = D.apply(book(), { keepId: 'A', deleteIds: ['B'] });
  const later = JSON.parse(JSON.stringify(applied.store));
  // Since the merge: J1 was paid and its part pointed at X by hand; P1 renamed;
  // the kept copy got a new tag, a new note line and a print, and its
  // category was changed by the shop; the library gained a setting.
  const j1 = later.printLog.find((j) => j.id === 'J1');
  j1.paidAmount = 500; j1.parts[0].printFileId = 'X';
  later.products.find((p) => p.id === 'P1').name = 'Gear kit';
  const a = later.printFiles.find((f) => f.id === 'A');
  a.tags.push('reviewed'); a.timesPrinted += 1; a.category = 'Spare parts'; a.notes += '\nRe-sliced Dec 4';
  later.settings.printLibrary.notAdopted = ['/Shop/x.stl'];
  const { store: back } = D.restore(later, applied, { B: 'B2' });
  const j = back.printLog.find((x) => x.id === 'J1');
  assert.equal(j.paidAmount, 500, 'a payment made since was undone');
  assert.equal(j.parts[0].printFileId, 'X', 'a link the shop changed since was put back');
  assert.equal(j.parts[0].setupId, undefined);
  assert.equal(back.products.find((p) => p.id === 'P1').name, 'Gear kit');
  assert.equal(back.products.find((p) => p.id === 'P1').parts[0].printFileId, 'B2', 'an untouched link is put back');
  const k = back.printFiles.find((f) => f.id === 'A');
  assert.deepEqual(k.tags, ['gearbox', 'reviewed'], 'only the tag the merge added goes');
  assert.equal(k.timesPrinted, 3, 'only the prints the merge added come off');
  assert.equal(k.category, 'Spare parts', "the shop's own category is kept");
  assert.equal(k.group, undefined, 'a field the merge set and nobody touched goes back');
  assert.equal(k.notes, 'Keep dry\nRe-sliced Dec 4', 'only the note line the merge added goes');
  assert.equal(k.makerrunListing, undefined, 'the listing goes back with its model');
  assert.deepEqual(back.printFiles.find((f) => f.id === 'B2').makerrunListing, { slug: 'gear' });
  assert.deepEqual(back.settings.printLibrary.notAdopted, ['/Shop/x.stl'], 'the library settings are not restored whole');
});

test('a copy in the Vault is never merged away (#2952 read, H4)', () => {
  const b = book();
  b.printFiles[1].vaultFileId = 'v-1';
  const r = D.apply(b, { keepId: 'A', deleteIds: ['B'] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'vault_listing');
  assert.deepEqual(r.ids, ['B']);
  // The kept copy may be in the Vault: nothing of it moves.
  const c = book();
  c.printFiles[0].vaultFileId = 'v-0';
  assert.equal(D.apply(c, { keepId: 'A', deleteIds: ['B'] }).ok, true);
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

test('Undo never re-points the wrong part: an id-less part is matched by index, count and content (#2952 second read)', () => {
  const b = book();
  // J1: the B part (plate 1), then a part already on A (plate 2).
  b.printLog[0].parts = [{ printFileId: 'B', plate: 1 }, { printFileId: 'A', plate: 2 }];
  const applied = D.apply(b, { keepId: 'A', deleteIds: ['B'] });
  const later = JSON.parse(JSON.stringify(applied.store));
  later.printLog[0].parts.shift(); // the shop removed the relinked part
  const { store: back } = D.restore(later, applied, { B: 'B2' });
  assert.deepEqual(back.printLog[0].parts, [{ printFileId: 'A', plate: 2 }], 'a part that always named A was re-pointed');
  // Untouched, it goes back.
  const { store: same } = D.restore(applied.store, applied, { B: 'B2' });
  assert.equal(same.printLog[0].parts[0].printFileId, 'B2');
  assert.equal(same.printLog[0].parts[1].printFileId, 'A');
});

test('a part given an id after the merge is still found (the Mac mints part ids in the background)', () => {
  const applied = D.apply(book(), { keepId: 'A', deleteIds: ['B'] });
  const later = JSON.parse(JSON.stringify(applied.store));
  later.printLog.find((j) => j.id === 'J1').parts[0].id = 'PRT-late';
  const { store: back } = D.restore(later, applied, { B: 'B2' });
  assert.equal(back.printLog.find((j) => j.id === 'J1').parts[0].printFileId, 'B2');
});

test('a listing changed since the merge stays on the kept copy, and the restored copy does not get the old one', () => {
  const b = book();
  b.printFiles[1].makerrun = { status: 'draft' };
  const applied = D.apply(b, { keepId: 'A', deleteIds: ['B'] });
  const later = JSON.parse(JSON.stringify(applied.store));
  later.printFiles.find((f) => f.id === 'A').makerrun = { status: 'published' };
  const r = D.restore(later, applied, { B: 'B2' });
  const a = r.store.printFiles.find((f) => f.id === 'A');
  const b2 = r.store.printFiles.find((f) => f.id === 'B2');
  assert.deepEqual(a.makerrunListing, { slug: 'gear' });
  assert.deepEqual(a.makerrun, { status: 'published' });
  assert.equal(b2.makerrunListing, undefined, 'one listing on two models');
  assert.equal(b2.makerrun, undefined);
  assert.equal(r.listingStayed, true);
  // Untouched: it goes back with its model, both fields together.
  const u = D.restore(applied.store, applied, { B: 'B2' });
  assert.equal(u.store.printFiles.find((f) => f.id === 'A').makerrunListing, undefined);
  assert.deepEqual(u.store.printFiles.find((f) => f.id === 'B2').makerrun, { status: 'draft' });
  assert.equal(u.listingStayed, false);
});

test('paired fields go back together or not at all: printNextAt with printNextFor', () => {
  const b = book();
  b.printFiles[1].printNextFor = 'J1';
  const applied = D.apply(b, { keepId: 'A', deleteIds: ['B'] });
  const later = JSON.parse(JSON.stringify(applied.store));
  later.printFiles.find((f) => f.id === 'A').printNextFor = 'J2';
  const a = D.restore(later, applied, { B: 'B2' }).store.printFiles.find((f) => f.id === 'A');
  assert.equal(a.printNextAt, '2026-12-01', 'half a pair was put back');
  assert.equal(a.printNextFor, 'J2');
});

// #2952 review: Undo runs once only, wherever it is pressed.
test('Undo pressed twice, each time with fresh ids: the second changes nothing (no phantom copy, counters once)', () => {
  const applied = D.apply(book(), { keepId: 'A', deleteIds: ['B', 'C'] }); const store = applied.store;
  const first = D.restore(store, applied, { B: 'B2', C: 'C2' });
  const second = D.restore(first.store, applied, { B: 'B3', C: 'C3' });
  assert.equal(second.alreadyUndone, true);
  assert.deepEqual(second.ids, {});
  assert.deepEqual(second.store, first.store, 'the second Undo changed the book');
  assert.equal(first.store.printFiles.filter((f) => f.restoredFrom === 'B').length, 1);
  assert.equal(second.store.printFiles.find((f) => f.id === 'A').timesPrinted, 2, "the kept copy's count came down twice");
});

test('half restored (one copy back, one not) is a no-op: never half a restore', () => {
  const applied = D.apply(book(), { keepId: 'A', deleteIds: ['B', 'C'] }); const store = applied.store;
  const first = D.restore(store, applied, { B: 'B2', C: 'C2' });
  const partial = JSON.parse(JSON.stringify(first.store));
  partial.printFiles = partial.printFiles.filter((f) => f.id !== 'C2');
  const again = D.restore(partial, applied, { B: 'B4', C: 'C4' });
  assert.equal(again.alreadyUndone, true);
  assert.deepEqual(again.store, partial);
});

test('a journal is bound to its book: Undo in another book is refused and changes nothing', () => {
  const applied = D.apply(book(), { keepId: 'A', deleteIds: ['B'] }, { bookId: 'book-1' });
  assert.equal(applied.journal.bookId, 'book-1');
  const other = D.restore(applied.store, applied, { B: 'B2' }, { bookId: 'book-2' });
  assert.equal(other.refused, 'other_book');
  assert.deepEqual(other.store, applied.store);
  const here = D.restore(applied.store, applied, { B: 'B2' }, { bookId: 'book-1' });
  assert.ok(here.store.printFiles.some((f) => f.id === 'B2'));
});

test('same() and the part signature ignore key order, at every level', () => {
  // A listing with TWO keys, so reordering them is a real change of written order.
  const b = book();
  b.printFiles[1].makerrunListing = { slug: 'gear', id: 'L1' };
  const applied = D.apply(b, { keepId: 'A', deleteIds: ['B'] });
  const later = JSON.parse(JSON.stringify(applied.store));
  later.printFiles.find((f) => f.id === 'A').makerrunListing = { id: 'L1', slug: 'gear' };
  const back = D.restore(later, applied, { B: 'B2' });
  // Still "as the merge left it", so it goes back with its model, not left on the kept copy.
  assert.equal(back.store.printFiles.find((f) => f.id === 'A').makerrunListing, undefined, 'key order read as a change');
  assert.deepEqual(back.store.printFiles.find((f) => f.id === 'B2').makerrunListing, { slug: 'gear', id: 'L1' });
  assert.equal(back.listingStayed, false);
});
