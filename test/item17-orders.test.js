'use strict';
/**
 * Dec 3 review, item 17 (Figma 221:151), the orders half:
 *  A. overdue invoices due a reminder stay on the dashboard as a card, not a 5-second toast. The card
 *     never sends by itself: each Send is one press for one customer, through sendPaymentReminder
 *     (which records the send, so the cap holds, and says "not sent: internet calls are off" when the
 *     switch stops it).
 *  B. bulk WhatsApp opens one customer's chat per press (Open / Skip / Stop), not a tab per job at once.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));

function jobs() {
  return [
    { id: 'a1', invoiceNumber: 'INV-1', clientId: 'c1', price: 280, date: '2026-11-01' },
    { id: 'a2', invoiceNumber: 'INV-2', clientId: 'c2', price: 95, date: '2026-11-20' },
  ];
}

test('A: the card lists what is due; Send is one press for one customer; Not now hides one; nothing sends on its own', async () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    require('../lib/payment-reminder.js');
    require('../renderer/format.js');
    require('../renderer/currency.js');
    dom.seedState({ printLog: jobs(), clients: [{ id: 'c1', name: 'Sara Example', phone: '500000001' }, { id: 'c2', name: 'Lina Example' }], settings: { currency: 'SAR', paymentReminder: { enabled: true } } });
    globalThis.jobRef = (o) => o.invoiceNumber;
    globalThis.localName = (c) => c.name;
    globalThis.orderOwedBase = (o) => o.price;
    const sent = [];
    globalThis.sendPaymentReminder = async (id) => { sent.push(id); return true; };
    const X = require('../renderer/operations-extras.js');
    const doc = globalThis.document;
    X.renderRemindersDue(jobs());
    const rows = () => [...doc.querySelectorAll('#remindersDue [data-rd]')].map((r) => r.getAttribute('data-rd'));
    assert.deepEqual(rows(), ['a1', 'a2']);
    assert.match(doc.querySelector('#remindersDueHead').textContent, /2/);
    assert.equal(sent.length, 0, 'drawing the card sends nothing');

    const btn = doc.querySelector('[data-rd-send="a1"]');
    btn.click(); btn.click();          // a double press while the first is in flight
    await tick();
    assert.deepEqual(sent, ['a1'], 'one press, one customer');

    X.renderRemindersDue(jobs());
    doc.querySelector('[data-rd-later="a2"]').click();
    await tick();
    // "Not now" holds across redraws until the next six-hour check.
    globalThis.KhaytPaymentReminder = { ...globalThis.KhaytPaymentReminder, selectInvoicesDueForReminder: () => jobs() };
    X.renderRemindersDue();
    assert.deepEqual(rows(), ['a1']);
    X.processPaymentReminders();
    assert.deepEqual(rows(), ['a1', 'a2'], 'the next check brings it back');
    assert.deepEqual(sent, ['a1'], 'and the check itself sends nothing');
  } finally { dom.teardown(); }
});

test('A: the reminder says "not sent: internet calls are off" when the switch stops it, and records nothing', () => {
  const src = read('renderer/invoicing.js');
  const fn = src.slice(src.indexOf('async function sendPaymentReminder'), src.indexOf('function reminderMessage'));
  assert.match(fn, /sendPaymentReminder\.lastBlocked = !!\(result && result\.error === 'outbound\.blocked'\);/);
  assert.match(fn, /toast\(sendPaymentReminder\.lastBlocked \? t\('pay\.remind_blocked'\)/);
  assert.ok(fn.indexOf("if (!sent) return false;") < fn.indexOf('markReminderPatch'), 'a blocked send is not recorded against the cap');
  assert.match(read('renderer/dashboard.js'), /if \(typeof renderRemindersDue === 'function'\) \{ try \{ renderRemindersDue\(\); \}/);
  assert.match(read('renderer/index.html'), /<div id="remindersDue"><\/div>\s*<div id="dashboardContent"><\/div>/);
});

test('B: bulk WhatsApp opens one chat per press; Skip and Stop open nothing; no phone, no Open', async () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    const log = [
      { id: 'w1', invoiceNumber: 'INV-1', clientId: 'c1' },
      { id: 'w2', invoiceNumber: 'INV-2', clientId: 'c2' },
      { id: 'w3', invoiceNumber: 'INV-3', clientId: 'c3' },
    ];
    dom.seedState({ printLog: log, clients: [{ id: 'c1', name: 'Sara', phone: '1' }, { id: 'c2', name: 'Omar' }, { id: 'c3', name: 'Lina', phone: '3' }], settings: { currency: 'SAR' } });
    globalThis.jobRef = (o) => o.invoiceNumber;
    globalThis.localName = (c) => c.name;
    globalThis.clientById = (id) => globalThis.clients.find((c) => c.id === id);
    globalThis.fillWaTemplate = (body, o) => body + ' ' + o.invoiceNumber;
    const opened = [];
    globalThis.window.hubAPI = { shareWhatsApp: async (a) => { opened.push(a.phone); } };
    const toasts = [];
    globalThis.toast = (m) => toasts.push(m);
    const L = require('../renderer/logs.js');
    const open = (L && L.openWaStepper) || (globalThis.KhaytLogs || globalThis.window.KhaytLogs).openWaStepper;
    open(['w1', 'w2', 'w3'], { body: 'Hi' });
    const doc = globalThis.document;
    const q = (s) => doc.querySelector('#waStepper ' + s);
    assert.match(q('#waStepTitle').textContent, /1 of 3/);
    assert.equal(opened.length, 0, 'opening the stepper opens no chat');
    q('[data-wa="open"]').click();
    await tick(); await tick();
    assert.deepEqual(opened, ['1']);
    assert.match(q('#waStepTitle').textContent, /2 of 3/);
    assert.ok(q('[data-wa="open"]').disabled, 'Omar has no phone: nothing to open');
    q('[data-wa="skip"]').click();
    q('[data-wa="stop"]').click();
    assert.deepEqual(opened, ['1'], 'Skip and Stop open nothing');
    assert.equal(doc.querySelector('#waStepper'), null);
    assert.match(toasts.pop(), /1 chats? opened/);
  } finally { dom.teardown(); }
  const src = read('renderer/logs.js');
  const batch = src.slice(src.indexOf('function batchWaSend'), src.indexOf('function openWaStepper'));
  assert.doesNotMatch(batch, /for \(const id of ids\)[\s\S]*shareWhatsApp/, 'the bulk dialog no longer loops every chat open');
});
