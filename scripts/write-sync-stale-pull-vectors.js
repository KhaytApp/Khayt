#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/sync-stale-pull-vectors.json FROM lib/sync.js staleOnPull, filedOnPull,
 * keepOnPull and replacedNotices (#88; ~/Khayt-proposals/sync-stale-on-pull.md with Dev Hub's
 * review and amendments). The Mac ports the rules to Swift and replays this file; the iPhone
 * replays the `notices` section. test/sync-stale-pull.test.js fails if the file and the lib drift.
 *
 *   node scripts/write-sync-stale-pull-vectors.js            write the file
 *   node scripts/write-sync-stale-pull-vectors.js --check    exit 1 if it is out of date
 *
 * A `pull` case is the whole pull on the authority (or not): `before` is its book; each payload is
 * folded in turn by applyDeltas (stampTies as the case says); staleOnPull and filedOnPull judge the
 * payloads against `before`; keepOnPull puts the authority's copies back. `expect` holds the two
 * judgements, the book after, the losses and the `replaced` envelope for the authority's next push.
 * `now` is fixed so the re-stamped updatedAt is known.
 */
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'sync-stale-pull-vectors.json');
const NOW = '2026-12-06T12:00:00.000Z';
const T0 = '2026-12-01T10:00:00.000Z';
const clone = (x) => JSON.parse(JSON.stringify(x));

const job = (id, rev, over) => Object.assign({ id, rev, updatedAt: T0, status: 'completed', price: 300 }, over || {});
const d = (record, baseRev, coll) => {
  const out = { collection: coll || 'printLog', record };
  if (baseRev !== undefined) out.baseRev = baseRev;
  return out;
};
const tomb = (id, rev, baseRev, coll) => {
  const t = { collection: coll || 'printLog', id, rev, deletedAt: '2026-12-02T09:00:00.000Z' };
  if (baseRev !== undefined) t.baseRev = baseRev;
  return t;
};
const fresh = (deltas, tombstones) => ({ handlesStale: true, deltas: deltas || [], tombstones: tombstones || [] });
const old = (deltas, tombstones) => ({ deltas: deltas || [], tombstones: tombstones || [] });

