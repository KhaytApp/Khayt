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
  'product-pricing', 'content-languages', 'order-new', 'record-duplicate']) require(path.join(ROOT, 'lib', f + '.js'));
const N = globalThis.KhaytOrderNew;
const VECTORS = require(path.join(ROOT, 'test/fixtures/duplicate-job-vectors.json'));

const slice = (file, name) => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', file), 'utf8');
  let at = src.indexOf('\nasync function ' + name + '(');
  if (at === -1) at = src.indexOf('\nfunction ' + name + '(');
  assert.ok(at !== -1, file + ' ' + name);
  return src.slice(at + 1, src.indexOf('\n}\n', at) + 3);
};
const CODE = [slice('order-flows.js', 'copyCarryFor'), slice('order-flows.js', 'duplicateOrder'),
  slice('order-flows.js', 'logPrintOnce'), slice('build.js', 'syncFixedCosts')].join('\n')
  + '\nthis.api = { duplicateOrder, logPrintOnce };';

/** The calculator, dirty from the job before, over a copy of `book`. */
function desk(book, overheadPerHour) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { id, value: '', checked: false, style: {} });
  el('margin').value = '99'; el('priceOverride').value = '500'; el('depositAmount').value = '50';
  el('priceRoundStep').value = '5'; el('calcRushFee').checked = true; el('discountPct').value = '0';
  const saved = [];
  // The lib and the renderer share ONE global in the app: newOrder costs
  // components from the window's shelf when Save passes none (order-new.js componentsCost).
  globalThis.consumables = book.consumables;
  const box = {
    console, Math, JSON, Number, String, Object, Array, Set, Date, Uint8Array, Error,
    settings: book.settings, inventory: book.inventory, consumables: book.consumables, clients: book.clients, printLog: book.printLog,
    $: (sel) => el(String(sel).replace(/^#/, '')),
    t: (k) => k, toast() {}, uid: (p) => p + Math.random().toString(36).slice(2, 8),
    num: (v, d) => (Number.isFinite(+v) && v !== '' ? +v : d), clampPositive: (v) => Math.max(0, +v || 0),
    switchTab() {}, renderBuild() {}, renderExtraLines() {}, updateGrandTotal() {},
    formHasPendingPart: () => false, addPart() {}, allocateForNewJob: async () => null,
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
