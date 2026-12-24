'use strict';
/**
 * A project Khayt writes for the slicer names the plate on the printer, and a slice that would leave the
 * bed cold is refused (Dec 24 2026). Up to 4.17.2 no plate was named, so the slicer took its "Cool
 * Plate": a U1 printed PLA at 35 °C, and PETG, ABS and ASA with the bed off.
 * main.js's own runSlice, with made-up presets and a stand-in for the slicer.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const P = require('../lib/slicer-presets.js');
const { openZip } = require('../lib/zip-read.js');
const V = require('./fixtures/build-plate-vectors.json');

const ROOT = path.join(__dirname, '..');
const STL = 'solid a\nfacet normal 0 0 0\nouter loop\nvertex 0 0 0\nvertex 0 9 0\nvertex 9 0 0\nendloop\nendfacet\nendsolid a\n';

test('the shared cases: which plate, and when the bed stays cold', () => {
  assert.deepEqual(P.PLATES, V.keys);
  for (const c of V.plate) assert.equal(P.plateFor(c.machine, c.model), c.plate, c.why);
  for (const c of V.cold) assert.equal(P.bedStaysCold(c.filament, c.plate), c.cold, c.why);
});

/** runSlice in a made-up home: one printer with these preset, model file and filaments. */
function shop(t, { machine = {}, model = null, filaments }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-plate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (f, data) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data)); return p; };
  const base = { darwin: 'Library/Application Support', win32: 'AppData/Roaming' }[process.platform] || '.config';
  const at = `${base}/OrcaSlicer/system/V`, name = 'Acme 1 0.4 nozzle';
  put(`${base}/OrcaSlicer/OrcaSlicer.conf`, { presets: { machine: name } });
  put(`${at}/machine/${name}.json`, Object.assign({ type: 'machine', name, printer_model: 'Acme 1', machine_start_gcode: 'G28\nM104 S200', printable_area: ['0x0', '256x0', '256x256', '0x256'], nozzle_diameter: ['0.4'] }, machine));
  if (model) put(`${at}/machine/Acme 1.json`, Object.assign({ type: 'machine_model', name: 'Acme 1' }, model));
  put(`${at}/process/0.20mm Standard @Acme.json`, { type: 'process', name: '0.20mm Standard @Acme', compatible_printers: [name] });
  for (const [n, type, temps] of filaments) put(`${at}/filament/${n}.json`, Object.assign({ type: 'filament', name: n, filament_type: [type], compatible_printers: [name] }, temps));
  let ran = 0;
  const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const code = src.slice(src.indexOf('const { isAllowedSlicerBinary, sliceArgv'), src.indexOf("ipcMain.handle('hub:slice',"));
  const spawn = (bin, argv, opts) => {
    ran++;
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    fs.writeFileSync(path.join(opts.cwd, 'plate_1.gcode'), '; printer_model = X\nG28\nG1 X1 Y1 E1\n; total filament weight [g] : 2.00\n; machine_start_gcode = G28\\nM104 S200\n');
    setImmediate(() => child.emit('close', 0, null));
    return child;
  };
  const env = Object.assign({}, process.env, { APPDATA: path.join(dir, 'AppData/Roaming'), XDG_CONFIG_HOME: path.join(dir, '.config') });
  const req = (m) => (m === 'node:child_process' ? { spawn }
    : m === 'os' ? Object.assign({}, os, { homedir: () => dir })
      : m.startsWith('./') ? require(path.join(ROOT, m)) : require(m));
  const runSlice = new Function('require', 'fs', 'path', 'process', 'parseGcodeText', `${code}\nreturn runSlice;`)(
    req, fs, path, { platform: process.platform, env }, require('../lib/gcode-parse').parseGcodeText);
  const modelPath = put('a.stl', STL), slicerPath = put('bin/OrcaSlicer', '');
  return async (heads, send, material, byHand) => {
    ran = 0;
    const r = await runSlice({ args: '', heads: heads || null, send, material, byHand, modelPath, slicerPath });
    let project = null;
    if (r.ok) {
      const z = openZip(fs.readFileSync(r.project));
      project = JSON.parse(z.file(z.entries.find((e) => /project_settings\.config$/.test(e.name)).name));
      fs.rmSync(r.outDir, { recursive: true, force: true });
    }
    return Object.assign({ ok: r.ok, said: r.said, ran, project, verdict: r.verdict, error: r.error }, r.ask ? { ask: r.ask, askHeads: r.askHeads, materials: r.materials, lists: r.lists } : {}, r.ok ? { presets: r.presets } : {});
  };
}
const PLA = ['PLA @Acme', 'PLA', { cool_plate_temp: ['35'], hot_plate_temp: ['60'], textured_plate_temp: ['65'] }];
const PETG = ['PETG @Acme', 'PETG', { cool_plate_temp: ['0'], hot_plate_temp: ['80'], textured_plate_temp: ['80'] }];

