'use strict';
// A shop-currency price handed to newOrder for a customer kept in another currency:
// a product's own price is converted, a web order stays in what the buyer was shown.
// The Mac's JobCurrency.swift is held to the same vectors (JobCurrencyVectorTests).
const test = require('node:test');
const assert = require('node:assert');
require('../lib/pricing.js');
const N = require('../lib/order-new.js');
const M = require('../lib/order-money.js');
const V = require('./fixtures/job-currency-vectors.json');

for (const c of V.cases) {
  test(`${c.kind}: ${c.why}`, () => {
    const settings = { ...(c.settings || V.settings), enableVat: true, vatRate: 15 };
    const job = N.newOrder({
      project: 'x', margin: 30, clientId: c.clientId, priceOverride: c.want.typed,
      ...(c.want.write ? { currency: c.want.write } : {}),
      parts: [{ name: 'Hook', qty: 1, baseCost: 20 }],
    }, {
      orders: [], settings, clients: V.clients, now: Date.UTC(2026, 11, 24, 12),
      tokens: { tracking: Array(16).fill(1), quoteApproval: Array(16).fill(2) },
    });
    assert.equal(job.price, c.want.price);
    assert.equal(job.currency || null, c.want.currency);
    assert.equal(job.fxRate || null, c.want.fxRate);
    // What deposits, tax and payment links ask for.
    assert.equal(M.orderCurrency(job, { settings, clients: V.clients }), c.want.currency || 'SAR');
  });
}
