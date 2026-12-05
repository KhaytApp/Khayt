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
  assert.deepEqual(job.contactSuggestion, {
    clientId: 'CLI-sara', name: 'Sara Example', matched: 'email', preselect: false, madeClientId: 'CLI-new',
    madeAs: { nameEn: 'A stranger', nameAr: '', email: 'sara@example.com', phone: '', source: 'online' },
  });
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

test('Link keeps the made customer when the shop edited it since, and says so', async () => {
  const { toasts } = stubApp([{ ...SARA }]);
  const I = require('../renderer/integrations.js');
  await I.importIntakeAsQuote(req('IN7', 'sara@example.com'), CLOUD);
  const made = global.clients.find((c) => c.id === 'CLI-new');
  made.notes = 'Asked for a call back';
  made.rev = 2; made.updatedAt = '2026-12-03T10:00:00Z';
  I.resolveContactSuggestion(global.printLog[0].id, true);
  assert.equal(global.printLog[0].clientId, 'CLI-sara');
  assert.ok(global.clients.some((c) => c.id === 'CLI-new'), 'the edit is not thrown away');
  assert.match(toasts[toasts.length - 1][0], /intake\.looks_like_kept_edited/);
});

test('… and the save\'s own rev/updatedAt are not an edit: removed', async () => {
  stubApp([{ ...SARA }]);
  const I = require('../renderer/integrations.js');
  await I.importIntakeAsQuote(req('IN8', 'sara@example.com'), CLOUD);
  Object.assign(global.clients.find((c) => c.id === 'CLI-new'), { rev: 1, updatedAt: '2026-12-03T10:00:00Z' });
  I.resolveContactSuggestion(global.printLog[0].id, true);
  assert.deepEqual(global.clients.map((c) => c.id), ['CLI-sara']);
});

for (const [what, give] of [
  ['a gift card', () => { global.giftCards = [{ id: 'GC1', issuedTo: 'CLI-new', balance: 50 }]; }],
  ['a loyalty row', () => { global.loyaltyLedger = [{ id: 'L1', clientId: 'CLI-new', points: 10 }]; }],
  ['a waiting-list entry', () => { global.waitingList = [{ id: 'W1', clientId: 'CLI-new' }]; }],
  ['another job', () => { global.printLog.push({ id: 'J-other', clientId: 'CLI-new', status: 'completed' }); }],
]) {
  test(`Link keeps the made customer when ${what} uses it, and says it has other records`, async () => {
    const { toasts } = stubApp([{ ...SARA }]);
    const I = require('../renderer/integrations.js');
    await I.importIntakeAsQuote(req('IN9', 'sara@example.com'), CLOUD);
    give();
    try {
      I.resolveContactSuggestion(global.printLog[0].id, true);
      assert.equal(global.printLog[0].clientId, 'CLI-sara');
      assert.ok(global.clients.some((c) => c.id === 'CLI-new'));
      assert.match(toasts[toasts.length - 1][0], /intake\.looks_like_kept_used/);
    } finally { delete global.giftCards; delete global.loyaltyLedger; delete global.waitingList; }
  });
}

test('the same unconfirmed requester again reuses the customer made for them, not a new duplicate', async () => {
  stubApp([{ ...SARA }]);
  let n = 0;
  global.uid = (p) => `${p}-${++n}`;
  let q = 0;
  global.nextQuoteSeq = () => String(++q).padStart(4, '0');
  const { takeIntakeAsQuote } = require('../renderer/integrations.js');
  await takeIntakeAsQuote(req('IN10', 'sara@example.com'), CLOUD, true);
  await takeIntakeAsQuote(req('IN11', 'SARA@example.com'), CLOUD, true);
  const byIntake = (id) => global.printLog.find((o) => o.intakeId === id);
  const a = byIntake('IN10'), b = byIntake('IN11');
  assert.ok(a.clientId && a.clientId !== 'CLI-sara');
  assert.equal(b.clientId, a.clientId, 'one made customer for both');
  assert.equal(b.contactSuggestion.madeClientId, a.clientId);
  assert.equal(global.clients.length, 2);
  // Linking the first keeps it (the second still uses it); linking the second removes it.
  const I = require('../renderer/integrations.js');
  I.resolveContactSuggestion(a.id, true);
  assert.ok(global.clients.some((c) => c.id === b.clientId));
  const made = b.clientId;
  I.resolveContactSuggestion(b.id, true);
  assert.equal(global.clients.some((c) => c.id === made), false);
});

