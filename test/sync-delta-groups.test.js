'use strict';
/**
 * A move's records land together, or not at all (audit iPhone H3, Dec 3; spec by the Mac lane,
 * amended by Dev Hub). A phone that finishes a job sends the job's row and the spool deductions of
 * that move under one `group`. Judged one by one, a stale job row was skipped while its fresh
 * deductions landed: a job finished twice deducted twice. lib/sync.js applyDeltas holds the whole
 * group when any member is stale or in conflict.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Sync = require('../lib/sync');

const book = () => ({
  printLog: [{ id: 'J1', status: 'completed', rev: 5, updatedAt: '2026-12-03T10:00:00.000Z', timestamp: '2026-12-01T09:00:00.000Z' }],
  inventory: [{ id: 'S1', remaining: 800, rev: 3, updatedAt: '2026-12-03T09:00:00.000Z' }],
  tombstones: [],
});
const job = (rev, extra) => ({ collection: 'printLog', group: 'g1', record: Object.assign({ id: 'J1', status: 'completed', rev, updatedAt: '2026-12-03T11:00:00.000Z', timestamp: '2026-12-01T09:00:00.000Z' }, extra) });
const spool = (rev, remaining, g = 'g1') => ({ collection: 'inventory', group: g, record: { id: 'S1', remaining, rev, updatedAt: '2026-12-03T11:00:00.000Z' } });

test('vector: a stale job beside a fresh spool deduction: NOTHING applied, the group held, the job named stale', () => {
  const b = book();
  const r = Sync.applyDeltas(b, { deltas: [job(4), spool(4, 760)] });
  assert.equal(r.applied, 0);
  assert.equal(r.skipped, 2, 'skipped still counts every record not applied');
  assert.deepEqual(r.heldGroups, ['g1']);
  assert.deepEqual(r.stale, [{ collection: 'printLog', id: 'J1', reason: 'stale', group: 'g1' }]);
  assert.equal(b.inventory[0].remaining, 800, 'the filament was NOT deducted a second time');
});

test('vector: all fresh: everything applied, nothing held', () => {
  const b = book();
  const r = Sync.applyDeltas(b, { deltas: [job(6), spool(4, 760)] });
  assert.equal(r.applied, 2);
  assert.deepEqual(r.heldGroups, []);
  assert.deepEqual(r.stale, []);
  assert.equal(b.inventory[0].remaining, 760);
  assert.equal(b.printLog[0].rev, 6);
});

test('vector: an ungrouped stale row beside a fresh group: the group applied, the row skipped (and named)', () => {
  const b = book();
  b.clients = [{ id: 'C1', name: 'Amal', rev: 9 }];
  const r = Sync.applyDeltas(b, { deltas: [job(6), spool(4, 760), { collection: 'clients', record: { id: 'C1', name: 'Old', rev: 2 } }] });
  assert.equal(r.applied, 2);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.heldGroups, []);
  assert.deepEqual(r.stale, [{ collection: 'clients', id: 'C1', reason: 'stale' }]);
  assert.equal(b.clients[0].name, 'Amal');
});

test('vector: a group resent after it landed: a no-op, nothing held, nothing stale', () => {
  const b = book();
  const batch = { deltas: [job(6), spool(4, 760)] };
  Sync.applyDeltas(b, batch);
  const before = JSON.stringify(b);
  const r = Sync.applyDeltas(b, JSON.parse(JSON.stringify(batch)));
  assert.equal(r.applied, 0);
  assert.deepEqual(r.heldGroups, []);
  assert.deepEqual(r.stale, []);
  assert.equal(JSON.stringify(b), before, 'nothing changed');
});

test('a tie with different content (a conflict) holds the group too, named with reason "conflict"', () => {
  const b = book();
  const r = Sync.applyDeltas(b, { deltas: [job(5, { status: 'shipped' }), spool(4, 760)] });
  assert.equal(r.applied, 0);
  assert.deepEqual(r.heldGroups, ['g1']);
  assert.deepEqual(r.stale, [{ collection: 'printLog', id: 'J1', reason: 'conflict', group: 'g1' }]);
  assert.equal(b.inventory[0].remaining, 800);
});

test('a record already deleted here holds its group; a held group\'s tombstones are not applied or recorded', () => {
  const b = book();
  b.tombstones = [{ collection: 'printLog', id: 'J9', rev: 2, deletedAt: '2026-12-02T00:00:00.000Z' }];
  const r = Sync.applyDeltas(b, {
    deltas: [{ collection: 'printLog', group: 'g2', record: { id: 'J9', rev: 1 } }, spool(4, 700, 'g2')],
    tombstones: [{ collection: 'inventory', id: 'S1', rev: 4, deletedAt: '2026-12-03T00:00:00.000Z', group: 'g2' }],
  });
  assert.deepEqual(r.heldGroups, ['g2']);
  assert.equal(b.inventory.length, 1, 'the held group\'s delete did not run');
  assert.equal(b.tombstones.length, 1, 'nor was it recorded');
});

test('two groups in one batch are judged apart; an ungrouped batch gets exactly the old result', () => {
  const b = book();
  b.inventory.push({ id: 'S2', remaining: 500, rev: 1 });
  const r = Sync.applyDeltas(b, { deltas: [job(4), spool(4, 760),
    { collection: 'inventory', group: 'g3', record: { id: 'S2', remaining: 450, rev: 2 } }] });
  assert.deepEqual(r.heldGroups, ['g1']);
  assert.equal(b.inventory.find((s) => s.id === 'S2').remaining, 450, 'the other move landed');
  const plain = Sync.applyDeltas(book(), { deltas: [{ collection: 'inventory', record: { id: 'S1', remaining: 1, rev: 9 } }] });
  assert.deepEqual(Object.keys(plain).sort(), ['applied', 'conflicts', 'recorded', 'removed', 'skipped'], 'no new keys without a group');
});
