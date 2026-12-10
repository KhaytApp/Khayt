'use strict';
// #3236 review LOW: a row's `taken` stamp is a finite, non-negative number (or a plain decimal string), capped
// at the row's figure. lib/payment-plan.js rowTaken and the plan_recorded floor in lib/order-payment.js read it
// by the same rule; this holds the floor's copy to rowTaken over the shared vectors' odd stamps.
const { test } = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const PP = require('../lib/payment-plan.js');
const P = require('../lib/order-payment.js');
const V = require('./fixtures/plan-row-taken-vectors.json');
const clone = (o) => JSON.parse(JSON.stringify(o));

test('rowTaken over the odd stamps: only real numbers count, capped at the figure', () => {
  for (const { row, out } of V.rowTaken) assert.equal(Math.round(PP.rowTaken(row) * 1000) / 1000, out, JSON.stringify(row));
  // Values JSON cannot carry: NaN and Infinity are no stamp.
  assert.equal(PP.rowTaken({ amount: 500, taken: NaN }), 500);
  assert.equal(PP.rowTaken({ amount: 500, taken: Infinity }), 500);
});

test('the plan_recorded floor reads each row by the same rule as rowTaken', () => {
  const ctx = { settings: { currency: 'SAR' }, today: '2026-12-10' };
  let checked = 0;
  for (const { row } of V.rowTaken) {
    const held = PP.rowTaken(row);
    if (!(held >= 0.02)) continue;   // a floor of nothing refuses nothing
    const order = { id: 'N', status: 'completed', price: 1000, paidAmount: 1000, instalmentBase: 0, paymentStatus: 'partial',
      instalments: [Object.assign({ id: 'r1', paid: true, recorded: true }, clone(row))] };
    const below = P.recordPayment(clone(order), { amount: Math.round((held - 0.01) * 100) / 100, method: 'cash', paidAt: '2026-12-10' }, ctx);
    assert.equal(below.refused, 'plan_recorded', 'below ' + JSON.stringify(row));
    const at = P.recordPayment(clone(order), { amount: Math.round(held * 100) / 100, method: 'cash', paidAt: '2026-12-10' }, ctx);
    assert.notEqual(at.refused, 'plan_recorded', 'at ' + JSON.stringify(row));
    checked += 1;
  }
  assert.ok(checked >= 15, `${checked} stamps checked against the floor`);
});
