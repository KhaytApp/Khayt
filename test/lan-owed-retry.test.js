'use strict';
/**
 * A failed send is retried, not marked done (Turki, Dec 1): lib/lan-owed.js's retry rule,
 * the one both apps run. Backoff 1 min, 5 min, 30 min, 2 h, then every 6 h; given up 48 h after
 * the first failed try, or at once on a permanent answer (4xx but 408/425/429); a send refused by
 * the outbound gate waits without using a try. The stored shape is pinned: the Mac writes it too.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib/lan-owed');

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const MIN = 60000, H = 3600000;
const order = () => ({ id: 'INV-1', status: 'ready', statusHistory: [{ status: 'ready', at: '2026-12-01T08:59:00.000Z' }] });
function owed() {
  return L.record({}, order(), [{ type: 'telegram', status: 'ready' }, { type: 'webhook', event: 'status_changed', newStatus: 'ready' }, { type: 'deduct_filament' }]);
}
const ids = (s) => s.lanOwed[0].effects.map((e) => e.id);
const eff = (s, i) => s.lanOwed[0].effects[i];

test('outcomeClass: blocked waits; a 4xx (not 408/425/429) is permanent; network, 408/425/429 and 5xx retry', () => {
  assert.equal(L.outcomeClass({ kind: 'blocked' }), 'blocked');
  for (const s of [400, 401, 403, 404, 410, 422]) assert.equal(L.outcomeClass({ kind: 'status', status: s }), 'permanent', String(s));
  for (const s of [408, 425, 429, 500, 502, 503, 504]) assert.equal(L.outcomeClass({ kind: 'status', status: s }), 'retry', String(s));
  assert.equal(L.outcomeClass({ kind: 'network' }), 'retry');
  assert.equal(L.outcomeClass(undefined), 'retry', 'an outcome nobody named is retried, never given up on a guess');
});

test('the backoff: 1 min, 5 min, 30 min, 2 h, then every 6 h', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map(L.retryDelayMs), [MIN, 5 * MIN, 30 * MIN, 2 * H, 6 * H, 6 * H, 6 * H]);
});

test('a network failure stays owed, with the stored shape both apps write; it is due again only after its wait', () => {
  let s = owed();
  const [tg] = ids(s);
  s = L.recordFailure(s, tg, { kind: 'network' }, T0);
  assert.deepEqual(eff(s, 0).retry, { tries: 1, firstAt: '2026-12-01T09:00:00.000Z', nextAt: '2026-12-01T09:01:00.000Z', last: { kind: 'network', at: '2026-12-01T09:00:00.000Z' } });
  assert.equal(eff(s, 0).failed, undefined);
  assert.equal(L.pending(s)[0].effects.length, 3, 'still owed, not marked done');
  assert.equal(L.isDue(eff(s, 0), T0 + 30000), false);
  assert.equal(L.isDue(eff(s, 0), T0 + MIN), true);
  assert.equal(L.nextDueAt(s), T0 + MIN);
  s = L.recordFailure(s, tg, { kind: 'status', status: 503 }, T0 + MIN);
  assert.deepEqual(eff(s, 0).retry.last, { kind: 'status', status: 503, at: '2026-12-01T09:01:00.000Z' });
  assert.equal(eff(s, 0).retry.tries, 2);
  assert.equal(eff(s, 0).retry.nextAt, '2026-12-01T09:06:00.000Z');
  assert.equal(eff(s, 0).retry.firstAt, '2026-12-01T09:00:00.000Z', 'the 48 h clock starts at the first try');
});

test('given up 48 h after the first failed try: failed {reason expired}, still owed (for Send again), no longer due', () => {
  let s = owed();
  const [tg] = ids(s);
  let now = T0, n = 0;
  while (!eff(s, 0).failed && n < 100) {
    s = L.recordFailure(s, tg, { kind: 'network' }, now);
    if (eff(s, 0).retry) now = Date.parse(eff(s, 0).retry.nextAt);
    n++;
  }
  const f = eff(s, 0).failed;
  assert.equal(f.reason, 'expired');
  assert.ok(Date.parse(f.at) - T0 >= L.GIVE_UP_MS && Date.parse(f.at) - T0 < L.GIVE_UP_MS + 6 * H, f.at);
  // tries at 0, 1m, 6m, 36m, 2h36, then every 6 h (8h36 … 44h36): 12 failed tries waited on;
  // the 13th, at 50h36, is past 48 h from the first and gives up.
  assert.equal(n, 13);
  assert.equal(eff(s, 0).retry, undefined);
  assert.equal(L.isDue(eff(s, 0), now + 100 * H), false);
  assert.equal(L.nextDueAt(s), null);
  assert.deepEqual(L.failedList(s).map((x) => [x.orderId, x.effect.id, x.effect.failed.reason]), [['INV-1', tg, 'expired']]);
});

test('a permanent answer (403: a revoked token) is given up at once, no retry, and surfaced', () => {
  let s = owed();
  const [tg] = ids(s);
  s = L.recordFailure(s, tg, { kind: 'status', status: 403 }, T0);
  assert.deepEqual(eff(s, 0).failed, { at: '2026-12-01T09:00:00.000Z', reason: 'permanent', last: { kind: 'status', status: 403, at: '2026-12-01T09:00:00.000Z' } });
  assert.equal(eff(s, 0).retry, undefined);
  assert.equal(L.isDue(eff(s, 0), T0 + 100 * H), false);
  assert.equal(L.failedList(s).length, 1);
  assert.deepEqual(eff(L.recordFailure(s, tg, { kind: 'network' }, T0 + H), 0).failed, eff(s, 0).failed, 'a given-up send is not touched again');
});

test('blocked by the outbound gate: waits, no try used, no clock started, still due', () => {
  let s = owed();
  const [tg] = ids(s);
  for (let i = 0; i < 50; i++) s = L.recordFailure(s, tg, { kind: 'blocked' }, T0 + i * H);
  const r = eff(s, 0).retry;
  assert.equal(r.tries, 0);
  assert.equal(r.firstAt, undefined);
  assert.equal(r.nextAt, undefined);
  assert.equal(r.last.kind, 'blocked');
  assert.equal(eff(s, 0).failed, undefined, 'never given up while the shop has the internet switched off');
  assert.equal(L.isDue(eff(s, 0), T0), true);
  // the gate opens and the send fails: the first real try starts the clock now
  s = L.recordFailure(s, tg, { kind: 'network' }, T0 + 60 * H);
  assert.equal(eff(s, 0).retry.tries, 1);
  assert.equal(eff(s, 0).retry.firstAt, new Date(T0 + 60 * H).toISOString());
});

test('Send again: the failure and the retry state are cleared, due now; the webhook keeps its id', () => {
  let s = owed();
  const [tg, wh] = ids(s);
  s = L.recordFailure(s, tg, { kind: 'status', status: 400 }, T0);
  s = L.recordFailure(s, wh, { kind: 'network' }, T0);
  s = L.sendAgain(s, tg);
  assert.equal(eff(s, 0).failed, undefined);
  assert.equal(eff(s, 0).retry, undefined);
  assert.equal(L.isDue(eff(s, 0), T0), true);
  assert.equal(eff(s, 1).id, wh, 'the same id: a receiver dedupes the retry');
  assert.equal(eff(s, 1).retry.tries, 1, 'only the effect named was cleared');
});

test('filament is never touched by retries: a failure recorded on a deduction changes nothing', () => {
  const s = owed();
  const d = ids(s)[2];
  assert.deepEqual(L.recordFailure(s, d, { kind: 'network' }, T0), s);
  assert.equal(L.isDue(eff(s, 2), T0), true);
});

test('pure: the settings given are not changed', () => {
  const s = owed();
  const before = JSON.stringify(s);
  L.recordFailure(s, ids(s)[0], { kind: 'network' }, T0);
  L.sendAgain(s, ids(s)[0]);
  assert.equal(JSON.stringify(s), before);
});
