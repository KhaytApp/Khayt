'use strict';
/**
 * Settling an equal-rev tie is an edit made on top of the incoming copy (lib/sync.js applyDeltas
 * opts.stampTies; #3018 and its review). With the gate on, the copy kept gets rev = inRev + 1 on
 * BOTH sides of the tie; with it off (the default) the fold is the rule without it.
 *
 * The cases are the review's simulations, as tests: sim1 (each kind of host), sim2 (seeded fuzz,
 * hub and gossip) and sim3 (two desktops through the real cloud backend, the reference delta server
 * and the inbox), including the mixed-version shop that is why stamping is gated at all.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../scripts/write-sync-tie-stamp-vectors.js');
const { makeDeltaServer } = require('./helpers/delta-server.js');

const ENGINE = path.join(__dirname, '..', 'lib', 'sync.js');
const OUTBOX = path.join(__dirname, '..', 'lib', 'cloud-outbox.js');
const INBOX = path.join(__dirname, '..', 'lib', 'cloud-inbox.js');
/** Each device needs its own engine: the change index is module state. */
function load(p) { delete require.cache[require.resolve(p)]; return require(p); }
const S = load(ENGINE);
const clone = (x) => JSON.parse(JSON.stringify(x));
const j = (rev, t, o) => Object.assign({ id: 'J1', rev, updatedAt: t }, o);
const T = (h) => `2026-12-02T${String(h).padStart(2, '0')}:00:00.000Z`;
const one = (record) => ({ deltas: [{ collection: 'printLog', record: clone(record) }], tombstones: [] });
let scopes = 0;
const scope = () => 'tie-test-' + (scopes++);

function outbox() { global.KhaytSync = S; return load(OUTBOX); }
const toSend = (local, server) => outbox().changesToSend(local, server).deltas.map((d) => d.record.rev + ':' + (d.record.note || ''));

// ── the vectors ──────────────────────────────────────────────────────────────

test('the vectors file is exactly what the lib generates (regenerate: node scripts/write-sync-tie-stamp-vectors.js)', () => {
  assert.equal(fs.readFileSync(G.OUT, 'utf8'), JSON.stringify(G.build(), null, 2) + '\n');
});

test('the vectors, pinned by hand', () => {
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  const at = (start) => V.cases.find((c) => c.name.startsWith(start)).expect;
  const inc = at('a tie the INCOMING copy wins');
  assert.equal(inc.off.record.rev, 8, 'off: taken at its own rev, as without the gate');
  assert.equal(inc.on.record.rev, 9, 'on: stamped rev + 1');
  assert.equal(inc.on.record.updatedAt, '2026-12-02T10:00:00.000Z', 'keeping the winner\'s updatedAt');
  assert.deepEqual(inc.on.stamped, [{ collection: 'printLog', id: 'J1', rev: 9, baseRev: 8, kept: 'incoming' }]);
  assert.equal(inc.off.stamped, undefined, 'off: no `stamped` in the result at all');
  const loc = at('a tie the LOCAL copy wins');
  assert.deepEqual([loc.off.record.rev, loc.off.applied, loc.off.skipped], [8, 0, 1], 'off: kept and skipped, as without the gate');
  assert.deepEqual([loc.on.record.rev, loc.on.applied, loc.on.skipped], [9, 1, 0], 'on: kept at rev + 1 and counted, so a host writes and sends it');
  assert.equal(loc.on.record.paidAmount, 300);
  assert.equal(loc.on.stamped[0].kept, 'local');
  assert.equal(loc.winnerSends.record.rev, 8, 'winnerSends: goes up as it is, never a version up');
  assert.deepEqual([loc.winnerSends.applied, loc.winnerSends.resend], [0, [{ collection: 'printLog', id: 'J1', rev: 8 }]]);
  assert.deepEqual([inc.winnerSends.record.rev, inc.winnerSends.resend], [8, []], 'the losing side has nothing to send');
  assert.deepEqual(at('equal updatedAt').winnerSends.resend, [], 'one moment, one edit: nobody sends');
  assert.deepEqual(V.tiesToSend.map((c) => c.send), [['printLog:J1'], [], [], [], [], [], [], [], []], V.tiesToSend.map((c) => c.name).join(' | '));
  for (const start of ['a HIGHER incoming rev', 'a LOWER incoming rev', 'derivedWins', 'the same content at the same rev']) {
    const e = at(start);
    assert.deepEqual(e.on.record, e.off.record, start + ': never stamped');
    assert.deepEqual(e.on.stamped, [], start);
  }
  assert.deepEqual(V.converge.deviceA.record, V.converge.deviceB.record, 'the two sides of one tie stamp the same record');
  assert.equal(V.converge.deviceA.record.rev, 9);
  assert.deepEqual([V.converge.meet.applied, V.converge.meet.skipped, V.converge.meet.conflicts], [0, 1, 0], 'and meeting is a re-send');
});

