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
