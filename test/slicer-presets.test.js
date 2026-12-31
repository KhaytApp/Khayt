'use strict';
/**
 * Presets for slicing a bare model with an Orca/Bambu fork (#1778). Each case is a shape met on
 * a real install while building this (Snapmaker Orca, OrcaSlicer, Bambu Studio on macOS).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/slicer-presets');
const S = require('../lib/slicers');

/** An in-memory profile tree: { 'a/b/c.json': {...} }. */
function memIo(files) {
  const tree = {};
  for (const [p, v] of Object.entries(files)) tree[p] = typeof v === 'string' ? v : JSON.stringify(v);
  return {
    readText: (p) => { if (!(p in tree)) throw new Error('ENOENT'); return tree[p]; },
    isFile: (p) => p in tree,
    listDir: (dir) => {
      const pre = dir + '/';
      const out = new Set();
      for (const p of Object.keys(tree)) if (p.startsWith(pre)) out.add(p.slice(pre.length).split('/')[0]);
      if (!out.size) throw new Error('ENOENT');
      return [...out];
    },
    join: (...xs) => xs.join('/'),
  };
}
const roots = (conf) => ({ conf, user: 'cfg/user', system: 'cfg/system', bundled: 'app/profiles' });
const CONF = (presets) => JSON.stringify({ app: {}, presets }) + '\n# MD5 checksum 0123456789ABCDEF\n';

test('the printer the slicer last used, with a process and filament it accepts (Bambu records all three)', () => {
  const io = memIo({
    'app/profiles/BBL/machine/fdm_machine_common.json': { gcode_flavor: 'marlin', nozzle_diameter: ['0.4'] },
    'app/profiles/BBL/machine/Bambu Lab H2D 0.4 nozzle.json': { inherits: 'fdm_machine_common', printer_model: 'Bambu Lab H2D', default_print_profile: '0.20mm Standard @BBL H2D' },
    'app/profiles/BBL/process/0.20mm Standard @BBL H2D.json': { layer_height: '0.2', compatible_printers: ['Bambu Lab H2D 0.4 nozzle'] },
    'app/profiles/BBL/filament/Bambu PLA Basic @BBL H2D.json': { filament_type: ['PLA'], compatible_printers: ['Bambu Lab H2D 0.4 nozzle'] },
  });
  const r = P.choosePresets(io, roots(CONF({ machine: 'Bambu Lab H2D 0.4 nozzle', process: '0.20mm Standard @BBL H2D',
    filaments: '["Bambu PLA Basic @BBL H2D", "Bambu PLA Basic @BBL H2D"]' })));
  assert.equal(r.ok, true);
  assert.equal(r.machine.name, 'Bambu Lab H2D 0.4 nozzle');
  assert.equal(r.machine.gcode_flavor, 'marlin', 'flattened along inherits');
  assert.ok(!('inherits' in r.machine));
  assert.equal(r.process.name, '0.20mm Standard @BBL H2D');
  assert.equal(r.filament.name, 'Bambu PLA Basic @BBL H2D');
});

test('a default_print_profile that is not a real file falls back to a compatible 0.20mm Standard (Snapmaker U1)', () => {
  const U1 = 'Snapmaker U1 (0.4 nozzle)';
  const io = memIo({
    [`app/profiles/Snapmaker/machine/${U1}.json`]: { default_print_profile: '0.20 Standard @Snapmaker U1 (0.4 nozzle)', default_filament_profile: ['Snapmaker PLA'] },
    'app/profiles/Snapmaker/process/0.08mm Standard @Snapmaker U1 (0.4 nozzle).json': { compatible_printers: [U1] },
    'app/profiles/Snapmaker/process/0.20mm Standard @Snapmaker U1 (0.4 nozzle).json': { compatible_printers: [U1] },
    'app/profiles/Snapmaker/process/0.20mm Standard @Snapmaker U1 (0.2 nozzle).json': { compatible_printers: ['Snapmaker U1 (0.2 nozzle)'] },
    // The declared default filament exists but does not list the U1; the U1's own are "@U1", not "@Snapmaker U1".
    'app/profiles/Snapmaker/filament/Snapmaker PLA.json': { compatible_printers: ['Snapmaker A250 (0.4 nozzle)'] },
    'app/profiles/Snapmaker/filament/Generic PLA @U1 base.json': { instantiation: 'false' },
    'app/profiles/Snapmaker/filament/Generic PLA @U1.json': { compatible_printers: [U1] },
  });
  const r = P.choosePresets(io, roots(CONF({ machine: U1, filaments: null })));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.process.name, '0.20mm Standard @Snapmaker U1 (0.4 nozzle)', 'not 0.08mm, not the 0.2 nozzle one');
  assert.equal(r.filament.name, 'Generic PLA @U1');
});

