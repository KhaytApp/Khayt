'use strict';
// What a paid plan row HOLDS (#3233 review, Dec 10): `taken`, not its figure, for a row collected short.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const PP = require('../lib/payment-plan.js');
const P = require('../lib/order-payment.js');
const V = require('./fixtures/plan-row-taken-vectors.json');
const clone = (o) => JSON.parse(JSON.stringify(o));

test('the shared vectors are what the rules say (regenerate with scripts/write-plan-row-taken-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-plan-row-taken-vectors.js'), '--check'], { stdio: 'pipe', env: Object.assign({}, process.env, { TZ: 'UTC' }) });
});

test('the three review cases: price up after a short row, the sheet re-save, and price 1200', () => {
  const by = (n) => V.cases.find((c) => c.name === n).said;
  const up = by('p1_short_then_price_up');
  assert.deepEqual([up[0].paid, up[2].ok, up[2].paid, up[2].paidAmount], [400, true, 50, 450], 'r2 takes the 50 owed (was refused plan_recorded)');
  assert.equal(by('p1_sheet_resave_400')[1].ok, true, 'saving the 400 recorded again is allowed (was refused plan_recorded)');
  assert.equal(by('p1_sheet_below_taken')[1].reason, 'plan_recorded', 'below what the row took is still refused');
  const big = by('p1_price_1200')[2];
  assert.equal(big.rows.reduce((s, r) => s + r.taken, 0), big.paidAmount, 'the rows hold the 600 received, not 1000');
});

test('a book from before `taken` reads exactly as before', () => {
  const s = V.cases.find((c) => c.name === 'legacy_rows_read_as_before').said;
  assert.equal(s[0].reason, 'plan_recorded', 'the floor is still the row\'s 500');
  assert.equal(PP.rowTaken({ amount: 500, paid: true, recorded: true }), 500);
  assert.equal(PP.rowTaken({ amount: '373.34', paid: true }), 373.34);
  assert.equal(PP.rowTaken({ amount: 500, taken: 400 }), 400);
  for (const bad of [null, undefined, 'x', -1, NaN]) assert.equal(PP.rowTaken({ amount: 500, taken: bad }), 500, String(bad));
});

test('a paid row\'s taken is locked like the rest of it, and copied through as stored', () => {
  // r1 collected short (400 of 500) on a job that still owes the 600 r2 asks only 500 of.
  const N = { id: 'N', status: 'completed', price: 1000, paidAmount: 400, instalmentBase: 0, paymentStatus: 'partial',
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-05', note: '', paid: true, paidAt: '2026-12-05', recorded: true, method: 'cash', taken: 400 },
      { id: 'r2', amount: 500, dueDate: '2026-12-08', note: '', paid: false, paidAt: null }] };
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [N], today: '2026-12-10' };
  const stored = clone(N.instalments);
  const same = PP.applyPlan(N, clone(N.instalments), ctx);
  assert.equal(same.ok, true, same.reason);
  assert.deepEqual(N.instalments, stored, 'the short row comes back byte for byte, taken included');
  const edited = clone(N.instalments); edited[0].taken = 500;
  assert.equal(PP.applyPlan(N, edited, ctx).reason, 'paid_row_locked', 'a draft cannot raise what a row took');
  const dropped = clone(N.instalments); delete dropped[0].taken;
  assert.equal(PP.applyPlan(N, dropped, ctx).reason, 'paid_row_locked', 'or drop it');
});

test('the floor in recordPayment reads taken (a covered row still holds nothing up)', () => {
  const o = { id: 'N', status: 'completed', price: 1000, paidAmount: 650, instalmentBase: 100, paymentStatus: 'partial',
    instalments: [{ id: 'a', amount: 500, paid: true, recorded: true, taken: 300 }, { id: 'b', amount: 500, paid: true, recorded: true, covered: true, taken: 500 }] };
  const ctx = { settings: { currency: 'SAR' }, today: '2026-12-10' };
  assert.equal(P.recordPayment(clone(o), { amount: 399, method: 'cash', paidAt: '2026-12-10' }, ctx).refused, 'plan_recorded', 'below base 100 + a\'s 300');
  assert.notEqual(P.recordPayment(clone(o), { amount: 400, method: 'cash', paidAt: '2026-12-10' }, ctx).refused, 'plan_recorded', 'exactly base + taken');
});
