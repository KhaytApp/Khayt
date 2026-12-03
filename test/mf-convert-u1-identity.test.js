'use strict';
/**
 * A Bambu file converted to the Snapmaker U1 names the U1 all the way (ported
 * from bedready.io #137 and #138; Turki's Business Card -> U1 report, Nov 30).
 * Run as the Mac's library Convert runs it: no slicer installed to read the
 * U1's presets from (helpers/no-installed-slicer).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { writeZip } = require('../lib/zip-write');
const { openZip } = require('../lib/zip-read');
const { convert } = require('../lib/mf-convert');
const { U1_IDENTITY } = require('../lib/u1-identity');
const TEMPLATE = require('../lib/hueforge-u1-template.json');

const X1C_START = ';===== machine: X1 =========================\nM17 S\nG28\n';
// The keys a real Bambu Studio export of the Business Card carries (the report's file).
const BAMBU = (extra = {}) => JSON.stringify(Object.assign({
  printer_model: 'Bambu Lab X1 Carbon', printer_settings_id: 'Bambu Lab X1 Carbon 0.4 nozzle',
  print_settings_id: '0.12mm High Quality @BBL X1C',
  print_compatible_printers: ['Bambu Lab X1 Carbon 0.4 nozzle', 'Bambu Lab X1 0.4 nozzle', 'Bambu Lab P1S 0.4 nozzle', 'Bambu Lab X1E 0.4 nozzle'],
  upward_compatible_machine: ['Bambu Lab P1S 0.4 nozzle', 'Bambu Lab X1E 0.4 nozzle'],
  machine_start_gcode: X1C_START, machine_end_gcode: ';===== X1 end\n', change_filament_gcode: ';===== X1 change\n',
  nozzle_diameter: ['0.4'], ooze_prevention: '0', standby_temperature_delta: '-5', idle_temperature: ['0', '0'],
  filament_colour: ['#FFFFFF', '#000000'], filament_type: ['PLA', 'PLA'],
}, extra));
const file = (proj) => writeZip([
  { name: '3D/3dmodel.model', data: '<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1"/></resources></model>' },
  { name: 'Metadata/project_settings.config', data: proj },
]);
const cfgOf = (r) => JSON.parse(openZip(r.buffer).file('Metadata/project_settings.config').toString('utf8'));

test('#137: the process\'s printer list names the U1, so Snapmaker Orca does not refuse it (exit 239)', () => {
  const o = cfgOf(convert(file(BAMBU()), { targetId: 'snapmaker-u1' }));
  assert.equal(o.printer_settings_id, 'Snapmaker U1 (0.4 nozzle)');
  assert.deepEqual(o.print_compatible_printers, ['Snapmaker U1 (0.4 nozzle)']);
  assert.ok(!JSON.stringify(o.print_compatible_printers).includes('Bambu'), 'no X1C/X1/P1S/X1E');
  assert.deepEqual(o.upward_compatible_machine, []);
});

test('#138: with no slicer installed, the file carries Snapmaker Orca 2.4.1\'s own machine G-code, not the X1\'s', () => {
  const r = convert(file(BAMBU()), { targetId: 'snapmaker-u1' });
  const o = cfgOf(r);
  assert.ok(!o.machine_start_gcode.includes('machine: X1'), 'the X1 start G-code is gone');
  for (const mark of ['SET_PURIFIER_MODE', 'SM_PRINT_PREEXTRUDE_FILAMENT', 'WAIT_CHAMBER_TEMP']) assert.ok(o.machine_start_gcode.includes(mark), mark);
  assert.equal(o.machine_end_gcode, TEMPLATE.machine_end_gcode);
  assert.equal(o.change_filament_gcode, TEMPLATE.change_filament_gcode);
  assert.ok(r.report.fieldsChanged.includes('printer_gcode'));
});

test('#138: a single-nozzle source takes the U1\'s idle heads; a multi-nozzle source keeps its own', () => {
  const one = cfgOf(convert(file(BAMBU()), { targetId: 'snapmaker-u1' }));
  assert.equal(one.ooze_prevention, '1');
  assert.equal(one.standby_temperature_delta, '-150');
  assert.ok(Array.isArray(one.idle_temperature) && one.idle_temperature.every((v) => v === '0'), 'one per filament, the U1\'s');
  const many = cfgOf(convert(file(BAMBU({ nozzle_diameter: ['0.4', '0.4'], ooze_prevention: '0', standby_temperature_delta: '-20' })), { targetId: 'snapmaker-u1' }));
  assert.equal(many.ooze_prevention, '0');
  assert.equal(many.standby_temperature_delta, '-20');
});

test('Bambu -> Bambu: the process\'s printer list names the target preset, and the U1\'s G-code is not brought in', () => {
  const o = cfgOf(convert(file(BAMBU()), { targetId: 'bambu-p1s' }));
  assert.deepEqual(o.print_compatible_printers, ['Bambu Lab P1S 0.4 nozzle']);
  assert.equal(o.upward_compatible_machine, undefined);
  assert.ok(!String(o.machine_start_gcode || '').includes('SET_PURIFIER_MODE'));
});

test('lib/u1-identity.js is the template\'s own values (generated from it: the two cannot drift)', () => {
  for (const [k, v] of Object.entries(U1_IDENTITY.machine)) assert.deepEqual(v, TEMPLATE[k], k);
  for (const k of Object.keys(TEMPLATE)) if (k.startsWith('machine_')) assert.ok(k in U1_IDENTITY.machine, `${k} is in the identity`);
  for (const [k, v] of Object.entries(U1_IDENTITY.idle)) assert.deepEqual(v, TEMPLATE[k], k);
  assert.deepEqual(U1_IDENTITY.upwardCompatibleMachine, TEMPLATE.upward_compatible_machine);
  assert.deepEqual(TEMPLATE.print_compatible_printers, ['Snapmaker U1 (0.4 nozzle)']);
});

test('the U1\'s machine G-code and nozzle type are written but NEVER declared as the user\'s own (bedready.io #153)', () => {
  // A source that declared its own start G-code and nozzle (a customised Bambu printer), in the
  // print, filament and printer entries: none of the four survives into a U1 output, whatever else does.
  const declared = BAMBU({ different_settings_to_system: ['sparse_infill_density;machine_end_gcode', 'nozzle_type', '', 'machine_start_gcode;change_filament_gcode;bed_temperature'] });
  const o = cfgOf(convert(file(declared), { targetId: 'snapmaker-u1' }));
  const all = (o.different_settings_to_system || []).join(';').split(';');
  for (const k of ['machine_start_gcode', 'change_filament_gcode', 'nozzle_type', 'machine_end_gcode']) {
    assert.ok(!all.includes(k), `${k} declared`);
  }
  assert.ok(all.includes('sparse_infill_density'), 'the rest of what the source declared stays');
  assert.ok(o.machine_start_gcode.includes('ROUGHLY_CLEAN_NOZZLE_WITH_DISCARD'), 'the 2.4.2 values are still written');
});

// ── the U1's nozzle envelope (bedready.io #161) ─────────────────────────────────────────────────
test('#161: kept temperatures sit inside each slot\'s declared range (190-300); a 290 °C PA-CF is kept; above 300 is set to 300 and said', () => {
  const proj = BAMBU({
    filament_colour: ['#FFFFFF', '#000000', '#FF0000'], filament_type: ['PLA', 'PA-CF', 'PEEK'],
    nozzle_temperature: ['250', '290', '320'], nozzle_temperature_initial_layer: ['255', '290', '330'],
    nozzle_temperature_range_low: ['190', '260', '350'], nozzle_temperature_range_high: ['230', '300', '400'],
  });
  {
    // the Mac's path (no installed slicer); the desktop's native path runs the same function
    const r = convert(file(proj), { targetId: 'snapmaker-u1' });
    const o = cfgOf(r);
    assert.deepEqual(o.nozzle_temperature_range_low, ['190', '190', '190']);
    assert.deepEqual(o.nozzle_temperature_range_high, ['300', '300', '300'], 'the envelope, not PLA\'s 240');
    assert.deepEqual(o.nozzle_temperature, ['250', '290', '300'], 'the creator\'s 250 and 290 kept; 320 set to 300');
    assert.deepEqual(o.nozzle_temperature_initial_layer, ['255', '290', '300']);
    o.nozzle_temperature.forEach((t, i) => assert.ok(+t >= +o.nozzle_temperature_range_low[i] && +t <= +o.nozzle_temperature_range_high[i], `slot ${i + 1} inside its range`));
    assert.ok(r.report.warnings.some((w) => /set to 300 °C/.test(w) && /filament 3: 320 °C/.test(w)), r.report.warnings.join(' | '));
  }
});
