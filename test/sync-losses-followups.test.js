'use strict';
// The #3071 review follow-ups (Dev Hub, Dec 6):
//  (a) a pulled view is kept on disk only after the book it was merged into is SAVED, and a baseline
//      of the server's revs is kept apart from it, so a missing or refused view still says what an
//      overwrite took;
//  (b) a record with no numeric rev gets a baseline (0);
//  (c) a view that cannot be kept is said, not swallowed;
//  (d) losses past 500 in one merge are counted and said;
//  (f) another device's edit refused by a delete made here is named for what it is.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sc = require('../lib/sync-crypto.js');
const { createCloudBackend } = require('../lib/cloud-backend.js');
const { createViewCache } = require('../lib/cloud-view-cache.js');
const SL = require('../lib/sync-losses.js');

const ENGINE = path.join(__dirname, '..', 'lib', 'sync.js');
const engine = () => { delete require.cache[require.resolve(ENGINE)]; return require(ENGINE); };
const dek = sc.unlockWithPassphrase('p', sc.createKeyset('p', { kdf: { algo: 'scrypt', N: 1024, r: 8, p: 1, keyLen: 32 } }).keyset);
const tmp = (t) => fs.mkdtempSync(path.join(os.tmpdir(), `khayt-losses-${t}-`));

/** A server holding one blob (no chain): GET answers it whole, rev `rev`. */
function blobServer(store, rev) {
  let cur = { store, rev };
  return {
    set(s, r) { cur = { store: s, rev: r }; },
    async handle({ method }) {
      if (method === 'GET') return { status: 200, body: { rev: cur.rev, ciphertext: sc.encryptStore(cur.store, dek), deltas: [] } };
      if (method === 'PUT') { cur = { store: cur.store, rev: cur.rev + 1 }; return { status: 200, body: { rev: cur.rev } }; }
      return { status: 405 };
    },
  };
}
function backend(server, dir, log) {
  return createCloudBackend({
    transport: (req) => server.handle(req), crypto: sc, shopId: 'S1', getDek: () => dek, sync: engine(), deltaWrites: false,
    viewCache: dir ? createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }) : null,
    getLocalSnapshot: () => null, log,
  });
}