// ── sim1: each kind of host ──────────────────────────────────────────────────

test('sim1 case 1, a host that pushes changesToSend(local, server): a tie it wins LOCALLY is sent only when stamped', () => {
  for (const stampTies of [false, true]) {
    const server = { printLog: [j(8, T(9), { note: 'A' })], tombstones: [] };
    const local = { printLog: [j(8, T(10), { note: 'B', paidAmount: 300 })], tombstones: [] };
    S.applyDeltas(local, S.extractDeltas(clone(server), { rev: 0, ts: '' }), { stampTies, scope: scope() });
    assert.deepEqual(toSend(local, server), stampTies ? ['9:B'] : [],
      stampTies ? 'on: the winning edit goes out at 9' : 'off: the winning edit never leaves (the divergence the gate closes)');
  }
});

test('sim1 case 2, the same host when the INCOMING copy wins: stamped and sent, off it is taken quietly', () => {
  for (const stampTies of [false, true]) {
    const server = { printLog: [j(8, T(10), { note: 'B', paidAmount: 300 })], tombstones: [] };
    const local = { printLog: [j(8, T(9), { note: 'A' })], tombstones: [] };
    S.applyDeltas(local, S.extractDeltas(clone(server), { rev: 0, ts: '' }), { stampTies, scope: scope() });
    assert.equal(local.printLog[0].note, 'B');
    assert.deepEqual(toSend(local, server), stampTies ? ['9:B'] : []);
  }
});

test('sim1 case 3, the iPhone cloud pull (an unsent phone edit meets the cloud\'s copy): either way, one record and it is pending', () => {
  for (const [name, tp, tb, winner] of [['phone edit newer', 11, 10, 'P'], ['cloud copy newer', 9, 10, 'B']]) {
    const book = { printLog: [j(8, T(tp), { note: 'P', status: 'completed' })], tombstones: [] };
    const baseline = { printLog: [j(7, T(1), { note: 'X' })], tombstones: [] };
    const payload = one(j(8, T(tb), { note: 'B', paidAmount: 300 }));
    S.applyDeltas(book, clone(payload), { stampTies: true, scope: scope() });
    S.applyDeltas(baseline, clone(payload), { scope: scope() });
    assert.equal(book.printLog[0].note, winner, name);
    assert.equal(book.printLog[0].rev, 9, name + ': settled at 9');
    assert.deepEqual(toSend(book, baseline), ['9:' + winner], name + ': pending, so the settlement reaches the Mac');
  }
});

test('sim1 case 4, the iPhone LAN adopt (its outbox folded onto the Mac\'s copy): the result is pending against the new baseline', () => {
  for (const [name, tp, winner] of [['phone edit newer', 11, 'P'], ['phone edit older', 8, 'A']]) {
    const upstream = { printLog: [j(8, T(10), { note: 'A', paidAmount: 300 })], tombstones: [] };
    const merged = clone(upstream);
    S.applyDeltas(merged, one(j(8, T(tp), { note: 'P' })), { stampTies: true, scope: scope() });
    assert.equal(merged.printLog[0].note, winner, name);
    assert.deepEqual(toSend(merged, upstream), ['9:' + winner], name);
  }
});

// sim1 case 5 (a clock running BEHIND) is a real test now, through stampChanges: test/sync-updatedat.test.js.

test('sim1 case 6, the phone wins a tie on the Mac, then edits again from the rev it holds: not refused', { todo: 'closed by the follow-up PR for LAN writes (design E: a proven descendant is never a tie; the reply returns the stored rev)' }, () => {
  const mac = { printLog: [j(8, T(9), { note: 'mac', paidAmount: 500 })], tombstones: [] };
  S.applyDeltas(mac, { deltas: [{ collection: 'printLog', record: j(8, T(10), { note: 'P1' }), baseRev: 7 }], tombstones: [] }, { stampTies: true, scope: scope() });
  const p2 = { deltas: [{ collection: 'printLog', record: j(9, T(11), { note: 'P2' }), baseRev: 8 }], tombstones: [] };
  assert.deepEqual(S.staleDeltas(mac, p2), []);
});

// ── the change index after a stamp ───────────────────────────────────────────

test('a stamp is not bumped again by the next save, and goes out once', () => {
  const sc = scope();
  S.setScope(sc);
  const book = { printLog: [j(8, T(9), { note: 'kept' })], tombstones: [] };
  S.seedIndex(book, sc);
  S.applyDeltas(book, one(j(8, T(10), { paidAmount: 300 })), { stampTies: true, scope: sc });
  assert.equal(book.printLog[0].rev, 9);
  assert.deepEqual(S.stampChanges(book, sc).changed, []);
  assert.equal(book.printLog[0].rev, 9, 'the index learnt the stamped content');
  assert.ok(S.extractDeltas(book, { rev: 0, ts: '' }).deltas.some((d) => d.record.rev === 9));
});

