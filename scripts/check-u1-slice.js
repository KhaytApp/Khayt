#!/usr/bin/env node
'use strict';
/*
 * Converts real Bambu 3MF files for the Snapmaker U1, slices them with the installed Snapmaker
 * Orca's command line (no window, a scratch data folder) and reads the G-code: no Bambu command,
 * no move outside the U1's bed. By hand, never in CI (it needs the slicer and your own files):
 *
 *   node scripts/check-u1-slice.js [--no-presets] [--slicer PATH] FILE.3mf ...
 *
 * --no-presets: convert as a computer without Snapmaker Orca does (and the Mac app).
 * Nothing is sent to a printer. Exit 1 when a file fails.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/** Commands only a Bambu printer knows; the Snapmaker U1's own G-code has none of them. */
const BAMBU = /^\s*(M1002|M1004|M1006|M1007|M142|M143|M145|M611|M62[0-9](?:\.\d+)?|M96[0-9]|M97[0-9](?:\.\d+)?|M98[0-9](?:\.\d+)?|M99[0-9]|M9711|G29\.\d|G38\.\d|G39(?:\.\d)?|G150(?:\.\d)?|G380|G383(?:\.\d)?|G392)\b/;

/** What is wrong in `gcode` for a bed of `area` ([minX, minY, maxX, maxY]). Printing moves only
 *  from the first layer on: the U1's own start code goes to its tool docks beside the bed. */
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
  const files = []; let slicer = null, bare = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-presets') bare = true;
    else if (argv[i] === '--slicer') slicer = argv[++i];
    else files.push(argv[i]);
  }
  slicer = slicer || ['/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca', 'C:\\Program Files\\Snapmaker_Orca\\snapmaker-orca.exe'].find((p) => fs.existsSync(p));
  if (!slicer || !files.length) { console.error('Give 3MF files, and --slicer PATH when Snapmaker Orca is not where it usually is.'); return 2; }
  if (bare) require('../lib/orca-db').useRoots([]);
  const { convert, readMembers } = require('../lib/mf-convert');
  let bad = 0;
  for (const file of files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-u1-check-'));
    try {
      const r = convert(fs.readFileSync(file), { targetId: 'snapmaker-u1' });
      if (!r.ok) { console.log(`${path.basename(file)}: not converted (${r.error})`); continue; }
      const cfg = JSON.parse(readMembers(r.buffer).find((m) => /project_settings\.config$/i.test(m.name)).data.toString('utf8'));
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
        const p = problems(fs.readFileSync(path.join(dir, f), 'utf8'), area);
        const ok = p.moves > 0 && !Object.keys(p.bambu).length && !Object.keys(p.outside).length;
        if (!ok) bad += 1;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${path.basename(file)} ${f}: ${p.moves} moves${ok ? '' : ` | Bambu ${JSON.stringify(p.bambu)} | outside ${JSON.stringify(p.outside).slice(0, 200)}`}`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  return bad ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { problems };
