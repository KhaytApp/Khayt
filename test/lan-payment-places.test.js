'use strict';
/**
 * A MANAGER'S PAYMENT IS WORKED TO THE JOB'S OWN MINOR UNIT (iPhone week-52 review, Dev Hub Dec 21).
 *
 * lib/lan-rest.js orderPayment rounded every payment to cents, so a KWD job owing 10.345 recorded
 * 10.35 and its ceiling let a fils more in. Held to test/fixtures/lan-payment-places-vectors.json,
 * which the Mac (it serves this route from the same JS) and the iPhone hold to as well.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
global.KhaytCurrencies = require('../lib/currencies.js');
global.KhaytOrderMoney = require('../lib/order-money.js');
global.KhaytTax = require('../lib/tax.js');
const R = require('../lib/lan-rest.js');
const P = require('../lib/order-payment.js');
const V = require('./fixtures/lan-payment-places-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));

test('the vectors cover two places, three places, none, and an overpayment at three', () => {
  const cur = (c) => c.book.printLog[0].currency || 'shop';
  const has = (re) => V.cases.some((c) => re.test(c.name));
  for (const k of ['KWD', 'BHD', 'OMR', 'JOD', 'TND', 'IQD', 'SAR', 'USD', 'JPY']) assert.ok(V.cases.some((c) => cur(c) === k), k);
  assert.ok(has(/KWD overpayment/) && V.cases.some((c) => c.expect.code === 'over_balance' && String(c.expect.balance).split('.')[1]?.length === 3));
  assert.ok(has(/KWD customer/) && has(/KWD shop/));
});

for (const v of V.cases) {
  test(v.name, () => {
    const r = R.orderPayment(clone(v.book), 'o1', { amount: v.amount, method: 'cash' }, clone(V.ctx));
    assert.equal(r.status, v.expect.status);
    if (r.status === 200) {
      const j = r.store.printLog[0];
      const a = j.paymentAudit[j.paymentAudit.length - 1];
      assert.deepEqual({ paidAmount: j.paidAmount, paymentStatus: j.paymentStatus, added: a.added, total: a.total },
        { paidAmount: v.expect.paidAmount, paymentStatus: v.expect.paymentStatus, added: v.expect.added, total: v.expect.total });
      assert.equal(r.body.order.paidAmount, v.expect.paidAmount, 'the phone is told the same figure');
    } else {
      assert.equal(r.body.code || null, v.expect.code);
      assert.equal(r.body.balance === undefined ? null : r.body.balance, v.expect.balance);
      assert.equal(r.store, undefined, 'a refusal writes nothing');
    }
  });
}

test('the places are the payment rule\'s own (minorDigitsOf), so this route and the owner\'s sheet agree', () => {
  assert.equal(typeof P.minorDigitsOf, 'function');
  const settings = { currency: 'SAR' };
  assert.equal(P.minorDigitsOf({ currency: 'KWD' }, { settings, clients: [] }), 3);
  assert.equal(P.minorDigitsOf({ clientId: 'c' }, { settings, clients: [{ id: 'c', currency: 'BHD' }] }), 3);
  assert.equal(P.minorDigitsOf({}, { settings: { currency: 'OMR' }, clients: [] }), 3);
  assert.equal(P.minorDigitsOf({ currency: 'JPY' }, { settings, clients: [] }), 0);
  assert.equal(P.minorDigitsOf({}, { settings, clients: [] }), 2);
});

test('zero, negative and non-numbers are still refused before the job is looked up', () => {
  const book = clone(V.cases[0].book);
  for (const amount of [0, -1, -0.001]) {
    const r = R.orderPayment(book, 'missing', { amount }, clone(V.ctx));
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'positive_only');
  }
  assert.equal(R.orderPayment(book, 'o1', { amount: '10.345' }, clone(V.ctx)).status, 400);
});
