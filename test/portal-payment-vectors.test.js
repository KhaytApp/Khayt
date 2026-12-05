'use strict';
/**
 * Portal payments, "Same payment, or another one?" (payments design rev 3, R1): the pre-check
 * portalPaymentQuestion, recordPortalPayment's `{ another: true }`, and the shared vectors the
 * Mac's port is held to (test/fixtures/portal-payment-vectors.json).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js');
require('../lib/order-money.js');
require('../lib/order-payment.js');
const P = require('../lib/portal-owner.js');
const V = require('./fixtures/portal-payment-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));

test('the vectors are what the rule says (regenerate with scripts/write-portal-payment-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-portal-payment-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('the vectors cover every outcome the question was asked for', () => {
  const names = V.vectors.map((v) => v.name.split(':')[0]);
  for (const want of ['recorded', 'already', 'settled', 'no_amount', 'clamped', 'matched-same', 'another']) {
    assert.ok(names.includes(want), want);
  }
});

test('every vector replays against the lib, in this run\'s own time zone too (days come from the vector, not the clock)', () => {
  for (const v of V.vectors) {
    const items = [{ token: 'tok1', kind: 'quote', action: null, payment: v.payment }];
    const ctx = Object.assign({ settings: v.settings, clients: [] }, v.ctx);
    if (new Date(v.payment.at || 0).getTimezoneOffset() !== 0 && v.payment.at) continue;   // day read locally: UTC runs only
    const order = clone(v.order);
    assert.deepEqual(P.portalPaymentQuestion(clone(items), 'tok1', clone(order), ctx), v.expect.question, v.name);
    const r = P.recordPortalPayment(clone(items), 'tok1', order, ctx);
    assert.equal(r.outcome, v.expect.outcome, v.name);
    assert.equal(r.amount, v.expect.amount, v.name);
  }
});

test('the question is asked exactly when, without `another`, the payment would be skipped as matched', () => {
  for (const v of V.vectors) {
    const items = [{ token: 'tok1', kind: 'quote', action: null, payment: v.payment }];
    const ctx = Object.assign({ settings: v.settings, clients: [] }, v.ctx, { another: false });
    const q = P.portalPaymentQuestion(clone(items), 'tok1', clone(v.order), ctx);
    const without = P.recordPortalPayment(clone(items), 'tok1', clone(v.order), ctx);
    assert.equal(q.ask, without.outcome === 'matched', v.name);
  }
});

test('the pre-check never changes the job', () => {
  for (const v of V.vectors) {
    const order = clone(v.order);
    const before = JSON.stringify(order);
    P.portalPaymentQuestion([{ token: 'tok1', payment: v.payment }], 'tok1', order, Object.assign({ settings: v.settings }, v.ctx));
    assert.equal(JSON.stringify(order), before, v.name);
  }
});

test('Another, then Same on a second look: once per key — the second look is already, and nothing doubles', () => {
  const v = V.vectors.find((x) => x.name.startsWith('another:'));
  const items = [{ token: 'tok1', kind: 'quote', action: null, payment: v.payment }];
  const order = clone(v.order);
  const ctx = Object.assign({ settings: v.settings, clients: [] }, v.ctx);
  assert.equal(P.recordPortalPayment(items, 'tok1', order, ctx).outcome, 'recorded');
  assert.equal(order.paidAmount, 600);
  assert.equal(order.portalPayments.at(-1).another, true, 'the note says a person called it another payment');
  assert.equal(P.recordPortalPayment(items, 'tok1', order, Object.assign({}, ctx, { another: false })).outcome, 'already');
  assert.equal(P.recordPortalPayment(items, 'tok1', order, ctx).outcome, 'already');
  assert.equal(order.paidAmount, 600);
  assert.deepEqual(P.portalPaymentQuestion(items, 'tok1', order, ctx), { ask: false, outcome: 'already' });
});

test('an undone "another" payment comes off again, as any recorded one', () => {
  const v = V.vectors.find((x) => x.name.startsWith('another:'));
  const order = clone(v.order);
  const r = P.recordPortalPayment([{ token: 'tok1', payment: v.payment }], 'tok1', order, Object.assign({ settings: v.settings, clients: [] }, v.ctx));
  assert.equal(P.undoPortalPayment(order, r.key, { settings: v.settings }).ok, true);
  assert.equal(order.paidAmount, 300);
});
