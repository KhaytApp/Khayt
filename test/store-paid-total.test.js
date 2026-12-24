'use strict';
/* What a store order's paid total becomes as the job's price: test/fixtures/store-paid-total-vectors.json. */
const test = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'webstore-order']) require(`../lib/${f}.js`);
const J = require('../lib/store-order-job.js');
const W = require('../lib/webstore-order.js');
const M = require('../lib/order-money.js');
const T = require('../lib/tax.js');
const { cases, clients } = require('./fixtures/store-paid-total-vectors.json');

for (const c of cases) test(c.why, () => {
  const { settings, paidTotal, want } = c;
  assert.equal(J.priceOfPaid(paidTotal, settings), want.price);
  const reading = { lines: [{ name: 'Mystery', qty: 1, productId: null }] };
  const payload = { paidTotal, paid: true };
  assert.equal(J.askingPrice(reading, payload, { products: [], settings }).price, want.price);
  assert.equal(J.orderPrice(reading, payload, { products: [], settings }), want.price);
  const job = { price: want.price, ...(c.clientId ? { clientId: c.clientId } : {}), ...(c.currency ? { currency: c.currency } : {}) };
  assert.equal(M.orderGrossRaw(job, { settings, clients }), want.bill);
  assert.equal(W.paidTotal(payload, { settings }), want.payment, 'the payment is recorded whole');
});

test('whatever was paid, the bill is that or a cent under, never over', () => {
  for (const percent of [5, 8.25, 15, 20]) {
    const profile = { mode: 'exclusive', rates: [{ percent }] };
    const settings = { tax: { mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent }] } };
    for (let cents = 2; cents < 30000; cents += 1) {
      const bill = Math.round(T.computeTax(J.priceOfPaid(cents / 100, settings), profile).total * 100);
      assert.ok(bill === cents || bill === cents - 1, `${percent}%: paid ${cents}, billed ${bill}`);
    }
  }
});
