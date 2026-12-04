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
  N.editHistory = [{ at: '2026-11-20T09:00:00Z', fields: { price: { from: 500, to: 200 } } }];
  N.updatedAt = '2026-12-01T09:00:00Z';   // a later unrelated save: NOT what dates it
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

// ── Dev Hub's final read of #2981 (Dec 4): credit notes split and grossed up; every change appended ──

const T = require('../lib/tax.js');
const taxNet = (settingsOf) => (p) => { const t = T.computeTax(p, T.profileFromSettings(settingsOf)); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; };
const INCL = { currency: 'SAR', tax: { mode: 'inclusive', rates: [{ name: 'VAT', percent: 15 }] } };
const EXCL = { currency: 'SAR', tax: { mode: 'exclusive', rates: [{ name: 'VAT', percent: 15 }] } };

test('inclusive shop, 500 with a 100 credit note then voided: revenue, VAT and A/R all close to 0.00', () => {
  const o = { id: 'I', status: 'completed', date: '2026-11-01', price: 500, currency: 'SAR', creditNotes: [{ id: 'CN1', amount: 100, issuedAt: '2026-11-02' }], voidedAt: '2026-11-03' };
  const rows = journalRowsFor(o, { orders: [o], settings: INCL, net: taxNet(INCL) });
  assert.ok(balanced(rows));
  assert.deepEqual([net(rows, 'Revenue'), net(rows, 'VAT Payable'), net(rows, 'Accounts Receivable')], [0, 0, 0]);
  const cn = rows.filter((r) => r[2] === 'Credit Note');
  assert.deepEqual(cn.map((r) => [r[4], r[5], r[6]]), [['Revenue', '86.96', ''], ['VAT Payable', '13.04', ''], ['Accounts Receivable', '', '100.00']],
    'the note takes its share of the tax');
});

test('tax-on-top shop, a credit note is grossed up to the due: A/R is what the job owes', () => {
  const o = { id: 'E', status: 'completed', date: '2026-11-01', price: 400, currency: 'SAR', creditNotes: [{ id: 'CN2', amount: 100, issuedAt: '2026-11-02' }] };
  const ctx = { orders: [o], settings: EXCL, net: taxNet(EXCL) };
  const rows = journalRowsFor(o, ctx);
  assert.ok(balanced(rows));
  assert.equal(0 - net(rows, 'Accounts Receivable'), M.orderOwedBase(o, { settings: EXCL, orders: [o] }), '460 − 115 = 345');
  assert.equal(0 - net(rows, 'Accounts Receivable'), 345);
  assert.equal(net(rows, 'VAT Payable'), 45, '60 − 15');
});

test('a carry REMOVED later: the transfer stays, and a reversal is appended on the removal day', () => {
  const { V, N, book } = scenario();
  const before = journalRowsFor(N, ctxOf(book));
  const out = P.removeCarry(N, Object.assign(ctxOf(book), { now: '2026-11-25T10:00:00Z' }));
  assert.ok(out.removed);
  assert.equal(N.carriesRemoved.length, 1);
  assert.equal(N.carriesRemoved[0].removedAt, '2026-11-25T10:00:00Z');
  const after = journalRowsFor(N, ctxOf(book));
  for (const r of before) assert.ok(after.some((x) => JSON.stringify(x) === JSON.stringify(r)), 'no earlier row changed or vanished: ' + r.join('|'));
  const rev = after.filter((r) => r[2] === 'Transfer reversal');
  assert.deepEqual(rev.map((r) => [r[0], r[4], r[5], r[6]]), [['2026-11-25', 'Accounts Receivable', '300.00', ''], ['2026-11-25', 'Customer Credit', '', '300.00']]);
  assert.ok(balanced(after));
  assert.equal(net([...journalRowsFor(V, ctxOf(book)), ...after], 'Customer Credit'), P.owedBackOf(V, book), 'the money is owed back again');
});

