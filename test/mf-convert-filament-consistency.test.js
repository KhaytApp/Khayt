'use strict';
/**
 * After a slot map or a merge, every position in the output must describe ONE filament.
 *
 * An adversarial review of the colour→slot port found three ways the converted file could
 * disagree with itself, each verified:true with no warning:
 *   - a slot map pointing past the file's filaments (the picker offers the printer's slots)
 *     moved paint and extruders to slot 4 of a 2-filament config;
 *   - only ^filament_ keys moved, so nozzle_temperature, plate temperatures, fans and the purge
 *     matrix stayed in source order — after a 6→4 merge nozzle_temperature still had 6 entries —
 *     and Prusa moved filament_colour alone;
 *   - settings that NAME a filament (support_filament, wall_filament…, per-object too) kept the
 *     old numbers, past the end after a merge.
 * The rule these check: colour, type, temperature and every filament number at each index still
 * belong together — or, where that cannot be done, nothing moves and the maker is told.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer'); // the converter's own rules, not the installed preset's
const { writeZip } = require('../lib/zip-write');
const { openZip } = require('../lib/zip-read');
const { convert, convertMembers } = require('../lib/mf-convert');
const { encodeSolidPaint, dominantState } = require('../lib/mf-mesh');

function meshXml(states, attr = 'paint_color') {
  let v = '', t = '';
  states.forEach((st, i) => {
    // Every triangle the same size (usage is painted AREA: equal triangles keep it in proportion to the count).
    v += `<vertex x="${i}" y="0" z="0"/><vertex x="${i + 1}" y="0" z="0"/><vertex x="${i}" y="1" z="0"/>`;
    t += `<triangle v1="${i * 3}" v2="${i * 3 + 1}" v3="${i * 3 + 2}"${st ? ` ${attr}="${encodeSolidPaint(st)}"` : ''}/>`;
  });
  return '<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh>'
    + `<vertices>${v}</vertices><triangles>${t}</triangles></mesh></object></resources>`
    + '<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>';
}
const statesOf = (xml) => [...xml.matchAll(/<triangle\b[^>]*>/g)].map((m) => {
  const pc = /(?:paint_color|mmu_segmentation)="([0-9A-Fa-f]+)"/.exec(m[0]);
  return pc ? dominantState(pc[1]) : 0;
});

/** A Bambu project whose every per-filament setting carries its filament's identity. */
function bambuSettings(colours, extra = {}) {
  const n = colours.length;
  const flush = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) flush.push(String(i * 10 + j)); // "ij"
  return Object.assign({
    printer_model: 'Bambu Lab X1 Carbon', nozzle_diameter: ['0.4'],
    printable_area: ['0x0', '256x0', '256x256', '0x256'],
    filament_colour: colours,
    filament_type: colours.map((_, i) => `T${i}`),
    filament_settings_id: colours.map((_, i) => `F${i}`),
    nozzle_temperature: colours.map((_, i) => String(200 + i)),
    hot_plate_temp: colours.map((_, i) => String(50 + i)),
    fan_max_speed: colours.map((_, i) => String(80 + i)),
    flush_volumes_matrix: flush,
    flush_volumes_vector: colours.flatMap((_, i) => [`u${i}`, `l${i}`]),
    different_settings_to_system: ['wall_loops', ...colours.map((_, i) => `diff${i}`), 'printer'],
    support_filament: '0', support_interface_filament: String(n), wall_filament: '2',
  }, extra);
}
const OBJ_SETTINGS = (n) => '<?xml version="1.0"?><config><object id="1"><metadata key="extruder" value="1"/>'
  + `<metadata key="support_filament" value="${n}"/>`
  + '<part id="1" subtype="normal_part"><metadata key="extruder" value="2"/></part></object></config>';

