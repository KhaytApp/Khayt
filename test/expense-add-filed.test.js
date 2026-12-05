'use strict';
/**
 * Every desktop path that ADDS an expense asks lib/expense-book.js addRefusal first (Dev Hub,
 * Dec 5): nothing is added into a VAT return already filed. The LAN capture always did; these did
 * not. The shared guard and the Add form run for real in the window's page (jsdom); the other
 * four paths are pinned at the line where they add (the guard comes first, and a refusal writes
 * nothing).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const Q3_FILED = { currency: 'SAR', enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q3', filedAt: '2026-10-12T09:00:00.000Z' }] };

function windowWithExpenses(settings) {
  const dom = setupDom();
  globalThis.KhaytVatPeriods = require('../lib/vat-periods.js');
  globalThis.KhaytExpenseBook = require('../lib/expense-book.js');
  const toasts = [];
  let saved = 0;
  Object.assign(globalThis, {
    settings, expenses: [], printLog: [],
    t: (k, v) => k + (v ? ' ' + JSON.stringify(v) : ''),
    toast: (m) => toasts.push(m),
    saveAll: () => { saved++; },
    uid: (p) => p + '-1',
    localDateStr: () => '2026-12-05',
    localMonthStr: () => '2026-12',
    renderExpenses: () => {}, fmtMoney: (n) => String(n), expCatLabel: (c) => c,
  });
  const p = require.resolve('../renderer/expenses.js');
  delete require.cache[p];
  const E = require(p);
  return { dom, E, toasts, saved: () => saved };
}

function fillForm(doc, { amount, date }) {
  doc.querySelector('#expAmount').value = String(amount);
  doc.querySelector('#expDate').value = date;
}

test('the Add form: an expense dated in a filed VAT return is refused, in words, and nothing is written', () => {
  const w = windowWithExpenses(Q3_FILED);
  fillForm(document, { amount: 115, date: '2026-08-15' });
  w.E.addExpense();
  assert.equal(globalThis.expenses.length, 0, 'not added');
  assert.equal(w.saved(), 0, 'nothing saved');
  assert.ok(w.toasts.some((m) => /^exp\.add_filed \{"period":"2026-Q3"\}/.test(m)), 'says which return');
});

test('the Add form: a date after the filed return is added as before', () => {
  const w = windowWithExpenses(Q3_FILED);
  fillForm(document, { amount: 115, date: '2026-10-05' });
  // The add and the save happen first; drawing the Expenses screen afterwards needs the whole page,
  // which this test does not load, so an error from that redraw is not what is under test.
  try { w.E.addExpense(); } catch (_) { /* the redraw */ }
  assert.equal(w.saved(), 1, 'saved');
  assert.equal(globalThis.expenses.length, 1);
  assert.equal(globalThis.expenses[0].date, '2026-10-05');
});

test('the shared guard says settings lost, and lets a path name its own words for a filed period', () => {
  const w = windowWithExpenses(Object.assign({}, Q3_FILED, { settingsLostAt: '2026-12-01T08:00:00Z' }));
  assert.equal(w.E.expenseAddRefused('2026-10-05'), true);
  assert.ok(w.toasts.some((m) => m === 'exp.settings_lost'));
  const v = windowWithExpenses(Q3_FILED);
  assert.equal(v.E.expenseAddRefused('2026-09-30', 'po.receive_filed'), true);
  assert.ok(v.toasts.some((m) => /^po\.receive_filed \{"period":"2026-Q3"\}/.test(m)));
  assert.equal(v.E.expenseAddRefused('2026-10-01'), false, 'the day after: open');
});

/** The text of a path from where `start` appears to the first write `write` after it. */
function before(src, start, write) {
  const at = src.indexOf(start);
  assert.ok(at > 0, 'found: ' + start);
  const rest = src.slice(at);
  const w = rest.indexOf(write);
  assert.ok(w > 0, 'the write is there: ' + write);
  return rest.slice(0, w);
}

test('quick add (simple screens): asks before it adds', () => {
  const seg = before(read('renderer/simple-screens-ui.js'), 'const made = KhaytExpenseBook.newExpense({', 'expenses.unshift(made.expense)');
  assert.match(seg, /if \(expenseAddRefused\(made\.expense\.date\)\) return false;/);
});

test('maintenance (machines): goes through newExpense, asks before it adds, and a refusal writes NOTHING (not the log either)', () => {
  const seg = before(read('renderer/machines.js'), "if (!note) { toast(t('maint.need_note'), 'error'); return; }", 'machMaintLog.unshift(');
  assert.match(seg, /KhaytExpenseBook\.newExpense\(\{ amount: cost, date, category: 'maintenance'/);
  assert.match(seg, /expenseAddRefused\(made\.expense\.date\)\) return;/, 'refused before the log entry is written');
});

test('purchase-order receive: today in a filed return refuses the WHOLE receipt before anything is applied', () => {
  const seg = before(read('renderer/wire-events.js'), 'const done = KhaytPurchaseOrders.receive({', 'Object.assign(po, done.po);');
  assert.match(seg, /if \(done\.expense && typeof expenseAddRefused === 'function' && expenseAddRefused\(done\.expense\.date, 'po\.receive_filed'\)\) return false;/);
});

test('the recurring strip\'s Add (a copy dated today): asks first; Skip adds nothing and is not asked', () => {
  const seg = before(read('renderer/expenses.js'), 'const answer = (add) => {', 'ExpenseBook.comeRound(');
  assert.match(seg, /if \(add && expenseAddRefused\(todayStr\)\) return;/);
});

test('every add path is covered: no other place unshifts or pushes a new expense without asking', () => {
  const paths = {
    'renderer/expenses.js': ['expenses.unshift(made.expense)'],
    'renderer/simple-screens-ui.js': ['expenses.unshift(made.expense)'],
    'renderer/machines.js': ['expenses.unshift(maintExpense)'],
    'renderer/wire-events.js': ['expenses.push(done.expense)'],
    // A phone's capture: written by main after its own addRefusal (lib/lan-server.js), patched in here.
    'renderer/app-boot.js': ['expenses.unshift(entry)'],
  };
  const re = /expenses\.(unshift|push)\(/g;
  for (const f of ['renderer/expenses.js', 'renderer/simple-screens-ui.js', 'renderer/machines.js', 'renderer/wire-events.js', 'renderer/app-boot.js']) {
    const src = read(f);
    const found = [...src.matchAll(re)].map((m) => src.slice(m.index, src.indexOf(')', m.index) + 1));
    assert.deepEqual(found.sort(), paths[f].slice().sort(), f + ': every expense add is a known, guarded one');
  }
  assert.match(read('lib/lan-server.js'), /held = EB\.addRefusal\(entry\.date, \{ settings: cur && cur\.settings \}\);/);
});

test('the words exist in every language', () => {
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = read(`renderer/locales/${lang}.js`);
    assert.match(src, /"exp\.add_filed": "[^"]*\{period\}[^"]*"/, lang + ' exp.add_filed');
    assert.match(src, /"po\.receive_filed": "[^"]*\{period\}[^"]*"/, lang + ' po.receive_filed');
  }
});
