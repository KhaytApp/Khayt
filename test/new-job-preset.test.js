'use strict';
/** "Use for new jobs": one preset prices new jobs, copies and Recalculate (Figma 419:151). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'calculator-cost', 'order-new', 'part-from-print-file', 'spool-edit']) require(`../lib/${f}.js`);
const PR = require('../lib/print-rates.js');
const { pick, mark, tidy, copies } = require('./fixtures/new-job-preset-vectors.json');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

for (const c of pick) test(`pick: ${c.why}`, () => assert.equal((PR.newJobPreset(c.presets) || { id: null }).id, c.want));
for (const c of mark) test(`mark: ${c.why}`, () => {
  const before = JSON.stringify(c.presets);
  assert.deepEqual(PR.markNewJobs(c.presets, c.id, c.now), c.want);
  assert.equal(JSON.stringify(c.presets), before);   // the caller's rows are not touched
});
for (const c of tidy) test(`after a merge: ${c.why}`, () => assert.deepEqual(PR.tidyNewJobs(c.presets), c.want));
for (const c of copies) test(`copy: ${c.why}`, () => {
  const p = PR.forCopy(c.part, { settings: c.settings, preset: PR.newJobPreset(c.presets) });
  assert.deepEqual(Object.fromEntries(Object.keys(PR.DEFAULTS).map((k) => [k, p[k]])), c.want);
});

// ── the desktop ───────────────────────────────────────────────────────────
const build = src('renderer/build.js');
const fn = (name) => build.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n}\\n`))[0];
const FIELDS = Object.keys(PR.DEFAULTS);
function desk(printers, stored) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { value: '', style: {}, checked: false, hidden: true, innerHTML: '', dataset: {} });
  for (const k of FIELDS) el(k).value = String(PR.DEFAULTS[k]);
  const box = { ...(stored === undefined ? {} : { 'khayt.newJobPreset': JSON.stringify(stored) }) }, said = [];
  let saves = 0;
  const ctx = vm.createContext({ KhaytPrintRates: PR, settings: {}, printers, currentBuild: [], $: (s) => el(s.slice(1)), escapeHtml: String,
    t: (k, v) => k + (v ? ':' + v.name + (v.old === undefined ? '' : '<' + v.old) : ''), shopRateDefaults: () => PR.defaultsFor({}), updateGrandTotal() {}, formHasPendingPart: () => +el('printWeight').value > 0,
    toast: (m) => said.push(m), confirmModal: async (m) => { said.push(m); return true; }, saveAll: () => { saves++; }, Date,
    localStorage: { getItem: (k) => (k in box ? box[k] : null), setItem: (k, v) => { box[k] = v; }, removeItem: (k) => { delete box[k]; } } });
  vm.runInContext(['newJobPresetRow', 'newJobRates', 'followNewJobPreset', 'renderPrinterPresets', 'rememberNewJobPreset', 'newJobPresetNews', 'newJobPresetsMerged', 'toggleNewJobPreset', 'updateDeletePresetBtn', 'applyPreset', 'takeNewJobRates', 'pickPreset', 'deleteCurrentPreset'].map(fn).join('\n')
    + `\nconst NEW_JOBS_KEY = 'khayt.newJobPreset'; let calcFollows = null, shownPreset = ''; const typedRates = new Map(); const RATE_FIELDS = ${JSON.stringify(FIELDS)};`, ctx);
  return { ctx, el, box, said, saves: () => saves };
}
const rows = () => [{ id: 'A', name: 'Workshop', laborRate: 40 }, { id: 'B', name: 'Resin', laborRate: 60 }];
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const withMark = (list, id, at) => list.map((p) => (p.id === id ? { ...p, newJobsAt: at } : p));

test('the switch marks the chosen preset, shows it in the list, and saves', () => {
  const d = desk(rows());
  d.el('printerPreset').value = 'A';
  d.ctx.toggleNewJobPreset(true);
  assert.equal(PR.newJobPreset(d.ctx.printers).id, 'A');
  assert.match(d.el('printerPreset').innerHTML, /calc\.new_jobs_option:Workshop/);
  assert.deepEqual([d.el('newJobsRow').hidden, d.el('newJobsSwitch').checked, d.saves()], [false, true, 1]);
  d.ctx.toggleNewJobPreset(false);
  assert.equal(PR.newJobPreset(d.ctx.printers), null);
  assert.deepEqual(d.said, []);   // done here: nothing to announce
});

test('deleted on another computer: said once here', () => {
  const d = desk(rows(), { id: 'C', name: 'Old one' });
  d.ctx.renderPrinterPresets();
  d.ctx.renderPrinterPresets();
  assert.deepEqual(d.said, ['calc.new_jobs_gone:Old one']);
});

test('the mark lost to an edit made elsewhere before it arrived: said once here, through the real merge', () => {
  const S = require('../lib/sync.js');
  const mine = { ...rows()[0], newJobsAt: ago(5), rev: 2 };
  const book = { printers: [mine, rows()[1]] };
  S.applyDeltas(book, { deltas: [{ collection: 'printers', record: { ...rows()[0], laborRate: 45, rev: 3 } }], tombstones: [] }, {});
  assert.equal(book.printers.find((p) => p.id === 'A').newJobsAt, undefined);
  const d = desk(book.printers, { id: 'A', name: 'Workshop' });
  d.ctx.newJobPresetsMerged();
  d.ctx.newJobPresetsMerged();
  assert.deepEqual(d.said, ['calc.new_jobs_gone:Workshop']);
});

test('two computers marked different ones: the older mark goes, and the change is said once with both names', () => {
  const d = desk(withMark(withMark(rows(), 'A', ago(10)), 'B', ago(5)), { id: 'A', name: 'Workshop' });
  d.ctx.newJobPresetsMerged();
  d.ctx.newJobPresetsMerged();
  assert.deepEqual(d.said, ['calc.new_jobs_changed:Resin<Workshop']);
  assert.deepEqual(d.ctx.printers.filter((p) => 'newJobsAt' in p).map((p) => p.id), ['B']);
});

test('marked elsewhere for the first time: said against Khayt\'s defaults; renamed: nothing to say', () => {
  const d = desk(withMark(rows(), 'A', ago(1)));
  d.ctx.renderPrinterPresets();
  assert.deepEqual(d.said, ['calc.new_jobs_changed:Workshop<js.khayt_rates']);
  d.ctx.printers = d.ctx.printers.map((p) => ({ ...p, name: p.name + ' 2' }));
  d.ctx.renderPrinterPresets();
  assert.equal(d.said.length, 1);
});

test('deleting the marked preset leaves no mark at all, as the question says', async () => {
  const d = desk(withMark(withMark(rows(), 'A', ago(10)), 'B', ago(5)));
  d.ctx.rememberNewJobPreset(d.ctx.printers[1]);
  d.el('printerPreset').value = 'B';
  await d.ctx.deleteCurrentPreset();
  assert.match(d.said[0], /calc\.new_jobs_delete/);
  assert.ok(!d.said.some((m) => /gone|changed/.test(m)));
  assert.deepEqual(d.ctx.printers, [rows()[0]]);
});

test('the calculator opens on the marked preset, and takes a change while nothing is being worked on', () => {
  const d = desk(withMark(rows(), 'A', ago(10)));
  d.ctx.followNewJobPreset();
  assert.deepEqual([d.el('printerPreset').value, +d.el('laborRate').value, +d.el('wearRate').value], ['A', 40, PR.DEFAULTS.wearRate]);
  d.ctx.printers = d.ctx.printers.map((p) => (p.id === 'A' ? { ...p, laborRate: 55 } : p));   // edited on another computer
  d.ctx.followNewJobPreset();
  assert.equal(+d.el('laborRate').value, 55);
  d.ctx.printers = withMark(rows(), 'B', ago(1));
  d.ctx.followNewJobPreset();
  assert.deepEqual([d.el('printerPreset').value, +d.el('laborRate').value], ['B', 60]);
  d.ctx.printers = rows();
  d.ctx.followNewJobPreset();
  assert.deepEqual([d.el('printerPreset').value, +d.el('laborRate').value, d.el('newJobsStale').hidden], ['', PR.DEFAULTS.laborRate, true]);
});

test('with work in the calculator it stays, and a line says so; another preset picked by hand is left alone', () => {
  for (const busy of [(d) => { d.ctx.currentBuild.push({}); }, (d) => { d.el('printWeight').value = '20'; }, (d) => { d.el('laborRate').value = '41'; }]) {
    const d = desk(withMark(rows(), 'A', ago(10)));
    d.ctx.followNewJobPreset();
    busy(d);
    const labour = d.el('laborRate').value;
    d.ctx.printers = withMark(rows(), 'B', ago(1));
    d.ctx.followNewJobPreset();
    assert.deepEqual([d.el('printerPreset').value, d.el('laborRate').value, d.el('newJobsStale').hidden], ['A', labour, false]);
  }
  const d = desk(withMark(rows(), 'A', ago(10)));
  d.ctx.followNewJobPreset();
  d.el('printerPreset').value = 'B';
  d.ctx.printers = d.ctx.printers.map((p) => (p.id === 'A' ? { ...p, laborRate: 55 } : p));
  d.ctx.followNewJobPreset();
  assert.deepEqual([d.el('printerPreset').value, d.el('newJobsStale').hidden], ['B', true]);
});

// ── jobs from products and stores ─────────────────────────────────────────
const vase = { id: 'P1', name: 'Vase', price: 0, parts: [{ name: 'Body', printWeight: 50, printTime: 2, spoolCost: 80, spoolWeight: 1000, qty: 1, laborRate: 0 }] };
test('a job from a product: its missing rates from the marked preset, what it says stays, the catalogue does not move', () => {
  const PP = require('../lib/product-pricing.js'), J = require('../lib/store-order-job.js');
  const marked = withMark([{ id: 'A', name: 'Workshop', laborRate: 40, wearRate: 3 }], 'A', ago(1));
  const part = (printers) => J.build({ lines: [{ name: 'Vase', qty: 1, productId: 'P1' }], allFromShelf: true }, { products: [vase], settings: {}, printers }, 'X').parts[0];
  assert.deepEqual([part(marked).wearRate, part(marked).laborRate], [3, 0]);
  assert.deepEqual(part(rows()), part(undefined));
  assert.ok(part(marked).baseCost > part([]).baseCost);
  const own = { ...vase, rates: { prepTime: 1 } };
  assert.ok(PP.productJobParts(own, { units: 1, preset: marked[0] }).labourCost < PP.productJobParts(own, { units: 1 }).labourCost);
  assert.equal(PP.priceProduct(own, { preset: marked[0] }).price, PP.priceProduct(own, {}).price);
});

test('a store order with prices keeps them; only a line nobody priced follows the rates', () => {
  const J = require('../lib/store-order-job.js');
  const ask = (unitPrice, printers) => J.askingPrice({ lines: [{ name: 'Vase', qty: 1, productId: 'P1', ...(unitPrice ? { unitPrice } : {}) }] }, {}, { products: [{ ...vase, price: undefined }], settings: {}, printers }, (c) => +(c * 2).toFixed(2)).price;
  const marked = withMark([{ id: 'A', name: 'Workshop', wearRate: 9 }], 'A', ago(1));
  assert.equal(ask(70, marked), 70);
  assert.ok(ask(0, marked) > ask(0, []));
});

test('the slicer\'s price: a named preset wins; none, or one that is gone, takes the marked one and names it', () => {
  const C = require('../lib/connector-price.js');
  const ctx = { settings: { currency: 'SAR' }, inventory: [{ id: 'S', type: 'PLA', material: 'PLA', cost: 80, weight: 1000, spoolWeight: 1000, color: '#ffffff' }], printers: withMark(rows(), 'A', ago(1)) };
  const price = (preset) => C.priceSlice({ qty: 1, timeSec: 7200, filaments: [{ type: 'PLA', colour: '#ffffff', grams: 40 }], printer: { preset } }, ctx);
  assert.equal(price('Resin').preset, undefined);
  assert.equal(price('').preset, 'Workshop');
  assert.deepEqual(price('Sold printer'), price(''));
  assert.notEqual(price('Resin').total, price('').total);
});

test('marking a preset never puts prices on a public quote form or sheet: only its own preset does', () => {
  const PQ = require('../lib/public-quote.js'), QS = require('../lib/quote-sheet.js');
  const book = (presetId) => ({ settings: { currency: 'SAR', lanApi: { intakeQuote: { enabled: true, spoolCost: 80, spoolWeight: 1000, ...(presetId ? { presetId } : {}) } } }, printers: withMark(rows(), 'A', ago(1)), inventory: [] });
  const ask = (store) => PQ.publicQuote({ intake: { exact: true, printTimeMins: 60, filamentGrams: 20 }, store, deps: { computePartBaseCost: () => 5, quoteTotal: () => ({ total: 9 }) } });
  for (const b of [book(), book('gone')]) {
    assert.equal(QS.build(b, {}), null);
    assert.equal(ask(b).ok, false);
  }
  assert.equal(ask(book('B')).ok, true, 'with its own preset the same call has a price');
  assert.equal(QS.build(book('B'), {}).printer.laborRate, 60);
  assert.match(src('renderer/settings.js'), /id="lanIqNoPreset"/);
});

test('saving a preset again under its name keeps its mark', () => {
  assert.match(build, /const preset = \{\s*\.\.\.\(existingIdx >= 0 \? printers\[existingIdx\] : \{\}\)/);
});

test('every road to a new job reads the mark', () => {
  const flows = src('renderer/order-flows.js'), sheet = src('renderer/job-sheet.js'), lan = src('lib/lan-rest.js'), inv = src('renderer/inventory.js'), inte = src('renderer/integrations.js');
  assert.match(flows, /jobInput\(order, \{[^}]*rates: newJobPresetRow\(\)/);
  assert.match(flows, /forCopy\(p, \{[^}]*preset: newJobPresetRow\(\)/);
  assert.match(sheet, /rates: PR\(\) \? PR\(\)\.newJobPreset/);
  assert.equal((lan.match(/newJobPreset\(list\(cur, 'printers'\)\)/g) || []).length, 2);
  assert.equal((inv.match(/preset: typeof newJobPresetRow === 'function' \? newJobPresetRow\(\) : null/g) || []).length, 2);
  assert.equal((inte.match(/printers: typeof printers !== 'undefined' \? printers : \[\]/g) || []).length, 3);
  assert.match(inte, /presets\.find\(\(x\) => x && x\.id === cfg\.presetId\)\) \|\| PR\.newJobPreset\(presets\)/);
  assert.match(src('renderer/settings.js'), /afterMerge: \(merged\) => \{[^}]*newJobPresetsMerged\(\);/);
});

/** The picking code of renderer/build.js, on fields of its own. */
function calculator(printers) {
  const el = {}, said = [];
  const $ = (q) => (el[q] = el[q] || { value: '' });
  const from = build.indexOf('function applyPreset(presetId) {'), to = build.indexOf('// Auto-fill the calculator', from);
  const run = new Function('$', 'printers', 'settings', 'KhaytPrintRates', 'toast', 't', 'said',
    `const RATE_FIELDS = ${build.match(/const RATE_FIELDS = (\[[^\]]*\]);/)[1]}; let calcFollows = null; const updateGrandTotal = () => {};
     const updateDeletePresetBtn = () => { shownPreset = $('#printerPreset').value; };
     const newJobPresetRow = () => KhaytPrintRates.newJobPreset(printers), newJobRates = () => ({});
     ${build.slice(from, to)}
     return { pick: (id) => { $('#printerPreset').value = id; pickPreset(id); updateDeletePresetBtn(); }, type: (k, v) => { $('#' + k).value = v; noteTypedRate(k, v); }, set: (k, v) => { $('#' + k).value = v; }, get: (k) => String($('#' + k).value), RATE_FIELDS };`);
  const c = run($, printers, { currency: 'SAR' }, PR, (m, k, ms, o) => said.push(o), (k) => k, said);
  return Object.assign(c, { said, all: () => [...c.RATE_FIELDS, 'printerModel', 'printerPreset'].map(c.get) });
}