/** Saved by Bambu Studio itself: only there is a filament number of the project a choice that is kept. */
const byBambu = (xml) => xml.replace(/<model\b[^>]*>/, '$&<metadata name="Application">BambuStudio-02.09.02.65</metadata>');
function bambu(colours, states, extra) {
  return writeZip([
    { name: '3D/3dmodel.model', data: byBambu(meshXml(states)) },
    { name: 'Metadata/project_settings.config', data: JSON.stringify(bambuSettings(colours, extra)) },
    { name: 'Metadata/model_settings.config', data: OBJ_SETTINGS(colours.length) },
    { name: 'Metadata/custom_gcode_per_layer.xml', data: '<custom_gcodes_per_layer><plate><layer top_z="5" type="2" extruder="2" color="" extra="" gcode="tool_change"/></plate></custom_gcodes_per_layer>' },
  ]);
}
const zipText = (buf, name) => { const d = openZip(buf).file(name); return d ? d.toString('utf8') : null; };
const cfgOf = (buf) => JSON.parse(zipText(buf, 'Metadata/project_settings.config'));
const metaOf = (buf) => [...zipText(buf, 'Metadata/model_settings.config').matchAll(/key="(\w+)" value="(\d+)"/g)].map((m) => `${m[1]}=${m[2]}`);

/** Every position's settings must come from one source filament — read its number off each. */
function assertConsistent(c, srcColours, area = ['0x0', '256x0', '256x256', '0x256']) {
  const m = c.filament_colour.length;
  for (const k of ['filament_type', 'filament_settings_id', 'nozzle_temperature', 'hot_plate_temp', 'fan_max_speed']) {
    assert.equal(c[k].length, m, `${k} has ${c[k].length} entries for ${m} filaments`);
  }
  assert.equal(c.flush_volumes_matrix.length, m * m, 'flush matrix is m×m');
  assert.equal(c.flush_volumes_vector.length, 2 * m);
  assert.equal(c.different_settings_to_system.length, m + 2);
  const src = [];
  for (let j = 0; j < m; j++) {
    const i = Number(c.filament_type[j].slice(1));
    src.push(i);
    assert.equal(c.filament_colour[j].toUpperCase(), srcColours[i].toUpperCase(), `slot ${j + 1}: colour is not filament ${i}'s`);
    // An Orca target renames the preset to "Generic <type>" (applyOrcaFilaments) — still this filament's.
    assert.ok([`F${i}`, `Generic T${i}`].includes(c.filament_settings_id[j]), `slot ${j + 1}: preset ${c.filament_settings_id[j]}`);
    assert.equal(c.nozzle_temperature[j], String(200 + i), `slot ${j + 1}: temperature`);
    assert.equal(c.hot_plate_temp[j], String(50 + i), `slot ${j + 1}: plate`);
    assert.equal(c.fan_max_speed[j], String(80 + i), `slot ${j + 1}: fan`);
    assert.deepEqual(c.flush_volumes_vector.slice(2 * j, 2 * j + 2), [`u${i}`, `l${i}`]);
    assert.equal(c.different_settings_to_system[j + 1], `diff${i};filament_start_gcode;filament_end_gcode`);
  }
  for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) {
    assert.equal(c.flush_volumes_matrix[a * m + b], String(src[a] * 10 + src[b]), `flush ${a}→${b}`);
  }
  assert.deepEqual(c.printable_area, area, 'never reindexed by length alone');
  return src;
}

// ── 2. a slot past the file's filaments ─────────────────────────────────────

test('a slot map past the file\'s filaments moves nothing, and says so', () => {
  const colours = ['#FF0000', '#00FF00'];
  const r = convert(bambu(colours, [1, 2]), { targetId: 'bambu-x1c', slotMap: [3, 1] });
  assert.equal(r.ok, true);
  assert.deepEqual(statesOf(zipText(r.buffer, '3D/3dmodel.model')), [1, 2], 'paint moved to a slot with no filament');
  assert.deepEqual(metaOf(r.buffer), ['extruder=1', 'support_filament=2', 'extruder=2']);
  assert.deepEqual(cfgOf(r.buffer).filament_colour, colours);
  assert.ok(r.report.warnings.some((w) => /uses slot 4, but this file has only 2 filaments/.test(w)));
});

// ── 3 + 4. a slot map moves the whole filament ──────────────────────────────

test('a Bambu slot map moves temperatures, fans, purge and filament numbers with the colour', () => {
  const colours = ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF'];
  const map = [2, 0, 3, 1]; // filament i → slot map[i]
  const r = convert(bambu(colours, [1, 2, 3, 4, 0]), { targetId: 'bambu-p1s', slotMap: map });
  const c = cfgOf(r.buffer);
  const src = assertConsistent(c, colours);
  assert.deepEqual(src, [1, 3, 0, 2]);
  // Each painted triangle still shows its own colour.
  statesOf(zipText(r.buffer, '3D/3dmodel.model')).forEach((st, t) => {
    if (t < 4) assert.equal(c.filament_colour[st - 1], colours[t]);
  });
  // Filament numbers follow: wall 2 → slot 1, support interface 4 → slot 2, support 0 stays default.
  assert.equal(c.wall_filament, '1');
  assert.equal(c.support_interface_filament, '2');
  assert.equal(c.support_filament, '0');
  assert.deepEqual(metaOf(r.buffer), ['extruder=3', 'support_filament=2', 'extruder=1']);
  assert.match(zipText(r.buffer, 'Metadata/custom_gcode_per_layer.xml'), /extruder="1"/);
  assert.equal(r.report.verified, true);
});

