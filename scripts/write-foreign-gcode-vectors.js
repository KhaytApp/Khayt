'use strict';
// Writes test/fixtures/foreign-gcode-vectors.json from lib/mf-convert.js dropForeignGcode and fitNozzles.
const fs = require('fs');
const path = require('path');
const { convertMembers, dropForeignGcode, fitNozzles } = require('../lib/mf-convert');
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
// Through the whole conversion: the filaments' two keys, blank and declared, in the right entries.
const P1S = { printer_model: 'Bambu Lab P1S', filament_colour: ['#000000', '#FFFFFF'], filament_type: ['PLA', 'PLA'], filament_settings_id: ['Bambu PLA Basic @BBL X1C', 'mine'],
  filament_start_gcode: ['M106 P3 S200', 'M142 P1 R35'], filament_end_gcode: ['; end', '; end'], different_settings_to_system: ['layer_height', '', '', ''] };
const less = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const DECLARED = [
  ['P1S to the U1, whose own filament code is blank: nothing to say', P1S, 'snapmaker-u1'],
  ['P1S to an A1: its own filament code is not known here, so the maker is asked to choose the filament again', P1S, 'bambu-a1'],
  ['a Creality too', P1S, 'creality-k1-max'],
  ['no filament_colour: every filament still has its entry', less(P1S, 'filament_colour'), 'bambu-a1'],
  ['no filament_colour and no list of changes', less(P1S, 'filament_colour', 'different_settings_to_system'), 'bambu-a1'],
  ['no filament code in the file', less(P1S, 'filament_start_gcode', 'filament_end_gcode'), 'bambu-a1'],
  ['a short list that ends in the printer\u2019s entry is filled up before it', { ...P1S, different_settings_to_system: ['layer_height', 'printable_height;machine_start_gcode'] }, 'bambu-a1'],
  ['a short list with one filament and the printer\u2019s entry', { ...P1S, different_settings_to_system: ['', 'nozzle_temperature', 'machine_start_gcode;printer_notes'] }, 'bambu-a1'],
  ['a short list without a printer\u2019s entry is filled up at the end', { ...P1S, different_settings_to_system: ['layer_height', 'nozzle_temperature'] }, 'bambu-a1'],
  ['what the maker changed on a filament stays declared, each key once', { ...P1S, different_settings_to_system: ['', 'filament_start_gcode;nozzle_temperature', 'filament_flow_ratio', 'printable_height'] }, 'bambu-a1'],
  ['the same printer: nothing changes', { ...P1S, different_settings_to_system: ['', 'filament_start_gcode', '', ''] }, 'bambu-p1s'],
];
const KEYS = ['different_settings_to_system', 'filament_start_gcode', 'filament_end_gcode'];
const MODEL = '<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>';
const declared = DECLARED.map(([name, input, id]) => {
  const r = convertMembers([{ name: '3D/3dmodel.model', data: Buffer.from(MODEL) }, { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify(input)) }], { targetId: id });
  const c = JSON.parse(r.members.find((m) => /project_settings/.test(m.name)).data.toString('utf8'));
  return { name, target: id, input, output: Object.fromEntries(KEYS.filter((k) => k in c).map((k) => [k, c[k]])), chooseAgain: r.report.notices.some((n) => n.code === 'filament_again') };
});
// Which conversions are refused: a Bambu with several nozzles, from any other model (code two_nozzles).
const X2D = { id: 'shop-x2d', name: 'Shop X2D', flavour: 'bambu', printerModel: 'Bambu Lab X2D' };
const HELD = [
  ['one nozzle to an H2D', P1S, 'bambu-h2d'],
  ['a U1 file to an H2D', { ...P1S, printer_model: 'Snapmaker U1' }, 'bambu-h2d'],
  ['an H2C file to an H2D', { ...P1S, printer_model: 'Bambu Lab H2C' }, 'bambu-h2d'],
  ['an X2D the shop added itself', P1S, X2D],
  ['an H2D Pro the shop added itself', P1S, { ...X2D, printerModel: 'Bambu Lab H2D Pro' }],
  ['a Bambu whose profile says two nozzles, whatever its name', P1S, { ...X2D, printerModel: 'Bambu Lab Q9', nozzles: 2 }],
  ['an H2D\u2019s own file stays as it is', { ...P1S, printer_model: 'Bambu Lab H2D' }, 'bambu-h2d'],
  ['two nozzles to one', { ...P1S, printer_model: 'Bambu Lab H2D' }, 'bambu-p1s'],
  ['an H2S has one nozzle', P1S, { ...X2D, printerModel: 'Bambu Lab H2S' }],
  ['a U1\u2019s four heads are not held', P1S, 'snapmaker-u1'],
];
const held = HELD.map(([name, input, t]) => {
  const r = convertMembers([{ name: '3D/3dmodel.model', data: Buffer.from(MODEL) }, { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify(input)) }],
    typeof t === 'string' ? { targetId: t } : { targetProfile: t });
  return { name, from: input.printer_model, target: typeof t === 'string' ? t : t.printerModel, code: r.ok ? null : r.code };
});
const out = {
  about: 'lib/mf-convert.js dropForeignGcode and fitNozzles, before the target writes its own settings: no G-code of another printer stays in a converted file. Written by scripts/write-foreign-gcode-vectors.js; do not edit by hand.',
  cases,
  declared,
  held,
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/foreign-gcode-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out, A1 };
