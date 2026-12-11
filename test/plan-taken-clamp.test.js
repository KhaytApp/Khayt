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

test('the dialog asks about the base applyPlan will save: paid rows read by rowTaken, not their figure', () => {
  require('../renderer/payment-plan-dialog.js');
  const D = globalThis.KhaytPaymentPlanDialog;
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [], today: '2026-12-10' };
  // A plan from before the base was kept: r1 (500) was collected short at 400, and 300 came in outside the plan.
  const order = { id: 'N', status: 'completed', price: 1200, paidAmount: 700, paymentStatus: 'partial',
    instalments: [{ id: 'r1', amount: 500, taken: 400, paid: true, recorded: true }, { id: 'r2', amount: 500, paid: false }] };
  const rows = clone(order.instalments);
  const asked = D.noBaseFigure(order, rows, 2);
  assert.equal(asked, 300);   // reading the figure (500) would have asked about 200
  const saved = clone(order);
  ctx.orders = [saved];
  const r = PP.applyPlan(saved, rows, ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(saved.instalmentBase, asked);
  // A legacy row with no stamp reads its figure, as before; odd stamps read as no stamp.
  assert.equal(D.noBaseFigure({ paidAmount: 700 }, [{ id: 'a', amount: 500, paid: true }], 2), 200);
  assert.equal(D.noBaseFigure({ paidAmount: 700 }, [{ id: 'a', amount: 500, taken: ' ', paid: true }], 2), 200);
  assert.equal(D.noBaseFigure({ paidAmount: 700 }, [{ id: 'a', amount: 500, taken: 900, paid: true }], 2), 200);
  // Never below nothing.
  assert.equal(D.noBaseFigure({ paidAmount: 100 }, [{ id: 'a', amount: 500, paid: true }], 2), 0);
});
