'use strict';
/**
 * The portal prints a job's figures with the JOB's currency symbol (orderCurrency), not the shop's
 * (Dev Hub, Dec 5): a euro job priced 80 in a riyal shop read "80.00 SAR". The Mac builds its
 * payload through the same payloadFor (KhaytEngine.portalPayload), so this is its fix too.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
require('../lib/order-payment.js');
const R = require('../lib/portal-refresh.js');

const SAR_SHOP = { currency: 'SAR' };
const CLIENTS = [{ id: 'C-JP', name: 'Tanaka', currency: 'JPY' }, { id: 'C-SA', name: 'Noura' }];
const job = (over) => Object.assign({ id: 'ORD-1', status: 'printing', price: 80, paidAmount: 0, trackingToken: 'tok1' }, over || {});
const shown = (order, settings) => R.payloadFor(order, { settings: settings || SAR_SHOP, clients: CLIENTS, orders: [] }).payload;

test('a euro job in a riyal shop: its figures say €, the amounts are its own', () => {
  const p = shown(job({ currency: 'EUR', fxRate: 4.1 }));
  assert.equal(p.amount, '80.00');
  assert.equal(p.currency, '€');
  assert.equal(p.balanceDue, '80.00');
});

test('a job in its client\'s currency (yen): ¥', () => {
  assert.equal(shown(job({ clientId: 'C-JP', price: 1500 })).currency, '¥');
});

test('a job in the shop\'s own currency, or a client without one: the shop\'s symbol, as before', () => {
  assert.equal(shown(job()).currency, 'SAR');
  assert.equal(shown(job({ clientId: 'C-SA' })).currency, 'SAR');
  assert.equal(shown(job(), { currency: 'USD' }).currency, '$');
});

test('a code the app does not know falls through to the client, then the shop', () => {
  assert.equal(shown(job({ currency: 'XYZ', clientId: 'C-JP' })).currency, '¥');
  assert.equal(shown(job({ currency: 'XYZ' })).currency, 'SAR');
});

test('a quote\'s deposit is shown in the job\'s currency too', () => {
  const p = shown(job({ status: 'quote', currency: 'EUR', cloudDeposit: 20 }));
  assert.equal(p.depositAmount, '20.00');
  assert.equal(p.currency, '€');
});

test('the Mac builds its portal payload through this same payloadFor (so the fix is the Mac\'s too)', () => {
  const swift = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'mac', 'KhaytCore', 'Sources', 'KhaytCore', 'KhaytEngine.swift'), 'utf8');
  assert.match(swift, /var built = KhaytPortalRefresh\.payloadFor\(o, ctx\);/);
  assert.match(swift, /\{ settings: ARG1, clients: ARG2, shopName: ARG3/, 'and hands it the clients orderCurrency reads');
});
