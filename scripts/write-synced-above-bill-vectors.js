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
const R = require('../lib/invoice-reversal.js');
const J = require('../lib/journal-rows.js');
const { cashFlow } = require('../lib/cash-flow.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'synced-above-bill-vectors.json');
const SAR = { currency: 'SAR', shopName: 'S' };
const SAR_ON_TOP = { currency: 'SAR', shopName: 'S', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const KWD = { currency: 'KWD', shopName: 'S' };
const JPY = { currency: 'JPY', shopName: 'S' };
const JPY_ON_TOP = { currency: 'JPY', shopName: 'S', tax: { name: 'Tax', mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent: 10 }] } };
const NOW = Date.parse('2026-12-09T10:00:00.000Z');
const clone = (v) => JSON.parse(JSON.stringify(v));
const r3 = (n) => Math.round((+n || 0) * 1000) / 1000;

// The record as it ARRIVES: the other device cut the price; paid is what was paid before.
const job = (over) => Object.assign({ id: 'A', status: 'completed', date: '2026-10-01', price: 1000, paidAmount: 1150, paidGross: true,
  paidAt: '2026-10-05', paymentMethod: 'cash', paymentLog: [{ at: '2026-10-05', amount: (over && over.paidAmount) || 1150, method: 'cash' }] }, over || {});

