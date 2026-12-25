'use strict';
/**
 * test/fixtures/filament-by-hand-vectors.json, shared with the Mac: which filament presets Khayt takes by
 * itself, and what a person may choose when it takes none (Dev Hub, Dec 24 2026).
 *   words    a preset's name → 'fast', the word that makes it special, or '' for a plain one
 *   picks    profile folders, the preset used last in the slicer (`last`), what each head or the job asks for, and the preset (or the refusal)
 *   choices  the list a person chooses from: name, material, nozzle and bed temperature
 *   confirm  the job's material, the chosen preset's → must the person confirm it once
 * Run: node scripts/write-filament-by-hand-vectors.js
 */
const fs = require('fs');
const path = require('path');
const P = require('../lib/slicer-presets.js');
const { memIo } = require('./write-filament-for-head-vectors.js');

const words = {
  'Generic PETG @U1': '', 'Bambu PLA Basic @BBL P1P': '', 'Tiertime Generic PLA @UP300 HS': '', 'MatterHackers PLA': '', 'PolyLite PLA @J1': '',
  'Bambu PLA Silk+ @BBL P1P': 'silk', 'Generic PLA Silk @U1': 'silk', 'Bambu PLA Wood @BBL A1': 'wood', 'eSUN Woodfill': 'wood', 'Bambu PLA Glow': 'glow',
  'Bambu PLA Marble': 'marble', 'Bambu PLA Metal @BBL X1C': 'metal', 'Bambu PLA Galaxy': 'galaxy', 'Bambu PETG Matte @BBL P1P 0.6 nozzle': 'matte',
  'Bambu PETG Translucent @BBL X1C': 'translucent', 'Bambu Support For PLA': 'support',
  'Elegoo PLA @Elegoo Centauri Carbon': '', 'Generic TPU 95A @U1': '', 'Generic TPU 98A': '', 'Volumic PETG Ultra': '', 'eSUN PLA+': '', 'Bambu PLA Dynamic': '',
  'Bambu PETG-CF @BBL X1C': 'cf', 'PETGCF Fast': 'cf', 'Fiberon PA6-CF20 @System': 'cf', 'Volumic PETG Ultra carbone Performance': 'cf', 'Generic ABS-GF': 'gf', 'Fiberon PETG-ESD @System': 'esd', 'Conductive PLA': 'esd',
  'Bambu ASA-Aero': 'foam', 'eSUN PLA-LW': 'foam', 'Foaming PLA': 'foam', 'Bambu PLA Tough+ @BBL A1': 'tough', 'PLA Rainbow Silk': 'silk', 'PLA Gradient': 'gradient', 'PLA Dual Color': 'gradient',
  'Bambu TPU 85A @BBL H2D': '85a', 'TPU 90 A': '90a', 'Bambu TPU for AMS @BBL A1': 'ams', 'Creality Hyper PLA @K1': 'fast', 'PLA Turbo': 'fast', 'PLA Speed': 'fast',
  'Generic PETG HF @BBL X1C': 'fast', 'Tiertime Generic PLA High Speed@300HS': 'fast', 'TwoTrees Generic HS PLA @SK1': 'fast', 'QIDI PLA Rapido @Qidi Q2': 'fast', 'Snapmaker PLA High Flow': 'fast',
};

const K = 'K1 0.4 nozzle', at = 'app/profiles/Zed/filament/', any = 'app/profiles/Lib/filament/';
const machine = (more) => ({ 'app/profiles/Zed/machine/K1 0.4 nozzle.json': Object.assign({ type: 'machine', name: K, default_bed_type: 'Textured PEI Plate' }, more), 'app/profiles/Zed/process/p.json': { compatible_printers: [K] } });
const mine = (type, more) => Object.assign({ filament_type: [type], compatible_printers: [K], nozzle_temperature: ['230'], textured_plate_temp: ['70'] }, more);
const all = (type, more) => mine(type, Object.assign({ compatible_printers: [] }, more));
const ask = (type, byHand) => Object.assign({ type, preset: '' }, byHand ? { byHand } : {});
const no = (material, special, slots) => ({ key: 'slicer.no_material_profile', params: { material, printer: K }, special, missing: slots || [{ slot: 0, material }] });

