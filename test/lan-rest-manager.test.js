'use strict';
/**
 * lib/lan-rest.js — the manager phone's routes (manager-routes-contract.md,
 * Dec 3). A phone without book:write sends each edit through one of these
 * instead of a whole record, so every refusal here is one the phone shows.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/lan-rest.js');

const NOW = Date.UTC(2026, 11, 3, 9, 0, 0);
const ctx = { nowMs: NOW, today: '2026-12-03', actor: { device: 'dev-mgr-1', role: 'manager' } };
const book = () => ({
  settings: { currency: 'SAR' },
  printLog: [
    { id: 'o1', project: 'Bracket', status: 'completed', price: 100, paidAmount: 20, paymentStatus: 'partial' },
    { id: 'o2', project: 'Gone', status: 'cancelled', price: 50 },
    { id: 'o3', project: 'Plan', status: 'completed', price: 100, paidAmount: 60, instalmentBase: 0,
      instalments: [{ amount: 60, paid: true, recorded: true }] },
  ],
});

// ── PAYMENT ───────────────────────────────────────────────────────────────

test('payment: the amount received is ADDED to the live book, by the shared rule, with who recorded it', () => {
  const r = R.orderPayment(book(), 'o1', { amount: 50, method: 'cash' }, { ...ctx, rand: 'ab12' });
  assert.equal(r.status, 200);
  const o = r.store.printLog.find((x) => x.id === 'o1');
  assert.equal(o.paidAmount, 70);
  assert.equal(o.paymentMethod, 'cash');
  assert.equal(o.paymentStatus, 'partial');
  assert.equal(o.paidAt, '2026-12-03');
  assert.equal(o.paymentAudit.length, 1);
  const line = o.paymentAudit[0];
  assert.match(line.id, /^pay-/);
  assert.deepEqual({ ...line, id: 'x' }, { id: 'x', at: new Date(NOW).toISOString(), device: 'dev-mgr-1', role: 'manager', added: 50, total: 70, method: 'cash' });
  assert.equal(r.body.paymentId, line.id, 'the reply names the payment');
  assert.equal(r.emit.payload.paymentId, line.id);
  assert.ok(r.emit.payload.effects.some((e) => e.type === 'webhook' && e.event === 'payment_received'));
  assert.ok(!r.emit.payload.effects.some((e) => /^toast|^save$|^render$/.test(e.type)), 'no desk-only effects for the host');
});

test('payment: paying the rest settles the job', () => {
  const r = R.orderPayment(book(), 'o1', { amount: 80, method: 'card' }, ctx);
  assert.equal(r.status, 200);
  assert.equal(r.store.printLog[0].paymentStatus, 'paid');
});

/** #2941's read, D2: two phones on stale copies both counted, never the second overwriting the first. */
test('payment: two phones each recording money on a stale copy both count', () => {
  const cur = book();
  cur.printLog[0].price = 200;
  // Both phones last saw 20 paid. A takes 50, B takes 70; each sends what IT received.
  const a = R.orderPayment(cur, 'o1', { amount: 50, method: 'cash' }, { ...ctx, rand: 'aaaa', actor: { device: 'A', role: 'manager' } });
  const b = R.orderPayment(a.store, 'o1', { amount: 70, method: 'card' }, { ...ctx, rand: 'bbbb', actor: { device: 'B', role: 'manager' } });
  assert.equal(b.status, 200);
  const o = b.store.printLog[0];
  assert.equal(o.paidAmount, 140, '20 + 50 + 70: no money lost');
  assert.deepEqual(o.paymentAudit.map((l) => [l.device, l.added, l.total]), [['A', 50, 70], ['B', 70, 140]]);
  assert.notEqual(o.paymentAudit[0].id, o.paymentAudit[1].id, 'each payment its own id');
});

