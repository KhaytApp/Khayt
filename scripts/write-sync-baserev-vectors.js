#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/sync-baserev-vectors.json FROM lib/sync.js staleDeltas, the reference rule
 * for refusing a phone's stale whole-record writes (Dev Hub, Dec 4). The Mac implements the rule
 * in Swift (LanServer foldFromPhone) and proves it against this file; test/sync-baserev.test.js
 * fails if the file and the lib drift apart.
 *
 *   node scripts/write-sync-baserev-vectors.js            write the file
 *   node scripts/write-sync-baserev-vectors.js --check    exit 1 if it is out of date
 *
 * Each case: { name, book (the computer's collections, plus tombstones), deltas and tombstones (what
 * the phone sends), expect: { stale: [{ collection, id, baseRev, rev }], refuse } }. refuse is true when any
 * delta is stale: the route then answers 409 { error: 'stale', stale } and applies NOTHING.
 */
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'sync-baserev-vectors.json');
const job = (id, rev, over) => Object.assign({ id, rev, updatedAt: '2026-12-01T10:00:00.000Z', status: 'completed', price: 300 }, over || {});
const d = (record, baseRev) => (baseRev === undefined ? { collection: 'printLog', record } : { collection: 'printLog', record, baseRev });

const CASES = [
  {
    name: 'a payment recorded on the computer after the phone pulled; the phone then voids from the old rev: stale, refused, the payment is kept',
    book: { printLog: [job('J1', 8, { paidAmount: 300, paidAt: '2026-12-02', updatedAt: '2026-12-02T09:00:00.000Z' })], tombstones: [] },
    deltas: [d(job('J1', 8, { voidedAt: '2026-12-02', updatedAt: '2026-12-02T11:00:00.000Z' }), 7)],
  },
  {
    name: 'the rev the phone pulled is still the rev: not stale',
    book: { printLog: [job('J1', 7)], tombstones: [] },
    deltas: [d(job('J1', 8, { note: 'edited on the phone' }), 7)],
  },
  {
    name: 'a delta with no baseRev (sent before baseRev, or a record the phone made): never stale',
    book: { printLog: [job('J1', 9)], tombstones: [] },
    deltas: [d(job('J1', 9, { note: 'x' }))],
  },
  {
    name: 'a new record the computer does not have yet (no baseRev): not stale',
    book: { printLog: [], tombstones: [] },
    deltas: [d(job('NEW1', 1))],
  },
  {
    name: 'a record deleted on the computer since the pull (tombstoned): stale, rev null',
    book: { printLog: [], tombstones: [{ collection: 'printLog', id: 'J2', rev: 5, deletedAt: '2026-12-02T08:00:00.000Z' }] },
    deltas: [d(job('J2', 5, { note: 'edited after the delete' }), 4)],
  },
  {
    name: 'a record gone from the computer with no tombstone left: stale, rev null',
    book: { printLog: [], tombstones: [] },
    deltas: [d(job('J3', 3), 2)],
  },
  {
    name: 'a mixed batch with ONE stale write: the whole batch is refused, only the stale one listed',
    book: { printLog: [job('A', 4), job('B', 9), job('C', 2)], tombstones: [] },
    deltas: [d(job('A', 5), 4), d(job('B', 9), 8), d(job('C', 3), 2), d(job('NEW2', 1))],
  },
  {
    name: 'the book side reads revs as revOf does: a book rev of "7" (a string) is rev 0, so baseRev 7 is stale',
    book: { printLog: [job('J1', '7')], tombstones: [] },
    deltas: [d(job('J1', 8), 7)],
  },
  {
    name: 'the book side reads revs as revOf does: a negative book rev is rev 0, so baseRev 0 matches',
    book: { printLog: [job('N1', -3)], tombstones: [] },
    deltas: [d(job('N1', 1), 0)],
  },
  {
    name: 'revs compare as numbers: a baseRev of "6" (a string) against a book rev of 7 is stale',
    book: { printLog: [job('J1', 7)], tombstones: [] },
    deltas: [d(job('J1', 8), '6')],
  },
  {
    name: 'a book record with no rev reads as rev 0: baseRev 0 matches, baseRev 1 is stale',
    book: { printLog: [job('R0', undefined), job('R1', undefined)], tombstones: [] },
    deltas: [d(job('R0', 1), 0), d(job('R1', 1), 1)],
  },
  {
    name: 'a baseRev that is not a number ("abc"): stale, echoed as baseRev null (JSON has no NaN)',
    book: { printLog: [job('J1', 7)], tombstones: [] },
    deltas: [d(job('J1', 8), 'abc')],
  },
  {
    name: 'a baseRev of null is the same as none: never stale',
    book: { printLog: [job('J1', 7)], tombstones: [] },
    deltas: [{ collection: 'printLog', record: job('J1', 8), baseRev: null }],
  },
  {
    name: 'a book rev that is not a number ("x") reads as rev 0 (revOf), like a missing one: baseRev 0 matches',
    book: { printLog: [job('X1', 'x')], tombstones: [] },
    deltas: [d(job('X1', 1), 0)],
  },
  {
    name: 'any collection is checked, not only jobs: a stale client write is refused too',
    book: { printLog: [], clients: [{ id: 'C1', rev: 3, name: 'Noura' }], tombstones: [] },
    deltas: [{ collection: 'clients', record: { id: 'C1', rev: 3, name: 'Noura A.' }, baseRev: 2 }],
  },
  {
    name: 're-sent after a fresh pull, with baseRev = the current rev: accepted',
    book: { printLog: [job('J1', 9, { paidAmount: 300 })], tombstones: [] },
    deltas: [d(job('J1', 10, { paidAmount: 300, note: 'redone after the pull' }), 9)],
  },
  {
    name: 'the same id twice in one batch: each delta is checked; only the stale one is listed',
    book: { printLog: [job('J1', 8)], tombstones: [] },
    deltas: [d(job('J1', 8, { note: 'first' }), 7), d(job('J1', 9, { note: 'second' }), 8)],
  },
  {
    name: 'the same id twice in the book: the FIRST row is the record (as applyDeltas finds it)',
    book: { printLog: [job('J1', 8), job('J1', 9)], tombstones: [] },
    deltas: [d(job('J1', 9), 8)],
  },
  {
    name: 'a DELETE made at rev 7, after a payment moved the job to rev 8: stale, refused, the job is kept',
    book: { printLog: [job('J1', 8, { paidAmount: 300 })], tombstones: [] },
    deltas: [],
    tombstones: [{ collection: 'printLog', id: 'J1', rev: 7, baseRev: 7, deletedAt: '2026-12-02T11:00:00.000Z' }],
  },
  {
    name: 'a DELETE made at the current rev: accepted',
    book: { printLog: [job('J1', 8)], tombstones: [] },
    deltas: [],
    tombstones: [{ collection: 'printLog', id: 'J1', rev: 8, baseRev: 8, deletedAt: '2026-12-02T11:00:00.000Z' }],
  },
  {
    name: 'a DELETE of a record already gone from the book: not stale (the delete agrees)',
    book: { printLog: [], tombstones: [{ collection: 'printLog', id: 'J1', rev: 8, deletedAt: '2026-12-01T11:00:00.000Z' }] },
    deltas: [],
    tombstones: [{ collection: 'printLog', id: 'J1', rev: 7, baseRev: 7, deletedAt: '2026-12-02T11:00:00.000Z' }],
  },
  {
    name: 'a DELETE with no baseRev (an older phone): never stale, whatever its own rev says',
    book: { printLog: [job('J1', 8), job('J2', 3)], tombstones: [] },
    deltas: [],
    tombstones: [{ collection: 'printLog', id: 'J1', rev: 7, deletedAt: '2026-12-02T11:00:00.000Z' }, { collection: 'printLog', id: 'J2', baseRev: null, deletedAt: '2026-12-02T11:00:00.000Z' }],
  },
  {
    name: 'a DELETE is judged on its baseRev, never its own rev: baseRev 8 matches the book even with rev 5',
    book: { printLog: [job('J1', 8)], tombstones: [] },
    deltas: [],
    tombstones: [{ collection: 'printLog', id: 'J1', rev: 5, baseRev: 8, deletedAt: '2026-12-02T11:00:00.000Z' }],
  },
  {
    name: 'a batch with a fresh edit and a stale delete: refused; deltas listed first, then tombstones',
    book: { printLog: [job('A', 4), job('B', 6)], tombstones: [] },
    deltas: [d(job('A', 5), 3)],
    tombstones: [{ collection: 'printLog', id: 'B', rev: 5, baseRev: 5, deletedAt: '2026-12-02T11:00:00.000Z' }],
  },
  // EDGE INPUTS (the Mac's Swift port, #3017, differed on these; Dev Hub Dec 5). A baseRev is read
  // as: a number, or a string that is not blank after JavaScript's trim() and that Number() reads
  // as a finite number. Anything else is stale, echoed as baseRev null.
  {
    name: 'edge: a baseRev of true or false (a boolean, not a number): stale, baseRev null',
    book: { printLog: [job('T1', 1), job('F1', 0)], tombstones: [] },
    deltas: [d(job('T1', 2), true), d(job('F1', 1), false)],
  },
  {
    name: 'edge: a baseRev of "" or "  " (blank): stale, baseRev null (never read as 0)',
    book: { printLog: [job('E1', 0), job('E2', 0)], tombstones: [] },
    deltas: [d(job('E1', 1), ''), d(job('E2', 1), '  ')],
  },
  {
    name: 'edge: a baseRev of "8" + U+200B ZERO WIDTH SPACE: stale, baseRev null (trim() does not remove it; Number() fails)',
    book: { printLog: [job('Z1', 8)], tombstones: [] },
    deltas: [d(job('Z1', 9), '8\u200B')],
  },
  {
    name: 'edge: a baseRev of " 8 " (ordinary spaces around it): trimmed, read as 8, matches',
    book: { printLog: [job('S1', 8)], tombstones: [] },
    deltas: [d(job('S1', 9), ' 8 ')],
  },
  {
    name: 'edge: a baseRev of "1e400" (Infinity, not finite): stale, baseRev null',
    book: { printLog: [job('I1', 8)], tombstones: [] },
    deltas: [d(job('I1', 9), '1e400')],
  },
  {
    name: 'edge: a baseRev of "0x8" (Number() reads hex): read as 8, matches the book rev 8',
    book: { printLog: [job('H1', 8)], tombstones: [] },
    deltas: [d(job('H1', 9), '0x8')],
  },
  {
    name: 'edge: a delta with an empty collection or an empty id: skipped, never stale',
    book: { printLog: [job('J1', 8)], tombstones: [] },
    deltas: [{ collection: '', record: job('J1', 9), baseRev: 7 }, { collection: 'printLog', record: job('', 9), baseRev: 7 }],
  },
  {
    name: 'edge: a baseRev of "0x+8" or "0b+1" (a sign after the radix prefix): Number() gives NaN, so stale, baseRev null',
    book: { printLog: [job('X1', 8), job('B1', 1)], tombstones: [] },
    deltas: [d(job('X1', 9), '0x+8'), d(job('B1', 2), '0b+1')],
  },
  {
    name: 'edge: a TOMBSTONE with an empty id against a book row whose id is empty: NOT skipped (unlike a delta); judged on its baseRev',
    book: { printLog: [job('', 5), job('E2', 5)], tombstones: [] },
    deltas: [],
    tombstones: [
      { collection: 'printLog', id: '', rev: 4, baseRev: 4, deletedAt: '2026-12-02T11:00:00.000Z' },
    ],
  },
];

