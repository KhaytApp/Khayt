'use strict';
// A credit note keeps its symbol, code and decimals (Dev Hub and the Mac and iPhone lanes, Dec 24).
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/invoice-reversal.js');
const V = require('./fixtures/credit-note-money-vectors.json');
const money = (o) => Object.fromEntries(['currencySymbol', 'currency', 'digits'].filter((k) => o && k in o).map((k) => [k, o[k]]));
for (const v of V.freeze) {
  test('a carried note at its first print here: ' + v.why, () => {
    const note = { id: 'CN1', amount: 1.234, carried: true, ...(v.had ? { issued: { ...v.had } } : {}) };
    const order = { id: 'J', price: 10, creditNotes: [note] };
    const passed = { clientName: 'Ali', ...v.passed };
    const before = JSON.stringify(passed);
    assert.equal(R.freezeCarriedNote(order, note, { issued: passed, settings: { currency: 'SAR' }, now: '2026-12-24T10:00:00Z' }), true);
    assert.deepEqual(money(note.issued), v.want);
    assert.equal(note.issued.clientName, 'Ali', 'the rest is taken as before');
    assert.equal(JSON.stringify(passed), before, 'the caller\'s words are not touched');
  });
}
for (const v of V.places) test('decimals: ' + v.why, () => assert.equal(R.notePlaces({ issued: v.digits === null ? {} : { digits: v.digits }, issuedAt: v.issuedAt, amount: v.amount }, v.today), v.want));
test('a note issued in dinars reprints three decimals after its customer moved to riyals', () => {
  const order = { id: 'J', price: 10, clientId: 'C', creditNotes: [] };
  const note = { id: 'CN1', number: 'CN-1', amount: 1.234, issuedAt: '2026-12-24T10:00:00Z', issued: { currencySymbol: 'KWD', currency: 'KWD', digits: '3' } };
  const html = R.creditNoteHtml(order, note, { t: (k) => k, escapeHtml: String, formatPrintDate: String, settings: { currency: 'SAR' },
    clients: [{ id: 'C', currency: 'SAR' }], fmtMoney: (n) => (+n).toFixed(2), digits: 2, reprint: true }).html;
  assert.match(html, /1\.234/);
});

for (const v of V.paper) test('the paper of a note for a customer with a currency of their own: ' + v.why, () => {
  const note = { id: 'CN1', number: 'CN-1', amount: v.amount, issuedAt: v.issuedAt, issued: { currencySymbol: v.customer, ...(v.digits ? { digits: v.digits } : {}) } };
  const html = R.creditNoteHtml({ id: 'J', price: 50, clientId: 'C', ...(v.job ? { currency: v.job } : {}), creditNotes: [note] }, note, { t: (k) => k, settings: { currency: v.shop },
    clients: [{ id: 'C', currency: v.customer }], fmtMoney: (n) => (+n).toFixed(2), digits: 2, reprint: true }).html;
  assert.match(html, new RegExp('−' + v.amount.toFixed(v.want).replace('.', '\\.') + '<'));
});
