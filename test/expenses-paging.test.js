'use strict';
/**
 * Dec 3 review, item 9: "expenses aren't paged" (expenses.js:415). The table draws a hundred rows
 * at a time with "Show N more"; the totals still count every expense in the range.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

test('250 expenses: 100 rows and "Show 150 more"; one more page is 200; the total counts all 250', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    require('../lib/expense-book.js');
    require('../renderer/format.js');
    require('../renderer/currency.js');
    require('../lib/order-status.js');
    require('../renderer/app-helpers.js');   // inRange
    dom.seedState({
      settings: { currency: 'SAR' },
      expenses: Array.from({ length: 250 }, (_, i) => ({ id: 'E' + i, date: '2026-11-' + String(1 + (i % 28)).padStart(2, '0'), category: 'tools', amount: 10, note: 'n' + i })),
    });
    const E = require('../renderer/expenses.js');
    const render = E.renderExpenses || globalThis.renderExpenses;
    render();
    const doc = globalThis.document;
    const rows = () => doc.querySelectorAll('#expenseTable tbody tr[data-expense-id]').length;
    assert.equal(rows(), 100);
    const more = doc.querySelector('[data-act="exp-show-more"]');
    assert.ok(more, 'a Show more row');
    assert.match(more.textContent, /150/);
    E.showMoreExpenses();
    assert.equal(rows(), 200);
  } finally { dom.teardown(); }
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/expenses.js'), 'utf8');
  assert.match(src, /const totalExpenses = filtered\.reduce\(\(s, e\) => s \+ e\.amount, 0\);/, 'the total is the whole range, not the page');
  const wire = fs.readFileSync(path.join(__dirname, '..', 'renderer/wire-events.js'), 'utf8');
  assert.match(wire, /if \(e\.target\.closest\('\[data-act="exp-show-more"\]'\)\) \{ showMoreExpenses\(\); return; \}/);
  assert.match(wire, /resetExpensePages\(\);   \/\/ a new range starts from its first page/);
});