test('a printer the shop made itself is found in user/<id>/machine and wins over the bundled tree', () => {
  const io = memIo({
    'app/profiles/Custom/machine/MyKlipper 0.4 nozzle.json': { nozzle_diameter: ['0.4'] },
    'cfg/user/default/machine/MyKlipper 0.2 nozzle.json': { inherits: 'MyKlipper 0.4 nozzle', nozzle_diameter: ['0.2'], default_print_profile: '0.08mm Extra Fine @MyKlipper' },
    'cfg/user/default/process/0.08mm Extra Fine @MyKlipper.json': { compatible_printers: ['MyKlipper 0.2 nozzle'] },
    'app/profiles/OrcaFilamentLibrary/filament/Generic PLA @System.json': { compatible_printers: [] },
  });
  const r = P.choosePresets(io, roots(CONF({ machine: 'MyKlipper 0.2 nozzle', filaments: null })));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.machine.nozzle_diameter, ['0.2']);
  assert.equal(r.process.name, '0.08mm Extra Fine @MyKlipper');
  assert.equal(r.filament.name, 'Generic PLA @System', 'an empty compatible_printers means any printer');
});

test('no printer chosen, or one missing from the profiles, is said rather than guessed', () => {
  const io = memIo({ 'app/profiles/X/machine/Other.json': {} });
  assert.equal(P.choosePresets(io, roots(CONF({ filaments: null }))).code, 'no-printer-chosen');
  assert.equal(P.choosePresets(io, roots('')).code, 'no-printer-chosen');
  assert.equal(P.choosePresets(io, roots(CONF({ machine: 'Gone 0.4 nozzle' }))).code, 'no-printer-profile');
});

test('a preset name cannot walk out of the profile tree', () => {
  const io = memIo({ 'app/profiles/X/machine/ok.json': {} });
  assert.equal(P.resolve(io, roots(''), 'machine', '../../../etc/passwd'), null);
  assert.equal(P.choosePresets(io, roots(CONF({ machine: '../ok' }))).code, 'no-printer-profile');
});

test('the CLI files say "system": Bambu Studio refuses a flattened User process (run 3002)', () => {
  const j = JSON.parse(P.presetFileJson('process', { name: 'p', inherits: 'x', layer_height: '0.2' }));
  assert.equal(j.from, 'system');
  assert.equal(j.type, 'process');
  assert.ok(!('inherits' in j));
});

// ── One project config instead of preset flags (Snapmaker Orca segfaults on the flags) ──

test('projectSettingsJson merges printer, then print, then filament, and names what it used', () => {
  const j = JSON.parse(P.projectSettingsJson(
    { name: 'Snapmaker U1 (0.4 nozzle)', type: 'machine', from: 'system', inherits: 'base', printable_area: ['0x0', '270x0', '270x270', '0x270'], nozzle_diameter: ['0.4'], shared: 'machine' },
    { name: '0.20mm High Quality @Snapmaker U1 (0.4 nozzle)', type: 'process', from: 'system', layer_height: '0.2', shared: 'process' },
    { name: 'Generic PLA', type: 'filament', from: 'system', filament_type: ['PLA'], shared: 'filament' }));
  assert.deepEqual(j.printable_area, ['0x0', '270x0', '270x270', '0x270']);
  assert.equal(j.layer_height, '0.2');
  assert.deepEqual(j.filament_type, ['PLA']);
  assert.equal(j.shared, 'filament', 'a later preset wins a key, as the slicer reads them');
  assert.equal(j.printer_settings_id, 'Snapmaker U1 (0.4 nozzle)');
  assert.equal(j.print_settings_id, '0.20mm High Quality @Snapmaker U1 (0.4 nozzle)');
  assert.deepEqual(j.filament_settings_id, ['Generic PLA']);
  assert.equal(j.from, 'project');
  for (const k of ['type', 'inherits', 'name']) assert.ok(!(k in j), k + ' belongs to a preset file, not a project');
});

