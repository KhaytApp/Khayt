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

test('a subscription bill is stamped as it is issued: its number, its buyer, the tax and seller', async () => {
  const dom = setupDom();
  try {
    load(dom, {
      settings: Object.assign({}, SA),
      clients: [{ id: 'c1', nameEn: 'Buyer', vat: '311111111111113', cr: '1010' }],
      printLog: [],
      subscriptions: [{ id: 's1', planName: 'Care', clientId: 'c1', amount: 10, interval: 'monthly', nextRunAt: '2026-12-01', status: 'active' }],
      giftCards: [], loyaltyLedger: [],
    });
    await globalThis.checkSubscriptionBilling();
    const bill = globalThis.printLog.find((o) => o.subscriptionId === 's1');
    assert.ok(bill && bill.invoiceNum, 'billed, with a number');
    assert.deepEqual(bill.invoiceBuyer, { cr: '1010', vat: '311111111111113' });
    assert.equal(bill.invoiceTax.vatNumber, '300000000000003');
    assert.equal(bill.invoiceTax.seller.bizEn, 'Test Shop');
  } finally { dom.teardown(); }
});

test('the window has no stamp call left; the billing path keeps its own', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'clients.js'), 'utf8');
  const modal = src.slice(src.indexOf('function openSubscriptionsModal('), src.indexOf('/* ----- Client autocomplete'));
  assert.ok(modal.length > 100);
  assert.ok(!/stampIssuedInvoice|stampInvoiceParty/.test(modal), 'the Subscriptions window stamps no invoice');
  const billing = src.slice(src.indexOf('async function checkSubscriptionBilling('), src.indexOf('function openSubscriptionsModal('));
  assert.match(billing, /stampInvoiceParty\(subJob,/);
});
