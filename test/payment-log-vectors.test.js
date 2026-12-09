'use strict';
// #3108 phase 2 (#54): payments as dated facts. The vectors are what the rule writes; a clear is a dated
// reversal; the statement names it; the journal balances on every day; a legacy undated payment stays
// undated in the cash flow.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/business-scope.js');
require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
require('../lib/invoice-reversal.js');
const { journalRowsFor, paymentLogRows } = require('../lib/journal-rows.js');
const { cashFlow } = require('../lib/cash-flow.js');

const settings = { currency: 'SAR' };

test('the vectors are what the rule writes', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-payment-log-vectors.js'), '--check']);
});

test('Clear payment is a dated reversal: the payment keeps its day, the clearing is its own entry', () => {
  const o = { id: 'C', price: 500, status: 'completed', date: '2026-11-01' };
  P.recordPayment(o, { amount: 500, paidAt: '2026-11-03' }, { settings, today: '2026-11-03' });
  P.clearPayment(o, { settings, today: '2026-12-02', orders: [o], clients: [] });
  assert.deepEqual(o.paymentLog.map((e) => [e.at, e.amount, e.why || null]), [['2026-11-03', 500, null], ['2026-12-02', -500, 'cleared']]);
  assert.equal(o.paidAmount, 0);
  const rows = journalRowsFor(o, { orders: [o], settings, currency: 'SAR' }).filter((r) => r[2] === 'Payment');
  assert.deepEqual(rows.map((r) => [r[0], r[3], r[4], r[5], r[6]]), [
    ['2026-11-03', 'Payment for C', 'Cash / Bank', '500.00', ''],
    ['2026-11-03', 'Payment for C', 'Accounts Receivable', '', '500.00'],
    ['2026-12-02', 'Payment cleared: C', 'Accounts Receivable', '500.00', ''],
    ['2026-12-02', 'Payment cleared: C', 'Cash / Bank', '', '500.00'],
  ]);
});

test('a lowering is dated the day it is made, never the payment\'s own day', () => {
  const o = { id: 'L', price: 500, status: 'completed', date: '2026-11-01' };
  P.recordPayment(o, { amount: 500, paidAt: '2026-11-03' }, { settings, today: '2026-11-03' });
  P.recordPayment(o, { amount: 300, paidAt: '2026-11-03' }, { settings, today: '2026-12-09' });
  assert.deepEqual(o.paymentLog.map((e) => [e.at, e.amount]), [['2026-11-03', 500], ['2026-12-09', -200]]);
});

test('money held with no day recorded stays undated in the cash flow after a clear', () => {
  const o = { id: 'U', price: 300, status: 'completed', date: '2026-11-01', paidAmount: 300, paidGross: true };
  P.clearPayment(o, { settings, today: '2026-12-02', orders: [o], clients: [] });
  assert.equal(o.paymentLog[0].noDate, true);
  const f = cashFlow({ orders: [o], expenses: [], endMonth: '2026-12', months: 2, settings }, { revenueOf: (x) => +x.price, countsForBusiness: () => true, toBase: (n) => n });
  assert.equal(f.totals.undated, 300, 'the old payment is still undated, as before the clear');
  assert.equal(f.rows.find((m) => m.month === '2026-12').paidOut, 300, 'the clearing is money out in December');
});

test('the log is used only when it is the whole story, at the row currency\'s digits', () => {
  const o = { id: 'M', price: 100, paidAmount: 100, paymentLog: [{ at: '2026-11-01', amount: 60 }, { at: '2026-11-02', amount: 30 }] };
  assert.equal(paymentLogRows(o, 100, (n) => Math.round(n * 100) / 100), null, 'adds up to 90, not 100');
  o.paymentLog.push({ at: '2026-11-03', amount: 10 });
  assert.deepEqual(paymentLogRows(o, 100, (n) => Math.round(n * 100) / 100).map((e) => e.amount), [60, 30, 10]);
  assert.equal(paymentLogRows(o, 99, (n) => Math.round(n * 100) / 100), null, 'not the cash the journal books');
});

test('the statement says "Payment cleared" for a clearing (words in all 9 languages)', () => {
  const fs = require('node:fs');
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', lang + '.js'), 'utf8');
    assert.match(src, /"cl\.stmt_line_payment_cleared": "[^"]+"/, lang);
    assert.match(src, /"cl\.stmt_line_payment_lowered": "[^"]+"/, lang);
  }
  const sd = fs.readFileSync(path.join(__dirname, '..', 'lib', 'shop-documents.js'), 'utf8');
  assert.match(sd, /if \(amt < 0\) line\.lowered = e\.why === 'cleared' \? 'cleared' : 'lowered';/);
  assert.match(sd, /'cl\.stmt_line_payment_' \+ l\.lowered/);
});