test('projectSettingsJson refuses a missing preset rather than writing half a project', () => {
  assert.throws(() => P.projectSettingsJson({ name: 'm' }, null, { name: 'f' }), /process preset is required/);
  assert.throws(() => P.projectSettingsJson([], {}, {}), /machine preset is required/);
});

test('where each platform keeps a fork\'s presets', () => {
  const mac = P.presetRoots('/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca', { platform: 'darwin', home: '/Users/s' })[0];
  assert.equal(mac.dir, '/Users/s/Library/Application Support/Snapmaker_Orca');
  assert.equal(mac.confFile, '/Users/s/Library/Application Support/Snapmaker_Orca/Snapmaker_Orca.conf');
  assert.equal(mac.bundled, '/Applications/Snapmaker Orca.app/Contents/Resources/profiles');
  const win = P.presetRoots('C:\\Program Files\\Bambu Studio\\bambu-studio.exe', { platform: 'win32', home: 'C:\\Users\\s', env: { APPDATA: 'C:\\Users\\s\\AppData\\Roaming' } });
  assert.equal(win[0].dir, 'C:\\Users\\s\\AppData\\Roaming\\BambuStudio');
  assert.equal(win[0].bundled, 'C:\\Program Files\\Bambu Studio\\resources\\profiles');
  const lin = P.presetRoots('/opt/OrcaSlicer/orca-slicer', { platform: 'linux', home: '/home/s', env: {} });
  assert.equal(lin[0].dir, '/home/s/.config/OrcaSlicer');
});

test('only a project carrying its own settings slices without presets', () => {
  assert.equal(P.needsPresets('part.stl', null), true);
  assert.equal(P.needsPresets('mesh.3mf', ['3D/3dmodel.model', '[Content_Types].xml']), true);
  assert.equal(P.needsPresets('project.3mf', ['3D/3dmodel.model', 'Metadata/project_settings.config']), false);
});

test('presets go on the argv only for a fork running the arguments Khayt chose', () => {
  const presets = { settings: ['/t/khayt-machine.json', '/t/khayt-process.json'], filaments: ['/t/khayt-filament.json'] };
  const base = { model: '/m/part.stl', output: '/t/out.gcode', outdir: '/t', presets };
  assert.deepEqual(S.sliceArgv('', { ...base, slicer: '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer' }),
    ['--load-settings', '/t/khayt-machine.json;/t/khayt-process.json', '--load-filaments', '/t/khayt-filament.json',
     '--allow-newer-file', '--slice', '0', '--outputdir', '/t', '/m/part.stl']);
  assert.deepEqual(S.sliceArgv('--slice 1 --outputdir {outdir} {model}', { ...base, slicer: '/x/OrcaSlicer' }),
    ['--slice', '1', '--outputdir', '/t', '/m/part.stl'], 'the shop\'s own arguments are left alone');
  assert.deepEqual(S.sliceArgv('', { ...base, slicer: '/x/PrusaSlicer' }), ['--export-gcode', '-o', '/t/out.gcode', '/m/part.stl']);
  assert.deepEqual(S.sliceArgv('', { ...base, slicer: '/x/OrcaSlicer', presets: { settings: ['a;b'] } }),
    ['--allow-newer-file', '--slice', '0', '--outputdir', '/t', '/m/part.stl'], 'a path that would split the list is refused');
});

test('a slicer that crashed is said to have crashed', () => {
  assert.match(S.sliceFailureReason({ code: null, signal: 'SIGSEGV', stdout: '' }), /crashed \(SIGSEGV\)/);
  assert.match(S.sliceFailureReason({ code: 139, stdout: '' }), /crashed/);
  // One sentence that reads right on the desktop's quote screen AND the Mac's Send sheet (Nov 28).
  assert.equal(S.sliceFailureReason({ code: 0, signal: 'signal 11', stdout: '' }),
    'The slicer crashed (signal 11). Try another slicer, or slice the file in the slicer itself.');
});

