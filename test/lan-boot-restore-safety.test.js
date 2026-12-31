'use strict';
/**
 * Desktop audit (Dec 6), the second sync-safety PR:
 *  3. a LAN write's event sent before the window listens is HELD, then handed over in order;
 *  4. a restore keeps a copy of the book it replaces first, in the same write slot, and a copy that
 *     cannot be written stops it; the window is told the counts before it confirms;
 *  6. the restore reads the book INSIDE the write chain (a write queued first lands first);
 *  7. the camera, never the microphone, and nothing for a page that is not the app's own;
 *  9. a missing order and a wrong link answer the same.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/* ── 3. held until heard ─────────────────────────────────────────────── */

test('a LAN order event sent before the window listens is held, then handed over in order', () => {
  const handlers = {};
  let api = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (name, obj) => { if (name === 'hubAPI') api = obj; } },
    ipcRenderer: { on: (ch, fn) => { handlers[ch] = fn; }, invoke: () => Promise.resolve(), send: () => {}, removeListener: () => {}, sendSync: () => null },
    webUtils: { getPathForFile: () => '' },
  };
  const ctx = { require: (m) => (m === 'electron' ? electron : require(m)), process: { platform: 'darwin', versions: {}, env: {}, argv: [] }, console, setTimeout, clearTimeout, URL, Buffer };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('preload.js'), ctx);
  assert.ok(api && typeof api.onLanOrderCreated === 'function');
  // The server answered 201 and told the window before boot registered its callback.
  handlers['lan-order-created']({}, { id: 'J1' });
  handlers['lan-order-created']({}, { id: 'J2' });
  const got = [];
  api.onLanOrderCreated((d) => got.push(d.id));
  assert.deepEqual(got, ['J1', 'J2'], 'held, then handed over in order');
  handlers['lan-order-created']({}, { id: 'J3' });
  assert.deepEqual(got, ['J1', 'J2', 'J3'], 'and live after');
  // Past the 200 held, the overflow is SAID: the window reads the book from disk before it saves.
  assert.equal(api.lanEventsOverflowed(), false);
  for (let i = 0; i < 201; i++) handlers['lan-spool-added']({}, { id: 'S' + i });
  assert.equal(api.lanEventsOverflowed(), true);
  const boot = read('renderer/app-boot.js');
  assert.match(boot, /if \(window\.hubAPI\?\.lanEventsOverflowed\?\.\(\)\) \{\s*try \{\s*const fresh = await window\.hubAPI\.loadStore\(\);/);
});

