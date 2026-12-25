'use strict';
/** "Reset all data" is this computer's own: its empty book is a new one, never a list of deletions for the other devices. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const S = require('../lib/sync.js');
const R = require('../lib/main/invoice-numbers.js');
const src = fs.readFileSync(path.join(__dirname, '../renderer/settings.js'), 'utf8');
const cut = (name) => { const i = src.indexOf(`async function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
const appState = fs.readFileSync(path.join(__dirname, '../renderer/app-state.js'), 'utf8');
const EMPTY = appState.slice(appState.indexOf('function emptyBook() {'), appState.indexOf('\n}\n', appState.indexOf('function emptyBook() {')) + 3);
const jobs = () => Array.from({ length: 5 }, (_, i) => ({ id: 'J' + i, project: 'P' + i, status: 'completed', price: 100, rev: 1, updatedAt: '2026-12-01T10:00:00.000Z' }));

test('a reset, then signing in to the same shop: every job comes back, and nothing is sent as deleted', async () => {
  const did = [];
  const w = vm.createContext({ console, KhaytSync: S, KhaytCloudSync: { stop: (why) => did.push('stop:' + why) }, hubAPI: { cloudLock: async () => did.push('lock') },
    printLog: jobs(), tombstones: [{ collection: 'clients', id: 'c1', rev: 2, deletedAt: '2026-12-01T10:00:00.000Z' }], settings: { cloud: { shopId: 'S' } },
    defaultSettings: () => ({}), defaultWaTemplates: () => [], giveReplacedBookAnId: async () => {}, saveAll: () => did.push('save:' + w.printLog.length) });
  w.window = w;
  const book = () => ({ printLog: w.printLog, tombstones: w.tombstones });
  w.collectStoreCollections = book;
  w.syncScopeToShop = () => { if (!S.setScope((w.settings.cloud || {}).shopId || null).seeded) S.seedIndex(book()); };
  w.syncScopeToShop(); S.seedIndex(book());
  vm.runInContext(EMPTY + cut('clearAppDataForReset'), w);
  await w.clearAppDataForReset();
  assert.deepEqual(did, ['stop:signed-out', 'lock', 'save:0'], 'stopped and signed out before the first save');
  let b = book(); S.stampChanges(b);
  assert.equal(b.tombstones.length, 0);
  w.settings.cloud = { shopId: 'S' }; w.syncScopeToShop();
  b = book(); S.stampChanges(b);
  S.applyDeltas(b, { deltas: jobs().map((record) => ({ collection: 'printLog', record })), tombstones: [] }, {});
  assert.deepEqual([b.printLog.length, b.tombstones.length], [5, 0]);
});

/** The real sync controller, its cloud a stand-in: `wait` holds the answer of the push or pull back until go(). */
test('a reset in the middle of a send, or of a pull: nothing more goes out, and the emptied book stays empty', async () => {
  require('../lib/cloud-inbox.js');
  const sync = require('../renderer/cloud-sync.js');
  const tick = () => new Promise((d) => setTimeout(d, 15));
  for (const phase of ['push', 'pull']) {
    let book = { printLog: jobs(), tombstones: [] }, go = null;
    const sent = [], wait = () => new Promise((d) => { go = d; });
    sync.configure({
      debounceMs: 1, appendOnly: [], buildSnapshot: () => JSON.parse(JSON.stringify(book)), applySnapshot: (s) => { book = s; }, save() {},
      push: async (snap) => { sent.push(snap.printLog.length); if (phase === 'push') { await wait(); return { ok: true, rev: 2 }; } return { conflict: true }; },
      pull: async () => { await wait(); return { ok: true, store: { printLog: jobs(), tombstones: [] }, rev: 2 }; },
    });
    const round = sync.syncNow();
    await tick();
    // What the reset does (clearAppDataForReset): stop, then empty, then a save that asks for a sync.
    sync.stop('signed-out');
    book = { printLog: [], tombstones: [] };
    sync.scheduleSync();
    go(); await round; await tick(); sync.scheduleSync(); await sync.flush(); await tick();
    assert.deepEqual(sent, [5], phase + ': only the send that was already on its way, with the whole book');
    assert.deepEqual([book.printLog.length, sync.isOn()], [0, false], phase);
  }
  assert.equal(sync.status(), 'off', 'and nothing says "offline" or "synced" for a computer that is signed out');
});