test('payment: zero or less is a refund — the owner\'s, nothing changes', () => {
  for (const amount of [0, -5, 0.001]) {
    const cur = book();
    const r = R.orderPayment(cur, 'o1', { amount, method: 'cash' }, ctx);
    assert.equal(r.status, 400, `amount ${amount}`);
    assert.equal(r.body.code, 'positive_only');
    assert.equal(r.store, undefined, 'no write');
    assert.equal(cur.printLog[0].paidAmount, 20);
  }
});

test('payment: the old absolute totalPaid is refused, never read the old way', () => {
  for (const body of [{ totalPaid: 70 }, { totalPaid: 70, amount: 50 }]) {
    const r = R.orderPayment(book(), 'o1', body, ctx);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'amount_required');
    assert.equal(r.store, undefined);
  }
});

test('payment: more than the LIVE balance is 409 with the balance, never capped in silence', () => {
  const r = R.orderPayment(book(), 'o1', { amount: 80.5, method: 'cash' }, ctx);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'over_balance');
  assert.equal(r.body.balance, 80);
  assert.equal(r.store, undefined);
  // The second of two phones is measured against what the first already recorded.
  const first = R.orderPayment(book(), 'o1', { amount: 60, method: 'cash' }, ctx);
  const second = R.orderPayment(first.store, 'o1', { amount: 30, method: 'cash' }, ctx);
  assert.equal(second.status, 409);
  assert.equal(second.body.balance, 20);
});

test('payment: the recorder comes from the host, never from the body', () => {
  const r = R.orderPayment(book(), 'o1', { amount: 10, method: 'cash', device: 'forged', role: 'owner' },
    { ...ctx, actor: { device: 'dev-op', role: 'operator' } });
  const a = r.store.printLog[0].paymentAudit[0];
  assert.equal(a.device, 'dev-op');
  assert.equal(a.role, 'operator');
});

test('payment: the audit keeps the newest fifty', () => {
  const cur = book();
  cur.printLog[0].paymentAudit = Array.from({ length: 50 }, (_, i) => ({ at: String(i) }));
  const a = R.orderPayment(cur, 'o1', { amount: 10, method: 'cash' }, ctx).store.printLog[0].paymentAudit;
  assert.equal(a.length, 50);
  assert.equal(a[0].at, '1');
  assert.equal(a[49].total, 30);
});

test('payment: refused for a missing job, a cancelled one, or a body that is not a number', () => {
  assert.equal(R.orderPayment(book(), 'nope', { amount: 10 }, ctx).status, 404);
  const c = R.orderPayment(book(), 'o2', { amount: 10 }, ctx);
  assert.equal(c.status, 409);
  assert.equal(c.body.code, 'not_payable');
  for (const amount of ['30', null, undefined, NaN, Infinity]) {
    assert.equal(R.orderPayment(book(), 'o1', { amount }, ctx).status, 400, String(amount));
  }
});

test('payment: a plan\'s floor is the shared rule\'s refusal, passed on', () => {
  // o3 has 60 recorded by its plan; adding to 80 is allowed, the rule sees no floor problem.
  assert.equal(R.orderPayment(book(), 'o3', { amount: 20, method: 'cash' }, ctx).status, 200);
});

// ── SHIP, MARK SHIPPED, QUOTE SHARED ──────────────────────────────────────

const jobs = () => ({
  settings: {},
  printLog: [
    { id: 'd1', status: 'completed', project: 'Done', machineId: 'm1', printTime: 3 },
    { id: 'd2', status: 'completed', project: 'Arrived', deliveredAt: '2026-11-01T00:00:00Z' },
    { id: 'p1', status: 'printing', project: 'Busy' },
    { id: 'q1', status: 'quote', project: 'Ask' },
    { id: 'q2', status: 'quote', project: 'Sent', quoteSharedAt: '2026-11-30T00:00:00.000Z' },
  ],
});