test('… by phone with the country kept, and only while the first is still unanswered', async () => {
  stubApp([{ ...SARA }]);
  let n = 0;
  global.uid = (p) => `${p}-${++n}`;
  let q = 0;
  global.nextQuoteSeq = () => String(++q).padStart(4, '0');
  const I = require('../renderer/integrations.js');
  const job = (id) => global.printLog.find((o) => o.intakeId === id);
  await I.takeIntakeAsQuote(req('IN12', '0501234567'), CLOUD, true);
  await I.takeIntakeAsQuote(req('IN13', '+966 50 123 4567'), CLOUD, true);
  assert.equal(job('IN13').clientId, job('IN12').clientId);
  I.resolveContactSuggestion(job('IN12').id, false);
  I.resolveContactSuggestion(job('IN13').id, false);
  await I.takeIntakeAsQuote(req('IN14', '0501234567'), CLOUD, true);
  assert.notEqual(job('IN14').clientId, job('IN12').clientId, 'answered: a new request is asked about afresh');
});

// --- the shared helpers the Mac calls too ------------------------------------

const MADE_AS = { nameEn: 'A stranger', nameAr: '', email: 'sara@example.com', phone: '', source: 'online' };
const madeBook = (extra) => {
  const job = { id: 'Q1', clientId: 'CLI-sara', contactSuggestion: { clientId: 'CLI-sara', matched: 'email', madeClientId: 'CLI-m', madeAs: MADE_AS } };
  return { job, store: { clients: [{ ...SARA }, { id: 'CLI-m', ...MADE_AS }], printLog: [job], ...extra } };
};

test('madeClientRemovable: untouched and unused, before or after the job moves', () => {
  const { job, store } = madeBook();
  assert.deepEqual(W.madeClientRemovable(store, job), { ok: true, reason: '' });
  job.clientId = 'CLI-m';
  assert.deepEqual(W.madeClientRemovable(store, job), { ok: true, reason: '' }, 'the job itself never counts as a use');
});

test('madeClientRemovable: used, edited, gone, none', () => {
  let b = madeBook();
  b.store.printLog.push({ id: 'J2', clientId: 'CLI-m' });
  assert.deepEqual(W.madeClientRemovable(b.store, b.job), { ok: false, reason: 'used' });
  for (const extra of [
    { giftCards: [{ id: 'G', issuedTo: 'CLI-m', balance: 0 }] },
    { loyaltyLedger: [{ id: 'L', clientId: 'CLI-m' }] },
    { waitingList: [{ id: 'W', clientId: 'CLI-m' }] },
    { waitingListHistory: [{ id: 'WH', clientId: 'CLI-m' }] },
  ]) {
    b = madeBook(extra);
    assert.equal(W.madeClientRemovable(b.store, b.job).reason, 'used', JSON.stringify(extra));
  }
  b = madeBook();
  b.store.clients[1].communicationLog = [{ at: '2026-12-03', text: 'called' }];
  assert.equal(W.madeClientRemovable(b.store, b.job).ok, false);
  b = madeBook();
  b.store.clients[1].address = 'Riyadh';
  assert.deepEqual(W.madeClientRemovable(b.store, b.job), { ok: false, reason: 'edited' });
  b = madeBook();
  b.store.clients.pop();
  assert.deepEqual(W.madeClientRemovable(b.store, b.job), { ok: false, reason: 'gone' });
  assert.deepEqual(W.madeClientRemovable({}, { id: 'x' }), { ok: false, reason: 'none' });
});

test('madeCustomerUntouched: rev/updatedAt are the save\'s, any other change is an edit', () => {
  assert.equal(W.madeCustomerUntouched({ id: 'C', ...MADE_AS, rev: 3, updatedAt: 'x' }, MADE_AS), true);
  assert.equal(W.madeCustomerUntouched({ id: 'C', ...MADE_AS, tags: ['vip'] }, MADE_AS), false);
  assert.equal(W.madeCustomerUntouched({ id: 'C', ...MADE_AS, nameEn: 'Renamed' }, MADE_AS), false);
  assert.equal(W.madeCustomerUntouched({ id: 'C', ...MADE_AS }, null), false, 'no snapshot: never "untouched"');
});

