#!/usr/bin/env node
/* Writes test/fixtures/store-paid-total-vectors.json: what a store order's `paidTotal` becomes as the job's price. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const rates = (...r) => r.map(([percent, compound], i) => ({ id: `t${i}`, label: 'Tax', percent, compound: !!compound }));
const onTop = (...r) => ({ currency: 'SAR', tax: { name: 'Tax', mode: 'exclusive', rates: rates(...r) } });
const included = { currency: 'SAR', enableVat: true, vatRate: 15 };
const none = { currency: 'SAR', enableVat: false };
const clients = [{ id: 'US', nameEn: 'Dana', currency: 'USD' }];

// price: what the job is priced at. bill: price with the shop's tax. payment: what is recorded as paid, always whole.
const C = (why, settings, paidTotal, price, bill, x = {}) => ({ why, settings, paidTotal, ...x, want: { price, bill, payment: paidTotal } });
const cases = [
  C('tax on top: 115 paid is a price of 100', onTop([15]), 115, 100, 115),
  C('tax included: the price is what was paid', included, 115, 115, 115),
  C('tax included, in the newer settings', { currency: 'SAR', tax: { name: 'Tax', mode: 'inclusive', rates: rates([15]) } }, 115, 115, 115),
  C('not registered: the price is what was paid', none, 115, 115, 115),
  C('tax on top at no rate', onTop(), 115, 115, 115),
  C('a customer kept in dollars: the store sold in the shop\'s currency', onTop([15]), 115, 100, 115, { clientId: 'US', currency: 'SAR' }),
  C('shipping of 10 and its tax in the total: they stay in the price', onTop([15]), 126.5, 110, 126.5),
  C('shipping in the total, tax included', included, 126.5, 126.5, 126.5),
  C('8.25% on top', onTop([8.25]), 108.25, 100, 108.25),
  C('two taxes on top', onTop([5], [9.975]), 114.98, 100, 114.98),
  C('a tax on the tax', onTop([10], [10, true]), 121, 100, 121),
  C('no price of two decimals gives 100.01: the bill is a cent under, never over', onTop([15]), 100.01, 86.96, 100),
  C('one cent', onTop([15]), 0.01, 0.01, 0.01),
  C('nothing', onTop([15]), 0, 0, 0),
  // Three decimals (dinar, rial): the price has three; a bill with tax on top still has two, so it is the
  // nearest one below. These bills change when that does (the tax-places change).
  C('dinars, tax on top: a price of three decimals', { ...onTop([5]), currency: 'KWD' }, 12.35, 11.762, 12.35),
  C('dinars, a total of three decimals', { ...onTop([5]), currency: 'KWD' }, 1.009, 0.957, 1),
  C('Bahrain, 10% on top', { ...onTop([10]), currency: 'BHD' }, 12.349, 11.222, 12.34),
  C('dinars, tax included: as paid, three decimals', { ...included, currency: 'KWD' }, 12.345, 12.345, 12.345),
  C('yen, tax on top: as before', { ...onTop([10]), currency: 'JPY' }, 1000, 909.09, 1000),
];
// A signed Salla or Zid order: `total` is what the platform says the customer paid, the tax in it. price: the
// job's. bill: price with the shop's tax. The webhook records no payment.
const salla = (amount, x = {}, tax = 15) => ({ event: 'order.created', data: { reference_id: 'S1', amounts: { total: { amount, currency: 'SAR' }, tax: { percent: String(tax), amount: { amount: +(amount - amount / (1 + tax / 100)).toFixed(2), currency: 'SAR' } }, ...x }, items: [{ name: 'Mystery', quantity: 1 }] } });
const zid = (total, x = {}) => ({ order: { id: 5, code: 'Z1', order_total: total, currency_code: 'SAR', products: [], ...x } });
const H = (why, source, payload, settings, price, bill, x = {}) => ({ why, source, payload, settings, want: { price, bill, ...x } });
const webhooks = [
  H('Salla, tax on top: 115 paid is a price of 100', 'salla', salla(115), onTop([15]), 100, 115),
  H('Salla, tax included: as sent', 'salla', salla(115), included, 115, 115),
  H('Salla, not registered: as sent', 'salla', salla(115, {}, 0), none, 115, 115),
  H('Salla, tax on top here and none there: the customer is never asked for more than they paid', 'salla', salla(115, {}, 0), onTop([15]), 100, 115),
  H('Salla, shipping in the total', 'salla', salla(126.5, { shipping_cost: { amount: 10, currency: 'SAR' } }), onTop([15]), 110, 126.5),
  H('Salla in dollars, the shop has a rate', 'salla', salla(115, { total: { amount: 115, currency: 'USD' } }), { ...onTop([15]), exchangeRates: { USD: 3.75 } }, 100, 115, { currency: 'USD' }),
  H('Salla in dinars, a shop in riyals: at the order\'s own decimals', 'salla', salla(12.35, { total: { amount: 12.35, currency: 'KWD' } }), { ...onTop([5]), exchangeRates: { KWD: 12.2 } }, 11.762, 12.35, { currency: 'KWD' }),
  H('Zid, tax on top: its total is a text of many digits', 'zid', zid('115.00000000000000'), onTop([15]), 100, 115),
  H('Zid, tax included: as sent', 'zid', zid('115.00000000000000'), included, 115, 115),
  H('Salla, a total no price reaches: a cent under, never over', 'salla', salla(100.01), onTop([15]), 86.96, 100),
  H('Salla, a free order', 'salla', salla(0), onTop([15]), 0, 0),
  H('Salla names no total: the price is still to be set', 'salla', { event: 'order.created', data: { reference_id: 'S1', items: [{ name: 'Mystery', quantity: 1 }] } }, onTop([15]), 0, 0, { priceToSet: true }),
];
const out = {
  about: 'lib/store-order-job.js priceOfPaid(paidTotal, settings) -> want.price (webhooks: at the decimals of the order\'s own currency), and askingPrice of a basket without line prices gives the same. want.bill: lib/order-money.js orderGrossRaw({ price, clientId, currency }, { settings, clients }). want.payment: lib/webstore-order.js paidTotal({ paidTotal }, { settings }). `webhooks`: lib/storefront-webhook.js record(source, payload, { printLog: [], settings }, ctx) makes a job at want.price, in want.currency where given, waiting for a price where want.priceToSet. Written by scripts/write-store-paid-total-vectors.js, the wanted numbers by hand; do not edit.',
  clients, cases, webhooks,
};
fs.writeFileSync(path.join(__dirname, '../test/fixtures/store-paid-total-vectors.json'), JSON.stringify(out, null, 1) + '\n');
