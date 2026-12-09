'use strict';
// Money fuzz r2 (Dec 9): a credit note on a job that is already paid.
const { test } = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');
const Rev = require('../lib/invoice-reversal.js');
const { cashFlow } = require('../lib/cash-flow.js');
const { journalRowsFor } = require('../lib/journal-rows.js');

const settings = { currency: 'SAR', shopName: 'S' };
const job = (id, price, paid) => ({ id, status: 'completed', date: '2026-10-01', price, paidAmount: paid, paidGross: true, paidAt: '2026-10-05', paymentMethod: 'cash',
  paymentLog: paid > 0 ? [{ at: '2026-10-05', amount: paid, method: 'cash' }] : undefined });
const note = (o, amount, at, s) => Rev.creditNote(o, { amount, now: at + 'T09:00:00.000Z', id: 'CN' + amount, settings: s === undefined ? settings : s });
const flowTotal = (o) => cashFlow({ orders: [o], expenses: [], endMonth: '2026-12', months: 3, settings },
  { revenueOf: (x) => (+x.price || 0) - (x.creditNotes || []).reduce((s, n) => s + n.amount, 0), countsForBusiness: () => true, toBase: (n) => n })
  .rows.reduce((s, m) => s + m.collected - m.paidOut, 0);
const acct = (o, name) => journalRowsFor(o, { orders: [o], settings, currency: 'SAR' }).filter((r) => r[4] === name).reduce((s, r) => s + (+r[5] || 0) - (+r[6] || 0), 0);

test('the shared vectors are what the rules say (regenerate with scripts/write-credit-note-paid-vectors.js)', { timeout: 60000 }, () => {
  require('node:child_process').execFileSync(process.execPath, [require('node:path').join(__dirname, '..', 'scripts', 'write-credit-note-paid-vectors.js'), '--check'],
    { stdio: 'pipe', env: Object.assign({}, process.env, { TZ: 'UTC' }) });
});

test('(a) cash flow counts what was paid, not paid scaled by the credited share', () => {
  const o = job('A', 1000, 500);
  note(o, 300, '2026-11-10');
  assert.equal(Math.round(flowTotal(o)), 500);
  assert.equal(Math.round(acct(o, 'Cash / Bank')), 500);
});

test('(b) a note that takes the bill below what was paid: the difference is owed back, refundable, A/R closes', () => {
  const o = job('B', 1000, 1000);
  note(o, 300, '2026-11-10');
  assert.equal(o.paidAmount, 700);
  assert.equal(P.owedBackOf(o, [o], { settings }), 300);
  assert.equal(Math.round(acct(o, 'Accounts Receivable')), 0);
  assert.equal(Math.round(acct(o, 'Cash / Bank')), 1000, 'no cash moved');
  assert.equal(Math.round(flowTotal(o)), 1000);
  const r = P.recordRefund(o, { amount: 300, at: '2026-11-11' }, [o], { settings });
  assert.ok(!r.refused, JSON.stringify(r));
  // A note within what is still owed keeps nothing.
  const partial = job('B2', 1000, 500);
  note(partial, 300, '2026-11-10');
  assert.equal(partial.paidAmount, 500);
  assert.equal(P.owedBackOf(partial, [partial], { settings }), 0);
});

test('(b) without the shop\'s own settings nothing is moved (a tax-on-top bill cannot be told)', () => {
  const o = job('B3', 1000, 1000);
  note(o, 300, '2026-11-10', null);
  assert.equal(o.paidAmount, 1000);
  assert.equal(o.overpaid, undefined);
});

test('(c) credited in full by two notes is credited in full, whatever the float sum', () => {
  const two = job('C', 1390.65, 1390.65);
  note(two, 1038.81, '2026-11-10');
  note(two, Rev.creditRoom(two), '2026-11-11');
  assert.ok(two.creditedAt, 'creditedAt set');
  let s = 7, miss = 0;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 3000; i++) {
    const price = Math.round((20 + r() * 4000) * 100) / 100;
    const a = Math.round(price * r() * 100) / 100;
    if (a <= 0 || a >= price) continue;
    const o = job('x', price, price);
    note(o, a, '2026-11-10');
    note(o, Rev.creditRoom(o), '2026-11-11');
    if (!o.creditedAt) miss++;
  }
  assert.equal(miss, 0);
});
