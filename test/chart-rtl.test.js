'use strict';
/**
 * The monthly revenue/expense chart in Arabic (after C2 PR 2, Figma 298:151 panel D).
 * Time reads right to left there: the oldest month at the right edge, the value axis with it.
 * And an amount stays a left-to-right run inside Arabic text, so a loss reads "-800.00",
 * not "800.00-". Runs the real renderMonthlyTrendChart in both directions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'analytics.js'), 'utf8');

function fnSource(name) {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  let depth = 0;
  for (let k = src.indexOf('{', i); k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error('unterminated ' + name);
}

// Six synthetic months; the fifth is at a loss.
const REV = [6200, 8000, 7100, 9400, 5300, 8800];
const EXP = [4000, 4600, 5200, 4900, 6100, 4300];

function draw(dir) {
  const el = { innerHTML: '' };
  const ctx = {
    document: { documentElement: { getAttribute: (k) => (k === 'dir' ? dir : null) } },
    $: (sel) => (sel === '#monthlyTrendChart' ? el : null),
    KhaytPnl: { pnlByPeriod: () => [] },
    KhaytPnlTrend: { monthlyTrend: (rows, months) => months.map((m, i) => ({ month: m, revenue: REV[i], expenses: EXP[i] })) },
    printLog: [], expenses: [], settings: {}, clients: [],
    fmtMoney: (n) => (+n).toFixed(2),
    t: (k) => k,
    escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    // The lines under the chart have their own tests (report-notes.test.js).
    reportNoteCtx: () => ({}), monthNotes: () => ({}), reportNotesHtml: () => '',
    localeTag: () => (dir === 'rtl' ? 'ar' : 'en'),
  };
  vm.createContext(ctx);
  // The chart's text sizes come from the type-scale roles (analytics.js _anFs); with none defined
  // here it keeps the sizes it always drew.
  vm.runInContext(src.match(/const _anFs = [\s\S]*?\n\};\n/)[0], ctx);
  vm.runInContext(fnSource('renderMonthlyTrendChart'), ctx);
  ctx.renderMonthlyTrendChart();
  const svg = el.innerHTML;
  const xs = (cls) => [...svg.matchAll(new RegExp(`class="${cls}"[^>]*?\\bx="([\\d.]+)"`, 'g'))].map((m) => +m[1]);
  return {
    svg,
    months: xs('an-month'),
    rev: xs('an-bar an-bar-rev'),
    exp: xs('an-bar an-bar-exp'),
    axis: +svg.match(/class="an-axis" x1="([\d.]+)"/)[1],
    yAnchor: svg.match(/class="an-y"[^>]*text-anchor="(\w+)"/)[1],
  };
}

test('English: oldest month on the left, the value axis on the left, revenue before expenses', () => {
  const d = draw('ltr');
  assert.equal(d.months.length, 6);
  assert.deepEqual(d.months, [...d.months].sort((a, b) => a - b), 'months run left to right');
  assert.equal(d.axis, 50);
  assert.equal(d.yAnchor, 'end');
  d.rev.forEach((x, i) => assert.ok(x < d.exp[i], `month ${i}: revenue sits left of expenses`));
});

test('Arabic: oldest month on the right, the value axis on the right, revenue still first in reading order', () => {
  const d = draw('rtl');
  assert.deepEqual(d.months, [...d.months].sort((a, b) => b - a), 'months run right to left');
  const ltr = draw('ltr');
  assert.ok(d.axis > ltr.months[5], 'the axis sits past the newest-looking edge, on the right');
  assert.equal(d.yAnchor, 'start', 'value labels hang off the right-hand axis');
  d.rev.forEach((x, i) => assert.ok(x > d.exp[i], `month ${i}: revenue sits right of expenses`));
  // The plot is the same width, mirrored: month i in Arabic is where month 5-i is in English, about the plot's centre.
  const mid = (Math.min(...d.months) + Math.max(...d.months)) / 2;
  assert.ok(Math.abs(mid - (Math.min(...ltr.months) + Math.max(...ltr.months)) / 2) < 50);
});

test('an amount keeps its minus sign in front in Arabic: SVG numbers are ltr runs, the hover text isolates them', () => {
  const d = draw('rtl');
  const profit = [...d.svg.matchAll(/<text[^>]*class="an-profit"[^>]*>([^<]*)<\/text>/g)];
  assert.equal(profit.length, 6);
  for (const m of profit) assert.match(m[0], /direction="ltr" unicode-bidi="isolate"/);
  assert.ok(profit.some((m) => m[1] === '-800.00'), 'the loss month');
  for (const m of d.svg.matchAll(/<text class="an-y"[^>]*>/g)) assert.match(m[0], /direction="ltr"/);
  // Each hover title wraps the amount in LRI … PDI (U+2066 … U+2069).
  const titles = [...d.svg.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]);
  assert.equal(titles.length, 12);
  for (const tl of titles) assert.match(tl, /: ⁦\d[\d.]*⁩$/);
  // Month names stay in the page's direction: no ltr override on them.
  for (const m of d.svg.matchAll(/<text class="an-month"[^>]*>/g)) assert.doesNotMatch(m[0], /direction=/);
});

// Every other drawing on the page (Dec 24): the same picture mirrored, and nothing outside its frame.
const KEY = (i) => { const d = new Date(2026, 6 + i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const MONTHS = [0, 1, 2, 3, 4, 5].map(KEY);
class Fixed extends Date { constructor(...a) { if (a.length) super(...a); else super(2026, 11, 15); } static now() { return +new Date(2026, 11, 15); } }
const chartNames = [...src.matchAll(/^function (render\w+)\(/gm)].map((m) => m[1]);
const mirrored = chartNames.filter((n) => /\bchartX\(/.test(fnSource(n)));

function drawAny(name, dir) {
  const el = { innerHTML: '' };
  const vals = [2, 5, 3, 8, 4, 6];
  const ctx = {
    Date: Fixed,
    document: { documentElement: { getAttribute: (k) => (k === 'dir' ? dir : null) } },
    $: () => el, t: (k) => k, escapeHtml: (s) => String(s), localeTag: () => 'en',
    fmtMoney: (n) => String(n), fmtPrice: (n) => String(n), currencySymbol: () => '$',
    printLog: [{ id: 'a' }], expenses: [], settings: {}, clients: [], wasteLog: [{}], machines: [{ id: 'm1', name: 'One' }, { id: 'm2', name: 'Two' }],
    localMonthStr: () => MONTHS[5], orderNetRevenueBase: () => 0, orderEarnedBase: () => 0, _countsForBusiness: () => true,
    KhaytCycleTime: { cycleTime: () => ({ months: MONTHS.map((key, i) => ({ key, avgDays: vals[i] })) }) },
    KhaytCashFlow: { cashFlow: () => ({ rows: MONTHS.map((month, i) => ({ month, collected: vals[i], paidOut: 1 + i })), totals: { anyMovement: true, undated: 0, undatedOut: 0 } }) },
    KhaytRatingTrend: { MIN_RATING: 1, MAX_RATING: 5, trend: () => ({ enough: true, responses: 6, average: 4, points: vals.map((v) => ({ average: 1 + v / 2 })) }) },
    KhaytForecast: { forecast: () => ({ method: 'trend', nextMonth: 5, trendPct: 1, history: MONTHS.map((label, i) => ({ label, revenue: vals[i] })), projection: [{ label: '2027-01', projected: 7 }] }) },
  };
  vm.createContext(ctx);
  vm.runInContext(src.match(/const _anFs = [\s\S]*?\n\};\n/)[0], ctx);
  vm.runInContext(fnSource('chartX'), ctx);
  vm.runInContext(fnSource(name), ctx);
  ctx[name]();
  const svg = el.innerHTML.slice(el.innerHTML.indexOf('<svg'));
  const width = +(svg.match(/<svg width="(\d+)"/) || svg.match(/viewBox="0 0 (\d+)/))[1];
  const rects = [...svg.matchAll(/<rect x="([-\d.]+)" y="[-\d.]+" width="([\d.]+)"/g)].map((m) => [+m[1], +m[2]]);
  const texts = [...svg.matchAll(/<text x="([-\d.]+)"[^>]*text-anchor="middle"[^>]*>([^<]*)</g)].map((m) => [+m[1], m[2]]);
  const dots = [...svg.matchAll(/<circle cx="([-\d.]+)"/g)].map((m) => [+m[1], 0]);
  return { width, rects: rects.concat(dots), texts };
}

for (const name of ['renderCycleTimeChart', 'renderCashFlowChart', 'renderNpsTrendChart', 'renderRevenueForecast']) {
  test(`${name}: in Arabic the English drawing mirrored, the oldest month on the right`, () => {
    const en = drawAny(name, 'ltr'), ar = drawAny(name, 'rtl');
    assert.ok(en.rects.length >= 6 && en.texts.length >= 6, 'something was drawn');
    assert.equal(ar.rects.length, en.rects.length);
    en.rects.forEach(([x, w], i) => assert.ok(Math.abs(ar.rects[i][0] - (en.width - x - w)) < 0.01, `bar ${i}`));
    en.texts.forEach(([x, word], i) => {
      assert.ok(Math.abs(ar.texts[i][0] - (en.width - x)) < 0.01, `text ${i}`);
      assert.equal(ar.texts[i][1], word);
    });
    for (const [x, w] of ar.rects) assert.ok(x >= 0 && x + w <= ar.width, 'inside the frame');
  });
}

test('no drawing on the page places its bars or points without looking at the direction', () => {
  const draws = chartNames.filter((n) => /<(rect|circle|polyline)/.test(fnSource(n)) && /<svg/.test(fnSource(n)));
  const blind = draws.filter((n) => !/chartX\(|=== 'rtl'|direction:ltr/.test(fnSource(n)));
  assert.deepEqual(blind, []);
  assert.ok(mirrored.length >= 7, mirrored.join(', '));
});
