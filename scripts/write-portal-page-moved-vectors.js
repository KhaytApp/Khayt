#!/usr/bin/env node
/*
 * Writes test/fixtures/portal-page-moved-vectors.json: did a phone's change move the page the customer
 * sees? A phone publishes nothing itself. The computer that takes its change publishes the page again
 * when lib/portal-refresh.js pageOf(before) and pageOf(after) differ. `page` is what matters of the page
 * afterwards: paid, the balance asked for, the status and the amount the cloud matches a payment against.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'part-from-print-file', 'cloud-plans', 'portal-trial', 'payment-terms', 'invoice-document']) require(`../lib/${f}.js`);
const R = require('../lib/portal-refresh.js');
const ctx = { settings: { currency: 'SAR', cloud: { enabled: true, shopId: 'shop1' } }, clients: [], orders: [], shopName: 'Khayt', shopAddress: '', today: '2026-12-24', now: Date.parse('2026-12-24T09:00:00Z') };
const job = (x) => JSON.parse(JSON.stringify({ id: 'J', status: 'pending', price: 100, paidAmount: 0, paymentStatus: 'unpaid', currency: 'SAR', date: '2026-12-20', cloudPublished: true, trackingToken: 'tok1', ...x }));
const wait = { storePaidUnknown: true };
const paid = { paidAmount: 100, paymentStatus: 'paid' };
const V = (why, before, after) => {
  const b = job(before), a = job(after), req = R.requestFor(a, ctx);
  return { why, before: b, after: a, want: { moved: !!req && R.pageOf(a, ctx) !== R.pageOf(b, ctx),
    page: req ? { status: req.payload.status, paid: req.payload.paid, balanceDue: req.payload.balanceDue || null, due: req.due ? req.due.minor : null } : null } };
};
const vectors = [
  V('it wasn\'t paid at the store: the page asks for the balance', wait, {}),
  V('reserved at the store, then not collected', { ...wait, storePaidReserved: true }, {}),
  V('the payment is recorded', {}, paid),
  V('the store\'s payment is recorded', wait, paid),
  V('part of it is recorded', {}, { paidAmount: 40, paymentStatus: 'partial' }),
  V('the status moves', {}, { status: 'printing' }),
  V('the price changes', {}, { price: 120 }),
  V('a note for the shop alone: the page is the same', {}, { notes: 'call first' }),
  V('nothing the page shows: a newer version of the job', { rev: 3 }, { rev: 4, updatedAt: '2026-12-24T09:00:00.000Z' }),
  V('not published', { cloudPublished: false }, { cloudPublished: false, ...paid }),
  V('no link to publish it under', { trackingToken: '' }, { trackingToken: '', ...paid }),
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'portal-page-moved-vectors.json'),
  JSON.stringify({ about: 'See scripts/write-portal-page-moved-vectors.js', ctx, vectors }, null, 1) + '\n');
console.log(vectors.map((v) => `${v.want.moved} ${JSON.stringify(v.want.page)} ${v.why}`).join('\n'));
