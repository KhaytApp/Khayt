'use strict';
/**
 * The desk's Duplicate saves what a paired phone's copy saves (Fable on #3373,
 * M1). The REAL renderer functions run here — order-flows.js duplicateOrder,
 * then its Save (logPrintOnce), with build.js syncFixedCosts — against a fake
 * form and the real money library, over every job in
 * test/fixtures/duplicate-job-vectors.json that the route copied. The record
 * the desk would write must price, cost and carry what the route's did; a
 * calculator left dirty by the job before (stale components, a typed price,
 * rush, a deposit, another margin) must not leak into the copy.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'product-price',
  'product-pricing', 'content-languages', 'part-from-print-file', 'order-new', 'record-duplicate']) require(path.join(ROOT, 'lib', f + '.js'));
const N = globalThis.KhaytOrderNew;
const VECTORS = require(path.join(ROOT, 'test/fixtures/duplicate-job-vectors.json'));

const slice = (file, name) => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', file), 'utf8');
  let at = src.indexOf('\nasync function ' + name + '(');
  if (at === -1) at = src.indexOf('\nfunction ' + name + '(');
  assert.ok(at !== -1, file + ' ' + name);
  return src.slice(at + 1, src.indexOf('\n}\n', at) + 3);
};
const CODE = [slice('order-flows.js', 'copyCarryFor'), slice('order-flows.js', 'reprintInCart'), slice('order-flows.js', 'freeReprintInCart'), slice('order-flows.js', 'saidLabourOnly'), slice('order-flows.js', 'duplicateOrder'),
  slice('order-flows.js', 'logPrintOnce'), ...['syncFixedCosts', 'uncostedInForm', 'filamentPriceBlank', 'unknownFilamentInForm', 'noCostText', 'uncostedInCart', 'addPart'].map((n) => slice('build.js', n))].join('\n')
  + '\nthis.api = { duplicateOrder, logPrintOnce, addPart, uncostedInCart };';

/** The calculator, dirty from the job before, over a copy of `book`. */
function desk(book, overheadPerHour) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { id, value: '', checked: false, style: {}, dataset: {}, dispatchEvent() {} });
  el('margin').value = '99'; el('priceOverride').value = '500'; el('depositAmount').value = '50';
  el('priceRoundStep').value = '5'; el('calcRushFee').checked = true; el('discountPct').value = '0';
  const saved = [];
  // The lib and the renderer share ONE global in the app: newOrder costs
  // components from the window's shelf when Save passes none (order-new.js componentsCost).
  globalThis.consumables = book.consumables;
  const box = {
    CustomEvent: class {}, Event: class {}, document: { dispatchEvent() {} },
    console, Math, JSON, Number, String, Object, Array, Set, Date, Uint8Array, Error,
    settings: book.settings, inventory: book.inventory, consumables: book.consumables, clients: book.clients, printLog: book.printLog,
    $: (sel) => el(String(sel).replace(/^#/, '')),
    t: (k, v) => k + (v && v.parts ? ':' + v.parts : ''), said: [], toast(m) { box.said.push(m); }, uid: (p) => p + Math.random().toString(36).slice(2, 8),
    num: (v, d) => (Number.isFinite(+v) && v !== '' ? +v : d), clampPositive: (v) => Math.max(0, +v || 0),
    switchTab() {}, renderBuild() {}, renderExtraLines() {}, updateGrandTotal() {},
    formHasPendingPart: () => false, saveBuildDraft() {}, renderExtraMaterials() {}, renderColourLines() {}, renderConsumableLines() {}, renderPriceTiers() {},
    currentPriceTiers: [], calculateLivePartCost: () => 0, editingOnce: () => null, formPartMarked: () => false, formPerLine: () => false,
    KhaytPricing: globalThis.KhaytPricing, KhaytPrintRates: globalThis.KhaytPrintRates, KhaytPartFromPrintFile: globalThis.KhaytPartFromPrintFile, allocateForNewJob: async () => null, newJobPresetRow: () => null,
    crypto: { getRandomValues: (b) => b.fill(7) }, NewOrderRules: () => N, localStorage: { removeItem() {} }, K: { CURRENT_BUILD: 'b' },
    shopOverheadPerHour: () => overheadPerHour,
    recordNewJob: (entry) => { saved.push(entry); },
    KhaytRecordDuplicate: globalThis.KhaytRecordDuplicate,
    // Left by the job before.
    currentBuild: [{ id: 'OLD', name: 'stale', printWeight: 500, baseCost: 99 }], currentBuildFromProductId: 'OLD-PRODUCT',
    currentClientId: 'C-OLD', currentExtraLines: [{ label: 'old', amount: 40 }],
    currentComponents: [{ consumableId: 'K1', qtyPerUnit: 50 }], currentAssemblyQty: 9,
    currentFixedCosts: { labourCost: 33, packagingCost: 4 },
    pendingReprintMeta: { of: 'X' }, pendingCopyCarry: null,
  };
  vm.createContext(box);
  vm.runInContext(CODE, box);
  return { box, els, saved };
}

const MONEY = ['price', 'labourCost', 'packagingCost', 'overheadCost', 'componentsCost', 'shippingCost', 'discountPct', 'margin',
  'currency', 'fxRate', 'clientId', 'clientRef', 'productId', 'project', 'notes', 'internalNotes', 'invoiceNotes', 'status'];
const pick = (o) => Object.fromEntries(MONEY.map((k) => [k, o[k] === undefined ? null : o[k]]));
const partsOf = (o) => (o.parts || []).map((p) => ({ name: p.name, qty: p.qty, baseCost: p.baseCost, orderLevelCosts: p.orderLevelCosts || false }));
const plain = (v) => JSON.parse(JSON.stringify(v));

test('the desk saves every copy the route made: the same price, costs, parts and notes', async () => {
  const copied = VECTORS.cases.filter((c) => c.expect.status === 201 && !c.viaToken && Object.keys(c.body).length === 0);
  assert.ok(copied.length >= 15);
  for (const c of copied) {
    const book = plain(c.book);
    const { box, saved } = desk(book, c.overheadPerHour);
    box.api.duplicateOrder(c.id);
    await box.api.logPrintOnce(c.expect.order.status === 'quote');
    assert.equal(saved.length, 1, c.name);
    const mine = plain(saved[0]);
    assert.deepEqual(pick(mine), pick(c.expect.order), c.name);
    assert.deepEqual(partsOf(mine), partsOf(c.expect.order), c.name);
    assert.deepEqual(mine.components || [], c.expect.order.components || [], c.name + ': components');
    assert.equal(mine.assemblyQty || 1, c.expect.order.assemblyQty || 1, c.name + ': assemblyQty');
    assert.ok(!mine.rushEnabled && !mine.priceOverride && !(mine.paidAmount > 0), c.name + ': nothing typed for the job before');
  }
});

test('the components case the review measured: 15.66 at the desk, as on the phone (was 4.86)', async () => {
  const c = VECTORS.cases.find((x) => x.name.startsWith('components and assemblyQty 4'));
  const { box, saved } = desk(plain(c.book), 0);
  box.api.duplicateOrder(c.id);
  await box.api.logPrintOnce(false);
  assert.equal(saved[0].price, 15.66);
  assert.equal(c.expect.order.price, 15.66);
});

test('a copy\'s notes ride only with its own parts: a cart cleared and filled again takes none', async () => {
  const c = VECTORS.cases.find((x) => x.name.startsWith('a paid, shipped, archived job'));
  const { box, saved } = desk(plain(c.book), 0);
  box.api.duplicateOrder(c.id);
  box.currentBuild = [{ id: 'PRT-other', name: 'Other', printWeight: 10, printTime: 1, spoolCost: 90, spoolWeight: 1000, qty: 1, baseCost: 2 }];
  await box.api.logPrintOnce(false);
  assert.deepEqual([saved[0].notes, saved[0].internalNotes, saved[0].invoiceNotes], ['', '', '']);
  // And with the copy's parts still in, they are carried; after a Save, gone.
  const d = desk(plain(c.book), 0);
  d.box.api.duplicateOrder(c.id);
  await d.box.api.logPrintOnce(false);
  assert.equal(d.saved[0].notes, 'two holes');
  assert.equal(d.box.pendingCopyCarry, null);
});

test('a Duplicate ends a reprint the calculator was holding', () => {
  const c = VECTORS.cases[0];
  const { box } = desk(plain(c.book), 0);
  box.api.duplicateOrder(c.id);
  assert.equal(box.pendingReprintMeta, null);
});

// A finished job cannot be edited, so its copy is the only place to give a part its figures (Dev Hub, Dec 24).
const uncostedBook = () => ({ settings: { currency: 'SAR', defaultMargin: 30 }, inventory: [], consumables: [], clients: [], printLog: [
  { id: 'J1', status: 'delivered', price: 120, project: 'Lamp', shippingCost: 10, parts: [
    { id: 'a', name: 'Base', printFileId: 'PF0', printWeight: 100, printTime: 2, spoolCost: 80, spoolWeight: 1000, qty: 1, baseCost: 9 },
    { id: 'b', name: 'Lantern', printFileId: 'PF1', qty: 1 }] },
  { id: 'J2', status: 'delivered', price: 120, parts: [] },
  { id: 'J3', status: 'delivered', price: 120, shippingCost: 10, extraLines: [{ label: 'line', amount: 7 }], parts: [{ id: 'c', name: 'Lantern', printWeight: 50, printTime: 3, qty: 1, baseCost: 20 }] }] });

test('a copy with an uncosted part opens in the cart, named, and is not saved at the price of the rest', async () => {
  for (const [id, names] of [['J1', 'Lantern'], ['J3', 'Lantern']]) {
    const { box, els, saved } = desk(uncostedBook(), 0);
    box.api.duplicateOrder(id);
    assert.deepEqual(plain(box.api.uncostedInCart()), [names], id);
    assert.deepEqual(plain(box.said), ['calc.no_part_cost:' + names]);
    await box.api.logPrintOnce(false);
    await box.api.logPrintOnce(true);
    assert.equal(saved.length, 0, 'neither a job nor a quote');
    assert.ok(box.currentBuild.some((p) => p.uncosted), 'the cart keeps the part');
    const at = box.currentBuild.findIndex((p) => p.uncosted);
    box.currentBuild[at].agreedPrice = 70;
    assert.deepEqual(plain(box.api.uncostedInCart()), [], 'the client\'s own price list prices it');
    delete box.currentBuild[at].agreedPrice;
    els.priceOverride.value = '90';
    await box.api.logPrintOnce(false);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].priceOverride, 90);
    const p = saved[0].parts.find((x) => x.name === 'Lantern');
    assert.ok(!('uncosted' in p) && !('baseCost' in p), 'saved with no cost, so Recalculate still names it');
  }
  const none = desk(uncostedBook(), 0);
  none.box.api.duplicateOrder('J2');
  assert.deepEqual([plain(none.box.said), none.box.currentBuild[0].id], [['oe.dup_nothing'], 'OLD'], 'no parts: the cart is left alone');
});

