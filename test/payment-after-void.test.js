'use strict';
/**
 * The shared payment rule refuses a payment on a voided or credited invoice (Mac lane via Dev Hub,
 * Dec 3), made safe for its two shared callers first:
 *  1. lib/payment-plan.js recordRowPayment: a refused payment never marks an instalment paid.
 *  2. Money already RECEIVED (the portal, Tabby/Tamara) is never dropped: it is recorded, and the
 *     job flagged `paidAfterVoid` with the notice `inv.paid_after_void` for a refund or re-invoice.
 *  3. Then recordPayment refuses: { refused: 'voided', notices: [{ type: 'refused', key: 'inv.already_voided' }] }.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'calculator-cost', 'order-new', 'order-edit']) require('../lib/' + f + '.js');
const P = globalThis.KhaytOrderPayment;
const PP = require('../lib/payment-plan.js');
const PO = require('../lib/portal-owner.js');

const ctx = { settings: {}, today: '2026-12-03' };
const job = (o) => Object.assign({ id: 'J', status: 'completed', price: 500, paidAmount: 0, paymentStatus: 'unpaid' }, o);
const clone = (o) => JSON.parse(JSON.stringify(o));

test('3: a payment typed against a voided or a credited invoice is refused, and nothing changes', () => {
  for (const mark of [{ voidedAt: '2026-12-01T00:00:00Z' }, { creditedAt: '2026-12-01T00:00:00Z', creditNotes: [{ id: 'CN', amount: 500 }] }]) {
    const order = job(mark);
    const before = clone(order);
    const out = P.recordPayment(order, { amount: 500, method: 'cash', paidAt: '2026-12-03' }, ctx);
    assert.equal(out.refused, 'voided');
    assert.deepEqual(out.notices, [{ type: 'refused', key: 'inv.already_voided' }]);
    assert.deepEqual(out.effects, [{ type: 'toast_refused', key: 'inv.already_voided' }]);
    assert.deepEqual(order, before, 'nothing written');
  }
  // A live invoice is unchanged by this.
  const live = job({});
  const ok = P.recordPayment(live, { amount: 200, method: 'cash' }, ctx);
  assert.equal(ok.refused, undefined);
  assert.equal(live.paidAmount, 200);
  assert.equal('paidAfterVoid' in live, false);
});

test('2: money already received on a voided invoice is recorded, flagged, and said — never dropped; flags add up', () => {
  const order = job({ voidedAt: '2026-12-01T00:00:00Z' });
  const out = P.recordPayment(order, { amount: 200, method: 'other', paidAt: '2026-12-02' }, Object.assign({ received: true }, ctx));
  assert.equal(out.refused, undefined);
  assert.equal(order.paidAmount, 200);
  assert.deepEqual(order.paidAfterVoid, { at: '2026-12-02', amount: 200, receipts: [{ at: '2026-12-02', amount: 200 }] });
  assert.deepEqual(out.notices, [{ type: 'paid_after_void', key: 'inv.paid_after_void' }]);
  P.recordPayment(order, { amount: 300, method: 'other', paidAt: '2026-12-03' }, Object.assign({ received: true }, ctx));
  assert.deepEqual(order.paidAfterVoid, { at: '2026-12-02', amount: 300, receipts: [{ at: '2026-12-02', amount: 200 }, { at: '2026-12-03', amount: 100 }] },
    'the second 100 is its own receipt; the date stays the first (#2960 second read)');
});

test('2: the portal records a customer\'s payment on a voided job (it used to note it as "settled" and drop it), and on a credited one', () => {
  for (const mark of [{ voidedAt: '2026-12-01T00:00:00Z' }, { creditedAt: '2026-12-01T00:00:00Z', creditNotes: [{ id: 'CN', amount: 500 }] }]) {
    const order = job(mark);
    const items = [{ token: 'T', payment: { status: 'paid', amount: '150', at: '2026-12-02T09:00:00Z', ref: 'pay_1' } }];
    const out = PO.recordPortalPayment(items, 'T', order, ctx);
    assert.equal(out.outcome, 'recorded', JSON.stringify(mark));
    assert.equal(order.paidAmount, 150);
    assert.equal(order.paidAfterVoid.amount, 150);
    assert.ok(out.notices.some((n) => n.key === 'inv.paid_after_void'));
    assert.equal(PO.recordPortalPayment(items, 'T', order, ctx).outcome, 'already', 'once');
  }
});

test('1: a refused payment never marks a plan\'s instalment paid', () => {
  const order = job({ voidedAt: '2026-12-01T00:00:00Z', price: 2120, paidAmount: 1000, instalmentBase: 1000,
    instalments: [{ id: 'A', amount: 373.34, dueDate: '2026-12-18', note: '', paid: false, paidAt: null }] });
  const before = clone(order);
  const r = PP.recordRowPayment(order, 'A', { method: 'mada', paidAt: '2026-12-03' }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'voided');
  assert.deepEqual(order, before, 'the row is not paid and no money is in');
  // A live plan still records.
  const live = job({ price: 2120, paidAmount: 1000, instalmentBase: 1000, instalments: [{ id: 'A', amount: 373.34, dueDate: '2026-12-18', note: '', paid: false, paidAt: null }] });
  assert.equal(PP.recordRowPayment(live, 'A', { method: 'mada', paidAt: '2026-12-03' }, ctx).ok, true);
  assert.equal(live.instalments[0].paid, true);
});

test('the desktop hosts: Tabby/Tamara and the portal pass received, and say the notice', () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  // Tabby/Tamara record through lib/bnpl-confirm.js recordPaid (#3139), which passes received: true.
  assert.match(r('renderer/bnpl-watch.js'), /KhaytBnplConfirm\.recordPaid\(order, live, localDateStr\(\),/);
  assert.match(r('lib/bnpl-confirm.js'), /\{ today: today \|\| null, settings: c\.settings, clients: c\.clients, orders: c\.orders, received: true \}/);
  assert.match(r('renderer/bnpl-watch.js'), /n\.type === 'paid_after_void'\)\) toast\(t\('inv\.paid_after_void'\)/);
  assert.match(r('renderer/integrations.js'), /n\.type === 'paid_after_void'\)\) toast\(t\('inv\.paid_after_void'\)/);
  assert.match(r('lib/portal-owner.js'), /settings: c\.settings, orders: c\.orders, received: true \}/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) assert.ok(r(`renderer/locales/${l}.js`).includes('"inv.paid_after_void"'), l);
});

test('#2960 read HIGH 2: money received on a voided invoice is never capped — from partly paid and from fully paid', () => {
  const part = job({ voidedAt: '2026-12-01T00:00:00Z', paidAmount: 400, paymentStatus: 'partial' });
  P.recordPayment(part, { amount: 700, method: 'other', paidAt: '2026-12-02' }, Object.assign({ received: true }, ctx));
  assert.equal(part.paidAmount, 700, '400 + 300 received, not capped at 500');
  assert.deepEqual(part.paidAfterVoid, { at: '2026-12-02', amount: 300, receipts: [{ at: '2026-12-02', amount: 300 }] }, 'all 300 owed back');
  const full = job({ voidedAt: '2026-12-01T00:00:00Z', paidAmount: 500, paymentStatus: 'paid' });
  P.recordPayment(full, { amount: 700, method: 'other', paidAt: '2026-12-02' }, Object.assign({ received: true }, ctx));
  assert.equal(full.paidAmount, 700);
  assert.equal(full.paidAfterVoid.amount, 200, 'not 0');
  // The portal, from fully paid: the customer's 250 is recorded in full.
  const p2 = job({ voidedAt: '2026-12-01T00:00:00Z', paidAmount: 500, paymentStatus: 'paid' });
  const out = PO.recordPortalPayment([{ token: 'T', payment: { status: 'paid', amount: '250', at: '2026-12-02T09:00:00Z' } }], 'T', p2, ctx);
  assert.equal(out.outcome, 'recorded');
  assert.equal(p2.paidAmount, 750);
  assert.equal(p2.paidAfterVoid.amount, 250);
  // A live invoice is still capped at what it billed (unchanged).
  const live = job({});
  P.recordPayment(live, { amount: 900 }, Object.assign({ received: true }, ctx));
  assert.equal(live.paidAmount, 500);
});

test('#2960 read MED 4: cash flow counts money received after a void, in the month it came in', () => {
  const CF = require('../lib/cash-flow.js');
  const orders = [
    job({ id: 'V', voidedAt: '2026-11-20T00:00:00Z', paidAmount: 300, paidAt: '2026-12-02', paidAfterVoid: { at: '2026-12-02', amount: 300 } }),
    job({ id: 'L', paidAmount: 100, paidAt: '2026-12-05' }),
  ];
  const flow = CF.cashFlow({ orders, expenses: [], endMonth: '2026-12', months: 2, settings: {} }, { revenueOf: (o) => +o.price || 0, countsForBusiness: () => true });
  const dec = flow.rows.find((r) => r.month === '2026-12');
  assert.equal(Math.round(dec.collected * 100) / 100, 400, '300 after the void + 100 on the live job');
});

test('#2960 read LOW 5: the plan dialog names plan_recorded', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/payment-plan-dialog.js'), 'utf8');
  assert.match(src, /'no_base', 'plan_recorded'\]/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) assert.ok(fs.readFileSync(path.join(__dirname, '..', `renderer/locales/${l}.js`), 'utf8').includes('"ppd.refused.plan_recorded"'), l);
});

test('owed back is EVERYTHING received on the voided job (before the void and after) less recorded refunds; recording a refund only records it', () => {
  // Turki, Dec 4: money paid BEFORE the void is owed back too. 700 paid in all: 400 before the void
  // (no paidAtVoid on this older record, so read as 700 − the 300 received after) and 300 after.
  const order = job({ voidedAt: '2026-12-01T00:00:00Z', paidAmount: 700, paidAfterVoid: { at: '2026-12-02', amount: 300 } });
  const before = { price: order.price, paidAmount: order.paidAmount, voidedAt: order.voidedAt };
  assert.equal(P.paidBeforeVoidOf(order), 400);
  assert.equal(P.owedBackOf(order, []), 700);
  assert.equal(P.recordRefundAfterVoid(order, { amount: 800, at: '2026-12-04' }, []).refused, 'bad_amount', 'not more than owed back');
  assert.equal(P.recordRefundAfterVoid(order, { amount: 0 }, []).refused, 'bad_amount');
  const out = P.recordRefundAfterVoid(order, { amount: 120, at: '2026-12-04', method: 'transfer' }, []);
  assert.equal(out.refused, undefined);
  assert.equal(P.owedBackOf(order, []), 580);
  P.recordRefundAfterVoid(order, { amount: 580, at: '2026-12-05', method: 'cash' }, []);
  assert.equal(P.owedBackOf(order, []), 0);
  assert.equal(order.paidAfterVoid.refunded, 700);
  assert.equal(order.paidAfterVoid.refunds.length, 2);
  assert.equal(P.recordRefundAfterVoid(order, { amount: 1 }, []).refused, 'nothing_owed_back');
  assert.deepEqual({ price: order.price, paidAmount: order.paidAmount, voidedAt: order.voidedAt }, before, 'the voided invoice is not touched');
  assert.equal(P.owedBackOf(job({}), []), 0);
});

test('cash flow: a recorded refund is money out in its own month', () => {
  const CF = require('../lib/cash-flow.js');
  const orders = [job({ id: 'V', voidedAt: '2026-11-20T00:00:00Z', paidAmount: 300,
    paidAfterVoid: { at: '2026-11-25', amount: 300, refunded: 300, refunds: [{ amount: 300, at: '2026-12-03' }] } })];
  const flow = CF.cashFlow({ orders, expenses: [], endMonth: '2026-12', months: 2, settings: {} }, { revenueOf: () => 0, countsForBusiness: () => true });
  assert.equal(flow.rows.find((r) => r.month === '2026-11').collected, 300);
  assert.equal(flow.rows.find((r) => r.month === '2026-12').paidOut, 300);
});

test('the desktop screens (Figma 220:151): job page line and actions, Orders flag and filter, Owing report', () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const jp = r('renderer/job-page.js');
  assert.match(jp, /data-jp="pav-refund">\$\{escapeHtml\(t\('jp\.pav_refund'\)\)\}/);
  assert.match(jp, /if \(b\.dataset\.jp === 'pav-reinvoice'\) \{ openReinvoiceAfterVoid\(openId\); return; \}/);
  assert.match(jp, /global\.duplicateOrder\(id\);/, 'New invoice: a fresh job from the same customer and parts');
  // recordRefund hands a voided or credited job to recordRefundAfterVoid (paidAfterVoid, as before).
  assert.match(jp, /OP\.recordRefund\(o, \{ amount: v\('#pavAmount'\), at: v\('#pavDate'\), method: v\('#pavMethod'\) \}, global\.printLog \|\| \[\], \{ settings: global\.settings, clients: global\.clients, orders: global\.printLog \|\| \[\] \}\)/);
  assert.doesNotMatch(jp.slice(jp.indexOf('function openRefundAfterVoid'), jp.indexOf("document.addEventListener('click'", jp.indexOf('function openRefundAfterVoid'))), /hubAPI|fetch\(|refundPayment|bnpl/i, 'records only: no provider, no money moved');
  const logs = r('renderer/logs.js');
  assert.match(logs, /if \(logPayFilter === 'after_void'\) \{ if \(!\(globalThis\.KhaytOrderPayment && KhaytOrderPayment\.owedBackOf\(log, printLog, \{ settings, clients \}\) > 0\)\) return false; \}/);
  assert.match(logs, /class="pav-pill">\$\{escapeHtml\(t\('log\.paid_after_void'\)\)\}/);
  assert.match(r('renderer/index.html'), /<option value="after_void" data-i18n="log\.paid_after_void">/);
  assert.match(r('renderer/analytics.js'), /const backRows = OP && OP\.owedBackOf \? printLog\.filter\(\(o\) => o && \(OP\.owedBackOf\(o, printLog, \{ settings, clients \}\) > 0 \|\| OP\.carryExcessOf\(o, printLog, \{ settings, clients \}\) > 0\)\) : \[\];/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = r(`renderer/locales/${l}.js`);
    for (const k of ['jp.pav_line', 'jp.pav_refund', 'jp.pav_new_invoice', 'jp.owed_back', 'log.paid_after_void', 'an.owed_back', 'pav.refund_note', 'pav.bad_amount']) assert.ok(s.includes(`"${k}"`), l + ' ' + k);
  }
});

test('#2960 second read HIGH: money received AFTER a refund is owed back on its own; refunds and the first date are kept', () => {
  const order = job({ voidedAt: '2026-11-01T00:00:00Z' });
  P.recordPayment(order, { amount: 300, method: 'other', paidAt: '2026-11-10' }, Object.assign({ received: true }, ctx));
  P.recordRefundAfterVoid(order, { amount: 300, at: '2026-11-20', method: 'transfer' }, []);
  assert.equal(P.owedBackOf(order, []), 0);
  P.recordPayment(order, { amount: 400, method: 'other', paidAt: '2026-12-05' }, Object.assign({ received: true }, ctx));
  assert.equal(P.owedBackOf(order, []), 100, 'only the new 100, not 400');
  assert.equal(order.paidAfterVoid.refunded, 300, 'the refund is kept');
  assert.equal(order.paidAfterVoid.at, '2026-11-10');
  assert.deepEqual(order.paidAfterVoid.receipts, [{ at: '2026-11-10', amount: 300 }, { at: '2026-12-05', amount: 100 }]);
});

test('#2960 second read: cash flow counts each receipt in its own month and each refund out in its own; undated ones apart', () => {
  const CF = require('../lib/cash-flow.js');
  const order = job({ voidedAt: '2026-11-01T00:00:00Z', paidAfterVoid: {
    at: '2026-11-10', amount: 400,
    receipts: [{ at: '2026-11-10', amount: 300 }, { at: '2026-12-05', amount: 100 }],
    refunded: 350, refunds: [{ at: '2026-11-20', amount: 300 }, { at: null, amount: 50 }],
  } });
  const flow = CF.cashFlow({ orders: [order], expenses: [], endMonth: '2026-12', months: 2, settings: {} }, { revenueOf: () => 0, countsForBusiness: () => true });
  const nov = flow.rows.find((r) => r.month === '2026-11');
  const dec = flow.rows.find((r) => r.month === '2026-12');
  assert.equal(nov.collected, 300);
  assert.equal(nov.paidOut, 300);
  assert.equal(dec.collected, 100);
  assert.equal(flow.totals.undatedOut, 50, 'an undated refund is counted apart, not dropped');
  // A record from before receipts still counts as its one receipt.
  const old = job({ voidedAt: '2026-11-01T00:00:00Z', paidAfterVoid: { at: '2026-12-02', amount: 150 } });
  const f2 = CF.cashFlow({ orders: [old], expenses: [], endMonth: '2026-12', months: 1, settings: {} }, { revenueOf: () => 0, countsForBusiness: () => true });
  assert.equal(f2.rows[0].collected, 150);
});

// ── Turki, Dec 4: money paid BEFORE a void is owed back too ──────────────────────────────────────

test('the void keeps what had been paid (paidAtVoid, and its day), once; clearing the payment is refused', () => {
  const R = require('../lib/invoice-reversal.js');
  const o = job({ paidAmount: 400, paidAt: '2026-11-01' });
  R.voidInvoice(o, { now: '2026-11-02T00:00:00Z', reason: 'x' });
  assert.equal(o.paidAtVoid, 400);
  assert.equal(o.paidAtVoidAt, '2026-11-01');
  assert.equal(P.owedBackOf(o, [o]), 400);
  // 300 more AFTER the void: a receipt, not added to paidAtVoid.
  P.recordPayment(o, { amount: 700, paidAt: '2026-11-03' }, { settings: {}, received: true, orders: [o] });   // the new TOTAL paid
  assert.equal(o.paidAtVoid, 400);
  assert.equal(o.paidAfterVoid.amount, 300);
  assert.equal(P.owedBackOf(o, [o]), 700, 'each counted once');
  // Money received on a voided invoice leaves only through a refund (Dev Hub, Dec 4).
  const cleared = P.clearPayment(o);
  assert.equal(cleared.refused, 'voided');
  assert.deepEqual(cleared.effects, [{ type: 'toast_refused', key: 'pay.clear_voided' }]);
  assert.equal(o.paidAmount, 700, 'nothing changed');
  assert.equal(P.owedBackOf(o, [o]), 700);
  assert.equal(R.voidInvoice(o, { now: '2026-11-09T00:00:00Z' }).error, 'already_voided');
  assert.equal(o.paidAtVoid, 400);
});

test('credited in full keeps paidAtVoid too; a job never paid gets none', () => {
  const R = require('../lib/invoice-reversal.js');
  const o = job({ paidAmount: 250 });
  R.creditNote(o, { amount: o.price, now: '2026-11-04T00:00:00Z', id: 'CN' });
  assert.ok(o.creditedAt);
  assert.equal(o.paidAtVoid, 250);
  const z = job({});
  R.voidInvoice(z, { now: '2026-11-04T00:00:00Z' });
  assert.equal(z.paidAtVoid, undefined);
  assert.equal(P.owedBackOf(z, [z]), 0);
});

test('a refund of money paid only before the void can be recorded (it starts the record)', () => {
  const o = job({ voidedAt: '2026-11-02', paidAmount: 300, paidAtVoid: 300 });
  const out = P.recordRefundAfterVoid(o, { amount: 300, at: '2026-11-05', method: 'cash' }, [o]);
  assert.equal(out.refused, undefined);
  assert.equal(o.paidAfterVoid.refunded, 300);
  assert.equal(P.owedBackOf(o, [o]), 0);
});

test('the journal: money paid before the void moves to Customer Credit on the void day; the voided job\'s A/R closes', () => {
  const { journalRowsFor } = require('../lib/journal-rows.js');
  const V = job({ id: 'V9', date: '2026-11-01', price: 300, paidAmount: 400, paidAt: '2026-11-01', voidedAt: '2026-11-02', paidAtVoid: 400 });
  P.recordPayment(V, { amount: 700, paidAt: '2026-11-03' }, { settings: {}, received: true, orders: [V] });   // the new TOTAL paid
  const rows = journalRowsFor(V, { orders: [V] });
  const r2 = (n) => Math.round(n * 100) / 100;
  const net = (a) => r2(rows.filter((r) => r[4] === a).reduce((x, r) => x + (+r[6] || 0) - (+r[5] || 0), 0));
  assert.equal(r2(rows.reduce((x, r) => x + (+r[5] || 0) - (+r[6] || 0), 0)), 0, 'balances');
  assert.equal(net('Accounts Receivable'), 0, 'A/R closes (it was −400 with nowhere to go)');
  assert.equal(net('Customer Credit'), P.owedBackOf(V, [V]), '400 before + 300 after');
  assert.equal(net('Customer Credit'), 700);
  assert.deepEqual(rows.filter((r) => r[2] === 'Owed back').map((r) => [r[0], r[4], r[5], r[6]]),
    [['2026-11-02', 'Accounts Receivable', '400.00', ''], ['2026-11-02', 'Customer Credit', '', '400.00']]);
});

test('cash flow counts money paid before the void as cash IN on its day; a refund of it is cash out; it agrees with the journal', () => {
  const CF = require('../lib/cash-flow.js');
  const R = require('../lib/invoice-reversal.js');
  const { journalRowsFor } = require('../lib/journal-rows.js');
  // 400 paid 1 Nov; voided 2 Nov; 300 more online 3 Dec; 400 refunded 5 Nov.
  const o = job({ id: 'CFV', date: '2026-11-01', price: 300, paidAmount: 400, paidAt: '2026-11-01' });
  R.voidInvoice(o, { now: '2026-11-02T00:00:00Z' });
  P.recordRefundAfterVoid(o, { amount: 400, at: '2026-11-05', method: 'cash' }, [o]);
  P.recordPayment(o, { amount: 700, paidAt: '2026-12-03' }, { settings: {}, received: true, orders: [o] });
  assert.equal(o.paidAt, '2026-12-03', 'the receipt after the void moved paidAt');
  const cf = CF.cashFlow({ orders: [o], expenses: [], endMonth: '2026-12', months: 2, settings: {} }, { revenueOf: (x) => +x.price || 0 });
  const nov = cf.rows.find((r) => r.month === '2026-11');
  const dec = cf.rows.find((r) => r.month === '2026-12');
  assert.deepEqual([nov.collected, nov.paidOut], [400, 400], 'November nets 0, not −400');
  assert.deepEqual([dec.collected, dec.paidOut], [300, 0]);
  // The journal's Cash, month by month, is the same.
  const rows = journalRowsFor(o, { orders: [o] });
  const cashIn = (m) => rows.filter((r) => r[4] === 'Cash / Bank' && r[0].startsWith(m)).reduce((x, r) => x + (+r[5] || 0) - (+r[6] || 0), 0);
  assert.equal(cashIn('2026-11'), nov.collected - nov.paidOut);
  assert.equal(cashIn('2026-12'), dec.collected - dec.paidOut);
});

