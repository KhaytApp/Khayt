'use strict';
// A price typed away from the desk, and a job that arrives priced, keep their currency (Dev Hub, Dec 24).
const test = require('node:test');
const assert = require('node:assert/strict');
require('../lib/pricing.js');
const R = require('../lib/lan-rest.js');
const V = require('./fixtures/typed-price-vectors.json');
const copy = (v) => JSON.parse(JSON.stringify(v));
const book = (v) => ({ settings: { ...copy(v.settings || V.settings), enableVat: true, vatRate: 15 }, clients: copy(V.clients), machines: [], printLog: [] });
const CTX = { nowMs: Date.UTC(2026, 11, 24, 12), tokens: { id: [1, 2, 3, 4], tracking: Array(16).fill(1), quoteApproval: Array(16).fill(2) } };
const check = (r, want) => {
  if (want.status) { assert.equal(r.status, want.status); assert.equal(r.store, undefined, 'nothing written'); return; }
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.store.printLog[0];
  assert.deepEqual({ price: o.price, currency: o.currency || null, fxRate: o.fxRate || null }, { price: want.price, currency: want.currency, fxRate: want.fxRate });
  if ('shippingCost' in want) assert.equal(o.shippingCost, want.shippingCost);
  assert.equal(o.keepCurrency, undefined, 'the input\'s own word stays off the record');
};
for (const v of V.create) test('POST /api/orders: ' + v.why, () => check(R.orderCreate(book(v), { project: 'Vase', ...v.send }, CTX), v.want));
for (const v of V.import) {
  test('a phone\'s whole job: ' + v.why, () => check(R.orderImport(book(v), { id: 'P-1', project: 'Vase', ...v.send }, CTX), v.want));
}
test('an import with parts keeps the phone\'s price and currency through the part rules', () => {
  const v = { settings: { currency: 'SAR', exchangeRates: {} } };
  const r = R.orderImport(book(v), { id: 'P-2', project: 'Vase', clientId: 'US', price: 26.67, currency: 'USD', fxRate: 3.75,
    parts: [{ id: 'a', name: 'Body', qty: 1, material: 'PLA', printWeight: 50, printTime: 2, baseCost: 20 }] }, CTX);
  check(r, { price: 26.67, currency: 'USD', fxRate: 3.75 });
  assert.equal(r.store.printLog[0].parts.length, 1);
});
