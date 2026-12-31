#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/sync-tie-stamp-vectors.json FROM lib/sync.js applyDeltas (the reference):
 * settling an equal-rev tie is an edit made on top of the incoming copy. With `stampTies` on, the
 * copy kept (the local one or the incoming one, chosen as always: updatedAt, then fingerprint) gets
 * rev = inRev + 1 and the winner's updatedAt, on both sides of the tie. With it off (the default),
 * the fold is exactly the rule without it. test/sync-tie-stamp.test.js fails if the file and the
 * lib drift.
 *
 *   node scripts/write-sync-tie-stamp-vectors.js            write the file
 *   node scripts/write-sync-tie-stamp-vectors.js --check    exit 1 if it is out of date
 *
 * `winnerSends` (a host that sends such copies; it asks nothing of the other devices): the copy that wins HERE
 * is listed in `resend` and goes up as it is, at the same rev; the losing side takes it. `tiesToSend` is what
 * the host then sends, given its book and the copy the cloud has.
 *
 * Each case: { name, collection, local, incoming, expect: { off, on, winnerSends } }, where each side is
 * { record, applied, skipped, conflicts, stamped } (stamped only when on). "converge": two devices
 * holding the two sides of one tie settle it with stampTies on, then meet.
 */
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'sync-tie-stamp-vectors.json');
const job = (rev, updatedAt, over) => Object.assign({ id: 'J1', rev, updatedAt, status: 'completed', price: 300 }, over || {});
const clone = (x) => JSON.parse(JSON.stringify(x));

let scopes = 0;
/** One fold: `local` (the book's copy) meets `incoming`. What the book holds after, and the counts. */
function fold(coll, local, incoming, stampTies, winnerSends) {
  S.setScope('tie-vec-' + (scopes++));
  const book = { [coll]: local ? [clone(local)] : [], tombstones: [] };
  S.seedIndex(book);
  const r = S.applyDeltas(book, { deltas: [{ collection: coll, record: clone(incoming) }], tombstones: [] }, stampTies ? { stampTies: true } : winnerSends ? { winnerSends: true, saysReplaced: true } : {});
  const out = { record: book[coll][0] || null, applied: r.applied, skipped: r.skipped, conflicts: r.conflicts.length };
  if (stampTies) out.stamped = r.stamped;
  if (winnerSends) {
    out.resend = r.resend || [];
    // The other device's edit this one replaced: named, and kept on disk by the host before anything is sent.
    out.replaced = r.conflicts.filter((c) => c.kind === 'ours_over_incoming').map(({ key, money }) => ({ key, money }));
  }
  return out;
}

const CASES = [
  {
    name: 'a tie the INCOMING copy wins (newer updatedAt, different content): on → taken at rev + 1, keeping its updatedAt; off → taken at its rev',
    coll: 'printLog',
    local: job(8, '2026-12-02T09:00:00.000Z', { note: 'kept on the Mac' }),
    incoming: job(8, '2026-12-02T10:00:00.000Z', { paidAmount: 300, note: 'paid on the laptop' }),
  },
  {
    name: 'a tie the LOCAL copy wins (it is the newer): on → kept at rev + 1 and counted applied (it must be sent); off → kept, skipped',
    coll: 'printLog',
    local: job(8, '2026-12-02T10:00:00.000Z', { paidAmount: 300 }),
    incoming: job(8, '2026-12-02T09:00:00.000Z', { note: 'older' }),
  },
  {
    name: 'equal updatedAt: the fingerprint decides, and the kept copy is stamped the same way',
    coll: 'printLog',
    local: job(8, '2026-12-02T10:00:00.000Z', { note: 'a' }),
    incoming: job(8, '2026-12-02T10:00:00.000Z', { note: 'b' }),
  },
  {
    name: 'a tie the LOCAL copy wins, and the other copy holds a payment: that payment is named',
    coll: 'printLog',
    local: job(8, '2026-12-02T10:00:00.000Z', { note: 'packed' }),
    incoming: job(8, '2026-12-02T09:00:00.000Z', { paidAmount: 40, paymentLog: [{ at: '2026-12-02', amount: 40, method: 'cash' }] }),
  },
  {
    name: 'a HIGHER incoming rev: taken as it is, never stamped (the rev already went up)',
    coll: 'printLog',
    local: job(8, '2026-12-02T09:00:00.000Z'),
    incoming: job(9, '2026-12-02T10:00:00.000Z', { paidAmount: 300 }),
  },
  {
    name: 'a LOWER incoming rev: skipped, never stamped',
    coll: 'printLog',
    local: job(9, '2026-12-02T10:00:00.000Z', { paidAmount: 300 }),
    incoming: job(8, '2026-12-02T11:00:00.000Z', { note: 'old' }),
  },
  {
    name: 'derivedWins (the same edit content, a better colour read): taken, never stamped',
    coll: 'printFiles',
    local: { id: 'PF-1', rev: 4, updatedAt: '2026-11-17T09:00:00.000Z', name: 'Bracket', coloursReader: 2, colors: [{ hex: '#111111' }] },
    incoming: { id: 'PF-1', rev: 4, updatedAt: '2026-11-17T09:00:00.000Z', name: 'Bracket', coloursReader: 3, colors: [{ hex: '#222222' }] },
  },
  {
    name: 'the same content at the same rev (a re-send): skipped, never stamped',
    coll: 'printLog',
    local: job(9, '2026-12-02T10:00:00.000Z', { paidAmount: 300 }),
    incoming: job(9, '2026-12-02T10:00:00.000Z', { paidAmount: 300 }),
  },
];

