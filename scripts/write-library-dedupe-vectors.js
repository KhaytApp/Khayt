#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/library-dedupe-vectors.json: Library Health's duplicates merge (lib/library-dedupe.js,
 * #2952), written from lib. The Mac's native twin (KhaytCore LibraryDedupe) replays every case:
 * plan's answer, apply's book and Undo journal, restore's book and ids, and the suggestion.
 *
 *   node scripts/write-library-dedupe-vectors.js           write
 *   node scripts/write-library-dedupe-vectors.js --check   exit 1 when the file is stale
 */
const fs = require('fs');
const path = require('path');
const D = require('../lib/library-dedupe.js');
const clone = (x) => JSON.parse(JSON.stringify(x));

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
const tweak = (fn) => { const b = book(); fn(b); return b; };

// Every input goes through JSON first: what the Mac reads.
const plans = [], applies = [], restores = [], suggests = [];
const plan = (name, store, choice, ctx) => { const s = clone(store); plans.push({ name, store: s, choice, ctx: ctx || null, expect: D.plan(clone(s), choice, ctx) }); };
const apply = (name, store, choice, ctx) => {
  const s = clone(store);
  const r = clone(D.apply(clone(s), choice, ctx));
  applies.push({ name, store: s, choice, ctx: ctx || null, expect: r });
  return r;
};
const restore = (name, later, applied, ids, opts) => {
  const l = clone(later);
  restores.push({ name, store: l, applied: clone(applied), ids, opts: opts || null,
    expect: clone(D.restore(clone(l), clone(applied), ids, opts)) });
};
const suggest = (name, store, ids, kind, uses, ctx) => {
  suggests.push({ name, store: clone(store), ids, kind, uses, ctx: ctx || null, expect: D.suggest(clone(store), ids, kind, uses, ctx) });
};

// plan: every refusal, and an answer
plan('the last copy can never be deleted', book(), { keepId: 'A', deleteIds: ['A'] });
plan('nothing to delete', book(), { keepId: 'A', deleteIds: [] });
plan('a kept copy the book does not have', book(), { keepId: 'Z', deleteIds: ['A'] });
plan('a deleted copy the book does not have', book(), { keepId: 'A', deleteIds: ['Q', 'B', 'R'] });
plan('a copy another computer links', book(), { keepId: 'A', deleteIds: ['B', 'C'] }, { linkedElsewhere: ['C'] });
plan('a copy in the Vault', tweak((b) => { b.printFiles[1].vaultFileId = 'v-1'; }), { keepId: 'A', deleteIds: ['B'] });
plan('two MakerRun listings', tweak((b) => { b.printFiles[0].makerrunListing = { slug: 'a' }; }), { keepId: 'A', deleteIds: ['B'] });
plan('an answer: relinks and what is carried', book(), { keepId: 'A', deleteIds: ['B', 'C', 'B'] });
plan('an answer, nothing brought across', book(), { keepId: 'A', deleteIds: ['B'], bringAcross: false });
plan('ids that are numbers are read as text', tweak((b) => { b.printFiles[2].id = 7; }), { keepId: 'A', deleteIds: [7] });

// apply: the book and the journal
const a1 = apply('keep A, delete B: every reference relinked, everything brought across', book(), { keepId: 'A', deleteIds: ['B'] });
const a2 = apply('keep A, delete B and C', book(), { keepId: 'A', deleteIds: ['B', 'C'] });
apply('nothing brought across: only the listing moves', book(), { keepId: 'A', deleteIds: ['B'], bringAcross: false });
const a3 = apply('id-less parts, one already on A', tweak((b) => { b.printLog[0].parts = [{ printFileId: 'B', plate: 1 }, { printFileId: 'A', plate: 2 }]; }), { keepId: 'A', deleteIds: ['B'] });
const a4 = apply('a draft MakerRun with its listing', tweak((b) => { b.printFiles[1].makerrun = { status: 'draft' }; }), { keepId: 'A', deleteIds: ['B'] });
const a5 = apply('Print next carries its job', tweak((b) => { b.printFiles[1].printNextFor = 'J1'; }), { keepId: 'A', deleteIds: ['B'] });
apply('the kept copy superseded by the deleted one; a deleted copy superseded by another', tweak((b) => {
  b.printFiles[0].supersededBy = 'B'; b.printFiles[1].supersededBy = 'C';
}), { keepId: 'A', deleteIds: ['B'] });
apply('notes already on the kept copy, counters as text, an older lastPrinted', tweak((b) => {
  b.printFiles[0].notes = 'Keep dry\nClient: Najd'; b.printFiles[1].timesPrinted = '3'; b.printFiles[1].timesFailed = 2;
  b.printFiles[0].lastPrinted = '2026-12-05';
}), { keepId: 'A', deleteIds: ['B'] });
apply('tags compared without case; no locatedHere; a setup the kept copy has too', tweak((b) => {
  b.printFiles[0].tags = ['GEARBOX', 'petg']; delete b.settings.printLibrary.locatedHere;
  b.printFiles[0].setups.push({ id: 'sB' });
}), { keepId: 'A', deleteIds: ['B'] });
apply('a refusal comes back as the plan', book(), { keepId: 'A', deleteIds: ['A'] });
// #2952 review
const a6 = apply('the kept copy superseded by the deleted one (for its restore)', tweak((b) => { b.printFiles[0].supersededBy = 'B'; }),
  { keepId: 'A', deleteIds: ['B'] });