test('Edit then Update: the mark goes only when the part costs something', async () => {
  const { box, els, saved } = desk(uncostedBook(), 0);
  box.api.duplicateOrder('J1');
  const part = box.currentBuild.pop();
  for (const id of ['partName', 'printWeight', 'btnAddPart']) box.$('#' + id);
  els.btnAddPart.dataset = { editing: '1', editingId: part.id, editingAt: '1', editingUncosted: '1' };
  els.partName.value = 'Lantern';
  // In the form, neither figure: still named, and Save puts it back instead of dropping it.
  box.snapshotPartFromForm = () => ({ name: 'Lantern', qty: 1, printWeight: 0, printTime: 0, unitCost: 0, baseCost: 74.25 });
  assert.deepEqual(plain(box.api.uncostedInCart()), ['Lantern']);
  await box.api.logPrintOnce(false);
  assert.equal(saved.length, 0);
  assert.deepEqual([box.currentBuild.length, box.currentBuild[1].uncosted, 'baseCost' in box.currentBuild[1], els.btnAddPart.dataset.editingUncosted], [2, true, false, undefined]);
  // Figures, but no rates: it costs 0, so still no price.
  box.formHasPendingPart = () => els.printWeight.value !== '';
  const edit = () => { box.currentBuild.pop(); els.printWeight.value = '50'; els.partName.value = 'Lantern'; els.btnAddPart.dataset = { editing: '1', editingId: part.id, editingAt: '1', editingUncosted: '1' }; };
  edit();
  assert.deepEqual(plain(box.api.uncostedInCart()), ['Lantern']);
  box.api.addPart();
  assert.equal(box.currentBuild[1].uncosted, true);
  // Rates now, but nothing typed for its filament: the cost would leave the material out.
  edit();
  box.calculateLivePartCost = () => 12;
  box.$('#spoolCost'); els.spoolCost.value = '';
  assert.deepEqual(plain(box.api.uncostedInCart()), ['Lantern']);
  // Figures, rates and the filament's price.
  els.spoolCost.value = '80';
  box.snapshotPartFromForm = () => ({ name: 'Lantern', qty: 1, printWeight: 50, printTime: 3, unitCost: 12, baseCost: 12 });
  await box.api.logPrintOnce(false);
  assert.equal(saved.length, 1);
  assert.deepEqual(plain(saved[0].parts.map((p) => [p.name, p.baseCost > 0, 'uncosted' in p])), [['Base', true, false], ['Lantern', true, false]]);
});
