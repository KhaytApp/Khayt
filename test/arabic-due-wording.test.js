'use strict';
// Arabic «استحقاق» is a payment falling due. A job's delivery date is «التسليم» (Dec 2026, the Mac lane's
// review): "Due date" on the job editor, the board, labels and the due-today counts all read «التسليم».
// «استحقاق» stays only where the English is about money (payment, invoice, owed, a milestone, an expense)
// or on the few keys below, each with its reason. A new key that needs it either says so in English or
// joins the list with a reason.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = (lang) => {
  const p = path.join(__dirname, '..', 'renderer', 'locales', lang + '.js');
  delete require.cache[require.resolve(p)];
  const before = globalThis.KhaytLocales;
  globalThis.KhaytLocales = {};
  try {
    const mod = require(p);
    return (mod && typeof mod === 'object' && Object.keys(mod).length > 50) ? mod : Object.values(globalThis.KhaytLocales)[0];
  } finally { globalThis.KhaytLocales = before; }
};

const MONEY = /pay|invoice|owe|milestone|expense|instal|remit|receivabl|balance|amount/i;

// Keys whose English says only "Due" but whose date is money's, not a delivery.
const ALSO_MONEY = {
  'doc.due_date': 'the invoice paper: when the invoice falls due',
  'ppd.due_date': 'a payment plan payment',
  'an.aged_col_due': 'aged receivables',
  'ord.milestone_due': 'a payment milestone',
  'maint.pb_hint': 'a care-plan part falling due, not a job',
  'set.pay_reminder_grace': 'payment reminders: days after the invoice falls due',
};

function misused(ar, en) {
  const bad = [];
  for (const [k, v] of Object.entries(ar)) {
    if (typeof v !== 'string') continue;
    // An Arabic-only plural form (`_two`, `_few`…) has no English of its own: it means what its base key means.
    const said = en[k] !== undefined ? en[k] : (en[k.replace(/_(zero|two|few|many)$/, '')] || '');
    if (/استحقاق/.test(v) && !MONEY.test(said) && !ALSO_MONEY[k]) bad.push(k);
    // "{n} due today" counts jobs to hand over; «مستحقة اليوم» reads as money owed today.
    if (/\bdue (today|tomorrow)\b/i.test(said) && !MONEY.test(said) && /[مت]ستحق|يستحق/.test(v)) bad.push(k);
  }
  return bad;
}

test('Arabic says «التسليم» for a job\'s delivery date; «استحقاق» is kept for money', () => {
  assert.deepEqual(misused(load('ar'), load('en')), []);
});

test('the guard catches a delivery date written as «استحقاق», and lets money keep it', () => {
  const en = { 'oe.due_date': 'Due date', 'x.inv': 'Invoice due date', 'dash.wb_due_today': '{n} due today', 'doc.due_date': 'Due date' };
  const ar = { 'oe.due_date': 'تاريخ الاستحقاق', 'x.inv': 'تاريخ الاستحقاق', 'dash.wb_due_today': '{n} مستحقة اليوم', 'doc.due_date': 'تاريخ الاستحقاق' };
  assert.deepEqual(misused(ar, en), ['oe.due_date', 'dash.wb_due_today']);
});

test('every key the list excuses still exists, so the list cannot rot', () => {
  const ar = load('ar');
  for (const k of Object.keys(ALSO_MONEY)) assert.ok(typeof ar[k] === 'string', k + ' is still a key');
});
