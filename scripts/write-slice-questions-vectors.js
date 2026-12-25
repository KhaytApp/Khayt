'use strict';
/**
 * test/fixtures/slice-questions-vectors.json, shared with the Mac: what Slice & print asks a person, and what
 * the answer does (Dev Hub, Dec 24 2026; Figma 438:169).
 *   nozzles    the sizes to choose from when nobody knows the nozzle, null when Khayt doesn't ask
 *   materials  the materials to choose from when nobody names one, from the presets that fit (filamentChoices)
 *   lists      one list per head without a preset, and which choices need the person's yes
 *   holds      the same lists where the printer says what its heads hold: { preset: what is there } for each choice
 *              the send checks would stop, shown and not to be chosen
 *   yes        whether a yes ({ job, chosen }: the materials it was shown for) is one to this pair
 *   said       what the heads hold with a person's answer for the ones that say nothing ({ slot: material })
 *   cleaned    the same answer as it comes from the window, before `said`: { slot: material } with each material's type,
 *              from `catalogue` (filament-catalog withMaterial); null when it is no answer at all
 *   needs      what each head is sliced with: { heads } from forSlice, or { verdict } / { ask }
 *   config     the nozzle Klipper's own settings name (a hint beside the question)
 * Run: node scripts/write-slice-questions-vectors.js
 */
const fs = require('fs');
const path = require('path');
const P = require('../lib/slicer-presets.js');
const H = require('../lib/head-map.js');
const M = require('../lib/moonraker.js');
const F = require('../lib/filament-catalog.js');
const { memIo } = require('./write-filament-for-head-vectors.js');

const sized = (model, ...sizes) => Object.fromEntries(sizes.map((n) => [`app/profiles/Zed/machine/${model} ${n} nozzle.json`, { type: 'machine', name: `${model} ${n} nozzle`, printer_model: model, nozzle_diameter: [String(n)] }]));
const nozzles = [
  ['0.4 first, then by size', sized('K1', 0.8, 0.2, 0.4, 0.6), { jobPrinter: 'K1' }, [0.4, 0.2, 0.6, 0.8]],
  ['a model without a 0.4', sized('K1', 0.6, 0.5), { jobPrinter: 'K1' }, [0.5, 0.6]],
  ['the size is known: no question', sized('K1', 0.4, 0.6), { jobPrinter: 'K1', nozzle: 0.6 }, null],
  ['two sizes that differ: a correction, no question', sized('K1', 0.4, 0.6), { jobPrinter: 'K1', nozzleDiffers: [0.4, 0.6] }, null],
  ['a printer only a project names: nothing to keep an answer on', sized('K1', 0.4, 0.6), { projectConfig: { printer_model: 'K1' } }, null],
  ['no profile of that model', sized('K1', 0.4), { jobPrinter: 'K2' }, null],
].map(([why, files, from, want]) => ({ why, files, from, want }));

const c = (name, material, more) => Object.assign({ name, material, nozzle: 220, bed: 60, cold: false, fast: false, general: false }, more);
const shelf = [c('Zed PLA', 'PLA'), c('Zed PETG', 'PETG', { nozzle: 255, bed: 80 }), c('My ABS', 'ABS', { cold: true })];
const materials = [
  ['the usual ones first, each once', [c('b', 'PA6-CF'), c('c', 'TPU'), c('d', 'PETG'), c('e', 'PLA'), c('f', 'PLA'), c('g', 'ASA'), c('h', 'PCTG')], ['PLA', 'PETG', 'ASA', 'TPU', 'PA6-CF', 'PCTG']],
  ['not one whose bed would stay cold', shelf, ['PLA', 'PETG']],
  ['a support material is no answer', [c('Zed Support For PLA', 'PLA'), c('Zed PETG', 'PETG')], ['PETG']],
  ['nor one Khayt can\'t read', [c('x', 'Moonstuff')], []],
].map(([why, choices, want]) => ({ why, choices, want }));

