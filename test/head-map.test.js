'use strict';
// lib/head-map.js and lib/gcode-thumbnail.js — P0, Nov 29 2026: a U1 job was
// sliced for ONE filament on T0 while head 1 (T0) was empty; it paused at 0.1%
// on "e0 filament runout", with no picture anywhere.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../lib/head-map.js');
const T = require('../lib/gcode-thumbnail.js');
const P = require('../lib/slicer-presets.js');

// Turki's U1 as read on Nov 29 (GETs only): heads 0 and 3 empty, 1 black PLA
// SnapSpeed, 2 brown PLA. The config still remembers colours for the empty ones.
const PTC = {
  filament_color_rgba: ['0078BFFF', '080A0DFF', '6F4C2FFF', 'FFFFFFFF'],
  filament_type: ['PLA', 'PLA', 'PLA', 'PLA'],
  filament_sub_type: ['', 'SnapSpeed', '', ''],
};
const SENSORS = {
  'filament_motion_sensor e0_filament': { filament_detected: false },
  'filament_motion_sensor e1_filament': { filament_detected: true },
  'filament_motion_sensor e2_filament': { filament_detected: true },
  'filament_motion_sensor e3_filament': { filament_detected: false },
};
const U1 = H.fromU1(PTC, SENSORS);

test('a head the sensor reports run out is marked, and never chosen even when its remembered colour matches', () => {
  assert.deepEqual(U1.filter((h) => h.runout).map((h) => h.slot), [0, 3]);
  const m = H.mapToHeads([{ index: 0, type: 'PLA', colour: '#0078BF' }], U1);
  assert.equal(m.ok, true);
  assert.notEqual(m.assign[0].head, 0, 'the empty head 0 remembers this very blue');
  assert.ok([1, 2].includes(m.assign[0].head));
  assert.equal(m.problems[0].code, 'colour-far', 'blue on a black or brown head is flagged');
});

test('a switched-off sensor, or one that is not a filament sensor, says nothing about a head', () => {
  const heads = H.fromU1(PTC, {
    'filament_motion_sensor e0_filament': { filament_detected: false, enabled: false },
    'filament_entangle_detect e1_filament': { filament_detected: false },
    'filament_motion_sensor e2_filament': { filament_detected: true, enabled: true },
  });
  assert.deepEqual(heads.filter((h) => h.runout).map((h) => h.slot), []);
});

test('the Big U1 job: its one PLA leaves T0 for a loaded head', () => {
  const m = H.mapToHeads([{ index: 0, type: 'PLA', colour: '#080A0D' }], U1);
  assert.deepEqual(m.assign, [{ index: 0, head: 1, deltaE: 0 }]);
  assert.deepEqual(m.problems, []);
});

test('PLA and "PLA SnapSpeed" are one family; PETG is not', () => {
  assert.equal(H.mapToHeads([{ index: 0, type: 'PLA', colour: '#080A0D' }], U1).assign[0].head, 1);
  const petg = H.mapToHeads([{ index: 0, type: 'PETG', colour: '#080A0D' }], U1);
  assert.equal(petg.ok, false);
  assert.deepEqual(petg.problems, [{ index: 0, code: 'no-type' }]);
});

test('more filaments than loaded heads: the most are placed, the rest refused', () => {
  const m = H.mapToHeads([
    { index: 0, type: 'PLA', colour: '#080A0D' },
    { index: 1, type: 'PLA', colour: '#6F4C2F' },
    { index: 2, type: 'PLA', colour: '#FFFFFF' },
  ], U1);
  assert.equal(m.ok, false);
  assert.deepEqual(m.assign.map((a) => [a.index, a.head]), [[0, 1], [1, 2]]);
  assert.deepEqual(m.problems.filter((p) => p.code === 'no-head').map((p) => p.index), [2]);
});

test('the same colour loaded twice: a filament stays on its own head number when it can', () => {
  const twice = [{ slot: 0, hex: '#111111', material: 'PLA' }, { slot: 1, hex: '#111111', material: 'PLA' }];
  assert.equal(H.mapToHeads([{ index: 1, type: 'PLA', colour: '#111111' }], twice).assign[0].head, 1);
  assert.equal(H.mapToHeads([{ index: 0, type: 'PLA', colour: '#111111' }], twice).assign[0].head, 0);
  const both = H.mapToHeads([{ index: 0, type: 'PLA', colour: '#111111' }, { index: 1, type: 'PLA', colour: '#111111' }], twice);
  assert.deepEqual(both.assign.map((a) => a.head), [0, 1]);
});

test('a project\'s filaments, and only the ones its plate prints with', () => {
  const config = { filament_type: ['PLA', 'PETG'], filament_colour: ['#0078BF', '#FFFFFF'],
    filament_settings_id: ['Generic PLA', 'Generic PETG'] };
  assert.deepEqual(H.projectFilaments(config), [
    { index: 0, type: 'PLA', colour: '#0078BF', preset: 'Generic PLA' },
    { index: 1, type: 'PETG', colour: '#FFFFFF', preset: 'Generic PETG' },
  ]);
  assert.deepEqual(H.usedFilaments('<metadata key="extruder" value="2"/>'), [1]);
  assert.deepEqual(H.usedFilaments('<config></config>'), [0], 'nothing said: the first filament');
});

