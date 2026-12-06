'use strict';
// A forgotten sync passphrase, recovered with the recovery key (Dev Hub audit, Dec 6:
// unlockWithRecovery was exported and never called, so the key shown once at sign-up opened nothing).
// End to end on the real crypto: a store encrypted under the old passphrase is read with the DEK the
// recovery key opens, the new passphrase opens it, the old one no longer does, the recovery key still
// works, and a wrong key changes nothing. Then the wiring: main saves the new keyset BEFORE it opens
// the session, and the window offers the way in (Figma 225:151).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const sc = require('../lib/sync-crypto');
const cloudClient = require('../lib/cloud-client');

const KDF = { N: 1024 }; // fast for tests; the shape is the same
const root = path.join(__dirname, '..');

test('the recovery key opens the data and sets a new passphrase; the cloud copy stays readable', () => {
  const { keyset, recoveryKey } = sc.createKeyset('old passphrase', { kdf: KDF });
  const dek0 = sc.unlockWithPassphrase('old passphrase', keyset);
  const book = { orders: [{ id: 'a1', customer: 'Synthetic Shop' }], settings: { currency: 'SAR' } };
  const blob = sc.encryptStore(book, dek0);

  // As typed by a person: lower case, spaces instead of dashes.
  const typed = recoveryKey.toLowerCase().replace(/-/g, ' ');
  const { keyset: next, dek } = cloudClient.recoverWithKey(keyset, typed, 'brand new pass');
  assert.deepStrictEqual(sc.decryptStore(blob, dek), book, 'the blob already in the cloud opens');
  assert.deepStrictEqual(sc.decryptStore(blob, sc.unlockWithPassphrase('brand new pass', next)), book);
  assert.throws(() => sc.unlockWithPassphrase('old passphrase', next), 'the old passphrase no longer opens it');
  assert.deepStrictEqual(next.wrappedByRecovery, keyset.wrappedByRecovery, 'the recovery wrap is kept');
  assert.ok(sc.unlockWithRecovery(recoveryKey, next).equals(dek0), 'the same recovery key still works');
  assert.deepStrictEqual(next.kdf, keyset.kdf);
});

test('a wrong recovery key or a short passphrase throws and changes nothing', () => {
  const { keyset } = sc.createKeyset('old passphrase', { kdf: KDF });
  const before = JSON.stringify(keyset);
  const other = sc.createKeyset('x-other', { kdf: KDF }).recoveryKey;
  assert.throws(() => sc.recoverWithKey(keyset, other, 'brand new pass'));
  assert.throws(() => sc.recoverWithKey(keyset, '', 'brand new pass'));
  assert.throws(() => sc.recoverWithKey(keyset, other, 'short'), /too short/);
  assert.strictEqual(JSON.stringify(keyset), before);
});

test('main: the new keyset is saved on the server before the session opens; any failure opens nothing', () => {
  const src = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const at = src.indexOf("ipcMain.handle('hub:cloud-recover'");
  assert.ok(at > 0, 'the recover handler exists');
  const body = src.slice(at, src.indexOf('\n});', at));
  const get = body.indexOf('cloudClient.getKeyset(');
  assert.ok(get > 0 && get < body.indexOf('cloudClient.recoverWithKey('), "re-wrapped from the server's keyset, fetched first");
  assert.match(body, /cloudClient\.recoverWithKey\(base,/);
  const put = body.indexOf('cloudClient.putKeyset(');
  const open = body.indexOf('startCloudSession(');
  assert.ok(body.includes('cloudClient.recoverWithKey('));
  assert.ok(put > 0 && open > put, 'putKeyset before startCloudSession');
  assert.match(body.slice(put, open), /catch \(e\) \{ return \{ ok: false, error: 'not_saved' \}; \}/);
  // The passphrase unlock and the recovery unlock open the session the same way.
  const unlock = src.slice(src.indexOf("ipcMain.handle('hub:cloud-unlock'"), at);
  assert.match(unlock, /startCloudSession\(url, shopId, token, dek\)/);
  assert.match(src, /^function startCloudSession\(url, shopId, token, dek\) \{/m);
  assert.match(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), /cloudRecover: \(opts\) => ipcRenderer\.invoke\('hub:cloud-recover', opts\)/);
});

test('window: the way in, the dialog, and every string in all nine languages', () => {
  const s = fs.readFileSync(path.join(root, 'renderer/settings.js'), 'utf8');
  assert.match(s, /id="btnCloudRecover"/);
  assert.match(s, /#btnCloudRecover'\)\?\.addEventListener\('click', \(\) => openCloudRecovery\(c\)\)/);
  const fn = s.slice(s.indexOf('function openCloudRecovery('), s.indexOf('function showRecoveryKeyModal('));
  assert.match(fn, /window\.hubAPI\.cloudRecover\(/);
  assert.match(fn, /settings\.cloud\.keyset = r\.keyset;/, 'this computer keeps the new keyset');
  assert.ok(fn.indexOf("recover_mismatch") < fn.indexOf('cloudRecover('), 'a mismatch never reaches main');
  const keys = ['link', 'title', 'body', 'key', 'new', 'again', 'save', 'keeps', 'wrong', 'mismatch', 'short', 'not_saved', 'done'].map(k => 'cloud.recover_' + k);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {};
    new Function('globalThis', 'window', fs.readFileSync(path.join(root, `renderer/locales/${lang}.js`), 'utf8'))(g, g);
    const L = g.KhaytLocales[lang];
    for (const k of keys) assert.ok(typeof L[k] === 'string' && L[k].length > 0, `${lang} ${k}`);
    for (const k of keys) assert.ok(fn.includes(`'${k}'`) || s.includes(`t('${k}')`), `${k} used`);
  }
});
