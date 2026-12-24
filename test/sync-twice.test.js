'use strict';
/**
 * A replaced edit is named although the first try failed (Dev Hub, Dec 24 2026). The merge learns what the cloud
 * holds as it runs; worked out a second time after a failure, it named nothing, and a person's edit was gone
 * without a word. The Mac found it: beta.49 worked every merge out twice.
 */
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/sync.js');
require('../lib/cloud-inbox.js');
const { twice } = require('../scripts/write-sync-twice-vectors.js');
const V = require('./fixtures/sync-twice-vectors.json');
const sync = require('../renderer/cloud-sync.js');
const S = globalThis.KhaytSync, Inbox = globalThis.KhaytCloudInbox;
const clone = (o) => JSON.parse(JSON.stringify(o));
afterEach(() => sync.stop());

test('the cases say what they are for', () => assert.ok(V.cases.filter((c) => c.forgets).length >= 1 && V.cases.filter((c) => c.want.length).length >= 5));
for (const c of V.cases) test(`worked out twice: ${c.why}`, () => assert.deepEqual(twice(c), [c.want, c.want]));

test('a merge that throws leaves the book, its live lists and the memory as they were', () => {
  for (const c of V.cases) {
    twice(c);   // a scope of its own
    S.seedIndex(clone(c.synced), undefined, { fresh: true }); S.markSynced(clone(c.synced)); S.seedIndex(clone(c.book));
    const book = clone(c.book), lists = Object.assign({}, book), rows = book.printLog.slice();
    const N = globalThis.KhaytOrderNew || require('../lib/order-new.js'), real = N.dropAddedMarkers;
    const before = clone([...S.markIndex().was]);
    N.dropAddedMarkers = () => { throw new Error('broken'); };
    try { assert.throws(() => Inbox.merge(book, clone(c.server), { winnerSends: true }), /broken/); } finally { N.dropAddedMarkers = real; }
    assert.deepEqual(book, c.book, c.why);
    for (const k of Object.keys(lists)) assert.equal(book[k], lists[k], 'the same list: ' + k);
    rows.forEach((r, i) => assert.equal(book.printLog[i], r));
    assert.deepEqual(clone([...S.markIndex().was]), before);
    const named = Inbox.merge(book, clone(c.server), { winnerSends: true }).conflicts.map((x) => ({ collection: x.collection, id: x.id, kind: x.kind || 'tie' }));
    assert.deepEqual(named, c.want, c.why);
  }
});
test('the memory is put back only where it was taken: not after a reseed, not in another shop, not twice', () => {
  const c = V.cases[0];
  twice(c);
  Inbox.merge(clone(c.book), clone(c.server));
  S.seedIndex(clone(c.book));
  assert.equal(Inbox.takeBack(), false);
  Inbox.merge(clone(c.book), clone(c.server));
  assert.equal(Inbox.takeBack(), true);
  assert.equal(Inbox.takeBack(), false);
});

/** The app's sync with a step that fails once. `live`: the merge works on the window's own lists, as in the app. */
async function round(c, live, breaks) {
  sync.stop();   // what was said before is another session's
  S.setScope('app-' + Math.random());
  S.seedIndex(clone(c.synced)); S.markSynced(clone(c.synced)); S.seedIndex(clone(c.book));
  let state = clone(c.book), broken = true;
  const said = [], kept = []; let saved = 0;
  const fail = (at) => { if (breaks === at && broken) { broken = false; throw new Error('broken at ' + at); } };
  const real = S.lossesFromConflicts;
  S.lossesFromConflicts = (...a) => { fail('losses'); return real(...a); };
  sync.configure({ retryBaseMs: 1e6, retryMaxMs: 1e6,
    buildSnapshot: () => (live ? Object.assign({}, state) : clone(state)),
    applySnapshot: (s) => { fail('apply'); state = live ? Object.assign({}, s) : clone(s); }, save: () => { fail('save'); saved++; },
    pull: async () => ({ ok: true, rev: 9, store: clone(c.server) }), push: async () => ({ ok: true, rev: 10 }),
    keepLosses: async (l) => { kept.push(...l); return { ok: true }; },
    onConflicts: (l) => said.push(...l.map((x) => ({ collection: x.collection, id: x.id, kind: x.kind || 'tie' }))) });
  const log = console.error; console.error = () => {};
  try { const a = await sync.pullMerge(); const b = await sync.pullMerge(); return { a, b, said, kept, saved, state }; } finally { console.error = log; S.lossesFromConflicts = real; }
}
for (const live of [true, false]) for (const at of ['losses', 'apply', 'save']) {
  test(`the sync: a round that fails at "${at}" (${live ? 'live lists' : 'copies'}) names each edit once, and the next round saves`, async () => {
    for (const c of V.cases.filter((x) => x.want.length)) {
      const whole = await round(c, live, null);
      assert.deepEqual([c.why, whole.said], [c.why, c.want]);
      if (!whole.saved && at !== 'losses') continue;   // this book's copy won: nothing is applied or saved
      const r = await round(c, live, at);
      assert.equal(r.a.code, 'MERGE_FAILED', c.why);
      assert.equal(r.b.ok, true, c.why);
      assert.deepEqual([c.why, r.said], [c.why, c.want]);
      assert.ok(r.kept.length >= 1, 'the lost copy is on disk');
      assert.equal(r.saved, whole.saved, c.why);
      assert.deepEqual([c.why, r.state], [c.why, whole.state]);
    }
  });
}

