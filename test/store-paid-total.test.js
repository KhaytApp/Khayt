'use strict';
/* What a store order's paid total becomes as the job's price: test/fixtures/store-paid-total-vectors.json. */
const test = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'webstore-order']) require(`../lib/${f}.js`);
const J = require('../lib/store-order-job.js');
const W = require('../lib/webstore-order.js');
const M = require('../lib/order-money.js');
const T = require('../lib/tax.js');
const Pay = require('../lib/order-payment.js');
const H = require('../lib/storefront-webhook.js');
const { cases, clients, webhooks } = require('./fixtures/store-paid-total-vectors.json');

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

for (const c of webhooks) test(c.why, () => {
  const { order } = H.record(c.source, c.payload, { printLog: [], settings: c.settings }, { id: 'w1', day: '2026-12-24', at: '2026-12-24T09:00:00.000Z' });
  assert.equal(order.price, c.want.price);
  assert.equal(order.currency, c.want.currency);
  assert.equal(order.priceToSet, c.want.priceToSet);
  assert.equal(order.paidAmount, undefined, 'a webhook records no payment');
  assert.equal(M.orderGrossRaw(order, { settings: c.settings, clients }), c.want.bill);
});

test('the cent a bill can be under is settled, never owed back', () => {
  const settings = { currency: 'SAR', tax: { mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent: 15 }] } };
  for (const overpaidWrites of [false, true]) {
    const job = { id: 'J', price: J.priceOfPaid(100.01, settings) };
    const r = Pay.recordPayment(job, { amount: 100.01, method: 'other', paidAt: '2026-12-24' }, { settings, orders: [], clients: [], today: '2026-12-24', overpaidWrites });
    assert.deepEqual([r.refused, r.notices, job.paymentStatus, Pay.owedBackOf(job, [job], { settings })], [undefined, [], 'paid', 0]);
  }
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

test('dinars: under what was paid by less than one step of the bill, never over; one fils once a bill has three decimals', () => {
  const settings = { currency: 'KWD', tax: { mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent: 5 }] } };
  const gross = M.orderGrossRaw, worst = () => {
    let most = 0;
    for (let k = 1; k < 20000; k += 1) {
      const under = Math.round(k - M.orderGrossRaw({ price: J.priceOfPaid(k / 1000, settings, true), currency: 'KWD' }, { settings, clients: [] }) * 1000);
      assert.ok(under >= 0, `paid ${k / 1000}`);
      most = Math.max(most, under);
    }
    return most;
  };
  assert.equal(worst(), 9);
  try { M.orderGrossRaw = (o) => Math.round(o.price * 1.05 * 1000) / 1000; assert.ok(worst() <= 1); } finally { M.orderGrossRaw = gross; }
});