// The conflict's key kept by an earlier merge and `refunded` of it refunded since; the record arrives paid 1150
// again (a repeated question).
const reversedHeld = () => Object.assign(job(), { overpaid: {
  receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 0, gross: 150, method: 'cash' }], refunds: [],
  reversals: [{ key: 'rev', at: '2026-12-02', amount: 150, of: 'synced:1000.00:1150.00', why: 'taken_back' }],
} });
const heldTwice = () => { const j = reversedHeld(); j.overpaid.receipts.push({ key: 'synced:1000.00:1150.00:again:2026-12-09', at: '2026-12-09', amount: 0, method: 'cash' }); return j; };
// The earlier 150 kept and its question still standing, the record arrived paid 1150 again (paid and its
// log from the older side, the receipt and the question from the newer).
// A tax-on-top job paid in full (1150 on 1000 + 15%), its 115 above an earlier 1265 kept and still asked about.
// Read without the shop's settings, it looks 150 above its bill: the 15% (#3285 review HIGH).
const taxOnTopAsk = () => Object.assign(job(), {
  overpaid: { receipts: [{ key: 'synced:1000.00:1265.00', at: '2026-12-01', amount: 115, method: 'cash' }], refunds: [] },
  aboveBillAsk: { key: 'synced:1000.00:1265.00', amount: 115, at: '2026-12-01' },
});
const staleAsk = () => Object.assign(job(), {
  overpaid: { receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }], refunds: [] },
  aboveBillAsk: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-01' },
});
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
    // A job with a plan: each row's id, whether it is paid and what it holds (taken, when stamped).
    ...(Array.isArray(a.instalments) ? { rows: a.instalments.map((r) => Object.assign({ id: r.id, paid: !!r.paid },
      r.taken != null ? { taken: r3(r.taken) } : {})) } : {}),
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
  // A step's `method` is how a refund is made (ctx.method); without it the job's own payment method.
  const ctx = (st) => Object.assign({ settings, clients: [], orders: book, now: NOW, today: '2026-12-09' }, st && st.method ? { method: st.method } : {});
  const after = [];
  for (const st of c.steps) {
    const a = book.find((o) => o.id === 'A');
    const was = JSON.stringify(book);
    let said = null;
    if (st.step === 'settle') said = { kept: r3(Pay.settleAboveBill(a, ctx())) };
    else if (st.step === 'answer') said = Pay.answerAboveBill(a, st.answer, ctx(st));
    // A credit note issued here (lib/invoice-reversal.js creditNote) for `amount`.
    else if (st.step === 'credit') { const r = R.creditNote(a, { amount: st.amount, reason: 'returned', now: '2026-12-09T10:00:00.000Z', id: st.id, settings, orders: book, clients: [] }); said = { ok: !!(r && r.ok) }; }
    else if (st.step === 'refund') said = Pay.recordRefund(a, { amount: st.amount, at: '2026-12-09', method: 'cash' }, book, ctx());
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
    // 'changed' is refused before any write (the contract the iPhone and the Mac share): the book is byte-identical.
    if (said && said.refused === 'changed' && JSON.stringify(book) !== was) throw new Error(`${c.name}: refused changed, yet the book was written`);
    after.push(Object.assign({ step: st.step, said }, read(book, settings)));
  }
  // `check`: what the story is about but `after` does not carry (the generator's own assert; the Mac
  // test compares the whole job to lib's at every step, so it holds these too).
  if (c.check) { const why = c.check(book.find((o) => o.id === 'A')); if (why) throw new Error(`${c.name}: ${why}`); }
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
  // Item 105 (a) changed the last step: Keep on a plan's question now collects the row short (it used to be refused).
  { name: 'repeated_plan_floor_holds', heldAbove: true, about: 'a repeated question on a job whose plan has recorded 1150: nothing can be kept again, so the question becomes the plan\'s (planHeld) and Refund is refused plan_recorded; Keep then collects the row short (taken 1000) and keeps the 150 again under the fresh key',
    book: [Object.assign(refundedAgain(), { instalmentBase: 0, instalments: [
      { id: 'r1', amount: 1150, dueDate: '2026-10-05', paid: true, recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, receipts: 2, owedBack: 150, askAmount: null, taken: { r1: 1000 } } },
  // ITEM 105 (a), Turki Dec 11 (Figma 274:151 A4): Keep on a question a payment plan holds. The newest recorded
  // rows are collected short (taken lowered, newest first) by what takes the plan's floor down to the bill;
  // every row stays paid; the excess is kept owed back like any cut's (paid to the bill, an overpaid receipt).
  { name: 'plan_keep_owed_back', heldAbove: true, likeNoPlan: true, about: 'Figma A4: a plan of 650 + 500, both recorded (paid 1150), the price cut to 1000 elsewhere: held by the plan; Keep collects instalment 2 short at 350, paid 1000, 150 owed back; both rows still paid',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true, taken: 650 },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true, taken: 500 }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, receipts: 1, owedBack: 150, askAmount: null, ar: 0, taken: { r1: 650, r2: 350 } } },
  { name: 'plan_keep_then_refund', heldAbove: true, likeNoPlan: true, about: 'the same (rows from before `taken`), Refund first: refused (plan_recorded, nothing changed); then Keep: kept as above; the 150 is then refunded from the owed-back card like any',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }, { step: 'answer', answer: 'keep' }, { step: 'refund', amount: 150 }],
    expect: { paid: 1000, receipts: 1, refunded: 150, owedBack: 0, journalCash: 1000, taken: { r2: 350 } } },
  { name: 'plan_keep_across_two_rows', heldAbove: true, likeNoPlan: true, about: 'three recorded rows 500 + 400 + 300 (paid 1200), the price cut to 600: the newest row gives all it holds (taken 0, still paid) and the one before gives 300 of its 400 (taken 100); the oldest is untouched',
    book: [job({ price: 600, paidAmount: 1200, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 500, dueDate: '2026-10-01', paid: true, paidAt: '2026-10-01', recorded: true },
      { id: 'r2', amount: 400, dueDate: '2026-10-15', paid: true, paidAt: '2026-10-15', recorded: true },
      { id: 'r3', amount: 300, dueDate: '2026-11-01', paid: true, paidAt: '2026-11-01', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 600, owedBack: 600, askAmount: null, taken: { r2: 100, r3: 0 } } },
  { name: 'plan_keep_newest_by_date', heldAbove: true, likeNoPlan: true, about: 'the rows out of order in the list (the later-paid row first): the row paid LAST is collected short, not the last in the list',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'late', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-20', recorded: true },
      { id: 'early', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-10', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, owedBack: 150, taken: { late: 350 } } },
  { name: 'plan_keep_with_base', heldAbove: true, likeNoPlan: true, about: 'a plan made after 300 was paid (base 300) with two recorded rows of 450 (paid 1200), cut to 1000: the newest row gives 200 (taken 250); the base is never touched',
    book: [job({ paidAmount: 1200, instalmentBase: 300, instalments: [
      { id: 'r1', amount: 450, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 450, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, owedBack: 200, taken: { r2: 250 } } },
  { name: 'plan_keep_base_above_bill', heldAbove: true, about: 'the base alone (900, cash held before the plan) is above the new bill of 800 and the one row holds 300: no row can make room, so Keep is refused base_above_bill and NOTHING changes (no row collected short)',
    book: [job({ price: 800, paidAmount: 1200, instalmentBase: 900, instalments: [
      { id: 'r1', amount: 300, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1200, receipts: 0, askAmount: 400, refused: 'base_above_bill', taken: {} } },
  { name: 'plan_keep_kwd', heldAbove: true, likeNoPlan: true, about: 'KWD (3 places): rows 60.5 + 60 (paid 120.5) on a bill of 100.125: the newest row is collected short to the fils (taken 39.625), 20.375 owed back',
    settings: KWD, book: [job({ price: 100.125, paidAmount: 120.5, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 60.5, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 60, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 100.125, owedBack: 20.375, taken: { r2: 39.625 } } },
  { name: 'plan_keep_jpy_whole_yen', heldAbove: true, likeNoPlan: true, about: 'JPY on top (bill 11005.5), rows 6000 + 6000 (paid 12000): the excess is whole yen (995) and so is the row\'s cut: taken 5005, paid 11005',
    settings: JPY_ON_TOP, book: [job({ price: 10005, paidAmount: 12000, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 6000, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 6000, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 11005, owedBack: 995, taken: { r2: 5005 } } },
  { name: 'plan_keep_foreign_job', heldAbove: true, likeNoPlan: true, foreign: true, about: 'a KWD job in a SAR shop (fxRate 12.25): the job\'s own places (3) govern the cut: rows 60.5 + 60 on 100.125, taken 39.625',
    book: [job({ currency: 'KWD', fxRate: 12.25, price: 100.125, paidAmount: 120.5, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 60.5, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 60, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 100.125, owedBack: 20.375, taken: { r2: 39.625 } } },
  { name: 'plan_keep_skips_legacy_tick', heldAbove: true, likeNoPlan: true, about: 'the newest paid row is a legacy tick (paid, never recorded): it is not part of the floor, so it is never collected short; the recorded row before it gives the 100 (taken 1000)',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'rec', amount: 1100, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'tick', amount: 50, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05' }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, owedBack: 150, taken: { rec: 1000 } } },
  { name: 'plan_keep_money_outside_plan', heldAbove: true, likeNoPlan: true, about: 'rows 600 + 500 recorded (floor 1100) and 50 more paid outside the plan (paid 1150), cut to 1000: only what takes the floor to 1000 comes off the newest row (taken 400), not the whole 150',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 600, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, owedBack: 150, taken: { r2: 400 } } },
  { name: 'plan_keep_cents', heldAbove: true, likeNoPlan: true, about: 'halalas: rows 650 + 500.3 (paid 1150.3), cut to 1000.2: the newest row holds 350.2, stamped at the job\'s places (500.3 − 150.1 is 350.20000000000005 in floating point)',
    book: [job({ price: 1000.2, paidAmount: 1150.3, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500.3, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000.2, owedBack: 150.1, taken: { r2: 350.2 } } },
  { name: 'plan_keep_credit_note', heldAbove: true, likeNoPlan: true, about: 'a credit note at the plan\'s floor: price 1500, rows 500 + 500 recorded and a third unpaid (paid 1000); a credit note of 700 takes the bill to 800: the plan holds paid (planHeld, #3213 review 1); Keep collects instalment 2 short (taken 300), paid 800, 200 owed back',
    book: [job({ price: 1500, paidAmount: 1000, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 500, dueDate: '2026-10-01', paid: true, paidAt: '2026-10-01', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-01', paid: true, paidAt: '2026-11-01', recorded: true },
      { id: 'r3', amount: 500, dueDate: '2026-12-01' }] })],
    steps: [{ step: 'credit', amount: 700, id: 'CN-1' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 800, owedBack: 200, askAmount: null, taken: { r2: 300 } } },
  { name: 'plan_keep_twin', heldAbove: true, likeNoPlan: true, about: 'two devices answer Keep on the same plan\'s question the same day: the same rows cut, the same key: identical',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }, { step: 'twin', answer: 'keep' }],
    expect: { paid: 1000, receipts: 1, identical: true, taken: { r2: 350 } } },
  // #3270 review: a second cut while the plan holds the first; rows finer than the job's places; one day written two ways.
  { name: 'plan_keep_second_cut_asks', heldAbove: true, about: 'held by the plan at 150 (bill 1000, paid 1150), then a second cut to 900 arrives: the question now says 250, under the key this merge computes (synced:900.00:1150.00, what a device seeing the record fresh writes); the day asked stays',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'arrive', change: { price: 900 } }],
    expect: { paid: 1150, receipts: 0, askAmount: 250, ask: { key: 'synced:900.00:1150.00', amount: 250, at: '2026-12-09', planHeld: true } } },
  { name: 'plan_keep_second_cut', heldAbove: true, about: 'the same, answered Keep: what the button said (250) is what is kept, under the refreshed key; instalment 2 collected short at 250, paid 900',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'arrive', change: { price: 900 } }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 900, kept: [{ key: 'synced:900.00:1150.00', amount: 250 }], owedBack: 250, askAmount: null, taken: { r2: 250 } } },
  { name: 'plan_keep_rows_finer_than_places', heldAbove: true, likeNoPlan: true, about: 'SAR rows held to the third place (10.004 + 4.931 + 16.155, paid 31.09) on a bill of 30: the plan\'s raw sum is brought down to 30, so the newest row gives 1.09 (15.065), stamped at the job\'s places (15.07); that leaves the floor at 30.01, so it is read again and one more halala comes off (taken 15.06, floor 30) and the keep goes through (each row rounded on its own first refused not_kept)',
    book: [job({ price: 30, paidAmount: 31.09, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 10.004, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 4.931, dueDate: '2026-10-20', paid: true, paidAt: '2026-10-20', recorded: true },
      { id: 'r3', amount: 16.155, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 30, owedBack: 1.09, askAmount: null, taken: { r3: 15.06 } } },
  { name: 'plan_keep_fourth_place', heldAbove: true, likeNoPlan: true, about: 'rows to the fourth place (1.3712 + 4.018 + 16.1555, paid 21.54) on a bill of 20: the plan\'s raw sum (21.5447) is brought down to 20, so the newest row gives 1.5447 and is stamped at the job\'s places (14.61, never 14.6108); the floor reads 20 and the keep goes through',
    book: [job({ price: 20, paidAmount: 21.54, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 1.3712, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 4.018, dueDate: '2026-10-20', paid: true, paidAt: '2026-10-20', recorded: true },
      { id: 'r3', amount: 16.1555, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 20, owedBack: 1.54, askAmount: null, taken: { r3: 14.61 } } },
  // #3271 review: what is left to cut is carried unrounded from row to row.
  { name: 'plan_keep_jpy_fractional_row', heldAbove: true, likeNoPlan: true, subUnitPaid: true, about: 'JPY rows 187 + 12.5 (paid 199.5) on a bill of 124: 76 is kept (paid 123.5); the newest row gives all its 12.5 and what is left to cut (63.5) is carried as it is, not rounded up to 64, so the older row ends at 123 (its 123.5 stamped at whole yen is 124, a floor above paid 123.5, so one more yen comes off), never 122',
    settings: JPY, book: [job({ price: 124, paidAmount: 199.5, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 187, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 12.5, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 123.5, askAmount: null, taken: { r1: 123, r2: 0 } } },
  { name: 'plan_keep_jpy_carry_unrounded', heldAbove: true, likeNoPlan: true, subUnitPaid: true, about: 'JPY rows 187.3 + 12.5 (paid 199.8) on a bill of 124: 76 is kept (paid 123.8); after the newest row\'s 12.5, 63.5 is left to cut, carried as it is: the older row ends at 124 (123.8 at whole yen, the floor 124 within half a yen of paid); rounding the 63.5 up to 64 first would cut a yen too many (123)',
    settings: JPY, book: [job({ price: 124, paidAmount: 199.8, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 187.3, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 12.5, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 123.8, askAmount: null, taken: { r1: 124, r2: 0 } } },
  { name: 'plan_keep_jpy_to_nothing', heldAbove: true, likeNoPlan: true, subUnitPaid: true, about: 'JPY, base 0, rows 12.5 + 121 + 64 (paid 197.5) on a bill of 0: every row gives all it holds; the half yen left once every row is spent is the floor\'s to round (floor 0), not a refusal: kept, paid 0',
    settings: JPY, book: [job({ price: 0, paidAmount: 197.5, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 12.5, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 121, dueDate: '2026-10-20', paid: true, paidAt: '2026-10-20', recorded: true },
      { id: 'r3', amount: 64, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 0, askAmount: null, taken: { r1: 0, r2: 0, r3: 0 } } },
  { name: 'plan_keep_same_day_two_ways', heldAbove: true, likeNoPlan: true, about: 'two rows paid the same day, one stamped with a time (2026-11-05T09:00…) and listed first, one with the day alone: the same day, so the later row in the list is the newest and is collected short',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'a', amount: 650, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05T09:00:00.000Z', recorded: true },
      { id: 'b', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, owedBack: 150, taken: { b: 350 } } },
  { name: 'plan_keep_voided_since', untouched: true, about: 'held by the plan, then the record arrives voided: Keep clears the question and changes nothing (no row collected short, paid stays for the void\'s own card)',
    book: [job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] })],
    steps: [{ step: 'settle' }, { step: 'arrive', change: { voidedAt: '2026-12-09T09:00:00.000Z', paidAtVoid: 1150, paidAtVoidAt: '2026-11-05' } }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1150, receipts: 0, askAmount: null, taken: {} } },
  { name: 'raise_after_settle', about: 'settled, then the price raised here to 1100: paid stays 1000 (a raise never lowers paid, r7); 100 now owed by the customer and 150 owed back to them, both stated (netting them is the shop\'s answer)',
    book: [job()], steps: [{ step: 'settle' }, { step: 'edit', change: { price: 1100 } }], expect: { paid: 1000, owedBack: 150, ar: 100 } },
  // A KEY HELD BY A REVERSED RECEIPT (amount 0, Fable on the Mac port #3279). The keep read the key as free
  // (it counted live receipts only), lowered paid, and addOverpaid (which refuses every held key) wrote
  // nothing: −150 in the log, nothing owed back, and a Refund of 0 that cleared the question.
  { name: 'reversed_receipt_key_refund', heldAbove: true, about: 'a synced receipt taken back to 0 (its key still held), the record arriving paid 1150 on 1000 again: nothing is lowered under the held key, the question is asked as a repeated one, and Refund pays back the 150',
    book: [reversedHeld()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund' }], expect: { paid: 1000, refunded: 150, owedBack: 0, askAmount: null } },
  { name: 'reversed_receipt_key_keep', heldAbove: true, about: 'the same, answered Keep: the 150 is kept owed back under <key>:again:<day>, a new key addOverpaid writes, so paid 1000 and 150 owed back',
    book: [reversedHeld()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }], expect: { paid: 1000, owedBack: 150, refunded: 0, askAmount: null,
      kept: [{ key: 'synced:1000.00:1150.00', amount: 0 }, { key: 'synced:1000.00:1150.00:again:2026-12-09', amount: 150 }] } },
  { name: 'reversed_again_key_keep', heldAbove: true, about: 'the again key of the day is held by a reversed receipt too: Keep counts it as taken and keeps under …:again:2026-12-09:2',
    book: [heldTwice()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'keep' }], expect: { paid: 1000, owedBack: 150, askAmount: null,
      kept: [{ key: 'synced:1000.00:1150.00', amount: 0 }, { key: 'synced:1000.00:1150.00:again:2026-12-09', amount: 0 }, { key: 'synced:1000.00:1150.00:again:2026-12-09:2', amount: 150 }] } },
  { name: 'plan_second_cut_key_reversed', heldAbove: true, about: 'held by the plan at 150, then a second cut to 900 arrives whose key (synced:900.00:1150.00) a reversed receipt already holds: the question keeps its key, so Keep keeps the 250 the button says',
    book: [Object.assign(job({ instalmentBase: 0, instalments: [
      { id: 'r1', amount: 650, dueDate: '2026-10-05', paid: true, paidAt: '2026-10-05', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] }),
      { overpaid: { receipts: [{ key: 'synced:900.00:1150.00', at: '2026-12-01', amount: 0, method: 'cash' }], refunds: [] } })],
    steps: [{ step: 'settle' }, { step: 'arrive', change: { price: 900 } }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 900, owedBack: 250, askAmount: null, taken: { r2: 250 }, kept: [{ key: 'synced:900.00:1150.00', amount: 0 }, { key: 'synced:1000.00:1150.00', amount: 250 }] } },
  { name: 'plan_credit_note_key_reversed', heldAbove: true, about: 'a credit note at the plan\'s floor (as plan_keep_credit_note) whose key credit:CN-1 a reversed receipt already holds: Keep is not refused; the 200 is kept under the again key',
    book: [Object.assign(job({ price: 1500, paidAmount: 1000, instalmentBase: 0, instalments: [
      { id: 'r1', amount: 500, dueDate: '2026-10-01', paid: true, paidAt: '2026-10-01', recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-01', paid: true, paidAt: '2026-11-01', recorded: true },
      { id: 'r3', amount: 500, dueDate: '2026-12-01' }] }),
      { overpaid: { receipts: [{ key: 'credit:CN-1', at: '2026-12-01', amount: 0, method: 'cash' }], refunds: [] } })],
    steps: [{ step: 'credit', amount: 700, id: 'CN-1' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 800, owedBack: 200, askAmount: null, taken: { r2: 300 }, kept: [{ key: 'credit:CN-1', amount: 0 }, { key: 'credit:CN-1:again:2026-12-09', amount: 200 }] } },
  // AN ORDINARY QUESTION LEFT STANDING WHILE THE JOB IS ABOVE ITS BILL AGAIN (Fable, #3281 re-check): the
  // earlier 150 kept and still asked about, the record arriving paid 1150 again. Keep on the old question
  // cleared it with nothing kept; it is refused 'changed' and writes nothing, and settle asks again.
  { name: 'stale_question_keep_refused', heldAbove: true, about: 'the earlier 150 kept and its question still standing, the job paid 1150 on 1000 again: Keep on the old question is refused changed (the amount above the bill now, 150, returned) and nothing is written: paid 1150, one receipt, the question as it was',
    book: [staleAsk()], steps: [{ step: 'answer', answer: 'keep' }],
    expect: { paid: 1150, receipts: 1, owedBack: 150, refused: 'changed', ask: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-01' } } },
  { name: 'stale_question_settle_asks_again', heldAbove: true, about: 'the same, then settled (a merge or pull): the question becomes a repeated one at what is above the bill now; Keep then keeps that 150 under …:again:<day>, so paid 1000 and 300 owed back',
    book: [staleAsk()], steps: [{ step: 'answer', answer: 'keep' }, { step: 'settle' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, receipts: 2, owedBack: 300, askAmount: null } },
  { name: 'stale_question_after_arrival', heldAbove: true, about: 'settled (150 kept, asked), then the record arrives paid 1150 again: the merge\'s settle turns the standing question into a repeated one at 150, never left about the money already kept',
    book: [job()], steps: [{ step: 'settle' }, { step: 'arrive', change: { paidAmount: 1150, paymentLog: [{ at: '2026-10-05', amount: 1150, method: 'cash' }] } }],
    expect: { paid: 1150, receipts: 1, owedBack: 150, ask: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-09', repeated: true } } },
  { name: 'stale_question_refund_then_settle', heldAbove: true, about: 'the same, answered Refund: the earlier 150 (really owed) is refunded, and the 150 above the bill now is asked at once as a repeated question (paid untouched), never left above its bill with no question; the one-job settle the job page runs after it changes nothing more',
    book: [staleAsk()], steps: [{ step: 'answer', answer: 'refund' }, { step: 'settle' }],
    expect: { paid: 1150, receipts: 1, refunded: 150, owedBack: 0, ask: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-09', repeated: true } } },
  // NOT ON THE SHOP'S SETTINGS (#3285 review HIGH): staleness is judged, and a question asked again, only on
  // the shop's own settings, as settle is. With none, or the counters alone, the answer is main's: Keep
  // clears, Refund refunds what is owed and asks nothing about the tax.
  { name: 'stale_question_not_shops_keep', notShops: true, about: 'a tax-on-top job paid in full, its earlier 115 kept and asked about, settings empty: Keep clears the question (never refused changed for the 15%), nothing else written',
    settings: {}, book: [taxOnTopAsk()], steps: [{ step: 'answer', answer: 'keep' }],
    expect: { paid: 1150, receipts: 1, owedBack: 115, refused: null, ask: null } },
  { name: 'stale_question_not_shops_refund', notShops: true, about: 'the same with the counters alone: Refund refunds the 115 owed and asks nothing again (the 150 it would read is the tax)',
    settings: { invNumNext: 5, invNumYear: 2026 }, book: [taxOnTopAsk()], steps: [{ step: 'answer', answer: 'refund' }],
    expect: { paid: 1150, receipts: 1, refunded: 115, owedBack: 0, ask: null } },
  { name: 'stale_question_not_shops_refund_then_keep', notShops: true, about: 'settings empty, Refund then Keep: the refund asks nothing, so Keep finds no question and paid stays 1150 (never lowered to 1000 with a 150 receipt)',
    settings: {}, book: [taxOnTopAsk()], steps: [{ step: 'answer', answer: 'refund' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1150, receipts: 1, refunded: 115, owedBack: 0, refused: 'no_question', ask: null } },
  // REFUNDED SINCE (#3285 review MED): nothing owed back is left to refund, so the answer refunds 0 and clears
  // the question; the job still above its bill is asked again, never left paid above it with no question.
  { name: 'stale_question_refunded_since', heldAbove: true, about: 'the earlier 150 kept, asked and refunded since; the job paid 1150 on 1000 again: Refund refunds 0 and asks again, a repeated question at 150',
    book: [Object.assign(staleAsk(), { overpaid: { receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }],
      refunds: [{ at: '2026-12-02', amount: 150, method: 'cash' }] } })], steps: [{ step: 'answer', answer: 'refund' }],
    expect: { paid: 1150, receipts: 1, refunded: 150, owedBack: 0, ask: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-09', repeated: true } } },
  // ASKED AGAIN UNDER THE KEY A MERGE WRITES NOW, AT WHAT IS ABOVE NOW (#3285 review LOW): the stale question
  // is 50 under an older conflict's key, which its receipt holds. Refund refunds its 50 and asks 150 under
  // synced:1000.00:1150.00; the key is the one settle computes, so a later merge and the question name the same conflict.
  { name: 'stale_question_other_key_refund_then_keep', heldAbove: true, about: 'an older conflict (paid 1150 on 1100) kept 50 and is still asked about; the job is 1000 paid 1150: Refund refunds 50 and asks 150 under the key a merge writes now, and Keep keeps that 150',
    book: [Object.assign(job(), { overpaid: { receipts: [{ key: 'synced:1100.00:1150.00', at: '2026-12-01', amount: 50, method: 'cash' }], refunds: [] },
      aboveBillAsk: { key: 'synced:1100.00:1150.00', amount: 50, at: '2026-12-01' } })], steps: [{ step: 'answer', answer: 'refund' }, { step: 'answer', answer: 'keep' }],
    expect: { paid: 1000, receipts: 2, refunded: 50, owedBack: 150, refused: null, ask: null } },
  // A REPEATED QUESTION IS NOT STALE: settle leaves it as it was, the day it was asked included.
  { name: 'repeated_question_settle_leaves_it', heldAbove: true, about: 'a repeated question already standing at 150 (asked 2026-12-01): settle leaves it whole, never re-asks it as of today',
    book: [Object.assign(staleAsk(), { aboveBillAsk: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-01', repeated: true } })], steps: [{ step: 'settle' }],
    expect: { paid: 1150, receipts: 1, owedBack: 150, ask: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-01', repeated: true } } },
  // Coverage (#3279 review, follow-up 2): branches no story above reached.
  { name: 'no_log_paid_at', about: 'a job paid before the payment log existed (no paymentLog, paidAt 2026-10-05): the lowering first writes the 1150 held as one combined entry on paidAt, then the -150 on the day',
    book: [job({ paymentLog: undefined })], steps: [{ step: 'settle' }],
    check: (a) => (a.paymentLog.length === 2 && a.paymentLog[0].combined === true && a.paymentLog[0].at === '2026-10-05' && a.paymentLog[0].amount === 1150 && !a.paymentLog[0].noDate ? null : 'the combined entry ' + JSON.stringify(a.paymentLog[0])),
    expect: { paid: 1000, owedBack: 150, lowerings: 1 } },
  { name: 'no_log_no_paid_at', about: 'the same with no paidAt either: the combined entry falls back to the job\'s date (2026-10-01), marked noDate',
    book: [job({ paymentLog: undefined, paidAt: undefined })], steps: [{ step: 'settle' }],
    check: (a) => (a.paymentLog.length === 2 && a.paymentLog[0].at === '2026-10-01' && a.paymentLog[0].noDate === true ? null : 'the combined entry ' + JSON.stringify(a.paymentLog[0])),
    expect: { paid: 1000, owedBack: 150, lowerings: 1 } },
  { name: 'free_job_keeps_its_status', about: 'the price cut to 0 elsewhere (a free job), 1150 paid: all 1150 kept owed back, paid 0; a costless job keeps the payment status it was given (partial), never worked out again',
    book: [job({ price: 0, paymentStatus: 'partial' })], steps: [{ step: 'settle' }],
    check: (a) => (a.paymentStatus === 'partial' ? null : 'paymentStatus is ' + a.paymentStatus),
    expect: { paid: 0, owedBack: 1150 } },
  { name: 'refund_by_card', about: 'answered Refund with a method given (ctx.method card): the refund is written by card, not by the job\'s own method (cash)',
    book: [job()], steps: [{ step: 'settle' }, { step: 'answer', answer: 'refund', method: 'card' }],
    check: (a) => (a.overpaid.refunds.length === 1 && a.overpaid.refunds[0].method === 'card' ? null : 'refunds ' + JSON.stringify(a.overpaid.refunds)),
    expect: { owedBack: 0, refunded: 150, askAmount: null } },
  { name: 'overpaid_as_a_list', about: 'order.overpaid stored as a list (nothing writes one; a hand edit): copied as JavaScript copies it, by its indices, then the receipt added; 150 owed back',
    book: [job({ overpaid: ['hand edit'] })], steps: [{ step: 'settle' }],
    check: (a) => (!Array.isArray(a.overpaid) && a.overpaid['0'] === 'hand edit' && a.overpaid.receipts.length === 1 ? null : 'overpaid ' + JSON.stringify(a.overpaid)),
    expect: { paid: 1000, owedBack: 150, receipts: 1 } },
];

function build() {
  const vectors = CASES.map((c) => {
    const after = run(c);
    const end = after[after.length - 1];
    for (const [k, want] of Object.entries(c.expect)) {
      const got = k === 'receipts' ? end.kept.length : k === 'lowerings' ? end.loweringRows.length : k === 'askAmount' ? (end.ask ? end.ask.amount : null)
        : k === 'identical' ? !!(end.said && end.said.identical) : k === 'refused' ? ((end.said && end.said.refused) || null)
        : k === 'taken' ? Object.fromEntries((end.rows || []).filter((r) => r.taken != null).map((r) => [r.id, r.taken])) : end[k];
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${c.name}: ${k} is ${JSON.stringify(got)}, the rule says ${JSON.stringify(want)}`);
    }
    // A job the rule leaves alone (a quote, a cancelled or voided job) keeps whatever the books said before:
    // stated as untouched, not checked against the settle's invariant.
    // HELD ABOVE (#3213 review): the rule acts but deliberately leaves the job paid above its bill (a
    // plan's floor holds it; a key already kept). The cash flow caps paid at the bill, so the two differ
    // until the shop answers; the job is asked instead, which these cases check.
    // NOT THE SHOP'S SETTINGS (`notShops`, #3285 review HIGH): the cash flow reads the job without its tax
    // setting, so the two are not compared; the story states what the answer leaves instead.
    if (!c.untouched && !c.heldAbove && !c.notShops) for (const s of after) if (Math.abs(s.journalCash - s.cashFlowTotal) > 0.0005) throw new Error(`${c.name}: cash flow ${s.cashFlowTotal} ≠ journal cash ${s.journalCash}`);
    // Once a held case's question is answered (no question, nothing refused), the job is at its bill again
    // and the cash flow agrees with the journal (#3213 follow-up b: never above the bill with no question).
    // A job in another currency than the shop's (`foreign`): the cash flow is in the shop's currency and the
    // journal here in the job's, so the two are not compared; likeNoPlan below holds it instead.
    // `subUnitPaid`: paid itself is finer than the currency's places (JPY 199.5), which the journal books in
    // whole yen and the cash flow does not; likeNoPlan below still holds the job to the no-plan answer.
    if (c.heldAbove && !c.foreign && !c.subUnitPaid) for (const s of after) {
      if (s.ask || (s.said && s.said.refused)) continue;
      if (Math.abs(s.journalCash - s.cashFlowTotal) > 0.0005) throw new Error(`${c.name}: held above its bill with no question`);
    }
    // ITEM 105: Keep on a plan's question ends EXACTLY where the same job with no plan ends (settled, then
    // Keep): the same paid, kept receipts, owed back, A/R, Customer Credit, cash, cash flow and payment-log
    // lowering rows (day, amount, why, key). Only the plan's rows differ.
    if (c.likeNoPlan) {
      const plain = clone(c);
      for (const o of plain.book) { delete o.instalments; delete o.instalmentBase; }
      const p = run(Object.assign(plain, { steps: plain.steps.filter((s) => s.step !== 'twin' && !(s.step === 'answer' && s.answer === 'refund')) }));
      const a = after[after.length - 1], b = p[p.length - 1];
      for (const k of ['paid', 'kept', 'owedBack', 'refunded', 'ar', 'customerCredit', 'journalCash', 'cashFlowTotal', 'loweringRows']) {
        if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) throw new Error(`${c.name}: ${k} is ${JSON.stringify(a[k])}, the same job with no plan ${JSON.stringify(b[k])}`);
      }
    }
    return { name: c.name, about: c.about, ...(c.untouched ? { untouched: true } : {}), ...(c.heldAbove ? { heldAbove: true } : {}), ...(c.notShops ? { notShops: true } : {}), ...(c.foreign ? { foreign: true } : {}), ...(c.likeNoPlan ? { likeNoPlan: true } : {}), settings: c.settings || SAR, book: c.book, steps: c.steps, after };
  });
  return {
    about: 'A PRICE CUT FROM ANOTHER DEVICE left paid above the bill (#120). Written by scripts/write-synced-above-bill-vectors.js from lib/order-payment.js '
      + '(settleAboveBill, answerAboveBill), lib/order-edit.js, lib/journal-rows.js and lib/cash-flow.js; do not edit by hand. Steps: settle (after a merge), '
      + 'answer (keep | refund; a repeated question first keeps what is above the bill under <key>:again:<day>; Keep on a question a payment plan holds (planHeld) collects the newest recorded rows short, their `taken` lowered newest first by paidAt, then keeps the excess owed back, or is refused base_above_bill with nothing changed: item 105), refund (the owed-back card\'s Refund of `amount`), edit (a price edit here), arrive (the record arrives again with `change`, then is settled), twin (another device settles the same incoming record, and with `answer` answers it the same day: `said.identical`). All at 2026-12-09T10:00Z. '
      + '`after` is job A after each step: paid, kept receipts {key, amount} (the settle\'s key is synced:<price>:<paid before> at the job\'s places), refunded, '
      + 'owedBack, the question (aboveBillAsk), for a job with a plan its rows {id, paid, taken?}, the lowering log rows {at, amount, why, key}, and for the whole book the journal\'s A/R, Customer Credit and '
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
