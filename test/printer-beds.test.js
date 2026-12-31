'use strict';
/**
 * No bed of ours is larger than the maker's own preset says (test/fixtures/printer-beds.json, written by
 * scripts/write-printer-beds.js), and a converted file says the NEW printer's bed: its size, its height
 * and where it can't print. Dec 24 2026: four Bambus stood in our tables at 256 mm high; Bambu says 250.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/printer-profiles.js');
const { PRINTERS } = require('../lib/printer-catalog.js');
const MF = require('../lib/mf-convert.js');
const FACTS = require('./fixtures/printer-beds.json');

const ours = P.PROFILES.filter((p) => p.bed).map((p) => [`profile ${p.id}`, p]).concat(PRINTERS.filter((p) => p.bed).map((p) => [`catalogue ${p.id}`, p]));

test('no bed is wider, deeper or higher than the maker\'s own preset', () => {
  const larger = [];
  for (const [key, p] of ours) {
    const maker = FACTS.beds[key];
    if (!maker) continue;
    for (const k of ['x', 'y', 'z']) if (p.bed[k] > maker[k] + 1e-6) larger.push(`${key} ${k}: ${p.bed[k]}, the maker says ${maker[k]}`);
  }
  assert.deepEqual(larger, []);
});

test('a printer nobody could compare is named, not passed over', () => {
  const unread = ours.map(([key]) => key).filter((key) => !FACTS.beds[key]);
  assert.deepEqual(unread, FACTS.notCompared, 'run scripts/write-printer-beds.js after changing a printer');
  assert.deepEqual(unread.filter((k) => /^profile/.test(k)).length, 10);
});

test('where a target can\'t print is what the maker says, for each one we convert to', () => {
  const points = (l) => [].concat(l || []).filter((v) => v !== '0x0');
  for (const p of P.PROFILES) {
    const maker = FACTS.beds[`profile ${p.id}`];
    if (maker) assert.deepEqual(points(p.bedExclude), points(maker.blocked), p.id);
  }
});

const PLA = { filament_colour: ['#FF0000', '#00FF00'], filament_type: ['PLA', 'PLA'] };
const A1 = { printer_model: 'Bambu Lab A1', printer_settings_id: 'Bambu Lab A1 0.4 nozzle', nozzle_diameter: ['0.4'],
  printable_area: ['0x0', '256x0', '256x256', '0x256'], printable_height: '256', bed_exclude_area: [], ...PLA };
const P1S = { ...A1, printer_model: 'Bambu Lab P1S', printer_settings_id: 'Bambu Lab P1S 0.4 nozzle', printable_height: '250', bed_exclude_area: ['0x0', '18x0', '18x28', '0x28'] };
/** A cube `h` mm high. */
const cube = (h) => {
  const v = [[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0], [0, 0, h], [20, 0, h], [20, 20, h], [0, 20, h]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">BambuStudio-02.01.01.52</metadata><resources><object id="1" type="model"><mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${f.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`;
};
function convert(settings, opts, h = 20) {
  const r = MF.convertMembers([
    { name: '3D/3dmodel.model', data: Buffer.from(cube(h)) },
    { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify(settings)) },
  ], opts);
  const m = r.ok && r.members.find((x) => /project_settings/.test(x.name));
  return { r, cfg: m ? JSON.parse(m.data.toString('utf8')) : null };
}

test('an A1 file for a P1S: 250 mm high, with the blocked corner; and the way back takes both out', () => {
  const there = convert(A1, { targetId: 'bambu-p1s' });
  assert.equal(there.r.ok, true, there.r.error);
  assert.deepEqual([there.cfg.printable_height, there.cfg.bed_exclude_area], ['250', ['0x0', '18x0', '18x28', '0x28']]);
  const back = convert(P1S, { targetId: 'bambu-a1' });
  assert.deepEqual([back.cfg.printable_height, back.cfg.bed_exclude_area], ['256', []]);
});

test('a model of 253 mm is too tall for a P1S, and not for an A1', () => {
  const tall = (o) => o.r.report.warnings.filter((w) => /Model height/.test(w));
  assert.match(tall(convert(A1, { targetId: 'bambu-p1s' }, 253))[0], /253 mm exceeds .*250 mm/);
  assert.deepEqual(tall(convert(A1, { targetId: 'bambu-p1s' }, 249)), []);
  assert.deepEqual(tall(convert(P1S, { targetId: 'bambu-a1' }, 253)), []);
});

test('a target that doesn\'t say its bed or its height is refused: the old printer\'s never stays', () => {
  const mine = (more) => ({ targetProfile: { id: 'cp1', name: 'My printer', flavour: 'orca', maxColors: 2, nozzle: 0.4, printerModel: 'My printer', ...more } });
  for (const [why, more] of [['nothing', {}], ['no height', { bed: { x: 200, y: 200 } }], ['no depth', { bed: { x: 200, z: 200 } }],
    ['an area and no height', { printableArea: ['0x0', '200x0', '200x200', '0x200'] }], ['a height and no area', { printableHeight: '200' }]]) {
    const { r } = convert(P1S, mine(more));
    assert.deepEqual([r.ok, r.code, r.vars], [false, 'bed_unknown', { printer: 'My printer' }], why);
  }
  const { r, cfg } = convert(P1S, mine({ bed: { x: 200, y: 210, z: 220 } }));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([cfg.printable_area, cfg.printable_height, cfg.bed_exclude_area], [['0x0', '200x0', '200x210', '0x210'], '220', []]);
  assert.equal(convert(P1S, mine({ printableArea: ['0x0', '200x0', '200x200', '0x200'], printableHeight: '180', bedExclude: ['0x0', '9x0', '9x9', '0x9'] })).cfg.bed_exclude_area[2], '9x9');
  // The same printer keeps its own bed.
  assert.equal(convert({ ...P1S, printer_model: 'My printer', printer_settings_id: 'My printer' }, mine({})).r.ok, true);
});

test('the old printer\'s own preset isn\'t named as the new one\'s parent; the print and filament entries stay', () => {
  const own = { ...A1, inherits: 'Bambu Lab A1 0.4 nozzle', inherits_group: ['0.20mm Standard @BBL A1', 'Bambu PLA Basic @BBL A1', '', 'Bambu Lab A1 0.4 nozzle'],
    different_settings_to_system: ['wall_loops', 'nozzle_temperature', '', 'machine_max_speed_x;printable_height'] };
  const { cfg } = convert(own, { targetId: 'bambu-p1s' });
  assert.ok(!cfg.inherits);
  assert.deepEqual(cfg.inherits_group, ['0.20mm Standard @BBL A1', 'Bambu PLA Basic @BBL A1', '', '']);
  assert.equal(cfg.different_settings_to_system[3], '');
  assert.match(cfg.different_settings_to_system[0], /wall_loops/);
  assert.match(cfg.different_settings_to_system[1], /nozzle_temperature/);
  // Lists of a length nobody can read say nothing about the printer any more.
  assert.deepEqual(convert({ ...own, inherits_group: ['a', 'Bambu Lab A1 0.4 nozzle'] }, { targetId: 'bambu-p1s' }).cfg.inherits_group, ['', '', '', '']);
  // Its own printer: all as it was.
  const same = convert(own, { targetId: 'bambu-a1' }).cfg;
  assert.deepEqual([same.inherits_group, same.different_settings_to_system], [own.inherits_group, own.different_settings_to_system]);
});