test('picking a preset over a typed rate says so, and Undo brings back all of it', () => {
  const c = calculator([{ id: 'A', name: 'Workshop', wearRate: 9, laborRate: 70 }, { id: 'B', name: 'Resin', laborRate: 60 }]);
  c.pick('A');
  assert.equal(c.said.length, 0, 'nothing typed yet');
  c.type('laborRate', '85.5'); c.set('printerModel', 'My own name');
  const before = c.all();
  c.pick('B');
  assert.equal(c.said.length, 1);
  assert.equal(c.get('laborRate'), '60');
  c.said[0].undo();
  assert.deepEqual(c.all(), before);
  c.pick('B');
  assert.equal(c.said.length, 2, 'typed still, so said again');
  c.pick('A');
  assert.equal(c.said.length, 2, 'the typed one went with the pick before');
});

test('nothing typed is lost: no message', () => {
  const rows = [{ id: 'A', name: 'Workshop', laborRate: 70 }, { id: 'B', name: 'Resin', laborRate: 60 }];
  for (const f of [(c) => c.type('laborRate', '60.0'), (c) => c.type('laborRate', ' '), (c) => c.set('laborRate', '99'),
    (c) => { c.type('laborRate', '99'); c.set('laborRate', '70'); }]) {   // typed, and since filled in from a part or a machine
    const c = calculator(rows); c.pick('A'); f(c); c.pick('B');
    assert.equal(c.said.length, 0, String(f));
  }
  const wire = src('renderer/wire-events.js');
  assert.match(wire, /if \(e\.isTrusted\) noteTypedRate\(k, e\.target\.value\)/);
  assert.match(wire, /if \(e\.target\.value\) pickPreset\(e\.target\.value\)/);
});