const one = (coll, rec, tombstones) => ({ [coll]: rec ? [rec] : [], tombstones: tombstones || [] });
const LATER = '2026-12-02T10:00:00.000Z', EARLIER = '2026-12-02T09:00:00.000Z';
const TIES = [
  { name: 'ours was saved last: sent', book: one('printLog', job(8, LATER, { note: 'ours' })), view: one('printLog', job(8, EARLIER, { note: 'theirs' })) },
  { name: 'theirs was saved last: not sent', book: one('printLog', job(8, EARLIER, { note: 'ours' })), view: one('printLog', job(8, LATER, { note: 'theirs' })) },
  { name: 'saved at the same moment (one edit, tidied): not sent', book: one('printLog', job(8, LATER, { note: 'ours' })), view: one('printLog', job(8, LATER, { note: 'theirs' })) },
  { name: 'the same content: not sent', book: one('printLog', job(8, LATER)), view: one('printLog', job(8, EARLIER)) },
  { name: 'ours is a version up: an ordinary change, not a tie', book: one('printLog', job(9, LATER, { note: 'ours' })), view: one('printLog', job(8, EARLIER, { note: 'theirs' })) },
  { name: 'ours is a version behind: never sent', book: one('printLog', job(7, LATER, { note: 'ours' })), view: one('printLog', job(8, EARLIER, { note: 'theirs' })) },
  { name: 'deleted here: the delete goes up, not the record', book: one('printLog', job(8, LATER, { note: 'ours' }), [{ id: 'J1', collection: 'printLog', rev: 9 }]), view: one('printLog', job(8, EARLIER, { note: 'theirs' })) },
  { name: 'two records share the id: neither is sent', book: { printLog: [job(8, LATER, { note: 'ours' }), job(8, LATER, { note: 'another' })], tombstones: [] }, view: one('printLog', job(8, EARLIER, { note: 'theirs' })) },
  { name: 'a stock ledger row is never replaced', book: one('stockMoves', { id: 'M1', rev: 1, updatedAt: LATER, grams: 5 }), view: one('stockMoves', { id: 'M1', rev: 1, updatedAt: EARLIER, grams: 4 }) },
];

// Two devices hold the two sides of one tie: A the newer copy (it wins locally), B the older (it
// takes A's). With stampTies on both stamp the SAME record at rev + 1, and meeting is a re-send.
function converge() {
  const newer = job(8, '2026-12-02T10:00:00.000Z', { paidAmount: 300, note: 'paid on the laptop' });
  const older = job(8, '2026-12-02T09:00:00.000Z', { note: 'kept on the Mac' });
  const deviceA = fold('printLog', newer, older, true);   // A holds the newer: local win
  const deviceB = fold('printLog', older, newer, true);   // B holds the older: incoming win
  const meet = fold('printLog', deviceA.record, deviceB.record, true);
  return { newer, older, deviceA, deviceB, meet };
}

function build() {
  scopes = 0;
  return {
    about: 'Generated by scripts/write-sync-tie-stamp-vectors.js from lib/sync.js applyDeltas (the reference). Do not edit by hand. '
      + 'Settling an equal-rev tie is an edit made on top of the incoming copy: with opts.stampTies on, the copy kept (local or incoming, '
      + 'chosen by updatedAt then fingerprint, as always) gets rev = inRev + 1 and the winner\'s updatedAt, is counted applied, and is listed '
      + 'in result.stamped as { collection, id, rev, baseRev: inRev, kept: "local" | "incoming" }. A higher or lower incoming rev, derivedWins '
      + 'and a re-send never stamp. With stampTies off (the default; a host turns it on only when every device in the shop stamps) the fold '
      + 'is the rule without it and the result has no `stamped`. `winnerSends` (a host that sends such copies): the copy that wins HERE, saved at another moment than the '
      + 'incoming one, KEEPS its rev and is listed in result.resend as { collection, id, rev }: a raised rev would strand the next edit of a device on an '
      + 'older app. A losing copy, one saved at the same moment, and every other case are as with it off. '
      + '`replaced` is the other device\'s edit it replaced ({ key, money }), named and kept. Each case: { name, collection, local, incoming, expect: { off, on, winnerSends } }. '
      + '"converge": the two sides of one tie, each settled with stampTies on, then meeting. '
      + '"tiesToSend": { name, book, view, send }: the records of the book that go up although the cloud (view) has that very rev, as "collection:id".',
    cases: CASES.map((c) => ({
      name: c.name, collection: c.coll, local: c.local, incoming: c.incoming,
      expect: { off: fold(c.coll, c.local, c.incoming, false), on: fold(c.coll, c.local, c.incoming, true), winnerSends: fold(c.coll, c.local, c.incoming, false, true) },
    })),
    converge: converge(),
    tiesToSend: TIES.map((c) => Object.assign({}, c, { send: S.tiesToSend(clone(c.book), clone(c.view)).map((d) => d.collection + ':' + d.record.id) })),
  };
}

if (require.main === module) {
  const text = JSON.stringify(build(), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (now !== text) { console.error('test/fixtures/sync-tie-stamp-vectors.json is out of date: node scripts/write-sync-tie-stamp-vectors.js'); process.exit(1); }
    console.log('sync-tie-stamp vectors up to date');
  } else {
    fs.writeFileSync(OUT, text);
    console.log('wrote', path.relative(process.cwd(), OUT), CASES.length, 'cases + converge');
  }
}

module.exports = { build, OUT };
