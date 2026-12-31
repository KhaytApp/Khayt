'use strict';
/* No G-code of the source's printer reaches another printer (lib/mf-convert.js dropForeignGcode).
 * An A1's time-lapse code left in a U1 file was sliced into it: "G1 X-48.2" on every layer. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../lib/mf-convert');
const P = require('../lib/printer-profiles');
const orcaDb = require('../lib/orca-db');
const { problems, strangers } = require('../scripts/check-converted-slice');
const { out, A1 } = require('../scripts/write-foreign-gcode-vectors');
const VEC = require('./fixtures/foreign-gcode-vectors.json');

const members = (cfg) => [
  { name: '3D/3dmodel.model', data: Buffer.from('<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>') },
  { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify(cfg)) },
];
const MARK = 'SOURCE-PRINTER';
const source = (model, more) => ({ printer_model: model, printer_settings_id: `${model} 0.4 nozzle`, printable_area: ['0x0', '256x0', '256x256', '0x256'], nozzle_diameter: ['0.4'],
  filament_colour: ['#000000', '#FFFFFF'], filament_type: ['PLA', 'PLA'], flush_volumes_matrix: ['0', '200', '200', '0'], flush_multiplier: ['1'],
  ...Object.fromEntries(['machine_start', 'machine_end', 'change_filament', 'before_layer_change', 'layer_change', 'time_lapse', 'wrapping_detection', 'machine_pause', 'template_custom', 'printing_by_object', 'never_heard_of']
    .map((k) => [`${k}_gcode`, `; ${MARK} ${k}\nG1 X-48.2`])),
  filament_start_gcode: [`; ${MARK}`, 'M106 P3 S200'], filament_end_gcode: ['; end', '; end'], ...more });
const cfgOf = (r) => JSON.parse(r.members.find((m) => /project_settings/.test(m.name)).data.toString('utf8'));
const printerMark = (c) => Object.keys(c).filter((k) => !/^filament_/.test(k) && JSON.stringify(c[k]).includes(MARK));
const TARGETS = P.listProfiles().map((p) => P.getProfile(p.id)).filter((p) => p.flavour === 'orca' || p.flavour === 'bambu');

test('the vectors are what the rule says', () => assert.deepEqual(VEC, JSON.parse(JSON.stringify(out))));

/** A stand-in for an installed Snapmaker Orca whose U1 preset, as the real one, names no time-lapse. */
function withPresets(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-presets-'));
  const dir = path.join(root, 'Snapmaker', 'machine');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Snapmaker U1 (0.4 nozzle).json'), JSON.stringify({ type: 'machine', name: 'Snapmaker U1 (0.4 nozzle)', instantiation: 'true',
    printer_model: 'Snapmaker U1', nozzle_diameter: ['0.4', '0.4', '0.4', '0.4'], machine_start_gcode: 'PRINT_START ; preset', machine_end_gcode: 'PRINT_END', change_filament_gcode: 'T[next_extruder]' }));
  orcaDb.useRoots([root]);
  try { return fn(); } finally { orcaDb.useRoots([]); fs.rmSync(root, { recursive: true, force: true }); }
}

test('every target, from every kind of source: none of the source printer\'s G-code is left, with and without the slicer installed', () => {
  const run = () => {
    for (const target of TARGETS) for (const model of ['Bambu Lab A1', 'Bambu Lab H2D', 'Creality K2 Plus', 'Snapmaker U1']) {
      if (target.printerModel === model) continue;
      if (target.id === 'bambu-h2d') { assert.equal(M.convertMembers(members(source(model)), { targetId: target.id }).code, 'two_nozzles', model); continue; }
      const r = M.convertMembers(members(source(model)), { targetId: target.id });
      assert.ok(r.ok, `${model} to ${target.id}: ${r.error}`);
      const c = cfgOf(r);
      assert.deepEqual(printerMark(c), [], `${model} to ${target.id}`);
      assert.equal(JSON.stringify(c.filament_start_gcode).includes(MARK), false, `${model} to ${target.id}: filament code`);
      // Blank and declared, or OrcaSlicer writes the old printer's back from the preset the file names.
      assert.deepEqual([c.filament_start_gcode, c.filament_end_gcode], [['', ''], ['', '']]);
      const d = c.different_settings_to_system;
      assert.equal(d.length, 4);
      for (const i of [1, 2]) assert.equal(d[i], 'filament_start_gcode;filament_end_gcode', `${model} to ${target.id}`);
      assert.doesNotMatch(d[0] + d[3], /_gcode/);
    }
  };
  orcaDb.useRoots([]);
  run();
  withPresets(run);
});

