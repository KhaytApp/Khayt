'use strict';
/**
 * Writes test/fixtures/copy-rates-vectors.json: a part saved without the shop's rates, taken again by a copy
 * (lib/record-duplicate.js jobInput), a reprint (lib/reprint.js input) or an import from a phone
 * (lib/lan-rest.js orderImport). `want` is worked out here from the figures, in plain arithmetic, never
 * read from the modules. Made-up jobs. For the Mac's and the phone's ports.
 *
 *   node scripts/write-copy-rates-vectors.js
 */
const fs = require('fs');
const path = require('path');
const { DEFAULTS } = require('../lib/print-rates.js');
/** The cost of a line: `said` over today's rates over a part's own figures. */
function line(p, { labour = true, elec = DEFAULTS.elecRate } = {}) {
  const r = { ...DEFAULTS, elecRate: elec };
  for (const k of Object.keys(DEFAULTS)) if (p[k] !== undefined && p[k] !== null && p[k] !== '') r[k] = +p[k];
  const qty = p.qty || 1, h = p.printTime || 0;
  const work = labour ? (r.prepTime + r.postTime) * r.laborRate : 0;
  const one = ((p.spoolCost || 0) / (p.spoolWeight || 1)) * (p.printWeight || 0) + h * r.wearRate + h * (r.powerDraw / 1000) * r.elecRate + work;
  return +(one * (1 + r.failureRate / 100) * qty).toFixed(4);
}
const filled = (p, elec) => { const o = {}; for (const k of Object.keys(DEFAULTS)) o[k] = p[k] !== undefined && p[k] !== null && p[k] !== '' ? +p[k] : k === 'elecRate' && elec !== undefined ? elec : DEFAULTS[k]; return o; };
const bare = { id: 'PA', name: 'Lantern', printFileId: 'PF1', qty: 1, printWeight: 50, printTime: 3, baseCost: 20, spoolCost: 80, spoolWeight: 1000 };
const own = { wearRate: 1, powerDraw: 100, elecRate: 0.5, prepTime: 0.1, postTime: 0.1, laborRate: 40, failureRate: 5 };
const zeros = { wearRate: 0, powerDraw: 0, elecRate: 0, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0 };
const SET = { currency: 'SAR', defaultMargin: 30 };
const order = (parts, x) => ({ id: 'O', project: 'Lantern', status: 'completed', price: 120, parts, ...x });
const C = (why, parts, x = {}) => {
  const { job, settings, labour, uncosted = [], ratesOnly = [], elec } = x;
  return { why, settings: { ...SET, ...settings }, order: order(parts, job),
    want: { parts: parts.map((p) => (uncosted.includes(p.name) ? { rates: ratesOnly.includes(p.name) ? filled(p, elec) : null, baseCost: null }
      : { rates: filled(p, elec), baseCost: line(p, { labour: labour !== false && p.orderLevelCosts !== true, elec }) })), uncosted } };
};
const copies = [
  C('no rates saved', [bare]),
  C('all rates saved: nothing changes', [{ ...bare, ...own }]),
  C('some rates saved: only the missing ones are filled', [{ ...bare, wearRate: 1, laborRate: 40 }]),
  C('labour saved as 0 stays 0', [{ ...bare, laborRate: 0 }]),
  C('every rate saved as 0: filament alone, as saved', [{ ...bare, ...zeros }]),
  C('null, blank and text rates are missing', [{ ...bare, wearRate: null, laborRate: '', powerDraw: ' ' }].map((p) => p)),
  C('three pieces', [{ ...bare, qty: 3 }]),
  C('the shop\'s own tariff', [bare], { settings: { elecRate: 0.32 }, elec: 0.32 }),
  C('a time, no weight', [{ ...bare, printWeight: 0 }]),
  C('the parts of an assembly, each with its own', [bare, { ...bare, id: 'PB', name: 'Lid', printWeight: 10, printTime: 1, ...own }], { job: { assemblyQty: 2 } }),
  C('a product\'s parts: labour stays once on the job', [{ ...bare, orderLevelCosts: true }, { ...bare, id: 'PB', name: 'Lid', orderLevelCosts: true }], { job: { labourCost: 67.5, packagingCost: 3 } }),
  C('a product\'s part and one added by hand: the hand part has its own labour', [{ ...bare, orderLevelCosts: true }, { ...bare, id: 'PB', name: 'Lid' }], { job: { labourCost: 67.5, packagingCost: 3 } }),
  C('a job in dollars: rates and costs are the shop\'s money', [bare], { job: { currency: 'USD', fxRate: 3.75 }, settings: { exchangeRates: { USD: 3.75 } } }),
  C('a weight, but no price for its filament and no rate: named, not priced without its material', [bare, { id: 'PB', name: 'Lid', printFileId: 'PF2', qty: 1, printWeight: 10, printTime: 1, baseCost: 4 }], { uncosted: ['Lid'], ratesOnly: ['Lid'] }),
  C('the same with rates of its own: still named', [bare, { id: 'PB', name: 'Lid', printFileId: 'PF2', qty: 1, printWeight: 10, printTime: 1, baseCost: 4, ...own }], { uncosted: ['Lid'], ratesOnly: ['Lid'] }),
  C('neither weight nor time: no rates and no cost made up, named', [bare, { id: 'PB', name: 'Lid', printFileId: 'PF2', qty: 1 }], { uncosted: ['Lid'] }),
];
// " " is a blank, not 0.
copies[5].want = { parts: [{ rates: filled({}), baseCost: line({ ...bare }) }], uncosted: [] };
const spool = { id: 's1', material: 'PLA', cost: 80, spoolWeight: 1000, weight: 300 };
const phone = { id: 'PA', name: 'Lantern', filamentId: 's1', printWeight: 50, printTime: 3, qty: 2 };
const im = (why, parts, want, x = {}) => ({ why, settings: SET, inventory: x.inventory || [spool], order: { id: 'aaaa1111-2222-3333-4444-555555555555', project: 'Lantern', parts, ...x.order }, want });
const full = line({ ...phone, spoolCost: 80, spoolWeight: 1000 });
const imports = [
  im('figures and a spool, no price: costed at today\'s rates, priced at the shop\'s markup', [phone], { price: +(full * 1.3).toFixed(2), parts: [{ rates: filled({}), baseCost: full }] }),
  im('the phone\'s price stays, the cost is worked out', [phone], { price: 90, parts: [{ rates: filled({}), baseCost: full }] }, { order: { price: 90 } }),
  im('the phone\'s own rates stay', [{ ...phone, ...own }], { price: +(line({ ...phone, ...own, spoolCost: 80, spoolWeight: 1000 }) * 1.3).toFixed(2), parts: [{ rates: filled(own), baseCost: line({ ...phone, ...own, spoolCost: 80, spoolWeight: 1000 }) }] }),
  im('the phone\'s own cost stays', [{ ...phone, baseCost: 30 }], { price: 39, parts: [{ rates: filled({}), baseCost: 30 }] }),
  im('no price known for the filament: no cost, the price waits', [phone], { price: 0, priceToSet: ['Lantern'], parts: [{ rates: filled({}), baseCost: null }] }, { inventory: [] }),
  im('neither weight nor time: no cost, the price waits', [{ id: 'PB', name: 'Lid', qty: 1, material: 'PLA' }], { price: 0, priceToSet: ['Lid'], parts: [{ rates: null, baseCost: null }] }),
  im('a rate or cost below 0, or a word, is not said', [{ ...phone, laborRate: -1, wearRate: 'x', baseCost: -3 }], { price: +(full * 1.3).toFixed(2), parts: [{ rates: filled({}), baseCost: full }] }),
  im('a weight below 0 refuses the job', [{ ...phone, printWeight: -1 }], { refused: 'bad_part' }),
];
fs.writeFileSync(path.join(__dirname, '../test/fixtures/copy-rates-vectors.json'), JSON.stringify({
  about: 'copies: jobInput(order, { settings }) and KhaytReprint.input(order, { settings }): rates on each new part (null: none written) and its baseCost, a line total (null: none; a copy names such a part by refusal, a reprint in `uncosted`). imports: orderImport({ settings, inventory }, order). Written by scripts/write-copy-rates-vectors.js; do not edit by hand.',
  copies, imports,
}, null, 1) + '\n');
