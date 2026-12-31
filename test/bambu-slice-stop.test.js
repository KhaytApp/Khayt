'use strict';
/**
 * Khayt doesn't slice for a Bambu Lab printer unless Bambu Studio saved the project itself (Dec 24
 * 2026). On 4.17.1 a model without settings came out with a bare "G28", or with one start code for
 * every Bambu, and a 3MF signed by Bambu Studio 1.x could be sent and started without a question.
 * main.js's own runSlice, with made-up presets and a stand-in for the slicer.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const SlicerProject = require('../lib/slicer-project.js');
const { writeZip } = require('../lib/zip-write.js');
const { openZip } = require('../lib/zip-read.js');
const plates = require('../lib/plates.js');
const { buildMultiPlate3mf } = require('./helpers/multi-plate-3mf');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const MODEL = (app) => `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">${app ? `<metadata name="Application">${app}</metadata>` : ''}`
  + '<resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices>'
  + '<triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="2" v2="0" v3="3"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>';
const STL = 'solid a\nfacet normal 0 0 0\nouter loop\nvertex 0 0 0\nvertex 0 9 0\nvertex 9 0 0\nendloop\nendfacet\nendsolid a\n';
const OWN = { printer_model: 'Bambu Lab P1S', printer_settings_id: 'Bambu Lab P1S 0.4 nozzle', print_settings_id: 'p', print_compatible_printers: ['Bambu Lab P1S 0.4 nozzle'], machine_start_gcode: 'G28\nM620 S0A' };

/** A shop's home with Bambu Studio's and another slicer's folder in it, and main.js's runSlice looking there. */
function shop(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-bambu-stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (f, data) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
  const base = { darwin: 'Library/Application Support', win32: 'AppData/Roaming' }[process.platform] || '.config';
  const models = ['Bambu Lab P1S', 'Bambu Lab A1', 'Bambu Lab H2D', 'Bambu Lab H2C', 'Bambu Lab X2D', 'Bambu Lab H3C', 'Bambu Lab H2S', 'Snapmaker U1'];
  for (const app of ['BambuStudio', 'OrcaSlicer']) {
    put(`${base}/${app}/${app}.conf`, JSON.stringify({ presets: { machine: 'Snapmaker U1 0.4 nozzle' } }));
    for (const model of models) {
      const name = `${model} 0.4 nozzle`, at = `${base}/${app}/system/V`;
      put(`${at}/machine/${name}.json`, JSON.stringify({ type: 'machine', name, printer_model: model, machine_start_gcode: 'G28', printable_area: ['0x0', '256x0', '256x256', '0x256'], nozzle_diameter: ['0.4'] }));
      put(`${at}/process/0.20mm Standard @${model}.json`, JSON.stringify({ type: 'process', name: `0.20mm Standard @${model}`, compatible_printers: [name] }));
      put(`${at}/filament/PLA @${model}.json`, JSON.stringify({ type: 'filament', name: `PLA @${model}`, filament_type: ['PLA'], compatible_printers: [name] }));
    }
  }
  const ran = [], lose = {};
  const src = read('main.js');
  const code = src.slice(src.indexOf('const { isAllowedSlicerBinary, sliceArgv'), src.indexOf("ipcMain.handle('hub:slice',"));
  const spawn = (bin, argv, opts) => {
    ran.push(argv);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    // Like the slicers, it repeats the start code it was given.
    const start = lose.start ? 'G28 ; home all axes' : (() => { try { const z = openZip(fs.readFileSync(argv.find((a) => /\.3mf$/i.test(a)))); return JSON.parse(z.file('Metadata/project_settings.config')).machine_start_gcode; } catch (_) { return ''; } })();
    fs.writeFileSync(path.join(opts.cwd, 'plate_1.gcode'), `; printer_model = X\nG28\nG1 X1 Y1 E1\n; total filament weight [g] : 2.00\n; machine_start_gcode = ${String(start).replace(/\n/g, '\\n')}\n`);
    setImmediate(() => child.emit('close', 0, null));
    return child;
  };
  const env = Object.assign({}, process.env, { APPDATA: path.join(dir, 'AppData/Roaming'), XDG_CONFIG_HOME: path.join(dir, '.config') });
  const req = (m) => (m === 'node:child_process' ? { spawn }
    : m === 'os' ? Object.assign({}, os, { homedir: () => dir })
      : m.startsWith('./') ? require(path.join(ROOT, m)) : require(m));
  const runSlice = new Function('require', 'fs', 'path', 'process', 'parseGcodeText', `${code}\nreturn Object.assign(runSlice, { plan: (o) => bambuStop(o.modelPath, o.slicerPath, '', bareModelPresets(o.slicerPath, '', o.modelPath, null, undefined, { loaded: [], count: 0, material: o.material, planOnly: true }, null, undefined, { send: true }), undefined) });`)(
    req, fs, path, { platform: process.platform, env }, require('../lib/gcode-parse').parseGcodeText);
  const zip = (app, config) => writeZip([{ name: '3D/3dmodel.model', data: MODEL(app) }].concat(config ? [{ name: 'Metadata/project_settings.config', data: JSON.stringify(config) }] : []));
  const pick = (app, machine) => put(`${base}/${app}/${app}.conf`, JSON.stringify({ presets: { machine } }));
  const own = (name, inherits) => put(`${base}/OrcaSlicer/user/default/machine/${name}.json`, JSON.stringify({ type: 'machine', name, inherits, from: 'User' }));
  return { put, pick, own, ran, plan: (o) => runSlice.plan(o), lose, zip, studio: put('bin/BambuStudio', ''), orca: put('bin/OrcaSlicer', ''),
    slice: async (o) => { const r = await runSlice(Object.assign({ args: '', heads: null }, o)); if (r.outDir) fs.rmSync(r.outDir, { recursive: true, force: true }); return r; } };
}
const keys = (r) => (r.ok ? 'sliced' : (r.said || []).map((s) => s.key || s.text).join());

