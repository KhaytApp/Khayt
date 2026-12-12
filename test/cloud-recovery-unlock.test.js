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

/** The real hub:cloud-recover handler, lifted out of main.js and run against a stub server. */
function recoverHandler(server) {
  const src = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const at = src.indexOf("ipcMain.handle('hub:cloud-recover'");
  const body = src.slice(at, src.indexOf('\n});\n', at) + 4);
  const handlers = {};
  const opened = [];
  const cloudClient = {
    recoverWithKey: sc.recoverWithKey,
    getKeysetVersioned: async () => server.get(),
    putKeyset: async (_u, _s, _t, keyset, opts) => server.put(keyset, opts),
  };
  new Function('ipcMain', 'cloudClient', 'cloudToken', 'startCloudSession', body)(
    { handle: (n, f) => { handlers[n] = f; } }, cloudClient, (t) => t, (...a) => opened.push(a));
  return { run: (args) => handlers['hub:cloud-recover']({}, args), opened };
}

test('main: re-wrapped from the server keyset, written with If-Match, a 412 read again once, the session opened last', async () => {
  const { keyset, recoveryKey } = sc.createKeyset('old passphrase', { kdf: KDF });
  const withOrg = { ...keyset, wrappedByOrg: { orgId: 'org-1', iv: 'x', ct: 'y', tag: 'z' } };   // added on another computer
  const puts = [];
  let gets = 0;
  const server = {
    get: () => { gets++; return { keyset: withOrg, version: 'v' + gets }; },
    put: (ks, opts) => {
      puts.push({ ks, ifMatch: opts && opts.ifMatch });
      if (puts.length === 1) { const e = new Error('changed'); e.status = 412; throw e; }   // changed meanwhile
      return { ok: true };
    },
  };
  const h = recoverHandler(server);
  const args = { url: 'https://cloud.example.test', shopId: 'S1', token: 't', keyset, recoveryKey, newPassphrase: 'brand new pass' };
  const r = await h.run(args);
  assert.equal(r.ok, true);
  assert.equal(gets, 2, 'read again after the 412');
  assert.deepEqual(puts.map((p) => p.ifMatch), ['v1', 'v2'], 'each write is conditional on the version it read');
  assert.deepEqual(r.keyset.wrappedByOrg, withOrg.wrappedByOrg, "the other computer's slot is kept");
  assert.equal(h.opened.length, 1, 'the session opens only after the write');
  assert.ok(sc.unlockWithPassphrase('brand new pass', r.keyset).equals(sc.unlockWithRecovery(recoveryKey, keyset)));
});

test('main: two 412s, a 403, no recovery wrap, a failed write: nothing opened, each said', async () => {
  const { keyset, recoveryKey } = sc.createKeyset('old passphrase', { kdf: KDF });
  const args = { url: 'u', shopId: 'S1', token: 't', keyset, recoveryKey, newPassphrase: 'brand new pass' };
  const fail = (status) => () => { const e = new Error('x'); e.status = status; throw e; };
  const cases = [
    [{ get: () => ({ keyset, version: 'v' }), put: fail(412) }, 'changed'],
    [{ get: () => ({ keyset, version: 'v' }), put: fail(403) }, 'owner_only'],
    [{ get: fail(403), put: () => ({ ok: true }) }, 'owner_only'],
    [{ get: () => ({ keyset, version: null }), put: fail(500) }, 'not_saved'],
    [{ get: () => ({ keyset: { ...keyset, wrappedByRecovery: undefined }, version: 'v' }), put: () => ({ ok: true }) }, 'no_recovery'],
    [{ get: () => ({ keyset: { ...keyset, wrappedByRecovery: { salt: 'a' } }, version: 'v' }), put: () => ({ ok: true }) }, 'no_recovery'],
  ];
  for (const [server, want] of cases) {
    const h = recoverHandler(server);
    assert.deepEqual(await h.run(args), { ok: false, error: want }, want);
    assert.equal(h.opened.length, 0, `${want}: nothing opened`);
  }
  // A server that gives no version is written unconditionally, as before (capability, not requirement).
  const seen = [];
  const h = recoverHandler({ get: () => ({ keyset: null, version: null }), put: (_k, o) => { seen.push(o && o.ifMatch); return { ok: true }; } });
  assert.equal((await h.run(args)).ok, true, 'the local copy when the server holds none');
  assert.deepEqual(seen, [null]);
});

