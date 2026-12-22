'use strict';
/* One purge table and one multiplier per nozzle of the target (lib/mf-convert.js fitPurgeTables).
 * Hard rule: two different filaments never come out with a purge of 0 the source did not have. */
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/mf-convert');
// Two-nozzle Bambus are held (printer-profiles twoNozzlesReady); their purge tables stay covered for when they come back.
require('../lib/printer-profiles').twoNozzlesReady = true;
const P = require('../lib/printer-profiles');
const { splitPlatesMembers } = require('../lib/plate-split');
const { out } = require('../scripts/write-purge-tables-vectors');
const VEC = require('./fixtures/purge-tables-vectors.json');

const COL = ['#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00'];
const table = (n, base) => Array.from({ length: n * n }, (_, x) => String(x % (n + 1) === 0 ? 0 : base + x));
const project = (n, nozzles, more) => ({
  printer_model: nozzles === 2 ? 'Bambu Lab H2D' : 'Bambu Lab P1S', printer_settings_id: nozzles === 2 ? 'Bambu Lab H2D 0.4 nozzle' : 'Bambu Lab P1S 0.4 nozzle',
  printable_area: ['0x0', '256x0', '256x256', '0x256'], nozzle_diameter: new Array(nozzles).fill('0.4'), filament_colour: COL.slice(0, n), filament_type: new Array(n).fill('PLA'),
  flush_volumes_matrix: nozzles === 2 ? [...table(n, 100), ...table(n, 300)] : table(n, 100),
  flush_volumes_vector: new Array(2 * n).fill('140'), flush_multiplier: new Array(nozzles).fill('1'), ...more });
const paint = (n) => Array.from({ length: n }, (_, i) => `<triangle v1="0" v2="1" v3="2" paint_color="${['4', '8', '0C', '1C', '2C', '3C'][i]}"/>`).join('');
const members = (cfg) => [
  { name: '3D/3dmodel.model', data: Buffer.from(`<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/></vertices><triangles>${paint(cfg.filament_colour.length)}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`) },
  { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify(cfg)) },
  { name: 'Metadata/model_settings.config', data: Buffer.from('<config><object id="1"><metadata key="extruder" value="1"/></object><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate></config>') },
];
const twoPlates = (cfg) => {
  const ms = members(cfg);
  const plate = (id) => `<plate><metadata key="plater_id" value="${id}"/><model_instance><metadata key="object_id" value="${id}"/><metadata key="instance_id" value="0"/></model_instance></plate>`;
  const xml = String(ms[0].data), obj = xml.match(/<object id="1"[\s\S]*<\/object>/)[0];
  ms[0].data = Buffer.from(xml.replace(obj, obj + obj.replace('id="1"', 'id="2"')).replace('<item objectid="1"/>', '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 420 100 0"/>'));
  ms[2].data = Buffer.from(`<config>${[1, 2].map((i) => `<object id="${i}"><metadata key="extruder" value="1"/></object>`).join('')}${plate(1)}${plate(2)}</config>`);
  return ms;
};
const cfgOf = (ms) => JSON.parse(String(ms.find((m) => /project_settings\.config$/.test(m.name)).data));
const TARGETS = P.PROFILES.filter((t) => t.flavour === 'bambu' || t.flavour === 'orca');

function check(q, target, label, mayBeZero = () => false) {
  const n = q.filament_colour.length, want = /H2D/.test(target.printerModel) ? 2 : 1;
  assert.equal(q.flush_volumes_matrix.length, want * n * n, `${label}: ${want} table(s) of ${n} x ${n}`);
  assert.equal([].concat(q.flush_multiplier).length, want, `${label}: a multiplier per table`);
  q.flush_volumes_matrix.forEach((v, x) => { const i = Math.floor((x % (n * n)) / n), j = x % n; if (i !== j && !mayBeZero(i, j)) assert.ok(Number(v) > 0, `${label}: pair ${x} has no purge`); });
}

test('the vectors are what the rule says', () => {
  assert.deepEqual(VEC, JSON.parse(JSON.stringify(out)));
});

test('every target and every way to convert: a table and a multiplier per nozzle, and no pair without a purge', () => {
  let ran = 0;
  for (const target of TARGETS) for (const nozzles of [1, 2]) for (const n of [2, 4, 6]) {
    const ways = { plain: {}, merged: { mergeToSlots: true }, plate: { plateColours: [...Array(n).keys()] },
      swapped: { slotMap: [...Array(n).keys()].reverse() }, joined: { slotMap: new Array(n).fill(0) },
      'spool in a new slot': { slotMap: [...Array(n - 1).keys(), n], growToSlots: 8 } };
    for (const [way, opts] of Object.entries(ways)) {
      const r = M.convertMembers(members(project(n, nozzles)), { targetId: target.id, ...opts });
      const label = `${nozzles} nozzle(s), ${n} filaments, ${way}, ${target.id}`;
      assert.ok(r.ok, `${label}: ${r.error}`);
      check(cfgOf(r.members), target, label, way.startsWith('spool') ? (i, j) => Math.min(i, j) === n - 1 : way === 'joined' ? (i, j) => cfgOf(r.members).filament_colour[i] === cfgOf(r.members).filament_colour[j] : undefined);
      assert.ok(!r.report.notices.some((x) => x.code === 'purge_default'), `${label}: nothing to say`);
      ran += 1;
    }
  }
  assert.ok(ran > 500);
});