test('to the U1 with Snapmaker Orca installed: its preset\'s code, and time-lapse blank', () => withPresets(() => {
  const c = cfgOf(M.convertMembers(members(source('Bambu Lab A1')), { targetId: 'snapmaker-u1' }));
  assert.equal(c.machine_start_gcode, 'PRINT_START ; preset', 'the stand-in preset was read');
  assert.equal(c.time_lapse_gcode, '');
  assert.equal('wrapping_detection_gcode' in c, false);
  assert.equal('never_heard_of_gcode' in c, false);
}));

test('own code for another printer is dropped, no longer declared, and said once, on a grown file too', () => {
  orcaDb.useRoots([]);
  const cfg = source('Bambu Lab A1', { nozzle_volume_type: ['High Flow'], different_settings_to_system: ['layer_height;change_filament_gcode', '', '', 'machine_start_gcode;time_lapse_gcode;printable_area'] });
  for (const opts of [{ targetId: 'bambu-p1s' }, { targetId: 'bambu-p1s', slotMap: [0, 2], growToSlots: 4 }, { targetId: 'snapmaker-u1' }]) {
    const r = M.convertMembers(members(cfg), opts);
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.report.notices.map((n) => n.code), ['own_gcode', 'flow_standard', ...(opts.targetId === 'snapmaker-u1' ? [] : ['filament_again']), 'gcode_expected'], JSON.stringify(opts));
    assert.doesNotMatch(cfgOf(r).different_settings_to_system.join(';'), /(?<!filament_start|filament_end)_gcode/);
    assert.match(cfgOf(r).different_settings_to_system.join(';'), /layer_height/);
  }
  assert.deepEqual(M.convertMembers(members(source('Bambu Lab A1')), { targetId: 'bambu-p1s' }).report.notices.map((n) => n.code), ['filament_again', 'gcode_expected'], 'the printer\'s stock code is no news');
});

test('the file\'s own printer keeps all of it, declared too', () => {
  const cfg = source('Bambu Lab A1', { different_settings_to_system: ['', '', '', 'machine_start_gcode'] });
  const c = cfgOf(M.convertMembers(members(cfg), { targetId: 'bambu-a1' }));
  for (const k of Object.keys(cfg).filter((x) => /_gcode$/.test(x))) assert.deepEqual(c[k], cfg[k], k);
  assert.deepEqual(c.different_settings_to_system, cfg.different_settings_to_system);
});

test('the slice check sees an A1\'s time-lapse code in a U1\'s G-code, and passes the U1\'s own', () => {
  const area = [0, 0, 270, 270];
  const layer = ';BEFORE_LAYER_CHANGE\nG92 E0\nTIMELAPSE_TAKE_FRAME\n;TYPE:Inner wall\nG1 X100 Y100 E1\n';
  assert.deepEqual(problems(`G1 X-20 Y300 ; the U1's start code\n${layer}`, area), { bambu: {}, outside: {}, moves: 1 });
  const bad = problems(`${layer}M971 S11\nG1 X-48.2 F3000 ; ${A1.printer_model}\nG39 S1\n`, area);
  assert.deepEqual(bad.bambu, { M971: 1, G39: 1 });
  assert.deepEqual(bad.outside, { 'X-48.2': 1 });
  // Code the check passes over must be the printer's own text, never somebody else's behind its marker.
  assert.deepEqual(strangers({ change_filament_gcode: '; Change Tool\nG1 X-48.2', machine_end_gcode: 'END\\nM84', time_lapse_gcode: '' }, { change_filament_gcode: '; Change Tool\nT1', machine_end_gcode: 'END\nM84' }), ['change_filament_gcode']);
});