test('a reset without a network: it needs nothing from the cloud, and nothing is tried again later', async () => {
  const sync = require('../renderer/cloud-sync.js');
  const tick = (ms = 15) => new Promise((d) => setTimeout(d, ms));
  let tries = 0, book = { printLog: jobs(), tombstones: [] };
  const down = async () => { tries++; throw new Error('getaddrinfo ENOTFOUND'); };
  sync.configure({ debounceMs: 1, appendOnly: [], buildSnapshot: () => JSON.parse(JSON.stringify(book)), applySnapshot: (x) => { book = x; }, save() {}, push: down, pull: down });
  await sync.syncNow(); await tick();
  assert.ok(tries > 0, 'it was trying');
  const w = vm.createContext({ KhaytSync: S, KhaytCloudSync: sync, printLog: jobs(), tombstones: [], settings: { cloud: { shopId: 'S' } }, collectStoreCollections: () => ({ printLog: w.printLog, tombstones: w.tombstones }),
    defaultSettings: () => ({}), defaultWaTemplates: () => [], syncScopeToShop() {}, giveReplacedBookAnId: async () => {}, saveAll: () => { book = { printLog: w.printLog, tombstones: w.tombstones }; sync.scheduleSync(); },
    // The whole of the bridge a reset may use: signing out is this computer's own (main.js hub:cloud-lock asks no server).
    hubAPI: { cloudLock: async () => ({ ok: true }) } });
  w.window = w;
  vm.runInContext(EMPTY + cut('clearAppDataForReset'), w);
  await w.clearAppDataForReset();
  const at = tries;
  await sync.flush(); await tick(60);
  assert.equal(tries, at, 'nothing goes out afterwards, not even a retry');
  assert.deepEqual([book.printLog.length, book.tombstones.length, sync.status()], [0, 0, 'off']);
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const lock = main.slice(main.indexOf("ipcMain.handle('hub:cloud-lock'"), main.indexOf('\n', main.indexOf("ipcMain.handle('hub:cloud-lock'")));
  assert.ok(lock.length > 100);
  assert.doesNotMatch(lock, /fetch|await|transport/);
});

test('the reset asks what it leaves alone, and counts what is lost', async () => {
  const say = (k, v) => k + (v && v.n ? ':' + v.n : '');
  const ask = async (cloud, n) => {
    const w = vm.createContext({ settings: { cloud }, t: say, fmtCount: String, flushSave: async () => {}, unsentChanges: () => n });
    vm.runInContext(cut('resetQuestion'), w);
    return (await w.resetQuestion()).split('\n\n');
  };
  assert.deepEqual(await ask(undefined, 9), ['set.reset_q', 'set.reset_stays'], 'never linked: no word about the cloud');
  assert.deepEqual(await ask({ enabled: true, shopId: 'S' }, 0), ['set.reset_q', 'set.reset_stays', 'set.reset_cloud_stays']);
  assert.deepEqual(await ask({ enabled: false, shopId: 'S' }, 3), ['set.reset_q', 'set.reset_stays', 'set.reset_cloud_stays', 'set.reset_unsent:3'], 'signed out: its unsent changes are lost too');
});

