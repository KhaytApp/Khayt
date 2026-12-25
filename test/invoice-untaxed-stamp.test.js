'use strict';
/**
 * An invoice issued with ZATCA on and no VAT charged is marked `invoiceTax.untaxed` when its number is given
 * (Dev Hub, Dec 24 2026), so its paper is a plain "Invoice" without the ZATCA code. The other sections of the
 * shared cases belong to the papers, which read the mark.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../lib/invoice-document.js');
const { issue } = require('./fixtures/invoice-title-vectors.json');

test('issued now under ZATCA with no VAT: marked; every other invoice is not', () => {
  assert.equal(issue.length, 6);
  for (const c of issue) {
    const o = D.stampInvoiceTax({ id: 'J1' }, structuredClone(c.settings), { newlyIssued: c.newlyIssued });
    assert.equal(o.invoiceTax.untaxed === true, c.untaxed, c.name);
  }
});

test('a rate stored as text is a rate; an invoice already stamped is never marked', () => {
  const S = { enableZatca: true, enableVat: false, bizEn: 'Shop', vat: '300000000000003', tax: { name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: '15' }] } };
  assert.equal(D.stampInvoiceTax({ id: 'J1' }, S, { newlyIssued: true }).invoiceTax.untaxed, undefined);
  const old = { id: 'J2', invoiceTax: { rates: [] } };
  assert.equal(D.stampInvoiceTax(old, { ...S, tax: { ...S.tax, rates: [] } }, { newlyIssued: true }).invoiceTax.untaxed, undefined);
});
