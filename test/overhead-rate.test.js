'use strict';
/**
 * Overhead per print hour: the shop's monthly fixed costs, spread over the
 * hours it prints, as an OPT-IN cost line on a quote (lib/overhead-rate.js).
 *
 * Three kinds of test, because the bug this codebase keeps having is a correct
 * rule with no caller:
 *
 *   1. the rule — which costs, how many hours, and the guards;
 *   2. the money — `quoteTotal`, `newOrder`, `publicQuote` and the quote sheet,
 *      each with the line OFF (pinned unchanged) and ON;
 *   3. the callers — the Electron calculator's real `updateGrandTotal` and the
 *      real `logPrint`, run in a VM against a stubbed screen, so deleting the
 *      wiring fails here rather than passing a test of the helper alone.
 *
 * The Mac's callers are held by `OverheadTests` in the Swift package.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

require('../lib/depreciation.js');
require('../lib/pnl-report.js');
require('../lib/working-week.js');
const OH = require('../lib/overhead-rate.js');
const P = require('../lib/pricing.js');
const CC = require('../lib/calculator-cost.js');
const N = require('../lib/order-new.js');
const PQ = require('../lib/public-quote.js');
const QS = require('../lib/quote-sheet.js');
const SE = require('../lib/settings-edit.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const COSTS = [
  { id: 'a', name: 'Rent', amount: 1500 },
  { id: 'b', name: 'Internet', amount: 300 },
  { id: 'c', name: 'Fusion subscription', amount: 300 },
];
const SHOP = (over = {}) => ({ fixedCosts: COSTS, overheadPerHour: { enabled: true, monthlyHours: 500 }, ...over });

// ── 1. The rule ────────────────────────────────────────────────────────────

test('the rate is the monthly fixed costs over the shop\'s own monthly hours', () => {
  const r = OH.resolve({ settings: SHOP() });
  assert.equal(r.monthlyCost, 2100);
  assert.equal(r.hours, 500);
  assert.equal(r.source, 'shop');
  assert.equal(r.rate, 4.2);
  assert.equal(r.perHour, 4.2);
  assert.equal(r.reason, null);
  assert.equal(OH.perHour({ settings: SHOP() }), 4.2);
});

test('OFF — absent, or switched off — charges nothing, and still says what it would', () => {
  assert.equal(OH.perHour({ settings: { fixedCosts: COSTS } }), 0, 'every book written before this');
  const off = OH.resolve({ settings: SHOP({ overheadPerHour: { enabled: false, monthlyHours: 500 } }) });
  assert.equal(off.enabled, false);
  assert.equal(off.perHour, 0);
  assert.equal(off.rate, 4.2, 'the settings screen can show what turning it on would do');
  // Only a real `true` turns it on: a string from a hand-edited book is not consent.
  assert.equal(OH.perHour({ settings: SHOP({ overheadPerHour: { enabled: 'yes', monthlyHours: 500 } }) }), 0);
});

test('pay is left out — labour is its own line — and named', () => {
  const r = OH.resolve({ settings: SHOP({ fixedCosts: [...COSTS, { name: 'Staff salaries', amount: 4000 }, { name: 'رواتب', amount: 1000 }] }) });
  assert.equal(r.monthlyCost, 2100, 'the salaries are not spread over the print hours');
  assert.deepEqual(r.left.map((x) => x.name), ['Staff salaries', 'رواتب']);
  // The P&L's own words for pay, so the two cannot disagree.
  const Pnl = require('../lib/pnl-report.js');
  for (const row of r.left) assert.ok(Pnl.looksLikePayroll(row.name));
});

test('without a figure of its own, the hours come from the machines by the depreciation rule', () => {
  const settings = SHOP({ overheadPerHour: { enabled: true } });
  const machines = [
    { id: 'm1', targetHoursPerDay: 8 },                          // 8 × 365.25 ÷ 12 = 243.5
    { id: 'm2', depreciation: { price: 3000, monthlyHours: 200 } }, // typed on the machine
    { id: 'm3', targetHoursPerDay: 20, status: 'retired' },       // not printing any more
    { id: 'm4' },                                                 // nothing known: not counted
    { id: 'm5', targetHoursPerDay: 20, retiredAt: '2026-09-30' },  // retired by its date alone
  ];
  const r = OH.resolve({ settings, machines, orders: [], today: '2026-10-15' });
  assert.equal(r.source, 'machines');
  assert.equal(r.hours, 443.5);
  assert.equal(r.rate, Math.round(2100 / 443.5 * 10000) / 10000);
  // The SAME per-machine figure depreciation charges wear over — not a second rule.
  const D = require('../lib/depreciation.js');
  assert.equal(r.hours, D.hoursPerMonth(machines[0], {}) + D.hoursPerMonth(machines[1], {}));
});

test('a machine\'s measured recent hours count when it has nothing typed', () => {
  const orders = [];
  for (let d = 1; d <= 30; d++) {
    orders.push({ status: 'completed', machineId: 'm1', date: `2026-10-${String(d % 15 + 1).padStart(2, '0')}`, printTime: 10 });
  }
  const r = OH.resolve({ settings: SHOP({ overheadPerHour: { enabled: true } }), machines: [{ id: 'm1' }], orders, today: '2026-10-15' });
  // 300 hours in the last 90 days → 300 ÷ 90 × 30.4375.
  assert.equal(r.hours, Math.round(300 / 90 * 30.4375 * 100) / 100);
  assert.ok(r.rate > 0);
});

test('guards: no costs, no hours, too few hours — no rate rather than an absurd one, and why', () => {
  assert.equal(OH.resolve({ settings: SHOP({ fixedCosts: [] }) }).reason, 'no_costs');
  assert.equal(OH.resolve({ settings: SHOP({ fixedCosts: [{ name: 'Wages', amount: 900 }] }) }).reason, 'no_costs',
    'pay alone is nothing to spread');
  assert.equal(OH.resolve({ settings: SHOP({ overheadPerHour: { enabled: true } }) }).reason, 'no_hours');
  // One idle machine: depreciation floors measured hours at ten a month, which
  // would put 210 an hour of rent on the next quote.
  const idle = OH.resolve({
    settings: SHOP({ overheadPerHour: { enabled: true } }),
    machines: [{ id: 'm1' }],
    orders: [{ status: 'completed', machineId: 'm1', date: '2026-10-01', printTime: 2 }],
    today: '2026-10-15',
  });
  assert.equal(idle.hours, 10);
  assert.equal(idle.reason, 'few_hours');
  assert.equal(idle.rate, null);
  assert.equal(idle.perHour, 0);
  const typedFew = OH.resolve({ settings: SHOP({ overheadPerHour: { enabled: true, monthlyHours: 5 } }) });
  assert.equal(typedFew.reason, 'few_hours');
  assert.equal(OH.resolve({ settings: SHOP({ overheadPerHour: { enabled: true, monthlyHours: 20 } }) }).rate, 105);
});

test('clean: what a stored value means', () => {
  assert.deepEqual(OH.clean(undefined), { enabled: false, monthlyHours: 0 });
  assert.deepEqual(OH.clean('on'), { enabled: false, monthlyHours: 0 });
  assert.deepEqual(OH.clean({ enabled: true, monthlyHours: -4 }), { enabled: true, monthlyHours: 0 });
  assert.deepEqual(OH.clean({ enabled: true, monthlyHours: 'abc' }), { enabled: true, monthlyHours: 0 });
  assert.deepEqual(OH.clean({ enabled: true, monthlyHours: 1e12 }), { enabled: true, monthlyHours: OH.MAX_MONTHLY_HOURS });
});

test('settings-edit: a form carrying the line saves it cleaned, one that does not keeps it', () => {
  const stored = { fixedCosts: COSTS, overheadPerHour: { enabled: true, monthlyHours: 300 } };
  const kept = SE.apply(stored, { phone: '0500' }, { year: 2026 });
  assert.deepEqual(kept.overheadPerHour, { enabled: true, monthlyHours: 300 });
  const turned = SE.apply(stored, { overheadPerHour: { enabled: false, monthlyHours: '-3' } }, { year: 2026 });
  assert.deepEqual(turned.overheadPerHour, { enabled: false, monthlyHours: 0 });
});

// ── 2. The money ───────────────────────────────────────────────────────────

test('quoteTotal: absent or zero overhead is the original arithmetic, to the last digit', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 2000; i++) {
    const input = {
      baseCost: rnd() * 500, margin: rnd() * 120, discountPct: rnd() * 30,
      rushEnabled: rnd() > 0.5, rushPct: 25, shippingCost: rnd() * 40,
      extraLines: rnd() > 0.5 ? [{ amount: rnd() * 20 }, { pct: rnd() * 8 }] : [],
      agreedAmount: rnd() > 0.7 ? rnd() * 100 : 0,
      priceRound: rnd() > 0.8 ? { step: 5, mode: 'nearest' } : null,
    };
    const before = P.quoteTotal(input);
    const zeroRate = P.quoteTotal({ ...input, overheadPerHour: 0, printHours: rnd() * 30 });
    const zeroHours = P.quoteTotal({ ...input, overheadPerHour: rnd() * 10, printHours: 0 });
    for (const after of [zeroRate, zeroHours]) {
      assert.equal(after.total, before.total);
      assert.equal(after.priceBeforeDiscount, before.priceBeforeDiscount);
      assert.equal(after.overhead, 0);
    }
  }
});

test('quoteTotal: ON, the overhead is a cost under the margin', () => {
  const q = P.quoteTotal({ baseCost: 100, margin: 50, overheadPerHour: 4.2, printHours: 10 });
  assert.equal(q.overhead, 42);
  assert.equal(q.priceBeforeDiscount, (100 + 42) * 1.5);
  assert.equal(q.total, 213);
  // A price tier replaces cost-plus-margin altogether: the overhead is still
  // reported as the cost it is, and does not move a fixed price.
  const tier = P.quoteTotal({ baseCost: 100, qty: 2, margin: 50, priceTier: { pricePerUnit: 80 }, overheadPerHour: 4.2, printHours: 10 });
  assert.equal(tier.total, 160);
  assert.equal(tier.overhead, 42);
  // Garbage is nothing, never Infinity.
  assert.equal(P.quoteTotal({ baseCost: 10, overheadPerHour: Infinity, printHours: 3 }).total, 10);
  assert.equal(P.quoteTotal({ baseCost: 10, overheadPerHour: -4, printHours: 3 }).total, 10);
});

const NOW = new Date('2026-10-15T09:00:00Z');
const TOKENS = { tracking: new Uint8Array(16).fill(1), quoteApproval: new Uint8Array(16).fill(2), id: new Uint8Array(4) };
const PART = (over = {}) => ({ name: 'Bracket', printWeight: 40, printTime: 3, qty: 2, unitCost: 20, baseCost: 40, ...over });
const job = (input) => N.newOrder({ parts: [PART()], margin: 50, ...input },
  { settings: { invNumNext: 1 }, orders: [], now: NOW, tokens: TOKENS });

test('newOrder: OFF, the record is the record it always was', () => {
  const plain = job({});
  const zero = job({ overheadPerHour: 0 });
  assert.deepEqual(zero, plain);
  assert.equal('overheadCost' in plain, false, 'no new key on a job without the line');
  assert.equal(plain.price, 60);
});

test('newOrder: ON, the price carries it, the record says so, the parts\' cost does not', () => {
  const on = job({ overheadPerHour: 4.2 });
  // 3 h × 2 pieces × 4.2 = 25.2, marked up 50% with the parts' 40.
  assert.equal(on.overheadCost, 25.2);
  assert.equal(on.price, +((40 + 25.2) * 1.5).toFixed(2));
  assert.equal(on.parts[0].baseCost, 40, 'the P&L counts fixed costs once, so the part cost stays pure');
  // An agreed part carries its agreed price and no overhead.
  const agreed = N.newOrder({ parts: [PART({ agreedPrice: 30 }), PART({ printTime: 1, qty: 1, baseCost: 10 })], margin: 0, overheadPerHour: 5 },
    { settings: {}, orders: [], now: NOW, tokens: TOKENS });
  assert.equal(N.overheadHours(agreed.parts), 1);
  assert.equal(agreed.overheadCost, 5);
  assert.equal(agreed.price, 30 * 2 + 10 + 5);
});

test('newOrder: a job taken from a catalogue product carries no overhead (alpha.74 review S4)', () => {
  // The product has one price: product-pricing, the storefront feed and a
  // shelf sale price it without the line, so the job taken from it must too.
  const fromProduct = job({ overheadPerHour: 4.2, productId: 'PRD-1' });
  const plain = job({ productId: 'PRD-1' });
  assert.equal(fromProduct.price, plain.price);
  assert.equal('overheadCost' in fromProduct, false);
  assert.equal(N.overheadHours([PART()], { productId: 'PRD-1' }), 0);
  assert.equal(N.overheadHours([PART()], {}), 6, 'no product: 3 h × 2 pieces');
  assert.equal(N.overheadHours([PART()]), 6, 'the one-argument call is unchanged');
});

test('newOrder: a typed price records no overhead it was never priced to carry (N1)', () => {
  const typed = job({ overheadPerHour: 4.2, priceOverride: 99 });
  assert.equal(typed.price, 99);
  assert.equal(typed.priceSource, 'override');
  assert.equal('overheadCost' in typed, false);
  // A rounded price still carries it: rounding moves the figure, not its makeup.
  const rounded = job({ overheadPerHour: 4.2, priceRound: { step: 5, mode: 'up' } });
  assert.equal(rounded.overheadCost, 25.2);
});

const PRESET = { id: 'P1', wearRate: 0.75, powerDraw: 150, elecRate: 0.18, laborRate: 90, failureRate: 10, prepTime: 0.25, postTime: 0.5 };
const SLICED = { exact: true, source: 'slicer', printTimeMins: 180, filamentGrams: 40 };
const book = (settingsOver = {}, more = {}) => ({
  settings: {
    currency: 'SAR', fixedCosts: COSTS,
    lanApi: { intakeQuote: { enabled: true, presetId: 'P1', spoolCost: 90, spoolWeight: 1000, marginPct: 40 } },
    ...settingsOver,
  },
  printers: [PRESET], inventory: [], printLog: [], machines: [{ id: 'm1', targetHoursPerDay: 8 }],
  ...more,
});
const deps = { computePartBaseCost: CC.computePartBaseCost, quoteTotal: P.quoteTotal };

test('publicQuote: OFF is the price it always was; ON a stranger is quoted the shop\'s overhead too', () => {
  const off = PQ.publicQuote({ intake: SLICED, store: book(), deps, qty: 2, today: '2026-10-15' });
  const before = PQ.publicQuote({ intake: SLICED, store: book({ fixedCosts: [] }), deps, qty: 2, today: '2026-10-15' });
  assert.equal(off.price, before.price, 'fixed costs alone, with the line off, change nothing');
  const on = PQ.publicQuote({ intake: SLICED, store: book({ overheadPerHour: { enabled: true, monthlyHours: 500 } }), deps, qty: 2, today: '2026-10-15' });
  // 3 h × 2 pieces × 4.2 = 25.2 of cost, marked up 40%.
  assert.equal(on.price, Math.round((off.price + 25.2 * 1.4) * 100) / 100);
  // From the machines when the shop typed no hours.
  const derived = PQ.publicQuote({ intake: SLICED, store: book({ overheadPerHour: { enabled: true } }), deps, qty: 1, today: '2026-10-15' });
  const offOne = PQ.publicQuote({ intake: SLICED, store: book(), deps, qty: 1, today: '2026-10-15' });
  assert.ok(derived.price > offOne.price);
});

test('quote sheet: the storefront\'s price equals the shop\'s, overhead and all — and a sheet without it is unchanged', () => {
  const estimatorOpts = {};
  const now = new Date('2026-10-15T10:00:00');
  const onBook = book({ overheadPerHour: { enabled: true, monthlyHours: 500 } });
  const sheet = QS.build(onBook, { now, staleAfterHours: 168, estimatorOpts });
  assert.equal(sheet.overheadPerHour, 4.2);
  const rebuilt = QS.toStore(JSON.parse(JSON.stringify(sheet)));
  const fromBook = PQ.publicQuote({ intake: SLICED, store: onBook, deps, qty: 3, today: '2026-10-15' });
  const fromSheet = PQ.publicQuote({ intake: SLICED, store: rebuilt, deps, qty: 3 });
  assert.equal(fromSheet.price, fromBook.price);
  const offSheet = QS.build(book(), { now, staleAfterHours: 168, estimatorOpts });
  assert.equal('overheadPerHour' in offSheet, false, 'a sheet from any other book is the sheet it was');
});

// ── 3. The callers ─────────────────────────────────────────────────────────

/** A top-level `function name(` out of a file, braces counted. */
function fnSource(file, name) {
  const src = read(file);
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in ${file}`);
  let depth = 0;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

/** The calculator screen, stubbed: every control a value, every output a sink. */
function calculatorContext(settings, form, extra = {}) {
  const els = {};
  const el = (id) => (els[id] = els[id] || {
    value: form[id] !== undefined ? String(form[id]) : '', checked: false, textContent: '', innerHTML: '',
    style: {}, getAttribute: () => 'polite', setAttribute() {}, querySelector: () => null,
  });
  const ctx = {
    settings, machines: [], printLog: [], currentBuild: [], currentPriceTiers: [], currentExtraLines: [],
    currentExtraMaterials: [], currentComponents: [], currentAssemblyQty: 1, consumables: [], lastQuote: null, overheadCache: null,
    $: (sel) => el(sel.replace(/^#/, '')),
    document: { getElementById: (id) => el(id), querySelector: () => null, querySelectorAll: () => [] },
    window: {},
    populateCalcCurrency() {}, applyPartExtras: (p) => p, formHasPendingPart: () => false,
    computePartBreakdown: CC.computePartBreakdown,
    num: (v, f = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : f; },
    clampPositive: (v) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.max(0, n) : 0; },
    fmtMoney: (n) => (+n).toFixed(2), escapeHtml: (s) => String(s), t: (k) => k,
    localDateStr: () => '2026-10-15',
    KhaytPricing: P, KhaytPrintRates: require('../lib/print-rates.js'), currentColourLines: [], inventory: [], KhaytOrderNew: N, KhaytOverheadRate: OH, KhaytPartFromPrintFile: require('../lib/part-from-print-file.js'),
    ...extra,
  };
  vm.createContext(ctx);
  vm.runInContext(fnSource('renderer/build.js', 'clearOverheadCache'), ctx);
  vm.runInContext(fnSource('renderer/build.js', 'shopOverheadPerHour'), ctx);
  for (const f of ['editingOnce', 'formPartMarked', 'formPerLine', 'formPart', 'uncostedInForm', 'filamentPriceBlank', 'unknownFilamentInForm', 'noCostText', 'uncostedInCart', 'updateGrandTotal']) vm.runInContext(fnSource('renderer/build.js', f), ctx);
  vm.runInContext(fnSource('renderer/app-helpers.js', 'marginToneOf'), ctx);
  return { ctx, els };
}

const FORM = {
  spoolCost: 90, spoolWeight: 1000, printWeight: 40, printTime: 3, wearRate: 0, powerDraw: 0, elecRate: 0,
  prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0, partQty: 2, margin: 50, discountPct: 0, shippingCost: 0,
};

test('the Electron calculator\'s real updateGrandTotal: OFF unchanged, ON charges the overhead and shows the chip', () => {
  const off = calculatorContext({ fixedCosts: COSTS, mode: 'professional' }, FORM);
  off.ctx.updateGrandTotal();
  // 40 g × 0.09 = 3.6 a piece, × 2, + 50%.
  const r2 = (n) => Math.round(n * 100) / 100;
  assert.equal(r2(off.ctx.lastQuote.total), 10.8);
  assert.equal(off.ctx.lastQuote.overhead, 0);
  assert.doesNotMatch(off.els.costBreakdown.innerHTML, /calc\.bd\.overhead/);

  const on = calculatorContext(SHOP({ mode: 'professional' }), FORM);
  on.ctx.updateGrandTotal();
  // 3 h × 2 pieces × 4.2 = 25.2 on top of 7.2 of material, + 50%.
  assert.equal(r2(on.ctx.lastQuote.overhead), 25.2);
  assert.equal(r2(on.ctx.lastQuote.total), r2((7.2 + 25.2) * 1.5));
  assert.match(on.els.costBreakdown.innerHTML, /calc\.bd\.overhead/);
  // The part's own price line moves with it (per piece, × qty).
  assert.equal(on.els.partLivePrice.textContent, (((3.6 + 12.6) * 1.5) * 2).toFixed(2));
  // The margin shown is measured after the overhead: 1 − 32.4 ÷ 48.6.
  assert.match(on.els.marginWarning.innerHTML, /33% margin/);
});

test('the Electron calculator charges no overhead on a job taken from a catalogue product (S4)', () => {
  const r2 = (n) => Math.round(n * 100) / 100;
  const fromProduct = calculatorContext(SHOP({ mode: 'professional' }), FORM, { currentBuildFromProductId: 'PRD-1' });
  fromProduct.ctx.updateGrandTotal();
  assert.equal(fromProduct.ctx.lastQuote.overhead, 0);
  assert.equal(r2(fromProduct.ctx.lastQuote.total), 10.8, 'the price the product has everywhere else');
  assert.doesNotMatch(fromProduct.els.costBreakdown.innerHTML, /calc\.bd\.overhead/);
});

test('the Electron calculator\'s real logPrint hands the job the rate the screen showed', async () => {
  const STOP = new Error('captured');
  let captured = null;
  const { ctx } = calculatorContext(SHOP({ mode: 'professional' }), FORM);
  Object.assign(ctx, {
    currentBuild: [PART()], currentClientId: null, currentBuildFromProductId: null,
    addPart() {}, crypto: { getRandomValues: (b) => b },
    NewOrderRules: () => ({ TOKEN_BYTES: 16, newOrder: (input) => { captured = input; throw STOP; } }),
  });
  // logPrint takes its numbers from main first (#3166 review), so it is async.
  // The body is logPrintOnce (logPrint is its one-at-a-time guard, #3178 review 5).
  const src = fnSource('renderer/order-flows.js', 'logPrintOnce');
  // Save reads a Duplicate's carried notes through copyCarryFor (#3373); none held here.
  ctx.pendingCopyCarry = null;
  ctx.freeReprintInCart = () => false; // no reprint in the cart
  vm.runInContext(fnSource('renderer/order-flows.js', 'copyCarryFor') + '\n'
    + (src.startsWith('async ') ? src : 'async ' + src) + '\nglobalThis.logPrint = logPrintOnce;', ctx);
  await assert.rejects(() => ctx.logPrint(false), (e) => e === STOP);
  assert.equal(captured.overheadPerHour, 4.2);
  // And 0 for a shop that has not turned it on.
  ctx.settings = { fixedCosts: COSTS, mode: 'professional' };
  await assert.rejects(() => ctx.logPrint(false), (e) => e === STOP);
  assert.equal(captured.overheadPerHour, 0);
});

test('every way a quote is computed is wired to the line (and the lib is loaded where it runs)', () => {
  for (const page of ['renderer/index.html', 'renderer/bedready.html']) {
    assert.match(read(page), /<script src="\.\.\/lib\/overhead-rate\.js"><\/script>/, page);
  }
  assert.match(read('mac/KhaytCore/Sources/KhaytCore/KhaytEngine.swift'), /^\s+"overhead-rate",$/m);
  // The LAN server prices strangers through publicQuote, which resolves the
  // rate itself; it must hand over the WHOLE store (machines and log in it).
  assert.match(read('lib/lan-server.js'), /const store = STORE\(\) \|\| \{\};\n\s+const quote = publicQuote\(\{\n\s+intake: read,\n\s+store,/);
});

test('the Electron settings card shows the rate and where it comes from, from the real functions', () => {
  const ctx = {
    settings: SHOP({ fixedCosts: [...COSTS, { name: 'Staff wages', amount: 3000 }] }),
    machines: [], printLog: [], KhaytOverheadRate: OH,
    localDateStr: () => '2026-10-15',
    fmtPrice: (n) => `${(+n).toFixed(2)} SAR`,
    fmtCount: (n) => (+n).toLocaleString('en-US'),
    escapeHtml: (s) => String(s),
    t: (k, vars) => (vars ? `${k}${JSON.stringify(vars)}` : k),
    // settings.js builds markup with the html`` tag (#128).
    html: require('../lib/html-tag.js').html,
    rawHtml: require('../lib/html-tag.js').rawHtml,
  };
  vm.createContext(ctx);
  for (const name of ['overheadResolved', 'overheadExplanation', 'overheadSettingsHtml']) {
    vm.runInContext(fnSource('renderer/settings.js', name), ctx);
  }
  // The stand-in t() returns JSON, whose quotes the tag escapes: read them back as text.
  const html = String(ctx.overheadSettingsHtml()).replace(/&quot;/g, '"');
  assert.match(html, /id="ohEnabled" checked/);
  assert.match(html, /value="500"/);
  assert.match(html, /set\.overhead_rate\{"rate":"4\.20 SAR","cost":"2100\.00 SAR","hours":"500"\} · set\.overhead_src_shop/);
  assert.match(html, /set\.overhead_left\{"names":"Staff wages"\}/);
  ctx.settings = SHOP({ overheadPerHour: { enabled: false, monthlyHours: 5 } });
  const few = String(ctx.overheadSettingsHtml()).replace(/&quot;/g, '"');
  assert.doesNotMatch(few, /id="ohEnabled" checked/);
  assert.match(few, /set\.overhead_few_hours\{"min":20,"hours":"5"\}/);
  // And the card is drawn by the fixed-costs section, which Settings renders.
  assert.match(fnSource('renderer/settings.js', 'renderFixedCostSettings'), /\$\{overheadSettingsHtml\(\)\}`;\n\s+wireOverheadSettings\(el\);/);
});

