'use strict';
/**
 * Every change to what a job owes republishes the customer's portal page (Dev Hub, Dec 5: the
 * #3044 review's stale `due`). Before, only a status move and shipping did: a hand-typed payment,
 * a cleared one, a void, a credit note or a price edit left the page, and the `due` the cloud
 * matches payments against, saying the old figure.
 *
 * The shared rules ASK for it (a `republish_portal` effect, which the Mac reads from the same
 * bundled lib); the desktop performs it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../lib/tax.js');
require('../lib/order-money.js');
const Pay = require('../lib/order-payment.js');
const Rev = require('../lib/invoice-reversal.js');
const Edit = require('../lib/order-edit.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const asks = (out) => (out.effects || []).some((e) => e && e.type === 'republish_portal');
const job = (over) => Object.assign({ id: 'J1', status: 'printing', price: 1000, paidAmount: 0, paymentStatus: 'unpaid' }, over || {});
const ctx = { settings: { currency: 'SAR' }, today: '2026-12-05', orders: [] };

test('a payment typed in asks for the page to be republished', () => {
  const o = job();
  assert.ok(asks(Pay.recordPayment(o, { amount: 400, method: 'cash', paidAt: '2026-12-05' }, Object.assign({}, ctx, { orders: [o] }))));
});

test('a cleared payment asks for it', () => {
  const o = job({ paidAmount: 400, paymentStatus: 'partial', paidAt: '2026-12-05' });
  assert.ok(asks(Pay.clearPayment(o)));
});

test('a refused payment asks for nothing (nothing changed)', () => {
  const o = job({ voidedAt: '2026-12-01T00:00:00Z' });
  const out = Pay.recordPayment(o, { amount: 100, method: 'cash' }, Object.assign({}, ctx, { orders: [o] }));
  assert.ok(out.refused);
  assert.equal(asks(out), false);
});

test('a void and a credit note ask for it', () => {
  assert.ok(asks(Rev.voidInvoice(job({ status: 'completed' }), { reason: 'x', now: '2026-12-05T09:00:00.000Z' })));
  assert.ok(asks(Rev.creditNote(job({ status: 'completed' }), { amount: 100, reason: 'x', now: '2026-12-05T09:00:00.000Z', id: 'CN-1' })));
  // refused: nothing asked
  const voided = job({ voidedAt: '2026-12-01T00:00:00Z' });
  assert.equal(asks(Rev.voidInvoice(voided, { now: '2026-12-05T09:00:00.000Z' })), false);
});

test('a price, discount or shipping edit asks for it; a due-date edit does not', () => {
  for (const change of [{ price: 900 }, { discountPct: 10 }, { shippingCost: 25 }]) {
    assert.ok(asks(Edit.applyEdit(job(), change, { now: Date.parse('2026-12-05T09:00:00Z'), id: 'e1' })), JSON.stringify(change));
  }
  assert.equal(asks(Edit.applyEdit(job(), { dueDate: '2026-12-20' }, { now: Date.parse('2026-12-05T09:00:00Z'), id: 'e1' })), false);
});

test('the desktop performs it: payment effects, void and credit note, and the job editor\'s money change', () => {
  const flows = read('renderer/order-flows.js');
  assert.match(flows, /case 'republish_portal':\n\s+if \(typeof republishPortalIfPublished === 'function'\) republishPortalIfPublished\(order\.id\);/);
  assert.match(flows, /if \(moneyOf\(order\) !== moneyBefore && typeof republishPortalIfPublished === 'function'\) republishPortalIfPublished\(order\.id\);/);
  // the snapshot is taken before anything in the save writes the money
  const save = flows.slice(flows.indexOf('const moneyBefore = moneyOf(order);'));
  assert.ok(save.indexOf('const moneyBefore') < save.indexOf('repriceTerms(order'), 'before the reprice');
  const inv = read('renderer/invoicing.js');
  assert.equal((inv.match(/runReversalEffects\(order, out\.effects\);/g) || []).length, 2, 'void and credit note');
  // a phone's payment over the LAN: its effects reach the host and republish_portal is an owed effect it drains
  assert.match(read('lib/lan-owed.js'), /republish_portal: 1/);
  assert.match(read('renderer/lan-owed-drain.js'), /case 'republish_portal':/);
});