// ── merge ────────────────────────────────────────────────────────────────────

const SIX = ['#FE0202', '#FF0000', '#00FF00', '#0000FF', '#FFFFFF', '#F4F4F4'];

test('a 6→4 merge leaves every per-filament array four long, each slot one filament', () => {
  // The near-twins at 0 and 5 are least used. Slot colours must come with THEIR settings — the
  // red that survives is #FF0000 (filament 1), not the folded #FE0202 (filament 0).
  const states = [1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5, 6];
  const r = convert(bambu(SIX, states, { support_filament: '6', wall_filament: '1' }), { targetId: 'snapmaker-u1', mergeToSlots: true });
  assert.deepEqual([r.report.colorsMerged.from, r.report.colorsMerged.to], [6, 4]);
  assert.equal(r.report.colorsMerged.merges.length, 2, 'each merged colour is named');
  const c = cfgOf(r.buffer);
  const src = assertConsistent(c, SIX, ['0.5x1', '270.5x1', '270.5x271', '0.5x271']);
  assert.ok(!src.includes(0) && !src.includes(5), `the folded twins kept a slot: ${src}`);
  // Filament numbers point inside the four slots, at the slot their filament merged into.
  const slotOf = (i) => (src.indexOf(i) >= 0 ? src.indexOf(i) + 1 : null);
  assert.equal(c.support_filament, String(slotOf(4)), 'support_filament 6 (near-white) → the white slot');
  assert.equal(c.wall_filament, String(slotOf(1)), 'wall_filament 1 (the folded red) → the red slot');
  assert.equal(c.support_interface_filament, String(slotOf(4)));
  for (const kv of metaOf(r.buffer)) assert.ok(+kv.split('=')[1] <= 4, `${kv} points past the slots`);
  for (const st of statesOf(zipText(r.buffer, '3D/3dmodel.model'))) assert.ok(st >= 1 && st <= 4);
  assert.equal(r.report.verified, true);
});

test('a merge whose paint cannot be read does not happen', () => {
  const members = [
    { name: '3D/3dmodel.model', size: 1 << 30 },
    { name: 'Metadata/project_settings.config', data: JSON.stringify(bambuSettings(SIX)) },
    { name: 'Metadata/model_settings.config', data: OBJ_SETTINGS(6) },
  ];
  const r = convertMembers(members, { targetId: 'snapmaker-u1', mergeToSlots: true });
  assert.equal(r.report.colorsMerged, undefined);
  assert.equal(JSON.parse(r.members.find((m) => /project_settings/.test(m.name)).data).filament_colour.length, 6);
  assert.ok(r.report.warnings.some((w) => /Colours were not merged/.test(w)));
});

test('when the mesh cannot be read, nothing moves — not the objects, not the config', () => {
  // The Mac app passes any model over 4 MB by name. Reindexing the palette while the object
  // stays on extruder 1 printed red PLA at 220 as green PETG at 250.
  const settings = bambuSettings(['#FF0000', '#00FF00'], { filament_type: ['PLA', 'PETG'], nozzle_temperature: ['220', '250'] });
  const members = [
    { name: '3D/3dmodel.model', size: 1 << 30 },
    { name: 'Metadata/project_settings.config', data: JSON.stringify(settings) },
    { name: 'Metadata/model_settings.config', data: OBJ_SETTINGS(2) },
  ];
  const r = convertMembers(members, { targetId: 'bambu-p1s', slotMap: [1, 0] });
  assert.equal(String(r.members.find((m) => /model_settings/.test(m.name)).data), OBJ_SETTINGS(2));
  const c = JSON.parse(r.members.find((m) => /project_settings/.test(m.name)).data);
  assert.deepEqual([c.filament_colour, c.filament_type, c.nozzle_temperature], [['#FF0000', '#00FF00'], ['PLA', 'PETG'], ['220', '250']],
    'the config was reordered under an object that stayed put');
  const w = r.report.warnings.find((x) => /left in their original slots/.test(x));
  assert.ok(w);
  assert.doesNotMatch(w, /painted/, 'an object-coloured file is not "painted"');
});

