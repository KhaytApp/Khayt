#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/order-figures-vectors.json: the per-job money figures (#3134), worked out by the
 * shared lib exactly as the Mac's engine worked them out in JavaScript before the port to Swift
 * (KhaytEngine.orderFigures: lib/order-money.js + lib/tax.js + lib/order-payment.js's carry +
 * lib/business-scope.js + lib/currencies.js, every one of them bundled into the Mac engine).
 * The Swift twin (KhaytCore OrderFigures) replays every case; test/order-figures.test.js holds
 * this file to the rule (`--check`).
 *
 *   node scripts/write-order-figures-vectors.js           write
 *   node scripts/write-order-figures-vectors.js --check   exit 1 when the file is stale
 */
const fs = require('fs');
const path = require('path');
const lib = (f) => require(path.join(__dirname, '..', 'lib', f));
lib('currencies.js'); lib('business-scope.js'); lib('tax.js'); lib('order-money.js'); lib('order-payment.js');
const M = globalThis.KhaytOrderMoney, T = globalThis.KhaytTax;

/** The Mac's figures for one book: the composition KhaytEngine.orderFigures ran, line for line. */
function figures(rows, settings, clients, book) {
  const ctx = { settings, clients, orders: book };
  const out = {};
  for (const o of rows) {
    if (!o || !o.id) continue;
    const own = T.profileForOrder(o, ctx.settings || {});
    const split = T.computeTax(+o.price || 0, own);
    const kept = Math.max(0, (+o.price || 0) - M.orderCreditedRaw(o));
    out[o.id] = {
      billed: M.orderGrossRaw(o, ctx), net: split.subtotal, tax: split.taxTotal,
      owed: M.orderOwedRaw(o, ctx), due: M.orderDueRaw(o, ctx),
      earned: T.netOfTax(kept, own),
      cost: M.jobCost(o), costWithoutOverhead: M.jobCost(o, { overhead: false }),
      fx: (+o.fxRate > 0) ? +o.fxRate : 1,
    };
  }
  return out;
}

const SA = { currency: 'SAR', enableVat: true, vatRate: 15 };                              // legacy inclusive 15
const INC = { currency: 'SAR', tax: { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
const EXC = { currency: 'USD', tax: { mode: 'exclusive', rates: [{ id: 'st', label: 'Sales tax', percent: 8.25 }] } };
const EXC10 = { currency: 'SAR', tax: { mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 10 }] } };
const IN = { currency: 'INR', tax: { mode: 'exclusive', rates: [{ id: 'cgst', percent: 9 }, { id: 'sgst', percent: 9 }] } };
const COMPOUND = { currency: 'CAD', tax: { mode: 'inclusive', rates: [{ id: 'gst', percent: 5 }, { id: 'pst', percent: 7, compound: true }, { id: 'z', percent: 0 }, { id: 'bad', percent: -3 }, null] } };
const NONE = { currency: 'SAR' };
const stamp = (mode, percent, extra) => Object.assign({ mode, rates: [{ id: 'vat', label: 'VAT', percent }], vatNumber: '300000000000003', seller: { bizEn: 'Shop' }, name: 'VAT', registration: 'VAT No.' }, extra || {});

const cases = [];
const add = (name, settings, clients, book, rows) => cases.push({ name, settings, clients, orders: book, rows: rows || null,
  expect: figures(rows || book, settings, clients, book) });

