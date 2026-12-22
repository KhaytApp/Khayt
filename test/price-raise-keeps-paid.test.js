'use strict';
// Money fuzz r7 (Dec 9): a price RAISE never lowers paid. A job paid 1150 whose price was cut to 1000 (on
// another device) and is now raised to 1100 kept only 1100: 50 that came in vanished, logged as cash out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');
const ED = require('../lib/order-edit.js');

const settings = { currency: 'SAR' };
const job = () => ({ id: 'J', status: 'completed', date: '2026-11-01', price: 1000, paidAmount: 1150, paidGross: true, paidAt: '2026-11-02', paymentMethod: 'cash', paymentStatus: 'paid',
  paymentLog: [{ at: '2026-11-02', amount: 1150, method: 'cash' }] });

test('a raise that leaves the bill below what was paid keeps paid, and logs no cash out', () => {
  const o = job();
  const r = ED.applyJobEdit(o, { price: 1100 }, { now: Date.parse('2026-12-09T09:00:00Z'), id: 'e1', settings, clients: [] });
  assert.equal(r.ok, true);
  assert.equal(o.price, 1100);
  assert.equal(o.paidAmount, 1150, 'every unit that came in stays');
  assert.equal(o.paymentLog.length, 1, 'no lowering logged');
  assert.equal(P.paymentLogFor(o).reduce((s, e) => s + e.amount, 0), 1150);
});

test('a raise through the terms (shipping added) keeps paid too: the repriceTerms path', () => {
  const o = job();
  const r = ED.applyJobEdit(o, { shippingCost: 100 }, { now: Date.parse('2026-12-09T09:00:00Z'), id: 'e3', settings, clients: [] });
  assert.equal(r.ok, true);
  assert.equal(o.price, 1100, 'repriced by the terms, not by a price key');
  assert.equal(o.paidAmount, 1150);
  assert.equal(o.paymentLog.length, 1);
});

test('a lowering is still capped at the bill and logged on the day of the edit (the rule before)', () => {
  const o = Object.assign(job(), { price: 1200, paidAmount: 1150 });
  ED.applyEdit(o, { price: 1000 }, { now: new Date(2026, 11, 9, 12).getTime(), id: 'e2', settings, clients: [] });
  assert.equal(o.paidAmount, 1000);
  assert.deepEqual(o.paymentLog.slice(-1).map((e) => [e.amount, e.why]), [[-150, 'price_cut']]);
});

test('both price paths hold the rule (source)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'order-edit.js'), 'utf8');
  assert.match(src, /if \(paid > billed && !raised\) \{/);
  assert.match(src, /if \(\(order\.paidAmount \|\| 0\) > billed && !\(\+order\.price > priceBefore\)\) \{/);
});
