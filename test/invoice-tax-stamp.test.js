'use strict';
/**
 * An issued invoice keeps the tax and the seller it was issued with (lib/invoice-document.js
 * invoiceTaxOf / stampInvoiceTax / issuedSettings; Dev Hub, Dec 7, before #3119).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const D = require('../lib/invoice-document.js');
const N = require('../lib/order-new.js');
const T = require('../lib/tax.js');

const SA = { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Al-Athar', bizAr: 'الأثر', addrEn: 'Riyadh', currency: 'SAR' };

test('the vectors are what the rule says (regenerate with scripts/write-invoice-tax-stamp-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-invoice-tax-stamp-vectors.js'), '--check'], { stdio: 'pipe' });
  const v = JSON.parse(read('test/fixtures/invoice-tax-stamp-vectors.json')).vectors;
  assert.ok(v.length >= 11);
});

test('every way a number is given stamps the tax: with the customer found, and without', () => {
  const a = { id: 'QUO-2026-0001', status: 'pending', quoteAcceptedAt: '2026-12-01', clientId: 'c1' };
  N.ensureInvoiceNumber(a, Object.assign({}, SA), 2026, [], [{ id: 'c1', name: 'X' }]);
  assert.equal(a.invoiceTax.vatNumber, '300000000000003');
  assert.equal(a.invoiceTax.rates[0].percent, 15);
  const b = { id: 'QUO-2026-0002', status: 'pending', quoteAcceptedAt: '2026-12-01', clientId: 'gone' };
  N.ensureInvoiceNumber(b, Object.assign({}, SA), 2026, [], []);
  assert.ok(b.invoiceNumber, 'numbered');
  assert.equal(b.invoiceTax && b.invoiceTax.seller.bizEn, 'Al-Athar', 'stamped though the customer was not found');
  // The renderer's and the LAN route's way in: stampInvoiceParty.
  const c = { id: 'J3' };
  D.stampInvoiceParty(c, null, SA);
  assert.deepEqual(c.invoiceTax.seller, { bizEn: 'Al-Athar', bizAr: 'الأثر', addrEn: 'Riyadh' });
});

test('stamped once: a later stamp, after the settings changed, changes nothing', () => {
  const o = { id: 'J1' };
  D.stampInvoiceTax(o, SA);
  const first = JSON.stringify(o.invoiceTax);
  D.stampInvoiceTax(o, Object.assign({}, SA, { vatRate: 20, vat: '399999999999993' }));
  assert.equal(JSON.stringify(o.invoiceTax), first);
});

test('issuedSettings: the stamp over today, everything else live; no stamp is the very object given', () => {
  const o = { id: 'J1' };
  D.stampInvoiceTax(o, SA);
  const later = Object.assign({}, SA, { vatRate: 20, iban: 'SA00', biz_tr: 'Yeni' });
  const S = D.issuedSettings(o, later);
  assert.equal(T.profileFromSettings(S).rates[0].percent, 15);
  assert.equal(S.iban, 'SA00', 'what the stamp does not hold stays live');
  assert.equal(S.biz_tr, undefined, 'a language added since is not on the old invoice');
  assert.equal(later.vatRate, 20, 'the live settings are not changed');
  assert.equal(D.issuedSettings({ id: 'J2' }, later), later);
  assert.equal(D.issuedSettings({ id: 'J2', invoiceTax: { mode: 'sideways', rates: [] } }, later), later, 'an unusable stamp draws live');
});

test('the desktop draws an issued invoice with its stamp, and a proforma live', () => {
  const s = read('renderer/invoicing.js');
  assert.match(s, /const S = proforma \? settings : InvoiceDocument\(\)\.issuedSettings\(order, settings\);/);
  const body = s.slice(s.indexOf('async function renderInvoiceForOrder('), s.indexOf('if (!proforma) maybeAutoSubmitZatca(order);'));
  const after = body.slice(body.indexOf('const S = proforma'));
  const code = after.replace(/const S = proforma \? settings : InvoiceDocument\(\)\.issuedSettings\(order, settings\);/, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /(?<![\w.])settings(?![\w]|\s*:)/, 'no live settings read past the overlay');
  assert.doesNotMatch(after, /shopName\(\)|shopField\('addr'\)/, 'the seller is the stamped one');
  assert.match(s, /const docSettings = \(money && money\.settings\) \|\| settings;/);
  assert.match(s, /settings: docSettings, clients, CURRENCIES/);
  assert.match(s, /shopField: docShopField, safeBizLogo/);
});