test('a later overwrite of a stamp is reported only when OUR edit was in it (remote_over_local_edit)', () => {
  const run = (localT, incomingT) => {
    const sc = scope();
    S.setScope(sc);
    const book = { printLog: [j(8, T(localT), { note: 'ours' })], tombstones: [] };
    S.seedIndex(book, sc);
    S.markSynced(book, sc);
    S.applyDeltas(book, one(j(8, T(incomingT), { note: 'theirs' })), { stampTies: true, scope: sc });
    const r = S.applyDeltas(book, one(j(11, T(12), { note: 'later' })), { stampTies: true, scope: sc });
    return r.conflicts.filter((c) => c.kind === 'remote_over_local_edit').length;
  };
  assert.equal(run(9, 10), 0, 'the incoming copy won: the stamp holds nothing of ours, so overwriting it loses nothing');
  assert.equal(run(10, 9), 1, 'our copy won and was not yet sent: overwriting it loses our edit, and says so');
});

// ── sim2: seeded fuzz ────────────────────────────────────────────────────────

/** The review's sim2, at reduced counts: random edits and syncs over one job, then settle. */
function fuzz(mode, n, trials, stampTies, seed) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const ri = (k) => Math.floor(rnd() * k);
  const at = (sec) => new Date(Date.UTC(2026, 11, 2, 0, 0, sec)).toISOString();
  const key = (r) => r.rev + '|' + r.updatedAt + '|' + r.note;
  let diverged = 0, maxExtra = 0;
  for (let t = 0; t < trials; t++) {
    let edits = 0, genuineMax = 7;
    const devs = Array.from({ length: n }, (_, i) => ({ sc: `fz-${seed}-${t}-${i}`, book: { printLog: [{ id: 'J1', rev: 7, updatedAt: at(0), note: 'base' }], tombstones: [] } }));
    const server = { printLog: [{ id: 'J1', rev: 7, updatedAt: at(0), note: 'base' }], tombstones: [] };
    const apply = (d, rec) => S.applyDeltas(d.book, one(rec), { stampTies, scope: d.sc });
    const edit = (d) => { const r = d.book.printLog[0]; r.rev += 1; r.updatedAt = at(1 + ri(6)); r.note = 'e' + (edits++) + d.sc; genuineMax = Math.max(genuineMax, r.rev); };
    // The cloud stores; it never merges (khayt-cloud holds ciphertext). A push lands when it is ahead.
    const sync = (d) => { apply(d, server.printLog[0]); if (d.book.printLog[0].rev > server.printLog[0].rev) server.printLog[0] = clone(d.book.printLog[0]); };
    const gossip = (a, b) => { const ra = clone(a.book.printLog[0]), rb = clone(b.book.printLog[0]); apply(b, ra); apply(a, rb); };
    for (let k = 0; k < 14; k++) {
      const d = devs[ri(n)];
      if (rnd() < 0.4 && edits < 5) edit(d);
      else if (mode === 'hub') sync(d); else gossip(d, devs[ri(n)]);
    }
    for (let round = 0; round < 12; round++) {
      if (mode === 'hub') devs.forEach(sync);
      else for (const a of devs) for (const b of devs) if (a !== b) gossip(a, b);
    }
    if (new Set(devs.map((d) => key(d.book.printLog[0]))).size > 1) diverged++;
    maxExtra = Math.max(maxExtra, ...devs.map((d) => d.book.printLog[0].rev - genuineMax));
  }
  return { diverged, maxExtra };
}

test('sim2 fuzz, every device stamping: no divergence through the cloud or device to device, at most 2 extra revs', () => {
  for (const mode of ['hub', 'gossip']) {
    for (const n of [2, 3, 4]) {
      const r = fuzz(mode, n, 400, true, 1000 + n);
      assert.equal(r.diverged, 0, `${mode}, ${n} devices: every device ends on one record`);
      assert.ok(r.maxExtra <= 2, `${mode}, ${n} devices: ${r.maxExtra} revs above the highest real edit`);
    }
  }
});

test('sim2 fuzz, gate off: the rule without it (through the cloud a tie won locally strands; the case the gate exists to close)', () => {
  const r = fuzz('hub', 3, 400, false, 1003);
  assert.equal(r.maxExtra, 0, 'off, nothing is ever stamped');
  assert.ok(r.diverged > 0, 'off, through the cloud, some ties never settle: pinned so turning the gate on is seen to matter');
});

// ── sim3: two desktops through the real cloud backend ────────────────────────

const sc3 = require('../lib/sync-crypto.js');
const { createCloudBackend } = require('../lib/cloud-backend.js');

