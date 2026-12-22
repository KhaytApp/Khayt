'use strict';
// Writes test/fixtures/foreign-gcode-vectors.json from lib/mf-convert.js dropForeignGcode and fitNozzles.
const fs = require('fs');
const path = require('path');
const { dropForeignGcode, fitNozzles } = require('../lib/mf-convert');
const P = require('../lib/printer-profiles');

const A1 = { printer_model: 'Bambu Lab A1', machine_start_gcode: 'G28\nM1002 gcode_claim_action : 2', machine_end_gcode: 'M400', change_filament_gcode: 'M620 S1A',
  layer_change_gcode: '; layer', time_lapse_gcode: 'G1 X-48.2 F3000', wrapping_detection_gcode: 'G39', emit_machine_limits_to_gcode: '1', gcode_flavor: 'marlin',
  filament_start_gcode: ['M106 P3 S200', '; pla'], filament_end_gcode: ['; end', '; end'] };
const U1 = { printer_model: 'Snapmaker U1', machine_start_gcode: 'PRINT_START', time_lapse_gcode: 'TIMELAPSE_TAKE_FRAME', filament_start_gcode: ['; mine'] };
const shop = { id: 'shop', name: 'Shop', flavour: 'orca', printerModel: 'Shop 4T' };
const CASES = [
  ['A1 to the U1: nothing of the A1 stays, the filaments are blank', A1, 'snapmaker-u1'],
  ['A1 to another Bambu: the filaments are blank there too', A1, 'bambu-p1s'],
  ['own filament code, declared: gone and said, between two Bambus too', { printer_model: 'Bambu Lab A1', filament_start_gcode: ['M106 P3 S9'], different_settings_to_system: ['', 'filament_start_gcode;nozzle_temperature', ''] }, 'bambu-p1s'],
  ['a key nobody has heard of goes too', { printer_model: 'Bambu Lab X9', air_swirl_gcode: 'M9999', layer_height: '0.2' }, 'snapmaker-u1'],
  ['the same printer: nothing changes', A1, 'bambu-a1'],
  ['a U1 file for the U1 keeps the shop\u2019s own code', { ...U1, different_settings_to_system: ['', '', 'time_lapse_gcode'] }, 'snapmaker-u1'],
  ['a U1 file for a Bambu: the filaments are blank too', U1, 'bambu-p1s'],
  ['own code, declared: gone, no longer declared, and said', { ...A1, different_settings_to_system: ['layer_height;wall_loops', 'filament_start_gcode', '', 'machine_start_gcode;printable_area'] }, 'bambu-p1s'],
  ['a declared switch is not code of their own', { printer_model: 'Bambu Lab A1', emit_machine_limits_to_gcode: '0', different_settings_to_system: ['', 'emit_machine_limits_to_gcode'] }, 'bambu-p1s'],
  ['High Flow to an H2D: two Standard nozzles, and said', { printer_model: 'Bambu Lab P1S', nozzle_diameter: ['0.4'], nozzle_volume_type: ['High Flow'], extruder_nozzle_stats: ['High Flow#1'] }, 'bambu-h2d'],
  ['an H2D to a P1S: one nozzle', { printer_model: 'Bambu Lab H2D', nozzle_diameter: ['0.4', '0.4'], nozzle_volume_type: ['Standard', 'Standard'], extruder_nozzle_stats: ['Standard#1', 'Standard#1'] }, 'bambu-p1s'],
  ['a U1 file to a shop\u2019s own four-tool printer keeps four nozzles', { printer_model: 'Snapmaker U1', nozzle_diameter: ['0.4', '0.4', '0.4', '0.4'] }, shop],
];
const cases = CASES.map(([name, input, t]) => {
  const target = typeof t === 'string' ? P.getProfile(t) : t;
  const output = JSON.parse(JSON.stringify(input));
  const g = dropForeignGcode(output, target), nozzles = JSON.parse(JSON.stringify(input));
  const n = fitNozzles(nozzles, target);
  for (const k of ['nozzle_diameter', 'nozzle_volume_type', 'extruder_nozzle_stats']) if (k in nozzles) output[k] = nozzles[k];
  return { name, target: { flavour: target.flavour, printerModel: target.printerModel }, input, output, ownGcode: g.own, highFlow: n.flow };
});
const out = {
  about: 'lib/mf-convert.js dropForeignGcode and fitNozzles, before the target writes its own settings: no G-code of another printer stays in a converted file. Written by scripts/write-foreign-gcode-vectors.js; do not edit by hand.',
  cases,
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/foreign-gcode-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out, A1 };
