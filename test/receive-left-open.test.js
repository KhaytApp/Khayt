'use strict';
/**
 * The desktop's Receive sheet, left open while another device receives the same order (M10 of the
 * Dec 22 review). The window's own code runs here, cut from renderer/wire-events.js; the rule is
 * lib/purchase-orders.js `shown` (test/fixtures/po-receive-shown-vectors.json).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PO = require('../lib/purchase-orders.js');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'wire-events.js'), 'utf8');
const from = src.indexOf("    if (recv) {\n      const po = purchaseOrders.find");
const seg = src.slice(from, src.indexOf('    if (closePo) {', from));

/** The sheet on PO-1 (1000 g onto spool S1), opened; `book` is what the window holds. */
function open() {
  const book = {
    purchaseOrders: [{ id: 'PO-1', itemId: 'S1', status: 'ordered', qty: 1000, unitPrice: 0.08 }],
    inventory: [{ id: 'S1', weight: 100 }], expenses: [], toasts: [], saves: 0, sheet: null,
  };
  const env = {
    book, recv: { dataset: { id: 'PO-1' } }, KhaytPurchaseOrders: PO, consumables: [],
    t: (k) => k, escapeHtml: String, num: (v, d) => (Number.isFinite(+v) ? +v : d), uid: (p) => p + '-1',
    localDateStr: () => '2026-12-22', toast: (m) => book.toasts.push(m), expenseGuardRefused: () => false,
    openFormModal: (o) => { book.sheet = o; }, saveAll: () => { book.saves += 1; },
    renderConsumables() {}, renderInventory() {}, renderExpenses() {}, renderPurchaseOrders() {},
  };
  // `purchaseOrders`, `inventory` and `expenses` are the window's own variables, replaced on a reload.
  new Function('env', `with (env) with (book) { ${seg} }`)(env);
  const modal = { querySelector: (s) => ({ value: s === '#poRecvWeight' ? '1000' : '' }) };
  return { book, save: () => book.sheet.onSave(modal) };
}

test('nothing changed meanwhile: the delivery is booked once', async () => {
  const { book, save } = open();
  assert.equal(await save(), true);
  assert.deepEqual([book.inventory[0].weight, book.purchaseOrders[0].status, book.expenses.length, book.saves], [1100, 'received', 1, 1]);
});

for (const [how, replace] of [['the row changed in place', false], ['the book was loaded afresh', true]]) {
  test(`received on a phone meanwhile (${how}): nothing is booked, and the sheet says so`, async () => {
    const { book, save } = open();
    const now = { status: 'received', receivedSoFar: 1000 };
    if (replace) {
      book.purchaseOrders = [{ ...book.purchaseOrders[0], ...now }];
      book.inventory = [{ id: 'S1', weight: 1100 }];
    } else { Object.assign(book.purchaseOrders[0], now); book.inventory[0].weight = 1100; }
    assert.equal(await save(), false);
    assert.deepEqual([book.inventory[0].weight, book.expenses.length, book.saves, book.toasts], [1100, 0, 0, ['po.changed']]);
  });
}

test('the book loaded afresh, the order as it was: the receipt lands on the row in the book', async () => {
  const { book, save } = open();
  book.purchaseOrders = [{ ...book.purchaseOrders[0] }];
  assert.equal(await save(), true);
  assert.equal(book.purchaseOrders[0].status, 'received');
});

test('the order deleted meanwhile: nothing is booked', async () => {
  const { book, save } = open();
  book.purchaseOrders = [];
  assert.equal(await save(), false);
  assert.deepEqual([book.inventory[0].weight, book.saves, book.toasts], [100, 0, ['po.changed']]);
});
