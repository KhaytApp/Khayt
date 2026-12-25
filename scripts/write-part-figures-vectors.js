'use strict';
/* Writes test/fixtures/part-figures-vectors.json: lib/part-from-print-file.js over made-up parts, jobs and products. */
const fs = require('fs');
const path = require('path');
const F = require('../lib/part-from-print-file.js');
const link = { name: 'Lantern', printFileId: 'PF1', qty: 1 };
const PARTS = [
  ['weight and time', { ...link, printWeight: 50, printTime: 3 }],
  ['weight only', { ...link, printWeight: 50, printTime: 0 }],
  ['time only', { ...link, printTime: 2 }],
  ['a file, neither figure', link],
  ['figures as text', { ...link, printWeight: '50', printTime: '3' }],
  ['figures that are not numbers', { ...link, printWeight: 'x', printTime: null }],
  ['minus is not a figure', { ...link, printWeight: -5, printTime: -1 }],
  ['a filament, neither figure', { name: 'A', filamentId: 'F1' }],
  ['a material, neither figure', { name: 'A', material: 'PLA' }],
  ['no file, no filament: a service', { name: 'Design', filamentId: '', material: '' }],
  ['not a record', null],
];
const costed = { ...link, printWeight: 50, printTime: 3, baseCost: 20 };
const JOBS = [
  ['costed', { parts: [costed] }],
  ['no parts', { parts: [] }],
  ['no parts field', {}],
  ['no parts, an extra line proves nothing', { parts: [], extraLines: [{ label: 'Design', amount: 40 }] }],
  ['no parts, a typed price proves nothing', { parts: [], priceSource: 'override', priceOverride: 120 }],
  ['components only, their cost kept on the job', { parts: [], componentsCost: 12 }],
  ['components only, from the shelf', { parts: [], components: [{ consumableId: 'K1', qty: 2 }] }],
  ['a link and nothing else', { parts: [link] }],
  ['a link, weight and time, no cost', { parts: [{ ...link, printWeight: 50, printTime: 3 }] }],
  ['one of two has no cost: both named or none priced', { parts: [costed, { ...link, name: 'Lid' }] }],
  ['a part without a name: its file, then its place', { parts: [costed, { printFileId: 'x', fileRef: 'lid.stl' }, { printFileId: 'y' }] }],
  ['cost 0 with weight and time: really 0', { parts: [{ ...costed, baseCost: 0 }] }],
  ['cost 0 on a service: really 0', { parts: [{ name: 'Design', baseCost: 0 }] }],
  ['cost 0 on a printed part without figures: an empty field', { parts: [{ ...link, baseCost: 0 }] }],
  ['a blank cost is not 0', { parts: [{ ...costed, baseCost: '' }] }],
  ['an agreed price needs no cost', { parts: [{ ...link, agreedPrice: 90 }] }],
  ['agreed at 0', { parts: [{ ...link, agreedPrice: 0 }] }],
  ['a blank agreed price is none', { parts: [{ ...link, agreedPrice: '' }] }],
  ['labour alone, already costed: priced again, with a warning', { parts: [{ ...link, baseCost: 74.25 }] }],
  ['the same at a typed price: no warning', { priceSource: 'override', parts: [{ ...link, baseCost: 74.25 }] }],
];
// `fresh`: what each part costs when the copy costs it again.
const COPIES = [
  ['weight and time without a cost: worked out for the copy', { parts: [{ ...link, printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000 }] }, [81.2141]],
  ["a weight, no price for its filament and no rate: today's rates alone are no cost", { parts: [{ ...costed }] }, [76.8141]],
  ['the same with rates of its own', { parts: [{ ...costed, laborRate: 90, wearRate: 1 }] }, [76.8141]],
  ['its filament priced at 0: a price', { parts: [{ ...costed, spoolCost: 0 }] }, [76.8141]],
  ['a blank filament price is none', { parts: [{ ...costed, spoolCost: '' }] }, [76.8141]],
  ['no filament price, but agreed with the customer', { parts: [{ ...costed, agreedPrice: 90 }] }, [76.8141]],
  ['the same with other materials priced: its own is still not', { parts: [{ ...costed, extraMaterials: [{ material: 'PETG', weight: 5 }] }] }, [77]],
  ['a time alone, no rate: its material is not known, whatever today\'s rates give', { parts: [{ ...link, printTime: 3 }] }, [76.8141]],
  ['a time alone, with a rate of its own: costed as before', { parts: [{ ...link, printTime: 3, laborRate: 90 }] }, [76.8141]],
  ['neither figure: labour alone is no cost', { parts: [link] }, [74.25]],
  ['neither figure, sold at a cost before', { parts: [{ ...link, baseCost: 74.25 }] }, [74.25]],
  ['a service', { parts: [{ name: 'Design' }] }, [74.25]],
  ['weight and time, no rate and no cost: not worked out', { parts: [{ ...link, printWeight: 50, printTime: 3 }] }, [0]],
  ['weight and time at rates of 0: really 0', { parts: [{ ...link, printWeight: 50, printTime: 3, spoolCost: 0, laborRate: 0 }] }, [0]],
  ['weight and time, sold at a cost, but no rate: the copy would be 0', { parts: [{ ...costed }] }, [0]],
  ['a service sold at a cost, nothing to work it out from', { parts: [{ name: 'Design', baseCost: 40 }] }, [0]],
  ['a service that was 0 stays 0', { parts: [{ name: 'Gift', baseCost: 0 }] }, [0]],
  ['weight and time, 0 before and 0 now', { parts: [{ ...costed, spoolCost: 0, baseCost: 0 }] }, [0]],
  ['an agreed price needs no fresh cost', { parts: [{ ...costed, agreedPrice: 90 }] }, [0]],
  ['one of two', { parts: [{ ...costed, spoolCost: 80 }, { ...link, name: 'Lid' }] }, [20, 74.25]],
  ['a damaged entry is no part: the costs are of the others', { parts: [null, { ...costed, spoolCost: 80 }, { ...link, name: 'Lid', printWeight: 5 }] }, [20, 0]],
  ['no parts', { parts: [] }, []],
];
// A job whose price is still to be set (priceNeeded): the mark, and what clears it.
const NEEDED = [
  ['no mark: a price of 0 is a price', { price: 0, parts: [link] }],
  ['the mark: the part without a cost is named', { price: 0, priceToSet: true, parts: [costed, { ...link, name: 'Lid' }] }],
  ['the mark, a cost added since: still no price', { price: 0, priceToSet: true, parts: [costed] }],
  ['the mark, a total above 0 typed by an app that does not know it', { price: 80, priceSource: 'override', priceOverride: 80, priceToSet: true, parts: [link] }],
  ['the mark, only shipping in the price', { price: 5, shippingCost: 5, priceToSet: true, parts: [link] }],
  ['a mark that is not true is none', { price: 0, priceToSet: 'yes', parts: [link] }],
  ['a job without parts, saved without a price', { price: 0, priceToSet: true, parts: [] }],
  ['a store order: the lines nothing could price are named', { price: 0, priceToSet: true, storeLines: [{ name: 'Dragon', qty: 1 }, { name: 'Vase', qty: 1, unpriced: true }], parts: [link] }],
  ['not a record', null],
];
const PRODUCTS = [
  ['figures', { parts: [costed] }],
  ['neither figure', { parts: [costed, { ...link, name: 'Lid' }] }],
  ['neither figure, a typed price', { priceOverride: 50, parts: [link] }],
  ['neither figure, a typed 0', { priceOverride: 0, parts: [link] }],
  ['a blank price is not typed', { priceOverride: '', parts: [link] }],
  ['one figure', { parts: [{ ...link, printWeight: 50 }] }],
  ['a service', { parts: [{ name: 'Design' }] }],
  ['no parts', {}],
];
const out = {
  about: 'lib/part-from-print-file.js. parts: figures(part). jobs: repriceRefusal(job) and labourOnlyParts(job). copies: copyRefusal(job, its part records costed again at `fresh`, one each, null entries left out); marked: which of them copyMarked marks for a screen. needed: priceNeeded(job), null when its price is set. products: labourOnly(product) and missing(product.parts). Written by scripts/write-part-figures-vectors.js; do not edit by hand.',
  parts: PARTS.map(([why, part]) => ({ why, part, figures: F.figures(part) })),
  jobs: JOBS.map(([why, job]) => ({ why, job, refusal: F.repriceRefusal(job), labourOnly: F.labourOnlyParts(job) })),
  copies: COPIES.map(([why, job, fresh]) => {
    const costedParts = job.parts.filter(Boolean).map((p, i) => ({ ...p, baseCost: fresh[i] }));
    return { why, job, fresh, refusal: F.copyRefusal(job, costedParts), marked: F.copyMarked(job, costedParts).map((p) => p.uncosted === true) };
  }),
  needed: NEEDED.map(([why, job]) => ({ why, job, needed: F.priceNeeded(job) })),
  products: PRODUCTS.map(([why, product]) => ({ why, product, labourOnly: F.labourOnly(product), missing: F.missing(product.parts) })),
};
fs.writeFileSync(path.join(__dirname, '../test/fixtures/part-figures-vectors.json'), JSON.stringify(out, null, 1) + '\n');
