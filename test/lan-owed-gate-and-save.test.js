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

test('#2937 read: the email server refuses the SETTINGS (535 at AUTH): held, no try used, the shop told ONCE; tried again only when the settings change', async () => {
  let fixed = false;
  const w = world({ effects: [{ type: 'save' }], flush: async () => true,
    send: () => (fixed ? { ok: true } : { ok: false, error: '535 5.7.8 authentication failed', stage: 'auth' }) });
  const told = [];
  w.sandbox.toast = (msg) => told.push(msg);
  w.sandbox.t = (k) => k;
  w.sandbox.settings.emailConfig = { provider: 'custom', smtpHost: 'smtp.example.invalid', smtpUser: 'shop@example.invalid', smtpPassword: '__masked__' };
  await w.sandbox.drainLanOwed(); await w.settle();
  const eff = L.pending(w.book())[0].effects[0];
  assert.equal(L.isWaitingOnConfig(eff), true, 'held for the settings');
  assert.equal(eff.retry.tries, 0, 'no try used');
  assert.equal(eff.failed, undefined, 'NOT given up on the first try');
  assert.equal(told.length, 1, 'the shop is told');
  // Drains within the hour, settings unchanged: not tried.
  const sends = w.counts.sends;
  for (let i = 0; i < 3; i++) { await w.sandbox.drainLanOwed(); await w.settle(); }
  assert.equal(w.counts.sends, sends, 'not tried while the settings are what was refused');
  // Six hours on, unchanged: tried once more (a daily quota resets), refused again: still no try used.
  await w.tick(6 * 3600000 + 60000);
  assert.equal(w.counts.sends, sends + 1, 'tried again after six hours');
  assert.equal(L.pending(w.book())[0].effects[0].retry.tries, 0, 'a held try is never counted');
  assert.equal(L.pending(w.book())[0].effects[0].failed, undefined, 'never given up');
  assert.equal(told.length, 1, 'told once');
  // The password is changed (here, or on another computer): the next drain sends it, once.
  w.sandbox.settings.emailConfig = { ...w.sandbox.settings.emailConfig, smtpPassword: 'typed-new-one' };
  fixed = true;
  await w.sandbox.drainLanOwed(); await w.settle();
  assert.equal(w.counts.sends, sends + 2);
  assert.deepEqual(w.owed(), [], 'sent: no longer owed');
});

test('#2937 read: a 550 at RCPT (no such address) is THIS message: given up at once, not held', async () => {
  const w = world({ effects: [{ type: 'save' }], flush: async () => true, send: () => ({ ok: false, error: '550 5.1.1 no such user', stage: 'rcpt' }) });
  await w.sandbox.drainLanOwed(); await w.settle();
  const eff = L.pending(w.book())[0].effects[0];
  assert.equal(eff.failed && eff.failed.reason, 'permanent');
  assert.equal(L.isWaitingOnConfig(eff), false);
});

test('#2937 read: owedReport — held for the settings is one count with the server line; given up are rows, newest first, with why', () => {
  const T = Date.parse('2026-12-03T10:00:00Z');
  const order = (id) => ({ id, status: 'completed', statusHistory: [{ status: 'completed', at: '2026-12-03T09:00:00.000Z' }] });
  let s = L.record({}, order('A'), [{ type: 'email' }]);
  s = L.record(s, order('B'), [{ type: 'email' }]);
  s = L.record(s, order('C'), [{ type: 'save' }]);
  s = L.record(s, order('D'), [{ type: 'deduct_filament' }]);
  const idOf = (oid) => L.pending(s).find((e) => e.orderId === oid).effects[0].id;
  s = L.recordFailure(s, idOf('A'), { kind: 'config', error: '535 5.7.8 authentication failed' }, T);
  s = L.recordFailure(s, idOf('B'), { kind: 'status', status: 400, error: '550 5.1.1 no such user' }, T + 1000);
  s = L.recordFailure(s, idOf('C'), { kind: 'network' }, T - 49 * 3600000);
  s = L.recordFailure(s, idOf('C'), { kind: 'network' }, T + 2000);   // past 48 h: given up
  const r = L.owedReport(L.pending(s));
  assert.equal(r.configHeld.count, 1);
  assert.equal(r.configHeld.error, '535 5.7.8 authentication failed');
  assert.deepEqual(r.failed.map((f) => [f.orderId, f.reason]), [['C', 'expired'], ['B', 'permanent']], 'newest first; held and deductions are not rows');
  assert.equal(r.failed[1].error, '550 5.1.1 no such user', 'the server line is kept to show');
  assert.equal(L.owedReport({}).failed.length, 0, 'an empty outbox: nothing to show');
  // Send again: due now, no longer a row.
  const again = L.sendAgain(s, idOf('B'));
  assert.deepEqual(L.owedReport(L.pending(again)).failed.map((f) => f.orderId), ['C']);
});

