const { test } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../lib/webhook-bus.js');

test('migrateLegacyWebhooks: one subscription per distinct URL, events collapsed', () => {
  const subs = B.migrateLegacyWebhooks({
    enabled: true, secret: 's3cret',
    events: {
      order_created: 'https://a.example/hook',
      status_changed: 'https://a.example/hook',
      payment_received: 'https://b.example/hook',
      quote_approved: '',
    },
  });
  assert.equal(subs.length, 2, 'two distinct URLs');
  const a = subs.find(s => s.url === 'https://a.example/hook');
  assert.deepEqual(a.events.sort(), ['order_created', 'status_changed']);
  // The legacy secret is NOT copied onto the subscription (store-secret-paths
  // DROP_PATHS): it signs with the shared one, `subscriptionSecret`.
  assert.equal('secret' in a, false, 'no copy of the signing secret');
  assert.equal(B.subscriptionSecret(a, { secret: 's3cret' }), 's3cret');
  assert.equal(a.enabled, true);
  const b = subs.find(s => s.url === 'https://b.example/hook');
  assert.deepEqual(b.events, ['payment_received']);
});

test('migrateLegacyWebhooks: already-migrated config is left alone', () => {
  const existing = [{ id: 'x', url: 'https://k.example', events: ['order_created'], enabled: true }];
  assert.equal(B.migrateLegacyWebhooks({ subscriptions: existing }), existing);
});

test('migrateLegacyWebhooks: empty/absent legacy config → no subscriptions', () => {
  assert.deepEqual(B.migrateLegacyWebhooks({}), []);
  assert.deepEqual(B.migrateLegacyWebhooks(null), []);
  assert.deepEqual(B.migrateLegacyWebhooks({ events: { order_created: '  ' } }), []);
});

test('matchSubscriptions: fan-out to every enabled listener, skipping disabled', () => {
  const subs = [
    { id: '1', url: 'https://a', events: ['order_created', 'order_shipped'], enabled: true },
    { id: '2', url: 'https://b', events: ['order_created'], enabled: true },
    { id: '3', url: 'https://c', events: ['order_created'], enabled: false },
    { id: '4', url: 'https://d', events: ['payment_received'], enabled: true },
    { id: '5', url: '', events: ['order_created'], enabled: true },
  ];
  assert.deepEqual(B.matchSubscriptions(subs, 'order_created').map(s => s.id), ['1', '2'],
    'one event fans out to N urls; disabled and url-less skipped');
  assert.deepEqual(B.matchSubscriptions(subs, 'order_shipped').map(s => s.id), ['1']);
  assert.deepEqual(B.matchSubscriptions(subs, 'nope'), []);
  assert.deepEqual(B.matchSubscriptions(null, 'order_created'), []);
});

test('buildDeliveryBody carries id/event/version/timestamp/payload', () => {
  const body = B.buildDeliveryBody('order_shipped', { orderId: 'O1' }, 'dlv_1', '2026-07-20T00:00:00Z');
  assert.deepEqual(body, {
    id: 'dlv_1', event: 'order_shipped', version: 1,
    timestamp: '2026-07-20T00:00:00Z', payload: { orderId: 'O1' },
  });
  assert.ok(B.buildDeliveryBody('x').id.startsWith('dlv_'), 'auto id when omitted');
});

// ── the shared retry ladder (lib/send-retry.js; Turki, Dec 1) ──
const MIN = 60_000, H = 3_600_000;

test('backoffDelayMs is the shared ladder: the first attempt at once, then 1 min, 5 min, 30 min, 2 h, then every 6 h', () => {
  assert.equal(B.backoffDelayMs(1), 0);
  assert.equal(B.backoffDelayMs(2), MIN);
  assert.equal(B.backoffDelayMs(3), 5 * MIN);
  assert.equal(B.backoffDelayMs(4), 30 * MIN);
  assert.equal(B.backoffDelayMs(5), 2 * H);
  assert.equal(B.backoffDelayMs(6), 6 * H);
  assert.equal(B.backoffDelayMs(99), 6 * H, 'every 6 h from then on');
  assert.equal(B.backoffDelayMs(0), 0);
  const SR = require('../lib/send-retry');
  for (let n = 1; n < 20; n++) assert.equal(B.backoffDelayMs(n + 1), SR.retryDelayMs(n), 'one definition, not two');
});

