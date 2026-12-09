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

// Minor digits (KhaytCurrencies): a KWD case is computed to the fils, as the app does (#3107 sweep).
require('../lib/currencies.js');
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
  const out = P.removeCarry(N, Object.assign(ctxOf(book), { now: '2026-11-25T10:00:00' }));
  assert.ok(out.removed);
  assert.equal(N.carriesRemoved.length, 1);
  assert.equal(N.carriesRemoved[0].removedAt, '2026-11-25T10:00:00');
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
  N.voidedAt = '2026-11-28T12:00:00';
  const rows = journalRowsFor(N, ctxOf(book));
  assert.deepEqual(rows.filter((r) => r[2] === 'Transfer'), before);
  assert.deepEqual(rows.filter((r) => r[2] === 'Transfer reversal').map((r) => [r[0], r[4], r[5]]), [['2026-11-28', 'Accounts Receivable', '300.00'], ['2026-11-28', 'Customer Credit', '']]);
  assert.ok(balanced(rows));
  assert.equal(0 - net(rows, 'Accounts Receivable'), 0, 'a voided job owes nothing');
  assert.equal(net([...journalRowsFor(V, ctxOf(book)), ...rows], 'Customer Credit'), P.owedBackOf(V, book));
});

test('a job holding a carry cannot be deleted; one whose carry was removed counts as paid', () => {
  const R = require('../lib/record-delete.js');
  const { N, book } = scenario();
  delete N.invoiceNum; delete N.invoiceNumber;
  assert.deepEqual(R.canDeleteOrder(N), { ok: false, reason: 'carried' });
  P.removeCarry(N, Object.assign(ctxOf(book), { now: '2026-11-25T10:00:00' }));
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


// ── #3003 Fable read (Dev Hub, Dec 4): APPEND-ONLY. An exported period never moves. ───────────────
// Every row comes from a fact stored when it happened; a later event only adds rows on its own day.
// The exception, named: editing a job's OWN price rewrites its own invoice row (pre-existing).

const finished = (o) => o && (o.status === 'completed' || o.status === 'delivered');
const rowsOfJob = (book, o) => (finished(o) ? journalRowsFor(o, ctxOf(book)) : []);
const allRows = (book) => book.flatMap((o) => rowsOfJob(book, o));
const monthOf = (rows, m, except) => JSON.stringify(rows.filter((r) => r[0].startsWith(m) && !(except && except(r))));
const notNsInvoice = (r) => r[1] === 'N' && r[2] === 'Invoice';
// Per JOB, not per document number: a credit note's rows carry the note's own id (#3003 Fable read).
const arCredit = (book, id) => { const o = book.find((x) => x && x.id === id); return o ? Math.max(0, net(rowsOfJob(book, o), 'Accounts Receivable')) : 0; };
/** Customer Credit + every job's A/R credit balance = what is owed back, in all; each job balances. */
function invariant(book, label) {
  const rows = allRows(book);
  for (const o of book) assert.ok(balanced(rowsOfJob(book, o)), `${label}: ${o.id} balances`);
  const owed = r2(book.reduce((x, o) => x + P.owedBackOf(o, book), 0));
  const credits = r2(book.reduce((x, o) => x + arCredit(book, o.id), 0));
  assert.equal(r2(net(rows, 'Customer Credit') + credits), owed, `${label}: Customer Credit + A/R credits = owed back`);
  return { rows, owed, cc: net(rows, 'Customer Credit'), nCredit: arCredit(book, 'N') };
}
const cutTo200 = (N) => { N.price = 200; N.editHistory = [{ at: '2026-11-20T09:00:00', fields: { price: { from: 500, to: 200 } } }]; };

test('a later price cut adds NO row: the excess stays as a credit on N\'s A/R; the invariant holds', () => {
  const { V, N, book } = scenario();
  const nov = monthOf(allRows(book), '2026-11', notNsInvoice);
  cutTo200(N);
  const st = invariant(book, 'cut');
  assert.equal(monthOf(st.rows, '2026-11', notNsInvoice), nov, 'November unchanged (but N\'s own invoice row, which its price edit rewrites)');
  assert.ok(!st.rows.some((r) => /adjustment/i.test(r[2])), 'no adjustment row');
  assert.equal(st.nCredit, 100, 'N holds 100 in credit');
  assert.equal(P.owedBackOf(V, book), 150, '400 in − 50 refunded − 200 that still counts');
});

test('(1) price cut 20 Nov, then the carry removed 2 Dec: November does not move; a 300 reversal on 2 Dec', () => {
  const { N, book } = scenario();
  cutTo200(N);
  const nov = monthOf(allRows(book), '2026-11');
  P.removeCarry(N, Object.assign(ctxOf(book), { now: '2026-12-02T10:00:00' }));
  const st = invariant(book, '(1)');
  assert.equal(monthOf(st.rows, '2026-11'), nov);
  assert.deepEqual(st.rows.filter((r) => r[2] === 'Transfer reversal').map((r) => [r[0], r[4], r[5], r[6]]),
    [['2026-12-02', 'Accounts Receivable', '300.00', ''], ['2026-12-02', 'Customer Credit', '', '300.00']]);
});

test('(2) a payment on N on 10 Dec moves nothing already dated', () => {
  const { N, book } = scenario();
  cutTo200(N);
  const before = allRows(book);
  P.recordPayment(N, { amount: 100, paidAt: '2026-12-10' }, { settings, orders: book });
  const after = invariant(book, '(2)').rows;
  assert.equal(monthOf(after, '2026-11'), monthOf(before, '2026-11'));
  assert.ok(after.filter((r) => r[0].startsWith('2026-11')).every((r) => before.some((b) => JSON.stringify(b) === JSON.stringify(r))));
});

test('(3) N voided 28 Nov, then 250 received on N 5 Dec: the 28 Nov reversal stays 300, nothing added to November', () => {
  const { N, book } = scenario();
  N.voidedAt = '2026-11-28';
  const nov = monthOf(allRows(book), '2026-11');
  P.recordPayment(N, { amount: 250, paidAt: '2026-12-05' }, { settings, received: true, orders: book });
  const st = invariant(book, '(3)');
  assert.equal(monthOf(st.rows, '2026-11'), nov);
  assert.deepEqual(st.rows.filter((r) => r[2] === 'Transfer reversal').map((r) => [r[0], r[5] || r[6]]), [['2026-11-28', '300.00'], ['2026-11-28', '300.00']]);
});

test('(4) N voided 28 Nov, then the carry removed 2 Dec: the reversal stays on 28 Nov; December gains no carry row', () => {
  const { N, book } = scenario();
  N.voidedAt = '2026-11-28';
  const nov = monthOf(allRows(book), '2026-11');
  const out = P.removeCarry(N, Object.assign(ctxOf(book), { now: '2026-12-02T10:00:00' }));
  assert.ok(out.removed, 'removing a carry from a voided job is allowed: it changes no row');
  const st = invariant(book, '(4)');
  assert.equal(monthOf(st.rows, '2026-11'), nov);
  assert.ok(!st.rows.some((r) => r[0].startsWith('2026-12') && /Transfer/.test(r[2])));
});

test('(b) the carry removed 20 Nov (exported), N voided 3 Dec: the reversal stays on 20 Nov; December gains no carry row', () => {
  const { N, book } = scenario();
  P.removeCarry(N, Object.assign(ctxOf(book), { now: '2026-11-20T10:00:00' }));
  const nov = monthOf(allRows(book), '2026-11');
  N.voidedAt = '2026-12-03';
  const st = invariant(book, '(b)');
  assert.equal(monthOf(st.rows, '2026-11'), nov);
  assert.ok(!st.rows.some((r) => r[0].startsWith('2026-12') && /Transfer/.test(r[2])));
});

test('(a) after the excess lands on N: refund it, raise N back, or void N; the invariant holds and November never moves', () => {
  // a1: the shop refunds the 150 V still owes back. Customer Credit goes into DEBIT (−100) while
  // N's A/R holds the 100 credit: the total is right, each account alone looks wrong (PR body).
  let { V, N, book } = scenario();
  cutTo200(N);
  let nov = monthOf(allRows(book), '2026-11', notNsInvoice);
  P.recordRefundAfterVoid(V, { amount: 150, at: '2026-12-05', method: 'cash' }, book);
  let st = invariant(book, 'a1 refund');
  assert.equal(monthOf(st.rows, '2026-11', notNsInvoice), nov);
  assert.deepEqual([st.cc, st.nCredit, st.owed], [-100, 100, 0]);
  // a2: N's price raised back to 500: no credit on N; Customer Credit 50 = owed back 50.
  ({ V, N, book } = scenario());
  cutTo200(N);
  nov = monthOf(allRows(book), '2026-11', notNsInvoice);
  N.price = 500;
  st = invariant(book, 'a2 raised');
  assert.equal(monthOf(st.rows, '2026-11', notNsInvoice), nov);
  assert.deepEqual([st.cc, st.nCredit, st.owed], [50, 0, 50]);
  // a3: N voided 3 Dec: the 300 comes back to Customer Credit; N's A/R closes.
  ({ V, N, book } = scenario());
  cutTo200(N);
  nov = monthOf(allRows(book), '2026-11', notNsInvoice);
  N.voidedAt = '2026-12-03';
  st = invariant(book, 'a3 voided');
  assert.equal(monthOf(st.rows, '2026-11', notNsInvoice), nov);
  assert.deepEqual([st.cc, st.nCredit, st.owed], [350, 0, 350]);
});

test('a carry onto a job finished LATER is booked when the job enters the export, never backdated', () => {
  const { N, book } = scenario();
  N.statusHistory = [{ status: 'printing', at: '2026-11-05T09:00:00' }, { status: 'completed', at: '2026-12-10T09:00:00' }];
  const t = allRows(book).filter((r) => r[2] === 'Transfer');
  assert.deepEqual(t.map((r) => r[0]), ['2026-12-10', '2026-12-10']);
});

test('carriesRemoved is never trimmed: an old reversal cannot vanish', () => {
  const J = { id: 'J', carriedFrom: { jobId: 'V', amount: 1, currency: 'SAR', id: 'x0', at: '2026-01-01' } };
  for (let i = 0; i < 60; i++) {
    P.removeCarry(J, { settings, orders: [J], now: `2026-02-01T00:00:${String(i % 60).padStart(2, '0')}` });
    J.carriedFrom = { jobId: 'V', amount: 1, currency: 'SAR', id: 'x' + (i + 1), at: '2026-01-01' };
  }
  assert.equal(J.carriesRemoved.length, 60);
});

test('every date is the SHOP\'s day: 00:30 and 23:30 in Riyadh land on the local day (a removal, a credit note)', () => {
  const { execFileSync } = require('node:child_process');
  const script = `
    require(${JSON.stringify(require.resolve('../lib/order-money.js'))});
    const P = require(${JSON.stringify(require.resolve('../lib/order-payment.js'))});
    const { journalRowsFor } = require(${JSON.stringify(require.resolve('../lib/journal-rows.js'))});
    const V = { id: 'V', status: 'completed', date: '2026-11-01', price: 300, currency: 'SAR', voidedAt: '2026-11-02', paidAtVoid: 300, paidAmount: 300 };
    const N = { id: 'N', status: 'completed', date: '2026-11-05', price: 500, currency: 'SAR', creditNotes: [{ id: 'CN', amount: 10, issuedAt: '2026-12-31T22:00:00.000Z' }],
      carriesRemoved: [{ jobId: 'V', amount: 100, currency: 'SAR', id: 'c1', at: '2026-11-06', removedAt: '2026-11-30T21:30:00.000Z' },
                       { jobId: 'V', amount: 50, currency: 'SAR', id: 'c2', at: '2026-11-06', removedAt: '2026-11-30T20:30:00.000Z' }] };
    const rows = journalRowsFor(N, { orders: [V, N] });
    process.stdout.write(JSON.stringify({
      reversals: rows.filter((r) => r[2] === 'Transfer reversal' && r[4] === 'Customer Credit').map((r) => [r[0], r[6]]),
      credit: rows.filter((r) => r[2] === 'Credit Note').map((r) => r[0]),
    }));`;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: 'Asia/Riyadh' } }).toString());
  assert.deepEqual(out.reversals, [['2026-12-01', '100.00'], ['2026-11-30', '50.00']], '00:30 on 1 Dec is 1 Dec; 23:30 on 30 Nov is 30 Nov');
  assert.ok(out.credit.every((d) => d === '2027-01-01'), '01:00 on 1 Jan is in the new quarter');
});

