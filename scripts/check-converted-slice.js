#!/usr/bin/env node
'use strict';
/*
 * Converts real Bambu 3MF files for another make of printer (the Snapmaker U1, or --target ID),
 * slices them with the installed Snapmaker Orca's command line (no window, a scratch data folder)
 * and reads the G-code: the printer's own start code, no Bambu command, no move outside its bed.
 * By hand, never in CI (it needs the slicer and your own files):
 *
 *   node scripts/check-converted-slice.js [--target ID] [--no-presets] [--slicer PATH] FILE.3mf ...
 *
 * --no-presets: convert as a computer without Snapmaker Orca does (and the Mac app).
 * A file Khayt itself would not slice (startCodeProblem) is said to be stopped, and not sliced.
 * Nothing is sent to a printer. Exit 1 when a file fails.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/** Commands only a Bambu printer knows; the Snapmaker U1's own G-code has none of them. */
const BAMBU = /^\s*(M1002|M1004|M1006|M1007|M142|M143|M145|M611|M62[0-9](?:\.\d+)?|M96[0-9]|M97[0-9](?:\.\d+)?|M98[0-9](?:\.\d+)?|M99[0-9]|M9711|G29\.\d|G38\.\d|G39(?:\.\d)?|G150(?:\.\d)?|G380|G383(?:\.\d)?|G392)\b/;

/**
 * The printer G-code settings that are NOT the target's own text: `own` is its preset's machine
 * settings. problems() passes over the moves in start, tool-change and end code, which drive to
 * docks beside the bed; that is only right when every such block is known to be the printer's.
 */
function strangers(cfg, own) {
  const text = (v) => [].concat(v == null ? [] : v).join('\n').replace(/\\n/g, '\n').trim();
  return Object.keys(cfg).filter((k) => /_gcode$/i.test(k) && text(cfg[k]) && text(cfg[k]) !== text(own[k]));
}

/** What is wrong in `gcode` for a bed of `area` ([minX, minY, maxX, maxY]). Printing moves only
 *  from the first layer on, and not in the tool change: see strangers(). */
function problems(gcode, area) {
  const out = { bambu: {}, outside: {}, moves: 0 };
  let body = false, own = false, relative = false, block = false;
  for (const line of gcode.split('\n')) {
    if (/CONFIG_BLOCK_START/.test(line)) block = true;
    if (/CONFIG_BLOCK_END/.test(line)) block = false;
    if (block) continue;
    const b = BAMBU.exec(line);
    if (b) out.bambu[b[1]] = (out.bambu[b[1]] || 0) + 1;
    if (/^;\s*(BEFORE_LAYER_CHANGE|AFTER_LAYER_CHANGE|LAYER_CHANGE)/.test(line)) body = true;
    // The U1's own tool change and end code drive to its docks; they are the target's, not the file's.
    if (/^; Change Tool|^;===== date/.test(line)) own = true;
    if (/^;TYPE:|^;LAYER_CHANGE|^;AFTER_LAYER_CHANGE/.test(line)) own = false;
    if (/^\s*G91\b/.test(line)) relative = true;
    if (/^\s*G90\b/.test(line)) relative = false;
    if (!body || own || relative || !/^\s*G[0-3]\s/.test(line)) continue;
    out.moves += 1;
    for (const [axis, lo, hi] of [['X', area[0], area[2]], ['Y', area[1], area[3]]]) {
      const m = new RegExp(`\\s${axis}(-?[\\d.]+)`).exec(line.replace(/;.*/, ''));
      if (m && (Number(m[1]) < lo || Number(m[1]) > hi)) out.outside[`${axis}${m[1]}`] = (out.outside[`${axis}${m[1]}`] || 0) + 1;
    }
  }
  return out;
}

