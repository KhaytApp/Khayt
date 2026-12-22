#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for a CREDIT NOTE ON A JOB THAT IS ALREADY PAID (money fuzz r2, #3191). For the Mac's
 * and the iPhone's Swift ports of lib/invoice-reversal.js creditNote + lib/order-payment.js keepAboveBill
 * and of lib/cash-flow.js. Each case is a STORY of steps on a small book (a credit note, a refund, a
 * void); after each step job A's money is read: paid, kept above the bill (order.overpaid), owed back,
 * whether it is credited in full or voided, and the journal's A/R, Customer Credit and cash for the
 * whole book, and the cash flow per month. Every case states what must hold at its end, and the
 * generator refuses to write otherwise.
 *
 * The rules (#3191):
 *  - a note that takes what is due below what was paid lowers paid to it (on the job's own places) on
 *    the note's day and keeps the difference as owed back (key credit:<note id>); cash does not move;
 *  - only with the shop's own settings (without them a tax-on-top bill cannot be told);
 *  - a carry-in is tendered first, at what was carried; the cash is what is kept;
 *  - credited in full is compared in thousandths (two notes for 1038.81 + 351.84 cover 1390.65);
 *  - cash flow reads a payment against the price after the notes, and a job credited in full through
 *    the void path only, so it always equals the journal's cash.
 *
 * Not in these rules, left to r6: a job paid by gift card alone keeps an A/R credit after a note (case
 * gift_card_only states what happens today).
 *
 *   node scripts/write-credit-note-paid-vectors.js          write test/fixtures/credit-note-paid-vectors.json
 *   node scripts/write-credit-note-paid-vectors.js --check  exit 1 if the file is not what the rules say
 */
process.env.TZ = 'UTC';
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const Tax = global.KhaytTax;
const M = global.KhaytOrderMoney;
const Pay = require('../lib/order-payment.js');
const Rev = require('../lib/invoice-reversal.js');
const J = require('../lib/journal-rows.js');
const { cashFlow } = require('../lib/cash-flow.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-paid-vectors.json');
const SAR = { currency: 'SAR', shopName: 'S' };
const SAR_ON_TOP = { currency: 'SAR', shopName: 'S', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const KWD = { currency: 'KWD', shopName: 'S' };
const JPY_ON_TOP = { currency: 'JPY', shopName: 'S', tax: { name: 'Tax', mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent: 10 }] } };
const clone = (v) => JSON.parse(JSON.stringify(v));
const r3 = (n) => Math.round((+n || 0) * 1000) / 1000;

const job = (over) => Object.assign({ id: 'A', status: 'completed', date: '2026-10-01', price: 1000, paidAmount: 1000, paidGross: true,
  paidAt: '2026-10-05', paymentMethod: 'cash' }, over || {});
const logged = (o) => Object.assign(o, { paymentLog: o.paidAmount > 0 ? [{ at: o.paidAt, amount: o.paidAmount, method: 'cash' }] : undefined });

function journalOf(o, book, settings, clients) {
  const profile = Tax.profileForOrder ? Tax.profileForOrder(o, settings) : Tax.profileFromSettings(settings);
  return J.journalRowsFor(o, { orders: book, settings, clients, currency: M.orderCurrency(o, { settings, clients }),
    net: (p) => { const t = Tax.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
}
const acct = (rows, a) => r3(rows.filter((r) => r[4] === a).reduce((s, r) => s + (+r[5] || 0) - (+r[6] || 0), 0));

/** Run one story; → [state after each step]. */
function run(c) {
  const book = clone(c.book);
  const a = book.find((o) => o.id === 'A');
  const settings = c.settings === null ? null : (c.settings || SAR);
  const read = settings || SAR;
  const clients = c.clients || [];
  const after = [];
  for (const st of c.steps) {
    let res;
    if (st.step === 'note') {
      const digits = global.KhaytCurrencies.minorDigits(M.orderCurrency(a, { settings: read, clients })) ;
      const amount = st.amount === 'room' ? Rev.creditRoom(a, digits) : st.amount;
      res = Rev.creditNote(a, { amount, now: st.at + 'T09:00:00.000Z', id: st.id, settings, orders: book, clients, digits });
    } else if (st.step === 'refund') {
      res = Pay.recordRefund(a, { amount: st.amount, at: st.at, method: 'cash' }, book, { settings: read, clients });
    } else if (st.step === 'void') {
      const target = book.find((o) => o.id === (st.job || 'A'));
      res = Rev.voidInvoice(target, { reason: 'v', now: st.at + 'T09:00:00.000Z', today: st.at });
    } else if (st.step === 'carry') {
      const from = book.find((o) => o.id === st.from);
      res = Pay.carryAfterVoid(from, a, { id: st.id, amount: st.amount, at: st.at }, { today: st.at, settings: read, clients, orders: book });
      res = { ok: !res.refused && !res.error, refused: res.refused || res.error };
    } else throw new Error('step ' + st.step);
    const rows = book.flatMap((o) => journalOf(o, book, read, clients));
    const flow = cashFlow({ orders: book, expenses: [], endMonth: '2026-12', months: 3, settings: read },
      { revenueOf: (x) => M.orderNetRevenueBase(x, { settings: read, clients }), countsForBusiness: () => true });
    const op = a.overpaid || {};
    after.push({
      step: st.step,
      ok: !!(res && (res.ok || (res.refused == null && res.error == null))),
      refused: (res && (res.refused || res.error)) || null,
      paid: r3(a.paidAmount),
      keptIn: r3((op.receipts || []).reduce((s, x) => s + (+x.amount || 0), 0)),
      keptKeys: (op.receipts || []).map((x) => x.key),
      keptRefunded: r3((op.refunds || []).reduce((s, x) => s + (+x.amount || 0), 0)),
      owedBack: r3(Pay.owedBackOf(a, book, { settings: read, clients })),
      creditedInFull: !!a.creditedAt,
      voided: !!a.voidedAt,
      ar: acct(rows, 'Accounts Receivable'),
      customerCredit: acct(rows, 'Customer Credit'),
      journalCash: acct(rows, 'Cash / Bank'),
      cashFlowByMonth: flow.rows.filter((m) => m.collected || m.paidOut).map((m) => ({ month: m.month, net: r3(m.collected - m.paidOut) })),
      cashFlowTotal: r3(flow.totals.collected - flow.totals.paidOut + (flow.totals.undated || 0) - (flow.totals.undatedOut || 0)),
    });
  }
  return after;
}

const CASES = [
  { name: 'below_paid', about: 'paid 1000 in full, a 300 note: paid 700, 300 kept and owed back, refundable; cash does not move',
    book: [logged(job())], steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 700, keptIn: 300, owedBack: 300, ar: 0, journalCash: 1000, cashFlowTotal: 1000 } },
  { name: 'equal_paid', about: 'paid 700 of 1000, a 300 note: what is due equals what was paid, nothing kept',
    book: [logged(job({ paidAmount: 700 }))], steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 700, keptIn: 0, owedBack: 0, ar: 0, journalCash: 700, cashFlowTotal: 700 } },
  { name: 'above_paid', about: 'paid 500 of 1000, a 300 note: 200 still owed, nothing kept; cash flow is the 500 paid (it read 350)',
    book: [logged(job({ paidAmount: 500 }))], steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 500, keptIn: 0, owedBack: 0, ar: 200, journalCash: 500, cashFlowTotal: 500 } },
  { name: 'tax_on_top', about: 'VAT 15% on top: 1150 paid, a 300 note (net): 345 above the bill is kept',
    settings: SAR_ON_TOP, book: [logged(job({ paidAmount: 1150 }))], steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 805, keptIn: 345, owedBack: 345, ar: 0, journalCash: 1150, cashFlowTotal: 1150 } },
  { name: 'no_settings', about: 'issued without the shop\'s own settings: nothing is moved (a tax-on-top bill cannot be told)',
    settings: null, book: [logged(job())], steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 1000, keptIn: 0 } },
  { name: 'two_notes_to_full', about: 'two notes 1038.81 + the rest (351.84) on 1390.65 paid: credited in full; cash flow = journal cash (it read 1742.49)',
    book: [logged(job({ price: 1390.65, paidAmount: 1390.65 }))],
    steps: [{ step: 'note', amount: 1038.81, at: '2026-11-10', id: 'CN1' }, { step: 'note', amount: 'room', at: '2026-11-11', id: 'CN2' }],
    expect: { creditedInFull: true, owedBack: 1390.65, journalCash: 1390.65, cashFlowTotal: 1390.65 } },
  { name: 'carry_in', about: 'a 400 carry from voided job V + 600 cash on 1000, a 300 note: the carry is tendered first, the 300 cash above is kept on A; V owes nothing back',
    book: [logged(job({ id: 'V', price: 400, paidAmount: 400 })), logged(job({ paidAmount: 600 }))],
    steps: [{ step: 'void', job: 'V', at: '2026-10-06' }, { step: 'carry', from: 'V', amount: 400, at: '2026-10-06', id: 'c1' },
      { step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 300, keptIn: 300, owedBack: 300, ar: 0 } },
  { name: 'gift_card_only', about: 'paid by gift card alone, a 300 note: no cash to keep; A/R is left in credit by the card (left to r6, stated as it is today)',
    book: [job({ paidAmount: 0, paidAt: undefined, giftCardDiscount: 1000 })], steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 0, keptIn: 0 } },
  { name: 'kwd', about: 'KWD (3 places): 100.125 paid, a 30.25 note: paid 69.875 to the fils, 30.25 kept (the journal invoice row rounds a KWD price to 2 places, so its A/R shows 0.003: #3122, not this rule)',
    settings: KWD, book: [logged(job({ price: 100.125, paidAmount: 100.125 }))], steps: [{ step: 'note', amount: 30.25, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 69.875, keptIn: 30.25, owedBack: 30.25, journalCash: 100.125 } },
  { name: 'jpy_on_top', about: 'JPY (0 places), 10% on top: 11006 received, a 3000.5 note (issued as 3001: a note is kept in whole yen since Dec 21): paid and kept land on whole yen and add to 11006. The bill holds a half yen (11005.5), so the A/R shows 1: the 0-place fraction class (I5d), not this rule',
    settings: JPY_ON_TOP, book: [logged(job({ price: 10005, paidAmount: 11006 }))], steps: [{ step: 'note', amount: 3000.5, at: '2026-11-10', id: 'CN1' }],
    expect: { journalCash: 11006, sumPaidKept: 11006, wholePaid: true } },
  { name: 'jpy_fraction_paid', about: 'JPY on top, a paid that already holds a fraction (11005.5 from the sheet), a 3000 note: the lowering is whole yen (3300, one log row the journal takes), paid stays 7705.5, October is not restated and November nets to 0. The half yen between the journal (11006) and the cash flow (11005.5) is there with no note at all: a 0-place currency holding a fraction (fuzz class I5d, its own fix), stated as cashGap',
    settings: JPY_ON_TOP, book: [logged(job({ price: 10005, paidAmount: 11005.5 }))], steps: [{ step: 'note', amount: 3000, at: '2026-11-10', id: 'CN1' }],
    cashGap: 0.5, expect: { paid: 7705.5, keptIn: 3300, journalCash: 11006, cashFlowTotal: 11005.5 } },
  { name: 'customer_currency', about: 'a SAR shop, a customer billed in KWD (3 places): the job\'s places are the customer\'s, paid 69.875',
    clients: [{ id: 'c1', name: 'C', currency: 'KWD' }], book: [logged(job({ clientId: 'c1', price: 100.125, paidAmount: 100.125 }))],
    steps: [{ step: 'note', amount: 30.25, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 69.875, keptIn: 30.25, owedBack: 30.25 } },
  { name: 'existing_kept', about: 'already 50 kept above the bill (manual), then a 300 note: both receipts stand, 350 owed back',
    book: [Object.assign(logged(job()), { overpaid: { receipts: [{ key: 'manual:m1', at: '2026-10-05', amount: 50, method: 'cash' }], refunds: [] } })],
    steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }],
    expect: { paid: 700, keptIn: 350, owedBack: 350, ar: 0 } },
  { name: 'refund_then_void', about: 'below_paid, the 300 refunded, then the invoice voided: 700 owed back, cash 700 in the journal and the cash flow',
    book: [logged(job())],
    steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }, { step: 'refund', amount: 300, at: '2026-11-11' }, { step: 'void', at: '2026-11-12' }],
    expect: { voided: true, owedBack: 700, journalCash: 700, cashFlowTotal: 700 } },
  { name: 'refund_then_full_credit', about: 'below_paid, the 300 refunded, then the rest credited: credited in full, 700 owed back, cash 700',
    book: [logged(job())],
    steps: [{ step: 'note', amount: 300, at: '2026-11-10', id: 'CN1' }, { step: 'refund', amount: 300, at: '2026-11-11' }, { step: 'note', amount: 'room', at: '2026-11-12', id: 'CN2' }],
    expect: { creditedInFull: true, owedBack: 700, journalCash: 700, cashFlowTotal: 700 } },
];