test('a plate saved on its own for another printer', () => {
  for (const [nozzles, targetId] of [[1, 'bambu-h2d'], [2, 'bambu-p1s'], [2, 'snapmaker-u1']]) {
    const r = splitPlatesMembers(twoPlates(project(6, nozzles)), { targetId });
    assert.ok(r.ok, r.error);
    assert.equal(r.plates.length, 2);
    for (const p of r.plates) { assert.ok(p.ok, p.error); check(cfgOf(p.members), P.getProfile(targetId), targetId); }
  }
});

test('two tables into one keep the larger volume, also when the colours swap slots', () => {
  const src = project(2, 2, { flush_volumes_matrix: ['0', '200', '600', '0', '0', '300', '500', '0'] });
  assert.deepEqual(cfgOf(M.convertMembers(members(src), { targetId: 'bambu-p1s' }).members).flush_volumes_matrix, ['0', '300', '600', '0']);
  assert.deepEqual(cfgOf(M.convertMembers(members(src), { targetId: 'bambu-p1s', slotMap: [1, 0] }).members).flush_volumes_matrix, ['0', '600', '300', '0']);
});

test('an older U1 table, 7 x 7 for four filaments, moves with its colours', () => {
  const wide = Array.from({ length: 49 }, (_, x) => String(x % 8 === 0 ? 0 : 100 + x));
  const src = project(4, 1, { flush_volumes_matrix: wide, flush_multiplier: '0.3' });
  const q = cfgOf(M.convertMembers(members(src), { targetId: 'bambu-p1s', slotMap: [1, 0, 2, 3] }).members);
  assert.equal(q.flush_volumes_matrix[1], wide[7], 'slot 1 to slot 2 is now filament 2 to filament 1');
  assert.equal(q.flush_volumes_matrix[4], wide[1]);
});

test('a table that cannot be read: the default, and the maker is told, on a grown file too', () => {
  const src = project(2, 1, { flush_volumes_matrix: ['0', '1', '2'] });
  for (const opts of [{ targetId: 'bambu-h2d' }, { targetId: 'bambu-p1s', slotMap: [0, 2], growToSlots: 4 }, { targetId: 'snapmaker-u1' }]) {
    const r = M.convertMembers(members(src), opts);
    check(cfgOf(r.members), P.getProfile(opts.targetId), opts.targetId, (i, j) => !!opts.growToSlots && Math.min(i, j) === 1);
    assert.equal(r.report.notices.filter((x) => x.code === 'purge_default').length, 1);
    assert.equal(r.report.warnings.filter((w) => w === P.fileNotice('purge_default').text).length, 1);
  }
});

test('a 0 stays only for one filament in two slots, or the same colour and material', () => {
  const src = project(2, 1, { flush_volumes_matrix: ['0', '0', '600', '0'] });
  const r = M.convertMembers(members(src), { targetId: 'bambu-h2d' });
  assert.deepEqual(cfgOf(r.members).flush_volumes_matrix, ['0', '280', '600', '0', '0', '280', '600', '0']);
  assert.equal(r.report.notices[0].code, 'purge_default');
  const grown = cfgOf(M.convertMembers(members(project(2, 1)), { targetId: 'bambu-p1s', slotMap: [0, 2], growToSlots: 4 }).members);
  assert.equal(grown.flush_volumes_matrix[1 * 3 + 2], '0', 'filament 2 feeds slots 2 and 3');
  assert.equal(grown.flush_volumes_matrix[0 * 3 + 2], '101');
});

test('the nozzles of another printer: as many as it has, both flow lists Standard', () => {
  const two = project(2, 2, { nozzle_volume_type: ['Standard', 'High Flow'], extruder_nozzle_stats: ['Standard#1', 'Standard#2|High Flow#1'] });
  const p1s = cfgOf(M.convertMembers(members(two), { targetId: 'bambu-p1s' }).members);
  assert.deepEqual([p1s.nozzle_diameter, p1s.nozzle_volume_type, p1s.extruder_nozzle_stats], [['0.4'], ['Standard'], ['Standard#1']]);
  const h2d = cfgOf(M.convertMembers(members(project(2, 1, { nozzle_volume_type: ['High Flow'], extruder_nozzle_stats: ['High Flow#1'] })), { targetId: 'bambu-h2d' }).members);
  assert.deepEqual([h2d.nozzle_diameter, h2d.nozzle_volume_type, h2d.extruder_nozzle_stats], [['0.4', '0.4'], ['Standard', 'Standard'], ['Standard#1', 'Standard#1']]);
  const own = cfgOf(M.convertMembers(members(two), { targetId: 'bambu-h2d' }).members);
  assert.deepEqual([own.nozzle_volume_type, own.extruder_nozzle_stats], [two.nozzle_volume_type, two.extruder_nozzle_stats], 'its own printer keeps its nozzles');
  const u1 = project(4, 1, { printer_model: 'Snapmaker U1', nozzle_diameter: ['0.4', '0.4', '0.4', '0.4'] });
  assert.deepEqual(cfgOf(M.convertMembers(members(u1), { targetId: 'bambu-p1s' }).members).nozzle_diameter, ['0.4']);
});

test('the same printer, a right table: the settings file is not touched for it', () => {
  const src = project(3, 2);
  const q = cfgOf(M.convertMembers(members(src), { targetId: 'bambu-h2d' }).members);
  assert.deepEqual([q.flush_volumes_matrix, q.flush_multiplier], [src.flush_volumes_matrix, src.flush_multiplier]);
});
