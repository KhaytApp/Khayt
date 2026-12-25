/**
 * Stage C auto-sync controller (renderer/cloud-sync.js). Drives the controller
 * with injected fake push/pull/snapshot deps (no IPC, no DOM) so the conflict
 * merge, single-flight, and status transitions are deterministic.
 */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

require('../lib/sync.js');          // defines globalThis.KhaytSync (merge engine)
require('../lib/cloud-inbox.js');   // defines globalThis.KhaytCloudInbox (the merge rule)
const sync = require('../renderer/cloud-sync.js'); // defines globalThis.KhaytCloudSync

const clone = (o) => JSON.parse(JSON.stringify(o));

beforeEach(() => sync.stop()); // reset module-level state between tests

function makeDeps(overrides = {}) {
  let state = overrides.initialState || { clients: [{ id: 'c1', name: 'Local', rev: 2, updatedAt: 'a' }], tombstones: [] };
  const calls = { push: 0, pull: 0, saved: 0 };
  const deps = {
    debounceMs: 5,
    appendOnly: overrides.appendOnly || [],
    buildSnapshot: () => clone(state),
    applySnapshot: (s) => { state = clone(s); },
    save: () => { calls.saved++; },
    pull: overrides.pull || (async () => { calls.pull++; return { ok: true, store: null, rev: 0 }; }),
    push: overrides.push || (async () => { calls.push++; return { ok: true, rev: 1 }; }),
  };
  return { deps, calls, getState: () => state };
}

test('happy path: push succeeds → status synced', async () => {
  const { deps } = makeDeps();
  sync.configure(deps);
  const r = await sync.syncNow();
  assert.equal(r.ok, true);
  assert.equal(r.rev, 1);
  assert.equal(sync.status(), 'synced');
});

test('conflict resolves via pull → LWW merge → re-push (server-newer wins, new record added, local-newer kept)', async () => {
  let pushCalls = 0;
  const serverStore = {
    clients: [
      { id: 'c1', name: 'Server', rev: 3, updatedAt: 'b' }, // higher rev than local c1 (rev2) → wins
      { id: 'c2', name: 'NewFromServer', rev: 1, updatedAt: 'b' }, // not local → added
      { id: 'c3', name: 'ServerOld', rev: 1, updatedAt: 'b' }, // lower rev than local c3 → local kept
    ],
    tombstones: [],
  };
  const { deps, calls, getState } = makeDeps({
    initialState: {
      clients: [
        { id: 'c1', name: 'Local', rev: 2, updatedAt: 'a' },
        { id: 'c3', name: 'LocalNew', rev: 5, updatedAt: 'z' },
      ],
      tombstones: [],
    },
    pull: async () => { calls.pull++; return { ok: true, store: clone(serverStore), rev: 9 }; },
    push: async () => { pushCalls++; return pushCalls === 1 ? { conflict: true, rev: 9 } : { ok: true, rev: 10 }; },
  });
  sync.configure(deps);
  const r = await sync.syncNow();

  assert.equal(r.ok, true, 'final push succeeds after merge');
  assert.equal(pushCalls, 2, 'pushed once, hit conflict, pushed again');
  assert.equal(calls.pull, 1, 'pulled once to resolve');
  const st = getState();
  assert.equal(st.clients.find((c) => c.id === 'c1').name, 'Server', 'server rev3 overwrote local rev2');
  assert.ok(st.clients.find((c) => c.id === 'c2'), 'server-only record added');
  assert.equal(st.clients.find((c) => c.id === 'c3').name, 'LocalNew', 'local rev5 kept over server rev1');
});

test('append-only collections are never overwritten on merge', async () => {
  let pushCalls = 0;
  const serverStore = { loyaltyLedger: [{ id: 'L1', pts: 999, rev: 9, updatedAt: 'b' }], tombstones: [] };
  const { deps, getState } = makeDeps({
    appendOnly: ['loyaltyLedger'],
    initialState: { loyaltyLedger: [{ id: 'L1', pts: 10, rev: 1, updatedAt: 'a' }], tombstones: [] },
    pull: async () => ({ ok: true, store: clone(serverStore), rev: 9 }),
    push: async () => { pushCalls++; return pushCalls === 1 ? { conflict: true, rev: 9 } : { ok: true, rev: 10 }; },
  });
  sync.configure(deps);
  await sync.syncNow();
  assert.equal(getState().loyaltyLedger.find((r) => r.id === 'L1').pts, 10, 'existing ledger row not overwritten');
});