apply('an archived copy merges like any other; an archived model elsewhere is untouched', tweak((b) => {
  b.printFiles[1].archived = true; b.printFiles[1].archivedAt = '2026-11-01'; b.printFiles[3].archived = true;
}), { keepId: 'A', deleteIds: ['B'] });
const a7 = apply('products priced in a customer currency keep their price and currency', tweak((b) => {
  b.products[0].price = 45.5; b.products[0].currency = 'KWD'; b.products[0].parts[0].unitPrice = 12.125;
}), { keepId: 'A', deleteIds: ['B'] });
const a8 = apply('the journal names its book', book(), { keepId: 'A', deleteIds: ['B'] }, { bookId: 'book-1' });
const a9 = apply('a listing with two keys (for key order)', tweak((b) => { b.printFiles[1].makerrunListing = { slug: 'gear', id: 'L1' }; }),
  { keepId: 'A', deleteIds: ['B'] });

// restore
restore('Undo of B and C, a job made since kept', (() => { const l = clone(a2.store); l.printLog.push({ id: 'J9', status: 'pending', parts: [{ printFileId: 'A' }] }); return l; })(), a2, {});
restore('Undo under a new id', a1.store, a1, { B: 'B2' });
restore('Undo reverses only what the merge changed', (() => {
  const l = clone(a1.store);
  const j1 = l.printLog.find((j) => j.id === 'J1'); j1.paidAmount = 500; j1.parts[0].printFileId = 'X';
  l.products.find((p) => p.id === 'P1').name = 'Gear kit';
  const a = l.printFiles.find((f) => f.id === 'A');
  a.tags.push('reviewed'); a.timesPrinted += 1; a.category = 'Spare parts'; a.notes += '\nRe-sliced Dec 4';
  l.settings.printLibrary.notAdopted = ['/Shop/x.stl'];
  return l;
})(), a1, { B: 'B2' });
restore('an id-less part the shop removed is not matched', (() => { const l = clone(a3.store); l.printLog[0].parts.shift(); return l; })(), a3, { B: 'B2' });
restore('an id-less part untouched goes back', a3.store, a3, { B: 'B2' });
restore('a part given an id since is still found', (() => { const l = clone(a1.store); l.printLog.find((j) => j.id === 'J1').parts[0].id = 'PRT-late'; return l; })(), a1, { B: 'B2' });
restore('a listing changed since stays', (() => { const l = clone(a4.store); l.printFiles.find((f) => f.id === 'A').makerrun = { status: 'published' }; return l; })(), a4, { B: 'B2' });
restore('a listing untouched goes back with its model', a4.store, a4, { B: 'B2' });
restore('half a pair is never put back', (() => { const l = clone(a5.store); l.printFiles.find((f) => f.id === 'A').printNextFor = 'J2'; return l; })(), a5, { B: 'B2' });
restore('restored twice: the copy is not added again', (() => D.restore(clone(a1.store), clone(a1), { B: 'B2' }).store)(), a1, { B: 'B2' });
restore('no journal: the book as it is', book(), null, {});
// #2952 review: once only, bound to its book, key order free.
const twice = D.restore(clone(a2.store), clone(a2), { B: 'B2', C: 'C2' }).store;
restore('three copies: B and C come back under new ids, every link names them', a2.store, a2, { B: 'B2', C: 'C2' });
restore('Undo pressed again with fresh ids: nothing changes (no phantom copy, counters once)', twice, a2, { B: 'B3', C: 'C3' });
restore('half restored (one back, one not): nothing changes, never half a restore',
  (() => { const l = clone(twice); l.printFiles = l.printFiles.filter((f) => f.id !== 'C2'); return l; })(), a2, { B: 'B4', C: 'C4' });
restore('the kept copy gets back the supersededBy the merge cleared, naming the new id', a6.store, a6, { B: 'B2' });
restore('customer-currency prices are left as they are', a7.store, a7, { B: 'B2' });
restore('in the book the journal names', a8.store, a8, { B: 'B2' }, { bookId: 'book-1' });
restore('in another book: refused, nothing changes', a8.store, a8, { B: 'B2' }, { bookId: 'book-2' });
restore('a journal with no book, asked with one: restores', a1.store, a1, { B: 'B2' }, { bookId: 'book-1' });
restore('a value rewritten with its keys in another order is still as the merge left it',
  (() => { const l = clone(a9.store); l.printFiles.find((f) => f.id === 'A').makerrunListing = { id: 'L1', slug: 'gear' }; return l; })(), a9, { B: 'B2' });

// suggest
const ids = ['A', 'B', 'C'];
suggest('most prints', book(), ids, 'sameFile', { B: { prints: 3 }, A: { prints: 1 } });
suggest('then most jobs', book(), ids, 'sameFile', { A: { jobs: 1 }, C: { jobs: 4 } });
suggest('then the oldest', book(), ['C', 'A'], 'sameFile', {});
suggest('looks the same: nothing', book(), ids, 'looksSame', { A: { prints: 9 } });
suggest('one linked elsewhere stays', book(), ids, 'sameFile', { A: { prints: 5 } }, { linkedElsewhere: ['C'] });
suggest('one copy only', book(), ['A'], 'sameFile', {});
suggest('a copy the book lacks is left out', book(), ['A', 'Z', 'B'], 'sameFile', { B: { prints: '2' } });

const out = { note: 'Written by scripts/write-library-dedupe-vectors.js from lib. Do not edit by hand.', plans, applies, restores, suggests };
const file = path.join(__dirname, '..', 'test', 'fixtures', 'library-dedupe-vectors.json');
const text = JSON.stringify(out, null, 1) + '\n';
if (process.argv.includes('--check')) {
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) { console.error('library-dedupe vectors: stale; run node scripts/write-library-dedupe-vectors.js'); process.exit(1); }
  console.log('library-dedupe vectors: up to date');
} else {
  fs.writeFileSync(file, text);
  console.log(`wrote ${plans.length} plans, ${applies.length} applies, ${restores.length} restores, ${suggests.length} suggestions`);
}
