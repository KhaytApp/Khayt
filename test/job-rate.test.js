'use strict';
/* A job in a currency nobody has a rate for is never priced from its parts' riyals: test/fixtures/job-rate-vectors.json. */
const test = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'spool-edit', 'print-rates', 'calculator-cost', 'part-from-print-file', 'order-new', 'order-edit']) require(`../lib/${f}.js`);
const E = require('../lib/order-edit.js');
const D = require('../lib/record-duplicate.js');
const P = require('../lib/reprint.js');
const R = require('../lib/lan-rest.js');
const V = require('./fixtures/job-rate-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));
const NOW = Date.parse('2026-12-24T09:00:30Z');
const jobOf = (c) => ({ ...clone(V.base), ...clone(c.order) });
const settingsOf = (c) => ({ currency: 'SAR', defaultMargin: 30, exchangeRates: clone(c.rates) });

for (const c of V.cases) test(c.why, () => {
  const settings = settingsOf(c);
  const job = jobOf(c);
  const r = E.applyJobEdit(job, { reprice: {} }, { settings, clients: V.clients, now: NOW, id: 'e', priceId: 'p', priceSeenOk: true });
  if (c.want.reprice.reason) {
    assert.deepEqual([r.ok, r.reason, r.currency], [false, 'no_rate', c.want.reprice.currency]);
    assert.deepEqual(job, jobOf(c), 'nothing on the job changed, "price to be set" included');
  } else {
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual([job.price, job.currency, job.fxRate, job.priceToSet], [c.want.reprice.price, c.want.reprice.currency, c.want.reprice.fxRate, undefined]);
  }
  const book = { settings, inventory: [], consumables: [], clients: V.clients };
  const copy = D.jobInput(jobOf(c), book);
  assert.deepEqual(D.refusal(jobOf(c), copy), c.want.copy);
  assert.equal(copy.shippingCost || 0, c.want.carried);
  const again = P.input(jobOf(c), book, 'R');
  assert.deepEqual(P.refusal(again, 'billable'), c.want.copy);
  assert.equal(P.refusal(again, 'billable', 0), null, 'a typed price needs no rate');
  assert.equal(P.refusal(again, 'shop'), null);
  const ctx = { ...book, now: NOW, tokens: {}, reason: 'qc_fail', partIdBase: 'R' };
  const made = P.create('J1', [jobOf(c)], { ...ctx, cost: 'billable' });
  assert.deepEqual(made.refused || null, c.want.copy);
  const free = P.create('J1', [jobOf(c)], { ...ctx, cost: 'shop' });
  assert.ok(free.order && !('noRate' in free.order), 'the shop\'s own is always made');
  if (!c.want.copy) return;
  const typed = P.create('J1', [jobOf(c)], { ...ctx, cost: 'billable', price: 50 }).order;
  for (const o of [free.order, typed]) {
    assert.ok(!(o.shippingCost > 0) && !(o.extraLines || []).some((l) => l.pct === undefined) && !o.parts.some((p) => 'agreedPrice' in p), 'no figure in a currency without a rate');
  }
  assert.deepEqual([typed.price, free.order.price], [50, 0]);
  const old = P.create('J1', [jobOf(c)], { ...ctx, cost: 'shop' }).printLog.find((o) => o.id === 'J1');
  for (const k of ['shippingCost', 'extraLines', 'parts']) assert.deepEqual(old[k], jobOf(c)[k], `the old job keeps its ${k}`);
});

test('a phone\'s Duplicate of such a job is refused with the currency, and nothing is made', () => {
  const c = V.cases.find((x) => x.order.shippingCost && !Object.keys(x.rates).length && !x.order.fxRate);
  const r = R.orderDuplicate({ settings: settingsOf(c), printLog: [jobOf(c)], clients: V.clients, machines: [], inventory: [], consumables: [] }, 'J1', {}, { nowMs: NOW, tokens: {} });
  assert.deepEqual([r.status, r.body.code, r.body.currency, r.store], [409, 'no_rate', 'GBP', undefined]);
});

test('a new markup asks for the rate too', () => {
  const job = { ...clone(V.base), price: 20.68, priceToSet: undefined, marginPct: 30, currency: 'GBP' };
  const go = (rates) => { const o = clone(job); const r = E.applyJobEdit(o, { marginPct: 60 }, { settings: { currency: 'SAR', exchangeRates: rates }, clients: [], now: NOW, id: 'e', priceSeenOk: true }); return [r.ok, r.reason, r.currency, o.price, o.fxRate]; };
  assert.deepEqual(go({}), [false, 'no_rate', 'GBP', 20.68, undefined]);
  assert.deepEqual(go({ GBP: 4.7 }), [true, null, undefined, 5.42, 4.7]);
});

test('a new markup, or the same price, ends the wait when every part is priced', () => {
  const settings = { currency: 'SAR', defaultMargin: 30, exchangeRates: {} };
  const ctx = { settings, clients: [], now: NOW, id: 'e', priceId: 'p', priceSeenOk: true };
  const job = () => ({ ...clone(V.base), currency: undefined, marginPct: undefined });
  const go = (o, change) => { const r = E.applyJobEdit(o, change, ctx); return [r.ok, r.changed, o.price > 0, o.priceToSet]; };
  assert.deepEqual(go(job(), { marginPct: 60 }), [true, true, true, undefined]);
  // A part nobody can cost, or a store line that matched nothing: a price, and still not THE price.
  const bare = job(); bare.parts.push({ id: 'B', name: 'Bare', qty: 1, printWeight: 40 });
  assert.equal(go(bare, { marginPct: 60 })[3], true);
  const loose = { ...job(), storeLines: [{ name: 'Mystery', qty: 1, productId: null, unpriced: true }] };
  assert.equal(go(loose, { marginPct: 60 })[3], true);
  // Recalculate that comes to the figure already there.
  const same = job(); E.applyJobEdit(same, { reprice: {} }, ctx);
  same.priceToSet = true; same.editHistory = [];
  const price = same.price;
  assert.deepEqual(go(same, { reprice: {} }), [true, true, true, undefined]);
  assert.equal(same.price, price);
});
