'use strict';
/**
 * A customer statement for a date range (Dec 3 review, item 17; Figma 221:151, section D).
 * lib/shop-documents.js statementLedger: a dated ledger per job whose lines add up to the Owing
 * report's own figure (KhaytOrderMoney.orderOwedBase), so "All time" closes on what the shop is
 * owed; a range opens on the balance brought forward. Voids and money received after a void
 * follow #2960: a voided job owes 0, and what came in after the void is owed back, beside the
 * balance, never in it. Credit notes are dated the day they were issued.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

require('../lib/invoice-language.js');
const M = require('../lib/order-money.js');
require('../lib/order-payment.js');
const SD = require('../lib/shop-documents.js');

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function ctx(over = {}) {
  const settings = over.settings || { currency: 'SAR' };
  const mctx = { settings, clients: [] };
  return Object.assign({
    t: (k, v) => '[' + k + (v && v.amount != null ? ':' + v.amount : '') + ']',
    escapeHtml: esc,
    settings,
    clients: [{ id: 'C1', name: 'Sara' }],
    localName: (c) => c.name,
    jobRef: (o) => o.id,
    fmtPrice: (n) => (+n).toFixed(2) + ' SAR',
    today: '2026-12-03',
    orderToBase: (n, o) => M.orderToBase(n, o, mctx),
    orderOwedBase: (o) => M.orderOwedBase(o, mctx),
    orderRevenueBase: (o) => M.orderRevenueBase(o, mctx),
    payStatus: () => 'unpaid',
  }, over);
}

const owing = (orders, c) => Math.round(orders.filter((o) => o.clientId === 'C1').reduce((s, o) => s + c.orderOwedBase(o), 0) * 100) / 100;

function book() {
  return [
    // Invoiced in August, part-paid in September (one running total, latest day).
    { id: 'A', clientId: 'C1', status: 'completed', date: '2026-08-10', price: 300, paidAmount: 200, paidAt: '2026-09-05T10:00:00' },
    // Invoiced in September, a credit note issued in OCTOBER.
    { id: 'B', clientId: 'C1', status: 'completed', date: '2026-09-20', price: 200, creditNotes: [{ id: 'CN1', amount: 50, issuedAt: '2026-10-02T09:00:00' }] },
    // Invoiced in October, voided in November with 40 paid before the void.
    { id: 'C', clientId: 'C1', status: 'completed', date: '2026-10-05', price: 120, paidAmount: 40, paidAt: '2026-10-06', voidedAt: '2026-11-03T08:00:00' },
    // Voided, then 70 received online after the void, 20 of it refunded (#2960).
    { id: 'D', clientId: 'C1', status: 'completed', date: '2026-10-15', price: 70, voidedAt: '2026-10-20', paidAmount: 70, paidAt: '2026-11-10',
      paidAfterVoid: { at: '2026-11-10', amount: 70, receipts: [{ at: '2026-11-10', amount: 70 }], refunds: [{ amount: 20, at: '2026-11-12' }], refunded: 20 } },
    // Gift card on a November job.
    { id: 'E', clientId: 'C1', status: 'completed', date: '2026-11-15', price: 100, giftCardDiscount: 30 },
    // Overpaid: 160 against 150.
    { id: 'F', clientId: 'C1', status: 'completed', date: '2026-11-20', price: 150, paidAmount: 160, paidAt: '2026-11-21' },
    // Not on a statement: a quote, a cancelled job, another customer.
    { id: 'Q', clientId: 'C1', status: 'quote', date: '2026-11-01', price: 999 },
    { id: 'X', clientId: 'C1', status: 'cancelled', date: '2026-11-01', price: 888 },
    { id: 'Z', clientId: 'C2', status: 'completed', date: '2026-11-01', price: 777 },
  ];
}

test('All time closes on the Owing figure, to the halala', () => {
  const c = ctx();
  const orders = book();
  const L = SD.statementLedger('C1', orders, c, {});
  assert.equal(L.broughtForward, 0);
  assert.equal(L.closing, owing(orders, c));
  assert.equal(L.closing, 100 + 150 + 70, 'A owes 100, B 150, E 70; C and D voided owe 0, F overpaid owes 0');
  assert.ok(!L.lines.some((l) => ['Q', 'X', 'Z'].includes(l.order.id)), 'no quote, cancelled job or other customer');
});

test('every job, alone, adds up to its own owed figure (the reconcile rule, per job)', () => {
  const c = ctx();
  for (const o of book().filter((x) => x.clientId === 'C1')) {
    const sum = Math.round(SD.jobLedgerLines(o, c).reduce((s, l) => s + l.amount, 0) * 100) / 100;
    assert.equal(sum, Math.round(c.orderOwedBase(o) * 100) / 100, o.id);
  }
});

test('a range opens on the balance brought forward; brought forward + lines = closing at its end', () => {
  const c = ctx();
  const orders = book();
  const L = SD.statementLedger('C1', orders, c, { from: '2026-10-01', to: '2026-10-31' });
  // Before Oct 1: A invoiced 300, paid 200 (Sep 5); B invoiced 200 (Sep 20) => 300.
  assert.equal(L.broughtForward, 300);
  const kinds = L.lines.map((l) => l.order.id + ':' + l.kind);
  assert.deepEqual(kinds, ['B:credit', 'C:invoice', 'C:payment', 'D:invoice', 'D:void']);
  assert.equal(L.lines.find((l) => l.kind === 'credit').date, '2026-10-02', 'the credit note on the day it was issued, not the job date');
  // D voided Oct 20 with nothing paid before: the void takes off all 70. The 70 received
  // after the void (Nov 10) is NOT a payment line.
  assert.equal(L.lines.find((l) => l.order.id === 'D' && l.kind === 'void').amount, -70);
  assert.equal(L.closing, 300 - 50 + 120 - 40 + 70 - 70);
  // The next range starts where this one ended.
  const N = SD.statementLedger('C1', orders, c, { from: '2026-11-01' });
  assert.equal(N.broughtForward, L.closing);
  assert.equal(N.closing, owing(orders, c));
});

test('#2960 + Turki Dec 4: a voided job owes 0; what was paid on it, before the void or after, is owed back beside the balance', () => {
  const c = ctx();
  const orders = book();
  const L = SD.statementLedger('C1', orders, c, { from: '2026-11-01' });
  const C = L.lines.filter((l) => l.order.id === 'C');
  // The 40 paid before the void leaves the balance on the void's day; the void takes the whole invoice.
  assert.deepEqual(C.map((l) => [l.kind, l.amount]), [['owed_back', 40], ['void', -120]]);
  assert.ok(!L.lines.some((l) => l.order.id === 'D' && l.kind === 'payment'), 'money after the void is not a payment on the invoice');
  assert.equal(L.owedBack, 90, "C's 40 paid before its void, and D's 70 after its void less 20 refunded");
  assert.equal(L.totals.toOwedBack, 40);
  const html = SD.clientStatementHtml(c.clients[0], orders, Object.assign(c, { range: { from: '2026-11-01' } }));
  assert.match(html, /\[cl\.stmt_owed_back:90\.00 SAR\]/);
  assert.match(html, /\[cl\.stmt_brought_forward\]/);
});

test('a gift card pays down on the job date; an overpayment is shown in full, the excess as its own line', () => {
  const c = ctx();
  const L = SD.statementLedger('C1', book(), c, { from: '2026-11-15' });
  const E = L.lines.filter((l) => l.order.id === 'E');
  assert.deepEqual(E.map((l) => [l.kind, l.amount, l.date]), [['invoice', 100, '2026-11-15'], ['gift', -30, '2026-11-15']]);
  const F = L.lines.filter((l) => l.order.id === 'F');
  // #2980 read: a payment is never shrunk; what is beyond the bill is its own line, the same day.
  assert.deepEqual(F.map((l) => [l.kind, l.amount, l.date]), [['invoice', 150, '2026-11-20'], ['payment', -160, '2026-11-21'], ['over', 10, '2026-11-21']]);
});

test('a tax-on-top shop: the invoice is the gross, credit notes grossed up the same way, still closing on Owing', () => {
  const settings = { currency: 'SAR', enableVat: true, vatRate: 15, vatMode: 'exclusive' };
  const c = ctx({ settings });
  const orders = [{ id: 'T', clientId: 'C1', status: 'completed', date: '2026-11-01', price: 100, paidGross: true, paidAmount: 50, paidAt: '2026-11-02', creditNotes: [{ amount: 20, issuedAt: '2026-11-05' }] }];
  const L = SD.statementLedger('C1', orders, c, {});
  assert.equal(L.closing, owing(orders, c));
  const inv = L.lines.find((l) => l.kind === 'invoice').amount;
  const cn = L.lines.find((l) => l.kind === 'credit').amount;
  assert.equal(Math.round(-cn / inv * 1000) / 1000, 0.2, 'the credit note is grossed up in the same proportion as the invoice');
});

test('a job in another currency is converted at its saved rate on every line', () => {
  const c = ctx();
  const orders = [{ id: 'U', clientId: 'C1', status: 'completed', date: '2026-11-01', currency: 'USD', fxRate: 3.75, price: 100, paidAmount: 40, paidAt: '2026-11-02' }];
  const L = SD.statementLedger('C1', orders, c, {});
  assert.deepEqual(L.lines.map((l) => l.amount), [375, -150]);
  assert.equal(L.closing, owing(orders, c));
});

// ── THE PAYMENT LOG (Dev Hub, Dec 3): a ranged statement dates each payment ──
const P = require('../lib/order-payment.js');

test('paid in parts: 100 in January and 100 in March each land in their own month', () => {
  const c = ctx();
  const o = { id: 'J', clientId: 'C1', status: 'completed', date: '2026-01-05', price: 300 };
  P.recordPayment(o, { amount: 100, paidAt: '2026-01-20' }, { settings: c.settings });
  P.recordPayment(o, { amount: 200, paidAt: '2026-03-10' }, { settings: c.settings });
  assert.deepEqual(o.paymentLog, [{ at: '2026-01-20', amount: 100, method: null }, { at: '2026-03-10', amount: 100, method: null }]);
  const jan = SD.statementLedger('C1', [o], c, { from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(jan.lines.map((l) => [l.kind, l.amount, l.date]), [['invoice', 300, '2026-01-05'], ['payment', -100, '2026-01-20']]);
  assert.equal(jan.closing, 200, 'January closes on 200 owed, not 300');
  const mar = SD.statementLedger('C1', [o], c, { from: '2026-02-01', to: '2026-03-31' });
  assert.equal(mar.broughtForward, 200);
  assert.deepEqual(mar.lines.map((l) => [l.kind, l.amount, !!l.combined]), [['payment', -100, false]]);
  assert.equal(mar.closing, owing([o], c));
});

test('money held before the log is ONE combined entry; a log that does not add up is not trusted', () => {
  const c = ctx();
  const o = { id: 'K', clientId: 'C1', status: 'completed', date: '2026-01-05', price: 300, paidAmount: 50, paidAt: '2026-01-06' };
  P.recordPayment(o, { amount: 150, paidAt: '2026-02-01' }, { settings: c.settings });
  assert.deepEqual(o.paymentLog, [{ at: '2026-01-06', amount: 50, method: null, combined: true }, { at: '2026-02-01', amount: 100, method: null }]);
  const L = SD.statementLedger('C1', [o], c, {});
  assert.deepEqual(L.lines.filter((l) => l.kind === 'payment').map((l) => [l.date, l.amount, !!l.combined]),
    [['2026-01-06', -50, true], ['2026-02-01', -100, false]]);
  const html = SD.clientStatementHtml(c.clients[0], [o], c);
  assert.match(html, /\[cl\.stmt_line_payment_combined\]/);
  // A path that sets paidAmount without logging (a split, an edit, a portal undo): the log no
  // longer adds up, so the job reads as one combined payment on its last day. Never a wrong date.
  o.paidAmount = 120;
  assert.equal(P.paymentLogFor(o), null);
  const M2 = SD.statementLedger('C1', [o], c, {});
  assert.deepEqual(M2.lines.filter((l) => l.kind === 'payment').map((l) => [l.date, l.amount, !!l.combined]), [['2026-02-01', -120, true]]);
  assert.equal(M2.closing, owing([o], c));
});

test('clearing a payment is a dated reversal in the log; a correction down nets on its day; after-void money is not logged', () => {
  const c = ctx();
  const o = { id: 'L', clientId: 'C1', status: 'completed', date: '2026-01-05', price: 300 };
  P.recordPayment(o, { amount: 200, paidAt: '2026-01-10' }, { settings: c.settings });
  P.recordPayment(o, { amount: 150, paidAt: '2026-01-12' }, { settings: c.settings, today: '2026-01-12' });
  assert.deepEqual(o.paymentLog.map((e) => e.amount), [200, -50]);
  assert.equal(SD.statementLedger('C1', [o], c, {}).closing, 150);
  // #3108 phase 2: the payment keeps its day; the clearing is its own entry, on the day it was made.
  P.clearPayment(o, { settings: c.settings, today: '2026-02-03' });
  assert.deepEqual(o.paymentLog.map((e) => [e.at, e.amount, e.why || null]), [['2026-01-10', 200, null], ['2026-01-12', -50, 'lowered'], ['2026-02-03', -150, 'cleared']]);
  assert.equal(SD.statementLedger('C1', [o], c, {}).closing, 300);
  const v = { id: 'V', clientId: 'C1', status: 'completed', date: '2026-01-05', price: 100, voidedAt: '2026-01-06' };
  P.recordPayment(v, { amount: 100, paidAt: '2026-01-07' }, { settings: c.settings, received: true });
  assert.equal(v.paymentLog, undefined, 'after-void money is paidAfterVoid, not a payment on the invoice');
  assert.equal(SD.statementLedger('C1', [v], c, {}).owedBack, 100);
});

test('a new order logs its deposit on the day it was taken', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib/order-new.js'), 'utf8');
  assert.match(src, /\{ paymentLog: \[\{ at: localDateStr\(now\), amount: depositFields\(deposit, finalPrice, settings\)\.paidAmount, method: null \}\] \}/);
});

test('another device\'s copy: an older whole record wins by rev, or the phone copies only the money fields; never a wrong date', () => {
  const c = ctx();
  const o = { id: 'S', clientId: 'C1', status: 'completed', date: '2026-01-05', price: 300, _rev: 3 };
  P.recordPayment(o, { amount: 100, paidAt: '2026-01-20' }, { settings: c.settings });
  // (1) lib/sync.js applyDeltas: a higher rev replaces the WHOLE record. A phone copy from before
  //     the log brings its own paidAmount with it and no log: one combined line, closing on Owing.
  const older = { id: 'S', clientId: 'C1', status: 'completed', date: '2026-01-05', price: 300, paidAmount: 100, paidAt: '2026-01-20', notes: 'edited on the phone', _rev: 9 };
  const L1 = SD.statementLedger('C1', [older], c, {});
  assert.deepEqual(L1.lines.filter((l) => l.kind === 'payment').map((l) => [l.date, l.amount, !!l.combined]), [['2026-01-20', -100, true]]);
  assert.equal(L1.closing, owing([older], c));
  // (2) ios BookWriter.recordPayment runs the shared rule but copies back ONLY paidAmount,
  //     paidGross, paymentMethod, paidAt and paymentStatus: the log stays as it was and no
  //     longer adds up, so the job reads as combined on its new last day.
  const done = JSON.parse(JSON.stringify(o));
  P.recordPayment(done, { amount: 250, paidAt: '2026-03-01' }, { settings: c.settings });
  const phone = JSON.parse(JSON.stringify(o));
  for (const k of ['paidAmount', 'paidGross', 'paymentMethod', 'paidAt', 'paymentStatus']) phone[k] = done[k];
  assert.equal(P.paymentLogFor(phone), null);
  const L2 = SD.statementLedger('C1', [phone], c, {});
  assert.deepEqual(L2.lines.filter((l) => l.kind === 'payment').map((l) => [l.date, l.amount, !!l.combined]), [['2026-03-01', -250, true]]);
  assert.equal(L2.closing, owing([phone], c));
  // Copying paymentLog too (the iPhone lane's one-word follow-up) gives both days back.
  phone.paymentLog = done.paymentLog;
  assert.deepEqual(SD.statementLedger('C1', [phone], c, {}).lines.filter((l) => l.kind === 'payment').map((l) => l.date), ['2026-01-20', '2026-03-01']);
});

// ── #2980 read (Dec 4) ──────────────────────────────────────────────────────────────────────────
test('MED: paid in full in January, a credit note in May: January closes on 0, May shows the credit and what it took beyond the bill', () => {
  const c = ctx();
  const o = { id: 'JM', clientId: 'C1', status: 'completed', date: '2026-01-05', price: 100 };
  P.recordPayment(o, { amount: 100, paidAt: '2026-01-06' }, { settings: c.settings });
  o.creditNotes = [{ id: 'CN1', amount: 30, issuedAt: '2026-05-02' }];
  const jan = SD.statementLedger('C1', [o], c, { from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(jan.lines.map((l) => [l.kind, l.amount]), [['invoice', 100], ['payment', -100]], 'the January payment in full');
  assert.equal(jan.closing, 0, 'January owed nothing');
  const may = SD.statementLedger('C1', [o], c, { from: '2026-05-01', to: '2026-05-31' });
  assert.equal(may.broughtForward, 0);
  assert.deepEqual(may.lines.map((l) => [l.kind, l.amount, l.date]), [['credit', -30, '2026-05-02'], ['over', 30, '2026-05-02']]);
  assert.equal(may.closing, owing([o], c));
});

test('MED: a void, a credit note and a payment saved with a time land on the SHOP\'s day (TZ=Asia/Riyadh)', () => {
  // A child process, so the time zone is really Riyadh's (UTC+3) for every Date the lib makes.
  const { execFileSync } = require('node:child_process');
  const script = `
    require(${JSON.stringify(require.resolve('../lib/order-money.js'))});
    require(${JSON.stringify(require.resolve('../lib/order-payment.js'))});
    const SD = require(${JSON.stringify(require.resolve('../lib/shop-documents.js'))});
    const M = globalThis.KhaytOrderMoney; const mctx = { settings: { currency: 'SAR' }, clients: [] };
    const c = { settings: mctx.settings, orderToBase: (n, o) => M.orderToBase(n, o, mctx), orderOwedBase: (o) => M.orderOwedBase(o, mctx) };
    const o = { id: 'R', clientId: 'C1', status: 'completed', date: '2026-02-20', price: 300, paidAmount: 100, paidAt: '2026-02-27T21:15:00.000Z',
      creditNotes: [{ amount: 50, issuedAt: '2026-02-28T22:10:00.000Z' }], voidedAt: '2026-03-01T22:30:00.000Z' };
    process.stdout.write(JSON.stringify(SD.jobLedgerLines(o, c).map((l) => [l.kind, l.date])));`;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: 'Asia/Riyadh' } }).toString());
  assert.deepEqual(out, [['invoice', '2026-02-20'], ['credit', '2026-03-01'], ['payment', '2026-02-28'], ['owed_back', '2026-03-02'], ['void', '2026-03-02']],
    '22:30 UTC on 1 March is 01:30 on 2 March in Riyadh; likewise the credit and the payment');
});

test('LOW: a voided job with no log dates its pre-void payment no later than the void, even when paidAt moved to a later receipt', () => {
  const c = ctx();
  const o = { id: 'VB', clientId: 'C1', status: 'completed', date: '2026-03-01', price: 200, paidAmount: 50, paidAt: '2026-03-02', voidedAt: '2026-03-05' };
  P.recordPayment(o, { amount: 120, paidAt: '2026-03-20' }, { settings: c.settings, received: true });   // 70 after the void
  delete o.paymentLog;
  const pay = SD.jobLedgerLines(o, c).filter((l) => l.kind === 'payment');
  assert.deepEqual(pay.map((l) => [l.date, l.amount]), [['2026-03-05', -50]], 'the 50 before the void, by the void day; the 70 after is owed back, not here');
});

test('LOW: a voided job paid beyond its bill: the void never turns into a charge; all it was paid is owed back (Turki, Dec 4)', () => {
  const c = ctx();
  const o = { id: 'VO', clientId: 'C1', status: 'completed', date: '2026-03-01', price: 100 };
  P.recordPayment(o, { amount: 100, paidAt: '2026-03-02' }, { settings: c.settings });
  o.paymentLog.push({ at: '2026-03-03', amount: 20, method: null });   // a log over the bill
  o.paidAmount = 120;
  o.voidedAt = '2026-03-04';
  const lines = SD.jobLedgerLines(o, c);
  assert.ok(!lines.some((l) => (l.kind === 'void' || l.kind === 'credited') && l.amount > 0), 'no void as a charge');
  assert.deepEqual(lines.filter((l) => l.kind === 'over').map((l) => l.amount), [], 'not "paid beyond the bill": owed back');
  assert.deepEqual(lines.filter((l) => l.kind === 'owed_back').map((l) => l.amount), [120]);
  assert.deepEqual(lines.filter((l) => l.kind === 'void').map((l) => l.amount), [-100]);
  const L = SD.statementLedger('C1', [o], c, {});
  assert.ok(L.totals.voids >= 0, 'the Voided card is never negative');
  assert.equal(L.closing, owing([o], c));
});

test('#2981: money carried onto a job is a dated "Carried from" line on it; it closes on Owing; nothing is owed back twice', () => {
  const c = ctx();
  const V = { id: 'V', clientId: 'C1', status: 'completed', date: '2026-11-01', price: 300, currency: 'SAR', paidAmount: 300, paidAt: '2026-11-01', voidedAt: '2026-11-02', paidAtVoid: 300 };
  const N = { id: 'N', clientId: 'C1', status: 'completed', date: '2026-11-05', price: 500, currency: 'SAR' };
  const orders = [V, N];
  assert.equal(P.carryAfterVoid(V, N, { id: 'c1', amount: 300, at: '2026-11-06' }, { orders, settings: c.settings }).carried, 300);
  const L = SD.statementLedger('C1', orders, Object.assign({}, c, { orderOwedBase: (o) => M.orderOwedBase(o, { settings: c.settings, clients: [], orders }) }), {});
  const N1 = L.lines.filter((l) => l.order.id === 'N');
  assert.deepEqual(N1.map((l) => [l.kind, l.amount, l.date]), [['invoice', 500, '2026-11-05'], ['carry', -300, '2026-11-06']]);
  assert.equal(N1[1].from.id, 'V');
  assert.equal(L.totals.carried, 300);
  assert.equal(L.owedBack, 0, 'carried, so no longer owed back');
  assert.equal(L.closing, 200, 'N still owes 200');
  const html = SD.clientStatementHtml(c.clients[0], orders, Object.assign(c, { range: {}, orderOwedBase: (o) => M.orderOwedBase(o, { settings: c.settings, clients: [], orders }) }));
  assert.match(html, /\[cl\.stmt_line_carry:V\]|\[cl\.stmt_line_carry\]/);
});

test('LOW: money paid before a void is dated on the day it came in (paidAtVoidAt), even after a receipt moved paidAt', () => {
  const c = ctx();
  const R = require('../lib/invoice-reversal.js');
  // 400 paid 1 Nov on a 500 job (no payment log), voided 2 Nov, 300 more received online 3 Dec.
  const o = { id: 'PV', clientId: 'C1', status: 'completed', date: '2026-10-25', price: 500, currency: 'SAR', paidAmount: 400, paidAt: '2026-11-01' };
  R.voidInvoice(o, { now: '2026-11-02T10:00:00' });
  P.recordPayment(o, { amount: 700, paidAt: '2026-12-03' }, { settings: c.settings, received: true, orders: [o] });
  delete o.paymentLog;
  assert.equal(o.paidAt, '2026-12-03');
  const pay = SD.jobLedgerLines(o, c).filter((l) => l.kind === 'payment');
  assert.deepEqual(pay.map((l) => [l.date, l.amount]), [['2026-11-01', -400]]);
  // A statement ending the day before the void: 500 invoiced, 400 paid, 100 owing (it read 500).
  const L = SD.statementLedger('C1', [o], c, { to: '2026-11-01' });
  assert.equal(L.closing, 100);
  // And all time still closes on Owing.
  assert.equal(SD.statementLedger('C1', [o], c, {}).closing, owing([o], c));
});