test('Khayt never slices a project without its printer\'s start code, or with another\'s', () => {
  const { startCodeProblem } = require('../lib/slicer-project');
  for (const c of require('./fixtures/start-code-vectors.json').cases) assert.equal(startCodeProblem(c.config), c.problem, c.name);
  for (const c of require('./fixtures/start-code-vectors.json').finished) assert.equal(require('../lib/slicer-project').foreignCode(c.text, c.model), c.foreign, c.name);
  for (const c of require('./fixtures/start-code-vectors.json').finished) assert.equal(require('../lib/slicer-project').codeOwner(c.text, c.model), c.owner, c.name);
  orcaDb.useRoots([]);
  const real = source('Bambu Lab A1', { machine_start_gcode: ';===== machine: A1 =====\nG28', time_lapse_gcode: 'M622 J1\nG1 X-48.2' });
  const to = (id) => startCodeProblem(cfgOf(M.convertMembers(members(real), { targetId: id })));
  for (const t of TARGETS) if (t.id !== 'bambu-h2d') assert.equal(to(t.id), t.id === 'snapmaker-u1' || t.printerModel === 'Bambu Lab A1' ? null : 'missing', t.id);
  withPresets(() => assert.equal(to('snapmaker-u1'), null));
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const run = main.slice(main.indexOf('async function runSlice('));
  assert.ok(run.indexOf('projectStartCode(target.path, slicerPath, args)') > run.indexOf('target = sliceTarget('), 'asked of what the slicer gets');
  assert.ok(run.indexOf('projectStartCode(target.path, slicerPath, args)') < run.indexOf('child = spawn('), 'before the slicer runs');
});

test('an automatic prime tower brim, which Snapmaker Orca refuses, becomes a number', () => {
  orcaDb.useRoots([]);
  const brim = (v) => cfgOf(M.convertMembers(members(source('Bambu Lab H2D', { prime_tower_brim_width: v })), { targetId: 'snapmaker-u1' })).prime_tower_brim_width;
  assert.equal(brim('-1'), '5', 'what the U1\'s own processes have');
  assert.equal(brim('0'), '0');
  assert.equal(brim('7'), '7');
});

test('the prime tower stays on a smaller bed, and a slice whose tower does not is not kept', () => {
  const VT = require('./fixtures/prime-tower-vectors.json');
  assert.deepEqual(VT, JSON.parse(JSON.stringify(require('../scripts/write-prime-tower-vectors').out)));
  assert.deepEqual(VT.off.map((c) => c.off), [false, true, true, false, false, true, false, false]);
  const { towerOffBed } = require('../lib/slicer-project');
  for (const c of VT.off) assert.equal(towerOffBed(Buffer.from(c.gcode)), c.off, c.name);
  orcaDb.useRoots([]);
  const h2d = source('Bambu Lab H2D', { printable_area: ['0x0', '330x0', '330x320', '0x320'], prime_tower_width: '60', prime_tower_brim_width: '-1', wipe_tower_x: ['215', '100'], wipe_tower_y: ['280', '100'] });
  for (const t of TARGETS) {
    const c = cfgOf(M.convertMembers(members(h2d), { targetId: t.id }));
    const max = (i) => Math.max(...c.printable_area.map((s) => Number(s.split('x')[i])));
    if (max(0) < 330) assert.ok(Number(c.wipe_tower_x[0]) + 60 <= max(0), `${t.id}: ${c.wipe_tower_x}`);
    if (max(1) < 320) assert.ok(Number(c.wipe_tower_y[0]) + 10 <= max(1), `${t.id}: ${c.wipe_tower_y}`);
  }
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main.slice(main.indexOf('async function runSlice(')), /towerOffBed\(buf\)\) \{[\s\S]{0,120}rmSync/);
});

test('an object the slicer left out is found and named, as text and as bytes, and the slice is not kept', () => {
  const V = require('./fixtures/objects-left-out-vectors.json');
  const { objectsLeftOut } = require('../lib/slicer-project');
  for (const c of V.cases) for (const gcode of [c.gcode, Buffer.from(c.gcode)]) {
    assert.deepEqual(objectsLeftOut({ gcode, modelSettings: c.modelSettings == null ? V.modelSettings : c.modelSettings, build: c.build, plate: c.plate }), c.want, c.name);
  }
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main.slice(main.indexOf('async function runSlice(')), /objectsMissing\(target\.path, buf, gpath\);\s+if \(missing\.left\) \{[\s\S]{0,120}rmSync/);
  assert.match(main, /objectsUnsure: missing\.unsure/);
});

