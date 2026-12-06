'use strict';
/**
 * Sync safety (desktop audit, Dec 6, items 1, 2 and 5):
 *  1. an equal-rev tie that takes the other device's copy is a NAMED loss (kind tie_over_local_edit,
 *     with the local copy), counted by the summary the toast reads and kept as a loss;
 *  2. after a RELAUNCH, an unsent local edit overwritten by a higher rev is still reported: the
 *     in-memory baseline is gone, the backend's persisted server view supplies it (baseRevs);
 *  5. a tombstone naming something that is not a list of records does nothing.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ENGINE = path.join(__dirname, '..', 'lib', 'sync.js');
const INBOX = path.join(__dirname, '..', 'lib', 'cloud-inbox.js');
const sc = require('../lib/sync-crypto.js');
const { createCloudBackend } = require('../lib/cloud-backend.js');
const { createViewCache } = require('../lib/cloud-view-cache.js');
const SL = require('../lib/sync-losses.js');

/** A fresh engine (and the inbox bound to it): a new process. */
function fresh() {
  delete require.cache[require.resolve(ENGINE)];
  delete require.cache[require.resolve(INBOX)];
  const engine = require(ENGINE);
  globalThis.KhaytSync = engine;
  const inbox = require(INBOX);
  return { engine, inbox };
}
const clone = (v) => JSON.parse(JSON.stringify(v));

test('an equal-rev tie that takes the other copy is a named loss: kind, the local copy, the summary, the kept loss', () => {
  const { engine } = fresh();
  const local = { clients: [{ id: 'c1', name: 'Mine', rev: 4, updatedAt: '2026-12-06T09:00:00.000Z' }] };
  const theirs = { id: 'c1', name: 'Theirs', rev: 4, updatedAt: '2026-12-06T10:00:00.000Z' };
  const r = engine.applyDeltas(local, { deltas: [{ collection: 'clients', record: theirs }], tombstones: [] }, { appendOnly: [] });
  assert.equal(local.clients[0].name, 'Theirs', 'the later copy wins, as before');
  const c = r.conflicts.find((x) => x.id === 'c1');
  assert.equal(c.kind, 'tie_over_local_edit');
  assert.equal(c.tookIncoming, true);
  assert.equal(c.discarded.name, 'Mine', 'the copy that is gone travels with it');
  assert.deepEqual(engine.summarizeOverwrittenEdits(r.conflicts), { count: 1, firstName: 'Mine' }, 'the toast now says it');
  const losses = engine.lossesFromConflicts(r.conflicts, local);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].kind, 'replaced');
  assert.equal(losses[0].record.name, 'Mine');
  assert.equal(losses[0].replacedBy.name, 'Theirs');
});

test('a tie this device WINS costs nothing here: no kind, nothing said, no loss', () => {
  const { engine } = fresh();
  const local = { clients: [{ id: 'c1', name: 'Mine', rev: 4, updatedAt: '2026-12-06T11:00:00.000Z' }] };
  const r = engine.applyDeltas(local, { deltas: [{ collection: 'clients', record: { id: 'c1', name: 'Theirs', rev: 4, updatedAt: '2026-12-06T10:00:00.000Z' } }], tombstones: [] }, { appendOnly: [] });
  const c = r.conflicts.find((x) => x.id === 'c1');
  assert.equal(c.tookIncoming, false);
  assert.equal(c.kind, undefined);
  assert.equal(engine.summarizeOverwrittenEdits(r.conflicts).count, 0);
  assert.equal(engine.lossesFromConflicts(r.conflicts, local).length, 0);
});

test('with the tie stamp on, a tie that takes the other copy is named the same way', () => {
  const { engine } = fresh();
  const local = { clients: [{ id: 'c1', name: 'Mine', rev: 4, updatedAt: '2026-12-06T09:00:00.000Z' }] };
  const r = engine.applyDeltas(local, { deltas: [{ collection: 'clients', record: { id: 'c1', name: 'Theirs', rev: 4, updatedAt: '2026-12-06T10:00:00.000Z' } }], tombstones: [] }, { appendOnly: [], stampTies: true });
  assert.equal(local.clients[0].rev, 5, 'stamped, as before');
  const c = r.conflicts.find((x) => x.id === 'c1');
  assert.equal(c.kind, 'tie_over_local_edit');
  assert.equal(c.discarded.name, 'Mine');
});

test('a tombstone that names settings, the tombstone list or a prototype key does nothing', () => {
  const { engine } = fresh();
  const snap = { settings: { currency: 'SAR' }, clients: [{ id: 'c1', name: 'A', rev: 1 }], tombstones: [] };
  const r = engine.applyDeltas(snap, { deltas: [], tombstones: [
    { collection: 'settings', id: 'currency', rev: 9 },
    { collection: 'tombstones', id: 'x', rev: 9 },
    { collection: '__proto__', id: 'x', rev: 9 },
  ] }, { appendOnly: [] });
  assert.deepEqual(snap.settings, { currency: 'SAR' });
  assert.equal(snap.tombstones.length, 0, 'none recorded');
  assert.equal(r.skipped, 3);
  assert.equal(snap.clients.length, 1);
});

