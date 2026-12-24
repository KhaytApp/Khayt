/**
 * lib/receivables.js pastPaymentDate — "past payment date", the one definition of unpaid and past due
 * (test/fixtures/overdue-invoices-vectors.json, which the Mac's KhaytCore.PastPaymentDate is held to).
 *
 * Three proofs: the vectors file is what the rule answers today (not stale); a handful of answers are
 * pinned by hand, so a rule that drifts cannot regenerate its way past them; and over generated books the
 * rule names exactly the jobs `aged` (the receivables screen) marks overdue.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
require('../lib/business-scope.js');
require('../lib/content-languages.js');
const money = require('../lib/order-money.js');
require('../lib/order-payment.js');
require('../lib/payment-plan.js');
const R = require('../lib/receivables.js');
const V = require('./fixtures/overdue-invoices-vectors.json');

test('the vectors file is what the rule answers now', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'overdue-invoices-vectors.js'), '--check']);
  for (const v of V.vectors) {
    const ctx = { settings: { currency: 'SAR' }, clients: v.client ? [v.client] : [], orders: [v.order] };
    assert.equal(R.pastPaymentDate(v.order, v.owed, v.client, new Date(v.today + 'T12:00:00'), ctx), v.expect, v.name);
  }
});

test('waiting for the store\'s payment to be answered: owed, in the store\'s words, and never past', () => {
  for (const v of V.storeWaits) {
    const ctx = { settings: { currency: 'SAR' }, clients: v.client ? [v.client] : [], orders: [v.order], now: new Date(v.today + 'T12:00:00') };
    assert.equal(R.pastPaymentDate(v.order, v.owed, v.client, ctx.now, ctx), v.expect, v.name);
    const { rows, total } = R.aged([v.order], ctx);
    assert.deepEqual(rows.map((r) => ({ owed: r.owed, days: r.days, bucket: r.bucket, overdue: r.overdue, waits: r.waits || '', since: r.since || '' })), v.rows, v.name);
    assert.equal(total, v.owed, v.name);
  }
  // By hand: the four that wait are not past, the four that don't are.
  assert.deepEqual(V.storeWaits.map((v) => v.expect), [false, false, false, false, false, true, true, true, true]);
  assert.deepEqual(V.storeWaits.map((v) => v.rows[0].waits), ['pay.store_unknown', 'pay.store_unknown', 'pay.store_reserved', 'pay.store_unknown', 'pay.store_unknown', '', '', '', '']);
  // Nor by the terms' own question, nor among the instalments the alerts list.
  const T = require('../lib/payment-terms.js'), Plan = require('../lib/payment-plan.js');
  const [w1, , , , w4] = V.storeWaits.map((v) => v.order);
  assert.equal(T.overdue(w1, null, '2026-12-14', false), false);
  assert.equal(T.overdue({ ...w1, storePaidUnknown: undefined }, null, '2026-12-14', false), true);
  assert.deepEqual(Plan.dueRows(w4, '2026-12-14'), []);
  assert.equal(Plan.dueRows({ ...w4, storePaidUnknown: undefined }, '2026-12-14').length, 1);
});

test('pinned by hand: due today is not past, the day after is; terms and plans move the day', () => {
  const by = Object.fromEntries(V.vectors.map((v) => [v.name, v.expect]));
  assert.equal(by['no terms: booked today is due today, not past'], false);
  assert.equal(by['no terms: booked yesterday is past'], true);
  assert.equal(by['net 30: due on day 30 is not past'], false);
  assert.equal(by['net 30: day 31 is past'], true);
  assert.equal(by['delivery date past does not matter once paid'], false);
  assert.equal(by['delivery date ahead does not matter: payment is due on receipt'], true);
  assert.equal(by['plan: rows all ahead are not past, though the job is old'], false);
  assert.equal(by['plan: money paid outside the plan settles the oldest row first'], false);
  assert.equal(by['plan: part of the past row still open after outside money'], true);
  assert.equal(by['a voided invoice cannot owe'], false);
  assert.ok(V.vectors.length >= 30);
});

// A small seeded generator: the same books every run.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

test('over generated books it names exactly the jobs aged() marks overdue', () => {
  const now = new Date('2026-12-14T12:00:00');
  const ymd = (n) => { const d = new Date(2026, 11, 14 + n); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  const r = rng(3381);
  const pick = (a) => a[Math.floor(r() * a.length)];
  let past = 0, owing = 0;
  for (let book = 0; book < 400; book++) {
    const clients = [{ id: 'c0' }, { id: 'c15', paymentTermsDays: 15 }, { id: 'c30', paymentTermsDays: 30 }];
    const orders = [];
    for (let i = 0; i < 12; i++) {
      const price = pick([0, 100, 250, 1000]);
      const o = { id: `b${book}o${i}`, status: pick(['pending', 'printing', 'delivered', 'quote', 'cancelled']),
                  date: ymd(-Math.floor(r() * 90)), price, paidAmount: pick([0, 0, price / 2, price]),
                  clientId: pick([null, 'c0', 'c15', 'c30']) };
      if (r() < 0.08) o.voidedAt = '2026-12-01T10:00:00Z';
      if (r() < 0.25 && price > 0) {
        const half = price / 2;
        o.instalments = [{ id: 'r1', amount: half, dueDate: ymd(Math.floor(r() * 40) - 30) },
                         { id: 'r2', amount: half, dueDate: ymd(Math.floor(r() * 40) - 10) }];
        if (r() < 0.3) { o.instalments[0].paid = true; o.instalments[0].paidAt = ymd(-5); }
      }
      orders.push(o);
    }
    const ctx = { settings: { currency: 'SAR' }, clients, orders, now };
    const fromAged = new Set(R.aged(orders, ctx).rows.filter((x) => x.overdue).map((x) => x.id));
    const moneyCtx = { settings: ctx.settings, clients, orders };
    const mine = new Set(orders.filter((o) => {
      const client = o.clientId ? clients.find((c) => c.id === o.clientId) : null;
      return R.pastPaymentDate(o, money.orderOwedRaw(o, moneyCtx), client, now, moneyCtx);
    }).map((o) => o.id));
    assert.deepEqual([...mine].sort(), [...fromAged].sort(), `book ${book}`);
    past += mine.size; owing += orders.filter((o) => money.orderOwedRaw(o, moneyCtx) > 0.005).length;
  }
  // Not a vacuous agreement: plenty past, and plenty owing that is not.
  assert.ok(past > 400 && owing - past > 200, `past ${past}, owing ${owing}`);
});
