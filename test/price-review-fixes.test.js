'use strict';
/** Fable's read of the reprint branch (Dec 24): a product's price in a changed cart, a price below 0, and a quote nobody has priced. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'content-languages', 'order-new', 'order-edit', 'part-from-print-file', 'wa-template', 'whatsapp-message', 'order-status', 'shop-documents']) require('../lib/' + f + '.js');
const PP = require('../lib/product-price.js');
const { KhaytOrderEdit: E, KhaytOrderStatus: ST, KhaytWhatsappMessage: WM, KhaytShopDocuments: SD, KhaytPartFromPrintFile: F, KhaytOrderMoney: M } = globalThis;
const settings = { currency: 'SAR' };
const waiting = (over) => ({ id: 'j1', project: 'Lamp', status: 'quote', date: '2026-12-24', clientId: 'C', price: 0, priceToSet: true, parts: [{ name: 'Lid', material: 'PLA', qty: 1 }], ...over });

test('vectors: a product’s price while the cart is still the product', () => {
  const { cases } = require('./fixtures/product-price-kept-vectors.json');
  assert.equal(cases.length, 13);
  for (const c of cases) assert.equal(PP.stillProducts(c.taken, c.parts), c.want, c.why);
});

/** The calculator's own functions, with a cart. */
function calc() {
  const src = read('renderer/inventory.js');
  const from = src.indexOf('let cartCatalogPrice'), to = src.indexOf('function quoteFromProduct(');
  const els = { '#priceOverride': { value: '' }, '#btnAddPart': { dataset: {} } };
  const ctx = vm.createContext({ KhaytProductPrice: PP, $: (s) => els[s] || null, settings, els });
  vm.runInContext('let currentBuild = []; let currentClientId = null;' + src.slice(from, to)
    + ';this.api = { set: (b) => { currentBuild = b; }, carry: carryTypedPrices, active: catalogPriceActive, ended: catalogPriceHasEnded };', ctx);
  return { els, ...ctx.api };
}
const fifty = { id: 'P', priceOverride: 50, parts: [] };

test('the calculator: a part added or more pieces end the product’s price, and it says so', () => {
  for (const cart of [[{ id: 'a', qty: 1 }, { id: 'x', qty: 1 }], [{ id: 'a', qty: 10 }]]) {
    const c = calc();
    c.set([{ id: 'a', qty: 1 }]); c.carry([fifty], []);
    assert.deepEqual([c.active(), c.els['#priceOverride'].value, c.ended()], [true, '50', false]);
    c.set(cart);
    assert.deepEqual([c.active(), c.els['#priceOverride'].value, c.ended()], [false, '', true]);
    c.els['#priceOverride'].value = '70';
    assert.equal(c.ended(), false, 'a typed price is the shop’s');
  }
});

test('the calculator: the product again adds up; a part being edited doesn’t end it', () => {
  const c = calc();
  c.set([{ id: 'a', qty: 1 }]); c.carry([fifty], []);
  const before = [{ id: 'a', qty: 1 }];
  c.set([{ id: 'a', qty: 2 }]); c.carry([fifty], before);
  assert.deepEqual([c.active(), c.els['#priceOverride'].value], [true, '100']);
  c.set([]); c.els['#btnAddPart'].dataset = { editing: '1', editingId: 'a' };
  assert.equal(c.active(), true);
  c.set([{ id: 'a', qty: 3 }]); c.els['#btnAddPart'].dataset = {};
  assert.deepEqual([c.active(), c.ended()], [false, true]);
});

test('the calculator: the product’s price stands beside the page’s untouched example, not beside a part somebody is filling in', () => {
  const src = read('renderer/inventory.js');
  const line = src.split('\n').find((l) => l.startsWith('const cartBefore'));
  for (const [example, want] of [[true, '50'], [false, '']]) {
    const c = calc();
    // Asked before the product goes in: the cart is empty, so the form counts (build.js formHasPendingPart).
    const before = vm.runInNewContext(`${line}; cartBefore()`, { currentBuild: [], formHasPendingPart: () => true, formIsExample: () => example });
    c.set([{ id: 'a', qty: 1 }]); c.carry([fifty], [...before]);
    assert.equal(c.els['#priceOverride'].value, want);
  }
});

test('a price below 0 is refused and changes nothing', () => {
  const o = waiting(), was = JSON.stringify(o);
  assert.deepEqual({ ...E.applyJobEdit(o, { price: -5, notes: 'x' }, { settings, clients: [] }) }, { ok: false, reason: 'bad_price', step: 'price', changed: false });
  assert.equal(JSON.stringify(o), was);
  E.applyDetails(o, { price: -5 }, { settings, clients: [] });
  assert.equal(o.priceToSet, true);
});

test('a quote whose price is still to be set can be cancelled, not accepted', () => {
  for (const o of [waiting(), waiting({ status: 'on_hold', hasQuote: true })]) {
    const g = ST.gate(o, 'pending', { settings, orders: [] });
    assert.deepEqual([g.ok, g.block.code, g.block.params], [false, 'price_to_set', { parts: 'Lid', count: 1 }]);
    assert.equal(ST.gate(o, 'cancelled', { settings, orders: [] }).ok, true);
  }
  assert.equal(ST.gate(waiting({ status: 'pending' }), 'printing', { settings, orders: [] }).ok, true, 'a job already taken goes on');
  const { priceToSet, ...set } = waiting({ price: 40 });
  assert.equal(ST.gate(set, 'pending', { settings, orders: [] }).ok, true);
  assert.match(read('renderer/invoicing.js'), /function approveQuote[\s\S]{0,260}refuseWithoutPrice\(order\)/);
});

test('the customer reads "price to be set", never 0', () => {
  assert.equal(WM.valuesFor({ order: waiting(), lang: 'en', values: { price: '0', currency: 'SAR' } }).price, 'price to be set');
  assert.equal(WM.valuesFor({ order: waiting(), lang: 'ar', values: { price: '0', currency: 'SAR' } }).currency, '');
  assert.equal(WM.valuesFor({ order: { id: 'a', price: 0 }, lang: 'en', values: { price: '0' } }).price, '0');
  const mctx = { settings, clients: [] };
  const ctx = { settings, clients: [], t: (k) => k, escapeHtml: String, jobRef: (o) => o.id, fmtPrice: (n) => n.toFixed(2), localName: (c) => c.nameEn,
    today: '2026-12-24', brandMark: '', orderToBase: (n) => +n || 0, payStatus: () => 'unpaid', orderOwedBase: (o) => M.orderOwedBase(o, mctx), orderRevenueBase: (o) => +o.price || 0 };
  const html = (o) => SD.clientStatementHtml({ id: 'C', nameEn: 'Ann' }, [o], ctx);
  assert.match(html(waiting({ status: 'pending' })), /job\.price_tbd/);
  assert.doesNotMatch(html({ ...waiting({ status: 'pending' }), priceToSet: false }), /job\.price_tbd/);
});
