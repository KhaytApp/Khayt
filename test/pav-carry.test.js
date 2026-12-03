'use strict';
/**
 * Carrying money received after a void onto the job's NEW invoice (Dev Hub, Dec 3, the #2960
 * follow-up): one internal transfer recorded on both jobs in one call, never counted twice, and
 * neither money in nor out in cash flow.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'calculator-cost', 'order-new', 'order-edit']) require('../lib/' + f + '.js');
const P = globalThis.KhaytOrderPayment;
const CF = require('../lib/cash-flow.js');

const ctx = { settings: {}, today: '2026-12-03' };
const voided = () => ({ id: 'OLD', invoiceNum: 'INV-2026-0031', status: 'completed', price: 500, voidedAt: '2026-12-01T00:00:00Z',
  paidAmount: 300, paidAt: '2026-12-02', paidAfterVoid: { at: '2026-12-02', amount: 300 } });
const fresh = () => ({ id: 'NEW', status: 'pending', price: 500, paidAmount: 0, paymentStatus: 'unpaid' });

test('one transfer: a payment on the new job, a carried entry on the voided one, owed back down', () => {
  const from = voided(); const to = fresh();
  const out = P.carryAfterVoid(from, to, { id: 'c1', amount: 300, at: '2026-12-03' }, ctx);
  assert.equal(out.carried, 300);
  assert.equal(to.paidAmount, 300);
  assert.equal(to.paymentMethod, 'carried');
  assert.deepEqual(to.carriedIn, [{ id: 'c1', from: 'OLD', invoice: 'INV-2026-0031', amount: 300, at: '2026-12-03' }]);
  assert.equal(P.owedBackOf(from), 0);
  assert.deepEqual(from.paidAfterVoid.refunds, [{ amount: 300, at: '2026-12-03', kind: 'carried', toJob: 'NEW', carryId: 'c1' }]);
  assert.equal(from.paidAmount, 300, 'the voided job keeps what it received');
  // A retry of the same transfer changes nothing.
  assert.equal(P.carryAfterVoid(from, to, { id: 'c1', amount: 300 }, ctx).already, true);
  assert.equal(to.paidAmount, 300);
});

test('refused, nothing changed: more than owed back, nothing owed back, no id, or a voided new job', () => {
  const cases = [
    [voided(), fresh(), { id: 'c', amount: 301 }, 'bad_amount'],
    [Object.assign(voided(), { paidAfterVoid: undefined }), fresh(), { id: 'c', amount: 10 }, 'nothing_owed_back'],
    [voided(), fresh(), { amount: 10 }, 'bad_carry'],
    [voided(), Object.assign(fresh(), { voidedAt: '2026-12-03T00:00:00Z' }), { id: 'c', amount: 100 }, 'voided'],
  ];
  for (const [from, to, opts, why] of cases) {
    const a = JSON.stringify(from), b = JSON.stringify(to);
    assert.equal(P.carryAfterVoid(from, to, opts, ctx).refused, why);
    assert.equal(JSON.stringify(from), a, why + ': the voided job unchanged');
    assert.equal(JSON.stringify(to), b, why + ': the new job unchanged');
  }
});

test('cash flow: the carry is neither money in nor money out', () => {
  const from = voided(); const to = Object.assign(fresh(), { status: 'completed' });
  P.carryAfterVoid(from, to, { id: 'c1', amount: 300, at: '2026-12-03' }, ctx);
  to.paidAt = '2026-12-03';
  const flow = CF.cashFlow({ orders: [from, to], expenses: [], endMonth: '2026-12', months: 1, settings: {} },
    { revenueOf: (o) => +o.price || 0, countsForBusiness: () => true });
  const dec = flow.rows.find((r) => r.month === '2026-12');
  assert.equal(dec.collected, 300, 'the 300 counted once, when it came in after the void');
  assert.equal(dec.paidOut, 0, 'the carry is not a refund');
});

test('the desktop: New invoice asks (default on), and the carry lands only on the next job for the same customer within the hour', () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const jp = r('renderer/job-page.js');
  assert.match(jp, /<input type="checkbox" id="pavCarry" checked/);
  assert.match(jp, /global\.setPendingCarry\(\{ id: 'carry-' \+ tag, fromId: id, amount: owed, clientId: o\.clientId \|\| null, invoice: o\.invoiceNum \|\| '' \}\)/);
  const of = r('renderer/order-flows.js');
  assert.match(of, /const carryOk = carry && !asQuote && \(carry\.clientId \|\| null\) === \(entry\.clientId \|\| null\) && Date\.now\(\) - carry\.at < CARRY_WINDOW_MS;/);
  assert.match(of, /pendingCarryMeta = null;   \/\/ a plain duplicate carries nothing/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = r(`renderer/locales/${l}.js`);
    for (const k of ['pav.reinvoice_title', 'pav.carry_label', 'pav.carry_note', 'pav.carried', 'pay.method.carried']) assert.ok(s.includes(`"${k}"`), l + ' ' + k);
  }
});

test('#2960 final read: several receipts are said as the total, how many, and the LAST day; undated refunds are shown in cash flow', () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const jp = r('renderer/job-page.js');
  const src = jp.slice(jp.indexOf('function pavLine(o)'), jp.indexOf('function moneyHtml(o, steps)'));
  const said = [];
  const pavLine = new Function('t', 'money', 'day', src + '\nreturn pavLine;')((k, v) => { said.push([k, v]); return k; }, (o, n) => 'SAR ' + n, (d) => d);
  pavLine({ paidAfterVoid: { at: '2026-11-10', amount: 400, receipts: [{ at: '2026-11-10', amount: 300 }, { at: '2026-12-02', amount: 100 }] } });
  assert.deepEqual(said.pop(), ['jp.pav_line_many', { amount: 'SAR 400', n: 2, date: '2026-12-02' }]);
  pavLine({ paidAfterVoid: { at: '2026-11-10', amount: 300 } });
  assert.deepEqual(said.pop(), ['jp.pav_line', { amount: 'SAR 300', date: '2026-11-10' }], 'a record from before receipts: its one day');
  assert.match(r('renderer/analytics.js'), /flow\.totals\.undatedOut > 0 \? `<p[^`]*an\.cf_undated_out/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = r(`renderer/locales/${l}.js`);
    for (const k of ['jp.pav_line_many', 'an.cf_undated_out']) assert.ok(s.includes(`"${k}"`), l + ' ' + k);
  }
});
