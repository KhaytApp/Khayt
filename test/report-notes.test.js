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
    pnlByPeriod(orders, [], { ...V.ctx, now: new Date(2026, 11, 24), noteCtx: V.ctx }).map(bare),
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
const APPROX_TEXT = analytics.slice(analytics.indexOf('const approxText ='), analytics.indexOf('\n', analytics.indexOf('const approxText =')));
function draw(lang, orders, over = {}, more = [], then = null) {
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
    localDateStr: (d = new Date(2026, 11, 24)) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    localMonthStr: (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
    localName: (p) => p.name, orderNetRevenueBase: (o) => globalThis.KhaytOrderMoney.orderNetRevenueBase(o, V.ctx), orderEarnedBase: (o) => globalThis.KhaytOrderMoney.orderEarnedBase(o, V.ctx),
    partTotalCost: (p) => globalThis.KhaytCalculatorCost.partTotalCost(p, V.ctx), ...over,
  };
  for (const g of ['KhaytBreakEven', 'KhaytProductProfit', 'KhaytProfitPerHour', 'KhaytPnl', 'KhaytPrintRates', 'KhaytReportNotes', 'KhaytOrderStatus', 'KhaytPartFromPrintFile']) ctx[g] = globalThis[g];
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const names = ['renderBestUseOfPrinter', 'reportNoteCtx', 'approxHtml', 'reportNoteLines', 'reportNotesHtml', 'renderPnLSection', 'renderProductProfitability', 'computeBreakEven', 'renderBreakEvenCard'];
  const extra = ['barLabelSvg', 'pnlWaterfall', 'renderPnlWaterfall', 'pnlWaterfallHtml', 'pnlWaterfallSvg'].filter((n) => analytics.includes(`function ${n}(`));
  vm.runInContext('const PPH_SHOWN = 8;\n' + fnSource(read('renderer/app-helpers.js'), 'countPhrase') + '\n' + APPROX_TEXT + '\n' + names.concat(extra).concat(more).map((n) => fnSource(analytics, n)).join('\n'), ctx);
  if (then) return then(ctx, els);
  for (const n of ['renderBestUseOfPrinter', 'renderPnLSection', 'renderProductProfitability', 'renderBreakEvenCard']) ctx[n]();
  return { best: els['#bestUseOfPrinterSection'].innerHTML, pnl: els['#pnlSection'].innerHTML, product: els['#productProfitSection'].innerHTML, even: els['#breakEvenSection'].innerHTML };
}
const text = (h) => h.replace(/<[^>]*>/g, '').replace(/[\u2066-\u2069]/g, '');
const MARK = /<bdi dir="ltr"><span role="img" aria-label="estimated">≈<\/span> <bdi>[^<]+<\/bdi><\/bdi>/;

