'use strict';
// A store order's payment: recorded, asked about or left alone, never the job's own bill (Dev Hub, Dec 24).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'order-new', 'part-from-print-file']) require(`../lib/${f}.js`);
const W = require('../lib/webstore-order.js');
const J = require('../lib/store-order-job.js');
const P = require('../lib/order-payment.js');
const M = require('../lib/order-money.js');
const { products, cases } = require('./fixtures/store-payment-vectors.json');

for (const c of cases) test(c.why, () => {
  const ctx = { settings: c.settings, clients: [], orders: [] };
  assert.equal(W.paidState(c.payload), c.want.state);
  assert.equal(W.decide(c.payload).reason, c.want.reason);
  const lines = c.payload.lines.map((l) => ({ onShelf: 0, fromShelf: 0, toPrint: l.qty, ...l }));
  const ask = J.askingPrice({ lines }, c.payload, { products, inventory: [], consumables: [], settings: c.settings }, () => 0);
  assert.equal(ask.price, c.want.price);
  const job = { id: 'J', status: 'quote', price: ask.price || 0, paidAmount: 0, paymentStatus: 'unpaid', currency: 'SAR', ...(ask.price === null ? { priceToSet: true } : {}) };
  const pay = W.storePayment(c.payload, job, ctx);
  assert.deepEqual(pay, c.want.payment);
  if (pay.action === 'record') assert.equal(P.recordPayment(job, { amount: pay.amount, method: 'other', paidAt: '2026-12-24' }, { ...ctx, today: '2026-12-24' }).refused, undefined);
  assert.equal(job.paidAmount, c.want.paid);
  if (c.want.owed !== null) assert.equal(+(M.orderGrossRaw(job, ctx) - job.paidAmount).toFixed(2), c.want.owed);
  if (pay.action === 'record') assert.equal(job.paymentStatus, 'paid');
});
