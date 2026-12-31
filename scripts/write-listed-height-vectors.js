'use strict';
/**
 * test/fixtures/listed-height-vectors.json, shared with the Mac: a saved Bambu Lab that still has Khayt's old
 * 256 mm (lib/printer-catalog.js listedHeight) and what a file's height then says (lib/send-checks.js).
 *   printers  the machine → { stored, listed } or null, and its bed after the button
 *   files     a file's bounds on a machine → its 'bed-height' finding or null
 */
const fs = require('node:fs'), path = require('node:path');
const C = require('../lib/printer-catalog.js'), S = require('../lib/send-checks.js');
const bed = (z) => ({ x: 256, y: 256, z });
const printers = [
  ['X1 Carbon, picked from Khayt\'s list', { printerModel: 'bambu-x1c', printerModelName: 'Bambu Lab X1 Carbon', bed: bed(256) }],
  ['X1E', { printerModel: 'bambu-x1e', bed: bed(256) }],
  ['P1S by a slicer\'s full name', { printerModel: 'Bambu Lab P1S 0.4 nozzle', printerModelName: 'Bambu Lab P1S 0.4 nozzle', bed: bed(256) }],
  ['P1P by its name', { printerModel: 'Bambu Lab P1P', bed: bed(256) }],
  ['already 250', { printerModel: 'bambu-p1s', bed: bed(250) }],
  ['the shop typed another height', { printerModel: 'bambu-p1s', bed: bed(240) }],
  ['another width stays when the height is corrected', { printerModel: 'bambu-p1s', bed: { x: 250, y: 256, z: 256 } }],
  ['an A1 really has 256', { printerModel: 'bambu-a1', bed: bed(256) }],
  ['another maker\'s 256', { printerModel: 'elegoo-centauri-carbon', bed: bed(256) }],
  ['no model said', { name: 'Bambu Lab P1S', bed: bed(256) }],
  ['no bed stored', { printerModel: 'bambu-p1s' }],
].map(([why, machine]) => { const m = JSON.parse(JSON.stringify(machine)); const want = C.listedHeight(m); C.useListedHeight(m); return { why, machine, want, after: m.bed || null }; });
const p1s = printers[2].machine, fixed = printers[4].machine;
const files = [
  ['a finished file 253 mm high', p1s, { x: 50, y: 50, z: 253, source: 'placed-extents' }],
  ['its own top counts without an outline of the parts', p1s, { x: 50, y: 50, z: 253, source: 'toolpath' }],
  ['a model\'s own size may still be laid down: worth a look', p1s, { x: 50, y: 50, z: 253, source: 'mesh' }],
  ['249 mm fits', p1s, { x: 50, y: 50, z: 249, source: 'placed-extents' }],
  ['a height nobody can read is no refusal', p1s, { x: 50, y: 50, z: null, source: 'toolpath' }],
  ['above 256 as well', p1s, { x: 50, y: 50, z: 300, source: 'placed-extents' }],
  ['corrected on the printer: the usual finding', fixed, { x: 50, y: 50, z: 253, source: 'placed-extents' }],
  ['corrected on the printer, without an outline of the parts: still stopped', fixed, { x: 50, y: 50, z: 253, source: 'toolpath' }],
  ['any other printer: the file\'s own top stops it too', { model: 'Snapmaker U1', bed: { x: 270, y: 270, z: 270 } }, { x: 50, y: 50, z: 280, source: 'toolpath' }],
  ['any other printer: a model may be laid down', { model: 'Snapmaker U1', bed: { x: 270, y: 270, z: 270 } }, { x: 50, y: 50, z: 280, source: 'mesh' }],
  ['an A1 takes 253', printers[7].machine, { x: 50, y: 50, z: 253, source: 'placed-extents' }],
].map(([why, machine, bounds]) => ({ why, machine, bounds, want: S.sendChecks({ name: 'a.gcode', bounds }, machine).find((f) => f.code === 'bed-height') || null }));
const text = JSON.stringify({ printers, files }, null, 1) + '\n';
module.exports = { text };
if (require.main === module) { fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/listed-height-vectors.json'), text); for (const c of printers.concat(files)) console.log(c.why, JSON.stringify(c.want), JSON.stringify(c.after)); }
