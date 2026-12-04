'use strict';
/**
 * A phone's whole-record write from an old rev is stale (lib/sync.js staleDeltas, Dev Hub Dec 4).
 * The vectors are generated from the lib and read by the Mac's Swift port; this test fails when
 * they drift, and pins the answers by hand so a lib bug cannot bless itself into the vectors.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const S = require('../lib/sync.js');
const G = require('../scripts/write-sync-baserev-vectors.js');

test('the vectors file is exactly what the lib generates (regenerate: node scripts/write-sync-baserev-vectors.js)', () => {
  assert.equal(fs.readFileSync(G.OUT, 'utf8'), JSON.stringify(G.build(), null, 2) + '\n');
});

test('the answers, pinned by hand', () => {
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  const by = (start) => V.cases.find((c) => c.name.startsWith(start)).expect;
  assert.deepEqual(by('a payment recorded on the computer after'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: 7, rev: 8 }], refuse: true });
  assert.deepEqual(by('the rev the phone pulled is still'), { stale: [], refuse: false });
  assert.deepEqual(by('a delta with no baseRev'), { stale: [], refuse: false });
  assert.deepEqual(by('a new record the computer does not have'), { stale: [], refuse: false });
  assert.deepEqual(by('a record deleted on the computer since'), { stale: [{ collection: 'printLog', id: 'J2', baseRev: 4, rev: null }], refuse: true });
  assert.deepEqual(by('a record gone from the computer with no tombstone'), { stale: [{ collection: 'printLog', id: 'J3', baseRev: 2, rev: null }], refuse: true });
  assert.deepEqual(by('a mixed batch with ONE stale'), { stale: [{ collection: 'printLog', id: 'B', baseRev: 8, rev: 9 }], refuse: true });
  assert.deepEqual(by('revs compare as numbers: a book rev of "7"'), { stale: [], refuse: false });
  assert.deepEqual(by('revs compare as numbers: a baseRev of "6"'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: 6, rev: 7 }], refuse: true });
  assert.deepEqual(by('a book record with no rev'), { stale: [{ collection: 'printLog', id: 'R1', baseRev: 1, rev: 0 }], refuse: true });
  assert.deepEqual(by('a baseRev that is not a number'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: null, rev: 7 }], refuse: true });
  assert.deepEqual(by('a baseRev of null is the same as none'), { stale: [], refuse: false });
  assert.deepEqual(by('a book rev that is not a number'), { stale: [], refuse: false });
  assert.deepEqual(by('any collection is checked'), { stale: [{ collection: 'clients', id: 'C1', baseRev: 2, rev: 3 }], refuse: true });
});

test('the payment survives when the route refuses: staleDeltas reads, never writes, and applying NOTHING keeps the book', () => {
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  const c = V.cases[0];
  const book = JSON.parse(JSON.stringify(c.book));
  const before = JSON.stringify(book);
  const stale = S.staleDeltas(book, { deltas: c.deltas });
  assert.ok(stale.length > 0);
  assert.equal(JSON.stringify(book), before, 'staleDeltas changed nothing');
  // What the route does on a refusal: nothing. The payment is still there.
  assert.equal(book.printLog[0].paidAmount, 300);
  assert.equal(book.printLog[0].voidedAt, undefined);
  // And WITHOUT the refusal, applyDeltas would have taken the phone's later updatedAt over it.
  const unguarded = JSON.parse(JSON.stringify(c.book));
  S.applyDeltas(unguarded, { deltas: c.deltas, tombstones: [] }, { appendOnly: [] });
  assert.equal(unguarded.printLog[0].voidedAt, '2026-12-02', 'the bug the refusal prevents: the void lands');
});