test('emit_machine_limits_to_gcode is a switch: the new printer\'s value, never blank', () => {
  orcaDb.useRoots([]);
  for (const id of ['snapmaker-u1', 'bambu-p1s', 'creality-k1-max']) {
    const src = source('Bambu Lab A1');
    src.emit_machine_limits_to_gcode = '0';
    const v = cfgOf(M.convertMembers(members(src), { targetId: id })).emit_machine_limits_to_gcode;
    assert.equal(v, id === 'snapmaker-u1' ? '1' : undefined, `${id}: the U1's own, else the slicer's`);
  }
});

test('presets embedded in the project: the old printer\'s goes, the maker\'s keep everything but the G-code', () => {
  orcaDb.useRoots([]);
  const embed = (name, cfg) => ({ name: `Metadata/${name}.config`, data: Buffer.from(JSON.stringify(cfg)) });
  const file = (inherits) => [embed('machine_settings_1', { name: 'mine', printer_model: 'Bambu Lab A1', machine_start_gcode: MARK }),
    ...members(source('Bambu Lab A1')),
    embed('filament_settings_1', { name: 'my PLA', inherits, nozzle_temperature: ['215'], filament_start_gcode: [`; ${MARK}`] }),
    embed('process_settings_1', { name: 'my 0.2', inherits: '', wall_loops: '4', machine_start_gcode: MARK, filament_end_gcode: [MARK] })];
  const get = (r, n) => { const m = r.members.find((x) => x.name === `Metadata/${n}.config`); return m && JSON.parse(m.data.toString('utf8')); };
  for (const id of ['snapmaker-u1', 'bambu-p1s', 'creality-k1-max']) {
    const r = M.convertMembers(file('Bambu PLA Basic @BBL A1'), { targetId: id });
    assert.equal(get(r, 'machine_settings_1'), undefined, id);
    assert.deepEqual(get(r, 'filament_settings_1'), { name: 'my PLA', inherits: 'Bambu PLA Basic @BBL A1', nozzle_temperature: ['215'], filament_start_gcode: [''] });
    assert.deepEqual(get(r, 'process_settings_1'), { name: 'my 0.2', inherits: '', wall_loops: '4' });
    assert.deepEqual(r.report.notices.map((n) => n.code), id === 'snapmaker-u1' ? ['own_gcode', 'gcode_expected'] : ['own_gcode', 'filament_again', 'gcode_expected']);
    assert.deepEqual(printerMark(cfgOf(r)), []);
  }
  assert.deepEqual(M.convertMembers(file(''), { targetId: 'bambu-p1s' }).report.notices.map((n) => n.code), ['filament_again', 'gcode_expected'], 'a whole copy of a stock preset is no code of their own');
  const same = M.convertMembers(file('x'), { targetId: 'bambu-a1' });
  assert.equal(get(same, 'machine_settings_1').machine_start_gcode, MARK, 'the same printer keeps it all');
  assert.equal(get(same, 'filament_settings_1').filament_start_gcode[0], `; ${MARK}`);
});

test('the old slice, its figures and typed G-code do not stay in a file for another printer', () => {
  orcaDb.useRoots([]);
  const m = (name, data) => ({ name: `Metadata/${name}`, data: Buffer.from(data) });
  const file = () => [...members(source('Bambu Lab A1')),
    m('plate_1.gcode', MARK), m('plate_1.gcode.md5', 'x'), m('plate_1.png', 'png'),
    m('_rels/model_settings.config.rels', '<Relationships><Relationship Target="/Metadata/plate_1.gcode" Id="rel-1" Type="t/gcode"/></Relationships>'),
    m('model_settings.config', '<config><plate><metadata key="plater_id" value="1"/><metadata key="gcode_file" value="Metadata/plate_1.gcode"/></plate></config>'),
    m('slice_info.config', '<config><plate><metadata key="index" value="1"/><metadata key="printer_model_id" value="N2S"/><metadata key="prediction" value="52861"/><metadata key="weight" value="439.12"/><filament id="1" type="PLA" color="#000000" used_m="147.23" used_g="439.12" /></plate></config>'),
    m('custom_gcode_per_layer.xml', '<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="5" type="1" extruder="1" color="" extra="swap" gcode="M400 U1"/><layer top_z="7.2" type="2" extruder="2" color="#FFFFFF" extra="" gcode="tool_change"/><layer top_z="12.4" type="4" extruder="1" color="" extra="G1 X-48.2 &gt; ok" gcode="G1 X-48.2"/><mode value="MultiAsSingle"/></plate></custom_gcodes_per_layer>')];
  for (const id of ['snapmaker-u1', 'bambu-p1s', 'creality-k1-max', 'prusa-mk4s']) {
    const r = M.convertMembers(file(), { targetId: id });
    const text = (n) => { const x = r.members.find((y) => y.name === `Metadata/${n}`); return x ? x.data.toString('utf8') : null; };
    assert.equal(text('plate_1.gcode'), null, id);
    assert.equal(text('plate_1.gcode.md5'), null);
    assert.equal(text('plate_1.png'), 'png');
    assert.doesNotMatch(text('_rels/model_settings.config.rels'), /gcode/);
    assert.match(text('model_settings.config'), /key="gcode_file" value=""/);
    assert.doesNotMatch(text('slice_info.config'), /439|52861|N2S|used_/);
    assert.match(text('slice_info.config'), /<filament id="1" type="PLA" color="#000000"/);
    const layers = text('custom_gcode_per_layer.xml');
    assert.doesNotMatch(layers, /X-48|M400|type="4"/);
    assert.match(layers, /top_z="5" type="1"[^>]*extra="swap" gcode=""/);
    assert.match(layers, /top_z="7.2" type="2"/);
    const note = r.report.notices.find((n) => n.code === 'height_gcode');
    assert.deepEqual(note.vars, { z: '12.4' });
    assert.match(note.text, /Height: 12\.4 mm/);
  }
  const same = M.convertMembers(file(), { targetId: 'bambu-a1' });
  assert.ok(same.members.some((x) => x.name === 'Metadata/plate_1.gcode'), 'the same printer keeps its slice');
});