test('server tombstone removes a local record on merge', async () => {
  let pushCalls = 0;
  const serverStore = { clients: [], tombstones: [{ id: 'c1', collection: 'clients', deletedAt: 'b' }] };
  const { deps, getState } = makeDeps({
    pull: async () => ({ ok: true, store: clone(serverStore), rev: 9 }),
    push: async () => { pushCalls++; return pushCalls === 1 ? { conflict: true, rev: 9 } : { ok: true, rev: 10 }; },
  });
  sync.configure(deps);
  await sync.syncNow();
  assert.equal(getState().clients.find((c) => c.id === 'c1'), undefined, 'tombstoned record removed locally');
});

test('locked push → status locked, no throw', async () => {
  const { deps } = makeDeps({ push: async () => ({ ok: false, error: 'locked' }) });
  sync.configure(deps);
  const r = await sync.syncNow();
  assert.equal(r.error, 'locked');
  assert.equal(sync.status(), 'locked');
});

test('single-flight: a second syncNow while one is in flight is rejected, then coalesced', async () => {
  let resolvePush;
  const { deps, calls } = makeDeps({ push: () => new Promise((res) => { resolvePush = res; }) });
  sync.configure(deps);
  const p1 = sync.syncNow();                 // starts, awaits push
  const p2 = await sync.syncNow();           // in-flight → rejected
  assert.equal(p2.error, 'in-flight');
  resolvePush({ ok: true, rev: 1 });
  const r1 = await p1;
  assert.equal(r1.ok, true);
});

test('pullMerge with empty server → ok+empty, no apply', async () => {
  const { deps, calls } = makeDeps({ pull: async () => ({ ok: true, store: null, rev: 0 }) });
  sync.configure(deps);
  const r = await sync.pullMerge();
  assert.equal(r.ok, true);
  assert.equal(r.empty, true);
  assert.equal(calls.saved, 0, 'nothing saved when server is empty');
});

test('stop() turns it off; scheduleSync after stop is a no-op', async () => {
  const { deps, calls } = makeDeps();
  sync.configure(deps);
  sync.stop();
  assert.equal(sync.status(), 'off');
  sync.scheduleSync();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.push, 0, 'no push after stop');
});

test('onStatus listener receives transitions', async () => {
  const { deps } = makeDeps();
  const seen = [];
  const off = sync.onStatus((s) => seen.push(s));
  sync.configure(deps);
  await sync.syncNow();
  off();
  assert.ok(seen.includes('syncing'));
  assert.ok(seen.includes('synced'));
});

test('offline failure → status offline + auto-retry that succeeds when back online', async () => {
  let attempts = 0;
  const { deps, calls } = makeDeps({
    push: async () => { attempts++; if (attempts === 1) throw new Error('network down'); return { ok: true, rev: 7 }; },
  });
  deps.retryBaseMs = 10; // fast backoff for the test
  sync.configure(deps);
  const r = await sync.syncNow();
  assert.equal(r.ok, false, 'first push fails offline');
  assert.equal(sync.status(), 'offline');
  // the controller scheduled an automatic retry; wait for it
  await new Promise((res) => setTimeout(res, 40));
  assert.equal(attempts, 2, 'auto-retried after backoff');
  assert.equal(sync.status(), 'synced', 'retry succeeded once connectivity returned');
});

test('flush() retries immediately and resets backoff', async () => {
  let attempts = 0;
  const { deps } = makeDeps({
    push: async () => { attempts++; if (attempts === 1) throw new Error('offline'); return { ok: true, rev: 3 }; },
  });
  deps.retryBaseMs = 60_000; // long, so only an explicit flush would retry in time
  sync.configure(deps);
  await sync.syncNow();
  assert.equal(sync.status(), 'offline');
  const r = await sync.flush(); // e.g. the window 'online' event
  assert.equal(r.ok, true);
  assert.equal(attempts, 2);
  assert.equal(sync.status(), 'synced');
});

test('a fresh edit supersedes the pending retry (no double-push)', async () => {
  let attempts = 0;
  const { deps } = makeDeps({
    push: async () => { attempts++; if (attempts === 1) throw new Error('offline'); return { ok: true, rev: 1 }; },
  });
  deps.retryBaseMs = 10; deps.debounceMs = 5;
  sync.configure(deps);
  await sync.syncNow();          // attempt 1 fails → retry scheduled (~10ms)
  sync.scheduleSync();           // a new edit arrives → supersedes the retry (~5ms)
  await new Promise((res) => setTimeout(res, 40));
  assert.equal(attempts, 2, 'exactly one more push, not two');
  assert.equal(sync.status(), 'synced');
});

