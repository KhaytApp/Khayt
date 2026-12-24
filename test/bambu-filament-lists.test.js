'use strict';
/** A project for a one-nozzle Bambu Lab printer opens with its settings and prints each part in its own filament.
 *  The cases are bedready.io's (PR 244); its file is copied here unchanged. */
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

test('the shared file is bedready.io\'s, byte for byte', () => {
  assert.equal(createHash('sha256').update(fs.readFileSync(FILE)).digest('hex'), '4aa30c92cc2127360ece54d46d2bfd4f77ebf181027ef05df63f680e28c8eea8');
});

// Khayt merges filaments only when a file has more than the printer takes, so four never become one.
const NOT_HERE = 'everything merged into one slot';
test('the one shared case Khayt cannot be asked for is still there', () => assert.equal(V.filter((c) => c.name === NOT_HERE).length, 1));

for (const c of V.filter((x) => x.name !== NOT_HERE)) {
  test(`shared: ${c.name}`, () => {
    const meta = c.object && `<config><object id="1">${Object.entries(c.object).map(([k, v]) => `<metadata key="${k}" value="${v}"/>`).join('')}</object></config>`;
    const r = to(c.application, c.config, c.target, own(c.opts), meta ? [{ name: 'Metadata/model_settings.config', data: Buffer.from(meta) }] : [], c.orcaTag);
    if (c.expect.error) { assert.deepEqual([r.ok, r.code], [false, c.expect.error]); return; }
    const keys = Object.keys(c.expect).filter((k) => k !== 'object');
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