function main(argv) {
  const files = []; let slicer = null, bare = false, targetId = 'snapmaker-u1';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-presets') bare = true;
    else if (argv[i] === '--target') targetId = argv[++i];
    else if (argv[i] === '--slicer') slicer = argv[++i];
    else files.push(argv[i]);
  }
  slicer = slicer || ['/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca', 'C:\\Program Files\\Snapmaker_Orca\\snapmaker-orca.exe'].find((p) => fs.existsSync(p));
  if (!slicer || !files.length) { console.error('Give 3MF files, and --slicer PATH when Snapmaker Orca is not where it usually is.'); return 2; }
  if (bare) require('../lib/orca-db').useRoots([]);
  const { convert, readMembers } = require('../lib/mf-convert');
  const { startCodeProblem, objectsLeftOut } = require('../lib/slicer-project');
  const target = require('../lib/printer-profiles').getProfile(targetId);
  const preset = target && target.orcaMachine ? require('../lib/orca-db').machineSettings(target.orcaMachine) || {} : {};
  const own = Object.assign({}, targetId === 'snapmaker-u1' ? require('../lib/u1-identity').U1_IDENTITY.machine : {}, preset);
  let bad = 0;
  for (const file of files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-u1-check-'));
    try {
      const r = convert(fs.readFileSync(file), { targetId });
      if (!r.ok) { console.log(`${path.basename(file)}: not converted (${r.error})`); continue; }
      const cfg = JSON.parse(readMembers(r.buffer).find((m) => /project_settings\.config$/i.test(m.name)).data.toString('utf8'));
      const stop = startCodeProblem(cfg);
      if (stop) { console.log(`stop ${path.basename(file)}: Khayt does not slice it (${stop} start code)`); continue; }
      const strange = strangers(cfg, own);
      if (strange.length) { console.log(`FAIL ${path.basename(file)}: not the printer's own: ${strange.join(', ')}`); bad += 1; continue; }
      const pts = cfg.printable_area.map((p) => p.split('x').map(Number));
      const area = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
      const input = path.join(dir, 'in.3mf');
      fs.writeFileSync(input, r.buffer);
      const x = spawnSync(slicer, ['--datadir', path.join(dir, 'data'), '--allow-newer-file', '--slice', '0', '--outputdir', dir, input],
        { cwd: dir, encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 28, windowsHide: true });
      const out = fs.readdirSync(dir).filter((f) => /\.gcode$/i.test(f));
      if (!out.length) {
        const log = `${x.stdout || ''}${x.stderr || ''}`;
        const why = (log.match(/^\w+_gcode Parsing error.*$/m) || log.match(/^.*(?:error|exceed|conflict|not valid).*$/im) || [''])[0];
        console.log(`FAIL ${path.basename(file)}: no G-code (exit ${x.status}) ${why.slice(0, 160)}`); bad += 1; continue;
      }
      for (const f of out) {
        const gcode = fs.readFileSync(path.join(dir, f), 'utf8');
        const p = problems(gcode, area);
        const first = String([].concat(own.machine_start_gcode || '')[0]).replace(/\\n/g, '\n').split('\n').map((l) => l.trim()).find((l) => /^[A-Z]/.test(l) && !/[{[]/.test(l)) || '';
        const started = !first || gcode.includes(first);
        const inside = readMembers(fs.readFileSync(input));
        const text = (re) => { const m = inside.find((x) => re.test(x.name) && x.data != null); return m ? m.data.toString('utf8') : ''; };
        const model = text(/^3D\/3dmodel\.model$/);
        const { left, unsure } = objectsLeftOut({ gcode, modelSettings: text(/model_settings\.config$/i),
          build: model.slice(Math.max(0, model.lastIndexOf('<build'))), plate: Number((/plate_(\d+)/.exec(f) || [])[1] || 1) });
        const ok = started && !left && p.moves > 0 && !Object.keys(p.bambu).length && !Object.keys(p.outside).length;
        if (!ok) bad += 1;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${path.basename(file)} ${f}: ${p.moves} moves${unsure ? ' (could not tell whether every object is in it)' : ''}${ok ? '' : `${left ? ` | ${left} object(s) left out` : ''}${started ? '' : ' | the printer\'s start code is not in it'} | Bambu ${JSON.stringify(p.bambu)} | outside ${JSON.stringify(p.outside).slice(0, 200)}`}`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  return bad ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { problems, strangers };