test('the objects move onto their heads; a painted model is refused unless nothing moves', () => {
  const xml = '<object id="2"><metadata key="extruder" value="1"/><part id="1"><metadata key="extruder" value="1"/></part></object>';
  const moved = H.remapExtruders(xml, [{ index: 0, head: 1 }]);
  assert.equal(moved.ok, true);
  assert.equal(moved.xml.match(/value="2"/g).length, 2);
  assert.deepEqual(H.remapExtruders(xml, [{ index: 0, head: 1 }], { painted: true }), { ok: false, code: 'painted' });
  assert.equal(H.remapExtruders(xml, [{ index: 0, head: 0 }], { painted: true }).ok, true);
  assert.deepEqual(H.slots([{ index: 0, head: 1 }], 4), [null, 0, null, null]);
});

test('one filament preset per head slot, joined in slot order, with each slot\'s colour', () => {
  const machine = { name: 'U1', nozzle_diameter: ['0.4', '0.4', '0.4', '0.4'] };
  const print = { name: '0.20mm Standard' };
  const pla = { name: 'Generic PLA', filament_type: ['PLA'], nozzle_temperature: ['220'], filament_colour: ['#FFFFFF'] };
  const petg = { name: 'Generic PETG', filament_type: ['PETG'], nozzle_temperature: ['240'], filament_colour: ['#FFFFFF'] };
  const out = JSON.parse(P.projectSettingsJson(machine, print, [pla, petg, pla, pla],
    { colours: ['#111111', '#0078BF', '#6F4C2F', '#FFFFFF'] }));
  assert.deepEqual(out.filament_settings_id, ['Generic PLA', 'Generic PETG', 'Generic PLA', 'Generic PLA']);
  assert.deepEqual(out.filament_type, ['PLA', 'PETG', 'PLA', 'PLA']);
  assert.deepEqual(out.nozzle_temperature, ['220', '240', '220', '220']);
  assert.deepEqual(out.filament_colour, ['#111111', '#0078BF', '#6F4C2F', '#FFFFFF']);
  // One preset, as before.
  assert.deepEqual(JSON.parse(P.projectSettingsJson(machine, print, pla)).filament_settings_id, ['Generic PLA']);
});

test('the picture block: the sizes asked for, after the header, in 78-character lines', () => {
  assert.deepEqual(T.sizes('48x48/PNG, 300x300/PNG'), [{ w: 48, h: 48 }, { w: 300, h: 300 }]);
  assert.deepEqual(T.sizes('96x96, 16x16/QOI'), [{ w: 96, h: 96 }], 'QOI is not written');
  assert.equal(T.setting('; layer_height = 0.2\n; thumbnails = 48x48/PNG, 300x300/PNG\n'), '48x48/PNG, 300x300/PNG');
  const head = '; HEADER_BLOCK_START\n; generated by Snapmaker Orca\n; HEADER_BLOCK_END\n\nG28\n';
  assert.equal(T.insertAt(head), head.indexOf('; HEADER_BLOCK_END\n') + '; HEADER_BLOCK_END\n'.length,
    'just after the header block, before the blank line');
  const block = T.block([{ w: 48, h: 48, base64: 'A'.repeat(100) }]);
  assert.match(block, /^;\n; THUMBNAIL_BLOCK_START\n; thumbnail begin 48x48 100\n; A{78}\n; A{22}\n; thumbnail end\n;\n; THUMBNAIL_BLOCK_END\n/);
  assert.equal(T.has(head), false);
  assert.equal(T.has(block), true);
  // 27 characters, 28 bytes: "é" is two.
  assert.equal(T.insertAt('; héllo\n; HEADER_BLOCK_END\n'), 28, 'a byte offset, not characters');
  assert.equal(T.insertAt('G28\n'), 0);
});

test('the verdict STOPS on every problem, colour-far included (Turki, Nov 29), and says it in words', () => {
  require('../renderer/locales/en.js');
  const en = globalThis.KhaytLocales.en;
  const t = (key, p) => String(en[key] || key).replace(/\{(\w+)\}/g, (_, k) => (p && p[k] !== undefined ? p[k] : ''));
  const blue = [{ index: 0, type: 'PLA', colour: '#0078BF' }];
  const v = H.verdict(H.mapToHeads(blue, U1), { filaments: blue, loaded: U1 });
  assert.equal(v.ok, false);
  assert.equal(v.key, 'slicer.head_colour_far');
  const said = H.say(v, t, 'en', 'Lava');
  assert.doesNotMatch(said, /#[0-9A-F]{6}/i, 'never a hex');
  assert.equal(said, 'This job is Blue PLA, and Lava has Black PLA SnapSpeed in head 2, Brown PLA in head 3. '
    + 'Load Blue PLA in a head, then send again.');
  const black = [{ index: 0, type: 'PLA', colour: '#080A0D' }];
  assert.deepEqual(H.verdict(H.mapToHeads(black, U1), { filaments: black, loaded: U1 }), { ok: true });
  assert.equal(H.verdict(null, { filaments: black, loaded: [] }).key, 'slicer.head_unknown', 'a printer that said nothing is not sent to T0 blind');
  assert.equal(H.verdict(null, { filaments: black, loaded: U1, painted: true }).key, 'slicer.head_painted');
  const petg = [{ index: 0, type: 'PETG', colour: '#FFFFFF' }];
  assert.equal(H.verdict(H.mapToHeads(petg, U1), { filaments: petg, loaded: U1 }).key, 'slicer.head_no_type');
  // Every key the verdict can name has words in all nine languages.
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require('../renderer/locales/' + lang + '.js');
    for (const k of ['unknown', 'painted', 'no_type', 'no_head', 'colour_far', 'spool', 'in']) {
      assert.ok(globalThis.KhaytLocales[lang]['slicer.head_' + k], lang + ' slicer.head_' + k);
    }
  }
});
