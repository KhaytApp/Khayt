'use strict';
// Money fuzz r1 (Dec 9, regression of #3097 / #3150) and Dev Hub's delta rule: Record payment opens at what
// had been received (paid + every kept receipt), passes it as `opening`, and lib reads the save by its
// change. Kept money that is not the sheet's own is never paid as well, and an untouched save is a no-op.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');
const PO = require('../lib/portal-owner.js');
const ED = require('../lib/order-edit.js');

const settings = { currency: 'SAR' };
const clients = [];
const sheet = (book, x) => Object.assign({ today: '2026-12-09', settings, clients, orders: book, refuseOverCap: true, askOverCap: true, overpaidWrites: true }, x);
const received = (o) => Math.round((o.paidAmount + P.overpaidIn(o)) * 1000) / 1000;

test('the shared vectors are what the rule writes (scripts/write-kept-money-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-kept-money-vectors.js'), '--check']);
});

test('r1 A: a portal excess, a price raise, Save untouched: nothing changes (1050 in all)', () => {
  const o = { id: 'A', status: 'completed', date: '2026-11-01', price: 1000, paidAmount: 1000, paidGross: true, paidAt: '2026-11-01', paymentMethod: 'cash', paymentStatus: 'paid', trackingToken: 'tok' };
  const book = [o];
  PO.recordPortalPayment([{ token: 'tok', payment: { status: 'paid', amount: '50.00', ref: 'pay_1', at: Date.parse('2026-11-20T09:00:00Z') } }], 'tok', o,
    { today: '2026-11-20', settings, clients, orders: book, overpaidWrites: true, another: true });
  ED.applyJobEdit(o, { price: 1200 }, { now: Date.parse('2026-12-09T09:00:00Z'), id: 'e1', settings, clients });
  const box = received(o);
  const out = P.recordPayment(o, { amount: box, opening: box, method: 'cash', paidAt: '2026-11-01', key: 'manual:s:' + box }, sheet(book));
  assert.equal(out.repeat, true);
  assert.deepEqual([o.paidAmount, P.overpaidIn(o)], [1000, 50]);
});

test('r1 B: a price cut kept as owed back, the price back up, Save untouched: 1000 in all, once', () => {
  const o = { id: 'B', status: 'completed', date: '2026-11-01', price: 900, paidAmount: 1000, paidGross: true, paidAt: '2026-11-01', paymentMethod: 'cash', paymentStatus: 'paid' };
  const book = [o];
  const pay = { amount: 1000, method: 'cash', paidAt: '2026-11-01', key: 'manual:s1:1000' };
  const ask = P.recordPayment(o, pay, sheet(book));
  P.resolvePaidAboveBill(o, Object.assign({ excess: ask.excess }, pay), 'keep', { today: '2026-12-08', settings, clients, orders: book, overpaidWrites: true });
  ED.applyJobEdit(o, { price: 1000 }, { now: Date.parse('2026-12-09T09:00:00Z'), id: 'e1', settings, clients });
  const box = received(o);
  P.recordPayment(o, { amount: box, opening: box, method: 'cash', paidAt: '2026-11-01', key: 'manual:s2:1000' }, sheet(book));
  assert.equal(received(o), 1000, 'the customer paid 1000, once');
});

test('the sheet passes what it opened at, and the box always holds every kept receipt (source)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');
  assert.match(src, /const opening = toMinor\(\(\+order\.paidAmount \|\| 0\) \+ keptBack\) \/ payScale;/);
  assert.match(src, /key: `\$\{sheetKey\}:\$\{draft\.paidAmount\}`,\s*opening,/);
  assert.doesNotMatch(src, /keptBack > 0 && \+order\.paidAmount > 0/, 'no longer only when something was paid');
});

test('#3187 review 2: an opening that is not a number is refused, never read as the figure rule', () => {
  for (const bad of ['1050', NaN, Infinity, {}]) {
    const o = { id: 'X', status: 'completed', date: '2026-11-01', price: 1200, paidAmount: 1000, paidGross: true, paidAt: '2026-11-01', paymentMethod: 'cash' };
    const out = P.recordPayment(o, { amount: 1100, opening: bad, method: 'cash', paidAt: '2026-11-01', key: 'manual:b:1100' }, sheet([o]));
    assert.equal(out.refused, 'bad_opening', String(bad));
    assert.equal(o.paidAmount, 1000, 'nothing written');
  }
});

test('#3187 review 1 + 3: the preflight reads the same delta, and a take-back reaching paid is confirmed first (source)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');
  // Through lib's own reading (paymentDelta, #3304 review), never a copy of its arithmetic.
  assert.match(src, /return KhaytOrderPayment\.paymentDelta\(\{ typed: total, opening, paidBefore: m\.paidBefore, cap: m\.cap, digits: payDigits \}\);/);
  assert.match(src, /const reading = readSave\(draft\.paidAmount\);/);
  assert.match(src, /const rest = reading\.extra;/);
  assert.match(src, /const lowers = live && !between && delta < 0 \? toGrid\(-delta - mineHeld\) : 0;/);
  assert.match(src, /if \(save\) save\.disabled = over \|\| between \|\| !!cut \|\| confirmLower \|\| \(payMode === 'this' && !thisValid\(\)\);/);
  assert.match(src, /draft\.lowerConfirmed = false;   \/\/ and a lowering confirmed again/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const loc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', lang + '.js'), 'utf8');
    assert.match(loc, /"pay\.lowers_paid": "[^"]*\{amount\}[^"]*\{kept\}/, lang);
    assert.match(loc, /"pay\.lowers_paid_confirm": "[^"]*\{amount\}/, lang);
  }
});
