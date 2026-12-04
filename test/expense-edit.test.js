'use strict';
/**
 * Editing an expense (Dec 3 review; Figma 215:151, signed off by Dev Hub): lib/expense-book.js
 * editExpense, the rule both apps edit through, and the desktop's wiring.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../lib/expense-book.js');
const VP = require('../lib/vat-periods.js');

const ROOT = path.join(__dirname, '..');
const base = () => ({ id: 'EXP-1', date: '2026-11-28', category: 'electricity', amount: 312.4, vatAmount: 40.75, note: 'SEC bill', orderId: null, receiptPath: '/r/sec.pdf', receiptRef: 'R-1', recurring: null, nextDue: null, locationId: '', createdAt: '2026-11-28T09:00:00.000Z' });
const form = (o) => Object.assign({ amount: '312.40', vatAmount: '40.75', date: '2026-11-28', category: 'electricity', note: 'SEC bill', orderId: '', recurring: '', receiptPath: '/r/sec.pdf', receiptRef: 'R-1', locationId: '' }, o);

test('an edit keeps the id and when it was added, stamps when it was edited, and refuses what Add refuses', () => {
  const r = E.editExpense(base(), form({ amount: '320', note: 'SEC bill (corrected)' }), { now: '2026-12-03T10:00:00.000Z', expenses: [base()] });
  assert.equal(r.expense.id, 'EXP-1');
  assert.equal(r.expense.amount, 320);
  assert.equal(r.expense.note, 'SEC bill (corrected)');
  assert.equal(r.expense.createdAt, '2026-11-28T09:00:00.000Z');
  assert.equal(r.expense.editedAt, '2026-12-03T10:00:00.000Z');
  assert.deepEqual(E.editExpense(base(), form({ amount: '0' }), {}), { refused: 'amount_required' });
});

test('a receipt already filed on ANOTHER expense is refused; its own receipt is fine', () => {
  const other = { id: 'EXP-2', receiptRef: 'R-9' };
  assert.deepEqual(E.editExpense(base(), form({ receiptRef: 'R-9' }), { expenses: [base(), other] }), { refused: 'receipt_duplicate' });
  assert.ok(E.editExpense(base(), form({}), { expenses: [base(), other] }).expense, 'its own R-1');
});

test("a repeat left as it was keeps its schedule; a changed one moves the next date from the expense's date", () => {
  const rec = Object.assign(base(), { recurring: 'monthly', nextDue: '2027-01-28' });
  assert.equal(E.editExpense(rec, form({ recurring: 'monthly', note: 'x' }), {}).expense.nextDue, '2027-01-28', 'unchanged repeat: not moved');
  assert.equal(E.editExpense(rec, form({ recurring: 'quarterly' }), { now: '2026-12-03T10:00:00Z' }).expense.nextDue, E.nextDueDate('2027-01-28', 'quarterly'), 'counted on from where the schedule stood');
  assert.equal(E.editExpense(rec, form({ recurring: '' }), {}).expense.nextDue, null, 'no longer repeats');
});

test('a FILED VAT period: the date, amount, VAT and category are refused (old date or new); the note and receipt still change', () => {
  const settings = { vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q4', filedAt: '2027-01-20T00:00:00.000Z' }] };
  const ctx = { settings, expenses: [base()] };
  for (const change of [{ amount: '400' }, { vatAmount: '10' }, { category: 'tools' }, { date: '2026-10-15' }]) {
    assert.deepEqual(E.editExpense(base(), form(change), ctx), { refused: 'filed_period', period: '2026-Q4' }, JSON.stringify(change));
  }
  assert.ok(E.editExpense(base(), form({ note: 'SEC bill, Nov' }), ctx).expense, 'a note');
  assert.ok(E.editExpense(base(), form({ receiptPath: '/r/other.pdf', receiptRef: null }), ctx).expense, 'a receipt');
  // Moving an expense INTO a filed period is refused too.
  const july = Object.assign(base(), { date: '2026-07-10' });
  assert.deepEqual(E.editExpense(july, form({ date: '2026-11-01' }), ctx), { refused: 'filed_period', period: '2026-Q4' });
  // No filed periods: as Add.
  assert.ok(E.editExpense(base(), form({ amount: '400' }), { settings: {} }).expense);
});

test("the desktop wires Edit beside Delete, through the shared rule and the shop's filed periods", () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/expenses.js'), 'utf8');
  assert.match(src, /data-act="edit-exp"/);
  assert.match(src, /ExpenseBook\.editExpense\(expense, \{/);
  assert.match(src, /expenses, settings \}/);
  assert.match(src, /ExpenseBook\.deleteRefusal\(expense, \{ settings \}\)/);
  const wire = fs.readFileSync(path.join(ROOT, 'renderer/wire-events.js'), 'utf8');
  assert.match(wire, /openExpenseEditor\(editBtn\.dataset\.id\)/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const loc = fs.readFileSync(path.join(ROOT, 'renderer/locales', lang + '.js'), 'utf8');
    for (const k of ['exp.edit_title', 'exp.edit_save', 'exp.edit_filed', 'exp.edit_recurring', 'exp.edited_short']) assert.ok(loc.includes(`"${k}"`), lang + ' ' + k);
  }
});

test('#2951 read: a MONTHLY return filed before the shop went quarterly still protects its month', () => {
  const settings = { vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-07', filedAt: '2026-08-20T00:00:00.000Z' }] };
  const july = Object.assign(base(), { date: '2026-07-10', amount: 100, vatAmount: 0 });
  assert.deepEqual(E.editExpense(july, form({ date: '2026-07-10', amount: '500', vatAmount: '0' }), { settings }), { refused: 'filed_period', period: '2026-07' });
  assert.deepEqual(E.deleteRefusal(july, { settings }), { refused: 'filed_period', period: '2026-07' }, 'and Delete refuses it too');
  assert.equal(E.deleteRefusal(Object.assign(base(), { date: '2026-08-02' }), { settings }), null, 'August is open');
});

test('#2951 read: no two-edit bypass — moving out of a filed period, then changing the amount, is refused at the first step', () => {
  const settings = { vatFiledPeriods: [{ period: '2026-Q4' }] };
  assert.deepEqual(E.editExpense(base(), form({ date: '2027-01-05' }), { settings }), { refused: 'filed_period', period: '2026-Q4' });
  // A note-only edit goes through and leaves it where it is, so the second step still meets the guard.
  const noted = E.editExpense(base(), form({ note: 'n' }), { settings }).expense;
  assert.deepEqual(E.editExpense(noted, form({ note: 'n', amount: '999' }), { settings }), { refused: 'filed_period', period: '2026-Q4' });
});

test('#2951 read: a changed repeat on an OLD expense asks no past cycle again, and a due unanswered cycle stays due', () => {
  const now = '2026-12-03T10:00:00.000Z';
  const old = Object.assign(base(), { date: '2025-01-15', recurring: 'monthly', nextDue: '2026-12-15' });
  const q = E.editExpense(old, form({ date: '2025-01-15', recurring: 'quarterly' }), { now }).expense.nextDue;
  assert.ok(q > '2026-12-03', 'not in the past: ' + q);
  assert.equal(q.slice(8), '15', 'keeps its day of the month');
  const due = Object.assign(base(), { date: '2025-01-15', recurring: 'monthly', nextDue: '2026-11-15' });
  assert.equal(E.editExpense(due, form({ date: '2025-01-15', recurring: 'annually' }), { now }).expense.nextDue, '2026-11-15', 'pending cycle kept');
  const fresh = Object.assign(base(), { date: '2025-01-15' });
  const f = E.editExpense(fresh, form({ date: '2025-01-15', recurring: 'monthly' }), { now }).expense.nextDue;
  assert.equal(f, '2026-12-15', 'newly repeating: the first cycle after today, on its own day');
});

test('#2951 read: a category the app does not list survives a note-only edit, even in a filed period', () => {
  const settings = { vatFiledPeriods: [{ period: '2026-Q4' }] };
  const mk = Object.assign(base(), { category: 'marketing' });
  const r = E.editExpense(mk, form({ category: 'marketing', note: 'Ad flyers' }), { settings });
  assert.equal(r.expense.category, 'marketing');
  assert.equal(r.expense.note, 'Ad flyers');
  const src = fs.readFileSync(path.join(ROOT, 'renderer/expenses.js'), 'utf8');
  assert.match(src, /if \(value && !list\.some\(\(o\) => o\.value === value\)\) list\.push/, 'the dialog offers it, selected');
});
