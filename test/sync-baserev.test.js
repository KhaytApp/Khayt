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
  assert.deepEqual(by('the book side reads revs as revOf does: a book rev of "7"'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: 7, rev: 0 }], refuse: true });
  assert.deepEqual(by('the book side reads revs as revOf does: a negative'), { stale: [], refuse: false });
  assert.deepEqual(by('revs compare as numbers: a baseRev of "6"'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: 6, rev: 7 }], refuse: true });
  assert.deepEqual(by('a book record with no rev'), { stale: [{ collection: 'printLog', id: 'R1', baseRev: 1, rev: 0 }], refuse: true });
  assert.deepEqual(by('a baseRev that is not a number'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: null, rev: 7 }], refuse: true });
  assert.deepEqual(by('a baseRev of null is the same as none'), { stale: [], refuse: false });
  assert.deepEqual(by('a book rev that is not a number'), { stale: [], refuse: false });
  assert.deepEqual(by('any collection is checked'), { stale: [{ collection: 'clients', id: 'C1', baseRev: 2, rev: 3 }], refuse: true });
  assert.deepEqual(by('re-sent after a fresh pull'), { stale: [], refuse: false });
  assert.deepEqual(by('the same id twice in one batch'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: 7, rev: 8 }], refuse: true });
  assert.deepEqual(by('the same id twice in the book'), { stale: [], refuse: false });
  assert.deepEqual(by('a DELETE made at rev 7'), { stale: [{ collection: 'printLog', id: 'J1', baseRev: 7, rev: 8 }], refuse: true });
  assert.deepEqual(by('a DELETE made at the current rev'), { stale: [], refuse: false });
  assert.deepEqual(by('a DELETE of a record already gone'), { stale: [], refuse: false });
  assert.deepEqual(by('a DELETE with no baseRev'), { stale: [], refuse: false });
  assert.deepEqual(by('a DELETE is judged on its baseRev'), { stale: [], refuse: false });
  assert.deepEqual(by('edge: a baseRev of true or false'), { stale: [{ collection: 'printLog', id: 'T1', baseRev: null, rev: 1 }, { collection: 'printLog', id: 'F1', baseRev: null, rev: 0 }], refuse: true });
  assert.deepEqual(by('edge: a baseRev of "" or "  "'), { stale: [{ collection: 'printLog', id: 'E1', baseRev: null, rev: 0 }, { collection: 'printLog', id: 'E2', baseRev: null, rev: 0 }], refuse: true });
  assert.deepEqual(by('edge: a baseRev of "8" + U+200B'), { stale: [{ collection: 'printLog', id: 'Z1', baseRev: null, rev: 8 }], refuse: true });
  assert.deepEqual(by('edge: a baseRev of " 8 "'), { stale: [], refuse: false });
  assert.deepEqual(by('edge: a baseRev of "1e400"'), { stale: [{ collection: 'printLog', id: 'I1', baseRev: null, rev: 8 }], refuse: true });
  assert.deepEqual(by('edge: a baseRev of "0x8"'), { stale: [], refuse: false });
  assert.deepEqual(by('edge: a delta with an empty collection'), { stale: [], refuse: false });
  assert.deepEqual(by('edge: a baseRev of "0x+8" or "0b+1"'), { stale: [{ collection: 'printLog', id: 'X1', baseRev: null, rev: 8 }, { collection: 'printLog', id: 'B1', baseRev: null, rev: 1 }], refuse: true });
  assert.deepEqual(by('edge: a TOMBSTONE with an empty id'), { stale: [{ collection: 'printLog', id: '', baseRev: 4, rev: 5 }], refuse: true });
  assert.deepEqual(by('a batch with a fresh edit and a stale delete'), { stale: [{ collection: 'printLog', id: 'A', baseRev: 3, rev: 4 }, { collection: 'printLog', id: 'B', baseRev: 5, rev: 6 }], refuse: true });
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

test('the bug the delete check prevents: without it, applyDeltas removes a job paid after the phone pulled', () => {
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  const c = V.cases.find((x) => x.name.startsWith('a DELETE made at rev 7'));
  const book = JSON.parse(JSON.stringify(c.book));
  assert.ok(S.staleDeltas(book, { deltas: c.deltas, tombstones: c.tombstones }).length > 0);
  assert.equal(book.printLog.length, 1, 'refused: the paid job is kept');
  const unguarded = JSON.parse(JSON.stringify(c.book));
  S.applyDeltas(unguarded, { deltas: [], tombstones: c.tombstones }, { appendOnly: [] });
  assert.equal(unguarded.printLog.length, 0, 'unguarded: the tombstone wins and the paid job is gone');
});

test('the cloud chain: applyDeltas ignores a tombstone\'s baseRev (it records { id, collection, rev, deletedAt } only)', () => {
  const book = { printLog: [{ id: 'J1', rev: 8, updatedAt: '2026-12-01T10:00:00.000Z' }], tombstones: [] };
  const withBase = JSON.parse(JSON.stringify(book));
  const without = JSON.parse(JSON.stringify(book));
  const stone = { collection: 'printLog', id: 'J1', rev: 8, deletedAt: '2026-12-02T11:00:00.000Z' };
  const a = S.applyDeltas(withBase, { deltas: [], tombstones: [Object.assign({ baseRev: 8 }, stone)] }, { appendOnly: [] });
  const b = S.applyDeltas(without, { deltas: [], tombstones: [stone] }, { appendOnly: [] });
  assert.deepEqual(withBase, without, 'the same book either way');
  assert.deepEqual([a.removed, a.recorded], [b.removed, b.recorded]);
  assert.ok(!('baseRev' in withBase.tombstones[0]), 'the field is not stored');
});