test('a palette that is not the config\'s own moves nothing either', () => {
  // filament_colour lists 2, but slice_info (which extractFilaments falls back to) says 3.
  const members = [
    { name: '3D/3dmodel.model', data: meshXml([1, 2, 3]) },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'X1C', filament_colour: [] }) },
    { name: 'Metadata/slice_info.config', data: '<config><plate><filament id="1" color="#FF0000"/><filament id="2" color="#00FF00"/><filament id="3" color="#0000FF"/></plate></config>' },
    { name: 'Metadata/model_settings.config', data: OBJ_SETTINGS(3) },
  ];
  const r = convertMembers(members, { targetId: 'bambu-p1s', slotMap: [2, 0, 1] });
  assert.match(String(r.members.find((m) => /slice_info/.test(m.name)).data), /id="1" color="#FF0000"/);
  assert.equal(String(r.members.find((m) => /model_settings/.test(m.name)).data), OBJ_SETTINGS(3));
  assert.ok(r.report.warnings.some((x) => /colour list does not match its filament settings/.test(x)));
});

test('per-nozzle-variant arrays (n × k) refuse the slot map and the merge instead of half-moving', () => {
  // Several values per filament and nothing that says whose (oneValuePerFilament): refuse.
  const colours = ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF', '#000000', '#888888'];
  const extra = { nozzle_temperature: colours.flatMap((_, i) => [String(200 + i), String(300 + i)]) };
  const same = { nozzle_temperature: ['200', '300', '201', '301'], filament_self_index: ['1', '1', '2', '2'], filament_extruder_variant: Array(4).fill('Direct Drive Standard') };
  const swap = (more) => convert(bambu(colours.slice(0, 2), [1, 2], { ...same, ...more }), { targetId: 'bambu-x1c', slotMap: [1, 0] });
  assert.equal(swap({}).code, 'unclear_filaments');
  const r = swap({ extruder_variant_list: ['Direct Drive Standard,Direct Drive High Flow'] });
  assert.deepEqual(cfgOf(r.buffer).filament_colour, ['#FF0000', '#00FF00']);
  assert.deepEqual(statesOf(zipText(r.buffer, '3D/3dmodel.model')), [1, 2]);
  assert.ok(r.report.warnings.some((w) => /several values per filament/.test(w)));
  // Without the two lists Bambu Studio's window drops every setting, and here they'd be a guess: refused.
  const none = convert(bambu(colours.slice(0, 2), [1, 2], { nozzle_temperature: ['200', '300', '201', '301'] }), { targetId: 'bambu-x1c' });
  assert.deepEqual([none.ok, none.code], [false, 'unclear_filaments']);
  // For an Orca-based slicer nothing is written at all: it would read them by position.
  const m = convert(bambu(colours, [1, 2, 3, 4, 5, 6], extra), { targetId: 'snapmaker-u1', mergeToSlots: true });
  assert.deepEqual([m.ok, m.code], [false, 'unclear_filaments']);
});

// ── band-swap and Full Spectrum: filament numbers too ───────────────────────

test('Full Spectrum moves filament numbers to physical heads, never past them', () => {
  const fs5 = ['#FF0000', '#00AA00', '#0000FF', '#FFFF00', '#FF8000'];
  const buf = bambu(fs5, [1, 2, 3, 4, 5, 1, 2, 3], { support_filament: '5', wall_filament: '1', wipe_tower_filament: '0' });
  const r = convert(buf, { targetId: 'snapmaker-u1', fullSpectrum: true });
  assert.equal(r.report.fullSpectrum, true);
  const c = cfgOf(r.buffer);
  for (const k of ['support_filament', 'wall_filament']) assert.ok(+c[k] >= 1 && +c[k] <= 4, `${k} = ${c[k]} is not a head`);
  assert.equal(c.wipe_tower_filament, '0');
  const pv = require('../lib/mf-convert').fsPreview(buf, { targetId: 'snapmaker-u1' });
  const heads = pv.heads.map((h) => h.srcIndex);
  if (heads.includes(4)) assert.equal(c.support_filament, String(heads.indexOf(4) + 1));
  const mixed = pv.mixes.some((mx) => mx.srcHex === '#FF8000');
  assert.equal(r.report.warnings.some((w) => /Full Spectrum mixes a colour that [^.]*support_filament/.test(w)), mixed,
    'warned exactly when the support filament became a mix');
  for (const kv of metaOf(r.buffer).filter((x) => x.startsWith('support_filament'))) assert.ok(+kv.split('=')[1] <= 4, kv);
});

