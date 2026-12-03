'use strict';
/**
 * The review of #2895 (Dec 2), two bugs in the retry of what a LAN move owes:
 *  1. "make no internet calls" on, with a retry already due: the effect kept its old nextAt (in the
 *     past), so the drain re-tried every second (armRetry's floor), each time a toast, a save and a
 *     write in main. Now a blocked effect waits ON THE GATE: no due time, not tried while the
 *     switch is on, no IPC, no save; looked at again once the switch is off.
 *  2. saves failing (a full disk): nothing was marked done, so a customer message that had gone was
 *     sent again every minute. Now a send is marked done whatever the save does; only a deduction
 *     waits for its save.
 * Drives the real renderer/lan-owed-drain.js in a vm against a main whose outbox applies the real
 * lib/lan-owed.js rules, on a fake clock.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../lib/lan-owed');

const ROOT = path.join(__dirname, '..');
const T0 = Date.parse('2026-12-02T10:00:00.000Z');

function world({ effects, send, flush }) {
  const order = { id: 'INV-1', status: 'completed', statusHistory: [{ status: 'ready', at: '2026-12-02T09:00:00.000Z' }, { status: 'completed', at: '2026-12-02T09:59:00.000Z' }] };
  let book = L.record({}, order, effects);   // main's settings (its outbox)
  let clock = T0;
  const timers = [];
  const counts = { sends: 0, saves: 0, failedCalls: 0, doneCalls: 0, deducted: 0 };
  class FakeDate extends Date {
    constructor(...a) { super(...(a.length ? a : [clock])); }
    static now() { return clock; }
  }
  const sandbox = {
    console: { warn() {}, error() {}, log() {} }, Date: FakeDate, Promise, Object, Array, Set, Map, Math, JSON, Number, String, Boolean, isFinite,
    settings: { network: { offline: false } },          // the window's copy of the switch
    printLog: [order],
    deductFilamentForOrder: (o) => { if (o.materialDeducted) return; o.materialDeducted = true; counts.deducted++; },
    sendOwedCustomerUpdate: async () => { counts.sends++; return send(sandbox.settings.network.offline); },
    saveAll: () => { counts.saves++; },
    flushSave: async () => flush(),
    setTimeout: (fn, ms) => { const t = { fn, at: clock + Math.max(0, ms) }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    window: { hubAPI: {
      lanOwedList: async () => ({ ok: true, pending: L.pending(book), nextDueAt: L.nextDueAt(book) }),
      lanOwedDone: async (ids) => { counts.doneCalls++; book = L.markDone(book, ids); return { ok: true }; },
      lanOwedFailed: async (id, outcome) => { counts.failedCalls++; book = L.recordFailure(book, id, outcome, clock); return { ok: true, nextDueAt: L.nextDueAt(book) }; },
    } },
  };
  sandbox.globalThis = sandbox;
  sandbox.KhaytLanOwed = L;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/lan-owed-drain.js'), 'utf8'), sandbox);
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  async function tick(ms) {
    const end = clock + ms;
    while (clock < end) {
      clock = Math.min(end, clock + 1000);
      for (const t of timers.filter((x) => x.at <= clock)) { timers.splice(timers.indexOf(t), 1); t.fn(); }
      await settle();
    }
  }
  return { sandbox, counts, tick, settle, owed: () => L.pending(book), book: () => book };
}

test('switch on with a retry due: the message waits on the gate; ten minutes pass with NO try, NO save, NO write; off, it goes once', async () => {
  // 1st try: no answer (network). Then the shop turns "make no internet calls" on.
  let first = true;
  const w = world({ effects: [{ type: 'save' }], flush: async () => true,
    send: (offline) => { if (offline) return { ok: false, error: 'outbound.blocked' }; if (first) { first = false; return { ok: false }; } return { ok: true }; } });
  await w.sandbox.drainLanOwed(); await w.settle();
  assert.equal(w.counts.sends, 1);
  assert.equal(L.pending(w.book())[0].effects[0].retry.tries, 1, 'a network failure: one try used');
  w.sandbox.settings.network = { offline: true };
  await w.tick(61000);               // its retry comes due, under the switch
  const at = { ...w.counts };
  assert.equal(at.sends, 2, 'tried once when due, refused by the gate');
  const eff = L.pending(w.book())[0].effects[0];
  assert.equal(eff.retry.waitingOnGate, true);
  assert.equal(eff.retry.nextAt, undefined, 'no due time: nothing to arm a timer for');
  assert.equal(L.nextDueAt(w.book()), null);
  await w.tick(10 * 60000);          // ten minutes, second by second
  assert.equal(w.counts.sends, at.sends, 'no try while the switch is on');
  assert.equal(w.counts.saves, at.saves, 'no save');
  assert.equal(w.counts.failedCalls, at.failedCalls, 'no write in main');
  // The switch goes off: within a minute it goes, once, and leaves the outbox.
  w.sandbox.settings.network = { offline: false };
  await w.tick(61000);
  assert.equal(w.counts.sends, at.sends + 1);
  assert.deepEqual(w.owed(), [], 'sent: no longer owed');
});

test('saves failing five times: the customer gets exactly ONE message; the deduction waits for its save, and runs once', async () => {
  let fails = 5;
  const w = world({ effects: [{ type: 'deduct_filament' }, { type: 'save' }],
    send: () => ({ ok: true }), flush: async () => (fails-- > 0 ? false : true) });
  await w.sandbox.drainLanOwed(); await w.settle();
  for (let i = 0; i < 6; i++) await w.tick(61000);
  assert.equal(w.counts.sends, 1, 'one message, not one a minute');
  assert.equal(w.counts.deducted, 1, 'the deduction ran once (its flag)');
  assert.deepEqual(w.owed(), [], 'once a save landed, the deduction was marked done too');
});

test('a save that fails leaves the DEDUCTION owed (its flag must reach the disk first)', async () => {
  const w = world({ effects: [{ type: 'deduct_filament' }, { type: 'save' }], send: () => ({ ok: true }), flush: async () => false });
  await w.sandbox.drainLanOwed(); await w.settle();
  const left = w.owed()[0].effects.map((e) => e.type);
  assert.deepEqual(left, ['deduct_filament'], 'the message is done; the deduction is still owed');
});

test('lib: a blocked outcome waits on the gate (no due time); a later real failure clears it', () => {
  let s = L.record({}, { id: 'J', status: 'completed', statusHistory: [{ status: 'completed' }] }, [{ type: 'save' }]);
  const id = s.lanOwed[0].effects[0].id;
  s = L.recordFailure(s, id, { kind: 'network' }, T0);
  assert.ok(s.lanOwed[0].effects[0].retry.nextAt);
  s = L.recordFailure(s, id, { kind: 'blocked' }, T0 + 120000);
  assert.equal(L.isWaitingOnGate(s.lanOwed[0].effects[0]), true);
  assert.equal(s.lanOwed[0].effects[0].retry.nextAt, undefined);
  assert.equal(L.nextDueAt(s), null);
  s = L.recordFailure(s, id, { kind: 'network' }, T0 + 180000);
  assert.equal(L.isWaitingOnGate(s.lanOwed[0].effects[0]), false, 'the gate opened and it failed for another reason: back on the clock');
  assert.ok(L.nextDueAt(s) > T0 + 180000);
  assert.equal(L.isSendEffect({ type: 'customer_update' }), true);
  assert.equal(L.isSendEffect({ type: 'deduct_filament' }), false);
});

test('WhatsApp: a send the switch refuses is said as BLOCKED (it waits on the gate), not as no answer (review of #2895)', async () => {
  const Hook = require('../lib/outbound-hook.js');
  const Sms = require('../lib/sms.js');
  const sandbox = { console, KhaytLanOwed: L, window: { hubAPI: {} } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/lan-owed-drain.js'), 'utf8'), sandbox);
  const outcomeOfSend = sandbox.KhaytLanOwedDrain.outcomeOfSend;
  const cfg = { phoneNumberId: '1234567890', token: 'TEST_TOKEN_not_a_real_one_0000' };   // well-formed (20+), fake
  const msg = { to: '966500000000', template: { name: 'job_ready', language: 'ar' }, params: [] };
  try {
    Hook.setOutboundGate(async (purpose) => { const e = new Error(`outbound blocked: ${purpose} (offline)`); e.code = 'outbound.blocked'; throw e; });
    const r = await Sms.sendWhatsappTemplate(cfg, msg, { fetchImpl: async () => { throw new Error('must not be reached'); } });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'outbound.blocked');
    // As sendCustomerUpdate hands it to the drain: { ok:false, text, res }.
    assert.deepEqual(JSON.parse(JSON.stringify(outcomeOfSend({ ok: false, text: '', res: r }))), { kind: 'blocked' });
    // Any other failure (no answer) is still a retry, as before.
    Hook.setOutboundGate(async () => undefined);
    const n = await Sms.sendWhatsappTemplate(cfg, msg, { fetchImpl: async () => { throw new Error('ECONNRESET'); } });
    assert.deepEqual(JSON.parse(JSON.stringify(outcomeOfSend({ ok: false, text: '', res: n }))), { kind: 'network' });
  } finally {
    Hook.setOutboundGate(null);
  }
});

test('a manual send of the same update at the same moment (inFlight): the owed one stays owed, no failure counted; once the other went, it is done without a second send', async () => {
  // Dec 2 follow-up: inFlight was read as "went", so the owed message was marked done while the
  // manual send could still fail, and then the customer was never told.
  let busy = true;
  let sentByHand = false;
  const w = world({ effects: [{ type: 'save' }], flush: async () => true,
    send: () => (busy ? { ok: false, text: '', inFlight: true } : (sentByHand ? undefined : { ok: true })) });
  await w.sandbox.drainLanOwed(); await w.settle();
  assert.equal(w.counts.sends, 1);
  const owed = L.pending(w.book());
  assert.equal(owed.length, 1, 'still owed: the other send has not answered');
  const eff = owed[0].effects.find((e) => e.type === 'customer_update');
  assert.ok(eff, 'the customer update is still owed');
  assert.equal(eff.retry, undefined, 'no failure recorded: nothing failed');
  assert.equal(w.counts.failedCalls, 0);
  // The manual send lands (the customer's log now has it), and the drain looks again within seconds.
  busy = false; sentByHand = true;
  await w.tick(6000);
  assert.equal(w.counts.sends, 2, 'looked again once, in a few seconds');
  assert.equal(L.pending(w.book()).length, 0, 'done: the update had gone, once');
});

test('inFlight, and the manual send then FAILS: the owed update is sent by the drain', async () => {
  let busy = true;
  let delivered = 0;
  const w = world({ effects: [{ type: 'save' }], flush: async () => true,
    send: () => { if (busy) return { ok: false, text: '', inFlight: true }; delivered++; return { ok: true }; } });
  await w.sandbox.drainLanOwed(); await w.settle();
  busy = false;                      // the other send failed: nothing in the log, so the owed one sends
  await w.tick(6000);
  assert.equal(delivered, 1, 'the customer is told, by the owed send');
  assert.equal(L.pending(w.book()).length, 0);
});

test('#2913 read (a): a save that failed holds the next look a minute, even with a send in flight (no 5 s loop of re-run deductions)', async () => {
  const w = world({ effects: [{ type: 'deduct_filament' }, { type: 'save' }], flush: async () => false,
    send: () => ({ ok: false, text: '', inFlight: true }) });
  await w.sandbox.drainLanOwed(); await w.settle();
  const saves = w.counts.saves;
  await w.tick(30000);                    // the in-flight 5 s would have looked again six times
  assert.equal(w.counts.saves, saves, 'no save in the minute after a failed one');
  assert.equal(w.counts.deducted, 1, 'the deduction ran once');
  await w.tick(31000);
  assert.ok(w.counts.saves > saves, 'looked again after the minute');
});

test('#2913 read (b): a look that changed nothing (a send still in flight) redraws nothing', async () => {
  const w = world({ effects: [{ type: 'save' }], flush: async () => true,
    send: () => ({ ok: false, text: '', inFlight: true }) });
  let redraws = 0;
  w.sandbox.renderLogs = () => { redraws++; };
  w.sandbox.renderKanban = () => { redraws++; };
  w.sandbox.renderInventory = () => { redraws++; };
  await w.sandbox.drainLanOwed(); await w.settle();
  await w.tick(16000);                    // three more 5 s looks, each still in flight
  assert.equal(redraws, 0, 'nothing changed: nothing redrawn');
  assert.equal(w.counts.saves, 0);
});