const lists = [
  ['another material needs a yes, the same one doesn\'t', shelf, [{ slot: 0, material: 'PETG' }], [['Zed PLA', 'My ABS']]],
  ['a material Khayt can\'t read: no yes to ask for', shelf, [{ slot: 3, material: 'Moonstuff' }], [[]]],
  ['one list per head', shelf, [{ slot: 1, material: 'PETG-CF' }, { slot: 3, material: 'PLA Silk' }], [['Zed PLA', 'Zed PETG', 'My ABS'], ['Zed PETG', 'My ABS']]],
  ['the job\'s own material first, another one\'s after it, each in the order they came', [c('Zed ABS', 'ABS'), c('Zed PETG', 'PETG'), c('Zed PLA', 'PLA'), c('My PETG', 'PETG')], [{ slot: 0, material: 'PETG' }], [['Zed ABS', 'Zed PLA']], [['Zed PETG', 'My PETG', 'Zed ABS', 'Zed PLA']]],
].map(([why, choices, missing, differs, order]) => Object.assign({ why, choices, missing, differs }, order ? { order } : {}));

const holds = [
  ['settings for another material than the head holds: not to be chosen', [{ slot: 0, material: 'PPS-CF' }], [{ slot: 0, hex: '#112233', material: 'ABS' }], [{ 'Zed PLA': 'ABS', 'Zed PETG': 'ABS' }]],
  ['each head by what it holds itself', [{ slot: 0, material: 'PETG' }, { slot: 1, material: 'PLA' }], [{ slot: 0, hex: '#112233', material: 'PETG HF' }, { slot: 1, hex: '#FFFFFF', material: 'PLA' }], [{ 'Zed PLA': 'PETG HF', 'My ABS': 'PETG HF' }, { 'Zed PETG': 'PLA', 'My ABS': 'PLA' }]],
  ['a material the checks can\'t name stops nothing', [{ slot: 0, material: 'PPS-CF' }], [{ slot: 0, hex: '#112233', material: 'PPS-CF' }], [{}]],
  ['a head that says nothing stops nothing', [{ slot: 0, material: 'PETG' }], [{ slot: 0, hex: '#112233', material: '' }, { slot: 1, hex: '#112233', material: 'ABS' }], [{}]],
  ['a U1 head that reports NONE', [{ slot: 0, material: 'PETG' }], [{ slot: 0, hex: '#112233', material: 'NONE' }], [{}]],
  ['a printer that reports no heads', [{ slot: 0, material: 'PETG' }], null, [{}]],
].map(([why, missing, loaded, want]) => ({ why, choices: shelf, missing, loaded, want }));

const yes = [
  ['the pair it was shown for', { job: 'PETG', chosen: 'PLA' }, 'PETG', 'PLA', true],
  ['written another way', { job: 'petg ', chosen: 'PLA' }, 'PETG', 'pla', true],
  ['the spool was changed since: the job is another material now', { job: 'PPS-CF', chosen: 'PLA' }, 'ABS', 'PLA', false],
  ['the settings by that name are for another material now', { job: 'PETG', chosen: 'PLA' }, 'PETG', 'ABS', false],
  ['a bare yes, from an older window', true, 'PETG', 'PLA', false],
  ['no yes', null, 'PETG', 'PLA', false],
  ['a yes to nothing named', { job: '', chosen: '' }, '', '', false],
  ['the text counts, not the family: PLA+ is not PLA', { job: 'PLA+', chosen: 'PETG' }, 'PLA', 'PETG', false],
  ['nor for the settings', { job: 'PETG', chosen: 'PLA Silk' }, 'PETG', 'PLA', false],
  ['half a yes', { job: 'PETG' }, 'PETG', 'PLA', false],
  ['and with nothing chosen', { job: 'PETG' }, 'PETG', '', false],
  ['numbers are no yes', { job: 1, chosen: 2 }, '1', '2', false],
].map(([why, sure, material, chosen, want]) => ({ why, sure, material, chosen, want }));
const said = [
  ['only the head it was asked about', [{ slot: 0, hex: '#112233', material: 'PLA' }, { slot: 1, hex: '#FFFFFF', material: '' }], { 1: 'PETG' }, ['PLA', 'PETG']],
  ['the printer\'s own word stands', [{ slot: 0, hex: '#112233', material: 'PLA' }], { 0: 'PETG' }, ['PLA']],
  ['a head the printer doesn\'t list isn\'t made up', [{ slot: 0, hex: '#112233', material: 'PLA' }], { 2: 'PETG' }, ['PLA']],
  ['no answer', [{ slot: 0, hex: '#112233', material: '' }], null, ['']],
  ['no material at all, null, or only spaces: the head says nothing', [{ slot: 0, hex: '#112233' }, { slot: 1, hex: '#112233', material: null }, { slot: 2, hex: '#112233', material: '  ' }], { 0: 'PLA', 1: 'PETG', 2: 'ABS' }, ['PLA', 'PETG', 'ABS']],
  ['an answer of spaces is none', [{ slot: 0, hex: '#112233', material: '' }], { 0: '  ' }, ['']],
].map(([why, loaded, answer, want]) => ({ why, loaded, said: answer, want }));

