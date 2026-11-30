'use strict';
// The Slice & print choice sheet's rule (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 143:151,
// signed off by Turki, Nov 30): a substitute may be ANY loaded head; a swap is for
// this send unless "Use for this job too" saves it to the job (substitutes).
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../lib/head-map');
const SP = require('../lib/slicer-project');

// The Big U1 as it was: head 1 White PLA, head 2 Black PLA SnapSpeed, head 3 Brown PLA, head 4 run out.
const U1 = [
  { slot: 0, hex: '#FFFFFF', material: 'PLA' },
  { slot: 1, hex: '#080A0D', material: 'PLA SnapSpeed' },
  { slot: 2, hex: '#6F4C2F', material: 'PLA' },
  { slot: 3, hex: '#FFFFFF', material: 'PLA', runout: true },
];
const project = (colours, types) => ({ filament_type: types || colours.map(() => 'PLA'), filament_colour: colours, filament_settings_id: colours.map(() => 'Generic PLA') });
const settings = (...exts) => `<config>\n${exts.map((e, i) => `  <object id="${i + 1}">\n    <metadata key="extruder" value="${e}"/>\n  </object>\n`).join('')}</config>\n`;
const blueJob = (extra) => Object.assign({ plan: 'replace-config', projectConfig: project(['#1E5BD8']), settingsXml: settings(1), baseSettings: settings(1), loaded: U1, count: 4 }, extra);

test('the proposal: Blue PLA has no head (colour far), the live heads are offered, the verdict to say', () => {
  const p = H.proposal(blueJob());
  assert.equal(p.ok, false);
  assert.equal(p.verdict.key, 'slicer.head_colour_far');
  assert.deepEqual(p.heads.map((h) => h.slot), [0, 1, 2], 'the run-out head is not offered');
  assert.equal(p.filaments[0].colour, '#1E5BD8');
});

test('no choice: blue still stops the send (the sheet\'s blocked state)', () => {
  assert.equal(H.forSlice(blueJob()).ok, false);
});

test('a substitute chosen on purpose: Blue onto head 2 → sliced as head 2 holds it (its material\'s preset, its colour)', () => {
  const r = H.forSlice(blueJob({ chosen: { 0: 1 } }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.map.assign, [{ index: 0, head: 1, deltaE: null }]);
  assert.deepEqual(r.want.filaments[1], { type: 'PLA SnapSpeed', preset: '' });
  assert.equal(r.colours[1], '#080A0D');
  assert.match(r.modelSettings, /value="2"/, 'the object is on head 2');
  assert.deepEqual(r.substituted, [{ index: 0, head: 1, from: { type: 'PLA', colour: '#1E5BD8' }, to: { material: 'PLA SnapSpeed', colour: '#080A0D' } }]);
});

test('ANY loaded head, any material (Turki): a PETG job onto a PLA head is allowed, and sliced as PLA', () => {
  const r = H.forSlice(blueJob({ projectConfig: project(['#000000'], ['PETG']), chosen: { 0: 2 } }));
  assert.equal(r.ok, true);
  assert.equal(r.want.filaments[2].type, 'PLA', 'the head\'s material, so the temperatures are PLA\'s');
});

test('a problem the shop did not answer still stops it; an answered one does not', () => {
  const two = { projectConfig: project(['#1E5BD8', '#6F4C2F']), settingsXml: settings(1, 2), baseSettings: settings(1, 2) };
  assert.equal(H.forSlice(blueJob(Object.assign({}, two, { chosen: { 1: 2 } }))).ok, false, 'blue unanswered');
  const r = H.forSlice(blueJob(Object.assign({}, two, { chosen: { 0: 1 } })));
  assert.equal(r.ok, true, 'blue answered; brown kept its own head');
  assert.deepEqual(r.map.assign.map((a) => [a.index, a.head]), [[0, 1], [1, 2]]);
  assert.equal(r.substituted.length, 1);
});

test('an empty / run-out head cannot be chosen, nor one head for two filaments', () => {
  assert.equal(H.forSlice(blueJob({ chosen: { 0: 3 } })).ok, false, 'head 4 is run out');
  assert.equal(H.forSlice(blueJob({ chosen: { 0: 9 } })).ok, false, 'no such head');
  const two = { projectConfig: project(['#1E5BD8', '#6F4C2F']), settingsXml: settings(1, 2), baseSettings: settings(1, 2) };
  assert.equal(H.forSlice(blueJob(Object.assign({}, two, { chosen: { 0: 2 } }))).ok, false, 'brown is already on head 3');
});

test('a painted model is not moved by a choice either', () => {
  const r = H.forSlice(blueJob({ painted: true, chosen: { 0: 1 } }));
  assert.equal(r.ok, false);
  assert.equal(r.verdict.key, 'slicer.head_painted');
});

test('"Use for this job too": the job\'s saved substitute is the filament\'s own next time, so it maps by itself', () => {
  const saved = [{ index: 0, from: { type: 'PLA', colour: '#1E5BD8' }, type: 'PLA SnapSpeed', colour: '#080A0D' }];
  const r = H.forSlice(blueJob({ substitutes: saved }));
  assert.equal(r.ok, true, 'no choice needed now');
  assert.deepEqual(r.map.assign.map((a) => [a.index, a.head]), [[0, 1]]);
  assert.equal(H.filamentsFor(blueJob({ substitutes: saved }))[0].substituted, true);
  // Chosen again on the sheet over a saved swap: the line still names the FILE's filament.
  const again = H.forSlice(blueJob({ substitutes: saved, chosen: { 0: 1 } }));
  assert.deepEqual(again.substituted[0].from, { type: 'PLA', colour: '#1E5BD8' });
});

test('a saved substitute applies only to the filament it replaced: a re-exported project with another filament at that index ignores it', () => {
  const saved = [{ index: 0, from: { type: 'PLA', colour: '#1E5BD8' }, type: 'PLA SnapSpeed', colour: '#080A0D' }];
  const other = blueJob({ projectConfig: project(['#C0392B']), substitutes: saved });
  assert.equal(H.filamentsFor(other)[0].colour, '#C0392B', 'red is not what the swap replaced');
  assert.equal(H.filamentsFor(other)[0].substituted, undefined);
  assert.equal(H.filamentsFor(blueJob({ substitutes: [{ index: 0, type: 'PLA SnapSpeed', colour: '#080A0D' }] }))[0].colour, '#1E5BD8', 'no `from`: never applied');
});
