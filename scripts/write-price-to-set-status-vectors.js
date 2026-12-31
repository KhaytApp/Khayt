#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/price-to-set-status-vectors.json: what lib/order-payment.js statusOf and isOutstanding answer, for
 * the Mac's and the iPhone's own. A job whose price is still to be set is never "paid", whatever was stored on
 * it, and nothing is outstanding until it has one (Dev Hub, Dec 24).
 */
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'part-from-print-file']) require(path.join(__dirname, '../lib', f + '.js'));
const P = require('../lib/order-payment.js');
const inclusive = { currency: 'SAR', enableVat: true, tax: { name: 'VAT', mode: 'inclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const exclusive = { currency: 'SAR', enableVat: true, tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const job = (x) => ({ id: 'J', status: 'pending', price: 0, parts: [{ name: 'Bracket', qty: 1 }], ...x });
const CASES = [
  ['a phone\'s job without a price', job({ priceToSet: true })],
  ['the same, stored as paid', job({ priceToSet: true, paymentStatus: 'paid' })],
  ['the same, delivered', job({ priceToSet: true, status: 'completed', deliveredAt: '2026-12-20T10:00:00Z', paymentStatus: 'paid' })],
  ['the same, money already on it', job({ priceToSet: true, paidAmount: 20, paymentStatus: 'paid' })],
  ['the same, with shipping as its only amount', job({ priceToSet: true, price: 20, shippingCost: 20 })],
  ['a quote without a price', job({ priceToSet: true, status: 'quote' })],
  ['voided comes first', job({ priceToSet: true, voidedAt: '2026-12-20T10:00:00Z' })],
  ['a price typed above 0 in an app that does not know the mark', job({ priceToSet: true, price: 40, priceSource: 'override' })],
  ['the same, paid', job({ priceToSet: true, price: 40, priceSource: 'override', paidAmount: 40 })],
  ['a 0 typed there leaves it to be set', job({ priceToSet: true, price: 0, priceSource: 'override' })],
  ['free on purpose: 0 without the mark', job({})],
  ['an old job at 0 keeps what was stored', job({ paymentStatus: 'unpaid' })],
  ['priced and unpaid', job({ price: 100 })],
  ['priced and part paid', job({ price: 100, paidAmount: 40 })],
  ['priced and paid', job({ price: 100, paidAmount: 100 })],
  ['paid the price, not the tax on top', job({ price: 100, paidAmount: 100, paidGross: true }), exclusive],
  ['paid the price and the tax on top', job({ price: 100, paidAmount: 115, paidGross: true }), exclusive],
  ['credited in full', job({ price: 100, creditedAt: '2026-12-20T10:00:00Z' })],
];
const out = {
  about: 'lib/order-payment.js statusOf(order, { settings }) and isOutstanding(order, { settings }). Written by scripts/write-price-to-set-status-vectors.js; do not edit by hand.',
  cases: CASES.map(([why, order, settings = inclusive]) => ({ why, settings, order, status: P.statusOf(order, { settings }), outstanding: P.isOutstanding(order, { settings }) })),
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/price-to-set-status-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out };
