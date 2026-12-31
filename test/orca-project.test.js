'use strict';
/**
 * A model with no settings, made into a project 3MF for an Orca fork, on
 * Windows/Linux (lib/main/orca-project.js; the Mac's fix, #2731): Snapmaker
 * Orca 2.4.1 segfaults on preset flags, so the presets go INSIDE the project
 * and the slicer gets no flags.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const O = require('../lib/main/orca-project.js');
const P = require('../lib/slicer-project.js');
const ZipRead = require('../lib/zip-read.js');
const ZipWrite = require('../lib/zip-write.js');

const FIX = path.join(__dirname, 'fixtures', 'orca-project');
const TRIS = JSON.parse(fs.readFileSync(path.join(FIX, 'cube-tris.json'), 'utf8'));
const GOLDEN = fs.readFileSync(path.join(FIX, 'cube-3dmodel.model'), 'utf8');
const MACHINE = { name: 'U1', printable_area: ['0x0', '270x0', '270x270', '0x270'] };
const SETTINGS = P.configMember(JSON.stringify({ printer_settings_id: 'U1', from: 'project' }, null, 1)).text;

function binaryStl(tris) {
  const b = Buffer.alloc(84 + tris.length * 50);
  b.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    let off = 84 + i * 50 + 12;
    for (const v of t) for (const x of v) { b.writeFloatLE(x, off); off += 4; }
  });
  return b;
}
function asciiStl(tris) {
  return 'solid cube\n' + tris.map((t) => ' facet normal 0 0 0\n  outer loop\n'
    + t.map((v) => `   vertex ${v[0]} ${v[1]} ${v[2]}\n`).join('') + '  endloop\n endfacet\n').join('') + 'endsolid cube\n';
}
const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'orca-proj-'));
const members = (file) => {
  const buf = fs.readFileSync(file);
  const out = {};
  for (const e of ZipRead.listEntries(buf)) out[e.name] = ZipRead.readEntry(buf, e);
  return out;
};

test('golden: an STL becomes a project whose model is exactly the shared rule\'s, standing on the bed, with the settings inside', () => {
  // The fixture is the shared modelXml (which the Mac's Parity tests pin), checked in.
  assert.equal(P.modelXml(TRIS, P.bedCentre(MACHINE)), GOLDEN, 'the shared rule still gives the checked-in model');
  const dir = tmpdir();
  try {
    for (const [kind, data] of [['binary', binaryStl(TRIS)], ['ascii', asciiStl(TRIS)]]) {
      const stl = path.join(dir, `cube-${kind}.stl`);
      fs.writeFileSync(stl, data);
      const out = path.join(dir, `cube-${kind}.3mf`);
      const r = O.buildStlProject({ stlPath: stl, outPath: out, settingsJson: SETTINGS, machine: MACHINE });
      assert.equal(r.ok, true, kind + ': ' + r.error);
      assert.deepEqual(r.counts, { vertices: 8, triangles: 12 });
      const m = members(out);
      assert.deepEqual(Object.keys(m), ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model', 'Metadata/project_settings.config'], kind);
      assert.equal(m['3D/3dmodel.model'].toString('utf8'), GOLDEN, kind + ': streamed in pieces, byte for byte the golden model');
      assert.equal(m['Metadata/project_settings.config'].toString('utf8'), SETTINGS);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the streamed zip is a real zip: CRCs check, and the system unzip agrees when there is one', () => {
  const dir = tmpdir();
  try {
    const stl = path.join(dir, 'c.stl');
    fs.writeFileSync(stl, binaryStl(TRIS));
    const out = path.join(dir, 'c.3mf');
    assert.equal(O.buildStlProject({ stlPath: stl, outPath: out, settingsJson: SETTINGS, machine: MACHINE }).ok, true);
    const buf = fs.readFileSync(out);
    for (const e of ZipRead.listEntries(buf)) {
      const data = ZipRead.readEntry(buf, e);
      assert.equal(O.crcUpdate(0, data), e.crc >>> 0, e.name);
      assert.equal(ZipWrite.crc32(data) >>> 0, e.crc >>> 0, e.name + ': the same CRC as zip-write\'s');
    }
    const u = spawnSync('unzip', ['-t', out], { encoding: 'utf8' });
    if (u.status !== null && !u.error) assert.equal(u.status, 0, u.stdout + u.stderr);
    // Pieces: a CRC fed in pieces is the CRC of the whole.
    const whole = Buffer.from('a million triangles, never one string');
    assert.equal(O.crcUpdate(O.crcUpdate(0, whole.subarray(0, 7)), whole.subarray(7)), O.crcUpdate(0, whole));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('over the cap: refused with the Mac\'s sentence, nothing written', () => {
  const dir = tmpdir();
  try {
    const stl = path.join(dir, 'big.stl');
    fs.writeFileSync(stl, binaryStl(TRIS));
    const out = path.join(dir, 'big.3mf');
    const r = O.buildStlProject({ stlPath: stl, outPath: out, settingsJson: SETTINGS, machine: MACHINE, maxBytes: 100 });
    assert.deepEqual(r, { ok: false, error: O.TOO_LARGE });
    assert.equal(fs.existsSync(out), false);
    assert.equal(O.MAX_STL_BYTES, 150 * 1024 * 1024, 'the Mac\'s cap');
    // Not an STL at all, or no triangles: refused, not a crash.
    fs.writeFileSync(stl, 'hello');
    assert.equal(O.buildStlProject({ stlPath: stl, outPath: out, settingsJson: SETTINGS, machine: MACHINE }).ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a 3MF with no project settings: the config is ADDED, every other member byte for byte', () => {
  const dir = tmpdir();
  try {
    const src = path.join(dir, 'model.3mf');
    const big = Buffer.alloc(200000, 'v');
    fs.writeFileSync(src, ZipWrite.writeZip([
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: '3D/3dmodel.model', data: big },                          // deflated
      { name: 'Metadata/model_settings.config', data: '<config/>', store: true },
      { name: 'Metadata/plate_1.png', data: Buffer.from([1, 2, 3]), store: true },
    ]));
    const out = path.join(dir, 'project.3mf');
    const r = O.addProjectConfig({ modelPath: src, outPath: out, settingsJson: SETTINGS });
    assert.equal(r.ok, true, r.error);
    const before = fs.readFileSync(src), after = fs.readFileSync(out);
    const eb = ZipRead.listEntries(before), ea = ZipRead.listEntries(after);
    assert.deepEqual(ea.map((e) => e.name), [...eb.map((e) => e.name), 'Metadata/project_settings.config']);
    for (const e of eb) {
      const a = ea.find((x) => x.name === e.name);
      assert.deepEqual([a.method, a.crc, a.size], [e.method, e.crc, e.size], e.name);
      assert.ok(ZipRead.readEntryRaw(after, a).comp.equals(ZipRead.readEntryRaw(before, e).comp), e.name + ': still compressed, the same bytes');
    }
    assert.equal(ZipRead.readEntry(after, ea[ea.length - 1]).toString('utf8'), SETTINGS);
    assert.equal(P.plan(out, ea.map((e) => e.name)), 'as-is', 'now a project');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main.js: a model that needs presets is sliced as a project, with NO preset flags', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const run = src.slice(src.indexOf('async function runSlice('), src.indexOf('const rmDir = '));
  assert.match(run, /target = sliceTarget\(bare, modelPath, outDir\)/);
  assert.match(run, /sliceArgv\(args, \{ model: target\.path, output: outPath, outdir: outDir, slicer: slicerPath \}\)/);
  assert.doesNotMatch(run, /presets: bare\.presets/, 'no presets handed to sliceArgv');
  const bare = src.slice(src.indexOf('function bareModelPresetsUnsafe('), src.indexOf('function sliceTarget('));
  assert.doesNotMatch(bare, /presetFileJson|khayt-\$\{kind\}\.json/, 'no preset files written for flags');
  const tgt = src.slice(src.indexOf('function sliceTarget('), src.indexOf('async function runSlice('));
  for (const k of ["'as-is'", "'unsupported'", 'buildStlProject', 'addProjectConfig', 'projectSettingsJson']) assert.ok(tgt.includes(k), k);
});

/* A FOREIGN PROJECT (#2771, the Mac's SlicerRun; Turki's U1 test, Nov 29).
 * BambuStudio 2.8 saved a Snapmaker U1 project with the process "0.20mm
 * Standard @BBL H2D", which fits only the Bambu Lab H2D; Snapmaker Orca's
 * command line refuses it. The desktop reads the project's own settings,
 * sees it is foreign, and swaps in the slicer's own presets for its printer.
 * Sample names only: no real device. */
