/** Writes test/fixtures/running-short-vectors.json: which spools run short, and how much to order (lib/reorder.js runningShort). */
'use strict';
const fs = require('node:fs'), path = require('node:path');
const R = require('../lib/reorder.js');
const { partGramsConsumed } = require('../lib/order-deduction.js');
const NOW = Date.parse('2026-12-25T12:00:00Z');
const spool = (id, weight, reorderPoint, more) => ({ id, material: 'PLA ' + id, weight, reorderPoint, ...more });
const job = (id, grams, more) => ({ id, status: 'pending', parts: [{ filamentId: 'A', printWeight: grams, qty: 1 }], ...more });
const used = (id, grams) => job(id, grams, { status: 'completed', completedAt: '2026-12-20T12:00:00Z', materialDeducted: true });
const CASES = [
  ['below its reorder point: up to twice the point', [spool('A', 210, 300)], []],
  ['exactly at the point is low', [spool('A', 300, 300)], []],
  ['enough, and nothing asks for it', [spool('A', 640, 400)], []],
  ['no point of its own: the shop\'s', [spool('A', 150)], []],
  ['open jobs need more than there is, though it is not low', [spool('A', 840, 500)], [job(1, 1200)]],
  ['open jobs need exactly what is there', [spool('A', 840, 500)], [job(1, 840)]],
  ['low, and promised as well', [spool('A', 210, 300)], [job(1, 150)]],
  ['empty within two weeks at this month\'s pace', [spool('A', 900, 200)], [used(1, 3000)]],
  ['more than a spool: whole spools', [spool('A', 100, 800)], []],
  ['its own order size', [spool('A', 100, 800, { reorderQty: 750 })], []],
  ['a full spool\'s weight is known: said as spools too', [spool('A', 100, 800, { spoolWeight: 750 })], []],
  ['an order size of several spools', [spool('A', 100, 800, { reorderQty: 3000, spoolWeight: 1000 })], []],
  ['an order size that is not whole spools: no count', [spool('A', 100, 800, { reorderQty: 500, spoolWeight: 750 })], []],
  ['a point of zero: one spool once it is empty', [spool('A', 0, 0)], []],
  ['below zero counts as empty', [spool('A', -40, 200)], []],
  ['already on order stays in the list and says so', [spool('A', 100, 200)], [], [{ itemId: 'A', status: 'draft' }]],
  ['a received or cancelled order is no order', [spool('A', 100, 200)], [], [{ itemId: 'A', status: 'received' }, { itemId: 'A', status: 'cancelled' }]],
  ['the most urgent first', [spool('B', 100, 200), spool('A', 500, 200)], [job(1, 900)]],
  ['an empty shelf', [], [job(1, 10)]],
];
const SHOP_POINT = 200;
const pointOf = (i) => (i.reorderPoint == null ? SHOP_POINT : i.reorderPoint);
/** One case's answer; test/running-short.test.js asks it again of the file. */
function run({ inventory, orders, purchaseOrders }) {
  return R.runningShort(inventory, orders, { now: NOW, windowDays: 30, leadDays: 14, targetDays: 45, partGrams: partGramsConsumed, pointOf, isLow: (i) => i.weight <= pointOf(i), purchaseOrders })
    .map(({ id, low, daysLeft, committedG, pointG, shortG, aboutG, orderG, spools, ordered }) => ({ id, low, daysLeft, committedG, pointG, shortG, aboutG, orderG, spools, ordered }));
}
module.exports = { run };
if (require.main === module) {
  const cases = CASES.map(([name, inventory, orders, purchaseOrders = []]) => ({ name, inventory, orders, purchaseOrders, expect: run({ inventory, orders, purchaseOrders }) }));
  const out = { about: 'lib/reorder.js runningShort. now, windowDays 30, leadDays 14, targetDays 45; low means weight <= point; an item without a reorder point has shopPoint. Grams, or mL for resin.', now: NOW, shopPoint: SHOP_POINT, cases };
  fs.writeFileSync(path.join(__dirname, '../test/fixtures/running-short-vectors.json'), JSON.stringify(out, null, 1) + '\n');
}
