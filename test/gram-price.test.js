'use strict';
/**
 * One gram of a spool costs the same wherever a job uses it: the first colour, a second colour, the colour
 * planner, an extra material. The last three divided the price by what was LEFT on the spool, with the tax
 * the shop gets back still in: 20 g off a spool with 50 g left cost 36.80 instead of 1.60 (Dec 24).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const m of ['tax', 'spool-edit', 'pricing', 'calculator-cost', 'print-rates', 'color-mix', 'color-plan']) require(`../lib/${m}.js`);
const PR = globalThis.KhaytPrintRates, CC = require('../lib/calculator-cost.js'), CP = require('../lib/color-plan.js');
const V = require('./fixtures/spool-price-vectors.json');
const build = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'build.js'), 'utf8');
const near = (a, b, why) => assert.ok(Math.abs(a - b) < 1e-9, `${why || ''}: ${a} is not ${b}`);

const settings = { enableVat: true, vatRate: 15 };
const RED = { id: 'R', material: 'PLA red', color: '#ff0000', cost: 92, vatAmount: 12, weight: 50, spoolWeight: 1000 };
const BLUE = { id: 'B', material: 'PLA blue', color: '#0000ff', cost: 92, vatAmount: 12, weight: 700, spoolWeight: 1000 };
const inventory = [RED, BLUE];

test('the shared vectors', () => { for (const c of V.grams) near(PR.gramPrice(c.spool, c.settings), c.want, c.why); });

test('an extra material and the colour planner', () => {
  const part = { qty: 1, extraMaterials: [{ material: 'PLA red', weight: 20 }] };
  near(CC.computePartBaseCost(part, { inventory, settings }), 1.6);
  near(CC.computePartBreakdown(part, { inventory, settings }).material, 1.6);
  near(CC.computePartBaseCost({ qty: 1, extraMaterials: [{ material: 'gone', weight: 20 }] }, { inventory, settings }), 0);
  near(CP.summarise([{ hex: '#ff0000', filamentId: 'R', grams: 20 }], inventory, settings).totalCost, 1.6);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'color-planner.js'), 'utf8'), /summarise\(plan, cands, settings\);[\s\S]*costPerGram\(it\) \* p\.grams/);
});

test('the calculator\'s second colour; and the first colour keeps its own price for the next edit', () => {
  const at = build.indexOf('\nfunction applyPartExtras(');
  const box = { KhaytPrintRates: PR, settings, inventory, consumables: [], currentConsumableLines: [], currentPurgeGrams: 0, currentColourLines: [{ filamentId: 'R', grams: 20 }] };
  vm.runInNewContext(build.slice(at, build.indexOf('\n}\n', at) + 3), box);
  const part = box.applyPartExtras({ filamentId: 'B', printWeight: 100, spoolCost: 60, spoolWeight: 750 });
  near(part.colours[1].cost, 1.6);
  near(part.spoolCost, 8 + 1.6);
  assert.deepEqual([part.mainSpoolCost, part.mainSpoolWeight], [60, 750]);
  assert.match(build, /if \(part\.mainSpoolCost != null\) \{\s+\$\('#spoolCost'\)\.value = part\.mainSpoolCost;/);
});