test('shouldRetry: 2xx done; a 4xx but 408/425/429 is permanent (410 among them); 429, 408, 425, 5xx and no answer retry', () => {
  assert.equal(B.shouldRetry(200, 1), false, '2xx is success');
  assert.equal(B.shouldRetry(204, 1), false);
  for (const s of [400, 401, 403, 404, 410, 422]) assert.equal(B.shouldRetry(s, 1), false, `${s} is permanent`);
  for (const s of [408, 425, 429, 500, 502, 503]) assert.equal(B.shouldRetry(s, 2), true, `${s} retries`);
  assert.equal(B.shouldRetry(undefined, 1), true, 'network error retries');
  assert.equal(B.isGone(410), true, '410 still disables the subscription');
  assert.equal(B.isGone(500), false);
});

test('shouldRetry: no try is ever made past 48 h from the first failed one, however many tries that took', () => {
  const first = Date.parse('2026-12-01T09:00:00Z');
  assert.equal(B.shouldRetry(503, 3, first, first + 47 * H), true, 'the next try (30 min on) is inside 48 h');
  assert.equal(B.shouldRetry(503, 5, first, first + 43 * H), false, 'the next try would be at 49 h: given up now, not tried at 49 h');
  assert.equal(B.shouldRetry(503, 3, first, first + 48 * H), false, 'a Mac asleep for two days: given up');
  assert.equal(B.shouldRetry(503, 40, first, first + H), true, 'the clock decides when it is known, not the count');
  // a caller with no first-try time: the tries the ladder makes inside 48 h
  assert.equal(B.MAX_ATTEMPTS, 12);
  assert.equal(B.shouldRetry(503, 11), true);
  assert.equal(B.shouldRetry(503, 12), false);
  // following the ladder on time: every try lands inside 48 h (the last at 44 h 36 min), and
  // the count and the clock agree on how many there are
  let t = first, attempt = 1, last = first;
  while (B.shouldRetry(503, attempt, first, t)) { attempt++; t += B.backoffDelayMs(attempt); last = t; }
  assert.ok(last - first <= 48 * H, `a try at ${((last - first) / H).toFixed(1)} h`);
  assert.equal(last - first, 44 * H + 36 * MIN);
  assert.equal(attempt, B.MAX_ATTEMPTS, 'the count and the clock agree when every try is on time');
});

test('a delivery held by the shop\'s internet switch waits: its 48 h does not start, and one it had is kept', () => {
  const now = Date.parse('2026-12-01T09:00:00Z');
  const q = B.schedulePending([], { id: 'd1', subscriptionId: 's1', event: 'e', attempt: 1, waitingOnGate: true }, 60_000, now);
  assert.equal(q.length, 1);
  assert.equal(q[0].attempt, 1, 'no try used');
  assert.equal(q[0].firstAttemptAt, undefined, 'the clock has not started');
  assert.equal(q[0].nextAttemptAt, '2026-12-01T09:01:00.000Z', 'looked at again in a minute');
  const had = B.schedulePending([{ id: 'd2', subscriptionId: 's1', attempt: 3, firstAttemptAt: '2026-12-01T08:00:00.000Z' }],
    { id: 'd2', subscriptionId: 's1', event: 'e', attempt: 3, waitingOnGate: true }, 60_000, now);
  assert.equal(had[0].firstAttemptAt, '2026-12-01T08:00:00.000Z');
  assert.equal(had.length, 1);
});