test('each of the four screens marks its estimated figures and says why, once', () => {
  const s = draw('en', V.input.orders);
  for (const [name, h] of Object.entries(s)) {
    assert.match(h, MARK, name);
    // The P&L counts a job's own material, not today's rates, and says that.
    assert.equal(h.split(name === 'pnl' ? 'only their material is counted' : 'today’s rates').length - 1, 1, name);
    if (name === 'pnl') assert.doesNotMatch(h, /today’s rates/);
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

/* ---- only when asked ---- */
const bareJob = (over) => ({ id: 'B', project: 'B', status: 'completed', date: '2026-12-02', price: 100, costBasis: 20, parts: [{ name: 'x', qty: 1, printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000, baseCost: 20 }], ...over });
test('an app that does not ask keeps its figures: the Mac\'s own bundled copies, loaded its way', () => {
  const dir = path.join(ROOT, 'mac/KhaytCore/Sources/KhaytCore/JS');
  const ctx = vm.createContext({});
  vm.runInContext('globalThis.window = globalThis;', ctx);
  for (const m of ['tax', 'order-money', 'order-status', 'spool-edit', 'calculator-cost', 'print-rates', 'part-from-print-file', 'expense-book', 'pnl-report', 'kpi-rows']) vm.runInContext(fs.readFileSync(path.join(dir, `${m}.js`), 'utf8'), ctx, { filename: m });
  ctx.IN = { orders: [bareJob(), bareJob({ id: 'C', date: '2026-08-02', price: 0, priceToSet: true })], shop: { settings: { currency: 'SAR' }, clients: [], inventory: [] } };
  const run = (asked) => plain(vm.runInContext(`KhaytPnl.pnlByPeriod(IN.orders, [], Object.assign({ now: new Date(2026, 11, 24) }, IN.shop${asked ? ', { noteCtx: IN.shop }' : ''}))`, ctx))
    .map((r) => [r.period, r.orders, r.cogs, r.net, 'notes' in r]);
  assert.deepEqual(run(false), [['2026-Q4', 1, 20, 80, false], ['2026-Q3', 1, 20, -20, false]]);
  assert.deepEqual(run(true), [['2026-Q4', 1, 4, 96, true], ['2026-Q3', 0, 0, 0, true]]);
});
test('no Swift caller asks yet: it would show changed figures without the sign and the lines', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.swift') ? [path.join(d, e.name)] : []));
  const asks = walk(path.join(ROOT, 'mac/KhaytCore/Sources')).filter((f) => /\bnoteCtx\b/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(asks, [], 'an app that passes noteCtx must show "≈" and the lines; then change this test');
});
test('the P&L, the KPIs, the sites and the machines count the same material for a job', () => {
  const shown = V.input.orders.filter((o) => !o.priceToSet).length;
  assert.equal(V.asked.kpiRows.length, shown);
  assert.equal(V.unasked.kpiRows, V.input.orders.length);
  const sum = (a) => Math.round(a.reduce((x, y) => x + y, 0) * 100) / 100;
  const period = sum(V.reports.period.map((r) => r.cogs));
  assert.ok(Math.abs(period - sum(V.asked.kpiRows.map((r) => r.cost))) < 0.6, `${period}`);
  assert.ok(Math.abs(sum(V.asked.location.rows.map((r) => r.cogs)) - period) < 0.02);
  assert.deepEqual(V.asked.location.notes.unpriced, V.notes.unpriced);
});
test('in a CSV every amount stays a number: yes or no stands in its own column, the sentences at the end', () => {
  const cells = (l) => l.replace(/^\ufeff/, '').match(/"(?:[^"]|"")*"|[^,]+/g) || [];
  for (const [name, file, last] of [['P&L', V.asked.csv, V.asked.csv.at(-1)], ['statement', V.asked.statement, V.asked.statement.at(-2)]]) {
    assert.equal(file.join('').includes('≈'), false, name);
    assert.equal(last, '"a sentence"', name);
  }
  const cogs = V.asked.csv.map(cells).find((c) => c[0] === '"Cost of goods sold"');
  assert.deepEqual(cogs, ['"Cost of goods sold"', '"-4"', '"Yes"']);
  assert.deepEqual(V.asked.csv.map(cells).find((c) => c[0] === '"Revenue"'), ['"Revenue"', '"120"', '"No"']);
  assert.match(V.asked.statement.find((l) => l.startsWith('"Period"')), /"Estimated"$/);
  assert.match(V.asked.statement.find((l) => l.startsWith('"Total"')), /"Yes"$/);
});

/* ---- the other desktop places ---- */
const OTHER = ['monthNotes', 'renderMonthlyTrendChart', 'renderProfitMarginChart', 'renderLocationPL', 'renderMachinePL', 'openExecutiveSummary', 'pnlInputsForRange', 'exportPnlCsv', 'analyticsRangeSpan'];
for (const m of ['kpi', 'kpi-rows', 'location-pl', 'machine-pl', 'pnl-trend', 'expense-book', 'depreciation', 'date-range']) require(`../lib/${m}.js`);
function drawOther(lang, orders) {
  const saved = {};
  const el = (o = {}) => ({ innerHTML: '', querySelector: () => el(), querySelectorAll: () => [], addEventListener: () => {}, ...o });
  const parts = {};
  const over = {
    expenses: [], wasteLog: [], timeEntries: [], machines: [{ id: 'M1', name: 'U1' }], machMaintLog: [], locations: [{ id: 'L1', name: 'Riyadh' }], customRangeFrom: {}, customRangeTo: {},
    fmtMoney: (n) => (+n || 0).toFixed(2), fmtCount: String, safeCssColor: String, orderLocationId: () => '', orderOwedBase: () => 0, toast: () => {}, Blob: class { constructor(x) { saved.csv = x[0]; } }, downloadBlob: () => {}, KhaytPrinterSuccess: undefined,
    document: { getElementById: (id) => (parts[id] = parts[id] || el()), documentElement: { getAttribute: () => (lang === 'ar' ? 'rtl' : 'ltr') } },
    openFormModal: ({ onMount }) => onMount({ querySelector: (q) => (parts[q] = parts[q] || el()), querySelectorAll: () => [] }),
  };
  for (const g of ['KhaytKpi', 'KhaytKpiRows', 'KhaytLocationPl', 'KhaytMachinePL', 'KhaytPnlTrend', 'KhaytTax', 'KhaytDepreciation', 'KhaytDateRange', 'KhaytOrderMoney', 'KhaytCalculatorCost', 'KhaytExpenseBook']) { assert.ok(globalThis[g], g); over[g] = globalThis[g]; }
  return draw(lang, orders, over, OTHER, (ctx, els) => {
    const at = analytics.indexOf('const stockedPartCost =');
    vm.runInContext(analytics.slice(at, analytics.indexOf('\n};', at) + 3), ctx);
    for (const n of ['renderMonthlyTrendChart', 'renderProfitMarginChart', 'renderLocationPL', 'renderMachinePL', 'openExecutiveSummary', 'exportPnlCsv']) ctx[n]();
    return { trend: els['#monthlyTrendChart'].innerHTML, margin: els['#profitMarginChart'].innerHTML, sites: parts.locationPlChart.innerHTML,
      machines: Object.entries(els).find(([k]) => /machinePL/i.test(k))[1].innerHTML, summary: parts['#execBody'].innerHTML, csv: saved.csv };
  });
}
test('every other desktop report asks too: sign, sentence and named jobs, in English and Arabic', () => {
  const s = drawOther('en', V.input.orders);
  for (const n of ['margin', 'sites', 'machines', 'summary']) {
    assert.match(text(s[n]), /≈ [−\d]|≈ SAR/, n);
    assert.match(text(s[n]), /so only their material is counted\./, n);
  }
  for (const [n, h] of Object.entries(s)) assert.match(text(h), /isn’t counted, because no price has been set: Phone job\./, n);
  assert.match(s.margin, /\u2066≈ \d+%\u2069/);
  assert.ok([...s.margin.matchAll(/<text x="[\d.]+" y="([\d.-]+)"/g)].every((m) => +m[1] >= 10), 'no figure is cut off at the top');
  assert.equal(s.trend.includes('≈'), false, 'no cost of a job is in the revenue and expense bars');
  assert.match(s.csv, /"Cost of goods sold","-[\d.]+","Yes"/);
  assert.match(text(drawOther('ar', V.input.orders).sites), /طلبات مكتملة قطع لم تُحفظ كل أسعار تكلفتها، فلا يُحسب منها إلا تكلفة المادة/);
});
test('a machine counts only the jobs its line counts, and keeps the time and the cost of one without a price', () => {
  const free = { id: 'U', machineId: 'M1', price: 0, priceToSet: true, printTime: 3, parts: [{ name: 'x', printWeight: 50 }] };
  const run = (noteCtx) => globalThis.KhaytMachinePL.machineProfit({ machines: [{ id: 'M1', name: 'A' }], completed: [free], orders: [free], expenses: [{ orderId: 'U', amount: 7 }], days: 1, noteCtx },
    { revenueOf: () => 0, partCostOf: () => 5 }).rows;
  assert.deepEqual(run(undefined).map((r) => [r.jobs, r.hours, r.materialCost, r.linkedExpenses]), [[1, 3, 5, 7]]);
  assert.deepEqual(run(V.ctx).map((r) => [r.jobs, r.hours, r.materialCost, r.linkedExpenses]), [[0, 3, 0, 7]], 'the machine ran and the bill was paid');
  assert.ok(run(V.ctx).every((r) => !('ran' in r)));
  assert.equal(V.asked.machines[0].jobs, V.asked.location.rows.reduce((n, r) => n + r.orders, 0), 'the machines and the sites count the same jobs');
});
test('margin by month runs from the right in Arabic, as the chart above it', () => {
  const at = (lang, m) => +drawOther(lang, V.input.orders).margin.match(new RegExp(`<text x="([\\d.]+)"[^>]*>${m}</text>`))[1];
  assert.ok(at('en', '08') < at('en', '12'));
  assert.ok(at('ar', '08') > at('ar', '12'));
});
test('the VAT list counts no job without a price', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/expenses.js'), 'utf8');
  assert.match(src, /const unpriced = KhaytReportNotes\.unpriced\(o\);\n[^\n]*continue;\n[^\n]*monthMap\[month\] = [^\n]*\n\s*if \(!unpriced\) monthMap\[month\]\.orders\+\+;/);
});
test('the legend of the sites is beside the drawing, so no word lies on its square in Arabic', () => {
  const h = drawOther('ar', V.input.orders).sites;
  assert.match(h, /<\/svg><div class="an-loc-legend"/);
  const svg = h.slice(h.indexOf('<svg'), h.indexOf('</svg>'));
  assert.equal(svg.includes('an.location_') || /<text[^>]*>[^<]*(الإيرادات|صافي)/.test(svg), false);
});
test('with nothing to say they are as they were', () => {
  for (const [n, h] of Object.entries(drawOther('en', [V.input.orders[0]]))) { assert.equal(h.includes('≈'), false, n); assert.equal(h.includes('report-note'), false, n); }
});