/** The merge ran, and the step before the lost copies are written fails. An ordinary save now writes `state`. */
for (const live of [true, false]) test(`a failure before the lost copy is written leaves the person's own edit in the window (${live ? 'live lists' : 'copies'})`, async () => {
  for (const c of V.cases.filter((x) => x.want.length)) {
    sync.stop();
    const scope = 'quit-' + Math.random();
    S.setScope(scope);
    S.seedIndex(clone(c.synced)); S.markSynced(clone(c.synced)); S.seedIndex(clone(c.book));
    const memory = clone([...S.markIndex().was]);
    const state = clone(c.book), said = [], kept = []; let saved = 0;
    const real = S.lossesFromConflicts, log = console.error;
    const deps = { retryBaseMs: 1e6, retryMaxMs: 1e6, buildSnapshot: () => (live ? Object.assign({}, state) : clone(state)),
      applySnapshot: () => { saved++; }, save: () => { saved++; },
      pull: async () => ({ ok: true, rev: 9, store: clone(c.server) }), push: async () => ({ ok: true, rev: 10 }),
      keepLosses: async (l) => { kept.push(...l); return { ok: true }; },
      onConflicts: (l) => said.push(...l.map((x) => ({ collection: x.collection, id: x.id, kind: x.kind || 'tie' }))) };
    sync.configure(deps);
    S.lossesFromConflicts = () => { throw new Error('broken'); }; console.error = () => {};
    try { for (let i = 0; i < 2; i++) assert.equal((await sync.pullMerge()).code, 'MERGE_FAILED'); } finally { S.lossesFromConflicts = real; console.error = log; }
    assert.deepEqual([state, said, kept, saved], [c.book, [], [], 0], c.why);
    assert.deepEqual(clone([...S.markIndex().was]), memory, c.why);
    // Quit and opened again: nothing of the failed round is remembered, and the edit is still named and kept.
    sync.stop(); sync.configure(deps);
    assert.equal((await sync.pullMerge()).ok, true, c.why);
    assert.deepEqual([c.why, said], [c.why, c.want]);
    assert.ok(kept.length >= 1, c.why);
  }
});
test('what a person types while the lost copy is being written is not taken back', async () => {
  const c = V.cases.find((x) => x.want.length);
  sync.stop(); S.setScope('typed-' + Math.random());
  S.seedIndex(clone(c.synced)); S.markSynced(clone(c.synced)); S.seedIndex(clone(c.book));
  const state = clone(c.book), log = console.error;
  state.clients = state.clients || [];
  sync.configure({ retryBaseMs: 1e6, retryMaxMs: 1e6, buildSnapshot: () => Object.assign({}, state), applySnapshot: () => { throw new Error('broken'); }, save() {},
    pull: async () => ({ ok: true, rev: 9, store: clone(c.server) }), push: async () => ({ ok: true, rev: 10 }), onConflicts() {},
    keepLosses: async () => { state.clients.push({ id: 'typed', nameEn: 'New' }); return { ok: true }; } });
  console.error = () => {};
  try { await sync.pullMerge(); } finally { console.error = log; }
  assert.ok(state.clients.some((x) => x.id === 'typed'));
});

test('a failure is put back in the same moment: what waits on a promise at that instant stays', async () => {
  const c = V.cases.find((x) => x.want.length && x.book.printLog);
  sync.stop(); S.setScope('instant-' + Math.random());
  S.seedIndex(clone(c.synced)); S.markSynced(clone(c.synced)); S.seedIndex(clone(c.book));
  const state = clone(c.book), real = S.lossesFromConflicts, log = console.error;
  S.lossesFromConflicts = () => {
    Promise.resolve().then(() => state.printLog.push({ id: 'typed', rev: 1 }));   // runs before anything that awaits the merge
    throw new Error('broken');
  };
  console.error = () => {};
  sync.configure({ retryBaseMs: 1e6, retryMaxMs: 1e6, buildSnapshot: () => Object.assign({}, state), applySnapshot() {}, save() {},
    pull: async () => ({ ok: true, rev: 9, store: clone(c.server) }), push: async () => ({ ok: true, rev: 10 }), keepLosses: async () => ({ ok: true }) });
  try { assert.equal((await sync.pullMerge()).code, 'MERGE_FAILED'); } finally { S.lossesFromConflicts = real; console.error = log; }
  assert.deepEqual(state.printLog, c.book.printLog.concat([{ id: 'typed', rev: 1 }]));
});
