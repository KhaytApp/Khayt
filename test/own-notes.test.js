'use strict';
/** Copies that differ only in what Khayt or Meta noted are nobody's lost work (lib/sync.js onlyNoted; Dev Hub, Dec 24 2026). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('../lib/sync.js');
require('../lib/cloud-inbox.js');
const sync = require('../renderer/cloud-sync.js');
const { run } = require('../scripts/write-own-notes-vectors.js');
const V = require('./fixtures/own-notes-vectors.json');

test('the shared cases, each either way round', () => {
  assert.ok(V.cases.filter((c) => c.only).length >= 8 && V.cases.filter((c) => !c.only).length >= 10);
  for (const c of V.cases) assert.deepEqual(run(c), [c.only, c.only], c.why);
});

const S = globalThis.KhaytSync, clone = (x) => JSON.parse(JSON.stringify(x));
const at = (n) => `2026-12-24T0${n}:00:00.000Z`;
/** The app's sync over a book it agreed on (`agreed`), changed here (`mine`) and in the cloud (`theirs`). */
async function round(agreed, mine, theirs, more) {
  sync.stop(); S.setScope('notes-' + Math.random());
  S.seedIndex(clone(agreed)); S.markSynced(clone(agreed)); S.seedIndex(clone(mine));
  const seen = { said: [], kept: [], sent: [], state: clone(mine) };
  sync.configure(Object.assign({ retryBaseMs: 1e6, retryMaxMs: 1e6, buildSnapshot: () => Object.assign({}, seen.state), applySnapshot: (s) => { seen.state = Object.assign({}, s); }, save() {},
    pull: async () => ({ ok: true, rev: 9, store: clone(theirs) }), push: async (s) => { seen.sent.push(clone(s)); return { ok: true, rev: 10 }; },
    keepLosses: async (l) => { seen.kept.push(...l); return { ok: true, more: 0, rows: l.map((x) => x.collection + ':' + x.recordId) }; },
    onConflicts: (l) => seen.said.push(...l.filter((x) => x.kind)) }, more));
  seen.answer = await sync.pullMerge();
  return seen;
}

test('a cloud merge: what the shared cases call nobody\'s work is neither kept nor told, whichever copy wins', async () => {
  for (const c of V.cases.filter((x) => x.collection !== 'printLog')) for (const [mine, theirs] of [[3, 3], [3, 4], [5, 4]]) {
    const book = (r, rev, n) => ({ [c.collection]: [Object.assign(clone(r), { rev, updatedAt: at(n) })], tombstones: [] });
    const agreed = book(c.a, 2, 1);
    const seen = await round(agreed, book(c.a, mine, 2), book(c.b, theirs, 3));
    assert.equal(seen.answer.ok, true);
    const differs = !run(c)[0] && JSON.stringify(Object.assign({}, c.a, { rev: 0, updatedAt: 0 })) !== JSON.stringify(Object.assign({}, c.b, { rev: 0, updatedAt: 0 }));
    if (!differs) assert.deepEqual([c.why, mine, theirs, seen.said, seen.kept], [c.why, mine, theirs, [], []]);
    // The Mac says the photo mark is this computer's; the merge rule still picks one copy.
    assert.equal(seen.state[c.collection].length, 1);
  }
});

test('an edit is still kept and told beside a reading', async () => {
  const model = (rev, n, m) => ({ printFiles: [Object.assign({ id: 'PF-1', name: 'Lantern', contentHash: 'aa', coloursReader: 2, rev, updatedAt: at(n) }, m)], tombstones: [] });
  const seen = await round(model(2, 1), model(3, 2, { name: 'Lamp', photoLookedFor: 'x' }), model(4, 3));
  assert.deepEqual([seen.said.length, seen.kept.length, seen.kept[0].record.name], [1, 1, 'Lamp']);
});

test('thousands of copies that could not be kept: each is left out of the send, in one pass over the book', async () => {
  const N = 4000, ids = Array.from({ length: N }, (_, i) => 'J' + i);
  const book = (rev, n, name) => ({ printFiles: ids.map((id) => ({ id, name, rev, updatedAt: at(n) })), tombstones: [] });
  const seen = await round(book(2, 1, 'a'), book(5, 2, 'mine'), book(4, 3, 'theirs'), { keepLosses: async () => ({ ok: false }) });
  assert.equal(sync.heldRecords().length, N);
  // The list is walked a fixed number of times: counted, so that a busy machine can't fail it.
  let reads = 0;
  seen.state.printFiles = seen.state.printFiles.map((r) => new Proxy(r, { get(t, k) { if (k === 'id') reads++; return t[k]; } }));
  await sync.syncNow();
  sync.stop();
  assert.equal(seen.sent.length, 1);
  assert.deepEqual([seen.sent[0].printFiles.length, seen.sent[0].printFiles.every((r) => r.name === 'theirs')], [N, true]);
  assert.ok(reads > 0 && reads < N * 50, String(reads));
});

test('what was told is remembered for 10,000 edits, the newest ones, and read from disk once', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/settings.js'), 'utf8');
  const from = src.indexOf('const toldReplaced = {');
  let disk = null, reads = 0;
  const box = { getItem: () => { reads++; return disk; }, setItem: (_, v) => { disk = v; } };
  const make = () => new Function('localStorage', 'TOLD_REPLACED_KEY', src.slice(from, src.indexOf('\n};\n', from) + 4) + 'return toldReplaced;')(box, 'k');
  const told = make(), keys = Array.from({ length: 10050 }, (_, i) => 'k' + i);
  told.add(keys);
  for (const k of keys) told.has(k);
  assert.equal(reads, 1);
  const next = make();
  assert.deepEqual([next.has('k49'), next.has('k50'), next.has('k10049')], [false, true, true]);
  next.add(['k50']); next.add(['new']);
  assert.deepEqual([make().has('k50'), make().has('k51')], [true, false], 'said again, so it is new again');
  disk = '{broken';
  assert.equal(make().has('k50'), false);
});

test('held-back copies written at last are noted in one call', async () => {
  const book = (rev, n, name) => ({ printFiles: ['a', 'b', 'c'].map((id) => ({ id, name, rev, updatedAt: at(n) })), tombstones: [] });
  const calls = []; let full = true;
  await round(book(2, 1, 'a'), book(5, 2, 'mine'), book(4, 3, 'theirs'), { told: { has: () => false, add: (k) => calls.push(k.length) },
    keepLosses: async (l) => (full ? { ok: false } : { ok: true, more: 0, rows: l.map((x) => x.collection + ':' + x.recordId) }) });
  full = false; calls.length = 0;
  await sync.syncNow(); sync.stop();
  assert.deepEqual(calls, [3]);
});

test('two merges kept in the same millisecond are two files', async () => {
  const L = require('../lib/sync-losses.js'), os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-losses-'));
  const loss = (id) => [{ kind: 'replaced', collection: 'clients', recordId: id, record: { id } }];
  const io = { fs, path, now: Date.now(), writePrivateSync: (F, p, b) => F.writeFileSync(p, b) };
  await L.keepLosses(dir, loss('a'), io); L.keepLossesSync(dir, loss('b'), io);
  assert.equal(fs.readdirSync(dir).length, 2);
  fs.rmSync(dir, { recursive: true });
});
