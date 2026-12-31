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

const A = 'pc-aaaaaaaaaaaaaaaa', B = 'pc-bbbbbbbbbbbbbbbb';
/** The window's real functions over a book, the cloud a recorder. */
function win(printLog, { fail = false, self = A, name = 'Najd Prints', store = {} } = {}) {
  const sent = [], src = read('renderer/integrations.js');
  const ctx = {
    console: { error() {} }, sent, printLog, settings: V.ctx.settings, clients: [], KhaytPortalRefresh: R, Date,
    localDateStr: () => '2026-12-24', shopField: (f) => (f === 'biz' ? name : ''), store, knownComputer: () => self, adoptSelf: async () => self, t: () => '', saved: 0, saveAll() { ctx.saved++; },
    window: { hubAPI: { cloudPublish: async (r) => { sent.push(clone(r)); return fail ? { ok: false, status: 503 } : { ok: true }; } } },
  };
  ctx.localStorage = { getItem: (k) => ctx.store[k] || null, setItem: (k, v) => { ctx.store[k] = v; } };
  vm.createContext(ctx);
  vm.runInContext(['function portalPageCtx() {', 'function publishedPages() {', 'async function republishMovedPages(before) {', 'function republishPortalIfPublished(orderId, { still = false } = {}) {'].map((h) => fn(src, h)).join('\n')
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
const by = (id, at = '2026-12-20T09:00:00.000Z', shop = V.ctx.settings) => ({ portalPageBy: { id, at, ...R.shopPrint(shop) } });
const owed = (x) => [job('A', { portalRepublishOwed: true, ...x })];

test('a shop with one computer never waits: after the update, after a failure, for an expired quote', async () => {
  for (const name of ['Najd Prints']) {
    const first = win(owed(), { name });                    // no field yet: every page before the update
    assert.equal(await first.retryOwedRepublishes(T), 1);
    assert.equal(first.sent[0].payload.shopName, name);
    assert.equal(first.printLog[0].portalPageBy.id, A);
    const failed = win(owed(), { name, fail: true });
    await failed.retryOwedRepublishes(T);
    assert.equal(failed.printLog[0].portalRepublishTries, 1);
    const again = win(clone(failed.printLog), { name });    // restarted, and the cloud answers
    assert.equal(await again.retryOwedRepublishes(Date.now() + 2 * MIN), 1);
    const quote = win([job('Q', { status: 'quote', quoteExpiresAt: '2026-12-01' })], { name });
    assert.equal(await quote.republishExpiredQuotes('2026-12-24'), 1);
    assert.equal(quote.printLog[0].portalExpiryPublished, '2026-12-01');
  }
});
test('nobody known, and no shop name here: the page is never sent, and the job says what is missing', async () => {
  for (const x of [{}, { portalRepublishTries: 1 }]) {
    const w = win(owed(x), { name: '' });
    assert.equal(w.portalPageLeft(w.printLog[0], T + 600 * MIN), false, 'not looked at yet');
    await w.retryOwedRepublishes(T); await w.retryOwedRepublishes(T + 600 * MIN);
    assert.equal(w.sent.length, 0);
    assert.equal(w.portalPageLeft(w.printLog[0], T + 600 * MIN), true);
    w.shopField = (f) => (f === 'biz' ? 'Najd Prints' : '');      // the name is entered: sent on the next look
    assert.equal(await w.retryOwedRepublishes(T + 601 * MIN), 1);
    assert.equal(w.printLog[0].portalPageBy.id, A);
  }
  const quote = win([job('Q', { status: 'quote', quoteExpiresAt: '2026-12-01' })], { name: '' });
  assert.equal(await quote.republishExpiredQuotes('2026-12-24'), 0);
  // Its own page, published here by hand: a failed try goes on as before.
  const own = win(owed(by(A)), { name: '' });
  assert.equal(await own.retryOwedRepublishes(T), 1);
  assert.match(read('renderer/job-page.js'), /pageBy\(o\) \|\| shopNamed\(\) \? 'jp\.portal_other_computer' : 'jp\.portal_no_name'/);
});
test('an English computer doesn\'t take over an Arabic page', async () => {
  const w = win(owed(by(A, undefined, { ...V.ctx.settings, lang: 'ar' })), { self: B, name: 'Laptop' });
  w.settings = { ...V.ctx.settings, lang: 'en' };
  await w.retryOwedRepublishes(T); await w.retryOwedRepublishes(T + 600 * MIN);
  assert.equal(w.sent.length, 0);
  assert.equal(w.portalPageLeft(w.printLog[0], T + 600 * MIN), true);
});
test('a phone\'s copy through Khayt Cloud, without the field, leaves the page with its computer', async () => {
  const S = require('../lib/sync.js');
  S.setScope('phone-page');
  const book = { printLog: [job('A', { rev: 3, ...by(A) })], tombstones: [] };
  S.seedIndex(book);
  S.applyDeltas(book, { deltas: [{ collection: 'printLog', record: job('A', { rev: 4, status: 'printing', portalRepublishOwed: true }) }], tombstones: [] }, {});
  const w = win(book.printLog);
  assert.equal(await w.retryOwedRepublishes(T), 1);
});
test('two computers: the page\'s own computer sends it at once; the other waits, and never sends without a shop name', async () => {
  const own = win(owed(by(A))), other = win(owed(by(A)), { self: B, name: 'Laptop' }), bare = win(owed(by(A)), { self: B, name: '' });
  for (const w of [own, other, bare]) await w.retryOwedRepublishes(T);
  assert.deepEqual([own, other, bare].map((w) => w.sent.length), [1, 0, 0]);
  // The first one's copy arrives without the mark: nothing left for the other, however long it waits.
  other.printLog.splice(0, 1, clone(own.printLog[0]));
  await other.retryOwedRepublishes(T + 60 * MIN);
  assert.equal(other.sent.length, 0);
  // The first one is off: the other sends a phone's change after 5 minutes and its own extra, the one without a name never.
  const alone = win(owed(by(A)), { self: B, name: 'Laptop' });
  await alone.retryOwedRepublishes(T); await alone.retryOwedRepublishes(T + 5 * MIN + R.phoneExtraOf(B) - 1);
  assert.equal(alone.sent.length, 0);
  await alone.retryOwedRepublishes(T + 5 * MIN + R.phoneExtraOf(B));
  assert.deepEqual([alone.sent.length, alone.printLog[0].portalPageBy.id], [1, B], 'and it is this computer\'s page now');
  assert.equal(bare.portalPageLeft(bare.printLog[0], T + 8 * MIN - 1), false, 'the others may still send it');
  assert.equal(bare.portalPageLeft(bare.printLog[0], T + 8 * MIN), true, 'a phone\'s change: said after 8 minutes');
  // Its own computer tried and failed: that is no phone's change, and it keeps its 15 minutes.
  const tried = win(owed({ ...by(A), portalRepublishTries: 1 }), { self: B, name: 'Laptop' });
  await tried.retryOwedRepublishes(T); await tried.retryOwedRepublishes(T + 14 * MIN);
  assert.equal(tried.sent.length, 0);
  await tried.retryOwedRepublishes(T + 15 * MIN);
  assert.equal(tried.sent.length, 1);
  await bare.retryOwedRepublishes(T + 600 * MIN);
  assert.equal(bare.sent.length, 0);
  assert.equal(bare.portalPageLeft(bare.printLog[0], T + 600 * MIN), true, 'the job page says so');
  assert.equal(own.portalPageLeft(own.printLog[0], T + 600 * MIN), false);
  assert.match(read('renderer/job-page.js'), /portalPageLeft\(o\) \? html`[^`]*jp\.portal_other_computer/);
  assert.equal(bare.printLog[0].portalRepublishOwed, true, 'still owed, for the computer whose page it is');
});
test('another computer whose shop details differ never takes the page, and the job page says so', async () => {
  const other = { ...V.ctx.settings, vat: '300000000000003' };
  const old = owed({ portalPageBy: { id: A, at: '2026-12-20T09:00:00.000Z' } });   // published by a version without fingerprints
  for (const [name, jobs] of [['another VAT number', owed(by(A, undefined, other))], ['an older version\'s page', old]]) {
    const w = win(jobs, { self: B, name: 'Laptop' });
    await w.retryOwedRepublishes(T); await w.retryOwedRepublishes(T + 600 * MIN);
    assert.equal(w.sent.length, 0, name);
    assert.equal(w.portalPageLeft(w.printLog[0], T + 600 * MIN), true, name);
    // Published here by its own computer, it carries the details from then on.
    const own = win(clone(jobs));
    assert.equal(await own.retryOwedRepublishes(T), 1);
    assert.equal(own.printLog[0].portalPageBy.shop, R.shopPrint(V.ctx.settings).shop);
  }
});
test('the wait survives a restart, and starts anew once the page was sent', async () => {
  const store = {};
  await win(owed(by(A)), { self: B, store }).retryOwedRepublishes(T);
  const later = win(owed(by(A)), { self: B, store });
  await later.retryOwedRepublishes(T + 15 * MIN);
  assert.equal(later.sent.length, 1);
  const w = win(owed(by(A)), { self: B });
  await w.retryOwedRepublishes(T);
  delete w.printLog[0].portalRepublishOwed; w.endPortalWaits();
  w.printLog[0].portalRepublishOwed = true; await w.retryOwedRepublishes(T + 16 * MIN);
  assert.equal(w.sent.length, 0);
  // A clock put back starts it again instead of never ending it.
  await w.retryOwedRepublishes(T); await w.retryOwedRepublishes(T + 15 * MIN);
  assert.equal(w.sent.length, 1);
});
test('an expired quote of another computer\'s page waits too, and is sent once', async () => {
  const store = {}, q = () => [job('Q', { status: 'quote', quoteExpiresAt: '2026-12-01', ...by(A) })];
  const w = win(q(), { self: B, store });
  assert.equal(await w.republishExpiredQuotes('2026-12-24'), 0);
  const key = Object.keys(JSON.parse(store['khayt.portalWait.v1']))[0];
  store['khayt.portalWait.v1'] = JSON.stringify({ [key]: Date.now() - 15 * MIN });
  const back = win(q(), { self: B, store });
  back.endPortalWaits();
  assert.equal(await back.republishExpiredQuotes('2026-12-24'), 1);
  assert.equal(await back.republishExpiredQuotes('2026-12-24'), 0);
});
test('over Wi-Fi to a computer whose page it isn\'t: marked and saved for the one whose it is', async () => {
  const w = win([job('A', { storePaidUnknown: true, ...by(A) })], { self: B, name: '' });
  const before = w.publishedPages();
  P.storeNotPaid(w.printLog[0]);
  assert.deepEqual(clone(await w.republishMovedPages(before)), []);
  assert.deepEqual([w.sent.length, w.printLog[0].portalRepublishOwed, w.saved], [0, true, 1]);
});
test('over Wi-Fi: the wait of another computer\'s page runs from the phone\'s write, and one look is set for its end', async () => {
  const w = win([job('A', { storePaidUnknown: true, ...by(A) }), job('B', { storePaidUnknown: true, ...by(A) })], { self: B });
  const looks = [];
  w.setTimeout = (go, ms) => { looks.push([go, ms]); return looks.length; };
  const before = w.publishedPages();
  for (const o of w.printLog) P.storeNotPaid(o);
  await w.republishMovedPages(before);
  assert.equal(looks.length, 1);
  const want = 5 * MIN + R.phoneExtraOf(B) + 2000;
  assert.ok(looks[0][1] <= want && looks[0][1] > want - 5000, String(looks[0][1]));
  assert.deepEqual(Object.keys(JSON.parse(w.store['khayt.portalWait.v1'])), ['owed:A', 'owed:B']);
});
test('before it takes a page over it pulls once, and a page the others sent meanwhile is left alone', async () => {
  const at = T + 5 * MIN + R.phoneExtraOf(B);
  for (const [name, pull, sent] of [
    ['sent elsewhere', (w) => { const o = clone(w.printLog[0]); delete o.portalRepublishOwed; w.printLog.splice(0, 1, o); return { ok: true }; }, 0],
    ['nothing new', () => ({ ok: true }), 1],
    ['the cloud can\'t be read', () => { throw new Error('offline'); }, 1],
  ]) {
    const w = win(owed(by(A)), { self: B });
    let pulls = 0;
    Object.assign(w, { setTimeout: () => 0, clearTimeout() {} });
    w.KhaytCloudSync = { isOn: () => true, pullOnce: async () => { pulls += 1; assert.equal(await w.retryOwedRepublishes(at), 0, 'the merge asks again: not twice'); return pull(w); } };
    await w.retryOwedRepublishes(T);
    assert.equal(pulls, 0, 'not before the wait is over');
    await w.retryOwedRepublishes(at);
    assert.deepEqual([pulls, w.sent.length], [1, sent], name);
  }
  // Its own page needs no look at the others.
  const own = win(owed(by(A)));
  own.KhaytCloudSync = { isOn: () => true, pullOnce: async () => { throw new Error('asked'); } };
  assert.equal(await own.retryOwedRepublishes(T), 1);
});
test('its own computer is off: the other sends it after its wait and has the page from then on', async () => {
  const other = win(owed(by(A)), { self: B, name: 'Laptop' });
  await other.retryOwedRepublishes(T); await other.retryOwedRepublishes(T + 15 * MIN);
  const own = win([{ ...clone(other.printLog[0]), portalRepublishOwed: true }]);
  await own.retryOwedRepublishes(T + 60 * MIN);
  assert.equal(own.sent.length, 0, 'the first one waits now');
});
test('the name costs no write of its own: a page sent again for a phone\'s change writes nothing', async () => {
  const S = require('../lib/sync.js');
  const a = job('A', by(A)), b = job('A', by(B, '2026-12-24T09:00:00.000Z')), c = job('A');
  assert.equal(S.fingerprint(a, 'printLog'), S.fingerprint(b, 'printLog'));
  assert.equal(S.fingerprint(a, 'printLog'), S.fingerprint(c, 'printLog'));
  assert.notEqual(S.fingerprint(a, 'clients'), S.fingerprint(c, 'clients'));
  const w = win([job('A', { storePaidUnknown: true, ...by(A) })]);
  const before = w.publishedPages();
  P.storeNotPaid(w.printLog[0]);
  assert.deepEqual(clone(await w.republishMovedPages(before)), ['A']);
  assert.equal(w.saved, 0);
});
test('the name is not on the page, not in what the API lists, and not on a copied job', () => {
  const o = job('A', by(A));
  assert.equal(JSON.stringify(R.requestFor(o, V.ctx)).includes(A), false);
  const L = require('../lib/lan-rest.js');
  assert.equal(JSON.stringify(L.ordersList({ printLog: [o] }, {})).includes(A), false);
  const D = require('../lib/record-duplicate.js');
  assert.equal(JSON.stringify(D.jobInput(o, { settings: V.ctx.settings, clients: [], inventory: [] })).includes(A), false);
  assert.equal(JSON.stringify(require('../lib/webhook-bus.js').statusPayload('order_created', o)).includes(A), false);
  assert.equal(JSON.stringify(require('../lib/reprint.js').create ? require('../lib/reprint.js').create(o, { settings: V.ctx.settings, clients: [], inventory: [], orders: [o], now: T }) : {}).includes(A), false);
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
    const ctx = { P, book: [job('A', { storePaidUnknown: true })], asked: [], ran: 0, drawn: 0, t: (k) => k, mayEditInvoicing: () => true, ownerHere: () => true,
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
