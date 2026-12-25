/** Writes test/fixtures/restore-undone-vectors.json: what the next sync undoes of a restore (lib/book-summary.js undone). */
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { undone, link } = require('../lib/book-summary.js');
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
  ['spools, printers and models by their own name', { inventory: [], machines: [], printFiles: [] }, { inventory: [r('S', 1)], machines: [r('M', 1)], printFiles: [r('F', 1)], locations: [r('L', 1)] }],
  ['what a new book starts with is not counted, until a person changes it', { inventory: [], waTemplates: [] },
    { inventory: [r('seed-1', 1), r('seed-2'), r('seed-3', 2)], waTemplates: [r('tpl-ready', 1), r('tpl-confirm', 3), r('tpl-payment', 1)] }],
  ['never sent: a new one, a change and a deletion do not come back', { printLog: [r('J1', 1), r('J2', 1), r('J3', 1)] },
    { printLog: [r('J1', 2), r('J3', 2), r('J4', 1), r('J5', 1)], tombstones: [gone('printLog', 'J2')] }, ['printLog:J1', 'printLog:J2', 'printLog:J4']],
];
const out = CASES.map(([name, copy, now, unsent]) => ({ name, copy, now, ...(unsent ? { unsent } : {}), expect: undone(copy, now, unsent) }));
const at = (shopId, url) => ({ settings: { cloud: { ...(shopId ? { shopId } : {}), ...(url ? { url } : {}) } } });
const C = 'https://cloud.example.com';
const links = [
  ['neither is linked', { settings: {} }, at()], ['the same shop', at('A', C), at('A', C)], ['the same shop, its address written differently', at('A', C + '/'), at('A', C.toUpperCase())],
  ['the same shop, no address in the copy', at('A'), at('A', C)], ['from before the link', { settings: {} }, at('A', C)], ['another shop', at('B', C), at('A', C)],
  ['the same id on another server is another shop', at('A', 'https://own.example.com'), at('A', C)], ['this computer is not linked, the copy is', at('A', C), at()], ['no settings at all', {}, at('A', C)],
].map(([name, copy, now]) => ({ name, copy, now, expect: link(copy, now) }));
const file = path.join(__dirname, '../test/fixtures/restore-undone-vectors.json');
const text = JSON.stringify({ about: 'What the next sync undoes when `copy` replaces `now` in a shop that syncs. lib/book-summary.js undone(). `links`: whose cloud shop the copy is, link().', cases: out, links }, null, 1) + '\n';
if (require.main === module) { fs.writeFileSync(file, text); console.log(out.length + ' cases'); }
module.exports = { text, file };
