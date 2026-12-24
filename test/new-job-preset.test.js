'use strict';
/** "Use for new jobs": one preset prices new jobs, copies and Recalculate (Figma 419:151). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'calculator-cost', 'order-new', 'part-from-print-file', 'spool-edit']) require(`../lib/${f}.js`);
const PR = require('../lib/print-rates.js');
const { pick, mark, copies } = require('./fixtures/new-job-preset-vectors.json');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

for (const c of pick) test(`pick: ${c.why}`, () => assert.equal((PR.newJobPreset(c.presets) || { id: null }).id, c.want));
for (const c of mark) test(`mark: ${c.why}`, () => {
  const before = JSON.stringify(c.presets);
  assert.deepEqual(PR.markNewJobs(c.presets, c.id, c.now), c.want);
  assert.equal(JSON.stringify(c.presets), before);   // the caller's rows are not touched
});
for (const c of copies) test(`copy: ${c.why}`, () => {
  const p = PR.forCopy(c.part, { settings: c.settings, preset: PR.newJobPreset(c.presets) });
  assert.deepEqual(Object.fromEntries(Object.keys(PR.DEFAULTS).map((k) => [k, p[k]])), c.want);
});

// ── the desktop ───────────────────────────────────────────────────────────
const build = src('renderer/build.js');
const fn = (name) => build.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n}\\n`))[0];
function desk(printers, stored) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { value: '', style: {}, checked: false, hidden: true, innerHTML: '', dataset: {} });
  const box = { ...(stored === undefined ? {} : { 'khayt.newJobPreset': stored }) }, said = [];
  let saves = 0;
  const ctx = vm.createContext({ KhaytPrintRates: PR, settings: {}, printers, $: (s) => el(s.slice(1)), escapeHtml: String, t: (k, v) => k + (v ? ':' + v.name : ''),
    toast: (m) => said.push(m), saveAll: () => { saves++; }, applyPreset: () => said.push('applied'), Date,
    localStorage: { getItem: (k) => (k in box ? box[k] : null), setItem: (k, v) => { box[k] = v; }, removeItem: (k) => { delete box[k]; } } });
  vm.runInContext(['newJobPresetRow', 'startWithNewJobPreset', 'renderPrinterPresets', 'rememberNewJobPreset', 'newJobPresetGone', 'toggleNewJobPreset', 'updateDeletePresetBtn'].map(fn).join('\n')
    + "\nconst NEW_JOBS_KEY = 'khayt.newJobPreset';", ctx);
  return { ctx, el, box, said, saves: () => saves };
}
const rows = () => [{ id: 'A', name: 'Workshop', laborRate: 40 }, { id: 'B', name: 'Resin' }];

test('the switch marks the chosen preset, shows it in the list, and saves', () => {
  const d = desk(rows());
  d.el('printerPreset').value = 'A';
  d.ctx.toggleNewJobPreset(true);
  assert.equal(PR.newJobPreset(d.ctx.printers).id, 'A');
  assert.match(d.el('printerPreset').innerHTML, /calc\.new_jobs_option:Workshop/);
  assert.equal(d.el('newJobsRow').hidden, false);
  assert.equal(d.el('newJobsSwitch').checked, true);
  assert.equal(d.saves(), 1);
  d.ctx.toggleNewJobPreset(false);
  assert.equal(PR.newJobPreset(d.ctx.printers), null);
  assert.deepEqual(d.said, []);   // done here: nothing to announce
});

test('deleted on another computer: said once here', () => {
  const d = desk(rows(), 'Workshop');
  d.ctx.renderPrinterPresets();
  d.ctx.renderPrinterPresets();
  assert.deepEqual(d.said, ['calc.new_jobs_gone:Workshop']);
});

test('the calculator opens on the marked preset, and never over one chosen already', () => {
  const d = desk([{ ...rows()[0], newJobsAt: '2026-12-24T09:00:00.000Z' }, rows()[1]]);
  d.ctx.startWithNewJobPreset();
  assert.equal(d.el('printerPreset').value, 'A');
  assert.deepEqual(d.said, ['applied']);
  d.ctx.startWithNewJobPreset();
  assert.equal(d.said.length, 1);
});

test('saving a preset again under its name keeps its mark', () => {
  assert.match(build, /const preset = \{\s*\.\.\.\(existingIdx >= 0 \? printers\[existingIdx\] : \{\}\)/);
});

test('a sync that changed no preset leaves an open list alone', () => {
  const d = desk(rows());
  d.ctx.renderPrinterPresets();
  d.el('printerPreset').innerHTML = 'open';
  d.ctx.renderPrinterPresets();
  assert.equal(d.el('printerPreset').innerHTML, 'open');
  assert.match(src('renderer/settings.js'), /afterMerge: \(merged\) => \{[^}]*renderPrinterPresets\(\);/);
});

test('every road to a new job reads the mark', () => {
  const flows = src('renderer/order-flows.js'), sheet = src('renderer/job-sheet.js'), lan = src('lib/lan-rest.js');
  assert.match(flows, /jobInput\(order, \{[^}]*rates: newJobPresetRow\(\)/);
  assert.match(flows, /forCopy\(p, \{[^}]*preset: newJobPresetRow\(\)/);
  assert.match(sheet, /rates: PR\(\) \? PR\(\)\.newJobPreset/);
  assert.equal((lan.match(/newJobPreset\(list\(cur, 'printers'\)\)/g) || []).length, 2);
});
