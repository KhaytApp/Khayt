#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: THE HOST GIVES THE GIFT-CARD MONEY BACK (lib/gift-card.js restoreChangedJobs, #3211).
 * A write from a phone (LAN) or another device (cloud merge) brings a job voided or credited in full; the
 * host, which holds the cards, gives each card back what it still has out on the job. For the Mac's twin
 * (its LanServer apply and its cloud merge).
 * Each case: the book before the write, the book after it (before the hook), what the hook said, and the
 * cards and jobs as the hook left them.
 *   node scripts/write-gift-card-host-restore-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
const G = require('../lib/gift-card.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'gift-card-host-restore-vectors.json');
const NOW = '2026-12-10T09:00:00.000Z';
const clone = (v) => JSON.parse(JSON.stringify(v));
const card = (code, balance, entries) => ({ id: 'gc-' + code, code, balance, initialBalance: 100, redeemedOrders: entries });
const job = (over) => Object.assign({ id: 'J1', status: 'completed', price: 100, paidAmount: 40, giftCardDiscount: 60, giftCardCode: 'G1' }, over || {});

const CASES = [
  { name: 'phone_voided_the_job', about: 'a phone voids a job a card paid 60 on: the host gives the card its 60 back, dated now, and the job records it',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] } },
  { name: 'credited_in_full_elsewhere', about: 'a full credit note made on another device: the same, from creditedAt',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ creditedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] } },
  { name: 'the_reversing_device_already_gave_it_back', about: 'the device that voided the job held the cards and gave the money back itself (its card synced too): nothing more goes back',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z', giftCardRestored: 60, giftCardRestoredAt: '2026-12-10T08:59:00.000Z', giftCardRestores: [{ at: '2026-12-10T08:59:00.000Z', amount: 60 }] })],
      giftCards: [card('G1', 100, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }, { orderId: 'J1', amount: -60, at: '2026-12-10T08:59:00.000Z', restored: true }])] } },
  { name: 'a_job_this_write_did_not_change', about: 'a job voided long ago, not touched by this write: left for its own write (never swept here)',
    before: { printLog: [job({ voidedAt: '2026-11-20T09:00:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-11-20T09:00:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] } },
  { name: 'the_card_was_deleted', about: 'the card that paid was deleted since: nothing can go back; the hook says cardGone and the 60 unreturned, so the shop is told',
    before: { printLog: [job()], giftCards: [] },
    after: { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [] } },
  { name: 'two_cards_on_one_job', about: 'two cards paid 30 each: each gets its own 30 back',
    before: { printLog: [job()], giftCards: [card('G1', 0, [{ orderId: 'J1', amount: 30, at: '2026-11-01' }]), card('G2', 70, [{ orderId: 'J1', amount: 30, at: '2026-11-02' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [card('G1', 0, [{ orderId: 'J1', amount: 30, at: '2026-11-01' }]), card('G2', 70, [{ orderId: 'J1', amount: 30, at: '2026-11-02' }])] } },
  { name: 'no_gift_card_on_the_job', about: 'a voided job no card paid on: nothing to do',
    before: { printLog: [job({ giftCardDiscount: 0, paidAmount: 100 })], giftCards: [] },
    after: { printLog: [job({ giftCardDiscount: 0, paidAmount: 100, voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [] } },
  { name: 'run_twice_is_once', about: 'the hook run again on its own result (a retried write): nothing more goes back',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    twice: true },
];

function run(c) {
  const before = clone(c.before);
  const after = clone(c.after);
  let said = G.restoreChangedJobs(before, after, { now: NOW });
  if (c.twice) said = G.restoreChangedJobs(clone(c.before), after, { now: NOW });
  // Never more back on a card than it paid on the job.
  for (const g of after.giftCards || []) {
    const net = (g.redeemedOrders || []).filter((e) => e.orderId === 'J1').reduce((s, e) => s + e.amount, 0);
    if (net < -0.0005) throw new Error(c.name + ': card ' + g.code + ' got back more than it paid');
  }
  return { name: c.name, about: c.about, now: NOW, before: c.before, after: c.after, twice: !!c.twice, said,
    giftCards: after.giftCards, printLog: after.printLog };
}

const vectors = {
  _about: 'scripts/write-gift-card-host-restore-vectors.js: lib/gift-card.js restoreChangedJobs (the host gives gift-card money back, #3211). Replay: restoreChangedJobs(before, after, { now }) with after copied (it is changed in place; when twice, run it again with a fresh copy of before on the result), then compare said, giftCards and printLog.',
  cases: CASES.map(run),
};
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/gift-card-host-restore-vectors.json is not what the rule says: run node scripts/write-gift-card-host-restore-vectors.js'); process.exit(1); }
  console.log('gift-card host-restore vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/gift-card-host-restore-vectors.json');
}