test('onConflicts fires when a synced delete discards a local edit', async () => {
  // Local has c1 edited to rev 5. The server's snapshot deleted c1 (tombstone at
  // rev 2). Delete wins — but the host must be told the local edit was dropped.
  let pushCalls = 0;
  const seen = [];
  const serverStore = { clients: [], tombstones: [{ collection: 'clients', id: 'c1', rev: 2 }] };
  const { deps } = makeDeps({
    initialState: { clients: [{ id: 'c1', name: 'Edited Locally', rev: 5, updatedAt: 'z' }], tombstones: [] },
    pull: async () => ({ ok: true, store: clone(serverStore), rev: 9 }),
    push: async () => { pushCalls++; return pushCalls === 1 ? { conflict: true, rev: 9 } : { ok: true, rev: 10 }; },
  });
  deps.onConflicts = (c) => seen.push(...c);
  sync.configure(deps);
  await sync.syncNow();

  const discarded = seen.filter((c) => c.kind === 'delete_over_edit');
  assert.equal(discarded.length, 1, 'the discarded edit was surfaced to the host');
  assert.equal(discarded[0].id, 'c1');
  assert.equal(discarded[0].discarded.name, 'Edited Locally', 'the lost record is handed over');
});

test('onConflicts is not called when a merge discards nothing', async () => {
  let called = false;
  const { deps } = makeDeps({
    pull: async () => ({ ok: true, store: { clients: [{ id: 'c2', name: 'Server', rev: 1 }], tombstones: [] }, rev: 9 }),
    push: async () => ({ ok: true, rev: 1 }),
  });
  deps.onConflicts = () => { called = true; };
  sync.configure(deps);
  await sync.syncNow();
  assert.equal(called, false);
});

/**
 * A delete made here must survive a pull that predates it.
 *
 * pullMerge() runs on unlock, on launch, and inside 409 conflict resolution. If
 * the shop deleted a record and the server has not learned about it yet, the
 * server's copy arrives as an ordinary unseen-record delta — and the merge used
 * to push it straight back into local state, where the following save persisted
 * it. From the shop's side: "I deleted that client and it came back."
 *
 * The engine already refused to let a stale delta undo a delete, but only for
 * tombstones travelling IN the payload, never the ones the target already held.
 * Two devices make it easy to hit: A deletes, B pushes first, A's push 409s, A
 * pulls, and A's own delete is undone.
 */
test('a locally deleted record is not resurrected by a pull that has not seen the delete', async () => {
  const serverStore = {
    clients: [
      { id: 'c1', name: 'Deleted Client', rev: 2, updatedAt: 'a' }, // server has not seen the delete
      { id: 'c2', name: 'Kept', rev: 1, updatedAt: 'a' },
    ],
    tombstones: [],
  };
  const { deps, getState } = makeDeps({
    initialState: {
      clients: [{ id: 'c2', name: 'Kept', rev: 1, updatedAt: 'a' }],
      tombstones: [{ id: 'c1', collection: 'clients', rev: 2, deletedAt: '2026-07-28T08:00:00.000Z' }],
    },
    pull: async () => ({ ok: true, store: clone(serverStore), rev: 9 }),
    push: async () => ({ ok: true, rev: 10 }),
  });
  sync.configure(deps);
  await sync.pullMerge();

  const st = getState();
  assert.equal(st.clients.some((c) => c.id === 'c1'), false, 'the deleted client must stay deleted');
  assert.equal(st.clients.length, 1, 'and nothing else is disturbed');
});

test('a delete does not swallow a genuinely newer edit in silence', async () => {
  // Same shape, but the peer edited the record AFTER the delete saw it. The
  // delete still wins — reversing that would resurrect deleted records — but the
  // shop is told an edit was thrown away rather than it vanishing.
  const seen = [];
  const serverStore = {
    clients: [{ id: 'c1', name: 'Edited On The Other Device', rev: 7, updatedAt: 'z' }],
    tombstones: [],
  };
  const { deps, getState } = makeDeps({
    initialState: {
      clients: [],
      tombstones: [{ id: 'c1', collection: 'clients', rev: 2, deletedAt: '2026-07-28T08:00:00.000Z' }],
    },
    pull: async () => ({ ok: true, store: clone(serverStore), rev: 9 }),
    push: async () => ({ ok: true, rev: 10 }),
  });
  deps.onConflicts = (c) => seen.push(...c);
  sync.configure(deps);
  await sync.pullMerge();

  assert.equal(getState().clients.length, 0, 'delete still wins');
  const discarded = seen.filter((c) => c.kind === 'delete_over_edit');
  assert.equal(discarded.length, 1, 'and the discarded edit is surfaced, not dropped silently');
  assert.equal(discarded[0].discarded.name, 'Edited On The Other Device');
});

