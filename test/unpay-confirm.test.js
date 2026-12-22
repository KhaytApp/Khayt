'use strict';
/**
 * The Orders Log's green ✓ (data-act="unpay", renderer/logs.js) used to wipe a payment in one click (UI review
 * Dec 13, bug 2). renderer/order-flows.js clearPayment now asks first, through the app's own confirmModal
 * (renderer/shell.js), naming the amount in the job's currency and digits; Cancel is the default and changes
 * nothing. Driven in a real DOM, not read off the source.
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

function app(order) {
  const dom = new JSDOM('<!doctype html><div id="modalMount"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  w.settings = { currency: 'SAR' };
  w.printLog = [order]; w.clients = []; w.products = []; w.inventory = []; w.operators = [];
  w.localeTag = () => 'en-US';
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.saveAll = () => {}; w.localDateStr = () => '2026-12-13';
  w.jobRef = (o) => o.id;
  for (const f of ['renderLogs', 'renderKanban', 'renderAnalytics', 'fireStatusWebhook', 'fireOrderWebhook', 'autoSendEmailNotification']) w[f] = () => {};
  w.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) };
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  for (const src of FILES) w.eval(src);
  w.toasts = []; w.toast = (m) => w.toasts.push(m);
  const doc = w.document;
  const dialog = () => doc.querySelector('.confirm-modal-overlay');
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  return { w, doc, dialog, settle };
}

test('the ✓ asks first, names the amount, and Cancel is the default: nothing changes', async () => {
  const order = { id: 'J-1', price: 1150, currency: 'SAR', paidAmount: 1150, paymentStatus: 'paid', paymentMethod: 'cash', paidAt: '2026-12-01', status: 'completed' };
  const a = app(order);
  const done = a.w.clearPayment('J-1');
  assert.ok(a.dialog(), 'a question is asked');
  // On screen, so grouped (#3302): 1,150.00.
  assert.match(a.dialog().textContent, /pay\.clear_q \{"amount":"1,150\.00 SAR","job":"J-1"\}/);
  assert.equal(a.doc.activeElement && a.doc.activeElement.dataset.act, 'cancel', 'Cancel is focused: Enter keeps the payment');
  assert.equal(order.paidAmount, 1150, 'nothing changes while it asks');
  a.dialog().querySelector('[data-act="cancel"]').click();
  await done; await a.settle();
  assert.equal(order.paidAmount, 1150, 'declined: the payment stays');
  assert.equal(order.paymentStatus, 'paid');
});

test('confirmed, the payment is cleared as before', async () => {
  const order = { id: 'J-2', price: 1150, currency: 'SAR', paidAmount: 1150, paymentStatus: 'paid', paymentMethod: 'cash', paidAt: '2026-12-01', status: 'completed' };
  const a = app(order);
  const done = a.w.clearPayment('J-2');
  a.dialog().querySelector('[data-act="ok"]').click();
  await done; await a.settle();
  assert.equal(+order.paidAmount || 0, 0);
  assert.notEqual(order.paymentStatus, 'paid');
});

test('the amount is in the job\'s own currency and digits: a dinar job to the fils', async () => {
  const order = { id: 'J-3', price: 10.125, currency: 'KWD', paidAmount: 10.125, paymentStatus: 'paid', status: 'completed' };
  const a = app(order);
  const done = a.w.clearPayment('J-3');
  assert.match(a.dialog().textContent, /"amount":"10\.125 KWD"/);
  a.dialog().querySelector('[data-act="cancel"]').click();
  await done;
});

test('a job paid without cash (nothing typed) is asked about in plain words, no amount', async () => {
  const order = { id: 'J-4', price: 100, currency: 'SAR', paidAmount: 0, giftCardDiscount: 100, paymentStatus: 'paid', status: 'completed' };
  const a = app(order);
  const done = a.w.clearPayment('J-4');
  assert.match(a.dialog().textContent, /pay\.clear_q_plain \{"job":"J-4"\}/);
  a.dialog().querySelector('[data-act="cancel"]').click();
  await done;
});
