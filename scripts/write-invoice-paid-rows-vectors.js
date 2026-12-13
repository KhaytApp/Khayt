#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the printed invoice's Total / Credit notes / Paid / Balance due rows
 * (lib/invoice-document.js invoicePaidRows, UI review Dec 13, item A). The Mac prints the same invoice
 * from the same file through its engine, so a Swift reader of this fixture holds it to the same figures.
 *
 *   node scripts/write-invoice-paid-rows-vectors.js          write test/fixtures/invoice-paid-rows-vectors.json
 *   node scripts/write-invoice-paid-rows-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'order-payment']) {
  try { require(`../lib/${f}.js`); } catch (e) { /* optional in this runtime */ }
}
const D = require('../lib/invoice-document.js');
const T = require('../lib/tax.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'invoice-paid-rows-vectors.json');
const VAT15 = { currency: 'SAR', tax: { name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
const ON_TOP = { currency: 'SAR', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
const NONE = { currency: 'SAR' };
const job = (extra) => Object.assign({ id: 'A', status: 'completed', price: 1150, currency: 'SAR', date: '2026-12-01' }, extra);

// Each: the job, the book around it, the shop's settings, and what the rows must say (null: no rows).
const CASES = [
  { name: 'unpaid: Paid 0, all of it due', order: job({}), settings: VAT15, expect: { total: 1150, credited: 0, paid: 0, due: 1150 } },
  { name: 'part paid', order: job({ paidAmount: 400, paymentStatus: 'partial' }), settings: VAT15, expect: { total: 1150, credited: 0, paid: 400, due: 750 } },
  { name: 'paid in full: Balance due 0.00', order: job({ paidAmount: 1150, paymentStatus: 'paid' }), settings: VAT15, expect: { total: 1150, credited: 0, paid: 1150, due: 0 } },
  { name: 'a gift card counts as paid', order: job({ paidAmount: 1000, giftCardDiscount: 150, paymentStatus: 'paid' }), settings: VAT15, expect: { total: 1150, credited: 0, paid: 1150, due: 0 } },
  { name: 'paid above the bill: Paid stops at the total', order: job({ paidAmount: 1300, paymentStatus: 'paid' }), settings: VAT15, expect: { total: 1150, credited: 0, paid: 1150, due: 0 } },
  { name: 'a credit note: its own row, and Paid stops at what is left', order: job({ paidAmount: 1150, paymentStatus: 'paid', creditNotes: [{ id: 'c', amount: 150 }] }), settings: VAT15, expect: { total: 1150, credited: 150, paid: 1000, due: 0 } },
  { name: 'a credit note on an unpaid job', order: job({ creditNotes: [{ id: 'c', amount: 150 }] }), settings: VAT15, expect: { total: 1150, credited: 150, paid: 0, due: 1000 } },
  { name: 'tax on top: the total and what is due both carry the tax', order: job({ price: 1000, paidAmount: 500, paymentStatus: 'partial' }), settings: ON_TOP, expect: { total: 1150, credited: 0, paid: 500, due: 650 } },
  { name: 'no tax registration', order: job({ price: 800, paidAmount: 200, paymentStatus: 'partial' }), settings: NONE, expect: { total: 800, credited: 0, paid: 200, due: 600 } },
  { name: 'money carried in from a voided invoice counts as paid', order: job({ carriedFrom: { jobId: 'B', amount: 300, currency: 'SAR', at: '2026-12-02T09:00:00.000Z', id: 'k1' } }),
    book: [{ id: 'B', status: 'completed', price: 300, currency: 'SAR', paidAmount: 300, paymentStatus: 'paid', voidedAt: '2026-12-02T08:00:00.000Z', date: '2026-11-30' }],
    settings: VAT15, expect: { total: 1150, credited: 0, paid: 300, due: 850 } },
  { name: 'under half a unit left (JPY): Balance due 0 (the app asks for nothing), so Paid shows the bill and the rows add up', order: job({ price: 1000, currency: 'JPY', paidAmount: 999.6, paymentStatus: 'partial' }),
    settings: { currency: 'JPY' }, expect: { total: 1000, credited: 0, paid: 1000, due: 0 } },
  { name: 'three-decimal currency (KWD): every row to the cent, as the Total is, and they add up (10.35 = 5.13 + 5.22)', order: job({ price: 10.345, currency: 'KWD', paidAmount: 5.123, paymentStatus: 'partial' }),
    settings: { currency: 'KWD' }, expect: { total: 10.35, credited: 0, paid: 5.13, due: 5.22 } },
  // A job the owed rule does not count has nothing due by it, so a derived Paid would read the whole bill
  // as paid: no rows, "Total due" as before (#3301 re-check).
  { name: 'a non-business job, unpaid: no rows (not Paid 1,150.00)', order: job({ nonBusiness: true }), settings: VAT15, expect: null },
  { name: 'a non-business job, paid in full: still no rows (the owed rule does not count it)', order: job({ nonBusiness: true, paidAmount: 1150, paymentStatus: 'paid' }), settings: VAT15, expect: null },
  { name: 'a split parent, unpaid: no rows (its parts carry the money)', order: job({ status: 'split', splitInto: ['A-1', 'A-2'] }), settings: VAT15, expect: null },
  { name: 'a negative paid: no rows (Paid would read above what was received)', order: job({ paidAmount: -50, paymentStatus: 'partial' }), settings: VAT15, expect: null },
  { name: 'a quote: no rows (it ends on Total due)', order: job({ status: 'quote' }), settings: VAT15, expect: null },
  { name: 'cancelled: no rows (it asks for nothing)', order: job({ status: 'cancelled', paidAmount: 400, paymentStatus: 'partial' }), settings: VAT15, expect: null },
  { name: 'voided: no rows (the stamp says it)', order: job({ voidedAt: '2026-12-03T09:00:00.000Z' }), settings: VAT15, expect: null },
  { name: 'credited in full: no rows (the stamp says it)', order: job({ creditedAt: '2026-12-03T09:00:00.000Z', creditNotes: [{ id: 'c', amount: 1150 }] }), settings: VAT15, expect: null },
];

const S = require('../lib/shop-documents.js');
// [money text, as printed]
const GROUPING = [
  ['0.00', '0.00'], ['999.99', '999.99'], ['1000.00', '1,000.00'], ['1150.00', '1,150.00'],
  ['1234567.89', '1,234,567.89'], ['-1000.00', '-1,000.00'], ['−12500.00', '−12,500.00'],
  ['1234.5678', '1,234.5678'], ['1150', '1,150'], ['1150.000', '1,150.000'],
  ['1150.00 SAR', '1,150.00 SAR'], ['$1150.00', '$1,150.00'], ['1,150.00', '1,150.00'], ['', ''],
];

function run(c) {
  const book = [c.order].concat(c.book || []);
  const got = D.invoicePaidRows(c.order, T.profileFromSettings(c.settings), { settings: c.settings, clients: [], orders: book });
  if (JSON.stringify(got) !== JSON.stringify(c.expect)) throw new Error(`${c.name}: ${JSON.stringify(got)}`);
  return { name: c.name, order: c.order, book: c.book || [], settings: c.settings, expect: c.expect };
}

const text = JSON.stringify({
  about: 'lib/invoice-document.js invoicePaidRows(order, KhaytTax.profileFromSettings(settings), { settings, clients: [], orders: [order, ...book] }): '
    + '{ total, credited, paid, due } to the cent (as the Total; lib/tax.js works in cents), or null where the rows do not belong (a quote; cancelled; voided; credited in full). '
    + 'total = invoiceSummary total; credited = orderCreditedDueRaw; due = orderOwedRaw; paid = max(0, total - credited - due) from the ROUNDED figures, so the rows add up; '
    + 'The printed invoice ends Total, Credit notes (when any), Paid, Balance due. Written by scripts/write-invoice-paid-rows-vectors.js.',
  vectors: CASES.map(run),
  groupingAbout: 'groupDigits(text): thousands separators in the FIRST run of digits; idempotent. Every money figure on the printed '
    + 'invoice (lib/invoice-document.js) and client statement (lib/shop-documents.js, the same rule) goes through it; '
    + 'lib/currencies.js formatMoney, the ZATCA QR, the CSV and number boxes do not.',
  grouping: GROUPING.map(([input, expect]) => {
    for (const [who, f] of [['invoice-document', D.groupDigits], ['shop-documents', S.groupDigits]]) {
      const got = f(input);
      if (got !== expect) throw new Error(`grouping ${who} ${JSON.stringify(input)}: ${JSON.stringify(got)}`);
    }
    return { input, expect };
  }),
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/invoice-paid-rows-vectors.json is not what the rule says: run node scripts/write-invoice-paid-rows-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/invoice-paid-rows-vectors.json');
}
