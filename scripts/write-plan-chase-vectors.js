#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: a payment plan reads what the job still owes from the WHOLE book (money fuzz p1/p2,
 * Dec 9). For the Mac's and the iPhone's ports of lib/payment-plan.js.
 *
 *   p1 — collecting a row (recordRowPayment) with the book and the customers: a carry from a voided
 *        invoice counts, so a row is never collected in cash for money the carry already paid.
 *   p2 — the reminder (dueRows with ctx) chases nothing on a voided or cancelled job, nothing once the
 *        job owes nothing (a gift card, a credit note, a carry), and only the rows that cover what is
 *        left otherwise. overBilledPlans with ctx counts carries and tax on top.
 *
 * Each case: a small book, the plan's job `N`, one op, and what it answered.
 *   node scripts/write-plan-chase-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const M = global.KhaytOrderMoney;
const P = require('../lib/order-payment.js');
const PP = require('../lib/payment-plan.js');
const Rev = require('../lib/invoice-reversal.js');
const GC = require('../lib/gift-card.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'plan-chase-vectors.json');
const TODAY = '2026-12-09';
const SAR = { currency: 'SAR', shopName: 'S' };
const SAR_ON_TOP = { currency: 'SAR', shopName: 'S', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const r3 = (n) => Math.round((+n || 0) * 1000) / 1000;
const clone = (v) => JSON.parse(JSON.stringify(v));
const rows2 = () => [{ id: 'r1', amount: 500, dueDate: '2026-12-05' }, { id: 'r2', amount: 500, dueDate: '2026-12-08' }];

// Each `make` builds the book the way the app does (plan saved, then the other settlement), so the
// stored book in the vector is what a port replays from.
function planned(id, over) {
  const o = Object.assign({ id, status: 'completed', date: '2026-12-01', price: 1000 }, over || {});
  const r = PP.applyPlan(o, rows2(), { settings: SAR, today: '2026-12-01' });
  if (!r.ok) throw new Error('plan refused: ' + r.reason);
  return o;
}
function voidedSource(id, price) {
  return { id, status: 'completed', date: '2026-11-01', price, paidAmount: price, paidGross: true, paidAt: '2026-11-02' };
}
function carry(book, from, to, amount, settings) {
  Rev.voidInvoice(from, { reason: 'x', now: '2026-12-02T09:00:00.000Z', today: '2026-12-02' });
  const r = P.carryAfterVoid(from, to, { id: 'c1', amount, at: '2026-12-02' }, { settings, clients: [], orders: book });
  if (r && r.refused) throw new Error('carry refused: ' + r.refused);
}

const CASES = [
  { name: 'p1_collect_rows_after_a_carry', about: 'plan 2 × 500 on 1000, then 600 carried in from a voided invoice: the first row takes only the 400 still owed, the second is refused over_billed; the customer is never asked to pay twice',
    make() { const V = voidedSource('V', 600); const N = planned('N'); const book = [V, N]; carry(book, V, N, 600, SAR); return book; },
    ops: [{ op: 'collect', row: 'r1' }, { op: 'collect', row: 'r2' }] },
  { name: 'p2_voided_job_not_chased', about: 'the planned job itself voided: no row is chased and Settings does not warn',
    make() { const N = planned('N'); Rev.voidInvoice(N, { reason: 'x', now: '2026-12-02T09:00:00.000Z', today: '2026-12-02' }); return [N]; },
    ops: [{ op: 'due' }, { op: 'overBilled' }] },
  { name: 'p2_cancelled_job_not_chased', about: 'a cancelled job: no row chased',
    make() { const N = planned('N'); N.status = 'cancelled'; return [N]; }, ops: [{ op: 'due' }] },
  { name: 'p2_gift_card_paid_it_all', about: 'a gift card paid the whole 1000: owes nothing, nothing chased, Settings warns the plan asks 1000 too much',
    make() { const N = planned('N'); const card = GC.newCard({ code: 'GIFTB', initialBalance: 1000 }, { existing: [], id: 'g', now: '2026-12-01T09:00:00Z' }).card;
      Object.assign(N, GC.redeem(card, N, { today: '2026-12-02', settings: SAR, orders: [N], clients: [] }).order); return [N]; },
    ops: [{ op: 'due' }, { op: 'overBilled' }] },
  { name: 'p2_credit_note_in_full', about: 'a credit note for the whole 1000: nothing chased',
    make() { const N = planned('N'); const r = Rev.creditNote(N, { amount: 1000, reason: 'x', now: '2026-12-02T09:00:00.000Z', id: 'CN-1', settings: SAR, orders: [N], clients: [] });
      if (!r.ok) throw new Error('credit refused: ' + r.reason); return [N]; },
    ops: [{ op: 'due' }] },
  { name: 'p2_carry_leaves_300', about: '700 carried in: owes 300, so only the oldest row (500, which covers it) is chased; Settings warns the plan asks 700 too much',
    make() { const V = voidedSource('V', 700); const N = planned('N'); const book = [V, N]; carry(book, V, N, 700, SAR); return book; },
    ops: [{ op: 'due' }, { op: 'overBilled' }] },
  { name: 'p2_nothing_settled_both_due', about: 'nothing settled another way: both due rows are chased, no warning',
    make() { return [planned('N')]; }, ops: [{ op: 'due' }, { op: 'overBilled' }] },
  { name: 'p2_tax_on_top_is_owed', about: 'VAT 15% on top (bill 1150) and 2 × 500 planned: the plan asks less than is owed, so no warning and both rows chased (without the settings the tax was not owed at all)',
    settings: SAR_ON_TOP, make() { return [planned('N')]; }, ops: [{ op: 'due' }, { op: 'overBilled' }] },
];

function run(c) {
  const settings = c.settings || SAR;
  const book = c.make();
  const stored = clone(book);
  const ctx = { settings, clients: [], orders: book, today: TODAY };
  const N = book.find((o) => o.id === 'N');
  const said = c.ops.map((st) => {
    if (st.op === 'collect') {
      const r = PP.recordRowPayment(N, st.row, { method: 'cash', paidAt: TODAY }, ctx);
      return { op: 'collect', row: st.row, ok: r.ok, reason: r.reason || null, paid: r.ok ? r3(r.paid) : 0, paidAmount: r3(N.paidAmount), owes: r3(PP.owedNow(N, ctx)) };
    }
    if (st.op === 'due') return { op: 'due', owes: r3(PP.owedNow(N, ctx)), due: PP.dueRows(N, TODAY, ctx).map((r) => r.id) };
    if (st.op === 'overBilled') return { op: 'overBilled', over: PP.overBilledPlans(book, { settings, clients: [] }).map((x) => ({ id: x.id, owed: r3(x.owed), over: r3(x.over) })) };
    throw new Error('op ' + st.op);
  });
  // The invariant the cases exist for: a chase never asks for more rows than cover what is owed, and
  // collecting never takes the job above what it owed.
  for (const s of said) {
    if (s.op === 'due' && s.owes <= 0.005 && s.due.length) throw new Error(c.name + ': chased a job that owes nothing');
    if (s.op === 'collect' && s.owes < -0.005) throw new Error(c.name + ': collected above what was owed');
  }
  return { name: c.name, about: c.about, settings, today: TODAY, book: stored, ops: c.ops, said };
}

const vectors = {
  _about: 'scripts/write-plan-chase-vectors.js: a payment plan reads what the job owes from the whole book (money fuzz p1/p2). ctx for every op is { settings, clients: [], orders: book, today }. '
    + '`collect` = recordRowPayment(N, row, { method: "cash", paidAt: today }, ctx); `due` = dueRows(N, today, ctx) ids; `overBilled` = overBilledPlans(book, { settings, clients: [] }). Ops run in order on the same book.',
  cases: CASES.map(run),
};
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/plan-chase-vectors.json is not what the rules say: run node scripts/write-plan-chase-vectors.js'); process.exit(1); }
  console.log('plan-chase vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/plan-chase-vectors.json');
}