/* A U1 WAS GIVEN A DELTA'S PROCESS (Nov 28). Snapmaker Orca's U1 processes
 * all inherit fdm_process_common, whose file starts with a UTF-8 BOM; JSON.parse
 * refused it, every U1 process looked missing, and the fallback took the first
 * process with an empty compatible_printers: "0.20mm Standard @Rolohaun Delta
 * Flyer Refit". The shapes below are the real install's. */
const U1 = 'Snapmaker U1 (0.4 nozzle)';
const u1Tree = (extra) => memIo(Object.assign({
  'app/profiles/Snapmaker/machine/Snapmaker U1 (0.4 nozzle).json': { name: U1, default_print_profile: '0.20 Standard @Snapmaker U1 (0.4 nozzle)', default_filament_profile: ['Snapmaker PLA'] },
  'app/profiles/Snapmaker/process/fdm_process_common.json': '﻿' + JSON.stringify({ name: 'fdm_process_common', wall_loops: '2', instantiation: 'false' }),
  'app/profiles/Snapmaker/process/0.20mm Standard @Snapmaker U1 (0.4 nozzle).json': { inherits: 'fdm_process_common', instantiation: 'true', layer_height: '0.2', compatible_printers: [U1] },
  // Sorts ahead of the U1's (both 0.20mm Standard, "R" < "S") and lists no printer.
  'app/profiles/Rolohaun/process/0.20mm Standard @Rolohaun Delta Flyer Refit.json': { layer_height: '0.2', compatible_printers: [] },
  'app/profiles/Snapmaker/filament/Snapmaker PLA.json': { compatible_printers: ['Snapmaker A250 (0.4 nozzle)'] },
  'app/profiles/Snapmaker/filament/Generic PLA.json': { compatible_printers: [U1] },
  'app/profiles/OrcaFilamentLibrary/filament/Generic PLA @System.json': { compatible_printers: [] },
}, extra || {}));

test('a U1 gets a U1 process, never a Delta\'s: a BOM is read, and a preset naming the printer beats one naming none', () => {
  const r = P.choosePresets(u1Tree(), roots(CONF({ machine: U1, filaments: null })));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.process.name, '0.20mm Standard @Snapmaker U1 (0.4 nozzle)');
  assert.equal(r.process.wall_loops, '2', 'its BOM-prefixed parent is flattened in');
  assert.equal(r.filament.name, 'Generic PLA', 'a filament naming the U1 beats "any printer"');
});

test('a shop\'s own copy of the U1 matches the vendor\'s presets through what it inherits', () => {
  const io = u1Tree({ 'cfg/user/default/machine/Baby U1 (0.4 nozzle).json': { name: 'Baby U1 (0.4 nozzle)', inherits: U1, from: 'User' } });
  const r = P.choosePresets(io, roots(CONF({ machine: 'Baby U1 (0.4 nozzle)', filaments: null })));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.process.name, '0.20mm Standard @Snapmaker U1 (0.4 nozzle)');
  assert.equal(r.filament.name, 'Generic PLA');
});

test('"any printer" is still taken when nothing names the printer, and last used still wins when it names it', () => {
  const io = memIo({
    'app/profiles/X/machine/Lone 0.4.json': { name: 'Lone 0.4' },
    'app/profiles/X/process/0.20mm Standard @Other.json': { compatible_printers: ['Other 0.4'] },
    'app/profiles/X/process/0.20mm Standard @Any.json': { compatible_printers: [] },
    'app/profiles/OrcaFilamentLibrary/filament/Generic PLA @System.json': { compatible_printers: [] },
  });
  const r = P.choosePresets(io, roots(CONF({ machine: 'Lone 0.4', filaments: null })));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.process.name, '0.20mm Standard @Any', 'nothing names it: the any-printer process, never another printer\'s');
  const io2 = u1Tree({ 'app/profiles/Snapmaker/process/0.12mm Fine @Snapmaker U1 (0.4 nozzle).json': { inherits: 'fdm_process_common', instantiation: 'true', compatible_printers: [U1] } });
  const r2 = P.choosePresets(io2, roots(CONF({ machine: U1, process: '0.12mm Fine @Snapmaker U1 (0.4 nozzle)', filaments: null })));
  assert.equal(r2.process.name, '0.12mm Fine @Snapmaker U1 (0.4 nozzle)', 'the process the shop last used for this printer');
});

