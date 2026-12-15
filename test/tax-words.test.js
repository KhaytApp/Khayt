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

test('a stamp written at first issue says it prints the shop\'s own words; reprinting it later reads them from the stamp', () => {
  const de = V.words.find((v) => v.name.startsWith('Germany')).settings;
  const nl = V.words.find((v) => v.name.startsWith('Netherlands')).settings;
  const order = { id: 'J-9', status: 'done', price: 119, invoiceNumber: 'INV-2026-0099' };
  D.stampInvoiceTax(order, de, { newlyIssued: true });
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

/* #3396 review: the marker is written only when an invoice is FIRST issued, without ZATCA. Every other
 * stamp (a first credit note, a release after lost settings, a held job's number asked again, a
 * renumber) belongs to an invoice already issued, which printed today's words. */
global.KhaytInvoiceDocument = D;
global.KhaytPricing = require('../lib/pricing.js');
const N = require('../lib/order-new.js');
const R = require('../lib/invoice-reversal.js');

function runPath(v) {
  const settings = JSON.parse(JSON.stringify(v.settings));
  const order = v.order ? JSON.parse(JSON.stringify(v.order)) : null;
  switch (v.path) {
    case 'firstNumber': N.ensureInvoiceNumber(order, settings, 2026, [], []); return order;
    case 'newOrderOffline': return N.newOrder({ name: 'Bracket', price: 119 }, { settings, clients: [], orders: [], now: new Date('2026-12-15T09:00:00Z'), tokens: {}, offline: true });
    case 'newOrder': return N.newOrder({ name: 'Bracket', price: 119 }, { settings, clients: [], orders: [], now: new Date('2026-12-15T09:00:00Z'), tokens: {} });
    // renderer/invoicing.js and the Mac's KhaytEngine: an invoice from before stamps is stamped at its first note.
    case 'firstCreditNote': D.stampInvoiceTax(order, settings); return order;
    case 'releaseHeld': D.releaseHeldStamps([order], settings); return order;
    case 'heldNumberAgain': N.ensureInvoiceNumber(order, settings, 2026, [], []); return order;
    case 'renumber': N.renumber(order, settings, [], 2026, []); return order;
    default: throw new Error('unknown path ' + v.path);
  }
}

test('every way a stamp is written: only a first issue without ZATCA marks it', () => {
  assert.ok(V.paths.length >= 7);
  for (const p of ['firstCreditNote', 'releaseHeld', 'heldNumberAgain', 'renumber']) assert.ok(V.paths.some((v) => v.path === p), p);
  for (const v of V.paths) {
    const order = runPath(v);
    // #3392: an offline job has no number, so it carries no issue stamp at all.
    if (v.stamped === false) {
      assert.equal(order.invoiceTax, undefined, `${v.name}: no stamp`);
      assert.ok(!order.invoiceNumber && !order.invoiceNum, `${v.name}: no number`);
      continue;
    }
    assert.ok(order.invoiceTax && typeof order.invoiceTax === 'object', `${v.name}: stamped`);
    assert.equal(order.invoiceTax.ownWords === true, v.ownWords, `${v.name}: marked`);
    // Read with today's ZATCA switch turned the other way: the stamp alone decides.
    assert.deepEqual(D.taxWordsOf(order, Object.assign({}, v.settings, { enableZatca: !v.settings.enableZatca })), v.words, `${v.name}: words`);
  }
});

test('a credit note prints its invoice\'s words, marked or not', () => {
  const t = (k, o) => (k === 'doc.vat' ? `VAT (${o.rate}%)` : k);
  assert.ok(V.creditNotes.length >= 2);
  for (const v of V.creditNotes) {
    const order = JSON.parse(JSON.stringify(v.order));
    const S = D.issuedSettings(order, v.settings);
    const tax = order.invoiceTax ? global.KhaytTax.issuedProfile(order.invoiceTax) : global.KhaytTax.profileFromSettings(v.settings);
    const r = R.creditNote(order, { amount: 50, now: '2026-12-15T10:00:00Z', id: 'cn1', tax, digits: 2, issued: { vatNumber: S.vat } });
    assert.ok(r.ok, v.name);
    const html = R.creditNoteHtml(order, r.note, { t, settings: S, taxProfile: tax, digits: 2 }).html;
    const text = textOf(html);
    assert.ok(text.includes(v.prints.taxLine), `${v.name}: tax line "${v.prints.taxLine}" in\n${text.slice(0, 600)}`);
    assert.ok(text.includes(v.prints.sellerNumber), `${v.name}: number "${v.prints.sellerNumber}"`);
    // The same words as its invoice prints.
    const inv = textOf(render(order, { settings: v.settings, clients: [], language: 'en' }, { vatRate: v.rate, settings: S }));
    assert.ok(inv.includes(v.prints.taxLine) && inv.includes(v.prints.sellerNumber), `${v.name}: the invoice says the same`);
  }
});

test('the shop\'s label is isolated in the HTML, so a Latin label keeps its order on an Arabic page', () => {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  assert.equal(D.ownTaxLineHtml({ label: 'BTW', registration: '' }, 'ضريبة القيمة المضافة (21٪)', 21, esc), '<bdi>BTW</bdi> (21٪)');
  assert.equal(D.ownTaxLineHtml({ label: '<b>', registration: '' }, 'VAT (5%)', 5, esc), '<bdi>&lt;b></bdi> (5%)');
  const nl = V.words.find((v) => v.name.includes('mixed-language'));
  const html = render(nl.order, { settings: nl.settings, clients: nl.clients, language: 'ar' }, { vatRate: 21, settings: D.issuedSettings(nl.order, nl.settings) });
  assert.ok(html.includes('<bdi>BTW</bdi>'), 'the tax row isolates the label');
});
