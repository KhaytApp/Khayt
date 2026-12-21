'use strict';
/**
 * Thousands separators ON SCREEN (UI review Dec 13): "15605.00" read as a phone number. Screens group
 * ("15,605.00", comma, Western digits in every language, as the Mac's Money.text does); number boxes,
 * CSVs and the printed papers stay ungrouped (the invoice and statements print as the Mac prints them;
 * lib/currencies.js formatMoney's shared vectors stay ungrouped).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function load(settings) {
  const ctx = { settings: settings || { currency: 'SAR' }, clients: [], console };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['lib/currencies.js', 'lib/order-money.js', 'renderer/format.js', 'renderer/currency.js']) vm.runInContext(read(f), ctx, { filename: f });
  return ctx;
}

test('groupDigits groups the whole units only, with a comma', () => {
  const { groupDigits: g } = load();
  assert.equal(g('0.00'), '0.00');
  assert.equal(g('999.99'), '999.99');
  assert.equal(g('1000.00'), '1,000.00');
  assert.equal(g('15605.00'), '15,605.00');
  assert.equal(g('1234567.125'), '1,234,567.125', 'the decimals are never grouped');
  assert.equal(g('-1234.50'), '-1,234.50');
  assert.equal(g('1234.5678'), '1,234.5678', 'four decimals are not grouped either');
  assert.equal(g('1000000'), '1,000,000', 'no decimals (yen)');
  assert.equal(g('SAR 15605.00'), 'SAR 15,605.00', 'a mark before');
  assert.equal(g('15605.000 د.ك'), '15,605.000 د.ك', 'a mark after');
});

test('fmtMoney groups on screen; fmtMoneyPlain stays as it was, for machines', () => {
  const c = load();
  assert.equal(c.fmtMoney(15605), '15,605.00');
  assert.equal(c.fmtMoney(1234567.891), '1,234,567.89');
  assert.equal(c.fmtMoney(-2500), '-2,500.00');
  assert.equal(c.fmtMoney(0), '0.00');
  assert.equal(c.fmtMoney('abc'), '0.00');
  assert.equal(c.fmtMoneyPlain(15605), '15605.00');
  assert.equal(c.fmtMoneyPlain(1234567.891), '1234567.89');
});

test('the figures with a currency mark group too, at the currency\'s own digits', () => {
  const c = load({ currency: 'SAR' });
  assert.match(c.fmtPrice(15605), /^15,605\.00 /);
  assert.match(c.fmtPricePlain(15605), /^15605\.00 /);
  assert.match(c.fmtMoneyIn(15605, 'SAR'), /^15,605\.00\s/);
  assert.match(c.fmtMoneyMinor(15605.125, 'KWD'), /^15,605\.125\s/, 'a dinar keeps its fils');
  assert.match(c.fmtMoneyMinor(1500000, 'JPY'), /1,500,000/, 'a yen has no decimals');
  assert.match(c.fmtMoneyMinor(-1234.5, 'SAR'), /^-1,234\.50\s/);
  assert.match(c.fmtOrderPrice(15605, { currency: 'SAR' }), /^15,605\.00/);
});

test('Western digits in every language: grouping never reads the locale', () => {
  const c = load({ currency: 'SAR', language: 'ar' });
  assert.match(c.fmtMoney(15605), /^[0-9,.]+$/);
  assert.match(c.fmtMoneyMinor(15605, 'SAR'), /^15,605\.00\s/);
});

test('the shared rule stays ungrouped (its vectors are read by the Mac)', () => {
  const C = require('../lib/currencies.js');
  assert.match(C.formatMoney(15605, 'SAR'), /^15605\.00 /);
});

test('papers and number boxes get the ungrouped figure', () => {
  const P = "(typeof fmtMoneyPlain === 'function' ? fmtMoneyPlain : fmtMoney)";
  const inv = read('renderer/invoicing.js');
  assert.ok(inv.includes(`escapeHtml, fmtMoney: ${P},`), 'the invoice prints ungrouped, as the Mac does');
  const exp = read('renderer/app-exports.js');
  assert.ok(exp.includes("fmtPrice: has('fmtPricePlain') ? fmtPricePlain :"), 'statements print ungrouped');
  assert.ok(exp.includes(`amtEl.value = ${P}(`), 'a number box value');
  const flows = read('renderer/order-flows.js');
  // The edit sheet's price box: ungrouped, at the job's own places (lib/order-edit.js pricePlaces, Dec 21).
  assert.ok(flows.includes('placeholder="${escapeHtml((+order.price || 0).toFixed(editPricePlaces(order)))}"'));
  assert.ok(flows.includes(`placeholder="\${${P}(order.price)}">`));
});

test('the statements context hands out the ungrouped figure', () => {
  const c = load({ currency: 'SAR' });
  const src = read('renderer/app-exports.js');
  const body = src.slice(src.indexOf('function shopDocumentContext('), src.indexOf('\n}\n', src.indexOf('function shopDocumentContext(')) + 2);
  const stub = { t: () => '', i18n: { tIn: () => '', current: 'en' }, escapeHtml: String, settings: c.settings, clients: [],
    KhaytProductDocs: { docsForOrder: () => [] }, shopField: () => '', safeBizLogo: () => '', safeCssColor: String, jobRef: String,
    localName: String, formatPrintDate: String, localDateStr: () => '', localeTag: () => 'en-US',
    fmtPrice: c.fmtPrice, fmtPricePlain: c.fmtPricePlain };
  stub.globalThis = stub;
  vm.createContext(stub);
  vm.runInContext(body, stub);
  assert.match(stub.shopDocumentContext(null).fmtPrice(15605), /^15605\.00 /);
});
