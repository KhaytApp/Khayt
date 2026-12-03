'use strict';
/**
 * The shared payment rule refuses a payment on a voided or credited invoice (Mac lane via Dev Hub,
 * Dec 3), made safe for its two shared callers first:
 *  1. lib/payment-plan.js recordRowPayment: a refused payment never marks an instalment paid.
 *  2. Money already RECEIVED (the portal, Tabby/Tamara) is never dropped: it is recorded, and the
 *     job flagged `paidAfterVoid` with the notice `inv.paid_after_void` for a refund or re-invoice.
 *  3. Then recordPayment refuses: { refused: 'voided', notices: [{ type: 'refused', key: 'inv.already_voided' }] }.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'calculator-cost', 'order-new', 'order-edit']) require('../lib/' + f + '.js');
const P = globalThis.KhaytOrderPayment;
const PP = require('../lib/payment-plan.js');
const PO = require('../lib/portal-owner.js');

const ctx = { settings: {}, today: '2026-12-03' };
const job = (o) => Object.assign({ id: 'J', status: 'completed', price: 500, paidAmount: 0, paymentStatus: 'unpaid' }, o);
const clone = (o) => JSON.parse(JSON.stringify(o));

test('3: a payment typed against a voided or a credited invoice is refused, and nothing changes', () => {
  for (const mark of [{ voidedAt: '2026-12-01T00:00:00Z' }, { creditedAt: '2026-12-01T00:00:00Z', creditNotes: [{ id: 'CN', amount: 500 }] }]) {
    const order = job(mark);
    const before = clone(order);
    const out = P.recordPayment(order, { amount: 500, method: 'cash', paidAt: '2026-12-03' }, ctx);
    assert.equal(out.refused, 'voided');
    assert.deepEqual(out.notices, [{ type: 'refused', key: 'inv.already_voided' }]);
    assert.deepEqual(out.effects, [{ type: 'toast_refused', key: 'inv.already_voided' }]);
    assert.deepEqual(order, before, 'nothing written');
  }
  // A live invoice is unchanged by this.
  const live = job({});
  const ok = P.recordPayment(live, { amount: 200, method: 'cash' }, ctx);
  assert.equal(ok.refused, undefined);
  assert.equal(live.paidAmount, 200);
  assert.equal('paidAfterVoid' in live, false);
});

test('2: money already received on a voided invoice is recorded, flagged, and said — never dropped; flags add up', () => {
  const order = job({ voidedAt: '2026-12-01T00:00:00Z' });
  const out = P.recordPayment(order, { amount: 200, method: 'other', paidAt: '2026-12-02' }, Object.assign({ received: true }, ctx));
  assert.equal(out.refused, undefined);
  assert.equal(order.paidAmount, 200);
  assert.deepEqual(order.paidAfterVoid, { at: '2026-12-02', amount: 200 });
  assert.deepEqual(out.notices, [{ type: 'paid_after_void', key: 'inv.paid_after_void' }]);
  P.recordPayment(order, { amount: 300, method: 'other', paidAt: '2026-12-03' }, Object.assign({ received: true }, ctx));
  assert.deepEqual(order.paidAfterVoid, { at: '2026-12-03', amount: 300 }, 'the second 100 adds to the first 200');
});

test('2: the portal records a customer\'s payment on a voided job (it used to note it as "settled" and drop it), and on a credited one', () => {
  for (const mark of [{ voidedAt: '2026-12-01T00:00:00Z' }, { creditedAt: '2026-12-01T00:00:00Z', creditNotes: [{ id: 'CN', amount: 500 }] }]) {
    const order = job(mark);
    const items = [{ token: 'T', payment: { status: 'paid', amount: '150', at: '2026-12-02T09:00:00Z', ref: 'pay_1' } }];
    const out = PO.recordPortalPayment(items, 'T', order, ctx);
    assert.equal(out.outcome, 'recorded', JSON.stringify(mark));
    assert.equal(order.paidAmount, 150);
    assert.equal(order.paidAfterVoid.amount, 150);
    assert.ok(out.notices.some((n) => n.key === 'inv.paid_after_void'));
    assert.equal(PO.recordPortalPayment(items, 'T', order, ctx).outcome, 'already', 'once');
  }
});

test('1: a refused payment never marks a plan\'s instalment paid', () => {
  const order = job({ voidedAt: '2026-12-01T00:00:00Z', price: 2120, paidAmount: 1000, instalmentBase: 1000,
    instalments: [{ id: 'A', amount: 373.34, dueDate: '2026-12-18', note: '', paid: false, paidAt: null }] });
  const before = clone(order);
  const r = PP.recordRowPayment(order, 'A', { method: 'mada', paidAt: '2026-12-03' }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'voided');
  assert.deepEqual(order, before, 'the row is not paid and no money is in');
  // A live plan still records.
  const live = job({ price: 2120, paidAmount: 1000, instalmentBase: 1000, instalments: [{ id: 'A', amount: 373.34, dueDate: '2026-12-18', note: '', paid: false, paidAt: null }] });
  assert.equal(PP.recordRowPayment(live, 'A', { method: 'mada', paidAt: '2026-12-03' }, ctx).ok, true);
  assert.equal(live.instalments[0].paid, true);
});

test('the desktop hosts: Tabby/Tamara and the portal pass received, and say the notice', () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(r('renderer/bnpl-watch.js'), /\{ today: localDateStr\(\), settings, received: true \}/);
  assert.match(r('renderer/bnpl-watch.js'), /n\.type === 'paid_after_void'\)\) toast\(t\('inv\.paid_after_void'\)/);
  assert.match(r('renderer/integrations.js'), /n\.type === 'paid_after_void'\)\) toast\(t\('inv\.paid_after_void'\)/);
  assert.match(r('lib/portal-owner.js'), /settings: c\.settings, received: true \}/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) assert.ok(r(`renderer/locales/${l}.js`).includes('"inv.paid_after_void"'), l);
});