/**
 * Two desktops M and L, as renderer/cloud-sync.js runs them: push → on 409 pull, merge (stamping
 * only on the pull reply's tieStamp, and only if the device itself stamps), reseed, re-push.
 * Each records the same job concurrently; M wins the tie, then records a payment before pulling,
 * and L later marks the job completed. Returns both books' job afterwards.
 */
async function twoDesktops({ shopSaysStamp, mStamps, lStamps }) {
  const { keyset } = sc3.createKeyset('p', { kdf: { algo: 'scrypt', N: 1024, r: 8, p: 1, keyLen: 32 } });
  const dek = sc3.unlockWithPassphrase('p', keyset);
  const server = makeDeltaServer({ tieStamp: shopSaysStamp });
  let clock = '';
  const RealDate = Date;
  const at = (fn) => { global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [clock])); } static now() { return new RealDate(clock).getTime(); } }; try { return fn(); } finally { global.Date = RealDate; } };
  const dev = (stamps) => {
    const renderer = load(ENGINE), main = load(ENGINE);
    const inbox = () => { global.KhaytSync = renderer; return load(INBOX); };
    const backend = createCloudBackend({ transport: (r) => server.handle(r), crypto: sc3, shopId: 'shop', getDek: () => dek, deltaWrites: true,
      // An app from before the stamp does not send a copy that won a tie either (lib/sync.js tiesToSend).
      sync: stamps ? main : Object.assign({}, main, { tiesToSend: undefined }) });
    const d = { store: { printLog: [], tombstones: [] } };
    d.save = () => at(() => renderer.stampChanges(d.store));
    d.pullMerge = async () => {
      const r = await backend.pull();
      if (!r.store) return;
      inbox().merge(d.store, r.store, { stampTies: stamps && r.tieStamp === true });
      renderer.seedIndex(d.store);
    };
    d.sync = async () => {
      let r = await backend.push(clone(d.store));
      if (r && r.conflict) { await d.pullMerge(); r = await backend.push(clone(d.store)); }
      if (r && !r.conflict) renderer.markSynced(d.store);
      return r;
    };
    return d;
  };
  const M = dev(mStamps), L = dev(lStamps);
  clock = T(8);
  M.store.printLog.push({ id: 'J1', status: 'pending', price: 300 });
  M.save(); await M.sync(); await L.pullMerge();
  for (let i = 0; i < 3; i++) { M.store.printLog[0].n = i; M.save(); await M.sync(); await L.pullMerge(); await L.sync(); }
  clock = T(9); L.store.printLog[0].note = 'L edit'; L.save();
  clock = T(10); M.store.printLog[0].note = 'M edit'; M.save();
  await M.sync();                          // M's copy reaches the cloud first
  await L.sync();                          // L meets it: a tie that M's (newer) copy wins
  clock = T(11); M.store.printLog[0].paidAmount = 300; M.save();   // M pays before pulling again
  for (let i = 0; i < 4; i++) { await M.sync(); await L.sync(); }
  await L.pullMerge(); await M.pullMerge();
  clock = T(12); L.store.printLog[0].status = 'completed'; L.save();
  await L.sync(); await M.sync(); await M.pullMerge(); await L.pullMerge();
  return { M: M.store.printLog[0], L: L.store.printLog[0] };
}

test('sim3, gate off (the cloud does not say every device stamps): exactly the rule without it, and the payment is kept', async () => {
  const r = await twoDesktops({ shopSaysStamp: false, mStamps: true, lStamps: true });
  assert.deepEqual(r.M, r.L);
  assert.equal(r.M.paidAmount, 300);
  assert.equal(r.M.status, 'completed');
});

test('sim3, gate on and both desktops stamping: converges, and the payment survives the later completion', async () => {
  const r = await twoDesktops({ shopSaysStamp: true, mStamps: true, lStamps: true });
  assert.deepEqual(r.M, r.L);
  assert.equal(r.M.paidAmount, 300);
  assert.equal(r.M.status, 'completed');
});

test('sim3, WHY it is gated: one desktop on an older lib, stamping wrongly on — the payment is erased with nothing said', async () => {
  // L stamps; M (older) does not. The payment M records at its own rev is never sent and is
  // erased by L's completion. The cloud's tieStamp is false for this shop, because M never
  // announced X-Tie-Stamp; this test forces it true to show what the gate prevents.
  const r = await twoDesktops({ shopSaysStamp: true, mStamps: false, lStamps: true });
  assert.equal(r.M.status, 'completed');
  assert.equal(r.M.paidAmount, undefined, 'the hazard is real: this is what the gate keeps from happening');
  const safe = await twoDesktops({ shopSaysStamp: false, mStamps: false, lStamps: true });
  assert.equal(safe.M.paidAmount, 300, 'and with the gate off, as the cloud answers for this shop, it is kept');
});