test('a copied part with no cost: the screen shows no price, until one is typed', () => {
  const cart = [PART({ baseCost: 10 }), { name: 'Lantern', printFileId: 'PF1', uncosted: true }];
  const { ctx, els } = calculatorContext({ mode: 'professional' }, FORM, { currentBuild: cart });
  ctx.updateGrandTotal();
  assert.deepEqual([els.finalPrice.textContent, els.calcNoCostLine.textContent, els.marginWarning.style.display], ['—', 'calc.no_part_cost', 'none']);
  els.priceOverride.value = '90';
  ctx.updateGrandTotal();
  assert.deepEqual([els.finalPrice.textContent, els.calcNoCostLine.style.display], ['90.00', 'none']);
});

test('a price-tier part carries no overhead — on screen, in the cart, and in the saved job', () => {
  const tiers = [{ minQty: 2, pricePerUnit: 30 }];
  // The live part, alone: the tier is the price, and no overhead line is drawn.
  const live = calculatorContext(SHOP({ mode: 'professional' }), FORM, { currentPriceTiers: tiers });
  live.ctx.updateGrandTotal();
  assert.equal(live.ctx.lastQuote.total, 60);
  assert.equal(live.ctx.lastQuote.overhead, 0);
  assert.doesNotMatch(live.els.costBreakdown.innerHTML, /calc\.bd\.overhead/);

  // The same part PENDING beside a cart: its hours are not added.
  const cartPart = PART({ printTime: 1, qty: 1, baseCost: 10 });
  const pending = calculatorContext(SHOP({ mode: 'professional' }), FORM, {
    currentPriceTiers: tiers, currentBuild: [cartPart], formHasPendingPart: () => true,
  });
  pending.ctx.updateGrandTotal();
  assert.equal(Math.round(pending.ctx.lastQuote.overhead * 100) / 100, 4.2, 'only the cart part\'s one hour');

  // And once it is IN the cart (stored with its tiers, at the tier price
  // backed out to a cost), the job counts the same hours the screen did.
  const tiered = PART({ printTime: 3, qty: 2, baseCost: 40, priceTiers: tiers });
  assert.equal(N.overheadHours([tiered, cartPart]), 1);
  const saved = N.newOrder({ parts: [tiered, cartPart], margin: 50, overheadPerHour: 4.2 },
    { settings: {}, orders: [], now: NOW, tokens: TOKENS });
  assert.equal(saved.overheadCost, 4.2);
  assert.equal(saved.price, +((40 + 10 + 4.2) * 1.5).toFixed(2));
  // A tier the quantity has not reached is not a price, so the hours count.
  assert.equal(N.overheadHours([PART({ printTime: 3, qty: 1, priceTiers: tiers })]), 3);
});

