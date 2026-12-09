'use strict';
/**
 * WHAT A LAN MOVE OWES, written with the move and drained by the window
 * (lib/lan-owed.js, lib/lan-server.js restWrite, renderer/lan-owed-drain.js).
 *
 * The gap: a move from the phone with the window closed (or a quit before the
 * window ran) was SAVED, and its customer message, webhooks and filament
 * deduction never happened, with nothing to retry them.
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const L = require('../lib/lan-owed');
const LanRest = require('../lib/lan-rest');
const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));

// ── the shared rule ─────────────────────────────────────────────────────

const job = () => ({
  id: 'INV-2026-0042', status: 'printing', timestamp: '2026-11-01T00:00:00.000Z', parts: [],
  statusHistory: [{ status: 'pending', at: '2026-11-01T00:00:00.000Z' }, { status: 'printing', at: '2026-11-02T00:00:00.000Z' }],
});

test('pinned vector (both apps): the shared orderPatch, then record → these ids exactly', () => {
  const cur = { settings: {}, printLog: [job()], machines: [], inventory: [] };
  const r = LanRest.orderPatch(cur, 'INV-2026-0042', { status: 'completed' }, { nowMs: Date.parse('2026-11-30T10:00:00Z') });
  assert.equal(r.status, 200);
  const order = r.store.printLog[0];
  assert.equal(L.transitionOf(order), 'completed@2026-11-30T10-00-00.000Z');
  const s = L.record({}, order, r.emit.payload.effects);
  assert.deepEqual(s.lanOwed[0].effects.map((e) => e.id), [
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_deduct_filament',
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_deduct_packaging',
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_telegram',
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_webhook-status_changed',
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_order_webhook-status',
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_webhook-order_delivered',
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_ensure_survey_token',
    'owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_republish_portal',
  ]);
  assert.equal(s.lanOwed[0].id, 'INV-2026-0042:completed@2026-11-30T10-00-00.000Z');
});

test('a second completion is a different transition, past the history\'s 200-line cap too (the move\'s own time, not a count)', () => {
  const o = job();
  o.statusHistory = Array.from({ length: 200 }, (_, i) => ({ status: 'printing', at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() }));
  o.status = 'completed';
  o.statusHistory = o.statusHistory.slice(1).concat([{ status: 'completed', at: '2026-11-30T10:00:00.000Z' }]);
  const a = L.transitionOf(o);
  o.statusHistory = o.statusHistory.slice(2).concat([{ status: 'printing', at: '2026-11-30T11:00:00.000Z' }, { status: 'completed', at: '2026-11-30T12:00:00.000Z' }]);
  assert.equal(o.statusHistory.length, 200, 'capped');
  assert.notEqual(L.transitionOf(o), a);
  assert.equal(L.transitionOf({ status: 'done', statusHistory: [{ status: 'done' }] }), 'done@n1', 'no time: the count');
});

test('record keeps only what is owed (never a redraw or a toast), adds the customer update when the rule saves, and once per move', () => {
  const o = Object.assign(job(), { status: 'completed' });
  const effs = [{ type: 'render' }, { type: 'toast_updated' }, { type: 'activity_log' }, { type: 'deduct_filament' }, { type: 'save' }];
  let s = L.record({ other: 1 }, o, effs);
  assert.equal(s.other, 1, 'the rest of settings kept');
  assert.deepEqual(s.lanOwed[0].effects.map((e) => e.type), ['deduct_filament', 'customer_update']);
  s = L.record(s, o, effs);
  assert.equal(s.lanOwed.length, 1, 'the same move twice: owed once');
  assert.deepEqual(L.record({}, o, [{ type: 'render' }]).lanOwed, undefined, 'nothing owed: nothing written');
});

test('markDone removes by id and drops an emptied entry; markBeforeSend is the one switch (messages AT LEAST once, Turki Nov 30)', () => {
  const s = L.record({}, Object.assign(job(), { status: 'completed' }), [{ type: 'deduct_filament' }, { type: 'telegram', status: 'completed' }]);
  const [d, tg] = s.lanOwed[0].effects;
  assert.equal(L.markDone(s, [d.id]).lanOwed[0].effects.length, 1);
  assert.deepEqual(L.markDone(s, [d.id, tg.id]).lanOwed, []);
  assert.equal(L.MESSAGES_AT_LEAST_ONCE, true);
  assert.equal(L.markBeforeSend(tg), false, 'a message: done only after it is sent and saved (a duplicate beats a miss)');
  assert.equal(L.markBeforeSend(d), false, 'a deduction: done after its save');
  assert.equal(L.markBeforeSend({ type: 'webhook' }), false, 'a webhook: done after its first attempt');
});

test('superseded: a message owed by a move the job has moved on from is dropped; webhooks and deductions are not', () => {
  const moved = Object.assign(job(), { status: 'printing', statusHistory: job().statusHistory.concat([{ status: 'printing', at: '2026-11-30T10:00:00.000Z' }]) });
  const s = L.record({}, moved, [{ type: 'telegram', status: 'printing' }, { type: 'webhook', event: 'status_changed', newStatus: 'printing' }, { type: 'deduct_filament' }]);
  const entry = s.lanOwed[0];
  const [tg, wh, d] = entry.effects;
  assert.equal(L.isSuperseded(entry, moved), false, 'the job is still at this move');
  assert.equal(L.dropAsSuperseded(tg, entry, moved), false);
  const ready = Object.assign({}, moved, { status: 'ready', statusHistory: moved.statusHistory.concat([{ status: 'ready', at: '2026-11-30T11:00:00.000Z' }]) });
  assert.equal(L.isSuperseded(entry, ready), true, 'marked ready since');
  assert.equal(L.dropAsSuperseded(tg, entry, ready), true, 'no "printing" after "ready"');
  assert.equal(L.dropAsSuperseded(wh, entry, ready), false, 'a webhook is history: it still goes');
  assert.equal(L.dropAsSuperseded(d, entry, ready), false, 'a deduction still runs (exactly once, by its flag)');
  assert.equal(L.isSuperseded({ id: 'x' }, ready), false, 'no transition to compare: never dropped on a guess');
});

// ── main: the move and what it owes, ONE write; the reply does not wait ──

const PORT = 3966;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const handlers = new Map();
let store; let writes = 0; let windowOpen = false; let sent = [];

before(async () => {
  registerLanServer({
    fs, ipcMain: { handle: (n, f) => handlers.set(n, f) },
    BrowserWindow: class { static getAllWindows() { return []; } },
    safeJsonParse: (s, f) => { try { return JSON.parse(s); } catch { return f; } },
    syncLanServerStoreFromDisk: () => {}, resolveStoreSecret: (v) => v, isStoreSecretMasked: () => false,
    migrateLanApiSecrets: () => {},
    ensureLanIntakeToken: () => ({ token: 'tok', generated: false }), ensureLanIntakePin: () => ({ pin: '1234', generated: false }),
    ensureLanCalendarToken: () => ({ token: 'cal', generated: false }),
    writeStoreToDisk: async () => {}, persistLanStoreUpdate: async (s) => { store = s; },
    updateStoreOnDisk: async (fn) => { writes++; store = fn(store); return store; },
    getLanServerStore: () => store, setLanServerStore: (s) => { store = s; },
    getMainWindow: () => (windowOpen ? { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } } : null),
    statusPagesDir: path.join(ROOT, 'status-pages'), appRoot: ROOT, getPrinterStatusCache: () => ({}),
  });
  store = { settings: {}, printLog: [job()], machines: [], clients: [], inventory: [], waitingList: [], wasteLog: [], tombstones: [] };
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(r && r.ok, JSON.stringify(r));
});
after(async () => { const stop = handlers.get('hub:stop-lan-server'); if (stop) await stop(null, {}); });
beforeEach(() => { writes = 0; sent = []; });

const patch = (id, body) => fetch(`${BASE}/api/orders/${encodeURIComponent(id)}`, {
  method: 'PATCH', headers: { 'content-type': 'application/json', 'x-khayt-pin': PIN }, body: JSON.stringify(body),
});

test('WINDOW CLOSED: the phone moves a job; the move and what it owes are written in ONE write, and the phone is answered', async () => {
  windowOpen = false;
  store.printLog = [job()]; store.settings = {};
  const res = await patch('INV-2026-0042', { status: 'completed' });
  assert.equal(res.status, 200);
  assert.equal(writes, 1, 'one write');
  assert.equal(store.printLog[0].status, 'completed');
  const owed = L.pending(store.settings);
  assert.equal(owed.length, 1);
  assert.ok(owed[0].effects.some((e) => e.type === 'deduct_filament'), 'the deduction is owed');
  assert.ok(owed[0].effects.some((e) => e.type === 'webhook'), 'the webhooks are owed');
  assert.equal(sent.length, 0, 'no window was told');
  // …and what the window (when it opens) lists:
  const list = await handlers.get('hub:lan-owed-list')(null);
  assert.equal(list.pending[0].id, 'INV-2026-0042:' + L.transitionOf(store.printLog[0]));
  assert.match(list.pending[0].id, /^INV-2026-0042:completed@20[0-9-]+T[0-9-]+\.[0-9]+Z$/, 'the move\'s own time');
});

test('WINDOW OPEN: it is told which entry to drain (owed), with the move', async () => {
  windowOpen = true;
  store.printLog = [job()]; store.settings = {};
  await patch('INV-2026-0042', { status: 'completed' });
  const msg = sent.find((m) => m.channel === 'lan-order-updated');
  assert.equal(msg.payload.owed, 'INV-2026-0042:' + L.transitionOf(store.printLog[0]));
  assert.equal(L.pending(store.settings).length, 1, 'and it is on disk until the window marks it done');
});

test('hub:lan-owed-done marks by id; a bad list is refused quietly', async () => {
  windowOpen = false;
  store.printLog = [job()]; store.settings = {};
  await patch('INV-2026-0042', { status: 'completed' });
  const ids = L.pending(store.settings)[0].effects.map((e) => e.id);
  await handlers.get('hub:lan-owed-done')(null, { ids: ids.slice(0, 2) });
  assert.equal(L.pending(store.settings)[0].effects.length, ids.length - 2);
  await handlers.get('hub:lan-owed-done')(null, { ids });
  assert.deepEqual(L.pending(store.settings), []);
  assert.deepEqual(await handlers.get('hub:lan-owed-done')(null, { ids: 'nope' }), { ok: true });
});

test('#7 hub:lan-owed-list sends each entry with its job\'s transition as MAIN\'s book has it (null when gone)', async () => {
  windowOpen = false;
  store.printLog = [job()]; store.settings = {};
  await patch('INV-2026-0042', { status: 'completed' });
  const r = await handlers.get('hub:lan-owed-list')(null);
  assert.equal(r.pending[0].current, L.transitionOf(store.printLog[0]));
  store.printLog = [];
  const gone = await handlers.get('hub:lan-owed-list')(null);
  assert.equal(gone.pending[0].current, null);
  await handlers.get('hub:lan-owed-done')(null, { ids: gone.pending[0].effects.map((e) => e.id) });
});

test('hub:lan-owed-failed records a failed send by the shared rule (main\'s clock, the outcome cleaned); Send again clears it; a bad id is refused', async () => {
  windowOpen = false;
  store.printLog = [job()]; store.settings = {};
  await patch('INV-2026-0042', { status: 'completed' });
  // a send effect the move owes (the IPC applies the shared rule to any send type; the drain
  // itself records only the customer messages)
  const cu = L.pending(store.settings)[0].effects.find((e) => e.type === 'webhook');
  assert.ok(cu, 'the move owes a send');
  const r = await handlers.get('hub:lan-owed-failed')(null, { id: cu.id, outcome: { kind: 'network', extra: 'ignored' } });
  assert.equal(r.ok, true);
  const after = () => L.pending(store.settings)[0].effects.find((e) => e.id === cu.id);
  assert.equal(after().retry.tries, 1);
  assert.deepEqual(Object.keys(after().retry.last).sort(), ['at', 'kind'], 'only the known outcome fields are stored');
  assert.equal(typeof r.nextDueAt, 'number');
  await handlers.get('hub:lan-owed-failed')(null, { id: cu.id, outcome: { kind: 'status', status: 403 } });
  assert.equal(after().failed.reason, 'permanent');
  await handlers.get('hub:lan-owed-send-again')(null, { id: cu.id });
  assert.equal(after().failed, undefined);
  assert.equal(after().retry, undefined);
  assert.deepEqual(await handlers.get('hub:lan-owed-failed')(null, { id: 5 }), { ok: false, error: 'bad_id' });
  assert.deepEqual(await handlers.get('hub:lan-owed-send-again')(null, {}), { ok: false, error: 'bad_id' });
});

// ── the window's saves can neither drop nor invent it ───────────────────

test('a window save keeps the disk\'s settings.lanOwed, whatever the window sent', () => {
  const { createStoreIo } = require('../lib/store-io');
  const { safeJsonParse } = require('../lib/safe-json');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-owed-'));
  try {
    const io = createStoreIo({ app: { getPath: () => dir }, fs, crypto, safeJsonParse, safeStorage: { isEncryptionAvailable: () => false } });
    const owed = [{ id: 'X:completed@1', orderId: 'X', transition: 'completed@1', effects: [{ id: 'e1', type: 'deduct_filament' }] }];
    fs.writeFileSync(io.dataFilePath(), JSON.stringify({ settings: { lanOwed: owed }, printLog: [] }));
    assert.deepEqual(io.mergeStoreSecretsFromDisk({ settings: { lanOwed: [] }, printLog: [] }).settings.lanOwed, owed, 'an older (emptied) copy does not drop it');
    assert.deepEqual(io.mergeStoreSecretsFromDisk({ settings: {}, printLog: [] }).settings.lanOwed, owed, 'a window without it does not drop it');
    fs.writeFileSync(io.dataFilePath(), JSON.stringify({ settings: {}, printLog: [] }));
    assert.equal(io.mergeStoreSecretsFromDisk({ settings: { lanOwed: owed }, printLog: [] }).settings.lanOwed, undefined, 'a window cannot invent one');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── the drain (renderer/lan-owed-drain.js), with the window's functions stubbed ──

// `crashOnDone`: the n-th mark-done call is lost (a quit after the effects ran, before their mark).
// `supersede`: the job is moved on (marked ready in the window) after the move was recorded.
// `sends`: what each customer-update send answers, in turn (then { ok:true }); `clock`: Date.now() in the window.
// `saveFails`: that many flushes fail (resolve false). `current(entry)`: main's view of the job,
// sent with the list (undefined: not sent, as before #7).
function drainWorld({ crashOnDone = 0, supersede = false, sends = [], clock = { now: Date.parse('2026-12-01T09:00:00.000Z') }, saveFails = 0, current, effects } = {}) {
  const Deduction = require('../lib/order-deduction');
  let settings = L.record({}, Object.assign(job(), { status: 'completed', statusHistory: job().statusHistory.concat([{ status: 'completed' }]) }),
    effects || [{ type: 'deduct_filament' }, { type: 'webhook', event: 'status_changed', newStatus: 'completed' }, { type: 'save' }]);
  const order = Object.assign(job(), { status: 'completed', statusHistory: job().statusHistory.concat([{ status: 'completed' }]) });
  if (supersede) { order.status = 'ready'; order.statusHistory = order.statusHistory.concat([{ status: 'ready', at: '2026-11-30T12:00:00.000Z' }]); }
  const calls = { deducted: 0, messages: 0, webhooks: [], doneCalls: 0, saves: 0 };
  let crash = crashOnDone;
  const sandbox = {
    console,
    printLog: [order],
    // the deduction's own guard, as lib/order-deduction.js keeps it: the flag is set with the deduction
    deductFilamentForOrder: (o) => { if (o.materialDeducted) return; o.materialDeducted = true; calls.deducted++; },
    fireStatusWebhook: async (event, o, st, opts) => { calls.webhooks.push(opts && opts.id); },
    sendOwedCustomerUpdate: async () => { calls.messages++; return sends.length ? sends.shift() : { ok: true }; },
    saveAll: () => { calls.saves++; },
    flushSave: async () => { if (saveFails > 0) { saveFails--; return false; } return true; },
    fireOrderWebhook: async (type, o, opts) => { calls.orderWebhooks = (calls.orderWebhooks || []).concat([opts && opts.id]); },
    Date: { now: () => clock.now },
    setTimeout: (fn, ms) => { calls.timer = ms; return 1; },
    clearTimeout: () => {},
    window: { hubAPI: {
      lanOwedList: async () => ({ ok: true, nextDueAt: L.nextDueAt(settings),
        pending: L.pending(settings).map((en) => (current ? { ...en, current: current(en) } : en)) }),
      lanOwedFailed: async (id, outcome) => { settings = L.recordFailure(settings, id, outcome, clock.now); return { ok: true, nextDueAt: L.nextDueAt(settings) }; },
      lanOwedDone: async (ids) => {
        calls.doneCalls++;
        // a quit after the messages were marked, before the rest landed: the next launch drains again
        if (crash && calls.doneCalls === crash) { crash = 0; throw new Error('quit'); }
        settings = L.markDone(settings, ids);
        return { ok: true };
      },
    } },
  };
  sandbox.globalThis = sandbox;
  sandbox.KhaytLanOwed = L;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/lan-owed-drain.js'), 'utf8'), sandbox);
  void Deduction;
  return { sandbox, calls, clock, owed: () => L.pending(settings), settings: () => settings };
}

// ── a failed send is retried (Turki, Dec 1; lib/lan-owed.js recordFailure) ──
const cuOf = (w) => w.owed()[0] && w.owed()[0].effects.find((e) => e.type === 'customer_update');

test('A FAILED SEND (network): the message stays owed, is not sent again before its wait, and goes at the next due drain; filament once, webhook once', async () => {
  const w = drainWorld({ sends: [{ ok: false, text: 'x', res: { ok: false, reason: 'unavailable', retryable: true } }] });
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.messages, 1);
  const cu = cuOf(w);
  assert.equal(cu.retry.tries, 1, 'recorded, not marked done');
  assert.equal(w.owed()[0].effects.length, 1, 'the deduction and the webhook are done; only the message is owed');
  assert.equal(w.calls.timer, 60000, 'the window drains again when the retry comes due');
  await w.sandbox.drainLanOwed();                    // 0 s later: not due
  assert.equal(w.calls.messages, 1);
  w.clock.now += 60000;
  await w.sandbox.drainLanOwed();                    // due: it goes, and is done
  assert.equal(w.calls.messages, 2);
  assert.deepEqual(w.owed(), []);
  assert.equal(w.calls.deducted, 1, 'filament is never touched by a retry');
  assert.equal(w.calls.webhooks.length, 1, 'the webhook went once (its own queue retries it)');
});

test('A PERMANENT ANSWER (WhatsApp says the number cannot be reached): given up at once, never sent again, still owed for Send again', async () => {
  const w = drainWorld({ sends: [{ ok: false, text: 'x', res: { ok: false, reason: 'not_on_whatsapp', retryable: false } }] });
  await w.sandbox.drainLanOwed();
  assert.equal(cuOf(w).failed.reason, 'permanent');
  w.clock.now += 100 * 3600000;
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.messages, 1, 'no retry');
  assert.equal(L.failedList(w.settings()).length, 1);
});

test('BLOCKED by the outbound switch: waits, no try used; sent once the switch lets it', async () => {
  const w = drainWorld({ sends: [{ ok: false, res: { ok: false, error: 'outbound.blocked' } }, { ok: false, res: { ok: false, error: 'outbound.blocked' } }] });
  await w.sandbox.drainLanOwed();
  await w.sandbox.drainLanOwed();
  assert.equal(cuOf(w).retry.tries, 0);
  assert.equal(cuOf(w).retry.last.kind, 'blocked');
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.messages, 3);
  assert.deepEqual(w.owed(), []);
});

test('a message given up, then its job moves on: the superseded message is dropped (done), not left failed forever', async () => {
  const w = drainWorld({ sends: [{ ok: false, res: { status: 401 } }] });
  await w.sandbox.drainLanOwed();
  assert.equal(cuOf(w).failed.reason, 'permanent');
  const o = w.sandbox.printLog[0];
  o.status = 'ready'; o.statusHistory = o.statusHistory.concat([{ status: 'ready', at: '2026-12-01T10:00:00.000Z' }]);
  await w.sandbox.drainLanOwed();
  assert.deepEqual(w.owed(), []);
  assert.equal(w.calls.messages, 1);
});

test('outcomeOfSend reads each sender\'s answer as the shared outcome', () => {
  const w = drainWorld();
  // through JSON: the drain runs in its own realm, whose objects strict deepEqual will not match
  const o = (res) => { const v = w.sandbox.KhaytLanOwedDrain.outcomeOfSend(res); return v == null ? v : JSON.parse(JSON.stringify(v)); };
  assert.equal(o(undefined), null, 'nothing to send');
  assert.equal(o({ ok: true }), null);
  assert.equal(o({ ok: false, fallback: true, mailtoUrl: 'mailto:x' }), null, 'a mailto hand-off is not a failure');
  assert.equal(o({ ok: false, inFlight: true }), null);
  assert.deepEqual(o({ ok: false, error: 'outbound.blocked' }), { kind: 'blocked' });
  assert.deepEqual(o({ ok: false, status: 503 }), { kind: 'status', status: 503 });
  assert.deepEqual(o({ ok: false, status: 401 }), { kind: 'status', status: 401 });
  assert.deepEqual(o({ ok: false, error: 'Invalid bot token format' }), { kind: 'status', status: 400 });
  assert.deepEqual(o({ ok: false, error: 'TypeError: fetch failed' }), { kind: 'network' });
  assert.deepEqual(o({ ok: false, res: { retryable: true } }), { kind: 'network' });
});

test('QUIT BEFORE THE DRAIN → at launch: everything runs once, and is marked done', async () => {
  const w = drainWorld();
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.deducted, 1);
  assert.equal(w.calls.messages, 1);
  assert.deepEqual(w.calls.webhooks, ['owed_INV-2026-0042_completed@n3_webhook-status_changed'], 'the webhook carries the stable id');
  assert.deepEqual(w.owed(), []);
});

test('DOUBLE DRAIN (two at once, then again): no second deduction, no second customer message', async () => {
  const w = drainWorld();
  await Promise.all([w.sandbox.drainLanOwed(), w.sandbox.drainLanOwed()]);
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.deducted, 1);
  assert.equal(w.calls.messages, 1);
  assert.equal(w.calls.webhooks.length, 1);
});

test('A CRASH BETWEEN SEND AND RECORD: the next launch sends the message AGAIN (at least once), resends the webhook with the SAME id, and deducts nothing twice', async () => {
  const w = drainWorld({ crashOnDone: 1 });
  await w.sandbox.drainLanOwed();          // runs everything, saves, then the "quit" loses the mark
  assert.equal(w.calls.messages, 1);
  assert.equal(w.owed().length, 1, 'all of it still owed: the message, the deduction and the webhook');
  await w.sandbox.drainLanOwed();          // the next launch
  assert.equal(w.calls.messages, 2, 'sent again: a duplicate beats a miss');
  assert.equal(w.calls.deducted, 1, 'the deduction found its flag: filament is never taken twice');
  assert.deepEqual(w.calls.webhooks, ['owed_INV-2026-0042_completed@n3_webhook-status_changed', 'owed_INV-2026-0042_completed@n3_webhook-status_changed'], 'at least once, the same id');
  assert.deepEqual(w.owed(), []);
  await w.sandbox.drainLanOwed();          // and a third launch has nothing left to do
  assert.equal(w.calls.messages, 2);
  assert.equal(w.calls.deducted, 1);
});

test('A SUPERSEDED MOVE: the job was marked ready before the drain; its "completed" message is dropped, its webhook and deduction still happen, and it is all marked done', async () => {
  const w = drainWorld({ supersede: true });
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.messages, 0, 'no stale message after "ready"');
  assert.equal(w.calls.deducted, 1);
  assert.equal(w.calls.webhooks.length, 1);
  assert.deepEqual(w.owed(), [], 'the dropped message is marked done, not owed forever');
});

test('the window\'s own handler drains instead of running what is owed (no double run), and every launch drains', () => {
  const boot = fs.readFileSync(path.join(ROOT, 'renderer/app-boot.js'), 'utf8');
  assert.match(boot, /const local = owedHere \? payload\.effects\.filter\(\(e\) => e && !KhaytLanOwed\.isOwed\(e\.type\) && e\.type !== 'save'\) : payload\.effects;/);
  assert.match(boot, /if \(owedHere && typeof drainLanOwed === 'function'\) drainLanOwed\(\);/);
  assert.match(boot, /resumePendingWebhooks\(\); \} catch[^\n]*\n[\s\S]{0,300}if \(typeof drainLanOwed === 'function'\) drainLanOwed\(\);/);
  const flows = fs.readFileSync(path.join(ROOT, 'renderer/order-flows.js'), 'utf8');
  assert.match(flows, /fireStatusWebhook\(e\.event, order, e\.newStatus, typeof KhaytLanOwed !== 'undefined'\s*\? \{ id: KhaytLanOwed\.effectId\(order\.id, KhaytLanOwed\.transitionOf\(order\), KhaytLanOwed\.kindOf\(e\)\) \}/, 'a board move\'s webhook carries the same kind of id');
});

// ── #2893 follow-up: the backstop's guard is main's, shared by every window ──

function windowOn(handlers, printLog) {
  const ran = [];
  const sandbox = {
    console: { warn() {}, error() {}, log() {} }, printLog,
    deductFilamentForOrder: () => {}, sendOwedCustomerUpdate: async () => ({ ok: true }), saveAll: () => {}, flushSave: async () => true,
    window: { hubAPI: {
      lanOwedList: () => handlers.get('hub:lan-owed-list')(null),
      lanOwedDone: (ids) => handlers.get('hub:lan-owed-done')(null, { ids }),
      lanOwedClaim: (id) => handlers.get('hub:lan-owed-claim')(null, { id }),
    } },
  };
  sandbox.globalThis = sandbox;
  sandbox.KhaytLanOwed = L;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/lan-owed-drain.js'), 'utf8'), sandbox);
  return { sandbox, ran, run: async (o, effs) => { ran.push(effs.map((e) => e.type)); } };
}

test('hub:lan-owed-claim: pending stays pending; a lost entry is claimed ONCE; one marked done is settled', async () => {
  windowOpen = false;
  store.printLog = [job()]; store.settings = {};
  await patch('INV-2026-0042', { status: 'completed' });
  const id = L.pending(store.settings)[0].id;
  const claim = (x) => handlers.get('hub:lan-owed-claim')(null, { id: x });
  assert.equal((await claim(id)).state, 'pending');
  assert.equal((await claim('lost:entry@1')).state, 'claimed');
  assert.equal((await claim('lost:entry@1')).state, 'settled', 'a second window is told it is settled');
  await handlers.get('hub:lan-owed-done')(null, { ids: L.pending(store.settings)[0].effects.map((e) => e.id) });
  assert.equal((await claim(id)).state, 'settled', 'marked done in this run: settled, not claimable');
  assert.equal((await claim('')).ok, false);
  assert.equal((await claim('x'.repeat(500))).ok, false);
});

test('two windows: one drains the entry; the other, told of the move after, runs nothing from the payload', async () => {
  windowOpen = false;
  store.printLog = [job()]; store.settings = {};
  await patch('INV-2026-0042', { status: 'completed' });
  const id = L.pending(store.settings)[0].id;
  const a = windowOn(handlers, store.printLog);
  const b = windowOn(handlers, store.printLog);
  await a.sandbox.drainLanOwed();
  assert.deepEqual(L.pending(store.settings), [], 'window A drained and marked it done');
  // Before, B's own `handled` set did not know it, the entry was gone from the list, so B ran it
  // again from the payload: the customer told twice.
  const r = await b.sandbox.settleOwedFromEvent(id, store.printLog[0], [{ type: 'customer_update' }], b.run);
  assert.equal(r, 'settled');
  assert.deepEqual(b.ran, [], 'no second message');
});

test('two windows, the entry lost by a write: exactly one runs it from the payload', async () => {
  const a = windowOn(handlers, [{ id: 'Y' }]);
  const b = windowOn(handlers, [{ id: 'Y' }]);
  store.settings = {};
  const [ra, rb] = await Promise.all([
    a.sandbox.settleOwedFromEvent('Y:completed@9', { id: 'Y' }, [{ type: 'customer_update' }], a.run),
    b.sandbox.settleOwedFromEvent('Y:completed@9', { id: 'Y' }, [{ type: 'customer_update' }], b.run),
  ]);
  assert.deepEqual([ra, rb].sort(), ['ran-from-payload', 'settled']);
  assert.equal(a.ran.length + b.ran.length, 1, 'sent once');
});

// ── correctness review, Dec 1 ────────────────────────────────────────────────────────────────

test('#3 A SAVE THAT FAILS: the deduction stays owed and the flag keeps it to ONE; what was SENT is done (review of #2895)', async () => {
  const w = drainWorld({ saveFails: 1 });
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.deducted, 1);
  // A send has gone whatever the save did: marked done, or the customer gets it every minute.
  assert.deepEqual(w.owed()[0].effects.map((e) => e.type), ['deduct_filament'], 'only the deduction is still owed: its flag never reached the disk');
  assert.equal(w.calls.timer, 60000, 'drained again a minute on');
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.deducted, 1, 'the flag (saved this time) keeps it to one');
  assert.deepEqual(w.owed(), []);
});

test('#7 THE WINDOW LAGS MAIN: the entry for the move main has written is neither sent with the stale job nor dropped as superseded', async () => {
  const w = drainWorld({ current: (en) => en.transition });   // main's book is AT this entry's move
  const o = w.sandbox.printLog[0];
  const moved = { status: o.status, statusHistory: o.statusHistory };
  o.status = 'printing'; o.statusHistory = o.statusHistory.slice(0, -1);   // the window has not caught up
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.messages, 0, 'not sent with the stale job');
  assert.equal(w.owed()[0].effects.length, 3, 'and NOT dropped: it is the newest move');
  assert.equal(w.calls.timer, 5000, 'looked at again shortly');
  Object.assign(o, moved);                                     // the window catches up
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.messages, 1);
  assert.deepEqual(w.owed(), []);
});

test('#7 main says the job moved on: the older move\'s message is dropped, whatever the window shows', async () => {
  const w = drainWorld({ current: () => 'ready@2026-12-01T10-00-00.000Z' });
  const o = w.sandbox.printLog[0];
  o.status = 'ready'; o.statusHistory = o.statusHistory.concat([{ status: 'ready', at: '2026-12-01T10:00:00.000Z' }]);
  await w.sandbox.drainLanOwed();
  assert.equal(w.calls.messages, 0);
  assert.equal(w.calls.deducted, 1);
  assert.deepEqual(w.owed(), []);
});

test('#5 an owed order webhook is awaited and carries its stable id', async () => {
  const w = drainWorld({ effects: [{ type: 'order_webhook', event: 'completed' }] });
  await w.sandbox.drainLanOwed();
  assert.equal((w.calls.orderWebhooks || []).length, 1);
  assert.match(w.calls.orderWebhooks[0], /^owed_INV-2026-0042_completed@n3_order_webhook-completed$/);
  assert.deepEqual(w.owed(), []);
});

test('#8 the cap never evicts a deduction: messages make room', () => {
  let s = {};
  const mk = (i, effects) => Object.assign(job(), { id: 'J' + i, status: 'completed', statusHistory: [{ status: 'completed', at: '2026-12-01T00:00:' + String(i % 60).padStart(2, '0') + '.' + String(i).padStart(3, '0') + 'Z' }] });
  s = L.record(s, mk(0, null), [{ type: 'deduct_filament' }]);                 // the oldest: owes filament
  for (let i = 1; i <= L.CAP + 5; i++) s = L.record(s, mk(i, null), [{ type: 'telegram', status: 'completed' }]);
  assert.equal(s.lanOwed.length, L.CAP);
  assert.ok(s.lanOwed.some((en) => en.orderId === 'J0'), 'the oldest entry, which owes a deduction, is kept');
});
