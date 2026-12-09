'use strict';
/**
 * Release review (Dec 2), desktop MED-2: with "Make no internet calls" on, a queued webhook was
 * SAVED every minute, forever (the whole book written, a sync scheduled, .prev replaced), per
 * delivery, up to 500. It is saved once now; every minute after, it is looked at again from memory.
 * Drives the real deliverWebhook (renderer/integrations.js) in a vm, its minute timer fired by hand.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Bus = require('../lib/webhook-bus');

test('alreadyPending: the same delivery at the same attempt (and the same first try, or none) is already saved', () => {
  const q = Bus.schedulePending([], { id: 'd1', subscriptionId: 's', event: 'e', attempt: 1, waitingOnGate: true }, 60000, 0);
  assert.equal(Bus.alreadyPending(q, 'd1', 1, null), true);
  assert.equal(Bus.alreadyPending(q, 'd1', 2, null), false, 'another attempt');
  assert.equal(Bus.alreadyPending(q, 'd2', 1, null), false, 'another delivery');
  const r = Bus.schedulePending([], { id: 'd3', subscriptionId: 's', event: 'e', attempt: 3, firstAttemptAt: '2026-12-01T00:00:00.000Z' }, 60000, 0);
  assert.equal(Bus.alreadyPending(r, 'd3', 3, '2026-12-01T00:00:00.000Z'), true);
  assert.equal(Bus.alreadyPending(r, 'd3', 3, null), false, 'a different first try');
  assert.equal(Bus.alreadyPending(null, 'd1', 1, null), false);
});

function windowWorld(answer) {
  const timers = [];
  const calls = { saves: 0, fired: 0 };
  const sandbox = {
    console, Date, JSON, Math, Promise, Object, Array, String, Number, Boolean, Error, Map, Set, URL, encodeURIComponent,
    settings: { webhooks: { enabled: true, subscriptions: [SUB], pending: [], deliveries: [] } },
    saveAll: () => { calls.saves++; },
    toast: () => {}, t: (k) => k,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    KhaytWebhookBus: Bus,
    document: { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }) },
    window: { hubAPI: { fireWebhook: async () => { calls.fired++; return answer(); } }, addEventListener() {} },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'integrations.js'), 'utf8'), sandbox);
  return { sandbox, calls, timers };
}

const SUB = { id: 'sub1', url: 'https://hooks.example.invalid/x', events: ['status_changed'], enabled: true };
const BODY = { id: 'del-1', event: 'status_changed', version: 1, timestamp: '2026-12-02T00:00:00.000Z', payload: { orderId: 'X' } };

test('blocked by "make no internet calls": SAVED ONCE, then looked at again each minute without saving', async () => {
  const w = windowWorld(() => ({ ok: false, error: 'outbound.blocked' }));
  assert.equal(typeof w.sandbox.deliverWebhook, 'function', 'the real deliverWebhook is loaded');
  await w.sandbox.deliverWebhook(SUB, BODY, 1);
  assert.equal(w.calls.saves, 1, 'the waiting entry is saved once');
  assert.equal(w.sandbox.settings.webhooks.pending.length, 1);
  // Ten minutes of the switch staying on.
  for (let i = 0; i < 10; i++) {
    const next = w.timers.shift();
    assert.equal(next.ms, 60000, 'looked at again in a minute');
    await next.fn();
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(w.calls.fired, 11, 'asked the gate each minute');
  assert.equal(w.calls.saves, 1, 'and never saved the book again');
  assert.equal(w.sandbox.settings.webhooks.pending[0].attempt, 1, 'no try was used');
});

test('the switch turns off: the next look delivers it, and it leaves the queue', async () => {
  let open = false;
  const w = windowWorld(() => (open ? { ok: true, status: 200 } : { ok: false, error: 'outbound.blocked' }));
  await w.sandbox.deliverWebhook(SUB, BODY, 1);
  open = true;
  await w.timers.shift().fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(w.sandbox.settings.webhooks.pending.length, 0, 'delivered: no longer pending');
});

// ── #2894 follow-ups (Dec 2) ────────────────────────────────────────────

test('held twice (Resend pressed again while the switch is on): one minute-loop, ONE delivery when it opens', async () => {
  let open = false;
  const w = windowWorld(() => (open ? { ok: true, status: 200 } : { ok: false, error: 'outbound.blocked' }));
  await w.sandbox.deliverWebhook(SUB, BODY, 1);
  await w.sandbox.deliverWebhook(SUB, BODY, 1);
  assert.equal(w.timers.length, 1, 'one timer for the one delivery');
  open = true;
  const before = w.calls.fired;
  while (w.timers.length) { await w.timers.shift().fn(); await new Promise((r) => setImmediate(r)); }
  assert.equal(w.calls.fired - before, 1, 'delivered once');
});

test('held, then the subscription is switched off: nothing is sent, and it leaves the queue', async () => {
  const w = windowWorld(() => ({ ok: false, error: 'outbound.blocked' }));
  await w.sandbox.deliverWebhook(SUB, BODY, 1);
  w.sandbox.settings.webhooks.subscriptions = [{ ...SUB, enabled: false }];
  const before = w.calls.fired;
  await w.timers.shift().fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(w.calls.fired, before, 'not sent to a switched-off subscription');
  assert.equal(w.sandbox.settings.webhooks.pending.length, 0, 'and no longer waiting');
  assert.equal(w.timers.length, 0, 'no loop left');
});

test('held, then the subscription is deleted, or its address changed: gone → dropped; changed → sent to the NEW address', async () => {
  const gone = windowWorld(() => ({ ok: false, error: 'outbound.blocked' }));
  await gone.sandbox.deliverWebhook(SUB, BODY, 1);
  gone.sandbox.settings.webhooks.subscriptions = [];
  await gone.timers.shift().fn();
  assert.equal(gone.sandbox.settings.webhooks.pending.length, 0);

  let open = false;
  const urls = [];
  const moved = windowWorld(() => (open ? { ok: true, status: 200 } : { ok: false, error: 'outbound.blocked' }));
  const fire = moved.sandbox.window.hubAPI.fireWebhook;
  moved.sandbox.window.hubAPI.fireWebhook = async (url, ...rest) => { urls.push(url); return fire(url, ...rest); };
  await moved.sandbox.deliverWebhook(SUB, BODY, 1);
  moved.sandbox.settings.webhooks.subscriptions = [{ ...SUB, url: 'https://hooks.example.invalid/new' }];
  open = true;
  await moved.timers.shift().fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(urls[urls.length - 1], 'https://hooks.example.invalid/new');
});

// ── #2921 read notes (Dec 3) ────────────────────────────────────────────

test('(1) a delivery already held, asked again at another attempt: nothing is saved, the held attempt stands', async () => {
  const w = windowWorld(() => ({ ok: false, error: 'outbound.blocked' }));
  await w.sandbox.deliverWebhook(SUB, BODY, 2);
  const saves = w.calls.saves;
  await w.sandbox.deliverWebhook(SUB, BODY, 1);          // Resend on its log row: attempt 1
  assert.equal(w.calls.saves, saves, 'no second save');
  assert.equal(w.sandbox.settings.webhooks.pending[0].attempt, 2, 'memory and disk agree on the held attempt');
  assert.equal(w.timers.length, 1);
});

test('(2) a retry after a failure goes to the subscription as it is when it fires: off → dropped, edited → the new address', async () => {
  let n = 0;
  const urls = [];
  const w = windowWorld(() => { n++; return n === 1 ? { ok: false, status: 503 } : { ok: true, status: 200 }; });
  const fire = w.sandbox.window.hubAPI.fireWebhook;
  w.sandbox.window.hubAPI.fireWebhook = async (url, ...rest) => { urls.push(url); return fire(url, ...rest); };
  await w.sandbox.deliverWebhook(SUB, BODY, 1);           // fails: a retry timer is armed
  w.sandbox.settings.webhooks.subscriptions = [{ ...SUB, url: 'https://hooks.example.invalid/moved' }];
  await w.timers.shift().fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(urls[urls.length - 1], 'https://hooks.example.invalid/moved');

  const off = windowWorld(() => ({ ok: false, status: 503 }));
  await off.sandbox.deliverWebhook(SUB, BODY, 1);
  off.sandbox.settings.webhooks.subscriptions = [{ ...SUB, enabled: false }];
  const before = off.calls.fired;
  await off.timers.shift().fn();
  assert.equal(off.calls.fired, before, 'not sent to a switched-off subscription');
  assert.equal(off.sandbox.settings.webhooks.pending.length, 0, 'and dropped from the queue');
});

test('(3) webhooks switched off for the shop, or the subscription no longer listening to the event: the held one is dropped, and so is one resumed at launch', async () => {
  for (const change of [
    (s) => { s.webhooks.enabled = false; },
    (s) => { s.webhooks.subscriptions = [{ ...SUB, events: ['order_created'] }]; },
  ]) {
    const w = windowWorld(() => ({ ok: false, error: 'outbound.blocked' }));
    await w.sandbox.deliverWebhook(SUB, BODY, 1);
    change(w.sandbox.settings);
    const before = w.calls.fired;
    await w.timers.shift().fn();
    assert.equal(w.calls.fired, before, 'nothing sent');
    assert.equal(w.sandbox.settings.webhooks.pending.length, 0, 'dropped');
  }
  const r = windowWorld(() => ({ ok: true, status: 200 }));
  r.sandbox.settings.webhooks.enabled = false;
  r.sandbox.settings.webhooks.pending = [{ id: 'p1', subscriptionId: SUB.id, event: 'status_changed', payload: {}, attempt: 2, nextAttemptAt: new Date(Date.now() - 1000).toISOString() }];
  r.sandbox.resumePendingWebhooks();
  await new Promise((res) => setImmediate(res));
  assert.equal(r.calls.fired, 0, 'a launch does not send for a shop that switched webhooks off');
  assert.equal(r.sandbox.settings.webhooks.pending.length, 0);
});

// ── #2936 read: a drop is logged; the legacy event webhook's per-event switch is checked on retry ──

const lastRow = (w) => { const d = w.sandbox.settings.webhooks.deliveries; return d[d.length - 1]; };

test('a dropped retry writes its own log line ("dropped" + why), so the last line is not "retrying" for ever', async () => {
  const cases = [
    [(s) => { s.webhooks.subscriptions = [{ ...SUB, enabled: false }]; }, 'subscription off'],
    [(s) => { s.webhooks.enabled = false; }, 'webhooks off'],
    [(s) => { s.webhooks.subscriptions = [{ ...SUB, events: ['order_created'] }]; }, 'event no longer wanted'],
  ];
  for (const [change, why] of cases) {
    // Held by the switch, then dropped.
    const w = windowWorld(() => ({ ok: false, error: 'outbound.blocked' }));
    await w.sandbox.deliverWebhook(SUB, BODY, 1);
    change(w.sandbox.settings);
    await w.timers.shift().fn();
    assert.equal(lastRow(w).status, 'dropped', why);
    assert.equal(lastRow(w).error, why);
    assert.equal(lastRow(w).id, BODY.id);
    // A failure's retry, then dropped: its 'retrying' line is followed by the drop.
    const r = windowWorld(() => ({ ok: false, status: 503, error: 'HTTP 503' }));
    await r.sandbox.deliverWebhook(SUB, BODY, 1);
    assert.equal(lastRow(r).status, 'retrying');
    change(r.sandbox.settings);
    await r.timers.shift().fn();
    assert.equal(lastRow(r).status, 'dropped', 'retry: ' + why);
    assert.equal(lastRow(r).error, why);
    assert.equal(r.sandbox.settings.webhooks.pending.length, 0);
  }
  // Resumed at launch for a subscription that is gone.
  const g = windowWorld(() => ({ ok: true, status: 200 }));
  g.sandbox.settings.webhooks.subscriptions = [];
  g.sandbox.settings.webhooks.pending = [{ id: 'p1', subscriptionId: SUB.id, event: 'status_changed', payload: {}, attempt: 2, nextAttemptAt: new Date(Date.now() - 1000).toISOString() }];
  g.sandbox.resumePendingWebhooks();
  await new Promise((res) => setImmediate(res));
  assert.equal(lastRow(g).status, 'dropped');
  assert.equal(lastRow(g).error, 'subscription off');
});

test('the legacy event webhook: an event switched off while its retry waited is dropped, not sent; one still on is sent', async () => {
  const LEGACY_BODY = { id: 'ev-1', event: 'order.status', version: 1, timestamp: '2026-12-02T00:00:00.000Z', data: {} };
  for (const [off, sent] of [[{ status: false }, false], [{ paid: false }, true]]) {
    let fail = true;
    const w = windowWorld(() => (fail ? { ok: false, status: 503, error: 'HTTP 503' } : { ok: true, status: 200 }));
    w.sandbox.settings.eventWebhooks = { enabled: true, url: 'https://hooks.example.invalid/legacy', events: {} };
    const sub = w.sandbox.liveWebhookSubscriptions().find((s) => s.id === Bus.EVENT_WEBHOOK_ID);
    assert.ok(sub, 'the event webhook is derived');
    await w.sandbox.deliverWebhook(sub, LEGACY_BODY, 1);
    w.sandbox.settings.eventWebhooks.events = off;
    fail = false;
    const before = w.calls.fired;
    await w.timers.shift().fn();
    await new Promise((res) => setImmediate(res));
    assert.equal(w.calls.fired - before, sent ? 1 : 0, JSON.stringify(off));
    if (!sent) {
      assert.equal(lastRow(w).status, 'dropped');
      assert.equal(lastRow(w).error, 'event no longer wanted');
    }
  }
});
