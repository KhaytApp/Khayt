'use strict';
/** A job whose price nobody has set says so on the page, the board and the list, never "0.00" or "paid"
 *  (Fable's first full read, M1; Dev Hub, Dec 24). The payment state's cases are shared: scripts/write-price-to-set-status-vectors.js. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { out } = require('../scripts/write-price-to-set-status-vectors.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the shared cases are what the rule says today', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(out)), require('./fixtures/price-to-set-status-vectors.json'));
  for (const c of out.cases.filter((x) => x.order.priceToSet && !x.order.priceSource)) assert.notEqual(c.status, 'paid', c.why);
});

test('never overdue while its price is to be set, however old the job', () => {
  const T = require('../lib/payment-terms.js');
  const o = { id: 'J', status: 'completed', date: '2026-01-01', price: 0, priceToSet: true, parts: [] };
  assert.equal(T.overdue(o, null, '2026-12-24', undefined, {}), false);
  const R = require('../lib/receivables.js');
  assert.equal(R.aged([o], { settings: {}, clients: [], now: new Date('2026-12-24T10:00:00Z') }).rows.length, 0);
});

function currency(lang, word) {
  const ctx = { globalThis: null, KhaytPartFromPrintFile: globalThis.KhaytPartFromPrintFile, KhaytOrderMoney: globalThis.KhaytOrderMoney,
    settings: { currency: 'SAR' }, clients: [], CURRENCIES: globalThis.KhaytCurrencies.CURRENCIES, t: () => word, localeTag: () => lang,
    fmtMoney: (n) => (+n).toFixed(2), KhaytCurrencies: globalThis.KhaytCurrencies, module: { exports: {} } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('renderer/currency.js'), ctx);
  return ctx;
}

test('one door writes a job\'s price: the amount, or "Price to be set"', () => {
  const c = currency('en', 'price to be set');
  assert.equal(c.fmtJobPrice({ price: 0, priceToSet: true, parts: [] }), 'Price to be set');
  assert.match(c.fmtJobPrice({ price: 0, parts: [] }), /0\.00/, 'a free job is free');
  assert.match(c.fmtJobPrice({ price: 40, priceToSet: true, priceSource: 'override', parts: [] }), /40\.00/);
  assert.equal(currency('tr', 'için fiyat').priceTbdText(), 'İçin fiyat');
  for (const f of ['kanban', 'logs', 'dashboard', 'clients', 'order-flows']) {
    assert.doesNotMatch(read(`renderer/${f}.js`), /fmtOrderPrice\((\w+)\.price, \1\)/, `${f} writes a job's price through fmtJobPrice`);
  }
});

/** The real question from renderer/order-flows.js, with a stand-in dialog. */
function asker(answers, mode = 'business') {
  const src = read('renderer/order-flows.js');
  const from = src.indexOf("const NO_PRICE_SAID ="), to = src.indexOf('/** The job\'s sheet, at its price. */');
  const store = new Map(), asked = [], opened = [];
  const ctx = { settings: { mode }, KhaytTiers: { showsBusiness: (m) => m !== 'enthusiast' }, priceIsTbd: (o) => o.priceToSet === true, jobRef: (o) => o.id, t: (k) => k,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
    openToSetPrice: (id) => opened.push(id), confirmModal: (m, o) => { asked.push([m, o]); return Promise.resolve(answers.shift()); } };
  vm.createContext(ctx);
  vm.runInContext(src.slice(from, to), ctx);
  return { ctx, asked, opened };
}
const wait = () => new Promise((r) => setImmediate(r));

test('asked once before printing and once before it leaves; Continue goes on, closing it moves nothing', async () => {
  const { ctx, asked, opened } = asker([null, false, false, true]);
  const o = { id: 'J1', project: 'Lamp', priceToSet: true };
  let went = 0;
  const go = () => { went += 1; };
  assert.equal(ctx.saidNoPrice(o, 'printing', go), true); await wait();
  assert.equal(went, 0, 'closed: nothing moved');
  assert.equal(ctx.saidNoPrice(o, 'printing', go), true, 'and it is asked again'); await wait();
  assert.equal(went, 1);
  assert.equal(ctx.saidNoPrice(o, 'printing', go), false, 'answered: not again');
  assert.equal(ctx.saidNoPrice(o, 'out', go), true); await wait();
  assert.equal(went, 2);
  assert.equal(ctx.saidNoPrice({ id: 'J2', priceToSet: true }, 'out', go), true); await wait();
  assert.deepEqual(opened, ['J2'], 'Set price opens the job'); assert.equal(went, 2);
  assert.equal(asked[0][1].title, 'job.no_price_yet'); assert.equal(asked[0][1].dismissValue, null);
  assert.equal(ctx.saidNoPrice({ id: 'J3' }, 'printing', go), false, 'a priced job is not asked about');
  assert.equal(asker([], 'enthusiast').ctx.saidNoPrice(o, 'printing', go), false, 'nor is a hobbyist');
});

test('every hand road asks, and what Khayt does by itself does not', () => {
  const src = read('renderer/order-flows.js');
  assert.match(src, /if \(!auto && newStatus === 'printing' && saidNoPrice\(order, 'printing'/);
  for (const f of ['markDelivered', 'markShipped', 'openShipModal']) assert.match(src, new RegExp(`saidNoPrice\\(order, 'out', \\(\\) => ${f}\\(orderId\\)\\)`));
});
