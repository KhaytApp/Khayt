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
function win(printLog, { fail = false, mine = printLog.map((o) => o.trackingToken), name = 'Najd Prints' } = {}) {
  const sent = [], src = read('renderer/integrations.js');
  const ctx = {
    console: { error() {} }, sent, printLog, settings: V.ctx.settings, clients: [], KhaytPortalRefresh: R, Date,
    localDateStr: () => '2026-12-24', shopField: (f) => (f === 'biz' ? name : ''), store: { 'khayt.portalPages.v1': JSON.stringify(mine) }, t: () => '', saved: 0, saveAll() { ctx.saved++; },
    window: { hubAPI: { cloudPublish: async (r) => { sent.push(clone(r)); return fail ? { ok: false, status: 503 } : { ok: true }; } } },
  };
  ctx.localStorage = { getItem: (k) => ctx.store[k] || null, setItem: (k, v) => { ctx.store[k] = v; } };
  vm.createContext(ctx);
  vm.runInContext(['function portalPageCtx() {', 'function publishedPages() {', 'async function republishMovedPages(before) {', 'function republishPortalIfPublished(orderId) {'].map((h) => fn(src, h)).join('\n')
    + '\n' + read('renderer/portal-watch.js'), ctx);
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
const MIN = 60000;
const T = Date.parse('2026-12-24T09:00:00Z');
test('two computers: the page\'s own computer sends it at once; the other waits, and never sends without a shop name', async () => {
  const book = () => [job('A', { portalRepublishOwed: true })];
  const own = win(book()), other = win(book(), { mine: [], name: 'Laptop' }), bare = win(book(), { mine: [], name: '' });
  for (const w of [own, other, bare]) await w.retryOwedRepublishes(T);
  assert.deepEqual([own, other, bare].map((w) => w.sent.length), [1, 0, 0]);
  assert.equal(own.sent[0].payload.shopName, 'Najd Prints');
  // The first one's copy arrives without the mark: nothing left for the other, however long it waits.
  other.printLog.splice(0, 1, clone(own.printLog[0]));
  await other.retryOwedRepublishes(T + 60 * MIN);
  assert.equal(other.sent.length, 0);
  // The first one is off: the other sends it after 15 minutes, the one without a name never.
  const alone = win(book(), { mine: [], name: 'Laptop' });
  await alone.retryOwedRepublishes(T); await alone.retryOwedRepublishes(T + 14 * MIN);
  assert.equal(alone.sent.length, 0);
  await alone.retryOwedRepublishes(T + 15 * MIN);
  assert.deepEqual([alone.sent.length, alone.portalPagesMine().length], [1, 1], 'and it is this computer\'s page now');
  await bare.retryOwedRepublishes(T + 600 * MIN);
  assert.equal(bare.sent.length, 0);
  assert.equal(bare.printLog[0].portalRepublishOwed, true, 'still owed, for the computer whose page it is');
});
test('sent here, then owed again: the wait of a page that isn\'t this computer\'s starts anew', async () => {
  const w = win([job('A', { portalRepublishOwed: true })], { mine: [] });
  await w.retryOwedRepublishes(T);
  delete w.printLog[0].portalRepublishOwed; await w.retryOwedRepublishes(T + 5 * MIN);
  w.printLog[0].portalRepublishOwed = true; await w.retryOwedRepublishes(T + 16 * MIN);
  assert.equal(w.sent.length, 0);
});
test('over Wi-Fi to a computer whose page it isn\'t: marked and saved for the one whose it is', async () => {
  const w = win([job('A', { storePaidUnknown: true })], { mine: [], name: '' });
  const before = w.publishedPages();
  P.storeNotPaid(w.printLog[0]);
  assert.deepEqual(clone(await w.republishMovedPages(before)), []);
  assert.deepEqual([w.sent.length, w.printLog[0].portalRepublishOwed, w.saved], [0, true, 1]);
});
test('its own computer is off: the other sends it after its wait and has the page from then on', async () => {
  const own = win([job('A')]), other = win([job('A', { portalRepublishOwed: true })], { mine: [], name: 'Laptop' });
  await other.retryOwedRepublishes(T); await other.retryOwedRepublishes(T + 15 * MIN);
  assert.equal(other.sent.length, 1);
  // The first one comes back and takes the other's copy: the page is no longer its own.
  own.printLog.splice(0, 1, clone(other.printLog[0]));
  own.notePortalMerge(own.printLog);
  assert.deepEqual([clone(own.portalPagesMine()), clone(other.portalPagesMine())], [[], ['tok-A']]);
  for (const w of [own, other]) { w.printLog[0].portalRepublishOwed = true; await w.retryOwedRepublishes(T + 60 * MIN); }
  assert.deepEqual([own.sent.length, other.sent.length], [0, 2]);
});
test('whose page it is follows the last one to publish', async () => {
  const w = win([job('A'), job('B'), job('C'), job('D')], { mine: ['tok-A', 'tok-B', 'tok-C'] });
  // A came back changed by another computer, B only marked by a phone, C failed to send on another computer.
  w.notePortalMerge([job('A', { status: 'printing' }), job('B', { portalRepublishOwed: true }), job('C', { portalRepublishOwed: true, portalRepublishTries: 1 })]);
  assert.deepEqual(clone(w.portalPagesMine()), ['tok-B']);
  await w.republishPortalIfPublished('D');
  assert.deepEqual(clone(w.portalPagesMine()), ['tok-B', 'tok-D']);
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
