'use strict';
// A store order's payment: recorded, asked about or left alone, never the job's own bill (Dev Hub, Dec 24).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'order-new', 'part-from-print-file']) require(`../lib/${f}.js`);
const W = require('../lib/webstore-order.js');
const J = require('../lib/store-order-job.js');
const P = require('../lib/order-payment.js');
const M = require('../lib/order-money.js');
const { products, cases, answers, asks, notPaid } = require('./fixtures/store-payment-vectors.json');

for (const c of cases) test(c.why, () => {
  const ctx = { settings: c.settings, clients: [], orders: [] };
  assert.equal(W.paidState(c.payload), c.want.state);
  assert.equal(W.decide(c.payload).reason, c.want.reason);
  const lines = c.payload.lines.map((l) => ({ onShelf: 0, fromShelf: 0, toPrint: l.qty, ...l }));
  const ask = J.askingPrice({ lines }, c.payload, { products, inventory: [], consumables: [], settings: c.settings }, () => 0);
  assert.equal(ask.price, c.want.price);
  const job = { id: 'J', status: 'quote', price: ask.price || 0, paidAmount: 0, paymentStatus: 'unpaid', currency: c.settings.currency, ...(ask.price === null ? { priceToSet: true } : {}) };
  const pay = W.storePayment(c.payload, job, ctx);
  assert.deepEqual(pay, c.want.payment);
  if (pay.action === 'record') assert.equal(P.recordPayment(job, { amount: pay.amount, method: 'other', paidAt: '2026-12-24' }, { ...ctx, today: '2026-12-24' }).refused, undefined);
  assert.equal(job.paidAmount, c.want.paid);
  if (c.want.owed !== null) assert.equal(+(M.orderGrossRaw(job, ctx) - job.paidAmount).toFixed(2), c.want.owed);
  if (pay.action === 'record') assert.equal(job.paymentStatus, 'paid');
  // The same in one call, as the hosts make it.
  const made = { id: 'J', status: 'quote', price: ask.price || 0, paidAmount: 0, paymentStatus: 'unpaid', currency: c.settings.currency, ...(ask.price === null ? { priceToSet: true } : {}) };
  assert.equal(P.applyStorePayment(made, c.payload, { ...ctx, today: '2026-12-24' }).action, c.want.payment.action);
  assert.equal(made.paidAmount, c.want.paid);
  assert.deepEqual(marks(made), c.want.marks);
});

