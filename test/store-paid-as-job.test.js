'use strict';
/** A paid store order is a job with an invoice number, and the accounts get that number (Dev Hub, Dec 24). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'order-new', 'part-from-print-file', 'quote-form-intake', 'shelf-sale', 'accounting-push']) require(`../lib/${f}.js`);
const W = require('../lib/webstore-order.js');
const J = require('../lib/store-order-job.js');
const N = require('../lib/order-new.js');
const P = require('../lib/order-payment.js');
const A = require('../lib/accounting-push.js');
const Lan = require('../lib/lan-rest.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');
const { comes, files, days, button, pays, asks, claims, elsewhere, stuck, meets, holds } = require('./fixtures/store-paid-job-vectors.json');
const { products } = require('./fixtures/store-payment-vectors.json');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

for (const c of comes) test(`comes in as a job? ${c.why}`, () => assert.equal(W.comesInAsJob(c.payload, null, { settings: c.settings, clients: [] }), c.want));
for (const c of files) test(`filed as a job? ${c.why}`, () => {
  const o = JSON.parse(JSON.stringify(c.order));
  assert.equal(J.fileAsJob(o, c.at, c.today, c.computer), c.want.filed);
  assert.deepEqual(o, c.want.order);
  if (c.want.filed) assert.equal(N.invoiceNumberOwed(o, { currency: 'SAR' }), c.want.owed);
});

const clone = (o) => JSON.parse(JSON.stringify(o));
for (const c of days) test(`paid on: ${c.why}`, () => assert.equal(W.dayPaid(c.paidAt, c.filedAt, c), c.want));
for (const c of button) test(`the button's day: ${c.why}`, () => assert.equal(P.storePaidDay(clone(c.order), c), c.want));
for (const c of pays) test(`a payment recorded: ${c.why}`, () => {
  const o = clone(c.order);
  const r = P.recordPayment(o, { amount: c.amount, method: 'other', paidAt: c.today }, { ...c, clients: [], orders: [] });
  assert.equal(!!r.filed, c.want.filed);
  assert.equal(o.status, c.want.status);
  const types = r.effects.map((e) => e.type), n = types.indexOf('number');
  assert.equal(n >= 0, c.want.filed);
  if (c.want.filed) for (const e of c.want.numberBefore) assert.ok(!types.includes(e) || types.indexOf(e) > n, e);
  assert.equal(o.pendingNumber, c.want.filed && !o.invoiceNumber ? true : undefined);
  const mark = {}; for (const k of Object.keys(o)) if (k.startsWith('pendingNumber')) mark[k] = o[k];
  assert.deepEqual(mark, c.want.mark || {});
});
for (const c of asks) test(`whose turn to ask for the number: ${c.why}`, () => assert.equal(N.numberTurn(clone(c.order), c.computer, c.now, c.sync), c.want));
for (const c of claims) test(`a claim on the number: ${c.why}`, () => { const o = clone(c.order); N.claimNumber(o, c.computer, c.at, c.syncedAt);
  const want = clone({ ...c.order, ...c.want }); if (want.pendingNumberSeen === null) delete want.pendingNumberSeen; assert.deepEqual(o, want); });
for (const c of elsewhere) test(`another computer gives the number: ${c.why}`, () => assert.equal(N.numberHeldElsewhere(clone(c.order), c.computer, c.now), c.want));
for (const c of stuck) test(`a number waits on syncing: ${c.why}`, () => assert.equal(N.numbersStuck([clone(c.order)], c.settings, c.now, c.sync).length === 1, c.want));
for (const c of meets) test(`two copies of a waiting job: ${c.why}`, () => {
  const log = [clone(c.merged)], got = N.keepWaits(log, [clone(c.ours)], [clone(c.theirs)]);
  assert.deepEqual(log[0], clone(c.want));
  assert.equal(got.marks.length + got.numbered.length, require('node:util').isDeepStrictEqual(clone(c.merged), clone(c.want)) ? 0 : 1);
});
for (const c of holds) test(`the accounts: ${c.why}`, () => {
  const o = clone(c.order);
  assert.equal(A.waitsForNumber(o, c.settings), c.want.waits);
  assert.deepEqual(A.hold(o, c.at), c.want.mark);
  assert.equal(A.released([o], c.settings).length === 1, c.want.released);
});

test('main numbers a filed job once, and the mark goes with it', () => {
  const job = clone(files[0].want.order), at0 = files[0].at;
  const r = numbersOp({ settings: { currency: 'SAR' }, printLog: [job], clients: [] }, { op: 'ensure', orderId: job.id }, new Date(at0), { computer: 'PC-1' });
  const o = r.book.printLog[0];
  assert.ok(o.invoiceNumber);
  assert.deepEqual([o.pendingNumber, o.pendingNumberAt, o.pendingNumberBy], [undefined, undefined, undefined]);
  assert.equal(numbersOp(r.book, { op: 'ensure', orderId: job.id }).result.number, o.invoiceNumber);
});

test('a phone\'s payment over the shop\'s network: filed and numbered in the one write', () => {
  const order = clone(pays[0].order);
  const cur = { settings: { currency: 'SAR' }, clients: [], printLog: [order] };
  const r = Lan.orderPayment(cur, order.id, { amount: 100, method: 'cash' }, { today: '2026-12-24', nowMs: pays[0].now, actor: { device: 'd', role: 'owner' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const o = r.store.printLog[0];
  assert.equal(o.status, 'pending');
  assert.match(o.invoiceNumber, /2026/);
  assert.equal(o.pendingNumber, undefined);
  assert.equal(r.body.order.invoiceNumber, o.invoiceNumber);
  assert.ok(r.emit.payload.removed.includes('storePaidUnknown'));
  assert.ok(Object.keys(r.emit.payload.settingsChanged).length, 'the window\'s counter moves with it');
  assert.ok(!r.emit.payload.effects.some((e) => e.type === 'number'));
  assert.deepEqual(cur.printLog[0], order, 'the book it was given is not touched');
  assert.equal(o.paidAt, dayHere(order.intakeAt), 'the day the order came in, as the button records it');
});

test('a phone\'s payment that settles nothing at the store is today\'s', () => {
  const day = (over, amount) => { const order = { ...clone(pays[0].order), ...over };
    return Lan.orderPayment({ settings: { currency: 'SAR' }, clients: [], printLog: [order] }, order.id, { amount, method: 'cash' }, { today: '2026-12-24', nowMs: pays[0].now, actor: { device: 'd', role: 'owner' } }).store.printLog[0].paidAt; };
  assert.equal(day({}, 40), '2026-12-24');
  assert.equal(day({ storePaidReserved: true }, 100), '2026-12-24');
  assert.equal(day({ storePaidUnknown: undefined }, 100), '2026-12-24');
});

/** The day it is on this computer at that moment. */
function dayHere(at) { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function shop(settings, ran, said) {
  global.window = { hubAPI: { cloudIntakeDelete: async () => ({ ok: true }) } };
  Object.assign(global, { printLog: [], clients: [], products, inventory: [], consumables: [], settings: { currency: 'SAR', ...settings },
    saveAll() {}, toast: (m) => said.push(m), switchTab() {}, flushSave: async () => true, uid: (p) => `${p}-1`, localDateStr: () => '2026-12-24',
    nextQuoteSeq: () => '0001', t: (k) => k,
    ensureNumberOnDisk: async (id) => { const o = global.printLog.find((x) => x.id === id); o.invoiceNumber = 'INV-2026-0001'; ran.push('number'); },
    sweepUnnumbered: async () => { for (const o of global.printLog) if (N.numberTurn(o, 'PC-1', Date.now(), { on: false }) === 'ask') await global.ensureNumberOnDisk(o.id); },
    runPaymentEffects: (o, e) => ran.push(...e.map((x) => x.type)) });
  require('../renderer/currency.js');
  return require('../renderer/integrations.js').importIntakeAsQuote;
}
const CLOUD = { url: 'http://x', shopId: 'S', token: 't' };
const item = (storePayment) => ({ id: 'IN1', createdAt: '2026-12-24T08:00:00Z', payload: { source: 'shopify', ref: '1', title: 'Web order', name: 'Sara', contact: 'sara@example.com', lines: [{ name: 'Something', qty: 1, unitPrice: 100 }], storePayment } });

test('import: paid is a job, numbered before the accounts are told', async () => {
  const ran = [], said = [];
  await shop({}, ran, said)(item({ state: 'paid', received: 100, currency: 'SAR' }), CLOUD);
  const o = global.printLog[0];
  assert.deepEqual([o.status, o.invoiceNumber, o.paymentStatus, o.quoteAcceptedAt], ['pending', 'INV-2026-0001', 'paid', '2026-12-24']);
  assert.equal(ran[0], 'number');
  assert.ok(ran.includes('accounting'));
  assert.ok(said.includes('intake.imported_job'));
});

test('import: an amount nobody knows, or a refund, stays a quote with no number', async () => {
  for (const pay of [{ state: 'paid', received: 100, currency: 'USD' }, { state: 'refunded', received: 0, currency: 'SAR' }, { state: 'authorized', received: 100, currency: 'SAR' }]) {
    const ran = [], said = [];
    await shop({}, ran, said)(item(pay), CLOUD);
    assert.equal(global.printLog[0].status, 'quote', pay.state);
    assert.equal(global.printLog[0].invoiceNumber, undefined);
    assert.ok(!ran.includes('number') && !ran.includes('accounting'));
    assert.ok(said.includes('intake.imported'));
  }
});

test('import: the payment carries the day the store took it, the job its own', async () => {
  await shop({}, [], [])(item({ state: 'paid', received: 100, currency: 'SAR', paidAt: '2026-12-20T10:00:00Z' }), CLOUD);
  const o = global.printLog[0];
  assert.deepEqual([o.paidAt, o.date, o.quoteAcceptedAt], [dayHere('2026-12-20T10:00:00Z'), '2026-12-24', '2026-12-24']);
});

test('import: a save that fails, or a quit, never loses the number', async () => {
  const ran = [];
  const take = shop({}, ran, []);
  global.flushSave = async () => false;
  const it = item({ state: 'paid', received: 100, currency: 'SAR' });
  await take(it, CLOUD);
  const o = global.printLog[0];
  assert.deepEqual([o.status, o.pendingNumber, o.invoiceNumber], ['pending', true, undefined]);   // the launch sweep takes it from here
  global.flushSave = async () => true;
  await take(it, CLOUD);
  assert.equal(global.printLog.length, 1);
  assert.equal(o.invoiceNumber, 'INV-2026-0001');
});

test('the button on a request says which it will be', () => {
  const ran = [], said = [];
  shop({}, ran, said);
  const s = src('renderer/integrations.js');
  assert.match(s, /intakeMakesJob\(p\) \? 'intake\.import_job' : 'intake\.import'/);
});

// ── the accounts ──────────────────────────────────────────────────────────
const exp = src('renderer/expenses.js');
const grab = (n) => exp.match(new RegExp(`function ${n}\\([\\s\\S]*?\\n}\\n`))[0];
const body = ['maybePushAccounting', 'holdAccounting', 'pushReleased', 'pushReleasedAccounting'].map(grab).join('\n') + '\nconst _accountsSending = new Map(); let _releasedSeen = new Set();';
function accounts(gives) {
  const sent = [];
  const ctx = vm.createContext({ console, KhaytAccountingPush: { ...global.KhaytAccountingPush, payloadFor: (r) => r }, said: [], KhaytAccountingExport: {}, KhaytOrderNew: N,
    settings: { accountingSync: { enabled: true, webhookUrl: 'https://books.test/x' } }, toast(m) { ctx.said.push(m); }, t: (k) => k, saveAll() { ctx.saves++; }, saves: 0,
    hasMainNumbers: () => true, orderToInvoiceRow: (o) => ({ id: o.invoiceNumber || o.id }),
    window: { hubAPI: { accountingPush: async (r) => { sent.push(r.payload.id); return { ok: true }; } } } });
  ctx.ensureNumberOnDisk = async () => { if (gives) ctx.order.invoiceNumber = 'INV-2026-0001'; };
  vm.runInContext(`${body}; this.push = maybePushAccounting; this.look = pushReleasedAccounting;`, ctx);
  return { ctx, sent };
}
const paid = (over) => ({ id: 'QUO-2026-0001', status: 'pending', price: 100, paidAmount: 100, paymentStatus: 'paid', quoteAcceptedAt: '2026-12-24', ...over });

test('accounts: a job owed its number gets it first', async () => {
  const { ctx, sent } = accounts(true);
  ctx.order = paid();
  await ctx.push(ctx.order);
  assert.deepEqual(sent, ['INV-2026-0001']);
  assert.ok(ctx.order.accountingPushedAt);
});

test('accounts: no number, nothing sent; the shop hears once, and the job is marked once', async () => {
  const { ctx, sent } = accounts(false);
  ctx.order = paid();
  await ctx.push(ctx.order);
  const at = ctx.order.accountingPushFailedAt;
  assert.ok(at);
  await ctx.push(ctx.order, 'again');
  await ctx.push(ctx.order, 'again');
  assert.deepEqual([sent, ctx.said, ctx.saves, ctx.order.accountingPushFailedAt], [[], ['acct.waits_number'], 1, at]);
});

test('accounts: paid but not accepted waits; accepted and numbered elsewhere, it goes on the second look, once', async () => {
  const { ctx, sent } = accounts(true);
  ctx.order = paid({ status: 'quote', quoteAcceptedAt: undefined });
  ctx.printLog = [ctx.order];
  await ctx.push(ctx.order);
  assert.deepEqual([sent, ctx.said], [[], ['acct.waits_quote']]);
  assert.equal(ctx.order.invoiceNumber, undefined, 'no number is spent on a quote');
  ctx.look(); ctx.look();
  Object.assign(ctx.order, { status: 'pending', quoteAcceptedAt: '2026-12-24', invoiceNumber: 'INV-2026-0002' });
  ctx.look();
  assert.deepEqual(sent, []);
  ctx.look(); ctx.look();
  await new Promise((r) => setTimeout(r, 5));
  ctx.look(); ctx.look();
  assert.deepEqual(sent, ['INV-2026-0002']);
  assert.equal(ctx.order.accountingPushError, undefined);
});

test('accounts: a numbered job goes at once', async () => {
  const { ctx, sent } = accounts(false);
  ctx.order = paid({ invoiceNumber: 'INV-2026-0009' });
  await ctx.push(ctx.order);
  assert.deepEqual(sent, ['INV-2026-0009']);
});

test('the window: what is saved first, then the number, then what goes out', async () => {
  const ran = [];
  const run = src('renderer/order-flows.js').match(/function runPaymentEffects\([\s\S]*?\n}\n/)[0];
  const ctx = vm.createContext({ console, saveAll: () => ran.push('save'), renderLogs() {}, renderKanban() {}, renderAnalytics() {}, toast() {}, t: (k) => k,
    holdAccounting: () => ran.push('hold'), knownComputer: () => 'PC-1', ensureNumberOnDisk: async () => { ran.push('number'); }, maybePushAccounting: () => ran.push('accounting'),
    fireStatusWebhook: () => ran.push('webhook'), fireOrderWebhook: () => ran.push('webhook'), autoSendEmailNotification: () => ran.push('email'), republishPortalIfPublished: () => ran.push('portal') });
  vm.runInContext(run + '; this.run = runPaymentEffects;', ctx);
  const o = clone(pays[0].order);
  await ctx.run(o, P.recordPayment(o, { amount: 100, method: 'other', paidAt: '2026-12-24' }, { settings: { currency: 'SAR' }, clients: [], orders: [], today: '2026-12-24' }).effects);
  assert.deepEqual(ran.slice(0, 3), ['hold', 'save', 'number']);
  assert.equal(o.pendingNumberBy, 'PC-1');
  assert.ok(ran.includes('accounting'));
});

test('the numbers and held invoices are looked at again every five minutes', () => {
  assert.match(src('renderer/app-boot.js'), /setInterval\(\(\) => \{\s*if \(typeof sweepUnnumbered[\s\S]{0,200}pushReleasedAccounting\(\);\s*\}, 5 \* 60 \* 1000\);/);
  assert.match(src('renderer/invoicing.js'), /N\.numberTurn\(order, self, at\.getTime\(\), sync\)/);
});

test('a payment on what is still a quote says that it has to be approved', () => {
  const flows = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer/order-flows.js'), 'utf8');
  const at = flows.indexOf('function runPaymentEffects(');
  const code = flows.slice(at, flows.indexOf('\n}\n', at) + 2);
  const say = (order) => {
    const said = [];
    new Function('KhaytOrderNew', 'toast', 't', 'order', `${code}; runPaymentEffects(order, [{ type: 'toast_saved' }]);`)(require('../lib/order-new.js'), (m) => said.push(m), (k) => k, order);
    return said;
  };
  assert.deepEqual(say({ status: 'quote', paidAmount: 40 }), ['pay.saved_still_quote']);
  assert.deepEqual(say({ status: 'quote', paidAmount: 0 }), ['pay.saved']);
  assert.deepEqual(say({ status: 'pending', paidAmount: 40 }), ['pay.saved']);
});
