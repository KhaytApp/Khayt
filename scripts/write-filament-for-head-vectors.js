'use strict';
/**
 * Which filament preset a slice gets, per head or for a printer without heads (Dec 24 2026), shared by the desktop and the Mac:
 * test/fixtures/filament-for-head-vectors.json.
 *   node scripts/write-filament-for-head-vectors.js
 * `filaments` are the slicer's filament presets, `last` the ones last used there, `byDefault` the printer's
 * own default, `heads` what each head needs (null: not used). The answer is a preset per head, or a refusal.
 * `kinds`: the material a name asks for ('' = Khayt doesn't know it). `without`: what a printer that
 * reports no heads is sliced with. `unsaid`: the heads whose material nobody named, which stop the slice with
 * a question. `agree`: whether a job's material may go on a loaded head.
 */
const fs = require('fs');
const path = require('path');
const P = require('../lib/slicer-presets.js');
const H = require('../lib/head-map.js');
const LC = require('../lib/loaded-colours.js');
const U1 = 'Snapmaker U1 (0.4 nozzle)', AT = 'app/profiles/Snapmaker/';
const f = (name, type, fits) => ({ name, filament_type: [type], compatible_printers: fits === undefined ? [U1] : fits });
const PLA = f('Generic PLA @U1', 'PLA'), PETG = f('Generic PETG @U1', 'PETG'), TPU = f('Generic TPU @U1', 'TPU');
const shelf = [PLA, PETG, TPU];
const need = (type, preset) => ({ type, preset: preset || '' });
const five = shelf.concat(f('Generic ABS @U1', 'ABS'), f('Generic ASA @U1', 'ASA'));
const refuse = (material) => ({ key: 'slicer.no_material_profile', params: { material, printer: U1 } });

const rows = [
  ['PETG on a head: its preset, though the printer\'s default is PLA', shelf, null, [need('PETG')], ['Generic PETG @U1']],
  ['PETG on a head: its preset, though PLA was last used', shelf, ['Generic PLA @U1'], [need('PETG')], ['Generic PETG @U1']],
  ['PLA on a head, though PETG was last used', shelf, ['Generic PETG @U1'], [need('PLA')], ['Generic PLA @U1']],
  ['the last used preset is kept when it is the head\'s material', shelf.concat(f('Shop PETG', 'PETG')), ['Shop PETG'], [need('PETG')], ['Shop PETG']],
  ['the project\'s own preset goes first', shelf.concat(f('Shop PETG', 'PETG')), ['Generic PETG @U1'], [need('PETG', 'Shop PETG')], ['Shop PETG']],
  ['a preset\'s type counts, not its name', shelf.concat(f('PETG-like stuff @U1', 'PLA')), ['PETG-like stuff @U1'], [need('PETG')], ['Generic PETG @U1']],
  ['two heads, two materials; an unused head takes the first one\'s', shelf, null, [null, need('PETG'), need('TPU 95A'), null], ['Generic PETG @U1', 'Generic PETG @U1', 'Generic TPU @U1', 'Generic PETG @U1']],
  ['no ABS preset at all: refused, never another material\'s', shelf, ['Generic PLA @U1'], [need('ABS')], refuse('ABS')],
  ['an ABS preset for another printer: refused', shelf.concat(f('ABS @Other', 'ABS', ['Other 0.4 nozzle'])), null, [need('PLA'), need('ABS')], refuse('ABS')],
  ...['PLA', 'PETG', 'ABS', 'ASA', 'TPU'].map((m) => [`${m} on a U1 head, with all five on the shelf and PLA last used`, five, ['Generic PLA @U1'], [need(m)], [`Generic ${m} @U1`]]),
  ['a printer without heads: one filament, the job\'s material', five, ['Generic PLA @U1'], [need('PETG')], ['Generic PETG @U1']],
  ['PETG-CF is not PETG', shelf, ['Generic PETG @U1'], [need('PETG-CF')], refuse('PETG-CF')],
  ['PETG is not PETG-CF', [PLA, f('Generic PETG-CF @U1', 'PETG-CF')], ['Generic PETG-CF @U1'], [need('PETG')], refuse('PETG')],
  ['PETG-CF gets its own, though PETG was last used', shelf.concat(f('Generic PETG-CF @U1', 'PETG-CF')), ['Generic PETG @U1'], [need('PETG-CF')], ['Generic PETG-CF @U1']],
  ['PLA+ is asked for as PLA', shelf, ['Generic PETG @U1'], [need('PLA+')], ['Generic PLA @U1']],
  ['PLA Silk: the maker calls this one PLA', [PETG, f('Generic PLA Silk @U1', 'PLA')], null, [need('PLA Silk')], ['Generic PLA Silk @U1']],
  ['PLA: a preset its maker calls "PLA Silk" is not PLA', [f('Shiny @U1', 'PLA Silk')], ['Shiny @U1'], [need('PLA')], refuse('PLA')],
  ['PLA Silk: a preset its maker calls exactly that', [PLA, f('Shiny @U1', 'PLA Silk')], ['Shiny @U1'], [need('PLA Silk')], ['Shiny @U1']],
  ['a support filament is not the PLA of a part', [PLA, Object.assign(f('Generic Support For PLA @U1', 'PLA'), { filament_is_support: ['1'] })], ['Generic Support For PLA @U1'], [need('PLA')], ['Generic PLA @U1']],
  ['an unknown material is refused, whatever was last used', shelf, ['Generic PETG @U1'], [need('Moonstuff')], refuse('Moonstuff')],
  ['a project of two materials on a printer without heads', shelf, null, [need('PLA + PETG')], refuse('PLA + PETG')],
  ['no material said: the filament last used, as before', shelf, ['Generic PETG @U1'], null, ['Generic PETG @U1']],
];