test('quote follow-ups skip a job whose "looks like" is unanswered (lib/quote-followup.js, one rule for both apps)', () => {
  const F = require('../lib/quote-followup.js');
  const sug = { clientId: 'CLI-sara', madeClientId: 'CLI-m' };
  assert.equal(F.contactSuggestionPending({ clientId: 'CLI-m', contactSuggestion: sug }), true);
  assert.equal(F.contactSuggestionPending({ clientId: 'CLI-m', contactSuggestion: sug }, [SARA]), true);
  assert.equal(F.contactSuggestionPending({ clientId: 'CLI-m', contactSuggestion: sug }, []), false, 'its customer deleted: nobody to ask about');
  assert.equal(F.contactSuggestionPending({ clientId: 'CLI-sara', contactSuggestion: sug }), false, 'linked');
  assert.equal(F.contactSuggestionPending({ clientId: 'CLI-m' }), false);
  const now = Date.parse('2026-12-03T12:00:00Z');
  const quote = { id: 'Q', status: 'quote', clientId: 'CLI-m', quoteSentAt: '2026-11-30T12:00:00Z', quoteExpiresAt: '2026-12-05' };
  const settings = { quoteFollowUp: { enabled: true } };
  assert.equal(F.selectQuotesDueForFollowUp([quote], settings, now).length, 1, 'due without a suggestion');
  assert.equal(F.selectQuotesDueForFollowUp([{ ...quote, contactSuggestion: sug }], settings, now, [SARA]).length, 0);
  assert.equal(F.selectQuotesDueForFollowUp([{ ...quote, contactSuggestion: sug }], settings, now).length, 0, 'the Mac\'s three-argument call skips it too');
});

test('madeForPending (shared): exact email or country-kept phone, only while the first is unanswered', () => {
  const made = { id: 'CLI-m', ...MADE_AS, phone: '0501234567' };
  const job = { id: 'Q1', clientId: 'CLI-m', contactSuggestion: { clientId: 'CLI-sara', madeClientId: 'CLI-m', madeAs: { ...MADE_AS, phone: '0501234567' } } };
  const store = { clients: [{ ...SARA }, made], printLog: [job] };
  assert.deepEqual(W.madeForPending(qf({ email: 'SARA@example.com' }), store), { clientId: 'CLI-m', madeAs: { ...MADE_AS, phone: '0501234567' } });
  assert.equal(W.madeForPending(qf({ email: 'sara@example.com', phone: '+966 50 123 4567' }), store).clientId, 'CLI-m', 'the phone with the country kept');
  assert.equal(W.madeForPending(qf({ phone: '+966 50 123 4567' }), store), null, 'a phone alone, and the made customer has an email: not the same requester');
  assert.equal(W.madeForPending(qf({ email: 'sara@example.com', phone: '+971 50 123 4567' }), store), null, 'another country');
  assert.equal(W.madeForPending(qf({ name: 'A stranger' }), store), null, 'a name alone');
  assert.equal(W.madeForPending(qf({ email: 'sara@example.com' }), { ...store, printLog: [{ ...job, clientId: 'CLI-sara' }] }), null, 'linked: not pending');
  assert.equal(W.madeForPending(qf({ email: 'sara@example.com' }), { ...store, printLog: [{ ...job, contactSuggestion: undefined }] }), null, 'answered');
  assert.equal(W.madeForPending(qf({ email: 'sara@example.com' }), { clients: [made], printLog: [job] }), null, 'the customer it looked like is gone');
  assert.equal(W.madeForPending(qf({ email: 'sara@example.com' }), {}), null);
});

