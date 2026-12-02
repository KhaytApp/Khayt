'use strict';
/**
 * Release review (Dec 2), desktop MED-1: a window save could wipe a phone move's owed effects.
 *
 * The window's save read the book OUTSIDE main's write chain and wrote INSIDE it. A phone's move
 * written by main in between (its settings.lanOwed entry) was then overwritten with the older
 * outbox: the message, webhooks and deduction were lost (the window, told they were owed, ran
 * none), or entries already done came back and were sent twice.
 *
 * Now the save's book is built inside the chain (lib/store-io.js atomicWriteStoreWith +
 * reconcileMainOwned), and the window has a backstop (renderer/lan-owed-drain.js
 * settleOwedFromEvent). Mirrors test/head-actuals-desktop.test.js's "written by someone else
 * meanwhile is kept".
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { createStoreIo } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');
const L = require('../lib/lan-owed');

const ROOT = path.join(__dirname, '..');
const OWED = [{ id: 'X:completed@1', orderId: 'X', transition: 'completed@1', effects: [{ id: 'e1', type: 'deduct_filament' }, { id: 'e2', type: 'customer_update' }] }];

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-owed-race-'));
  let held = null;
  const io = createStoreIo({ app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => false },
    getStore: () => held, onStoreUpdated: (s) => { held = s; } });
  const disk = () => JSON.parse(fs.readFileSync(io.dataFilePath(), 'utf8'));
  return { dir, io, disk, setHeld: (s) => { held = s; } };
}

test('a window save read BEFORE a phone move, written AFTER it, keeps the move\'s owed entry', async () => {
  const w = world();
  try {
    fs.writeFileSync(w.io.dataFilePath(), JSON.stringify({ settings: {}, printLog: [{ id: 'X', status: 'printing' }] }));
    // The window reads the book (no entry yet) and builds its save from it.
    const merged = w.io.mergeStoreSecretsFromDisk({ settings: { theme: 'dark' }, printLog: [{ id: 'X', status: 'printing' }] });
    assert.equal(merged.settings.lanOwed, undefined);
    // Main writes the phone's move with its entry (queued first), then the window's save lands.
    const move = w.io.updateStoreOnDisk((cur) => ({ ...cur, settings: { ...cur.settings, lanOwed: OWED } }));
    const save = w.io.atomicWriteStoreWith(() => { w.io.reconcileMainOwned(merged); return JSON.stringify(merged); });
    await Promise.all([move, save]);
    assert.deepEqual(w.disk().settings.lanOwed, OWED, 'the entry survives the window\'s save');
    assert.equal(w.disk().settings.theme, 'dark', 'and the window\'s own change is written');
  } finally { fs.rmSync(w.dir, { recursive: true, force: true }); }
});

test('the old path (the save built outside the chain) loses it: the race is real', async () => {
  const w = world();
  try {
    fs.writeFileSync(w.io.dataFilePath(), JSON.stringify({ settings: {}, printLog: [] }));
    const merged = w.io.mergeStoreSecretsFromDisk({ settings: {}, printLog: [] });
    const move = w.io.updateStoreOnDisk((cur) => ({ ...cur, settings: { ...cur.settings, lanOwed: OWED } }));
    const save = w.io.atomicWriteStore(JSON.stringify(merged));
    await Promise.all([move, save]);
    assert.equal(w.disk().settings.lanOwed, undefined, 'without the reconcile, the move\'s entry is gone');
  } finally { fs.rmSync(w.dir, { recursive: true, force: true }); }
});

test('a window save read before a DONE mark does not bring the entry back (no second message)', async () => {
  const w = world();
  try {
    fs.writeFileSync(w.io.dataFilePath(), JSON.stringify({ settings: { lanOwed: OWED }, printLog: [] }));
    const merged = w.io.mergeStoreSecretsFromDisk({ settings: {}, printLog: [] });
    assert.deepEqual(merged.settings.lanOwed, OWED, 'the window read it while it was still owed');
    const done = w.io.updateStoreOnDisk((cur) => ({ ...cur, settings: L.markDone(cur.settings, ['e1', 'e2']) }));
    const save = w.io.atomicWriteStoreWith(() => { w.io.reconcileMainOwned(merged); return JSON.stringify(merged); });
    await Promise.all([done, save]);
    assert.deepEqual(w.disk().settings.lanOwed, [], 'still done');
  } finally { fs.rmSync(w.dir, { recursive: true, force: true }); }
});

test('main: the window\'s save is built inside the chain, and main\'s copy published inside it', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const h = main.slice(main.indexOf("ipcMain.handle('hub:save-store'"), main.indexOf("ipcMain.handle('hub:save-store'") + 12000);
  assert.match(h, /await atomicWriteStoreWith\(\(\) => \{\s*reconcileMainOwned\(merged\);/);
  assert.match(h, /\}, \(\) => \{ lanServerStore = merged; \}\);/);
  assert.ok(!/await atomicWriteStore\(serialized\)/.test(h), 'not the outside-the-chain write');
});

// ── the window's backstop (renderer/lan-owed-drain.js settleOwedFromEvent) ──

function windowWorld(pending, { saveLands = true } = {}) {
  let settings = { lanOwed: pending };
  const ran = [];
  const outbox = { done: [], failed: [] };   // what the window told main's outbox (the retry ladder's input)
  const sandbox = {
    console, printLog: [{ id: 'X', status: 'completed' }],
    deductFilamentForOrder: () => {}, sendOwedCustomerUpdate: async () => {}, saveAll: () => {},
    flushSave: async () => saveLands,
    window: { hubAPI: {
      lanOwedList: async () => (settings === null ? null : { ok: true, pending: L.pending(settings) }),
      lanOwedDone: async (ids) => { outbox.done.push(...ids); settings = L.markDone(settings, ids); return { ok: true }; },
      lanOwedFailed: async (id, outcome) => { outbox.failed.push(id); return { ok: true }; },
    } },
  };
  sandbox.globalThis = sandbox;
  sandbox.KhaytLanOwed = L;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/lan-owed-drain.js'), 'utf8'), sandbox);
  return { sandbox, ran, outbox, run: async (o, effs) => { ran.push(effs.map((e) => e.type)); }, lose: () => { settings = { lanOwed: [] }; }, unreadable: () => { settings = null; } };
}

test('backstop: the entry is in main\'s outbox: drained, nothing run from the payload', async () => {
  const w = windowWorld(OWED);
  const r = await w.sandbox.settleOwedFromEvent(OWED[0].id, { id: 'X' }, [{ type: 'deduct_filament' }], w.run);
  assert.equal(r, 'drained');
  assert.deepEqual(w.ran, []);
});

test('backstop: a write lost the entry: the owed effects run once, from the move\'s own payload (as 4.12)', async () => {
  const w = windowWorld([]);
  const r = await w.sandbox.settleOwedFromEvent('X:completed@1', { id: 'X' }, [{ type: 'deduct_filament' }, { type: 'customer_update' }], w.run);
  assert.equal(r, 'ran-from-payload');
  assert.deepEqual(w.ran, [['deduct_filament', 'customer_update']]);
  const again = await w.sandbox.settleOwedFromEvent('X:completed@1', { id: 'X' }, [{ type: 'customer_update' }], w.run);
  assert.equal(again, 'drained', 'the same move again: not run twice');
  assert.equal(w.ran.length, 1);
});

test('backstop: an entry this window already drained is never run again from a payload', async () => {
  const w = windowWorld(OWED);
  await w.sandbox.drainLanOwed();          // drained and marked done here
  const r = await w.sandbox.settleOwedFromEvent(OWED[0].id, { id: 'X' }, [{ type: 'customer_update' }], w.run);
  assert.equal(r, 'drained');
  assert.deepEqual(w.ran, [], 'no second message');
});

test('backstop: the outbox cannot be read: nothing run from the payload (the drain decides later)', async () => {
  const w = windowWorld(OWED);
  w.unreadable();
  const r = await w.sandbox.settleOwedFromEvent(OWED[0].id, { id: 'X' }, [{ type: 'customer_update' }], w.run);
  assert.equal(r, 'skipped');
  assert.deepEqual(w.ran, []);
});

// ── with the retry ladder (#2895): the backstop and "nothing done unless the save landed" agree ──

test('a backstop run is never handed to the retry ladder, and marks nothing done in main\'s outbox', async () => {
  const w = windowWorld([]);
  const r = await w.sandbox.settleOwedFromEvent('X:completed@1', { id: 'X' }, [{ type: 'customer_update' }], w.run);
  assert.equal(r, 'ran-from-payload');
  assert.deepEqual(w.outbox, { done: [], failed: [] }, 'not in the outbox: nothing for the ladder to retry, nothing marked');
});

test('an entry the drain left owed because the save did not land is retried by the drain, never run from a payload', async () => {
  const w = windowWorld(OWED, { saveLands: false });
  await w.sandbox.drainLanOwed();
  // The message went: marked done whatever the save did. The deduction waits for its save.
  assert.deepEqual(w.outbox.done, ['e2'], 'the save did not land: only the SENT message is marked done');
  const r = await w.sandbox.settleOwedFromEvent(OWED[0].id, { id: 'X' }, [{ type: 'customer_update' }], w.run);
  assert.equal(r, 'drained', 'still owed in the outbox: the drain owns it');
  assert.deepEqual(w.ran, [], 'not run a second time from the payload');
});