test('the shared cases', () => {
  for (const c of require('./fixtures/bambu-slice-stop-vectors.json').cases) assert.equal(SlicerProject.bambuSliceStop(c.in), c.stop, c.why);
});

test('a model without settings of its own is never sliced for a Bambu, whoever signed it, for a send or a quote', async (t) => {
  const s = shop(t);
  // One plate out of a project, whose settings were not in the file: it keeps the signature.
  const src = buildMultiPlate3mf(), z = openZip(src);
  const bare = writeZip(z.entries.filter((e) => !/project_settings\.config$/i.test(e.name)).map((e) => ({ name: e.name,
    data: e.name === '3D/3dmodel.model' ? z.file(e.name).toString('utf8').replace(/(<metadata name="Application">)[^<]*/, '$1BambuStudio-01.10.02.76') : z.file(e.name) })));
  const plate = plates.extractPlate(bare, 1);
  assert.ok(plate.ok, plate.error);
  const plateBytes = plate.buffer || plate.data || plate.out;
  assert.ok(Buffer.isBuffer(plateBytes));
  const files = {
    stl: s.put('m.stl', STL),
    unsigned: s.put('plain.3mf', s.zip('')),
    'signed by Bambu Studio 1.10': s.put('old.3mf', s.zip('BambuStudio-01.10.02.76')),
    'signed by Bambu Studio 2.9': s.put('new.3mf', s.zip('BambuStudio-02.09.02.65')),
    'settings Khayt would swap': s.put('swap.3mf', s.zip('BambuStudio-01.10.02.76', Object.assign({}, OWN, { print_compatible_printers: ['Bambu Lab H2D 0.4 nozzle'] }))),
    'a plate split off': s.put('plate.3mf', plateBytes),
    'settings that cannot be read': s.put('broken.3mf', writeZip([{ name: '3D/3dmodel.model', data: MODEL('BambuStudio-02.09.02.65') }, { name: 'Metadata/project_settings.config', data: '{"a":' }])),
  };
  for (const [what, modelPath] of Object.entries(files)) {
    // With its presets found, by the bare model name that finds none, and as a quote.
    for (const jobPrinter of ['Bambu Lab P1S 0.4 nozzle', 'Bambu Lab A1 0.4 nozzle', 'Bambu Lab P1S', undefined]) {
      const r = await s.slice({ send: !!jobPrinter, modelPath, slicerPath: s.studio, jobPrinter });
      assert.equal(keys(r), 'slicer.bambu_model', `${what}, ${jobPrinter || 'a quote'}`);
    }
  }
  for (const m of ['H2D', 'H2C', 'X2D', 'H3C', 'H2S', 'P1S']) for (const slicerPath of [s.studio, s.orca]) {
    assert.equal(keys(await s.slice({ send: true, modelPath: files.stl, slicerPath, jobPrinter: `Bambu Lab ${m} 0.4 nozzle` })), 'slicer.bambu_model', m);
  }
  assert.equal(keys(await s.slice({ modelPath: s.put('notazip.3mf', 'not a 3MF'), slicerPath: s.studio })), 'slicer.bambu_model', 'a file nobody can open');
  // Another slicer: the job's printer when no profile fits it, and the printer picked in that slicer.
  assert.equal(keys(await s.slice({ send: true, modelPath: files.stl, slicerPath: s.orca, jobPrinter: 'Bambu Lab P9X' })), 'slicer.bambu_model');
  s.pick('OrcaSlicer', 'Bambu Lab P1S 0.4 nozzle');
  assert.equal(keys(await s.slice({ modelPath: files.stl, slicerPath: s.orca })), 'slicer.bambu_model');
  assert.equal(s.ran.length, 0, 'the slicer never ran');
});

