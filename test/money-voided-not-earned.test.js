/**
 * Audit Dec 2, money M1: a voided invoice keeps its job's status (the void is
 * about the invoice, not where the work is), so every reader that counted
 * finished jobs counted a voided one as revenue: End of Day, the dashboard,
 * the digest, the iPhone widget. `earns()` is where the shop's money starts,
 * so a void is out there, once, for all of them.
 *
 * A CREDITED job still earns: its credit notes are subtracted where they are
 * issued, and dropping the job as well would take the money off twice.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/order-money.js');

const settings = { currency: 'SAR' };
const job = (over) => ({ id: 'J-1', status: 'completed', price: 1000, currency: 'SAR', ...over });

test('a voided invoice earns nothing', () => {
  const voided = job({ voidedAt: '2026-12-02T10:00:00.000Z', paymentStatus: 'voided' });
  assert.equal(M.orderEarnedBase(voided, { settings }), 0);
  assert.equal(M.owesAtAll(voided), false);
  assert.ok(M.orderEarnedBase(job(), { settings }) > 0, 'a finished job still does');
});

test('a credited job still earns, less its credit notes', () => {
  const credited = job({ creditNotes: [{ id: 'CN-1', amount: 400 }] });
  const plain = M.orderEarnedBase(job(), { settings });
  const less = M.orderEarnedBase(credited, { settings });
  assert.ok(less > 0 && less < plain, `${less} should be between 0 and ${plain}`);
});
