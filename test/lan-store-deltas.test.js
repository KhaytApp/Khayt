/**
 * lib/lan-store-deltas.js, the rules of POST /api/store/deltas, held to the SHARED vectors the Mac's
 * Swift reads too (LanServer.phoneWritable, Shop.foldFromPhone, SyncLosses.staleReplacements), and
 * lib/main/phone-folded.js, the guard that keeps a phone's fold over the window's next save.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const D = require(path.join(ROOT, 'lib/lan-store-deltas.js'));
const Folded = require(path.join(ROOT, 'lib/main/phone-folded.js'));
const fx = (n) => require(path.join(ROOT, 'test/fixtures', n));

test('phone-writable vectors: the collections a phone writes, the ledger, and a sample of the rest dropped', () => {
  const v = fx('phone-writable-vectors.json');
  assert.deepEqual([...D.PHONE_WRITABLE].sort(), [...v.writable].sort());
  assert.deepEqual([...D.LEDGER].sort(), [...v.ledger].sort());
  for (const c of v.notWritable) {
    const s = D.screen({ deltas: [{ collection: c, record: { id: 'x1', rev: 1 } }], tombstones: [{ collection: c, id: 'x2' }] });
    assert.equal(s.deltas.length + s.tombstones.length, 0, c);
    assert.equal(s.dropped, 2, c);
  }
  for (const c of v.writable) {
    const s = D.screen({ deltas: [{ collection: c, record: { id: 'x1', rev: 1 } }], tombstones: [] });
    assert.equal(s.dropped, 0, c);
  }
});

test('safe-record-id vectors through the id door: an unsafe id is named, never applied', () => {
  const v = fx('safe-record-id-vectors.json');
  for (const c of v.cases) {
    if (typeof c.id !== 'string') continue;
    const s = D.screen({ deltas: [{ collection: 'clients', record: { id: c.id, rev: 1 } }], tombstones: [] });
    assert.equal(s.deltas.length, c.safe ? 1 : 0, c.name);
    assert.equal((s.idRefused || []).length, c.safe ? 0 : 1, c.name);
  }
});

// The vectors' replay rule (scripts/write-stock-ledger-door-vectors.js): a `pad` sets record[field] to char
// repeated count times; a `covers` entry is the recipe for the full checkpoint's 2000 covered ids.
const uuid = (i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
function rebuild(x) {
  if (!x || (!x.pad && !x.covers)) return x;
  const record = Object.assign({}, x.record);
  if (x.pad) record[x.pad.field] = x.pad.char.repeat(x.pad.count);
  if (x.covers) record.covers = Array.from({ length: x.covers.count }, (_, i) => ({ id: 'waste|' + uuid(i), fp: x.covers.fp }));
  return { collection: x.collection, record };
}

test('stock-ledger door vectors (refuse mode, as a LAN write): kept rows, named refusals, 413 ledger-too-large', () => {
  const v = fx('stock-ledger-door-vectors.json');
  for (const c of v.cases) {
    if (/^cloud_/.test(c.name)) continue;   // the cloud pull's quarantine mode, not this route's
    if (c.maxRows != null) continue;        // a door option (maxRows 3); the route always uses the default cap
    const s = D.screen({ deltas: c.deltas.map(rebuild), tombstones: [] });
    if (c.said.ok === false) {
      assert.equal(s.status, c.said.status, c.name);
      assert.deepEqual(s.body, c.said.body, c.name);
      continue;
    }
    assert.equal(s.status, undefined, c.name);
    assert.deepEqual(s.deltas.map((d) => d.collection + ':' + d.record.id), c.said.keptIds, c.name);
    // The id door runs FIRST (the Mac's order): a ledger RECORD with no usable id is named there, not by the
    // ledger door. A row that is not an object at all passes the id door (LanServer.swift) and the ledger door names it.
    const byIdDoor = (r) => typeof r.id !== 'string' && r.reason !== 'not_object';
    const noId = c.said.ledgerRefused.filter(byIdDoor);
    assert.deepEqual(s.ledgerRefused || [], c.said.ledgerRefused.filter((r) => !byIdDoor(r)), c.name);
    assert.equal((s.idRefused || []).length, noId.length, c.name + ' (named by the id door)');
  }
});

test('ledger tombstones are ignored and counted as skipped, never applied (NEVER_DELETED)', () => {
  const s = D.screen({ deltas: [], tombstones: [{ collection: 'stockMoves', id: 'm1' }, { collection: 'clients', id: 'C1' }] });
  assert.deepEqual(s.tombstones, [{ collection: 'clients', id: 'C1' }]);
  assert.equal(s.ledgerTombstones, 1);
});

test('the shape: not an object, deltas not a list: 400', () => {
  for (const p of [null, [], 'x', 3, { deltas: {} }, { deltas: [], tombstones: 'x' }]) {
    assert.equal(D.screen(p).status, 400, JSON.stringify(p));
  }
});

test('expense-deltas-refused vectors: the Mac\'s 409 refused / stale, the same body', () => {
  const v = fx('expense-deltas-refused.json');
  for (const c of v.cases) {
    const got = D.refusal(c.payload, JSON.parse(JSON.stringify(v.book)));
    const want = c.expect.status === 200 ? null : c.expect;
    assert.deepEqual(got ? { status: got.status, body: got.body } : null, want ? { status: want.status, body: want.body } : null, c.why);
  }
});

test('sync-baserev vectors: stale writes, refused only for a phone that reads a 409', () => {
  const v = fx('sync-baserev-vectors.json');
  for (const c of v.cases) {
    const payload = { deltas: c.deltas, tombstones: c.tombstones || [] };
    assert.deepEqual(D.staleWrites(payload, c.book), c.expect.stale, c.name);
    const r = D.refusal({ ...payload, handlesStale: true }, c.book);
    assert.equal(!!(r && r.body.error === 'stale'), c.expect.refuse, c.name);
    const older = D.refusal(payload, c.book);
    assert.equal(!!(older && older.body.error === 'stale'), false, c.name + ' (older phone: never stale-refused)');
  }
});

test('stale-replacements vectors: what an older phone\'s stale write replaced is a loss', () => {
  const v = fx('stale-replacements-vectors.json');
  for (const c of v.cases) {
    const got = D.staleReplacements(c.before, c.after, c.payload, c.already || []);
    assert.deepEqual(got.map(({ kind, collection, recordId, record }) => ({ kind, collection, recordId, record })),
      c.expect.map(({ kind, collection, recordId, record }) => ({ kind, collection, recordId, record })), c.name);
  }
});

// ── The guard over the window's next save (lib/main/phone-folded.js) ────────────────

const clone = (x) => JSON.parse(JSON.stringify(x));
const BOOK = () => ({
  printLog: [{ id: 'J1', status: 'pending', rev: 3 }, { id: 'J2', status: 'pending', rev: 5 }],
  clients: [{ id: 'C1', name: 'Old', rev: 2 }],
  tombstones: [],
  auditLog: [],
});

/** The race: the window serialised its save BEFORE the fold, the fold landed, then the save lands. */
function race(change) {
  const kept = [], retold = [];
  const g = Folded.createPhoneFolded({ keepLoss: (l) => kept.push(...l), retell: (c) => retold.push(...c) });
  const before = BOOK();
  const windowSave = clone(before);           // in flight with the old copies
  const after = change(clone(before));         // the fold, on disk
  g.note(Folded.entriesFor(before, after, ['printLog', 'clients', 'tombstones', 'auditLog']));
  return { g, kept, retold, before, after, windowSave };
}

