'use strict';
/**
 * A fold that changes a record's content raises its rev (lib/sync.js applyDeltas, the equal-rev
 * tie-break taking the incoming copy; the Mac's sync-tie-break-rev-stamp.md, Dev Hub Dec 5).
 * Vectors generated from the lib; this fails when they drift, pins the answers by hand, and shows
 * the stamp neither double-bumps on the next save nor ping-pongs between devices.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const S = require('../lib/sync.js');
const G = require('../scripts/write-sync-tie-stamp-vectors.js');

test('the vectors file is exactly what the lib generates (regenerate: node scripts/write-sync-tie-stamp-vectors.js)', () => {
  assert.equal(fs.readFileSync(G.OUT, 'utf8'), JSON.stringify(G.build(), null, 2) + '\n');
});

test('the answers, pinned by hand', () => {
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  const at = (start) => V.cases.find((c) => c.name.startsWith(start));
  const inc = at('a tie where the INCOMING copy wins');
  assert.equal(inc.expect.record.rev, 9, 'stamped rev + 1');
  assert.equal(inc.expect.record.updatedAt, inc.incoming.updatedAt, 'keeping the incoming updatedAt');
  assert.equal(inc.expect.record.paidAmount, 300);
  assert.equal(at('a tie where the LOCAL copy wins').expect.record.rev, 8);
  assert.equal(at('a HIGHER incoming rev').expect.record.rev, 9, 'taken at its own rev, no + 1');
  assert.equal(at('derivedWins').expect.record.rev, 4);
  assert.equal(at('the same content at the same rev').expect.record.rev, 9);
  assert.equal(V.converge.deviceA.record.rev, 9);
  assert.deepEqual(V.converge.deviceA.record, V.converge.deviceB.record, 'two devices, one winner, one record');
  assert.deepEqual([V.converge.meet.applied, V.converge.meet.skipped, V.converge.meet.conflicts], [0, 1, 0], 'meeting again is a re-send');
});

test('the stamp does not double-bump on the next save, and the next push sends it once', () => {
  S.setScope('tie-stamp-save');
  const book = { printLog: [{ id: 'J1', rev: 8, updatedAt: '2026-12-02T09:00:00.000Z', note: 'kept' }], tombstones: [] };
  S.seedIndex(book);
  S.applyDeltas(book, { deltas: [{ collection: 'printLog', record: { id: 'J1', rev: 8, updatedAt: '2026-12-02T10:00:00.000Z', paidAmount: 300 } }], tombstones: [] });
  assert.equal(book.printLog[0].rev, 9);
  const saved = S.stampChanges(book);
  assert.equal(book.printLog[0].rev, 9, 'stampChanges sees no change: the index learnt the stamped content');
  assert.deepEqual(saved.changed || [], []);
  const out = S.extractDeltas(book, { rev: 0, ts: '' });
  assert.ok(out.deltas.some((d) => d.record.id === 'J1' && d.record.rev === 9), 'the stamped record goes out');
});

test('no ping-pong: two devices settle within one extra exchange and stay settled over three', () => {
  const dev = (name, rec) => { S.setScope(name); const b = { printLog: [rec], tombstones: [] }; S.seedIndex(b); return b; };
  const loser = { id: 'J1', rev: 8, updatedAt: '2026-12-02T09:00:00.000Z', note: 'kept on the Mac' };
  const winner = { id: 'J1', rev: 8, updatedAt: '2026-12-02T10:00:00.000Z', paidAmount: 300 };
  const M = dev('tie-pp-M', Object.assign({}, loser));
  const L = dev('tie-pp-L', Object.assign({}, winner));
  const revs = [];
  for (let round = 0; round < 3; round++) {
    const toL = M.printLog.map((r) => JSON.parse(JSON.stringify(r)));
    const toM = L.printLog.map((r) => JSON.parse(JSON.stringify(r)));
    S.setScope('tie-pp-L'); S.applyDeltas(L, { deltas: toL.map((r) => ({ collection: 'printLog', record: r })), tombstones: [] });
    S.setScope('tie-pp-M'); S.applyDeltas(M, { deltas: toM.map((r) => ({ collection: 'printLog', record: r })), tombstones: [] });
    revs.push([M.printLog[0].rev, L.printLog[0].rev]);
  }
  assert.deepEqual(revs[1], revs[2], 'the third exchange changes nothing');
  assert.equal(revs[2][0], revs[2][1], 'both devices on one rev');
  assert.ok(revs[2][0] <= 9, 'at most one extra rev for the tie, never a climb');
  assert.equal(M.printLog[0].paidAmount, 300);
  assert.deepEqual(M.printLog[0], L.printLog[0]);
});
