'use strict';
// Khayt Cloud refuses this device's token (401: an owner's password reset replaces it, khayt-cloud
// #256). Before: a red "Sync error" with the reason as hover text, one more refused request per edit,
// and the only way back (sign out, log in) ending on "use Restore from cloud", which REPLACES the
// unsent changes. Now: the pushes are held, the window asks to sign in again (the account password),
// main swaps the token keeping the session's data key, and what waited is sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function freshSync() {
  delete require.cache[require.resolve('../renderer/cloud-sync.js')];
  return require('../renderer/cloud-sync.js');
}

test('a 401 holds every push until the person signs in again, then what waited is sent', async () => {
  const S = freshSync();
  let pushes = 0;
  let answer = { ok: false, status: 401, error: 'push store: unauthorised (HTTP 401)' };
  const seen = [];
  S.configure({
    push: async () => { pushes++; return answer; },
    pull: async () => ({ ok: true, store: null }),
    buildSnapshot: () => ({ printLog: [{ id: 'J1', rev: 2 }] }),
    applySnapshot: () => {}, save: () => {}, debounceMs: 1, retryBaseMs: 1,
  });
  S.onStatus((s, d) => seen.push([s, d && d.code]));
  await S.syncNow();
  assert.equal(pushes, 1);
  assert.equal(S.needsSignIn(), true);
  assert.deepEqual(seen[seen.length - 1], ['error', 'SIGN_IN_AGAIN']);
  // Edits and "Sync now" send nothing the server can only refuse.
  const before = seen.length;
  S.scheduleSync();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.length, before, 'an edit does not even start a sync while held');
  assert.deepEqual(await S.syncNow(), { ok: false, error: 'signin' });
  assert.equal(pushes, 1, 'held: no request per edit');
  // Signed in again: the held change goes at once.
  answer = { ok: true, rev: 7 };
  const r = await S.signedInAgain();
  assert.deepEqual(r, { ok: true, rev: 7 });
  assert.equal(pushes, 2);
  assert.equal(S.needsSignIn(), false);
  S.stop();
});

test('a 403 is a refusal but not "sign in again"', async () => {
  const S = freshSync();
  S.configure({
    push: async () => ({ ok: false, status: 403, error: 'read only' }),
    pull: async () => ({ ok: true }), buildSnapshot: () => ({}), applySnapshot: () => {}, save: () => {},
  });
  await S.syncNow();
  assert.equal(S.needsSignIn(), false);
  assert.equal(S.refusalCode(), null);
  S.stop();
});

test('a 401 on the pull of a conflict is "sign in again" too', async () => {
  const S = freshSync();
  S.configure({
    push: async () => ({ ok: true, conflict: true }),
    pull: async () => ({ ok: false, status: 401, error: 'unauthorised' }),
    buildSnapshot: () => ({}), applySnapshot: () => {}, save: () => {},
  });
  await S.syncNow();
  assert.equal(S.needsSignIn(), true);
  assert.equal(S.refusalCode(), 'SIGN_IN_AGAIN');
  S.stop();
});

test('main swaps the token and keeps the data key, only for the same shop on the same cloud', async () => {
  const main = read('main.js');
  const at = main.indexOf("ipcMain.handle('hub:cloud-retoken'");
  assert.ok(at > 0);
  const body = main.slice(at, main.indexOf('\n});\n', at));
  assert.match(body, /if \(!cloudDek \|\| !cloudSessionInfo\) return \{ ok: false, error: 'locked' \};/);
  assert.match(body, /String\(shopId \|\| ''\) !== String\(cloudSessionInfo\.shopId\)/);
  assert.match(body, /cloudClient\.backendFor\(url, shopId, token, dek,/);
  assert.match(body, /livePrinterPublisher\.start\(\);/);
  assert.doesNotMatch(body, /cloudDek = /, 'the data key is kept, never replaced here');
  assert.match(read('preload.js'), /cloudRetoken: \(opts\) => ipcRenderer\.invoke\('hub:cloud-retoken', opts\)/);
});

test('the window: the button, the dialog, a different shop refused, no Restore suggestion over unsent changes', () => {
  const s = read('renderer/settings.js');
  assert.match(s, /id="btnCloudSignInAgain"/);
  assert.match(s, /#btnCloudSignInAgain'\)\?\.addEventListener\('click', \(\) => openCloudSignInAgain\(c\)\)/);
  const fn = s.slice(s.indexOf('function openCloudSignInAgain('), s.indexOf('function showRecoveryKeyModal('));
  assert.match(fn, /if \(String\(lr\.shopId\) !== String\(c\.shopId\)\) return say\(t\('cloud\.signin_other_shop'\)\);/);
  assert.ok(fn.indexOf('signin_other_shop') < fn.indexOf('settings.cloud = '), 'a different shop never reaches settings');
  assert.match(fn, /KhaytCloudSync\.signedInAgain\(\)/);
  assert.match(s, /toast\(hasUnsentChanges\(\) \? t\('cloud\.logged_in_keeps'\) : /);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {};
    new Function('globalThis', 'window', read(`renderer/locales/${lang}.js`))(g, g);
    const L = g.KhaytLocales[lang];
    for (const k of ['signin_again', 'signin_needed', 'signin_why', 'signin_body', 'signin_done', 'signin_unlock', 'signin_failed', 'signin_other_shop', 'logged_in_keeps']) {
      assert.ok(typeof L['cloud.' + k] === 'string' && L['cloud.' + k], `${lang} cloud.${k}`);
    }
  }
});

test('hasUnsentChanges: a record the cloud has not had, or a newer one, counts', () => {
  const s = read('renderer/settings.js');
  const src = s.slice(s.indexOf('function hasUnsentChanges('), s.indexOf('\n}\n', s.indexOf('function hasUnsentChanges(')) + 2);
  const run = (book, synced) => new Function('window', 'KhaytSync', 'buildStoreSnapshot', src + '\nreturn hasUnsentChanges();')(
    { KhaytSync: {} }, { syncedRevOf: (c, id) => (synced[c + ':' + id] ?? null) }, () => book);
  assert.equal(run({ printLog: [{ id: 'a', rev: 2 }] }, { 'printLog:a': 2 }), false);
  assert.equal(run({ printLog: [{ id: 'a', rev: 3 }] }, { 'printLog:a': 2 }), true, 'edited since');
  assert.equal(run({ printLog: [{ id: 'b', rev: 1 }] }, {}), true, 'never synced');
  assert.equal(run({ settings: {}, tombstones: [{ id: 'x' }] }, {}), false, 'meta is not a record');
});
