'use strict';
/**
 * Writes test/fixtures/reprice-rates-vectors.json: Recalculate (lib/order-edit.js applyJobEdit { reprice })
 * on a job whose parts were saved without the shop's rates. `want` is plain arithmetic done here, never
 * read from the modules. Made-up jobs. For the Mac and the phone too.
 *
 *   node scripts/write-reprice-rates-vectors.js
 */
const fs = require('fs');
const path = require('path');
const { DEFAULTS } = require('../lib/print-rates.js');
const said = (p, k) => p[k] !== undefined && p[k] !== null && p[k] !== '';
function line(p, labour = true) {
  const r = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (said(p, k)) r[k] = +p[k];
  const h = p.printTime || 0;
  const one = ((p.spoolCost || 0) / (p.spoolWeight || 1)) * (p.printWeight || 0) + h * r.wearRate + h * (r.powerDraw / 1000) * r.elecRate + (labour ? (r.prepTime + r.postTime) * r.laborRate : 0);
  return +(one * (1 + r.failureRate / 100) * (p.qty || 1)).toFixed(4);
}
const money = (v) => +v.toFixed(2);
const bare = { id: 'PA', name: 'Lantern', printFileId: 'PF1', qty: 1, printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000, baseCost: 4 };
const own = { wearRate: 1, powerDraw: 100, elecRate: 0.5, prepTime: 0.1, postTime: 0.1, laborRate: 40, failureRate: 5 };
const zeros = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, 0]));
const job = (parts, x) => ({ id: 'O', project: 'Lantern', status: 'pending', price: 5.2, marginPct: 30, parts, ...x });
const C = (why, order, price, costs, filled, x = {}) => ({ why, settings: { currency: 'SAR', defaultMargin: 30 }, shelf: { inventory: [], consumables: [] }, order, want: { price: money(price), costs, filled }, ...x });
const full = line(bare);
const lid = { ...bare, id: 'PB', name: 'Lid', printWeight: 10, printTime: 1 };
const piece = { ...bare, ...own, id: 'O-L1-P1', baseCost: undefined };
const one = line(piece);
const products = [{ id: 'P1', nameEn: 'Lantern', defaultMargin: 30, parts: [{ ...piece, id: 'A' }] }];
const store = (printed, x, qty = printed) => job([{ ...piece, qty: printed, baseCost: +(one * printed).toFixed(4) }], { price: 0, priceToSet: true, storeLines: [{ name: 'Lantern', qty, productId: 'P1', matchedBy: 'name' }], ...x });
const cases = [
  C('no rates saved: 5.20 becomes 105.58', job([bare]), full * 1.3, [full], ['Lantern']),
  C('all rates saved: the saved cost, nothing filled', job([{ ...bare, ...own, baseCost: 30 }]), 39, [30], null),
  C('some saved: only the missing ones filled', job([{ ...bare, laborRate: 40 }]), line({ ...bare, laborRate: 40 }) * 1.3, [line({ ...bare, laborRate: 40 })], ['Lantern']),
  C('labour saved as 0 stays 0', job([{ ...bare, laborRate: 0 }]), line({ ...bare, laborRate: 0 }) * 1.3, [line({ ...bare, laborRate: 0 })], ['Lantern']),
  C('every rate saved as 0: filament alone, as saved', job([{ ...bare, ...zeros }]), 5.2, [4], null),
  C('three pieces', job([{ ...bare, qty: 3, baseCost: 12 }]), line({ ...bare, qty: 3 }) * 1.3, [line({ ...bare, qty: 3 })], ['Lantern']),
  C('one of two parts', job([{ ...bare, ...own, baseCost: 30 }, lid]), (30 + line(lid)) * 1.3, [30, line(lid)], ['Lid']),
  C('a saved cost above the filled one was not made without rates: it stays', job([{ ...bare, baseCost: 200 }]), 260, [200], null),
  C('an agreed price stays', job([{ ...bare, agreedPrice: 50 }]), 50, [4], null),
  C('a weight, its filament without a saved price: the saved cost stays', job([{ ...bare, spoolCost: undefined, baseCost: 40 }]), 52, [40], null),
  C('the same, but its spool on the shelf has a price: worked out with that', job([{ ...bare, spoolCost: undefined, spoolWeight: undefined, filamentId: 's9', baseCost: 40 }]), full * 1.3, [full], ['Lantern'], { shelf: { inventory: [{ id: 's9', material: 'PLA', cost: 80, spoolWeight: 1000 }], consumables: [] } }),
  C('a time, no weight and no rate: its material is not known, the saved cost stays', job([{ ...bare, printWeight: 0, baseCost: 5 }]), 6.5, [5], null),
  C('neither weight nor time, sold at a cost: that cost stays', job([{ id: 'PC', name: 'Base', printFileId: 'PF2', qty: 1, baseCost: 20 }]), 26, [20], null),
  C('a product\'s parts: the job holds the labour once', job([{ ...bare, orderLevelCosts: true }], { labourCost: 67.5, packagingCost: 0 }), (line(bare, false) + 67.5) * 1.3, [line(bare, false)], ['Lantern']),
  C('the same from before the mark', job([bare], { labourCost: 67.5, packagingCost: 0 }), (line(bare, false) + 67.5) * 1.3, [line(bare, false)], ['Lantern']),
  C('labour once, no part marked, one without rates: every part is marked, or the next copy adds its labour twice', job([bare, { ...lid, ...own, baseCost: 8 }], { labourCost: 20, packagingCost: 5 }), (line(bare, false) + 8 + 25) * 1.3, [line(bare, false), 8], ['Lantern'], { marked: true }),
  C('every rate saved, no price for the filament: the saved cost stays, and is named', job([{ ...bare, ...own, spoolCost: undefined, baseCost: 40 }]), 52, [40], null, { kept: ['Lantern'] }),
  C('an online order printed whole: from its parts', store(1, {}), one * 1.3, [one], null, { products }),
  C('three pieces, two off the shelf: all three are sold', store(1, { shelfTaken: 2 }, 3), one * 3 * 1.3, [one], null, { products }),
  C('the same at the price typed on the product', store(1, { shelfTaken: 2 }, 3), 60, [one], null, { products: [{ ...products[0], priceOverride: 20 }] }),
  C('10% off, two off the shelf', store(1, { shelfTaken: 2, discountPct: 10 }, 3), one * 3 * 1.3 * 0.9, [one], null, { products }),
  C('10% off, none off the shelf: the same price', store(3, { discountPct: 10 }), one * 3 * 1.3 * 0.9, [one * 3], null, { products }),
  C('two at the price typed on the product, one off the shelf', store(1, { shelfTaken: 1 }, 2), 80, [one], null, { products: [{ ...products[0], priceOverride: 40 }] }),
  C('two at the price typed on the product, none off the shelf: the same price', store(2, {}), 80, [one * 2], null, { products: [{ ...products[0], priceOverride: 40 }] }),
  C('printed whole, its number changed by the shop: from the parts', { ...store(2, {}), storeLines: store(1).storeLines }, one * 2 * 1.3, [one * 2], null, { products: [{ ...products[0], priceOverride: 40 }] }),
  C('printed whole, its product gone from the book: from the parts', store(2, {}), one * 2 * 1.3, [one * 2], null, { products: [] }),
  C('the same with a part the shop added', { ...store(1, { shelfTaken: 2 }, 3), parts: [...store(1).parts, { ...bare, ...own, id: 'PRT-9', name: 'Stand', baseCost: 10 }] }, one * 3 * 1.3 + 13, [one, 10], null, { products }),
  C('a sale from the shelf: its parts hold every piece', store(3, { shelfTaken: 3, fromStock: true }, 3), one * 3 * 1.3, [one * 3], null, { products }),
  C('a job in dollars at its own rate: the costs are the shop\'s money', job([bare], { currency: 'USD', fxRate: 3.75 }), full * 1.3 / 3.75, [full], ['Lantern'], { settings: { currency: 'SAR', defaultMargin: 30, exchangeRates: { USD: 4 } } }),
  C('a host that hands no shelf: as before, nothing filled', job([bare]), 5.2, [4], null, { shelf: null }),
];
fs.writeFileSync(path.join(__dirname, '../test/fixtures/reprice-rates-vectors.json'), JSON.stringify({
  about: 'applyJobEdit(order, { reprice: {} }, { settings, shelf, priceSeenOk: true }): the job\'s price, each part\'s baseCost after (a line total), and the answer\'s ratesFilled (null: absent). `products`: ctx.products. `kept`: the answer\'s costKept. `marked`: every part carries orderLevelCosts after. refused: { ok: false, reason: lines_unpriced, parts: want }, nothing written. Written by scripts/write-reprice-rates-vectors.js; do not edit by hand.',
  cases,
  refused: [
    { why: 'a line that is no product', order: store(1, { storeLines: [{ name: 'Lantern', qty: 1, productId: 'P1' }, { name: 'Mystery', qty: 1, productId: null, unpriced: true }] }), products, want: ['Mystery'] },
    { why: 'a line whose product has no price and no figures', order: store(1, { storeLines: [{ name: 'Bowl', qty: 1, productId: 'P4', unpriced: true }] }), products, want: ['Bowl'] },
    { why: 'pieces off the shelf, and a host that hands no products', order: store(1, { shelfTaken: 2 }, 3), products: null, want: ['Lantern'] },
    { why: 'pieces off the shelf, the product gone from the book', order: store(1, { shelfTaken: 2 }, 3), products: [], want: ['Lantern'] },
  ],
}, null, 1) + '\n');
