'use strict';
/**
 * A reprint, and a product put into the calculator, with a part that has nothing
 * to work a cost out from (Dev Hub, Dec 24): a charged one has no price until
 * figures or a price are typed; one the shop pays for is made, that part's cost
 * unknown and not 0. The rule by its vectors, then the REAL renderer functions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'product-price', 'product-pricing',
  'content-languages', 'part-from-print-file', 'order-new', 'reprint']) require(path.join(ROOT, 'lib', f + '.js'));
const R = globalThis.KhaytReprint, F = globalThis.KhaytPartFromPrintFile;
const V = require('./fixtures/reprint-figures-vectors.json');
const plain = (v) => JSON.parse(JSON.stringify(v));

for (const c of V.reprints) {
  test(`reprint: ${c.why}`, () => {
    const log = [plain(c.original)];
    const out = R.create(c.original.id, log, { settings: V.settings, now: Date.parse('2026-12-24T09:00:00Z'),
      tokens: { tracking: Array(16).fill(1), quoteApproval: Array(16).fill(2), id: [1, 2, 3, 4] },
      inventory: [], consumables: [], clients: [], reason: 'manual', cost: c.cost, price: c.price, partIdBase: 'PRT' });
    assert.deepEqual(log, [c.original], 'the log handed in is not changed');
    if (c.want.refused) { assert.deepEqual(plain(out), { refused: c.want.refused }); return; }
    assert.deepEqual({ price: out.order.price, uncosted: out.uncosted, costs: out.order.parts.map((p) => (p.baseCost === undefined ? null : p.baseCost)) }, c.want);
    assert.ok(!out.order.parts.some((p) => 'uncosted' in p), 'the mark is the cart\'s, not the record\'s');
    assert.deepEqual(F.uncosted(out.order.parts), c.want.uncosted, 'Recalculate names the same parts');
  });
}
for (const c of V.carts) test(`cart: ${c.why}`, () => assert.deepEqual(plain(F.bareMarked(c.parts)), c.want));

const slice = (file, name) => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', file), 'utf8');
  let at = src.indexOf('\nasync function ' + name + '(');
  if (at === -1) at = src.indexOf('\nfunction ' + name + '(');
  assert.ok(at !== -1, file + ' ' + name);
  return src.slice(at + 1, src.indexOf('\n}\n', at) + 3);
};
const inv = fs.readFileSync(path.join(ROOT, 'renderer/inventory.js'), 'utf8');
const CODE = [slice('order-flows.js', 'copyCarryFor'), slice('order-flows.js', 'createLinkedReprint'), slice('order-flows.js', 'logPrintOnce'),
  ...['syncFixedCosts', 'onceFixedCost', 'uncostedInForm', 'filamentPriceBlank', 'unknownFilamentInForm', 'noCostText', 'uncostedInCart', 'loadQuoteTemplate'].map((n) => slice('build.js', n)),
  inv.match(/\nconst cartBefore = [^\n]+\n/)[0], 'var cartCatalogPrice = null;', slice('order-flows.js', 'saidLabourOnly'), slice('order-flows.js', 'reprintInCart'), slice('order-flows.js', 'freeReprintInCart'),
  ...['appendProductParts', 'mergeProductAgain', 'catalogPriceText', 'catalogPriceActive', 'clearCatalogPrice', 'carryTypedPrices', 'quoteFromProduct', 'quoteFromBundle'].map((n) => slice('inventory.js', n))].join('\n')
  + '\nthis.api = { createLinkedReprint, logPrintOnce, uncostedInCart, quoteFromProduct, quoteFromBundle, catalogPriceActive, clearCatalogPrice };';

function desk(products = [], more = {}) {
  const els = {}, saved = [], said = [];
  const el = (id) => (els[id] = els[id] || { id, value: '', checked: false, style: {}, dataset: {} });
  el('margin').value = '30'; el('discountPct').value = '0';
  let n = 0;
  const lib = Object.fromEntries(['KhaytPricing', 'KhaytPrintRates', 'KhaytPartFromPrintFile', 'KhaytOrderNew', 'KhaytProductPricing', 'KhaytProductPrice'].map((k) => [k, globalThis[k]]));
  const box = { console, Math, JSON, Number, String, Object, Array, Set, Date, Uint8Array, Error,
    settings: { ...V.settings, exchangeRates: { USD: 3.75 }, bundles: [{ id: 'B', name: 'Set', productIds: products.map((p) => p.id) }] },
    inventory: [], consumables: [], clients: [], printLog: [], products, ...lib, window: lib,
    $: (sel) => el(String(sel).replace(/^#/, '')), t: (k, v) => k + (v && v.parts ? ':' + v.parts : ''), toast: (m) => said.push(m), uid: (p) => p + (++n),
    num: (v, d) => (Number.isFinite(+v) && v !== '' ? +v : d), clampPositive: (v) => Math.max(0, +v || 0),
    partTotalCost: (p, c, o) => globalThis.KhaytCalculatorCost.partTotalCost(p, c || { inventory: [], settings: box.settings, consumables: [] }, o),
    switchTab() {}, renderBuild() {}, renderExtraLines() {}, updateGrandTotal() {}, renderProductTierChips() {}, formHasPendingPart: () => false, addPart() {}, localName: (p) => p.id,
    bundleMembers: () => products, currentPriceTiers: [], calculateLivePartCost: () => 0, allocateForNewJob: async () => null,
    crypto: { getRandomValues: (b) => b.fill(7) }, NewOrderRules: () => globalThis.KhaytOrderNew, applyReprintMeta: (j, m, l) => R.apply(j, m, l),
    localStorage: { removeItem() {} }, K: { CURRENT_BUILD: 'b' }, shopOverheadPerHour: () => 0,
    recordNewJob: (entry, q, o) => { if (o && o.afterInsert) o.afterInsert(entry); saved.push(entry); },
    currentBuild: [], currentBuildFromProductId: null, currentClientId: null, currentExtraLines: [], currentComponents: [], currentAssemblyQty: 1,
    currentFixedCosts: { labourCost: 0, packagingCost: 0 }, pendingReprintMeta: null, pendingCopyCarry: null, ...more };
  box.newJobPresetRow = () => null;
  vm.createContext(box);
  vm.runInContext(CODE, box);
  return { box, els, saved, said };
}
const two = () => plain(V.reprints[1].original);

test('Reprint in the calculator, charged: the part is named, not saved at the price of the other; a typed price saves it', async () => {
  const { box, els, saved, said } = desk();
  box.api.createLinkedReprint(two(), 'manual', 'billable');
  assert.deepEqual(plain(box.api.uncostedInCart()), ['Hook']);
  assert.deepEqual(said, ['calc.no_part_cost:Hook']);
  await box.api.logPrintOnce(false);
  assert.equal(saved.length, 0);
  els.priceOverride.value = '75';
  await box.api.logPrintOnce(false);
  assert.equal(saved[0].price, 75);
  assert.deepEqual(F.uncosted(saved[0].parts), ['Hook'], 'its cost stays unknown');
});

test('Reprint in the calculator, the shop pays: saved without a question, the cost unknown; not as a quote', async () => {
  const { box, saved } = desk();
  box.api.createLinkedReprint(two(), 'rma', 'shop');
  await box.api.logPrintOnce(true);
  assert.equal(saved.length, 0, 'a quote has a price');
  await box.api.logPrintOnce(false);
  assert.deepEqual([saved[0].price, saved[0].reprintNoCharge, 'baseCost' in saved[0].parts[1], 'uncosted' in saved[0].parts[1]], [0, true, false, false]);
});

const [full, bare] = two().parts;
const P = (id, parts, more) => ({ id, parts: plain(parts), ...more });

test('a product with a part without figures: no price from the rest; its typed price is the job\'s, 0 included', async () => {
  for (const [typed, price] of [[undefined, null], ['', null], [50, 50], ['0', 0]]) {
    const { box, els, saved } = desk([P('A', [full, bare], typed === undefined ? {} : { priceOverride: typed })]);
    box.api.quoteFromProduct('A');
    assert.deepEqual(plain(box.api.uncostedInCart()), ['Hook'], 'marked either way');
    await box.api.logPrintOnce(false);
    assert.deepEqual(saved.map((o) => o.price), price === null ? [] : [price], String(typed));
    assert.equal(els.priceOverride.value, '');
  }
});

test('a product with its own rates (labour once) is marked too, and added twice is still one line of 2', () => {
  const { box } = desk([P('A', [full, bare], { rates: { laborRate: 90, prepTime: 0.25, postTime: 0.5 } })]);
  box.api.quoteFromProduct('A'); box.api.quoteFromProduct('A');
  assert.deepEqual(box.currentBuild.map((p) => [p.qty, p.uncosted === true, 'baseCost' in p]), [[2, false, true], [2, true, false]]);
});

test('typed prices add up, and go when a product without one joins; a price the shop typed stays', () => {
  const list = [P('A', [full], { priceOverride: 50 }), P('B', [full], { priceOverride: 20.5 }), P('C', [full])];
  const field = (steps) => { const d = desk(list); steps(d.box.api, d.els, d.box); return d.els.priceOverride.value; };
  assert.equal(field((a) => { a.quoteFromProduct('A'); a.quoteFromProduct('B'); a.quoteFromProduct('A'); }), '120.5');
  assert.equal(field((a) => { a.quoteFromProduct('A'); a.quoteFromProduct('C'); }), '');
  assert.equal(field((a) => { a.quoteFromProduct('C'); a.quoteFromProduct('A'); }), '', 'the other product\'s price is not dropped');
  assert.equal(field((a, els) => { a.quoteFromProduct('A'); els.priceOverride.value = '99'; a.quoteFromProduct('B'); }), '99');
  assert.equal(field((a, els, box) => { a.quoteFromProduct('A'); box.currentBuild = []; a.quoteFromProduct('B'); }), '20.5', 'a cleared cart\'s price is gone');
  assert.equal(field((a, els, box) => { a.quoteFromProduct('A'); box.currentBuild.push({ id: 'HAND', baseCost: 5 }); a.quoteFromProduct('B'); }), '50', 'a part added by hand: the total is the shop\'s to change');
  assert.equal(field((a) => a.quoteFromBundle('B')), '', 'a set with one product without a typed price');
});

const W = require('./fixtures/product-job-price-vectors.json');
for (const c of W.cases) {
  test(`a product's typed price as the job's: ${c.why}`, async () => {
    const { box, els, saved } = desk(c.products, { clients: c.clients || [] });
    Object.assign(box.settings, W.settings, c.settings);
    if (c.currency) els.calcCurrency = { value: c.currency };
    if (c.clientId) box.currentClientId = c.clientId;
    for (const id of c.add) box.api.quoteFromProduct(id);
    if (c.discountPct) els.discountPct.value = String(c.discountPct);
    if (c.shippingCost) els.shippingCost = { value: String(c.shippingCost) };
    const fx = globalThis.KhaytOrderNew.jobCurrency({ currency: c.currency, clientId: c.clientId }, box.settings, c.clients || []).fx;
    assert.equal(globalThis.KhaytProductPrice.jobPrice(c.add.map((id) => c.products.find((p) => p.id === id)), fx), c.want.typed);
    assert.equal(els.priceOverride.value, c.want.typed === null ? '' : String(c.want.typed));
    await box.api.logPrintOnce(false);
    const o = saved[0];
    assert.deepEqual({ price: o.price, currency: o.currency, source: o.priceSource || 'base' }, { price: c.want.price, currency: c.want.currency, source: c.want.source });
    const tax = globalThis.KhaytTax.computeTax(o.price, globalThis.KhaytTax.profileFromSettings(box.settings));
    assert.deepEqual([tax.subtotal, tax.total], [c.want.subtotal, c.want.total]);
  });
}

test('the price from a product follows the job\'s currency, goes with its parts, and can be cleared', () => {
  const { box, els } = desk([P('A', [full], { priceOverride: 75 })]);
  box.api.quoteFromProduct('A');
  assert.equal(box.api.catalogPriceActive(), true);
  els.calcCurrency = { value: 'USD' };
  assert.equal(box.api.catalogPriceActive(), true);
  assert.equal(els.priceOverride.value, '20', '75 SAR at 3.75');
  // Taken out to be edited: still this product's.
  const [part] = box.currentBuild; box.currentBuild = [];
  els.btnAddPart = { dataset: { editing: '1', editingId: part.id } };
  assert.equal(box.api.catalogPriceActive(), true);
  els.btnAddPart = { dataset: {} };
  assert.equal(box.api.catalogPriceActive(), false);
  assert.equal(els.priceOverride.value, '', 'the part was removed');
  box.api.quoteFromProduct('A');
  box.api.clearCatalogPrice();
  assert.deepEqual([els.priceOverride.value, box.api.catalogPriceActive()], ['', false]);
  box.currentBuild = []; box.api.quoteFromProduct('A');
  els.priceOverride.value = '99';
  assert.deepEqual([box.api.catalogPriceActive(), els.priceOverride.value], [false, '99'], 'typed here: the shop\'s own');
});

test('a reprint at labour alone, as its original was sold, is priced and says so', () => {
  const { box, said } = desk();
  box.api.createLinkedReprint(plain(V.reprints[3].original), 'manual', 'billable');
  assert.deepEqual([plain(box.api.uncostedInCart()), said], [[], ['js.labour_only:Hook']]);
});

test('wiring: the calculator says where the price came from, with a button to clear it', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  assert.match(html, /id="calcFromProductLine"[^>]*role="status"[\s\S]{0,200}id="calcClearProductPrice"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'renderer/build.js'), 'utf8'), /catalogPriceActive\(\)[\s\S]{0,1000}clearCatalogPrice\(\); updateGrandTotal\(\);/);
  assert.match(inv, /clearCatalogPrice\(\); \/\/ a level picked here/);
});

test('a reprint cleared from the calculator does not make the next job free or link it', async () => {
  const { box, saved } = desk([P('A', [full], { priceOverride: 50 })]);
  box.api.createLinkedReprint(two(), 'rma', 'shop');
  box.currentBuild = [];
  box.api.quoteFromProduct('A');
  await box.api.logPrintOnce(false);
  assert.deepEqual([saved[0].price, 'reprintOf' in saved[0]], [50, false]);
});

test('the link to the failed job stays when a part is edited and another added', async () => {
  const { box, els, saved } = desk();
  box.api.createLinkedReprint(two(), 'manual', 'billable');
  box.currentBuild = [{ ...box.currentBuild[1], uncosted: undefined, printWeight: 10, printTime: 1, baseCost: 3 }, { id: 'NEW', name: 'x', baseCost: 1 }];
  els.priceOverride.value = '80';
  await box.api.logPrintOnce(false);
  assert.deepEqual([saved[0].price, saved[0].reprintOf], [80, 'INV-2026-0007']);
});