add('legacy inclusive 15%: billed is the price, net and tax split out of it, half paid', SA, [], [
  { id: 'A', price: 115, paidAmount: 50, status: 'completed' },
  { id: 'B', price: 99.99, paidAmount: 0, status: 'pending' },
  { id: 'C', price: 1.005, status: 'pending' },
  { id: 'D', price: '230', paidAmount: '100.5', status: 'pending' },
]);
add('exclusive 8.25%: billed and owed carry the tax on top', EXC, [], [
  { id: 'A', price: 100, paidAmount: 0, status: 'pending' },
  { id: 'B', price: 100, paidAmount: 108.25, paidGross: true, paymentStatus: 'paid', status: 'completed' },
  { id: 'C', price: 100, paidAmount: 100, paymentStatus: 'paid', status: 'completed' },   // settled before tax on top
  { id: 'D', price: 100, paidAmount: 100, paymentStatus: 'partial', status: 'completed' },
  { id: 'E', price: 100, paidAmount: 60, giftCardDiscount: 40, paymentStatus: 'paid', status: 'completed' },
]);
add('several rates, compound, zero and broken rates', IN, [], [
  { id: 'A', price: 1000, status: 'pending' }, { id: 'B', price: 333.33, paidAmount: 10, status: 'pending' },
]);
add('compound inclusive, with a zero, a negative and a null rate dropped', COMPOUND, [], [
  { id: 'A', price: 117.6, status: 'pending' }, { id: 'B', price: 0.07, status: 'pending' },
]);
add('no tax at all', NONE, [], [{ id: 'A', price: 50, paidAmount: 20, status: 'pending' }, { id: 'B', price: -5, status: 'pending' }]);
add('a stamped job reads its invoice\'s tax, not today\'s; a malformed stamp falls back', EXC10, [], [
  { id: 'A', price: 1150, invoiceTax: stamp('inclusive', 15), paidAmount: 0, status: 'completed' },
  { id: 'B', price: 1000, invoiceTax: stamp('exclusive', 15), paidAmount: 1000, status: 'completed' },
  { id: 'C', price: 1000, invoiceTax: stamp('sideways', 15), status: 'completed' },
  { id: 'D', price: 1000, invoiceTax: stamp('inclusive', 150), status: 'completed' },
  { id: 'E', price: 1000, invoiceTax: Object.assign(stamp('inclusive', 15), { seller: 'x' }), status: 'completed' },
  { id: 'F', price: 1000, invoiceTax: stamp('inclusive', 0), status: 'completed' },
]);
add('credited jobs: an older note scaled up, a stamped note exact, credited in full, a credit above the price', EXC10, [], [
  { id: 'A', price: 100, creditNotes: [{ amount: 50 }], status: 'completed' },
  { id: 'B', price: 1742.37, creditNotes: [{ amount: 17.83, vat: { net: 17.83, vat: 2.68, total: 20.51, percent: 15, mode: 'exclusive' } }], status: 'completed' },
  { id: 'C', price: 100, creditNotes: [{ amount: 100, vat: { net: 100, vat: 10, total: 110, percent: 10, mode: 'exclusive' } }], status: 'completed' },
  { id: 'D', price: 100, creditNotes: [{ amount: 60 }, { amount: '50' }], status: 'completed' },
  { id: 'E', price: 100, creditNotes: [{ amount: 40, vat: { net: 40, vat: 5, total: 46, percent: 10, mode: 'exclusive' } }], status: 'completed' },
  { id: 'F', price: 100, creditNotes: [{ amount: 30 }], creditedAt: '2026-12-01T00:00:00.000Z', status: 'completed' },
  { id: 'G', price: 100, creditNotes: null, status: 'completed' },
]);
add('in a customer\'s currency: the frozen rate, a missing rate, a client\'s currency, a yen sub-unit, a dinar sub-unit', { currency: 'SAR', enableVat: true, vatRate: 15, exchangeRates: { USD: 3.75 } },
  [{ id: 'C1', currency: 'USD' }, { id: 'C2', currency: 'JPY' }, { id: 'C3', currency: 'KWD' }], [
  { id: 'A', price: 100, currency: 'USD', fxRate: 3.75, paidAmount: 0, status: 'pending' },
  { id: 'B', price: 100, clientId: 'C1', paidAmount: 50, status: 'pending' },
  { id: 'C', price: 1000.4, clientId: 'C2', paidAmount: 1000, status: 'pending' },
  { id: 'D', price: 1000.6, clientId: 'C2', paidAmount: 1000, status: 'pending' },
  { id: 'E', price: 10.0046, clientId: 'C3', paidAmount: 10, status: 'pending' },
  { id: 'F', price: 10.0044, clientId: 'C3', paidAmount: 10, status: 'pending' },
  { id: 'G', price: 100, currency: 'EUR', fxRate: 'x', status: 'pending' },
  { id: 'H', price: 100, currency: 'EUR', fxRate: -4, status: 'pending' },
  { id: 'I', price: 0.004, status: 'pending' },
]);
add('nothing owed: a quote, cancelled, voided, a split parent, not business', SA, [], [
  { id: 'Q', price: 100, status: 'quote' }, { id: 'X', price: 100, status: 'cancelled' },
  { id: 'V', price: 100, voidedAt: '2026-12-01T00:00:00.000Z', paidAmount: 20, status: 'completed' },
  { id: 'S', price: 100, status: 'split', splitInto: ['S1', 'S2'] }, { id: 'S1', price: 50, status: 'pending', parentId: 'S' },
  { id: 'S0', price: 100, status: 'split', splitInto: [] },
  { id: 'N', price: 100, nonBusiness: true, status: 'pending' },
  { id: 'P', price: 100, paidAmount: 250, status: 'completed' },
]);
{
  const old = { id: 'OLD', price: 100, paidAmount: 100, voidedAt: '2026-12-01T00:00:00.000Z', currency: 'SAR', status: 'completed' };
  const keep = { id: 'KEPT', price: 50, paidAmount: 50, overpaid: { receipts: [{ key: 'k', amount: 20 }] }, currency: 'SAR', status: 'completed' };
  add('money carried from a voided invoice: counts, capped, wrong currency, its source missing or not voided, from overpaid', SA, [], [
    old, keep,
    { id: 'NEW', price: 115, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', at: '2026-12-02', id: 'c1' }, status: 'pending' },
    { id: 'CAP', price: 30, paidAmount: 10, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', at: '2026-12-03', id: 'c2' }, status: 'pending' },
    { id: 'CUR', price: 100, currency: 'USD', fxRate: 3.75, carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c3' }, status: 'pending' },
    { id: 'MISS', price: 100, currency: 'SAR', carriedFrom: { jobId: 'GONE', amount: 40, currency: 'SAR', id: 'c4' }, status: 'pending' },
    { id: 'LIVE', price: 100, currency: 'SAR', carriedFrom: { jobId: 'KEPT', amount: 10, currency: 'SAR', id: 'c5' }, status: 'pending' },
    { id: 'OVER', price: 100, currency: 'SAR', carriedFrom: { jobId: 'KEPT', amount: 10, currency: 'SAR', id: 'c6', sourceKind: 'overpaid' }, status: 'pending' },
    { id: 'QQ', price: 100, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c7' }, status: 'quote' },
    { id: 'NOCUR', price: 100, carriedFrom: { jobId: 'OLD', amount: 40, id: 'c8' }, status: 'pending' },
    { id: 'EXC', price: 100, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c9' }, paidAmount: 100, paymentStatus: 'paid', status: 'completed' },
  ]);
}
add('the same carries read without the book (the Mac\'s default empty book): none counts', SA, [], [],
  [{ id: 'NEW', price: 115, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c1' }, status: 'pending' }]);
add('cost: parts, components, overhead, labour and packaging, negatives ignored, text read as numbers', NONE, [], [
  { id: 'A', price: 100, parts: [{ baseCost: 10 }, { baseCost: '5.5' }, { baseCost: -3 }, null, {}], componentsCost: 4, overheadCost: 6, labourCost: 7, packagingCost: 1, status: 'pending' },
  { id: 'B', price: 100, parts: 'x', componentsCost: -4, overheadCost: '2', status: 'pending' },
  { id: 'C', price: 100, status: 'pending' },
]);
add('rows the figures skip or overwrite: no id, null, a duplicate id (the later wins), a number id', SA, [], [
  null, { price: 5 }, { id: '', price: 5 }, { id: 0, price: 5 },
  { id: 'A', price: 10, status: 'pending' }, { id: 'A', price: 20, status: 'pending' }, { id: 7, price: 30, status: 'pending' },
]);

const out = { note: 'Written by scripts/write-order-figures-vectors.js from lib. Do not edit by hand.', cases };
const file = path.join(__dirname, '..', 'test', 'fixtures', 'order-figures-vectors.json');
const text = JSON.stringify(out, null, 1) + '\n';
if (process.argv.includes('--check')) {
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) { console.error('order-figures vectors: stale; run node scripts/write-order-figures-vectors.js'); process.exit(1); }
  console.log('order-figures vectors: up to date');
} else {
  fs.writeFileSync(file, text);
  console.log('wrote ' + cases.length + ' cases, ' + cases.reduce((s, c) => s + Object.keys(c.expect).length, 0) + ' jobs');
}
module.exports = { figures };
