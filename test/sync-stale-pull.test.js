'use strict';
// Stale and filed on pull (#88): the device holding the shop's book keeps its copy when a pull brings
// a change made on a stale base, or a money change inside a filed VAT return. The vectors file is
// generated from the lib; the assertions here are written by hand, so the lib is not certified by
// its own output alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js');
const G = require('../scripts/write-sync-stale-pull-vectors.js');

const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
const byName = (prefix) => V.pulls.find((c) => c.name.startsWith(prefix));
const ids = (book, coll) => (book[coll] || []).map((r) => [r.id, r.rev]);

test('the vectors file is exactly what the lib generates (regenerate: node scripts/write-sync-stale-pull-vectors.js)', () => {
  assert.equal(fs.readFileSync(G.OUT, 'utf8'), G.text());
});

test('stale edits: the authority keeps its copy, bumped whenever the incoming rev is at or above its own', () => {
  const higher = byName('1.').expect;
  assert.deepEqual(ids(higher.after, 'printLog'), [['J1', 10]]);
  assert.equal(higher.after.printLog[0].paidAmount, 300, 'the payment recorded on the authority survives');
  assert.equal(higher.after.printLog[0].note, undefined, "the phone's copy is not taken");
  assert.equal(higher.after.printLog[0].updatedAt, V.now);
  assert.deepEqual(higher.losses.map((l) => [l.kind, l.reason, l.incoming.record.note]), [['replaced', 'stale', 'phone']]);
  assert.deepEqual(higher.replaced, [{ collection: 'printLog', id: 'J1', rev: 9 }]);
  assert.deepEqual(ids(byName('2b.').expect.after, 'printLog'), [['J1', 9]], 'an equal rev is bumped (review 1)');
  const lower = byName('2.').expect;
  assert.deepEqual(ids(lower.after, 'printLog'), [['J1', 9]], 'strictly lower: not bumped');
  assert.equal(lower.after.printLog[0].updatedAt, '2026-12-01T10:00:00.000Z', 'and not re-stamped');
  assert.deepEqual([lower.stale, lower.losses, lower.replaced], [[], [], []],
    'never flagged (#3085 review 3): rev-wins drops it everywhere, and it is what an answered replay looks like');
});

test('not stale: a fresh base, no baseRev, an older pusher, a created record, authority false', () => {
  for (const p of ['3.', '4a.', '4b.', '5.', '13.']) {
    const e = byName(p).expect;
    assert.deepEqual([e.stale, e.filed, e.losses, e.replaced], [[], [], [], []], p);
  }
  assert.equal(byName('4b.').expect.after.printLog[0].note, 'phone', 'an older pusher folds as today');
  assert.equal(byName('5.').expect.after.printLog[0].note, 'phone', 'a follower folds as today');
  assert.deepEqual(byName('12.').expect.stale.map((s) => s.baseRev), [null], 'a non-numeric baseRev is stale, echoed as null');
});

test('authority false or absent: both judges return nothing for every case, so the pull is today\'s fold byte for byte', () => {
  for (const c of V.pulls) {
    for (const opts of [{}, { authority: false }, { authority: 'yes' }, undefined]) {
      assert.deepEqual(S.staleOnPull(c.before, c.payloads, opts), [], c.name);
      assert.deepEqual(S.filedOnPull(c.before, c.payloads, Object.assign({ settings: c.before.settings }, opts)), [], c.name);
    }
  }
  // And keepOnPull with nothing flagged leaves the folded book exactly as the fold left it.
  const book = JSON.parse(JSON.stringify(byName('1.').before));
  const copy = JSON.parse(JSON.stringify(book));
  assert.deepEqual(S.keepOnPull(byName('1.').before, book, [], { now: V.now }), { losses: [], replaced: [] });
  assert.deepEqual(book, Object.assign(copy, { tombstones: copy.tombstones || [] }));
});

test('deletes: a stale edit of a deleted record is answered with a tombstone above it; a stale DELETE stands (option ii)', () => {
  const gone = byName('6.').expect;
  assert.deepEqual(gone.after.printLog, []);
  assert.deepEqual(gone.after.tombstones.map((t) => [t.id, t.rev]), [['J2', 7]], 'max(tombstone 5, incoming 6) + 1');
  assert.deepEqual(ids(byName('6b.').expect.after, 'printLog'), []);
  const stood = byName('7.').expect;
  assert.deepEqual(stood.after.printLog, [], 'the delete converges: the authority does not fight it');
  assert.deepEqual(stood.replaced, [], 'nothing named: the phone\'s delete was not replaced');
  assert.equal(stood.losses[0].kind, 'delete_stood');
  assert.equal(stood.losses[0].record.paidAmount, 300, 'the whole record is kept for the owner to add again');
  assert.deepEqual(byName('8.').expect.stale, [], 'a delete of a record already gone is not stale');
});

