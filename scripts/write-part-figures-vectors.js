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
  ['weight and time without a cost: worked out for the copy', { parts: [{ ...link, printWeight: 50, printTime: 3 }] }, [18]],
  ['neither figure: labour alone is no cost', { parts: [link] }, [74.25]],
  ['neither figure, sold at a cost before', { parts: [{ ...link, baseCost: 74.25 }] }, [74.25]],
  ['a service', { parts: [{ name: 'Design' }] }, [74.25]],
  ['weight and time, no rate and no cost: not worked out', { parts: [{ ...link, printWeight: 50, printTime: 3 }] }, [0]],
  ['weight and time at rates of 0: really 0', { parts: [{ ...link, printWeight: 50, printTime: 3, spoolCost: 0, laborRate: 0 }] }, [0]],
  ['no parts', { parts: [] }, []],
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
  about: 'lib/part-from-print-file.js. parts: figures(part). jobs: repriceRefusal(job) and labourOnlyParts(job). copies: copyRefusal(job, parts costed again at `fresh`). products: labourOnly(product) and missing(product.parts). Written by scripts/write-part-figures-vectors.js; do not edit by hand.',
  parts: PARTS.map(([why, part]) => ({ why, part, figures: F.figures(part) })),
  jobs: JOBS.map(([why, job]) => ({ why, job, refusal: F.repriceRefusal(job), labourOnly: F.labourOnlyParts(job) })),
  copies: COPIES.map(([why, job, fresh]) => ({ why, job, fresh, refusal: F.copyRefusal(job, fresh.map((baseCost, i) => ({ ...job.parts[i], baseCost }))) })),
  products: PRODUCTS.map(([why, product]) => ({ why, product, labourOnly: F.labourOnly(product), missing: F.missing(product.parts) })),
};
fs.writeFileSync(path.join(__dirname, '../test/fixtures/part-figures-vectors.json'), JSON.stringify(out, null, 1) + '\n');