test('EVERY lan-* channel main sends is held: one list, and a new channel not in it fails here', () => {
  // Every lan-* channel sent to the window, wherever it is sent from (main, lib/, a REST emit).
  const sources = ['main.js', ...fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js')).map((f) => 'lib/' + f),
    ...fs.readdirSync(path.join(ROOT, 'lib/main')).filter((f) => f.endsWith('.js')).map((f) => 'lib/main/' + f)];
  const sent = new Set();
  for (const f of sources) {
    const src = read(f);
    for (const m of src.matchAll(/(?:\.send\(\s*|channel:\s*)['"](lan-[a-z-]+)['"]/g)) sent.add(m[1]);
  }
  assert.ok(sent.size >= 15, `found ${sent.size}`);
  const pre = read('preload.js');
  const list = pre.slice(pre.indexOf('const LAN_EVENTS = {'), pre.indexOf('};', pre.indexOf('const LAN_EVENTS = {')));
  for (const ch of sent) assert.ok(list.includes(`'${ch}'`), `${ch} is sent to the window but not in preload's LAN_EVENTS`);
  // And none is subscribed any other way (a hand-written listener drops what comes before it).
  assert.doesNotMatch(pre, /ipcRenderer\.on\('lan-/);
  // The one nothing listened to: a phone's maintenance or supplier change is read back from disk.
  assert.match(read('renderer/app-boot.js'), /window\.hubAPI\?\.onLanBookUpdated\?\.\(async \(payload\) => \{/);
});

/* ── 4 + 6. restore ──────────────────────────────────────────────────── */

const { createStoreIo } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');
function makeIo(dir) {
  return createStoreIo({
    app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('test:' + p), decryptString: (b) => String(b).slice(5) },
  });
}
const book = (jobs) => ({ settings: { currency: 'SAR' }, printLog: jobs.map((id) => ({ id })), clients: [] });

test('a restore hands the book it replaces to beforeReplace first, inside its write slot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-prerestore-'));
  try {
    const io = makeIo(dir);
    await io.writeStoreToDisk(book(['NOW-1', 'NOW-2']));
    let kept = null;
    const r = await io.restoreSnapshotToDisk(book(['OLD-1']), { beforeReplace: (b) => { kept = b; } });
    assert.equal(r.ok, true);
    assert.deepEqual(kept.printLog.map((o) => o.id), ['NOW-1', 'NOW-2'], 'the copy is of the book it replaced');
    assert.deepEqual(io.readStoreDecryptedFromDisk().printLog.map((o) => o.id), ['OLD-1']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a copy that cannot be kept stops the restore: the book is not replaced', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-prerestore-'));
  try {
    const io = makeIo(dir);
    await io.writeStoreToDisk(book(['NOW-1']));
    await assert.rejects(io.restoreSnapshotToDisk(book(['OLD-1']), { beforeReplace: () => { throw new Error('disk full'); } }));
    assert.deepEqual(io.readStoreDecryptedFromDisk().printLog.map((o) => o.id), ['NOW-1'], 'nothing replaced');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the restore reads the book inside the write chain: a write queued before it lands first, and is what it sees', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-prerestore-'));
  try {
    const io = makeIo(dir);
    await io.writeStoreToDisk(book(['A']));
    const queued = io.writeStoreToDisk(book(['A', 'PHONE-MOVE']));   // a LAN write, queued first
    let seen = null;
    const restored = io.restoreSnapshotToDisk(book(['OLD']), { beforeReplace: (b) => { seen = b.printLog.map((o) => o.id); } });
    await Promise.all([queued, restored]);
    assert.deepEqual(seen, ['A', 'PHONE-MOVE'], 'the copy holds the write that came first');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the window is told what is replaced by what, and main keeps the pre-restore copy', () => {
  const S = require('../lib/book-summary.js');
  assert.deepEqual(S.summarize({ printLog: [1, 2], clients: [1], products: [], expenses: [1, 2, 3] }), { jobs: 2, customers: 1, products: 0, expenses: 3 });
  assert.deepEqual(S.summarize(null), { jobs: 0, customers: 0, products: 0, expenses: 0 });
  const main = read('main.js');
  assert.match(main, /restoreSnapshotToDisk\(parsed, \{ beforeReplace: \(book\) => \{ keptAs = writePreRestoreCopy\(book\); \} \}\)/);
  assert.match(main, /safeNames\.backupFileFor\('before-restore'/);
  assert.match(main, /ipcMain\.handle\('hub:restore-snapshot', async \(event, snapshot, people\) => \{/);
  assert.match(main, /why\.code = 'no_copy';/);
  const st = read('renderer/settings.js');
  assert.match(st, /if \(!r \|\| !r\.ok\) \{ toast\(t\(r && r\.code === 'no_copy' \? 'set\.restore_no_copy' : errorKey\)/, 'nothing replaced without its copy, and said');
  assert.match(st, /askReplace\(replaceQuestion\(theirs, t\('set\.restore_confirm'\), at\), theirs && theirs\.asksOwner\)/);
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = read(`renderer/locales/${lang}.js`);
    const counts = (L.match(/"set\.replace_lists": "([^"]*)"/) || [])[1] || '';
    for (const ph of ['{mine}', '{theirs}']) assert.ok(counts.includes(ph), `${lang} ${ph}`);
    assert.match(L, /"set\.restore_kept": "[^"]*\{name\}[^"]*"/, lang);
    assert.match(L, /"set\.restore_no_copy": "/, lang);
  }
});

/* ── 7. media ────────────────────────────────────────────────────────── */

test('the camera, never the microphone; the clipboard; nothing for a page that is not the app\'s', () => {
  const P = require('../lib/main/media-permission.js');
  const own = { requestingUrl: 'file:///Applications/Khayt.app/renderer/index.html' };
  assert.equal(P.allowRequest('media', { ...own, mediaTypes: ['video'] }), true, 'camera');
  assert.equal(P.allowRequest('media', { ...own, mediaTypes: ['audio'] }), false, 'microphone');
  assert.equal(P.allowRequest('media', { ...own, mediaTypes: ['video', 'audio'] }), false, 'camera with the microphone');
  assert.equal(P.allowRequest('media', { ...own, mediaTypes: [] }), false, 'an empty list is not a yes');
  assert.equal(P.allowRequest('camera', own), true);
  assert.equal(P.allowRequest('clipboard-sanitized-write', own), true);
  assert.equal(P.allowRequest('geolocation', own), false);
  assert.equal(P.allowRequest('media', { requestingUrl: 'https://example.test/', mediaTypes: ['video'] }), false, 'not our page');
  assert.equal(P.allowCheck('media', 'file://', { mediaType: 'video' }), true);
  assert.equal(P.allowCheck('media', 'file://', { mediaType: 'audio' }), false);
  // Serial answers first (item 103, lib/main/serial-permission.js, null for anything else); every other
  // permission is still the camera rule's.
  assert.match(read('main.js'), /setPermissionCheckHandler\(\(webContents, permission, origin, details\) => \{\s*const serialOk = SerialGate\.check\(webContents, permission, origin, details\);\s*if \(serialOk !== null\) return serialOk;\s*return MediaPermission\.allowCheck\(permission, origin, details\);\s*\}\)/);
});

/* ── 9. one answer for a missing order and a wrong link ──────────────── */

test('the LAN pages answer a missing order exactly as a wrong link', async () => {
  const { registerLanServer } = require('../lib/lan-server.js');
  const { createLanIdentity } = require('../lib/lan-identity.js');
  const Devices = require('../lib/lan-devices.js');
  const PORT = 3958;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-oracle-'));
  const handlers = new Map();
  const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
  const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
  let store = {
    printLog: [
      { id: 'J1', project: 'Vase', status: 'printing', trackingToken: 'tok-real-tracking-0001', date: '2026-12-01' },
      { id: 'Q1', project: 'Lamp', status: 'quote', quoteApprovalToken: 'tok-real-quote-0001', price: 100, date: '2026-12-01' },
    ],
    inventory: [], machines: [], clients: [], settings: { lanApi: { intakeToken: 'tok' } },
  };
  registerLanServer({
    fs, ipcMain: { handle: (n, f) => handlers.set(n, f) }, BrowserWindow: class { static getAllWindows() { return []; } },
    safeJsonParse: (s, f) => { try { return JSON.parse(s); } catch { return f; } },
    syncLanServerStoreFromDisk: () => {}, resolveStoreSecret: (v) => v, isStoreSecretMasked: () => false, migrateLanApiSecrets: () => {},
    ensureLanIntakeToken: () => ({ token: 'tok', generated: false }), ensureLanIntakePin: () => ({ pin: '1234', generated: false }),
    ensureLanCalendarToken: () => ({ token: 'cal', generated: false }),
    writeStoreToDisk: async () => {}, persistLanStoreUpdate: async (s) => { store = s; }, updateStoreOnDisk: async (fn) => { store = fn(store); return store; },
    getLanServerStore: () => store, setLanServerStore: (s) => { store = s; }, getMainWindow: () => null,
    statusPagesDir: path.join(ROOT, 'status-pages'), appRoot: ROOT, getPrinterStatusCache: () => ({}),
    lanIdentity: createLanIdentity({ fs, keyPath: path.join(tmp, 'id.key'), seal, unseal }),
    lanDevices: Devices.createLanDevices({ fs, keyPath: path.join(tmp, 'devices.key'), seal, unseal }),
  });
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: '43218765', bindLan: 'loopback' });
  assert.ok(r && r.ok, JSON.stringify(r));
  try {
    const get = async (p) => { const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { redirect: 'manual' }); return [res.status, await res.text()]; };
    const missing = await get('/order/NOPE?token=x');
    assert.deepEqual(await get('/order/J1?token=wrong'), missing, 'a tracking page: missing = wrong link');
    assert.deepEqual(await get('/order/Q1?token=wrong'), missing, 'a quote with a wrong link: no redirect that says "quote"');
    assert.equal(missing[0], 403);
    const qMissing = await get('/order/NOPE/quote?token=x');
    assert.deepEqual(await get('/order/Q1/quote?token=wrong'), qMissing, 'the quote page: missing = wrong link');
    const ok = await fetch(`http://127.0.0.1:${PORT}/order/Q1?token=tok-real-quote-0001`, { redirect: 'manual' });
    assert.equal(ok.status, 302, 'its own link goes on to the quote');
    assert.match(ok.headers.get('location'), /^\/order\/Q1\/quote\?token=tok-real-quote-0001$/);
    const post = (id) => fetch(`http://127.0.0.1:${PORT}/order/${id}/approve?token=wrong`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"approve"}' }).then(async (x) => [x.status, await x.text()]);
    assert.deepEqual(await post('Q1'), await post('NOPE'), 'approve: missing = wrong link');
    // The legacy form (POST /order/:id {action:"approve"}) too (#3078 review).
    const legacy = (id) => fetch(`http://127.0.0.1:${PORT}/order/${id}?token=wrong`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"approve"}' }).then(async (x) => [x.status, await x.text()]);
    const lMissing = await legacy('NOPE');
    assert.equal(lMissing[0], 403);
    assert.deepEqual(await legacy('Q1'), lMissing, 'legacy approve: missing = wrong link');
  } finally {
    await handlers.get('hub:stop-lan-server')?.(null, {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* ── #3078 review: every restore and import goes through main, and the window reads the disk ── */

test('every restore and import: through main\'s chain, with counts, and no window save after', () => {
  const st = read('renderer/settings.js');
  // The window never replaces the book and saves it itself any more.
  const fns = ['openRestoreBackupModal', 'openOffsiteRestoreModal', 'openRestorePointsModal', 'applyCloudSnapshotRestore', 'openCloudSnapshotsModal', 'importData'];
  for (const fn of fns) {
    const at = st.indexOf(`function ${fn}(`);
    assert.ok(at > 0, fn);
    const body = st.slice(at, st.indexOf('\n}\n', at));
    assert.doesNotMatch(body, /saveAll\(\)/, `${fn} saves the window's copy`);
    assert.doesNotMatch(body, /replaceStoreFromSnapshot\(/, `${fn} replaces the book in the window`);
  }
  // The cloud restore (in the cloud panel) too.
  const cloud = st.slice(st.indexOf("#btnCloudRestore')?.addEventListener"), st.indexOf("#btnCloudRestore')?.addEventListener") + 2500);
  assert.match(cloud, /restoreThroughMain\(withThisDevicesCloud\(r\.store, \{ lastServerRev: r\.rev \}\), \{ people \}\)/);
  assert.match(cloud, /askReplace\(\[replaceCountsLine\(KhaytBookSummary\.summarize\(r\.store\)\)/);
  assert.doesNotMatch(cloud.slice(0, cloud.indexOf('catch (e)')), /saveAll\(\)/);
  // Counts before every confirm.
  assert.match(st, /restorePointSummary\(b\.dataset\.f, at\.unsent\)[\s\S]{0,200}replaceQuestion\(theirs, /);
  assert.match(st, /offsiteSummary\(chosen\.value, at\.unsent\)[\s\S]{0,200}replaceQuestion\(theirs, /);
  assert.match(st, /const counts = bookCounts\(withThisDevicesCloud\(g\.store, \{\}\), at\.unsent\);\s*const people = await askReplace\(q \+ '\\n\\n' \+ replaceQuestion\(counts, '', at\)/);
  assert.match(st, /const theirs = bookCounts\(data, at\.unsent\);\s*const people = await askReplace\(replaceQuestion\(theirs, t\('set\.import_confirm'\), at\), theirs && theirs\.asksOwner\)/);
  // After main wrote it, the window READS THE DISK, never saves its copy.
  const show = st.slice(st.indexOf('async function showRestoredBook('), st.indexOf('\n}\n', st.indexOf('async function showRestoredBook(')));
  assert.match(show, /const fresh = await window\.hubAPI\.loadStore\(\);/);
  assert.doesNotMatch(show, /saveAll/);
  // A bad import file is said, not an unhandled rejection.
  const imp = st.slice(st.indexOf('async function importData('), st.indexOf('\n}\n', st.indexOf('async function importData(')));
  assert.match(imp, /try \{\s*data = safeJsonParse\(await file\.text\(\)\);\s*\} catch \(e\) \{/);
  const pre = read('preload.js');
  assert.match(pre, /restoreSnapshot:\s*\(snapshot, people\) => ipcRenderer\.invoke\('hub:restore-snapshot', snapshot, people\)/);
  assert.match(pre, /offsiteSummary:\s*\(name, unsent\) => ipcRenderer\.invoke\('hub:offsite-summary', name, unsent\)/);
  assert.doesNotMatch(pre, /pre-restore-copy/);
});

test('hub:restore-snapshot restores through restoreSnapshotForWindow and says a missing copy', async () => {
  // The handler, lifted out of main.js and run against a stub restoreSnapshotForWindow.
  const main = read('main.js');
  const at = main.indexOf("ipcMain.handle('hub:restore-snapshot'");
  const src = main.slice(at, main.indexOf('\n});\n', at) + 4);
  const got = {};
  const handlers = {};
  const run = (impl) => new Function('ipcMain', 'restoreSnapshotForWindow', src)({ handle: (n, f) => { handlers[n] = f; } }, impl);
  run(async (snap, _ev, label, more) => { got.label = label; got.snap = snap; got.people = more.people; return '{"ok":1}'; });
  assert.deepEqual(await handlers['hub:restore-snapshot']({}, { settings: {} }), { ok: true, json: '{"ok":1}' });
  assert.equal(got.label, 'hub:restore-snapshot');
  assert.equal(got.people, undefined, 'no answer: the people stay');
  await handlers['hub:restore-snapshot']({}, { settings: {} }, 'copy');
  assert.equal(got.people, 'copy');
  run(async (_s, _e, _l, { why }) => { why.code = 'no_copy'; return null; });
  assert.deepEqual(await handlers['hub:restore-snapshot']({}, { settings: {} }), { ok: false, code: 'no_copy' });
  assert.deepEqual(await handlers['hub:restore-snapshot']({}, null), { ok: false, code: 'refused' });
  assert.deepEqual(await handlers['hub:restore-snapshot']({}, [1]), { ok: false, code: 'refused' });
});

test('notifications stay on for the app\'s own pages (the check handler answered yes before it existed)', () => {
  const P = require('../lib/main/media-permission.js');
  const own = 'file:///Applications/Khayt.app/renderer/index.html';
  assert.equal(P.allowCheck('notifications', own, { requestingUrl: own }), true);
  assert.equal(P.allowRequest('notifications', { requestingUrl: own }), true);
  assert.equal(P.allowCheck('notifications', 'https://example.test', { requestingUrl: 'https://example.test/' }), false);
  assert.equal(P.allowCheck('media', own, { requestingUrl: own, mediaType: 'audio' }), false, 'still never the microphone');
});

test('the legacy POST /order/:id answers a missing order exactly as a wrong link', () => {
  const src = read('lib/lan-server.js');
  assert.match(src, /if \(idx === -1 \|\| !verifyQuoteApprovalToken\(storeData\.printLog\[idx\], approvalTok\)\) \{/);
});

test('a pending window save is written BEFORE every restore call, never after it', () => {
  const st = read('renderer/settings.js');
  const calls = ['window.hubAPI.restoreBackup(', 'window.hubAPI.readRestorePoint(', 'window.hubAPI.offsiteRestore(', 'window.hubAPI.restoreSnapshot('];
  for (const c of calls) {
    const at = st.indexOf(c);
    assert.ok(at > 0, c);
    assert.equal(st.indexOf(c, at + 1), -1, `${c} is called once`);
    const before = st.slice(st.lastIndexOf('\n', st.lastIndexOf('\n', at) - 1), at);
    assert.match(before, /await settleWindowSave\(\);\s*(const \w+ = )?(await )?$/, `${c} is preceded by the flush`);
  }
  const fn = st.slice(st.indexOf('async function settleWindowSave('), st.indexOf('\n}\n', st.indexOf('async function settleWindowSave(')));
  assert.match(fn, /await flushSave\(\)/);
  // flushSave clears the debounce timer and writes now (so no old-book save is left to fire later).
  const as = read('renderer/app-state.js');
  assert.match(as, /function flushSave\(\) \{\n  if \(_saveAllTimer\) \{ clearTimeout\(_saveAllTimer\); _saveAllTimer = null; \}/);
});