test('a delivery queued under the OLD policy (no firstAttemptAt): it keeps its id and its due time, is not doubled, and starts its 48 h at its next re-queue', () => {
  const now = Date.parse('2026-12-01T09:00:00Z');
  const old = [{ id: 'dlv_1_s1', subscriptionId: 's1', event: 'status_changed', payload: { a: 1 }, attempt: 4, nextAttemptAt: '2026-12-01T09:10:00.000Z' }];
  assert.deepEqual(B.duePending(old, now), [], 'not due before its old time');
  assert.equal(B.duePending(old, Date.parse('2026-12-01T09:10:00Z')).length, 1, 'due at its old time: not lost');
  assert.equal(B.shouldRetry(503, 4), true, 'attempt 4 under the old cap of 5 still has tries under the new rule');
  const re = B.schedulePending(old, { ...old[0], attempt: 5 }, B.backoffDelayMs(5), Date.parse('2026-12-01T09:10:00Z'));
  assert.equal(re.length, 1, 're-queued in place, never doubled');
  assert.equal(re[0].firstAttemptAt, '2026-12-01T09:10:00.000Z', 'its 48 h start now: nothing is cut short');
  assert.equal(re[0].nextAttemptAt, new Date(Date.parse('2026-12-01T09:10:00Z') + 2 * H).toISOString(), 'the new ladder from here');
  const again = B.schedulePending(re, { ...re[0], attempt: 6, firstAttemptAt: undefined }, B.backoffDelayMs(6), Date.parse('2026-12-01T11:10:00Z'));
  assert.equal(again[0].firstAttemptAt, '2026-12-01T09:10:00.000Z', 'kept across re-queues even when the caller does not pass it');
  assert.equal(again.length, 1);
});

test('appendDelivery bounds the log to the cap, keeping the newest', () => {
  let log = [];
  for (let i = 0; i < 250; i++) log = B.appendDelivery(log, { id: i, subscriptionId: 's1' });
  assert.equal(log.length, B.DELIVERY_LOG_CAP, 'bounded');
  assert.equal(log[log.length - 1].id, 249, 'newest kept');
  assert.equal(log[0].id, 250 - B.DELIVERY_LOG_CAP, 'oldest dropped');
  assert.equal(B.appendDelivery(null, { id: 'a' }).length, 1, 'tolerates a missing log');
});

test('deliveriesFor filters by subscription, newest first', () => {
  const log = [
    { id: 1, subscriptionId: 's1' }, { id: 2, subscriptionId: 's2' }, { id: 3, subscriptionId: 's1' },
  ];
  assert.deepEqual(B.deliveriesFor(log, 's1').map(d => d.id), [3, 1]);
  assert.deepEqual(B.deliveriesFor(log, 'nope'), []);
});

/* ── Durable retry queue ─────────────────────────────────────────── */

test('schedulePending queues a retry with an absolute due time', () => {
  const now = Date.parse('2026-07-20T00:00:00Z');
  const q = B.schedulePending([], { id: 'd1', subscriptionId: 's1', event: 'order_shipped', payload: { a: 1 }, attempt: 2 }, 30_000, now);
  assert.equal(q.length, 1);
  assert.equal(q[0].attempt, 2);
  assert.equal(q[0].nextAttemptAt, '2026-07-20T00:00:30.000Z');
  assert.deepEqual(q[0].payload, { a: 1 });
});

test('schedulePending replaces an existing entry for the same delivery (no duplicates)', () => {
  const now = Date.parse('2026-07-20T00:00:00Z');
  let q = B.schedulePending([], { id: 'd1', subscriptionId: 's1', event: 'e', attempt: 1 }, 0, now);
  q = B.schedulePending(q, { id: 'd1', subscriptionId: 's1', event: 'e', attempt: 2 }, 30_000, now);
  assert.equal(q.length, 1, 'still one entry');
  assert.equal(q[0].attempt, 2, 'updated to the newer attempt');
});

test('duePending returns retries that came due — including while the app was closed', () => {
  const now = Date.parse('2026-07-20T12:00:00Z');
  const pending = [
    { id: 'past', subscriptionId: 's1', nextAttemptAt: '2026-07-20T11:00:00Z' },   // due while closed
    { id: 'now', subscriptionId: 's1', nextAttemptAt: '2026-07-20T12:00:00Z' },
    { id: 'future', subscriptionId: 's1', nextAttemptAt: '2026-07-20T13:00:00Z' },
    { id: 'bad', subscriptionId: 's1', nextAttemptAt: 'not-a-date' },              // malformed → retry now
    { id: 'orphan', nextAttemptAt: '2026-07-20T11:00:00Z' },                        // no subscription → skip
  ];
  assert.deepEqual(B.duePending(pending, now).map(p => p.id).sort(), ['bad', 'now', 'past']);
});