test('#2937 read: the Internet use page draws the section only when something waits or was given up; Send again calls main then the drain', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/internet-use.js'), 'utf8');
  assert.match(src, /api\.lanOwedList \? await api\.lanOwedList\(\)/, 'fed by the existing outbox read (no new IPC)');
  assert.match(src, /hubAPI\.lanOwedSendAgain\(/);
  assert.match(src, /global\.drainLanOwed === 'function'\) await global\.drainLanOwed\(\)/);
  assert.match(src, /role === 'owner' \|\| role === 'manager'/, 'Send again: owner or manager');
  // The real section, rendered from a seeded outbox: the server's line is isolated left-to-right,
  // so Arabic around it cannot reorder "535 5.7.8 …" (seen in the Arabic snapshot).
  const box = { console, Date, Intl, JSON, Math, Object, Array, String, Number, Boolean, Set, Map, setInterval() {}, setTimeout() {} };
  box.globalThis = box; box.window = box;
  box.document = { readyState: 'loading', addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  box.t = (k, p) => k + (p && p.error ? ':' + p.error : '');
  box.printLog = [{ id: 'B1', project: 'Desk organiser', clientId: 'C2' }];
  box.clients = [{ id: 'C2', name: 'Example Coworking' }];
  box.settings = { operatorLockEnabled: true, activeOperatorId: 'x' };
  box.currentOperatorRoleKey = () => 'operator';
  vm.createContext(box);
  vm.runInContext(src, box);
  const html = box.KhaytInternetUse.owedHtml({ configHeld: { count: 1, error: '535 5.7.8 authentication failed' }, failed: [{ id: 'fx', orderId: 'B1', type: 'email', reason: 'permanent', at: '2026-12-03T09:00:00Z', error: '550 5.1.1 no such user' }] });
  assert.ok(html.includes('\u2066535 5.7.8 authentication failed\u2069'));
  assert.ok(html.includes('\u2066550 5.1.1 no such user\u2069'));
  assert.doesNotMatch(html, /data-iu-owed-again/, 'an operator sees the list, not Send again');
  assert.equal(box.KhaytInternetUse.owedHtml({ configHeld: { count: 0 }, failed: [] }), '', 'nothing waiting or given up: no section');
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const loc = fs.readFileSync(path.join(ROOT, 'renderer/locales', lang + '.js'), 'utf8');
    for (const k of ['iu.owed.section', 'iu.owed.held_many', 'iu.owed.held_hint', 'iu.owed.given_up', 'iu.owed.send_again', 'iu.owed.why_refused', 'owed.email_config_held']) {
      assert.ok(loc.includes(`"${k}"`), lang + ' ' + k);
    }
  }
});

test('#2937 second read: "Try now" (and a save of the email settings) tries a held email at once, settings unchanged', async () => {
  let fixed = false;
  const w = world({ effects: [{ type: 'save' }], flush: async () => true,
    send: () => (fixed ? { ok: true } : { ok: false, error: '550 5.7.0 daily sending quota exceeded', stage: 'mail' }) });
  w.sandbox.toast = () => {}; w.sandbox.t = (k) => k;
  w.sandbox.settings.emailConfig = { provider: 'custom', smtpHost: 'smtp.example.invalid' };
  await w.sandbox.drainLanOwed(); await w.settle();
  assert.equal(L.isWaitingOnConfig(L.pending(w.book())[0].effects[0]), true, 'a quota refusal at MAIL FROM is held');
  const sends = w.counts.sends;
  await w.sandbox.drainLanOwed(); await w.settle();
  assert.equal(w.counts.sends, sends, 'not tried again on its own within six hours');
  fixed = true;
  w.sandbox.KhaytLanOwedDrain.retryConfigHeld();
  await w.sandbox.drainLanOwed(); await w.settle();
  assert.equal(w.counts.sends, sends + 1, 'Try now: tried at once');
  assert.deepEqual(w.owed(), [], 'sent');
  const src = fs.readFileSync(path.join(ROOT, 'renderer/settings.js'), 'utf8');
  const save = src.slice(src.indexOf("'#btnSaveEmailCfg'"), src.indexOf("'#btnSaveEmailCfg'") + 2500);
  assert.match(save, /retryConfigHeld\(\)[\s\S]*drainLanOwed\(\)/, 'saving the email settings drains what was held for them');
});

test('#2937 second read: Send again is refused by MAIN unless the owner or a manager is at this computer', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/lan-server.js'), 'utf8');
  const h = src.slice(src.indexOf("'hub:lan-owed-send-again'"), src.indexOf("'hub:lan-owed-send-again'") + 800);
  assert.match(h, /approver\(\)\.role/, "main's own reading of who is here");
  assert.match(h, /role !== 'owner' && role !== 'manager'\) return \{ ok: false, error: 'not_permitted' \}/);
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
