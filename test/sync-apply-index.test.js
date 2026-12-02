/**
 * applyDeltas finds a record by an id → index map, not by scanning the
 * collection per delta (Nov 30: a pull that changed nothing on a 16k-model
 * library spent ~0.4 s comparing 16k ids against 16k rows). The map must give
 * EXACTLY what `findIndex` gave, through every write the merge makes.
 */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../lib/sync.js');

beforeEach(() => sync._resetIndex());

const d = (collection, record) => ({ collection, record });
const apply = (snapshot, deltas, tombstones) => sync.applyDeltas(snapshot, { deltas, tombstones: tombstones || [] });

test('a collection holding a duplicate id: the FIRST row is the one updated (as findIndex)', () => {
  const s = { clients: [{ id: 'A', rev: 1, name: 'first' }, { id: 'B', rev: 1 }, { id: 'A', rev: 1, name: 'second' }], tombstones: [] };
  const r = apply(s, [d('clients', { id: 'A', rev: 2, name: 'new' })]);
  assert.equal(r.applied, 1);
  assert.equal(s.clients[0].name, 'new', 'the first A');
  assert.equal(s.clients[2].name, 'second', 'the later duplicate is untouched');
  assert.equal(s.clients.length, 3);
});

test('a duplicate id and a tombstone: the FIRST row is removed, then the second is found at its new place', () => {
  const s = { clients: [{ id: 'A', rev: 1, n: 1 }, { id: 'B', rev: 1 }, { id: 'A', rev: 1, n: 2 }], tombstones: [] };
  const r = apply(s, [], [{ collection: 'clients', id: 'A', rev: 2 }, { collection: 'clients', id: 'A', rev: 2 }]);
  assert.equal(r.removed, 2, 'the second tombstone finds the other A after the splice (the map was rebuilt)');
  assert.deepEqual(s.clients.map((x) => x.id), ['B']);
});

test('insert then update of the same id in ONE batch: one row, the higher rev', () => {
  const s = { clients: [{ id: 'X', rev: 1 }], tombstones: [] };
  const r = apply(s, [d('clients', { id: 'N', rev: 1, v: 'a' }), d('clients', { id: 'N', rev: 3, v: 'c' }), d('clients', { id: 'N', rev: 2, v: 'b' })]);
  assert.deepEqual(s.clients.map((x) => x.id), ['X', 'N'], 'the pushed row is found by the next delta, not pushed twice');
  assert.equal(s.clients[1].v, 'c');
  assert.equal(r.applied, 2);
  assert.equal(r.skipped, 1, 'rev 2 after rev 3 is older');
});

test('several deletes in one batch: each splice shifts the rest, every one still found', () => {
  const s = { clients: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, rev: 1 })), tombstones: [] };
  const r = apply(s, [], ['a', 'c', 'e', 'b'].map((id) => ({ collection: 'clients', id, rev: 1 })));
  assert.equal(r.removed, 4);
  assert.deepEqual(s.clients.map((x) => x.id), ['d']);
});

test('delete then re-insert: a later batch re-adds a record a tombstone in the batch before removed (no local tomb)', () => {
  const s = { clients: [{ id: 'A', rev: 1 }, { id: 'B', rev: 1 }], tombstones: [] };
  apply(s, [], [{ collection: 'clients', id: 'A', rev: 1 }]);
  assert.deepEqual(s.clients.map((x) => x.id), ['B']);
  // The tombstone is now local: a stale re-add at or below its rev stays deleted …
  let r = apply(s, [d('clients', { id: 'A', rev: 1 })]);
  assert.equal(r.skipped, 1);
  assert.deepEqual(s.clients.map((x) => x.id), ['B']);
  // … and within one batch, a delta then a tombstone for the same id ends deleted.
  r = apply(s, [d('clients', { id: 'C', rev: 1 })], [{ collection: 'clients', id: 'C', rev: 1 }]);
  assert.equal(r.applied, 1); assert.equal(r.removed, 1);
  assert.deepEqual(s.clients.map((x) => x.id), ['B']);
});

test('the order-id collision path: kept under its collision id, and a second copy finds THAT row', () => {
  const s = { printLog: [{ id: 'INV-1', rev: 1, timestamp: '2026-01-01T00:00:00.000Z', who: 'here' }], tombstones: [] };
  const other = { id: 'INV-1', rev: 1, timestamp: '2026-02-02T00:00:00.000Z', who: 'there' };
  let r = apply(s, [d('printLog', other)]);
  assert.equal(s.printLog.length, 2, 'both jobs kept');
  assert.equal(r.conflicts.length, 1);
  const asId = s.printLog[1].id;
  assert.notEqual(asId, 'INV-1');
  r = apply(s, [d('printLog', Object.assign({}, other, { rev: 2, who: 'there, edited' }))]);
  assert.equal(s.printLog.length, 2, 'not a third copy');
  assert.equal(s.printLog[1].who, 'there, edited');
});

test('16k identical deltas (a pull that changed nothing): nothing applied, and no row-by-row scan', () => {
  const N = 16000;
  const rows = Array.from({ length: N }, (_, i) => ({ id: 'PF-' + i, rev: 1, name: 'm' + i, updatedAt: '2026-01-01' }));
  const s = { printFiles: rows, tombstones: [] };
  // A scan per delta is what made it quadratic: any call to one fails the test.
  for (const m of ['findIndex', 'find']) {
    Object.defineProperty(rows, m, { value: () => { throw new Error(m + ' called: a scan per delta'); }, configurable: true });
  }
  const payload = { deltas: rows.map((r) => d('printFiles', Object.assign({}, r))), tombstones: [{ collection: 'printFiles', id: 'gone', rev: 1 }] };
  const t = Date.now();
  const r = sync.applyDeltas(s, payload);
  const ms = Date.now() - t;
  assert.equal(r.applied, 0);
  assert.equal(r.removed, 0);
  assert.equal(r.skipped, N);
  assert.equal(s.printFiles.length, N);
  assert.ok(ms < 5000, `took ${ms} ms`);
});