test('two payloads on one key: the same result in either order', () => {
  const c = G.PULLS.find((x) => x.name.startsWith('9.'));
  const a = G.runPull(c);
  const b = G.runPull(c, c.payloads.slice().reverse());
  assert.deepEqual(a.stale, b.stale);
  assert.deepEqual(a.after, b.after);
  assert.deepEqual(a.losses, b.losses);
  assert.deepEqual(ids(a.after, 'printLog'), [['J1', 11]], 'above the higher incoming rev (10)');
});

test('secrets: the kept copy is the authority\'s own; the masked value is never taken', () => {
  const m = byName('11.').expect.after.machines[0];
  assert.equal(m.apiKey, 'sealed-key');
  assert.equal(m.name, 'Printer');
});

test('filed periods: raw money moves in or into a filed return are kept back; notes and open quarters are not', () => {
  assert.deepEqual(byName('F1.').expect.after.expenses, [], 'a new expense into a filed return is removed');
  assert.deepEqual(byName('F1.').expect.after.tombstones.map((t) => [t.id, t.rev]), [['E-NEW', 2]]);
  assert.deepEqual(byName('F2.').expect.filed, []);
  assert.equal(byName('F3.').expect.after.expenses[0].amount, 115);
  assert.equal(byName('F3.').expect.after.expenses[0].rev, 5);
  assert.deepEqual(byName('F4.').expect.filed, [], 'a note-only edit is not a money move');
  assert.equal(byName('F5.').expect.after.expenses[0].date, '2026-10-05', 'moved INTO a filed return: kept where it was');
  assert.equal(byName('F6.').expect.losses[0].kind, 'delete_stood');
  assert.equal(byName('F6.').expect.losses[0].period, '2026-Q3');
  assert.equal(byName('F7.').expect.filed.length, 1, '"115" is not 115');
  assert.equal(byName('F8.').expect.filed.length, 1, 'an emptied date is held by the old one');
  assert.deepEqual(byName('F9.').expect.filed, [], 'blank and "other" are one bucket');
  assert.deepEqual(byName('F10.').expect.filed, [], 'settings lost: nothing flagged on a guess');
  const both = byName('F11.').expect;
  assert.deepEqual(both.losses.map((l) => [l.reason, l.period]), [['filed_period', '2026-Q3']], 'one entry, the filed reason');
});

test('ties: a bump meeting a third device\'s equal rev is settled by the ordinary tie rules', () => {
  const [off, on] = V.ties;
  assert.equal(off.stampTies, false);
  assert.equal(on.stampTies, true);
  assert.equal(on.after.printLog[0].rev, 11, 'stamped above the tie when the shop stamps');
});

test('the pushing device\'s notice: only when the envelope names exactly a rev it pushed', () => {
  assert.deepEqual(V.notices.map((n) => n.expect.length), [1, 0, 0]);
});

test('payloads and the book before are never written', () => {
  for (const c of G.PULLS) {
    const before = JSON.stringify(c.before), payloads = JSON.stringify(c.payloads);
    G.runPull(c);
    assert.equal(JSON.stringify(c.before), before, c.name);
    assert.equal(JSON.stringify(c.payloads), payloads, c.name);
  }
});

test('the desktop hook: runs only for an authority, and the desktop never says it is one (Dev Hub: option c)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cloud-sync.js'), 'utf8');
  assert.match(src, /if \(deps\.authority === true && Array\.isArray\(r\.payloads\) && r\.payloads\.length\) \{/);
  const settings = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.js'), 'utf8');
  const deps = settings.slice(settings.indexOf('function cloudSyncDeps('), settings.indexOf('\n}\n', settings.indexOf('function cloudSyncDeps(')));
  assert.doesNotMatch(deps, /authority/, 'no authority until the server records which device holds the book');
});

/* ── #3085 Fable review ─────────────────────────────────────────────── */

test('review 1: names that are not record collections are never judged or written', () => {
  const e = byName('R1.').expect;
  assert.deepEqual([e.stale, e.losses], [[], []]);
  assert.deepEqual(e.after.settings, { currency: 'SAR' }, 'settings is still the object it was');
  // And keepOnPull refuses one handed to it directly.
  const before = { settings: { a: 1 }, printLog: [], tombstones: [] };
  const after = JSON.parse(JSON.stringify(before));
  const bad = ['settings', 'tombstones', 'constructor', '__proto__'].map((c) => ({ collection: c, id: 'X', incomingRev: 9, incoming: { kind: 'delta', record: { id: 'X', rev: 9 } } }));
  assert.deepEqual(S.keepOnPull(before, after, bad, { now: V.now }), { losses: [], replaced: [] });
  assert.deepEqual(after.settings, { a: 1 });
  assert.ok(Array.isArray(after.tombstones) && after.tombstones.length === 0);
});

