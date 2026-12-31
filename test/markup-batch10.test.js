'use strict';
// #128, tenth area: the inventory tab (renderer/inventory.js) on the html`` tag — the spool list, the
// low-stock alert, consumables, suppliers and their reorder list, the catalogue and its filter chips,
// purchase orders, the product editor and the shopping list. The real file is drawn in the app's own page
// (jsdom) with hostile values a shop or a supplier's tag could hold: nothing becomes markup, the words
// still read as written (escaped once, never twice), and the vouched icons and swatches stay markup.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/part-from-print-file.js');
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
  // The low-stock alert and the reorder list by supplier are Bed Ready's page now (bedready.html);
  // Khayt's own says both in Running short (test/inventory-refined.test.js).
  document.getElementById('invRunningShort')?.remove();
  document.getElementById('inventory-tab').insertAdjacentHTML('afterbegin', '<div id="reorderAlertsSection"></div><div id="supplierReorderList"></div>');
  dom.loadI18n();
  require('../renderer/format.js');
  require('../renderer/currency.js');
  require('../lib/order-status.js');
  require('../renderer/app-helpers.js');
  require('../renderer/icons.js');   // the shared line icons: the vouched SVG must stay markup
  window.KhaytIcons = globalThis.KhaytIcons;
  for (const m of ['../lib/spool-edit.js', '../lib/reorder.js', '../lib/consumable-categories.js', '../lib/consumable-reorder.js',
    '../lib/product-images.js', '../lib/content-languages.js', '../lib/inventory-list.js', '../lib/filament-catalog.js', '../lib/product-pricing.js']) {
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
    { id: 'P3', nameEn: 'Shade', name: 'Shade', price: 5, parts: [{ name: 'Part' + H, printWeight: 5, laborRate: 90 }, { name: 'Free', printWeight: 5, spoolCost: 0 }] },
  ];
  const { dom, api, doc } = page({ products: prods });
  try {
    api.renderCatalog();
    const grid = doc.getElementById('catalogGrid');
    clean(grid, 'catalogue');
    assert.ok(grid.textContent.includes('Prod' + H));
    assert.ok(grid.textContent.includes('Part' + H), 'a part whose filament has no price is named');
    assert.ok(!grid.textContent.includes('Free'), 'one priced at 0 is not');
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

// ── #3277 review: the modals, the product editor, the vouched pieces and the URLs ─────────────────────

/** Every modal the inventory tab opens, drawn with hostile values and checked the way the review did. */
function modalPage(state) {
  const p = page(state);
  // The editors reach for most of the shared rules: every lib module, as the window loads them.
  for (const m of require('node:fs').readdirSync(require('node:path').join(__dirname, '..', 'lib'))) {
    if (m.endsWith('.js')) { try { require('../lib/' + m); } catch (_) { /* a Node-only module */ } }
  }
  const out = [];
  const mk = (o, body) => { const d = p.doc.createElement('div'); d.className = 'overlay'; d.innerHTML = String(body); p.doc.body.appendChild(d); out.push({ title: o && o.title, el: d }); try { if (o && o.onMount) o.onMount(d); } catch (_) { /* a mount's wiring is not under test */ } return d; };
  globalThis.openFormModal = (o) => mk(o, o.bodyHtml);
  globalThis.appendStackedModal = (b) => mk(null, b);
  globalThis.activeMachines = () => (globalThis.machines || []);
  globalThis._escHandlerStack = [];
  globalThis.CSS = globalThis.CSS || { escape: (v) => String(v) };
  return Object.assign(p, { out });
}
const strict = (el, label, title) => {
  clean(el, label);
  for (const e of el.querySelectorAll('*')) for (const a of e.attributes) {
    assert.ok(!/&(amp|lt|gt|quot|#39);/.test(a.value), `${label}: an attribute escaped twice: ${a.name}=${a.value.slice(0, 60)}`);
    assert.ok(!/\[object Object\]/.test(a.value), `${label}: an object in ${a.name}`);
  }
  const walker = el.ownerDocument.createTreeWalker(el, 4); let n;
  while ((n = walker.nextNode())) assert.ok(!/^\s*,[\s,]*$/.test(n.textContent), `${label}: a stray comma in <${n.parentNode.tagName}>`);
  if (title != null) assert.ok(!/&(amp|lt|gt|quot|#39);/.test(String(title)), `${label}: the title is escaped before the modal escapes it`);
};
const SP2 = { ...SPOOL, id: 'S1', spoolWeight: 1000, cost: 80, locationId: 'LOC1', priceHistory: [{ date: '2026-10-01', cost: 70 }, { date: '2026-11-01', cost: 75 }],
  dryingLog: [{ id: 'D1', date: '2026-12-01', tempC: 50, durationH: 4, notes: 'n' + H }], usageHistory: [{ date: '2026-12-02', orderId: 'O1', project: 'Proj' + H, client: 'Cl' + H, weightUsed: 20, lot: 'L' + H }] };
const MSTATE = () => JSON.parse(JSON.stringify({
  inventory: [SP2], suppliers: [SUP], locations: [{ id: 'LOC1', name: 'Loc' + H }, { id: 'LOC2', name: 'B' + H }],
  products: [{ id: 'P1', nameEn: 'Prod' + H, name: 'Prod' + H, price: 10, parts: [{ id: 'PT1', name: 'Part' + H, printWeight: 10, printTime: 1, filamentId: 'S1', printFileId: 'F1' }],
    priceTiers: [{ label: 'T' + H, margin: 20 }], images: [{ id: 'I1', thumbnail: 'https://cdn.example/t.png?w=1&h=2', kind: 'photo' }] }],
  consumables: [{ id: 'C1', name: 'Glue' + H, category: 'cat' + H, stock: 1, minStock: 5, unit: 'pc' + H, cost: 3 }],
  machines: [{ id: 'M1', name: 'Mach' + H }], printLog: [{ id: 'O1', project: 'Proj' + H }],
  printFiles: [{ id: 'F1', name: 'File' + H, filename: 'f' + H + '.3mf' }],
}));

for (const [fn, args, expect] of [
  ['openInventoryEditor', ['S1']], ['openPriceHistory', ['S1']], ['openStockAdjustModal', ['S1']],
  ['openSpoolHistory', ['S1'], (el) => assert.ok(el.querySelector('a.spool-hist-order-link'), 'the job is a link')],
  ['openLotRecall', ['L' + H]],
  ['openDryingLog', ['S1'], (el) => assert.equal(el.querySelectorAll('#dryLogList tbody tr').length, 1, 'the drying log is a table with its row')],
  ['openConsumableEditor', ['C1']], ['openSupplierEditor', ['SUP1']], ['openLogPurchaseModal', ['SUP1']], ['openSupplierHistory', ['SUP1']],
  ['openStockTransferModal', ['S1']], ['openReorderSuggestions', []],
  ['openProductEditor', ['P1'], (el) => {
    const sel = el.querySelector('select.part-printfile');
    assert.ok(sel, 'the part\'s print-file picker');
    assert.ok([...sel.options].some((o) => o.value === 'F1'), 'the print file is an option, not text');
    const img = el.querySelector('#productImageStrip img');
    assert.equal(img && img.getAttribute('src'), 'https://cdn.example/t.png?w=1&h=2', 'a staged picture\'s address, escaped once');
  }],
]) {
  test(`modal ${fn}: escaped once, every attribute and the title too`, async () => {
    const { dom, api, out } = modalPage(MSTATE());
    try {
      await (api[fn] || globalThis[fn])(...args);
      assert.ok(out.length, fn + ' opened');
      out.forEach((o, i) => strict(o.el, fn + (i ? '#' + i : ''), o.title));
      if (expect) expect(out[0].el);
    } finally { dom.teardown(); }
  });
}

test('URLs: a supplier\'s website and a product\'s thumbnail with & keep their address (escaped once)', () => {
  const site = 'https://s.example/shop?a=1&b=2';
  const thumb = 'https://cdn.example/t.png?w=1&h=2';
  let p = page({ inventory: [{ ...SPOOL, id: 'S1', supplierId: 'SUP1' }], suppliers: [{ ...SUP, website: site }] });
  try {
    p.api.renderSupplierReorderList();
    const a = [...p.doc.querySelectorAll('#supplierReorderList a')].find((x) => !x.getAttribute('href').startsWith('https://wa.me'));
    assert.equal(a && a.getAttribute('href'), site);
  } finally { p.dom.teardown(); }
  p = page({ products: [{ id: 'P1', nameEn: 'A', name: 'A', price: 1, parts: [], thumbnail: thumb }] });
  try {
    p.api.renderCatalog();
    assert.equal(p.doc.querySelector('#catalogGrid img').getAttribute('src'), thumb);
  } finally { p.dom.teardown(); }
});

test('vouched pieces stay markup: the location badge, the list\'s checkbox, Bed Ready\'s row, the licence and the label\'s QR', async () => {
  let p = page({ inventory: [{ ...SPOOL, id: 'S1', locationId: 'LOC1' }], locations: [{ id: 'LOC1', name: 'Loc' + H }] });
  try {
    globalThis.locationBadgeHtml = (id) => `<span class="location-badge">${String(id).replace(/[<>&"]/g, '')}</span>`;
    delete require.cache[require.resolve('../renderer/inventory-list-ui.js')];
    require('../renderer/inventory-list-ui.js');
    window.KhaytInventoryListUI = globalThis.KhaytInventoryListUI;
    delete require.cache[require.resolve('../renderer/inventory.js')];
    const api = require('../renderer/inventory.js');
    api.renderInventory();
    const body = p.doc.querySelector('#inventoryTable tbody');
    assert.ok(body.querySelector('.location-badge'), 'the location badge is an element');
    assert.ok(body.querySelector('input.inv-row-check'), 'the row\'s checkbox is an input');
  } finally { delete globalThis.locationBadgeHtml; p.dom.teardown(); }

  p = page({ inventory: [{ ...SPOOL, id: 'S1' }] });
  try {
    window.KhaytBedReadyUI = { renderInventoryRow: () => '<tr class="br-row-test" data-inv-id="S1"><td>row</td></tr>' };
    p.api.renderInventory();
    assert.ok(p.doc.querySelector('#inventoryTable tbody tr.br-row-test'), 'Bed Ready\'s row is a row, not text');
  } finally { delete window.KhaytBedReadyUI; p.dom.teardown(); }

  p = modalPage(MSTATE());
  try {
    var realLicence = globalThis.licenceAtSaleHtml;
    globalThis.licenceAtSaleHtml = () => '<div class="lic-test">licence</div>';
    await p.api.openProductEditor('P1');
    assert.ok(p.out[0].el.querySelector('.lic-test'), 'the licence block is markup');
  } finally { globalThis.licenceAtSaleHtml = realLicence; p.dom.teardown(); }

  p = page({ inventory: [{ ...SPOOL, id: 'S1' }] });
  try {
    let written = '';
    window.hubAPI = { generateQR: async () => '<svg class="qr-test" viewBox="0 0 1 1"></svg>' };
    window.open = () => ({ document: { open() {}, write(s) { written += s; }, close() {} } });
    globalThis.sanitizePrintHtml = (s) => s;
    await p.api.printSpoolLabels(['S1']);
    assert.match(written, /<div class="qr"><svg class="qr-test"/, 'the QR is SVG in the label');
    assert.ok(!written.includes('&lt;svg'), 'never the SVG as text');
  } finally { delete window.hubAPI; p.dom.teardown(); }
});

test('NFC tags: the colour is a plain "#rrggbb" string, not an html`` value (review LOW 2)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'inventory.js'), 'utf8');
  const cut = (name) => { const at = src.indexOf('function ' + name + '('); const end = src.indexOf('\nfunction ', at + 10); return src.slice(at, end); };
  const ot3d = new Function('html', `${cut('_ot3dReadStr')}\n${cut('parseOpenTag3DBytes')}\nreturn parseOpenTag3DBytes;`)(require('../lib/html-tag.js').html);
  const bytes = new Uint8Array(0x70);
  bytes.set([0x50, 0x4c, 0x41], 0x02);   // "PLA"
  bytes.set([0xff, 0x10, 0x00], 0x4B);
  const a = ot3d(bytes);
  assert.equal(typeof a.hex, 'string');
  assert.equal(a.hex, '#ff1000');
  const opt = new Function('html', '_decodeCBOR', '_OPT_MATERIALS', `${cut('parseOpenPrintTagCBOR')}\nreturn parseOpenPrintTagCBOR;`)(
    require('../lib/html-tag.js').html, () => ({ v: { 9: 0, 10: 'PLA', 19: [0, 128, 255] } }), ['PLA']);
  const b = opt(new Uint8Array(4));
  assert.equal(typeof b.hex, 'string');
  assert.equal(b.hex, '#0080ff');
});

test('Bed Ready\'s inventory actions escape the spool id, so the row inventory.js vouches for is safe (review LOW 4)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'bedready', 'ui.js'), 'utf8');
  const fn = src.slice(src.indexOf('function invActionsHtml('), src.indexOf('function renderInventoryRow('));
  assert.ok(fn.length > 100, 'invActionsHtml is where it was');
  assert.doesNotMatch(fn, /data-id="\$\{item\.id\}"/, 'never the raw id in an attribute');
  assert.equal((fn.match(/data-id="\$\{escapeHtml\(item\.id\)\}"/g) || []).length, 8, 'all eight buttons escape it');
});

test('repo-wide: no helper that already escapes (escapeHtml, safeHttpUrl, safeImageSrc) sits in an html`` slot unvouched', () => {
  // Each returns an escaped string; the tag escapes it again (`&` in a link becomes `&amp;`). Wrap the
  // URL helpers in rawHtml with a vouch, and drop escapeHtml. Found by the #3277 review in inventory.js and,
  // on main, job-page-cards.js.
  const fs = require('node:fs'), path = require('node:path');
  const acorn = require('acorn'), walk = require('acorn-walk');
  const root = path.join(__dirname, '..', 'renderer');
  const files = [];
  (function list(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'locales') list(p); } else if (e.name.endsWith('.js')) files.push(p); } })(root);
  const found = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    if (!src.includes('html`')) continue;
    let ast; try { ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true }); } catch (_) { continue; }
    walk.simple(ast, {
      TaggedTemplateExpression(tt) {
        if (tt.tag.name !== 'html') return;
        for (const e of tt.quasi.expressions) {
          walk.ancestor(e, {
            CallExpression(c, anc) {
              const name = src.slice(c.callee.start, c.callee.end);
              if (!/^(safeHttpUrl|safeImageSrc|escapeHtml)$/.test(name)) return;
              for (const a of anc.slice(0, -1).reverse()) {
                if (a.type === 'CallExpression' && /rawHtml$/.test(src.slice(a.callee.start, a.callee.end))) return;
                if (a.type === 'TaggedTemplateExpression') return;   // its own visit
                if (a.type === 'ConditionalExpression' && a.test && c.start >= a.test.start && c.end <= a.test.end) return;   // a test, not output
                if (a.type === 'LogicalExpression' && a.operator === '&&' && c.end <= a.left.end) return;   // &&'s left prints only when falsy ('' at most); || and ?? print it
                if (a === e) break;
              }
              found.push(path.relative(path.join(__dirname, '..'), f) + ':' + c.loc.start.line + ' ' + name);
            },
          });
        }
      },
    });
  }
  assert.deepEqual(found, [], 'escaped twice:\n' + found.join('\n'));
});