test('race: an edit the fold made survives the window\'s save of the old copy', () => {
  const { g, after, windowSave } = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4 }; return b; });
  const out = g.reconcile(windowSave, clone(after));
  assert.deepEqual(out.printLog[0], { id: 'J1', status: 'printing', rev: 4 });
  assert.deepEqual(out.printLog[1], { id: 'J2', status: 'pending', rev: 5 }, 'the rest as the window had it');
});

test('race: a record the fold added survives', () => {
  const { g, after, windowSave } = race((b) => { b.clients.push({ id: 'C9', name: 'New', rev: 1 }); return b; });
  const out = g.reconcile(windowSave, clone(after));
  assert.ok(out.clients.some((x) => x.id === 'C9'));
});

test('race: a REMOVAL the fold made survives, with its tombstone', () => {
  const { g, after, windowSave } = race((b) => {
    b.clients = []; b.tombstones.push({ collection: 'clients', id: 'C1', deletedAt: '2026-12-16T09:00:00.000Z' }); return b;
  });
  const out = g.reconcile(windowSave, clone(after));
  assert.ok(!out.clients.some((x) => x.id === 'C1'), 'not put back');
  assert.deepEqual(out.tombstones, [{ collection: 'clients', id: 'C1', deletedAt: '2026-12-16T09:00:00.000Z' }]);
});

