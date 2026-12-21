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

/** One payment on `store`, checked against `expect`; the book it wrote, or `store` on a refusal. */
function pay(store, amount, expect) {
  const r = R.orderPayment(store, 'o1', { amount, method: 'cash' }, clone(V.ctx));
  assert.equal(r.status, expect.status);
  if (r.status === 200) {
    const j = r.store.printLog.find((o) => o.id === 'o1');
    const a = j.paymentAudit[j.paymentAudit.length - 1];
    assert.deepEqual({ paidAmount: j.paidAmount, paymentStatus: j.paymentStatus, added: a.added, total: a.total },
      { paidAmount: expect.paidAmount, paymentStatus: expect.paymentStatus, added: expect.added, total: expect.total });
    assert.equal(r.body.order.paidAmount, expect.paidAmount, 'the phone is told the same figure');
    assert.equal(a.total, j.paidAmount, 'the audit\'s total is what the job holds (Fable on #3509, L2)');
    return r.store;
  }
  assert.equal(r.body.code || null, expect.code);
  assert.equal(r.body.balance === undefined ? null : r.body.balance, expect.balance);
  assert.equal(r.store, undefined, 'a refusal writes nothing');
  return store;
}

for (const v of V.cases) {
  test(v.name, () => {
    if (!v.steps) { pay(clone(v.book), v.amount, v.expect); return; }
    // A sequence: each payment on the book the one before it wrote.
    let store = clone(v.book);
    for (const step of v.steps) store = pay(store, step.amount, step.expect);
  });
}

test('the vectors carry Fable\'s cases: sequences, gift card, credit note and carry at three places, off the grid, KRW, 0.1 + 0.2', () => {
  const names = V.cases.map((c) => c.name).join('\n');
  for (const re of [/two calls, KWD/, /0\.1 then 0\.2/, /gift card/, /credit note/, /carried in/, /off the grid/, /KRW/, /over-precise/, /stored off the grid/]) {
    assert.match(names, re);
  }
  assert.ok(V.cases.filter((c) => c.steps).length >= 3);
});

test('the places are the payment rule\'s own (minorDigitsOf), so this route and the owner\'s sheet agree', () => {
  assert.equal(typeof P.minorDigitsOf, 'function');
  const settings = { currency: 'SAR' };
  assert.equal(P.minorDigitsOf({ currency: 'KWD' }, { settings, clients: [] }), 3);
  assert.equal(P.minorDigitsOf({ clientId: 'c' }, { settings, clients: [{ id: 'c', currency: 'BHD' }] }), 3);
  assert.equal(P.minorDigitsOf({}, { settings: { currency: 'OMR' }, clients: [] }), 3);
  assert.equal(P.minorDigitsOf({ currency: 'JPY' }, { settings, clients: [] }), 0);
  assert.equal(P.minorDigitsOf({}, { settings, clients: [] }), 2);
});

test('zero and negative amounts are refused before the job is looked up; a non-number is refused too', () => {
  const book = clone(V.cases[0].book);
  for (const amount of [0, -1, -0.001]) {
    const r = R.orderPayment(book, 'missing', { amount }, clone(V.ctx));
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'positive_only');
  }
  assert.equal(R.orderPayment(book, 'o1', { amount: '10.345' }, clone(V.ctx)).status, 400);
});
