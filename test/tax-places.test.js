'use strict';
/**
 * TAX AT THE JOB'S OWN PLACES (Dev Hub for Turki, Dec 21).
 *
 * lib/tax.js computeTax worked every currency to the cent, so a KWD job of 1.234 with 15% on top was
 * billed 1.42 while its price and payments were kept to the fils. Now a job not yet issued is worked to
 * its currency's places (lib/order-money.js orderTaxProfile), an invoice issued now records them on its
 * stamp (lib/invoice-document.js stampInvoiceTax: `places`), and an invoice issued before stays at two.
 * Held to test/fixtures/tax-places-vectors.json, which the Mac and iPhone ports of the stamp replay.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
global.KhaytCurrencies = require('../lib/currencies.js');
global.KhaytOrderMoney = require('../lib/order-money.js');
global.KhaytTax = require('../lib/tax.js');
global.KhaytOrderPayment = require('../lib/order-payment.js');
global.KhaytBusinessScope = require('../lib/business-scope.js');
const D = require('../lib/invoice-document.js');
const M = global.KhaytOrderMoney;
const T = global.KhaytTax;
const V = require('./fixtures/tax-places-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));
const read = (o, ctx) => {
  const p = M.orderTaxProfile(o, ctx) || {};
  const f = T.computeTax(+o.price || 0, p);
  return { places: T.placesOf(p), gross: M.orderGrossRaw(o, ctx), figures: { subtotal: f.subtotal, taxTotal: f.taxTotal, total: f.total } };
};

for (const v of V.cases) {
  test(v.name, () => {
    const ctx = { settings: clone(v.settings), clients: clone(v.clients) };
    const o = clone(v.order);
    assert.deepEqual(read(o, ctx), v.expect.before, 'before it is issued');
    if (!v.noIssue) {
      D.stampInvoiceTax(o, ctx.settings, v.later ? { clients: ctx.clients } : { newlyIssued: true, clients: ctx.clients });
      o.invoiceNumber = o.invoiceNumber || 'INV-2026-0009'; o.invoiceNum = o.invoiceNum || 'INV-2026-0009';
      const places = o.invoiceTax && Object.prototype.hasOwnProperty.call(o.invoiceTax, 'places') ? o.invoiceTax.places : null;
      assert.deepEqual(o.invoiceTax ? { places } : null, v.expect.stamp, 'what its stamp records');
    }
    assert.deepEqual(read(o, ctx), v.expect.after, 'after it is issued');
  });
}

test('issuing an invoice never moves what it is billed (before === after, for every case)', () => {
  for (const v of V.cases) assert.deepEqual(v.expect.after, v.expect.before, v.name);
});

test('the headline: a KWD job with 15% on top is billed 1.419, before and after its invoice, and its stamp says 3', () => {
  const c = V.cases.find((x) => /^KWD job, tax on top/.test(x.name));
  assert.equal(c.expect.before.gross, 1.419);
  assert.deepEqual(c.expect.stamp, { places: 3 });
  assert.equal(c.expect.after.gross, 1.419);
});

test('two places are what they always were: no places on the profile or the stamp, computeTax is round2', () => {
  const s = V.cases.find((x) => /^SAR shop/.test(x.name));
  assert.deepEqual(s.expect.stamp, { places: null }, 'a two-place stamp gains no key');
  const p = M.orderTaxProfile({ price: 100 }, { settings: s.settings, clients: [] });
  assert.equal(Object.prototype.hasOwnProperty.call(p, 'places'), false);
  assert.deepEqual(T.computeTax(10.005, Object.assign({}, p, { places: 2 })), T.computeTax(10.005, p));
});

test('placesOf: an integer 0..3, else two; issuedProfile reads back only that', () => {
  assert.equal(T.placesOf({ places: 3 }), 3);
  assert.equal(T.placesOf({ places: 0 }), 0);
  for (const bad of [4, -1, '3', 2.5, null, undefined]) assert.equal(T.placesOf({ places: bad }), 2, String(bad));
  const stamp = { mode: 'exclusive', vatNumber: '', seller: {}, rates: [{ id: 'v', label: 'V', percent: 15 }] };
  assert.equal(T.issuedProfile(Object.assign({}, stamp, { places: 3 })).places, 3);
  assert.equal('places' in T.issuedProfile(stamp), false);
  assert.equal('places' in T.issuedProfile(Object.assign({}, stamp, { places: 9 })), false);
});
