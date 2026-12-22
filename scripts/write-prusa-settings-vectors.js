'use strict';
// Writes test/fixtures/prusa-settings-vectors.json from lib/printer-profiles.js prusaSettingsOf / prusaNotices.
const fs = require('fs');
const path = require('path');
const P = require('../lib/printer-profiles');

const real = (o) => ({ model: '', preset: '', notes: [], check: null, tools: 1, hasStart: true, hasParts: true, ...o });
const CASES = [
  ['its own file', real({ model: 'MK4SMMU3', preset: 'Original Prusa MK4S MMU3 0.4 nozzle', notes: ['MK4S', 'MK4SMMU3'], check: 'MK4S', tools: 5 }), 'prusa-mk4s-mmu3'],
  ['its own file, older start code that leaves the name to PrusaSlicer', real({ model: 'MK4S', preset: 'Original Prusa MK4S HF0.4 nozzle', notes: ['MK4S'] }), 'prusa-mk4s'],
  ['its own printer, renamed by the shop, notes deleted', real({ model: 'COREONE', preset: 'Garage', check: 'COREONE' }), 'prusa-core-one'],
  ['another model', real({ model: 'MK3S', preset: 'Original Prusa i3 MK3S & MK3S+', notes: ['MK3'] }), 'prusa-core-one'],
  ['the same family is still another model', real({ model: 'MK4S', preset: 'Original Prusa MK4S HF0.4 nozzle', notes: ['MK4S'] }), 'prusa-mk4s-mmu3'],
  ['no printer named', real({}), 'prusa-mk4s'],
  ['converted before: another printer in the notes', real({ model: 'COREONE', preset: 'Prusa CORE One HF0.4 nozzle', notes: ['MK3'] }), 'prusa-core-one'],
  ['converted before: the start code checks for another printer', real({ model: 'XL5IS', preset: 'Original Prusa XL - 5T Input Shaper 0.4 nozzle', check: 'COREONE', tools: 5 }), 'prusa-xl-5t'],
  ['converted before: two tools on a five-tool XL', real({ model: 'XL5IS', preset: 'Original Prusa XL - 5T Input Shaper 0.4 nozzle', notes: ['XLIS'], check: 'XL', tools: 2 }), 'prusa-xl-5t'],
  ['nothing says whose start code it is', real({ model: 'MK4S', preset: 'My printer' }), 'prusa-mk4s'],
  ['no start code', real({ model: 'MK4S', hasStart: false }), 'prusa-mk4s'],
  ['no part list', real({ model: 'MK4S', hasParts: false }), 'prusa-mk4s'],
  ['not a Prusa printer', real({ model: 'MK4S' }), 'snapmaker-u1'],
  ['not a PrusaSlicer file', null, 'prusa-mk4s'],
];

const cases = CASES.map(([name, facts, targetId]) => {
  const target = P.getProfile(targetId);
  return { name, facts, targetId, of: P.prusaSettingsOf(facts, target), notices: P.prusaNotices(facts, target) };
});
const out = {
  about: 'lib/printer-profiles.js prusaSettingsOf and prusaNotices: whose settings a PrusaSlicer project carries. Written by scripts/write-prusa-settings-vectors.js; do not edit by hand.',
  cases,
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/prusa-settings-vectors.json'), JSON.stringify(out, null, 2) + '\n');
module.exports = { out };
