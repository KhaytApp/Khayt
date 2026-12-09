#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/portal-overpaid-same-currency-vectors.json: what a portal payment does on the
 * Mac while only the SAME-CURRENCY part of overpaidWrites is on (#3160 review, Dev Hub option A).
 * Each story says the ctx.overpaidWrites the rule must be run with (true when the payment names no
 * currency or the job's own, false for another currency) and what lib/portal-owner.js then writes.
 * The Mac replays every story through engine.portalRecordPayment(overpaidWrites: false,
 * overpaidSameCurrency: true) and must write the same job.
 *   node scripts/write-portal-overpaid-same-currency-vectors.js
 */
const fs = require('fs');
const path = require('path');
global.KhaytCurrencies = require('../lib/currencies.js');
global.KhaytOrderMoney = require('../lib/order-money.js');
global.KhaytOrderPayment = require('../lib/order-payment.js');
const PO = require('../lib/portal-owner.js');

const job = (o) => Object.assign({ id: 'J1', project: 'Lamp', price: 1000, paidAmount: 0, paidGross: true,
  status: 'completed', date: '2026-12-01', currency: 'SAR' }, o || {});
const item = (p) => [{ token: 'pub_1', payment: Object.assign({ status: 'paid', ref: 'mf_1', at: 1765180800000 }, p) }];

const CASES = [
  { name: 'same currency, above the bill: what the job owes goes on it, the rest is kept as owed back',
    job: job(), items: item({ amount: '1150', currency: 'SAR' }), overpaidWrites: true },
  { name: 'no currency named, above the bill: read as the job\'s own, the excess kept as owed back',
    job: job(), items: item({ amount: '1150' }), overpaidWrites: true },
  { name: 'within the bill: recorded as before, nothing owed back',
    job: job({ paidAmount: 400 }), items: item({ amount: '600', currency: 'SAR' }), overpaidWrites: true },
  { name: 'another currency (USD on a SAR job): unchanged from main, until the mismatch screens ship',
    job: job(), items: item({ amount: '300', currency: 'USD' }), overpaidWrites: false },
  { name: 'the same payment confirmed twice: recorded once, the second changes nothing',
    job: job(), items: item({ amount: '1150', currency: 'SAR' }), overpaidWrites: true, twice: true },
];

const vectors = CASES.map((c) => {
  const order = JSON.parse(JSON.stringify(c.job));
  const ctx = { today: '2026-12-08', settings: { currency: 'SAR' }, clients: [], orders: [order], overpaidWrites: c.overpaidWrites };
  const r = PO.recordPortalPayment(c.items, 'pub_1', order, ctx);
  let second = null;
  if (c.twice) {
    const before = JSON.stringify(order);
    second = PO.recordPortalPayment(c.items, 'pub_1', order, ctx);
    if (JSON.stringify(order) !== before) throw new Error(`${c.name}: the second confirmation changed the job`);
  }
  const owedBack = global.KhaytOrderPayment.owedBackOf(order, [order], ctx);
  return { name: c.name, job: c.job, items: c.items, overpaidWrites: c.overpaidWrites, twice: !!c.twice,
    outcome: r.outcome, secondOutcome: second ? second.outcome : null,
    paidAfter: order.paidAmount, owedBack, after: order };
});
const file = path.join(__dirname, '..', 'test', 'fixtures', 'portal-overpaid-same-currency-vectors.json');
fs.writeFileSync(file, JSON.stringify({ about: 'A portal payment on the Mac while only the same-currency part of overpaidWrites is on (#3160 review). Written by scripts/write-portal-overpaid-same-currency-vectors.js.', vectors }, null, 2) + '\n');
console.log(vectors.map((v) => `${v.outcome}${v.secondOutcome ? '/' + v.secondOutcome : ''} paid ${v.paidAfter} owed ${v.owedBack} — ${v.name.slice(0, 50)}`).join('\n'));
