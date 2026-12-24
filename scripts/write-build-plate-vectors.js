'use strict';
/**
 * The plate a project Khayt writes says is on the printer, and when that leaves the bed cold (Dec 24
 * 2026). Shared by the desktop, the Mac and the iPhone: test/fixtures/build-plate-vectors.json.
 *   node scripts/write-build-plate-vectors.js
 * `machine` is the flattened machine preset, `model` its `machine_model` file or null, `filament` a flattened preset.
 */
const fs = require('fs');
const path = require('path');
const P = require('../lib/slicer-presets.js');
const T = 'Textured PEI Plate', H = 'High Temp Plate', C = 'Cool Plate';

const plate = [
  ['a Snapmaker U1: its preset names the plate', { default_bed_type: T }, { model_id: 'SM_U1' }, T],
  ['a Bambu Lab: its model file names it', {}, { model_id: 'BL-P001', default_bed_type: T }, T],
  ['the preset goes before the model file', { default_bed_type: H }, { default_bed_type: T }, H],
  ['a list with one entry', { default_bed_type: [T] }, null, T],
  ['the older number 1', { default_bed_type: '1' }, null, C],
  ['the older number 2', { default_bed_type: '2' }, null, 'Engineering Plate'],
  ['the older number 3', { default_bed_type: '3' }, null, H],
  ['the older number 4 (WonderMaker ZR)', { default_bed_type: '4' }, null, T],
  ['5 means another plate in each slicer: as if nothing were said', { default_bed_type: '5' }, null, H],
  ['0 is the slicer\'s "default": as if nothing were said', { default_bed_type: '0' }, null, H],
  ['an unknown word: as if nothing were said', { default_bed_type: 'My Glass' }, null, H],
  ['an unknown word in the preset, a known one in the model file', { default_bed_type: 'My Glass' }, { default_bed_type: T }, T],
  ['a printer that says nothing (Voron, K1 Max, SV08, Kobra S1, MK4S)', {}, { model_id: 'Voron_350' }, H],
  ['no model file at all', {}, null, H],
  ['an X1 Carbon whose files say nothing', {}, { model_id: 'BL-P001' }, C],
  ['an X1 whose files say nothing', {}, { model_id: 'BL-P002' }, C],
  ['an X1E whose files say nothing', {}, { model_id: 'C13' }, C],
  ['a P1P whose files say nothing', {}, { model_id: 'C11' }, H],
  ['a U1 whose files say nothing', {}, { model_id: 'SM_U1' }, T],
].map(([why, machine, model, want]) => ({ why, machine, model, plate: want }));

const f = (cool, hot, textured, first) => Object.assign({ cool_plate_temp: cool, hot_plate_temp: hot, textured_plate_temp: textured }, first || {});
const cold = [
  ['PLA, textured', f(['35'], ['65'], ['65']), T, false],
  ['PETG, textured', f(['0'], ['80'], ['80']), T, false],
  ['PETG, cool plate: 0', f(['0'], ['80'], ['80']), C, true],
  ['ABS, cool plate: 0', f(['0'], ['90'], ['90']), C, true],
  ['PLA, cool plate: 35 is warm', f(['35'], ['65'], ['65']), C, false],
  ['a filament that wants no heat on any plate', f(['0'], ['0'], ['0']), T, false],
  ['a filament that names no plate at all', { filament_type: ['PLA'] }, T, false],
  ['this plate is missing, another is warm', { hot_plate_temp: ['60'] }, T, true],
  ['warm, but the first layer is 0', f(['35'], ['65'], ['65'], { textured_plate_temp_initial_layer: ['0'] }), T, true],
  ['warm, and the first layer too', f(['35'], ['65'], ['65'], { textured_plate_temp_initial_layer: ['65'] }), T, false],
  ['a first layer nobody can read (Bambu ASA @BBL X1 0.6 nozzle has "V")', f(['0'], ['90'], ['100'], { textured_plate_temp_initial_layer: 'V' }), T, false],
  ['two nozzle kinds, one of them 0', f(['0', '0'], ['80', '80'], ['80', '0']), T, true],
  ['a single value, not a list', { hot_plate_temp: '60' }, H, false],
  ['only the effect plate is warm', { effect_plate_temp: ['60'], hot_plate_temp: ['0'] }, H, true],
].map(([why, filament, on, want]) => ({ why, filament, plate: on, cold: want }));

for (const c of plate) if (P.plateFor(c.machine, c.model) !== c.plate) throw new Error(c.why + ': ' + P.plateFor(c.machine, c.model));
for (const c of cold) if (P.bedStaysCold(c.filament, c.plate) !== c.cold) throw new Error(c.why);
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'build-plate-vectors.json'), JSON.stringify({ keys: P.PLATES, plate, cold }, null, 2) + '\n');