test('a stale re-add of an already-deleted record is silent — it discards nothing', async () => {
  // The peer is echoing back a record at or below the rev the delete saw. Nothing
  // was lost, so announcing it would train the shop to ignore the warning.
  const seen = [];
  const { deps } = makeDeps({
    initialState: {
      clients: [],
      tombstones: [{ id: 'c1', collection: 'clients', rev: 5, deletedAt: '2026-07-28T08:00:00.000Z' }],
    },
    pull: async () => ({ ok: true, store: { clients: [{ id: 'c1', name: 'Stale', rev: 5, updatedAt: 'a' }], tombstones: [] }, rev: 9 }),
    push: async () => ({ ok: true, rev: 10 }),
  });
  deps.onConflicts = (c) => seen.push(...c);
  sync.configure(deps);
  await sync.pullMerge();

  assert.equal(seen.length, 0, 'no conflict announced for a stale echo');
});

test('a failure tells the listener WHY, not just that it failed', async () => {
  // The badge in settings paints from this callback. It used to take only the
  // status string, so a shop that had outgrown its plan saw a red "Sync error"
  // with no cause and no next step — while the server had already said, in words
  // the owner could act on, that the store was over the plan's size limit.
  //
  // Pinned here rather than on the badge because this is the contract the badge
  // consumes: if the reason stops arriving, no amount of DOM code can show it.
  const reason = 'push failed: Store exceeds your plan’s size limit (HTTP 413)';
  const { deps } = makeDeps({ push: async () => ({ ok: false, error: reason }) });
  const seen = [];
  const off = sync.onStatus((s, detail) => seen.push({ s, why: detail && detail.error }));
  sync.configure(deps);
  await sync.syncNow();
  off();
  // A push that keeps failing keeps rescheduling itself, and this is the last
  // test in the file — without this the retry loop outlives the suite.
  sync.stop();

  const failed = seen.find((e) => e.s === 'error');
  assert.ok(failed, 'the sync reported an error state');
  assert.match(String(failed.why), /exceeds your plan/,
    'the reason has to reach the listener, or the UI has nothing to show');
  assert.match(String(sync.error()), /exceeds your plan/,
    'and it is retained, for a listener that subscribes after the failure');
});

test('a refusal no retry can fix (412) stops the backoff; the next edit still tries', async () => {
  // docs/api-contract.md: 412 is "stop syncing and tell the user to update. Do not retry."
  let attempts = 0;
  const { deps } = makeDeps({
    push: async () => {
      attempts++;
      if (attempts === 1) return { ok: false, status: 412, error: 'push failed: This shop has unsynced changes this build cannot read. Update Khayt to sync again. (HTTP 412)' };
      return { ok: true, rev: 4 };
    },
  });
  deps.retryBaseMs = 10;
  sync.configure(deps);
  const seen = [];
  const off = sync.onStatus((s, d) => seen.push([s, d && d.refused]));
  await sync.syncNow();
  assert.equal(sync.status(), 'error');
  assert.match(sync.error(), /Update Khayt/, 'the server\'s own sentence is what the shop sees');
  assert.ok(seen.some(([s, refused]) => s === 'error' && refused === true), 'the badge is told this is a refusal');
  await new Promise((res) => setTimeout(res, 60));
  assert.equal(attempts, 1, 'retried on the backoff');
  sync.scheduleSync();          // the shop updated and edited something
  await new Promise((res) => setTimeout(res, 40));
  assert.equal(attempts, 2);
  assert.equal(sync.status(), 'synced');
  off();
});

for (const status of [401, 403, 413]) {
  test(`HTTP ${status} is a refusal too, and is not retried`, async () => {
    let attempts = 0;
    const { deps } = makeDeps({ push: async () => { attempts++; return { ok: false, status, error: `push failed (HTTP ${status})` }; } });
    deps.retryBaseMs = 10;
    sync.configure(deps);
    await sync.syncNow();
    await new Promise((res) => setTimeout(res, 60));
    assert.equal(attempts, 1);
  });
}

test('a server error that time may fix (503) is still retried', async () => {
  let attempts = 0;
  const { deps } = makeDeps({
    push: async () => { attempts++; return attempts === 1 ? { ok: false, status: 503, error: 'push failed (HTTP 503)' } : { ok: true, rev: 2 }; },
  });
  deps.retryBaseMs = 10;
  sync.configure(deps);
  await sync.syncNow();
  await new Promise((res) => setTimeout(res, 60));
  assert.equal(attempts, 2);
  assert.equal(sync.status(), 'synced');
});