test('cloud-client: putKeyset sends If-Match only with a version, and carries the status', () => {
  const src = fs.readFileSync(path.join(root, 'lib/cloud-client.js'), 'utf8');
  assert.match(src, /const headers = \(typeof ifMatch === 'string' && ifMatch\) \? \{ 'if-match': `"\$\{ifMatch\}"` \} : undefined;/);
  assert.match(src, /err\.status = r\.status;\n    throw err;\n  \}\n  return \{ ok: true \};/);
  assert.match(src, /const etag = res\.headers && typeof res\.headers\.get === 'function' \? res\.headers\.get\('etag'\) : null;/);
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.match(main.slice(main.indexOf("ipcMain.handle('hub:cloud-unlock'")), /startCloudSession\(url, shopId, token, dek\)/);
  assert.match(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), /cloudRecover: \(opts\) => ipcRenderer\.invoke\('hub:cloud-recover', opts\)/);
});

test('window: owners only, the placeholder is the cloud key, separators stripped, the copy is truthful', () => {
  const s = fs.readFileSync(path.join(root, 'renderer/settings.js'), 'utf8');
  assert.match(s, /\(settings\.cloud\?\.role \|\| 'owner'\) === 'owner' \? html`<button type="button" id="btnCloudRecover"/);
  assert.doesNotMatch(s, /placeholder="KHAYT-…"/);
  assert.match(s, /\.value\.replace\(\/\[\\s-\]\+\/g, ''\)/);
  const g = {};
  new Function('globalThis', 'window', fs.readFileSync(path.join(root, 'renderer/locales/en.js'), 'utf8'))(g, g);
  const L = g.KhaytLocales.en;
  assert.doesNotMatch(L['cloud.recover_body'], /every computer asks/);
  assert.match(L['cloud.recover_body'], /already signed in keeps opening with the old one/);
  assert.match(L['cloud.recover_done'], /keep the old one until they sign in again/);
  for (const k of ['recover_none', 'recover_owner_only', 'recover_changed', 'recover_key_ph']) assert.ok(L['cloud.' + k], k);
});

test('window: the way in, the dialog, and every string in all nine languages', () => {
  const s = fs.readFileSync(path.join(root, 'renderer/settings.js'), 'utf8');
  assert.match(s, /id="btnCloudRecover"/);
  assert.match(s, /#btnCloudRecover'\)\?\.addEventListener\('click', \(\) => openCloudRecovery\(c\)\)/);
  const fn = s.slice(s.indexOf('function openCloudRecovery('), s.indexOf('function showRecoveryKeyModal('));
  assert.match(fn, /window\.hubAPI\.cloudRecover\(/);
  assert.match(fn, /settings\.cloud\.keyset = r\.keyset;/, 'this computer keeps the new keyset');
  assert.ok(fn.indexOf("recover_mismatch") < fn.indexOf('cloudRecover('), 'a mismatch never reaches main');
  const keys = ['link', 'title', 'body', 'key', 'new', 'again', 'save', 'keeps', 'wrong', 'mismatch', 'short', 'not_saved', 'done', 'none', 'owner_only', 'changed', 'key_ph'].map(k => 'cloud.recover_' + k);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {};
    new Function('globalThis', 'window', fs.readFileSync(path.join(root, `renderer/locales/${lang}.js`), 'utf8'))(g, g);
    const L = g.KhaytLocales[lang];
    for (const k of keys) assert.ok(typeof L[k] === 'string' && L[k].length > 0, `${lang} ${k}`);
    for (const k of keys) assert.ok(fn.includes(`'${k}'`) || s.includes(`t('${k}')`), `${k} used`);
  }
});

test('the keyset version for If-Match: the ETag, then body.version (khayt-cloud #258), then updatedAt; none is null', () => {
  const V = cloudClient.keysetVersionOf;
  assert.equal(V({ etag: 'W/"abc"', body: { version: 7, updatedAt: 'x' } }), 'abc');
  assert.equal(V({ etag: null, body: { version: 7, updatedAt: '2026-12-06T10:00:00Z' } }), '7');
  assert.equal(V({ body: { version: 'v12' } }), 'v12');
  assert.equal(V({ body: { updatedAt: '2026-12-06T10:00:00Z' } }), '2026-12-06T10:00:00Z');
  assert.equal(V({ body: { updated_at: 1765015200 } }), '1765015200');
  assert.equal(V({ body: { version: '', updatedAt: null } }), null);
  assert.equal(V({ body: {} }), null);
  assert.equal(V(null), null);
});
