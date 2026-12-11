#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for a PRICE CUT THAT ARRIVED FROM ANOTHER DEVICE and left paid above the bill (#120;
 * lib/order-payment.js settleAboveBill / answerAboveBill). For the Mac's and the iPhone's ports, which
 * today refuse "keep". Each case is a story of steps on a small book: `settle` (run after a merge),
 * `answer` (keep | refund), `edit` (a later price edit on this device), `twin` (a second device settles
 * the same incoming record independently: its job must come out IDENTICAL, so any merge keeps one
 * receipt; with `answer` it then answers the same, the same day). After each step job A is read: paid, kept receipts (key, amount), refunded, owed back, the
 * question (aboveBillAsk), the journal's A/R, Customer Credit and cash for the whole book, and the
 * cash flow, which always equals the journal's cash.
 *
 *   node scripts/write-synced-above-bill-vectors.js          write test/fixtures/synced-above-bill-vectors.json
 *   node scripts/write-synced-above-bill-vectors.js --check  exit 1 if the file is not what the rules say
 */
process.env.TZ = 'UTC';
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const Tax = global.KhaytTax;
const M = global.KhaytOrderMoney;
const Pay = require('../lib/order-payment.js');
const ED = require('../lib/order-edit.js');
const J = require('../lib/journal-rows.js');
const { cashFlow } = require('../lib/cash-flow.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'synced-above-bill-vectors.json');
const SAR = { currency: 'SAR', shopName: 'S' };
const SAR_ON_TOP = { currency: 'SAR', shopName: 'S', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const KWD = { currency: 'KWD', shopName: 'S' };
const JPY_ON_TOP = { currency: 'JPY', shopName: 'S', tax: { name: 'Tax', mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent: 10 }] } };
const NOW = Date.parse('2026-12-09T10:00:00.000Z');
const clone = (v) => JSON.parse(JSON.stringify(v));
const r3 = (n) => Math.round((+n || 0) * 1000) / 1000;

// The record as it ARRIVES: the other device cut the price; paid is what was paid before.
const job = (over) => Object.assign({ id: 'A', status: 'completed', date: '2026-10-01', price: 1000, paidAmount: 1150, paidGross: true,
  paidAt: '2026-10-05', paymentMethod: 'cash', paymentLog: [{ at: '2026-10-05', amount: (over && over.paidAmount) || 1150, method: 'cash' }] }, over || {});

// The conflict's key kept by an earlier merge and `refunded` of it refunded since; the record arrives paid 1150
// again (a repeated question).
const refundedAgain = (refunded) => Object.assign(job(), { overpaid: {
  receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }],
  refunds: [{ at: '2026-12-02', amount: refunded == null ? 150 : refunded, method: 'cash' }] } });

// A repeated question a payment plan holds: one recorded row of 1150 on a bill of 1000.
const heldByPlan = () => Object.assign(refundedAgain(), { instalmentBase: 0, instalments: [{ id: 'r1', amount: 1150, dueDate: '2026-10-05', paid: true, recorded: true }] });

