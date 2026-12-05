#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/sync-updatedat-vectors.json FROM lib/sync.js (the reference): an edit's
 * updatedAt never goes backwards on a record (design C of the tie stamp). nextUpdatedAt(prev, now)
 * is `now`, unless the record already says a later time (or the same), and then 1 ms after it.
 * The Mac and iPhone port it in Swift against this file. test/sync-updatedat.test.js fails if the
 * file and the lib drift.
 *
 *   node scripts/write-sync-updatedat-vectors.js            write the file
 *   node scripts/write-sync-updatedat-vectors.js --check    exit 1 if it is out of date
 *
 * Two sections: `next` ({ prev, now, out }), the pure rule; and `stamp` ({ name, before, now,
 * edit, after }), stampChanges on one record at a pinned clock, created and changed alike.
 */
process.env.TZ = 'UTC';   // before any Date use: the rule reads ISO instants, never local time
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'sync-updatedat-vectors.json');
const NOW = '2026-12-02T10:00:00.000Z';

const NEXT = [
  ['the record\'s time is earlier: now', '2026-12-02T09:00:00.000Z', NOW],
  ['the record\'s time is LATER (this clock is behind): 1 ms after it', '2026-12-02T11:00:00.000Z', NOW],
  ['the record\'s time is exactly now: 1 ms after it', NOW, NOW],
  ['1 ms later: 1 ms after that', '2026-12-02T10:00:00.001Z', NOW],
  ['across a second boundary', '2026-12-02T10:00:00.999Z', NOW],
  ['across midnight and a year', '2026-12-31T23:59:59.999Z', '2026-12-31T23:00:00.000Z'],
  ['exactly 24 h ahead: still carried, 1 ms after it', '2026-12-03T10:00:00.000Z', NOW],
  ['24 h + 1 ms ahead: a broken clock, stamp now (the record heals)', '2026-12-03T10:00:00.001Z', NOW],
  ['2099: a broken clock, stamp now', '2099-01-01T00:00:00.000Z', NOW],
  ['the Date limit (+275760): not the exact form, stamp now (never throws)', '+275760-09-13T00:00:00.000Z', NOW],
  ['no time on the record: now', undefined, NOW],
  ['an empty time: now', '', NOW],
  ['an unreadable time: now', 'yesterday', NOW],
  ['a number, not a string: now', 1796205600000, NOW],
  ['IGNORED, no Z (Date.parse reads it as local time): now', '2026-12-02T10:30:00.000', NOW],
  ['IGNORED, no milliseconds (its string order is not its time order): now', '2026-12-02T10:30:00Z', NOW],
  ['IGNORED, an offset: now', '2026-12-02T13:30:00.000+03:00', NOW],
  ['IGNORED, a lowercase z: now', '2026-12-02T10:30:00.000z', NOW],
  ['IGNORED, a bare year: now', '2099', NOW],
  ['IGNORED, microseconds: now', '2026-12-02T10:30:00.000000Z', NOW],
  ['now itself in another spelling: answered in toISOString form', '2026-12-02T08:00:00.000Z', '2026-12-02T13:00:00+03:00'],
];

/** stampChanges on one record, with the clock pinned to `now`. */
function stampAt(before, now, edit, seeded) {
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return new RealDate(now).getTime(); }
  };
  try {
    S.setScope('updatedat-vec-' + Math.random());
    const book = { printLog: [JSON.parse(JSON.stringify(before))], tombstones: [] };
    if (seeded) S.seedIndex(book);
    Object.assign(book.printLog[0], edit);
    S.stampChanges(book);
    return book.printLog[0];
  } finally { global.Date = RealDate; }
}

const STAMP = [
  { name: 'an edit on a copy pulled from a device whose clock was ahead: later than that copy, rev + 1',
    before: { id: 'J1', rev: 8, updatedAt: '2026-12-02T11:00:00.000Z', note: 'B' }, now: NOW, edit: { note: 'C, edited from B' }, seeded: true },
  { name: 'an ordinary edit, the clock ahead of the record: now',
    before: { id: 'J1', rev: 8, updatedAt: '2026-12-02T09:00:00.000Z', note: 'B' }, now: NOW, edit: { note: 'C' }, seeded: true },
  { name: 'no change: nothing stamped',
    before: { id: 'J1', rev: 8, updatedAt: '2026-12-02T11:00:00.000Z', note: 'B' }, now: NOW, edit: {}, seeded: true },
  { name: 'a new record that already carries a later time: 1 ms after it',
    before: { id: 'J2', updatedAt: '2026-12-02T11:00:00.000Z', note: 'new' }, now: NOW, edit: {}, seeded: false },
  { name: 'a new record with none: now',
    before: { id: 'J3', note: 'new' }, now: NOW, edit: {}, seeded: false },
  { name: 'an editor that writes its own (slow) ISO time first: the parent\'s time is read from the change index, so still after it',
    before: { id: 'M1', rev: 4, updatedAt: '2026-12-02T11:00:00.000Z', name: 'Printer' }, now: NOW, edit: { name: 'Printer 2', updatedAt: '2026-12-02T07:00:00.000Z' }, seeded: true },
  { name: 'an editor that writes Date.now() as a NUMBER first: the same',
    before: { id: 'P1', rev: 2, updatedAt: '2026-12-02T11:00:00.000Z', name: 'Part' }, now: NOW, edit: { name: 'Part 2', updatedAt: 1796180400000 }, seeded: true },
  { name: 'a parent stamped by a broken clock (2099): the edit stamps now, healing the record',
    before: { id: 'J4', rev: 3, updatedAt: '2099-01-01T00:00:00.000Z', note: 'x' }, now: NOW, edit: { note: 'y' }, seeded: true },
];

function build() {
  return {
    about: 'Generated by scripts/write-sync-updatedat-vectors.js from lib/sync.js (the reference), under TZ=UTC. Do not edit by hand. '
      + 'An edit\'s updatedAt never goes backwards on a record: nextUpdatedAt(prev, now) is now, unless prev is in the EXACT toISOString '
      + 'form (/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/) and at or after now and at most 24 h (86400000 ms) after it; then '
      + 'prev + 1 ms. Always in toISOString form; anything else, or a result that is not a finite time, stamps now. stampChanges uses it '
      + 'for a created record (prev = its own updatedAt) and a changed one (prev = the time the change index last saw for it, as loaded '
      + 'or merged, so an editor that overwrote updatedAt first does not hide it). `next`: { name, prev, now, out } (prev absent = no time on the '
      + 'record). `stamp`: { name, before, now, edit, seeded, after }: one record, the clock pinned to now; seeded = the record was '
      + 'already known to the change index (an edit), else it is new.',
    next: NEXT.map(([name, prev, now]) => Object.assign({ name }, prev === undefined ? {} : { prev }, { now, out: S.nextUpdatedAt(prev, now) })),
    stamp: STAMP.map((c) => Object.assign({}, c, { after: stampAt(c.before, c.now, c.edit, c.seeded) })),
  };
}

if (require.main === module) {
  const text = JSON.stringify(build(), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (now !== text) { console.error('test/fixtures/sync-updatedat-vectors.json is out of date: node scripts/write-sync-updatedat-vectors.js'); process.exit(1); }
    console.log('sync-updatedat vectors up to date');
  } else {
    fs.writeFileSync(OUT, text);
    console.log('wrote', path.relative(process.cwd(), OUT));
  }
}

module.exports = { build, OUT };