// ── Prusa ────────────────────────────────────────────────────────────────────

const PRUSA_CFG = [
  '; printer_model = MK3SMMU2S',
  '; printer_notes = PRINTER_VENDOR_PRUSA3D\\nPRINTER_MODEL_MK3',
  '; start_gcode = G28 W ; home\\nG80 ; mesh bed leveling',
  '; nozzle_diameter = 0.4,0.4,0.4',
  '; extruder_colour = #FF0000;#00FF00;#0000FF',
  '; filament_colour = #FF0000;#00FF00;#0000FF',
  '; filament_type = PLA;PETG;ASA',
  '; filament_settings_id = "Prusament PLA";"Prusament PETG";"Prusament ASA"',
  '; temperature = 215,240,260',
  '; first_layer_bed_temperature = 60,85,105',
  '; start_filament_gcode = "; PLA\\nM900 K0";"; PETG\\nM900 K1";"; ASA\\nM900 K2"',
  '; retract_length = 0.8,0.9,1.0',
  '; wiping_volumes_matrix = 0,1,2,10,11,12,20,21,22',
  '; wiping_volumes_extruders = u0,l0,u1,l1,u2,l2',
  '; perimeter_extruder = 3',
  '; support_material_extruder = 0',
  '',
].join('\n');
const PRUSA_MODEL_CFG = '<?xml version="1.0"?><config><object id="1" instances_count="1"><metadata type="object" key="extruder" value="1"/>'
  + '<metadata type="object" key="infill_extruder" value="2"/><volume firstid="0" lastid="2"><metadata type="volume" key="extruder" value="3"/></volume></object></config>';

function prusa(cfg = PRUSA_CFG) {
  return writeZip([
    { name: '3D/3dmodel.model', data: meshXml([1, 2, 3], 'slic3rpe:mmu_segmentation') },
    { name: 'Metadata/Slic3r_PE.config', data: cfg },
    { name: 'Metadata/Slic3r_PE_model.config', data: PRUSA_MODEL_CFG },
  ]);
}
const ini = (text, k) => (new RegExp(`^; ${k} = (.*)$`, 'm').exec(text) || [])[1];

test('a Prusa slot map moves every per-filament option, extruder_colour and wiping volumes', () => {
  // filament 0 → slot 3, 1 → slot 1, 2 → slot 2  ⇒  slots hold filaments [1, 2, 0]
  const r = convert(prusa(), { targetId: 'prusa-mk3s-mmu2s', slotMap: [2, 0, 1] });
  const t = zipText(r.buffer, 'Metadata/Slic3r_PE.config');
  assert.equal(ini(t, 'filament_colour'), '#00FF00;#0000FF;#FF0000');
  assert.equal(ini(t, 'extruder_colour'), '#00FF00;#0000FF;#FF0000');
  assert.equal(ini(t, 'filament_type'), 'PETG;ASA;PLA');
  assert.equal(ini(t, 'filament_settings_id'), '"Prusament PETG";"Prusament ASA";"Prusament PLA"');
  assert.equal(ini(t, 'temperature'), '240,260,215');
  assert.equal(ini(t, 'first_layer_bed_temperature'), '85,105,60');
  assert.equal(ini(t, 'start_filament_gcode'), '"; PETG\\nM900 K1";"; ASA\\nM900 K2";"; PLA\\nM900 K0"');
  assert.equal(ini(t, 'retract_length'), '0.8,0.9,1.0', 'the physical extruder\'s own settings stay');
  assert.equal(ini(t, 'wiping_volumes_matrix'), '11,12,10,21,22,20,1,2,0');
  assert.equal(ini(t, 'wiping_volumes_extruders'), 'u1,l1,u2,l2,u0,l0');
  assert.equal(ini(t, 'perimeter_extruder'), '2', 'perimeter filament 3 → slot 2');
  assert.equal(ini(t, 'support_material_extruder'), '0');
  assert.deepEqual(statesOf(zipText(r.buffer, '3D/3dmodel.model')), [3, 1, 2]);
  assert.deepEqual([...zipText(r.buffer, 'Metadata/Slic3r_PE_model.config').matchAll(/key="(\w+)" value="(\d)"/g)].map((m) => m[2]), ['3', '1', '2']);
});

