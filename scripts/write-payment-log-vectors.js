#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for #3108 phase 2 (#54): PAYMENTS AS DATED FACTS. The journal (lib/journal-rows.js) and
 * the cash flow (lib/cash-flow.js) book each entry of a job's payment log (lib/order-payment.js
 * paymentLogFor) on its own day, wherever the log is the whole story (journal-rows paymentLogRows: it
 * adds up to what the job holds, at the job's digits). A LOWERING is its own entry on the day it was
 * made: Clear payment (`why: 'cleared'`), a payment taken back (`lowered`), a price cut below what was
 * paid (`price_cut`, the difference kept as owed back the same day). Where the log is not the whole story
 * (`mismatch`), the rule before: one row for the cash on paidAt.
 *
 * For every story the generator asserts: the journal balances on EVERY day; every row dated before the
 * story's correction day is exactly what it was before the correction (nothing exported is restated);
 * and the cash flow's earlier months are what they were. KWD (3 digits) and JPY (0) are covered.
 *
 *   node scripts/write-payment-log-vectors.js          write test/fixtures/payment-log-vectors.json
 *   node scripts/write-payment-log-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/business-scope.js');
require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
require('../lib/invoice-reversal.js');
const { journalRowsFor } = require('../lib/journal-rows.js');
const { cashFlow } = require('../lib/cash-flow.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'payment-log-vectors.json');

const settingsFor = (cur) => ({ currency: cur });
const ctxAt = (job, book, today) => ({ today, settings: settingsFor(job.currency || 'SAR'), clients: [], orders: book });

function job(over) {
  return Object.assign({ id: 'J', price: 1000, status: 'completed', date: '2026-10-01', paidGross: true, paidAmount: 0, paymentStatus: 'unpaid',
    statusHistory: [{ status: 'completed', at: '2026-10-01' }] }, over || {});
}
function pay(o, book, amount, paidAt, today) {
  const r = P.recordPayment(o, { amount, method: 'cash', paidAt }, ctxAt(o, book, today || paidAt));
  if (r.refused) throw new Error('pay refused: ' + r.refused);
}
const rowsOf = (o, book) => journalRowsFor(o, { orders: book, settings: settingsFor(o.currency || 'SAR'), clients: [], currency: o.currency || 'SAR' })
  .map((r) => ({ date: r[0], kind: r[2], desc: r[3], account: r[4], debit: +r[5] || 0, credit: +r[6] || 0 }));
const flowOf = (o) => cashFlow({ orders: [o], expenses: [], endMonth: '2026-12', months: 3, settings: settingsFor(o.currency || 'SAR') },
  { revenueOf: (x) => +x.price, countsForBusiness: () => true, toBase: (n) => n })
  .rows.map((m) => ({ month: m.month, collected: +m.collected.toFixed(3), paidOut: +m.paidOut.toFixed(3) }));

const STORIES = [
  { name: 'partial payments across months: 400 on 10 Oct, the rest (to 1000) on 20 Nov',
    setup: (o, b) => { pay(o, b, 400, '2026-10-10'); }, on: '2026-11-20',
    act: (o, b) => pay(o, b, 1000, '2026-11-20') },
  { name: 'cleared: 400 on 10 Oct, 1000 by 20 Nov, Clear payment on 8 Dec; October and November stay',
    setup: (o, b) => { pay(o, b, 400, '2026-10-10'); pay(o, b, 1000, '2026-11-20'); }, on: '2026-12-08',
    act: (o, b) => { const r = P.clearPayment(o, ctxAt(o, b, '2026-12-08')); if (r.refused) throw new Error(r.refused); } },
  { name: 'lowered: 1000 on 20 Nov, the sheet saves 700 (dated 20 Nov) on 8 Dec; the 300 comes off on 8 Dec',
    setup: (o, b) => { pay(o, b, 1000, '2026-11-20'); }, on: '2026-12-08',
    act: (o, b) => pay(o, b, 700, '2026-11-20', '2026-12-08') },
  { name: 'price cut below paid: 1000 on 20 Nov, price cut to 800 on 8 Dec, 200 kept as owed back that day',
    setup: (o, b) => { pay(o, b, 1000, '2026-11-20'); }, on: '2026-12-08',
    act: (o, b) => {
      o.price = 800;
      const c = Object.assign(ctxAt(o, b, '2026-12-08'), { overpaidWrites: true });
      const r = P.resolvePaidAboveBill(o, { amount: 1000, method: 'cash', paidAt: '2026-11-20', key: 'manual:cut:1000', excess: 200 }, 'keep', c);
      if (r.refused) throw new Error('cut refused: ' + r.refused);
    } },
  { name: 'void after partial payments: 400 Oct, 1000 by Nov, voided 8 Dec; the payments keep their days',
    setup: (o, b) => { pay(o, b, 400, '2026-10-10'); pay(o, b, 1000, '2026-11-20'); }, on: '2026-12-08',
    act: (o) => { o.voidedAt = '2026-12-08'; o.paidAtVoid = o.paidAmount; o.paidAtVoidAt = o.paidAt; } },
  { name: 'mismatch: a path that sets paidAmount without the log; the rule before (one row on paidAt)',
    setup: (o, b) => { pay(o, b, 400, '2026-10-10'); }, on: '2026-11-20',
    act: (o) => { o.paidAmount = 900; o.paidAt = '2026-11-20'; }, fallback: true },
  { name: 'KWD (3 digits): 5.125 on 10 Oct, 10.355 by 20 Nov, cleared 8 Dec',
    job: { currency: 'KWD', price: 10.355 },
    setup: (o, b) => { pay(o, b, 5.125, '2026-10-10'); pay(o, b, 10.355, '2026-11-20'); }, on: '2026-12-08',
    act: (o, b) => { const r = P.clearPayment(o, ctxAt(o, b, '2026-12-08')); if (r.refused) throw new Error(r.refused); } },
  { name: 'JPY (no minor unit): 300 on 10 Oct, 1000 by 20 Nov, lowered to 800 on 8 Dec',
    job: { currency: 'JPY', price: 1000 },
    setup: (o, b) => { pay(o, b, 300, '2026-10-10'); pay(o, b, 1000, '2026-11-20'); }, on: '2026-12-08',
    act: (o, b) => pay(o, b, 800, '2026-11-20', '2026-12-08') },
  // A voided job's whole log is read even when it nets to 0 (#3181 review 2): the void never takes a past
  // month's payment or clearing away (the Mac's CashFlow port replays these, #129).
  { name: 'void after a cleared payment: 400 on 10 Oct cleared on 20 Nov, voided 8 Dec; October in, November out',
    setup: (o, b) => { pay(o, b, 400, '2026-10-10'); const r = P.clearPayment(o, ctxAt(o, b, '2026-11-20')); if (r.refused) throw new Error(r.refused); },
    on: '2026-12-08',
    act: (o) => { o.voidedAt = '2026-12-08'; o.paidAtVoid = o.paidAmount; o.paidAtVoidAt = o.paidAt || null; } },
  { name: 'void after a lowering: 1000 on 20 Oct, lowered to 600 on 20 Nov, voided 8 Dec',
    setup: (o, b) => { pay(o, b, 1000, '2026-10-20'); pay(o, b, 600, '2026-10-20', '2026-11-20'); }, on: '2026-12-08',
    act: (o) => { o.voidedAt = '2026-12-08'; o.paidAtVoid = o.paidAmount; o.paidAtVoidAt = o.paidAt; } },
  { name: 'void whose log does not add up (paidAmount set by hand): the rule before, one row on paidAtVoidAt',
    setup: (o, b) => { pay(o, b, 400, '2026-10-10'); }, on: '2026-12-08',
    act: (o) => { o.paidAmount = 900; o.paidAt = '2026-11-20'; o.voidedAt = '2026-12-08'; o.paidAtVoid = 900; o.paidAtVoidAt = '2026-11-20'; },
    fallback: true, fallbackVoid: true },
];

function balancedByDay(rows, name) {
  const days = new Map();
  for (const r of rows) days.set(r.date, (days.get(r.date) || 0) + r.debit - r.credit);
  for (const [d, net] of days) if (Math.abs(net) > 0.0005) throw new Error(`${name}: ${d} does not balance (${net})`);
}

function run(s) {
  const o = job(s.job);
  const book = [o];
  s.setup(o, book);
  const before = rowsOf(o, book);
  const flowBefore = flowOf(o);
  s.act(o, book);
  const rows = rowsOf(o, book);
  balancedByDay(rows, s.name);
  // Every MONEY row (payments, owed back, refunds, voids, transfers). The invoice row is the job's price
  // as it is now (a price edit restates it on the invoice's day): a separate ticket, not a payment.
  const earlier = (rs) => JSON.stringify(rs.filter((r) => r.date < s.on && r.kind !== 'Invoice'));
  if (s.fallback) {
    // The rule before, exactly: one payment row for the cash, on paidAt.
    const pr = rows.filter((r) => r.kind === 'Payment');
    if (P.paymentLogFor(o) || (!s.fallbackVoid && (pr.length !== 2 || pr[0].date !== o.paidAt || pr[0].debit !== o.paidAmount))) throw new Error(s.name + ': not the rule before');
  } else if (earlier(rows) !== earlier(before)) throw new Error(`${s.name}: a day before ${s.on} was restated:\n${earlier(before)}\n${earlier(rows)}`);
  const flow = flowOf(o);
  const month = s.on.slice(0, 7);
  const earlierFlow = (f) => JSON.stringify(f.filter((m) => m.month < month));
  if (!s.fallback && earlierFlow(flow) !== earlierFlow(flowBefore)) throw new Error(`${s.name}: cash flow before ${month} moved`);
  return {
    name: s.name,
    currency: o.currency || 'SAR',
    correctionDay: s.on,
    job: { price: o.price, paidAmount: o.paidAmount, paymentLog: o.paymentLog || null },
    // The whole job as it stands, for a port that reads the cash flow from the record (the Mac's CashFlow).
    record: JSON.parse(JSON.stringify(o)),
    logUsed: !!(P.paymentLogFor(o)),
    paymentRows: rows.filter((r) => r.kind === 'Payment').map((r) => [r.date, r.desc, r.account, r.debit, r.credit]),
    cashFlow: flow,
  };
}

const vectors = { _about: 'scripts/write-payment-log-vectors.js: #3108 phase 2, payments as dated facts. The Mac and iPhone ports book the same rows and months.', stories: STORIES.map(run) };
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/payment-log-vectors.json is not what the rule says: run node scripts/write-payment-log-vectors.js'); process.exit(1); }
  console.log('payment-log vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/payment-log-vectors.json');
}
