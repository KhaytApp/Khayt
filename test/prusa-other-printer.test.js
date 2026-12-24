'use strict';
/**
 * A PrusaSlicer project converted for a different Prusa. Its settings file holds the whole old
 * printer, start code included, so it is left out: only the model, its painting and its tool
 * numbers go across. All files here are made up.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { writeZip } = require('../lib/zip-write');
const { openZip } = require('../lib/zip-read');
const { analyze, convert } = require('../lib/mf-convert');
const { encodeSolidPaint, dominantState } = require('../lib/mf-mesh');
const P = require('../lib/printer-profiles');
const vectors = require('./fixtures/prusa-settings-vectors.json');

const paint = (states) => '<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>'
  + '<vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices><triangles>'
  + states.map((s) => `<triangle v1="0" v2="1" v3="2" slic3rpe:mmu_segmentation="${encodeSolidPaint(s)}"/>`).join('')
  + '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>';
const START = 'M862.3 P "[printer_model]" ; printer model check\\nG28 W ; home\\nG80 ; OLD PRINTER LEVELLING';
const cfg = (over = {}) => Object.entries({
  printer_model: 'MK3SMMU2S', printer_settings_id: 'Original Prusa i3 MK3S & MK3S+ MMU2S Single', printer_notes: 'PRINTER_VENDOR_PRUSA3D\\nPRINTER_MODEL_MK3\\n',
  start_gcode: START, nozzle_diameter: '0.4,0.4', filament_colour: '#FF0000;#00FF00', extruder_colour: '#FF0000;#00FF00', filament_type: 'PLA;PETG', ...over,
}).map(([k, v]) => `; ${k} = ${v}`).join('\n') + '\n';
const RANGES = '<objects><object id="1"><range min_z="0" max_z="5"><option opt_key="extruder">2</option><option opt_key="fill_density">80%</option><option opt_key="layer_height">0.1</option></range></object></objects>';
const project = (over) => writeZip([
  { name: '3D/3dmodel.model', data: paint([1, 2]) },
  { name: 'Metadata/Slic3r_PE.config', data: cfg(over) },
  { name: 'Metadata/Slic3r_PE_model.config', data: '<config><object id="1"><metadata type="object" key="extruder" value="2"/></object></config>' },
  { name: 'Metadata/Prusa_Slicer_layer_config_ranges.xml', data: RANGES },
  { name: 'Metadata/Prusa_Slicer_wipe_tower_information.xml', data: '<wipe_tower position_x="1" position_y="2" rotation_deg="0"/>' },
]);
const text = (r, n) => { const f = openZip(r.buffer).file(n); return f == null ? null : f.toString('utf8'); };
const states = (r) => [...text(r, '3D/3dmodel.model').matchAll(/mmu_segmentation="([0-9A-Fa-f]+)"/g)].map((m) => dominantState(m[1]));
const PRUSA = P.PROFILES.filter((p) => p.flavour === 'prusa');

test('for every other Prusa the old settings and tower are left out, and the maker is told', () => {
  for (const target of PRUSA.filter((p) => p.printerModel !== 'MK3SMMU2S')) {
    const r = convert(project(), { targetId: target.id });
    assert.equal(r.ok, true, `${target.id}: ${r.error}`);
    assert.equal(text(r, 'Metadata/Slic3r_PE.config'), null, target.id);
    assert.equal(text(r, 'Metadata/Prusa_Slicer_wipe_tower_information.xml'), null, target.id);
    assert.ok(!r.buffer.includes('OLD PRINTER'), target.id);
    assert.deepEqual(r.report.notices.map((n) => n.code), ['prusa_pick_first', 'prusa_layout'], target.id);
    assert.deepEqual(r.report.notices[0].vars, { t: target.name });
    for (const n of r.report.notices) assert.ok(r.report.warnings.includes(n.text), 'the same words in English');
    assert.equal(r.report.verified, true, target.id);
  }
});

test('the shape, painting and tool numbers stay; a height range keeps its filament and layer height only', () => {
  const r = convert(project(), { targetId: 'prusa-xl-5t' });
  assert.deepEqual(states(r), [1, 2]);
  assert.match(text(r, 'Metadata/Slic3r_PE_model.config'), /key="extruder" value="2"/);
  const ranges = text(r, 'Metadata/Prusa_Slicer_layer_config_ranges.xml');
  assert.match(ranges, /opt_key="extruder">2</);
  assert.match(ranges, /opt_key="layer_height">0\.1</);
  assert.doesNotMatch(ranges, /fill_density/);
});

test('a colour moved to another tool moves everywhere, also to a tool the file never had', () => {
  const r = convert(project(), { targetId: 'prusa-xl-5t', slotMap: [4, 0], growToSlots: 5, spoolStrict: true });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(states(r), [5, 1]);
  assert.match(text(r, 'Metadata/Slic3r_PE_model.config'), /key="extruder" value="1"/);
  assert.match(text(r, 'Metadata/Prusa_Slicer_layer_config_ranges.xml'), /opt_key="extruder">1</);
  const past = convert(project(), { targetId: 'prusa-xl-2t', slotMap: [4, 0] });
  assert.deepEqual(states(past), [1, 2], 'never past the printer\'s own tools');
});

test('the same printer keeps its own settings', () => {
  const r = convert(project(), { targetId: 'prusa-mk3s-mmu2s' });
  assert.match(text(r, 'Metadata/Slic3r_PE.config'), /OLD PRINTER LEVELLING/);
  assert.notEqual(text(r, 'Metadata/Prusa_Slicer_wipe_tower_information.xml'), null);
  assert.deepEqual(r.report.notices, []);
});

test('a file an earlier Khayt renamed is caught: the notes still name the old printer', () => {
  const stale = project({ printer_model: 'COREONE', printer_settings_id: 'Prusa CORE One HF0.4 nozzle' });
  const r = convert(stale, { targetId: 'prusa-core-one' });
  assert.equal(text(r, 'Metadata/Slic3r_PE.config'), null);
  assert.deepEqual(r.report.notices.map((n) => n.code), ['prusa_reconvert', 'prusa_pick_first', 'prusa_layout']);
});

test('a renamed file that says nowhere whose start code it holds is not taken for this printer\'s', () => {
  const r = convert(project({ printer_model: 'MK4S', printer_settings_id: 'My printer', printer_notes: '' }), { targetId: 'prusa-mk4s' });
  assert.equal(text(r, 'Metadata/Slic3r_PE.config'), null);
  assert.equal(r.report.notices[0].code, 'prusa_reconvert');
});

test('after converting, the notices stay on screen until they are closed', () => {
  const at = (f) => fs.readFileSync(path.join(__dirname, '../renderer', f), 'utf8');
  assert.match(at('converter.js'), /rest\.map\(noticeText\)\.join\([^)]*\), \{ sticky: true \}/);
  const toast = /^function toast\([\s\S]*?^}/m.exec(at('shell.js'))[0];
  const made = [];
  const node = () => { const n = { dataset: {}, style: {}, kids: [], cls: new Set(), appendChild: (k) => n.kids.push(k), addEventListener: (_e, f) => { n.click = f; }, remove: () => { n.gone = true; }, classList: { add: (k) => n.cls.add(k) } }; return n; };
  const box = { appendChild: (n) => made.push(n), querySelectorAll: (q) => made.filter((n) => !n.gone && n.cls.has('sticky') === (q === '.toast.sticky')) };
  let timers = 0;
  const show = new Function('$', 't', 'document', 'setTimeout', `${toast}; return toast;`)(() => box, (k) => k, { createElement: node }, () => { timers++; });
  show('first pick the printer', 'warning', 5200, { sticky: true });
  assert.equal(timers, 0, 'nothing takes it away');
  for (let i = 0; i < 9; i++) show('note ' + i);
  assert.equal(made[0].gone, undefined, 'other notes do not push it out');
  show('first pick the printer', 'warning', 5200, { sticky: true });
  assert.equal(made.filter((n) => !n.gone && n.cls.has('sticky')).length, 1, 'said once');
  made.at(-1).kids[0].click();
  assert.equal(made.at(-1).gone, true);
});

test('a custom Prusa printer follows the same rule', () => {
  const custom = { id: 'mine', name: 'My Prusa', flavour: 'prusa', maxColors: 1, bed: { x: 250, y: 210, z: 220 }, nozzle: 0.4, printerModel: 'MINE' };
  const r = convert(project(), { targetId: 'mine', targetProfile: custom });
  assert.equal(text(r, 'Metadata/Slic3r_PE.config'), null);
  assert.equal(r.report.notices[0].vars.t, 'My Prusa');
});

test('the message before converting is the message after it', () => {
  const buf = project();
  for (const target of PRUSA) {
    assert.deepEqual(P.prusaNotices(analyze(buf).prusa, target), convert(buf, { targetId: target.id }).report.notices, target.id);
  }
});

test('the bare start code PrusaSlicer writes by itself is not a start code', () => {
  assert.equal(analyze(project({ start_gcode: 'G28 ; home all axes\\nG1 Z5 F5000 ; lift nozzle\\n' })).prusa.hasStart, false);
  assert.equal(analyze(project()).prusa.hasStart, true);
});

test('the vectors are what the rule gives today', () => {
  assert.deepEqual(vectors, JSON.parse(JSON.stringify(require('../scripts/write-prusa-settings-vectors').out)));
  for (const c of vectors.cases) assert.deepEqual(P.prusaNotices(c.facts, P.getProfile(c.targetId)), c.notices, c.name);
});

test('every notice has its words in all nine languages, with the printer named', () => {
  const dir = path.join(__dirname, '../renderer/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && /conv\.prusa_cannot/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.equal(files.length, 9);
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const k of ['prusa_reconvert', 'prusa_pick_first', 'prusa_layout', 'prusa_batch_note']) assert.ok(src.includes(`"conv.${k}": "`), `${f} ${k}`);
    assert.match(/"conv\.prusa_pick_first": (".*"),/.exec(src)[1], /\{t\}/, f);
  }
});

test('the converter shows them before saving, after one file, after a split and after a batch', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/converter.js'), 'utf8');
  assert.match(src, /\$\{prusaNote\}\$\{prusaNoticesHtml\(a, target\)\}/);
  assert.match(src, /sayConverted\(rep\);/);
  assert.match(src, /sayConverted\(\{ notices:/);
  assert.match(src, /noticesHtml\(\[\.\.\.said\.values\(\)\]\)/);
});

test('"you can continue" is the last thing said after a conversion, below every warning', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/converter.js'), 'utf8');
  const at = src.indexOf('  function sayConverted(rep) {');
  const said = [];
  const box = { _bdr: false, noticeText: (n) => n.code, toast: (text, kind) => said.push([text, kind]) };
  require('node:vm').runInNewContext(src.slice(at, src.indexOf('\n  }\n', at) + 4) + `
    sayConverted({ notices: [{ code: 'own_gcode', text: 'Own.' }, { code: 'gcode_expected', text: 'Go on.' }], warnings: ['Too hot.', 'Own.', 'Go on.', 'Five colours.'] });`, box);
  assert.deepEqual(said, [['\u26a0 own_gcode', 'warning'], ['\u26a0 Too hot.', 'warning'], ['\u26a0 Five colours.', 'warning'], ['gcode_expected', 'info']]);
});