/* ── after a relaunch ─────────────────────────────────────────────────────── */

const FAST_KDF = { algo: 'scrypt', N: 1024, r: 8, p: 1, keyLen: 32 };
function server() {
  let base = null; const chain = [];
  const head = () => (chain.length ? chain[chain.length - 1].rev : (base ? base.rev : 0));
  return async ({ method, path: raw, body }) => {
    const [p, q] = String(raw).split('?');
    if (/\/deltas$/.test(p)) {
      if ((body.baseRev | 0) !== head()) return { status: 409, body: { rev: head() } };
      chain.push({ rev: head() + 1, ciphertext: body.ciphertext });
      return { status: 200, body: { rev: head(), deltaCount: chain.length } };
    }
    if (method === 'GET') {
      if (!base) return { status: 204 };
      const s = new URLSearchParams(q || '').get('since');
      const since = s === null ? null : (s | 0);
      const out = { rev: head(), deltas: chain.filter((x) => x.rev > (since || 0)) };
      if (since === null || since < base.rev) out.ciphertext = base.ciphertext;
      return { status: 200, body: out };
    }
    if (method === 'PUT') {
      if ((body.baseRev | 0) !== head()) return { status: 409, body: { rev: head() } };
      base = { rev: head() + 1, ciphertext: body.ciphertext }; chain.length = 0;
      return { status: 200, body: { rev: base.rev } };
    }
    return { status: 405 };
  };
}
function backend(transport, dek, engine, dir, local) {
  return createCloudBackend({ transport, crypto: sc, shopId: 's1', getDek: () => dek, sync: engine, deltaWrites: true,
    viewCache: dir ? createViewCache({ dir, shopId: 's1', crypto: sc, getDek: () => dek }) : null, getLocalSnapshot: () => local });
}