const U1_NAME = 'Snapmaker U1 (0.4 nozzle)';
const H2D_CONFIG = {
  printer_settings_id: U1_NAME,
  print_settings_id: '0.20mm Standard @BBL H2D',
  print_compatible_printers: ['Bambu Lab H2D 0.4 nozzle'],
  layer_height: '0.2',
  from: 'project',
};
const foreignProject = (dir, configName = 'Metadata/project_settings.config', config = H2D_CONFIG) => {
  const src = path.join(dir, 'u1-from-bambustudio.3mf');
  fs.writeFileSync(src, ZipWrite.writeZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: '3D/3dmodel.model', data: GOLDEN },
    { name: configName, data: typeof config === 'string' ? config : JSON.stringify(config) },
    { name: 'Metadata/model_settings.config', data: '<config/>', store: true },
  ]));
  return src;
};

test('the H2D-on-U1 project is read, found foreign, planned replace-config, and rebuilt with exactly one settings file: Khayt\'s', () => {
  const SP = require('../lib/slicer-presets.js');
  const dir = tmpdir();
  try {
    const src = foreignProject(dir);
    const buf = fs.readFileSync(src);
    const listed = ZipRead.listEntries(buf);
    const config = O.readProjectConfig(buf, listed);
    assert.deepEqual(config, H2D_CONFIG, 'the project\'s own settings, parsed');
    const names = listed.map((e) => e.name);
    assert.equal(SP.foreignProject(config), true, 'its process does not fit its printer');
    assert.equal(SP.needsPresets(src, names, config), true, 'so it needs the slicer\'s presets');
    assert.equal(P.plan(src, names, SP.foreignProject(config)), 'replace-config');
    const u1Settings = P.configMember(JSON.stringify({ printer_settings_id: U1_NAME, print_settings_id: '0.20mm Standard @Snapmaker U1 (0.4 nozzle)', from: 'project' })).text;
    const out = path.join(dir, 'project.3mf');
    const r = O.addProjectConfig({ modelPath: src, outPath: out, settingsJson: u1Settings });
    assert.equal(r.ok, true, r.error);
    const after = ZipRead.listEntries(fs.readFileSync(out));
    const configs = after.filter((e) => e.name.toLowerCase() === 'metadata/project_settings.config');
    assert.equal(configs.length, 1, 'exactly one settings file');
    assert.equal(ZipRead.readEntry(fs.readFileSync(out), configs[0]).toString('utf8'), u1Settings, 'and it is the U1\'s, not the H2D project\'s');
    assert.deepEqual(after.map((e) => e.name).filter((n) => !/project_settings/i.test(n)), names.filter((n) => !/project_settings/i.test(n)), 'every other member kept');
    // A project whose process fits its printer is left as it is.
    const fits = Object.assign({}, H2D_CONFIG, { print_compatible_printers: [U1_NAME] });
    assert.equal(SP.needsPresets(src, names, fits), false);
    assert.equal(P.plan(src, names, SP.foreignProject(fits)), 'as-is');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the project\'s settings file is replaced whatever case it is spelled in: never two (a silent wrong slice)', () => {
  const dir = tmpdir();
  try {
    for (const spelled of ['METADATA/Project_Settings.config', 'metadata/project_settings.CONFIG', 'Metadata/project_settings.config']) {
      const src = foreignProject(dir, spelled);
      const out = path.join(dir, 'project.3mf');
      const r = O.addProjectConfig({ modelPath: src, outPath: out, settingsJson: SETTINGS });
      assert.equal(r.ok, true, r.error);
      const buf = fs.readFileSync(out);
      const configs = ZipRead.listEntries(buf).filter((e) => e.name.toLowerCase() === 'metadata/project_settings.config');
      assert.equal(configs.length, 1, `${spelled}: exactly one settings file`);
      assert.equal(configs[0].name, 'Metadata/project_settings.config', `${spelled}: the slicer's own spelling`);
      assert.equal(ZipRead.readEntry(buf, configs[0]).toString('utf8'), SETTINGS, `${spelled}: Khayt's settings`);
      // And it is found to be read, whatever its case (the Mac's SlicerRun.projectConfig).
      assert.deepEqual(O.readProjectConfig(fs.readFileSync(src), ZipRead.listEntries(fs.readFileSync(src))), H2D_CONFIG, `${spelled}: read`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a project\'s settings that are missing, not JSON, or implausibly large are not read', () => {
  const dir = tmpdir();
  try {
    const none = path.join(dir, 'none.3mf');
    fs.writeFileSync(none, ZipWrite.writeZip([{ name: '3D/3dmodel.model', data: GOLDEN }]));
    assert.equal(O.readProjectConfig(fs.readFileSync(none), ZipRead.listEntries(fs.readFileSync(none))), null);
    const junk = foreignProject(dir, 'Metadata/project_settings.config', 'not json {');
    assert.equal(O.readProjectConfig(fs.readFileSync(junk), ZipRead.listEntries(fs.readFileSync(junk))), null);
    const arr = foreignProject(dir, 'Metadata/project_settings.config', '[1,2]');
    assert.equal(O.readProjectConfig(fs.readFileSync(arr), ZipRead.listEntries(fs.readFileSync(arr))), null, 'an array is not settings');
    // Declared over the cap: refused before it is inflated.
    const fake = [{ name: 'Metadata/project_settings.config', size: O.MAX_PROJECT_CONFIG + 1, method: 8 }];
    assert.equal(O.readProjectConfig(Buffer.alloc(0), fake), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main.js wires it as the Mac\'s SlicerRun: the project\'s settings to needsPresets, foreign to plan, replace-config to addProjectConfig', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const bare = src.slice(src.indexOf('function bareModelPresetsUnsafe('), src.indexOf('function sliceTarget('));
  assert.match(bare, /projectConfig = require\('\.\/lib\/main\/orca-project\.js'\)\.readProjectConfig\(buf, listed\);/);
  assert.match(bare, /const foreign = slicerPresets\.foreignProject\(projectConfig\);/);
  assert.match(bare, /slicerPresets\.needsPresets\(modelPath, entries, projectConfig\)/);
  assert.match(bare, /entries, foreign,/, 'foreign is handed on to the plan');
  const target = src.slice(src.indexOf('function sliceTarget('), src.indexOf('const SLICE_TIMEOUT_MS'));
  assert.match(target, /SlicerProject\.plan\(modelPath, bare\.entries, bare\.foreign === true\)/);
  assert.match(target, /kind === 'add-config' \|\| kind === 'replace-config'\) return OrcaProject\.addProjectConfig/);
});

test('a project for a Bambu printer is signed as Bambu Studio\'s own, or it takes the shapes and drops the settings', () => {
  const dir = tmpdir(), by = '<metadata name="Application">BambuStudio-02.01.01.52</metadata>';
  const forBambu = JSON.stringify({ printer_model: 'Bambu Lab P1S', printer_settings_id: 'Bambu Lab P1S 0.4 nozzle' });
  const modelOf = (f) => members(f)['3D/3dmodel.model'].toString('utf8');
  try {
    const stl = path.join(dir, 'c.stl'), out = path.join(dir, 'out.3mf'), src = path.join(dir, 'in.3mf');
    fs.writeFileSync(stl, binaryStl(TRIS));
    assert.equal(O.buildStlProject({ stlPath: stl, outPath: out, settingsJson: forBambu, machine: MACHINE }).ok, true);
    assert.equal(modelOf(out), GOLDEN.replace(/<model\b[^>]*>/, (t) => t + by));
    // é: the bytes around the signature stay; the long comment: the head read first ends inside a letter.
    const title = '<metadata name="Title">Pi\u00e8ce ' + '\u00e9'.repeat(40000) + '</metadata>';
    for (const [app, want] of [[null, by], ['PrusaSlicer-2.9.0', by], ['SnapmakerOrca-2.4.1', by], ['BambuStudio-02.09.02.65', '<metadata name="Application">BambuStudio-02.09.02.65</metadata>']]) {
      const xml = (a) => GOLDEN.replace(/<model\b[^>]*>/, (t) => t + a + title);
      fs.writeFileSync(src, ZipWrite.writeZip([{ name: '3D/3dmodel.model', data: xml(app ? `<metadata name="Application">${app}</metadata>` : '') }]));
      assert.equal(O.addProjectConfig({ modelPath: src, outPath: out, settingsJson: forBambu }).ok, true);
      assert.equal(modelOf(out), xml(want), String(app));
      assert.equal(O.addProjectConfig({ modelPath: src, outPath: out, settingsJson: SETTINGS }).ok, true);
      assert.equal(modelOf(out), xml(app ? `<metadata name="Application">${app}</metadata>` : ''), 'another maker\'s printer: untouched');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