test('bundles: with none yet the list says so, groups of two or more are offered, and with no products the picker says so (E2E red on #3277)', async () => {
  // `rows || fallback` on an array never falls back: an empty array is truthy. The list drew nothing, and
  // the package smoke's waitForSelector('#bundleList') saw a hidden, empty div.
  const mkP = (id, name, group) => ({ id, nameEn: name, name, price: 10, parts: [], group, category: 'Busts' });
  let p = modalPage({ products: [mkP('P1', 'King' + H, 'Saudi Kings'), mkP('P2', 'King 2', 'Saudi Kings'), mkP('P3', 'Clip', ''), mkP('P4', 'Dragon', 'Dragons')] });
  try {
    globalThis.settings.bundles = [];
    p.api.openBundlesModal ? p.api.openBundlesModal() : globalThis.openBundlesModal();
    const el = p.out[0].el;
    strict(el, 'bundles', p.out[0].title);
    const list = el.querySelector('#bundleList');
    assert.ok(list.textContent.trim().length > 0, 'the empty list says there are none');
    assert.ok(list.querySelector('p'), 'as a line, not nothing');
    const offers = [...el.querySelectorAll('[data-bgroup]')].map((b) => b.getAttribute('data-bgroup'));
    assert.deepEqual(offers, ['Saudi Kings'], 'a group of two, never a group of one or the ungrouped');
    assert.equal(el.querySelectorAll('input.bundleProd').length, 4, 'each product is a checkbox');
  } finally { p.dom.teardown(); }

  p = modalPage({ products: [mkP('P1', 'King' + H, 'Saudi Kings'), mkP('P2', 'King 2', 'Saudi Kings')] });
  try {
    globalThis.settings.bundles = [{ id: 'B1', name: 'Set' + H, group: 'Saudi Kings' }];
    (p.api.openBundlesModal || globalThis.openBundlesModal)();
    const el = p.out[0].el;
    strict(el, 'bundles with one', p.out[0].title);
    const row = el.querySelector('#bundleList [data-bid]');
    assert.ok(row, 'the bundle is a row');
    assert.equal(row.getAttribute('data-bid'), 'B1');
    assert.ok(row.textContent.includes('Set' + H), 'its name reads as written');
    assert.equal(el.querySelectorAll('[data-bgroup]').length, 0, 'a group already packaged is not offered again');
  } finally { p.dom.teardown(); }

  p = modalPage({ products: [] });
  try {
    globalThis.settings.bundles = [];
    (p.api.openBundlesModal || globalThis.openBundlesModal)();
    const el = p.out[0].el;
    assert.equal(el.querySelectorAll('input.bundleProd').length, 0);
    const picker = el.querySelector('#bundleName').nextElementSibling;
    assert.ok(picker.textContent.trim().length > 0, 'with no products the picker says to add some, not nothing');
  } finally { p.dom.teardown(); }
});