const kinds = { PLA: 'PLA', 'PLA+': 'PLA', 'PLA Silk': 'PLA', 'PLA SnapSpeed': 'PLA', 'pla': 'PLA', 'PLA-CF': 'PLA-CF', 'LW-PLA': 'PLA-AERO', PETG: 'PETG', 'PETG HF': 'PETG', 'PETG-CF': 'PETG-CF',
  'PETG CF10': 'PETG-CF', 'PETG-GF': 'PETG-GF', PCTG: 'PCTG', 'PET-CF': 'PET-CF', ABS: 'ABS', 'ABS-GF': 'ABS-GF', ASA: 'ASA', 'ASA-Aero': 'ASA-AERO', TPU: 'TPU', 'TPU 95A': 'TPU', PA: 'PA', Nylon: 'PA',
  'PET-G': 'PETG', 'eSUN PET G': 'PETG', 'PET-G CF': 'PETG-CF', 'Nylon 12': 'PA', 'PA6 Nylon': 'PA6', 'Nylon PA12+CF15': 'PA12-CF', 'PLA PETG': '', 'PLA Carbon Black': 'PLA', 'PETG Glass': 'PETG', 'PLA Carbon Fibre': 'PLA-CF', 'Carbon-filled PETG': 'PETG-CF',
  'PETG Glass Fiber': 'PETG-GF', 'Support for PLA': '', 'PLA Support': '', 'PA6-CF': 'PA6-CF', 'PA 12': 'PA12', 'PAHT-CF': 'PAHT-CF', 'PPA-CF': 'PPA-CF', PC: 'PC', 'PC-ABS': '', Generic: '', Silk: '', Moonstuff: '', '': '' };

const project = { filament_type: ['PLA', 'PETG', 'PLA'], filament_colour: ['#000000', '#FFFFFF', '#FF0000'], filament_settings_id: ['A', 'B', 'C'] };
const uses = (...n) => n.map((x) => `<metadata key="extruder" value="${x}"/>`).join('');
const without = [
  ['a bare model: the job\'s material', { plan: 'stl', material: 'PETG' }, [need('PETG')]],
  ['a bare model of a job with no material: nobody says', { plan: 'stl', material: ' ' }, null],
  ['a 3MF without settings: the job\'s material', { plan: 'add-config', material: 'ABS' }, [need('ABS')]],
  ['another printer\'s project: its own filament, not the job\'s', { plan: 'replace-config', projectConfig: project, settingsXml: uses(2), material: 'ABS' }, [need('PETG', 'B')]],
  ['two filaments of one material', { plan: 'replace-config', projectConfig: project, settingsXml: uses(1, 3) }, [need('PLA', 'A')]],
  ['two materials', { plan: 'replace-config', projectConfig: project, settingsXml: uses(1, 2) }, [need('PLA + PETG')]],
  ['painted: every filament of the project may be used', { plan: 'replace-config', projectConfig: project, settingsXml: uses(1), painted: true }, [need('PLA + PETG')]],
].map(([why, input, want]) => ({ why, in: input, want }));

