'use strict';
/**
 * An edit's updatedAt never goes backwards on a record (lib/sync.js nextUpdatedAt, used by
 * stampChanges; design C of the tie stamp, from the review of #3018, finding 3). The
 * vectors are generated from the lib; this fails when they drift, pins the rule by hand, and runs
 * the case that motivated it: a device whose clock is BEHIND edits a stamped copy, and its edit
 * must win the equal-rev tie against the very copy it was made from.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const G = require('../scripts/write-sync-updatedat-vectors.js');

const ENGINE = path.join(__dirname, '..', 'lib', 'sync.js');
function load() { delete require.cache[require.resolve(ENGINE)]; return require(ENGINE); }
const S = load();

test('the vectors file is exactly what the lib generates (regenerate: node scripts/write-sync-updatedat-vectors.js)', () => {
  // Generated under TZ=UTC: check in a child that starts that way, whatever this process's zone.
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-sync-updatedat-vectors.js'), '--check'],
    { env: Object.assign({}, process.env, { TZ: 'UTC' }), encoding: 'utf8' });
  assert.match(out, /up to date/);
});

test('the rule, pinned by hand', () => {
  const N = '2026-12-02T10:00:00.000Z';
  assert.equal(S.nextUpdatedAt('2026-12-02T09:00:00.000Z', N), N, 'earlier: now');
  assert.equal(S.nextUpdatedAt('2026-12-02T11:00:00.000Z', N), '2026-12-02T11:00:00.001Z', 'later: 1 ms after it');
  assert.equal(S.nextUpdatedAt(N, N), '2026-12-02T10:00:00.001Z', 'equal: 1 ms after it, so an edit is never AT its parent\'s time');
  assert.equal(S.UPDATED_AT_AHEAD_MS, 24 * 3600 * 1000);
  assert.equal(S.nextUpdatedAt('2026-12-03T10:00:00.000Z', N), '2026-12-03T10:00:00.001Z', 'exactly 24 h ahead: carried');
  assert.equal(S.nextUpdatedAt('2026-12-03T10:00:00.001Z', N), N, 'past 24 h: a broken clock, now');
  assert.equal(S.nextUpdatedAt('2099-01-01T00:00:00.000Z', N), N, '2099: now, so it heals');
  assert.equal(S.nextUpdatedAt('+275760-09-13T00:00:00.000Z', N), N, 'the Date limit: now, and never throws');
  for (const loose of ['2026-12-02T10:30:00.000', '2026-12-02T10:30:00Z', '2026-12-02T13:30:00.000+03:00', '2026-12-02T10:30:00.000z', '2099', undefined, 1796205600000, 'yesterday']) {
    assert.equal(S.nextUpdatedAt(loose, N), N, 'only the exact toISOString form counts: ' + String(loose));
  }
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  for (const c of V.next) {
    assert.match(c.out, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, c.name + ': always the exact form');
    assert.ok(Date.parse(c.out) >= Date.parse(c.now), c.name + ': never before now');
    assert.ok(Date.parse(c.out) <= Date.parse(c.now) + S.UPDATED_AT_AHEAD_MS + 1, c.name + ': never past the cap');
  }
});

/** stampChanges with the clock pinned. */
function stampAt(engine, book, nowIso) {
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [nowIso])); }
    static now() { return new RealDate(nowIso).getTime(); }
  };
  try { return engine.stampChanges(book); } finally { global.Date = RealDate; }
}

test('sim1 case 5 (review of #3018): a device whose clock runs BEHIND edits a stamped copy, and its edit wins the tie', () => {
  const T = (h) => `2026-12-02T${String(h).padStart(2, '0')}:00:00.000Z`;
  const one = (r) => ({ deltas: [{ collection: 'printLog', record: JSON.parse(JSON.stringify(r)) }], tombstones: [] });
  // M settles a tie between A@8 (09:00) and B@8 (10:00): B wins, stamped B@9 at 10:00.
  const M = load(); M.setScope('c5-M');
  const mBook = { printLog: [{ id: 'J1', rev: 8, updatedAt: T(9), note: 'A' }], tombstones: [] };
  M.seedIndex(mBook);
  M.applyDeltas(mBook, one({ id: 'J1', rev: 8, updatedAt: T(10), note: 'B' }), { stampTies: true });
  assert.deepEqual([mBook.printLog[0].rev, mBook.printLog[0].note], [9, 'B']);
  // D pulled B@8 and records a payment on a clock reading 07:00: an ordinary edit through stampChanges.
  const D = load(); D.setScope('c5-D');
  const dBook = { printLog: [{ id: 'J1', rev: 8, updatedAt: T(10), note: 'B' }], tombstones: [] };
  D.seedIndex(dBook);
  dBook.printLog[0].paidAmount = 300;
  stampAt(D, dBook, T(7));
  assert.equal(dBook.printLog[0].rev, 9);
  assert.equal(dBook.printLog[0].updatedAt, '2026-12-02T10:00:00.001Z', 'later than the copy it was made from, whatever the clock says');
  // They meet at rev 9: the descendant wins on both sides, and the payment survives.
  const fromM = JSON.parse(JSON.stringify(mBook.printLog[0]));
  M.applyDeltas(mBook, one(dBook.printLog[0]), { stampTies: true });
  D.applyDeltas(dBook, one(fromM), { stampTies: true });
  assert.equal(mBook.printLog[0].paidAmount, 300, 'C descends from B, so C survives on M');
  assert.equal(dBook.printLog[0].paidAmount, 300, 'and on D');
  assert.equal(mBook.printLog[0].updatedAt, dBook.printLog[0].updatedAt);
});

