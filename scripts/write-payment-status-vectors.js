#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for lib/order-payment.js statusOf: a job is paid when what was paid (cash, a gift card,
 * a carry) is within HALF a minor unit of the job's currency of what is due (#3142 review). The sums are
 * floats, so a job paid in full could come out 6e-14 short and read "partial". A whole cent (a fils, a
 * yen) still owed is still partial. The Mac and the iPhone replay these.
 *
 *   node scripts/write-payment-status-vectors.js          write test/fixtures/payment-status-vectors.json
 *   node scripts/write-payment-status-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
const P = require('../lib/order-payment.js');
const M = require('../lib/order-money.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'payment-status-vectors.json');
const tax = (mode) => ({ name: 'VAT', mode, registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] });

// `strictWas`: what the old strict comparison (paid >= due) answered, so a port can see which cases moved.
const CASES = [
  { name: 'SAR 453 + 15% with a 23 credit note, paid 494.50 in full: paid (strictly it was 6e-14 short, partial)',
    job: { price: 453, paidAmount: 494.5, creditNotes: [{ amount: 23, date: '2026-12-01' }] }, tax: 'exclusive', status: 'paid', strictWas: 'partial' },
  { name: 'SAR 1670.94 with a 167.09 gift card, paid 1503.85: paid (strictly it was float-short, partial)',
    job: { price: 1670.94, paidAmount: 1503.85, giftCardDiscount: 167.09 }, status: 'paid', strictWas: 'partial' },
  { name: 'SAR 100, paid 99.99: one halala still owed, partial',
    job: { price: 100, paidAmount: 99.99 }, status: 'partial', strictWas: 'partial' },
  { name: 'SAR 100, paid 100: paid',
    job: { price: 100, paidAmount: 100 }, status: 'paid', strictWas: 'paid' },
  { name: 'SAR 100, paid 0: unpaid',
    job: { price: 100, paidAmount: 0 }, status: 'unpaid', strictWas: 'unpaid' },
  { name: 'SAR 100 + 15%, paid 114.99: one halala of the tax still owed, partial',
    job: { price: 100, paidAmount: 114.99 }, tax: 'exclusive', status: 'partial', strictWas: 'partial' },
  { name: 'KWD 10.000, paid 9.999: one fils still owed, partial (half a fils, not half a cent)',
    job: { price: 10, paidAmount: 9.999, currency: 'KWD' }, status: 'partial', strictWas: 'partial' },
  { name: 'KWD 10.000, paid 10.000: paid',
    job: { price: 10, paidAmount: 10, currency: 'KWD' }, status: 'paid', strictWas: 'paid' },
  { name: 'JPY 2967 + 15% is 3412.05 unrounded, paid the ¥3412 shown: paid (strictly partial, and the 0.05 yen could never be paid)',
    job: { price: 2967, paidAmount: 3412, currency: 'JPY' }, tax: 'exclusive', status: 'paid', strictWas: 'partial' },
  { name: 'JPY 4 + 15% is 4.60, paid 4: more than half a yen still owed, partial',
    job: { price: 4, paidAmount: 4, currency: 'JPY' }, tax: 'exclusive', status: 'partial', strictWas: 'partial' },
  { name: 'JPY 1870 + 15% is 2150.50, paid 2150: EXACTLY half a yen short is still partial (it shows as 2151 owed)',
    job: { price: 1870, paidAmount: 2150, currency: 'JPY' }, tax: 'exclusive', status: 'partial', strictWas: 'partial' },
  { name: 'JPY 100.49 due (87.38 + 15%), paid 100: paid, and nothing is owed: no 0.49 balance, pay link or cash cap (#3145 review)',
    job: { price: 87.38, paidAmount: 100, currency: 'JPY' }, tax: 'exclusive', status: 'paid', strictWas: 'partial' },
  { name: 'a SAR shop, a KWD customer, a job with no currency of its own (so in KWD, the customer\'s): 1000.345 with 200 carried in KWD from a voided job and 800.345 paid: paid, nothing owed. Worked in the shop\'s SAR instead (no clients passed) the carry is ignored and 200 is owed (#3147 review)',
    job: { price: 1000.345, paidAmount: 800.345, clientId: 'C1' }, shop: 'SAR', clients: [{ id: 'C1', name: 'Kuwait buyer', currency: 'KWD' }], carry: 200,
    status: 'paid', strictWas: 'paid' },
  { name: '#3156 review: JPY 1366.1 with a 136.6 gift card, paid 1229: exactly half a yen short (float sums 0.4999999999999), partial, and owed 0.5 everywhere (it read partial with nothing owed, out of Owing with no pay link)',
    job: { price: 1366.1, paidAmount: 1229, giftCardDiscount: 136.6, currency: 'JPY' }, status: 'partial', strictWas: 'partial' },
  { name: '#3156 review: SAR 100, paid 99.9954: 0.0046 short rounds to half a halala, partial, and owed 0.005 everywhere (it read paid with owed 0 but 0.005 owed now)',
    job: { price: 100, paidAmount: 99.9954 }, status: 'partial', strictWas: 'partial' },
  { name: 'JPY 1000, paid 999: one yen still owed, partial',
    job: { price: 1000, paidAmount: 999, currency: 'JPY' }, status: 'partial', strictWas: 'partial' },
];

