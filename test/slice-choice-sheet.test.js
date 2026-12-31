'use strict';
// The Slice & print choice sheet (renderer/slice-choice-sheet.js; Figma 143:151,
// signed off by Turki, Nov 30), and the send checks' substitute line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

global.KhaytColourName = require('../lib/colour-name');
global.KhaytHeadMap = require('../lib/head-map');
const Sheet = require('../renderer/slice-choice-sheet.js');
const H = require('../lib/head-map');

const U1 = [
  { slot: 0, hex: '#FFFFFF', material: 'PLA' },
  { slot: 1, hex: '#080A0D', material: 'PLA SnapSpeed' },
  { slot: 2, hex: '#6F4C2F', material: 'PLA' },
  { slot: 3, hex: '#FFFFFF', material: 'PLA', runout: true },
];
const settings = (...exts) => `<config>\n${exts.map((e, i) => `  <object id="${i + 1}">\n    <metadata key="extruder" value="${e}"/>\n  </object>\n`).join('')}</config>\n`;
const planFor = (colours) => ({
  ok: true, name: 'bracket-kit.3mf', names: { machine: 'Snapmaker U1 (0.4 nozzle)', process: '0.20mm Standard', printerFrom: 'project' },
  proposal: H.proposal({ plan: 'replace-config', projectConfig: { filament_type: colours.map(() => 'PLA'), filament_colour: colours, filament_settings_id: colours.map(() => 'Generic PLA') },
    settingsXml: settings(...colours.map((_, i) => i + 1)), loaded: U1, count: 4 }),
});

test('blue, as the Big U1 was loaded: blocked, Slice & check off, until a head is chosen', () => {
  const st = Sheet.sheetState(planFor(['#1E5BD8', '#6B3E26']), {});
  assert.equal(st.blocked, true);
  assert.equal(st.canSlice, false);
  assert.deepEqual(st.rows.map((r) => r.status), ['none', 'same']);
  assert.deepEqual(st.rows[0].options.map((o) => o.head), [0, 1, 2], 'the run-out head is not offered');
  assert.equal(st.rows[0].options.find((o) => o.head === 2).taken, true, 'brown\'s head is taken for blue');
});

test('a head chosen for blue: a SUBSTITUTE (with what it replaced), and Slice & check on', () => {
  const st = Sheet.sheetState(planFor(['#1E5BD8', '#6B3E26']), { 0: 1 });
  assert.equal(st.blocked, false);
  assert.equal(st.canSlice, true);
  assert.equal(st.rows[0].status, 'substitute');
  assert.deepEqual(st.substitutes, [{ index: 0, from: { type: 'PLA', colour: '#1E5BD8' }, type: 'PLA SnapSpeed', colour: '#080A0D' }]);
});

test('two filaments on one head: neither is placed until it is undone', () => {
  const st = Sheet.sheetState(planFor(['#1E5BD8', '#6B3E26']), { 0: 2 });
  assert.equal(st.canSlice, false);
});

test('everything maps: nothing to choose, Slice & check on; a project sliced as it is: on, no rows; a preset error: off', () => {
  assert.equal(Sheet.sheetState(planFor(['#000000']), {}).canSlice, true);
  const asIs = Sheet.sheetState({ ok: true, asIs: true }, {});
  assert.equal(asIs.canSlice, true); assert.equal(asIs.rows.length, 0);
  assert.equal(Sheet.sheetState({ ok: true, presetError: { error: 'packed' } }, {}).canSlice, false);
});

test('the send checks: a colour-far or mismatch on a head chosen on the sheet is SAID (both sides), never a stop; anything else still is', () => {
  const V = require('../renderer/send-checks-dialog.js');
  const sub = [{ index: 0, head: 1, from: { type: 'PLA', colour: '#1E5BD8' }, to: { material: 'PLA SnapSpeed', colour: '#080A0D' } }];
  const out = V.withSubstitutes([
    { code: 'colour-far', severity: 'block', slot: 2 },
    { code: 'colour-far', severity: 'block', slot: 3 },
    { code: 'head-empty', severity: 'block', slot: 2 },
  ], sub);
  assert.deepEqual(out.map((f) => [f.code, f.severity]), [['substitute', 'info'], ['colour-far', 'block'], ['head-empty', 'block']]);
  // Sliced as the head holds it, the file matches: no finding to turn, and it is still said.
  const quiet = V.withSubstitutes([{ code: 'bed-unknown', severity: 'info' }], sub);
  assert.deepEqual(quiet.map((f) => [f.code, f.severity, f.slot]), [['bed-unknown', 'info', undefined], ['substitute', 'info', 2]]);
  const rows = V.rows([out[0]], { printer: 'U1' });
  assert.equal(rows[0].kind, 'info');
});

test('wiring: the sheet opens BEFORE slicing on every Slice & print; Cancel ends it; "Use for this job too" saves with what it replaced; main\'s plan slices nothing', () => {
  const dlg = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'send-checks-dialog.js'), 'utf8');
  const fn = dlg.slice(dlg.indexOf('async function sendToPrinterChecked('), dlg.indexOf('const api = { rows'));
  assert.ok(fn.indexOf('api.slicePlan(') < fn.indexOf('api.sliceForSend('), 'the plan and the sheet come first');
  assert.match(fn, /if \(!choice\) return \{ ok: false, cancelled: true \};/);
  assert.match(fn, /if \(choice\.saveToJob && o\.order && Array\.isArray\(choice\.substitutes\) && choice\.substitutes\.length\) \{/);
  assert.match(fn, /chosen: choice && choice\.chosen, substitutes: subs, byHand, sure \}\)\);/);
  assert.match(fn, /openSendChecks\(\{ machine, facts: r\.facts, route: 'own-slice', sure, substituted: r\.substituted, objectsUnsure: r\.objectsUnsure \}\)/);
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const plan = main.slice(main.indexOf("ipcMain.handle('hub:slice-plan'"), main.indexOf("ipcMain.handle('hub:slice-for-send'"));
  assert.doesNotMatch(plan, /runSlice\(/, 'the plan slices nothing');
  assert.match(plan, /\{ planOnly: true \}/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'kanban.js'), 'utf8'), /material, order, slicer: \{ path: sl\.path, args: sl\.args \} \}\);/);
});