test('removeCarry needs a time: without ctx.now nothing is removed', () => {
  const { N, book } = scenario();
  const out = P.removeCarry(N, ctxOf(book));
  assert.equal(out.removed, null);
  assert.equal(out.error, 'no_time');
  assert.ok(N.carriedFrom, 'the carry is still there');
  assert.equal(N.carriesRemoved, undefined);
});

test('the job carried ONTO is voided: the transfer stays, a reversal is appended on the void day', () => {
  const { V, N, book } = scenario();
  const before = journalRowsFor(N, ctxOf(book)).filter((r) => r[2] === 'Transfer');
  N.voidedAt = '2026-11-28T12:00:00Z';
  const rows = journalRowsFor(N, ctxOf(book));
  assert.deepEqual(rows.filter((r) => r[2] === 'Transfer'), before);
  assert.deepEqual(rows.filter((r) => r[2] === 'Transfer reversal').map((r) => [r[0], r[4], r[5]]), [['2026-11-28', 'Accounts Receivable', '300.00'], ['2026-11-28', 'Customer Credit', '']]);
  assert.ok(balanced(rows));
  assert.equal(0 - net(rows, 'Accounts Receivable'), 0, 'a voided job owes nothing');
  assert.equal(net([...journalRowsFor(V, ctxOf(book)), ...rows], 'Customer Credit'), P.owedBackOf(V, book));
});

test('the adjustment is dated by a stored event, never today: with none it takes the carry\'s day', () => {
  const { N, book } = scenario();
  N.price = 200;   // no editHistory, no payment, no credit note after the carry
  const a1 = journalRowsFor(N, Object.assign(ctxOf(book), { today: '2026-12-04' })).filter((r) => r[2] === 'Transfer adjustment');
  const a2 = journalRowsFor(N, Object.assign(ctxOf(book), { today: '2027-01-31' })).filter((r) => r[2] === 'Transfer adjustment');
  assert.equal(a1[0][0], '2026-11-06');
  assert.deepEqual(a1, a2, 'the same rows on any day the export is run');
});

test('a job holding a carry cannot be deleted; one whose carry was removed counts as paid', () => {
  const R = require('../lib/record-delete.js');
  const { N, book } = scenario();
  delete N.invoiceNum; delete N.invoiceNumber;
  assert.deepEqual(R.canDeleteOrder(N), { ok: false, reason: 'carried' });
  P.removeCarry(N, Object.assign(ctxOf(book), { now: '2026-11-25T10:00:00Z' }));
  assert.deepEqual(R.canDeleteOrder(N), { ok: false, reason: 'paid' }, 'its dated rows would vanish otherwise');
  const out = R.deleteOrders({ printLog: [Object.assign({}, N, { carriedFrom: { jobId: 'V', amount: 1 } })] }, ['N']);
  assert.equal(out.deleted.length, 0);
});

test('cash paid BEFORE a void is owed back (Turki, Dec 4): the voided job\'s A/R closes, Customer Credit holds it all', () => {
  // 400 paid on a 300 invoice, voided, then 300 more after the void (recordPayment takes the new
  // TOTAL). It used to leave V's A/R at −400 with no account; the void now moves the 400 to
  // Customer Credit, so the customer is owed 700 and the journal says so.
  const V = { id: 'V2', status: 'completed', date: '2026-11-01', price: 300, currency: 'SAR', paidAmount: 400, paidAt: '2026-11-01', voidedAt: '2026-11-02', paidAtVoid: 400 };
  P.recordPayment(V, { amount: 700, paidAt: '2026-11-03' }, { settings, received: true, orders: [V] });
  const rows = journalRowsFor(V, ctxOf([V]));
  assert.ok(balanced(rows));
  assert.equal(0 - net(rows, 'Accounts Receivable'), 0);
  assert.equal(net(rows, 'Customer Credit'), P.owedBackOf(V, [V]));
  assert.equal(net(rows, 'Customer Credit'), 700);
});
