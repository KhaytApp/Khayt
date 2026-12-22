'use strict';
// The Not business mark moves by lib/order-edit.js nonBusinessMove (Dev Hub for Turki, Dec 22). The batch
// button, the unpriced banner and the old editor wrote the field themselves and so put invoiced jobs in or
// out of the books. A new direct writer fails here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const WRITES = /(?<![\w$])(?!(?:draft|n|next)\b)[\w$\])]+\.nonBusiness\s*=(?![=>])|\bdelete\s+[\w$.[\]]+\.nonBusiness\b|\[\s*['"]nonBusiness['"]\s*\]\s*=(?!=)|\bsetNonBusiness\s*\(/;
// `draft`, `n` and `next` are a form's draft and the edit handed to applyJobEdit, never a job.
const ALLOWED = new Set(['lib/order-edit.js', 'lib/business-scope.js']);
function jsFiles(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const f = dir + '/' + e.name;
    if (e.isDirectory()) return e.name === 'vendor' || e.name === 'locales' ? [] : jsFiles(f);
    return e.name.endsWith('.js') ? [f] : [];
  });
}

test('no code but the rule writes the Not business mark', () => {
  const found = [];
  for (const f of ['main.js', ...jsFiles('lib'), ...jsFiles('renderer')]) {
    if (ALLOWED.has(f)) continue;
    read(f).split('\n').forEach((line, i) => { if (WRITES.test(line)) found.push(`${f}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepEqual(found, [], 'call KhaytOrderEdit.applyNonBusiness or applyJobEdit');
});

test('the check sees each way of writing it, and not a read or the editor\'s own draft', () => {
  for (const s of ['o.nonBusiness = true;', 'delete order.nonBusiness;', "rows[i]['nonBusiness'] = on", 'KhaytBusinessScope.setNonBusiness(o, on);', 'jobs[0].nonBusiness=on']) assert.match(s, WRITES, s);
  for (const s of ['if (o.nonBusiness === true)', 'draft.nonBusiness = nbEl.checked', 'next.nonBusiness = on', 'n.price = 1; x = o.nonBusiness', 'E.applyNonBusiness(o, on, ctx)']) assert.doesNotMatch(s, WRITES, s);
});

/** setNonBusinessFor as logs.js has it, on a stand-in screen. */
function batch(printLog, { settings, yes = true, during = () => {} }) {
  const src = read('renderer/logs.js');
  const from = src.indexOf('async function setNonBusinessFor');
  const said = { asked: [], shown: [], toasts: [], saves: 0 };
  const box = vm.createContext({
    KhaytOrderEdit: require('../lib/order-edit.js'), printLog, settings, clients: [],
    askBackInBusiness: async (periods, n) => { said.asked.push([[...periods], n]); during(); return yes; },
    confirmModal: async (text, o) => { said.shown.push([o.title, text]); return true; },
    nonBusinessReasonText: (v) => v.reason + (v.period ? ' ' + v.period : ''),
    jobRef: (o) => o.id, t: (k, v) => k + (v && v.n !== undefined ? ' ' + v.n : ''),
    toast: (text, kind, ms, o) => said.toasts.push([text, o || {}]),
    saveAll: () => { said.saves++; }, renderLogs() {}, renderUnpricedBanner() {},
  });
  vm.runInContext(src.slice(from, src.indexOf('\n}\n', from) + 3) + '\nthis.run = setNonBusinessFor;', box);
  return { said, run: (ids, on) => box.run(ids, on) };
}
const settings = { currency: 'SAR', vatFiledPeriods: ['2026-Q3'] };
const job = (id, o) => Object.assign({ id, status: 'completed', price: 100, date: '2026-11-10' }, o);

test('batch on: the priced invoiced job is named with why, the rest are marked, and Undo takes them back', async () => {
  const jobs = [job('GIFT', { price: 0 }), job('SALE'), job('QUOTE', { status: 'quote' })];
  const { said, run } = batch(jobs, { settings });
  await run(['GIFT', 'SALE', 'QUOTE'], true);
  assert.deepEqual(jobs.map((o) => o.nonBusiness === true), [true, false, true]);
  assert.deepEqual(said.shown, [['js.nb_refused 1', 'SALE: invoice_issued']]);
  assert.equal(said.toasts[0][0], 'unpriced.done 2');
  said.toasts[0][1].undo();
  assert.deepEqual(jobs.map((o) => 'nonBusiness' in o), [false, false, false]);
});

test('batch off: asked once for the lot; a filed period is refused and named; no Undo the rule would refuse', async () => {
  const jobs = [job('OPEN', { nonBusiness: true }), job('FILED', { nonBusiness: true, date: '2026-08-10' }), job('OPEN2', { nonBusiness: true })];
  const { said, run } = batch(jobs, { settings });
  await run(['OPEN', 'FILED', 'OPEN2'], false);
  assert.deepEqual(said.asked, [[['2026-Q4', '2026-Q4'], 2]]);
  assert.deepEqual(jobs.map((o) => o.nonBusiness === true), [false, true, false]);
  assert.deepEqual(said.shown, [['js.nb_refused 1', 'FILED: filed_period 2026-Q3']]);
  assert.equal(said.toasts[0][1].undo, undefined);
});

test('a sync that replaces the records while the question is open: the job in the book is the one that moves', async () => {
  const jobs = [job('OPEN', { nonBusiness: true })];
  const { said, run } = batch(jobs, { settings, during: () => { jobs[0] = JSON.parse(JSON.stringify(jobs[0])); } });
  await run(['OPEN'], false);
  assert.equal('nonBusiness' in jobs[0], false);
  assert.equal(said.toasts[0][0], 'js.nb_back_done 1');
});

test('batch off, the shop says no: nothing is written', async () => {
  const jobs = [job('OPEN', { nonBusiness: true }), job('GIFT', { price: 0, nonBusiness: true })];
  const { said, run } = batch(jobs, { settings, yes: false });
  assert.equal(await run(['OPEN', 'GIFT'], false), false);
  assert.ok(jobs.every((o) => o.nonBusiness === true));
  assert.equal(said.saves, 0);
});

test('the screens ask before they write, and hand the rule the settings', () => {
  const flows = read('renderer/order-flows.js'), sheet = read('renderer/job-sheet.js');
  for (const src of [flows, sheet]) assert.match(src, /reason === 'ask_business'\) \{\s*if \(!\(await askBackInBusiness\(\[verdict\.period\], 1\)\)\) return false;/);
  assert.match(sheet, /nonBusinessLock\(order, \{ settings,/);
  assert.match(flows, /pricesMarkedJob\(order, Object\.assign\(\{\}, order, \{ price: num\(newPrice/, 'Change Order writes a price of its own');
});
