'use strict';
// The clients area on html`…` (#128): a value is text once, never markup and never escaped twice,
// and what the old strings carried (a false switch, an empty suggestion list) still reads the same.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const H = '<b>&"\'x</b>';   // synthetic: every character the tag escapes

function load(dom) {
  dom.loadI18n();
  for (const f of ['../lib/loyalty.js', '../renderer/format.js', '../renderer/currency.js', '../lib/tax.js', '../lib/order-status.js',
    '../lib/client-sources.js', '../lib/content-languages.js', '../lib/customer-address.js', '../lib/subscriptions.js',
    '../lib/payment-terms.js', '../renderer/app-helpers.js', '../renderer/shell.js', '../renderer/address-editor.js']) require(f);
  dom.seedState({
    settings: { enableVat: false, currency: 'SAR' },
    clients: [{ id: 'c1', nameEn: 'Ann ' + H, phone: H, currency: 'USD', addresses: [{ id: 'a1', label: H, address: H }] }],
    printLog: [{ id: 'o1', clientId: 'c1', project: H, status: 'completed', price: 100, date: '2026-12-01', payments: [] }],
    subscriptions: [{ id: 's1', planName: H, clientId: 'c1', amount: 10, interval: 'monthly', nextRunAt: '2026-12-20', status: 'active' }],
    giftCards: [], loyaltyLedger: [],
  });
  globalThis.saveAll = () => {};
  globalThis.toast = () => {};
  globalThis.CSS = dom.window.CSS || { escape: (x) => String(x) };
  require('../renderer/clients.js');
}

test('the clients area shows a name as its own text, escaped once, and an off switch as false', () => {
  const dom = setupDom();
  try {
    load(dom);
    globalThis.renderClients();
    const row = document.querySelector('#clientsTable tbody tr');
    assert.equal(row.querySelector('strong').textContent, 'Ann ' + H);
    assert.equal(row.querySelector('bdi[dir="ltr"]').textContent, H);
    assert.equal(row.querySelector('b'), null, 'no element made from the name');
    assert.equal(row.querySelector('.currency-badge').textContent, 'USD', 'a badge is still markup');
    assert.equal(document.querySelectorAll('#clientsTable tbody tr').length, 1, 'rows joined with nothing');

    const input = document.querySelector('#clientInput');
    const list = document.querySelector('#clientSuggestions');
    input.value = 'ann';
    globalThis.renderClientSuggestions();
    assert.equal(list.style.display, 'block');
    assert.equal(list.querySelectorAll('.suggest-item:not(.new)').length, 1);
    assert.equal(list.querySelector('.suggest-item.new').dataset.name, 'ann');
    assert.ok(list.textContent.includes('Ann ' + H));
    input.value = 'Ann ' + H;   // the name itself: nothing to add, and the list is not empty
    globalThis.renderClientSuggestions();
    assert.equal(list.style.display, 'block');
    assert.equal(list.querySelector('.suggest-item.new'), null);

    globalThis.openSubscriptionsModal();
    const body = document.querySelector('#subsBody');
    assert.ok(body.querySelector('tbody td').textContent.startsWith(H));
    assert.equal(body.querySelector('tbody b'), null);
    assert.equal(body.querySelector('#subClient option').value, 'c1');

    // The customer copy switch: aria-checked="false" when off (html`…` writes false as nothing), and
    // an error is text. In the same test: teardown takes the globals a cached module set.
    globalThis.settings.customerRecords = { enabled: false };
    require('../lib/customer-records.js');
    require('../renderer/customer-records.js');
    const el = document.getElementById('customerRecordsSection');   // index.html's own card
    globalThis.__customerRecordsState.said = H;
    globalThis.__customerRecordsState.problem = true;
    globalThis.renderCustomerRecordsSettings();
    assert.equal(el.querySelector('#cr_enable').getAttribute('aria-checked'), 'false');
    const said = el.querySelector('[role="alert"]');
    assert.equal(said.textContent, H);
  } finally { dom.teardown(); }
});
