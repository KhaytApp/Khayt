/**
 * A request somebody TYPED (the quote form, the order form) is never put on a
 * customer already in the book because it gave that customer's email or
 * phone: anybody can type Sara's email, and a quote filed on Sara is emailed
 * to Sara. It is filed on a customer of its own, holding the contact it gave,
 * and the job carries `contactSuggestion` — who it looks like — for the shop
 * to Link or Keep separate. Store orders are matched as they always were.
 *
 * The rule is lib/webstore-order.js `contactSuggestionOf` (and `phoneKey`,
 * which keeps the country); the desktop's Order requests ask it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/webstore-order.js');

const SARA = { id: 'CLI-sara', nameEn: 'Sara Example', email: 'Sara@Example.com', phone: '+966 50 123 4567' };
const qf = (extra) => ({ source: 'quote-form', name: 'Someone', ...extra });

// --- the shared rule ---------------------------------------------------------

test('a stranger using a customer\'s email: looks like her, by email, not pre-selected', () => {
  assert.deepEqual(W.contactSuggestionOf(qf({ email: 'sara@example.com', phone: '+966 55 999 0000' }), [SARA]), {
    clientId: 'CLI-sara', name: 'Sara Example', matched: 'email', preselect: false,
  });
});

test('her phone however written (05… is +966 5…), by phone, not pre-selected', () => {
  const s = W.contactSuggestionOf(qf({ contact: '٠٥٠١٢٣٤٥٦٧' }), [SARA]);
  assert.equal(s.matched, 'phone');
  assert.equal(s.preselect, false);
});

test('her email AND her phone together: the only match that is pre-selected', () => {
  const s = W.contactSuggestionOf(qf({ email: 'SARA@example.com', phone: '0501234567' }), [SARA]);
  assert.equal(s.matched, 'both');
  assert.equal(s.preselect, true);
});

test('a shared family phone: looks like the parent by phone, never pre-selected, whatever the email', () => {
  const DAD = { id: 'CLI-dad', nameEn: 'Fahad', email: 'fahad@example.com', phone: '0501234567' };
  const s = W.contactSuggestionOf(qf({ email: 'noura@example.com', phone: '+966501234567' }), [DAD]);
  assert.deepEqual([s.clientId, s.matched, s.preselect], ['CLI-dad', 'phone', false]);
});

test('an email naming one customer and a phone naming another: the email\'s, not "both"', () => {
  const DAD = { id: 'CLI-dad', nameEn: 'Fahad', email: '', phone: '0559990000' };
  const s = W.contactSuggestionOf(qf({ email: 'sara@example.com', phone: '0559990000' }), [DAD, SARA]);
  assert.deepEqual([s.clientId, s.matched, s.preselect], ['CLI-sara', 'email', false]);
});

test('the same nine digits in another country are somebody else: UAE and Egypt never look like a Saudi customer', () => {
  assert.equal(W.contactSuggestionOf(qf({ phone: '+971 50 123 4567' }), [SARA]), null);
  assert.equal(W.contactSuggestionOf(qf({ phone: '+20 1050 123 4567' }), [SARA]), null);
  assert.equal(W.contactSuggestionOf(qf({ phone: '00971501234567' }), [SARA]), null);
  assert.notEqual(W.phoneKey('+971 50 123 4567'), W.phoneKey('+966 50 123 4567'));
  assert.equal(W.phoneKey('0501234567'), '966501234567');
  assert.equal(W.phoneKey('+971 50 123 4567'), '971501234567');
});

test('a name alone never matches, through the real customerFor and the suggestion alike', () => {
  const p = qf({ name: 'Sara Example', email: 'other@example.com' });
  assert.equal(W.contactSuggestionOf(p, [SARA]), null);
  const who = W.customerFor(p, [SARA]);
  assert.equal(who.clientId, null);
  assert.equal(who.create.email, 'other@example.com');
  assert.equal(W.customerFor({ source: 'quote-form', name: 'Sara Example' }, [SARA]).clientId, null);
});

test('a store order is not asked about: the platform took the order and the payment', () => {
  const p = { source: 'salla', ref: 'S1', name: 'Sara', email: 'sara@example.com' };
  assert.equal(W.contactSuggestionOf(p, [SARA]), null);
  assert.equal(W.customerFor(p, [SARA]).clientId, 'CLI-sara');
});

test('nothing to go on is null, never a throw', () => {
  assert.equal(W.contactSuggestionOf(qf({}), [SARA]), null);
  assert.equal(W.contactSuggestionOf(null, null), null);
  assert.equal(W.contactSuggestionOf(qf({ phone: '12' }), [{ id: 'CLI-x', phone: '12' }]), null);
});

// --- the desktop's Import, with the app's globals stubbed --------------------

function stubApp(clients) {
  const calls = [];
  const toasts = [];
  const modals = [];
  global.window = global.window || {};
  global.window.hubAPI = {
    cloudIntakeTakeFile: async (o) => { calls.push(['take', o.id]); return { ok: true, gone: false, attached: { filename: 'Q-a.stl', originalName: 'a.stl', size: 3 } }; },
    cloudIntakeDelete: async (o) => { calls.push(['delete', o.id]); return { ok: true }; },
  };
  Object.assign(global, {
    printLog: [], clients, settings: {}, saveAll() {}, switchTab() {},
    toast: (m, kind) => toasts.push([m, kind]),
    t: (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k),
    uid: (p) => `${p}-new`, localDateStr: () => '2026-12-02', nextQuoteSeq: () => '0001',
    flushSave: async () => true,
    localName: (c) => c.nameEn || c.nameAr || '', renderLogs() {},
    escapeHtml: (v) => String(v).replace(/[&<>"']/g, (ch) => '&#' + ch.charCodeAt(0) + ';'),
    openFormModal: (o) => modals.push(o),
  });
  require('../lib/quote-form-intake.js');
  require('../renderer/currency.js');
  return { calls, toasts, modals };
}
const req = (id, contact, extra) => ({ id, payload: { source: 'quote-form', title: 'Bracket', name: 'A stranger', contact, ...extra, file: { name: 'a.stl', bytes: 3, sha256: 'a'.repeat(64) } } });
const CLOUD = { url: 'http://x', shopId: 'S', token: 't' };
const tick = () => new Promise((r) => setTimeout(r, 0));

test('Import: a stranger using Sara\'s email is filed on a customer of their own, and the shop is asked', async () => {
  const { modals } = stubApp([{ ...SARA }]);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(req('IN1', 'sara@example.com'), CLOUD), true);
  const job = global.printLog[0];
  assert.equal(job.clientId, 'CLI-new', 'not on Sara');
  assert.deepEqual(job.contactSuggestion, { clientId: 'CLI-sara', name: 'Sara Example', matched: 'email', preselect: false, madeClientId: 'CLI-new' });
  const made = global.clients.find((c) => c.id === 'CLI-new');
  assert.deepEqual([made.nameEn, made.email, made.source], ['A stranger', 'sara@example.com', 'online']);
  await tick();
  assert.equal(modals.length, 1, 'Link / Keep separate is asked');
  assert.match(modals[0].bodyHtml, /intake\.looks_like_email/);
  assert.doesNotMatch(modals[0].bodyHtml, /checked/, 'an email alone is not pre-selected');
});

test('Import: Sara\'s email AND phone together pre-select Link, and still link nothing until it is pressed', async () => {
  const { modals } = stubApp([{ ...SARA }]);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  await importIntakeAsQuote(req('IN1b', 'sara@example.com', { phone: '0501234567' }), CLOUD);
  await tick();
  const job = global.printLog[0];
  assert.equal(job.clientId, 'CLI-new');
  assert.equal(job.contactSuggestion.matched, 'both');
  assert.match(modals[0].bodyHtml, /value="link" checked/);
});

test('Link puts the quote on Sara and removes the customer the import made; Keep separate leaves it', async () => {
  stubApp([{ ...SARA }]);
  const I = require('../renderer/integrations.js');
  await I.importIntakeAsQuote(req('IN4', 'sara@example.com'), CLOUD);
  assert.equal(I.resolveContactSuggestion(global.printLog[0].id, true), true);
  assert.equal(global.printLog[0].clientId, 'CLI-sara');
  assert.equal('contactSuggestion' in global.printLog[0], false);
  assert.deepEqual(global.clients.map((c) => c.id), ['CLI-sara']);

  stubApp([{ ...SARA }]);
  const J = require('../renderer/integrations.js');
  await J.importIntakeAsQuote(req('IN5', 'sara@example.com'), CLOUD);
  J.resolveContactSuggestion(global.printLog[0].id, false);
  assert.equal(global.printLog[0].clientId, 'CLI-new');
  assert.equal('contactSuggestion' in global.printLog[0], false);
  assert.equal(global.clients.length, 2);
});

test('Import: a new customer is made, filed as from online, and nothing is asked', async () => {
  const { toasts, modals } = stubApp([{ ...SARA }]);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(req('IN2', 'new@example.com'), CLOUD), true);
  const job = global.printLog[0];
  assert.equal(job.clientId, 'CLI-new');
  assert.equal('contactSuggestion' in job, false);
  assert.equal(global.clients.find((c) => c.id === 'CLI-new').source, 'online');
  assert.equal(toasts[0][1], 'success');
  await tick();
  assert.equal(modals.length, 0);
});

test('the automatic pass never links and never asks: the suggestion waits on the job', async () => {
  const { modals } = stubApp([{ ...SARA }]);
  const { takeIntakeAsQuote } = require('../renderer/integrations.js');
  const r = await takeIntakeAsQuote(req('IN3', '+966501234567'), CLOUD, true);
  assert.equal(r.ok, true);
  const job = global.printLog[0];
  assert.equal(job.clientId, 'CLI-new');
  assert.equal(job.contactSuggestion.matched, 'phone');
  await tick();
  assert.equal(modals.length, 0);
});

test('a UAE number with Sara\'s nine digits is a new customer, asked about by nobody', async () => {
  stubApp([{ ...SARA }]);
  const { takeIntakeAsQuote } = require('../renderer/integrations.js');
  await takeIntakeAsQuote(req('IN6', '+971 50 123 4567'), CLOUD, true);
  assert.equal(global.printLog[0].clientId, 'CLI-new');
  assert.equal('contactSuggestion' in global.printLog[0], false);
});
