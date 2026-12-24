/** Writes test/fixtures/restore-undone-vectors.json: what the next sync undoes of a restore (lib/book-summary.js undone). */
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { undone } = require('../lib/book-summary.js');
const r = (id, rev) => (rev === undefined ? { id } : { id, rev });
const gone = (collection, id, rev = 1) => ({ collection, id, rev, deletedAt: '2026-12-25T10:00:00.000Z' });
const CASES = [
  ['nothing changed since', { printLog: [r('J1', 1)] }, { printLog: [r('J1', 1)] }],
  ['deleted since: disappears again', { printLog: [r('J1', 1), r('J2', 1)] }, { printLog: [r('J1', 1)], tombstones: [gone('printLog', 'J2')] }],
  ['deleted wins over a higher version in the copy', { printLog: [r('J2', 9)] }, { printLog: [], tombstones: [gone('printLog', 'J2')] }],
  ['changed since: goes back to the newer version', { printLog: [r('J1', 1)] }, { printLog: [r('J1', 2)] }],
  ['the copy is the newer one: nothing is undone', { printLog: [r('J1', 3)] }, { printLog: [r('J1', 2)] }],
  ['added since: comes back', { clients: [] }, { clients: [r('C1', 1)] }],
  ['in the copy only, and not deleted: stays', { products: [r('P1', 1)] }, { products: [] }],
  ['every kind has its own count, any other list is "other"', { printLog: [r('J', 1)], clients: [r('C', 1)], products: [r('P', 1)], expenses: [r('E', 1)], inventory: [r('I', 1), r('I2', 1)] },
    { printLog: [], clients: [r('C', 2)], products: [], expenses: [r('E', 1)], inventory: [r('I', 1)], tombstones: [gone('printLog', 'J'), gone('products', 'P'), gone('inventory', 'I2')] }],
  ['the same id in another list is another record', { printLog: [r('X', 1)], clients: [r('X', 1)] }, { printLog: [r('X', 1)], clients: [], tombstones: [gone('clients', 'X')] }],
  ['the stock ledger is never deleted', { stockMoves: [r('M', 1)] }, { stockMoves: [r('M', 1)], tombstones: [gone('stockMoves', 'M')] }],
  ['settings, deletions and the activity log are not counted', { settings: { a: 1 }, auditLog: [r('A', 1)] }, { settings: { a: 2 }, auditLog: [r('B', 1)], tombstones: [] }],
  ['a row without a version, against one that has it', { printLog: [r('J1')] }, { printLog: [r('J1', 1)] }],
  ['damaged rows and lists are passed over', { printLog: [null, 'x', { rev: 1 }], clients: 'no' }, { printLog: [null, { id: 5, rev: 1 }], tombstones: [null, 'x'] }],
  ['no copy, or no book', null, null],
];
const out = CASES.map(([name, copy, now]) => ({ name, copy, now, expect: undone(copy, now) }));
const file = path.join(__dirname, '../test/fixtures/restore-undone-vectors.json');
const text = JSON.stringify({ about: 'What the next sync undoes when `copy` replaces `now` in a shop that syncs. lib/book-summary.js undone().', cases: out }, null, 1) + '\n';
if (require.main === module) { fs.writeFileSync(file, text); console.log(out.length + ' cases'); }
module.exports = { text, file };