test('review 2: a tombstone for the key, here or in the pull, always wins over keeping the copy', () => {
  for (const n of ['R2.', 'R4.']) {
    const e = byName(n).expect;
    assert.equal(e.losses.length, 1, n);
    assert.equal(e.losses[0].kind, 'delete_stood', n);
    assert.deepEqual(e.replaced, [], n);
    const coll = n === 'R2.' ? 'printLog' : 'expenses';
    assert.deepEqual(e.after[coll], [], `${n}: not restored`);
    assert.ok(e.after.tombstones.some((x) => x.collection === coll), `${n}: the tombstone kept`);
  }
  assert.equal(byName('R4.').expect.losses[0].reason, 'filed_period');
});

test('review 3: the same pull again on the book it left is a no-op', () => {
  assert.ok(V.replays.length >= 10);
  for (const r of V.replays) {
    assert.deepEqual([r.expect.stale, r.expect.filed, r.expect.losses, r.expect.replaced], [[], [], [], []], r.name);
    assert.deepEqual(r.expect.after, r.book, r.name);
  }
});

test('review 4: two different copies at one rev give the same result in either order', () => {
  const c = G.PULLS.find((x) => x.name.startsWith('R3.'));
  const a = G.runPull(c), b = G.runPull(c, c.payloads.slice().reverse());
  assert.deepEqual(a, b);
  const named = a.losses[0].incoming.record.note;
  assert.ok(named === 'copy A' || named === 'copy B');
});

test('review 5: a date that cannot be placed, in a shop with filed returns, is bad_date, never "not filed"', () => {
  for (const n of ['F12.', 'F13.']) {
    const e = byName(n).expect;
    assert.deepEqual(e.filed.map((f) => f.reason), ['bad_date'], n);
    assert.deepEqual(e.losses.map((l) => l.reason), ['bad_date'], n);
  }
  assert.deepEqual(byName('F12.').expect.after.expenses[0].date, '2026-10-05', 'the authority\'s copy kept');
  for (const n of ['F14.', 'F15.', 'F16.']) assert.equal(byName(n).expect.filed.length, 1, `${n}: a money move`);
});

test('review 6: ledgers and another job sharing the id are never judged', () => {
  assert.deepEqual(byName('R5.').expect.losses, []);
  const r6 = byName('R6.').expect;
  assert.deepEqual([r6.stale, r6.losses, r6.replaced], [[], [], []]);
  assert.equal(r6.after.printLog.length, 2, 'filed beside under a collision id, as the fold does');
  assert.equal(r6.after.printLog[0].rev, 8, 'the authority\'s job untouched, not bumped');
});

test('review 7: revs no bump can be computed on are never judged', () => {
  const e = byName('R7.').expect;
  assert.deepEqual([e.stale, e.losses], [[], []]);
  assert.deepEqual(S.keepOnPull({ printLog: [{ id: 'A', rev: 1 }] }, { printLog: [{ id: 'A', rev: 1 }] },
    [{ collection: 'printLog', id: 'A', incomingRev: 2.5, incoming: { kind: 'delta', record: { id: 'A', rev: 2.5 } } }], { now: V.now }),
  { losses: [], replaced: [] });
});

test('review 8: the desktop\'s live shape (r.store merged by cloud-inbox) reaches the same result as folding the payloads', () => {
  for (const c of V.pulls) {
    assert.deepEqual(c.expectStore.losses, c.expect.losses, c.name);
    assert.deepEqual(c.expectStore.replaced, c.expect.replaced, c.name);
    assert.deepEqual(c.expectStore.after, c.expect.after, c.name);
  }
});

test('updatedAt on the kept copy: never behind its own, never more than a day ahead, an unreadable one replaced', () => {
  assert.equal(byName('R8.').expect.after.printLog[0].updatedAt, '2026-12-06T18:00:00.001Z');
  assert.equal(byName('R9.').expect.after.printLog[0].updatedAt, V.now);
  assert.equal(byName('R10.').expect.after.printLog[0].updatedAt, V.now);
});

test('filed: a lower rev is never judged; a delete the authority already made answers a new expense; a lower local tombstone is raised', () => {
  assert.deepEqual(byName('F17.').expect.filed, []);
  assert.deepEqual(byName('F18.').expect.filed, []);
  assert.deepEqual(byName('F19.').expect.after.tombstones.map((x) => [x.id, x.rev]), [['E-GONE', 3]]);
});