function build() {
  const vectors = CASES.map((c) => {
    const after = run(c);
    const end = after[after.length - 1];
    for (const [k, want] of Object.entries(c.expect)) {
      const got = k === 'sumPaidKept' ? r3(end.paid + end.keptIn) : k === 'wholePaid' ? Number.isInteger(end.paid) : end[k];
      if (got !== want) throw new Error(`${c.name}: ${k} is ${JSON.stringify(got)}, the rule says ${JSON.stringify(want)}`);
    }
    // The journal's cash always equals the cash flow's, and Customer Credit is what is owed back (whole book).
    for (const s of after) {
      if (Math.abs(s.journalCash - s.cashFlowTotal - (c.cashGap || 0)) > 0.0005) throw new Error(`${c.name}: cash flow ${s.cashFlowTotal} ≠ journal cash ${s.journalCash}`);
    }
    return { name: c.name, about: c.about, ...(c.cashGap ? { cashGap: c.cashGap } : {}), settings: c.settings === null ? null : (c.settings || SAR), clients: c.clients || [], book: c.book, steps: c.steps, after };
  });
  return {
    about: 'A CREDIT NOTE ON A PAID JOB (money fuzz r2, #3191). Written by scripts/write-credit-note-paid-vectors.js from lib/invoice-reversal.js, '
      + 'lib/order-payment.js, lib/journal-rows.js and lib/cash-flow.js; do not edit by hand. Each case is a story of steps (note, refund, void) on a small book; '
      + '`after` is job A after each step: paid, keptIn (order.overpaid receipts) and keptKeys, keptRefunded, owedBack, creditedInFull, voided, '
      + 'and for the whole book the journal\'s A/R, Customer Credit and Cash / Bank, and the cash flow per month and in total (always the journal\'s cash, less a case\'s stated cashGap). '
      + 'A note step with amount "room" credits what is left (creditRoom); `void` voids job A, or `job`; `carry` carries `amount` from the voided job `from` onto A. '
      + 'Notes are issued at <at>T09:00:00.000Z, with the case\'s settings (null: none), the book, the clients and the job\'s currency places (`digits`), as the desktop issues them.',
    vectors,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('credit-note-paid-vectors.json is stale: run node scripts/write-credit-note-paid-vectors.js'); process.exit(1); }
  console.log('credit-note-paid vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
