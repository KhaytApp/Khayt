'use strict';
/**
 * The shop's own tax words on an invoice (Turki, Dec 15 2026, option 3): lib/invoice-document.js
 * taxWordsOf and ownTaxLine, held to test/fixtures/tax-words-vectors.json (hand-written: the spec,
 * which the Mac's Swift port is held to as well), and the words as the invoice actually prints them.
 *
 * Saudi Arabia and every invoice already issued stay byte-identical: the invoice fixtures in
 * test/fixtures/invoices are unchanged (test/invoice-document.test.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

global.KhaytTax = require('../lib/tax.js');
const D = require('../lib/invoice-document.js');
const { render } = require('./helpers/invoice-harness.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'tax-words-vectors.json'), 'utf8'));

test('the vectors are all here', () => {
  assert.ok(V.words.length >= 15, 'the fixture lost cases');
  assert.ok(V.lines.length >= 4);
  for (const need of ['Saudi', 'Netherlands', 'Australia', 'Germany', 'mixed-language', 'OLD stamp']) {
    assert.ok(V.words.some((v) => v.name.includes(need)), need);
  }
});

test('taxWordsOf: the words each invoice prints in, or null for today\'s exact words', () => {
  for (const v of V.words) assert.deepEqual(D.taxWordsOf(v.order, v.settings), v.words, v.name);
});

test('ownTaxLine: the shop\'s word, the language\'s own "(rate %)"', () => {
  for (const l of V.lines) assert.equal(D.ownTaxLine(l.words, l.today, l.rate), l.line, l.line);
});

/** The text of the invoice with its tags taken away and the bidi isolates dropped. */
function textOf(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/[⁦-⁩]/g, '').replace(/&#39;/g, '\'').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}

test('the invoice prints them: the tax line, the shop\'s number, the buyer\'s', () => {
  for (const v of V.words) {
    // As renderer/invoicing.js hands it over: an issued invoice drawn with the settings it was issued with.
    const S = D.issuedSettings(v.order, v.settings);
    const html = render(v.order, { settings: v.settings, clients: v.clients || [], language: v.prints.language || 'en' }, { vatRate: v.rate, settings: S });
    const text = textOf(html);
    assert.ok(text.includes(v.prints.taxLine), `${v.name}: tax line "${v.prints.taxLine}" in\n${text.slice(0, 600)}`);
    assert.ok(text.includes(v.prints.sellerNumber), `${v.name}: shop's number "${v.prints.sellerNumber}"`);
    if (v.prints.buyerNumber) assert.ok(text.includes(v.prints.buyerNumber), `${v.name}: buyer's number "${v.prints.buyerNumber}"`);
    if (v.words) assert.ok(!/\bVAT \(/.test(text), `${v.name}: no "VAT (" left on the page`);
  }
});

test('a new stamp says it prints the shop\'s own words; reprinting it later reads them from the stamp', () => {
  const de = V.words.find((v) => v.name.startsWith('Germany')).settings;
  const nl = V.words.find((v) => v.name.startsWith('Netherlands')).settings;
  const order = { id: 'J-9', status: 'done', price: 119, invoiceNumber: 'INV-2026-0099' };
  D.stampInvoiceTax(order, de);
  assert.equal(order.invoiceTax.ownWords, true);
  assert.deepEqual(D.taxWordsOf(order, nl), { label: 'USt.', registration: 'USt-IdNr.' }, 'the stamp\'s, not today\'s');
  // Stamped once: never re-stamped, so its words never move.
  D.stampInvoiceTax(order, nl);
  assert.equal(order.invoiceTax.rates[0].label, 'USt.');
});

test('a stamp is never marked after the fact: an old one keeps printing as it did', () => {
  const old = V.words.find((v) => v.name.includes('OLD stamp'));
  const order = JSON.parse(JSON.stringify(old.order));
  D.stampInvoiceTax(order, old.settings);
  assert.equal(order.invoiceTax.ownWords, undefined);
  assert.equal(D.taxWordsOf(order, old.settings), null);
});