const picks = [
  ['a plain one before silk and wood, whatever the order', { [at + 'A PLA Silk.json']: mine('PLA'), [at + 'B PLA Wood.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('PLA')], ['Zed PLA']],
  ['the slicer\'s general plain one before the maker\'s silk', { [at + 'A PLA Silk.json']: mine('PLA'), [any + 'Generic PLA @System.json']: all('PLA') }, [ask('PLA')], ['Generic PLA @System']],
  ['only a silk one: refused, and named', { [at + 'A PLA Silk.json']: mine('PLA') }, [ask('PLA')], no('PLA', ['A PLA Silk'])],
  ['a high-speed one when no plain one fits', { [at + 'A PLA Silk.json']: mine('PLA'), [at + 'Zed HS PLA.json']: mine('PLA') }, [ask('PLA')], ['Zed HS PLA']],
  ['but the general plain one before a high-speed one', { [at + 'Zed HS PLA.json']: mine('PLA'), [any + 'Generic PLA @System.json']: all('PLA') }, [ask('PLA')], ['Generic PLA @System']],
  ['the maker\'s own default may be special', { default: { default_filament_profile: ['A PLA Silk'] }, [at + 'A PLA Silk.json']: mine('PLA'), [any + 'Generic PLA @System.json']: all('PLA') }, [ask('PLA')], ['A PLA Silk']],
  ['a default that isn\'t there: never the next special one', { default: { default_filament_profile: ['Zed PLA'] }, [at + 'A PLA Silk.json']: mine('PLA') }, [ask('PLA')], no('PLA', ['A PLA Silk'])],
  ['a job that says silk may have it', { [at + 'A PLA Silk.json']: mine('PLA') }, [ask('PLA Silk')], ['A PLA Silk']],
  ['"Generic" before a brand\'s own', { [at + 'Acme PETG.json']: mine('PETG'), [at + 'Zed Generic PETG.json']: mine('PETG') }, [ask('PETG')], ['Zed Generic PETG']],
  ['but the brand the material names goes first', { [at + 'Acme PETG.json']: mine('PETG'), [at + 'Zed Generic PETG.json']: mine('PETG') }, [ask('Acme PETG')], ['Acme PETG']],
  ['the brand it names has none here: "Generic"', { [at + 'Acme PETG.json']: mine('PETG'), [at + 'Zed Generic PETG.json']: mine('PETG') }, [ask('Other PETG')], ['Zed Generic PETG']],
  ['a brand it names, but only its silk: not that one', { [at + 'Acme PLA Silk.json']: mine('PLA'), [at + 'Zed Generic PLA.json']: mine('PLA') }, [ask('Acme PLA')], ['Zed Generic PLA']],
  ['a fibre-filled one its maker calls PETG: not for plain PETG', { [at + 'Acme PETG-CF.json']: mine('PETG') }, [ask('PETG')], no('PETG', ['Acme PETG-CF'])],
  ['a tough one, a foaming one: not for plain PLA', { [at + 'Acme PLA Tough.json']: mine('PLA'), [at + 'Bcme PLA LW.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('PLA')], ['Zed PLA']],
  ['a soft TPU only when that hardness is asked for', { [at + 'Acme TPU 85A.json']: mine('TPU'), [at + 'Zed TPU.json']: mine('TPU') }, [ask('TPU 95A')], ['Zed TPU']],
  ['TPU 85A asked for: the 85A one', { [at + 'Acme TPU 85A.json']: mine('TPU'), [at + 'Zed Generic TPU.json']: mine('TPU') }, [ask('TPU 85A')], ['Acme TPU 85A']],
  ['TPU 85A asked for and only the usual hardness there: refused, not printed too fast', { [at + 'Zed Generic TPU.json']: mine('TPU') }, [ask('TPU 85A')], no('TPU 85A', ['Zed Generic TPU'])],
  ['a job that says silk: the silk one before the plain and the one used last', { [at + 'A PLA Silk.json']: mine('PLA'), [at + 'Zed Generic PLA.json']: mine('PLA') }, [ask('Zed PLA Silk')], ['A PLA Silk']],
  ['"Carbon Black" is a colour: the plain one', { [at + 'A PLA Carbon.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('PLA Carbon Black')], ['Zed PLA']],
  ['Nylon 12: the maker\'s PA12', { [at + 'A PA.json']: mine('PA'), [at + 'Zed PA12.json']: mine('PA12') }, [ask('Nylon 12')], ['Zed PA12']],
  ['Nylon 12, and the maker has only PA', { [at + 'A PA.json']: mine('PA'), [at + 'Zed PA6.json']: mine('PA6') }, [ask('Nylon 12')], ['A PA']],
  ['"Support for PLA" isn\'t a part\'s PLA', { [at + 'Zed PLA.json']: mine('PLA') }, [ask('Support for PLA')], no('SUPPORT FOR PLA'.replace('SUPPORT FOR', 'Support for'), [])],
  ['chosen by hand: that one', { [at + 'A PLA Silk.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('Silk', 'A PLA Silk')], ['A PLA Silk']],
  ['chosen by hand: another material counts too', { [at + 'Zed PLA.json']: mine('PLA'), [at + 'Zed PETG.json']: mine('PETG') }, [ask('PETG', 'Zed PLA')], ['Zed PLA']],
  ['chosen by hand, but not for this printer: refused', { [at + 'Other PLA.json']: mine('PLA', { compatible_printers: ['Another'] }), [at + 'Zed PLA.json']: mine('PLA') }, [ask('PLA', 'Other PLA')], no('PLA', [])],
  ['chosen by hand and gone since: refused, nothing in its place', { [at + 'Zed PLA.json']: mine('PLA') }, [ask('PLA', 'Gone PLA')], no('PLA', [])],
  ['several heads: each head without one is named', { [at + 'Zed PLA.json']: mine('PLA') }, [ask('Silk'), ask('PLA'), null, ask('Moonstuff')], no('Silk', [], [{ slot: 0, material: 'Silk' }, { slot: 3, material: 'Moonstuff' }])],
  ['several heads, one chosen by hand: the other keeps its own', { [at + 'Zed PLA.json']: mine('PLA'), [at + 'Zed PETG.json']: mine('PETG') }, [ask('Silk', 'Zed PLA'), ask('PETG')], ['Zed PLA', 'Zed PETG']],
  ['a silk one used last in the slicer: not for a job that says only PLA', { last: ['A PLA Silk'], [at + 'A PLA Silk.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('PLA')], ['Zed PLA']],
  ['nor a high-speed one used last', { last: ['Zed PETG HF'], [at + 'Zed PETG HF.json']: mine('PETG'), [at + 'Zed PETG.json']: mine('PETG') }, [ask('PETG')], ['Zed PETG']],
  ['the high-speed one used last when no plain one fits', { last: ['Zed PETG HF'], [at + 'Zed PETG HF.json']: mine('PETG') }, [ask('PETG')], ['Zed PETG HF']],
  ['a plain one used last goes before "Generic"', { last: ['Zed PLA'], [at + 'Zed PLA.json']: mine('PLA'), [at + 'Zed Generic PLA.json']: mine('PLA') }, [ask('PLA')], ['Zed PLA']],
  ['the job says silk and one silk one fits: before the default and the one used last', { default: { default_filament_profile: ['Zed PLA'] }, last: ['Zed PLA'], [at + 'A PLA Silk.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('Silk PLA')], ['A PLA Silk']],
  ['the job says silk and two fit: the usual order, here the plain one used last', { last: ['Zed PLA'], [at + 'A PLA Silk.json']: mine('PLA'), [at + 'B PLA Silk.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('Silk PLA')], ['Zed PLA']],
  ['the job says silk, two fit and one of them was used last: that one', { last: ['B PLA Silk'], [at + 'A PLA Silk.json']: mine('PLA'), [at + 'B PLA Silk.json']: mine('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('Silk PLA')], ['B PLA Silk']],
  ['the job says silk, one is for this printer and one is general: the printer\'s', { [at + 'A PLA Silk.json']: mine('PLA'), [any + 'Generic PLA Silk @System.json']: all('PLA'), [at + 'Zed PLA.json']: mine('PLA') }, [ask('Silk PLA')], ['A PLA Silk']],
].map(([why, files, heads, want]) => {
  const f = Object.assign(machine(files.default), files), last = files.last;
  delete f.default; delete f.last;
  return Object.assign({ why, files: f, machine: K }, last ? { last } : {}, { heads, want });
});

const choices = [
  ['the maker\'s and the person\'s own first, then the general ones, by material; temperatures for this printer\'s plate', {
    [at + 'Zed PLA.json']: mine('PLA', { nozzle_temperature: ['220'], textured_plate_temp: ['60'], cool_plate_temp: ['35'] }), [at + 'Zed ABS.json']: mine('ABS', { nozzle_temperature: ['250'], textured_plate_temp: ['100'] }),
    [any + 'Generic PLA @System.json']: all('PLA'), [at + 'Other PETG.json']: mine('PETG', { compatible_printers: ['Another'] }), [at + 'fdm_filament_pla.json']: mine('PLA'), [at + 'Hidden PLA.json']: mine('PLA', { instantiation: 'false' }) }],
  ['a preset that would leave the bed cold is there and marked', { [at + 'Zed PETG.json']: mine('PETG', { textured_plate_temp: ['0'], hot_plate_temp: ['80'] }) }],
  ['what a preset doesn\'t say is null', { [at + 'Zed PLA.json']: { compatible_printers: [K] } }],
  ['nothing fits: an empty list', { [at + 'Other PLA.json']: mine('PLA', { compatible_printers: ['Another'] }) }],
].map(([why, files]) => ({ why, files: Object.assign(machine(), files), machine: K }));

const confirm = [
  ['PETG', 'PLA', true], ['PETG', 'PETG', false], ['PLA Silk', 'PLA', false], ['PETG-CF', 'PETG', true], ['PLA', 'PLA-CF', true], ['PLA', 'FLEX', true],
  ['Silk', 'PLA', false], ['Moonstuff', 'ABS', false], ['PLA + PETG', 'PLA', false], ['', 'PLA', false],
].map(([job, chosen, want]) => ({ job, chosen, want }));

const io = (files) => memIo(Object.fromEntries(Object.entries(files).map(([p, v]) => [p, JSON.stringify(v)])));
function pick(c) {
  const r = P.choosePresets(io(c.files), { conf: JSON.stringify({ presets: Object.assign({ machine: c.machine }, c.last ? { filaments: c.last } : {}) }), bundled: 'app/profiles' }, { filaments: c.heads });
  return r.ok ? r.filaments.filter((_, i) => c.heads[i]).map((f) => f.name) : { key: r.key, params: r.params, special: r.special, missing: r.missing };
}
const list = (c) => P.filamentChoices(io(c.files), { conf: '{}', bundled: 'app/profiles' }, c.machine);
module.exports = { pick, list };

if (require.main === module) {
  for (const [n, w] of Object.entries(words)) if (P.specialWord(n) !== w) throw new Error(n + ': ' + P.specialWord(n));
  for (const c of picks) if (JSON.stringify(pick(c)) !== JSON.stringify(c.want)) throw new Error(c.why + ': ' + JSON.stringify(pick(c)));
  for (const c of confirm) if (P.handChoiceDiffers(c.job, c.chosen) !== c.want) throw new Error(JSON.stringify(c));
  for (const c of choices) { c.want = list(c); console.log(c.why, JSON.stringify(c.want)); }
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/filament-by-hand-vectors.json'), JSON.stringify({ words, picks, choices, confirm }, null, 1) + '\n');
}
