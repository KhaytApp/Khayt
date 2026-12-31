'use strict';
// A Khayt Cloud shop waiting to be deleted, or deleted (khayt-cloud #267/#268; Figma 260:151, signed off
// Dec 9). While it waits, a push answers 423 "shop-deleting": pause until the date, keep the edits,
// never retry each tick. After the deletion every call answers 401, like a password reset: a 401 at or
// after the remembered date is "deleted", never "sign in again".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const D = require('../lib/cloud-shop-deletion.js');

function freshSync() {
  delete require.cache[require.resolve('../renderer/cloud-sync.js')];
  return require('../renderer/cloud-sync.js');
}
const day = (ms) => new Date(Date.now() + ms).toISOString();

test('the shared vectors are what the rules say (regenerate with scripts/write-cloud-shop-deletion-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'write-cloud-shop-deletion-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('a 423 pauses pushes until the date, edits wait, one request only; pending:false sends what waited', async () => {
  const S = freshSync();
  let memo = null;
  let pushes = 0, pulls = 0;
  let answer = { ok: false, status: 423, error: 'push failed: waiting (HTTP 423)', reason: 'shop-deleting', deleteAfter: day(14 * 864e5) };
  const seen = [];
  S.configure({
    push: async () => { pushes++; return answer; },
    pull: async () => { pulls++; return { ok: true, store: null }; },
    buildSnapshot: () => ({ printLog: [{ id: 'J1', rev: 2 }] }),
    applySnapshot: () => {}, save: () => {}, debounceMs: 1, retryBaseMs: 1,
    deletion: { get: () => memo, set: (m) => { memo = m; } },
  });
  S.onStatus((s, d) => seen.push([s, d && d.code]));
  await S.syncNow();
  assert.equal(pushes, 1);
  pulls = 0;
  assert.deepEqual(seen[seen.length - 1], ['error', 'SHOP_DELETING']);
  assert.equal(memo.readOnly, true);
  assert.equal(S.needsSignIn(), false, 'never "sign in again"');
  assert.deepEqual(S.shopDeletion(), { deleted: false, readOnly: true, deleteAfter: answer.deleteAfter });
  // Edits and Sync now send nothing; no backoff retry either.
  S.scheduleSync();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(await S.syncNow(), { ok: false, error: 'shop-deleting' });
  assert.equal(pushes, 1, 'paused: no request per edit or tick');
  // Nor is the book merged into: the look before another computer's page is taken over (pullOnce).
  assert.deepEqual([await S.pullOnce(), pulls], [{ ok: false, error: 'off' }, 0]);
  // The owner cancelled (GET pending:false): what waited goes at once.
  answer = { ok: true, rev: 9 };
  S.shopDeletionStatus({ pending: false });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pushes, 2);
  assert.equal(memo.readOnly, false);
  S.stop();
});

test('a 401 at or after the remembered date, and the GET refused too: "deleted", syncing stops, nothing local is cleared', async () => {
  const S = freshSync();
  let memo = { deleteAfter: day(-60000), readOnly: true };
  let pushes = 0;
  let asked = 0;
  const seen = [];
  S.configure({
    push: async () => { pushes++; return { ok: false, status: 401, error: 'unauthorised (HTTP 401)' }; },
    pull: async () => ({ ok: true, store: null }),
    buildSnapshot: () => ({ printLog: [] }), applySnapshot: () => {}, save: () => {}, debounceMs: 1, retryBaseMs: 1,
    deletion: { get: () => memo, set: (m) => { memo = m; } },
    deletionStatus: async () => { asked++; return { ok: true, status: 401, body: { error: 'Invalid token or unknown shop' } }; },
  });
  S.onStatus((s, d) => seen.push([s, d && d.code]));
  await S.syncNow();
  assert.deepEqual(seen[seen.length - 1], ['error', 'SHOP_DELETED']);
  assert.equal(asked, 1, 'the GET is asked once before "deleted"');
  assert.equal(S.needsSignIn(), false);
  assert.equal(S.shopDeletion().deleted, true);
  assert.deepEqual(await S.syncNow(), { ok: false, error: 'deleted' });
  assert.equal(pushes, 1);
  assert.equal(memo.deleteAfter !== null, true, 'the memo is kept');
  S.stop();
});

