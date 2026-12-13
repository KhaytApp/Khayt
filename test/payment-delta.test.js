'use strict';
/**
 * lib/order-payment.js paymentDelta: how a save reads a figure, on the owedNow grid (#3304 review, Dec 13).
 * The end-to-end cases are test/fixtures/kept-money-once-vectors.json (scripts/write-kept-money-vectors.js,
 * test/kept-money-once.test.js); these hold the reading itself, which the desktop sheet's Save, over card and
 * Paid in full call before any save, and the Mac's PaymentSheetPreflight mirrors.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');

const read = (o) => P.paymentDelta(o);
const pick = (r) => ({ delta: r.delta, room: r.room, toPaid: r.toPaid, extra: r.extra });

test('Paid in full on an off-unit paid settles it exactly: 400.4 + 718.3 yen, never "over by 1"', () => {
  assert.deepEqual(pick(read({ typed: 1118.7, opening: 400.4, paidBefore: 400.4, cap: 1118.7, digits: 0 })),
    { delta: 718.3, room: 718.3, toPaid: 718.3, extra: 0 });
});

test('within half a unit of what is owed settles it; a payment otherwise is to the unit', () => {
  assert.equal(read({ typed: 1118.4, opening: 400.4, paidBefore: 400.4, cap: 1118.7, digits: 0 }).toPaid, 718.3, '718 against 718.3');
  assert.equal(read({ typed: 261.6, opening: 211.6, paidBefore: 211.6, cap: 1000, digits: 0 }).toPaid, 50);
  assert.equal(read({ typed: 11.005, opening: 10, paidBefore: 10, cap: 20, digits: 2 }).toPaid, 1.01, '1.005 is 1.01, never cut to 1.00');
  assert.equal(read({ typed: 349.31, opening: 308.645, paidBefore: 308.645, cap: 349.31, digits: 2 }).toPaid, 40.665);
});

test('whole units for an off-unit bill: half a unit above settles it, half below does not (#3305 review)', () => {
  assert.deepEqual(pick(read({ typed: 1106, opening: 0, paidBefore: 0, cap: 1105.5, digits: 0 })),
    { delta: 1106, room: 1105.5, toPaid: 1105.5, extra: 0 });
  assert.deepEqual(pick(read({ typed: 1105, opening: 0, paidBefore: 0, cap: 1105.5, digits: 0 })),
    { delta: 1105, room: 1105.5, toPaid: 1105, extra: 0 });
  assert.equal(read({ typed: 1107, opening: 0, paidBefore: 0, cap: 1105.5, digits: 0 }).extra, 2, 'beyond half above is over');
});

test('under half a unit is no change: nothing to pay, nothing above', () => {
  const r = read({ typed: 212, opening: 211.6, paidBefore: 211.6, cap: 1000, digits: 0 });
  assert.equal(r.delta, 0.4);
  assert.equal(r.toPaid, 0);
  assert.equal(r.extra, 0);
  // Even beside a room under half a unit: a change that is no change never "settles" anything.
  assert.equal(read({ typed: 212, opening: 211.6, paidBefore: 211.6, cap: 211.9, digits: 0 }).toPaid, 0);
});

test('above the bill: the room is paid, the excess is to the unit', () => {
  assert.deepEqual(pick(read({ typed: 1120.1, opening: 400.4, paidBefore: 400.4, cap: 1118.7, digits: 0 })),
    { delta: 719.7, room: 718.3, toPaid: 718.3, extra: 1 });
  assert.deepEqual(pick(read({ typed: 1110, opening: 1050, paidBefore: 1000, cap: 1000, digits: 2 })),
    { delta: 60, room: 0, toPaid: 0, extra: 60 });
});

test('a three-digit currency reads on 0.0001: KWD half a fils is a change', () => {
  const r = read({ typed: 10.3455, opening: 10.345, paidBefore: 10.345, cap: 20, digits: 3 });
  assert.equal(r.delta, 0.0005);
  assert.equal(r.toPaid, 0.001);
});

test('the desktop sheet reads through it, not a copy of its sums', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');
  assert.match(src, /KhaytOrderPayment\.paymentDelta\(/);
  assert.doesNotMatch(src, /const unitD = /, 'the old unit reading is gone');
});
