'use strict';
// lib/head-map.js check / forSlice / target: the head question before a slice,
// as both apps ask it (P0, Nov 29: the Big U1 job went to an empty T0).
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../lib/head-map');
const SP = require('../lib/slicer-project');

// The Big U1 as it was: head 1 (T0) run out, black and brown PLA in heads 2 and 3, head 4 empty.
const U1 = [
  { slot: 0, hex: '#FFFFFF', material: 'PLA', runout: true },
  { slot: 1, hex: '#000000', material: 'PLA SnapSpeed' },
  { slot: 2, hex: '#6B3E26', material: 'PLA' },
];
const settings = (ext) => `<config>\n  <object id="1">\n    <metadata key="extruder" value="${ext}"/>\n  </object>\n</config>\n`;

test('check: a black PLA job on the Big U1 goes to head 2 (T1), never the run-out T0', () => {
  const c = H.check([{ index: 0, type: 'PLA', colour: '#000000' }], U1);
  assert.equal(c.ok, true);
  assert.deepEqual(c.map.assign.map((a) => [a.index, a.head]), [[0, 1]]);
});

test('check: a blue job is refused as colour-far (Turki: a far colour stops the send)', () => {
  const c = H.check([{ index: 0, type: 'PLA', colour: '#1E5BD8' }], U1);
  assert.equal(c.ok, false);
  assert.equal(c.verdict.key, 'slicer.head_colour_far');
  assert.deepEqual(c.verdict.heads.map((h) => h.head), [2, 3], 'only live heads are listed, numbered from 1');
});

test('check: PETG with only PLA loaded is no-type; no live head at all is head_unknown, not mapped', () => {
  assert.equal(H.check([{ index: 0, type: 'PETG', colour: '#000000' }], U1).verdict.key, 'slicer.head_no_type');
  const none = H.check([{ index: 0, type: 'PLA' }], [{ slot: 0, hex: '#000000', material: 'PLA', runout: true }]);
  assert.equal(none.ok, false);
  assert.equal(none.map, null);
  assert.equal(none.verdict.key, 'slicer.head_unknown');
});

test('check: a painted model is refused only when it would MOVE', () => {
  const stays = H.check([{ index: 1, type: 'PLA', colour: '#000000' }], U1, { painted: true });
  assert.equal(stays.ok, true, 'filament 2 is already on head 2: prints as painted');
  const moves = H.check([{ index: 0, type: 'PLA', colour: '#000000' }], U1, { painted: true });
  assert.equal(moves.ok, false);
  assert.equal(moves.verdict.key, 'slicer.head_painted');
});

test('forSlice: an STL for the Big U1 is one filament of the job\'s material, moved to head 2 with that head\'s colour', () => {
  const r = H.forSlice({ plan: 'stl', settingsXml: null, baseSettings: SP.modelSettingsXml(['1']),
    loaded: U1, count: 4, material: 'PLA' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.want.filaments, [null, { type: 'PLA', preset: '' }, null, null], 'one preset slot per head, the filament on head 2');
  assert.deepEqual(r.colours, ['#FFFFFF', '#000000', '#6B3E26', '#FFFFFF'], 'an empty slot says the loaded colour, or white');
  assert.match(r.modelSettings, /key="extruder" value="2"/);
  assert.doesNotMatch(r.modelSettings, /value="1"/);
});

test('forSlice: a foreign project keeps its own filaments, only those the plate uses', () => {
  const projectConfig = { filament_type: ['PLA', 'PLA'], filament_colour: ['#FF0000', '#6B3E26'], filament_settings_id: ['Red', 'Brown'] };
  const r = H.forSlice({ plan: 'replace-config', projectConfig, settingsXml: settings(2), baseSettings: settings(2), loaded: U1, count: 4 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.want.filaments, [null, null, { type: 'PLA', preset: 'Brown' }, null], 'the unused red one does not stop it');
  assert.equal(r.colours[2], '#6B3E26');
  assert.match(r.modelSettings, /value="3"/, 'filament 2 (extruder 2) is on head 3 already');
});

test('forSlice: refused → the verdict, nothing to slice; a project Khayt does not write is not its business', () => {
  const r = H.forSlice({ plan: 'stl', settingsXml: null, baseSettings: SP.modelSettingsXml(['1']), loaded: U1, count: 4, material: 'PETG' });
  assert.equal(r.ok, false);
  assert.equal(r.verdict.key, 'slicer.head_no_type');
  assert.equal(H.forSlice({ plan: 'as-is', loaded: U1 }), null);
});

test('target: a one-head printer that reports nothing is sliced as before; a U1 is not', () => {
  assert.equal(H.target({ loaded: [], heads: null }), null);
  assert.equal(H.target({}), null);
  assert.deepEqual(H.target({ loaded: [], heads: 4 }), { loaded: [], count: 4 }, 'four heads that report nothing: head_unknown, not a blind T0');
  assert.equal(H.target({ loaded: U1, heads: null }).count, 3);
  assert.equal(H.target({ loaded: U1, heads: 4 }).count, 4);
});