test('the project names the maker\'s plate, from the preset or the model file, and else the High Temp Plate', async (t) => {
  for (const [machine, model, plate] of [[{ default_bed_type: 'Textured PEI Plate' }, null, 'Textured PEI Plate'],
    [{}, { default_bed_type: 'Textured PEI Plate' }, 'Textured PEI Plate'], [{}, { model_id: 'Acme' }, 'High Temp Plate'], [{}, null, 'High Temp Plate']]) {
    const r = await shop(t, { machine, model, filaments: [PLA] })();
    assert.equal(r.ok, true, r.error);
    assert.equal(r.project.curr_bed_type, plate);
  }
});

test('a bed that would stay cold is not sliced, for a quote or a send, and Khayt says which plate and filament', async (t) => {
  const cold = ['PETG @Acme', 'PETG', { hot_plate_temp: ['0'], textured_plate_temp: ['80'] }];
  const slice = shop(t, { filaments: [cold] });
  for (const send of [false, true]) {
    const r = await slice(null, send, 'PETG');
    assert.deepEqual([r.ok, r.ran, r.said], [false, 0, [{ key: 'slicer.bed_cold', params: { plate: 'High Temp Plate', filament: 'PETG @Acme' } }]]);
  }
});

test('with heads, every filament that goes in is checked, and PETG on a head gets its warm bed', async (t) => {
  const heads = { count: 4, loaded: [{ slot: 1, material: 'PETG', hex: '#FFFFFF' }], material: 'PLA', chosen: { 0: 1 } };
  const textured = { default_bed_type: 'Textured PEI Plate' };
  const good = await shop(t, { machine: textured, filaments: [PLA, PETG] })(heads, true);
  assert.equal(good.ok, true, good.error || JSON.stringify(good.verdict));
  assert.equal(good.project.curr_bed_type, 'Textured PEI Plate');
  assert.ok(good.project.textured_plate_temp.includes('80'), JSON.stringify(good.project.textured_plate_temp));
  const bad = await shop(t, { machine: textured, filaments: [PLA, ['PETG @Acme', 'PETG', { hot_plate_temp: ['80'], textured_plate_temp: ['0'] }]] })(heads, true);
  assert.deepEqual([bad.ok, bad.ran, bad.said && bad.said[0].key], [false, 0, 'slicer.bed_cold']);
});

test('each head gets the preset of its own material, never another\'s (up to 4.17.2 a U1 printed PETG with PLA\'s)', async (t) => {
  const { answer, agrees, inTree, asks } = require('../scripts/write-filament-for-head-vectors.js');
  const LC = require('../lib/loaded-colours.js'), H = require('../lib/head-map.js');
  const v = require('./fixtures/filament-for-head-vectors.json');
  assert.ok(v.cases.length >= 25 && v.without.length >= 7 && v.agree.length >= 8);
  for (const c of v.cases) assert.deepEqual(answer(c), c.want, c.why);
  for (const c of v.trees) assert.deepEqual(inTree(c), c.want, c.why);
  // A slicer ships hundreds of PETG presets of other makers; only so many are read, this printer's first.
  const K1 = 'K1 0.4 nozzle', files = { 'app/profiles/Zed/machine/K1 0.4 nozzle.json': { type: 'machine', name: K1 }, 'app/profiles/Zed/process/p.json': { compatible_printers: [K1] },
    'app/profiles/Zed/filament/Zed PETG.json': { filament_type: ['PETG'], compatible_printers: [K1] } };
  for (let i = 0; i < 900; i++) files[`app/profiles/Ace/filament/Ace Generic PETG ${i}.json`] = { filament_type: ['PETG'], compatible_printers: ['Ace 1'] };
  assert.deepEqual(inTree({ files, machine: K1, heads: [{ type: 'PETG', preset: '' }] }), ['Zed PETG']);
  for (const [name, want] of Object.entries(v.kinds)) assert.equal(LC.kind(name), want, name);
  for (const c of v.without) assert.deepEqual(H.needWithoutHeads(c.in), c.want, c.why);
  assert.ok(v.unsaid.length >= 7);
  for (const c of v.unsaid) assert.deepEqual(asks(c), c.want, c.why);
  for (const c of v.agree) assert.equal(agrees(c), c.ok, `${c.job} on ${c.head}`);
  // Through runSlice, with the printer's default a PLA: the job's material, and the head chosen on the sheet.
  const machine = { default_filament_profile: ['PLA @Acme'] };
  const loaded = [{ slot: 0, material: 'PLA', hex: '#000000' }, { slot: 2, material: 'PETG', hex: '#FFFFFF' }];
  for (const heads of [{ count: 4, loaded: loaded.slice(1), material: 'PETG' }, { count: 4, loaded, material: 'PLA', chosen: { 0: 2 } }]) {
    const r = await shop(t, { machine, filaments: [PLA, PETG] })(heads, true);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.project.filament_settings_id[2], 'PETG @Acme');
  }
  // A printer that reports no heads: a send and a quote, by the job's material; none said, the slicer's own choice.
  for (const send of [true, false]) {
    const one = shop(t, { machine, filaments: [PLA, PETG] });
    assert.deepEqual((await one(null, send, 'PETG')).project.filament_settings_id, ['PETG @Acme']);
    const no = await one(null, send, 'Moonstuff');
    assert.deepEqual([no.ok, no.ran, no.said[0].key, no.said[0].params.material], [false, 0, 'slicer.no_material_profile', 'Moonstuff']);
  }
  // The job and the head disagree: asked, not sliced.
  const other = await shop(t, { machine, filaments: [PLA, PETG] })({ count: 4, loaded: loaded.slice(1), material: 'PETG-CF' }, true);
  assert.deepEqual([other.ok, other.ran, other.verdict.key], [false, 0, 'slicer.head_no_type']);
  const none = await shop(t, { machine, filaments: [PLA] })({ count: 4, loaded: loaded.slice(1), material: 'PETG' }, true);
  assert.deepEqual([none.ok, none.ran, none.said], [false, 0, [{ key: 'slicer.no_material_profile', params: { material: 'PETG', printer: 'Acme 1 0.4 nozzle' } }]]);
});

