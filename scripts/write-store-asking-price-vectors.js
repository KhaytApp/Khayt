#!/usr/bin/env node
/* Writes test/fixtures/store-asking-price-vectors.json: lib/store-order-job.js askingPrice over made-up baskets. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const settings = { currency: 'SAR', defaultMargin: 30 };
const rates = { spoolCost: 80, spoolWeight: 1000, wearRate: 1, powerDraw: 0, elecRate: 0.1, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0 };
// 50 g of an 80.00 kilo and 3 h of wear at 1.00: 7.00 a piece.
const lantern = { id: 'P1', nameEn: 'Lantern', parts: [{ id: 'A', name: 'Body', qty: 1, printWeight: 50, printTime: 3, ...rates }] };
const dragon = { id: 'P2', nameEn: 'Dragon', priceOverride: 40, parts: [] };
const vase = { id: 'P3', nameEn: 'Vase', parts: [{ id: 'B', name: 'Vase', qty: 1, printFileId: 'F1' }] };
const empty = { id: 'P4', nameEn: 'Bowl', parts: [] };
const gift = { id: 'P5', nameEn: 'Gift', priceOverride: 0, parts: [] };
const { spoolCost, spoolWeight, ...noPrice } = rates;
const shade = { id: 'P6', nameEn: 'Shade', parts: [{ id: 'C', name: 'Shade', qty: 1, printWeight: 50, printTime: 3, ...noPrice }] };
// Nothing says what it is: no file, no filament, no weight, no time. Labour alone is no price for it.
const mystery = { id: 'P7', nameEn: 'Clock', parts: [{ id: 'D', name: 'Clock', qty: 1, ...rates, laborRate: 90, postTime: 0.5 }] };
const products = [lantern, dragon, vase, empty, gift, shade, mystery];

const L = (name, qty, productId, x = {}) => ({ name, qty, productId, onShelf: 0, fromShelf: 0, toPrint: qty, ...x });
const C = (why, lines, price, unpriced = [], payload = {}) => ({ why, lines, payload, want: { price, unpriced } });
const cases = [
  C('every line came with its price', [L('Lantern', 2, 'P1', { unitPrice: 30 }), L('Dragon', 1, 'P2', { unitPrice: 45 })], 105),
  C('a line without a price takes its product\'s typed one', [L('Lantern', 2, 'P1', { unitPrice: 30 }), L('Dragon', 1, 'P2')], 100),
  C('no line has a price: the typed price', [L('Dragon', 3, 'P2')], 120),
  C('no price anywhere: the cost of the pieces and the margin', [L('Lantern', 2, 'P1')], 18.2),
  C('two of three from the shelf: all three are sold', [L('Lantern', 3, 'P1', { onShelf: 2, fromShelf: 2, toPrint: 1 })], 27.3),
  C('all from the shelf', [L('Lantern', 2, 'P1', { onShelf: 5, fromShelf: 2, toPrint: 0 })], 18.2),
  C('a product without figures or price beside a priced one: never the other\'s price alone', [L('Dragon', 1, 'P2'), L('Vase', 1, 'P3')], null, [1]),
  C('the same when the other line came with its price', [L('Dragon', 1, 'P2', { unitPrice: 45 }), L('Vase', 1, 'P3')], null, [1]),
  C('a product without parts or price', [L('Bowl', 1, 'P4')], null, [0]),
  C('a product with a weight and no price for its filament', [L('Dragon', 1, 'P2'), L('Shade', 1, 'P6')], null, [1]),
  C('a product whose part has neither weight nor time: never its labour alone', [L('Dragon', 1, 'P2'), L('Clock', 2, 'P7')], null, [1]),
  C('a line that is no product of this shop', [L('Lantern', 1, 'P1'), L('Mystery', 2, null)], null, [1]),
  C('a line that is no product, with its own price', [L('Lantern', 1, 'P1'), L('Mystery', 2, null, { unitPrice: 10 })], 29.1),
  C('a price of 0 typed on the product is a price', [L('Gift', 1, 'P5')], 0),
  C('a price of 0 on the line is a price', [L('Vase', 1, 'P3', { unitPrice: 0 })], 0),
  C('no line has a price, the order says what was paid', [L('Vase', 1, 'P3')], 99.5, [], { paidTotal: 99.5 }),
  C('some lines have none, the order says what was paid', [L('Dragon', 1, 'P2', { unitPrice: 45 }), L('Vase', 1, 'P3')], 60, [], { paidTotal: 60 }),
  C('a line with only a worked-out price, the order says what was paid: that, not the sum', [L('Dragon', 1, 'P2', { unitPrice: 45 }), L('Lantern', 1, 'P1')], 60, [], { paidTotal: 60 }),
  C('a total of 0 on an order that does not say it is paid is no price', [L('Bowl', 1, 'P4')], null, [0], { paidTotal: 0 }),
  C('a total of 0 on an unpaid order is no price', [L('Bowl', 1, 'P4')], null, [0], { paidTotal: 0, paid: false }),
  C('a total of 0 on a paid order is a price', [L('Bowl', 1, 'P4')], 0, [], { paidTotal: 0, paid: true }),
  C('a product with a cost, a total of 0 and no word of payment: its cost', [L('Lantern', 1, 'P1')], 9.1, [], { paidTotal: 0 }),
  C('an empty basket', [], null),
];
const out = {
  about: 'lib/store-order-job.js askingPrice(reading, payload, { products, settings, inventory: [], consumables: [] }, priceOf): `reading` holds `lines` as lib/shelf-sale.js reads them, priceOf(cost) = cost x 1.30 here. price null: to be set, unpriced: the places of the lines nothing can price. Written by scripts/write-store-asking-price-vectors.js, the wanted numbers by hand; do not edit.',
  settings, products, cases,
};
fs.writeFileSync(path.join(__dirname, '../test/fixtures/store-asking-price-vectors.json'), JSON.stringify(out, null, 1) + '\n');
