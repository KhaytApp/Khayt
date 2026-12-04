'use strict';
/**
 * The accounting journal balances per job, and its Customer Credit and A/R net to what the book
 * says (#2981 read, Dev Hub, Dec 4): money after a void is the customer's credit, a carry moves it
 * onto the new job's A/R, a later shrink is an adjustment row, and a voided invoice is reversed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const M = require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const { journalRowsFor } = require('../lib/journal-rows.js');

const settings = { currency: 'SAR' };
const ctxOf = (orders) => ({ orders, settings, clients: [], today: '2026-12-04' });
const r2 = (n) => Math.round(n * 100) / 100;
const net = (rows, account) => r2(rows.filter((r) => r[4] === account).reduce((s, r) => s + (+r[6] || 0) - (+r[5] || 0), 0));   // credit − debit
const balanced = (rows) => r2(rows.reduce((s, r) => s + (+r[5] || 0) - (+r[6] || 0), 0)) === 0;

function scenario() {
  // V: 300 invoiced, voided, then 400 received online after the void, 50 of it refunded.
  const V = { id: 'V', status: 'completed', date: '2026-11-01', price: 300, currency: 'SAR', voidedAt: '2026-11-02' };
  P.recordPayment(V, { amount: 400, paidAt: '2026-11-03' }, { settings, received: true, orders: [V] });
  // N: the new job, 500; 300 of the owed-back money carried onto it.
  const N = { id: 'N', status: 'completed', date: '2026-11-05', price: 500, currency: 'SAR' };
  const book = [V, N];
  P.recordRefundAfterVoid(V, { amount: 50, at: '2026-11-04', method: 'cash' }, book);
  P.carryAfterVoid(V, N, { id: 'c1', amount: 300, at: '2026-11-06' }, ctxOf(book));
  return { V, N, book };
}

test('every job balances; Customer Credit nets to what is owed back; each A/R to what the job owes', () => {
  const { V, N, book } = scenario();
  const rows = (o) => journalRowsFor(o, ctxOf(book));
  for (const o of book) assert.ok(balanced(rows(o)), o.id + ' balances');
  const all = [...rows(V), ...rows(N)];
  assert.equal(net(all, 'Customer Credit'), P.owedBackOf(V, book), '400 in − 50 refunded − 300 carried = 50 owed back');
  assert.equal(P.owedBackOf(V, book), 50);
  assert.equal(0 - net(rows(V), 'Accounts Receivable'), 0, 'the voided invoice leaves nothing in A/R');
  assert.equal(0 - net(rows(N), 'Accounts Receivable'), M.orderOwedBase(N, ctxOf(book)), 'N\'s A/R is what it owes: 500 − 300');
  assert.equal(net(rows(V), 'Revenue'), 0, 'a voided invoice is not revenue');
});

test('a later price cut is an ADJUSTMENT row: the carry\'s first row is never rewritten', () => {
  const { V, N, book } = scenario();
  const before = journalRowsFor(N, ctxOf(book)).filter((r) => r[2] === 'Transfer');
  N.price = 200;
  N.updatedAt = '2026-11-20T09:00:00Z';
  const rows = journalRowsFor(N, ctxOf(book));
  assert.deepEqual(rows.filter((r) => r[2] === 'Transfer'), before, 'the transfer as first booked');
  const adj = rows.filter((r) => r[2] === 'Transfer adjustment');
  assert.deepEqual(adj.map((r) => [r[0], r[4], r[5], r[6]]), [['2026-11-20', 'Accounts Receivable', '100.00', ''], ['2026-11-20', 'Customer Credit', '', '100.00']]);
  assert.ok(balanced(rows));
  const all = [...journalRowsFor(V, ctxOf(book)), ...rows];
  assert.equal(net(all, 'Customer Credit'), P.owedBackOf(V, book), '100 back in owed back');
  assert.equal(0 - net(rows, 'Accounts Receivable'), M.orderOwedBase(N, ctxOf(book)));
});

test('a voided invoice with tax: reversed in the invoice\'s own proportion; still balances', () => {
  const o = { id: 'T', status: 'completed', date: '2026-11-01', price: 115, currency: 'SAR', voidedAt: '2026-11-03', creditNotes: [{ amount: 23, issuedAt: '2026-11-02' }] };
  const rows = journalRowsFor(o, { orders: [o], net: (p) => ({ subtotal: r2(p / 1.15), taxTotal: r2(p - p / 1.15) }) });
  assert.ok(balanced(rows));
  assert.equal(0 - net(rows, 'Accounts Receivable'), 0);
});

test('the export builds each job\'s rows with the shared function and the book', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/integrations.js'), 'utf8');
  assert.match(src, /KhaytJournalRows\.journalRowsFor\(o, \{[^}]*orders: printLog/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer/index.html'), 'utf8'), /<script src="\.\.\/lib\/journal-rows\.js"><\/script>/);
});

test('a tax-on-top shop: the invoice debits the BILL, so the job balances and the 115 paid clears it', () => {
  const o = { id: 'X', status: 'completed', date: '2026-11-01', price: 100, currency: 'SAR', paidAmount: 115, paidAt: '2026-11-02' };
  const rows = journalRowsFor(o, { orders: [o], net: (p) => ({ subtotal: p, taxTotal: r2(p * 0.15) }) });
  assert.ok(balanced(rows));
  assert.equal(0 - net(rows, 'Accounts Receivable'), 0, 'paid in full leaves nothing owed');
  assert.equal(net(rows, 'VAT Payable'), 15);
  const v = Object.assign({}, o, { id: 'Y', paidAmount: 0, voidedAt: '2026-11-03' });
  const vr = journalRowsFor(v, { orders: [v], net: (p) => ({ subtotal: p, taxTotal: r2(p * 0.15) }) });
  assert.ok(balanced(vr));
  assert.deepEqual([net(vr, 'Accounts Receivable'), net(vr, 'Revenue'), net(vr, 'VAT Payable')], [0, 0, 0], 'a void clears all three');
});