test('a project whose settings Bambu Studio would drop is not sliced there; its own, and other printers, as before', async (t) => {
  const s = shop(t);
  const orcaMade = s.put('orca.3mf', s.zip('OrcaSlicer-2.3.0', OWN)), own = s.put('own.3mf', s.zip('BambuStudio-02.09.02.65', OWN));
  assert.equal(keys(await s.slice({ send: true, modelPath: orcaMade, slicerPath: s.studio, jobPrinter: 'Bambu Lab P1S 0.4 nozzle' })), 'slicer.bambu_project');
  assert.equal(keys(await s.slice({ modelPath: orcaMade, slicerPath: s.studio })), 'slicer.bambu_project');
  assert.equal(s.ran.length, 0);
  assert.equal(keys(await s.slice({ send: true, modelPath: own, slicerPath: s.studio, jobPrinter: 'Bambu Lab P1S 0.4 nozzle' })), 'sliced');
  assert.equal(keys(await s.slice({ send: true, modelPath: orcaMade, slicerPath: s.orca, jobPrinter: 'Bambu Lab P1S 0.4 nozzle' })), 'sliced');
  assert.equal(keys(await s.slice({ send: true, modelPath: s.put('u1.stl', STL), slicerPath: s.orca, jobPrinter: 'Snapmaker U1 0.4 nozzle', material: 'PLA' })), 'sliced');
  assert.equal(keys(await s.slice({ modelPath: s.put('q.stl', STL), slicerPath: s.orca })), 'sliced');
  assert.equal(s.ran.length, 4);
  // And one that comes out with another start code than its project has is not kept.
  // Refused, it says which file can be converted instead.
  const refused = await s.slice({ send: true, modelPath: s.put('other.3mf', s.zip('OrcaSlicer 2.5.4', OWN)), slicerPath: s.studio, jobPrinter: 'Bambu Lab P1S 0.4 nozzle' });
  assert.equal(keys(refused), 'slicer.bambu_project');
  assert.equal(refused.convert.name, 'other.3mf');
  assert.equal(refused.convert.path.endsWith('other.3mf'), true);
  s.lose.start = true;
  assert.equal(keys(await s.slice({ send: true, modelPath: own, slicerPath: s.studio, jobPrinter: 'Bambu Lab P1S 0.4 nozzle' })), 'slicer.start_code_lost');
  assert.equal(keys(await s.slice({ modelPath: s.put('q2.stl', STL), slicerPath: s.orca })), 'slicer.start_code_lost', 'for a quote too');
});

test('the shared cases of the lists Bambu Studio needs per filament', () => {
  const { cases } = require('./fixtures/studio-lists-vectors.json');
  assert.equal(cases.length, 44);
  for (const c of cases) assert.equal(SlicerProject.studioListsShort(c), c.refused, c.why);
});