test('PrusaSlicer with no settings may quote, but never slices a file to send', () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /send === true && prusaBareDefaults\(target\.path, slicerPath, args\)/);
  assert.equal(main.match(/runSlice\(\{ send: true/g).length, 1);
  const { slicerFamily } = require('../lib/slicers');
  const body = main.slice(main.indexOf('function prusaBareDefaults('), main.indexOf('/** What is wrong with the start code'));
  const names = { a: ['Metadata/Slic3r_PE.config'], b: ['3D/3dmodel.model'] };
  const ask = new Function('slicerFamily', 'require', 'fs', `${body}; return prusaBareDefaults;`)(slicerFamily, () => ({ listEntries: (p) => names[p[0]].map((name) => ({ name })) }), { readFileSync: (p) => p });
  assert.equal(ask('x.stl', '/a/PrusaSlicer', ''), true);
  assert.equal(ask('b.3mf', '/a/PrusaSlicer', '--export-gcode'), true);
  assert.equal(ask('a.3mf', '/a/PrusaSlicer', ''), false, 'its own settings');
  assert.equal(ask('x.stl', '/a/PrusaSlicer', '--load /p.ini --export-gcode'), false);
  assert.equal(ask('x.stl', '/a/OrcaSlicer', ''), false);
});

test('a file whose filaments are unclear is refused before anything in it is changed', () => {
  orcaDb.useRoots([]);
  const src = Object.assign(source('Bambu Lab H2D'), { filament_colour: ['#000000', '#FFFFFF'], filament_type: ['PLA', 'PLA'],
    filament_start_gcode: ['; a', '; b', '; c', '; d'], nozzle_temperature: ['210', '220', '230', '240'] });
  for (const k of ['filament_self_index', 'filament_extruder_variant']) delete src[k];
  const r = M.convertMembers(members(src), { targetId: 'snapmaker-u1' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'unclear_filaments');
});

test('a Bambu with two nozzles is refused, however the shop wrote its name, and no other printer is', () => {
  orcaDb.useRoots([]);
  const from = (model) => members(Object.assign(source('Bambu Lab P1S'), { printer_model: model }));
  for (const v of VEC.held) {
    const r = M.convertMembers(from(v.from), v.custom ? { targetProfile: v.target } : { targetId: v.target.id });
    assert.equal(r.ok ? null : r.code, v.code, v.name);
  }
  // Against Bambu Studio's own presets: the count is theirs, not ours.
  for (const [model, nozzles] of Object.entries(VEC.stockNozzles)) {
    const r = M.convertMembers(from('Snapmaker U1'), { targetProfile: { id: 'x', name: model, flavour: 'bambu', printerModel: model, bed: { x: 180, y: 180, z: 180 } } });
    assert.equal(r.ok ? null : r.code, nozzles > 1 ? 'two_nozzles' : null, model);
  }
});