test('what nobody knows is asked: the material for a send, the settings after a refusal; a quote says what it assumed', async (t) => {
  const machine = { default_filament_profile: ['PLA @Acme'] }, COLD = ['ABS @Acme', 'ABS', { cool_plate_temp: ['90'], hot_plate_temp: ['0'] }];
  const slice = shop(t, { machine, filaments: [PLA, PETG, COLD] });
  const none = await slice(null, true);
  assert.deepEqual([none.ok, none.ran, none.ask, none.askHeads, none.materials, none.said[0].key], [false, 0, 'material', [], ['PLA', 'PETG'], 'slicer.material_unsaid_any']);
  const quote = await slice(null, false);
  assert.deepEqual([quote.ok, quote.presets.filament, quote.presets.assumed], [true, 'PLA @Acme', 'PLA']);
  assert.equal((await slice(null, false, 'PETG')).presets.assumed, '', 'said by the spool: nothing assumed');
  const head = await slice({ count: 1, loaded: [{ slot: 0, material: '', hex: '#FFFFFF' }] }, true);
  assert.deepEqual([head.ran, head.ask, head.askHeads, head.materials], [0, 'material', [0], ['PLA', 'PETG']]);

  // No profile for the job's material: the list, then the one chosen, and another material's only with a yes.
  for (const send of [true, false]) {
    const no = await slice(null, send, 'PETG-CF');
    assert.deepEqual([no.ran, no.ask, no.lists.map((l) => [l.slot, l.material])], [0, 'filament', [[0, 'PETG-CF']]]);
    assert.deepEqual(no.lists[0].choices.map((c) => [c.name, c.cold, c.differs, c.bed]), [['ABS @Acme', true, true, 0], ['PETG @Acme', false, true, 80], ['PLA @Acme', false, true, 60]]);
    const unsure = await slice(null, send, 'PETG-CF', { 0: { name: 'PETG @Acme' } });
    assert.deepEqual([unsure.ok, unsure.ran, unsure.ask], [false, 0, 'filament'], 'main asks for the yes too');
    const yes = await slice(null, send, 'PETG-CF', { 0: { name: 'PETG @Acme', sure: { job: 'PETG-CF', chosen: 'PETG' } } });
    assert.deepEqual([yes.ok, yes.project.filament_settings_id, yes.presets.byHand], [true, ['PETG @Acme'], ['PETG @Acme']], yes.error);
    const cold = await slice(null, send, 'PETG-CF', { 0: { name: 'ABS @Acme', sure: { job: 'PETG-CF', chosen: 'ABS' } } });
    assert.deepEqual([cold.ran, cold.said[0].key], [0, 'slicer.bed_cold'], 'the cold bed is checked whatever was chosen');
    assert.equal((await slice(null, send, 'Moonstuff', { 0: { name: 'PLA @Acme' } })).ok, true, 'a material Khayt cannot read asks for no yes');
    assert.equal((await slice(null, send, 'PETG-CF', { 0: { name: 'Gone', sure: true } })).ask, 'filament', 'gone since: asked again');
  }
  // Per head: only the head without one is asked about, and its answer stays on it.
  const heads = { count: 2, loaded: [{ slot: 0, material: 'Moonstuff', hex: '#FFFFFF' }, { slot: 1, material: 'PLA', hex: '#000000' }] };
  const one = await slice(heads, true, 'Moonstuff');
  assert.deepEqual([one.ask, one.lists.map((l) => l.slot)], ['filament', [0]]);
  assert.equal((await slice(heads, true, 'Moonstuff', { 0: { name: 'PETG @Acme' } })).project.filament_settings_id[0], 'PETG @Acme');
});
