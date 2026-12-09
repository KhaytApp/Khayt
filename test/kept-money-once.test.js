'use strict';
// Money fuzz r1 (Dec 9, regression of #3097 / #3150): Record payment's box holds paid + ALL kept money,
// and a save at or below the bill wrote the whole box as paid while the portal's, BNPL's or price cut's
// kept receipt stayed: the same money counted twice. The repro's two stories, both re-saved untouched.
const { test } = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');
const PO = require('../lib/portal-owner.js');
const ED = require('../lib/order-edit.js');

const settings = { currency: 'SAR' };
const clients = [];
const sheet = (book, x) => Object.assign({ today: '2026-12-09', settings, clients, orders: book, refuseOverCap: true, askOverCap: true, overpaidWrites: true }, x);
const opensAt = (o) => o.paidAmount + P.overpaidIn(o);   // renderer/order-flows.js openPaymentModal

test('r1 A: a portal excess, a price raise, Save untouched: paid stays 1000, 50 stays owed back (1050 in all)', () => {
  const o = { id: 'A', status: 'completed', date: '2026-11-01', price: 1000, paidAmount: 1000, paidGross: true, paidAt: '2026-11-01', paymentMethod: 'cash', paymentStatus: 'paid', trackingToken: 'tok' };
  const book = [o];
  PO.recordPortalPayment([{ token: 'tok', payment: { status: 'paid', amount: '50.00', ref: 'pay_1', at: Date.parse('2026-11-20T09:00:00Z') } }], 'tok', o,
    { today: '2026-11-20', settings, clients, orders: book, overpaidWrites: true, another: true });
  assert.equal(P.overpaidIn(o), 50);
  ED.applyJobEdit(o, { price: 1200 }, { now: Date.parse('2026-12-09T09:00:00Z'), id: 'e1', settings, clients });
  const box = opensAt(o);
  const out = P.recordPayment(o, { amount: box, method: 'cash', paidAt: '2026-11-01', key: 'manual:s:' + box }, sheet(book));
  assert.ok(!out.refused, JSON.stringify(out));
  assert.equal(o.paidAmount, 1000);
  assert.equal(P.overpaidIn(o), 50);
  assert.equal(o.paidAmount + P.overpaidIn(o), 1050, 'what the customer paid, once');
});

test('r1 B: a price cut kept as owed back, the price back up, Save untouched: paid 900 + 100 kept (1000 in all)', () => {
  const o = { id: 'B', status: 'completed', date: '2026-11-01', price: 900, paidAmount: 1000, paidGross: true, paidAt: '2026-11-01', paymentMethod: 'cash', paymentStatus: 'paid' };
  const book = [o];
  const pay = { amount: 1000, method: 'cash', paidAt: '2026-11-01', key: 'manual:s1:1000' };
  const ask = P.recordPayment(o, pay, sheet(book));
  P.resolvePaidAboveBill(o, Object.assign({ excess: ask.excess }, pay), 'keep', { today: '2026-12-08', settings, clients, orders: book, overpaidWrites: true });
  assert.deepEqual([o.paidAmount, P.overpaidIn(o)], [900, 100]);
  ED.applyJobEdit(o, { price: 1000 }, { now: Date.parse('2026-12-09T09:00:00Z'), id: 'e1', settings, clients });
  const box = opensAt(o);
  assert.equal(box, 1000);
  const out = P.recordPayment(o, { amount: box, method: 'cash', paidAt: '2026-11-01', key: 'manual:s2:1000' }, sheet(book));
  assert.ok(!out.refused, JSON.stringify(out));
  assert.equal(o.paidAmount + P.overpaidIn(o), 1000, 'the customer paid 1000, once');
});

test('r1: a real new payment through the same box still records it (portal 50 kept; 1050 → 1150 typed: paid 1100)', () => {
  const o = { id: 'C', status: 'completed', date: '2026-11-01', price: 1200, paidAmount: 1000, paidGross: true, paidAt: '2026-11-01', paymentMethod: 'cash', paymentStatus: 'partial',
    overpaid: { receipts: [{ key: 'portal:pay_1', at: '2026-11-20', amount: 50, method: 'portal' }], refunds: [] } };
  const book = [o];
  P.recordPayment(o, { amount: 1150, method: 'cash', paidAt: '2026-12-09', key: 'manual:s:1150' }, sheet(book));
  assert.equal(o.paidAmount, 1100);
  assert.equal(P.overpaidIn(o), 50);
});

test('the shared vectors (test/fixtures/kept-money-once-vectors.json) are what the rule writes', () => {
  const V = require('./fixtures/kept-money-once-vectors.json');
  for (const s of V.stories) {
    const o = JSON.parse(JSON.stringify(s.job));
    const book = [o];
    const out = P.recordPayment(o, s.save, { today: V.today, settings: V.settings, clients: [], orders: book, refuseOverCap: true, askOverCap: true, overpaidWrites: true });
    assert.ok(!out.refused, s.name + ': ' + JSON.stringify(out));
    assert.deepEqual({ paid: o.paidAmount, kept: P.overpaidIn(o) }, s.after, s.name);
  }
});
