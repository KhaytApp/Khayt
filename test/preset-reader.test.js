'use strict';
/**
 * How a slicer's preset is put together (Dec 24 2026): the parent, then the templates it names in
 * `include`, then its own values; and a parent from the preset's OWN maker. Both readers: the one that
 * slices (lib/slicer-presets.js) and the converter's (lib/orca-db.js).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../lib/slicer-presets.js');
const DB = require('../lib/orca-db.js');

const M = 'Maker M 0.4 nozzle';
/** Two makers with a base of the same name; the first on the disk is the wrong one. */
const TREE = {
  'Aaa/machine/base_common.json': { machine_start_gcode: 'AAA START', machine_max_speed_x: ['1'], only_aaa: '1' },
  'Mmm/machine/base_common.json': { machine_start_gcode: 'G28', machine_end_gcode: 'M104 S0', machine_max_speed_x: ['500'], z_hop: ['1'] },
  'Mmm/machine/base_mid.json': { inherits: 'base_common', change_filament_gcode: 'generic change', z_hop: ['2'] },
  [`Mmm/machine/${M} template start.json`]: { name: `${M} template start`, type: 'machine', instantiation: 'false', setting_id: 'T1', machine_start_gcode: 'M140 S60\nG28', z_hop: ['3'] },
  [`Mmm/machine/${M} template change.json`]: { name: `${M} template change`, change_filament_gcode: 'M620', z_hop: ['4'] },
  [`Mmm/machine/${M}.json`]: { inherits: 'base_mid', include: [`${M} template start`, `${M} template change`], printer_model: 'Maker M', nozzle_diameter: ['0.4'], z_hop: ['5'], default_print_profile: '0.20mm Standard @M' },
  'Mmm/machine/Maker M 0.6 nozzle.json': { inherits: M, nozzle_diameter: ['0.6'] },
  'Mmm/process/0.20mm Standard @M.json': { layer_height: '0.2', compatible_printers: [M, 'Maker M 0.6 nozzle'] },
  'Mmm/filament/PLA @M.json': { include: ['fil template'], filament_flow_ratio: ['0.98'], compatible_printers: [M, 'Maker M 0.6 nozzle'] },
  'Mmm/filament/fil template.json': { filament_flow_ratio: ['1'], filament_bridge_speed: ['25'] },
};
function tree(t, change) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-presets-'));
  t.after(() => { DB.useRoots(null); fs.rmSync(root, { recursive: true, force: true }); });
  for (const [f, v] of Object.entries(Object.assign({}, TREE, change))) {
    if (v === null) continue;
    const p = path.join(root, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v));
  }
  DB.useRoots([root]);
  const io = { readText: (f) => fs.readFileSync(f, 'utf8'), listDir: (d) => fs.readdirSync(d).sort(), join: path.join,
    isFile: (f) => { try { return fs.statSync(f).isFile(); } catch (_) { return false; } } };
  const roots = { conf: JSON.stringify({ presets: { machine: M } }), bundled: root };
  return { io, roots, choose: (want) => P.choosePresets(io, roots, want), slicing: (n) => P.resolve(io, roots, 'machine', n), converting: (n) => DB.machineSettings(n) };
}
const values = (o) => ({ start: o.machine_start_gcode, end: o.machine_end_gcode, change: o.change_filament_gcode, hop: o.z_hop, speed: o.machine_max_speed_x, foreign: o.only_aaa });
const WANT = { start: 'M140 S60\nG28', end: 'M104 S0', change: 'M620', hop: ['5'], speed: ['500'], foreign: undefined };

test('templates come after the parent and before the preset itself, and the parent is its own maker\'s', (t) => {
  const s = tree(t);
  for (const read of [s.slicing, s.converting]) {
    assert.deepEqual(values(read(M)), WANT);
    assert.equal(read(M).setting_id, undefined, 'what a template says about itself stays its own');
    assert.equal(read(M).include, undefined);
    // The bigger nozzle names no template: it gets them from the preset it inherits.
    assert.deepEqual(values(read('Maker M 0.6 nozzle')), WANT);
  }
  assert.equal(s.slicing(M).name, M);
});

test('one template used twice on the way is no circle; a real circle is', (t) => {
  const twice = tree(t, { 'Mmm/machine/base_mid.json': Object.assign({}, TREE['Mmm/machine/base_mid.json'], { include: `${M} template start` }) });
  assert.equal(twice.slicing(M).machine_start_gcode, 'M140 S60\nG28');
  const round = tree(t, { [`Mmm/machine/${M} template start.json`]: { include: [M], machine_start_gcode: 'x' } });
  assert.equal(round.slicing(M), null);
  assert.deepEqual(round.converting(M), {});
});

test('a template that is missing or can\'t be read: no slice, and the reason names the profile', (t) => {
  for (const broken of [null, '{"machine_start']) {
    const s = tree(t, { [`Mmm/machine/${M} template start.json`]: broken });
    const r = s.choose({});
    assert.deepEqual([r.ok, r.code, r.key, r.params], [false, 'template-missing', 'slicer.template_missing', { name: M }]);
    assert.equal(s.choose({ machine: 'Maker M 0.6 nozzle' }).code, 'template-missing', 'also where the parent lacks it');
    assert.deepEqual(s.converting(M), {});
  }
  const s = tree(t, { 'Mmm/filament/fil template.json': null, 'Mmm/filament/Other PLA @M.json': { compatible_printers: [M] } });
  const r = s.choose({ filaments: [{ type: 'PLA', preset: 'PLA @M' }] });
  assert.deepEqual([r.code, r.params], ['template-missing', { name: 'PLA @M' }], 'the filament that was asked for isn\'t swapped for another');
  assert.equal(s.choose({}).filament.name, 'Other PLA @M', 'nobody asked for it: another fits');
});

test('a filament takes its template too, and its own value wins', (t) => {
  const r = tree(t).choose({});
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([r.filament.filament_flow_ratio, r.filament.filament_bridge_speed], [['0.98'], ['25']]);
});
