'use strict';
/** A project for a one-nozzle Bambu Lab printer opens with its settings and prints each part in its own filament.
 *  The cases are bedready.io's (PR 244); the joined file, agreed with it. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { convertMembers, filamentListsCover } = require('../lib/mf-convert');
const { encodeSolidPaint } = require('../lib/mf-mesh');
const FILE = path.join(__dirname, 'fixtures/bambu-filament-lists-vectors.json');
const V = JSON.parse(fs.readFileSync(FILE, 'utf8')).cases;

const model = (app, colours, tag) => `<?xml version="1.0"?><model unit="millimeter">${app ? `<metadata name="Application">${app}</metadata>` : ''}${tag ? `<metadata name="OrcaSlicer">${tag}</metadata>` : ''}<resources><object id="1" type="model"><mesh><vertices>`
  + colours.map((_, i) => `<vertex x="${i * 9}" y="0" z="0"/><vertex x="${i * 9 + 8 - i}" y="0" z="0"/><vertex x="${i * 9}" y="8" z="0"/>`).join('')
  + '</vertices><triangles>' + colours.map((_, i) => `<triangle v1="${i * 3}" v2="${i * 3 + 1}" v3="${i * 3 + 2}" paint_color="${encodeSolidPaint(i + 1)}"/>`).join('')
  + '</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>';
function to(app, config, targetId, opts, more = [], tag = null) {
  const r = convertMembers([{ name: '3D/3dmodel.model', data: Buffer.from(model(app, config.filament_colour || ['#111111', '#222222'], tag)) },
    { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify(config)) }, ...more], { targetId, ...opts });
  const text = (re) => String((r.members.find((m) => re.test(m.name)) || {}).data);
  return r.ok ? { ...r, text, cfg: JSON.parse(text(/project_settings/)) } : r;
}
/** bedready.io's slots and assignment as Khayt's own options. */
const own = (o) => (!o ? {} : o.assign.length > o.slots.length
  ? { mergeToSlots: true, spoolStrict: true, spoolMerge: { map: o.assign, reps: o.slots.map((_, t) => o.assign.indexOf(t)) } } : { slotMap: o.assign });

test('the shared file is the one agreed with bedready.io, byte for byte', () => {
  assert.equal(createHash('sha256').update(fs.readFileSync(FILE)).digest('hex'), '2e875e3c64591fb6d7fb4435689dea92ea0c8edcf9f840a432e2e8af2ae8fc2a');
});

// Khayt merges filaments only when a file has more than the printer takes. For a printer with one slot it does,
// but only when asked, and it keeps the most used filament where bedready.io keeps the last: tested below.
const NOT_HERE = ['everything merged into one slot', 'a printer with one slot, from four nozzles'];
test('the two shared cases Khayt answers in its own way are still there', () => assert.equal(V.filter((c) => NOT_HERE.includes(c.name)).length, 2));

