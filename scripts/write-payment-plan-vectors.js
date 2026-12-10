#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for a payment plan on the S1 rule (lib/payment-plan.js), for the native Swift port
 * (KhaytCore PaymentPlanRules) that the iPhone and the Mac use instead of a JavaScript crossing
 * (Turki, Dec 4: no JavaScript on the Mac; Dev Hub on #3192).
 *
 * Each vector is one job, a draft of its rows as the dialog holds them, and what every rule says:
 * allocate, applyPlan (and the job after), trimToOwed, coverRow and recordRowPayment for each row,
 * and monthlyPlan. `owedNow` is worked out here with lib/order-payment.js cashDue and handed to the
 * port as an input: the Swift asks the engine for the cash a job can take, as Record payment does.
 *
 * recordRowPayment is split where the port splits it. `prep` is the plan's own part (frozen, missing,
 * already paid, covered, no base, what is left of the row, the cap). `stage: 'payment'` marks a
 * refusal that came from recordPayment itself, which the port reaches through the existing payment
 * path and which its own vectors cover.
 *
 *   node scripts/write-payment-plan-vectors.js          write test/fixtures/payment-plan-vectors.json
 *   node scripts/write-payment-plan-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
global.KhaytBusinessScope = require('../lib/business-scope.js');
global.KhaytOrderMoney = require('../lib/order-money.js');
global.KhaytOrderPayment = require('../lib/order-payment.js');
const PP = require('../lib/payment-plan.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'payment-plan-vectors.json');
const TODAY = '2026-12-09';
const SETTINGS = { currency: 'SAR' };
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const ctx = () => ({ settings: SETTINGS, today: TODAY });

const row = (id, amount, due, extra) => Object.assign({ id, amount, dueDate: due, note: '', paid: false, paidAt: null }, extra || {});
const paid = (id, amount, due, extra) => row(id, amount, due, Object.assign({ paid: true, paidAt: '2026-11-18', recorded: true, method: 'cash' }, extra || {}));
const job = (over) => Object.assign({ id: 'J1', status: 'delivered', price: 1500, paidAmount: 0 }, over || {});

/** Hand-written stories: each names the rule it pins. */
const STORIES = [
  { name: 'a new plan over what is owed: base set from what is paid, paidAmount untouched',
    order: job({ paidAmount: 380 }), rows: [row('A', 373.34, '2027-01-09'), row('B', 373.33, '2027-02-08'), row('C', 373.33, '2027-03-10')] },
  { name: 'the plan asks for more than is owed: over_owed, by how much',
    order: job({ paidAmount: 380 }), rows: [row('A', 600, '2027-01-09'), row('B', 526.66, '2027-02-08')] },
  { name: 'under what is owed is allowed',
    order: job({ paidAmount: 380 }), rows: [row('A', 100, '2027-01-09')] },
  { name: 'a paid row changed is paid_row_locked',
    order: job({ paidAmount: 753.34, instalmentBase: 380, instalments: [paid('A', 373.34, '2026-12-18'), row('B', 373.33, '2027-01-18'), row('C', 373.33, '2027-02-18')] }),
    rows: [paid('A', 400, '2026-12-18'), row('B', 373.33, '2027-01-18'), row('C', 373.33, '2027-02-18')] },
  { name: 'a paid row removed is paid_row_locked',
    order: job({ paidAmount: 753.34, instalmentBase: 380, instalments: [paid('A', 373.34, '2026-12-18'), row('B', 373.33, '2027-01-18')] }),
    rows: [row('B', 373.33, '2027-01-18')] },
  { name: 'a new row that arrives paid is paid_needs_payment',
    order: job({ paidAmount: 380 }), rows: [paid('N', 100, '2027-01-09')] },
  { name: 'a row of nothing is bad_amount',
    order: job({ paidAmount: 380 }), rows: [row('A', 0, '2027-01-09')] },
  { name: 'a row whose amount is not a number is bad_amount',
    order: job({ paidAmount: 380 }), rows: [row('A', 'abc', '2027-01-09')] },
  { name: 'a voided job: its plan cannot change',
    order: job({ paidAmount: 380, voidedAt: '2026-12-01T10:00:00.000Z' }), rows: [row('A', 100, '2027-01-09')] },
  { name: 'a cancelled job: its plan cannot change',
    order: job({ paidAmount: 0, status: 'cancelled' }), rows: [row('A', 100, '2027-01-09')] },
  { name: 'an empty draft takes the plan and its base off',
    order: job({ paidAmount: 380, instalmentBase: 380, instalments: [row('A', 1120, '2027-01-09')] }), rows: [] },
  { name: 'an untouched plan reports changed: false, its rows byte for byte (a string amount, no dueDate)',
    order: job({ paidAmount: 410, instalmentBase: 380, instalments: [{ id: 'OLD', amount: '30', paid: true, paidAt: '2026-11-01' }, row('B', 500, '2027-01-18')] }),
    rows: [{ id: 'OLD', amount: '30', paid: true, paidAt: '2026-11-01' }, row('B', 500, '2027-01-18')] },
  { name: 'money recorded outside the plan covers the oldest whole rows, and part of the next',
    order: job({ paidAmount: 380 + 373.34 + 100, instalmentBase: 380, instalments: [row('A', 373.34, '2026-12-18'), row('B', 373.33, '2027-01-18'), row('C', 373.33, '2027-02-18')] }),
    rows: [row('A', 373.34, '2026-12-18'), row('B', 373.33, '2027-01-18'), row('C', 373.33, '2027-02-18')] },
  { name: 'a covered row whose money was corrected away reopens, newest first',
    order: job({ paidAmount: 380, instalmentBase: 380, instalments: [paid('A', 373.34, '2026-12-18', { covered: true }), paid('B', 373.33, '2027-01-18', { covered: true }), row('C', 373.33, '2027-02-18')] }),
    rows: [paid('A', 373.34, '2026-12-18', { covered: true }), paid('B', 373.33, '2027-01-18', { covered: true }), row('C', 373.33, '2027-02-18')] },
  { name: 'a plan from before the base was kept: nothing covered, no row can be recorded (no_base)',
    order: job({ paidAmount: 500, instalments: [row('A', 500, '2026-12-18'), row('B', 500, '2027-01-18')] }),
    rows: [row('A', 500, '2026-12-18'), row('B', 500, '2027-01-18')] },
  { name: 'a legacy row (ticked paid, no payment recorded) is locked and counts as paid',
    order: job({ paidAmount: 680, instalmentBase: 380, instalments: [row('L', 300, '2026-11-01', { paid: true, paidAt: '2026-11-01' }), row('B', 820, '2027-01-18')] }),
    rows: [row('L', 300, '2026-11-01', { paid: true, paidAt: '2026-11-01' }), row('B', 820, '2027-01-18')] },
  { name: 'a quote takes no payment (quote)',
    order: job({ status: 'quote', paidAmount: 0, instalmentBase: 0, instalments: [row('A', 100, '2027-01-09')] }),
    rows: [row('A', 100, '2027-01-09')] },
  { name: 'a last row bigger than what is left is capped at what the job can take',
    order: job({ price: 1000, paidAmount: 900, instalmentBase: 0, instalments: [row('A', 900, '2026-11-01', { paid: true, paidAt: '2026-11-01', recorded: true }), row('B', 300, '2027-01-18')] }),
    rows: [row('A', 900, '2026-11-01', { paid: true, paidAt: '2026-11-01', recorded: true }), row('B', 300, '2027-01-18')] },
  { name: 'rows due the same day keep their order; an empty due date sorts last',
    order: job({ paidAmount: 200, instalmentBase: 0, instalments: [row('A', 100, ''), row('B', 100, '2027-01-18'), row('C', 100, '2027-01-18')] }),
    rows: [row('A', 100, ''), row('B', 100, '2027-01-18'), row('C', 100, '2027-01-18')] },
  { name: 'a job that is not the business takes no payment (nothing_owed, lib/business-scope.js)',
    order: job({ paidAmount: 0, nonBusiness: true, instalmentBase: 0, instalments: [row('A', 100, '2027-01-09')] }),
    rows: [row('A', 100, '2027-01-09')] },
  { name: 'a job split across machines takes no payment on its parent (nothing_owed)',
    order: job({ paidAmount: 0, status: 'split', splitInto: ['J1-a', 'J1-b'], instalmentBase: 0, instalments: [row('A', 100, '2027-01-09')] }),
    rows: [row('A', 100, '2027-01-09')] },
  { name: 'a stored row of nothing cannot be recorded (bad_amount)',
    order: job({ paidAmount: 0, instalmentBase: 0, instalments: [row('Z', 0, '2027-01-09'), row('A', 100, '2027-02-09')] }),
    rows: [row('Z', 0, '2027-01-09'), row('A', 100, '2027-02-09')] },
  { name: 'a row on a job that can take nothing more is over_billed',
    order: job({ price: 1000, paidAmount: 1000, instalmentBase: 1000, instalments: [row('B', 100, '2027-01-18')] }),
    rows: [row('B', 100, '2027-01-18')] },
  { name: 'a total corrected below what the plan records: recordPayment refuses the next row (plan_recorded)',
    order: job({ price: 2000, paidAmount: 100, instalmentBase: 380, instalments: [paid('A', 373.34, '2026-12-18'), row('B', 500, '2027-01-18')] }),
    rows: [paid('A', 373.34, '2026-12-18'), row('B', 500, '2027-01-18')] },
  { name: 'a dinar job (3 places): 33.375 × 3 is exactly 100.125, saved and every row recordable',
    order: job({ price: 100.125, currency: 'KWD' }), rows: [row('k1', 33.375, '2026-12-10'), row('k2', 33.375, '2027-01-10'), row('k3', 33.375, '2027-02-10')] },
  { name: 'a yen job (no places): 333 + 333 + 334 is exactly 1000; a fractional row is not a yen',
    order: job({ price: 1000, currency: 'JPY' }), rows: [row('y1', 333, '2026-12-10'), row('y2', 333, '2027-01-10'), row('y3', 334, '2027-02-10')] },
  { name: 'a full ISO time on a due date counts by its day',
    order: job({ paidAmount: 380, instalmentBase: 380, instalments: [row('A', 560, '2027-01-18T10:00:00.000Z'), row('B', 560, '2027-02-18')] }),
    rows: [row('A', 560, '2027-01-18T10:00:00.000Z'), row('B', 560, '2027-02-18')] },
];

/** A small, seeded generator, so the random stories are the same on every run. */
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

function randomStories(count) {
  const r = rng(20261209);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const out = [];
  for (let n = 0; n < count; n += 1) {
    const price = pick([100, 350, 1000, 1500, 2120.5, 99.99]);
    const deposit = pick([0, 0, 50, 380, price * 0.3]);
    const k = Math.floor(r() * 5);
    const stored = [];
    let paidRows = 0;
    for (let i = 0; i < k; i += 1) {
      const amt = PP.round2(pick([price / 3, 100, 33.33, 250, price / 2, 0.01]));
      const due = pick(['2026-11-01', '2026-12-18', '2027-01-18', '2027-01-18', '2027-03-01', '']);
      const kind = pick(['open', 'open', 'open', 'recorded', 'legacy', 'covered']);
      const extra = kind === 'open' ? {} : { paid: true, paidAt: '2026-11-18', recorded: kind !== 'legacy', method: kind === 'legacy' ? undefined : 'cash', covered: kind === 'covered' ? true : undefined };
      if (kind !== 'open') paidRows += amt;
      stored.push(JSON.parse(JSON.stringify(row(`R${i}`, pick([amt, amt, String(amt)]), due, extra))));
    }
    const hasBase = k > 0 && r() < 0.8;
    const outside = pick([0, 0, 50, 100, 373.34, -40]);
    const paidAmount = PP.round2(Math.max(0, deposit + paidRows + outside));
    const order = job({ id: `JR${n}`, price, paidAmount,
      status: pick(['delivered', 'delivered', 'delivered', 'printing', 'quote', 'cancelled']),
      voidedAt: r() < 0.05 ? '2026-12-01T00:00:00.000Z' : undefined });
    if (k > 0) order.instalments = stored;
    if (hasBase) order.instalmentBase = PP.round2(deposit);
    // The draft: the stored rows, then one edit.
    let rows = clone(stored);
    const edit = pick(['none', 'none', 'amount', 'remove', 'add', 'addPaid', 'zero', 'trimNeeded']);
    if (edit === 'amount' && rows.length) rows[Math.floor(r() * rows.length)].amount = PP.round2(r() * 500);
    if (edit === 'remove' && rows.length) rows.splice(Math.floor(r() * rows.length), 1);
    if (edit === 'add') rows.push(row(`N${n}`, PP.round2(r() * 400 + 1), '2027-04-01'));
    if (edit === 'addPaid') rows.push(paid(`N${n}`, 10, '2027-04-01'));
    if (edit === 'zero') rows.push(row(`N${n}`, 0, '2027-04-01'));
    if (edit === 'trimNeeded') rows.push(row(`N${n}`, price * 2, '2027-04-01'));
    out.push({ name: `random ${n} (${edit})`, order: JSON.parse(JSON.stringify(order)), rows });
  }
  return out;
}

function vector(story) {
  const order = clone(story.order);
  const rows = clone(story.rows);
  const owedNow = PP.owedNow(order, ctx());
  const allocate = PP.allocate(Object.assign({}, order, { instalments: rows }));

  const applied = clone(order);
  const a = PP.applyPlan(applied, clone(rows), ctx());
  const apply = { ok: a.ok, reason: a.reason || null, over: typeof a.over === 'number' ? a.over : null, changed: a.ok ? a.changed : null,
                  instalments: applied.instalments === undefined ? null : applied.instalments,
                  instalmentBase: applied.instalmentBase === undefined ? null : applied.instalmentBase };

  const trim = PP.trimToOwed(clone(order), clone(rows), ctx());

  // cover and record, row by row: on the SAVED plan, as the dialog saves
  // first, and on the job as STORED, which is how the rule's own refusals
  // (no_base, bad_amount, over_billed, a payment the rule itself refuses) are
  // reached at all (#3192 review).
  const saved = clone(order);
  const savedOk = PP.applyPlan(saved, clone(rows), ctx()).ok;
  const perRow = savedOk ? rowsOf(saved) : [];
  const perRowStored = rowsOf(clone(order));
  return {
    name: story.name, today: TODAY, order: story.order, rows: story.rows, owedNow,
    allocate, apply, trim,
    saved: savedOk ? { instalments: saved.instalments === undefined ? null : saved.instalments,
                       instalmentBase: saved.instalmentBase === undefined ? null : saved.instalmentBase,
                       owedNow: PP.owedNow(saved, ctx()) } : null,
    perRow, perRowStored,
  };
}

const PREP = ['voided', 'cancelled', 'quote', 'nothing_owed', 'missing', 'already_paid', 'bad_amount', 'no_base', 'use_recorded', 'over_billed'];

/** coverRow and recordRowPayment for every row of `job`, each on its own copy. */
function rowsOf(job) {
  const out = [];
  for (const r0 of (job.instalments || [])) {
    if (!r0 || r0.id == null) continue;
    const c = clone(job);
    const cr = PP.coverRow(c, r0.id, ctx());
    const cover = { ok: cr.ok, reason: cr.reason || null, row: cr.ok ? c.instalments.find((x) => x && x.id === r0.id) : null };
    const p = clone(job);
    const before = p.paidAmount;
    const rr = PP.recordRowPayment(p, r0.id, { method: 'mada', paidAt: TODAY }, Object.assign(ctx(), { orders: [], clients: [] }));
    const record = rr.ok
      ? { ok: true, stage: 'prep', pay: rr.paid, paidAmountAfter: p.paidAmount, orderPaidAt: p.paidAt || null,
          row: p.instalments.find((x) => x && x.id === r0.id) }
      : { ok: false, stage: PREP.includes(rr.reason) ? 'prep' : 'payment', reason: rr.reason || null, paidAmountAfter: before };
    out.push({ id: r0.id, cover, record });
  }
  return out;
}

const MONTHLY = [
  { owed: 1120, today: '2026-12-09' }, { owed: 1120, today: '2026-01-31' }, { owed: 100, today: '2026-12-31' },
  { owed: 0.02, today: '2026-03-15' }, { owed: 0, today: '2026-03-15' }, { owed: 1000.01, today: '2028-01-30' },
  { owed: 99.99, today: '2026-08-31', installments: 4, intervalDays: 14 },
  // At the job currency's places (#3192 review): a dinar has three, a yen none; the last row takes the
  // remainder, and never more rows than smallest units.
  { owed: 100.125, today: '2026-12-09', digits: 3 }, { owed: 1000, today: '2026-12-09', digits: 0 },
  { owed: 2, today: '2026-12-09', installments: 3, digits: 0 }, { owed: 0.002, today: '2026-12-09', digits: 3 },
].map((m) => Object.assign({}, m, { schedule: PP.monthlyPlan(m).map((s) => ({ dueDate: s.dueDate, amount: s.amount })) }));

function build() {
  const vectors = STORIES.concat(randomStories(240)).map(vector);
  // Every story is told: refuse a file whose hand-written stories say nothing.
  const reasons = new Set(vectors.map((v) => v.apply.reason).filter(Boolean));
  for (const want of ['over_owed', 'paid_row_locked', 'paid_needs_payment', 'bad_amount', 'voided', 'cancelled']) {
    if (!reasons.has(want)) throw new Error(`no vector reaches applyPlan ${want}`);
  }
  const recordReasons = new Set(vectors.flatMap((v) => v.perRow.concat(v.perRowStored).map((p) => p.record.reason)).filter(Boolean));
  for (const want of ['already_paid', 'use_recorded', 'quote', 'nothing_owed', 'no_base', 'bad_amount', 'over_billed', 'plan_recorded']) {
    if (!recordReasons.has(want)) throw new Error(`no vector reaches recordRowPayment ${want}`);
  }
  return { about: 'lib/payment-plan.js S1 rule; regenerate with scripts/write-payment-plan-vectors.js', today: TODAY,
           settings: SETTINGS, vectors, monthly: MONTHLY };
}

const text = JSON.stringify(build(), null, 1) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/payment-plan-vectors.json is not what lib/payment-plan.js says; regenerate it'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(process.cwd(), OUT)}`);
}
