'use strict';
// #3192 review (iPhone): lib/payment-plan.js rounded every plan at two places. A KWD 100.125 job came
// out 33.38 × 3 = 100.14 (the last payment clamped, the row still stamped, a re-save of the same total
// refused); a JPY plan offered 333.33; 0.02 owed in three made a row of 0.00. Now: the job currency's
// own places, the last row takes the remainder, never a row of nothing.
const { test } = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
require('../lib/order-payment.js');
const PP = require('../lib/payment-plan.js');

const sum = (s) => Math.round(s.reduce((a, r) => a + r.amount, 0) * 1000) / 1000;
const ctx = (currency, extra) => Object.assign({ settings: { currency }, today: '2026-12-09', orders: [], clients: [] }, extra || {});

test('a schedule is at the job currency\'s places and sums exactly', () => {
  const kwd = PP.monthlyPlan({ owed: 100.125, today: '2026-12-09', digits: 3 });
  assert.deepEqual(kwd.map((r) => r.amount), [33.375, 33.375, 33.375]);
  const jpy = PP.monthlyPlan({ owed: 1000, today: '2026-12-09', digits: 0 });
  assert.deepEqual(jpy.map((r) => r.amount), [333, 333, 334]);
  const sar = PP.monthlyPlan({ owed: 1000, today: '2026-12-09' });
  assert.deepEqual(sar.map((r) => r.amount), [333.33, 333.33, 333.34], 'two places as before');
  for (const [owed, d] of [[100.125, 3], [10.005, 3], [1000, 0], [7, 0], [200, 2], [0.1, 2]]) {
    assert.equal(sum(PP.monthlyPlan({ owed, today: '2026-12-09', digits: d })), owed, `${owed} at ${d}`);
  }
});

test('never a row of nothing: fewer rows than smallest units, and a share that would starve the last row is rounded down', () => {
  assert.deepEqual(PP.monthlyPlan({ owed: 0.02, today: '2026-12-09' }).map((r) => r.amount), [0.01, 0.01]);
  assert.deepEqual(PP.monthlyPlan({ owed: 2, today: '2026-12-09', digits: 0 }).map((r) => r.amount), [1, 1]);
  // 8 yen in 5: rounded half up the share is 2, 2 × 4 = 8, nothing left; rounded down, 1,1,1,1,4.
  const s = PP.buildSchedule({ total: 8, installments: 5, firstDueDate: '2026-12-09', intervalDays: 30, digits: 0 });
  assert.deepEqual(s.map((r) => r.amount), [1, 1, 1, 1, 4]);
  for (let units = 1; units <= 40; units++) {
    for (let n = 1; n <= 6; n++) {
      const rows = PP.buildSchedule({ total: units / 100, installments: n, firstDueDate: '2026-12-09', intervalDays: 30 });
      assert.ok(rows.every((r) => r.amount >= 0.01 - 1e-9), `${units} cents in ${n}: ${rows.map((r) => r.amount)}`);
      assert.equal(Math.round(sum(rows) * 100), units);
    }
  }
});

test('a dinar plan of three 33.375 rows is taken, recorded to the fils, and the same total re-saved', () => {
  const o = { id: 'J', status: 'delivered', price: 100.125, paidAmount: 0, currency: 'KWD' };
  const c = ctx('KWD');
  assert.equal(PP.owedNow(o, c), 100.125, 'owed to the fils, not cashDue\'s two places');
  const rows = [0, 1, 2].map((i) => ({ id: 'R' + i, amount: 33.375, dueDate: '2027-01-0' + (i + 1), note: '', paid: false, paidAt: null }));
  assert.deepEqual(PP.applyPlan(o, rows, c), { ok: true, changed: true });
  for (const r of o.instalments.slice()) assert.equal(PP.recordRowPayment(o, r.id, { method: 'cash', paidAt: '2026-12-09' }, c).ok, true);
  assert.equal(o.paidAmount, 100.125);
  assert.deepEqual(PP.applyPlan(o, JSON.parse(JSON.stringify(o.instalments)), c), { ok: true, changed: false }, 'the same plan re-saved changes nothing');
  const odd = { id: 'K', status: 'delivered', price: 100.124, paidAmount: 0, currency: 'KWD' };
  assert.equal(PP.applyPlan(odd, [{ id: 'A', amount: 50, dueDate: '', note: '', paid: false, paidAt: null }, { id: 'B', amount: 50.124, dueDate: '', note: '', paid: false, paidAt: null }], c).ok, true,
    'not refused over_owed by 0.004');
});

test('the places follow the job\'s currency: its own, else its customer\'s', () => {
  assert.equal(PP.digitsFor({ currency: 'KWD' }, ctx('SAR')), 3);
  assert.equal(PP.digitsFor({ currency: 'JPY' }, ctx('SAR')), 0);
  assert.equal(PP.digitsFor({ clientId: 'c1' }, ctx('SAR', { clients: [{ id: 'c1', currency: 'KWD' }] })), 3);
  assert.equal(PP.digitsFor({}, ctx('SAR')), 2);
});

test('both desktop callers pass the job\'s places', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('renderer/payment-plan-dialog.js'), /PP\(\)\.monthlyPlan\(\{ owed, digits: PP\(\)\.digitsFor\(order, ctxOf\(\)\) \}\)/);
  assert.match(read('renderer/order-flows.js'), /KhaytPaymentPlan\.monthlyPlan\(\{ owed: total, digits: places \}\)/);
});

test('the places vectors are what the rule says (regenerate with scripts/write-payment-plan-places-vectors.js)', () => {
  require('child_process').execFileSync(process.execPath, [require('path').join(__dirname, '..', 'scripts', 'write-payment-plan-places-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('#3227 review: roundAt is toMinor\'s rule, and the existing S1 file is main\'s less one case', () => {
  const PP = require('../lib/payment-plan.js');
  const Cur = require('../lib/currencies.js');
  for (let i = 0; i < 20000; i++) {
    const n = Math.round((Math.random() * 2000 - 1000) * 100000) / 100000;
    for (const [code, d] of [['SAR', 2], ['KWD', 3], ['JPY', 0]]) {
      assert.equal(PP.roundAt(n, d), Cur.toMinor(n, code) / Math.pow(10, d), n + ' ' + code);
    }
  }
  const s1 = require('../test/fixtures/payment-plan-vectors.json');
  assert.equal(s1.monthly.some((m) => m.owed === 0.02), false, 'the 0.02 case lives in the places file now');
});
