'use strict';
// A restore never writes a backup's MASK as if it were the secret (parity with
// the Mac's restore fix). Carried forward from the book it replaces, else from
// its rollback copy (.prev); otherwise left EMPTY and named to set again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createStoreIo, STORE_SECRET_MASK } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');
const { SECRET_PATHS } = require('../lib/store-secret-paths');
const Names = require('../lib/secret-names');

function makeIo(dir) {
  return createStoreIo({
    app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('test:' + p), decryptString: (b) => String(b).slice(5) },
  });
}
const withDir = (fn) => async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-restore-'));
  try { await fn(dir, makeIo(dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const M = STORE_SECRET_MASK;
// A cloud/offsite copy, or a restore point from the window: masks where the secrets were.
const maskedBackup = () => ({
  settings: { emailConfig: { apiKey: M }, ai: { apiKey: M }, bnpl: { tabby: { apiKey: M } } },
  machines: [{ id: 'M-1', name: 'Big U1', printerApi: { type: 'moonraker', apiKey: M } }, { id: 'M-2', name: '', smartPlug: { token: M } }],
  printLog: [{ id: 'J1' }],
});
const realBook = () => ({
  settings: { emailConfig: { apiKey: 'real-email' }, ai: { apiKey: 'real-ai' }, bnpl: { tabby: { apiKey: 'real-tabby' } } },
  machines: [{ id: 'M-1', name: 'Big U1', printerApi: { type: 'moonraker', apiKey: 'real-printer' } }, { id: 'M-2', smartPlug: { token: 'real-plug' } }],
  printLog: [],
});
const onDisk = (io) => fs.readFileSync(io.dataFilePath(), 'utf8');

test('the book reads: every masked secret is carried forward from it; nothing to set again', withDir(async (dir, io) => {
  await io.writeStoreToDisk(realBook());
  const r = await io.restoreSnapshotToDisk(maskedBackup());
  assert.equal(r.ok, true);
  assert.deepEqual(r.reenter, []);
  const book = io.readStoreDecryptedFromDisk();
  assert.equal(book.settings.emailConfig.apiKey, 'real-email');
  assert.equal(book.machines[0].printerApi.apiKey, 'real-printer');
  assert.ok(!onDisk(io).includes(M), 'no mask on disk');
}));

test('the book will not read, its rollback copy does: carried forward from .prev', withDir(async (dir, io) => {
  await io.writeStoreToDisk(realBook());
  fs.copyFileSync(io.dataFilePath(), io.dataFilePath() + '.prev');
  fs.writeFileSync(io.dataFilePath(), '{"settings": {"emailConfig": ');   // the book, cut short
  const r = await io.restoreSnapshotToDisk(maskedBackup());
  assert.equal(r.ok, true);
  assert.deepEqual(r.reenter, []);
  const book = io.readStoreDecryptedFromDisk();
  assert.equal(book.settings.ai.apiKey, 'real-ai');
  assert.equal(book.machines[1].smartPlug.token, 'real-plug');
  assert.ok(!onDisk(io).includes(M));
}));

test('neither reads: the masks are NOT written (left empty), and each is named to set again, never a value', withDir(async (dir, io) => {
  fs.writeFileSync(io.dataFilePath(), 'not json at all');
  const r = await io.restoreSnapshotToDisk(maskedBackup());
  assert.equal(r.ok, true);
  const raw = onDisk(io);
  assert.ok(!raw.includes(M), 'the word __KHAYT_MASKED__ is nowhere in the book');
  const book = io.readStoreDecryptedFromDisk();
  assert.equal(book.settings.emailConfig.apiKey, '');
  assert.equal(book.machines[0].printerApi.apiKey, '');
  assert.deepEqual(r.reenter, [
    { area: 'secret.area.email' },
    { area: 'secret.area.printer', machine: { id: 'M-1', name: 'Big U1' } },
    { area: 'secret.area.smart_plug', machine: { id: 'M-2', name: 'M-2' } },
    { area: 'secret.area.tabby' },
    { area: 'secret.area.ai' },
  ].sort((a, b) => SECRET_PATHS.findIndex((p) => Names.AREA[p] === a.area) - SECRET_PATHS.findIndex((p) => Names.AREA[p] === b.area)));
  assert.ok(!JSON.stringify(r.reenter).includes('real'), 'no value');
}));

test('a backup holding REAL secrets over an unreadable book: kept as they are, nothing to set again', withDir(async (dir, io) => {
  fs.writeFileSync(io.dataFilePath(), '{');
  const r = await io.restoreSnapshotToDisk(io.encryptForDisk(realBook()));
  assert.equal(r.ok, true);
  assert.deepEqual(r.reenter, []);
  assert.equal(io.readStoreDecryptedFromDisk().settings.bnpl.tabby.apiKey, 'real-tabby');
}));

test('secret-names: every secret path has its own area, and every area is in all nine languages', () => {
  for (const p of SECRET_PATHS) assert.notEqual(Names.secretArea(p), 'secret.area.other', p);
  const dir = path.join(__dirname, '..', 'renderer', 'locales');
  const keys = new Set([...Object.values(Names.AREA), 'secret.area.other', 'secret.area.on', 'restore.reenter', 'restore.done']);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const g = {}; new Function('globalThis', 'window', fs.readFileSync(path.join(dir, f), 'utf8'))(g, g);
    const d = Object.values(g.KhaytLocales)[0];
    for (const k of keys) assert.ok(d[k], `${f} ${k}`);
    assert.match(d['restore.reenter'], /\{list\}/, f);
  }
});

test('secret-names: one entry per area and machine; a nameless machine is named by its id; a string path works', () => {
  const found = [
    { path: 'machines[].printerApi.apiKey', item: { id: 'A', name: 'U1' } },
    { path: 'machines[].printerApi.accessCode', item: { id: 'A', name: 'U1' } },
    { path: 'machines[].printerApi.apiKey', item: { id: 'B', name: ' ' } },
    'settings.emailConfig.apiKey', 'settings.emailConfig.smtpPassword',
    { path: 'settings.plugins[].secrets{}', item: { id: 'p1', name: 'MakerRun' } },
  ];
  assert.deepEqual(Names.listToReenter({}, found), [
    { area: 'secret.area.printer', machine: { id: 'A', name: 'U1' } },
    { area: 'secret.area.printer', machine: { id: 'B', name: 'B' } },
    { area: 'secret.area.email' },
    { area: 'secret.area.connectors', connector: { id: 'p1', name: 'MakerRun' } },
  ]);
});

test('main hands the list to the window with the book, and the window says it (all three restores)', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /if \(Array\.isArray\(r\.reenter\) && r\.reenter\.length\) extra\.__reenter = r\.reenter;/);
  const st = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.js'), 'utf8');
  assert.equal((st.match(/if \(!sayToSetAgain\((data|point)\) && /g) || []).length, 3);
});

// ── a restore, then the window's next save (the two rules together) ─────────────────────────────
// After a restore the window holds the book MASKED (r.masked). Its next save goes through main's
// guardWindowStore: refused if it would put masks over a book that will not read (#2794), else
// the masks are filled from the book on disk. Driven here with the same two calls, in that order.
function windowSave(io, snapshot) {
  const disk0 = io.readStoreDecryptedFromDisk();
  if (io.masksOverUnreadable(snapshot, disk0)) return { error: 'store_unreadable' };
  return { merged: io.mergeStoreSecretsFromDisk(snapshot, disk0 ? JSON.parse(JSON.stringify(disk0)) : disk0) };
}

test('restore then save: the window\'s masked copy saves back the restored secrets, never a mask', withDir(async (dir, io) => {
  await io.writeStoreToDisk(realBook());
  const r = await io.restoreSnapshotToDisk(maskedBackup());
  assert.equal(r.ok, true);
  const edited = JSON.parse(JSON.stringify(r.masked));
  edited.printLog.push({ id: 'J2' });                       // an unrelated edit after the restore
  const s = windowSave(io, edited);
  assert.equal(s.error, undefined, 'the restored book reads, so the save is not refused');
  await io.writeStoreToDisk(s.merged);
  const book = io.readStoreDecryptedFromDisk();
  assert.equal(book.settings.emailConfig.apiKey, 'real-email');
  assert.equal(book.machines[0].printerApi.apiKey, 'real-printer');
  assert.equal(book.printLog.length, 2);
  assert.ok(!onDisk(io).includes(M), 'no mask on disk after the save');
}));

test('restore over an unreadable book, then save: what was left empty stays empty; the save is not refused and writes no mask', withDir(async (dir, io) => {
  fs.writeFileSync(io.dataFilePath(), 'not json at all');
  const r = await io.restoreSnapshotToDisk(maskedBackup());
  assert.equal(r.ok, true);
  assert.ok(r.reenter.length > 0);
  const s = windowSave(io, JSON.parse(JSON.stringify(r.masked)));
  assert.equal(s.error, undefined, 'the restore wrote a readable book');
  await io.writeStoreToDisk(s.merged);
  const book = io.readStoreDecryptedFromDisk();
  assert.equal(book.settings.emailConfig.apiKey, '');
  assert.equal(book.machines[0].printerApi.apiKey, '');
  assert.ok(!onDisk(io).includes(M), 'the mask never becomes the secret, not even one save later');
}));

test('and the save rule still holds after a restore: a masked save over a book that has since gone unreadable is refused', withDir(async (dir, io) => {
  await io.writeStoreToDisk(realBook());
  const r = await io.restoreSnapshotToDisk(maskedBackup());
  fs.writeFileSync(io.dataFilePath(), '{"settings": {');      // the book breaks after the restore
  const before = onDisk(io);
  assert.deepEqual(windowSave(io, JSON.parse(JSON.stringify(r.masked))), { error: 'store_unreadable' });
  assert.equal(onDisk(io), before, 'nothing written');
}));
