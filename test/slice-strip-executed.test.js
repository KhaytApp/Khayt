'use strict';
/**
 * Security review (Dec 2), MED-1: a 3MF's own settings can carry `post_process`, commands the
 * slicer RUNS when it exports G-code. Khayt runs the slicer's command line, which asks no one, so
 * before ANY command-line slice the settings a file brings have every executed key blanked
 * (lib/slicer-project.js withoutExecuted; lib/main/orca-project.js withoutExecutedKeys; main.js
 * sliceTarget). Nothing here runs a slicer or a command.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../lib/slicer-project');
const O = require('../lib/main/orca-project');
const ZipRead = require('../lib/zip-read');
const { makeZip } = require('./helpers/make-zip');

const RUN = 'example-post-processing-script --arg';
const MODEL = '<?xml version="1.0"?><model><resources/><build/></model>';

test('JSON project settings: post_process (a list or a string) is blanked, nothing else changes', () => {
  const r = P.withoutExecuted('Metadata/project_settings.config', JSON.stringify({ post_process: [RUN], layer_height: '0.2' }));
  assert.deepEqual(r.stripped, ['post_process']);
  const j = JSON.parse(r.text);
  assert.deepEqual(j.post_process, []);
  assert.equal(j.layer_height, '0.2');
  const s = P.withoutExecuted('METADATA/Project_Settings.config', JSON.stringify({ post_process: RUN }));
  assert.equal(JSON.parse(s.text).post_process, '', 'whatever the member\'s case');
});

test('nothing to run: the member is returned exactly as it was', () => {
  const raw = '{"post_process": [""], "layer_height": "0.2"}';
  const r = P.withoutExecuted('Metadata/project_settings.config', raw);
  assert.deepEqual(r.stripped, []);
  assert.equal(r.text, raw, 'byte for byte');
});

test('PrusaSlicer INI: "; post_process = …" is blanked on its line', () => {
  const raw = '; layer_height = 0.2\r\n; post_process = ' + RUN + '\r\n; fill_density = 15%\r\n';
  const r = P.withoutExecuted('Metadata/Slic3r_PE.config', raw);
  assert.deepEqual(r.stripped, ['post_process']);
  assert.equal(r.text, '; layer_height = 0.2\r\n; post_process = \r\n; fill_density = 15%\r\n');
});

test('settings Khayt cannot read are refused, not passed on', () => {
  assert.equal(P.withoutExecuted('Metadata/project_settings.config', '{ "post_process": [').refused, true);
  assert.equal(P.withoutExecuted('Metadata/project_settings.config', '[1,2]').refused, true);
});

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-strip-')); }

test('a 3MF carrying post_process: sliced from a copy without it, every other member byte for byte', () => {
  const dir = tmp();
  try {
    const src = path.join(dir, 'in.3mf');
    fs.writeFileSync(src, makeZip([
      { name: '3D/3dmodel.model', data: MODEL, method: 8 },
      { name: 'Metadata/project_settings.config', data: JSON.stringify({ post_process: [RUN], printer_model: 'Snapmaker U1' }), method: 8 },
      { name: 'Metadata/Slic3r_PE.config', data: '; post_process = ' + RUN + '\n', method: 0 },
    ]));
    const r = O.withoutExecutedKeys({ modelPath: src, outPath: path.join(dir, 'safe.3mf') });
    assert.equal(r.ok, true);
    assert.equal(r.path, path.join(dir, 'safe.3mf'), 'a copy is sliced, the shop\'s file untouched');
    assert.deepEqual(r.stripped.sort(), ['post_process', 'post_process']);
    const buf = fs.readFileSync(r.path);
    const byName = Object.fromEntries(ZipRead.listEntries(buf).map((e) => [e.name, ZipRead.readEntry(buf, e).toString('utf8')]));
    assert.ok(!byName['Metadata/project_settings.config'].includes('example-post-processing'));
    assert.equal(JSON.parse(byName['Metadata/project_settings.config']).printer_model, 'Snapmaker U1');
    assert.ok(!byName['Metadata/Slic3r_PE.config'].includes('example-post-processing'));
    assert.equal(byName['3D/3dmodel.model'], MODEL);
    assert.ok(fs.readFileSync(src).length > 0 && ZipRead.listEntries(fs.readFileSync(src)).length === 3, 'the original is not changed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a 3MF with nothing to run is sliced as it is; an STL is untouched; an unreadable config refuses', () => {
  const dir = tmp();
  try {
    const clean = path.join(dir, 'clean.3mf');
    fs.writeFileSync(clean, makeZip([{ name: '3D/3dmodel.model', data: MODEL }, { name: 'Metadata/project_settings.config', data: '{"layer_height":"0.2"}' }]));
    assert.deepEqual(O.withoutExecutedKeys({ modelPath: clean, outPath: path.join(dir, 'x.3mf') }), { ok: true, path: clean, stripped: [] });
    assert.equal(fs.existsSync(path.join(dir, 'x.3mf')), false, 'no copy made');
    assert.equal(O.withoutExecutedKeys({ modelPath: path.join(dir, 'part.stl'), outPath: 'unused' }).path, path.join(dir, 'part.stl'));
    const bad = path.join(dir, 'bad.3mf');
    fs.writeFileSync(bad, makeZip([{ name: '3D/3dmodel.model', data: MODEL }, { name: 'Metadata/project_settings.config', data: '{"post_process": [' }]));
    assert.equal(O.withoutExecutedKeys({ modelPath: bad, outPath: path.join(dir, 'y.3mf') }).ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main.js: sliceTarget takes them out FIRST, before the plan, for every 3MF (as-is and no-presets included)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const body = src.slice(src.indexOf('function sliceTarget('), src.indexOf('function jobPrinterOf('));
  const strip = body.indexOf('withoutExecutedKeys(');
  assert.ok(strip > 0, 'sliceTarget strips');
  assert.ok(strip < body.indexOf("if (!bare || !bare.flat) return"), 'before the no-presets return');
  assert.ok(strip < body.indexOf('SlicerProject.plan('), 'before the plan (so as-is is as-is minus what would run)');
  assert.equal((src.match(/sliceTarget\(/g) || []).length, 2, 'one definition, one caller (runSlice): every CLI slice');
});