test('main passes the HTTP status through both cloud IPC handlers', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const mainJs = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  for (const h of ['hub:cloud-push', 'hub:cloud-pull']) {
    const at = mainJs.indexOf(`ipcMain.handle('${h}'`);
    assert.match(mainJs.slice(at, at + 600), /status: \(e && e\.status\) \|\| null/, `${h} drops the status`);
  }
});

/* Desktop hang plan C (Nov 30): a pull that changed NOTHING is not applied,
 * reseeded or saved (a save is ~0.2-0.5 s on a 16k-model library). Anything
 * the merge did change, a tombstone included, still is. */
test('pullMerge with a server copy identical to ours: unchanged, nothing applied, NOTHING saved', async () => {
  const { deps, calls, getState } = makeDeps();
  const same = { clients: [{ id: 'c1', name: 'Local', rev: 2, updatedAt: 'a' }], tombstones: [] };
  deps.pull = async () => ({ ok: true, store: JSON.parse(JSON.stringify(same)), rev: 5 });
  let applied = 0; const apply = deps.applySnapshot; deps.applySnapshot = (s) => { applied++; apply(s); };
  sync.configure(deps);
  const r = await sync.pullMerge();
  assert.equal(r.ok, true);
  assert.equal(r.unchanged, true);
  assert.equal(calls.saved, 0, 'no save');
  assert.equal(applied, 0, 'not applied');
  assert.equal(getState().clients[0].name, 'Local');
});

test('pullMerge: a tombstone for a record this side never had is RECORDED, and saved (no record applied or removed)', async () => {
  const { deps, calls, getState } = makeDeps();
  deps.pull = async () => ({ ok: true, rev: 6, store: { clients: [{ id: 'c1', name: 'Local', rev: 2, updatedAt: 'a' }], tombstones: [{ id: 'gone', collection: 'clients', rev: 3, deletedAt: 'z' }] } });
  sync.configure(deps);
  const r = await sync.pullMerge();
  assert.equal(r.unchanged, undefined);
  assert.equal(r.merged.applied, 0); assert.equal(r.merged.removed, 0);
  assert.equal(r.merged.recorded, 1);
  assert.equal(calls.saved, 1, 'saved: the book now knows of the delete');
  assert.ok(getState().tombstones.some((t) => t.id === 'gone'));
});

test('pullMerge: a known tombstone raised to a higher rev is a change, and saved; the same one again is not', async () => {
  const start = { clients: [], tombstones: [{ id: 'g', collection: 'clients', rev: 1, deletedAt: 'z' }] };
  const { deps, calls } = makeDeps({ initialState: start });
  deps.pull = async () => ({ ok: true, rev: 7, store: { clients: [], tombstones: [{ id: 'g', collection: 'clients', rev: 4, deletedAt: 'z' }] } });
  sync.configure(deps);
  let r = await sync.pullMerge();
  assert.equal(r.merged.recorded, 1);
  assert.equal(calls.saved, 1);
  r = await sync.pullMerge();
  assert.equal(r.unchanged, true, 'rev 4 is now known');
  assert.equal(calls.saved, 1);
});

test('pullMerge: a newer record from the server is applied and saved', async () => {
  const { deps, calls, getState } = makeDeps();
  deps.pull = async () => ({ ok: true, rev: 8, store: { clients: [{ id: 'c1', name: 'Server', rev: 3, updatedAt: 'b' }], tombstones: [] } });
  sync.configure(deps);
  const r = await sync.pullMerge();
  assert.equal(r.merged.applied, 1);
  assert.equal(calls.saved, 1);
  assert.equal(getState().clients[0].name, 'Server');
});

test('applyDeltas counts what it records: a new tombstone, a raised one, a trim; an echo is not counted', () => {
  const S = require('../lib/sync.js');
  S._resetIndex();
  const s = { clients: [], tombstones: [{ id: 'a', collection: 'clients', rev: 2 }] };
  assert.equal(S.applyDeltas(s, { deltas: [], tombstones: [{ id: 'a', collection: 'clients', rev: 2 }] }).recorded, 0, 'already known: an echo');
  assert.equal(S.applyDeltas(s, { deltas: [], tombstones: [{ id: 'a', collection: 'clients', rev: 3 }] }).recorded, 1, 'raised');
  assert.equal(S.applyDeltas(s, { deltas: [], tombstones: [{ id: 'b', collection: 'clients', rev: 1 }] }).recorded, 1, 'new');
});

/* Tie stamping is gated on the pull reply (#3018): the merge stamps an equal-rev tie only when
 * THAT reply says tieStamp === true (every device in the shop stamps). Driven through pullMerge
 * and syncNow here, not a re-implementation of them. */