test('futurePending reports the remaining delay so timers can be re-armed', () => {
  const now = Date.parse('2026-07-20T12:00:00Z');
  const out = B.futurePending([
    { id: 'a', subscriptionId: 's', nextAttemptAt: '2026-07-20T12:00:30Z' },
    { id: 'b', subscriptionId: 's', nextAttemptAt: '2026-07-20T11:00:00Z' },
  ], now);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'a');
  assert.equal(out[0].inMs, 30_000);
});

test('removePending drops a delivery once it succeeds or gives up', () => {
  const q = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(B.removePending(q, 'a').map(p => p.id), ['b']);
  assert.deepEqual(B.removePending(null, 'a'), []);
});

test('pending queue is bounded so a broken endpoint cannot grow it forever', () => {
  let q = [];
  for (let i = 0; i < B.PENDING_CAP + 50; i++) {
    q = B.schedulePending(q, { id: 'd' + i, subscriptionId: 's', event: 'e', attempt: 1 }, 0, 0);
  }
  assert.equal(q.length, B.PENDING_CAP);
  assert.equal(q[q.length - 1].id, 'd' + (B.PENDING_CAP + 49), 'newest kept');
});

/* ── The bytes two apps sign ──────────────────────────────────────────────
 *
 * The Mac app posts these webhooks too, and it builds them from this module.
 * So the payload's field names AND their order are part of the contract: JSON
 * preserves insertion order, the HMAC is over those bytes, and a consumer that
 * verifies a delivery from one app must verify the identical delivery from the
 * other.
 */
test('statusPayload is the exact object the renderer used to build inline', () => {
  const order = { id: 'ORD-1', project: 'Bracket', client: 'Acme' };
  assert.equal(
    JSON.stringify(B.statusPayload('status_changed', order, 'completed')),
    JSON.stringify({ orderId: 'ORD-1', project: 'Bracket', newStatus: 'completed', client: 'Acme' }));
});

test('order_delivered carries no status, because delivered is not one', () => {
  // A handed-over job stays `completed` with a `deliveredAt`; a `newStatus`
  // here would be inventing a state neither app has.
  const order = { id: 'ORD-1', project: 'Bracket', client: 'Acme' };
  assert.equal(
    JSON.stringify(B.statusPayload('order_delivered', order, 'completed')),
    JSON.stringify({ orderId: 'ORD-1', project: 'Bracket', client: 'Acme' }));
});

test('quote_approved is the shape the desktop fires on a LAN approval', () => {
  // renderer/app-boot.js fires { orderId, project, client } when a customer
  // approves on the LAN page; the Mac builds the same delivery from here.
  const order = { id: 'QUO-1', project: 'Bracket', client: 'Acme', status: 'pending' };
  assert.equal(
    JSON.stringify(B.statusPayload('quote_approved', order, 'pending')),
    JSON.stringify({ orderId: 'QUO-1', project: 'Bracket', client: 'Acme' }));
});

test('buildWireBody is the envelope main.js has posted since webhooks shipped', () => {
  assert.equal(
    JSON.stringify(B.buildWireBody('status_changed', { id: 'dlv_1' }, 1789)),
    JSON.stringify({ event: 'status_changed', payload: { id: 'dlv_1' }, timestamp: 1789 }));
});

test('the transport builds its body from this module, not from a literal', () => {
  // The envelope is written down once because a second app sends it now. A
  // main.js that went back to building it inline would drift silently — the
  // deliveries would still arrive, and only the Mac's would fail verification.
  const main = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /webhookBus\.buildWireBody\(webhookEvent, payload\)/,
    'hub:fire-webhook no longer uses the shared envelope');
});

