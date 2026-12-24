'use strict';
// Writes test/fixtures/product-job-price-vectors.json: a product's own typed price as a job's price
// (lib/product-price.js jobPrice, then lib/order-new.js newOrder). For the Mac's and the phone's ports.
// Run: node scripts/write-product-job-price-vectors.js
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'product-price', 'product-pricing', 'part-from-print-file', 'order-new']) require('../lib/' + f + '.js');
const { KhaytOrderNew: N, KhaytProductPrice: PP, KhaytTax: T, KhaytCalculatorCost: C, KhaytPrintRates: PR } = globalThis;
const settings = { currency: 'SAR', defaultMargin: 30, exchangeRates: { USD: 3.75 }, enableVat: true, vatRate: 15 };
const part = { name: 'Lantern', printFileId: 'PF1', qty: 1, printWeight: 100, printTime: 2, spoolCost: 90, spoolWeight: 1000, wearRate: 1 };
const A = { id: 'A', parts: [part], priceOverride: 50 }, B = { id: 'B', parts: [part], priceOverride: 20.5 }, C0 = { id: 'C', parts: [part] };
const usd = [{ id: 'CL', nameEn: 'Ann', currency: 'USD' }];
const CASES = [
  ['one piece', { products: [A], add: ['A'] }],
  ['two pieces: twice the price', { products: [A], add: ['A', 'A'] }],
  ['a part printed three times for one piece: still one price', { products: [{ ...A, parts: [{ ...part, qty: 3 }] }], add: ['A'] }],
  ['two products add up', { products: [A, B], add: ['A', 'B'] }],
  ['one of them without a typed price: worked out', { products: [A, C0], add: ['A', 'C'] }],
  ['no typed price: worked out', { products: [C0], add: ['C'] }],
  ['a typed 0', { products: [{ ...A, priceOverride: 0 }], add: ['A'] }],
  ['the job in dollars', { products: [A], add: ['A'], currency: 'USD' }],
  ['a customer kept in dollars', { products: [A], add: ['A'], clientId: 'CL', clients: usd }],
  ['VAT is in the price', { products: [A], add: ['A'], settings: { tax: { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } } }],
  ['VAT is added to the price', { products: [A], add: ['A'], settings: { tax: { mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } } }],
  ['no VAT', { products: [A], add: ['A'], settings: { enableVat: false } }],
  ['a discount and shipping do not move a typed price', { products: [A], add: ['A'], discountPct: 10, shippingCost: 20 }],
];
const cases = CASES.map(([why, c]) => {
  const s = { ...settings, ...c.settings };
  const list = c.add.map((id) => c.products.find((p) => p.id === id));
  const fx = N.jobCurrency({ currency: c.currency, clientId: c.clientId }, s, c.clients || []).fx;
  const typed = PP.jobPrice(list, fx);
  const parts = list.flatMap((p) => p.parts.map((x) => PR.withRates(x, { settings: s })).map((x) => ({ ...x, baseCost: C.partTotalCost(x, { inventory: [], settings: s, consumables: [] }) })));
  const o = N.newOrder({ parts, margin: 30, priceOverride: typed, currency: c.currency, clientId: c.clientId, discountPct: c.discountPct, shippingCost: c.shippingCost },
    { settings: { ...s }, orders: [], clients: c.clients || [], now: Date.parse('2026-12-24T09:00:00Z'), tokens: {} });
  const tax = T.computeTax(o.price, T.profileFromSettings(s));
  return { why, ...c, want: { typed, price: o.price, currency: o.currency, source: o.priceSource || 'base', subtotal: tax.subtotal, total: tax.total } };
});
fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/product-job-price-vectors.json'), JSON.stringify({
  about: 'lib/product-price.js jobPrice(products, fx): `add` names the products put into an empty job, one for each piece. want.typed: the price typed for the job, in its own currency (null: none, cost plus margin). price, currency, source: the job of lib/order-new.js. subtotal and total: its tax at `settings` with the case\'s own on top. Written by scripts/write-product-job-price-vectors.js; do not edit by hand.',
  settings, cases }, null, 1) + '\n');