const TIE_LOCAL = { clients: [{ id: 'c1', name: 'Local', rev: 2, updatedAt: '2026-12-02T10:00:00.000Z' }], tombstones: [] };
const TIE_SERVER = { clients: [{ id: 'c1', name: 'Server', rev: 2, updatedAt: '2026-12-02T09:00:00.000Z' }], tombstones: [] };

for (const [label, extra, stamps] of [
  ['tieStamp true', { tieStamp: true }, true],
  ['tieStamp false', { tieStamp: false }, false],
  ['tieStamp absent', {}, false],
  ['tieStamp "true" (a string, not true)', { tieStamp: 'true' }, false],
]) {
  test(`pullMerge, a tie this device wins locally, reply with ${label}: ${stamps ? 'stamped rev + 1' : 'its version stands'}, and SAVED so it is sent`, async () => {
    const { deps, calls, getState } = makeDeps({ initialState: clone(TIE_LOCAL) });
    deps.pull = async () => Object.assign({ ok: true, store: clone(TIE_SERVER), rev: 5 }, extra);
    sync.configure(deps);
    const r = await sync.pullMerge();
    assert.equal(r.ok, true);
    assert.equal(getState().clients[0].name, 'Local', 'the newer local copy wins the tie either way');
    // Without the reply's word it goes up as it is (lib/sync.js winnerSends), never a version up.
    assert.equal(getState().clients[0].rev, stamps ? 3 : 2);
    assert.equal(calls.saved, 1, 'a change to send: saved');
  });
}

test('pullMerge, a tie the INCOMING copy wins, reply with tieStamp true: taken at rev + 1; absent: taken at its rev', async () => {
  for (const [extra, rev] of [[{ tieStamp: true }, 3], [{}, 2]]) {
    const { deps, getState } = makeDeps({ initialState: clone(TIE_SERVER) });
    deps.pull = async () => Object.assign({ ok: true, store: clone(TIE_LOCAL), rev: 5 }, extra);
    sync.configure(deps);
    await sync.pullMerge();
    assert.deepEqual([getState().clients[0].name, getState().clients[0].rev], ['Local', rev]);
    sync.stop();
  }
});

test('syncNow: a tie won locally and stamped (reply tieStamp true) is what the re-push sends', async () => {
  const pushed = [];
  const { deps } = makeDeps({
    initialState: clone(TIE_LOCAL),
    pull: async () => ({ ok: true, store: clone(TIE_SERVER), rev: 5, tieStamp: true }),
    push: async (snap) => { pushed.push(clone(snap)); return pushed.length === 1 ? { conflict: true, rev: 5 } : { ok: true, rev: 6 }; },
  });
  sync.configure(deps);
  const r = await sync.syncNow();
  assert.equal(r.ok, true);
  assert.equal(pushed.length, 2, 'refused, pulled and merged, pushed again');
  assert.deepEqual([pushed[1].clients[0].name, pushed[1].clients[0].rev], ['Local', 3], 'the winning edit goes out at a higher rev, so it reaches the other devices');
});

test('main hands the whole pull result to the renderer (tieStamp must reach pullMerge)', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const mainJs = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const at = mainJs.indexOf("ipcMain.handle('hub:cloud-pull'");
  assert.match(mainJs.slice(at, at + 400), /const got = await outboundGate\.lastPull\(\(\) => cloudBackend\.pull\(\)\);[^}]*return \{ ok: true, \.\.\.got \};/,
    'the pull result is spread whole; picking fields would drop tieStamp and leave the gate off for good');
});

test('hasPulled: only a pull the cloud answered counts, and stopping or starting anew forgets it', async () => {
  let answer = { ok: false, error: 'offline' };
  const { deps } = makeDeps({ pull: async () => answer });
  sync.configure(deps);
  await sync.pullMerge();
  assert.equal(sync.hasPulled(), false);
  answer = { ok: true, store: null, rev: 0 };
  await sync.pullMerge();
  assert.equal(sync.hasPulled(), true);
  sync.configure(deps);
  assert.equal(sync.hasPulled(), false);
  await sync.pullMerge();
  sync.stop();
  assert.equal(sync.hasPulled(), false);
});

/* "Sync now" (syncBoth): fetch, then send. */
test('Sync now with nothing to send still brings the other computer\'s work, and says synced only then', async () => {
  const theirs = { clients: [{ id: 'c1', name: 'Theirs', rev: 3, updatedAt: 'b' }], tombstones: [] };
  const order = [];
  const { deps, getState } = makeDeps({ pull: async () => { order.push('pull'); return { ok: true, store: clone(theirs), rev: 5 }; }, push: async () => { order.push('push'); return { ok: true, noop: true, rev: 5 }; } });
  sync.configure(deps);
  await sync.syncNow();
  assert.deepEqual([order.splice(0), getState().clients[0].name], [['push'], 'Local'], 'a send alone fetches nothing');
  const r = await sync.syncBoth();
  assert.deepEqual([r.ok, r.sent, r.fetched, r.rev, order, getState().clients[0].name, sync.status()], [true, true, true, 5, ['pull', 'push'], 'Theirs', 'synced']);
});

