/**
 * A quote-form request is typed by anybody. When its email or phone is that of
 * a customer already in the book, the quote still goes on that customer (the
 * usual case is a returning customer), but nobody has looked: the job carries
 * `contactMatch` and a note says to check before the quote is sent.
 *
 * The rule is lib/webstore-order.js `contactMatchOf`, called by the desktop's
 * Order requests and, for parity, by the Mac's queue.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/webstore-order.js');

const SARA = { id: 'CLI-sara', nameEn: 'Sara Example', email: 'Sara@Example.com', phone: '+966 50 123 4567' };
const qf = (extra) => ({ source: 'quote-form', name: 'Someone', ...extra });

test('a quote-form request with an existing customer\'s email is flagged, by email', () => {
  const p = qf({ contact: 'sara@example.com' });
  const who = W.customerFor(p, [SARA]);
  assert.equal(who.clientId, 'CLI-sara');
  assert.deepEqual(W.contactMatchOf(p, who), {
    contactMatch: 'email', noteKey: 'intake.contact_matched_email', noteVars: { name: 'Sara Example' },
  });
});

test('… and by phone, compared as the shared rule compares phones (05… is +966 5…)', () => {
  const p = qf({ contact: '0501234567' });
  const who = W.customerFor(p, [SARA]);
  assert.equal(who.clientId, 'CLI-sara');
  assert.equal(W.contactMatchOf(p, who).contactMatch, 'phone');
  assert.equal(W.contactMatchOf(p, who).noteKey, 'intake.contact_matched_phone');
});

test('a new customer is nothing to check', () => {
  const p = qf({ contact: 'new@example.com' });
  const who = W.customerFor(p, [SARA]);
  assert.equal(who.clientId, null);
  assert.equal(W.contactMatchOf(p, who), null);
});

test('a store order matched by email is not flagged: the platform took the order and the payment', () => {
  const p = { source: 'salla', name: 'Sara', email: 'sara@example.com' };
  const who = W.customerFor(p, [SARA]);
  assert.equal(who.clientId, 'CLI-sara');
  assert.equal(W.contactMatchOf(p, who), null);
});

test('nothing to go on, or a shape it does not know, is null — never a throw', () => {
  assert.equal(W.contactMatchOf(qf({}), null), null);
  assert.equal(W.contactMatchOf(null, null), null);
  assert.equal(W.contactMatchOf(qf({}), { clientId: 'CLI-x', matched: 'name' }), null);
  assert.equal(W.contactMatchOf(qf({}), { clientId: '', matched: 'email' }), null);
});

// --- the desktop's Import, with the app's globals stubbed --------------------

function stubApp(clients) {
  const calls = [];
  const toasts = [];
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
  });
  require('../lib/quote-form-intake.js');
  require('../renderer/currency.js');
  return { calls, toasts };
}
const req = (id, contact) => ({ id, payload: { source: 'quote-form', title: 'Bracket', name: 'A stranger', contact, file: { name: 'a.stl', bytes: 3, sha256: 'a'.repeat(64) } } });
const CLOUD = { url: 'http://x', shopId: 'S', token: 't' };

test('Import: a request giving a customer\'s email goes on them, marked and noted, and the toast says check', async () => {
  const { toasts } = stubApp([{ ...SARA }]);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(req('IN1', 'sara@example.com'), CLOUD), true);
  const job = global.printLog[0];
  assert.equal(job.clientId, 'CLI-sara');
  assert.equal(job.contactMatch, 'email');
  assert.match(job.internalNotes, /intake\.contact_matched_email \{"name":"Sara Example"\}/);
  assert.equal(global.clients.length, 1, 'no second Sara');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0][1], 'warning');
  assert.match(toasts[0][0], /intake\.contact_matched_email/);
});

test('Import: a new customer is made, filed as from online, and nothing is marked', async () => {
  const { toasts } = stubApp([{ ...SARA }]);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(req('IN2', 'new@example.com'), CLOUD), true);
  const job = global.printLog[0];
  assert.equal(job.clientId, 'CLI-new');
  assert.equal('contactMatch' in job, false);
  assert.doesNotMatch(job.internalNotes, /contact_matched/);
  const made = global.clients.find((c) => c.id === 'CLI-new');
  assert.equal(made.source, 'online');
  assert.equal(made.email, 'new@example.com');
  assert.equal(toasts[0][1], 'success');
});

test('the automatic pass marks a match too (same path)', async () => {
  stubApp([{ ...SARA }]);
  const { takeIntakeAsQuote } = require('../renderer/integrations.js');
  const r = await takeIntakeAsQuote(req('IN3', '+966501234567'), CLOUD, true);
  assert.equal(r.ok, true);
  assert.equal(global.printLog[0].contactMatch, 'phone');
  assert.match(global.printLog[0].internalNotes, /qfe\.auto_imported[\s\S]*intake\.contact_matched_phone/);
});
