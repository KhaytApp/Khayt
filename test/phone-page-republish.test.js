'use strict';
// A phone's change publishes nothing by itself: the computer that takes it publishes the customer's page
// again (Dev Hub, Dec 24: "It wasn't paid" and "Record payment" from the phone). Over Wi-Fi the page is
// compared before and after; through Khayt Cloud the phone marks the job and the merge sends it at once.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'part-from-print-file', 'cloud-plans', 'portal-trial', 'payment-terms', 'invoice-document']) require(`../lib/${f}.js`);
const R = require('../lib/portal-refresh.js');
const P = require('../lib/order-payment.js');
const V = require('./fixtures/portal-page-moved-vectors.json');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const clone = (x) => JSON.parse(JSON.stringify(x));
function fn(src, header) {
  const i = src.indexOf(header); assert.ok(i >= 0, header);
  let depth = 0;
  for (let k = src.indexOf('{', i + header.length - 1); k < src.length; k++) {
    if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error('unbalanced');
}

for (const v of V.vectors) test('page: ' + v.why, () => {
  const after = R.pageOf(v.after, V.ctx);
  assert.equal(!!after && after !== R.pageOf(v.before, V.ctx), v.want.moved);
});
test('page, by hand: what the page says after each', () => {
  const by = Object.fromEntries(V.vectors.map((v) => [v.why, v.want]));
  assert.deepEqual(by['it wasn\'t paid at the store: the page asks for the balance'], { moved: true, page: { status: 'pending', paid: false, balanceDue: '100.00', due: 10000 } });
  assert.deepEqual(by['the payment is recorded'], { moved: true, page: { status: 'pending', paid: true, balanceDue: null, due: null } });
  assert.equal(by['a note for the shop alone: the page is the same'].moved, false);
  assert.equal(by['not published'].moved, false);
});

/** The window's real functions over a book, the cloud a recorder. */
function win(printLog, { fail = false } = {}) {
  const sent = [], src = read('renderer/integrations.js');
  const ctx = {
    console: { error() {} }, sent, printLog, settings: V.ctx.settings, clients: [], KhaytPortalRefresh: R, Date,
    localDateStr: () => '2026-12-24', shopField: () => '', t: () => '', saved: 0, saveAll() { ctx.saved++; },
    window: { hubAPI: { cloudPublish: async (r) => { sent.push(clone(r)); return fail ? { ok: false, status: 503 } : { ok: true }; } } },
  };
  vm.createContext(ctx);
  vm.runInContext(['function portalPageCtx() {', 'function publishedPages() {', 'async function republishMovedPages(before) {', 'function republishPortalIfPublished(orderId) {'].map((h) => fn(src, h)).join('\n')
    + '\n' + fn(read('renderer/portal-watch.js'), 'async function retryOwedRepublishes(now) {'), ctx);
  return ctx;
}
const job = (id, x) => ({ ...clone(V.vectors[0].after), id, trackingToken: 'tok-' + id, ...x });

test('over Wi-Fi: "it wasn\'t paid" and a payment send their pages, a page that didn\'t move is left alone', async () => {
  const w = win([job('A', { storePaidUnknown: true }), job('B'), job('C'), job('D', { cloudPublished: false })]);
  const before = w.publishedPages();
  assert.deepEqual([...before.keys()], ['A', 'B', 'C']);
  P.storeNotPaid(w.printLog[0]);
  P.recordPayment(w.printLog[1], { amount: 100, method: 'cash', paidAt: '2026-12-24' }, { settings: w.settings, clients: [], orders: w.printLog, today: '2026-12-24' });
  w.printLog[2].notes = 'call first';
  P.storeNotPaid(w.printLog[3]);
  assert.deepEqual(clone(await w.republishMovedPages(before)), ['A', 'B']);
  assert.deepEqual(w.sent.map((r) => [r.pubToken, r.payload.paid, r.payload.balanceDue || null]), [['tok-A', false, '100.00'], ['tok-B', true, null]]);
});
test('over Wi-Fi: the cloud doesn\'t answer, so the page is owed and tried again', async () => {
  const w = win([job('A', { storePaidUnknown: true })], { fail: true });
  const before = w.publishedPages();
  P.storeNotPaid(w.printLog[0]);
  await w.republishMovedPages(before);
  assert.equal(w.printLog[0].portalRepublishOwed, true);
});
test('through Khayt Cloud: the job the phone marked is sent and the mark goes', async () => {
  const w = win([job('A', { portalRepublishOwed: true }), job('B')]);
  assert.equal(await w.retryOwedRepublishes(Date.now()), 1);
  assert.deepEqual(w.sent.map((r) => r.pubToken), ['tok-A']);
  assert.equal('portalRepublishOwed' in w.printLog[0], false);
  assert.ok(w.saved > 0, 'saved, so the phone reads the mark gone');
});
test('a phone may write the mark, and the Wi-Fi door keeps it', () => {
  require('../lib/sync.js'); require('../lib/order-new.js');
  const L = require('../lib/lan-store-deltas.js');
  const held = { ...job('A', { storePaidUnknown: true }), rev: 3, updatedAt: '2026-12-24T08:00:00.000Z' };
  const mine = { ...held, rev: 4, updatedAt: '2026-12-24T09:00:00.000Z', portalRepublishOwed: true };
  delete mine.storePaidUnknown;
  const book = { settings: V.ctx.settings, printLog: [held], tombstones: [] };
  L.fold(book, { deltas: [{ collection: 'printLog', record: mine, baseRev: 3 }], tombstones: [] }, { now: Date.parse('2026-12-24T09:00:01Z'), uid: () => 'u1' });
  assert.equal(book.printLog[0].portalRepublishOwed, true);
  assert.equal('storePaidUnknown' in book.printLog[0], false);
});
test('wired: the pages are read before the book is, and a merge sends the marked ones at once', () => {
  const boot = fn(read('renderer/app-boot.js'), 'window.hubAPI?.onLanBookUpdated?.(async (payload) => {');
  assert.ok(boot.indexOf('publishedPages()') < boot.indexOf('mergeCollectionsFromDisk(names)') && boot.indexOf('mergeCollectionsFromDisk(names)') < boot.indexOf('republishMovedPages(pages)'));
  assert.match(fn(read('renderer/settings.js'), 'afterMerge: (merged) => {'), /portalRepublishOwed === true && ids\.has\(String\(o\.id\)\)[\s\S]*retryOwedRepublishes\(\)/);
});

test('"It wasn\'t paid" asks once; Cancel, or a job another device answered meanwhile, writes nothing', async () => {
  const src = fn(read('renderer/job-page.js'), 'async function answerStorePaid(id, wasPaid) {');
  const run = async (answer, meanwhile) => {
    const ctx = { P, book: [job('A', { storePaidUnknown: true })], asked: [], ran: 0, drawn: 0, t: (k) => k, mayEditInvoicing: () => true,
      byId: (id) => ctx.book.find((x) => x.id === id), render: () => { ctx.drawn++; },
      global: { KhaytOrderPayment: P, localDateStr: () => '2026-12-24', runPaymentEffects: async () => { ctx.ran++; },
        confirmModal: async (body, o) => { ctx.asked.push([o.title, body, o.okText]); if (meanwhile) meanwhile(ctx); return answer; } } };
    vm.createContext(ctx); vm.runInContext(src, ctx);
    await ctx.answerStorePaid('A', false);
    return ctx;
  };
  const yes = await run(true);
  assert.deepEqual(yes.asked, [['store.paid_not_q', 'store.paid_not_body', 'store.paid_not']]);
  assert.deepEqual([yes.ran, yes.drawn, 'storePaidUnknown' in yes.book[0]], [1, 1, false]);
  const no = await run(false);
  assert.deepEqual([no.ran, no.book[0].storePaidUnknown], [0, true]);
  const paidMeanwhile = await run(true, (c) => { c.book = [job('A', { paidAmount: 100, paymentStatus: 'paid' })]; });
  assert.deepEqual([paidMeanwhile.ran, paidMeanwhile.drawn, paidMeanwhile.book[0].paidAmount], [0, 1, 100]);
  // The merge put a new copy in the book, still waiting: the answer goes on that one.
  const replaced = await run(true, (c) => { c.old = c.book[0]; c.book = [job('A', { storePaidUnknown: true, rev: 9 })]; });
  assert.deepEqual([replaced.ran, 'storePaidUnknown' in replaced.book[0], replaced.old.storePaidUnknown], [1, false, true]);
});