const metas = (o) => Object.entries(o || {}).map(([k, v]) => `<metadata key="${k}" value="${v}"/>`).join('');
const own1 = (xml, el) => Object.fromEntries([...((new RegExp(`<${el}\\b[^>]*>((?:<metadata[^>]*>)*)`).exec(xml) || [])[1] || '').matchAll(/key="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
for (const c of V.filter((x) => !NOT_HERE.includes(x.name))) {
  test(`shared: ${c.name}`, () => {
    const meta = c.object && `<config><object id="1">${metas(c.object)}${c.part ? `<part id="1">${metas(c.part)}</part>` : ''}</object></config>`;
    const r = to(c.application, c.config, c.target, own(c.opts), meta ? [{ name: 'Metadata/model_settings.config', data: Buffer.from(meta) }] : [], c.orcaTag);
    if (c.expect.error) { assert.deepEqual([r.ok, r.code], [false, c.expect.error]); return; }
    const keys = Object.keys(c.expect).filter((k) => k !== 'object' && k !== 'part');
    if (c.expect.object) assert.deepEqual(own1(r.text(/model_settings/), 'object'), c.expect.object);
    if (c.expect.part) assert.deepEqual(own1(r.text(/model_settings/), 'part'), c.expect.part);
    // A file that names no nozzle gets the text "0.4" here, a list of one there; slicers read both the same.
    if (r.cfg.nozzle_diameter != null) r.cfg.nozzle_diameter = [].concat(r.cfg.nozzle_diameter);
    assert.deepEqual(Object.fromEntries(keys.map((k) => [k, r.cfg[k] ?? null])), Object.fromEntries(keys.map((k) => [k, c.expect[k]])));
    assert.equal((r.cfg.filament_colour || []).length, (c.expect.filament_colour || []).length);
    if (/^bambu/.test(c.target)) assert.ok(filamentListsCover(r.cfg));
  });
}

const U1 = V.find((c) => c.application && /U1/.test(c.config.printer_model)).config;
const FEATURES = ['wall_filament', 'sparse_infill_filament', 'solid_infill_filament', 'ooze_prevention'];

for (const app of ['SnapmakerOrca-2.4.0', 'Snapmaker_Orca-2.4.1', 'OrcaSlicer-2.3.0', null]) {
  test(`a U1 file signed ${app}: every part keeps its own filament, and one chosen for an object, a part or a height range stays`, () => {
    const parts = '<config><object id="1"><metadata key="extruder" value="2"/><metadata key="wall_filament" value="1"/><part id="1"><metadata key="sparse_infill_filament" value="1"/><metadata key="solid_infill_filament" value="3"/></part></object></config>';
    const ranges = '<objects><object id="1"><range min_z="0" max_z="5"><option opt_key="extruder">1</option><option opt_key="wall_filament">1</option></range></object></objects>';
    const r = to(app, U1, 'bambu-p1s', {}, [{ name: 'Metadata/model_settings.config', data: Buffer.from(parts) }, { name: 'Metadata/layer_config_ranges.xml', data: Buffer.from(ranges) }]);
    assert.deepEqual(FEATURES.map((k) => r.cfg[k]), ['0', '0', '0', '0']);
    assert.equal(r.text(/model_settings/), parts);
    assert.equal(r.text(/layer_config_ranges/), ranges);
  });
}

test('slots swapped: "its own" stays its own, and a support filament chosen by number moves', () => {
  const r = to('SnapmakerOrca-2.4.0', { ...U1, support_filament: '1', solid_infill_filament: '3' }, 'bambu-p1s', { slotMap: [1, 0, 3, 2] });
  assert.deepEqual([r.cfg.wall_filament, r.cfg.solid_infill_filament, r.cfg.support_filament], ['0', '0', '2']);
});

test('a filament chosen in Bambu Studio for a Bambu stays, also filament 1', () => {
  const r = to('BambuStudio-02.09.02.65', { ...U1, printer_model: 'Bambu Lab X1 Carbon', ooze_prevention: '0' }, 'bambu-p1s');
  assert.deepEqual(FEATURES.map((k) => r.cfg[k]), ['1', '1', '1', '0']);
});

test('OrcaSlicer signs as Bambu Studio and adds its own tag: 1 still means "its own"', () => {
  const r = to('BambuStudio-02.04.09.51', { ...U1, printer_model: 'Bambu Lab P1S' }, 'bambu-a1', {}, [], '2.3.2');
  assert.deepEqual(FEATURES.map((k) => r.cfg[k]), ['0', '0', '0', '0']);
});

test('a Bambu signature left on another maker\'s file does not make its 1 a choice', () => {
  for (const printer_model of ['Snapmaker U1', 'Anycubic Kobra S1', '']) {
    const r = to('BambuStudio-02.09.02.65', { ...U1, printer_model }, 'bambu-p1s');
    assert.deepEqual(FEATURES.map((k) => r.cfg[k]), ['0', '0', '0', '0'], printer_model);
  }
});

test('only Bambu Studio 2.4.0 and later can have meant a number: before it, and under Orca\'s use of that name, 1 was the default', () => {
  const kept = (app) => to(app, { ...U1, printer_model: 'Bambu Lab P1S', solid_infill_filament: '3' }, 'bambu-a1').cfg;
  for (const app of ['BambuStudio-2.3.0', 'BambuStudio-02.03.99.99', 'BambuStudio-01.10.02.76', 'BambuStudio-2.4.0']) assert.deepEqual([kept(app).wall_filament, kept(app).solid_infill_filament], ['0', '0'], app);
  for (const app of ['BambuStudio-02.04.00.70', 'BambuStudio-03.00.00.10']) assert.deepEqual([kept(app).wall_filament, kept(app).solid_infill_filament], ['1', '3'], app);
});

test('Orca\'s percentages become millimetres and a full infill gets a pattern Bambu Studio takes, per object and part too', () => {
  const parts = '<config><object id="1"><metadata key="sparse_infill_density" value="100%"/><metadata key="sparse_infill_pattern" value="cubic"/><part id="1"><metadata key="line_width" value="105%"/><metadata key="sparse_infill_pattern" value="gyroid"/></part></object></config>';
  const r = to('SnapmakerOrca-2.4.0', { ...U1, nozzle_diameter: ['0.4', '0.4', '0.4', '0.4'], outer_wall_line_width: '105%', sparse_infill_density: '100%', sparse_infill_pattern: 'cubic', infill_wall_overlap: '15%' }, 'bambu-p1s', {}, [{ name: 'Metadata/model_settings.config', data: Buffer.from(parts) }]);
  assert.deepEqual([r.cfg.outer_wall_line_width, r.cfg.sparse_infill_pattern, r.cfg.infill_wall_overlap], ['0.42', 'zig-zag', '15%']);
  assert.match(r.text(/model_settings/), /"sparse_infill_pattern" value="zig-zag"\/><part id="1"><metadata key="line_width" value="0.42"\/><metadata key="sparse_infill_pattern" value="gyroid"/);
  assert.match(r.text(/3dmodel/), /"Application">BambuStudio-02\.01\.01\.52</);
});

test('there and back through an Orca printer: the parts keep their filaments', () => {
  const src = { ...U1, printer_model: 'Bambu Lab P1S', wall_filament: '0', sparse_infill_filament: '0', solid_infill_filament: '0', ooze_prevention: '0' };
  for (const id of ['snapmaker-u1', 'anycubic-kobra-s1', 'creality-k2']) {
    const there = to('BambuStudio-02.09.02.65', src, id);
    if (!there.ok) continue;
    const back = convertMembers(there.members, { targetId: 'bambu-p1s' });
    assert.ok(back.ok, id);
    const cfg = JSON.parse(String(back.members.find((m) => /project_settings/.test(m.name)).data));
    for (const k of FEATURES) assert.ok(cfg[k] == null || cfg[k] === '0', `${id} ${k} = ${cfg[k]}`);
  }
});

test('two nozzles in the source: the lists of nozzles fit a printer with one, and the U1 keeps what it had', () => {
  const two = { ...U1, physical_extruder_map: ['1', '0'], master_extruder_id: '2', extruder_max_nozzle_count: ['1', '6'], extruder_nozzle_stats_new: ['Standard#1', 'Standard#6'] };
  const keys = ['physical_extruder_map', 'master_extruder_id', 'extruder_max_nozzle_count', 'extruder_nozzle_stats_new'];
  const r = to('SnapmakerOrca-2.4.0', two, 'bambu-p1s');
  assert.deepEqual(keys.map((k) => r.cfg[k]), [['0'], '1', ['1'], ['Standard#1']]);
  const u1 = to('SnapmakerOrca-2.4.0', two, 'snapmaker-u1');
  assert.deepEqual(keys.map((k) => u1.cfg[k]), keys.map((k) => two[k]));
});

test('for the U1 and other Orca printers nothing changes: there 1 is the word for "its own"', () => {
  for (const id of ['snapmaker-u1', 'creality-k2']) {
    const r = to('SnapmakerOrca-2.4.0', U1, id);
    assert.deepEqual(FEATURES.slice(0, 3).map((k) => r.cfg[k]), ['1', '1', '1'], id);
    assert.equal(r.cfg.filament_extruder_variant, undefined, id);
  }
});

test('OrcaSlicer 2.5\'s own filament numbers move with the slots, for a U1 too, on a part and a height range as well', () => {
  const ids = { outer_wall_filament_id: '1', top_surface_filament_id: '2', brim_filament_id: '0' };
  const parts = `<config><object id="1"><metadata key="extruder" value="1"/><part id="1">${metas({ inner_wall_filament_id: '2' })}</part></object></config>`;
  const ranges = '<objects><object id="1"><range min_z="0" max_z="5"><option opt_key="extruder">1</option><option opt_key="wall_filament">2</option><option opt_key="layer_height">2</option></range></object></objects>';
  const more = [{ name: 'Metadata/model_settings.config', data: Buffer.from(parts) }, { name: 'Metadata/layer_config_ranges.xml', data: Buffer.from(ranges) }];
  const r = to('BambuStudio-2.5.4', { ...U1, ...ids }, 'snapmaker-u1', { slotMap: [1, 0, 2, 3] }, more, '2.5.4');
  assert.deepEqual(Object.keys(ids).map((k) => r.cfg[k]), ['2', '1', '0']);
  assert.match(r.text(/model_settings/), /key="inner_wall_filament_id" value="1"/);
  assert.match(r.text(/layer_config_ranges/), /"extruder">2<.*"wall_filament">1<.*"layer_height">2</);
});

const said = (r) => r.report.notices.some((n) => n.code === 'closest_setting');
const WORDS = { sparse_infill_pattern: 'rectilinear', top_surface_pattern: 'monotonicline', support_style: 'organic', ensure_vertical_shell_thickness: 'ensure_moderate', brim_type: 'painted', lateral_lattice_angle_1: '-45' };

test('OrcaSlicer\'s words reach Bambu Studio as its own, in the project, on a part and on a height range', () => {
  const parts = `<config><object id="1"><metadata key="extruder" value="1"/><part id="1">${metas({ sparse_infill_pattern: 'lateral-lattice', outer_wall_filament_id: '1', inner_wall_filament_id: '1', wall_loops: '2' })}</part></object></config>`;
  const ranges = '<objects><object id="1"><range min_z="0" max_z="5"><option opt_key="sparse_infill_pattern">rectilinear</option><option opt_key="outer_wall_filament_id">2</option></range></object></objects>';
  const more = [{ name: 'Metadata/model_settings.config', data: Buffer.from(parts) }, { name: 'Metadata/layer_config_ranges.xml', data: Buffer.from(ranges) }];
  const r = to('Snapmaker_Orca-2.4.3', { ...U1, ...WORDS }, 'bambu-p1s', {}, more);
  assert.deepEqual(['sparse_infill_pattern', 'top_surface_pattern', 'support_style', 'ensure_vertical_shell_thickness', 'brim_type', 'sparse_infill_lattice_angle_1'].map((k) => r.cfg[k]),
    ['zig-zag', 'monotonicline', 'tree_organic', 'partial', 'brim_ears', '-45']);
  assert.equal(r.cfg.lateral_lattice_angle_1, undefined);
  assert.deepEqual(own1(r.text(/model_settings/), 'part'), { sparse_infill_pattern: '2dlattice', wall_filament: '1', wall_loops: '2' });
  assert.match(r.text(/layer_config_ranges/), /<option opt_key="sparse_infill_pattern">zig-zag<\/option><option opt_key="wall_filament">2<\/option>/);
  assert.equal(said(r), false, 'the same settings under other names: nothing to say');
});

test('a setting Bambu Studio has nothing for gets the closest one, and the person is told once', () => {
  for (const [k, from, near] of [['sparse_infill_pattern', 'quartercubic', 'cubic'], ['seam_position', 'aligned_back', 'back'], ['brim_type', 'brim_ears', 'auto_brim']]) {
    const r = to('Snapmaker_Orca-2.4.3', { ...U1, [k]: from }, 'bambu-p1s');
    assert.equal(r.cfg[k], near);
    assert.equal(r.report.notices.filter((n) => n.code === 'closest_setting').length, 1, k);
    assert.equal(to('Snapmaker_Orca-2.4.3', { ...U1, [k]: from }, 'anycubic-kobra-s1').cfg[k], from, 'an Orca printer keeps its word');
  }
  assert.ok(said(to('BambuStudio-2.5.4', { ...U1, outer_wall_filament_id: '1', inner_wall_filament_id: '2' }, 'bambu-p1s', {}, [], '2.5.4')), 'walls of two filaments become one');
});

test('Bambu Studio\'s own file keeps its painted brims', () => {
  const r = to('BambuStudio-02.09.02.65', { ...U1, printer_model: 'Bambu Lab X1 Carbon', brim_type: 'brim_ears', support_interface_pattern: 'auto' }, 'bambu-p1s');
  assert.deepEqual([r.cfg.brim_type, r.cfg.support_interface_pattern, said(r)], ['brim_ears', 'auto', false]);
});

test('through a Kobra or a K2 and back: a part\'s own filament stays its own, for a P1S, an A1 and an A1 mini', () => {
  const zero = { wall_filament: '0', sparse_infill_filament: '0', solid_infill_filament: '0' };
  for (const [app, cfg] of [['BambuStudio-02.09.02.65', { ...U1, ...zero, printer_model: 'Bambu Lab P1S', ooze_prevention: '0' }], ['Snapmaker_Orca-2.4.3', U1]]) {
    for (const over of ['anycubic-kobra-s1', 'creality-k2']) for (const target of ['bambu-p1s', 'bambu-a1', 'bambu-a1-mini']) {
      const there = to(app, cfg, over);
      assert.ok(there.ok, there.error);
      const r = convertMembers(there.members, { targetId: target });
      const text = (re) => String(r.members.find((m) => re.test(m.name)).data), back = JSON.parse(text(/project_settings/));
      assert.deepEqual(FEATURES.slice(0, 3).map((k) => back[k]), ['0', '0', '0'], `${app} ${over} ${target}`);
      assert.ok(filamentListsCover(back), target);
      assert.match(text(/3dmodel\.model$/), /<metadata name="Application">BambuStudio-\d+\.\d+\.\d+\.\d+</);
    }
  }
});

test('four nozzles into a printer with one slot: one filament with its own temperature, one nozzle, no lists needed', () => {
  const c = V.find((x) => x.name === NOT_HERE[1]), r = to(c.application, c.config, c.target, { mergeToSlots: true });
  assert.equal(r.ok, true, r.error);
  const kept = c.config.filament_colour.indexOf(r.cfg.filament_colour[0]);
  assert.deepEqual([r.cfg.filament_colour.length, r.cfg.nozzle_temperature], [1, [c.config.nozzle_temperature[kept]]]);
  for (const k of ['nozzle_diameter', ...FEATURES]) assert.deepEqual(r.cfg[k], c.expect[k], k);
  assert.ok(filamentListsCover(r.cfg));
});