test('Sync now pressed twice, or beside a running send, is one round', async () => {
  let pulls = 0, pushes = 0;
  const slow = () => new Promise((d) => setTimeout(d, 30));
  const { deps } = makeDeps({ pull: async () => { pulls++; await slow(); return { ok: true, store: null, rev: 0 }; }, push: async () => { pushes++; await slow(); return { ok: true, rev: 1 }; } });
  sync.configure(deps);
  const [a, b] = await Promise.all([sync.syncBoth(), sync.syncBoth()]);
  assert.deepEqual([a, pulls, pushes], [b, 1, 1]);
  const running = sync.syncNow(), c = await sync.syncBoth();
  assert.deepEqual([(await running).ok, c.ok, pulls, pushes], [true, true, 2, 3], 'waits for it, then its own');
});

test('Sync now says which half failed: never "synced" for the send alone', async () => {
  const go = async (pull, push) => { sync.stop(); const { deps } = makeDeps({ pull, push }); sync.configure(deps); const r = await sync.syncBoth(); return [r.ok, r.sent, r.fetched, r.error, sync.status()]; };
  const yes = async () => ({ ok: true, store: null, rev: 1 }), took = async () => ({ ok: true, rev: 1 }), gone = async () => { throw new Error('offline'); };
  assert.deepEqual(await go(async () => ({ ok: false, error: 'busy', status: 503 }), took), [false, true, false, 'busy', 'error']);
  assert.deepEqual(await go(yes, async () => ({ ok: false, error: 'too large', status: 413 })), [false, false, true, 'too large', 'error']);
  assert.deepEqual(await go(gone, gone), [false, false, false, 'offline', 'offline'], 'tried again by itself, as before');
  assert.deepEqual(await go(async () => ({ ok: false, error: 'locked' }), async () => ({ ok: false, error: 'locked' })), [false, false, false, 'locked', 'locked']);
  // The first fetch fails, the send finds the cloud newer and fetches after all.
  let n = 0;
  assert.deepEqual(await go(async () => (n++ ? { ok: true, store: null, rev: 1 } : { ok: false, error: 'busy' }), async () => (n < 2 ? { conflict: true } : { ok: true, rev: 2 })), [true, true, true, undefined, 'synced']);
});

/* An open window holds the records it was opened with: nothing is merged under it. */
test('nothing is merged while a window is open: what is saved in it stays, and the merge follows when it closes', async () => {
  let rows = [{ id: 'c1', name: 'Local', phone: '1', rev: 2, updatedAt: '2026-12-25T10:00:00.000Z' }], open = true, pulls = 0, sent = null;
  const theirs = { clients: [{ id: 'c1', name: 'Local', phone: '2', rev: 3, updatedAt: '2026-12-25T11:00:00.000Z' }], tombstones: [] };
  const { deps } = makeDeps({ pull: async () => { pulls++; return { ok: true, store: clone(theirs), rev: 5 }; }, push: async (s) => { sent = clone(s); return pulls ? { ok: true, rev: 6 } : { conflict: true }; } });
  Object.assign(deps, { buildSnapshot: () => ({ clients: rows, tombstones: [] }), applySnapshot: (s) => { rows = s.clients; }, windowOpen: () => open, windowPollMs: 10 });
  sync.configure(deps);
  const held = rows[0];   // what the window writes into
  const r = await sync.syncNow();
  assert.deepEqual([r.ok, r.code, sync.status(), pulls, rows[0] === held], [false, 'WINDOW_OPEN', 'window', 0, true]);
  const both = await sync.syncBoth();
  assert.deepEqual([both.ok, both.sent, both.fetched, both.code, sync.status()], [false, false, false, 'WINDOW_OPEN', 'window']);
  Object.assign(held, { name: 'Typed', rev: 4, updatedAt: '2026-12-25T12:00:00.000Z' });
  open = false;
  for (let i = 0; i < 100 && sync.status() !== 'synced'; i++) await new Promise((d) => setTimeout(d, 10));
  assert.deepEqual([sync.status(), pulls, rows[0].name, sent.clients[0].name], ['synced', 1, 'Typed', 'Typed']);
});

