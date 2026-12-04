'use strict';
/**
 * #3000 read (Dev Hub, Dec 4): the app ALWAYS falls back to defaultSettings(), so "no settings"
 * could never fire in it. A book that holds records but brings no usable settings (corrupt, or
 * lost on a restore) now marks the defaults it runs on with `settingsLostAt`, and the expense rule
 * (lib/expense-book.js) refuses amount, date and delete edits until the shop saves its settings
 * again: a filed VAT quarter's figures must not move while nobody can tell which quarters are filed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const EB = require('../lib/expense-book.js');
require('../lib/vat-periods.js');

const exp = (over) => Object.assign({ id: 'E1', date: '2026-02-10', amount: 100, vatAmount: 15, category: 'materials', note: 'PLA' }, over || {});
const edit = (e, input, ctx) => EB.editExpense(e, Object.assign({ amount: e.amount, vatAmount: e.vatAmount, date: e.date, category: e.category, note: e.note }, input), Object.assign({ now: '2026-03-01T09:00:00Z', today: '2026-03-01', expenses: [e] }, ctx));

test('lib: settings lost on load refuse amount, date and delete; a note-only edit still goes through', () => {
  const lost = { currency: 'SAR', settingsLostAt: '2026-03-01T08:00:00Z' };
  assert.equal(edit(exp(), { amount: 120 }, { settings: lost }).refused, 'settings_lost');
  assert.equal(edit(exp(), { date: '2026-02-11' }, { settings: lost }).refused, 'settings_lost');
  assert.deepEqual(EB.deleteRefusal(exp(), { settings: lost }), { refused: 'settings_lost' });
  assert.equal(edit(exp(), { note: 'PLA, 2 spools' }, { settings: lost }).refused, undefined, 'a note moves no money');
  // The same for this run only, from the caller.
  assert.equal(edit(exp(), { amount: 120 }, { settings: { currency: 'SAR' }, settingsLoaded: false }).refused, 'settings_lost');
  // Settings that were read: allowed (no filed return covers February here).
  assert.equal(edit(exp(), { amount: 120 }, { settings: { currency: 'SAR' } }).refused, undefined);
  assert.equal(EB.deleteRefusal(exp(), { settings: { currency: 'SAR' } }), null);
});

test('optional: a date-only edit of a recurring expense moves its anchor (the day it comes round on)', () => {
  const e = exp({ date: '2026-01-31', recurring: 'monthly' });
  const out = edit(e, { date: '2026-01-30', recurring: 'monthly' }, { settings: { currency: 'SAR' } });
  assert.equal(out.refused, undefined);
  const x = out.expense || e;
  assert.equal(x.date, '2026-01-30');
  assert.equal(EB.nextDueDate('2026-01-30', 'monthly', x.date), '2026-02-28', 'clamped from the NEW day');
  assert.equal(EB.nextDueDate('2026-02-28', 'monthly', x.date), '2026-03-30', 'and back to the 30th, not the 31st');
});

function app() {
  const dom = setupDom();
  dom.loadI18n();
  require('../lib/store.js');
  globalThis.KhaytStoreValidate = require('../lib/store-validate.js');
  require('../renderer/util.js');
  globalThis.KhaytInvoiceLanguage = require('../lib/invoice-language.js');
  const S = require('../renderer/app-state.js');
  for (const f of ['saveAll', 'applyTheme', 'applyMode', 'loadSettingsIntoForm', 'applyOperatorPermissions', 'initialRender', 'refreshCurrencyLabels', 'toast']) globalThis[f] = () => {};
  return { dom, S };
}

test('the real load path: a fresh book and a book with settings are not marked; a book with records and CORRUPT settings is, and an edit is refused', () => {
  const { dom, S } = app();
  try {
    S.applyStoreFromSnapshot({ expenses: [] });
    assert.equal(globalThis.settings.settingsLostAt, undefined, 'a fresh book: defaults are all it ever had');
    S.applyStoreFromSnapshot({ expenses: [exp()], settings: { currency: 'SAR' } });
    assert.equal(globalThis.settings.settingsLostAt, undefined, 'settings read from disk');
    S.applyStoreFromSnapshot({ expenses: [exp()], printLog: [], settings: 'not an object {' });
    assert.ok(globalThis.settings.settingsLostAt, 'records with no usable settings: marked');
    const out = edit(exp(), { amount: 120 }, { settings: globalThis.settings });
    assert.equal(out.refused, 'settings_lost');
    assert.deepEqual(EB.deleteRefusal(exp(), { settings: globalThis.settings }), { refused: 'settings_lost' });
    // A later load with good settings replaces them, marker and all.
    S.applyStoreFromSnapshot({ expenses: [exp()], settings: { currency: 'SAR' } });
  } finally { dom.teardown(); }
});

test('saving the settings (either form) clears the mark; the desktop says it with its own words', () => {
  const s = read('renderer/settings.js');
  for (const fn of ['saveSettingsFromPanel', 'saveSettingsFromForm']) {
    const body = s.slice(s.indexOf('function ' + fn + '() {'), s.indexOf('function ' + fn + '() {') + 300);
    assert.match(body, /if \(settings && settings\.settingsLostAt\) delete settings\.settingsLostAt;/, fn);
  }
  const ex = read('renderer/expenses.js');
  assert.match(ex, /out\.refused === 'settings_lost'\) \{ toast\(t\('exp\.settings_lost'\)/);
  assert.match(ex, /held\.refused === 'settings_lost' \? 'exp\.settings_lost'/);
  assert.match(read('renderer/locales/en.js'), /"exp\.settings_lost": "Your settings were reset after a problem loading them/);
});

test('addRefusal: filed period, lost settings, no settings; an open day is fine', () => {
  const filed = { vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q4', filedAt: '2027-01-20T00:00:00.000Z' }] };
  assert.deepEqual(EB.addRefusal('2026-11-05', { settings: filed }), { refused: 'filed_period', period: '2026-Q4' });
  assert.equal(EB.addRefusal('2027-01-05', { settings: filed }), null);
  assert.deepEqual(EB.addRefusal('2027-01-05', { settings: { settingsLostAt: 'x' } }), { refused: 'settings_lost' });
  assert.deepEqual(EB.addRefusal('2027-01-05', {}), { refused: 'no_settings' });
});