function build() {
  return {
    about: 'Generated by scripts/write-sync-baserev-vectors.js from lib/sync.js staleDeltas (the reference rule). Do not edit by hand. '
      + 'A phone whole-record write whose baseRev is not the record\'s current rev is stale; any stale write refuses the whole batch: '
      + '409 { error: "stale", stale: [{ collection, id, baseRev, rev }] } and nothing is applied. rev is null when the record is gone. '
      + 'The BOOK side reads a rev as revOf does: a positive number, else 0 ("7", negative, missing → 0). A baseRev may be a number or a numeric '
      + 'string; missing or null means never stale; present but not a number is stale and echoed as null (JSON has no NaN). Any collection is '
      + 'checked. TOMBSTONES are checked too, on their baseRev (never their own rev): stale when the record is still there at another rev; not '
      + 'stale when it is already gone or the tombstone has no (or a null) baseRev. The first row with an id is the record. The stale list holds '
      + 'the deltas first, then the tombstones, each in payload order.',
    cases: CASES.map((c) => {
      const tombstones = c.tombstones || [];
      const stale = S.staleDeltas(c.book, { deltas: c.deltas, tombstones });
      return { name: c.name, book: c.book, deltas: c.deltas, tombstones, expect: { stale, refuse: stale.length > 0 } };
    }),
  };
}

if (require.main === module) {
  const text = JSON.stringify(build(), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (now !== text) { console.error('test/fixtures/sync-baserev-vectors.json is out of date: node scripts/write-sync-baserev-vectors.js'); process.exit(1); }
    console.log('sync-baserev vectors up to date');
  } else {
    fs.writeFileSync(OUT, text);
    console.log('wrote', path.relative(process.cwd(), OUT), CASES.length, 'cases');
  }
}

module.exports = { build, OUT };
