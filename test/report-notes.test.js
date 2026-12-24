'use strict';
/**
 * The money reports say when a figure uses today's rates, which jobs weren't converted and which have no
 * price yet (lib/print-rates.js KhaytReportNotes; Figma 426:151). The rule over its vectors, then the four screens drawn
 * by the desktop's own code, in English and Arabic.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const m of ['tax', 'order-money', 'calculator-cost', 'print-rates', 'part-from-print-file']) require(`../lib/${m}.js`);
const N = require('../lib/print-rates.js').reportNotes;
const V = require('./fixtures/report-notes-vectors.json');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v));
const round = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x)));

test('the vectors are what the rule and the four reports answer (scripts/write-report-notes-vectors.js)', () => {
  assert.deepEqual(plain(require('../scripts/write-report-notes-vectors.js')), V);
});

test('each case is for what its name says', () => {
  for (const c of V.parts) {
    const as = /as saved|a rate of 0|not a record/.test(c.why);
    assert.equal(c.filled === null, as, c.why);
    if (c.filled) assert.equal(N.estimated({ parts: [c.part] }, V.ctx), true, c.why);
  }
  const by = (w) => V.orders.find((c) => c.why.startsWith(w));
  assert.equal(by('one part without').estimated, true);
  assert.equal(by('a dollar job and no').unconverted, 'USD');
  assert.equal(by('a dollar job with').unconverted, null);
  assert.equal(by('the customer').unconverted, 'GBP');
  assert.equal(by('nobody has set').unpriced, true);
  assert.equal(by('a free job').unpriced, false);
  assert.equal(by('no project').why && V.orders.length, 9);
});

test('a job without a price is no sale at 0: it is in no total of any report', () => {
  const without = V.input.orders.filter((o) => !o.priceToSet);
  assert.equal(without.length, V.input.orders.length - 1);
  const { breakEven } = require('../lib/break-even.js');
  const { productProfit } = require('../lib/product-profit.js');
  const { pnlByPeriod } = require('../lib/pnl-report.js');
  const M = globalThis.KhaytOrderMoney, CC = globalThis.KhaytCalculatorCost;
  const deps = { revenueOf: (o) => M.orderEarnedBase(o, V.ctx), partCostOf: (p) => CC.partTotalCost(p, V.ctx), nameOf: (p) => p.name };
  const bare = (x) => { const { notes, ...rest } = round(x); return rest; };
  const run = (orders) => [
    bare(breakEven({ ...V.input, orders: undefined, completed: orders, noteCtx: V.ctx }, deps)),
    bare(productProfit({ ...V.input, orders, settings: V.ctx.settings, noteCtx: V.ctx }, deps)),
    pnlByPeriod(orders, [], { ...V.ctx, now: new Date(2026, 11, 24) }).map(bare),
  ];
  assert.deepEqual(run(V.input.orders), run(without));
});

/* ---- the screens ---- */
const analytics = read('renderer/analytics.js');
function fnSource(src, name) {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  let depth = 0;
  for (let k = src.indexOf(') {', i) + 2; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error('unterminated ' + name);
}
for (const code of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) require(`../renderer/locales/${code}.js`);
const WORDS = globalThis.KhaytLocales;
for (const m of ['break-even', 'product-profit', 'profit-per-hour', 'pnl-report', 'currencies', 'order-status', 'print-rates']) require(`../lib/${m}.js`);

/** The four screens, drawn by the desktop's own functions over a book. */
function draw(lang, orders, over = {}) {
  const els = {};
  const real = globalThis.Date;
  class Now extends real { constructor(...a) { super(...(a.length ? a : [2026, 11, 24, 12])); } static now() { return new real(2026, 11, 24, 12).getTime(); } }
  const ctx = {
    Date: Now, Intl, Math, console, $: (id) => (els[id] = els[id] || { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] }),
    printLog: orders, products: V.input.products, expenses: [], clients: V.ctx.clients, inventory: V.ctx.inventory, printers: [], consumables: [],
    settings: { ...V.ctx.settings, fixedCosts: V.input.fixedCosts }, analyticsRange: 'all', inRange: () => true, i18n: { current: lang },
    CURRENCIES: globalThis.KhaytCurrencies.CURRENCIES, currencySymbol: () => 'SAR',
    t: (k, v) => String(WORDS[lang][k] === undefined ? k : WORDS[lang][k]).replace(/\{(\w+)\}/g, (m, x) => (v && v[x] !== undefined ? String(v[x]) : m)),
    localeTag: () => lang, escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    fmtMoney: (n) => `SAR ${(+n || 0).toFixed(2)}`, fmtPrice: (n) => `SAR ${(+n || 0).toFixed(2)}`, _anFs: (r, n) => n, _countsForBusiness: () => true,
    localDateStr: (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    localMonthStr: (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
    localName: (p) => p.name, orderNetRevenueBase: (o) => globalThis.KhaytOrderMoney.orderNetRevenueBase(o, V.ctx), orderEarnedBase: (o) => globalThis.KhaytOrderMoney.orderEarnedBase(o, V.ctx),
    partTotalCost: (p) => globalThis.KhaytCalculatorCost.partTotalCost(p, V.ctx), ...over,
  };
  for (const g of ['KhaytBreakEven', 'KhaytProductProfit', 'KhaytProfitPerHour', 'KhaytPnl', 'KhaytPrintRates', 'KhaytReportNotes', 'KhaytOrderStatus', 'KhaytPartFromPrintFile']) ctx[g] = globalThis[g];
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const names = ['renderBestUseOfPrinter', 'reportNoteCtx', 'approxHtml', 'reportNotesHtml', 'renderPnLSection', 'renderProductProfitability', 'computeBreakEven', 'renderBreakEvenCard'];
  const extra = ['barLabelSvg', 'pnlWaterfall', 'renderPnlWaterfall', 'pnlWaterfallHtml', 'pnlWaterfallSvg'].filter((n) => analytics.includes(`function ${n}(`));
  vm.runInContext('const PPH_SHOWN = 8;\n' + fnSource(read('renderer/app-helpers.js'), 'countPhrase') + '\n' + names.concat(extra).map((n) => fnSource(analytics, n)).join('\n'), ctx);
  for (const n of ['renderBestUseOfPrinter', 'renderPnLSection', 'renderProductProfitability', 'renderBreakEvenCard']) ctx[n]();
  return { best: els['#bestUseOfPrinterSection'].innerHTML, pnl: els['#pnlSection'].innerHTML, product: els['#productProfitSection'].innerHTML, even: els['#breakEvenSection'].innerHTML };
}
const text = (h) => h.replace(/<[^>]*>/g, '').replace(/[\u2066-\u2069]/g, '');
const MARK = /<bdi dir="ltr"><span role="img" aria-label="estimated">≈<\/span> <bdi>[^<]+<\/bdi><\/bdi>/;

test('each of the four screens marks its estimated figures and says why, once', () => {
  const s = draw('en', V.input.orders);
  for (const [name, h] of Object.entries(s)) {
    assert.match(h, MARK, name);
    assert.equal(h.split('today’s rates').length - 1, 1, name);
    assert.match(text(h), /1 job is counted without being converted, because there is no exchange rate for its currency: Desk sign \(USD\)\./, name);
    assert.match(text(h), /1 job isn’t counted, because no price has been set: Phone job\./, name);
  }
});
test('nothing to say: no mark and no line on any screen', () => {
  const clean = draw('en', [V.input.orders[0]]);
  for (const [name, h] of Object.entries(clean)) { assert.equal(h.includes('≈'), false, name); assert.equal(h.includes('report-note'), false, name); }
});
test('only jobs without a price: the screens say which, with nothing to total', () => {
  const s = draw('en', V.input.orders.filter((o) => o.priceToSet));
  assert.match(text(s.product), /no price has been set: Phone job/);
  assert.match(text(s.pnl), /no price has been set: Phone job/);
});
test('at most three jobs are named, then "and N more"; a name is text, never markup', () => {
  const lone = V.input.orders.find((o) => o.currency === 'USD');
  const many = ['<img src=x>', 'B', 'C', 'D', 'E'].map((project, i) => ({ ...lone, id: 'U' + i, project }));
  const h = draw('en', many).product;
  assert.match(h, /&lt;img src=x&gt;/);
  assert.equal(h.includes('<img'), false);
  assert.match(text(h), /5 jobs are counted .*: &lt;img src=x&gt; \(USD\), B \(USD\), C \(USD\) and 2 more\./);
});
test('Arabic counts one, two and a few in its own words', () => {
  const lone = V.input.orders.find((o) => o.currency === 'USD');
  const n = (k) => text(draw('ar', Array.from({ length: k }, (_, i) => ({ ...lone, id: 'U' + i, project: 'P' + i }))).product);
  assert.match(n(1), /طلب واحد محسوب/); assert.match(n(2), /طلبان محسوبان/); assert.match(n(4), /4 طلبات محسوبة/); assert.match(n(11), /11 طلبًا محسوبًا/);
});

test('the reports speak the shop\'s language, a loss has its minus in the chart, and a long name is whole', () => {
  const ar = draw('ar', V.input.orders), en = draw('en', V.input.orders), de = draw('de', V.input.orders);
  for (const [name, h] of [['break-even', ar.even], ['profit and loss', ar.pnl]]) {
    assert.doesNotMatch(text(h), /Fixed|Monthly|Break-Even|This month|Target|included/, name);
  }
  assert.match(text(ar.even), /نقطة التعادل|المتبقي لتغطيته/);
  assert.match(en.pnl, /fill="var\(--text-muted\)">≈ SAR -[\d.]+<\/text>/);
  assert.match(en.pnl.replace(/<\/text><text[^>]*>/g, ' '), />Cost of goods sold<\/text>/);
  assert.match(de.pnl.replace(/<\/text><text[^>]*>/g, ' '), />Herstellungskosten des Umsatzes<\/text>/);
  // Eight bars leave 64 for each name: a longer word is drawn narrower, never cut.
  const label = vm.runInNewContext(`(${fnSource(analytics, 'barLabelSvg')})`, { _anFs: (r, n) => n, escapeHtml: (x) => x });
  assert.match(label('Herstellungskosten des Umsatzes', 100, 10, 64), /textLength="64.0" lengthAdjust="spacingAndGlyphs">Herstellungskosten<\/text>/);
  assert.equal(label('売上原価', 100, 10, 64).split('<text').length, 2);
  assert.match(text(draw('ar', [], {}).even), /لا يوجد عمل منجز كافٍ/);
});
