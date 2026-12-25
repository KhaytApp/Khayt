'use strict';
/**
 * Inventory, the refined look (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 442:151, approved by Turki on Dec 25):
 * the stock list, Running short, the rest folded. The tests follow the table of
 * ~/Khayt-proposals/desktop-refined-look/where-is-it-now.md: every line the old page had is still
 * reached. Drives the real renderer/inventory-view.js, inventory-list-ui.js and inventory.js over the
 * real renderer/index.html.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const MODULES = ['../lib/html-tag.js', '../renderer/format.js', '../renderer/currency.js', '../lib/order-status.js', '../renderer/app-helpers.js', '../renderer/icons.js',
  '../lib/order-deduction.js', '../lib/spool-edit.js', '../lib/reorder.js', '../lib/inventory-units.js', '../lib/purchase-orders.js', '../lib/material-cost.js', '../lib/colour-name.js',
  '../lib/consumable-categories.js', '../lib/consumable-reorder.js', '../lib/inventory-list.js', '../lib/filament-catalog.js'];
const FRESH = ['../renderer/inventory-list-ui.js', '../renderer/inventory-view.js', '../renderer/inventory.js'];

function page(state = {}, { lang, open } = {}) {
  const dom = setupDom();
  const i18n = dom.loadI18n();
  if (lang) { delete require.cache[require.resolve(`../renderer/locales/${lang}.js`)]; require(`../renderer/locales/${lang}.js`); i18n.set(lang); }
  if (open) localStorage.setItem('khayt.inventory.open', JSON.stringify(open));
  for (const m of MODULES) require(m);
  dom.seedState({ activeLocation: null, partGramsConsumed: globalThis.KhaytOrderDeduction.partGramsConsumed, ...state,
    settings: { currency: 'SAR', lowStockThreshold: 200, mode: 'business', ...state.settings } });
  globalThis.fetch = () => new Promise(() => {});
  globalThis.MutationObserver = window.MutationObserver;
  const said = [], saved = { n: 0 };
  Object.assign(globalThis, { populateFilamentDropdown() {}, updateNotifBadge() {}, renderSupplierPriceHistory() {}, renderDashboard() {}, populatePoSupplierSelect() {},
    populateInvLocationField() {}, toast: (m) => said.push(m), saveAll: () => { saved.n += 1; }, shopName: () => 'Shop' });
  for (const m of FRESH) { delete require.cache[require.resolve(m)]; Object.assign(globalThis, require(m)); }
  window.KhaytInventoryView = globalThis.KhaytInventoryView;
  const doc = globalThis.document;
  // shell.js's two dialogs, as thin as they can be: what goes in is on the page, Save calls onSave.
  const put = (html) => { const d = doc.createElement('div'); d.innerHTML = String(html); doc.body.appendChild(d); return d; };
  Object.assign(globalThis, { _escHandlerStack: [], appendStackedModal: put,
    openFormModal: (o) => { const d = put(`<div class="modal">${o.bodyHtml}<button class="btn primary"></button></div>`); d.querySelector('button').onclick = async () => { await o.onSave(d); d.remove(); }; } });
  Element.prototype.scrollIntoView = () => {};
  globalThis.KhaytInventoryView.wire();
  globalThis.renderInventory(); globalThis.renderConsumables(); globalThis.renderSuppliers(); globalThis.renderPurchaseOrders();
  // Blocks, buttons and the dots between figures read as separate words, as they look.
  const words = (e) => [...e.childNodes].map((n) => (n.nodeType !== 1 ? n.textContent : /^(DIV|TD|LI|BUTTON|P)$/.test(n.tagName) || n.classList.contains('iv-sep') ? ` ${words(n)} ` : words(n))).join('');
  const text = (sel) => { const e = typeof sel === 'string' ? doc.querySelector(sel) : sel; return e ? words(e).replace(/[\u2068\u2069]/g, '').replace(/\s+/g, ' ').trim() : null; };
  return { dom, doc, said, saved, text, row: (id) => doc.querySelector(`#inventoryTable tr[data-inv-id="${id}"]`),
    short: () => [...doc.querySelectorAll('#invShortRows > li')].map((li) => text(li)), $: (s) => doc.querySelector(s) };
}
function on(name, state, opts, body) {
  test(name, async () => { const p = page(state, opts); try { await body(p); } finally { p.dom.teardown(); } });
}

const spool = (id, material, weight, more) => ({ id, material, brand: 'Maker', color: '#0a0a0a', weight, cost: 100, reorderPoint: 300, ...more });
const job = (id, spoolId, grams, more) => ({ id, project: 'Job ' + id, status: 'pending', parts: [{ filamentId: spoolId, printWeight: grams, qty: 1 }], ...more });
const SUP = { id: 'SUP', name: 'Nylon House', leadDays: 3, phone: '+966 500 000 000', website: 'https://s.example/shop?a=1&b=2' };
const SHELF = [spool('A', 'PLA Black', 1450), spool('B', 'PETG White', 210, { supplierId: 'SUP', color: '#ffffff' })];

on('a shelf: name, what is left, reorder point and cost on each row; the totals under the title', { inventory: SHELF, suppliers: [SUP] }, {}, ({ text, row, $ }) => {
  assert.match(text(row('A')), /^PLA Black Maker 1,450 g – 300 g .*100/);
  assert.equal(row('A').querySelector('.iv-warn'), null, 'nothing amber on a full spool');
  assert.ok(row('B').querySelector('.iv-left.is-low'), 'the short one is');
  assert.match(text('#invValuationSummary'), /^2 spools · 1,660 g · worth .* · 1 running short$/);
  assert.equal($('#invShortLine').hidden, true, 'no job asks for more than there is');
});

on('Running short: the supplier under the name, what is left, the point, about how much, and Reorder', { inventory: SHELF, suppliers: [SUP] }, {}, ({ doc, text, short, $ }) => {
  assert.equal(short().length, 1);
  assert.match(short()[0], /^PETG White Maker · Nylon House · Lead Time.*: 3 days · \+966 500 000 000 · Website.* Left 210 g Reorder point 300 g Order about 390 g Reorder$/i);
  assert.deepEqual([...doc.querySelectorAll('#invShortRows a')].map((a) => a.getAttribute('href')), ['https://wa.me/966500000000', SUP.website]);
  assert.equal(text('#invShortCount'), '1');
  $('#invShortRows [data-iv="reorder"]').click();
  const m = doc.querySelector('.modal');
  assert.ok(m, 'Reorder opens the draft order');
  assert.ok([...m.querySelectorAll('input, textarea')].some((i) => i.value.includes('1000')), 'one whole spool of it');
});

on('nothing runs short: the card is away', { inventory: [SHELF[0]] }, {}, ({ $, text }) => {
  assert.equal($('#invRunningShort').hidden, true);
  assert.doesNotMatch(text('#invValuationSummary'), /short/);
});

on('open jobs need more than there is: one line above, the column and the list say the same', { inventory: SHELF, printLog: [job(1, 'A', 1000), job(2, 'A', 700)] }, {}, ({ text, row, short, $ }) => {
  assert.equal($('#invShortLine').hidden, false);
  assert.equal(text('#invShortLine'), 'Open jobs need 250 g more than you have: PLA Black');
  assert.match(text(row('A')), /1,700 g · 2 jobs/);
  assert.match(short()[0], /^PLA Black .*Left 1,450 g For open jobs 1,700 g Order about 850 g Reorder$/, 'the most urgent stands first');
});

on('several short for jobs: one sentence names each', { inventory: [spool('A', 'PLA', 400), spool('C', 'ASA', 400)], printLog: [job(1, 'A', 500), job(2, 'C', 600)] }, {}, ({ text }) => {
  assert.match(text('#invShortLine'), /^Open jobs need more than you have: (PLA 100 g, ASA 200 g|ASA 200 g, PLA 100 g)$/);
});

on('jobs that name no spool stand under the list', { inventory: SHELF, printLog: [{ id: 9, project: 'Vase', status: 'pending', parts: [{ printWeight: 80, qty: 1 }] }] }, {}, ({ text, $ }) => {
  assert.equal($('#invUnchosen').hidden, false);
  assert.match(text('#invUnchosen'), /80 g · Vase$/);
});

on('Draft orders: one order for each short item that has none yet, in whole spools, to its supplier', { inventory: [...SHELF, spool('C', 'ASA', 0, { reorderPoint: 800 }), spool('D', 'TPU', 10)], suppliers: [SUP], purchaseOrders: [{ id: 'PO1', itemId: 'D', status: 'ordered', qty: 1000 }] }, {}, async ({ doc, short, $, said }) => {
  assert.match(short().find((s) => s.startsWith('TPU')), /On order/);
  $('#btnInvDraftAll').click();
  const m = doc.querySelector('.modal');
  assert.match(m.textContent, /Nylon House/); assert.doesNotMatch(m.textContent, /TPU/, 'what is on order is left out');
  [...m.querySelectorAll('button')].find((b) => /primary/.test(b.className)).click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(purchaseOrders.filter((p) => p.id !== 'PO1').map((p) => [p.itemId, p.qty, p.supplierId || '']).sort(), [['B', 1000, 'SUP'], ['C', 2000, '']]);
  assert.equal(short().filter((s) => /On order/.test(s)).length, 3, 'and the rows say so');
  $('#btnInvDraftAll').click();
  assert.equal(said.at(-1), 'Everything here is already on order.');
});

on('Add spool opens the form with the catalogue and the label scan first; Close puts it away', { inventory: SHELF }, {}, ({ doc, $ }) => {
  const panel = $('#invAddPanel');
  assert.equal(panel.hidden, true);
  $('#btnInvAdd').click();
  assert.equal(panel.hidden, false); assert.equal($('#btnInvAdd').getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement.id, 'invMaterial');
  assert.deepEqual([...panel.querySelectorAll('button')].map((b) => b.id), ['btnInvAddClose', 'btnBrowseCatalog', 'btnScanLabel', 'btnAddInv']);
  for (const id of ['invMaterial', 'invColor', 'invMaterialType', 'invCost', 'invWeight', 'invLot', 'invLocation']) assert.ok(panel.querySelector('#' + id), id);
  $('#btnInvAddClose').click();
  assert.equal(panel.hidden, true); assert.equal(doc.activeElement.id, 'btnInvAdd');
});

on('the "⋯" of the list holds select, labels, lot recall, both imports, the export and automatic drafts', { inventory: SHELF }, {}, ({ doc }) => {
  assert.deepEqual([...doc.querySelectorAll('#invListMenu .ovf-menu :is(button, input)')].map((b) => b.id),
    ['btnInvSelect', 'btnSpoolLabels', 'btnLotRecall', 'btnImportSpoolsCsv', 'btnImportSpoolman', 'btnExportInventoryCsv', 'chkAutoDraftPo']);
});

on('the "⋯" of a row holds everything the row\'s buttons did', { inventory: [spool('A', 'PETG', 500, { priceHistory: [{ date: '2026-10-01', cost: 90 }], dryingLog: [{ date: '2026-01-02' }] })], locations: [{ id: 'L', name: 'Back room' }], testPrints: [{ id: 'T', spoolId: 'A' }] }, {}, ({ row, text }) => {
  const menu = row('A').querySelector('.ovf-menu');
  assert.deepEqual([...menu.querySelectorAll('button')].map((b) => b.dataset.act),
    ['edit-inv', 'adj-inv', 'inv-transfer', 'inv-spool-history', 'inv-price-history', 'inv-test-print', 'inv-dry-log', 'inv-print-label', 'del-inv']);
  assert.ok([...menu.querySelectorAll('button')].every((b) => b.dataset.id === 'A'));
  assert.match(text(menu.querySelector('[data-act="inv-test-print"]')), /1$/, 'how many test prints');
  assert.ok(row('A').querySelector('.iv-sub .iv-warn'), 'dried too long ago is said on the row');
});

on('Select spools: the ticks appear, the actions take the totals\' place, Clear and Escape put them away', { inventory: SHELF }, {}, ({ doc, text, $ }) => {
  const table = $('#inventoryTable');
  assert.equal(table.classList.contains('is-picking'), false);
  $('#btnInvSelect').click();
  assert.ok(table.classList.contains('is-picking'));
  assert.equal($('#invValuationSummary').hidden, true);
  const acts = () => [...doc.querySelectorAll('#invBulkBar [data-inv-bulk]')];
  assert.deepEqual(acts().map((b) => b.dataset.invBulk), ['labels', 'reorder', 'move', 'delete', 'clear']);
  assert.ok(acts().slice(0, 4).every((b) => b.disabled), 'nothing ticked, nothing to do');
  const box = $('[data-inv-check="A"]'); box.checked = true; box.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match(text('#invBulkBar'), /^1 selected/); assert.ok(acts().every((b) => !b.disabled));
  acts().at(-1).click();
  assert.equal(table.classList.contains('is-picking'), false); assert.equal($('#invValuationSummary').hidden, false);
});

on('folded below: price, orders, consumables, suppliers, each with its state and all its tools inside', {
  inventory: SHELF, suppliers: [SUP], purchaseOrders: [{ id: 'PO1', itemId: 'B', itemName: 'PETG', status: 'draft', qty: 1000 }],
  consumables: [{ id: 'C1', name: 'Glue', stock: 1, minStock: 5, unit: 'pc', cost: 3 }, { id: 'C2', name: 'IPA', stock: 9, minStock: 1, unit: 'L', cost: 3 }],
}, { open: ['invFoldOrders'] }, ({ doc, text, $ }) => {
  const state = (id) => text(`#${id} .iv-state`);
  assert.equal(state('invFoldPrice'), 'Nothing has been bought twice yet');
  assert.equal(state('invFoldOrders'), '1 waiting');
  assert.equal(state('invFoldConsumables'), '2 · 1 running short'); assert.ok($('#invFoldConsumables .iv-state').classList.contains('iv-warn'));
  assert.equal(state('invFoldSuppliers'), '1');
  assert.deepEqual([...doc.querySelectorAll('#inventory-tab .iv-fold')].map((d) => d.open), [false, true, false, false], 'what this computer left open is open');
  for (const [fold, inside] of [['invFoldPrice', '#materialCostCard'], ['invFoldOrders', '#poSection'], ['invFoldConsumables', '#btnAddConsumable'], ['invFoldConsumables', '#consCategoryFilter'],
    ['invFoldSuppliers', '#supplierSearch'], ['invFoldSuppliers', '#btnAddSupplier'], ['invFoldSuppliers', '#supplierPriceHistoryChart']]) assert.ok($(`#${fold} ${inside}`), inside);
  assert.match(text('#suppliersTable tbody'), /Nylon House/); assert.match(text('#consumablesTable tbody'), /Glue/); assert.match(text('#poSection'), /PETG/);
});

on('one branch: its own spools, with the line above that says so', { inventory: [spool('A', 'PLA', 500, { locationId: 'L' }), spool('B', 'ASA', 10, { locationId: 'M' })], locations: [{ id: 'L', name: 'Riyadh' }, { id: 'M', name: 'Jeddah' }], activeLocation: 'L' }, {}, ({ row, short, text }) => {
  assert.ok(row('A')); assert.equal(row('B'), null);
  assert.deepEqual(short(), [], 'the other branch\'s shortage is not this one\'s');
  assert.match(text('#invLocationScopeBanner'), /Riyadh/);
});

on('an empty shelf offers Add spool', {}, {}, ({ $, doc }) => {
  assert.equal(doc.querySelectorAll('#inventoryTable tbody [data-act="focus-inv-material"]').length, 1);
  assert.equal($('#invRunningShort').hidden, true); assert.equal($('#invValuationSummary').textContent, '');
});

on('resin and sheets keep their own units in the totals', { inventory: [spool('A', 'PLA', 500), spool('R', 'Grey resin', 900, { materialType: 'resin' })] }, {}, ({ text }) => {
  assert.match(text('#invValuationSummary'), /500 g · 900 mL/);
});

on('Arabic: counted words take their own form', { inventory: [spool('A', 'PLA', 10), spool('B', 'ASA', 10), spool('C', 'PETG', 10)] }, { lang: 'ar' }, ({ text }) => {
  assert.match(text('#invValuationSummary'), /^3 بكرات · .* · 3 أوشكت على النفاد$/);
});

const H = '<img src=x onerror=1>"&\'';
on('a name is never markup, and an address that is not a web address is no link', {
  inventory: [spool('A' + H, 'PLA' + H, 1, { brand: 'Br' + H, lot: 'L' + H, supplierId: 'S1' }), spool('B', 'ASA', 1, { supplierId: 'S2' })],
  suppliers: [{ id: 'S1', name: 'Sup' + H, phone: '5' + H, website: 'javascript:alert(1)' }, { id: 'S2', name: 'Q', website: 'https://s.example/x" onmouseover="alert(1)' }],
  printLog: [job(1, 'A' + H, 50), { id: 2, project: 'P' + H, status: 'pending', parts: [{ printWeight: 5, qty: 1 }] }],
}, {}, ({ doc, text, $ }) => {
  const tab = $('#inventory-tab');
  assert.equal(tab.querySelectorAll('img[src="x"], [onerror], [onmouseover]').length, 0);
  for (const [sel, word] of [['#inventoryTable tbody', 'PLA'], ['#inventoryTable tbody', 'Br'], ['#invShortRows', 'Sup'], ['#invShortLine', 'PLA'], ['#invUnchosen', 'P']]) assert.ok(text(sel).includes(word + H.replace(/\s+/g, ' ')), `${sel} reads as written`);
  assert.doesNotMatch(tab.innerHTML, /&amp;(lt|quot|amp);/, 'escaped once');
  for (const a of doc.querySelectorAll('#invShortRows a')) assert.match(a.getAttribute('href'), /^https:\/\//);
});

test('a "…" menu with no room below opens upwards, and the opened price card doesn\'t say its state twice', () => {
  const read = (f) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
  assert.match(read('renderer/shell.js'), /addEventListener\('toggle'[\s\S]{0,600}classList\.add\('up'\)[\s\S]{0,20}\}, true\)/);
  assert.match(read('renderer/styles.css'), /\.ovf\.up > \.ovf-menu \{ top: auto; bottom:/);
  assert.match(read('renderer/css/inventory.css'), /#invFoldPrice\[open\] \.iv-state \{ display: none; \}/);
});
