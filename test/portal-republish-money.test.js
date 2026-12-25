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
globalThis.shopField = (f) => (f === 'biz' ? 'Najd Prints' : '');   // without a shop name no page nobody is known for is sent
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

test('a quote\'s page deposit is what due asks: what is LEFT after payments, capped at the cash owed, none when nothing is owed', () => {
  const q = (over) => job(Object.assign({ status: 'quote', cloudDeposit: 300, trackingToken: 't' }, over));
  const pairs = [[q(), '300.00', 30000], [q({ paidAmount: 100 }), '200.00', 20000], [q({ paidAmount: 300 }), undefined, null],
    [q({ giftCardDiscount: 900 }), '100.00', 10000], [q({ giftCardDiscount: 1000 }), undefined, null]];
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

test('an EXPIRED quote asks no deposit on its page either (the cloud\'s deposit block does not check expiry)', () => {
  const o = job({ status: 'quote', cloudDeposit: 300, trackingToken: 't', quoteExpiresAt: '2026-12-04' });
  const past = PR.payloadFor(o, { settings: SAR, clients: [], orders: [], today: '2026-12-05' });
  assert.equal(past.payload.depositAmount, undefined);
  assert.equal(past.due, undefined);
  const lastDay = PR.payloadFor(o, { settings: SAR, clients: [], orders: [], today: '2026-12-04' });
  assert.equal(lastDay.payload.depositAmount, '300.00');
});

test('page amounts are printed from the same minor units, at the currency\'s own decimals', () => {
  const kwd = PR.payloadFor(job({ currency: 'KWD', price: 12.345, trackingToken: 't' }), { settings: SAR, clients: [], orders: [] });
  assert.equal(kwd.payload.balanceDue, '12.345');
  assert.equal(kwd.payload.amount, '12.345');
  assert.equal(kwd.due.minor, 12345);
  const jpy = PR.payloadFor(job({ currency: 'JPY', price: 1500, trackingToken: 't' }), { settings: SAR, clients: [], orders: [] });
  assert.equal(jpy.payload.balanceDue, '1500');
});

test('a cancelled job asks for nothing on its page, as its due says', () => {
  const p = PR.payloadFor(job({ status: 'cancelled', trackingToken: 't' }), { settings: SAR, clients: [], orders: [] });
  assert.equal(p.payload.balanceDue, undefined);
  assert.equal(p.due, undefined);
});

test('removing a carry asks for the republish, and the job page performs it (and on its undo)', () => {
  const V = { id: 'V', status: 'completed', price: 400, paidAmount: 400, paidAt: '2026-10-20', voidedAt: '2026-11-01T09:00:00.000Z' };
  const J = job({ id: 'J', carriedFrom: { jobId: 'V', amount: 400, currency: 'SAR', id: 'c1', at: '2026-11-02' } });
  const out = Pay.removeCarry(J, { settings: SAR, orders: [V, J], now: '2026-12-05T09:00:00.000Z' });
  assert.ok(out.removed);
  assert.ok(asks(out));
  const jp = read('renderer/job-page.js');
  assert.match(jp, /const out = OP\.removeCarry\([^\n]*\n\s+if \(!out\.removed\) return;\n[^\n]*\n\s+if \(typeof global\.runPaymentEffects === 'function'\) global\.runPaymentEffects\(job, out\.effects\);/);
  assert.match(jp, /global\.saveAll\(\); if \(typeof global\.republishPortalIfPublished === 'function'\) global\.republishPortalIfPublished\(job\.id\); render\(\); \},/, 'its undo too');
});

test('a republish that fails is OWED: marked, saved, and retried on the next look until it goes through', async () => {
  const inte = read('renderer/integrations.js');
  assert.match(inte, /\.then\(\(r\) => \(r && r\.ok \? 'published' : Promise\.reject/, 'only a 2xx (ok) counts');
  // a failure goes through lib/portal-refresh.js republishFailed (backoff, give up on refusals): test/portal-republish-backoff.test.js
  assert.match(inte, /settle\(KhaytPortalRefresh\.republishFailed\(order, \{ status: e && e\.status, now: Date\.now\(\) \}\)\);\n\s+return 'failed';/);
  const W = require('../renderer/portal-watch.js');
  const g = globalThis;
  const saved = { p: g.printLog, r: g.republishPortalIfPublished };
  const asked = [];
  try {
    g.printLog = [{ id: 'A', portalRepublishOwed: true }, { id: 'B' }, { id: 'C', portalRepublishOwed: true }];
    g.republishPortalIfPublished = async (id) => { asked.push(id); return id === 'A' ? 'published' : 'failed'; };
    const n = await W.retryOwedRepublishes();
    assert.deepEqual(asked, ['A', 'C'], 'only the owed ones');
    assert.equal(n, 1);
  } finally {
    g.printLog = saved.p; g.republishPortalIfPublished = saved.r;
  }
});

test('the expiry sweep stamps ONLY a confirmed publish; a failed or skipped one is tried again', async () => {
  const W = require('../renderer/portal-watch.js');
  const g = globalThis;
  const saved = { p: g.printLog, r: g.republishPortalIfPublished, s: g.saveAll, R: g.KhaytPortalRefresh };
  let answer = 'failed';
  let saves = 0;
  const sent = [];
  try {
    g.KhaytPortalRefresh = PR;
    g.printLog = [{ id: 'Q1', status: 'quote', cloudPublished: true, trackingToken: 't', quoteExpiresAt: '2026-12-04' }];
    g.republishPortalIfPublished = async (id) => { sent.push(id); return answer; };
    g.saveAll = () => { saves++; };
    assert.equal(await W.republishExpiredQuotes('2026-12-05'), 0, 'failed: not stamped');
    assert.equal(g.printLog[0].portalExpiryPublished, undefined);
    answer = 'skipped';
    assert.equal(await W.republishExpiredQuotes('2026-12-05'), 0, 'skipped: not stamped');
    answer = 'published';
    assert.equal(await W.republishExpiredQuotes('2026-12-05'), 1);
    assert.equal(g.printLog[0].portalExpiryPublished, '2026-12-04');
    assert.equal(await W.republishExpiredQuotes('2026-12-05'), 0, 'not twice');
    assert.deepEqual(sent, ['Q1', 'Q1', 'Q1']);
    assert.equal(saves, 1);
  } finally {
    g.printLog = saved.p; g.republishPortalIfPublished = saved.r; g.saveAll = saved.s; g.KhaytPortalRefresh = saved.R;
  }
  const watch = read('renderer/portal-watch.js');
  assert.match(watch, /_portalWatchBusy = true;\n\s+_portalWatchedAt = now;\n\s+try \{\n(?:\s+\/\/[^\n]*\n)*\s+await retryOwedRepublishes\(now\);\n\s+await republishExpiredQuotes\(\);/, 'inside the minute gap and the busy flag');
});
