'use strict';
/** A job made without the calculator is never sold at the other lines' price, or at 0, without a word (Dev Hub, Dec 24). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const m of ['pricing', 'calculator-cost', 'tax', 'order-money', 'product-pricing', 'order-new']) require(`../lib/${m}.js`);
const J = require('../lib/store-order-job.js');
const F = require('../lib/part-from-print-file.js');
const V = require('./fixtures/store-asking-price-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));

for (const c of V.cases) test(`asking price: ${c.why}`, () => {
  const book = { products: clone(V.products), settings: clone(V.settings), inventory: [], consumables: [] };
  assert.deepEqual(J.askingPrice({ lines: clone(c.lines) }, c.payload, book, (cost) => cost * 1.3), c.want);
});

test('labour a product carries once is in the price', () => {
  const book = { products: [], settings: {}, inventory: [], consumables: [] };
  const line = { name: 'Lamp', qty: 2, productId: 'P9' };
  const rates = { spoolCost: 80, spoolWeight: 1000, wearRate: 1, powerDraw: 0, elecRate: 0, failureRate: 0, laborRate: 60, prepTime: 1, postTime: 0 };
  book.products.push({ id: 'P9', nameEn: 'Lamp', ...rates, parts: [{ id: 'A', name: 'Lamp', qty: 1, printWeight: 50, printTime: 3, ...rates }] });
  const job = J.build({ lines: [line], allFromShelf: true }, book, 'X');
  const whole = job.parts.reduce((s, p) => s + p.baseCost, 0) + (job.labourCost || 0) + (job.packagingCost || 0);
  assert.ok(whole > 60, String(whole));
  assert.equal(J.askingPrice({ lines: [line] }, {}, book, (c) => c).price, +whole.toFixed(2));
});

const store = () => ({ settings: { currency: 'SAR' }, printLog: [], clients: [], machines: [], waitingList: [{ id: 'w1', project: 'Lamp' }, { id: 'w2', project: 'Bowl', estValue: 40 }] });
test('POST /api/orders and a request taken: without a price it waits for one; a 0 sent is a price', () => {
  const R = require('../lib/lan-rest.js');
  const needed = (r) => F.priceNeeded(r.store.printLog[0]);
  const ctx = { nowMs: Date.parse('2026-12-24T09:00:30Z') };
  assert.deepEqual(needed(R.orderCreate(store(), { project: 'Lamp' }, ctx)), { parts: [] });
  assert.equal(needed(R.orderCreate(store(), { project: 'Lamp', price: 0 }, ctx)), null);
  assert.equal(needed(R.orderCreate(store(), { project: 'Lamp', price: 30 }, ctx)), null);
  assert.deepEqual(needed(R.waitingTake(store(), 'w1', ctx)), { parts: [] });
  assert.equal(needed(R.waitingTake(store(), 'w2', ctx)), null);
});

test('a Salla order without a price waits for one; with its total it does not', () => {
  const W = require('../lib/storefront-webhook.js');
  const make = (amounts) => W.record('salla', { event: 'order.created', data: { reference_id: '7', customer: { first_name: 'Nora' }, ...amounts, items: [{ name: 'Vase', quantity: 1 }] } },
    { printLog: [], products: [], settings: {} }, { id: 'salla-7-ab', day: '2026-12-24', at: '2026-12-24T09:00:30.000Z' }).order;
  assert.ok(F.priceNeeded(make({})));
  assert.equal(F.priceNeeded(make({ amounts: { total: { amount: 38, currency: 'SAR' } } })), null);
});

test('a repeat of a job whose price is still to be set says so too', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/recurring-orders.js'), 'utf8');
  assert.match(src, /const CARRIED = \[[\s\S]*?'priceToSet'/);
});

test('a job without a price is not split into invoices', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/order-flows.js'), 'utf8');
  assert.match(src.split('async function splitOrderAcrossMachines')[1].slice(0, 500), /refuseWithoutPrice\(order\)\) return;/);
});

test('Import once without parts and without a price waits for one, as POST /api/orders does; a 0 sent is a price', () => {
  const R = require('../lib/lan-rest.js');
  const ctx = { nowMs: Date.parse('2026-12-24T09:00:30Z') };
  const r = R.orderImport(store(), { id: 'PH-1', project: 'Lamp' }, ctx);
  assert.equal(r.status, 201);
  assert.deepEqual(F.priceNeeded(r.store.printLog[0]), { parts: [] });
  assert.equal(r.body.order.priceToSet, true);
  assert.deepEqual(r.body.order.uncosted, []);
  for (const price of [0, 30]) assert.equal(F.priceNeeded(R.orderImport(store(), { id: 'PH-2', project: 'Lamp', price }, ctx).store.printLog[0]), null);
});