test('#3193 review 1: a date learned from GET, then an accepted push (cancelled by the emailed link): a later 401 is "sign in again"', async () => {
  const S = freshSync();
  let memo = D.fromStatus(null, { pending: true, deleteAfter: day(-1000) });
  let answer = { ok: true, rev: 3 };
  S.configure({
    push: async () => answer, pull: async () => ({ ok: true, store: null }), buildSnapshot: () => ({}), applySnapshot() {}, save() {},
    debounceMs: 1, retryBaseMs: 1, deletion: { get: () => memo, set: (m) => { memo = m; } },
    deletionStatus: async () => ({ ok: true, status: 200, body: { pending: false } }),
  });
  assert.deepEqual(await S.syncNow(), { ok: true, rev: 3 });
  assert.equal(memo.deleteAfter, null, 'an accepted push forgets the date');
  answer = { ok: false, status: 401, error: 'unauthorised' };
  await S.syncNow();
  assert.equal(S.refusalCode(), 'SIGN_IN_AGAIN');
  assert.equal(S.shopDeletion().deleted, false);
  S.stop();
});

test('a 401 past a date that was never forgotten still asks GET: pending:false means sign in again, not deleted', async () => {
  const S = freshSync();
  let memo = { deleteAfter: day(-1000), readOnly: false };
  S.configure({
    push: async () => ({ ok: false, status: 401, error: 'unauthorised' }), pull: async () => ({ ok: true }), buildSnapshot: () => ({}),
    applySnapshot() {}, save() {}, deletion: { get: () => memo, set: (m) => { memo = m; } },
    deletionStatus: async () => ({ ok: true, status: 200, body: { pending: false } }),
  });
  await S.syncNow();
  assert.equal(S.refusalCode(), 'SIGN_IN_AGAIN');
  assert.equal(S.shopDeletion().deleted, false);
  assert.equal(memo.deleteAfter, null);
  S.stop();
});