const catalogue = { filaments: [{ b: 'Zed', n: 'Velvet', m: 'PLA' }] };
const cleaned = [
  ['a name that says no type gets the catalogue\'s', { 1: 'Zed Velvet' }, { 1: 'Zed Velvet (PLA)' }],
  ['nothing, spaces, a number: no answer for that head', { 0: '', 1: '  ', 2: 5, 3: null, 4: 'PETG' }, { 4: 'PETG' }],
  ['a head that can\'t be one', { '-1': 'PLA', 1.5: 'PLA', 64: 'PLA', x: 'PLA', 63: 'PLA' }, { 63: 'PLA' }],
  ['a head is plain digits, nothing else', { '': 'PLA', ' 2': 'PLA', '3 ': 'PLA', '1e1': 'PLA', '0x10': 'PLA', '+4': 'PLA', '5.0': 'PLA', '\u0666': 'PLA', '007': 'PLA' }, { 7: 'PLA' }],
  ['a list is no answer', ['PLA'], null],
  ['no answer', null, null],
].map(([why, answer, want]) => ({ why, said: answer, want }));

const head = (slot, material, more) => Object.assign({ slot, hex: '#FFFFFF', material }, more);
const uses = (...n) => `<config><object id="1">${n.map((x) => `<metadata key="extruder" value="${x}"/>`).join('')}</object></config>`;
const stl = (loaded, more) => Object.assign({ plan: 'stl', settingsXml: null, baseSettings: uses(1), count: loaded.length, loaded }, more);
const need = (type, byHand) => Object.assign({ type, preset: '' }, byHand ? { byHand } : {});
const needs = [
  ['nobody named the material: what the head holds, never PLA', stl([head(0, 'PETG')]), { heads: [need('PETG')] }],
  ['nobody named it and another head is chosen: what that head holds, and no substitute', stl([head(0, 'PLA'), head(1, 'PETG')], { chosen: { 0: 1 } }), { heads: [null, need('PETG')], substituted: 0 }],
  ['two of them on one head: no made-up name in the refusal', { plan: 'add-config', settingsXml: uses(1, 2), baseSettings: uses(1, 2), count: 1, loaded: [head(0, 'PETG')] }, { verdict: 'slicer.head_no_head', wanted: [{ colour: '', material: '', n: 2 }] }],
  ['a preset chosen by hand goes to its head only', { plan: 'add-config', settingsXml: uses(1, 2), baseSettings: uses(1, 2), count: 2, loaded: [head(0, ''), head(1, '')], material: 'Moonstuff', byHand: { 1: 'Zed PLA' } }, { heads: [need('Moonstuff'), need('Moonstuff', 'Zed PLA')], substituted: 0 }],
  ['one head says PLA and the other is answered PETG: each prints as its own', { plan: 'add-config', settingsXml: uses(1, 2), baseSettings: uses(1, 2), count: 2, loaded: H.withSaid([head(0, 'PLA'), head(1, '')], { 1: 'PETG' }) }, { heads: [need('PLA'), need('PETG')], substituted: 0 }],
  ['neither the job nor the head says: asked', stl([head(0, '')]), { ask: 'material' }],
].map(([why, input, want]) => ({ why, in: input, want }));
const without = [
  ['a printer that reports no heads: the preset chosen by hand', { plan: 'stl', material: 'Moonstuff', byHand: { 0: 'Zed PLA' } }, [need('Moonstuff', 'Zed PLA')]],
  ['nobody says: null, and Slice & print asks', { plan: 'stl' }, null],
].map(([why, input, want]) => ({ why, in: input, want }));