// GOLDEN, on a real install: this Mac's Snapmaker Orca profile set. Skipped
// where it is not installed (CI); the vendor's files are not copied in here.
{
  const fs = require('fs');
  const path = require('path');
  const app = '/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca';
  const found = process.platform === 'darwin' && fs.existsSync(app)
    && P.presetRoots(app, { platform: 'darwin', home: require('os').homedir(), env: process.env })
      .find((r) => { try { return fs.statSync(r.bundled).isDirectory(); } catch (_) { return false; } });
  test('golden: on a real Snapmaker Orca install, a U1 picks a U1 process and a filament that names it',
    { skip: found ? false : 'Snapmaker Orca is not installed here' }, () => {
      const io = { readText: (p) => fs.readFileSync(p, 'utf8'), listDir: (p) => fs.readdirSync(p),
        isFile: (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }, join: path.join };
      // The bundled tree only, so the shop's own presets on this Mac do not decide the answer.
      const r = P.choosePresets(io, { conf: CONF({ machine: U1, filaments: null }), bundled: found.bundled });
      assert.equal(r.ok, true, r.error);
      assert.match(r.process.name, /@Snapmaker U1 \(0\.4 nozzle\)$/, `process: ${r.process.name}`);
      assert.ok((r.process.compatible_printers || []).includes(U1), 'the process names the U1');
      assert.ok((r.filament.compatible_printers || []).includes(U1), `filament ${r.filament.name} names the U1`);
    });
}

/* ORCASLICER 2.5 PACKS ITS PROFILES (item 16, Nov 28). Every vendor is one
 * `<Vendor>.opc` (magic "ZCRO") with no loose JSON, so a shop's printer that
 * inherits the vendor's cannot be flattened. That used to read "could not be
 * found in its profiles", which was not true: it is said for what it is. The
 * .opc here is a synthetic header and a name, no OrcaSlicer data. */
const opc = (...names) => 'ZCRO\u0002\u0000\u0000\u0000' + names.join('\u0000');

test('a shop\'s printer whose parent is only in a packed profile is said to be packed, not missing', () => {
  const io = memIo({
    'cfg/user/default/machine/Baby U1 (0.4 nozzle).json': { name: 'Baby U1 (0.4 nozzle)', inherits: U1, from: 'User' },
    'cfg/system/Snapmaker.opc': opc(U1, '0.20 Standard @Snapmaker U1 (0.4 nozzle)'),
    'app/profiles/Snapmaker.opc': opc(U1),
    'app/profiles/Snapmaker/Snapmaker U1_cover.png': 'png',
  });
  const r = P.choosePresets(io, roots(CONF({ machine: 'Baby U1 (0.4 nozzle)', filaments: null })));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'packed-profiles');
  assert.match(r.error, /packed profiles/);
  assert.match(r.error, /Slice this file in the slicer itself/);
});

test('a printer in no pack and no folder is still "could not be found"; loose presets beside a pack still work', () => {
  const io = memIo({
    'cfg/system/Snapmaker.opc': opc(U1),
    'app/profiles/OrcaFilamentLibrary/filament/Generic PLA @System.json': { compatible_printers: [] },
  });
  assert.equal(P.choosePresets(io, roots(CONF({ machine: 'Gone 0.4 nozzle' }))).code, 'no-printer-profile');
  // A shop's fully custom printer, process and filament: nothing of theirs is packed.
  const own = memIo({
    'cfg/user/default/machine/MyKlipper 0.4.json': { name: 'MyKlipper 0.4' },
    'cfg/user/default/process/0.20mm @MyKlipper.json': { compatible_printers: ['MyKlipper 0.4'] },
    'cfg/user/default/filament/PLA @MyKlipper.json': { compatible_printers: ['MyKlipper 0.4'] },
    'cfg/system/Custom.opc': opc('Generic'),
  });
  const r = P.choosePresets(own, roots(CONF({ machine: 'MyKlipper 0.4', filaments: null })));
  assert.equal(r.ok, true, r.error);
});