test('the count behind it: a change, a deletion since the last send, and nothing else', () => {
  const one = (n) => { const i = src.indexOf(`function ${n}() {`); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
  const body = one('unsentKeys') + one('unsentChanges');
  const known = new Map([['a', 2], ['b', 2]]);
  const snap = { settings: {}, printLog: [{ id: 'a', rev: 2 }, { id: 'b', rev: 3 }, { id: 'c', rev: 1 }], tombstones: [{ id: 'x', deletedAt: '2026-12-25T09:00:00.000Z' }, { id: 'y', deletedAt: '2026-12-25T11:00:00.000Z' }] };
  const w = vm.createContext({ KhaytSync: { syncedRevOf: (_c, id) => (known.has(id) ? known.get(id) : null) }, buildStoreSnapshot: () => snap, syncedAtKey: () => 'k', localStorage: { getItem: () => '2026-12-25T10:00:00.000Z' } });
  w.window = w;
  vm.runInContext(body, w);
  assert.equal(w.unsentChanges(), 3, 'b changed, c never sent, y deleted since');
});

test('a step of the reset fails: the rest is done, the empty book is saved, and it says so', async () => {
  for (const [broken, over] of [
    ['stop', { KhaytCloudSync: { stop() { throw new Error('x'); } } }],
    ['sign out', { hubAPI: { cloudLock: async () => { throw new Error('x'); } } }],
    ['linked folders', { hubAPI: { cloudLock: async () => {}, linkedForgetAll: async () => { throw new Error('x'); } } }],
    ['pages', { forgetNamesOnTakedowns() { throw new Error('x'); } }],
    ['book id', { giveReplacedBookAnId: async () => { throw new Error('disk'); } }],
    ['', {}],
  ]) {
    const did = [];
    const w = vm.createContext({ console: { error() {} }, KhaytCloudSync: { stop() {} }, hubAPI: { cloudLock: async () => {} }, KhaytSync: S, collectStoreCollections: () => ({}), syncScopeToShop() {}, printLog: jobs(), clients: [{ id: 'c' }],
      defaultSettings: () => ({}), defaultWaTemplates: () => [], giveReplacedBookAnId: async () => {}, saveAll: () => did.push([w.printLog.length, w.clients.length, w.settings.firstRun]), ...over });
    w.window = w;
    vm.runInContext(EMPTY + cut('clearAppDataForReset'), w);
    assert.equal(await w.clearAppDataForReset(), broken === '', broken || 'nothing failed');
    assert.deepEqual(did, [[0, 0, true]], broken + ': saved once, empty');
  }
  assert.match(cut('resetAllData'), /const whole = await clearAppDataForReset\(\);[\s\S]*toast\(t\(whole \? 'set\.reset_done' : 'set\.reset_partly'\)/);
});

test('every list the book is saved with is emptied', () => {
  // The names as buildStoreSnapshot writes them, against what emptyBook sets.
  const names = [...new Set([...appState.matchAll(/^let (\w+)\s*= (?:loadJSON\(K\.\w+, \[|\[\];)/gm)].map((m) => m[1]))];
  assert.ok(names.length >= 30, String(names.length));
  for (const n of names) assert.match(EMPTY, new RegExp('^  ' + n + ' = ', 'm'), n + ' stays in a book that is said to be empty');
  for (const n of ['otherLists', 'settings', 'waTemplates']) assert.match(EMPTY, new RegExp('^  ' + n + ' = ', 'm'), n);
  assert.match(appState, /function replaceStoreFromSnapshot\(store\) \{[\s\S]*?\n  emptyBook\(\);\n  applyStoreFromSnapshot\(store\);/, 'one list for a restore and a reset');
});

test('a reset between a pull\'s answer and its apply, then another shop: neither the old book nor a leftover list gets there', async () => {
  const sync = require('../renderer/cloud-sync.js');
  const tick = () => new Promise((d) => setTimeout(d, 15));
  const w = vm.createContext({ console, KhaytSync: S, KhaytCloudSync: sync, hubAPI: { cloudLock: async () => {} }, printLog: jobs(), clients: [{ id: 'C', rev: 1, name: 'Old customer' }], stockMoves: [{ id: 'M', rev: 1 }], loyaltyLedger: [{ id: 'L', rev: 1 }], subscriptions: [{ id: 'U', rev: 1 }], auditLog: [{ id: 'A', rev: 1 }],
    settings: { cloud: { shopId: 'S' } }, defaultSettings: () => ({}), defaultWaTemplates: () => [], syncScopeToShop() {}, giveReplacedBookAnId: async () => {}, saveAll() {} });
  w.window = w;
  const KEYS = ['printLog', 'clients', 'stockMoves', 'loyaltyLedger', 'subscriptions', 'auditLog', 'tombstones'];
  w.tombstones = [];
  const snap = () => JSON.parse(JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, w[k] || []]))));
  w.collectStoreCollections = snap;
  const take = (s) => { for (const k of KEYS) if (s[k]) w[k] = s[k]; };
  let go = null;
  const sent = [];
  sync.configure({ debounceMs: 1, appendOnly: [], pullFirst: true, buildSnapshot: snap, applySnapshot: take, save() {}, push: async () => ({ ok: true, rev: 2 }),
    pull: () => new Promise((d) => { go = () => d({ ok: true, store: { printLog: jobs(), tombstones: [] }, rev: 2 }); }) });
  const round = sync.syncNow(); await tick();
  vm.runInContext(EMPTY + cut('clearAppDataForReset'), w);
  await w.clearAppDataForReset();
  // Signed in to another shop within the same network round.
  sync.configure({ debounceMs: 1, appendOnly: [], pullFirst: true, buildSnapshot: snap, applySnapshot: take, save() {}, push: async (x) => { sent.push(JSON.parse(JSON.stringify(x))); return { ok: true, rev: 1 }; }, pull: async () => ({ ok: true, store: null, rev: 0 }) });
  const next = sync.syncNow(); go(); await round; await next; await tick(); sync.scheduleSync(); await sync.flush(); await tick();
  assert.ok(sent.length > 0, 'the new shop was asked');
  for (const x of sent) for (const k of KEYS) assert.equal(x[k].length, 0, k);
  sync.stop('signed-out');
});

test('beside the book: the pages still to come down keep no name, the waits go, and main forgets every linked folder', () => {
  const clients = fs.readFileSync(path.join(__dirname, '../renderer/clients.js'), 'utf8');
  const kept = { 'khayt.portalTakedown.v1': JSON.stringify({ 'u|S': [{ token: 't1', id: 'J1', name: 'Vase for Sara', clientId: 'C', seen: ['k'] }] }) };
  const w = vm.createContext({ localStorage: { getItem: (k) => kept[k] || null, setItem: (k, v) => { kept[k] = v; } } });
  const i = clients.indexOf("const TAKEDOWN_KEY = "), j = clients.indexOf('const forgetTakedown = ', i), k = clients.indexOf('function forgetNamesOnTakedowns() {');
  vm.runInContext('const _takenNow = new Set(["t1"]);' + clients.slice(i, j) + clients.slice(k, clients.indexOf('\n}\n', k) + 3) + 'forgetNamesOnTakedowns();', w);
  assert.deepEqual(JSON.parse(kept['khayt.portalTakedown.v1']), { 'u|S': [{ token: 't1' }] });

  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-reset-'));
  try {
    const folder = path.join(dir, 'models'); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'a.stl'), 'solid');
    const LF = require('../lib/main/linked-folders.js').createLinkedFolders({ fs, path, crypto: require('node:crypto'), userDataDir: () => dir, getStore: () => ({ settings: {} }), libraryRoots: () => [], home: dir });
    fs.writeFileSync(path.join(dir, 'linked-confirmed.json'), JSON.stringify({ version: 1, folders: [folder] }));
    const files = () => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    assert.ok(files().includes('models'));
    LF.forgetAll();
    assert.ok(!files().includes('models'));
    assert.ok(fs.existsSync(path.join(folder, 'a.stl')), 'the files are never touched');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pastBook: after every job is gone, no used invoice, quote or credit note number is given again', () => {
  const now = new Date(2026, 11, 25, 12);
  const log = [
    { id: 'INV-2026-0050-ab12', jobNumber: 'INV-2026-0050', invoiceNumber: 'INV-2026-0050', creditNotes: [{ id: 'n', number: 'CN-2026-0007' }], creditNotesUndone: [{ number: 'CN-2026-0009' }] },
    { id: 'QUO-2026-0031-cd34', jobNumber: 'QUO-2026-0031', status: 'quote' },
  ];
  const next = (settings, disk, orders) => {
    const past = R.numbersOp({ settings, printLog: disk }, { op: 'pastBook', orders }, now);
    const empty = { ...past.book, printLog: [] };
    return ['invoice', 'quote', 'creditNote'].map((op) => { const x = R.numbersOp(empty, { op }, now).result; return x.number || x.seq || x.error; });
  };
  const low = { invNumNext: 3, invNumYear: 2026, quoteNumNext: 2, quoteNumYear: 2026, cnNumNext: 1, cnNumYear: 2026 };
  assert.deepEqual(next(low, log, []), ['INV-2026-0051', '0032', 'CN-2026-0010']);
  assert.deepEqual(next(low, [], log), ['INV-2026-0051', '0032', 'CN-2026-0010'], 'the window\'s jobs, not yet saved');
  assert.deepEqual(next({ invNumNext: 90, invNumYear: 2026, quoteNumNext: 80, quoteNumYear: 2026, cnNumNext: 70, cnNumYear: 2026 }, log, log), ['INV-2026-0090', '0080', 'CN-2026-0070'], 'a counter further on stays, and no number is skipped');
  assert.deepEqual(next({}, [], []), ['INV-2026-0001', '0001', 'CN-2026-0001']);
  assert.deepEqual(next({ ...low }, [{ id: 'x', creditNotes: [{ number: 'CN-2026-' + Number.MAX_SAFE_INTEGER }] }], [])[2], 'counter', 'a series that had run out stays so');
});
