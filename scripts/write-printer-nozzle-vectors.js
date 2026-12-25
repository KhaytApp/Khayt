'use strict';
/**
 * test/fixtures/printer-nozzle-vectors.json, shared with the Mac (Dev Hub, Dec 24 2026):
 *   models   a printer's model name, the catalogue's or a slicer's full one → the catalogue's id, or null
 *   again    a printer's record and the same or another model picked for it → what it holds then
 *   stated   a record → did a person say this nozzle size, for this model
 *   says     a record and the size a person says → the record then
 *   reports  what a Bambu Lab's report or a PrusaLink's /api/v1/info says → the nozzle sizes
 * Run: node scripts/write-printer-nozzle-vectors.js
 */
const fs = require('fs');
const path = require('path');
const E = require('../lib/machine-edit.js');
const C = require('../lib/printer-catalog.js');
const B = require('../lib/bambu-report.js');
const L = require('../lib/prusalink.js');

const answer = {
  models: (c) => (C.byModelName(c.name) || { id: null }).id,
  again: (c) => { const m = JSON.parse(JSON.stringify(c.machine)); E.applySpecs(m, c.specs, c.name, { settings: {} }); return Object.fromEntries(['printerModelName', 'bed', 'powerDraw', 'maxColors', 'nozzleDiameter', 'nozzleSaidFor'].filter((k) => m[k] !== undefined).map((k) => [k, m[k]])); },
  stated: (c) => E.nozzleStated(c.machine),
  says: (c) => E.sayNozzle(JSON.parse(JSON.stringify(c.machine)), c.size),
  reports: (c) => (c.from === 'bambu' ? B.nozzlesOf(c.said) : L.nozzlesOf(c.said)),
};
const specs = { printerModel: 'maker-m', bed: { x: 200, y: 200, z: 250 }, powerDraw: 110, maxColors: 4, nozzleDiameter: 0.4 };
const M = (more) => Object.assign({ printerModel: 'maker-m', printerModelName: 'Maker M', bed: { x: 200, y: 200, z: 256 }, powerDraw: 90, maxColors: 16, nozzleDiameter: 0.4 }, more);
const V = {
  models: [
    { why: 'the catalogue\'s own name', name: 'Snapmaker U1', want: 'snapmaker-u1' },
    { why: 'a slicer\'s full name', name: 'Snapmaker U1 (0.4 nozzle)', want: 'snapmaker-u1' },
    { why: 'the same without brackets, another size, capitals', name: ' CREALITY K1 MAX 0.6 mm Nozzle ', want: 'creality-k1-max' },
    { why: 'a name that only begins like one', name: 'Snapmaker U1 Pro 0.4 nozzle', want: null },
    { why: 'one the catalogue doesn\'t have', name: 'Voron 2.4 350 0.4 nozzle', want: null },
    { why: 'only a nozzle', name: '0.4 nozzle', want: null },
    { why: 'nothing', name: '', want: null },
  ],
  again: [
    { why: 'the same model again: the height is the list\'s, power and colours stay the shop\'s', machine: M(), name: 'Maker M', specs, want: { printerModelName: 'Maker M', bed: specs.bed, powerDraw: 90, maxColors: 16, nozzleDiameter: 0.4 } },
    { why: 'the same model again, in other letters', machine: M(), name: 'maker m', specs, want: { printerModelName: 'maker m', bed: specs.bed, powerDraw: 90, maxColors: 16, nozzleDiameter: 0.4 } },
    { why: 'the same model again, power and colours empty: filled', machine: M({ powerDraw: null, maxColors: 0 }), name: 'Maker M', specs, want: { printerModelName: 'Maker M', bed: specs.bed, powerDraw: 110, maxColors: 4, nozzleDiameter: 0.4 } },
    { why: 'the same model again: a nozzle a person said stays', machine: M({ nozzleDiameter: 0.6, nozzleSaidFor: 'Maker M' }), name: 'Maker M', specs, want: { printerModelName: 'Maker M', bed: specs.bed, powerDraw: 90, maxColors: 16, nozzleDiameter: 0.6, nozzleSaidFor: 'Maker M' } },
    { why: 'another model: everything is the new one\'s, and the nozzle has to be said again', machine: M({ printerModelName: 'Maker N', nozzleDiameter: 0.6, nozzleSaidFor: 'Maker N' }), name: 'Maker M', specs, want: { printerModelName: 'Maker M', bed: specs.bed, powerDraw: 110, maxColors: 4, nozzleDiameter: 0.4, nozzleSaidFor: 'Maker N' } },
    { why: 'the first model of a printer', machine: { name: 'New' }, name: 'Maker M', specs, want: { printerModelName: 'Maker M', bed: specs.bed, powerDraw: 110, maxColors: 4, nozzleDiameter: 0.4 } },
  ],
  stated: [
    { why: 'said for this model', machine: M({ nozzleSaidFor: 'Maker M' }), want: true },
    { why: 'never said: what picking the model filled in', machine: M(), want: false },
    { why: 'said for the model it was before', machine: M({ nozzleSaidFor: 'Maker N' }), want: false },
    { why: 'said, and the size is gone', machine: M({ nozzleSaidFor: 'Maker M', nozzleDiameter: null }), want: false },
    { why: 'no model at all', machine: { nozzleDiameter: 0.4, nozzleSaidFor: '' }, want: false },
  ],
  says: [
    { why: '0.4, said', machine: M(), size: 0.4, want: M({ nozzleSaidFor: 'Maker M' }) },
    { why: 'another size', machine: M(), size: '0.6', want: M({ nozzleDiameter: 0.6, nozzleSaidFor: 'Maker M' }) },
    { why: 'nothing usable: nobody said anything', machine: M({ nozzleSaidFor: 'Maker M' }), size: 0, want: M() },
    { why: 'a printer with no model: the size, but for no model', machine: { name: 'Mine' }, size: 0.6, want: { name: 'Mine', nozzleDiameter: 0.6 } },
  ],
  reports: [
    { why: 'an older Bambu Lab', from: 'bambu', said: { nozzle_diameter: '0.4', nozzle_type: 'hardened_steel' }, want: [0.4] },
    { why: 'a newer one', from: 'bambu', said: { device: { nozzle: { exist: 1, info: [{ id: 0, diameter: 0.6, type: 'HS00' }] } } }, want: [0.6] },
    { why: 'two heads', from: 'bambu', said: { nozzle_diameter: '0.4', device: { nozzle: { exist: 3, info: [{ id: 0, diameter: 0.4 }, { id: 1, diameter: 0.6 }] } } }, want: [0.4, 0.6] },
    { why: 'one that isn\'t there, and those on the rack, don\'t count', from: 'bambu', said: { device: { nozzle: { exist: 1, info: [{ id: 0, diameter: 0.4 }, { id: 1, diameter: 0.2 }, { id: 16, diameter: 0.8 }] } } }, want: [0.4] },
    { why: 'no diameter said: the older field', from: 'bambu', said: { nozzle_diameter: 0.4, device: { nozzle: { info: [{ id: 0 }] } } }, want: [0.4] },
    { why: 'nothing about it', from: 'bambu', said: { gcode_state: 'IDLE' }, want: [] },
    { why: 'nonsense', from: 'bambu', said: { nozzle_diameter: 'big', device: { nozzle: { info: 'x' } } }, want: [] },
    { why: 'PrusaLink', from: 'prusalink', said: { serial: 'X', nozzle_diameter: 0.6 }, want: [0.6] },
    { why: 'PrusaLink without it', from: 'prusalink', said: {}, want: [] },
    { why: 'PrusaLink that didn\'t answer', from: 'prusalink', said: null, want: [] },
  ],
};
module.exports = { answer };
if (require.main === module) {
  for (const k of Object.keys(V)) for (const c of V[k]) { const got = JSON.parse(JSON.stringify(answer[k](c))); require('assert').deepStrictEqual(got, JSON.parse(JSON.stringify(c.want)), `${k}: ${c.why}: ${JSON.stringify(got)}`); }
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/printer-nozzle-vectors.json'), JSON.stringify(V, null, 1) + '\n');
}