test('a slow-clock MACHINE edit (renderer/machines.js writes its own ISO now first): still after the parent, read from the index', () => {
  const T = (h) => `2026-12-02T${String(h).padStart(2, '0')}:00:00.000Z`;
  const D = load(); D.setScope('slow-machine');
  const book = { machines: [{ id: 'M1', rev: 4, updatedAt: T(11), name: 'Prusa' }], tombstones: [] };
  D.seedIndex(book);
  // The editor stamps its own clock (07:00) before the save, as machines.js:2662 does.
  Object.assign(book.machines[0], { name: 'Prusa CORE One', updatedAt: T(7) });
  stampAt(D, book, T(7));
  assert.equal(book.machines[0].rev, 5);
  assert.equal(book.machines[0].updatedAt, '2026-12-02T11:00:00.001Z', 'after the parent the device loaded, not the editor\'s 07:00');
  // And a number written by an editor (Date.now(), printfiles.js) is the same.
  book.machines[0].name = 'Prusa CORE One L';
  book.machines[0].updatedAt = new Date(T(7)).getTime();
  stampAt(D, book, T(7));
  assert.equal(book.machines[0].updatedAt, '2026-12-02T11:00:00.002Z');
});

test('a merge that brings a LATER copy (noteSynced) sets the parent time: a slow-clock edit, no reseed, is after it', () => {
  const T = (h) => `2026-12-02T${String(h).padStart(2, '0')}:00:00.000Z`;
  const D = load(); D.setScope('note-synced-at');
  const book = { printLog: [{ id: 'J1', rev: 8, updatedAt: T(9), note: 'old' }], tombstones: [] };
  D.seedIndex(book);
  D.applyDeltas(book, { deltas: [{ collection: 'printLog', record: { id: 'J1', rev: 9, updatedAt: T(11), note: 'newer' } }], tombstones: [] });
  // No reseed. An editor on a slow clock writes its own time and changes the content.
  Object.assign(book.printLog[0], { note: 'edited', updatedAt: T(7) });
  stampAt(D, book, T(7));
  assert.equal(book.printLog[0].updatedAt, '2026-12-02T11:00:00.001Z', 'after the merged copy (11:00), not the seeded one (09:00)');
});

test('a tie settled by stamping (noteStamped) sets the parent time: a slow-clock edit, no reseed, is after it', () => {
  const T = (h) => `2026-12-02T${String(h).padStart(2, '0')}:00:00.000Z`;
  const D = load(); D.setScope('note-stamped-at');
  const book = { printLog: [{ id: 'J1', rev: 8, updatedAt: T(9), note: 'ours' }], tombstones: [] };
  D.seedIndex(book);
  D.applyDeltas(book, { deltas: [{ collection: 'printLog', record: { id: 'J1', rev: 8, updatedAt: T(11), note: 'theirs' } }], tombstones: [] }, { stampTies: true });
  assert.equal(book.printLog[0].rev, 9);
  Object.assign(book.printLog[0], { note: 'edited', updatedAt: T(7) });
  stampAt(D, book, T(7));
  assert.equal(book.printLog[0].updatedAt, '2026-12-02T11:00:00.001Z', 'after the stamped copy (11:00)');
});

test('an editor writing a SLOW time with no content change cannot lower the parent time', () => {
  const T = (h) => `2026-12-02T${String(h).padStart(2, '0')}:00:00.000Z`;
  const D = load(); D.setScope('no-lower');
  const book = { machines: [{ id: 'M1', rev: 4, updatedAt: T(11), name: 'Prusa' }], tombstones: [] };
  D.seedIndex(book);
  book.machines[0].updatedAt = T(7);          // a time only: no content change, nothing stamped
  assert.deepEqual(stampAt(D, book, T(7)).changed, []);
  book.machines[0].name = 'Prusa CORE One';    // then a real edit
  stampAt(D, book, T(7));
  assert.equal(book.machines[0].updatedAt, '2026-12-02T11:00:00.001Z', 'still after 11:00, not the slow 07:00 written in between');
});

test('with the tie stamp off (as shipped), the rule changes nothing but the time an edit carries', () => {
  const T = (h) => `2026-12-02T${String(h).padStart(2, '0')}:00:00.000Z`;
  const D = load(); D.setScope('c5-off');
  const book = { printLog: [{ id: 'J1', rev: 8, updatedAt: T(10), note: 'B' }], tombstones: [] };
  D.seedIndex(book);
  book.printLog[0].note = 'C';
  const s = stampAt(D, book, T(11));
  assert.deepEqual(s.changed.map((c) => c.id), ['J1']);
  assert.equal(book.printLog[0].updatedAt, T(11), 'a clock ahead of the record stamps now, as before');
});
