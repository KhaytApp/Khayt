#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/overdue-invoices-vectors.json from lib/receivables.js pastPaymentDate.
 *
 * Every expected answer is lib's, never typed by hand: run this after changing the rule, and the
 * apps that port it (the Mac's KhaytCore.PastPaymentDate, later the desktop's count and the phone's)
 * are held to the new answers. test/overdue-invoices-vectors.test.js refuses a stale file.
 *
 *   node scripts/overdue-invoices-vectors.js
 */
const fs = require('fs');
const path = require('path');
require('../lib/payment-plan.js');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment']) require(`../lib/${f}.js`);
const R = require('../lib/receivables.js');

const TODAY = '2026-12-14';
const now = () => new Date(TODAY + 'T12:00:00');
const SAR = { settings: { currency: 'SAR' }, clients: [] };

// [name, order, owed (job's own currency), client or null, today?]
const CASES = [
  ['no terms: booked 4 days ago, unpaid', { id: 'a1', status: 'printing', date: '2026-12-10', price: 100 }, 100, null],
  ['no terms: booked today is due today, not past', { id: 'a2', status: 'pending', date: TODAY, price: 100 }, 100, null],
  ['no terms: booked yesterday is past', { id: 'a3', status: 'pending', date: '2026-12-13', price: 100 }, 100, null],
  ['delivered, unpaid, past its invoice date', { id: 'a4', status: 'delivered', date: '2026-11-01', price: 640 }, 640, null],
  ['delivery date ahead does not matter: payment is due on receipt', { id: 'a5', status: 'pending', date: '2026-12-01', dueDate: '2026-12-30', price: 50 }, 50, null],
  ['delivery date past does not matter once paid', { id: 'a6', status: 'printing', date: '2026-12-01', dueDate: '2026-12-05', price: 50, paidAmount: 50 }, 0, null],
  ['net 30: due on day 30 is not past', { id: 't1', status: 'delivered', date: '2026-11-14', price: 300, clientId: 'c30' }, 300, { id: 'c30', paymentTermsDays: 30 }],
  ['net 30: day 31 is past', { id: 't2', status: 'delivered', date: '2026-11-13', price: 300, clientId: 'c30' }, 300, { id: 'c30', paymentTermsDays: 30 }],
  ['terms typed as a string of digits', { id: 't3', status: 'delivered', date: '2026-11-20', price: 300, clientId: 'c15' }, 300, { id: 'c15', paymentTermsDays: '15' }],
  ['terms of 0 are due on receipt', { id: 't4', status: 'delivered', date: '2026-12-10', price: 300, clientId: 'c0' }, 300, { id: 'c0', paymentTermsDays: 0 }],
  ['an accepted quote is invoiced on acceptance', { id: 't5', status: 'pending', date: '2026-11-01', quoteAcceptedAt: '2026-12-10', price: 300, clientId: 'c7' }, 300, { id: 'c7', paymentTermsDays: 7 }],
  ['only a timestamp to date it by', { id: 't6', status: 'delivered', timestamp: '2026-12-01T09:00:00.000Z', price: 80 }, 80, null],
  ['no date at all is never past', { id: 't7', status: 'delivered', price: 80 }, 80, null],
  ['an unreadable date is never past', { id: 't8', status: 'delivered', date: 'soon', price: 80 }, 80, null],
  ['part paid still owes, so it is past', { id: 'p1', status: 'delivered', date: '2026-11-01', price: 1000, paidAmount: 400 }, 600, null],
  ['nothing owed is never past', { id: 'p2', status: 'delivered', date: '2026-11-01', price: 1000, paidAmount: 1000 }, 0, null],
  ['under half a fils owed is nothing', { id: 'p3', status: 'delivered', date: '2026-11-01', price: 1000 }, 0.004, null],
  ['a quote cannot owe', { id: 'q1', status: 'quote', date: '2026-11-01', price: 500 }, 500, null],
  ['a cancelled job cannot owe', { id: 'q2', status: 'cancelled', date: '2026-11-01', price: 500 }, 500, null],
  ['a voided invoice cannot owe', { id: 'q3', status: 'delivered', date: '2026-11-01', price: 500, voidedAt: '2026-11-05T10:00:00Z' }, 500, null],
  ['a job credited in full cannot owe', { id: 'q4', status: 'delivered', date: '2026-11-01', price: 500, creditedAt: '2026-11-05T10:00:00Z' }, 500, null],
  ['plan: an open row past its own date', { id: 'i1', status: 'pending', date: '2026-10-01', price: 1000,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-01' }, { id: 'r2', amount: 500, dueDate: '2027-01-01' }] }, 1000, null],
  ['plan: rows all ahead are not past, though the job is old', { id: 'i2', status: 'pending', date: '2026-10-01', price: 1000,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-20' }, { id: 'r2', amount: 500, dueDate: '2027-01-20' }] }, 1000, null],
  ['plan: the customer\'s terms are not added to a row\'s date', { id: 'i3', status: 'pending', date: '2026-10-01', price: 1000, clientId: 'c30',
    instalments: [{ id: 'r1', amount: 1000, dueDate: '2026-12-10' }] }, 1000, { id: 'c30', paymentTermsDays: 30 }],
  ['plan: the past row was paid through the plan', { id: 'i4', status: 'pending', date: '2026-10-01', price: 1000, paidAmount: 500,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-01', paid: true, paidAt: '2026-12-01' }, { id: 'r2', amount: 500, dueDate: '2027-01-01' }] }, 500, null],
  ['plan: money paid outside the plan settles the oldest row first', { id: 'i5', status: 'pending', date: '2026-10-01', price: 1000, paidAmount: 500,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-01' }, { id: 'r2', amount: 500, dueDate: '2027-01-01' }] }, 500, null],
  ['plan: part of the past row still open after outside money', { id: 'i6', status: 'pending', date: '2026-10-01', price: 1000, paidAmount: 300,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-01' }, { id: 'r2', amount: 500, dueDate: '2027-01-01' }] }, 700, null],
  ['plan: an undated row ages from the job\'s date', { id: 'i7', status: 'pending', date: '2026-12-01', price: 400,
    instalments: [{ id: 'r1', amount: 400, dueDate: '' }] }, 400, null],
  ['plan: an undated row on a job dated today is not past', { id: 'i8', status: 'pending', date: TODAY, price: 400,
    instalments: [{ id: 'r1', amount: 400 }] }, 400, null],
  ['plan with a deposit held (instalmentBase)', { id: 'i9', status: 'pending', date: '2026-10-01', price: 1200, paidAmount: 200, instalmentBase: 200,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-01' }, { id: 'r2', amount: 500, dueDate: '2027-01-01' }] }, 1000, null],
];

// Paid at the store, amount unknown, or reserved on the card, and not answered yet: never past, however old.
// A block of its own: `expect` is pastPaymentDate, `rows` what `aged` says of the job (one row per open
// instalment; `waits` the words it is shown with, `since` the moment the store says it was paid). The job stays in what is owed.
const WAITS = [
  ['paid at the store, amount unknown', { id: 'w1', status: 'delivered', date: '2026-08-01', price: 100, storePaidUnknown: true }, 100, null],
  ['the store said when it was paid', { id: 'w9', status: 'delivered', date: '2026-08-01', price: 100, storePaidUnknown: true, storePaidAt: '2026-08-01T10:00:00Z' }, 100, null],
  ['reserved on the card', { id: 'w2', status: 'delivered', date: '2026-08-01', price: 100, storePaidUnknown: true, storePaidReserved: true }, 100, null],
  ['with the customer\'s terms long over', { id: 'w3', status: 'delivered', date: '2026-08-01', price: 100, clientId: 'c30', storePaidUnknown: true }, 100, { id: 'c30', paymentTermsDays: 30 }],
  ['on a plan with a row past its date', { id: 'w4', status: 'pending', date: '2026-10-01', price: 1000, storePaidUnknown: true,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-01' }, { id: 'r2', amount: 500, dueDate: '2027-01-01' }] }, 1000, null],
  ['answered "it wasn\'t paid": the marks are gone, so it is past', { id: 'w5', status: 'delivered', date: '2026-08-01', price: 100 }, 100, null],
  ['answered with part of the money: the rest is past', { id: 'w6', status: 'delivered', date: '2026-08-01', price: 100, paidAmount: 40, storePaidUnknown: true }, 60, null],
  ['a state of the store without the wait changes nothing', { id: 'w7', status: 'delivered', date: '2026-08-01', price: 100, storePaymentState: 'partly_paid' }, 100, null],
  ['a mark that is not true is no wait', { id: 'w8', status: 'delivered', date: '2026-08-01', price: 100, storePaidUnknown: 'yes' }, 100, null],
];
const storeWaits = WAITS.map(([name, order, owed, client]) => {
  const ctx = Object.assign({}, SAR, { clients: client ? [client] : [], orders: [order], now: now() });
  return { name, today: TODAY, order, owed, client, places: 2, expect: R.pastPaymentDate(order, owed, client, now(), ctx),
           rows: R.aged([order], ctx).rows.map((r) => ({ owed: r.owed, days: r.days, bucket: r.bucket, overdue: r.overdue, waits: r.waits || '', since: r.since || '' })) };
});

const vectors = CASES.map(([name, order, owed, client]) => {
  const ctx = Object.assign({}, SAR, { clients: client ? [client] : [], orders: [order] });
  return { name, today: TODAY, order, owed, client, places: 2,
           expect: R.pastPaymentDate(order, owed, client, now(), ctx) };
});

const out = {
  about: 'lib/receivables.js pastPaymentDate(order, owed, client, today): is this job PAST ITS PAYMENT DATE — unpaid and past due, the one definition every app\'s overdue count reads. `owed` is what the job still owes in its OWN currency (the caller\'s money rule); `client` the customer it is billed to, or null; `places` the currency\'s decimals (a plan\'s rows are judged at them). Past: work that can owe (not a quote, cancelled, voided or credited), owing more than 0.005, and today after the invoice date plus the customer\'s terms; on an instalment plan, an open row (after money paid outside the plan settles the oldest first) past ITS own date. Due today is not past. Not the payment-reminder queue and not delivery lateness. `storeWaits`: jobs whose payment at the store nobody has answered yet: never past, however old; `rows` is what aged() says. Generated by scripts/overdue-invoices-vectors.js: do not edit by hand.',
  vectors,
  storeWaits,
};
const file = path.join(__dirname, '..', 'test', 'fixtures', 'overdue-invoices-vectors.json');
const text = JSON.stringify(out, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (have !== text) { console.error('overdue-invoices-vectors.json is stale: run node scripts/overdue-invoices-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(file, text);
  console.log(`${vectors.length} vectors, ${vectors.filter((v) => v.expect).length} past`);
}
