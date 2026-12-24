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
    const r = await b.pull();
    const vc = createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek });
    assert.equal(vc.load(), null, 'not kept before the book is saved');
    assert.equal(vc.loadBaseline(), null);
    assert.equal(b.commitView(r.pullId + 1), false, 'another pull\'s id commits nothing');
    assert.equal(b.commitView(r.pullId), true);
    assert.equal(vc.load().rev, 5, 'kept once committed');
    assert.deepEqual(vc.loadBaseline(), { 'clients:C1': 3 });
    assert.equal(b.commitView(r.pullId), false, 'nothing pending: a second commit is a no-op');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(a) with NO view (missing or refused), the kept baseline still says what an overwrite took', async () => {
  const dir = tmp('baseline');
  try {
    const server = blobServer({ clients: [{ id: 'C1', rev: 3, name: 'A' }] }, 5);
    const first = backend(server, dir);
    first.commitView((await first.pull()).pullId);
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
    first.commitView((await first.pull()).pullId);                                   // book saved after pull 1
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
    first.commitView((await first.pull()).pullId);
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
    let distrusted = 0;
    const b = createCloudBackend({
      transport: (req) => server.handle(req), crypto: sc, shopId: 'S1', getDek: () => dek, sync: engine(), deltaWrites: false,
      viewCache: { load: () => null, clear() {}, save: () => false, loadBaseline: () => null, saveBaseline: () => new Error('disk full'), distrustBaseline: () => { distrusted++; } },
      getLocalSnapshot: () => null, log: { warn: (...a) => said.push(a.join(' ')) },
    });
    b.commitView((await b.pull()).pullId);
    assert.equal(distrusted, 1, 'the stale baseline is marked untrusted');
    assert.equal(said.length, 2, said.join(' | '));
    assert.match(said[0], /server view could not be kept/);
    assert.match(said[1], /baseline could not be kept on disk; overwrites are not reported until it is: disk full/);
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
    assert.match(src, /if \(answer && answer\.more > 0 && typeof deps\.onLossesOverflow === 'function'\) \{ try \{ deps\.onLossesOverflow\(answer\.more\); \}/);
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

test('the window: commit after the save landed, discard when it did not; Restore commits or forgets its own pull', () => {
  const st = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.js'), 'utf8');
  const fn = st.slice(st.indexOf('async function commitOrDiscardPull('), st.indexOf('\n}\n', st.indexOf('async function commitOrDiscardPull(')));
  assert.match(fn, /const saved = await flushSave\(\);\s*if \(saved === true\) await window\.hubAPI\.cloudCommitView\?\.\(pullId\);\s*else await window\.hubAPI\.cloudDiscardPull\?\.\(pullId\);/);
  const restore = st.slice(st.indexOf("#btnCloudRestore')?.addEventListener"), st.indexOf("#btnCloudRestore')?.addEventListener") + 3200);
  assert.match(restore, /if \(!ok\) \{ await forget\(\); return; \}/, 'a cancelled Restore forgets its pull');
  // Since #3078 main writes the restored book in its chain and answers after it is on disk, so the view
  // is kept by id once that answer is a book; never flushSave, which would write the window's copy.
  assert.match(restore, /const data = await restoreThroughMain\([^\n]*\n\s*if \(!data\) \{ await forget\(\); return; \}/, 'a restore main refused forgets its pull');
  assert.match(restore, /await window\.hubAPI\.cloudCommitView\?\.\(r\.pullId\);\s*committed = true;/, 'a written Restore keeps it');
  assert.match(restore, /catch \(e\) \{\s*console\.error\('cloud restore:', e\);\s*if \(!committed\) await forget\(\);/);
  assert.doesNotMatch(restore.slice(0, restore.indexOf('catch (e)')), /\bsaveAll\(\)|commitOrDiscardPull/, 'the window never saves its own copy of a restore');
  const cs = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cloud-sync.js'), 'utf8');
  assert.match(cs, /if \(!merged\.applied && !merged\.removed && !merged\.recorded && !\(merged\.resend \|\| \[\]\)\.length\) \{ owed = null; return \{ ok: true, rev: r\.rev, merged, unchanged: true \}; \}/, 'an unchanged pull neither saves nor commits');
  assert.match(cs, /deps\.save\(\);\s*owed = null;\s*await commitView\(r\.pullId\);/);
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /if \(_flushedForQuit\) return \{ ok: false, skipped: 'quit-flush-already-completed' \};/, 'nothing written is not ok');
  assert.match(main, /ipcMain\.handle\('hub:cloud-discard-pull'/);
  const as = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-state.js'), 'utf8');
  assert.match(as, /if \(res && res\.ok === false && res\.skipped\) return false;/, 'not landed, and not shown as a failure');
});

/* ── #3091 review: one pull, one commit ─────────────────────────────────────────── */

/** A server that takes pushes (blob PUT) and serves its store, its rev moving with each. */
function liveServer(store, rev) {
  let cur = { store, rev };
  return {
    peer(s) { cur = { store: s, rev: cur.rev + 1 }; },
    async handle({ method, body }) {
      if (method === 'GET') return { status: 200, body: { rev: cur.rev, ciphertext: sc.encryptStore(cur.store, dek), deltas: [] } };
      if (method === 'PUT') {
        if ((body.baseRev | 0) !== cur.rev) return { status: 409, body: { rev: cur.rev } };
        cur = { store: sc.decryptStore(body.ciphertext, dek), rev: cur.rev + 1 };
        return { status: 200, body: { rev: cur.rev } };
      }
      return { status: 405 };
    },
  };
}

test('THE REVIEW\'S REPRO: an uncommitted pull no longer stops later pushes from being kept', async () => {
  const dir = tmp('repro');
  try {
    const server = liveServer({ clients: [{ id: 'C1', rev: 1, name: 'A' }] }, 1);
    const b = backend(server, dir);
    b.commitView((await b.pull()).pullId);                             // rev 1, kept
    await b.pull();                                                    // a pull nobody commits (a cancelled Restore)
    const pushed = await b.push({ clients: [{ id: 'C1', rev: 2, name: 'A, edited here' }], tombstones: [] });
    assert.equal(pushed.conflict, false);                              // rev 2 on the server
    // Relaunch; a peer sends rev 3 of the record.
    server.peer({ clients: [{ id: 'C1', rev: 3, name: 'A, edited elsewhere' }] });
    fs.unlinkSync(createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }).file);   // and the view is gone: the baseline speaks
    const r = await backend(server, dir).pull();
    assert.deepEqual(r.baseRevs, { 'clients:C1': 2 }, 'the push was kept: rev 2, not the stale rev 1');
    // Judged against it, the book's own rev 2 is not "unsent": no false loss.
    const S = engine();
    const local = { clients: [{ id: 'C1', rev: 2, name: 'A, edited here' }], tombstones: [] };
    const res = S.applyDeltas(local, S.extractDeltas(r.store, { rev: 0, ts: '' }), { baseRevs: r.baseRevs });
    assert.deepEqual(res.conflicts, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('discardPull puts the backend back: the next pull asks for the same changes again', async () => {
  const dir = tmp('discard');
  try {
    const server = liveServer({ clients: [{ id: 'C1', rev: 1 }] }, 1);
    const b = backend(server, dir);
    b.commitView((await b.pull()).pullId);
    server.peer({ clients: [{ id: 'C1', rev: 2, name: 'new' }] });
    const r2 = await b.pull();
    assert.equal(b.serverRev(), 2);
    assert.equal(b.discardPull(r2.pullId + 1), false, 'only its own id');
    assert.equal(b.discardPull(r2.pullId), true);
    assert.equal(b.serverRev(), 1, 'back to before that pull');
    const vc = createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek });
    assert.equal(vc.load().rev, 1, 'nothing of the forgotten pull was kept');
    const r3 = await b.pull();
    assert.deepEqual(r3.baseRevs, { 'clients:C1': 1 }, 'judged again against what the book took');
    assert.equal(b.commitView(r3.pullId), true);
    assert.equal(vc.load().rev, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('overlapping pulls: only the latest pull\'s commit keeps the view; the earlier one\'s discard is a no-op', async () => {
  const dir = tmp('overlap');
  try {
    const server = liveServer({ clients: [{ id: 'C1', rev: 1 }] }, 1);
    const b = backend(server, dir);
    const restorePull = await b.pull();                 // Restore asks first ...
    const syncPull = await b.pull();                    // ... and an auto-sync pull lands meanwhile
    assert.equal(b.commitView(restorePull.pullId), false, 'the older pull cannot commit the newer view');
    assert.equal(b.discardPull(restorePull.pullId), false, 'nor discard it');
    assert.equal(b.commitView(syncPull.pullId), true);
    assert.equal(createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }).load().rev, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a baseline marked untrusted is not loaded at the next launch, until a good write clears it', async () => {
  const dir = tmp('untrusted');
  try {
    const vc = createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek });
    assert.equal(vc.saveBaseline({ 'clients:C1': 3 }), true);
    vc.distrustBaseline();
    assert.equal(vc.loadBaseline(), null, 'older than the book: not judged against');
    assert.equal(vc.saveBaseline({ 'clients:C1': 4 }), true);
    assert.deepEqual(vc.loadBaseline(), { 'clients:C1': 4 }, 'a good write trusts it again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two pulls left pending (an unchanged merge commits nothing): a discard goes back to before the FIRST', async () => {
  const dir = tmp('twopending');
  try {
    const server = liveServer({ clients: [{ id: 'C1', rev: 1 }] }, 1);
    const b = backend(server, dir);
    b.commitView((await b.pull()).pullId);                 // rev 1, kept
    server.peer({ clients: [{ id: 'C1', rev: 2 }] });
    await b.pull();                                         // rev 2: merged unchanged, never committed
    server.peer({ clients: [{ id: 'C1', rev: 3 }] });
    const r3 = await b.pull();                              // rev 3: its save fails
    assert.equal(b.discardPull(r3.pullId), true);
    assert.equal(b.serverRev(), 1, 'back to the last view a saved book took, so nothing is skipped');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** A delta-capable server: a base blob plus an ordered chain; ?since= answers the newer deltas only. */
function chainServer(store) {
  let base = { rev: 1, ciphertext: sc.encryptStore(store, dek) };
  let chain = [];
  const head = () => (chain.length ? chain[chain.length - 1].rev : base.rev);
  return {
    peerBlob(s) { base = { rev: head() + 1, ciphertext: sc.encryptStore(s, dek) }; chain = []; },
    async handle({ method, path: p, body }) {
      const [route, q] = String(p).split('?');
      if (/\/deltas$/.test(route) && method === 'POST') {
        if ((body.baseRev | 0) !== head()) return { status: 409, body: { rev: head() } };
        chain.push({ rev: head() + 1, ciphertext: body.ciphertext });
        return { status: 200, body: { rev: head(), deltaCount: chain.length } };
      }
      if (method === 'GET') {
        const since = new URLSearchParams(q || '').get('since');
        const s = since === null ? null : Number(since);
        const out = { rev: head(), deltas: chain.filter((d) => d.rev > (s || 0)) };
        if (s === null || s < base.rev) out.ciphertext = base.ciphertext;
        return { status: 200, body: out };
      }
      return { status: 405 };
    },
  };
}

test('RE-CHECK REPRO: a push while a pulled copy is NOT merged (Restore dialog open) does not keep that copy as the view', async () => {
  const dir = tmp('dialog');
  try {
    const server = chainServer({ clients: [{ id: 'c1', rev: 1, name: 'A' }, { id: 'c2', rev: 1, name: 'B' }] });
    const b = createCloudBackend({
      transport: (req) => server.handle(req), crypto: sc, shopId: 'S1', getDek: () => dek, sync: engine(), deltaWrites: true,
      viewCache: createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }), getLocalSnapshot: () => null,
    });
    b.commitView((await b.pull()).pullId);                                       // rev 1, kept
    server.peerBlob({ clients: [{ id: 'c1', rev: 5, name: 'A, elsewhere' }, { id: 'c2', rev: 1, name: 'B' }] });
    await b.pull();                                                              // Restore pulled c1@5 ... the dialog stays open
    // ... and an unrelated edit of c2 is pushed in the background, from the book that still has c1@1.
    const r = await b.push({ clients: [{ id: 'c1', rev: 1, name: 'A' }, { id: 'c2', rev: 2, name: 'B, edited here' }], tombstones: [] });
    assert.equal(r.conflict, false);
    const vc = createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek });
    assert.equal(vc.load().rev, 1, 'the view ahead of the book is not kept');
    const bl = vc.loadBaseline();
    assert.equal(bl['clients:c2'], 2, 'what the push sent is in the baseline');
    assert.notEqual(bl['clients:c1'], 5, 'c1 is not marked as the server\'s rev 5: the book never took it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an unchanged merge then a push with nothing to send keeps the view (an idle device does not re-pull every launch)', async () => {
  const dir = tmp('idle');
  try {
    const server = chainServer({ clients: [{ id: 'c1', rev: 1 }] });
    const b = createCloudBackend({
      transport: (req) => server.handle(req), crypto: sc, shopId: 'S1', getDek: () => dek, sync: engine(), deltaWrites: true,
      viewCache: createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }), getLocalSnapshot: () => null,
    });
    await b.pull();                                                              // merged unchanged: never committed
    const r = await b.push({ clients: [{ id: 'c1', rev: 1 }], tombstones: [] });
    assert.equal(r.noop, true);
    assert.equal(createViewCache({ dir, shopId: 'S1', crypto: sc, getDek: () => dek }).load().rev, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