test('the shared vectors: every job balances, and Customer Credit + A/R credits = owed back (unless carried beyond it)', () => {
  const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/pav-carry-vectors.json'), 'utf8'));
  let checked = 0;
  for (const c of V.cases) {
    const book = JSON.parse(JSON.stringify(c.jobs));
    const by = (id) => book.find((j) => j.id === id);
    for (const a of (c.actions || [])) {
      if (a.removeCarry) P.removeCarry(by(a.removeCarry), Object.assign({ settings, orders: book }, a.now ? { now: a.now } : {}));
    }
    const excess = book.some((o) => (o.voidedAt || o.creditedAt) && P.carryExcessOf(o, book) > 0.005);
    const rows = allRows(book);
    for (const o of book) assert.ok(balanced(rowsOfJob(book, o)), `${c.name}: ${o.id} balances`);
    if (excess) continue;   // carried beyond what was owed back: flagged in the app (Fix), not a journal state
    invariant(book, c.name);
    checked++;
  }
  assert.ok(checked >= 18, `${checked} cases checked for the invariant`);
});

test('a legacy refunded total with no dated refunds: a new refund keeps it (owed back FALLS), and the old row never moves', () => {
  // refunded: 100 on record, no refunds[] (an older shape); then a dated refund of 50.
  const V = { id: 'V', status: 'completed', date: '2026-10-01', price: 300, currency: 'SAR', voidedAt: '2026-10-05',
    paidAmount: 400, paidAtVoid: 0, paidAfterVoid: { amount: 400, at: '2026-10-06', refunded: 100 } };
  const book = [V];
  assert.equal(P.owedBackOf(V, book), 300);
  const oct = monthOf(allRows(book), '2026-10');
  assert.match(oct, /no date recorded/);
  P.recordRefundAfterVoid(V, { amount: 50, at: '2026-11-03', method: 'cash' }, book);
  assert.equal(V.paidAfterVoid.refunded, 150, 'never falls below what was refunded');
  assert.equal(P.owedBackOf(V, book), 250, '300 − 50, not 350');
  assert.deepEqual(V.paidAfterVoid.refunds.map((x) => [x.amount, x.at]), [[100, null], [50, '2026-11-03']]);
  const rows = invariant(book, 'legacy refund').rows;
  assert.equal(monthOf(rows, '2026-10'), oct, 'October byte-identical');
  // Owed back 250: a refund of 300 is refused; 250 empties it.
  assert.equal(P.recordRefundAfterVoid(V, { amount: 300, at: '2026-11-04' }, book).refused, 'bad_amount');
  P.recordRefundAfterVoid(V, { amount: 250, at: '2026-11-04' }, book);
  assert.equal(P.owedBackOf(V, book), 0);
  assert.equal(V.paidAfterVoid.refunds.length, 3, 'the undated entry is written once, not again');
});

test('a refund recorded with no day is booked on the void\'s day, said as undated (not the invoice day)', () => {
  const V = { id: 'V', status: 'completed', date: '2026-10-01', price: 300, currency: 'SAR', voidedAt: '2026-10-20', paidAmount: 0,
    paidAfterVoid: { amount: 200, at: '2026-10-21', refunds: [{ amount: 50, at: null }], refunded: 50 } };
  const r = journalRowsFor(V, ctxOf([V])).filter((x) => x[2] === 'Refund');
  assert.deepEqual(r.map((x) => [x[0], /no date recorded/.test(x[3])]), [['2026-10-20', true], ['2026-10-20', true]]);
});

test('the export toast does not promise more than the journal keeps (payments still move: own ticket)', () => {
  const en = fs.readFileSync(path.join(__dirname, '..', 'renderer/locales/en.js'), 'utf8');
  assert.match(en, /"an\.accounting_reimport_note": "Journal exported\. A row you exported before can still change if you later edit that invoice or its payments/);
});

