'use strict';
/**
 * lib/main/send-facts.js: what is read from a file before it goes to a printer, and the rule asked
 * again of the bytes that go (Dec 22 2026: a Bambu project sent to a U1 ran the Bambu's start code).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeZip } = require('../lib/zip-write');
const F = require('../lib/main/send-facts.js');
const S = require('../lib/send-checks.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-facts-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };
const zip = (members) => writeZip(Object.entries(members).map(([name, data]) => ({ name, data: Buffer.from(data) })));
const settings = (model, preset) => JSON.stringify({ printer_model: model, printer_settings_id: preset });
const u1 = { id: 'M', name: 'Big U1', printerModelName: 'Snapmaker U1', printerApi: { type: 'moonraker' } };
const a1 = { id: 'B', name: 'A1', printerModelName: 'Bambu Lab A1', printerApi: { type: 'bambu' } };
const U1 = '; printer_model = Snapmaker U1\nPRINT_START\nG1 X10 Y10 E1\n';

test('a G-code says its printer, and whose code it holds when that is another\'s', async () => {
  const own = await F.readFacts(put('own.gcode', U1));
  assert.deepEqual([own.ok, own.read, own.sliced, own.printerNames, own.carries], [true, true, true, ['Snapmaker U1'], null]);
  const converted = await F.readFacts(put('conv.gcode', U1 + 'M1002 gcode_claim_action : 2\n'));
  assert.deepEqual([converted.printerNames, converted.carries], [['Snapmaker U1'], 'Bambu Lab']);
  assert.equal((await F.readFacts(put('none.gcode', 'M1002 gcode_claim_action : 2\n'))).carries, null, 'it names no printer, so nothing contradicts it');
});

test('what was not read is never said to be read', async () => {
  for (const [name, data] of [['a.bgcode', 'GCDE'], ['a.nc', 'G1'], ['a.gcode.3mf', 'not a zip']]) {
    const f = await F.readFacts(put(name, data));
    assert.deepEqual([f.ok, f.read, 'printerNames' in f], [true, false, false], name);
  }
  const gone = await F.readFacts(path.join(dir, 'gone.gcode'));
  assert.deepEqual([gone.ok, gone.read], [false, false]);
  const cut = zip({ 'Metadata/plate_1.gcode': U1.repeat(200) });
  const at = cut.indexOf(Buffer.from('Metadata/plate_1.gcode')) + 30;
  cut.fill(0xff, at, at + 40);
  assert.equal((await F.readFacts(put('damaged.gcode.3mf', cut))).read, false, 'a plate that does not unpack');
});

test('a .3mf is opened: G-code or none, the project\'s printer, slice_info\'s and each plate\'s own', async () => {
  const project = await F.readFacts(put('p.3mf', zip({ 'Metadata/project_settings.config': settings('Bambu Lab A1', 'Bambu Lab A1 0.4 nozzle') })));
  assert.deepEqual([project.read, project.sliced, project.printerNames], [true, false, ['Bambu Lab A1', 'Bambu Lab A1 0.4 nozzle']]);
  const plate = '; printer_model = Bambu Lab A1\nM1002 judge_flag x\n;===== machine: A1 =====\n';
  const sliced = await F.readFacts(put('s.gcode.3mf', zip({
    'Metadata/slice_info.config': '<plate><metadata key="printer_model_id" value="N2S"/></plate>', 'Metadata/plate_1.gcode': plate })));
  assert.deepEqual([sliced.sliced, sliced.printerNames, sliced.carries], [true, ['N2S', 'Bambu Lab A1'], null]);
  assert.deepEqual(['phone', 'auto'].map((route) => { const r = S.sendRule({ route, file: S.fileOf(sliced), machine: a1 }); return [r.send, r.start]; }), [[true, true], [true, true]],
    'a phone still sends a Bambu\'s own .3mf, and starts it');
  // Converted after it was sliced: the project says the P1S, the finished plate is the A1's.
  const stale = await F.readFacts(put('c.gcode.3mf', zip({ 'Metadata/project_settings.config': settings('Bambu Lab P1S', ''), 'Metadata/plate_2.gcode': plate })));
  assert.equal(stale.carries, 'Bambu Lab A1');
});

test('the start and the END of a long plate are both read', async () => {
  const long = 'G1 X1 Y1 E1\n'.repeat(300000);
  const f = await F.readFacts(put('l.gcode.3mf', zip({ 'Metadata/plate_1.gcode': '; first\n' + long + '; printer_model = Bambu Lab A1\n' })));
  assert.deepEqual(f.printerNames, ['Bambu Lab A1']);
});

test('a long G-code read from disk says the same as its bytes', async () => {
  const text = U1 + 'G1 X1 Y1 E1\n'.repeat(Math.ceil((F.WHOLE_MAX + 1000) / 12)) + '; filament_type = PLA\n';
  const p = put('long.gcode', text);
  assert.equal((await F.readFacts(p)).mark, (await F.factsOfBytes('long.gcode', fs.readFileSync(p))).mark);
});

test('projectNames: null for a model with no settings, empty for a project that does not say or cannot be read', async () => {
  assert.equal(await F.projectNames('/x/part.stl'), null);
  assert.equal(await F.projectNames(put('plain.3mf', zip({ '3D/3dmodel.model': '<model/>' }))), null);
  assert.deepEqual(await F.projectNames(put('bad.3mf', 'nope')), []);
  assert.deepEqual(await F.projectNames(path.join(dir, 'gone.3mf')), []);
  assert.deepEqual(await F.projectNames(put('mute.3mf', zip({ 'Metadata/project_settings.config': '{}' }))), []);
  assert.deepEqual(await F.projectNames(put('broken.3mf', zip({ 'Metadata/project_settings.config': '{' }))), []);
  assert.deepEqual(await F.projectNames(put('prusa.3mf', zip({ 'Metadata/Slic3r_PE.config': '; printer_model = MK4S\n; printer_settings_id = Original Prusa MK4S\n' }))), ['MK4S', 'Original Prusa MK4S']);
});

test('asked again of the bytes that go: the window starts only what was on screen', async () => {
  const shown = await F.readFacts(put('w.gcode', U1));
  const judge = (q, bytes, start = true) => F.sendJudge(u1, 'w.gcode', q)(Buffer.from(bytes), start);
  const win = { route: 'window', checked: shown.mark };
  assert.deepEqual(await judge(win, U1), { noStart: false });
  assert.deepEqual(await judge(win, U1 + 'G1 X20\n'), { noStart: true }, 'sliced again while the checks were open');
  assert.deepEqual(await judge({ route: 'window' }, U1), { noStart: true }, 'nothing was checked');
  const other = '; printer_model = Bambu Lab A1\n';
  assert.deepEqual(await judge({ route: 'window', seen: true, checked: shown.mark }, other), { noStart: true }, 'a tick about another file');
  const its = (await F.factsOfBytes('w.gcode', Buffer.from(other))).mark;
  assert.deepEqual(await judge({ route: 'window', checked: its }, other), { noStart: true }, 'shown, and not ticked');
  assert.deepEqual(await judge({ route: 'window', seen: true, checked: its }, other), { noStart: false });
});

test('asked again of the bytes that go: a phone and Khayt\'s own slice are refused, never quietly left unstarted', async () => {
  const codes = async (q, text, start) => { const r = await F.sendJudge(u1, 'w.gcode', q)(Buffer.from(text), start); return r.refuse ? r.refuse.map((f) => f.code) : r; };
  assert.deepEqual(await codes({ route: 'phone' }, '; printer_model = Bambu Lab A1\n', false), ['sliced-for-other']);
  assert.deepEqual(await codes({ route: 'phone' }, 'G28\n', true), ['not-checked']);
  assert.deepEqual(await codes({ route: 'phone' }, 'G28\n', false), { noStart: true });
  assert.deepEqual(await codes({ route: 'own-slice' }, 'G28\n', true), ['not-checked']);
  assert.deepEqual(await codes({ route: 'own-slice', sure: [] }, 'G28\n', true), { noStart: false });
  assert.deepEqual(await codes({ route: 'own-slice', sure: [] }, U1 + 'M1002 judge_flag x\n', true), ['sliced-for-other']);
  // The printer is not in the book: its own file is not started either.
  assert.deepEqual(await F.sendJudge(null, 'w.gcode', { route: 'phone' })(Buffer.from(U1), true), { refuse: [] });
  assert.deepEqual(await F.sendJudge(null, 'w.gcode', { route: 'own-slice' })(Buffer.from(U1), true), { refuse: [] });
  assert.deepEqual(await F.sendJudge(null, 'w.gcode', { route: 'window', seen: true, checked: (await F.factsOfBytes('w.gcode', Buffer.from(U1))).mark })(Buffer.from(U1), true), { noStart: true });
  // A check that breaks: nothing goes where nobody looks, nothing starts anywhere.
  assert.deepEqual(await F.sendJudge(u1, 'w.gcode', { route: 'phone' })(null, false), { refuse: [] });
  assert.deepEqual(await F.sendJudge(u1, 'w.gcode', { route: 'window', seen: true })(null, true), { noStart: true });
});