test('the desktop stops before the slicer runs when the presets are packed (main.js runSlice)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  const run = src.slice(src.indexOf('async function runSlice('), src.indexOf('const argv = sliceArgv(', src.indexOf('async function runSlice(')));
  assert.match(run, /bare && \(bare\.code === 'packed-profiles' \|\| bare\.code === 'material-missing' \|\| bare\.stop\)[\s\S]*?return Object\.assign\(\{ ok: false, error: bare\.error, said: \[/,
    'a packed-profile printer is never sliced with the slicer\'s defaults');
  assert.match(src, /if \(!r\.ok\) return Object\.assign\(\{ error: r\.error, code: r\.code, key: r\.key, params: r\.params, stop: true \}, questionOf\(r\)\);/, 'bareModelPresets passes the code and the key on');
});

// GOLDEN, on a real install: this Mac's OrcaSlicer 2.5 (packed only). Skipped
// where it is not installed.
{
  const fs = require('fs');
  const path = require('path');
  const app = '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer';
  const bundled = '/Applications/OrcaSlicer.app/Contents/Resources/profiles';
  const isPacked = process.platform === 'darwin' && fs.existsSync(app) && fs.existsSync(path.join(bundled, 'Snapmaker.opc'))
    && !fs.existsSync(path.join(bundled, 'Snapmaker', 'machine'));
  test('golden: OrcaSlicer 2.5 with a shop\'s copy of the U1 says "packed", and nothing is guessed',
    { skip: isPacked ? false : 'OrcaSlicer 2.5 (packed profiles) is not installed here' }, () => {
      const io = { readText: (p) => fs.readFileSync(p, 'utf8'), listDir: (p) => fs.readdirSync(p),
        isFile: (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }, join: path.join };
      // The shop's copy, in a temp user folder; the vendor's files are the real install's.
      const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'khayt-opc-'));
      try {
        fs.mkdirSync(path.join(tmp, 'default', 'machine'), { recursive: true });
        fs.writeFileSync(path.join(tmp, 'default', 'machine', 'Baby U1 (0.4 nozzle).json'),
          JSON.stringify({ name: 'Baby U1 (0.4 nozzle)', inherits: U1, from: 'User' }));
        const r = P.choosePresets(io, { conf: CONF({ machine: 'Baby U1 (0.4 nozzle)', filaments: null }), user: tmp, bundled });
        assert.equal(r.ok, false);
        assert.equal(r.code, 'packed-profiles', r.error);
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });
}

// Turki's U1 test (Nov 29): a BambuStudio 2.8 project for a Snapmaker U1 with
// an H2D process. Snapmaker Orca's CLI refuses it ("process not compatible
// with printer", then Bambu-only values), so it is sliced with the slicer's
// own presets for its printer — its settings REPLACED, its mesh kept.
test('a project whose process does not fit its own printer is foreign, and is re-set with the slicer\'s presets', () => {
  const P = require('../lib/slicer-presets.js');
  const J = require('../lib/slicer-project.js');
  const foreign = { printer_settings_id: 'Snapmaker U1 (0.4 nozzle)', print_settings_id: '0.20mm Standard @BBL H2D',
    print_compatible_printers: ['Bambu Lab H2D 0.4 nozzle'] };
  const fits = { printer_settings_id: 'Snapmaker U1 (0.4 nozzle)', print_compatible_printers: ['Snapmaker U1 (0.4 nozzle)'] };
  const open = { printer_settings_id: 'Snapmaker U1 (0.4 nozzle)', print_compatible_printers: [] };
  assert.equal(P.foreignProject(foreign), true);
  assert.equal(P.foreignProject(fits), false);
  assert.equal(P.foreignProject(open), false, 'a process that names no printers fits any');
  assert.equal(P.foreignProject(null), false);
  assert.equal(P.foreignProject({ print_compatible_printers: ['X'] }), false, 'no printer named: not judged');
  const entries = ['3D/3dmodel.model', 'Metadata/project_settings.config'];
  assert.equal(P.needsPresets('a.3mf', entries, foreign), true);
  assert.equal(P.needsPresets('a.3mf', entries, fits), false);
  assert.equal(P.needsPresets('a.3mf', entries), false, 'a project read without its config is sliced as it is, as before');
  assert.equal(J.plan('a.3mf', entries, true), 'replace-config');
  assert.equal(J.plan('a.3mf', entries, false), 'as-is');
  assert.equal(J.plan('a.3mf', ['3D/3dmodel.model']), 'add-config');
  assert.equal(J.plan('a.stl', [], true), 'stl');
});

/* WHICH PRINTER (Dev Hub, Nov 29): a U1 project was sliced for whichever
 * printer was last chosen in the slicer. Now: the job's machine, then the
 * project's own printer, then the last used, each only when the slicer has
 * that preset. Sample preset names only. */
const A1 = 'Bambu Lab A1 0.4 nozzle';
const twoPrinters = () => memIo({
  'app/profiles/Snapmaker/machine/Snapmaker U1 (0.4 nozzle).json': { name: U1 },
  'app/profiles/Snapmaker/process/0.20mm Standard @Snapmaker U1 (0.4 nozzle).json': { compatible_printers: [U1], instantiation: 'true' },
  'app/profiles/Snapmaker/filament/Generic PLA.json': { compatible_printers: [U1], instantiation: 'true' },
  'app/profiles/BBL/machine/Bambu Lab A1 0.4 nozzle.json': { name: A1 },
  'app/profiles/BBL/process/0.20mm Standard @BBL A1.json': { compatible_printers: [A1], instantiation: 'true' },
  'app/profiles/BBL/filament/Bambu PLA Basic @BBL A1.json': { compatible_printers: [A1], instantiation: 'true' },
});
const U1_PROJECT = { printer_settings_id: U1, print_settings_id: '0.20mm Standard @BBL H2D', print_compatible_printers: ['Bambu Lab H2D 0.4 nozzle'] };
// The shop last picked the A1 in the slicer.
const lastA1 = () => roots(CONF({ machine: A1, filaments: null }));

test('printerFor 1: the job\'s machine, when the shop set it to a printer this slicer has', () => {
  const p = P.printerFor(twoPrinters(), lastA1(), { jobPrinter: U1, projectConfig: { printer_settings_id: A1 } });
  assert.deepEqual(p, { machine: U1, source: 'job' }, 'the job\'s machine wins over the project and the last used');
  const r = P.choosePresets(twoPrinters(), lastA1(), { machine: p.machine });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.machine.name, U1);
  assert.equal(r.process.name, '0.20mm Standard @Snapmaker U1 (0.4 nozzle)');
});

test('printerFor 2: the project\'s own printer, when the job names none: a U1 project is not sliced for the A1 last used', () => {
  const p = P.printerFor(twoPrinters(), lastA1(), { projectConfig: U1_PROJECT });
  assert.deepEqual(p, { machine: U1, source: 'project' });
  const r = P.choosePresets(twoPrinters(), lastA1(), { machine: p.machine });
  assert.equal(r.machine.name, U1, 'the U1, though the A1 was last used');
  // Before: no want, so the last used printer.
  assert.equal(P.choosePresets(twoPrinters(), lastA1()).machine.name, A1, 'what it did before: the A1');
});

test('printerFor 3: the printer last used, when neither the job nor the project names one', () => {
  assert.deepEqual(P.printerFor(twoPrinters(), lastA1(), {}), { source: 'last-used' });
  assert.deepEqual(P.printerFor(twoPrinters(), lastA1()), { source: 'last-used' });
  assert.deepEqual(P.printerFor(twoPrinters(), lastA1(), { jobPrinter: '  ', projectConfig: {} }), { source: 'last-used' });
  assert.equal(P.choosePresets(twoPrinters(), lastA1(), undefined).machine.name, A1);
});

test('printerFor: a printer that is named and not found is a no, never the project\'s nor the one used last', () => {
  const gone = (from, printer) => { const r = P.printerFor(twoPrinters(), lastA1(), from); assert.deepEqual([r.ok, r.key, r.params], [false, 'slicer.no_printer_profile', { printer }]); };
  gone({ jobPrinter: 'MK4', projectConfig: U1_PROJECT }, 'MK4');
  gone({ projectConfig: { printer_settings_id: 'Bambu Lab H2D 0.4 nozzle' } }, 'Bambu Lab H2D 0.4 nozzle');
  gone({ jobPrinter: '../../etc/passwd' }, '../../etc/passwd');
});

test('main.js asks printerFor with the job\'s machine and the project\'s settings, and hands its answer to choosePresets', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  const bare = src.slice(src.indexOf('function bareModelPresetsUnsafe('), src.indexOf('function sliceTarget('));
  assert.match(bare, /const pick = slicerPresets\.printerFor\(io, presetRoots, Object\.assign\(\{ jobPrinter: job\.name, projectConfig \},/);
  assert.match(bare, /if \(pick\.ok === false\) return Object\.assign\(\{ error: pick\.error, code: pick\.code, key: pick\.key, params: pick\.params, stop: true \}, questionOf\(pick\)\);/, 'no printer, no slice');
  // The job's machine, and (for a printer with heads) one filament per head (lib/head-map.js forSlice).
  assert.match(bare, /const want = Object\.assign\(\{\}, pick\.machine \? \{ machine: pick\.machine \} : \{\}, need \? \{ filaments: need \} : \{\}\);/);
  assert.match(bare, /slicerPresets\.choosePresets\(io, presetRoots, Object\.keys\(want\)\.length \? want : undefined\)/);
  assert.match(bare, /if \(heady && !heady\.ok\) return \{ stop: true, verdict: heady\.verdict,/, 'no head can take it: nothing is sliced');
  assert.match(bare, /printerFrom: pick\.source/, 'which rule chose it travels with the presets, for the notice');
  assert.match(src, /async function runSlice\(\{ modelPath, slicerPath, args, densityGPerCm3, jobPrinter, heads, send, material, byHand \}\)/);
  // Since the send checks (Nov 29) both buttons slice through hub:slice-for-send, which passes the machine.
  const forSend = src.slice(src.indexOf("ipcMain.handle('hub:slice-for-send'"), src.indexOf("ipcMain.handle('hub:printer-send-sliced'"));
  // What the printer says is in it is read with its heads, and goes along (Dec 24).
  assert.match(forSend, /const heads = await headsFor\(machine, material, \{ chosen, substitutes, saidHeads \}, seen\);/);
  assert.match(forSend, /runSlice\(\{ send: true, modelPath: source, slicerPath, args, material, byHand, jobPrinter: jobPrinterOf\(own, seen\), heads \}\)/);
  assert.equal((src.match(/runSlice\(\{[^}]*\}\)/g) || []).filter((c) => !/jobPrinter/.test(c) && !/modelPath, slicerPath, args, densityGPerCm3/.test(c)).length, 0, 'no send-side slice without the machine');
});

test('a Bambu\'s project says which filament each value belongs to; another maker\'s doesn\'t', () => {
  const { projectSettingsJson } = require('../lib/slicer-presets.js');
  const kinds = ['Direct Drive Standard', 'Direct Drive High Flow'];
  const f = (name) => ({ name, filament_type: ['PLA'], filament_extruder_variant: kinds, nozzle_temperature: ['220', '225'] });
  const of = (model, fil) => JSON.parse(projectSettingsJson({ name: 'M', printer_model: model }, { name: 'P' }, fil));
  assert.deepEqual(of('Bambu Lab P1S', f('A')).filament_self_index, ['1', '1']);
  const two = of('Bambu Lab P1S', [f('A'), f('B')]);
  assert.deepEqual([two.filament_extruder_variant, two.filament_self_index], [[kinds[0], kinds[0]], ['1', '2']]);
  assert.equal(of('Snapmaker U1', f('A')).filament_self_index, undefined);
  assert.equal(of('Bambu Lab P1S', { name: 'A', filament_type: ['PLA'] }).filament_self_index, undefined);
});
