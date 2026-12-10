#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: PAYMENT PLANS AT THE JOB CURRENCY'S PLACES (#3192 review, #3227). A plan is in the
 * job's currency: a dinar has three places, a yen none, and every "is it covered / owed / nothing" is
 * judged at half the job's smallest unit. Rounding is lib/currencies.js toMinor's (no nudge).
 *
 * KEPT APART from test/fixtures/payment-plan-vectors.json (#3227 review): that file is what the Swift
 * PaymentPlanRules replays today, at two places. The iPhone ports these into KhaytCore and turns the
 * replay on in its own PR.
 *
 * Each case is one op on a job (ctx = { settings: { currency: 'SAR' }, today, orders: [], clients: [] }):
 *   monthly   monthlyPlan({ owed, today, installments, intervalDays, digits }) → [amount]
 *   round     roundAt(n, digits), beside currencies.toMinor(n, code) / 10^digits (they must agree)
 *   apply     applyPlan(job, rows, ctx) → { ok, reason, over, instalments }
 *   trim      trimToOwed(job, rows, ctx) → amounts
 *   allocate  allocate(job, ctx) → [{ id, state, part }]
 *   due       dueRows(job, today, ctx) → ids
 *   record    recordRowPayment(job, row, { method: 'cash', paidAt: today }, ctx) → { ok, reason, paid }
 *   owed      owedNow(job, ctx): the job's cash rounded at its places FIRST, then what is paid off it
 *   node scripts/write-payment-plan-places-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const PP = require('../lib/payment-plan.js');
const Cur = require('../lib/currencies.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'payment-plan-places-vectors.json');
const TODAY = '2026-12-09';
const ctx = () => ({ settings: { currency: 'SAR' }, today: TODAY, orders: [], clients: [] });
const clone = (v) => JSON.parse(JSON.stringify(v));
const row = (id, amount, due) => ({ id, amount, dueDate: due || '2026-12-01', note: '', paid: false, paidAt: null });
const job = (over) => Object.assign({ id: 'J1', status: 'delivered', price: 100, paidAmount: 0 }, over || {});

const CASES = [
  // Monthly splits at the job's places.
  { name: 'monthly_kwd_three_places', op: 'monthly', input: { owed: 100.125, today: TODAY, digits: 3 } },
  { name: 'monthly_jpy_no_places', op: 'monthly', input: { owed: 1000, today: TODAY, digits: 0 } },
  { name: 'monthly_never_more_rows_than_units', op: 'monthly', input: { owed: 2, today: TODAY, installments: 3, digits: 0 } },
  { name: 'monthly_two_fils', op: 'monthly', input: { owed: 0.002, today: TODAY, digits: 3 } },
  { name: 'monthly_two_halalas_no_zero_row', op: 'monthly', input: { owed: 0.02, today: '2026-03-15' } },
  // One rounding (#3227 review 4).
  { name: 'round_like_toMinor_1_005_sar', op: 'round', input: { n: 1.005, digits: 2, code: 'SAR' } },
  { name: 'round_like_toMinor_0_29_sar', op: 'round', input: { n: 0.29, digits: 2, code: 'SAR' } },
  { name: 'round_like_toMinor_negative_half', op: 'round', input: { n: -2.5, digits: 0, code: 'JPY' } },
  { name: 'round_like_toMinor_kwd', op: 'round', input: { n: 33.3755, digits: 3, code: 'KWD' } },
  // Plans that save.
  { name: 'kwd_plan_saves_exactly', op: 'apply', job: job({ price: 100.125, currency: 'KWD' }),
    rows: [row('k1', 33.375), row('k2', 33.375, '2027-01-01'), row('k3', 33.375, '2027-02-01')] },
  { name: 'jpy_plan_saves_exactly', op: 'apply', job: job({ price: 1000, currency: 'JPY' }),
    rows: [row('y1', 333), row('y2', 333, '2027-01-01'), row('y3', 334, '2027-02-01')] },
  // #3227 review 2: a pre-PR dinar plan at 2 places is over what is owed, and Trim mends it.
  { name: 'kwd_two_place_plan_is_over_owed', op: 'apply', job: job({ price: 100.125, currency: 'KWD' }),
    rows: [row('k1', 33.38), row('k2', 33.38, '2027-01-01'), row('k3', 33.37, '2027-02-01')] },
  { name: 'kwd_two_place_plan_trims_to_owed', op: 'trim', job: job({ price: 100.125, currency: 'KWD' }),
    rows: [row('k1', 33.38), row('k2', 33.38, '2027-01-01'), row('k3', 33.37, '2027-02-01')] },
  // #3227 review 2: 33.330 paid outside the plan does not cover a 33.333 row (3 fils short).
  { name: 'kwd_outside_payment_three_fils_short_is_not_cover', op: 'allocate',
    job: job({ price: 99.999, currency: 'KWD', paidAmount: 33.33, instalmentBase: 0,
      instalments: [row('k1', 33.333), row('k2', 33.333, '2027-01-01'), row('k3', 33.333, '2027-02-01')] }) },
  { name: 'kwd_outside_payment_three_fils_short_row_still_due', op: 'due',
    job: job({ price: 99.999, currency: 'KWD', paidAmount: 33.33, instalmentBase: 0,
      instalments: [row('k1', 33.333), row('k2', 33.333, '2027-01-01'), row('k3', 33.333, '2027-02-01')] }) },
  // #3227 review 2: four fils owed is not covered with no money in, and can be collected.
  { name: 'kwd_four_fils_not_covered_without_money', op: 'allocate',
    job: job({ price: 0.004, currency: 'KWD', instalmentBase: 0, instalments: [row('k1', 0.004)] }) },
  { name: 'kwd_four_fils_collected', op: 'record',
    job: job({ price: 0.004, currency: 'KWD', instalmentBase: 0, instalments: [row('k1', 0.004)] }), rowId: 'k1' },
  { name: 'kwd_four_fil_rows_chased_and_collected', op: 'record',
    job: job({ price: 0.012, currency: 'KWD', instalmentBase: 0, instalments: [row('k1', 0.004), row('k2', 0.004, '2027-01-01'), row('k3', 0.004, '2027-02-01')] }), rowId: 'k1' },
  { name: 'kwd_four_fil_rows_due', op: 'due',
    job: job({ price: 0.012, currency: 'KWD', instalmentBase: 0, instalments: [row('k1', 0.004), row('k2', 0.004, '2026-12-05'), row('k3', 0.004, '2027-02-01')] }) },
  // #3227 re-check: the cash is rounded at the job's places BEFORE what is paid comes off, as main
  // always did. A half-halala bill (771.425 → 771.43) less a 307.44 deposit owes 463.99, and the plan
  // stored on main (232 + 231.99) saves again unchanged.
  { name: 'sar_half_halala_owed_rounds_cash_first', op: 'owed',
    job: job({ price: 771.425, paidAmount: 307.44, instalmentBase: 307.44,
      instalments: [row('s1', 232, '2027-01-01'), row('s2', 231.99, '2027-02-01')] }) },
  { name: 'sar_half_halala_stored_plan_saves_again', op: 'apply',
    job: job({ price: 771.425, paidAmount: 307.44, instalmentBase: 307.44,
      instalments: [row('s1', 232, '2027-01-01'), row('s2', 231.99, '2027-02-01')] }),
    rows: [row('s1', 232, '2027-01-01'), row('s2', 231.99, '2027-02-01')] },
  // #3227 review 3: a row that rounds to nothing is refused when saved, not saved as 0.
  { name: 'jpy_row_of_0_4_is_bad_amount', op: 'apply', job: job({ price: 1000, currency: 'JPY' }),
    rows: [row('y1', 0.4), row('y2', 999.6, '2027-01-01')] },
];

function run(c) {
  const out = { name: c.name, op: c.op };
  if (c.op === 'monthly') {
    out.input = c.input;
    out.amounts = PP.monthlyPlan(c.input).map((s) => s.amount);
    return out;
  }
  if (c.op === 'round') {
    out.input = c.input;
    out.roundAt = PP.roundAt(c.input.n, c.input.digits);
    out.toMinor = Cur.toMinor(c.input.n, c.input.code) / Math.pow(10, c.input.digits);
    if (out.roundAt !== out.toMinor) throw new Error(c.name + ': roundAt and toMinor disagree');
    return out;
  }
  const j = clone(c.job);
  out.job = c.job;
  if (c.rows) out.rows = c.rows;
  if (c.op === 'apply') {
    const r = PP.applyPlan(j, clone(c.rows), ctx());
    out.result = { ok: r.ok, reason: r.reason || null, over: r.over == null ? null : r.over, instalments: r.ok ? (j.instalments || []).map((x) => x.amount) : null };
  } else if (c.op === 'owed') {
    out.result = PP.owedNow(j, ctx());
  } else if (c.op === 'trim') {
    out.result = PP.trimToOwed(j, clone(c.rows), ctx()).map((x) => x.amount);
    out.thenApply = (() => { const k = clone(c.job); const r = PP.applyPlan(k, PP.trimToOwed(k, clone(c.rows), ctx()), ctx()); return { ok: r.ok, reason: r.reason || null }; })();
  } else if (c.op === 'allocate') {
    out.result = PP.allocate(j, ctx()).rows.map((x) => ({ id: x.id, state: x.state, part: x.part }));
  } else if (c.op === 'due') {
    out.result = PP.dueRows(j, TODAY, ctx()).map((x) => x.id);
  } else if (c.op === 'record') {
    out.rowId = c.rowId;
    const r = PP.recordRowPayment(j, c.rowId, { method: 'cash', paidAt: TODAY }, ctx());
    out.result = { ok: r.ok, reason: r.reason || null, paid: r.ok ? r.paid : null, paidAmountAfter: j.paidAmount };
  } else throw new Error('op ' + c.op);
  return out;
}

const vectors = {
  _about: 'scripts/write-payment-plan-places-vectors.js: payment plans at the job currency\'s places, half-unit tolerances and toMinor rounding (#3192 review, #3227). ctx for every job op is { settings: { currency: "SAR" }, today, orders: [], clients: [] }; a job\'s own `currency` gives its places. Kept apart from payment-plan-vectors.json until the Swift rule rounds at the job\'s places.',
  today: TODAY,
  cases: CASES.map(run),
};
const text = JSON.stringify(vectors, null, 1) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/payment-plan-places-vectors.json is not what lib/payment-plan.js says; regenerate it'); process.exit(1); }
  console.log('payment-plan places vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/payment-plan-places-vectors.json');
}
