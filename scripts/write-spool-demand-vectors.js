/** Writes test/fixtures/spool-demand-vectors.json: what open jobs need, spool by spool (lib/reorder.js). */
'use strict';
const fs = require('node:fs'), path = require('node:path');
const R = require('../lib/reorder.js');
const { partGramsConsumed } = require('../lib/order-deduction.js');
const spool = (id, weight, more) => ({ id, material: 'PLA ' + id, weight, ...more });
const job = (id, parts, more) => ({ id, project: 'Job ' + id, status: 'pending', parts, ...more });
const part = (filamentId, printWeight, more) => ({ filamentId, printWeight, qty: 1, ...more });
const A = spool('A', 1000), B = spool('B', 200);
const CASES = [
  ['ten pieces of 50 g need 500 g', [job(1, [part('A', 50, { qty: 10 })])], [A]],
  ['support counts too, for every piece', [job(1, [part('A', 50, { qty: 10, supportWeight: 5 })])], [A]],
  ['a multicolour part takes each colour from its own spool, times the pieces', [job(1, [{ qty: 3, printWeight: 40, filamentId: 'A', colours: [{ filamentId: 'A', grams: 30 }, { filamentId: 'B', grams: 10 }] }])], [A, B]],
  ['a colour without a spool is counted apart', [job(1, [{ qty: 2, colours: [{ filamentId: 'A', grams: 30 }, { grams: 10 }] }])], [A]],
  ['the chosen spool wins over the filament', [job(1, [part('A', 80, { spoolId: 'B' })])], [A, B]],
  ['one spool, two jobs, together more than it holds', [job(1, [part('B', 150)]), job(2, [part('B', 120)])], [A, B]],
  ['one job, two parts on one spool, is one job', [job(1, [part('A', 10), part('A', 15)])], [A]],
  ['on hold counts, a quote does not', [job(1, [part('A', 100)], { status: 'on_hold' }), job(2, [part('A', 999)], { status: 'quote' })], [A]],
  ['printing, post and QC count; finished, cancelled and archived do not', [job(1, [part('A', 1)], { status: 'printing' }), job(2, [part('A', 2)], { status: 'post' }), job(3, [part('A', 4)], { status: 'qc' }),
    job(4, [part('A', 100)], { status: 'completed' }), job(5, [part('A', 100)], { status: 'cancelled' }), job(6, [part('A', 100)], { archived: true })], [A]],
  ['no status reads as pending', [job(1, [part('A', 7)], { status: '' })], [A]],
  ['material already taken off the shelf is not needed again', [job(1, [part('A', 70)], { status: 'qc', materialDeducted: true })], [A]],
  ['what a spool switch took off another spool is not needed again', [job(1, [part('A', 100, { additionalSpools: [{ spoolId: 'B', weight: 60 }] })])], [A, B]],
  ['a spool that is gone from the shelf: no spool chosen', [job(1, [part('GONE', 30)])], [A]],
  ['no spool at all, two jobs', [job(1, [{ printWeight: 30, qty: 2 }]), job(2, [{ printWeight: 5, qty: 1 }, part('A', 9)])], [A]],
  ['short spools come first, then the larger need', [job(1, [part('A', 900), part('B', 250), part('C', 950)])], [A, B, spool('C', 1000)]],
  ['exactly what is there is not short', [job(1, [part('B', 200)])], [B]],
  ['a spool weight below zero counts as empty', [job(1, [part('N', 10)])], [spool('N', -5)]],
  ['nothing typed, text and negative grams need nothing', [job(1, [part('A', ''), part('A', 'x'), part('A', -40), null])], [A]],
  ['no jobs', [], [A]],
];
const opts = { partGrams: partGramsConsumed };
const out = CASES.map(([name, orders, inventory]) => {
  const d = R.demandByItem(orders, inventory, opts);
  return { name, orders, inventory, expect: { jobs: d.jobs, spools: d.spools.map(({ item, ...r }) => r), unchosen: d.unchosen, committed: R.committedByItem(orders, opts) } };
});
const file = path.join(__dirname, '../test/fixtures/spool-demand-vectors.json');
const text = JSON.stringify({ about: 'What open jobs need, spool by spool. lib/reorder.js demandByItem() and committedByItem(), grams per part from lib/order-deduction.js partGramsConsumed().', cases: out }, null, 1) + '\n';
if (require.main === module) { fs.writeFileSync(file, text); console.log(out.length + ' cases'); }
module.exports = { text, file };