test('mark shipped: the shared rule stamps shippedAt; unfinished or delivered jobs are 409', () => {
  const r = R.orderShipped(jobs(), 'd1', ctx);
  assert.equal(r.status, 200);
  assert.equal(r.store.printLog[0].shippedAt, new Date(NOW).toISOString());
  assert.equal(r.store.printLog[0].status, 'completed', 'the status is left alone');
  assert.ok(r.emit.payload.effects.some((e) => e.type === 'webhook' && e.event === 'order_shipped'));
  assert.equal(R.orderShipped(jobs(), 'p1', ctx).body.code, 'not_completed');
  assert.equal(R.orderShipped(jobs(), 'd2', ctx).body.code, 'already_delivered');
  assert.equal(R.orderShipped(jobs(), 'x', ctx).status, 404);
});

/** #2941's read, D3: a second "shipped" is not a second parcel. */
test('mark shipped: a job already shipped is no change — no second stamp, no second history line', () => {
  const first = R.orderShipped(jobs(), 'd1', ctx);
  const stamped = first.store.printLog[0];
  const again = R.orderShipped(first.store, 'd1', { ...ctx, nowMs: NOW + 60000 });
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);
  assert.equal(again.store, undefined, 'nothing written, so nothing sent outward');
  assert.equal(again.body.order.shippedAt, stamped.shippedAt);
});

test('ship: carrier and tracking on a finished job, by KhaytShipment.create', () => {
  const r = R.orderShip(jobs(), 'd1', { carrier: 'smsa', tracking: ' 123 ', service: 'express' }, ctx);
  assert.equal(r.status, 200);
  const o = r.store.printLog[0];
  assert.equal(o.carrier, 'smsa');
  assert.equal(o.trackingNumber, '123');
  assert.equal(o.shippingService, 'express');
  assert.equal(o.shippingStatus, 'label_created');
  assert.deepEqual(r.emit.payload.effects, [{ type: 'webhook', event: 'order_shipped' }, { type: 'portal_republish' }]);
  // A tracking number on a parcel already out: no second order_shipped.
  const again = R.orderShip(r.store, 'd1', { carrier: 'smsa', tracking: 'T2' }, ctx);
  assert.deepEqual(again.emit.payload.effects, [{ type: 'portal_republish' }]);
  assert.equal(R.orderShip(jobs(), 'p1', { carrier: 'smsa', tracking: '1' }, ctx).body.code, 'not_shippable');
  assert.equal(R.orderShip(jobs(), 'd2', { carrier: 'smsa', tracking: '1' }, ctx).body.code, 'not_shippable');
  assert.equal(R.orderShip(jobs(), 'd1', { carrier: '', tracking: '1' }, ctx).status, 400);
  assert.equal(R.orderShip(jobs(), 'd1', { carrier: 'smsa', tracking: '' }, ctx).status, 400);
});

test('quote shared: stamped once; a second share and a non-quote change nothing', () => {
  const r = R.orderQuoteShared(jobs(), 'q1', ctx);
  assert.equal(r.status, 200);
  assert.equal(r.store.printLog[3].quoteSharedAt, new Date(NOW).toISOString());
  const again = R.orderQuoteShared(jobs(), 'q2', ctx);
  assert.equal(again.status, 200);
  assert.equal(again.store, undefined, 'the first share is kept');
  assert.equal(R.orderQuoteShared(jobs(), 'd1', ctx).body.code, 'not_a_quote');
});

// ── CARE ──────────────────────────────────────────────────────────────────

const care = () => ({
  printLog: [
    { id: 'a', machineId: 'm1', status: 'completed', printTime: 10 },
    { id: 'b', machineId: 'm1', status: 'delivered', printTime: 5 },
    { id: 'c', machineId: 'm1', status: 'printing', printTime: 99 },
    { id: 'e', machineId: 'm2', status: 'completed', printTime: 40 },
  ],
  machMaintTasks: [{ id: 't1', machineId: 'm1', name: 'Clean the nozzle', intervalHours: 50, lastDoneHours: 0 }],
  machMaintLog: [{ id: 'old' }],
});