test('order_shipped carries the carrier and tracking number, in the Ship dialog\'s key order', () => {
  const order = { id: 'O-9', project: 'Lamp', client: 'Nouf', carrier: 'aramex', trackingNumber: 'TRK1' };
  assert.equal(
    JSON.stringify(B.statusPayload('order_shipped', order, null)),
    JSON.stringify({ orderId: 'O-9', project: 'Lamp', carrier: 'aramex', trackingNumber: 'TRK1' })
  );
});

test('qc_failed is an event a subscription can list, carrying the desktop QC sheet\'s keys in order', () => {
  const Bus = require('../lib/webhook-bus.js');
  assert.ok(Bus.EVENTS.includes('qc_failed'));
  const subs = Bus.migrateLegacyWebhooks({ events: { qc_failed: 'https://hooks.example/qc' } });
  assert.deepEqual(subs[0].events, ['qc_failed'], 'a legacy per-event URL for it migrates');
  assert.equal(Bus.matchSubscriptions(subs, 'qc_failed').length, 1);
  const payload = Bus.statusPayload('qc_failed',
    { id: 'INV-1', project: 'Hood', status: 'qc', qcStatus: 'fail', client: 'Nora', price: 9 });
  assert.deepEqual(Object.keys(payload), ['orderId', 'project', 'status', 'qcStatus', 'reprintOf', 'client']);
  assert.deepEqual(payload, { orderId: 'INV-1', project: 'Hood', status: 'qc', qcStatus: 'fail', reprintOf: null, client: 'Nora' });
  // A host that fires it after the move back to Pending passes the status the job failed in.
  const requeued = Bus.statusPayload('qc_failed', { id: 'INV-1', project: 'Hood', status: 'pending', qcStatus: 'fail', client: 'Nora' }, 'qc');
  assert.equal(requeued.status, 'qc');
  assert.deepEqual(Object.keys(requeued), ['orderId', 'project', 'status', 'qcStatus', 'reprintOf', 'client'], 'the same keys, in order');
});

test('every event name either app hands the subscription bus is one a subscription can list', () => {
  // A name fired but missing from EVENTS is a webhook nobody can ever receive:
  // `qc_failed` and `rma_opened` were both fired by the desktop for months and
  // never left the building. Read every literal call site, in both apps.
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const files = (dir, ext) => fs.readdirSync(path.join(root, dir))
    .filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f));
  const sources = [
    ...files('renderer', '.js'), ...files('lib', '.js'), ...files('lib/main', '.js'), 'main.js',
    ...files('mac/KhaytCore/Sources/KhaytApp', '.swift'),
  ];
  const patterns = [
    /\bfire(?:Qc|Status)?Webhook\(\s*'([a-z_]+)'/g,                 // renderer
    /\{\s*type:\s*'webhook',\s*event:\s*'([a-z_]+)'/g,               // lib/ effects lists
    /WebhookEffect\(kind:\s*"webhook",\s*event:\s*"([a-z_]+)"/g,     // the Mac
  ];
  const fired = new Map();
  for (const rel of sources) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const re of patterns) {
      for (const m of text.matchAll(re)) if (!fired.has(m[1])) fired.set(m[1], rel);
    }
  }
  assert.ok(fired.size >= 8, `the scan found too few call sites (${fired.size}) — it is reading the wrong place`);
  const missing = [...fired].filter(([name]) => !B.EVENTS.includes(name)).map(([n, f]) => `${n} (${f})`);
  assert.deepEqual(missing, [], 'fired but not in webhook-bus EVENTS');
});

test('rma_opened carries the desktop RMA sheet\'s keys, like qc_failed', () => {
  assert.ok(B.EVENTS.includes('rma_opened'));
  const p = B.statusPayload('rma_opened', { id: 'D1', project: 'Hood', status: 'completed', client: 'Nora' });
  assert.deepEqual(Object.keys(p), ['orderId', 'project', 'status', 'qcStatus', 'reprintOf', 'client']);
  assert.deepEqual(B.migrateLegacyWebhooks({ events: { rma_opened: 'https://h.example/r' } })[0].events, ['rma_opened']);
});
