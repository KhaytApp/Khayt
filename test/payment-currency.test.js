'use strict';
/**
 * A pay-later link asked 100 SAR for a 100 USD job, and the 100 SAR was booked as 100 USD, paid in full.
 * What is asked is converted at the job's saved rate, and what comes in is booked in the job's currency.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../lib/currencies.js'); require('../lib/tax.js'); require('../lib/business-scope.js'); require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const R = require('../lib/bnpl-requests.js');
const B = require('../lib/bnpl-confirm.js');
const V = require('./fixtures/payment-currency-vectors.json');
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

for (const v of V.ask) {
  test('asks: ' + v.name, () => {
    assert.deepEqual(R.asked(copy(v.job), v.currency, { settings: copy(v.settings), orders: [] }), v.expect);
  });
}

test('a checkout carries what was asked, in both currencies, and a link keeps it', () => {
  const v = V.ask[0];
  const a = R.checkoutArgs(copy(v.job), 'tabby', { settings: copy(v.settings), orders: [] });
  for (const k of Object.keys(v.expect)) assert.equal(a[k], v.expect[k], k);
  const body = R.plan('checkout', { ...a, merchantCode: 'M' }, []).request.body;
  assert.equal(JSON.stringify(body).includes('"amount":"375.00"'), true, 'Tabby is asked for 375');
  const link = B.linkRecord('tabby', { ok: true, paymentId: 'pay-12345678' }, a);
  assert.deepEqual([link.amount, link.currency, link.askedAmount, link.jobCurrency, link.rate], [100, 'SAR', 375, 'USD', 3.75],
    'amount is the job\'s: an older Khayt on the same synced book books it right');
  assert.equal(B.paymentFor(copy(v.job), link).amount, 100);
});

for (const v of V.book) {
  test('books: ' + v.name, () => {
    const o = copy(v.job);
    o.bnplLinks = [copy(v.link)].concat(v.second ? [copy(v.second)] : []);
    const ctx = () => Object.assign({ settings: copy(V.settings), orders: [o], overpaidWrites: true }, 'received' in v ? { received: copy(v.received) } : {});
    const out = B.recordPaid(o, o.bnplLinks[0], V.today, ctx());
    if (v.twice) assert.equal(B.recordPaid(o, o.bnplLinks[0], V.today, ctx()).repeat, true);
    if (v.second) assert.equal(B.recordPaid(o, o.bnplLinks[1], V.today, ctx()).unapplied === true, v.expect.secondUnapplied);
    const owed = Math.round(P.manualCap(o, { settings: V.settings, orders: [o] }).owedNow * 100) / 100;
    assert.equal(o.paidAmount, v.expect.paid, 'paid');
    assert.equal(P.owedBackOf(o, [o], { settings: V.settings }), v.expect.owedBack, 'owed back');
    assert.equal(owed, v.expect.owed, 'still owed');
    assert.equal(out.heldFor, v.expect.heldFor);
    assert.equal(o.bnplLinks[0].askedShort === true, v.expect.askedShort === true, 'asked too little');
    assert.equal(B.askedShortLinks(o, { settings: V.settings, orders: [o] }).length, v.expect.askedShort ? 1 : 0);
    if (v.expect.heldFor) {
      const before = JSON.stringify(o);
      assert.equal(B.applyUnapplied(o, v.link.id, V.today, { settings: V.settings, orders: [o], overpaidWrites: true }).refused, v.expect.heldFor, 'Apply cannot guess it either');
      assert.equal(JSON.stringify(o), before);
      assert.equal(B.dismissUnapplied(o, v.link.id, V.today).ok, true);
      assert.equal(o.paidAmount, v.expect.paid);
    } else {
      assert.equal(B.bookedBare(o, { settings: V.settings }).length, 0, 'what this version books is never listed as wrong');
    }
  });
}

for (const v of V.refund) test('gives back: ' + v.name, () => assert.deepEqual(B.refundIn(copy(v.link), v.amount), v.expect));

for (const v of V.bare) {
  test('booked by an older version: ' + v.name, () => {
    const o = copy(v.job);
    const before = JSON.stringify(o);
    assert.deepEqual(B.bookedBare(o, { settings: v.settings }).map(({ got, booked, worth }) => ({ got, booked, worth })), v.expect);
    assert.equal(JSON.stringify(o), before, 'only listed');
    if (v.expect.length) {
      assert.equal(B.reviewBooked(o, o.bnplLinks[0].id, V.today).ok, true);
      assert.equal(B.bookedBare(o, { settings: v.settings }).length, 0);
      assert.equal(o.paidAmount, v.job.paidAmount, 'no money moved');
    }
  });
}

test('a held payment is applied once the job has a rate', () => {
  const o = copy(V.ask[6].job);
  o.bnplLinks = [{ provider: 'tabby', id: 'p', amount: 100, currency: 'SAR', state: 'paid', remoteStatus: 'CLOSED' }];
  const ctx = { settings: V.settings, orders: [o], overpaidWrites: true };
  assert.equal(B.recordPaid(o, o.bnplLinks[0], V.today, ctx).heldFor, 'no_rate');
  o.fxRate = 3.75;
  assert.equal(B.applyUnapplied(o, 'p', V.today, ctx).refused, undefined);
  assert.equal(o.paidAmount, 26.67);
  assert.equal(o.bnplLinks[0].heldFor, undefined);
});

test('a refund hint is given only when one pay-later payment is on the job', () => {
  const l = (id) => ({ id, recordedAt: V.today, recordedAmount: 100, recordedRate: 3.75, received: { amount: 375, currency: 'SAR' } });
  assert.deepEqual(B.refundHint({ bnplLinks: [l('a')] }, 20), { amount: 75, currency: 'SAR' });
  assert.equal(B.refundHint({ bnplLinks: [l('a'), l('b')] }, 20), null);
  assert.equal(B.refundHint({ bnplLinks: [l('a')] }, 120), null, 'more than it paid');
});

test('what the provider says it took', () => {
  const tabby = (replies) => R.plan('check', { provider: 'tabby', id: 'pay-12345678', currency: 'SAR' }, replies).result;
  const ok = (data) => ({ ok: true, status: 200, data });
  assert.equal(tabby([ok({ status: 'CLOSED', amount: '375.00', currency: 'SAR' })]).received, null, 'what was authorised is not what was captured');
  assert.deepEqual(tabby([ok({ status: 'CLOSED', amount: '375.00', currency: 'SAR', captures: [{ amount: '100.10' }, { amount: '49.90' }] })]).received, { amount: 150, currency: 'SAR' }, 'closed after a part was captured');
  assert.equal(tabby([ok({ status: 'CLOSED' })]).received, null);
  assert.equal('received' in tabby([ok({ status: 'CREATED', amount: '375.00', currency: 'SAR' })]), false, 'nothing came in yet');
  const tamara = R.plan('check', { provider: 'tamara', id: 'ord-12345678', currency: 'SAR' }, [ok({ status: 'fully_captured', total_amount: { amount: 375, currency: 'SAR' } })]).result;
  assert.deepEqual(tamara.received, { amount: 375, currency: 'SAR' });
});

test('Stripe takes whole units of each currency', () => {
  assert.equal(R.stripeUnits(375, 'sar'), 37500);
  assert.equal(R.stripeUnits(1500, 'JPY'), 1500);
  assert.equal(R.stripeUnits(10.35, 'KWD'), 10350);
  assert.match(read('lib/main/payment-links.js'), /stripeUnits\(amount, currency \|\| 'sar'\)/);
});

test('the pay-later window asks each service through the shared rule', () => {
  const src = read('renderer/integrations.js');
  const at = src.indexOf('async function openBnplModal');
  const body = src.slice(at, src.indexOf('\n}\n', at));
  assert.match(body, /KhaytBnplRequests\.asked\(order, cfg\.currency, bnplCtx\)/);
  assert.match(body, /amount: ask\.amount, currency: ask\.currency/);
  assert.match(body, /jobAmount: bnplArgs\.jobAmount, jobCurrency: bnplArgs\.jobCurrency, rate: bnplArgs\.rate/);
  assert.doesNotMatch(body, /currencySymbol\(\)/, 'a job\'s amount never carries the shop\'s symbol');
});