test('saving the marked preset, or choosing it again, leaves no "the rates have changed"', () => {
  const list = withMark(rows(), 'A', ago(5)), d = desk(list, { id: 'A', name: 'Workshop' });
  d.ctx.renderPrinterPresets();
  assert.equal(d.el('laborRate').value, 40);
  // As saveCurrentAsPreset does it: typed 50, saved under A's name.
  d.el('laborRate').value = '50';
  list[0] = { ...list[0], laborRate: 50 };
  d.ctx.takeNewJobRates('A');
  d.ctx.renderPrinterPresets();
  assert.equal(d.el('newJobsStale').hidden, true);
  assert.match(build, /takeNewJobRates\(preset\.id\);\n\s*saveAll\(\);\n\s*renderPrinterPresets\(\);/);
  // Changed elsewhere with work in the form: said; chosen again: gone, and stays gone.
  d.el('printWeight').value = '20';
  list[0] = { ...list[0], laborRate: 55 };
  d.ctx.renderPrinterPresets();
  assert.equal(d.el('newJobsStale').hidden, false);
  d.ctx.pickPreset('A'); d.el('newJobsStale').hidden = true;
  d.ctx.renderPrinterPresets();
  assert.equal(d.el('newJobsStale').hidden, true);
  // And it still follows once the form is empty.
  d.el('printWeight').value = '';
  list[0] = { ...list[0], laborRate: 60 };
  d.ctx.renderPrinterPresets();
  assert.equal(d.el('laborRate').value, 60);
});

