'use strict';
// Writes test/fixtures/prime-tower-vectors.json from lib/mf-convert.js fitPrimeTower and lib/slicer-project.js towerOffBed.
const fs = require('fs');
const path = require('path');
const { fitPrimeTower } = require('../lib/mf-convert');
const { towerOffBed } = require('../lib/slicer-project');

const bed = (x, y) => ['0x0', `${x}x0`, `${x}x${y}`, `0x${y}`];
const U1 = ['0.5x1', '270.5x1', '270.5x271', '0.5x271'];
const base = { filament_colour: ['#000', '#FFF'], prime_tower_width: '60', prime_tower_brim_width: '5', prime_volume: '45', layer_height: '0.2' };
const FIT = [
  ['an H2D to a U1, three plates: only those over the edge move', bed(330, 320), { ...base, printable_area: U1, wipe_tower_x: ['207.233', '165', '215.189'], wipe_tower_y: ['201', '180', '204'] }],
  ['the ribs count on a Bambu', bed(330, 320), { ...base, printable_area: U1, prime_tower_rib_wall: '1', wipe_tower_x: ['200'], wipe_tower_y: ['100'] }, true],
  ['the old rib key means nothing to the Orca family', bed(330, 320), { ...base, printable_area: U1, prime_tower_rib_wall: '1', wipe_tower_x: ['200'], wipe_tower_y: ['209'] }],
  ['a rectangle wall has none, whatever the old key says', bed(330, 320), { ...base, printable_area: U1, prime_tower_rib_wall: '1', wipe_tower_wall_type: 'rectangle', wipe_tower_x: ['200'], wipe_tower_y: ['100'] }],
  ['an A1 to an A1 mini, both ways', bed(256, 256), { ...base, prime_tower_width: '35', printable_area: bed(180, 180), wipe_tower_x: '200', wipe_tower_y: '220' }],
  ['a bigger bed: nothing moves', bed(256, 256), { ...base, printable_area: U1, wipe_tower_x: ['250'], wipe_tower_y: ['250'] }],
  ['the same bed: the shop\u2019s own place stays', bed(256, 256), { ...base, printable_area: bed(256, 256), wipe_tower_x: ['250'], wipe_tower_y: ['250'] }],
  ['many colours in thin layers need a deep tower', bed(330, 320), { ...base, prime_tower_width: '35', layer_height: '0.08', filament_colour: ['a', 'b', 'c', 'd', 'e', 'f'], printable_area: bed(256, 256), wipe_tower_x: ['20'], wipe_tower_y: ['200'] }],
  ['no source bed: left alone', null, { ...base, printable_area: U1, wipe_tower_x: ['250'], wipe_tower_y: ['250'] }],
];
const area = '; printable_area = 0.5x1,270.5x1,270.5x271,0.5x271\n';
const OFF = [
  ['on the bed', `${area};TYPE:Prime tower\nG1 X200 Y200 E1\nG1 X262 E1\n`],
  ['over the edge', `${area};TYPE:Prime tower\nG1 X215 Y200 E1\nG1 X278.4 E1\n`],
  ['Bambu Studio\u2019s spelling', '; FEATURE: Prime tower\nG1 X10 Y265 E.5\n; printable_area = 0x0,256x0,256x256,0x256\n'],
  ['a travel beside the bed prints nothing', `${area};TYPE:Prime tower\nG1 X290 Y200 F9000\nG1 X291 E-1\n`],
  ['only the tower is asked about', `${area};TYPE:Custom\nG1 X290 Y200 E5\n`],
  ['the second tower block', `${area};TYPE:Prime tower\nG1 X200 Y200 E1\n;TYPE:Outer wall\nG1 X100 E1\n;TYPE:Prime tower\nG1 X200 Y272 E1\n`],
  ['half a millimetre is rounding', `${area};TYPE:Prime tower\nG1 X270.9 Y200 E1\n`],
  ['no bed named', ';TYPE:Prime tower\nG1 X999 Y200 E1\n'],
];
const out = {
  about: 'lib/mf-convert.js fitPrimeTower(obj, sourceArea, bambu): the prime tower back onto a smaller bed. lib/slicer-project.js towerOffBed(gcode): a finished slice whose prime tower prints outside its own bed. Written by scripts/write-prime-tower-vectors.js; do not edit by hand.',
  fit: FIT.map(([name, sourceArea, input, bambu]) => { const o = JSON.parse(JSON.stringify(input)); const moved = fitPrimeTower(o, sourceArea, !!bambu); return { name, sourceArea, bambu: !!bambu, input, moved, x: o.wipe_tower_x, y: o.wipe_tower_y }; }),
  off: OFF.map(([name, gcode]) => ({ name, gcode, off: towerOffBed(gcode) })),
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/prime-tower-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out };
