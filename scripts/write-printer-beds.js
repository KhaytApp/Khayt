#!/usr/bin/env node
'use strict';
/**
 * What the makers' own presets say about the beds in lib/printer-profiles.js and lib/printer-catalog.js:
 * test/fixtures/printer-beds.json, read from the slicers installed on this Mac (Dec 24 2026: four of ours
 * said 256 mm high where Bambu's preset says 250). Only numbers are kept. Where several slicers carry the
 * printer, the smallest number counts and the areas of the first. A printer no installed slicer has goes on
 * `notCompared`, by name, so nobody reads silence as "checked".
 *
 *   node scripts/write-printer-beds.js
 */
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'printer-beds.json');
const APPS = ['BambuStudio', 'Snapmaker Orca'].map((a) => `/Applications/${a}.app/Contents/Resources/profiles`);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Every maker's machine presets, each folder on its own: they share the names of their bases. */
function makers() {
  const all = [];
  for (const root of APPS) {
    if (!fs.existsSync(root)) continue;
    for (const v of fs.readdirSync(root).sort()) {
      const dir = path.join(root, v, 'machine');
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      const m = new Map();
      // Elegoo keeps each printer in a folder of its own.
      for (const f of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
        if (!f.endsWith('.json')) continue;
        try { m.set(path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch (_) { /* not a preset */ }
      }
      all.push({ from: `${path.basename(root.split('.app')[0])}, ${v}`, m });
    }
  }
  return all;
}
function flat(m, name, seen = []) {
  const j = m.get(name);
  if (!j || seen.includes(name)) return {};
  const on = seen.concat(name);
  let o = j.inherits ? flat(m, j.inherits, on) : {};
  for (const t of [].concat(j.include || [])) o = { ...o, ...flat(m, t, on) };
  return { ...o, ...j };
}
function bedOf(c) {
  const pts = [].concat(c.printable_area || []).map((p) => String(p).split('x').map(Number));
  const high = Number([].concat(c.printable_height)[0]);
  if (pts.length < 3 || !(high > 0)) return null;
  const span = (i) => Math.max(...pts.map((p) => p[i])) - Math.min(...pts.map((p) => p[i]));
  const none = [].concat(c.bed_exclude_area || []).filter((p) => p && p !== '0x0').length === 0;
  return { x: span(0), y: span(1), z: high, blocked: none ? [] : [].concat(c.bed_exclude_area) };
}

function main() {
  const all = makers();
  if (!all.length) throw new Error('No slicer with readable profiles is installed here.');
  const ask = (wanted) => {
    const hits = [];
    for (const { from, m } of all) for (const name of m.keys()) {
      const c = flat(m, name);
      if (!/0\.4/.test(name) || !wanted.some((w) => norm(w) === norm(c.printer_model))) continue;
      const bed = bedOf(c);
      if (bed) hits.push({ ...bed, preset: name, from });
    }
    if (!hits.length) return null;
    const low = (k) => Math.min(...hits.map((h) => h[k]));
    return { ...hits[0], x: low('x'), y: low('y'), z: low('z') };
  };
  const { PROFILES } = require('../lib/printer-profiles.js');
  const { PRINTERS: CATALOG } = require('../lib/printer-catalog.js');
  const out = { about: 'Written by scripts/write-printer-beds.js from the makers\' own presets. No bed of ours may be larger.', beds: {}, notCompared: [] };
  const rows = PROFILES.filter((p) => p.bed).map((p) => [`profile ${p.id}`, [p.printerModel]])
    .concat(CATALOG.filter((p) => p.bed).map((p) => [`catalogue ${p.id}`, [`${p.vendor} ${p.model}`, p.model]]));
  for (const [key, wanted] of rows) {
    const bed = ask(wanted.filter(Boolean));
    if (bed) out.beds[key] = bed; else out.notCompared.push(key);
  }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
  console.log(`${Object.keys(out.beds).length} beds written, ${out.notCompared.length} not compared`);
}
if (require.main === module) main();
module.exports = { flat, bedOf };