function marks(o) {
  return Object.fromEntries(['storePaidUnknown', 'storePaidReserved', 'storePaidFrom', 'storePaymentState'].filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
}

const B = require('../lib/bnpl-requests.js');
for (const a of answers) test('answer: ' + a.why, () => {
  const ctx = { settings: a.settings, clients: [], orders: [], today: '2026-12-24' };
  const fresh = () => JSON.parse(JSON.stringify(a.order));
  assert.equal(P.storePaidWaits(fresh()), a.want.waits);
  assert.equal(P.storePaidOffer(fresh(), ctx), a.want.offer);
  assert.equal(B.asked(fresh(), 'SAR', ctx).refused === 'store_paid_unknown', a.want.waits);
  if (a.want.record) {
    const o = fresh();
    assert.ok(!P.recordPayment(o, { amount: a.want.offer, method: 'other', paidAt: ctx.today }, ctx).refused);
    assert.deepEqual(marks(o), a.want.record);
    assert.equal(o.paymentStatus, 'paid');
  }
  const o = fresh();
  const r = P.storeNotPaid(o);
  assert.equal(r.ok, a.want.waits);
  if (a.want.notPaid) { assert.deepEqual(marks(o), a.want.notPaid); assert.equal(o.paidAmount, 0); assert.equal(P.storePaidWaits(o), false); }
});

const EN = fs.readFileSync(path.join(__dirname, '../renderer/locales/en.js'), 'utf8');
for (const c of notPaid) test('it wasn\'t paid: ' + c.why, () => {
  const o = JSON.parse(JSON.stringify(c.order));
  const r = P.storeNotPaid(o);
  assert.equal(r.ok, c.want.ok);
  assert.deepEqual(o, c.want.after);
  assert.deepEqual(r.effects.map((e) => e.type), c.want.effects);
  assert.deepEqual(P.storeNotPaidWords(c.order), c.want.words);
  assert.equal(c.want.words.length > 0, c.want.ok, 'a question exactly where there is an answer');
  for (const k of c.want.words) assert.ok(EN.includes(`"${k}": `), k);
  if (r.ok) for (const k of ['storePaidUnknown', 'storePaidReserved', 'storePaidAt', 'storePaymentState']) assert.equal(k in o, false);
  else assert.deepEqual(o, c.order, 'not touched');
});
test('it wasn\'t paid: by hand, only a job that waits is answered', () => {
  assert.deepEqual(notPaid.map((c) => c.want.ok), [...Array(5).fill(true), false, ...Array(8).fill(true), ...Array(10).fill(false)]);
});

// ── the desktop's import, screens and copies ──────────────────────────────
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const D = require('../lib/record-duplicate.js');
const CLOUD = { url: 'http://x', shopId: 'S', token: 't' };
function shop(settings) {
  const ran = [];
  global.window = Object.assign(global.window || {}, { hubAPI: { cloudIntakeDelete: async () => ({ ok: true }) } });
  Object.assign(global, { printLog: [], clients: [], products, inventory: [], consumables: [], settings: { ...settings },
    saveAll() {}, toast() {}, switchTab() {}, flushSave: async () => true, uid: (p) => `${p}-1`, localDateStr: () => '2026-12-24',
    nextQuoteSeq: () => '0001', t: (k, v) => k + (v ? JSON.stringify(v) : ''),
    runPaymentEffects: (o, e) => ran.push(...e.map((x) => x.type)) });
  require('../lib/quote-form-intake.js'); require('../lib/shelf-sale.js'); require('../renderer/currency.js');
  return { ran, take: require('../renderer/integrations.js').importIntakeAsQuote };
}
const none = cases[0].settings;
const from = (why) => cases.find((c) => c.why === why).payload;
const item = (why) => ({ id: 'IN1', createdAt: '2026-12-24T08:00:00Z', payload: { title: 'Web order', name: 'Sara', contact: 'sara@example.com', ...from(why) } });

test('import: a paid store order comes in paid, once, however often it is imported', async () => {
  const s = shop(none);
  assert.equal(await s.take(item('a store discount: 80 paid for lines of 100 is a job of 80, nothing owed'), CLOUD), true);
  const o = global.printLog[0];
  assert.deepEqual([o.price, o.paidAmount, o.paymentStatus, o.paymentMethod, o.paidAt, o.priceToSet], [80, 80, 'paid', 'other', '2026-12-24', undefined]);
  assert.deepEqual([...s.ran].sort(), ['accounting', 'order_webhook', 'republish_portal', 'webhook']);   // no receipt by mail; a job now, so the accounts hear of it
  assert.equal(o.status, 'pending');
  await s.take(item('a store discount: 80 paid for lines of 100 is a job of 80, nothing owed'), CLOUD);
  assert.equal(global.printLog.length, 1);
  assert.equal(global.printLog[0].paidAmount, 80);
  assert.equal(s.ran.length, 4);
});

test('import: received nothing for a paid order is free, not a price to set', async () => {
  const s = shop(none);
  await s.take(item('it received nothing for a paid order: free'), CLOUD);
  assert.deepEqual([global.printLog[0].price, global.printLog[0].priceToSet, global.printLog[0].paidAmount], [0, undefined, 0]);
});

test('import: a store order with no line Khayt can read is priced at what the store received', async () => {
  const s = shop(none);
  const it = item('paid what the lines say'); it.payload = { ...it.payload, lines: [] };
  await s.take(it, CLOUD);
  assert.deepEqual([global.printLog[0].price, global.printLog[0].paidAmount, global.printLog[0].priceToSet], [100, 100, undefined]);
});

test('import: no amount is a mark and no payment; a line sum says so', async () => {
  let s = shop(none);
  await s.take(item('paid, no amount and no price'), CLOUD);
  assert.deepEqual([global.printLog[0].storePaidUnknown, global.printLog[0].paidAmount, global.printLog[0].priceToSet], [true, 0, true]);
  assert.deepEqual(s.ran, []);
  s = shop(none);
  await s.take(item('Medusa today: a state and a currency, no amount. The lines are added up'), CLOUD);
  assert.deepEqual([global.printLog[0].storePaidFrom, global.printLog[0].paidAmount], ['lines', 100]);
});

test('import: partly paid, refunded, cancelled and unpaid say so on the job, and record nothing', async () => {
  for (const [why, key] of [['partly paid: the price stays, a person decides', 'store.partly_paid'], ['refunded', 'store.refunded'], ['cancelled', 'store.cancelled'], ['unpaid, no amount', 'store.unpaid'], ['a state this Khayt does not know: nothing recorded, whatever the older words say', 'store.unknown']]) {
    const s = shop(none);
    await s.take(item(why), CLOUD);
    assert.ok(global.printLog[0].internalNotes.split('\n').includes(key), why);
    const state = key.replace('store.', '');
    assert.deepEqual([global.printLog[0].paidAmount, marks(global.printLog[0])], [0, state === 'unpaid' ? {} : { storePaymentState: state === 'unknown' ? 'unknown' : state }]);
  }
});

test('import: a save that did not land sends nothing', async () => {
  const s = shop(none);
  global.flushSave = async () => false;
  await s.take(item('paid what the lines say'), CLOUD);
  assert.deepEqual(s.ran, []);
});

test('import: a form that says it is paid, in any words, records nothing', async () => {
  const s = shop(none);
  await s.take({ id: 'IN2', payload: { title: 'Please', name: 'X', paid: true, paidTotal: 500, storePayment: { state: 'paid', received: 500, currency: 'SAR' } } }, CLOUD);
  assert.deepEqual([global.printLog[0].paidAmount, marks(global.printLog[0])], [0, {}]);
});

test('a copy was not paid at the store: no mark, and none of the sentences', () => {
  const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
  assert.equal(D.STORE_NOTES.length, 63);
  for (const l of LANGS) {
    const src = read(`renderer/locales/${l}.js`);
    for (const k of ['store.partly_paid', 'store.refunded', 'store.cancelled', 'store.unpaid', 'store.unknown']) {
      const text = JSON.parse(new RegExp(`^  "${k.replace('.', '\\.')}": (".*"),?$`, 'm').exec(src)[1]);
      assert.ok(D.STORE_NOTES.includes(text), `${l} ${k}: the language file and lib/record-duplicate.js differ`);
    }
  }
  for (const s of D.STORE_NOTES) {
    const line = s.replace('{products}', 'Vase (big), Dragon.');
    assert.equal(D.withoutStoreNotes(`Call first\n\n${line}\n  own line`), 'Call first\n\n  own line');
    assert.equal(D.withoutStoreNotes(line), '');
  }
  const own = 'The store says this order was paid, I checked.\n\n';
  assert.equal(D.withoutStoreNotes(own), own);
  const made = D.job({ id: 'J', price: 5, parts: [], storePaidUnknown: true, storePaidReserved: true, storePaidFrom: 'lines', storePaymentState: 'refunded', internalNotes: `a\n${D.STORE_NOTES[9]}` });
  assert.deepEqual(marks(made), {});
  assert.equal(made.internalNotes, 'a');
});

test('the screens: the badge, the job page, the pay links and the reminder ask the shared rule', () => {
  assert.match(read('renderer/order-flows.js'), /KhaytOrderPayment\.storePaidWaits\(o\)\) \{\n\s*return `<span class="badge pay-unpaid">/);
  assert.match(read('renderer/order-flows.js'), /order\.storePaidUnknown === true && !\(\+order\.paidAmount > 0\) \? \{ storePaidUnknown: true/);
  const jp = read('renderer/job-page.js');
  assert.match(jp, /P\.storePaidOffer\(o, ctx\)/);
  assert.match(jp, /P\.storeNotPaid\(o\)/);
  assert.match(read('renderer/integrations.js'), /storeLetsAsk\(order, 'pay_link',/);
  assert.match(read('renderer/order-flows.js'), /storeAsksFirst\(order\) \? \{ storePaymentState: order\.storePaymentState \}/);
  const inv = read('renderer/invoicing.js');
  for (const act of ["'reminder'", "'invoice'", "opts\\.silent \\? 'auto_follow_up' : 'follow_up'"]) assert.match(inv, new RegExp(`storeLetsAsk\\(order, ${act},`));
  assert.match(read('renderer/quote-pay-link.js'), /code === 'store_paid_unknown'/);
});

// ── what may ask the customer for money (storePaymentAnswer) ──────────────
for (const a of asks) test('asks: ' + a.why, () => {
  const { state, ...acts } = a.want;
  for (const [act, [answer, key]] of Object.entries(acts)) assert.deepEqual(P.storePaymentAnswer(JSON.parse(JSON.stringify(a.order)), act), { answer, key, state }, act);
});

test('every sentence an answer names is in the nine languages, and an ask names the amount', () => {
  const keys = new Set(asks.flatMap((a) => Object.values(a.want)).filter(Array.isArray).map(([, k]) => k).filter(Boolean));
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = read(`renderer/locales/${l}.js`);
    for (const k of keys) {
      const m = new RegExp(`^  "${k.replace(/\./g, '\\.')}": (".*"),?$`, 'm').exec(src);
      assert.ok(m, `${l} ${k}`);
      assert.equal(JSON.parse(m[1]).includes('{amount}'), k.startsWith('store.ask_'), `${l} ${k}`);
    }
  }
});

test('by itself: no reminder, no quote follow-up, and nothing asked on the customer page', () => {
  const R = require('../lib/payment-reminder.js'), Q = require('../lib/quote-followup.js'), Portal = require('../lib/portal-refresh.js');
  const o = { id: 'J', status: 'pending', price: 100, paidAmount: 0, paymentStatus: 'unpaid', currency: 'SAR', cloudPayUrl: 'https://pay.example/1' };
  const page = (x) => Portal.payloadFor({ ...o, ...x }, { settings: none, clients: [], orders: [], today: '2026-12-24' });
  assert.equal(R.isReminderEligible(o, 100), true);
  assert.equal(page({}).payload.payUrl, 'https://pay.example/1');
  for (const m of [{ storePaymentState: 'partly_paid' }, { storePaymentState: 'unknown' }, { storePaidUnknown: true }]) {
    assert.equal(R.isReminderEligible({ ...o, ...m }, 100), false);
    assert.equal(Q.isFollowUpEligible({ ...o, ...m, status: 'quote' }), false);
    assert.deepEqual([page(m).payload.payUrl, page(m).payload.balanceDue, page(m).due], [undefined, undefined, undefined]);
  }
  assert.equal(Q.isFollowUpEligible({ ...o, status: 'quote' }), true);
  assert.equal(Q.isFollowUpEligible({ ...o, status: 'quote', paidAmount: 100, paymentStatus: 'paid' }), false);
});

test('the statement says the state in words, and leaves the job out of every sum', () => {
  const Doc = require('../lib/shop-documents.js');
  const o = (id, x) => ({ id, clientId: 'C', date: '2026-12-01', status: 'completed', price: 100, paidAmount: 0, paymentStatus: 'unpaid', currency: 'SAR', project: id, ...x });
  const orders = [o('A'), o('B', { storePaymentState: 'partly_paid' }), o('C1', { storePaidUnknown: true }), o('D', { storePaymentState: 'refunded', paidAmount: 40, paymentStatus: 'partial' })];
  const ctx = { settings: none, clients: [], t: (k) => k, escapeHtml: String, jobRef: (x) => x.id, localName: () => 'Sara', fmtPrice: (n) => n.toFixed(2), brandMark: '', today: '2026-12-24',
    orderToBase: (n) => n, orderOwedBase: (x) => M.orderOwedRaw(x, { settings: none }), orderRevenueBase: (x) => x.price, payStatus: (x) => x.paymentStatus };
  const L = Doc.statementLedger('C', orders, ctx, {});
  assert.deepEqual(L.lines.filter((l) => l.said).map((l) => [l.order.id, l.amount, l.said]), [['B', 0, 'pay.store_state_partly_paid'], ['C1', 0, 'pay.store_unknown']]);
  assert.deepEqual([L.totals.charges, L.closing], [200, 160]);
  assert.equal(Doc.statementFigures('C', orders, ctx).outstanding, 160);
  const html = Doc.clientStatementHtml({ id: 'C' }, orders, { ...ctx, range: {} });
  assert.ok(html.includes('pay.store_state_partly_paid') && html.includes('pay.store_unknown'));
});

test('every dinar amount to 20.000, and every riyal one with a third decimal, settles', () => {
  for (const settings of [{ ...none, currency: 'KWD' }, none]) for (let i = 1; i <= 20000; i += 1) {
    const p = { source: 'shopify', ref: 'shopify:1', lines: [], storePayment: { state: 'paid', received: i / 1000, currency: settings.currency } };
    const price = J.askingPrice({ lines: [] }, p, { settings }, () => 0).price;
    if (settings.currency === 'SAR' && !(price > 0)) continue;   // under half a halala
    const o = { id: 'J', status: 'quote', price, paidAmount: 0, paymentStatus: 'unpaid', currency: settings.currency };
    P.applyStorePayment(o, p, { settings, clients: [], today: '2026-12-24' });
    if (o.paymentStatus !== 'paid' || o.paidAmount !== price) assert.fail(`${settings.currency} ${i / 1000}: price ${price}, paid ${o.paidAmount} ${o.paymentStatus}`);
  }
});

test('invoice, follow-up and link by hand: refused, asked, or left out of a batch', async () => {
  const src = read('renderer/invoicing.js');
  const fn = src.slice(src.indexOf('async function storeLetsAsk('), src.indexOf('/** All that is owed on the job, as text'));
  const said = [];
  let yes = true;
  const lets = new Function('KhaytOrderPayment', 't', 'toast', 'confirmModal', `${fn}; return storeLetsAsk;`)(
    P, (k, v) => k + (v ? ':' + v.amount : ''), (m) => said.push(m), async (m) => { said.push(m); return yes; });
  const o = { id: 'J', status: 'pending', price: 100, paidAmount: 0 };
  assert.equal(await lets(o, 'invoice', () => '100'), true);
  assert.equal(await lets({ ...o, storePaidUnknown: true }, 'invoice', () => '100'), false);
  assert.equal(await lets({ ...o, storePaymentState: 'cancelled' }, 'invoice', () => '100'), true);
  yes = false;
  assert.equal(await lets({ ...o, storePaymentState: 'cancelled' }, 'pay_link', () => '100'), false);
  assert.deepEqual(said, ['store.invoice_first', 'store.ask_cancelled:100', 'store.ask_cancelled:100']);
  assert.equal(await lets({ ...o, storePaymentState: 'cancelled' }, 'invoice', null, { quiet: true }), false);
  assert.equal(said.length, 3);
});

test('a reprint of a marked job carries neither the marks nor what was noted', () => {
  for (const f of ['calculator-cost', 'print-rates']) require(`../lib/${f}.js`);
  const o = { id: 'A', project: 'x', status: 'completed', price: 50, priceOverride: 50, priceSource: 'override', currency: 'SAR', paidAmount: 0, storePaidUnknown: true, storePaidReserved: true,
    storePaymentState: 'refunded', storePaidFrom: 'lines', internalNotes: `mine\n${D.STORE_NOTES[54]}`, parts: [{ id: 'p', name: 'p', printWeight: 10, printTime: 1, spoolCost: 80, spoolWeight: 1000, baseCost: 3 }] };
  for (const cost of ['shop', 'customer']) {
    const made = require('../lib/reprint.js').create('A', [o], { settings: none, inventory: [], consumables: [], clients: [], now: Date.now(), tokens: {}, cost, price: 20 }).order;
    assert.deepEqual(marks(made), {});
    assert.equal(made.internalNotes, '');
  }
});