test('care done: at the machine\'s own hours, and the service is logged newest first', () => {
  const r = R.careTask(care(), 't1', 'done', { ...ctx, rand: 'x9z' });
  assert.equal(r.status, 200);
  const t = r.store.machMaintTasks[0];
  assert.equal(t.lastDoneHours, 15, 'finished jobs on m1 only');
  assert.equal(t.lastDoneAt, new Date(NOW).toISOString());
  const log = r.store.machMaintLog;
  assert.equal(log.length, 2);
  assert.deepEqual({ ...log[0], id: 'x' }, { id: 'x', machineId: 'm1', date: '2026-12-03', cost: 0, note: 'Clean the nozzle' });
  assert.match(log[0].id, /^MAINT-/);
  assert.equal(log[1].id, 'old');
});

test('care defer: the deferral patch, and no service logged', () => {
  const r = R.careTask(care(), 't1', 'defer', ctx);
  assert.equal(r.status, 200);
  const t = r.store.machMaintTasks[0];
  assert.equal(t.inspectedHours, 15);
  assert.ok(t.deferUntilHours > 15);
  assert.equal(t.lastDoneHours, 0, 'not marked done');
  assert.deepEqual(r.store.machMaintLog, [{ id: 'old' }], 'no service logged');
  assert.equal(r.body.logged, null);
  assert.equal(R.careTask(care(), 'nope', 'done', ctx).status, 404);
});

// ── SUPPLIER ──────────────────────────────────────────────────────────────

test('supplier: the phone\'s record shape; a VAT number already held is 409', () => {
  const cur = { suppliers: [{ id: 's0', name: 'Old', vat: '300000000000003' }] };
  const r = R.supplierCreate(cur, { name: ' Acme ', vatNumber: '311-111-111-100003' }, { ...ctx, rand: 'ab12' });
  assert.equal(r.status, 201);
  const s = r.store.suppliers[1];
  assert.deepEqual({ ...s, id: 'x' }, { id: 'x', name: 'Acme', vat: '311111111100003', category: 'other', phone: '', website: '',
    notes: '', priceList: [], leadDays: null, purchases: [] });
  const dup = R.supplierCreate(cur, { name: 'Again', vatNumber: '300000000000003' }, ctx);
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'already');
  assert.equal(R.supplierCreate(cur, { name: '', vatNumber: '' }, ctx).status, 400);
});

// ── TAKE FROM THE WAITING LIST ────────────────────────────────────────────

const waiting = () => ({
  settings: { invPrefix: 'INV', lang: 'en' },
  printLog: [],
  clients: [],
  machines: [],
  waitingList: [{ id: 'w1', project: 'Lamp', clientName: 'Ali', material: 'PETG', estValue: 75, status: 'active', rev: 4 }],
  waitingListHistory: [],
});

test('take: the job and the request leaving the list, in one write', () => {
  const r = R.waitingTake(waiting(), 'w1', { ...ctx, rand: 'ab12' });
  assert.equal(r.status, 201);
  assert.equal(r.store.printLog.length, 1);
  const job = r.store.printLog[0];
  assert.equal(job.project, 'Lamp');
  assert.equal(job.client, 'Ali');
  assert.equal(job.material, 'PETG');
  assert.equal(job.price, 75);
  assert.deepEqual(r.store.waitingList, []);
  const h = r.store.waitingListHistory[0];
  assert.equal(h.status, 'converted');
  assert.equal(h.convertedAt, new Date(NOW).toISOString());
  assert.equal(h.rev, undefined, 'a new record in its own collection');
  assert.equal(r.body.waitingId, 'w1');
});

test('take: a request already gone is 409, so two phones make one job', () => {
  const first = R.waitingTake(waiting(), 'w1', ctx);
  const second = R.waitingTake(first.store, 'w1', ctx);
  assert.equal(second.status, 409);
  assert.equal(second.body.code, 'already');
  assert.equal(second.store, undefined);
});