function journalOf(o, book, settings) {
  const profile = Tax.profileForOrder ? Tax.profileForOrder(o, settings) : Tax.profileFromSettings(settings);
  return J.journalRowsFor(o, { orders: book, settings, clients: [], currency: M.orderCurrency(o, { settings, clients: [] }),
    net: (p) => { const t = Tax.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
}
const acct = (rows, a) => r3(rows.filter((r) => r[4] === a).reduce((s, r) => s + (+r[5] || 0) - (+r[6] || 0), 0));

function read(book, settings) {
  const a = book.find((o) => o.id === 'A');
  const rows = book.flatMap((o) => journalOf(o, book, settings));
  const flow = cashFlow({ orders: book, expenses: [], endMonth: '2026-12', months: 3, settings },
    { revenueOf: (x) => M.orderNetRevenueBase(x, { settings, clients: [] }), countsForBusiness: () => true });
  const op = a.overpaid || {};
  return {
    paid: r3(a.paidAmount),
    kept: (op.receipts || []).map((x) => ({ key: x.key, amount: r3(x.amount) })),
    refunded: r3((op.refunds || []).reduce((s, x) => s + (+x.amount || 0), 0)),
    owedBack: r3(Pay.owedBackOf(a, book, { settings, clients: [] })),
    ask: a.aboveBillAsk ? Object.assign({ key: a.aboveBillAsk.key, amount: r3(a.aboveBillAsk.amount), at: a.aboveBillAsk.at },
      a.aboveBillAsk.planHeld ? { planHeld: true } : {}, a.aboveBillAsk.repeated ? { repeated: true } : {}) : null,
    loweringRows: (a.paymentLog || []).filter((e) => e.amount < 0).map((e) => ({ at: e.at, amount: r3(e.amount), why: e.why || null, key: e.key || null })),
    ar: acct(rows, 'Accounts Receivable'),
    customerCredit: acct(rows, 'Customer Credit'),
    journalCash: acct(rows, 'Cash / Bank'),
    cashFlowTotal: r3(flow.totals.collected - flow.totals.paidOut + (flow.totals.undated || 0) - (flow.totals.undatedOut || 0)),
  };
}

function run(c) {
  const settings = c.settings || SAR;
  const book = clone(c.book);
  const original = clone(c.book);
  const ctx = () => ({ settings, clients: [], orders: book, now: NOW, today: '2026-12-09' });
  const after = [];
  for (const st of c.steps) {
    const a = book.find((o) => o.id === 'A');
    let said = null;
    if (st.step === 'settle') said = { kept: r3(Pay.settleAboveBill(a, ctx())) };
    else if (st.step === 'answer') said = Pay.answerAboveBill(a, st.answer, ctx());
    else if (st.step === 'edit') said = { ok: ED.applyJobEdit(a, st.change, { now: NOW, id: 'e', settings, clients: [] }).ok };
    // The record arrives again from another device with these fields (a later merge), then is settled.
    else if (st.step === 'arrive') { Object.assign(a, clone(st.change)); said = { kept: r3(Pay.settleAboveBill(a, ctx())) }; }
    else if (st.step === 'twin') {
      // Another device, from the same incoming record, settles on its own.
      const other = clone(original);
      const b = other.find((o) => o.id === 'A');
      Pay.settleAboveBill(b, { settings, clients: [], orders: other, now: NOW, today: '2026-12-09' });
      // With `answer`, it answers the question too, on the same day (#3213 follow-up b: one key a day).
      if (st.answer) Pay.answerAboveBill(b, st.answer, { settings, clients: [], orders: other, now: NOW, today: '2026-12-09' });
      said = { identical: JSON.stringify(b) === JSON.stringify(a) };
    } else throw new Error('step ' + st.step);
    after.push(Object.assign({ step: st.step, said }, read(book, settings)));
  }
  return after;
}

const CASES = [
  { name: 'cut_synced_below_paid', about: 'paid 1150, the price cut to 1000 on another device: 150 kept owed back on the merge day, the question asked; no cash moves',
    book: [job()], steps: [{ step: 'settle' }], expect: { paid: 1000, owedBack: 150, ar: 0, journalCash: 1150, askAmount: 150 } },
  { name: 'settle_twice_is_a_no_op', about: 'settled, then the same merge read again: nothing more kept, nothing lowered',
    book: [job()], steps: [{ step: 'settle' }, { step: 'settle' }], expect: { paid: 1000, owedBack: 150, receipts: 1, lowerings: 1 } },
  { name: 'two_devices_settle_the_same_merge', about: 'two devices settle the same incoming record on their own: the job comes out identical (key synced:<price>:<paid before>), so whichever wins a merge, one receipt, owed back once',
    book: [job()], steps: [{ step: 'settle' }, { step: 'twin' }], expect: { identical: true, receipts: 1, owedBack: 150 } },
  { name: 'tax_on_top', about: 'VAT 15% on top: bill 1150, paid 1300: 150 kept',
    settings: SAR_ON_TOP, book: [job({ paidAmount: 1300 })], steps: [{ step: 'settle' }], expect: { paid: 1150, owedBack: 150, ar: 0, journalCash: 1300 } },
  { name: 'carry_in', about: 'a 400 carry from voided job V + 700 cash on 1000: the carry is tendered first, 100 of the cash kept on A',
    book: [job({ id: 'V', price: 400, paidAmount: 400, voidedAt: '2026-10-06T09:00:00.000Z', paidAtVoid: 400, paidAtVoidAt: '2026-10-05' }),
      job({ paidAmount: 700, carriedFrom: { jobId: 'V', amount: 400, at: '2026-10-06', id: 'c1' } })],
    steps: [{ step: 'settle' }], expect: { paid: 600, owedBack: 100 } },
  { name: 'kwd', about: 'KWD (3 places): 120.5 paid on 100.125: 20.375 kept to the fils',
    settings: KWD, book: [job({ price: 100.125, paidAmount: 120.5 })], steps: [{ step: 'settle' }], expect: { paid: 100.125, owedBack: 20.375 } },
  { name: 'jpy_whole_yen', about: 'JPY on top (bill 11005.5), 12000 paid: the lowering is whole yen (995), paid 11005',
    settings: JPY_ON_TOP, book: [job({ price: 10005, paidAmount: 12000 })], steps: [{ step: 'settle' }], expect: { paid: 11005, owedBack: 995 } },
  { name: 'existing_kept', about: 'already 50 kept (manual), then a synced cut: both receipts stand, 200 owed back',
    book: [Object.assign(job(), { overpaid: { receipts: [{ key: 'manual:m1', at: '2026-10-05', amount: 50, method: 'cash' }], refunds: [] } })],
    steps: [{ step: 'settle' }], expect: { paid: 1000, owedBack: 200 } },
  { name: 'never_on_a_quote', untouched: true, about: 'a quote is not settled', book: [job({ status: 'quote' })], steps: [{ step: 'settle' }], expect: { paid: 1150, receipts: 0, askAmount: null } },
  { name: 'never_on_a_cancelled_job', untouched: true, about: 'a cancelled job is not settled', book: [job({ status: 'cancelled' })], steps: [{ step: 'settle' }], expect: { paid: 1150, receipts: 0 } },
  { name: 'never_on_a_voided_job', untouched: true, about: 'a voided job is owed back by its own rule, not settled',
    book: [job({ voidedAt: '2026-11-01T09:00:00.000Z', paidAtVoid: 1150, paidAtVoidAt: '2026-10-05' })], steps: [{ step: 'settle' }], expect: { paid: 1150, receipts: 0 } },
  { name: 'within_the_bill', about: 'paid within the bill: nothing kept, no question', book: [job({ paidAmount: 900 })], steps: [{ step: 'settle' }], expect: { paid: 900, receipts: 0, askAmount: null } },
  { name: 'answer_keep', about: 'the shop answers Keep as owed back: the question clears, 150 stays owed back',
    book: [job()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }], expect: { owedBack: 150, askAmount: null, journalCash: 1150 } },
  { name: 'answer_refund', about: 'the shop answers Refund now: 150 refunded on the day, nothing owed back, cash 1000',
    book: [job()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }], expect: { owedBack: 0, refunded: 150, askAmount: null, journalCash: 1000, ar: 0 } },
  // #3213 review 1: a payment plan's floor holds. 3 × 500 with two rows recorded (floor 1000), cut to 800:
  // paid is NOT lowered, nothing is kept, the job is marked planHeld (the question says correct the plan).
  { name: 'plan_floor_holds', heldAbove: true, about: 'a plan of 3 × 500 with two rows recorded (floor 1000), the price cut to 800 elsewhere: paid stays 1000, nothing kept, the job marked planHeld',
    book: [job({ price: 800, paidAmount: 1000, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 500, dueDate: '2026-10-01', paid: true, recorded: true }, { id: 'r2', amount: 500, dueDate: '2026-11-01', paid: true, recorded: true },
      { id: 'r3', amount: 500, dueDate: '2026-12-01' }] })],
    steps: [{ step: 'settle' }], expect: { paid: 1000, receipts: 0, askAmount: 200 } },
  { name: 'plan_floor_refund_refused', heldAbove: true, about: 'the same, answered Refund: refused (plan_recorded), nothing changes',
    book: [job({ price: 800, paidAmount: 1000, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 500, dueDate: '2026-10-01', paid: true, recorded: true }, { id: 'r2', amount: 500, dueDate: '2026-11-01', paid: true, recorded: true },
      { id: 'r3', amount: 500, dueDate: '2026-12-01' }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }], expect: { paid: 1000, receipts: 0, refunded: 0 } },
  // #3213 review 2: only on the shop's own settings.
  { name: 'no_settings_no_settle', untouched: true, about: 'settings empty (a book whose settings are not loaded): nothing settled, no question (a tax-on-top job would read as paid above its bill)',
    settings: {}, book: [job()], steps: [{ step: 'settle' }], expect: { paid: 1150, receipts: 0, askAmount: null } },
  { name: 'counters_only_no_settle', untouched: true, about: 'settings with the numbering counters alone: nothing settled',
    settings: { invNumNext: 4, invNumYear: 2026 }, book: [job()], steps: [{ step: 'settle' }], expect: { paid: 1150, receipts: 0, askAmount: null } },
  // #3213 review: a key already kept, the job still above its bill: asked anyway.
  { name: 'repeated_key_still_asks', heldAbove: true, about: 'the conflict\'s key already kept (an earlier merge), yet paid is above the bill again: nothing kept twice, the question still asked',
    book: [Object.assign(job(), { overpaid: { receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }], refunds: [] } })],
    steps: [{ step: 'settle' }], expect: { paid: 1150, receipts: 1, askAmount: 150 } },
  // #3213 follow-up b: a repeated question keeps what is above the bill again, under `<key>:again:<day>`,
  // before it is answered (paid to the bill); what is still owed back from before is left as it is.
  { name: 'repeated_refunded_keep', heldAbove: true, about: 'the conflict\'s key kept and since refunded (nothing owed back), paid above the bill again: Keep keeps the 150 again under the fresh key, lowering paid to 1000; 150 owed back',
    book: [refundedAgain()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, receipts: 2, refunded: 150, owedBack: 150, askAmount: null } },
  { name: 'repeated_refunded_refund', heldAbove: true, about: 'the same, answered Refund: the 150 kept again and refunded on the day; paid 1000, nothing owed back',
    book: [refundedAgain()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }],
    expect: { paid: 1000, receipts: 2, refunded: 300, owedBack: 0, askAmount: null } },
  { name: 'repeated_partly_owed', heldAbove: true, about: 'the earlier 150 kept, 100 of it refunded (50 still owed back), paid above the bill again: the 150 above the bill is kept again (paid 1000); Keep leaves 200 owed back, the earlier 50 and the new 150',
    book: [refundedAgain(100)], steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, receipts: 2, refunded: 100, owedBack: 200, askAmount: null } },
  { name: 'repeated_still_owed_refund', heldAbove: true, about: 'the earlier 150 still owed back, paid above the bill again: Refund keeps the 150 above the bill again and refunds that 150; the earlier 150 stays owed back',
    book: [Object.assign(job(), { overpaid: { receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }], refunds: [] } })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }], expect: { paid: 1000, receipts: 2, refunded: 150, owedBack: 150, askAmount: null } },
  { name: 'repeated_twin_same_day', heldAbove: true, about: 'two devices answer the same repeated question Keep on the same day: the same key, so the two jobs come out identical and a merge keeps one receipt',
    book: [refundedAgain()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }, { step: 'twin', answer: 'keep' }],
    expect: { paid: 1000, receipts: 2, identical: true } },
  // #3246 review: a second repeat the same day finds the day's key kept; the next free key (:2) is used.
  { name: 'repeated_twice_same_day', heldAbove: true, about: 'a repeated question answered Refund (…:again:2026-12-09 kept and refunded); the same day the record arrives paid 1150 again: the second answer keeps under …:again:2026-12-09:2 and refunds it; paid 1000, nothing left above the bill',
    book: [refundedAgain()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }, { step: 'arrive', change: { paidAmount: 1150 } }, { step: 'answer', answer: 'refund' }],
    expect: { paid: 1000, receipts: 3, refunded: 450, owedBack: 0, askAmount: null } },
  { name: 'repeated_twice_same_day_twin', heldAbove: true, about: 'the second same-day repeat answered Keep on two devices from the same record: both pick …:2, identical',
    book: [Object.assign(refundedAgain(), { overpaid: { receipts: [
      { key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' },
      { key: 'synced:1000.00:1150.00:again:2026-12-09', at: '2026-12-09', amount: 150, method: 'cash' }],
    refunds: [{ at: '2026-12-02', amount: 150, method: 'cash' }, { at: '2026-12-09', amount: 150, method: 'cash' }] } })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }, { step: 'twin', answer: 'keep' }],
    expect: { paid: 1000, receipts: 3, owedBack: 150, identical: true } },
  { name: 'repeated_low_plan_floor', heldAbove: true, about: 'a job with a plan whose floor (500) is below the bill: the repeated question is not the plan\'s; Keep keeps the 150 again',
    book: [Object.assign(refundedAgain(), { instalmentBase: 0, instalments: [
      { id: 'r1', amount: 500, dueDate: '2026-10-05', paid: true, recorded: true }, { id: 'r2', amount: 500, dueDate: '2026-11-05' }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }], expect: { paid: 1000, receipts: 2, owedBack: 150, askAmount: null } },
  // #3246 review LOW 1: a plan's mark that no longer blocks never holds a later question.
  { name: 'plan_mark_dropped_once_corrected', heldAbove: true, about: 'held by a plan of 1150 (Refund refused plan_recorded); the plan\'s row and paid are corrected to 1000 on another device and the record arrives: the stale mark is dropped; the same conflict then arrives at 1150 again: asked again (repeated) and Refund keeps and refunds the 150',
    book: [heldByPlan()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' },
      { step: 'arrive', change: { paidAmount: 1000, instalments: [{ id: 'r1', amount: 1000, dueDate: '2026-10-05', paid: true, recorded: true }] } },
      { step: 'arrive', change: { paidAmount: 1150 } }, { step: 'answer', answer: 'refund' }],
    expect: { paid: 1000, receipts: 2, refunded: 300, owedBack: 0, askAmount: null } },
  { name: 'plan_mark_rechecked_on_answer', heldAbove: true, about: 'the same, but the corrected row arrives together with paid 1150 again (the mark is still there): answering looks at the floor again (1000, no longer blocking), so Keep keeps the 150 as owed back',
    book: [heldByPlan()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' },
      { step: 'arrive', change: { paidAmount: 1150, instalments: [{ id: 'r1', amount: 1000, dueDate: '2026-10-05', paid: true, recorded: true }] } },
      { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, receipts: 2, owedBack: 150, askAmount: null } },
  // A job voided since the question was asked: the money is the void's to settle (paid after void), so
  // answering clears the question and keeps nothing (#3246 review).
  { name: 'voided_since_asked', untouched: true, about: 'a repeated question asked, then the record arrives voided (another device voided the invoice): Keep clears the question, nothing kept, paid stays 1150 for the void\'s own card',
    book: [refundedAgain()], steps: [{ step: 'settle' }, { step: 'arrive', change: { voidedAt: '2026-12-09T09:00:00.000Z' } }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1150, receipts: 1, askAmount: null } },
  { name: 'repeated_plan_floor_holds', heldAbove: true, about: 'a repeated question on a job whose plan has recorded 1150: nothing can be kept again, so the question becomes the plan\'s (planHeld) and Refund is refused plan_recorded',
    book: [Object.assign(refundedAgain(), { instalmentBase: 0, instalments: [
      { id: 'r1', amount: 1150, dueDate: '2026-10-05', paid: true, recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }, { step: 'answer', answer: 'keep' }], expect: { paid: 1150, receipts: 1, askAmount: 150 } },
  { name: 'raise_after_settle', about: 'settled, then the price raised here to 1100: paid stays 1000 (a raise never lowers paid, r7); 100 now owed by the customer and 150 owed back to them, both stated (netting them is the shop\'s answer)',
    book: [job()], steps: [{ step: 'settle' }, { step: 'edit', change: { price: 1100 } }], expect: { paid: 1000, owedBack: 150, ar: 100 } },
];

function build() {
  const vectors = CASES.map((c) => {
    const after = run(c);
    const end = after[after.length - 1];
    for (const [k, want] of Object.entries(c.expect)) {
      const got = k === 'receipts' ? end.kept.length : k === 'lowerings' ? end.loweringRows.length : k === 'askAmount' ? (end.ask ? end.ask.amount : null)
        : k === 'identical' ? !!(end.said && end.said.identical) : end[k];
      if (got !== want) throw new Error(`${c.name}: ${k} is ${JSON.stringify(got)}, the rule says ${JSON.stringify(want)}`);
    }
    // A job the rule leaves alone (a quote, a cancelled or voided job) keeps whatever the books said before:
    // stated as untouched, not checked against the settle's invariant.
    // HELD ABOVE (#3213 review): the rule acts but deliberately leaves the job paid above its bill (a
    // plan's floor holds it; a key already kept). The cash flow caps paid at the bill, so the two differ
    // until the shop answers; the job is asked instead, which these cases check.
    if (!c.untouched && !c.heldAbove) for (const s of after) if (Math.abs(s.journalCash - s.cashFlowTotal) > 0.0005) throw new Error(`${c.name}: cash flow ${s.cashFlowTotal} ≠ journal cash ${s.journalCash}`);
    // Once a held case's question is answered (no question, nothing refused), the job is at its bill again
    // and the cash flow agrees with the journal (#3213 follow-up b: never above the bill with no question).
    if (c.heldAbove) for (const s of after) {
      if (s.ask || (s.said && s.said.refused)) continue;
      if (Math.abs(s.journalCash - s.cashFlowTotal) > 0.0005) throw new Error(`${c.name}: held above its bill with no question`);
    }
    return { name: c.name, about: c.about, ...(c.untouched ? { untouched: true } : {}), ...(c.heldAbove ? { heldAbove: true } : {}), settings: c.settings || SAR, book: c.book, steps: c.steps, after };
  });
  return {
    about: 'A PRICE CUT FROM ANOTHER DEVICE left paid above the bill (#120). Written by scripts/write-synced-above-bill-vectors.js from lib/order-payment.js '
      + '(settleAboveBill, answerAboveBill), lib/order-edit.js, lib/journal-rows.js and lib/cash-flow.js; do not edit by hand. Steps: settle (after a merge), '
      + 'answer (keep | refund; a repeated question first keeps what is above the bill under <key>:again:<day>), edit (a price edit here), arrive (the record arrives again with `change`, then is settled), twin (another device settles the same incoming record, and with `answer` answers it the same day: `said.identical`). All at 2026-12-09T10:00Z. '
      + '`after` is job A after each step: paid, kept receipts {key, amount} (the settle\'s key is synced:<price>:<paid before> at the job\'s places), refunded, '
      + 'owedBack, the question (aboveBillAsk), the lowering log rows {at, amount, why, key}, and for the whole book the journal\'s A/R, Customer Credit and '
      + 'Cash / Bank, and the cash flow total (the journal\'s cash, except in an `untouched` case: a job the rule never settles keeps what its books said; and a `heldAbove` case: the rule leaves the job paid above its bill on purpose, a payment plan\'s floor or a key already kept, and asks instead).',
    vectors,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('synced-above-bill-vectors.json is stale: run node scripts/write-synced-above-bill-vectors.js'); process.exit(1); }
  console.log('synced-above-bill vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