test('the calculator works the rate out once, not per keystroke, and again when the book changes', () => {
  let calls = 0;
  const counting = { ...OH, perHour: (c) => { calls++; return OH.perHour(c); } };
  const { ctx } = calculatorContext(SHOP({ mode: 'professional' }), FORM, { KhaytOverheadRate: counting });
  for (let i = 0; i < 25; i++) ctx.updateGrandTotal();
  assert.equal(calls, 1, 'twenty-five keystrokes, one walk of the log');
  ctx.clearOverheadCache();
  ctx.updateGrandTotal();
  assert.equal(calls, 2, 'cleared on a save, worked out again');
  // A machine added, a job logged, a fixed cost changed: each moves the key.
  ctx.machines.push({ id: 'm9', targetHoursPerDay: 8 });
  ctx.updateGrandTotal();
  ctx.printLog.push({ status: 'completed' });
  ctx.updateGrandTotal();
  ctx.settings.fixedCosts = [...COSTS, { name: 'Insurance', amount: 100 }];
  ctx.updateGrandTotal();
  assert.equal(calls, 5);
  // Off: not worked out at all.
  ctx.settings.overheadPerHour = { enabled: false, monthlyHours: 500 };
  ctx.updateGrandTotal();
  assert.equal(calls, 5);
});

test('every save that changes the rate clears the calculator\'s copy', () => {
  assert.match(fnSource('renderer/settings.js', 'wireOverheadSettings'), /clearOverheadCache\(\);\n\s+saveAll\(\);/);
  // Every new job (the calculator's Log and the New Job sheet) is recorded by
  // recordNewJob, and logPrint goes through it.
  assert.match(fnSource('renderer/order-flows.js', 'logPrintOnce'), /recordNewJob\(entry, asQuote/);
  assert.match(fnSource('renderer/order-flows.js', 'recordNewJob'),
    /printLog\.unshift\(entry\);\n[^\n]*\n\s+if \(typeof clearOverheadCache === 'function'\) clearOverheadCache\(\);/);
  assert.match(fnSource('renderer/machines.js', 'deleteMachine'), /clearOverheadCache\(\)/);
  assert.match(read('renderer/machines.js'),
    /else machines\.push\(draft\);\n(?:\s+\/\/[^\n]*\n)+\s+if \(typeof clearOverheadCache === 'function'\) clearOverheadCache\(\);\n\s+saveAll\(\);/);
});
