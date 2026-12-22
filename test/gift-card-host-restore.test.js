'use strict';
// The host gives the gift-card money back for a job reversed on another device (#3211, Dev Hub).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const G = require('../lib/gift-card.js');

test('the shared vectors are what the rule says (regenerate with scripts/write-gift-card-host-restore-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-gift-card-host-restore-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('only the jobs this write changed, once, and never more than a card paid', () => {
  const card = () => ({ id: 'gc', code: 'G1', balance: 40, redeemedOrders: [{ orderId: 'J1', amount: 60 }, { orderId: 'J2', amount: 0 }] });
  const job = (over) => Object.assign({ id: 'J1', price: 100, paidAmount: 40, giftCardDiscount: 60 }, over);
  const before = { printLog: [job({})], giftCards: [card()] };
  const after = { printLog: [job({ voidedAt: '2026-12-17T08:00:00Z' })], giftCards: [card()] };
  const said = G.restoreChangedJobs(before, after, { now: '2026-12-10T09:00:00Z' });
  assert.equal(said.length, 1);
  assert.equal(after.giftCards[0].balance, 100);
  assert.equal(after.printLog[0].giftCardRestored, 60);
  assert.deepEqual(G.restoreChangedJobs(before, after, { now: '2026-12-10T09:05:00Z' }), [], 'a retried write gives nothing more back');
  assert.equal(after.giftCards[0].balance, 100);
  assert.deepEqual(G.restoreChangedJobs(after, after, {}), [], 'a write that changed nothing does nothing');
});