const klipper = (settings) => ({ result: { status: { configfile: { settings } } } });
const config = [
  ['one head', klipper({ extruder: { nozzle_diameter: 0.6 }, heater_bed: {} }), 0.6],
  ['four alike', klipper({ extruder: { nozzle_diameter: 0.4 }, extruder1: { nozzle_diameter: 0.4 } }), 0.4],
  ['two that differ: no hint', klipper({ extruder: { nozzle_diameter: 0.4 }, extruder1: { nozzle_diameter: 0.6 } }), null],
  ['none, or nonsense', klipper({ extruder: { nozzle_diameter: 40 } }), null],
  ['no settings in the answer', { result: {} }, null],
].map(([why, reply, want]) => ({ why, reply, want }));

const io = (files) => memIo(Object.fromEntries(Object.entries(files).map(([p, v]) => [p, JSON.stringify(v)])));
const run = {
  nozzles: (x) => { const r = P.printerFor(io(x.files), { conf: '{}', bundled: 'app/profiles' }, x.from); return r.ask === 'nozzle' ? r.sizes : null; },
  materials: (x) => P.materialsOf(x.choices),
  lists: (x) => P.handLists(x.choices, x.missing).map((l) => l.choices.filter((y) => y.differs).map((y) => y.name)),
  order: (x) => P.handLists(x.choices, x.missing).map((l) => l.choices.map((y) => y.name)),
  holds: (x) => P.handLists(x.choices, x.missing, x.loaded).map((l) => Object.fromEntries(l.choices.filter((y) => y.holds).map((y) => [y.name, y.holds]))),
  yes: (x) => P.yesFor(x.sure, x.material, x.chosen),
  said: (x) => H.withSaid(x.loaded, x.said).map((h) => h.material),
  cleaned: (x) => H.cleanSaid(x.said, (m) => (typeof m === 'string' && m.trim() ? F.withMaterial(catalogue, m) : undefined)) || null,
  needs: (x) => { const r = H.forSlice(x.in); return r.ok ? { heads: r.want.filaments, substituted: r.substituted.length } : r.ask ? { ask: r.ask } : { verdict: r.verdict.key, wanted: r.verdict.wanted }; },
  without: (x) => H.needWithoutHeads(x.in),
  config: (x) => M.configNozzle(x.reply),
};
const wanted = (kind, x) => (kind === 'lists' ? x.differs : kind === 'order' ? x.order : kind === 'needs' && x.want.heads ? Object.assign({ heads: x.want.heads, substituted: x.want.substituted || 0 }) : x.want);
module.exports = { run, wanted };

if (require.main === module) {
  const V = { nozzles, materials, lists, holds, yes, said, catalogue, cleaned, needs, without, config };
  for (const kind of Object.keys(run)) for (const x of kind === 'order' ? lists.filter((l) => l.order) : V[kind]) {
    const got = JSON.stringify(run[kind](x)), want = JSON.stringify(wanted(kind, x));
    if (got !== want) throw new Error(`${kind}: ${x.why}: ${got} not ${want}`);
  }
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/slice-questions-vectors.json'), JSON.stringify(V, null, 1) + '\n');
}
