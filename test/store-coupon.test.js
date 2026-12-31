'use strict';
/**
 * A coupon at the store: the job asks what the customer really paid, not the sum of the lines.
 *
 * One order in four shapes, 2 x 100 with 20 off, 180 paid: each payload is what Khayt Cloud makes of that
 * store's documented order. Shopify and Zid name a line's price before the coupon, WooCommerce after it,
 * Salla names none.
 */
const { test } = require('node:test'), assert = require('node:assert/strict');
require('../lib/order-payment.js');
const J = require('../lib/store-order-job.js');
const line = (unitPrice) => ({ name: 'Vase', qty: 2, productId: '9', ...(unitPrice === undefined ? {} : { unitPrice }) });
const SHAPES = { shopify: line(100), woocommerce: line(90), salla: line(), zid: line(100) };
const ask = (l, more, settings) => J.askingPrice({ lines: [l] }, { lines: [l], ...more }, { products: [], settings: { currency: 'SAR', ...settings } }, () => 0).price;

for (const [store, l] of Object.entries(SHAPES)) {
  test(`${store}: a coupon order paid in full is a job of what was paid`, () => {
    assert.equal(ask(l, { storePayment: { state: 'paid', received: 180, currency: 'SAR' } }), 180);
  });
}

test('paid in another currency, the paid figure is not taken for the shop\'s own', () => {
  assert.notEqual(ask(SHAPES.shopify, { storePayment: { state: 'paid', received: 48, currency: 'USD' } }), 48);
});
