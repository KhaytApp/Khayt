'use strict';
// A store order in another currency keeps it, also when the shop later puts a customer on the job.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../lib/storefront-orders.js');
const W = require('../lib/storefront-webhook.js');
const E = require('../lib/order-edit.js');
const M = require('../lib/order-money.js');
const ctx = { id: 'J1', day: '2026-12-24', at: '2026-12-24T10:00:00Z' };
const settings = { currency: 'SAR', exchangeRates: { USD: 3.75 } };
const salla = (total, more) => ({ event: 'order.created', data: { id: 7, amounts: { total }, items: [{ name: 'Vase', quantity: 1 }], ...more } });
const take = (payload, s = settings) => W.record('salla', payload, { settings: s, products: [], printLog: [] }, ctx).order;
test('100 USD is 100 USD, at today\'s rate', () => {
  const o = take(salla({ amount: 100, currency: 'USD' }));
  assert.deepEqual([o.price, o.currency, o.fxRate], [100, 'USD', 3.75]);
});
test('no rate here: still USD, and no rate made up', () => {
  const o = take(salla({ amount: 100, currency: 'USD' }), { currency: 'SAR' });
  assert.deepEqual([o.price, o.currency, 'fxRate' in o], [100, 'USD', false]);
});
test('in the shop\'s currency, or none said: nothing written, as before', () => {
  for (const p of [salla({ amount: 100, currency: 'SAR' }), salla({ amount: 100 }), salla(100, { currency: { code: 7 } }), salla(100, { currency: 'riyal' })]) {
    const o = take(p);
    assert.equal(o.price, 100);
    assert.equal('currency' in o || 'fxRate' in o, false);
  }
});
test('the order\'s own currency counts when the amount has none', () => assert.equal(take(salla(100, { currency: 'usd' })).currency, 'USD'));
test('a customer in another currency put on the job later doesn\'t change what it is worth', () => {
  const clients = [{ id: 'EU', currency: 'EUR' }];
  for (const [payload, code] of [[salla({ amount: 100, currency: 'USD' }), 'USD'], [salla({ amount: 100, currency: 'SAR' }), 'SAR']]) {
    const o = take(payload);
    assert.equal(E.changeCustomer(o, 'EU', { now: ctx.at, id: 'H1', clients, settings }).ok, true);
    assert.equal(M.orderCurrency(o, { settings, clients }), code);
    assert.equal(o.price, 100);
  }
});
