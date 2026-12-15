'use strict';
// A subscription's invoice is stamped (buyer, kind, tax and seller) when it is issued, and only then:
// the Subscriptions window stamped printLog[0], whatever the newest job was, on every open and every
// Pause/Resume, so a quote carried a stamp from before it had a number (#2930 misplaced line).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

// Synthetic shop: Saudi VAT on, a seller and a VAT number, so a stamp has something to carry.
const SA = { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Test Shop', addrEn: 'Riyadh', currency: 'SAR', invPrefix: 'INV' };

function load(dom, state) {
  dom.loadI18n();
  for (const f of ['../lib/tax.js', '../lib/currencies.js', '../lib/invoice-document.js', '../lib/order-new.js', '../lib/order-status.js',
    '../lib/client-sources.js', '../lib/content-languages.js', '../lib/customer-address.js', '../lib/subscriptions.js',
    '../lib/loyalty.js', '../renderer/format.js', '../renderer/currency.js', '../renderer/app-helpers.js', '../renderer/shell.js']) require(f);
  dom.seedState(state);
  globalThis.saveAll = () => {};
  globalThis.toast = () => {};
  globalThis.confirmModal = async () => true;
  globalThis.CSS = dom.window.CSS || { escape: (x) => String(x) };
  // The billing reads these off window, as the app's one global object has them.
  dom.window.KhaytOrderNew = globalThis.KhaytOrderNew;
  dom.window.KhaytInvoiceDocument = globalThis.KhaytInvoiceDocument;
  // As renderer/invoicing.js stampIssuedInvoice has it (the invoicing screen itself is not loaded
  // here): what the misplaced line called.
  globalThis.stampIssuedInvoice = (order) => {
    if (!order) return;
    const client = order.clientId ? globalThis.clients.find((c) => c && c.id === order.clientId) : null;
    globalThis.KhaytInvoiceDocument.stampInvoiceParty(order, client, globalThis.settings);
  };
  require('../renderer/clients.js');
}

test('opening the Subscriptions window, and Pause/Resume in it, stamps nothing on the newest job', async () => {
  const dom = setupDom();
  try {
    const quote = { id: 'Q1', status: 'quote', clientId: 'c1', project: 'p', price: 50, date: '2026-12-10', payments: [] };
    load(dom, {
      settings: Object.assign({}, SA),
      clients: [{ id: 'c1', nameEn: 'Buyer', vat: '311111111111113', cr: '1010' }],
      printLog: [quote],
      subscriptions: [{ id: 's1', planName: 'Care', clientId: 'c1', amount: 10, interval: 'monthly', nextRunAt: '2099-01-01', status: 'active' }],
      giftCards: [], loyaltyLedger: [],
    });
    globalThis.openSubscriptionsModal();
    document.querySelector('.subToggle').click();   // Pause: re-renders the window
    document.querySelector('.subToggle').click();   // Resume: and again
    assert.equal(globalThis.subscriptions[0].status, 'active', 'the clicks ran');
    for (const k of ['invoiceBuyer', 'invoiceTax', 'invoiceType']) assert.equal(quote[k], undefined, k);
  } finally { dom.teardown(); }
});

// A day `n` days from today, as the plan's dates are written (local YYYY-MM-DD).
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

test('a two-cycle catch-up bills each cycle once, each stamped as it is issued: its number, buyer, tax and seller', async () => {
  const dom = setupDom();
  try {
    load(dom, {
      settings: Object.assign({}, SA),
      clients: [{ id: 'c1', nameEn: 'Buyer', vat: '311111111111113', cr: '1010' }],
      printLog: [],
      // Two monthly cycles crossed while the app was closed: 35 days ago and 5 days ago.
      subscriptions: [{ id: 's1', planName: 'Care', clientId: 'c1', amount: 10, interval: 'monthly', nextRunAt: day(-35), status: 'active' }],
      giftCards: [], loyaltyLedger: [],
    });
    await globalThis.checkSubscriptionBilling();
    const bills = globalThis.printLog.filter((o) => o.subscriptionId === 's1');
    assert.equal(bills.length, 2, 'two cycles, two bills');
    assert.notEqual(bills[0].invoiceNum, bills[1].invoiceNum, 'each its own number');
    assert.notEqual(bills[0].recurringCycle, bills[1].recurringCycle);
    for (const bill of bills) {
      assert.ok(bill.invoiceNum, 'billed, with a number');
      assert.deepEqual(bill.invoiceBuyer, { cr: '1010', vat: '311111111111113' });
      assert.equal(bill.invoiceTax.vatNumber, '300000000000003');
      assert.equal(bill.invoiceTax.seller.bizEn, 'Test Shop');
    }
    assert.ok(globalThis.subscriptions[0].nextRunAt > day(0), 'the schedule moved past today');
    await globalThis.checkSubscriptionBilling();
    assert.equal(globalThis.printLog.filter((o) => o.subscriptionId === 's1').length, 2, 'a second check bills nothing again');
  } finally { dom.teardown(); }
});

test('a plan whose customer is gone (deleted, or not synced yet) is billed with no buyer stamped, never an empty one', async () => {
  const dom = setupDom();
  try {
    load(dom, {
      settings: Object.assign({}, SA),
      clients: [],
      printLog: [],
      subscriptions: [{ id: 's1', planName: 'Care', clientId: 'c-gone', amount: 10, interval: 'monthly', nextRunAt: day(-5), status: 'active' }],
      giftCards: [], loyaltyLedger: [],
    });
    await globalThis.checkSubscriptionBilling();
    const bill = globalThis.printLog.find((o) => o.subscriptionId === 's1');
    assert.ok(bill && bill.invoiceNum);
    assert.equal(bill.invoiceBuyer, undefined, 'the buyer is read from the record once it is there');
    assert.equal(bill.invoiceTax.vatNumber, '300000000000003', 'the tax and seller all the same');
  } finally { dom.teardown(); }
});

test('the window has no stamp call left; the billing path keeps its own', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'clients.js'), 'utf8');
  const modal = src.slice(src.indexOf('function openSubscriptionsModal('), src.indexOf('/* ----- Client autocomplete'));
  assert.ok(modal.length > 100);
  assert.ok(!/stampIssuedInvoice|stampInvoiceParty/.test(modal), 'the Subscriptions window stamps no invoice');
  const billing = src.slice(src.indexOf('async function checkSubscriptionBilling('), src.indexOf('function openSubscriptionsModal('));
  assert.match(billing, /ON\.stampIssued\(subJob, settings, clients, \{ newlyIssued: true \}\);/);
});
