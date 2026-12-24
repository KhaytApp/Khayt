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
    fs.writeFileSync(path.join(opts.cwd, 'plate_1.gcode'), '; printer_model = X\nG28\nG1 X1 Y1 E1\n; total filament weight [g] : 2.00\n');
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
  return async (heads, send) => {
    ran = 0;
    const r = await runSlice({ args: '', heads: heads || null, send, modelPath, slicerPath });
    let project = null;
    if (r.ok) {
      const z = openZip(fs.readFileSync(r.project));
      project = JSON.parse(z.file(z.entries.find((e) => /project_settings\.config$/.test(e.name)).name));
      fs.rmSync(r.outDir, { recursive: true, force: true });
    }
    return { ok: r.ok, said: r.said, ran, project, verdict: r.verdict, error: r.error };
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
    const r = await slice(null, send);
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
