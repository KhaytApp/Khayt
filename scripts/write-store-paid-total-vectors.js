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
];
const out = {
  about: 'lib/store-order-job.js priceOfPaid(paidTotal, settings) -> want.price, and askingPrice of a basket without line prices gives the same. want.bill: lib/order-money.js orderGrossRaw({ price, clientId, currency }, { settings, clients }). want.payment: lib/webstore-order.js paidTotal({ paidTotal }, { settings }). Written by scripts/write-store-paid-total-vectors.js, the wanted numbers by hand; do not edit.',
  clients, cases,
};
fs.writeFileSync(path.join(__dirname, '../test/fixtures/store-paid-total-vectors.json'), JSON.stringify(out, null, 1) + '\n');
