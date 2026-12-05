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

// ── #3044 re-review items (Dev Hub, Dec 5) ───────────────────────────────────
require('../lib/currencies.js');
const PR = require('../lib/portal-refresh.js');
const SAR = { currency: 'SAR' };

test('cashDue is cashDueRaw, rounded: one formula', () => {
  for (const o of [job({ giftCardDiscount: 199.995 }), job({ creditNotes: [{ id: 'CN', amount: 333.333 }] }), job({ paidAmount: 50 })]) {
    const raw = Pay.cashDueRaw(o, ctx).cash;
    assert.equal(Pay.cashDue(o, ctx).cash, Math.round(raw * 100) / 100);
  }
});

test('a quote\'s page deposit is what due asks: capped at the cash owed, and absent when nothing is owed', () => {
  const q = (over) => job(Object.assign({ status: 'quote', cloudDeposit: 300, trackingToken: 't' }, over));
  const pairs = [[q(), '300.00', 30000], [q({ giftCardDiscount: 900 }), '100.00', 10000], [q({ giftCardDiscount: 1000 }), undefined, null]];
  for (const [o, page, minor] of pairs) {
    const built = PR.payloadFor(o, { settings: SAR, clients: [], orders: [] });
    assert.equal(built.payload.depositAmount, page);
    assert.equal(built.due ? built.due.minor : null, minor);
  }
});

test('an accepted quote (an order now): the page charges its balance, and due says the same, never the deposit', () => {
  const o = job({ status: 'pending', quoteAcceptedAt: '2026-11-04', cloudDeposit: 300, trackingToken: 't' });
  const built = PR.payloadFor(o, { settings: SAR, clients: [], orders: [] });
  assert.equal(built.payload.depositAmount, undefined, 'the deposit button is on a quote only');
  assert.equal(built.payload.balanceDue, '1000.00');
  assert.deepEqual(built.due, { kind: 'total', minor: 100000, code: 'SAR' });
});

test('an expired published quote is owed ONE republish per expiry date', () => {
  const q = (over) => Object.assign({ id: 'Q1', status: 'quote', cloudPublished: true, trackingToken: 't', quoteExpiresAt: '2026-12-04' }, over || {});
  const ids = (list, today) => PR.expiredQuotesToRepublish(list, today).map((o) => o.id);
  assert.deepEqual(ids([q()], '2026-12-05'), ['Q1'], 'past its last day');
  assert.deepEqual(ids([q()], '2026-12-04'), [], 'its last day is still open');
  assert.deepEqual(ids([q({ portalExpiryPublished: '2026-12-04' })], '2026-12-05'), [], 'already republished for this expiry');
  assert.deepEqual(ids([q({ portalExpiryPublished: '2026-11-01' })], '2026-12-05'), ['Q1'], 'a changed expiry is owed again');
  assert.deepEqual(ids([q({ cloudPublished: false }), q({ status: 'pending' }), q({ portalTakedownPending: true }), q({ quoteExpiresAt: '' })], '2026-12-05'), []);
  assert.deepEqual(ids([q()], ''), [], 'no today, no answer');
});

test('the desktop sweep republishes each once, stamps it, and saves', () => {
  const W = require('../renderer/portal-watch.js');
  const g = globalThis;
  const saved = { p: g.printLog, r: g.republishPortalIfPublished, s: g.saveAll, R: g.KhaytPortalRefresh };
  const sent = [];
  let saves = 0;
  try {
    g.KhaytPortalRefresh = PR;
    g.printLog = [{ id: 'Q1', status: 'quote', cloudPublished: true, trackingToken: 't', quoteExpiresAt: '2026-12-04' }];
    g.republishPortalIfPublished = (id) => sent.push(id);
    g.saveAll = () => { saves++; };
    assert.equal(W.republishExpiredQuotes('2026-12-05'), 1);
    assert.equal(W.republishExpiredQuotes('2026-12-05'), 0, 'not twice');
    assert.deepEqual(sent, ['Q1']);
    assert.equal(g.printLog[0].portalExpiryPublished, '2026-12-04');
    assert.equal(saves, 1);
  } finally {
    g.printLog = saved.p; g.republishPortalIfPublished = saved.r; g.saveAll = saved.s; g.KhaytPortalRefresh = saved.R;
  }
  assert.match(read('renderer/portal-watch.js'), /portalWatchConfigured\(\)\) return;\n  republishExpiredQuotes\(\);/);
});
