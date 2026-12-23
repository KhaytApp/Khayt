#!/usr/bin/env node
/**
 * Writes test/fixtures/bed-centring-vectors.json from lib/mf-convert.js planCentring: which plates of a
 * project move to the middle of another printer's bed, and where every prime tower then stands. Bed
 * Ready, the Mac and the phone hold their own to the same file.
 *
 *   node scripts/write-bed-centring-vectors.js      rewrite the fixture
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { planCentring } = require('../lib/mf-convert');

const bed = (x, y) => ['0x0', `${x}x0`, `${x}x${y}`, `0x${y}`];
const U1 = ['0.5x1', '270.5x1', '270.5x271', '0.5x271'];
const DELTA = Array.from({ length: 24 }, (_, i) => [125 * Math.cos((i * Math.PI) / 12), 125 * Math.sin((i * Math.PI) / 12)].map((v) => v.toFixed(3)).join('x'));
const X1C = [[0, 0, 18, 28]];
const two = { enable_prime_tower: '1', filament_colour: ['#000', '#FFF'], prime_tower_width: '35', prime_tower_brim_width: '3', prime_volume: '45', layer_height: '0.2' };
const CASES = [
  ['an A1 mini project on a U1: all of it moves by 45.5 and 46', { from: bed(180, 180), cfg: { ...two, printable_area: U1, wipe_tower_x: ['20.9015'], wipe_tower_y: ['125.802'] }, boxes: [[72.47, 47.49, 116.08, 105.38]] }],
  ['not measured, and not needed: the whole old bed fits in the new one', { from: bed(180, 180), cfg: { ...two, printable_area: U1, wipe_tower_x: ['20.9015'], wipe_tower_y: ['125.802'] }, boxes: [null] }],
  ['three plates, 256 to a U1, a tower place each', { from: bed(256, 256), cfg: { ...two, printable_area: U1, wipe_tower_x: ['165', '20', '200'], wipe_tower_y: ['220', '30', '180'] }, boxes: [[10, 10, 50, 50], [], [100, 100, 200, 200]] }],
  ['one tower place for three plates: the others use the first', { from: bed(256, 256), cfg: { ...two, printable_area: U1, wipe_tower_x: ['165'], wipe_tower_y: ['200'] }, boxes: [[10, 10, 50, 50], [10, 10, 50, 50], [10, 10, 50, 50]] }],
  ['a tower that would leave the bed: the plate stops where it still fits, the next goes all the way', { from: bed(256, 256), cfg: { ...two, printable_area: U1, wipe_tower_x: ['15', '15'], wipe_tower_y: ['225', '100'] }, boxes: [[100, 100, 150, 150], [100, 100, 150, 150]] }],
  ['a tower that hangs over the new bed anyway: no way up, only across', { from: bed(256, 256), cfg: { ...two, printable_area: U1, wipe_tower_x: ['100'], wipe_tower_y: ['250'] }, boxes: [[100, 100, 150, 150]] }],
  ['a smaller bed, everything fits', { from: U1, cfg: { ...two, printable_area: bed(256, 256), wipe_tower_x: ['100'], wipe_tower_y: ['150'] }, boxes: [[60, 60, 200, 140]] }],
  ['a smaller bed, the model does not fit: that plate stays, the other moves', { from: U1, cfg: { ...two, printable_area: bed(180, 180), wipe_tower_x: ['100', '100'], wipe_tower_y: ['150', '150'] }, boxes: [[5, 60, 200, 140], [100, 60, 160, 140]] }],
  ['a smaller bed, only the tower does not fit', { from: bed(256, 256), cfg: { ...two, printable_area: bed(180, 180), wipe_tower_x: ['10'], wipe_tower_y: ['120'] }, boxes: [[100, 100, 150, 150]] }],
  ['the same with one filament: no tower is printed, so it decides nothing', { from: bed(256, 256), cfg: { ...two, filament_colour: ['#000'], printable_area: bed(180, 180), wipe_tower_x: ['10'], wipe_tower_y: ['120'] }, boxes: [[100, 100, 150, 150]] }],
  ['a smaller bed, not measured: it stays', { from: U1, cfg: { ...two, printable_area: bed(180, 180), wipe_tower_x: ['100'], wipe_tower_y: ['150'] }, boxes: [null] }],
  ['the corner an X1 Carbon cannot print on', { from: U1, cfg: { ...two, printable_area: bed(256, 256), wipe_tower_x: ['150'], wipe_tower_y: ['150'] }, excluded: X1C, boxes: [[10, 12, 60, 60], [40, 40, 90, 90]] }],
  ['a brim the maker asked for needs room too', { from: U1, cfg: { ...two, enable_prime_tower: '0', brim_type: 'outer_only', brim_width: '5', printable_area: bed(256, 256) }, boxes: [[9, 60, 60, 100], [13.5, 60, 60, 100]] }],
  ['a round bed: a corner of the box hangs over', { from: bed(256, 256), cfg: { ...two, enable_prime_tower: '0', printable_area: DELTA }, boxes: [[30, 30, 60, 60], [80, 80, 170, 170]] }],
  ['no tower place in the file: the slicers\' own 15, 220 moves along', { from: bed(256, 256), cfg: { ...two, printable_area: U1 }, boxes: [[100, 100, 150, 150]] }],
  ['a tower that was not on the old bed stays where it is', { from: bed(180, 180), cfg: { ...two, printable_area: U1, wipe_tower_x: ['200'], wipe_tower_y: ['220'] }, boxes: [[50, 50, 100, 100]] }],
  ['a turned tower takes its room turned', { from: bed(256, 256), cfg: { ...two, wipe_tower_rotation_angle: '90', printable_area: bed(200, 200), wipe_tower_x: ['70'], wipe_tower_y: ['40'] }, boxes: [[100, 100, 150, 150]] }],
  ['the same size: nothing moves', { from: bed(256, 256), cfg: { ...two, printable_area: bed(256, 256), wipe_tower_x: ['165'], wipe_tower_y: ['220'] }, boxes: [[0, 0, 10, 10]] }],
  ['the same size at another corner: nothing moves', { from: bed(270, 270), cfg: { ...two, printable_area: U1, wipe_tower_x: ['165'], wipe_tower_y: ['220'] }, boxes: [[0, 0, 10, 10]] }],
  ['no old bed in the file: nothing moves', { from: null, cfg: { ...two, printable_area: U1 }, boxes: [[0, 0, 10, 10]] }],
];

const out = {
  about: 'lib/mf-convert.js planCentring(input). from: the old bed\'s printable_area; cfg.printable_area: the new one; boxes: each plate\'s objects on their own plate of the old bed, [x0, y0, x1, y1], [] for an empty plate, null when not measured; excluded: where the new bed can\'t be printed on. plan null: nothing moves. shift: the way to the middle; shifts: what each plate moves by, less when its tower would leave the bed; tower has a place for every plate. Written by scripts/write-bed-centring-vectors.js; do not edit by hand.',
  cases: CASES.map(([name, input]) => ({ name, input: { excluded: [], bambu: false, ...input }, plan: planCentring(input) })),
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/bed-centring-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out };
