#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/expense-refusal-vectors.json FROM lib/expense-book.js (the reference): when
 * an expense may not be added, deleted or have its money changed because a FILED VAT return covers
 * its date (Dev Hub, Dec 3-5). The Mac ports these checks to Swift (phone captures over the LAN,
 * import-once expense rows) and proves them against this file. test/expense-refusal-vectors.test.js
 * fails if the file and the lib drift.
 *
 *   node scripts/write-expense-refusal-vectors.js            write the file
 *   node scripts/write-expense-refusal-vectors.js --check    exit 1 if it is out of date
 *
 * The caller passes the shop's LOCAL DAY (YYYY-MM-DD). Anything else, an instant included, is not
 * a day and is refused as bad_date (addRefusal always; deleteRefusal when something is filed). A
 * stored date that is not a day but that a filed return holds, either by its first ten characters or
 * by the raw string the VAT return compares ("2026-08" sorts inside Q3), is refused filed_period on
 * delete and on any money-moving edit.
 * Nothing is converted between zones.
 */
process.env.TZ = 'UTC';   // nothing below reads a clock, but pin it so a run is the same anywhere
const fs = require('fs');
const path = require('path');
const E = require('../lib/expense-book.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'expense-refusal-vectors.json');
const FILED_AT = '2026-10-12T09:00:00.000Z';

// The shops (settings) the cases run against. Marks are written as the apps write them.
const SHOPS = {
  quarterly_q3_filed: { enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q3', filedAt: FILED_AT }] },
  monthly_sep_filed: { enableVat: true, vatFilingFrequency: 'monthly', vatFiledPeriods: [{ period: '2026-09', filedAt: FILED_AT }] },
  // A month filed while the shop filed monthly, read by the MARK's own dates after it went quarterly.
  quarterly_with_old_monthly_mark: { enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: ['2026-05'] },
  no_filed_periods: { enableVat: true, vatFilingFrequency: 'quarterly' },
  empty_filed_periods: { enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [] },
  unreadable_marks_only: { enableVat: true, vatFiledPeriods: ['2026-Q9', { period: 'nope' }, 42, null] },
  settings_lost: { enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q3' }], settingsLostAt: '2026-12-01T08:00:00.000Z' },
};

// The days an add or a delete is asked about.
const DAYS = [
  ['the first day of the filed quarter', '2026-07-01'],
  ['the last day of the filed quarter', '2026-09-30'],
  ['the day after it', '2026-10-01'],
  ['the day before it', '2026-06-30'],
  ['inside a filed month (monthly)', '2026-09-15'],
  ['the last day of a filed month', '2026-05-31'],
  ['the first day after a filed month', '2026-06-01'],
  ['an instant late on the filed quarter\'s last day, local +03:00: not a day', '2026-09-30T23:30:00+03:00'],
  ['an instant just after midnight the next day, local +03:00: not a day', '2026-10-01T00:30:00+03:00'],
  ['an instant in UTC whose written date is still the last day', '2026-09-30T22:30:00.000Z'],
  ['malformed: a 13th month', '2026-13-10'],
  ['malformed: not a date', 'yesterday'],
  ['malformed: empty', ''],
  ['malformed: 31 February', '2026-02-31'],
  ['malformed: 29 February in a common year', '2026-02-29'],
  ['a real leap day, inside no filed period', '2024-02-29'],
  // Years 0000-0099: Date.UTC maps them to 19xx, so isExpenseDay cannot confirm them as the day written: not a day (Mac lane, Dec 5)
  ['a year below 100 (0099): not a day', '0099-01-01'],
  ['a year below 100 (0050): not a day', '0050-06-15'],
  ['the first year it reads (0100): a real day, inside no filed period', '0100-01-01'],
  // TRUNCATED: not a day, but the VAT return counts it by its raw string (vat-return.js), so it IS in a filed Q3
  ['truncated to the month, inside the filed quarter as the return reads it', '2026-08'],
  ['truncated day, inside the filed quarter as the return reads it', '2026-08-1'],
  ['a trailing dash, inside the filed quarter as the return reads it', '2026-08-'],
  ['truncated to the month after the quarter', '2026-10'],
  ['an instant in the middle of the filed quarter', '2026-08-15T10:00:00.000Z'],
];

const ADD_SHOPS = ['quarterly_q3_filed', 'monthly_sep_filed', 'quarterly_with_old_monthly_mark', 'no_filed_periods', 'empty_filed_periods', 'unreadable_marks_only', 'settings_lost'];

function addCases() {
  const out = [];
  for (const shop of ADD_SHOPS) {
    for (const [name, day] of DAYS) {
      out.push({ name: `${shop}: ${name}`, shop, day, expect: E.addRefusal(day, { settings: SHOPS[shop] }) });
    }
  }
  out.push({ name: 'no settings at all: fails closed', shop: null, day: '2026-08-01', expect: E.addRefusal('2026-08-01', {}) });
  out.push({ name: 'settings not an object: fails closed', shop: null, settings: 'x', day: '2026-08-01', expect: E.addRefusal('2026-08-01', { settings: 'x' }) });
  out.push({ name: 'this run says the settings did not load (settingsLoaded false)', shop: 'quarterly_q3_filed', settingsLoaded: false, day: '2026-10-05',
    expect: E.addRefusal('2026-10-05', { settings: SHOPS.quarterly_q3_filed, settingsLoaded: false }) });
  return out;
}

function deleteCases() {
  const out = [];
  for (const shop of ['quarterly_q3_filed', 'monthly_sep_filed', 'quarterly_with_old_monthly_mark', 'no_filed_periods', 'settings_lost']) {
    for (const [name, day] of DAYS) {
      const expense = { id: 'EX-1', date: day, amount: 115, vatAmount: 15, category: 'materials' };
      out.push({ name: `${shop}: ${name}`, shop, expense, expect: E.deleteRefusal(expense, { settings: SHOPS[shop] }) });
    }
  }
  out.push({ name: 'no expense: nothing to refuse', shop: 'quarterly_q3_filed', expense: null, expect: E.deleteRefusal(null, { settings: SHOPS.quarterly_q3_filed }) });
  out.push({ name: 'no settings: fails closed', shop: null, expense: { id: 'EX-1', date: '2026-10-05', amount: 10 }, expect: E.deleteRefusal({ id: 'EX-1', date: '2026-10-05', amount: 10 }, {}) });
  return out;
}

// Edits: only the refusal matters here (the rest of the record is editExpense's own contract).
const base = (date, over) => Object.assign({ id: 'EX-1', date, amount: 115, vatAmount: 15, category: 'materials', note: 'filament', createdAt: '2026-08-01T10:00:00.000Z' }, over || {});
/** An expense with NO category field at all (older books, phone captures). */
const uncategorised = (date) => { const e = base(date); delete e.category; return e; };
const inputOf = (e, over) => Object.assign({ date: e.date, amount: e.amount, vatAmount: e.vatAmount, category: e.category, note: e.note }, over || {});
const EDITS = [
  ['amount changed, inside the filed quarter: refused', 'quarterly_q3_filed', base('2026-08-15'), { amount: 230 }],
  ['VAT changed, inside the filed quarter: refused', 'quarterly_q3_filed', base('2026-08-15'), { vatAmount: 10 }],
  ['category changed, inside the filed quarter: refused', 'quarterly_q3_filed', base('2026-08-15'), { category: 'utilities' }],
  ['a note only, inside the filed quarter: allowed', 'quarterly_q3_filed', base('2026-08-15'), { note: 'filament, black' }],
  ['the same amount to the halala (115.004), inside: not a change, allowed', 'quarterly_q3_filed', base('2026-08-15'), { amount: 115.004 }],
  ['moved INTO the filed quarter from an open day: refused', 'quarterly_q3_filed', base('2026-10-05'), { date: '2026-09-10' }],
  ['moved OUT of the filed quarter to an open day: refused', 'quarterly_q3_filed', base('2026-09-10'), { date: '2026-10-05' }],
  ['moved within open days: allowed', 'quarterly_q3_filed', base('2026-10-05'), { date: '2026-11-02' }],
  ['amount changed on an open day: allowed', 'quarterly_q3_filed', base('2026-10-05'), { amount: 230 }],
  ['moved onto the filed quarter\'s last day: refused', 'quarterly_q3_filed', base('2026-10-01'), { date: '2026-09-30' }],
  ['moved off the filed quarter\'s first day to the day before: refused', 'quarterly_q3_filed', base('2026-07-01'), { date: '2026-06-30' }],
  ['monthly: amount changed inside the filed month: refused', 'monthly_sep_filed', base('2026-09-15'), { amount: 230 }],
  ['monthly: amount changed the month after: allowed', 'monthly_sep_filed', base('2026-10-15'), { amount: 230 }],
  ['an old monthly mark under a quarterly shop protects its month', 'quarterly_with_old_monthly_mark', base('2026-05-20'), { amount: 230 }],
  ['... but not the rest of that quarter', 'quarterly_with_old_monthly_mark', base('2026-06-20'), { amount: 230 }],
  ['no filed periods: allowed', 'no_filed_periods', base('2026-08-15'), { amount: 230 }],
  ['settings lost, money moved: refused settings_lost', 'settings_lost', base('2026-10-05'), { amount: 230 }],
  ['settings lost, a note only: allowed (no money moved)', 'settings_lost', base('2026-10-05'), { note: 'x' }],
  ['no settings, money moved: fails closed', null, base('2026-10-05'), { amount: 230 }],
  ['no settings, a note only: allowed', null, base('2026-10-05'), { note: 'x' }],
  ['BAD DATE stored, edited to a valid OPEN day: allowed (how the owner fixes it)', 'quarterly_q3_filed', base('2026-13-10'), { date: '2026-10-05' }],
  ['BAD DATE stored, edited to a day in a FILED period: refused filed_period', 'quarterly_q3_filed', base('2026-13-10'), { date: '2026-08-10' }],
  ['BAD DATE stored, a note-only edit keeping it: refused bad_date', 'quarterly_q3_filed', base('2026-13-10'), { note: 'x' }],
  ['a good expense edited to a malformed date: refused bad_date', 'quarterly_q3_filed', base('2026-10-05'), { date: '2026-02-31' }],
  ['BAD DATE stored, no filed periods, fixed to a valid day: allowed', 'no_filed_periods', base('yesterday'), { date: '2026-10-05' }],
  ['a year below 100 stored (0050-06-15), a note-only edit keeping it: refused bad_date', 'quarterly_q3_filed', base('0050-06-15'), { note: 'x' }],
  ['a year below 100 stored (0050-06-15), fixed to an open day: allowed', 'quarterly_q3_filed', base('0050-06-15'), { date: '2026-10-05' }],
  // A TRUNCATED stored date is IN the filed return (vat-return.js reads the raw string): it may not be moved out or changed
  ['TRUNCATED "2026-08" stored (in filed Q3 as the return reads it), moved to an open day: refused filed_period', 'quarterly_q3_filed', base('2026-08'), { date: '2026-10-05' }],
  ['TRUNCATED "2026-08-1" stored, moved to an open day with the amount changed: refused filed_period', 'quarterly_q3_filed', base('2026-08-1'), { date: '2026-10-05', amount: 230 }],
  ['TRUNCATED "2026-08-" stored, moved to an open day: refused filed_period', 'quarterly_q3_filed', base('2026-08-'), { date: '2026-10-05' }],
  ['TRUNCATED "2026-10" stored (after the quarter), fixed to an open day: allowed', 'quarterly_q3_filed', base('2026-10'), { date: '2026-10-05' }],
  ['an INSTANT stored inside the filed quarter, moved to an open day: refused filed_period', 'quarterly_q3_filed', base('2026-08-15T10:00:00.000Z'), { date: '2026-10-05' }],
  // NO CATEGORY stored: blank is not 'other' (the accounting export books them to different accounts), so an
  // edit that leaves it blank or 'other' keeps it absent and moves no money; a NAMED category is a real change
  ['NO category stored, a note-only edit inside the filed quarter: allowed, the category stays absent', 'quarterly_q3_filed', uncategorised('2026-08-15'), { note: 'filament, black' }],
  ['NO category stored, given a named category inside the filed quarter: refused filed_period', 'quarterly_q3_filed', uncategorised('2026-08-15'), { category: 'filament' }],
  ['NO category stored, given a named category in an open period: allowed', 'quarterly_q3_filed', uncategorised('2026-10-05'), { category: 'filament' }],
  ['NO category stored, the edit says other, in an open period: allowed, the category stays absent', 'quarterly_q3_filed', uncategorised('2026-10-05'), { category: 'other', note: 'x' }],
  ['a BLANK category stored is the same as none: a note-only edit inside the filed quarter is allowed and it stays blank', 'quarterly_q3_filed', base('2026-08-15', { category: '' }), { note: 'x' }],
  ['NO category stored, the edit says other, INSIDE the filed quarter: allowed, the category stays absent', 'quarterly_q3_filed', uncategorised('2026-08-15'), { category: 'other', note: 'x' }],
  ['a BLANK category stored, the edit says other, INSIDE the filed quarter: allowed, it stays blank', 'quarterly_q3_filed', base('2026-08-15', { category: '' }), { category: 'other', note: 'x' }],
  ['a NULL category stored, the edit leaves it blank, INSIDE the filed quarter: allowed, it stays null', 'quarterly_q3_filed', base('2026-08-15', { category: null }), { category: '', note: 'x' }],
];

function editCases() {
  return EDITS.map(([name, shop, expense, change]) => {
    const r = E.editExpense(expense, inputOf(expense, change), { settings: shop ? SHOPS[shop] : undefined, now: '2026-12-05T10:00:00.000Z', today: '2026-12-05', expenses: [expense] });
    const expect = r.refused ? (r.period ? { refused: r.refused, period: r.period } : { refused: r.refused }) : { ok: true };
    // Where the stored expense had no category, what the edit leaves it with: absent is null.
    if (!r.refused && (expense.category === undefined || expense.category === null || expense.category === '')) {
      expect.category = r.expense.category === undefined ? null : r.expense.category;
    }
    return { name, shop, expense, input: inputOf(expense, change), expect };
  });
}

function build() {
  return {
    about: 'Generated by scripts/write-expense-refusal-vectors.js from lib/expense-book.js (the reference). Do not edit by hand. '
      + 'An answer is null (allowed) or { refused, period? }: bad_date (not a real YYYY-MM-DD day: addRefusal ALWAYS, checked first; '
      + 'deleteRefusal only when the shop has a readable filed return; editExpense when the date it would have after the edit is not one), '
      + 'but a stored date that is not a day and that a filed return HOLDS is filed_period on delete and on a money-moving edit: held means its first ten characters are in the mark, '
      + 'or the RAW string sorts inside it (raw >= from && raw <= to, exactly as lib/vat-return.js counts an expense: "2026-08" is in a filed Q3), '
      + 'filed_period (a FILED VAT return covers the day; period is its key), '
      + 'settings_lost (settings.settingsLostAt set, or the run says settingsLoaded false), no_settings (no settings object: FAILS CLOSED). '
      + 'A day is the shop\'s local YYYY-MM-DD; an instant is not one (bad_date), and nothing is converted between zones; a mark is read by '
      + 'its OWN dates (a monthly mark still protects its month after the shop went quarterly); unreadable marks are dropped. '
      + 'Sections: shops (the settings each case names), add (addRefusal(day, { settings })), delete (deleteRefusal(expense, { settings })), '
      + 'edit (editExpense(expense, input, ctx) reduced to { ok: true } or { refused, period? }; where the stored expense had NO category, '
      + 'an allowed edit also says the category it leaves, null for absent: blank or other in the input keeps it absent, since blank is not '
      + 'other in the accounting export; refused only when the date, amount, VAT '
      + '(to the halala) or category change and a filed return covers the OLD or the NEW date; a note-only edit is never refused).',
    shops: SHOPS,
    add: addCases(),
    delete: deleteCases(),
    edit: editCases(),
  };
}

if (require.main === module) {
  const text = JSON.stringify(build(), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (now !== text) { console.error('test/fixtures/expense-refusal-vectors.json is out of date: node scripts/write-expense-refusal-vectors.js'); process.exit(1); }
    console.log('expense-refusal vectors up to date');
  } else {
    fs.writeFileSync(OUT, text);
    const d = build();
    console.log('wrote', path.relative(process.cwd(), OUT), `add ${d.add.length}, delete ${d.delete.length}, edit ${d.edit.length}`);
  }
}

module.exports = { build, OUT };