test('race: an activity line the fold wrote survives', () => {
  const { g, after, windowSave } = race((b) => { b.auditLog.push({ id: 'AL-1', action: 'x' }); return b; });
  const out = g.reconcile(windowSave, clone(after));
  assert.deepEqual(out.auditLog, [{ id: 'AL-1', action: 'x' }]);
});

test('caught up: once the window holds the fold\'s copy, the entry is forgotten', () => {
  const { g, after } = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4 }; return b; });
  assert.equal(g.size(), 1);
  g.reconcile(clone(after), clone(after));
  assert.equal(g.size(), 0);
});

test('edited in the window since (a higher rev): the window\'s copy wins and the entry is forgotten', () => {
  const { g, after, windowSave } = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4 }; return b; });
  windowSave.printLog[0] = { id: 'J1', status: 'completed', rev: 5 };
  const out = g.reconcile(windowSave, clone(after));
  assert.equal(out.printLog[0].status, 'completed');
  assert.equal(g.size(), 0);
});

test('a removed record edited in the window after the delete (a higher rev) is the window\'s', () => {
  const { g, after, windowSave } = race((b) => { b.clients = []; return b; });
  windowSave.clients[0] = { id: 'C1', name: 'Edited', rev: 3 };
  const out = g.reconcile(windowSave, clone(after));
  assert.equal(out.clients[0].name, 'Edited');
  assert.equal(g.size(), 0);
});

test('deleted in the window since (its own tombstone): the fold\'s copy is not brought back', () => {
  const { g, after, windowSave } = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4 }; return b; });
  windowSave.printLog = windowSave.printLog.filter((o) => o.id !== 'J1');
  windowSave.tombstones.push({ collection: 'printLog', id: 'J1' });
  const out = g.reconcile(windowSave, clone(after));
  assert.ok(!out.printLog.some((o) => o.id === 'J1'));
  assert.equal(g.size(), 0);
});

test('a window still BEHIND is told again, and never overwrites the phone\'s copy, however long it stays behind', () => {
  const { g, retold, after, windowSave } = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4 }; return b; });
  for (let i = 0; i < 3; i++) {
    const out = g.reconcile(clone(windowSave), clone(after));
    assert.equal(out.printLog[0].status, 'printing', 'save ' + i);
  }
  assert.deepEqual(retold, ['printLog', 'printLog', 'printLog'], 'told to read printLog back (main throttles)');
  assert.equal(g.size(), 1, 'still pending: no time limit lets the old copy through');
  g.reconcile(clone(after), clone(after));
  assert.equal(g.size(), 0, 'forgotten once caught up');
});

test('a window that EDITED its copy from before the fold: the phone\'s copy is kept, and the edit kept as a loss', () => {
  const { g, kept, after, windowSave } = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4 }; return b; });
  windowSave.printLog[0] = { id: 'J1', status: 'pending', notes: 'typed here', rev: 3 };
  const out = g.reconcile(windowSave, clone(after));
  assert.equal(out.printLog[0].status, 'printing');
  assert.equal(kept.length, 1);
  assert.deepEqual(kept[0].record, { id: 'J1', status: 'pending', notes: 'typed here', rev: 3 });
  assert.equal(kept[0].replacedBy.status, 'printing');
  // Not edited (the copy the book held before the fold): replaced, nothing kept.
  const r2 = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4 }; return b; });
  r2.g.reconcile(r2.windowSave, clone(r2.after));
  assert.deepEqual(r2.kept, []);
});