const FILED = { enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q3' }] };
const exp = (id, rev, over) => Object.assign({ id, rev, date: '2026-08-10', amount: 115, vatAmount: 15, category: 'filament', updatedAt: T0 }, over || {});
const ed = (record, baseRev) => d(record, baseRev, 'expenses');

const PULLS = [
  // ── stale (staleOnPull) ──
  { name: '1. stale edit at a HIGHER rev than the authority: the authority keeps its copy, bumped to max + 1; the phone\'s copy is a loss',
    before: { printLog: [job('J1', 8, { paidAmount: 300 })], tombstones: [] },
    payloads: [fresh([d(job('J1', 9, { note: 'phone' }), 7)])] },
  { name: '2. stale edit at a LOWER rev: rev-wins already kept the authority\'s copy; no bump, the loss is still recorded',
    before: { printLog: [job('J1', 9, { paidAmount: 300 })], tombstones: [] },
    payloads: [fresh([d(job('J1', 8, { note: 'phone' }), 7)])] },
  { name: '2b. stale edit at an EQUAL rev (review 1): bumped, or the tie rules elsewhere could pick the phone\'s copy',
    before: { printLog: [job('J1', 8, { paidAmount: 300 })], tombstones: [] },
    payloads: [fresh([d(job('J1', 8, { note: 'phone' }), 7)])] },
  { name: '3. a fresh edit (baseRev is the authority\'s rev): applied as today',
    before: { printLog: [job('J1', 7)], tombstones: [] },
    payloads: [fresh([d(job('J1', 8, { note: 'phone' }), 7)])] },
  { name: '4a. an edit with no baseRev: applied as today',
    before: { printLog: [job('J1', 8)], tombstones: [] },
    payloads: [fresh([d(job('J1', 9, { note: 'phone' }))])] },
  { name: '4b. a payload without handlesStale (an older pusher): applied as today, though its baseRev is stale',
    before: { printLog: [job('J1', 8, { paidAmount: 300 })], tombstones: [] },
    payloads: [old([d(job('J1', 9, { note: 'phone' }), 7)])] },
  { name: '5. authority false: nothing is judged; the pull is today\'s fold',
    authority: false,
    before: { printLog: [job('J1', 8, { paidAmount: 300 })], tombstones: [] },
    payloads: [fresh([d(job('J1', 9, { note: 'phone' }), 7)])] },
  { name: '6. a stale edit of a record deleted here: the delete stands, its tombstone re-stamped above the incoming rev and pushed (review 2)',
    before: { printLog: [], tombstones: [{ collection: 'printLog', id: 'J2', rev: 5, deletedAt: '2026-12-01T12:00:00.000Z' }] },
    payloads: [fresh([d(job('J2', 6, { note: 'phone' }), 4)])] },
  { name: '6b. a stale edit of a record gone here with no tombstone left: removed, a tombstone written above the incoming rev',
    before: { printLog: [], tombstones: [] },
    payloads: [fresh([d(job('J3', 3), 2)])] },
  { name: '7. a stale DELETE of a record the authority has edited since (option ii, Dev Hub Dec 6): the delete stands everywhere; the authority keeps the whole record as a named loss (delete_stood) and names nothing in replaced',
    before: { printLog: [job('J1', 8, { paidAmount: 300 })], tombstones: [] },
    payloads: [fresh([], [tomb('J1', 7, 7)])] },
  { name: '8. a delete of a record already gone here: not stale',
    before: { printLog: [], tombstones: [{ collection: 'printLog', id: 'J4', rev: 3, deletedAt: '2026-12-01T12:00:00.000Z' }] },
    payloads: [fresh([], [tomb('J4', 3, 2)])] },
  { name: '9. two payloads touching one key: each judged against the book BEFORE the pull; the higher incoming rev is the one named (the test also runs the payloads in the other order)',
    before: { printLog: [job('J1', 8, { paidAmount: 300 })], tombstones: [] },
    payloads: [fresh([d(job('J1', 9, { note: 'first' }), 7)]), fresh([d(job('J1', 10, { note: 'second' }), 9)])] },
  { name: '11. secrets: the kept copy is the authority\'s own; a masked value in the incoming record is never taken',
    before: { machines: [{ id: 'M1', rev: 4, name: 'Printer', apiKey: 'sealed-key', updatedAt: T0 }], tombstones: [] },
    payloads: [fresh([d({ id: 'M1', rev: 5, name: 'Printer (phone)', apiKey: '__KHAYT_MASKED__', updatedAt: T0 }, 3, 'machines')])] },
  { name: '12. a baseRev that is not a number: stale, echoed as null',
    before: { printLog: [job('J1', 7)], tombstones: [] },
    payloads: [fresh([d(job('J1', 8), 'seven')])] },
  { name: '13. a record the phone created (no baseRev): never stale',
    before: { printLog: [], tombstones: [] },
    payloads: [fresh([d(job('NEW1', 1))])] },
  // ── filed (filedOnPull, the Dec 6 amendment) ──
  { name: 'F1. a NEW expense dated in the filed quarter: removed, a tombstone above it, the loss named',
    before: { settings: FILED, expenses: [], tombstones: [] },
    payloads: [old([ed(exp('E-NEW', 1))])] },
  { name: 'F2. a new expense in the open quarter: applied',
    before: { settings: FILED, expenses: [], tombstones: [] },
    payloads: [old([ed(exp('E-OPEN', 1, { date: '2026-10-05' }))])] },
  { name: 'F3. the amount changed on an expense in the filed quarter: the authority\'s copy kept and bumped',
    before: { settings: FILED, expenses: [exp('E-Q3', 3)], tombstones: [] },
    payloads: [old([ed(exp('E-Q3', 4, { amount: 230, vatAmount: 30 }))])] },
  { name: 'F4. a note-only edit in the filed quarter: applied',
    before: { settings: FILED, expenses: [exp('E-Q3', 3)], tombstones: [] },
    payloads: [old([ed(exp('E-Q3', 4, { note: 'receipt in the drawer' }))])] },
  { name: 'F5. an expense moved from the open quarter INTO the filed one: kept and bumped',
    before: { settings: FILED, expenses: [exp('E-Q4', 2, { date: '2026-10-05', amount: 50, vatAmount: 0 })], tombstones: [] },
    payloads: [old([ed(exp('E-Q4', 3, { date: '2026-08-20', amount: 50, vatAmount: 0 }))])] },
  { name: 'F6. an expense deleted in the filed quarter: the delete stands (option ii); the authority keeps the whole record as a named loss',
    before: { settings: FILED, expenses: [exp('E-Q3', 3)], tombstones: [] },
    payloads: [old([], [tomb('E-Q3', 3, undefined, 'expenses')])] },
  { name: 'F7. raw: the amount sent as a string, which a parser would read as unchanged: flagged',
    before: { settings: FILED, expenses: [exp('E-Q3', 3)], tombstones: [] },
    payloads: [old([ed(exp('E-Q3', 4, { amount: '115' }))])] },
  { name: 'F8. raw: the date emptied: flagged by the OLD date',
    before: { settings: FILED, expenses: [exp('E-Q3', 3)], tombstones: [] },
    payloads: [old([ed(exp('E-Q3', 4, { date: '' }))])] },
  { name: 'F9. a blank category sent back as "other" (#3050): one bucket, not a money move: applied',
    before: { settings: FILED, expenses: [exp('E-Q3', 3, { category: '' })], tombstones: [] },
    payloads: [old([ed(exp('E-Q3', 4, { category: 'other', note: 'x' }))])] },
  { name: 'F10. settings lost (settingsLostAt): which returns are filed is unknown, nothing is flagged',
    before: { settings: Object.assign({}, FILED, { settingsLostAt: '2026-12-05T08:00:00.000Z' }), expenses: [exp('E-Q3', 3)], tombstones: [] },
    payloads: [old([ed(exp('E-Q3', 4, { amount: 230 }))])] },
  { name: 'F11. stale AND filed on one key: one entry, the filed reason named',
    before: { settings: FILED, expenses: [exp('E-Q3', 5)], tombstones: [] },
    payloads: [fresh([ed(exp('E-Q3', 6, { amount: 230 }), 4)])] },
];

function runPull(c, order) {
  S._resetIndex();
  const before = clone(c.before);
  const after = clone(c.before);
  const payloads = (order || c.payloads).map(clone);
  for (const p of payloads) S.applyDeltas(after, clone(p), { appendOnly: [], stampTies: c.stampTies === true });
  const authority = c.authority !== false;
  const stale = S.staleOnPull(before, payloads, { authority });
  const filed = S.filedOnPull(before, payloads, { authority, settings: before.settings });
  const kept = S.keepOnPull(before, after, stale.concat(filed), { now: NOW });
  return { stale, filed, after, losses: kept.losses, replaced: kept.replaced };
}

// 10. A bump meeting a third device's equal rev: the ordinary tie rules, stamp on and off.
function tieCase(stampTies) {
  const r = runPull(PULLS[0]);                 // J1 kept at rev 10
  S._resetIndex();
  const book = clone(r.after);
  const third = { deltas: [{ collection: 'printLog', record: job('J1', 10, { note: 'third device', updatedAt: '2026-12-06T13:00:00.000Z' }) }], tombstones: [] };
  const res = S.applyDeltas(book, third, { appendOnly: [], stampTies });
  return { stampTies, incoming: third, after: book, result: { applied: res.applied, skipped: res.skipped, stamped: res.stamped || null } };
}

const NOTICES = [
  { name: 'the authority names exactly the rev this phone pushed: the notice', pushed: [{ collection: 'printLog', id: 'J1', rev: 9 }],
    payloads: [{ deltas: [], tombstones: [], replaced: [{ collection: 'printLog', id: 'J1', rev: 9 }] }] },
  { name: 'a later edit on the authority (higher rev, different copy, no envelope): no notice (review 3)', pushed: [{ collection: 'printLog', id: 'J1', rev: 9 }],
    payloads: [{ deltas: [{ collection: 'printLog', record: job('J1', 11, { note: 'edited on the Mac' }) }], tombstones: [] }] },
  { name: 'the envelope names another rev of the same record: no notice', pushed: [{ collection: 'printLog', id: 'J1', rev: 9 }],
    payloads: [{ deltas: [], tombstones: [], replaced: [{ collection: 'printLog', id: 'J1', rev: 8 }] }] },
];

function build() {
  return {
    about: 'Stale and filed on pull (#88): what the device holding the shop\'s book keeps when it pulls. Generated from lib/sync.js by scripts/write-sync-stale-pull-vectors.js; do not edit by hand. pulls[]: fold each payload (applyDeltas, appendOnly [], stampTies false), judge with staleOnPull and filedOnPull against `before` (authority true unless the case says false; settings = before.settings), then keepOnPull(before, after, stale ++ filed, { now }). ties[]: the book after pull 1, then a third device\'s delta at the bumped rev, settled by the ordinary tie rules. notices[]: replacedNotices(pushed, payloads).',
    now: NOW,
    pulls: PULLS.map((c) => ({ name: c.name, authority: c.authority !== false, before: c.before, payloads: c.payloads, expect: runPull(c) })),
    ties: [tieCase(false), tieCase(true)],
    notices: NOTICES.map((n) => ({ ...n, expect: S.replacedNotices(n.pushed, n.payloads) })),
  };
}

function text() { return JSON.stringify(build(), null, 1) + '\n'; }

if (require.main === module) {
  const want = text();
  if (process.argv.includes('--check')) {
    const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (have !== want) { console.error('test/fixtures/sync-stale-pull-vectors.json is out of date: node scripts/write-sync-stale-pull-vectors.js'); process.exit(1); }
    console.log('sync-stale-pull vectors up to date');
  } else {
    fs.writeFileSync(OUT, want);
    console.log('wrote', path.relative(process.cwd(), OUT));
  }
}

module.exports = { build, text, runPull, PULLS, OUT };
