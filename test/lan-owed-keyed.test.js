'use strict';
/**
 * lib/lan-owed.js `record(…, { key })` (#2941; Dev Hub, Dec 3): what a payment or the first parcel
 * owes is keyed on the payment / the parcel, not on the job's status move. By the move, a second
 * payment while the job stayed in one status was the "same" entry and was dropped as already owed,
 * and a receipt was thrown away as superseded once the job moved on before it was sent.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../lib/lan-owed');

const ROOT = path.join(__dirname, '..');
const job = () => ({ id: 'INV-7', status: 'completed', statusHistory: [{ status: 'completed', at: '2026-12-03T08:00:00.000Z' }] });
const PAY = [{ type: 'webhook', event: 'payment_received' }, { type: 'email', status: 'payment_received' }, { type: 'accounting' }];

test('two payments while the job stays in one status are TWO entries (by the move, the second was dropped)', () => {
  const o = job();
  const unkeyed = L.record(L.record({}, o, PAY), o, PAY);
  assert.equal(unkeyed.lanOwed.length, 1, 'the old rule: the second payment was "already owed"');
  let s = L.record({}, o, PAY, { key: 'pay:pay-1-aaa' });
  s = L.record(s, o, PAY, { key: 'pay:pay-2-bbb' });
  assert.equal(s.lanOwed.length, 2);
  const ids = s.lanOwed.flatMap((e) => e.effects.map((x) => x.id));
  assert.equal(new Set(ids).size, ids.length, 'every effect its own id');
  assert.ok(ids.every((id) => /pay-1-aaa|pay-2-bbb/.test(id)), 'keyed on the payment');
  assert.deepEqual(s.lanOwed.map((e) => e.key), ['pay:pay-1-aaa', 'pay:pay-2-bbb'], 'the raw key is kept on the entry');
  // The same payment recorded twice (a replay) is recorded once.
  assert.equal(L.record(s, o, PAY, { key: 'pay:pay-1-aaa' }).lanOwed.length, 2);
});

test('accounting is owed; the Mac\'s portal_republish is kept as republish_portal', () => {
  const s = L.record({}, job(), [{ type: 'accounting' }, { type: 'portal_republish' }, { type: 'toast' }], { key: 'shipped:INV-7' });
  assert.deepEqual(s.lanOwed[0].effects.map((e) => e.type).sort(), ['accounting', 'republish_portal']);
});

test('a keyed entry is never superseded by a later move; an unkeyed message still is', () => {
  const o = job();
  const keyed = L.record({}, o, PAY, { key: 'pay:pay-1-aaa' }).lanOwed[0];
  const moved = 'delivered@2026-12-03T09:00:00.000Z';
  const mail = keyed.effects.find((e) => e.type === 'email');
  assert.equal(L.isSuperseded(keyed, o, moved), false);
  assert.equal(L.dropAsSuperseded(mail, keyed, o, moved), false, 'the receipt is still sent');
  const plain = L.record({}, o, [{ type: 'email', status: 'completed' }]).lanOwed[0];
  assert.equal(L.dropAsSuperseded(plain.effects[0], plain, o, moved), true, 'a status message still is');
});

test('a keyed send keeps the gate, the ladder and the 48 h expiry', () => {
  const T = Date.parse('2026-12-03T10:00:00Z');
  let s = L.record({}, job(), [{ type: 'email', status: 'payment_received' }], { key: 'pay:pay-1-aaa' });
  const id = s.lanOwed[0].effects[0].id;
  s = L.recordFailure(s, id, { kind: 'blocked' }, T);
  assert.equal(L.isWaitingOnGate(s.lanOwed[0].effects[0]), true, 'waits on the gate');
  s = L.recordFailure(s, id, { kind: 'network' }, T + 1000);
  assert.ok(s.lanOwed[0].effects[0].retry.nextAt, 'on the ladder');
  s = L.recordFailure(s, id, { kind: 'network' }, T + 49 * 3600000);
  assert.equal(s.lanOwed[0].effects[0].failed.reason, 'expired', 'given up after 48 h');
});

/** The real window drain (renderer/lan-owed-drain.js) against a main applying these rules. */
function world(book, order) {
  const counts = { emails: 0, hooks: 0, accounting: 0 };
  const sandbox = {
    console: { warn() {}, error() {}, log() {} }, Date, Promise, Object, Array, Set, Map, Math, JSON, Number, String, Boolean, isFinite,
    settings: { network: { offline: false } },
    printLog: [order],
    autoSendEmailNotification: async () => { counts.emails++; return { ok: true }; },
    fireStatusWebhook: async () => { counts.hooks++; },
    // As the real one: nothing when already pushed; the push recorded on the job before it answers.
    maybePushAccounting: async (o) => { if (o.accountingPushedAt) return undefined; await Promise.resolve(); if (sandbox.failAccounting) return { ok: false, error: 'HTTP 503' }; counts.accounting++; o.accountingPushedAt = 'now'; return { ok: true }; },
    saveAll: () => {}, flushSave: async () => true,
    setTimeout: () => 0, clearTimeout: () => {},
    window: { hubAPI: {
      lanOwedList: async () => ({ ok: true, pending: L.pending(book).map((e) => Object.assign({}, e, { current: L.transitionOf(order) })), nextDueAt: L.nextDueAt(book) }),
      lanOwedDone: async (ids) => { book = L.markDone(book, ids); return { ok: true }; },
      lanOwedFailed: async (id, outcome) => { book = L.recordFailure(book, id, outcome, Date.now()); return { ok: true }; },
    } },
  };
  sandbox.globalThis = sandbox;
  sandbox.KhaytLanOwed = L;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/lan-owed-drain.js'), 'utf8'), sandbox);
  return { sandbox, counts, owed: () => L.pending(book) };
}