test('the same rev, other content: the fold\'s tie rule (the later updatedAt) decides, and the loser is kept', () => {
  // The phone's copy is the later one: it stays, the window's is kept as a loss.
  const a = race((b) => { b.printLog[0] = { id: 'J1', status: 'printing', rev: 4, updatedAt: '2026-12-16T10:00:00.000Z' }; return b; });
  a.windowSave.printLog[0] = { id: 'J1', status: 'pending', notes: 'x', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' };
  const outA = a.g.reconcile(a.windowSave, clone(a.after));
  assert.equal(outA.printLog[0].status, 'printing');
  assert.equal(a.kept.length, 1);
  assert.equal(a.kept[0].record.notes, 'x');
  assert.equal(a.g.size(), 0, 'settled');
  // The window's copy is the later one: the window's stays, the phone's is kept as a loss.
  const b = race((bk) => { bk.printLog[0] = { id: 'J1', status: 'printing', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' }; return bk; });
  b.windowSave.printLog[0] = { id: 'J1', status: 'pending', notes: 'y', rev: 4, updatedAt: '2026-12-16T10:00:00.000Z' };
  const outB = b.g.reconcile(b.windowSave, clone(b.after));
  assert.equal(outB.printLog[0].notes, 'y');
  assert.equal(b.kept.length, 1);
  assert.equal(b.kept[0].record.status, 'printing');
  // The same as lib/sync.js applyDeltas would pick.
  assert.equal(Folded.tieWins(b.windowSave.printLog[0], b.after.printLog[0], 'printLog'), true);
});

test('two folds of one record before the read-back: an unedited window copy is NOT a loss (the earliest was)', () => {
  const kept = [];
  const g = Folded.createPhoneFolded({ keepLoss: (l) => kept.push(...l) });
  const b0 = BOOK();
  const windowSave = clone(b0);   // the window never read either fold back
  const b1 = clone(b0); b1.printLog[0] = { id: 'J1', status: 'printing', rev: 4 };
  g.note(Folded.entriesFor(b0, b1, ['printLog']));
  const b2 = clone(b1); b2.printLog[0] = { id: 'J1', status: 'completed', rev: 5 };
  g.note(Folded.entriesFor(b1, b2, ['printLog']));
  const out = g.reconcile(windowSave, clone(b2));
  assert.equal(out.printLog[0].status, 'completed');
  assert.deepEqual(kept, [], 'the window held the copy from before the FIRST fold: nothing of its own to keep');
  // Edited there, it IS kept.
  const w2 = clone(b0); w2.printLog[0].notes = 'typed here';
  g.note(Folded.entriesFor(b0, b1, ['printLog']));
  g.reconcile(w2, clone(b2));
  assert.equal(kept.length, 1);
});

test('the same content at a LOWER rev is still behind (the rev is not put back down)', () => {
  const { g, after, windowSave } = race((b) => { b.printLog[0] = { id: 'J1', status: 'pending', rev: 4 }; return b; });
  const out = g.reconcile(windowSave, clone(after));
  assert.equal(out.printLog[0].rev, 4);
});

test('BOUNDED: past the cap the oldest entries go first, never the fold being noted', () => {
  const g = Folded.createPhoneFolded({ max: 3 });
  g.note([1, 2].map((n) => ({ collection: 'clients', id: 'old' + n, rev: 1 })));
  g.note([1, 2, 3, 4, 5].map((n) => ({ collection: 'clients', id: 'C' + n, rev: 1 })));
  assert.equal(g.size(), 5, 'a fold larger than the cap keeps all its own entries');
  g.note([{ collection: 'clients', id: 'D1', rev: 1 }]);
  assert.equal(g.size(), 3, 'the next fold brings it back to the cap');
});

test('nothing pending: the save is untouched (the same object back)', () => {
  const g = Folded.createPhoneFolded();
  const w = BOOK();
  assert.equal(g.reconcile(w, BOOK()), w);
  assert.deepEqual(w, BOOK());
});