test('a Prusa config that cannot be matched to its filaments moves nothing', () => {
  // temperature lists two values for three filaments: there is no way to move it with its colour.
  const r = convert(prusa(PRUSA_CFG.replace('temperature = 215,240,260', 'temperature = 215,240')),
    { targetId: 'prusa-mk3s-mmu2s', slotMap: [2, 0, 1] });
  const t = zipText(r.buffer, 'Metadata/Slic3r_PE.config');
  assert.equal(ini(t, 'filament_colour'), '#FF0000;#00FF00;#0000FF');
  assert.deepEqual(statesOf(zipText(r.buffer, '3D/3dmodel.model')), [1, 2, 3]);
  assert.ok(r.report.warnings.some((w) => /"temperature" setting could not be matched/.test(w)));
});

test('band-swap sends filament numbers to the head their colour prints on', () => {
  const colours = ['#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF'];
  const v = [], t = [];
  colours.forEach((_, i) => {
    v.push(`<vertex x="0" y="0" z="${i * 10}"/>`, `<vertex x="10" y="0" z="${i * 10}"/>`, `<vertex x="0" y="0" z="${i * 10 + 10}"/>`);
    t.push(`<triangle v1="${i * 3}" v2="${i * 3 + 1}" v3="${i * 3 + 2}" paint_color="${encodeSolidPaint(i + 1)}"/>`);
  });
  const model = `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${v.join('')}</vertices>`
    + `<triangles>${t.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const buf = writeZip([
    { name: '3D/3dmodel.model', data: model },
    { name: 'Metadata/project_settings.config', data: JSON.stringify(bambuSettings(colours, { layer_height: '0.2', support_filament: '5', wall_filament: '0' })) },
  ]);
  const r = convert(buf, { targetId: 'snapmaker-u1', bandSwap: true });
  assert.equal(r.report.bandSwap, true);
  const head = require('../lib/mf-convert').analyzeColorBands(buf).headOf.find((h) => h.state === 5).head;
  assert.equal(cfgOf(r.buffer).support_filament, String(head + 1));
  // Bambu's 0 ("the object's own filament") is not a filament number, so the swap leaves it
  // alone; Snapmaker Orca then gets its own spelling of the same meaning, 1 (Orca clamps 0 to 1).
  assert.equal(cfgOf(r.buffer).wall_filament, '1');
});

test('PrusaSlicer\'s bare empty entries split, so the slot map applies', () => {
  // PrusaSlicer quotes an entry only when it must, and writes an empty one bare: this is ordinary
  // output, and it used to refuse the whole slot map.
  const fixed = PRUSA_CFG + [
    '; inherits_cummulative = "Prusament PETG";;',
    '; filament_notes = "keep dry";;',
    '; compatible_prints_condition_cummulative = ;"nozzle_diameter[0]!=0.8";',
    '',
  ].join('\n');
  const r = convert(prusa(fixed), { targetId: 'prusa-mk3s-mmu2s', slotMap: [2, 0, 1] });
  const t = zipText(r.buffer, 'Metadata/Slic3r_PE.config');
  assert.ok(!r.report.warnings.some((w) => /could not be matched/.test(w)), r.report.warnings.join(' | '));
  assert.equal(ini(t, 'filament_colour'), '#00FF00;#0000FF;#FF0000');
  assert.equal(ini(t, 'inherits_cummulative'), ';;"Prusament PETG"');
  assert.equal(ini(t, 'filament_notes'), ';;"keep dry"');
  assert.equal(ini(t, 'compatible_prints_condition_cummulative'), '"nozzle_diameter[0]!=0.8";;');
});

test('a trailing bare empty entry is counted: `"A";` is two entries', () => {
  // Two entries for a three-filament project cannot be matched — refused by name, not misread as one.
  const r = convert(prusa(PRUSA_CFG + '; filament_notes = "A";\n'), { targetId: 'prusa-mk3s-mmu2s', slotMap: [2, 0, 1] });
  assert.ok(r.report.warnings.some((w) => /"filament_notes" setting could not be matched/.test(w)));
});
