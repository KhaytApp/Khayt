'use strict';
/**
 * Money received after a void, CARRIED onto another job (#2981 redesign, Dev Hub, Dec 4).
 *
 * A carry is ONE fact on ONE job: the new job's `carriedFrom`. The voided job is never written by
 * it; what it still owes back is DERIVED (lib/order-payment.js owedBackOf(order, orders)). So undo
 * is automatic, a sync that keeps whole jobs cannot leave half a transfer, and a double carry from
 * two computers is shown ("Carried more than was owed back") with a Fix that removes the newest.
 * The vectors (test/fixtures/pav-carry-vectors.json) are read by the Mac too.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const M = require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const S = require('../lib/sync.js');
const CF = require('../lib/cash-flow.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const settings = { currency: 'SAR' };
const ctxOf = (orders) => ({ orders, settings, clients: [] });

const voided = (over) => Object.assign({ id: 'V', clientId: 'C1', status: 'completed', date: '2026-11-01', price: 300, currency: 'SAR',
  voidedAt: '2026-11-02', paidAmount: 300, paidAt: '2026-11-03', paidAfterVoid: { amount: 300, at: '2026-11-03', receipts: [{ at: '2026-11-03', amount: 300 }] } }, over || {});
const open = (id, over) => Object.assign({ id, clientId: 'C1', status: 'completed', date: '2026-11-05', price: 500, currency: 'SAR' }, over || {});

test('the shared vectors: owed back, excess, carried in and what Fix removes', () => {
  const V = JSON.parse(read('test/fixtures/pav-carry-vectors.json'));
  assert.ok(V.cases.length >= 8);
  for (const c of V.cases) {
    const book = JSON.parse(JSON.stringify(c.jobs));
    const by = (id) => book.find((j) => j.id === id);
    for (const [id, v] of Object.entries(c.expect.owedBack)) assert.equal(P.owedBackOf(by(id), book, { settings }), v, `${c.name}: owedBack ${id}`);
    for (const [id, v] of Object.entries(c.expect.excess)) assert.equal(P.carryExcessOf(by(id), book, { settings }), v, `${c.name}: excess ${id}`);
    for (const [id, v] of Object.entries(c.expect.carriedIn)) assert.equal(P.carriedInOf(by(id), { settings }), v, `${c.name}: carriedIn ${id}`);
    for (const [id, ids] of Object.entries(c.expect.undo)) assert.deepEqual(P.carriesToUndo(by(id), book, { settings }).map((j) => j.id), ids, `${c.name}: undo ${id}`);
  }
});

test('owedBackOf needs the book: no caller quietly gets the value before carries', () => {
  assert.throws(() => P.owedBackOf(voided()), /needs the book/);
  assert.throws(() => P.recordRefundAfterVoid(voided(), { amount: 1 }), /needs the book/);
  assert.throws(() => P.carryAfterVoid(voided(), open('N'), { id: 'c', amount: 1 }, { settings }), /needs the book/);
  assert.equal(P.owedBackBeforeCarries(voided()), 300);
});

test('a carry writes ONE fact on the picked job; the voided job is untouched; the new job counts it as paid', () => {
  const V = voided(), N = open('N');
  const book = [V, N];
  const before = JSON.stringify(V);
  const out = P.carryAfterVoid(V, N, { id: 'c1', amount: 300, at: '2026-11-06' }, ctxOf(book));
  assert.equal(out.carried, 300);
  assert.equal(JSON.stringify(V), before, 'the voided job is not written');
  assert.deepEqual(N.carriedFrom, { jobId: 'V', amount: 300, currency: 'SAR', id: 'c1', at: '2026-11-06' });
  assert.equal(N.paidAmount, undefined, 'not a payment: paidAmount is cash only');
  assert.equal(P.owedBackOf(V, book), 0);
  assert.equal(M.orderOwedBase(N, { settings }), 200, '500 less the 300 carried');
  assert.equal(P.statusOf(N, { settings }), 'partial');
  assert.equal(P.carryAfterVoid(V, N, { id: 'c1', amount: 300 }, ctxOf(book)).already, true, 'a retry changes nothing');
});

test('HIGH: void the new job → owed back again; delete it → owed back again', () => {
  const V = voided(), N = open('N');
  const book = [V, N];
  P.carryAfterVoid(V, N, { id: 'c1', amount: 300, at: '2026-11-06' }, ctxOf(book));
  N.voidedAt = '2026-11-09';
  assert.equal(P.owedBackOf(V, book), 300, 'voided: the carry no longer stands');
  delete N.voidedAt;
  assert.equal(P.owedBackOf(V, book), 0);
  book.splice(book.indexOf(N), 1);
  assert.equal(P.owedBackOf(V, book), 300, 'deleted: not in the book, not carried');
});

test('HIGH: a different currency is refused, nothing changed', () => {
  const V = voided({ currency: 'USD' }), N = open('N', { currency: 'SAR' });
  const out = P.carryAfterVoid(V, N, { id: 'c1', amount: 300 }, ctxOf([V, N]));
  assert.equal(out.refused, 'currency');
  assert.deepEqual([out.from, out.to], ['USD', 'SAR']);
  assert.equal(N.carriedFrom, undefined);
  assert.equal(P.owedBackOf(V, [V, N]), 300);
});

test('refused, nothing changed: more than owed back, nothing owed back, the same job, a quote, a voided job, a second carry', () => {
  const V = voided();
  const book = [V];
  const refused = (to, amount) => P.carryAfterVoid(V, to, { id: 'x' + Math.random(), amount }, ctxOf(book)).refused;
  assert.equal(refused(open('N1'), 301), 'bad_amount');
  assert.equal(refused(V, 10), 'same_job');
  assert.equal(refused(open('Q', { status: 'quote' }), 10), 'not_open');
  assert.equal(refused(open('X', { voidedAt: '2026-11-09' }), 10), 'not_open');
  assert.equal(refused(open('H', { carriedFrom: { jobId: 'Z', amount: 5, id: 'z' } }), 10), 'already_carries');
  const R = voided({ paidAfterVoid: { amount: 300, refunded: 300 } });
  assert.equal(P.carryAfterVoid(R, open('N2'), { id: 'y', amount: 10 }, ctxOf([R])).refused, 'nothing_owed_back');
});

test('HIGH: two computers each carry the same 300 (merged through lib/sync): "carried more: 300"; Fix removes the newer; consistent', () => {
  const base = { printLog: [Object.assign(voided(), { rev: 1 })] };
  const A = JSON.parse(JSON.stringify(base)), B = JSON.parse(JSON.stringify(base));
  // Computer A
  const N1 = Object.assign(open('N1'), { rev: 1 }); A.printLog.push(N1);
  P.carryAfterVoid(A.printLog[0], N1, { id: 'c-a', amount: 300, at: '2026-11-05T09:00:00Z' }, ctxOf(A.printLog));
  // Computer B, its own copy, the same money
  const N2 = Object.assign(open('N2', { price: 400 }), { rev: 1 }); B.printLog.push(N2);
  P.carryAfterVoid(B.printLog[0], N2, { id: 'c-b', amount: 300, at: '2026-11-05T10:00:00Z' }, ctxOf(B.printLog));
  // B's changes reach A.
  S.applyDeltas(A, S.extractDeltas(B, { rev: 0, ts: '' }), { appendOnly: [] });
  const V = A.printLog.find((j) => j.id === 'V');
  assert.deepEqual(A.printLog.map((j) => j.id).sort(), ['N1', 'N2', 'V']);
  assert.equal(P.carryExcessOf(V, A.printLog), 300, 'detected: 300 carried beyond what was owed back');
  assert.equal(P.owedBackOf(V, A.printLog), 0);
  const undo = P.carriesToUndo(V, A.printLog);
  assert.deepEqual(undo.map((j) => j.id), ['N2'], 'the newer carry');
  for (const j of undo) P.removeCarry(j, { settings });
  assert.equal(P.carryExcessOf(V, A.printLog), 0);
  assert.equal(P.carriedInOf(A.printLog.find((j) => j.id === 'N1')), 300);
  assert.equal(P.carriedInOf(A.printLog.find((j) => j.id === 'N2')), 0);
  assert.equal(M.orderOwedBase(A.printLog.find((j) => j.id === 'N2'), { settings }), 400, 'N2 owes its whole price again');
});

test('HIGH: a refund recorded on one computer and a carry on the other: detected', () => {
  const base = { printLog: [Object.assign(voided(), { rev: 1 })] };
  const A = JSON.parse(JSON.stringify(base)), B = JSON.parse(JSON.stringify(base));
  const N = Object.assign(open('N'), { rev: 1 }); A.printLog.push(N);
  P.carryAfterVoid(A.printLog[0], N, { id: 'c1', amount: 300, at: '2026-11-05' }, ctxOf(A.printLog));
  P.recordRefundAfterVoid(B.printLog[0], { amount: 300, at: '2026-11-05', method: 'cash' }, B.printLog);
  B.printLog[0].rev = 2;
  S.applyDeltas(A, S.extractDeltas(B, { rev: 0, ts: '' }), { appendOnly: [] });
  const V = A.printLog.find((j) => j.id === 'V');
  assert.equal(V.paidAfterVoid.refunded, 300, 'B\'s refund arrived');
  assert.equal(P.carryExcessOf(V, A.printLog), 300);
  assert.deepEqual(P.carriesToUndo(V, A.printLog).map((j) => j.id), ['N']);
});

test('MED: cash flow counts a carry as a transfer, never cash in', () => {
  const V = voided(), N = open('N', { paidAmount: 100, paidAt: '2026-11-20' });
  P.carryAfterVoid(V, N, { id: 'c1', amount: 300, at: '2026-11-06' }, ctxOf([V, N]));
  const flow = CF.cashFlow({ orders: [V, N], expenses: [], endMonth: '2026-11', months: 1, settings: {} },
    { revenueOf: (o) => +o.price || 0, countsForBusiness: () => true });
  const nov = (flow.months || flow.rows).find((m) => m.month === '2026-11');
  assert.equal(Math.round(nov.collected), 400, '300 received after the void + 100 paid on N; the carried 300 is not counted again');
});

test('MED: clearPayment keeps the carry (it is not a payment); removeCarry is the explicit way', () => {
  const V = voided(), N = open('N', { paidAmount: 100, paidAt: '2026-11-20' });
  P.carryAfterVoid(V, N, { id: 'c1', amount: 300, at: '2026-11-06' }, ctxOf([V, N]));
  P.clearPayment(N, { settings });
  assert.equal(N.paidAmount, 0);
  assert.equal(P.carriedInOf(N), 300, 'the carry stays');
  assert.equal(M.orderOwedBase(N, { settings }), 200);
  const r = P.removeCarry(N, { settings });
  assert.equal(r.removed.amount, 300);
  assert.equal(P.owedBackOf(V, [V, N]), 300, 'the money is owed back again');
});

test('a carry that settles the new job fires the paid webhook through the normal effects; no "payment received" email', () => {
  const V = voided(), N = open('N', { price: 300 });
  const out = P.carryAfterVoid(V, N, { id: 'c1', amount: 300 }, ctxOf([V, N]));
  assert.ok(out.effects.some((e) => e.type === 'order_webhook' && e.event === 'paid'));
  assert.ok(!out.effects.some((e) => e.type === 'email'));
});

test('the desktop: an explicit pick, gated by invoicing.edit; the hour-and-customer window is gone; every owedBackOf call passes the book', () => {
  const jp = read('renderer/job-page.js');
  assert.match(jp, /function openCarryPicker\(id\)[\s\S]*if \(!mayEditInvoicing\(\)\) return;[\s\S]*OP\.carryAfterVoid\(o, to, /);
  assert.match(jp, /function openRefundAfterVoid\(id\)[\s\S]*if \(!mayEditInvoicing\(\)\) return;/);
  assert.match(jp, /function fixCarryExcess\(id\)[\s\S]*OP\.carriesToUndo\(o, book\)/);
  assert.match(jp, /global\.operatorCan\('invoicing', 'edit'\)/);
  const of = read('renderer/order-flows.js');
  assert.doesNotMatch(of, /pendingCarry|applyCarry|CARRY_WINDOW/);
  for (const f of ['renderer/job-page.js', 'renderer/analytics.js', 'renderer/logs.js']) {
    assert.doesNotMatch(read(f), /owedBackOf\((o|log)\)/, f + ': owedBackOf without the book');
  }
});

test('#2960 final read: several receipts are said as the total, how many, and the LAST day; undated refunds are shown in cash flow', () => {
  const jp = read('renderer/job-page.js');
  const src = jp.slice(jp.indexOf('function pavLine(o)'), jp.indexOf('function moneyHtml(o, steps)'));
  const said = [];
  const pavLine = new Function('t', 'money', 'day', src + '\nreturn pavLine;')((k, v) => { said.push([k, v]); return k; }, (o, n) => 'SAR ' + n, (d) => d);
  pavLine({ paidAfterVoid: { at: '2026-11-10', amount: 400, receipts: [{ at: '2026-11-10', amount: 300 }, { at: '2026-12-02', amount: 100 }] } });
  assert.deepEqual(said.pop(), ['jp.pav_line_many', { amount: 'SAR 400', n: 2, date: '2026-12-02' }]);
  assert.match(read('renderer/analytics.js'), /flow\.totals\.undatedOut > 0 \? `<p[^`]*an\.cf_undated_out/);
});

test('a duplicate of a job never copies its carry (nor any money): the copy starts unpaid', () => {
  const D = require('../lib/record-duplicate.js');
  const copy = D.job({ id: 'N', status: 'completed', price: 500, carriedFrom: { jobId: 'V', amount: 300, id: 'c' }, paidAmount: 100, paidAfterVoid: { amount: 5 } });
  assert.deepEqual(Object.keys(copy).filter((k) => /carr|paid/i.test(k)), []);
});
