'use strict';
// #3156/#3159 reviews: every path that works out what a job owes reads it in its customer's currency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const V = require('./fixtures/customer-currency-paths-vectors.json');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('customer-currency path vectors are what the rules say (--check)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-customer-currency-paths-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('with the customers, the portal, the LAN payment route and a price edit agree with the payment sheet; without, they do not', () => {
  assert.deepEqual(V.portal.clients, { kind: 'balance', minor: 800345, code: 'KWD' });
  assert.notDeepEqual(V.portal.withoutClients, V.portal.clients);
  assert.equal(V.lanPayment.clients.paymentStatus, 'paid');
  assert.equal(V.lanPayment.clients.paidAmount, 800.345);
  assert.equal(V.lanPayment.withoutClients.paymentStatus, 'partial');
  assert.equal(V.priceEdit.clients.paymentStatus, 'paid');
  assert.equal(V.priceEdit.withoutClients.paymentStatus, 'partial');
});

test('a statement for a job paid to under half a minor unit closes on 0 with no adjust line', () => {
  for (const s of V.statement) {
    assert.equal(s.closing, 0, s.name);
    assert.ok(!s.lines.some((l) => l.kind === 'adjust'), s.name);
    assert.equal(Math.round(s.lines.reduce((t, l) => t + l.amount, 0) * 100) / 100, 0, s.name);
  }
});

test('payment terms judge paid with the settings passed in', () => {
  assert.equal(V.terms.overdue, true);
  assert.match(read('lib/payment-terms.js'), /function overdue\(order, customer, today, settled, settings\)/);
});

test('the call sites pass the customers', () => {
  assert.match(read('lib/portal-refresh.js'), /const pctx = \{ settings, clients: Array\.isArray\(c\.clients\) \? c\.clients : \[\], orders: c\.orders \};/);
  assert.match(read('lib/portal-refresh.js'), /paid: isPaid\(o, c\.settings, c\.orders, c\.clients\),/);
  assert.match(read('lib/lan-rest.js'), /P\.cashDue\(before, \{ settings, clients, orders: log \}\)/);
  assert.match(read('lib/lan-rest.js'), /\{ settings, clients, today: todayOf\(ctx\), now: nowOf\(ctx\), orders: log \}\)/);
  assert.equal((read('lib/order-edit.js').match(/settings: ctx\.settings, clients: ctx\.clients, orders: ctx\.orders/g) || []).length, 3);
  assert.match(read('lib/order-next-step.js'), /clients: Array\.isArray\(ctx\.clients\) \? ctx\.clients : \[\], orders: ctx\.orders/);
  assert.equal((read('renderer/job-page.js').match(/nextSteps\(o, \{ settings, clients, orders: printLog/g) || []).length, 2);
});
