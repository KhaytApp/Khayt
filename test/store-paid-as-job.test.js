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
const { comes, files } = require('./fixtures/store-paid-job-vectors.json');
const { products } = require('./fixtures/store-payment-vectors.json');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

for (const c of comes) test(`comes in as a job? ${c.why}`, () => assert.equal(W.comesInAsJob(c.payload, null, { settings: c.settings, clients: [] }), c.want));
for (const c of files) test(`filed as a job? ${c.why}`, () => {
  const o = JSON.parse(JSON.stringify(c.order));
  assert.equal(J.fileAsJob(o, c.at, c.today), c.want.filed);
  assert.deepEqual(o, c.want.order);
  if (c.want.filed) assert.equal(N.invoiceNumberOwed(o, { currency: 'SAR' }), c.want.owed);
});

function shop(settings, ran, said) {
  global.window = { hubAPI: { cloudIntakeDelete: async () => ({ ok: true }) } };
  Object.assign(global, { printLog: [], clients: [], products, inventory: [], consumables: [], settings: { currency: 'SAR', ...settings },
    saveAll() {}, toast: (m) => said.push(m), switchTab() {}, flushSave: async () => true, uid: (p) => `${p}-1`, localDateStr: () => '2026-12-24',
    nextQuoteSeq: () => '0001', t: (k) => k,
    ensureNumberOnDisk: async (id) => { const o = global.printLog.find((x) => x.id === id); o.invoiceNumber = 'INV-2026-0001'; ran.push('number'); },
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

test('the button on a request says which it will be', () => {
  const ran = [], said = [];
  shop({}, ran, said);
  const s = src('renderer/integrations.js');
  assert.match(s, /intakeMakesJob\(p\) \? 'intake\.import_job' : 'intake\.import'/);
});

// ── the accounts ──────────────────────────────────────────────────────────
const body = src('renderer/expenses.js').match(/function maybePushAccounting\([\s\S]*?\n}\n/)[0];
function accounts(gives) {
  const sent = [];
  const ctx = vm.createContext({ console, KhaytAccountingPush: { ...global.KhaytAccountingPush, payloadFor: (r) => r }, KhaytAccountingExport: {}, KhaytOrderNew: N,
    settings: { accountingSync: { enabled: true, webhookUrl: 'https://books.test/x' } }, toast() {}, t: (k) => k, saveAll() {},
    hasMainNumbers: () => true, orderToInvoiceRow: (o) => ({ id: o.invoiceNumber || o.id }),
    window: { hubAPI: { accountingPush: async (r) => { sent.push(r.payload.id); return { ok: true }; } } } });
  ctx.ensureNumberOnDisk = async () => { if (gives) ctx.order.invoiceNumber = 'INV-2026-0001'; };
  vm.runInContext(`${body}; this.push = maybePushAccounting;`, ctx);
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

test('accounts: no number, nothing sent, and the next launch tries again', async () => {
  const { ctx, sent } = accounts(false);
  ctx.order = paid();
  await ctx.push(ctx.order);
  assert.deepEqual(sent, []);
  assert.equal(global.KhaytAccountingPush.retryable([ctx.order], ctx.settings).length, 1);
});

test('accounts: a numbered job goes at once', async () => {
  const { ctx, sent } = accounts(false);
  ctx.order = paid({ invoiceNumber: 'INV-2026-0009' });
  await ctx.push(ctx.order);
  assert.deepEqual(sent, ['INV-2026-0009']);
});

test('the job page files it before the accounts are told', () => {
  const f = src('renderer/job-page.js').match(/async function answerStorePaid[\s\S]*?\n  }\n/)[0];
  assert.ok(f.indexOf('fileAsJob') > f.indexOf('recordPayment') && f.indexOf('ensureNumberOnDisk') < f.indexOf('runPaymentEffects'));
});