test('a project without those lists never reaches Bambu Studio, for a quote, a send or with the shop\'s own arguments', async (t) => {
  const s = shop(t);
  const full = Object.assign({}, OWN, require('./fixtures/studio-lists-vectors.json').cases[0].projectConfig), lacks = Object.assign({}, full);
  delete lacks.filament_prime_volume;
  const old = s.put('old.3mf', s.zip('BambuStudio-02.09.02.65', Object.assign({}, full, { prime_volume: '45' })));
  assert.equal(keys(await s.slice({ modelPath: old, slicerPath: s.studio })), 'slicer.bambu_lists', 'an old name goes over a complete list');
  const signed = 'BambuStudio-02.09.02.65', short = s.put('short.3mf', s.zip(signed, lacks)), whole = s.put('whole.3mf', s.zip(signed, full));
  const own = '--load-settings "/x/machine.json;/x/process.json" --slice 0 --outputdir {outdir} {model}';
  for (const o of [{}, { send: true, jobPrinter: 'Bambu Lab P1S 0.4 nozzle' }, { args: own }]) {
    const r = await s.slice(Object.assign({ modelPath: short, slicerPath: s.studio }, o));
    assert.equal(keys(r), 'slicer.bambu_lists', JSON.stringify(o));
    assert.match(r.error, /missing filament settings that Bambu Studio needs/);
  }
  assert.equal(s.plan({ modelPath: short, slicerPath: s.studio }), 'lists', 'said before anything is asked');
  // Saved by another program: that is said first, since it has to be converted anyway. No start code: this one first.
  assert.equal(keys(await s.slice({ modelPath: s.put('orca.3mf', s.zip('OrcaSlicer-2.3.0', lacks)), slicerPath: s.studio })), 'slicer.bambu_project');
  assert.equal(keys(await s.slice({ modelPath: s.put('nostart.3mf', s.zip(signed, Object.assign({}, lacks, { machine_start_gcode: '' }))), slicerPath: s.studio })), 'slicer.bambu_lists');
  assert.equal(s.ran.length, 0, 'the slicer never ran');
  assert.equal(keys(await s.slice({ modelPath: whole, slicerPath: s.studio })), 'sliced');
  assert.equal(keys(await s.slice({ modelPath: short, slicerPath: s.orca })), 'sliced');
  assert.equal(s.ran.length, 2);
});

test('a project whose settings cannot be read never ends in a weight from Bambu Studio, whatever the arguments', async (t) => {
  const s = shop(t);
  const raw = (config) => writeZip([{ name: '3D/3dmodel.model', data: MODEL('BambuStudio-02.09.02.65') }, { name: 'Metadata/project_settings.config', data: config }]);
  const whole = JSON.stringify(Object.assign({}, OWN, require('./fixtures/studio-lists-vectors.json').cases[0].projectConfig));
  const own = '--load-settings "/x/machine.json;/x/process.json" --slice 0 --outputdir {outdir} {model}';
  const { MAX_PROJECT_CONFIG } = require('../lib/main/orca-project.js');
  assert.ok(MAX_PROJECT_CONFIG > 0);
  const files = {
    'cut off': s.put('cut.3mf', raw(whole.slice(0, -20))),
    'not an object': s.put('list.3mf', raw('[1]')),
    'larger than Khayt reads, fine for Bambu Studio': s.put('large.3mf', raw(whole + ' '.repeat(MAX_PROJECT_CONFIG))),
    'no 3MF at all': s.put('none.3mf', 'not a 3MF'),
  };
  for (const [what, modelPath] of Object.entries(files)) for (const args of ['', own]) {
    const r = await s.slice({ modelPath, slicerPath: s.studio, args });
    assert.equal(keys(r), 'slicer.bambu_model', `${what}, ${args || 'no arguments'}`);
    assert.equal(r.filamentGrams, undefined, what);
  }
  assert.equal(s.ran.length, 0, 'the slicer never ran');
  // A model with no settings in it, and arguments that load the shop's own: as before.
  assert.equal(keys(await s.slice({ modelPath: s.put('m.stl', STL), slicerPath: s.studio, args: own })), 'sliced');
});

