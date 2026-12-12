'use strict';
// #128, tenth area: the inventory tab (renderer/inventory.js) on the html`` tag — the spool list, the
// low-stock alert, consumables, suppliers and their reorder list, the catalogue and its filter chips,
// purchase orders, the product editor and the shopping list. The real file is drawn in the app's own page
// (jsdom) with hostile values a shop or a supplier's tag could hold: nothing becomes markup, the words
// still read as written (escaped once, never twice), and the vouched icons and swatches stay markup.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const H = `<img src=x onerror=alert(1)>"'&`;
const clean = (root, label) => {
  assert.ok(root, label + ': drawn');
  assert.equal(root.querySelectorAll('img[src="x"]').length, 0, label + ': no element from a value');
  assert.equal(root.querySelectorAll('[onerror]').length, 0, label + ': no handler from a value');
  // escaped twice shows the entity or the tag as text
  assert.ok(!/&(amp|lt|gt|quot|#39);/.test(root.textContent), label + ': no entity shown as text: ' + (root.textContent.match(/.{0,30}&(amp|lt|gt|quot|#39);.{0,30}/) || [''])[0]);
  assert.ok(!/<(span|div|button|svg|td|tr|option|strong|a) /.test(root.textContent), label + ': no markup shown as text: ' + (root.textContent.match(/.{0,40}<(span|div|button|svg|td|tr|option|strong|a) .{0,40}/) || [''])[0]);
};

const alertIcons = (doc) => doc.querySelectorAll('#reorderAlertsSection svg, #inventoryTable svg').length > 0;

function page(state) {
  const dom = setupDom();
  dom.loadI18n();
  require('../renderer/format.js');
  require('../renderer/currency.js');
  require('../lib/order-status.js');
  require('../renderer/app-helpers.js');
  require('../renderer/icons.js');   // the shared line icons: the vouched SVG must stay markup
  window.KhaytIcons = globalThis.KhaytIcons;
  for (const m of ['../lib/spool-edit.js', '../lib/reorder.js', '../lib/consumable-categories.js', '../lib/consumable-reorder.js',
    '../lib/product-images.js', '../lib/content-languages.js', '../lib/inventory-list.js', '../lib/filament-catalog.js']) {
    try { require(m); } catch (_) { /* not every helper is needed by every screen */ }
  }
  dom.seedState(Object.assign({ settings: { currency: 'SAR', lowStockThreshold: 200 } }, state));
  globalThis.fetch = () => new Promise(() => {});   // the filament catalogue never arrives here
  for (const k of ['populateFilamentDropdown', 'updateNotifBadge', 'renderSupplierPriceHistory', 'renderDashboard', 'populatePoSupplierSelect']) globalThis[k] = globalThis[k] || (() => {});
  globalThis.saveAll = () => {};
  globalThis.toast = () => {};
  globalThis.shopName = () => 'Shop' + H;
  delete require.cache[require.resolve('../renderer/inventory.js')];
  const api = require('../renderer/inventory.js');
  return { dom, api, doc: globalThis.document };
}

const SPOOL = { id: 'S1' + H, material: 'PLA' + H, brand: 'Br' + H, color: '#ff0000', weight: 50, initialWeight: 1000, lot: 'L' + H, colourVariant: 'Red' + H, supplierId: 'SUP1' };
const SUP = { id: 'SUP1', name: 'Sup' + H, phone: '+966 5' + H, website: 'https://s.example/' + H, notes: 'N' + H, purchases: [{ date: '2026-11-01', item: 'It' + H, amount: 12, qty: 1 }], category: 'filament' };

test('inventory: the spool list and its low-stock alert escape every value once', () => {
  const { dom, api, doc } = page({ inventory: [SPOOL], suppliers: [SUP] });
  try {
    api.renderInventory();
    const tbody = doc.querySelector('#inventoryTable tbody');
    clean(tbody, 'spool list');
    assert.ok(tbody.textContent.includes('PLA' + H), 'the material reads as written');
    assert.ok(alertIcons(doc), 'the icons are SVG, not text');
    const row = tbody.querySelector('tr[data-inv-id]');
    assert.match(row.getAttribute('style') || '', /^background: ?rgba\(245,166,35,0\.08\);$/, 'a low spool\'s row is tinted: the fragment is an attribute');
    if (typeof globalThis.renderReorderAlerts === 'function') globalThis.renderReorderAlerts();
    const alert = doc.getElementById('reorderAlertsSection');
    assert.ok(alert && alert.textContent.trim(), 'ALERT'); { clean(alert, 'low stock'); assert.ok(alert.textContent.includes('PLA' + H)); }
  } finally { dom.teardown(); }
});

test('consumables: the list and its category chips escape every value once', () => {
  const { dom, api, doc } = page({ consumables: [{ id: 'C1' + H, name: 'Glue' + H, category: 'cat' + H, stock: 1, minStock: 5, unit: 'pc' + H, cost: 3 }] });
  try {
    api.renderConsumables();
    const host = doc.querySelector('#consumablesTable tbody');
    clean(host, 'consumables');
    assert.ok(host.textContent.includes('Glue' + H));
    assert.match(host.querySelector('tr').getAttribute('style') || '', /^background: ?rgba\(245,166,35,0\.08\);$/, 'a low consumable\'s row is tinted');
  } finally { dom.teardown(); }
});

test('suppliers: the cards and the reorder list escape every value once; the phone link stays a link', () => {
  const { dom, api, doc } = page({ inventory: [SPOOL], suppliers: [SUP] });
  try {
    api.renderSuppliers();
    const host = doc.querySelector('#suppliersTable tbody');
    clean(host, 'suppliers');
    assert.ok(host.textContent.includes('Sup' + H));
    api.renderSupplierReorderList();
    const re = doc.getElementById('supplierReorderList');
    assert.ok(re && re.textContent.trim(), 'REORDER'); {
      clean(re, 'reorder');
      assert.ok(re.textContent.includes('Sup' + H), 'the supplier reads');
      const wa = re.querySelector('a[href^="https://wa.me/"]');
      assert.ok(wa, 'WA'); assert.ok(!wa.getAttribute('href').includes('<'), 'the number is only digits');
    }
  } finally { dom.teardown(); }
});

test('catalogue: products and the filter chips escape names, groups and categories; chips keep data-unfiled as an attribute', () => {
  const prods = [
    { id: 'P1' + H, nameEn: 'Prod' + H, name: 'Prod' + H, price: 10, group: 'Grp' + H, category: 'Cat' + H, parts: [] },
    { id: 'P2', nameEn: 'Loose', name: 'Loose', price: 5, parts: [] },
  ];
  const { dom, api, doc } = page({ products: prods });
  try {
    api.renderCatalog();
    const grid = doc.getElementById('catalogGrid');
    clean(grid, 'catalogue');
    assert.ok(grid.textContent.includes('Prod' + H));
    api.renderCatalogFilters();
    const bar = doc.getElementById('catalogFilters');
    assert.ok(bar && bar.textContent.trim(), 'BAR'); {
      clean(bar, 'filters');
      const chips = [...bar.querySelectorAll('button.pf-folderchip')];
      assert.ok(chips.some((c) => c.getAttribute('data-val') === 'Grp' + H), 'the group is the chip\'s value, whole');
      assert.ok(chips.some((c) => c.hasAttribute('data-unfiled')), 'the unfiled chip carries the attribute');
      assert.ok(!bar.textContent.includes('data-'), 'never an attribute as text');
    }
  } finally { dom.teardown(); }
});

test('purchase orders: the table escapes the item and supplier once', () => {
  const { dom, api, doc } = page({ purchaseOrders: [{ id: 'PO1' + H, itemName: 'Item' + H, supplierName: 'Sup' + H, status: 'partial', qty: 10, receivedSoFar: 4, orderedAt: '2026-11-01' }] });
  try {
    api.renderPurchaseOrders();
    const host = doc.getElementById('poSection');
    clean(host, 'purchase orders');
    assert.ok(host.textContent.includes('Item' + H));
    assert.ok(host.querySelector('.po-progress-bar'), 'the progress bar is markup');
    assert.equal(host.querySelectorAll('tbody tr').length, 1, 'one row, not a joined string');
  } finally { dom.teardown(); }
});

test('the shopping list: grouped rows, escaped once', () => {
  const { dom, api, doc } = page({ inventory: [SPOOL], suppliers: [SUP] });
  try {
    let body = null;
    globalThis.openFormModal = (o) => { const d = doc.createElement('div'); d.className = 'overlay'; d.innerHTML = String(o.bodyHtml); doc.body.appendChild(d); body = d; if (o.onMount) o.onMount(d); return d; };
    api.openShoppingList();
    assert.ok(body, 'BODY'); {
      clean(body, 'shopping list');
      assert.ok(body.querySelectorAll('.shop-row').length >= 1, 'a row per spool');
      assert.ok(body.textContent.includes('PLA' + H) || body.textContent.includes('Red' + H));
    }
  } finally { dom.teardown(); }
});

test('the guided tour: from the second step the Back button is a button, not text (#3259 left it a plain string)', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    dom.seedState({ settings: {} });
    globalThis.switchTab = () => {};
    delete require.cache[require.resolve('../renderer/tour.js')];
    const T = require('../renderer/tour.js');
    const doc = globalThis.document;
    T.startTour();
    const ov = doc.getElementById('khaytTourOverlay');
    assert.ok(ov, 'the tour opens');
    assert.equal(ov.querySelector('#tourBack'), null, 'no Back on the first step');
    ov.querySelector('#tourNext').onclick();
    const back = ov.querySelector('#tourBack');
    assert.ok(back && back.tagName === 'BUTTON', 'Back is a button');
    assert.ok(!ov.textContent.includes('<button'), 'never markup as text');
  } finally { dom.teardown(); }
});
