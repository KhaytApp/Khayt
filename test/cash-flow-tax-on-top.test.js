'use strict';

/**
 * Cash flow counts the tax a tax-added shop collected (lib/cash-flow.js),
 * and nothing changes for inclusive or untaxed shops.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/tax.js');
require('../lib/business-scope.js');
require('../lib/order-money.js');
const { cashFlow } = require('../lib/cash-flow.js');

const EXCL = { currency: 'USD', tax: { name: 'Sales Tax', mode: 'exclusive', rates: [{ id: 'st', label: 'Sales tax', percent: 8.25 }] } };
const VAT15 = { currency: 'SAR', enableVat: true, vatRate: 15 };
const run = (order, settings) => cashFlow({ orders: [order], expenses: [], endMonth: '2026-10', months: 1, settings },
  { revenueOf: (o) => +o.price, countsForBusiness: () => true });

test('a tax-added shop paid $108.25 on a $100 job collected $108.25', () => {
  const order = { id: 'O1', status: 'completed', price: 100, paidAmount: 108.25, paidAt: '2026-10-02' };
  assert.equal(run(order, EXCL).rows[0].collected, 108.25);
  assert.equal(run(order, undefined).rows[0].collected, 100, 'without settings: as before');
});

test('an inclusive shop is unchanged, and overpayment is still capped at what was billed', () => {
  const order = { id: 'O2', status: 'completed', price: 115, paidAmount: 200, paidAt: '2026-10-02' };
  assert.equal(run(order, VAT15).rows[0].collected, 115);
  const over = { id: 'O3', status: 'completed', price: 100, paidAmount: 150, paidAt: '2026-10-02' };
  assert.equal(run(over, EXCL).rows[0].collected, 108.25, 'capped at price + tax, not at the payment');
});

test('the desktop passes settings to cash flow, caps the payment form by cashDue, and re-derives status on a price edit', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const r = (f) => fs.readFileSync(path.join(__dirname, '..', 'renderer', f), 'utf8');
  const a = r('analytics.js');
  const at = a.indexOf('KhaytCashFlow.cashFlow({');
  assert.match(a.slice(at, at + 300), /settings,/);
  const f = r('order-flows.js');
  // The sheet reads the one cap rule (lib/order-payment.js manualCap: owed now, net of credits,
  // gift cards and carries), and Save is off while the box is over it (Figma 223:175).
  assert.match(f, /KhaytOrderPayment\.manualCap\(order, \{ settings, clients, orders: printLog \}\)/);
  // Off while over the cap, between the cap and the kept total (#3097), and when the save would drop
  // money already paid (#3109: lib/order-payment.js paidAboveBill).
  assert.match(f, /if \(save\) save\.disabled = over \|\| between \|\| !!cut \|\| confirmLower \|\| \(payMode === 'this' && !thisValid\(\)\);/);
  // The re-price on a discount / shipping / extras edit is lib/order-edit.js
  // `repriceTerms` now (the Mac's editor runs it too); the desktop hands it
  // the settings, and the rule caps by the billed gross and re-reads status.
  assert.match(f, /EditRules\(\)\.repriceTerms\(order, \{[\s\S]*?\}, \{ settings(, clients)?(, orders: printLog)? \}\);/);
  const e = fs.readFileSync(path.join(__dirname, '..', 'lib', 'order-edit.js'), 'utf8');
  const rt = e.slice(e.indexOf('function repriceTerms'));
  assert.match(rt, /Money\.orderGrossRaw\(order, settingsCtx\)/);
  // Capped at the bill, and logged as a lowering since #3108 phase 2 (lowerPaid).
  assert.match(rt, /if \(\(order\.paidAmount \|\| 0\) > billed && !\(\+order\.price > priceBefore\)\) \{\s*if \(Pay && typeof Pay\.lowerPaid === 'function'\) Pay\.lowerPaid\(order, billed, ctx, 'price_cut'\);\s*else order\.paidAmount = billed;/);
  assert.match(rt, /order\.paymentStatus = Pay\.statusOf\(order, settingsCtx\)/);
  assert.doesNotMatch(f, /draft\.paidAmount = Math\.min\(Math\.max\(0, rawVal\), \+order\.price \|\| 0\)/);
});

test('an order settled before tax-on-top keeps its status when its plan is edited', () => {
  const Plan = require('../lib/payment-plan.js');
  const M = require('../lib/order-money.js');
  const old = { id: 'O9', price: 100, paidAmount: 100, paymentStatus: 'paid', paidAt: '2026-09-01' };   // no paidGross stamp
  const t = Plan.collectionTotals({ price: old.price, paidAmount: old.paidAmount, instalments: [], due: M.orderDueRaw(old, { settings: EXCL }) });
  assert.equal(t.paymentStatus, 'paid', 'grandfathered: still paid at the pre-tax price');
  const fresh = { ...old, paidGross: true };
  const t2 = Plan.collectionTotals({ price: 100, paidAmount: 100, instalments: [], due: M.orderDueRaw(fresh, { settings: EXCL }) });
  assert.equal(t2.paymentStatus, 'partial', 'a new order owes the tax');
});
