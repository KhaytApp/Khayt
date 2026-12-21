'use strict';
/**
 * THE INVOICE'S PAYMENT QR ASKS FOR WHAT IS OWED (Dev Hub for Turki, Dec 21).
 *
 * It asked for the job's price, so a shop that adds tax on top asked for 100.00 on a 115.00 bill, and
 * an invoice already part paid asked for the whole price again. lib/invoice-document.js payQrAmount,
 * held to test/fixtures/pay-qr-amount-vectors.json; renderer/invoicing.js draws the QR from it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
global.KhaytCurrencies = require('../lib/currencies.js');
global.KhaytOrderMoney = require('../lib/order-money.js');
global.KhaytTax = require('../lib/tax.js');
global.KhaytOrderPayment = require('../lib/order-payment.js');
global.KhaytBusinessScope = require('../lib/business-scope.js');
const D = require('../lib/invoice-document.js');
const V = require('./fixtures/pay-qr-amount-vectors.json');

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

test('the vectors cover tax on top, tax included, part paid, nothing owed, three places, none, proforma and milestones', () => {
  const names = V.cases.map((c) => c.name).join('\n');
  for (const re of [/tax on top: asks for price \+ tax/, /part paid/, /paid in full: no QR/, /KWD/, /JPY/, /proforma/, /milestone/, /voided/, /credited/]) {
    assert.match(names, re);
  }
  assert.equal(V.cases.find((c) => /tax on top: asks/.test(c.name)).expect, '115.00', 'the bill, not the 100.00 price');
});

for (const v of V.cases) {
  test(v.name, () => {
    const order = clone(v.order);
    const got = D.payQrAmount(order, { settings: clone(v.settings), clients: clone(v.clients), orders: [order], proforma: v.proforma, milestone: clone(v.milestone) });
    assert.equal(got, v.expect);
  });
}

test('never more places than the job\'s currency has, and never a figure at or below zero', () => {
  for (const v of V.cases) {
    if (v.expect == null) continue;
    const places = (v.expect.split('.')[1] || '').length;
    const code = v.order.currency || (v.clients[0] && v.clients[0].currency) || v.settings.currency;
    assert.equal(places, global.KhaytCurrencies.minorDigits(code), v.name);
    assert.ok(+v.expect > 0, v.name);
  }
});

test('the invoice draws its payment QR from payQrAmount, and draws none when it says nothing is owed', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  const at = src.indexOf('// Payment QR');
  const block = src.slice(at, src.indexOf('renderInvoice(order,', at));
  assert.match(block, /InvoiceDocument\(\)\.payQrAmount\(order, \{/);
  assert.match(block, /profile: _taxProfile, proforma, milestone/);
  assert.match(block, /if \(S\.iban && payAmt && window\.hubAPI\?\.generateQR\)/);
  assert.doesNotMatch(block, /toFixed\(2\)/, 'no fixed two places');
  assert.doesNotMatch(block, /:\s*price\)/, 'not the price');
});
