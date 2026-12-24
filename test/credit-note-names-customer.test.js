'use strict';
/**
 * The desktop credit note names the CUSTOMER, as the invoice it reverses does (release-notes check,
 * Dec 2; the Mac's mac-credit-note-client). It named the job (`order.project`) even for a job
 * linked to a customer: their phone and email under somebody else's name, on a tax document.
 * Drives the real generateCreditNote (renderer/invoicing.js) with the real lib/invoice-reversal.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

function issue(order, clients) {
  const area = { innerHTML: '' };
  Object.assign(globalThis, {
    printLog: [order], clients, settings: { currency: 'SAR' },
    t: (k) => ({ 'inv.walk_in': 'Walk-in customer' }[k] || k),
    i18n: { current: 'en', get: () => 'en' },
    escapeHtml: (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    fmtMoney: (n) => String(n), formatPrintDate: (d) => String(d || ''), shopName: () => 'Sample Shop', safeBizLogo: () => '',
    orderCurrencySymbol: () => 'SAR', orderCurrency: () => 'SAR', jobRef: (o) => o.id, invoiceDocNumber: () => 'INV-1', localDateStr: () => '2026-12-02',
    localName: (c) => (c && c.name) || '', localeTag: () => 'en-US', fmtMoneyIn: (n) => String(n),
    toast: () => {}, saveAll: () => {}, setTimeout: () => 0,
    $: (sel) => (sel === '#invoice-print-area' ? area : null),
    window: { print: () => {} },
    KhaytInvoiceReversal: require('../lib/invoice-reversal.js'),
  });
  delete require.cache[require.resolve('../renderer/invoicing.js')];
  const api = require('../renderer/invoicing.js');
  api.generateCreditNote(order, 10, 'Damaged');
  return area.innerHTML;
}

const job = (extra) => Object.assign({ id: 'J-1', project: 'Turbine bracket', price: 100, paidAmount: 0, status: 'delivered', invoiceNum: 'INV-1' }, extra);

test('a job linked to a customer: the credit note names the customer, not the job', () => {
  const html = issue(job({ clientId: 'C1' }), [{ id: 'C1', name: 'Noura Al-Saud', phone: '0500000000' }]);
  assert.match(html, /<div class="name"><bdi>Noura Al-Saud<\/bdi><\/div>/, 'the customer is who it is made out to');
  assert.doesNotMatch(html, /<div class="name"><bdi>Turbine bracket<\/bdi><\/div>/);
});

test('no linked customer: the job\'s own text, as the invoice; nothing at all: walk-in', () => {
  assert.match(issue(job({}), []), /<div class="name"><bdi>Turbine bracket<\/bdi><\/div>/);
  assert.match(issue(job({ project: '  ' }), []), /<div class="name"><bdi>Walk-in customer<\/bdi><\/div>/);
});
