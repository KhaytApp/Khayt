'use strict';
/** With no VAT a paper is a plain "Invoice" without the ZATCA QR; issued invoices keep their title (Dev Hub, Dec 24 2026). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js');
const D = require('../lib/invoice-document.js');
const ROOT = path.join(__dirname, '..');
const { render } = require('./helpers/invoice-harness.js');
const { SHOP, ORDER } = require('./helpers/invoice-cases.js');

test('the shared cases are what the rule says', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-invoice-title-vectors.js'), '--check'], { stdio: 'pipe' });
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/invoice-title-vectors.json'), 'utf8'));
  assert.equal(v.cases.length, 15);
  assert.deepEqual([v.issue.length, v.kept.length, v.switch.length], [6, 6, 6]);
  assert.match(fs.readFileSync(path.join(ROOT, 'renderer/app-state.js'), 'utf8'), /KhaytInvoiceDocument\?\.sayZatca\(saved\)/, 'and asked when the book is opened');
});

test('the window asks the rule before it draws a QR, not the switch alone', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/invoicing.js'), 'utf8');
  assert.match(src, /if \(InvoiceDocument\(\)\.zatcaPaper\(order, S\) && !proforma && window\.hubAPI\?\.generateQR\)/);
});

test('the paper itself: no VAT, then no QR box, no ZATCA line and the plain title', () => {
  const off = { ...SHOP, enableZatca: true, tax: undefined, enableVat: false }, on = { ...off, enableVat: true, vatRate: 15 };
  const fresh = { ...ORDER, invoiceNumber: undefined, invoiceNum: undefined, invoiceTax: undefined };
  const plain = render(fresh, { settings: off }), taxed = render(fresh, { settings: on });
  assert.doesNotMatch(plain, /class="qr-box"|ZATCA|implified/);
  assert.match(taxed, /class="qr-box"/);
  assert.match(taxed, /implified/);
  const old = render({ ...fresh, invoiceNumber: 'INV-2026-0001' }, { settings: off });
  assert.match(old, /class="qr-box"/, 'an issued invoice keeps its paper');
});

test('an invoice stamped `untaxed` prints plain; one 4.17.2 stamped without the mark keeps its title and code', () => {
  const D = require('../lib/invoice-document.js');
  const off = { ...SHOP, enableZatca: true, tax: undefined, enableVat: false }, on = { ...off, enableVat: true, vatRate: 15 };
  const issued = (more) => {
    const st = D.stampInvoiceTax({}, off, { newlyIssued: false }).invoiceTax;   // as 4.17.2 stamped it: no mark
    assert.equal('untaxed' in st, false);
    return { ...ORDER, invoiceNumber: 'INV-2026-0001', invoiceNum: undefined, invoiceType: 'simplified', invoiceTax: { ...st, ...more } };
  };
  for (const today of [off, on]) {
    assert.doesNotMatch(render(issued({ untaxed: true }), { settings: today }), /class="qr-box"|ZATCA|implified/);
    const old = render(issued(), { settings: today });
    assert.match(old, /class="qr-box"/);
    assert.match(old, /implified/);
  }
});