test('a window opened while the cloud was answering holds the merge too, and a send alone is told as that', async () => {
  let open = false, pulls = 0;
  const { deps, getState } = makeDeps({ pull: async () => { pulls++; open = true; return { ok: true, store: { clients: [{ id: 'c1', name: 'Theirs', rev: 9, updatedAt: 'b' }], tombstones: [] }, rev: 5 }; } });
  Object.assign(deps, { windowOpen: () => open, windowPollMs: 10000 });
  sync.configure(deps);
  const r = await sync.syncBoth();
  assert.deepEqual([r.ok, r.sent, r.fetched, r.code, sync.status(), pulls, getState().clients[0].name], [false, true, false, 'WINDOW_OPEN', 'window', 1, 'Local']);
  // A send on its own meanwhile doesn't say "synced" either.
  assert.deepEqual([(await sync.syncNow()).ok, sync.status()], [true, 'window']);
  sync.stop();   // or it goes on asking whether the window is closed
});

test('sent, not fetched: tried once more by itself, and no send says "synced" until it is fetched', async () => {
  let pulls = 0, good = false;
  const { deps } = makeDeps({ pull: async () => { pulls++; return good ? { ok: true, store: null, rev: 2 } : { ok: false, error: 'busy', status: 503 }; } });
  deps.retryBaseMs = 15;
  sync.configure(deps);
  assert.equal((await sync.syncBoth()).sent, true);
  assert.deepEqual([pulls, sync.status(), (await sync.syncNow()).ok, sync.status()], [1, 'error', true, 'error']);
  await new Promise((d) => setTimeout(d, 120));
  assert.deepEqual([pulls, sync.status()], [2, 'error'], 'once, not again and again');
  good = true;
  assert.deepEqual([(await sync.syncBoth()).ok, sync.status()], [true, 'synced']);
  // Where the cloud refused, it isn't asked again.
  sync.stop(); pulls = 0; good = false;
  const no = makeDeps({ pull: async () => { pulls++; return { ok: false, error: 'no', status: 403 }; } }).deps; no.retryBaseMs = 15;
  sync.configure(no); await sync.syncBoth(); await new Promise((d) => setTimeout(d, 60));
  assert.equal(pulls, 1);
});

test('a window left open says once that newer changes wait, and only when the cloud is known to be newer', async () => {
  for (const [newer, want] of [[true, 1], [false, 0]]) {
    sync.stop();
    let said = 0;
    const { deps } = makeDeps({ push: async () => (newer ? { conflict: true } : { ok: true, rev: 1 }) });
    Object.assign(deps, { windowOpen: () => true, windowPollMs: 5, windowSayMs: 20, onWindowWait: () => { said++; } });
    sync.configure(deps);
    await (newer ? sync.syncNow() : sync.syncBoth());
    assert.equal(said, 0);
    await new Promise((d) => setTimeout(d, 120));
    assert.equal(said, want);
  }
  sync.stop();
});

test('the status bar names every state the sync can be in; only a real error reads as one', () => {
  const fs = require('node:fs'), path = require('node:path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const states = new Set([...read('renderer/cloud-sync.js').matchAll(/setStatus\(([^;]*?)\);/g)].flatMap((m) => [...m[1].split(', {')[0].matchAll(/'([a-z]+)'/g)].map((x) => x[1])));
  assert.ok(states.has('window') && states.has('held') && states.size >= 8, [...states].join());
  const bar = read('renderer/themes/workbench/shell.js');
  const seg = bar.slice(bar.indexOf('function syncSegment'), bar.indexOf('const sync = syncSegment()'));
  for (const s of states) if (s !== 'error') assert.ok(seg.includes(`case '${s}':`), s);
});

test('a send that goes through while a fetched book waits behind a window is not "synced"', async () => {
  sync.stop();
  let open = false, first = true, said = 0;
  const { deps } = makeDeps({
    push: async () => { if (first) { first = false; return { conflict: true }; } return { ok: true, rev: 3 }; },
    pull: async () => { open = true; return { ok: true, rev: 2, store: { printLog: [] } }; },   // opened while the cloud answered
  });
  Object.assign(deps, { windowOpen: () => open, windowPollMs: 5, windowSayMs: 20, onWindowWait: () => { said++; } });
  sync.configure(deps);
  await sync.syncNow();
  assert.equal(sync.status(), 'window');
  const r = await sync.syncNow();
  assert.equal(r.ok, true, 'sent');
  assert.equal(sync.status(), 'window', 'the other device\'s book is still not in');
  await new Promise((d) => setTimeout(d, 80));
  assert.equal(said, 1, 'and the window says so');
  open = false; deps.pull = async () => ({ ok: true, rev: 3, store: { printLog: [] } });
  await new Promise((d) => setTimeout(d, 80));
  assert.equal(sync.status(), 'synced');
  sync.stop();
});