const head = (slot, material) => ({ slot, hex: '#FFFFFF', material });
const base = '<config><object id="1"><metadata key="extruder" value="1"/></object></config>';
const stl = (loaded, more) => Object.assign({ plan: 'stl', settingsXml: null, baseSettings: base, count: loaded.length, loaded }, more);
const unsaid = [
  ['the job names no material and the head reports none: Khayt asks', stl([head(0, '')]), [0]],
  ['the job names one', stl([head(0, '')], { material: 'PETG' }), []],
  ['the head reports one', stl([head(0, 'PLA')]), []],
  ['a head chosen by hand that reports none', stl([head(0, 'PLA'), head(1, '')], { chosen: { 0: 1 } }), [1]],
  ['a head chosen by hand that reports PETG', stl([head(0, ''), head(1, 'PETG')], { chosen: { 0: 1 } }), []],
  ['another printer\'s project says it itself', { plan: 'replace-config', projectConfig: project, settingsXml: uses(1), baseSettings: base, count: 1, loaded: [Object.assign(head(0, ''), { hex: '#000000' })] }, []],
  ['two filaments, one head reports its material', { plan: 'add-config', settingsXml: uses(1, 2), baseSettings: base, count: 2, loaded: [head(0, 'PLA'), head(1, '')] }, [1]],
].map(([why, input, want]) => ({ why, in: input, want }));
/** The heads Khayt asks about, [] when it slices. */
const asks = (c) => { const r = H.forSlice(c.in); return r.ok ? [] : r.ask === 'material' ? r.heads : r; };

const agree = [['PETG', 'PETG', true], ['PETG', 'PLA', false], ['PLA', 'PLA Silk', true], ['PETG-CF', 'PETG', false], ['PETG', 'PETG-CF', false], ['Moonstuff', 'PLA', false], ['Moonstuff', 'moonstuff', true], ['PETG', '', true]]
  .map(([job, head, ok]) => ({ job, head, ok }));
/** A job of this material and one loaded head: may it go there, or does Khayt ask? */
const agrees = (c) => H.check([{ index: 0, type: c.job, colour: '' }], [{ slot: 0, hex: '#FFFFFF', material: c.head }]).ok;

// Whole profile folders, several makers in them: `files` by path, `machine` the printer.
const K1 = 'K1 0.4 nozzle', PRINTER = { 'app/profiles/Zed/machine/K1 0.4 nozzle.json': { type: 'machine', name: K1, default_filament_profile: ['Zed PLA'] }, 'app/profiles/Zed/process/p.json': { compatible_printers: [K1] } };
const trees = [
  ['a parent of the same name in another maker\'s folder is not this preset\'s parent', Object.assign({}, PRINTER, {
    'app/profiles/Ace/filament/base.json': { filament_type: ['PLA'] },
    'app/profiles/Zed/filament/base.json': { filament_type: ['PETG'] },
    'app/profiles/Zed/filament/Zed PETG.json': { inherits: 'base', compatible_printers: [K1] },
    'app/profiles/Zed/filament/Zed PLA.json': { filament_type: ['PLA'], compatible_printers: [K1] } }), [need('PETG')], ['Zed PETG']],
  ['a preset that names no type is PLA to the slicer: not for an unknown material', Object.assign({}, PRINTER, {
    'app/profiles/Zed/filament/Zed PLA.json': { compatible_printers: [K1] } }), [need('Moonstuff')], { key: 'slicer.no_material_profile', params: { material: 'Moonstuff', printer: K1 } }],
  ['and it is taken for PLA', Object.assign({}, PRINTER, {
    'app/profiles/Zed/filament/Zed PLA.json': { compatible_printers: [K1] } }), [need('PLA')], ['Zed PLA']],
  ['the printer\'s own maker before the slicer\'s general preset', Object.assign({}, PRINTER, {
    'app/profiles/Lib/filament/Generic PETG @System.json': { filament_type: ['PETG'], compatible_printers: [] },
    'app/profiles/Lib/filament/Bambu PETG Basic @System.json': { filament_type: ['PETG'], compatible_printers: [] },
    'app/profiles/Zed/filament/Zed PETG.json': { filament_type: ['PETG'], compatible_printers: [K1] } }), [need('PETG')], ['Zed PETG']],
  ['the general preset when the maker has none: the generic one', Object.assign({}, PRINTER, {
    'app/profiles/Lib/filament/Bambu PETG Basic @System.json': { filament_type: ['PETG'], compatible_printers: [] },
    'app/profiles/Lib/filament/Generic PETG @System.json': { filament_type: ['PETG'], compatible_printers: [] } }), [need('PETG')], ['Generic PETG @System']],
].map(([why, files, heads, want]) => ({ why, files, machine: K1, heads, want }));

