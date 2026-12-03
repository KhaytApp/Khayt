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
  assert.equal(E.editExpense(rec, form({ recurring: 'quarterly' }), {}).expense.nextDue, E.nextDueDate('2026-11-28', 'quarterly'));
  assert.equal(E.editExpense(rec, form({ recurring: '' }), {}).expense.nextDue, null, 'no longer repeats');
});

test('a FILED VAT period: the date, amount, VAT and category are refused (old date or new); the note and receipt still change', () => {
  const settings = { vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q4', filedAt: '2027-01-20T00:00:00.000Z' }] };
  const filedPeriodOf = (day) => { const k = VP.periodKeyOf(day, VP.frequencyOf(settings)); return k && VP.isFiled(settings, k) ? k : null; };
  const ctx = { filedPeriodOf, expenses: [base()] };
  for (const change of [{ amount: '400' }, { vatAmount: '10' }, { category: 'tools' }, { date: '2026-10-15' }]) {
    assert.deepEqual(E.editExpense(base(), form(change), ctx), { refused: 'filed_period', period: '2026-Q4' }, JSON.stringify(change));
  }
  assert.ok(E.editExpense(base(), form({ note: 'SEC bill, Nov' }), ctx).expense, 'a note');
  assert.ok(E.editExpense(base(), form({ receiptPath: '/r/other.pdf', receiptRef: null }), ctx).expense, 'a receipt');
  // Moving an expense INTO a filed period is refused too.
  const july = Object.assign(base(), { date: '2026-07-10' });
  assert.deepEqual(E.editExpense(july, form({ date: '2026-11-01' }), ctx), { refused: 'filed_period', period: '2026-Q4' });
  // No filed periods: as Add.
  assert.ok(E.editExpense(base(), form({ amount: '400' }), { filedPeriodOf: () => null }).expense);
});

test("the desktop wires Edit beside Delete, through the shared rule and the shop's filed periods", () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/expenses.js'), 'utf8');
  assert.match(src, /data-act="edit-exp"/);
  assert.match(src, /ExpenseBook\.editExpense\(expense, \{/);
  assert.match(src, /filedPeriodOf: expenseFiledPeriodOf/);
  assert.match(src, /VP\.isFiled\(settings, key\)/);
  const wire = fs.readFileSync(path.join(ROOT, 'renderer/wire-events.js'), 'utf8');
  assert.match(wire, /openExpenseEditor\(editBtn\.dataset\.id\)/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const loc = fs.readFileSync(path.join(ROOT, 'renderer/locales', lang + '.js'), 'utf8');
    for (const k of ['exp.edit_title', 'exp.edit_save', 'exp.edit_filed', 'exp.edit_recurring', 'exp.edited_short']) assert.ok(loc.includes(`"${k}"`), lang + ' ' + k);
  }
});