test('madeForPending: Bader on Ali\'s family phone with his own email is NOT Ali\'s made customer', () => {
  const ALI = { id: 'CLI-ali', nameEn: 'Ali', nameAr: '', email: 'ali@x.com', phone: '0501234567', source: 'online' };
  const job = { id: 'QA', clientId: 'CLI-ali', contactSuggestion: { clientId: 'CLI-dad', madeClientId: 'CLI-ali', madeAs: { ...ALI, id: undefined } } };
  const DAD = { id: 'CLI-dad', nameEn: 'Fahad', phone: '0501234567' };
  const store = { clients: [DAD, ALI], printLog: [job] };
  assert.equal(W.madeForPending(qf({ email: 'bader@x.com', phone: '0501234567' }), store), null, 'the emails differ: never');
  assert.equal(W.madeForPending(qf({ phone: '+966501234567' }), store), null, 'a phone alone, and the made customer has an email: never');
  assert.equal(W.madeForPending(qf({ email: 'ali@x.com', phone: '0559990000' }), store), null, 'every contact given must match: the phone does not');
  assert.equal(W.madeForPending(qf({ email: 'ALI@x.com', phone: '+966 50 123 4567' }), store).clientId, 'CLI-ali', 'Ali again, both matching');
  assert.equal(W.madeForPending(qf({ email: 'ali@x.com' }), store).clientId, 'CLI-ali', 'Ali by his email alone');
  const phoneOnly = { ...ALI, email: '' };
  const s2 = { clients: [DAD, phoneOnly], printLog: [{ ...job, contactSuggestion: { ...job.contactSuggestion, madeAs: { ...phoneOnly } } }] };
  assert.equal(W.madeForPending(qf({ phone: '0501234567' }), s2).clientId, 'CLI-ali', 'a phone alone, when neither side has an email');
  assert.equal(W.madeForPending(qf({ email: 'bader@x.com', phone: '0501234567' }), s2), null, 'a new email the made customer never had: not the same requester');
});

test('Import: Bader on the family phone gets a customer of his own, not Ali\'s', async () => {
  const DAD = { id: 'CLI-dad', nameEn: 'Fahad', email: '', phone: '0501234567' };
  stubApp([DAD]);
  let n = 0; global.uid = (p) => `${p}-${++n}`;
  let q = 0; global.nextQuoteSeq = () => String(++q).padStart(4, '0');
  const I = require('../renderer/integrations.js');
  await I.takeIntakeAsQuote(req('INA', 'ali@x.com', { phone: '0501234567', name: 'Ali' }), CLOUD, true);
  await I.takeIntakeAsQuote(req('INB', 'bader@x.com', { phone: '0501234567', name: 'Bader' }), CLOUD, true);
  const ali = global.printLog.find((o) => o.intakeId === 'INA'), bader = global.printLog.find((o) => o.intakeId === 'INB');
  assert.notEqual(bader.clientId, ali.clientId);
  assert.equal(global.clients.find((c) => c.id === bader.clientId).email, 'bader@x.com');
});

test('erasing a customer takes off every open suggestion that names it, and its madeAs (lib/privacy.js)', () => {
  const P = require('../lib/privacy.js');
  const book = {
    clients: [{ ...SARA }, { id: 'CLI-m', ...MADE_AS }],
    printLog: [
      { id: 'Q1', clientId: 'CLI-m', contactSuggestion: { clientId: 'CLI-sara', madeClientId: 'CLI-m', madeAs: MADE_AS } },
      { id: 'Q2', clientId: 'CLI-x', contactSuggestion: { clientId: 'CLI-sara', madeClientId: 'CLI-x' } },
      { id: 'Q3', clientId: 'CLI-y', contactSuggestion: { clientId: 'CLI-z', madeClientId: 'CLI-y' } },
    ],
  };
  for (const mode of ['full', 'unlink']) {
    assert.deepEqual(P.planClientErasure('CLI-m', book, mode).clearSuggestionOrderIds, ['Q1'], `the made customer (${mode})`);
    assert.deepEqual(P.planClientErasure('CLI-sara', book, mode).clearSuggestionOrderIds, ['Q1', 'Q2'], `the one it looked like (${mode})`);
  }
  assert.deepEqual(P.planClientErasure('CLI-none', book, 'full').clearSuggestionOrderIds, []);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'clients.js'), 'utf8');
  const body = src.slice(src.indexOf('async function deleteClient('), src.indexOf('async function runPortalTakedowns('));
  assert.match(body, /plan\.clearSuggestionOrderIds/, 'deleteClient applies the plan');
  assert.match(body, /delete o\.contactSuggestion/, 'and takes the suggestion off');
  assert.match(body, /o\.contactSuggestion = sug/, 'and its undo puts it back');
});