test('#3193 review: a paused device asks at once when syncing starts; a cancel made elsewhere sends what waited', async () => {
  const S = freshSync();
  let memo = { deleteAfter: day(13 * 864e5), readOnly: true };
  let pushes = 0;
  S.configure({
    push: async () => { pushes++; return { ok: true, rev: 1 }; }, pull: async () => ({ ok: true, store: null }), buildSnapshot: () => ({}),
    applySnapshot() {}, save() {}, debounceMs: 1, retryBaseMs: 1, deletion: { get: () => memo, set: (m) => { memo = m; } },
    deletionStatus: async () => ({ ok: true, status: 200, body: { pending: false } }),
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(pushes, 1, 'pending:false at start: the held edits went');
  assert.equal(memo.readOnly, false);
  const src = read('renderer/cloud-sync.js');
  assert.match(src, /recheckTimer = setInterval\(/, 'while paused, asked again every RECHECK_MS');
  assert.equal(D.RECHECK_MS, 30 * 60 * 1000);
  S.stop();
});

test('#3193 review 3: the deleted screen disconnects without the sign-out confirm; the export is made private over an old file', () => {
  const src = read('renderer/cloud-shop-data.js');
  assert.match(src, /if \(typeof o\.signOut === 'function'\) await o\.signOut\(\);/);
  assert.match(read('renderer/settings.js'), /\{ signOut: signOutOfCloud, signIn: /);
  assert.doesNotMatch(src, /btnCloudDisconnect'\)\?\.click/);
  assert.match(read('main.js'), /fs\.chmodSync\(pick\.filePath, 0o600\)/);
});

test('#3193 re-check: a dead token past the date reads as deleted, offers sign-in first, and signing in clears it', async () => {
  const S = freshSync();
  let memo = { deleteAfter: day(-1000), readOnly: false };
  let answer = { ok: false, status: 401, error: 'unauthorised' };
  S.configure({
    push: async () => answer, pull: async () => ({ ok: false, status: 401 }), buildSnapshot: () => ({}), applySnapshot() {}, save() {},
    debounceMs: 1, retryBaseMs: 1, deletion: { get: () => memo, set: (m) => { memo = m; } },
    deletionStatus: async () => ({ ok: true, status: 401, body: { error: 'Invalid token or unknown shop' } }),
  });
  await S.syncNow();
  assert.equal(S.shopDeletion().deleted, true);
  const src = read('renderer/cloud-shop-data.js');
  assert.match(src, /id="btnCloudDeletedSignIn" class="btn primary small">\$\{esc\(tr\('cloud\.signin_again'\)\)\}/);
  assert.match(read('renderer/settings.js'), /signIn: \(\) => openCloudSignInAgain\(c\)/);
  // Signed in again: the shop answered, so it is there.
  answer = { ok: true, rev: 4 };
  assert.deepEqual(await S.signedInAgain(), { ok: true, rev: 4 });
  assert.equal(S.shopDeletion().deleted, false);
  assert.equal(memo.deleteAfter, null);
  S.stop();
});

test('#3193 re-check: a 423 after its own date holds pushes (no push per edit) and asks GET for the held date', async () => {
  const S = freshSync();
  let memo = null;
  let pushes = 0; let asked = 0;
  S.configure({
    push: async () => { pushes++; return { ok: false, status: 423, error: 'waiting', reason: 'shop-deleting', deleteAfter: day(-60000) }; },
    pull: async () => ({ ok: true }), buildSnapshot: () => ({}), applySnapshot() {}, save() {}, debounceMs: 1, retryBaseMs: 1,
    deletion: { get: () => memo, set: (m) => { memo = m; } },
    deletionStatus: async () => { asked++; return { ok: true, status: 200, body: { pending: true, deleteAfter: day(7 * 864e5), canCancel: true } }; },
  });
  await S.syncNow();
  await new Promise((r) => setTimeout(r, 20));
  S.scheduleSync(); S.scheduleSync();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(pushes, 1, 'held: edits do not push');
  assert.equal(asked, 1, 'the held date was asked once');
  assert.ok(Date.parse(memo.deleteAfter) > Date.now(), 'the later date from GET is kept');
  S.stop();
});

test('a 401 with no remembered deletion is still "sign in again" (#91 unchanged)', async () => {
  const S = freshSync();
  S.configure({
    push: async () => ({ ok: false, status: 401, error: 'unauthorised' }),
    pull: async () => ({ ok: true }), buildSnapshot: () => ({}), applySnapshot: () => {}, save: () => {},
    deletion: { get: () => null, set: () => {} },
  });
  await S.syncNow();
  assert.equal(S.needsSignIn(), true);
  assert.equal(S.refusalCode(), 'SIGN_IN_AGAIN');
  S.stop();
});

test('the delete POST checks its 401 "password" before any sign-in handler; refusals map to the approved words', () => {
  assert.equal(D.classify(null, { status: 401, body: { reason: 'password' } }, { route: 'delete-shop' }).kind, 'wrong-password');
  const src = read('renderer/cloud-shop-data.js');
  assert.match(src, /D\(\)\.refusalKey\(\{ status: r\.status, body: r\.body \}\)/);
  const en = read('renderer/locales/en.js');
  const ar = read('renderer/locales/ar.js');
  for (const k of ['name', 'password', 'owner', 'account-required', 'already-pending', 'payment-open', 'deleting-now', 'rate', 'failed', 'unreachable']) {
    assert.ok(en.includes(`"cloud.del.err.${k}"`), 'en ' + k);
    assert.ok(ar.includes(`"cloud.del.err.${k}"`), 'ar ' + k);
  }
  // No answer at all is "unreachable"; an answer the rules do not name is "failed" (Website review).
  assert.match(src, /if \(!r \|\| !r\.ok\) return fail\(tr\('cloud\.del\.err\.unreachable'\)\);/);
  assert.ok(en.includes('"cloud.del.err.failed": "That didn\'t work. Try again."'));
  // The sync asks the cloud (never writes) through deps.deletionStatus: a paused start and a 401 past the date.
  assert.match(read('renderer/settings.js'), /deletionStatus: \(\) => \{/);
  assert.ok(en.includes('"cloud.del.deleted": "This shop seems to have been deleted from Khayt Cloud. Your book is still on this computer. If it wasn\'t deleted, sign in again."'));
});

test('the export is written only where the person chose, private, and never logged', () => {
  const main = read('main.js');
  const at = main.indexOf("ipcMain.handle('hub:cloud-export'");
  assert.ok(at > 0);
  const body = main.slice(at, main.indexOf("ipcMain.handle('hub:cloud-delete-shop'", at));
  assert.match(body, /dialog\.showSaveDialog/);
  assert.match(body, /mode: 0o600/);
  assert.doesNotMatch(body, /console\.|\blog\(|logLine\(|appendLog/, 'nothing about the export is logged');
});

test('the delete button is the danger style, off until both names match and a password is given', () => {
  const src = read('renderer/cloud-shop-data.js');
  assert.match(src, /save\.classList\.remove\('primary'\); save\.classList\.add\('danger'\);/);
  assert.match(src, /return !!a && a === val\('#delShopName2'\)\.trim\(\) && !!val\('#delShopPass'\);/);
  assert.match(src, /id="btnCloudDeleteShop" class="btn danger small"/);
});

test('Website words (landing-words part 5): member export, owner-cancels line, 404 not-pending', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'cloud-shop-data.js'), 'utf8');
  assert.match(src, /helper\(isOwner\(c\) \? 'cloud\.export\.helper' : 'cloud\.export\.member_note'\)/);
  assert.match(src, /s\.canCancel && isOwner\(c\) \? '' : helper\('cloud\.del\.owner_cancels'\)/);
  assert.match(src, /r\.ok && r\.status === 404 \? 'cloud\.del\.err\.not_pending'/);
  const en = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'locales', 'en.js'), 'utf8');
  assert.ok(en.includes("Only the shop's owner can cancel it."));
  assert.ok(en.includes("There's no deletion waiting for this shop: it may already have been cancelled."));
});
