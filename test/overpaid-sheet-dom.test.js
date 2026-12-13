'use strict';
/**
 * The Record payment sheet in a real DOM (Figma 223:175, #3069 review): over what is owed it names the
 * figure at the currency's own digits and the form modal's Save button is disabled; back within, it is
 * enabled again; a gift card applied in the sheet re-reads both. Driven through renderer/shell.js
 * openFormModal and renderer/order-flows.js openPaymentModal, not read off the source.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const FILES = ['lib/currencies.js', 'lib/tax.js', 'lib/order-money.js', 'lib/order-status.js', 'lib/order-payment.js',
  'lib/order-edit.js', 'lib/order-new.js', 'lib/print-date.js', 'lib/printer-actuals.js', 'lib/qc-failure.js', 'lib/qc-metrics.js', 'lib/reprint.js',
  'renderer/format.js', 'renderer/currency.js', 'renderer/shell.js', 'renderer/order-flows.js'].map(read);
const opened = [];
after(() => { for (const w of opened) w.close(); });

function sheet(order, { gift } = {}) {
  const dom = new JSDOM('<!doctype html><div id="modalMount"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  w.settings = { currency: 'SAR' };
  w.printLog = [order]; w.clients = []; w.products = []; w.inventory = []; w.operators = [];
  w.localeTag = () => 'en-US';
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.toasts = []; w.toast = (m) => w.toasts.push(m);
  w.saveAll = () => {}; w.localDateStr = () => '2026-12-06';
  w.jobRef = (o) => o.id;
  w.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) };
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  w.applyGiftCard = (id, code) => { if (!gift) return false; order.giftCardDiscount = gift; return true; };
  for (const src of FILES) w.eval(src);
  w.openPaymentModal(order.id);
  const doc = w.document;
  const amount = doc.querySelector('[data-f="paidAmount"]');
  const type = (v) => { amount.value = String(v); amount.dispatchEvent(new w.Event('input')); };
  return { w, doc, type, save: () => doc.querySelector('#modalMount [data-act="save"]'), over: () => doc.getElementById('_payOver') };
}

test('over what is owed: the refusal names the figure and Save is disabled; within it, enabled again', () => {
  const s = sheet({ id: 'J-1', price: 1000, currency: 'SAR', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' });
  assert.ok(s.save(), 'the form modal has its Save');
  assert.equal(s.save().disabled, false, 'opens within');
  s.type(1200);
  assert.equal(s.save().disabled, true, 'over: Save off');
  assert.equal(s.over().hidden, false);
  assert.match(s.over().textContent, /pay\.over_owed_head \{"cap":"1,000\.00 SAR"\}/);   // grouped on screen (UI review Dec 13)
  s.type(900);
  assert.equal(s.save().disabled, false, 'within: Save on');
  assert.equal(s.over().hidden, true);
});

test('a Kuwaiti dinar job is named to the fils: 10.125, never 10.13', () => {
  const s = sheet({ id: 'J-2', price: 10.125, currency: 'KWD', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' });
  s.type(10.2);
  assert.match(s.over().textContent, /"cap":"10\.125 KWD"/);
  assert.equal(s.save().disabled, true);
  s.type(10.125);
  assert.equal(s.save().disabled, false, 'the figure it names is accepted');
  assert.equal(s.doc.querySelector('[data-f="paidAmount"]').getAttribute('step'), '0.001');
});

test('a gift card applied in the sheet re-reads the cap: Save comes back with the lowered figure, and a figure above the new cap is refused', () => {
  const s = sheet({ id: 'J-3', price: 1000, currency: 'SAR', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' }, { gift: 200 });
  s.type(1100);
  assert.equal(s.save().disabled, true, 'over before the card');
  s.doc.getElementById('_payGiftCode').value = 'GIFT';
  s.doc.getElementById('_payApplyGift').click();
  // The sheet already lowers a figure above what is owed after a gift card; the box and Save agree with it.
  // The sheet lowers the typed figure to the 800 now owed; Save must come back on with it.
  assert.equal(+s.doc.querySelector('[data-f="paidAmount"]').value, 800);
  assert.equal(s.save().disabled, false, 'within after the card: Save on again');
  assert.equal(s.over().hidden, true);
  s.type(900);
  assert.equal(s.save().disabled, true, 'above the 800 now owed');
  assert.match(s.over().textContent, /"cap":"800\.00 SAR"/);
});
