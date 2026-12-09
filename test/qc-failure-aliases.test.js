'use strict';
/**
 * Feature review (Dec 3), with the iPhone lane: the phone wrote failure types the shared rule did
 * not know (ios LogWasteSheet: adhesion, clog, layer_shift, power), so its waste rows counted as
 * "other", or under a key with no label, in every failure breakdown. lib/qc-failure.js now keeps
 * the canonical keys, adds `layer_shift`, and maps the phone's older words onto them
 * (FAILURE_ALIASES, canonicalFailureType); every writer and reader goes through it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../lib/qc-failure');
const WasteEntry = require('../lib/waste-entry');
const Trend = require('../lib/waste-trend');
const Reliability = require('../lib/machine-reliability');

test('the canonical list has layer_shift, and the phone\'s older words map onto canonical keys', () => {
  assert.ok(Q.FAILURE_TYPES.includes('layer_shift'));
  assert.deepEqual(Q.FAILURE_ALIASES, { adhesion: 'bed_adhesion', clog: 'nozzle_jam', power: 'power_failure' });
  for (const [old, canon] of Object.entries(Q.FAILURE_ALIASES)) {
    assert.ok(Q.FAILURE_TYPES.includes(canon), canon);
    assert.equal(Q.canonicalFailureType(old), canon);
  }
  assert.equal(Q.canonicalFailureType('layer_shift'), 'layer_shift');
  assert.equal(Q.canonicalFailureType('warping'), 'warping');
  assert.equal(Q.canonicalFailureType('nonsense'), 'other');
  assert.equal(Q.canonicalFailureType(undefined), 'other');
});

test('waste-entry keeps the same list as qc-failure, and writes canonical keys', () => {
  assert.deepEqual(WasteEntry.FAILURE_TYPES, Q.FAILURE_TYPES, 'two copies of one vocabulary: they must agree');
});

test('old phone rows group under the canonical type in every reader', () => {
  const rows = [
    { date: '2026-12-01', weight: 10, cost: 1, failureType: 'adhesion', machineId: 'M1' },
    { date: '2026-12-01', weight: 20, cost: 2, failureType: 'bed_adhesion', machineId: 'M1' },
    { date: '2026-12-01', weight: 5, cost: 1, failureType: 'clog', machineId: 'M1' },
    { date: '2026-12-01', weight: 7, cost: 1, failureType: 'layer_shift', machineId: 'M1' },
  ];
  const sum = WasteEntry.totals(rows);
  assert.equal(sum.byFailureType.bed_adhesion, 2, 'adhesion + bed_adhesion: one type');
  assert.equal(sum.byFailureType.nozzle_jam, 1);
  assert.equal(sum.byFailureType.adhesion, undefined);
  const tr = Trend.wasteTrend(rows, { now: new Date('2026-12-15T12:00:00') });
  assert.equal(tr.byType.bed_adhesion, 30, '10 g of "adhesion" and 20 g of "bed_adhesion" stack as one');
  assert.equal(tr.byType.adhesion, undefined);
  assert.equal(tr.byType.nozzle_jam, 5);
  const rel = Reliability.machineReliability({ machines: [{ id: 'M1', name: 'U1' }], orders: [], waste: rows, from: '', to: '' },
    { gramsOf: () => 0, hoursOf: () => 0 });
  const m1 = rel.rows.find((r) => r.machineId === 'M1' || r.id === 'M1') || rel.rows[0];
  assert.equal(m1.faults.bed_adhesion, 30);
  assert.equal(m1.faults.adhesion, undefined);
  assert.equal(m1.faults.nozzle_jam, 5);
});

test('a phone\'s waste row over the LAN is stored under the canonical key', () => {
  const LanRest = require('../lib/lan-rest');
  const out = LanRest.wasteCreate({ wasteLog: [], inventory: [], settings: {} }, { material: 'PLA', weight: 12, failureType: 'clog' }, { id: 'W1', today: '2026-12-03', nowMs: Date.now() });
  const row = (out.store && out.store.wasteLog || [])[0];
  assert.ok(row, JSON.stringify(out.body));
  assert.equal(row.failureType, 'nozzle_jam');
});

test('layer_shift has a label in all nine languages', () => {
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    assert.ok(String(globalThis.KhaytLocales[lang]['waste.ft.layer_shift'] || '').trim(), lang);
  }
});
