'use strict';
/**
 * AN EDITED PRICE AT THE JOB'S OWN PLACES (three-decimal backlog item 1, Dev Hub for Turki, Dec 21).
 *
 * lib/order-edit.js applyEdit rounded a typed price to the cent for every job, so a KWD price edited to
 * 1.234 was saved as 1.23, while the job's payments, credit notes and what it owes are kept to the fils.
 * Now it is kept at the job's currency's places (lib/order-payment.js minorDigitsOf), held to
 * test/fixtures/edit-price-places-vectors.json; the Mac runs this same file.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
global.KhaytCurrencies = require('../lib/currencies.js');
global.KhaytOrderMoney = require('../lib/order-money.js');
global.KhaytTax = require('../lib/tax.js');
global.KhaytOrderPayment = require('../lib/order-payment.js');
global.KhaytBusinessScope = require('../lib/business-scope.js');
const E = require('../lib/order-edit.js');
const V = require('./fixtures/edit-price-places-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));

for (const v of V.cases) {
  test(v.name, () => {
    const o = clone(v.order);
    const r = E.applyEdit(o, { price: v.typed }, { now: 1798275600000, id: 'e1', settings: clone(v.settings), clients: clone(v.clients) });
    assert.equal(o.price, v.expect.price);
    assert.equal(!!(r.changes && r.changes.price), v.expect.changed);
  });
}

test('the headline: a KWD price edited to 1.234 is 1.234; a SAR one is still to the cent', () => {
  const at = (re) => V.cases.find((c) => re.test(c.name)).expect.price;
  assert.equal(at(/^KWD job: 1\.234/), 1.234);
  assert.equal(at(/^SAR job: 1\.234/), 1.23);
  assert.equal(at(/^JPY job: whole yen/), 1500);
});

test('the full job edit (applyJobEdit) keeps the job\'s places too', () => {
  const o = { id: 'o1', status: 'pending', price: 10, currency: 'KWD' };
  const r = E.applyJobEdit(o, { price: 1.234 }, { now: 1798275600000, id: 'e1', settings: { currency: 'SAR' }, clients: [] });
  assert.ok(r.ok !== false);
  assert.equal(o.price, 1.234);
  // A customer's currency counts through it too: the customers reach the price edit.
  const c = { id: 'o2', status: 'pending', price: 10, clientId: 'c1' };
  E.applyJobEdit(c, { price: 1.234 }, { now: 1798275600000, id: 'e2', settings: { currency: 'SAR' }, clients: [{ id: 'c1', currency: 'KWD' }] });
  assert.equal(c.price, 1.234);
});

test('the window\'s price box steps and shows the job\'s places, and passes the customers', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');
  assert.match(src, /data-f="priceOverride" min="0" step="\$\{1 \/ Math\.pow\(10, editPricePlaces\(order\)\)\}"/);
  assert.match(src, /placeholder="\$\{escapeHtml\(\(\+order\.price \|\| 0\)\.toFixed\(editPricePlaces\(order\)\)\)\}"/);
  assert.match(src, /function editPricePlaces\(order\) \{[\s\S]{0,300}Pay\.minorDigitsOf\(order, \{ settings, clients/);
  assert.match(src, /EditRules\(\)\.applyEdit\(order, \{ price: Math\.max\(0, \+typedPrice \|\| 0\) \}, \{ now: Date\.now\(\), id: uid\('edit'\), settings, clients:/);
  assert.equal(fs.readFileSync(path.join(__dirname, '..', 'mac/KhaytCore/Sources/KhaytCore/JS/order-edit.js'), 'utf8'),
    fs.readFileSync(path.join(__dirname, '..', 'lib/order-edit.js'), 'utf8'), 'the Mac runs this very file');
});