test('DELIVERED: two payments in one status both send their receipt, webhook and accounting push', async () => {
  const o = job();
  let s = L.record({}, o, PAY, { key: 'pay:pay-1-aaa' });
  s = L.record(s, o, PAY, { key: 'pay:pay-2-bbb' });
  const w = world(s, o);
  await w.sandbox.drainLanOwed();
  assert.deepEqual(w.counts, { emails: 2, hooks: 2, accounting: 1 }, 'one invoice to the books: the push is awaited, so the second finds it pushed');
  assert.deepEqual(w.owed(), [], 'both done');
});

test('DELIVERED: a keyed receipt still goes after the job moved on before it was sent', async () => {
  const o = job();
  const s = L.record({}, o, [{ type: 'email', status: 'payment_received' }], { key: 'pay:pay-1-aaa' });
  // The job is delivered before the window drains.
  o.status = 'delivered';
  o.statusHistory.push({ status: 'delivered', at: '2026-12-03T09:00:00.000Z' });
  const w = world(s, o);
  await w.sandbox.drainLanOwed();
  assert.equal(w.counts.emails, 1, 'sent, not dropped as superseded');
  assert.deepEqual(w.owed(), []);
});

test('#2946 read: a failed accounting push goes on the ladder, not marked done', async () => {
  const o = job();
  const s0 = L.record({}, o, [{ type: 'accounting' }], { key: 'pay:pay-1-aaa' });
  const w = world(s0, o);
  w.sandbox.failAccounting = true;
  await w.sandbox.drainLanOwed();
  const e = w.owed()[0].effects[0];
  assert.equal(e.type, 'accounting');
  assert.equal(e.retry.tries, 1, 'a try used, a retry due');
  assert.ok(e.retry.nextAt);
});

test('#2946 read: keyed ids cannot collide with each other or with a transition', () => {
  const o = job();
  const idOf = (key) => L.record({}, o, [{ type: 'accounting' }], { key }).lanOwed[0].effects[0].id;
  assert.notEqual(idOf('pay:a'), idOf('pay-a'), 'alike after clean()');
  const long = 'pay:' + 'x'.repeat(200);
  assert.notEqual(idOf(long + '1'), idOf(long + '2'), 'alike in their first 120');
  const t = L.transitionOf(o);
  const unkeyed = L.record({}, o, [{ type: 'accounting' }]).lanOwed[0].effects[0].id;
  assert.notEqual(idOf(t), unkeyed, 'a key equal to a transition is not that transition');
  assert.match(idOf('pay:a'), /_k-pay-a-[0-9a-f]{8}_/);
});

test('#2946 read: recordOwed names the entry as it is stored (keyed or not), and the host tells the window that id', () => {
  const o = job();
  const keyed = L.recordOwed({}, o, PAY, { key: 'pay:pay-1-aaa' });
  assert.equal(keyed.entryId, keyed.settings.lanOwed[0].id);
  assert.match(keyed.entryId, /^INV-7:k-pay-pay-1-aaa-[0-9a-f]{8}$/);
  const plain = L.recordOwed({}, o, PAY);
  assert.equal(plain.entryId, 'INV-7:' + L.transitionOf(o));
  assert.equal(L.recordOwed({}, o, [{ type: 'toast' }]).entryId, null, 'nothing owed: no entry');
  const src = fs.readFileSync(path.join(ROOT, 'lib/lan-server.js'), 'utf8');
  const w = src.slice(src.indexOf('const withOwed = (out) =>'), src.indexOf('const withOwed = (out) =>') + 1400);
  assert.match(w, /LanOwed\.recordOwed\(/);
  assert.match(w, /p\.owed = r\.entryId/);
  assert.doesNotMatch(w, /p\.owed = p\.id \+ ':'/, 'never rebuilt as id:transition');
});

test('#2946 read: an unkeyed caller is byte-identical to before (no opts, undefined, {}, an empty key)', () => {
  const o = job();
  const eff = [{ type: 'webhook', event: 'status_changed', newStatus: 'completed' }, { type: 'email', status: 'completed' }, { type: 'deduct_filament' }, { type: 'save' }];
  const base = L.record({ other: 1 }, o, eff);
  for (const opts of [undefined, {}, { key: '' }, { key: null }, { key: 5 }]) {
    const r = L.record({ other: 1 }, o, eff, opts);
    r.lanOwed[0].at = base.lanOwed[0].at;
    assert.deepEqual(r, base, JSON.stringify(opts));
  }
  const t = L.transitionOf(o);
  const ct = t.replace(/[^A-Za-z0-9._@>-]/g, '-');
  assert.deepEqual(base.lanOwed[0].effects.map((e) => e.id),
    [`owed_INV-7_${ct}_webhook-status_changed`, `owed_INV-7_${ct}_email`, `owed_INV-7_${ct}_deduct_filament`, `owed_INV-7_${ct}_customer_update`],
    'the ids an unkeyed move always had');
  assert.equal(base.lanOwed[0].id, 'INV-7:' + t);
  assert.equal(base.lanOwed[0].key, undefined, 'no key field on an unkeyed entry');
});