test('(a) the pulled view is kept on disk only after commitView (the book was saved)', async () => {
  const dir = tmp('commit');
  try {
    const server = blobServer({ clients: [{ id: 'C1', rev: 3, name: 'A' }] }, 5);
    const b = backend(server, dir);
    await b.pull();
    const vc = createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek });
    assert.equal(vc.load(), null, 'not kept before the book is saved');
    assert.equal(vc.loadBaseline(), null);
    assert.equal(b.commitView(), true);
    assert.equal(vc.load().rev, 5, 'kept once committed');
    assert.deepEqual(vc.loadBaseline(), { 'clients:C1': 3 });
    assert.equal(b.commitView(), false, 'nothing pending: a second commit is a no-op');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(a) with NO view (missing or refused), the kept baseline still says what an overwrite took', async () => {
  const dir = tmp('baseline');
  try {
    const server = blobServer({ clients: [{ id: 'C1', rev: 3, name: 'A' }] }, 5);
    const first = backend(server, dir);
    await first.pull();
    first.commitView();
    // The view is lost (deleted, corrupt, or refused at the next launch); the baseline is not.
    fs.unlinkSync(createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }).file);
    server.set({ clients: [{ id: 'C1', rev: 6, name: 'B (another device)' }] }, 9);
    const relaunch = backend(server, dir);
    const r = await relaunch.pull();
    assert.deepEqual(r.baseRevs, { 'clients:C1': 3 }, 'the server held rev 3 before this pull');
    // And the merge reports the overwrite of the edit this book made since (rev 4 > 3).
    const S = engine();
    const local = { clients: [{ id: 'C1', rev: 4, name: 'A (edited here, not sent)' }], tombstones: [] };
    const res = S.applyDeltas(local, S.extractDeltas(r.store, { rev: 0, ts: '' }), { baseRevs: r.baseRevs });
    assert.deepEqual(res.conflicts.map((c) => [c.kind, c.syncedRev]), [['remote_over_local_edit', 3]]);
    assert.equal(S.lossesFromConflicts(res.conflicts, local)[0].record.name, 'A (edited here, not sent)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(a) a quit before the save: the next launch judges against the view BEFORE that pull', async () => {
  const dir = tmp('quit');
  try {
    const server = blobServer({ clients: [{ id: 'C1', rev: 3, name: 'A' }] }, 5);
    const first = backend(server, dir);
    await first.pull();
    first.commitView();                                   // book saved after pull 1
    server.set({ clients: [{ id: 'C1', rev: 6, name: 'B' }] }, 9);
    await backend(server, dir).pull();                    // pull 2 ... and the app quits before saving
    const relaunch = backend(server, dir);
    const r = await relaunch.pull();
    assert.deepEqual(r.baseRevs, { 'clients:C1': 3 }, 'not rev 6: the book never saw pull 2');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(b) a record with no numeric rev on the server gets a baseline of 0', async () => {
  const dir = tmp('norev');
  try {
    const server = blobServer({ clients: [{ id: 'C1', name: 'no rev' }] }, 5);
    const first = backend(server, dir);
    await first.pull();
    first.commitView();
    server.set({ clients: [{ id: 'C1', rev: 2, name: 'now with one' }] }, 9);
    fs.unlinkSync(createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }).file);
    const r = await backend(server, dir).pull();
    assert.deepEqual(r.baseRevs, { 'clients:C1': 0 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(c) a view that cannot be kept is said', async () => {
  const dir = tmp('readonly');
  const said = [];
  try {
    const server = blobServer({ clients: [{ id: 'C1', rev: 3 }] }, 5);
    const b = createCloudBackend({
      transport: (req) => server.handle(req), crypto: sc, shopId: 'S1', getDek: () => dek, sync: engine(), deltaWrites: false,
      viewCache: { load: () => null, clear() {}, save: () => false, loadBaseline: () => null, saveBaseline: () => new Error('disk full') },
      getLocalSnapshot: () => null, log: { warn: (...a) => said.push(a.join(' ')) },
    });
    await b.pull();
    b.commitView();
    assert.equal(said.length, 2, said.join(' | '));
    assert.match(said[0], /server view could not be kept/);
    assert.match(said[1], /baseline could not be kept on disk: disk full/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(d) losses past 500 are counted, kept in the file, and said', async () => {
  const dir = tmp('more');
  try {
    const losses = Array.from({ length: 503 }, (_, i) => ({ kind: 'replaced', collection: 'clients', recordId: 'C' + i, record: { id: 'C' + i } }));
    const r = await SL.keepLosses(dir, losses, { fs, path, writePrivateSync: (f, p, b) => f.writeFileSync(p, b, { mode: 0o600 }), seal: null, now: Date.UTC(2026, 11, 6) });
    assert.equal(r.kept, 500);
    assert.equal(r.more, 3);
    const back = SL.parse(fs.readFileSync(path.join(dir, r.file), 'utf8'), null);
    assert.equal(back.more, 3);
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cloud-sync.js'), 'utf8');
    assert.match(src, /if \(kept && kept\.more > 0 && typeof deps\.onLossesOverflow === 'function'\) deps\.onLossesOverflow\(kept\.more\);/);
    for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
      assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', `${lang}.js`), 'utf8'), /"sync\.losses_more": "[^"]*\{n\}/, lang);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(f) another device\'s edit refused by a delete here is `edit_refused`, not `removed`', () => {
  const S = engine();
  const local = { clients: [], tombstones: [{ collection: 'clients', id: 'C1', rev: 2, deletedAt: '2026-12-01T00:00:00.000Z' }] };
  const res = S.applyDeltas(local, { deltas: [{ collection: 'clients', record: { id: 'C1', rev: 5, name: 'edited elsewhere' } }], tombstones: [] });
  const losses = S.lossesFromConflicts(res.conflicts, local);
  assert.deepEqual(losses.map((l) => [l.kind, l.record.name]), [['edit_refused', 'edited elsewhere']]);
  // A record of THIS book removed by a delete made elsewhere is still `removed`.
  const mine = { clients: [{ id: 'C2', rev: 5, name: 'mine' }], tombstones: [] };
  const r2 = S.applyDeltas(mine, { deltas: [], tombstones: [{ collection: 'clients', id: 'C2', rev: 3 }] });
  assert.deepEqual(S.lossesFromConflicts(r2.conflicts, mine).map((l) => l.kind), ['removed']);
  assert.ok(SL.cleanLosses([{ kind: 'edit_refused', collection: 'clients', recordId: 'C1', record: { id: 'C1' } }]).length === 1, 'kept on disk');
});

test('the window commits the view only after its save landed', () => {
  const st = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.js'), 'utf8');
  assert.match(st, /commitView: async \(\) => \{\s*const saved = await flushSave\(\);\s*if \(saved !== false && window\.hubAPI\.cloudCommitView\) await window\.hubAPI\.cloudCommitView\(\);/);
  const cs = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cloud-sync.js'), 'utf8');
  assert.match(cs, /deps\.save\(\);\s*await commitView\(\);/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), /ipcMain\.handle\('hub:cloud-commit-view'/);
});

test('(a) a push between the pull and its commit does not keep the uncommitted view either', async () => {
  const dir = tmp('push');
  try {
    const server = blobServer({ clients: [{ id: 'C1', rev: 3 }] }, 5);
    const b = backend(server, dir);
    await b.pull();
    const r = await b.push({ clients: [{ id: 'C1', rev: 3 }], tombstones: [] });
    assert.equal(r.conflict, false);
    const vc = createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek });
    assert.equal(vc.load(), null, 'still waiting for the book to be saved');
    b.commitView();
    assert.equal(vc.load().rev, 6, 'kept with the push it now includes');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