test('a quote whose slice gives no weight changes nothing and never says it was applied', async () => {
  const src = read('renderer/wire-events.js');
  const from = src.indexOf("$('#btnSliceQuote')?.addEventListener('click', "), end = src.indexOf('\n  });\n', from);
  const at = src.indexOf('function fillWeightTime('), fill = src.slice(at, src.indexOf('\n  }\n', at) + 4);
  const quote = async (answer) => {
    const el = () => ({ value: 'old', textContent: 'old', style: {}, dispatchEvent() {} });
    const page = { '#btnSliceQuote': Object.assign(el(), { addEventListener(_, f) { this.go = f; } }), '#printWeight': el(), '#printTime': el(), '#stlEstimateNote': el() };
    const said = [];
    const kept = new Function('$', 'settings', 'toast', 't', 'window', 'Event', 'sliceFailureText', 'console', 'escapeHtml', 'setModelNote', `let lastEstimate = 'shape'; ${fill}\n${src.slice(from, end)}\n}); return () => lastEstimate;`)(
      (q) => page[q], { slicer: { path: '/x' } }, (m) => said.push(m), (k) => k, { hubAPI: { pickFile: async () => '/m.stl', slice: async () => answer } },
      class { }, (_, m) => m, { error() {} }, (x) => x, (write) => { page['#stlEstimateNote'].textContent = write(); });
    await page['#btnSliceQuote'].go();
    return { estimate: kept(), said, weight: page['#printWeight'].value, time: page['#printTime'].value, note: page['#stlEstimateNote'].textContent, busy: page['#btnSliceQuote'].disabled };
  };
  for (const filamentGrams of [null, undefined, 0]) {
    assert.deepEqual(await quote({ ok: true, filamentGrams, printTimeMins: 16 }), { estimate: 'shape', said: ['slicer.no_weight'], weight: 'old', time: 'old', note: 'old', busy: false });
  }
  const good = await quote({ ok: true, filamentGrams: 12.34, printTimeMins: 90, slicer: 'OrcaSlicer' });
  assert.deepEqual([good.said, good.weight, good.time], [['slicer.applied'], 12.3, 1.5]);
  // The estimate made from the shape is forgotten: the next printer or infill chosen would put it back over these.
  assert.deepEqual([good.estimate, good.note], [null, 'slicer.note']);
});

test('no printer named: a Bambu Lab the slicer last used is refused before anything is asked', async (t) => {
  const s = shop(t);
  const stl = s.put('m.stl', STL);
  s.pick('OrcaSlicer', 'Bambu Lab P1S 0.4 nozzle');
  // Nobody says the material, and settings no preset is for: each would be a question.
  for (const o of [{ send: true }, { send: true, material: 'PETG' }, { send: true, material: 'PETG', byHand: { 0: { name: 'PLA @Bambu Lab P1S', sure: true } } }, { material: 'PETG' }]) {
    const r = await s.slice(Object.assign({ modelPath: stl, slicerPath: s.orca }, o));
    assert.equal(keys(r), 'slicer.bambu_model', JSON.stringify(o));
    assert.equal(r.ask, undefined);
  }
  // The shop's own preset, by a name of its own: the plan refuses it too, not only the slice.
  s.own('Workshop printer', 'Bambu Lab P1S 0.4 nozzle'); s.pick('OrcaSlicer', 'Workshop printer');
  assert.equal(s.plan({ modelPath: stl, slicerPath: s.orca, material: 'PLA' }), 'model');
  assert.equal(keys(await s.slice({ send: true, modelPath: stl, slicerPath: s.orca, material: 'PLA' })), 'slicer.bambu_model');
  // Another printer is asked about as before.
  s.pick('OrcaSlicer', 'Snapmaker U1 0.4 nozzle');
  assert.equal((await s.slice({ send: true, modelPath: stl, slicerPath: s.orca })).ask, 'material');
  assert.equal((await s.slice({ send: true, modelPath: stl, slicerPath: s.orca, material: 'PETG' })).ask, 'filament');
  assert.equal(s.ran.length, 0);
});

test('a yes counts only for the materials it was shown for', async (t) => {
  const s = shop(t), stl = s.put('m.stl', STL);
  const go = (material, sure) => s.slice({ send: true, modelPath: stl, slicerPath: s.orca, jobPrinter: 'Snapmaker U1 0.4 nozzle', material, byHand: { 0: { name: 'PLA @Snapmaker U1', sure } } });
  assert.equal((await go('PETG', { job: 'PETG', chosen: 'PLA' })).ok, true);
  for (const [material, sure] of [['ABS', { job: 'PETG', chosen: 'PLA' }], ['PETG', { job: 'PETG', chosen: 'ABS' }], ['PETG', true], ['PETG', undefined]]) {
    assert.equal((await go(material, sure)).ask, 'filament', material + JSON.stringify(sure));
  }
});