function run(c) {
  const job = Object.assign({ id: 'J', paidGross: true, status: 'completed', date: '2026-12-01' }, JSON.parse(JSON.stringify(c.job)));
  const settings = { currency: c.shop || job.currency || 'SAR', tax: c.tax ? tax(c.tax) : undefined };
  const clients = c.clients || [];
  const book = [job];
  if (c.carry) {
    // A voided job of the same customer, its money carried onto this one (carryAfterVoid), the book holding both.
    const donor = { id: 'V1', price: c.carry, paidAmount: c.carry, paidGross: true, status: 'completed', date: '2026-11-20', clientId: job.clientId,
      voidedAt: '2026-11-25T10:00:00Z', paidAtVoid: c.carry };
    book.push(donor);
    const k = P.carryAfterVoid(donor, job, { id: 'carry_1', amount: c.carry, at: '2026-12-02' }, { settings, clients, orders: book });
    if (k.refused) throw new Error(`${c.name}: the carry was refused (${k.refused})`);
  }
  const ctx = { settings, clients, orders: book };
  const status = P.statusOf(job, ctx);
  if (status !== c.status) throw new Error(`${c.name}: ${status}, the case is for ${c.status}`);
  // The old rule, to show which cases moved: the same sums, compared strictly.
  const raw = P.cashDueRaw(job, ctx);
  const due = Math.max(0, raw.gross - raw.credited);
  const paid = (+job.paidAmount || 0) + (+job.giftCardDiscount || 0) + raw.carried;
  const strict = due <= 0 ? 'paid' : paid <= 0 ? 'unpaid' : paid >= due ? 'paid' : 'partial';
  if (strict !== c.strictWas) throw new Error(`${c.name}: strictly ${strict}, the case says ${c.strictWas}`);
  const m3 = (n) => Math.round(n * 1000) / 1000;
  const out = { status, owed: m3(M.orderOwedRaw(job, ctx)), owedNow: P.manualCap(job, ctx).owedNow };
  if (status === 'paid' && (out.owed !== 0 || out.owedNow !== 0)) throw new Error(`${c.name}: paid, yet ${out.owed} owed / ${out.owedNow} owed now`);
  if (status === 'partial' && !(out.owed > 0 && out.owedNow > 0)) throw new Error(`${c.name}: partial, yet ${out.owed} owed / ${out.owedNow} owed now`);
  if (Math.abs(out.owed - out.owedNow) > 1e-9) throw new Error(`${c.name}: owed ${out.owed} and owed now ${out.owedNow} disagree`);
  if (c.clients) {
    // Without the customers (the desktop before #3147's review): the job is read in the shop's currency.
    const bare = { settings, orders: book };
    out.withoutClients = { status: P.statusOf(job, bare), owed: m3(M.orderOwedRaw(job, bare)) };
  }
  return out;
}

function build() {
  return {
    about: 'lib/order-payment.js statusOf, #3142 review: paid when cash + gift card + carry reaches what is due (the bill, tax on top when `tax` is "exclusive" at 15%, less credit notes) to LESS than half a minor unit of the job\'s currency (SAR 0.005, KWD 0.0005, JPY 0.5); exactly half short is partial. `job` is the job (paidGross true, status completed; SAR unless `currency` is given), `status` the answer. `strictWas` is what the old strict comparison answered, so a port can see which cases moved. `owed` is lib/order-money.js orderOwedRaw and `owedNow` lib/order-payment.js manualCap: under half a unit is 0 in both, so a paid job owes nothing anywhere. `shop` is the shop\'s currency and `clients` the customers passed in ctx: a job with no `currency` is in its customer\'s; `withoutClients` is the answer when they are not passed. `carry` builds a voided job V1 of the same customer, that much paid, and carries it onto the job (carryAfterVoid). Written by scripts/write-payment-status-vectors.js.',
    vectors: CASES.map((c) => Object.assign({ name: c.name, job: c.job, currency: c.job.currency || c.shop || 'SAR', shop: c.shop || c.job.currency || 'SAR',
      clients: c.clients || [], carry: c.carry || 0, tax: c.tax || null, strictWas: c.strictWas }, run(c))),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/payment-status-vectors.json is not what the rule says: run node scripts/write-payment-status-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote', path.relative(path.join(__dirname, '..'), OUT));
}
