'use strict';
// Security review of #2793: a save never writes masks over secrets it could not
// read back, and the book is never written deeper than it can be read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createStoreIo, STORE_SECRET_MASK } = require('../lib/store-io');
const { safeJsonParse, MAX_DEPTH } = require('../lib/safe-json');
const JsonDepth = require('../lib/json-depth');

function makeIo(dir) {
  return createStoreIo({
    app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('test:' + p), decryptString: (b) => String(b).slice(5) },
  });
}
const withDir = (fn) => async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-failclosed-'));
  try { await fn(dir, makeIo(dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const masked = () => ({ settings: { emailConfig: { apiKey: STORE_SECRET_MASK } }, machines: [{ id: 'm1', printerApi: { apiKey: STORE_SECRET_MASK } }] });
const plain = () => ({ settings: { emailConfig: { apiKey: 'typed-new-key' } }, machines: [] });

for (const [what, write] of [
  ['corrupt', (fp) => fs.writeFileSync(fp, '{"settings": {"emailConfig": {"apiKey": "__enc__')],
  ['oversized (over 50 MB)', (fp) => { const fd = fs.openSync(fp, 'w'); fs.writeSync(fd, '{"settings":{}}'); fs.ftruncateSync(fd, 50_000_001); fs.closeSync(fd); }],
  ['too deep to read', (fp) => fs.writeFileSync(fp, '{"settings":{},"x":' + '['.repeat(MAX_DEPTH + 5) + ']'.repeat(MAX_DEPTH + 5) + '}')],
]) {
  test(`fail closed: the data file is there but ${what}, and the save holds masks → refused`, withDir(async (dir, io) => {
    write(io.dataFilePath());
    const before = fs.readFileSync(io.dataFilePath());
    const disk = io.readStoreDecryptedFromDisk();
    assert.equal(disk, null, 'it reads as nothing');
    assert.equal(io.masksOverUnreadable(masked(), disk), true, 'refused');
    // A save with no masks (every secret typed in this session) has nothing to lose: allowed.
    assert.equal(io.masksOverUnreadable(plain(), disk), false);
    assert.ok(fs.readFileSync(io.dataFilePath()).equals(before), 'the file is left as it is');
  }));
}

test('fail closed is only for an UNREADABLE file: a readable book, or none yet (a new shop), saves', withDir(async (dir, io) => {
  assert.equal(io.masksOverUnreadable(masked(), null), false, 'no file: a new shop has nothing to put back');
  await io.writeStoreToDisk({ settings: { emailConfig: { apiKey: 'real' } } });
  const disk = io.readStoreDecryptedFromDisk();
  assert.ok(disk);
  assert.equal(io.masksOverUnreadable(masked(), disk), false);
}));

test('holdsMaskedSecret finds a mask anywhere, and nothing else', withDir(async (dir, io) => {
  assert.equal(io.holdsMaskedSecret({ a: [{ b: { c: STORE_SECRET_MASK } }] }), true);
  assert.equal(io.holdsMaskedSecret({ a: [{ b: { c: 'x' } }], n: 1, z: null }), false);
}));

test('never written deeper than it reads back: a book past the write cap is refused, the file kept', withDir(async (dir, io) => {
  await io.writeStoreToDisk({ settings: { a: 1 } });
  const before = fs.readFileSync(io.dataFilePath(), 'utf8');
  let deep = {}; const root = { settings: {}, x: deep };
  for (let i = 0; i < JsonDepth.WRITE_MAX_DEPTH + 5; i++) { deep.n = {}; deep = deep.n; }
  await assert.rejects(io.writeStoreToDisk(root), /Store too deep/);
  assert.equal(fs.readFileSync(io.dataFilePath(), 'utf8'), before, 'nothing written');
  // Just under the cap: written, and read back.
  let ok = {}; const okRoot = { settings: {}, x: ok };
  for (let i = 0; i < JsonDepth.WRITE_MAX_DEPTH - 5; i++) { ok.n = {}; ok = ok.n; }
  await io.writeStoreToDisk(okRoot);
  assert.ok(io.readStoreDecryptedFromDisk(), 'readable');
}));

test('json-depth: brackets in strings (and escaped quotes) are not depth; the write cap is under the read cap', () => {
  assert.equal(JsonDepth.deeperThan('{"a":"[[[[[[","b":"\\"[[[["}', 1), false);
  assert.equal(JsonDepth.deeperThan('[[[]]]', 2), true);
  assert.equal(JsonDepth.deeperThan('[[[]]]', 3), false);
  assert.ok(JsonDepth.WRITE_MAX_DEPTH < MAX_DEPTH);
});

test('the window: a refused save shows a banner on every screen (with Restore from backup) until a save lands', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<div id="saveRefusedBanner" class="iu-banner" role="alert" style="display:none;"><\/div>/);
  const st = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-state.js'), 'utf8');
  assert.match(st, /if \(e && e\.message === 'store_unreadable'\) \{ _saveRefusedBanner\(true\); return false; \}/, 'shown on the refusal, instead of the disk-space toast');
  assert.match(st, /if \(res && res\.ok === false\) throw new Error\(res\.error \|\| 'save failed'\);\s*_saveRefusedBanner\(false\);/, 'gone when a save lands');
  assert.match(st, /t\('err\.store_unreadable'\)[\s\S]{0,300}t\('set\.restore_backup'\)[\s\S]{0,400}openRestoreBackupModal\(\)/, 'existing words, and the way out');
});

test('main: the window\'s save is refused before anything is merged, with the code the window words', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const g = main.slice(main.indexOf('function guardWindowStore('), main.indexOf('function guardWindowStore(') + 2500);
  assert.match(g, /const disk0 = readStoreDecryptedFromDisk\(\);[\s\S]*?if \(masksOverUnreadable\(normalized, disk0\)\) \{[\s\S]*?return \{ error: 'store_unreadable' \};[\s\S]*?let merged = mergeStoreSecretsFromDisk\(/);
  const locale = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-state.js'), 'utf8');
  assert.match(locale, /if \(c === 'store_unreadable'\) return t\('err\.store_unreadable'\);/);
});