test('the mark switched off here, then another computer marks one: the line says the rates have changed', () => {
  const d = desk(withMark(rows(), 'A', ago(5)), { id: 'A', name: 'Workshop' });
  d.ctx.renderPrinterPresets();
  d.ctx.toggleNewJobPreset(false);
  d.ctx.renderPrinterPresets();
  assert.deepEqual([d.el('printerPreset').value, d.el('laborRate').value, d.el('newJobsStale').hidden], ['A', 40, true]);
  d.ctx.printers = withMark(d.ctx.printers, 'B', ago(1));
  d.ctx.newJobPresetsMerged();
  assert.deepEqual([d.el('printerPreset').value, d.el('laborRate').value, d.el('newJobsStale').hidden], ['A', 40, false]);
});

test('a remembered name that can\'t be read counts as none, and the next change is said', () => {
  const d = desk(withMark(rows(), 'A', ago(5)));
  d.box['khayt.newJobPreset'] = 'Workshop';
  d.ctx.renderPrinterPresets();
  assert.deepEqual(JSON.parse(d.box['khayt.newJobPreset']), { id: 'A', name: 'Workshop' });
  d.ctx.printers = withMark(rows(), 'B', ago(1));
  d.ctx.renderPrinterPresets();
  assert.match(d.said.at(-1), /calc\.new_jobs_changed:Resin<Workshop/);
});
