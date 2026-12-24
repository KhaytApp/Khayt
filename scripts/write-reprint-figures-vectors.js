'use strict';
// Writes test/fixtures/reprint-figures-vectors.json: what a linked reprint (lib/reprint.js) and a
// product put into the calculator (lib/part-from-print-file.js bareMarked) do with a part that has
// nothing to work a cost out from. For the Mac's and the phone's ports. Run: node scripts/write-reprint-figures-vectors.js
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'part-from-print-file', 'order-new', 'reprint']) require('../lib/' + f + '.js');
const R = globalThis.KhaytReprint, F = globalThis.KhaytPartFromPrintFile;
const settings = { currency: 'SAR', defaultMargin: 30, invNumNext: 8, invNumYear: 2026 };
const full = { name: 'Lantern', printFileId: 'PF1', qty: 1, printWeight: 100, printTime: 2, spoolCost: 90, spoolWeight: 1000, wearRate: 1, powerDraw: 0, elecRate: 0, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0, baseCost: 11 };
const bare = { name: 'Hook', printFileId: 'PF2', qty: 1 };
const labour = { ...bare, laborRate: 90, prepTime: 0.25, postTime: 0.5 };
const job = (parts, more) => ({ id: 'INV-2026-0007', project: 'Lamp', status: 'completed', price: 120, parts, ...more });
const CASES = [
  ['every part has its figures: charged', job([full]), 'billable'],
  ['a part with no figures: no price from the other alone', job([full, bare]), 'billable'],
  ['a part with no figures but a labour rate: labour alone is no price', job([full, labour]), 'billable'],
  ['a part with no figures, sold at a cost of labour alone before: priced the same way again', job([full, { ...labour, baseCost: 67.5 }]), 'billable'],
  ['weight and time, but no rate to cost them by', job([{ name: 'Lantern', printFileId: 'PF1', qty: 1, printWeight: 50, printTime: 3, baseCost: 20 }]), 'billable'],
  ['a part with an agreed price needs no figures', job([full, { ...bare, agreedPrice: 15 }]), 'billable'],
  ['a typed price is the shop\'s own', job([full, bare]), 'billable', 75],
  ['a typed 0 too', job([bare]), 'billable', 0],
  ['a blank price is none', job([bare]), 'billable', ''],
  ['the shop pays: made, the part without a cost', job([full, bare]), 'shop'],
  ['the shop pays, a labour rate on the part: still without a cost', job([labour]), 'shop'],
  ['the shop pays: a typed price changes nothing', job([full]), 'shop', 75],
  ['a damaged part entry is no part', job([null, full, bare]), 'billable'],
  ['a job without parts: as before, not refused', job([]), 'billable'],
];
const reprints = CASES.map(([why, original, cost, price]) => {
  const out = R.create(original.id, [original], { settings, now: Date.parse('2026-12-24T09:00:00Z'), tokens: { tracking: Array(16).fill(1), quoteApproval: Array(16).fill(2), id: [1, 2, 3, 4] },
    inventory: [], consumables: [], clients: [], reason: 'manual', cost, price, partIdBase: 'PRT' });
  const want = out.refused ? { refused: out.refused } : { price: out.order.price, uncosted: out.uncosted, costs: out.order.parts.map((p) => (p.baseCost === undefined ? null : p.baseCost)) };
  return { why, original, cost, ...(price === undefined ? {} : { price }), want };
});
const carts = [
  ['a product\'s parts, one without figures', [{ ...full, unitCost: 11 }, { ...labour, baseCost: 67.5, unitCost: 67.5 }]],
  ['weight only is enough, with the price of its filament', [{ name: 'a', printWeight: 5, spoolCost: 80, spoolWeight: 1000, baseCost: 1 }]],
  ['a weight and no price for its filament', [{ name: 'a', printWeight: 5, printTime: 1, laborRate: 90, baseCost: 1 }]],
  ['its filament priced at 0 is a price', [{ name: 'a', printWeight: 5, spoolCost: 0, baseCost: 1 }]],
  ['no filament price, but agreed with the customer', [{ name: 'a', printWeight: 5, agreedPrice: 9, baseCost: 1 }]],
  ['a time only', [{ name: 'a', printTime: 2, wearRate: 1, baseCost: 2 }]],
  ['a service is not printed', [{ name: 'Painting', laborRate: 90, baseCost: 45 }]],
  ['an agreed price needs neither', [{ ...bare, agreedPrice: 0, baseCost: 3 }]],
].map(([why, parts]) => ({ why, parts, want: F.bareMarked(parts) }));
fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/reprint-figures-vectors.json'), JSON.stringify({
  about: 'lib/reprint.js create(original.id, [original], ctx): `cost` who pays, `price` one typed for it. want: `refused`, with nothing made or numbered, or the job\'s price, the parts whose cost is not known (`uncosted`) and each part\'s baseCost (null: none on the record). settings: `settings`, no inventory. carts: lib/part-from-print-file.js bareMarked(parts), a product\'s parts just costed. Written by scripts/write-reprint-figures-vectors.js; do not edit by hand.',
  settings, reprints, carts }, null, 1) + '\n');
