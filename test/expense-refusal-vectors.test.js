'use strict';
/**
 * The filed-VAT-period refusals for expenses (lib/expense-book.js addRefusal, deleteRefusal,
 * editExpense) as shared vectors for the Mac's Swift port. Generated from the lib; this fails when
 * they drift, and pins the answers that matter by hand.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const G = require('../scripts/write-expense-refusal-vectors.js');

test('the vectors file is exactly what the lib generates (regenerate: node scripts/write-expense-refusal-vectors.js)', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-expense-refusal-vectors.js'), '--check'], { encoding: 'utf8' });
  assert.match(out, /up to date/);
});

test('the answers that matter, pinned by hand', () => {
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  const add = (shop, start) => V.add.find((c) => c.shop === shop && c.name.startsWith(shop + ': ' + start)).expect;
  const Q3 = { refused: 'filed_period', period: '2026-Q3' };
  assert.deepEqual(add('quarterly_q3_filed', 'the first day of the filed quarter'), Q3);
  assert.deepEqual(add('quarterly_q3_filed', 'the last day of the filed quarter'), Q3);
  assert.equal(add('quarterly_q3_filed', 'the day after it'), null);
  assert.equal(add('quarterly_q3_filed', 'the day before it'), null);
  assert.deepEqual(add('quarterly_q3_filed', 'an instant late on'), Q3, 'matched by its written date');
  assert.equal(add('quarterly_q3_filed', 'an instant just after midnight'), null);
  assert.deepEqual(add('monthly_sep_filed', 'inside a filed month'), { refused: 'filed_period', period: '2026-09' });
  assert.deepEqual(add('quarterly_with_old_monthly_mark', 'the last day of a filed month'), { refused: 'filed_period', period: '2026-05' });
  assert.equal(add('quarterly_with_old_monthly_mark', 'the first day after a filed month'), null);
  assert.equal(add('no_filed_periods', 'the first day of the filed quarter'), null, 'no vatFiledPeriods: nothing refused');
  assert.equal(add('unreadable_marks_only', 'the first day of the filed quarter'), null, 'unreadable marks are dropped');
  assert.deepEqual(add('settings_lost', 'the day after it'), { refused: 'settings_lost' });
  assert.deepEqual(V.add.find((c) => c.name.startsWith('no settings at all')).expect, { refused: 'no_settings' });
  const edit = (start) => V.edit.find((c) => c.name.startsWith(start)).expect;
  assert.deepEqual(edit('moved INTO the filed quarter'), Q3);
  assert.deepEqual(edit('moved OUT of the filed quarter'), Q3);
  assert.deepEqual(edit('a note only, inside'), { ok: true });
  assert.deepEqual(edit('amount changed on an open day'), { ok: true });
  assert.deepEqual(edit('settings lost, money moved'), { refused: 'settings_lost' });
  assert.deepEqual(edit('no settings, money moved'), { refused: 'no_settings' });
  assert.deepEqual(edit('no settings, a note only'), { ok: true });
});
