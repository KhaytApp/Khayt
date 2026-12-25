'use strict';
/**
 * Writes test/fixtures/spool-size-vectors.json: what the material of one piece costs (lib/calculator-cost.js).
 * A price belongs to the spool or bottle it was typed for, whatever that holds, resin as filament.
 */
const fs = require('fs');
const path = require('path');
const C = require('../lib/calculator-cost.js');
const INVENTORY = [{ id: 'R', material: 'Grey Resin', materialType: 'resin', cost: 120, spoolWeight: 500, weight: 90 }, { id: 'F', material: 'PLA', cost: 60, spoolWeight: 750, weight: 750 }];
const c = (why, part) => ({ why, part: Object.assign({ qty: 1, failureRate: 0, printTime: 0 }, part) });
const cases = [
  c('a 500 mL bottle at 120', { filamentId: 'R', spoolCost: 120, spoolWeight: 500, printWeight: 86 }),
  c('a 1,000 mL bottle', { filamentId: 'R', spoolCost: 120, spoolWeight: 1000, printWeight: 86 }),
  c('a 5,000 mL can', { filamentId: 'R', spoolCost: 900, spoolWeight: 5000, printWeight: 80, supportWeight: 6 }),
  c('resin whose size nobody gave: 1,000 mL', { filamentId: 'R', spoolCost: 120, printWeight: 86 }),
  c('a 500 g spool', { filamentId: 'F', spoolCost: 60, spoolWeight: 500, printWeight: 86 }),
  c('a 750 g spool', { filamentId: 'F', spoolCost: 60, spoolWeight: 750, printWeight: 86 }),
  c('a 2 kg spool', { filamentId: 'F', spoolCost: 160, spoolWeight: 2000, printWeight: 86 }),
  c('several colours, the largest from the bottle: their sum over their own weight', { filamentId: 'R', colours: [{ filamentId: 'R', grams: 80, cost: 6 }, { filamentId: 'F', grams: 20, cost: 2 }], spoolCost: 8, spoolWeight: 100, printWeight: 100 }),
  c('resin as an extra material, from a bottle with little left', { filamentId: 'F', spoolCost: 60, spoolWeight: 750, printWeight: 10, extraMaterials: [{ material: 'Grey Resin', weight: 12 }] }),
];
// A spool of the shelf whose size nobody filled in, `weight` being what is left of it: what the price is for, on the page a
// customer sees (lib/public-quote.js materialBasis) and in a quote made from words (lib/ai-quote.js draftToPart).
const sizes = [
  ['a bottle of resin with 90 mL left, no size', { id: 'X', material: 'Grey Resin', materialType: 'resin', cost: 120, weight: 90 }, 1000],
  ['a filament spool with 90 g left, no size', { id: 'X', material: 'PLA', cost: 75, weight: 90 }, 1000],
  ['a size of 0 is none', { id: 'X', material: 'PLA', cost: 75, spoolWeight: 0, weight: 90 }, 1000],
  ['its size, whatever is left', { id: 'X', material: 'Grey Resin', materialType: 'resin', cost: 120, spoolWeight: 500, weight: 90 }, 500],
].map(([why, spool, size]) => ({ why, spool, size, material: Math.round(spool.cost / size * 86 * 1e6) / 1e6 }));
const run = (x) => { const ctx = { inventory: INVENTORY, settings: { defaultPackagingCost: 0 } }; const n = (v) => Math.round(v * 1e6) / 1e6;
  return { cost: n(C.computePartBaseCost(x.part, ctx)), material: n(C.computePartBreakdown(x.part, ctx).material) }; };
module.exports = { run };
if (require.main === module) fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/spool-size-vectors.json'), JSON.stringify({ inventory: INVENTORY, cases: cases.map((x) => ({ ...x, ...run(x) })), sizes }, null, 1) + '\n');