test('repo-wide: an array from .map or .filter is never the left of || or ?? or the test of ?: (it is truthy when empty)', () => {
  // The converter dropped `.join('')` from `rows.join('') || fallback`, leaving an array that never falls
  // back: the bundles list drew nothing (#3277's E2E). Ask `.length` instead.
  const fs = require('node:fs'), path = require('node:path');
  const acorn = require('acorn'), walk = require('acorn-walk');
  const root = path.join(__dirname, '..', 'renderer');
  const files = [];
  (function list(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'locales') list(p); } else if (e.name.endsWith('.js')) files.push(p); } })(root);
  const isArr = (n) => n && n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && /^(map|filter|flatMap)$/.test(n.callee.property.name);
  const found = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    let ast; try { ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true }); } catch (_) { continue; }
    const at = (n) => found.push(path.relative(path.join(__dirname, '..'), f) + ':' + n.loc.start.line);
    walk.simple(ast, {
      LogicalExpression(n) { if ((n.operator === '||' || n.operator === '??') && isArr(n.left)) at(n); },
      ConditionalExpression(n) { if (isArr(n.test)) at(n); },
    });
  }
  assert.deepEqual(found, [], 'an array tested for truth:\n' + found.join('\n'));
});

test('URL vouches keep their helper: a javascript: website is never a link target, a quote in a staged picture never opens an attribute', async () => {
  // rawHtml(sup.website) or rawHtml(img.thumbnail) without safeHttpUrl/safeImageSrc would pass every
  // test that only uses well-formed addresses (the #3277 re-check's two survivors).
  let p = page({ inventory: [{ ...SPOOL, id: 'S1', supplierId: 'SUP1' }], suppliers: [{ ...SUP, website: 'javascript:alert(1)' }] });
  try {
    p.api.renderSupplierReorderList();
    const list = p.doc.getElementById('supplierReorderList');
    assert.ok(list.textContent.trim().length > 0, 'the list is drawn');
    for (const a of list.querySelectorAll('a[href]')) assert.doesNotMatch(a.getAttribute('href'), /^\s*javascript:/i, 'never a javascript: link');
  } finally { p.dom.teardown(); }
  // The link is gated on safeHttpUrl, so the address that tells the vouch apart is an https one with a quote.
  const quoted = 'https://s.example/shop" onmouseover="alert(1)';
  p = page({ inventory: [{ ...SPOOL, id: 'S1', supplierId: 'SUP1' }], suppliers: [{ ...SUP, website: quoted }] });
  try {
    p.api.renderSupplierReorderList();
    const list = p.doc.getElementById('supplierReorderList');
    const a = [...list.querySelectorAll('a[href]')].find((x) => !x.getAttribute('href').startsWith('https://wa.me'));
    assert.ok(a, 'the website is a link');
    assert.equal(a.getAttribute('href'), quoted, 'the whole address, quote and all, inside the attribute');
    assert.equal(list.querySelectorAll('[onmouseover]').length, 0, 'never a new attribute');
  } finally { p.dom.teardown(); }

  const evil = 'https://cdn.example/x.png" onerror="alert(1)';
  p = modalPage(Object.assign(MSTATE(), {}));
  try {
    globalThis.products[0].images = [{ id: 'I1', thumbnail: evil, kind: 'photo' }, { id: 'I2', thumbnail: evil, kind: 'photo' }];
    globalThis.products[0].thumbnail = evil;
    await p.api.openProductEditor('P1');
    const el = p.out[0].el;
    assert.ok(el.querySelectorAll('#productImageStrip img').length >= 1, 'the pictures are drawn');
    assert.equal(el.querySelectorAll('[onerror]').length, 0, 'a quote in the address never opens an attribute');
    for (const img of el.querySelectorAll('img')) assert.ok(!img.hasAttribute('onerror'));
  } finally { p.dom.teardown(); }

  p = page({ products: [{ id: 'P1', nameEn: 'A', name: 'A', price: 1, parts: [], thumbnail: evil }] });
  try {
    p.api.renderCatalog();
    assert.equal(p.doc.querySelectorAll('#catalogGrid [onerror]').length, 0, 'nor in the catalogue');
  } finally { p.dom.teardown(); }
});
