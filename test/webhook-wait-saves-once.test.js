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
    settings: { webhooks: { subscriptions: [SUB], pending: [], deliveries: [] } },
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
