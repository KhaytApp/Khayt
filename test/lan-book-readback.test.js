'use strict';
/**
 * The window reading back what main wrote from a phone (lan-book-updated; #3415 review 2 and 4):
 * renderer/app-boot.js mergeCollectionsFromDisk, run for real in a VM with lib/sync.js's change index.
 *
 * - a save still in saveAll's debounce is written FIRST, and again if an edit arrived during the read;
 * - the read-back is merged INTO the objects the window holds (an open editor keeps its record);
 * - a record the book deleted leaves; one the window made and the book has not seen stays;
 * - the read-back records are KNOWN to the change index, so the next save does not re-stamp them.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function fnSource(src, header) {
  const i = src.indexOf(header);
  assert.ok(i >= 0, header + ' not found');
  const open = src.indexOf('{', i + header.length - 1);
  let depth = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error('unbalanced');
}

function windowWith({ held, disk, onFlush }) {
  const order = [];
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const ctx = {
    console, order, Sync,
    _saveAllTimer: null,
    held,
    collectStoreCollections: () => ctx.held,
    applyStoreFromSnapshot: (part) => { for (const k of Object.keys(part)) ctx.held[k] = part[k].filter((r) => r && typeof r === 'object'); },
    flushSave: async () => { order.push('flush'); if (onFlush) onFlush(ctx); },
    window: { KhaytSync: Sync, hubAPI: { loadStore: async () => { order.push('load'); return JSON.parse(JSON.stringify(disk)); } } },
    KhaytSync: Sync,
  };
  vm.createContext(ctx);
  vm.runInContext(fnSource(read('renderer/app-boot.js'), 'async function mergeCollectionsFromDisk(names) {'), ctx);
  return ctx;
}

test('the handler reads back through the merge and re-renders; it no longer swaps whole collections', () => {
  const src = read('renderer/app-boot.js');
  const h = fnSource(src, 'window.hubAPI?.onLanBookUpdated?.(async (payload) => {');
  assert.match(h, /mergeCollectionsFromDisk\(names\)/);
  assert.match(h, /initialRender\(\)/);
  assert.doesNotMatch(h, /applyStoreFromSnapshot\(/, 'whole collections swapped for new objects');
});

test('pending edits are saved first; the read-back is merged INTO the window\'s objects', async () => {
  const j1 = { id: 'J1', status: 'pending', rev: 3, stale: true };
  const j2 = { id: 'J2', status: 'pending', rev: 5 };
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4 }, { id: 'J2', status: 'pending', rev: 5 }], tombstones: [] };
  const ctx = windowWith({ held: { printLog: [j1, j2], tombstones: [] }, disk });
  assert.equal(await ctx.mergeCollectionsFromDisk(['printLog']), true);
  assert.deepEqual(ctx.order, ['flush', 'load'], 'a pending save is written before the book is read');
  assert.equal(ctx.held.printLog[0], j1, 'the same object an open editor holds');
  assert.equal(ctx.held.printLog[1], j2);
  assert.equal(j1.status, 'printing');
  assert.equal(j1.rev, 4);
  assert.ok(!('stale' in j1), 'a field the book no longer has is removed');
});

test('an edit made while the book was being read is saved too, before anything is merged', async () => {
  const disk = { clients: [{ id: 'C1', name: 'Disk', rev: 2 }], tombstones: [] };
  let flushes = 0;
  const ctx = windowWith({ held: { clients: [{ id: 'C1', name: 'Disk', rev: 2 }], tombstones: [] }, disk,
    onFlush: (c) => { flushes++; c._saveAllTimer = flushes === 1 ? 1 : null; } });   // an edit lands during the first read
  await ctx.mergeCollectionsFromDisk(['clients']);
  assert.deepEqual(ctx.order, ['flush', 'load', 'flush', 'load']);
});

test('a record the book deleted leaves; one this window made that the book has not seen stays', async () => {
  const disk = { clients: [{ id: 'C2', name: 'Kept', rev: 1 }], tombstones: [{ collection: 'clients', id: 'C1', rev: 2 }] };
  const mine = { id: 'C9', name: 'Typed just now', rev: 1 };
  const ctx = windowWith({ held: { clients: [{ id: 'C1', name: 'Gone', rev: 2 }, { id: 'C2', name: 'Kept', rev: 1 }, mine], tombstones: [] }, disk });
  await ctx.mergeCollectionsFromDisk(['clients', 'tombstones']);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.held.clients.map((c) => c.id))), ['C2', 'C9']);
  assert.equal(ctx.held.clients[1], mine);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.held.tombstones)), disk.tombstones);
});

test('the read-back is KNOWN to the change index: the next save does not re-stamp what the phone wrote', async () => {
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const held = { printLog: [{ id: 'J1', status: 'pending', rev: 3, updatedAt: '2026-12-16T08:00:00.000Z' }], clients: [{ id: 'C1', name: 'Gone', rev: 2 }], tombstones: [] };
  Sync.seedIndex(held);
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' }], clients: [],
    tombstones: [{ collection: 'clients', id: 'C1', rev: 2, deletedAt: '2026-12-16T09:00:00.000Z' }] };
  const ctx = windowWith({ held, disk });
  await ctx.mergeCollectionsFromDisk(['printLog', 'clients', 'tombstones']);
  const snap = { printLog: ctx.held.printLog, clients: ctx.held.clients, tombstones: ctx.held.tombstones };
  const summary = Sync.stampChanges(snap);
  assert.deepEqual(summary.changed, [], 'nothing taken for a local edit');
  assert.equal(snap.printLog[0].rev, 4, 'the phone\'s rev, not 5');
  assert.equal(snap.printLog[0].updatedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(snap.tombstones.length, 1, 'no second delete stamped for the phone\'s');
  // And an edit made here afterwards IS stamped, from the phone's rev.
  snap.printLog[0].notes = 'here';
  assert.deepEqual(Sync.stampChanges(snap).changed, [{ collection: 'printLog', id: 'J1' }]);
  assert.equal(snap.printLog[0].rev, 5);
});

test('markKnown touches only the records it is given', () => {
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const book = { clients: [{ id: 'A', name: 'a', rev: 1 }, { id: 'B', name: 'b', rev: 1 }] };
  Sync.seedIndex(book);
  book.clients[0].name = 'edited here';
  book.clients[1] = { id: 'B', name: 'from the phone', rev: 2 };
  assert.equal(Sync.markKnown('clients', [book.clients[1]]), 1);
  const s = Sync.stampChanges(book);
  assert.deepEqual(s.changed, [{ collection: 'clients', id: 'A' }], 'A is still an unsaved local edit');
});

test('still being edited after the last try: the record edited during the read is left, the rest merged (#3415 review c)', async () => {
  const j1 = { id: 'J1', status: 'pending', rev: 3 };
  const j2 = { id: 'J2', status: 'pending', rev: 5 };
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4 }, { id: 'J2', status: 'ready', rev: 6 }], tombstones: [] };
  const ctx = windowWith({ held: { printLog: [j1, j2], tombstones: [] }, disk,
    onFlush: (c) => { c._saveAllTimer = 1; } });   // an edit is always pending: every try
  const load = ctx.window.hubAPI.loadStore;
  let typed = 0;
  ctx.window.hubAPI.loadStore = async () => { j1.notes = 'typed during read ' + (++typed); return load(); };
  await ctx.mergeCollectionsFromDisk(['printLog']);
  assert.equal(ctx.order.filter((x) => x === 'flush').length, 3, 'three tries');
  assert.equal(j1.notes, 'typed during read 3', 'the edit made during the last read is not overwritten');
  assert.equal(j1.status, 'pending');
  assert.equal(j2.status, 'ready', 'the rest is merged');
  assert.equal(ctx.held.printLog[0], j1);
});