async function scenario() {
  const transport = server();
  const { keyset } = sc.createKeyset('p', { kdf: FAST_KDF });
  const dek = sc.unlockWithPassphrase('p', keyset);
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-relaunch-A-'));

  // A pushes a client at rev 1, then edits it offline (rev 2, never sent), and quits.
  const A = fresh();
  const bookA = { printLog: [], clients: [{ id: 'c1', name: 'Sara', phone: '0500' }], tombstones: [] };
  A.engine.stampChanges(bookA);
  await backend(transport, dek, A.engine, dirA, bookA).push(clone(bookA));
  A.engine.markSynced(bookA);
  bookA.clients[0].phone = '0555 (fixed here)';
  A.engine.stampChanges(bookA);
  assert.equal(bookA.clients[0].rev, 2);

  // B, another computer, edits the same client twice and sends it: rev 3.
  const B = fresh();
  const bB = backend(transport, dek, B.engine, fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-relaunch-B-')), null);
  const got = await bB.pull();
  const bookB = clone(got.store);
  B.engine.seedIndex(bookB); B.engine.markSynced(bookB);
  bookB.clients[0].name = 'Sara A.'; B.engine.stampChanges(bookB);
  bookB.clients[0].name = 'Sara Ahmed'; B.engine.stampChanges(bookB);
  assert.equal(bookB.clients[0].rev, 3);
  await bB.push(clone(bookB));

  // A RELAUNCHES: a new process (fresh engine, the index rebuilt from the book, no syncedRev)
  // and a new backend over the same persisted view.
  // The backend runs in MAIN with its own engine; the book is merged in the renderer by another.
  const mainEngine = fresh().engine;
  const A2 = fresh();
  A2.engine.seedIndex(bookA);
  const r = await backend(transport, dek, mainEngine, dirA, bookA).pull();
  return { A2, bookA, r };
}

test('after a RELAUNCH, an unsent edit overwritten by a higher rev is still reported (the persisted view gives the baseline)', async () => {
  const { A2, bookA, r } = await scenario();
  assert.equal(r.baseRevs['clients:c1'], 1, 'the server held rev 1 of it before this pull');
  const merged = A2.inbox.merge(bookA, r.store, { baseRevs: r.baseRevs });
  assert.equal(bookA.clients[0].name, 'Sara Ahmed', 'the higher rev still wins');
  const c = merged.conflicts.find((x) => x.id === 'c1');
  assert.ok(c, 'reported');
  assert.equal(c.kind, 'remote_over_local_edit');
  assert.equal(c.discarded.phone, '0555 (fixed here)', 'with the edit that is gone');
  assert.equal(A2.engine.lossesFromConflicts(merged.conflicts, bookA)[0].record.phone, '0555 (fixed here)');
});

test('the same relaunch WITHOUT the baseline says nothing: the hole this closes', async () => {
  const { A2, bookA, r } = await scenario();
  const merged = A2.inbox.merge(bookA, r.store, {});
  assert.equal((merged.conflicts || []).filter((x) => x.kind === 'remote_over_local_edit').length, 0);
});

test('the desktop wires it: the pull carries baseRevs into the merge, and the losses are kept before anything is said', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const cs = read('renderer/cloud-sync.js');
  assert.match(cs, /r\.baseRevs && typeof r\.baseRevs === 'object' \? \{ baseRevs: r\.baseRevs \} : \{\}/);
  assert.match(cs, /const losses = global\.KhaytSync\.lossesFromConflicts\(merged\.conflicts, local\);/);
  assert.ok(cs.indexOf('deps.keepLosses(losses)') < cs.indexOf("deps.onConflicts(merged.conflicts)"), 'kept before reported');
  assert.match(read('renderer/settings.js'), /keepLosses: \(losses\) => \(window\.hubAPI\.syncKeepLosses \? window\.hubAPI\.syncKeepLosses\(losses\) : null\)/);
  assert.match(read('preload.js'), /syncKeepLosses: \(losses\) => ipcRenderer\.invoke\('hub:sync-keep-losses', losses\)/);
  const main = read('main.js');
  assert.match(main, /ipcMain\.handle\('hub:sync-keep-losses'/);
  assert.match(main, /require\('\.\/lib\/sync-losses'\)\.keepLosses\(ensureDir\('sync-conflicts'\), losses, \{/);
  assert.match(main, /seal: \(s\) => \(safeStorage\.isEncryptionAvailable\(\) \? safeStorage\.encryptString\(s\) : null\)/);
  assert.doesNotMatch(main.slice(main.indexOf("'hub:sync-keep-losses'"), main.indexOf("'hub:cloud-pull'")), /encryptForDisk\(/, 'not the secret-field sealer');
  assert.match(read('mac/KhaytCore/Sources/KhaytApp/SyncSafety.swift'), /kind == "remote_over_local_edit" \|\| kind == "tie_over_local_edit" \|\| \(kind == nil && took\)/);
});

test('kept losses: only well-formed ones, the Mac\'s file name, pruned at 60 days and 200 files', () => {
  assert.equal(SL.cleanLosses('x'), null);
  const ok = { kind: 'replaced', collection: 'clients', recordId: 'c1', record: { id: 'c1' }, replacedBy: { id: 'c1' } };
  assert.deepEqual(SL.cleanLosses([ok, { ...ok, kind: 'other' }, { ...ok, collection: '__proto__' }, { ...ok, record: [] }]), [ok]);
  const now = Date.parse('2026-12-06T09:30:00.000Z');
  assert.equal(SL.fileName(now), 'sync-2026-12-06T09-30-00-000Z.json');
  const old = SL.fileName(now - 61 * 86400000);
  const recent = Array.from({ length: 205 }, (_, i) => SL.fileName(now - i * 1000));
  const drop = SL.toPrune([old, 'notes.txt', ...recent], now, recent[0]);
  assert.ok(drop.includes(old), 'older than 60 days');
  assert.equal(drop.length, 1 + 5, 'and the oldest beyond 200');
  assert.ok(!drop.includes(recent[0]) && !drop.includes('notes.txt'));
});

test('a kept loss file is SEALED WHOLE: the raw bytes on disk hold no customer field in clear, and it reads back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-losses-'));
  const { writePrivateSync } = require('../lib/private-file');
  // A stand-in keychain: AES-256-GCM under a key only this test holds (safeStorage in the app).
  const crypto = require('node:crypto');
  const key = crypto.randomBytes(32);
  const seal = (s) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key, iv); const ct = Buffer.concat([c.update(s, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]); };
  const unseal = (b) => { const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };
  const loss = { kind: 'replaced', collection: 'clients', recordId: 'c1', record: { id: 'c1', name: 'Sara Ahmed', phone: '0555123456', email: 'sara@example.test' }, replacedBy: { id: 'c1', name: 'Sara A.' } };
  const r = await SL.keepLosses(dir, [loss], { fs, path, writePrivateSync, seal, now: Date.parse('2026-12-06T09:30:00.000Z') });
  assert.deepEqual([r.ok, r.kept, r.sealed, r.file], [true, 1, true, 'sync-2026-12-06T09-30-00-000Z.json']);
  const raw = fs.readFileSync(path.join(dir, r.file));
  for (const clear of ['Sara', '0555123456', 'sara@example.test', 'clients', 'replaced']) assert.ok(!raw.includes(clear), clear + ' is not in the file in clear');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, r.file)).mode & 0o777, 0o600);
  assert.equal(SL.parse(raw, unseal).losses[0].record.phone, '0555123456', 'and it reads back with the key');
  assert.equal(SL.parse(raw, () => { throw new Error('wrong key'); }), null, 'and not without it');

  // No keychain: written as the book is (0600), and SAYS it is not sealed.
  const r2 = await SL.keepLosses(dir, [loss], { fs, path, writePrivateSync, seal: () => null, now: Date.parse('2026-12-06T09:31:00.000Z') });
  assert.equal(r2.sealed, false);
  const body = JSON.parse(fs.readFileSync(path.join(dir, r2.file), 'utf8'));
  assert.equal(body.sealed, false);
  assert.equal(SL.parse(JSON.stringify(body)).losses[0].recordId, 'c1');
});