const memIo = (tree) => ({
  readText: (p) => { if (!(p in tree)) throw new Error('ENOENT'); return tree[p]; },
  isFile: (p) => p in tree,
  listDir: (dir) => { const out = new Set(); for (const p of Object.keys(tree)) if (p.startsWith(dir + '/')) out.add(p.slice(dir.length + 1).split('/')[0]); if (!out.size) throw new Error('ENOENT'); return [...out]; },
  join: (...xs) => xs.join('/'),
});
/** The case as choosePresets answers it: the names, or the refusal's key and variables. */
function answer(c) {
  const tree = { [`${AT}machine/${U1}.json`]: JSON.stringify({ type: 'machine', name: U1, default_filament_profile: [c.byDefault], default_print_profile: `0.20mm Standard @${U1}` }),
    [`${AT}process/0.20mm Standard @${U1}.json`]: JSON.stringify({ compatible_printers: [U1] }) };
  for (const x of c.filaments) tree[`${AT}filament/${x.name}.json`] = JSON.stringify(x);
  const conf = JSON.stringify({ presets: { machine: U1, filaments: c.last ? JSON.stringify(c.last) : null } });
  return said(P.choosePresets(memIo(tree), { conf, bundled: 'app/profiles' }, c.heads ? { filaments: c.heads } : undefined));
}
function said(r) {
  return r.ok ? (r.filaments || [r.filament]).map((x) => x.name) : { key: r.key, params: r.params };
}
const inTree = (c) => said(P.choosePresets(memIo(Object.fromEntries(Object.entries(c.files).map(([p, v]) => [p, JSON.stringify(v)]))),
  { conf: JSON.stringify({ presets: { machine: c.machine } }), bundled: 'app/profiles' }, { filaments: c.heads }));
module.exports = { answer, agrees, inTree, asks, memIo };
if (require.main === module) {
  const cases = rows.map(([why, filaments, last, heads, want]) => ({ why, filaments, last, byDefault: 'Generic PLA @U1', heads, want }));
  for (const c of cases) if (JSON.stringify(answer(c)) !== JSON.stringify(c.want)) throw new Error(c.why + ': ' + JSON.stringify(answer(c)));
  for (const c of trees) if (JSON.stringify(inTree(c)) !== JSON.stringify(c.want)) throw new Error(c.why + ': ' + JSON.stringify(inTree(c)));
  for (const [name, want] of Object.entries(kinds)) if (LC.kind(name) !== want) throw new Error(name + ': ' + LC.kind(name));
  for (const c of without) if (JSON.stringify(H.needWithoutHeads(c.in)) !== JSON.stringify(c.want)) throw new Error(c.why + ': ' + JSON.stringify(H.needWithoutHeads(c.in)));
  for (const c of unsaid) if (JSON.stringify(asks(c)) !== JSON.stringify(c.want)) throw new Error(c.why + ': ' + JSON.stringify(asks(c)));
  for (const c of agree) if (agrees(c) !== c.ok) throw new Error(JSON.stringify(c));
  fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'filament-for-head-vectors.json'), JSON.stringify({ printer: U1, cases, trees, kinds, without, unsaid, agree }, null, 2) + '\n');
}
