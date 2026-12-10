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
const NOW = '2026-12-17T09:00:00.000Z';
const TODAY = '2026-12-17';   // the shop's own day (ctx.today), for reopening an expired card (item 96 (a))
const clone = (v) => JSON.parse(JSON.stringify(v));
const card = (code, balance, entries, expiresAt) => Object.assign({ id: 'gc-' + code, code, balance, initialBalance: 100, redeemedOrders: entries },
  expiresAt !== undefined ? { expiresAt } : {});
const paid60 = () => [{ orderId: 'J1', amount: 60, at: '2026-11-01' }];
// A restore the host made: the card's entry, and the job's fields that go with it.
const AT = '2026-12-17T09:00:00.000Z';
const given60 = () => paid60().concat([{ orderId: 'J1', amount: -60, at: AT, restored: true }]);
const counted60 = { giftCardRestored: 60, giftCardRestoredAt: AT, giftCardRestores: [{ at: AT, amount: 60 }] };
const job = (over) => Object.assign({ id: 'J1', status: 'completed', price: 100, paidAmount: 40, giftCardDiscount: 60, giftCardCode: 'G1' }, over || {});

const CASES = [
  { name: 'phone_voided_the_job', about: 'a phone voids a job a card paid 60 on: the host gives the card its 60 back, dated now, and the job records it',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] } },
  { name: 'credited_in_full_elsewhere', about: 'a full credit note made on another device: the same, from creditedAt',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ creditedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] } },
  { name: 'the_reversing_device_already_gave_it_back', about: 'the device that voided the job held the cards and gave the money back itself (its card synced too): nothing more goes back',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z', giftCardRestored: 60, giftCardRestoredAt: '2026-12-17T08:59:00.000Z', giftCardRestores: [{ at: '2026-12-17T08:59:00.000Z', amount: 60 }] })],
      giftCards: [card('G1', 100, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }, { orderId: 'J1', amount: -60, at: '2026-12-17T08:59:00.000Z', restored: true }])] } },
  { name: 'a_job_this_write_did_not_change', about: 'a job voided long ago, not touched by this write: left for its own write (never swept here)',
    before: { printLog: [job({ voidedAt: '2026-11-20T09:00:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-11-20T09:00:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] } },
  { name: 'the_card_was_deleted', about: 'the card that paid was deleted since: nothing can go back; the hook says cardGone and the 60 unreturned, so the shop is told',
    before: { printLog: [job()], giftCards: [] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [] } },
  { name: 'two_cards_on_one_job', about: 'two cards paid 30 each: each gets its own 30 back',
    before: { printLog: [job()], giftCards: [card('G1', 0, [{ orderId: 'J1', amount: 30, at: '2026-11-01' }]), card('G2', 70, [{ orderId: 'J1', amount: 30, at: '2026-11-02' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 0, [{ orderId: 'J1', amount: 30, at: '2026-11-01' }]), card('G2', 70, [{ orderId: 'J1', amount: 30, at: '2026-11-02' }])] } },
  { name: 'no_gift_card_on_the_job', about: 'a voided job no card paid on: nothing to do',
    before: { printLog: [job({ giftCardDiscount: 0, paidAmount: 100 })], giftCards: [] },
    after: { printLog: [job({ giftCardDiscount: 0, paidAmount: 100, voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [] } },
  { name: 'run_twice_is_once', about: 'the hook run again on its own result (a retried write): nothing more goes back',
    before: { printLog: [job()], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 40, [{ orderId: 'J1', amount: 60, at: '2026-11-01' }])] },
    twice: true },
  // An expired card the money goes back to is reopened for 90 days from the shop's day (#3226, item 96 (a)).
  { name: 'expired_card_reopened', about: 'the card expired on Nov 30; voided Dec 17: it gets its 60 back and is good until Mar 17 (90 days), its history saying so',
    before: { printLog: [job()], giftCards: [card('G1', 40, paid60(), '2026-11-30')] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 40, paid60(), '2026-11-30')] } },
  { name: 'card_expiring_today_keeps_its_date', about: 'a card expiring on the restore day itself is still good: money back, date kept',
    before: { printLog: [job()], giftCards: [card('G1', 40, paid60(), '2026-12-17')] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 40, paid60(), '2026-12-17')] } },
  { name: 'the_shop_day_not_the_utc_day', about: 'late evening UTC is already Dec 18 at the shop: a card expiring Dec 17 is expired there, and is reopened from Dec 18',
    now: '2026-12-17T22:30:00.000Z', today: '2026-12-18',
    before: { printLog: [job()], giftCards: [card('G1', 40, paid60(), '2026-12-17')] },
    after: { printLog: [job({ creditedAt: '2026-12-17T22:29:00.000Z' })], giftCards: [card('G1', 40, paid60(), '2026-12-17')] } },
  { name: 'no_day_and_the_card_has_an_expiry', about: 'neither a shop day nor a time: a card with an expiry cannot be judged, so nothing goes back (bad_today) and the shop is told the 60',
    now: '', today: '2026-02-30',
    before: { printLog: [job()], giftCards: [card('G1', 40, paid60(), '2026-11-30')] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 40, paid60(), '2026-11-30')] } },
  { name: 'no_day_and_no_expiry', about: 'no day, but the card never expires: nothing to judge, the 60 goes back',
    now: '', today: '',
    before: { printLog: [job()], giftCards: [card('G1', 40, paid60(), null)] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z' })], giftCards: [card('G1', 40, paid60(), null)] } },
  // THE CARDS ARE THE TRUTH, NOT THE JOB'S FLAG (#3243 review MED 1): a merge can keep one side of a restore.
  { name: 'job_lost_its_restore_fields', about: 'the host gave the 60 back; then another device\'s copy of the job, made before the restore, won: the card still holds the restore, so the job\'s fields are rebuilt from it (rebuilt, nothing to tell), and nothing goes back twice',
    before: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:59:00.000Z' }, counted60))], giftCards: [card('G1', 100, given60())] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z', note: 'edited on the phone' })], giftCards: [card('G1', 100, given60())] } },
  { name: 'card_lost_its_restore_entry', about: 'the mirror: the job kept its fields but the card came back from a copy without the restore: the card gets its 60 back, and the job, which already counts it, gets no second row',
    before: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:59:00.000Z' }, counted60))], giftCards: [card('G1', 100, given60())] },
    after: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:59:00.000Z' }, counted60))], giftCards: [card('G1', 40, paid60())] } },
  { name: 'the_card_arrives_in_a_later_write', about: 'an earlier write found no card (cardGone) and marked the job waiting for one (giftCardRestorePending); the card arrives now: its 60 goes back and the mark is cleared',
    before: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z', giftCardRestorePending: true })], giftCards: [] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:59:00.000Z', giftCardRestorePending: true })], giftCards: [card('G1', 40, paid60())] } },
  { name: 'an_old_void_is_not_refunded_by_a_card_change', about: 'a job voided before restores existed, never restored; the card is used on another job on another device and merges in: the old void is NOT refunded as a side effect (item 104 is the shop\'s decision)',
    before: { printLog: [job({ voidedAt: '2026-10-01T09:00:00.000Z' })], giftCards: [card('G1', 40, paid60())] },
    after: { printLog: [job({ voidedAt: '2026-10-01T09:00:00.000Z' })], giftCards: [card('G1', 30, paid60().concat([{ orderId: 'J9', amount: 10, at: '2026-12-09' }]))] } },
  { name: 'a_deleted_cards_row_does_not_hide_another_cards_restore', about: 'G1 (deleted since) gave 30 back and the job counts it; G2 gave its 30 back on another device, which the job does not count: the job is rebuilt to 60 from both rows, not told 30 could not go back',
    before: { printLog: [job({ voidedAt: '2026-12-17T08:00:00.000Z', giftCardRestored: 30, giftCardRestoredAt: 't1', giftCardRestores: [{ at: 't1', amount: 30 }] })], giftCards: [] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:00:00.000Z', giftCardRestored: 30, giftCardRestoredAt: 't1', giftCardRestores: [{ at: 't1', amount: 30 }], note: 'later' })],
      giftCards: [card('G2', 30, [{ orderId: 'J1', amount: 30, at: '2026-11-02' }, { orderId: 'J1', amount: -30, at: 't2', restored: true }])] } },
  { name: 'two_hosts_restored_the_same_money', about: 'two hosts each gave the 60 back from their own copy; the merge keeps one host\'s job and the other\'s card (dates differ): it is one restore, nothing is added',
    before: { printLog: [], giftCards: [] },
    after: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:59:00.000Z' }, counted60))],
      giftCards: [card('G1', 100, paid60().concat([{ orderId: 'J1', amount: -60, at: '2026-12-17T09:02:00.000Z', restored: true }]))] } },
  { name: 'both_sides_agree', about: 'job and card both hold the restore, and the write changed the job for something else: nothing is done',
    before: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:59:00.000Z' }, counted60))], giftCards: [card('G1', 100, given60())] },
    after: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:59:00.000Z', note: 'later' }, counted60))], giftCards: [card('G1', 100, given60())] } },
  // THE CUTOFF (#3243 review, item 104): a reversal from before GIFT_RESTORE_FROM is never restored here.
  { name: 'an_old_void_touched_by_a_merge_is_left_alone', about: 'a job voided before restores began (Dec 11), never restored, edited on another device (a note) and even carrying a pending mark: nothing goes back; whether old voids are refunded is the shop\'s decision',
    before: { printLog: [job({ voidedAt: '2026-12-10T20:00:00.000Z', giftCardRestorePending: true })], giftCards: [card('G1', 40, paid60())] },
    after: { printLog: [job({ voidedAt: '2026-12-10T20:00:00.000Z', giftCardRestorePending: true, note: 'refund agreed by phone' })], giftCards: [card('G1', 40, paid60())] } },
  { name: 'only_the_surviving_card_is_touched', about: 'G1 was deleted (its 30 said once, the job marked pending); G2 gave its 30 back and is now used on another job: nothing is out and nothing new to count, so nothing is said again',
    before: { printLog: [job({ voidedAt: '2026-12-17T08:00:00.000Z', giftCardRestored: 30, giftCardRestoredAt: AT, giftCardRestores: [{ at: AT, amount: 30 }], giftCardRestorePending: true })],
      giftCards: [card('G2', 30, [{ orderId: 'J1', amount: 30, at: '2026-11-02' }, { orderId: 'J1', amount: -30, at: AT, restored: true }])] },
    after: { printLog: [job({ voidedAt: '2026-12-17T08:00:00.000Z', giftCardRestored: 30, giftCardRestoredAt: AT, giftCardRestores: [{ at: AT, amount: 30 }], giftCardRestorePending: true })],
      giftCards: [card('G2', 20, [{ orderId: 'J1', amount: 30, at: '2026-11-02' }, { orderId: 'J1', amount: -30, at: AT, restored: true }, { orderId: 'J9', amount: 10, at: '2026-12-18' }])] } },
  { name: 'reversed_on_the_first_day', about: 'credited in full on GIFT_RESTORE_FROM itself: restored',
    before: { printLog: [job()], giftCards: [card('G1', 40, paid60())] },
    after: { printLog: [job({ creditedAt: '2026-12-11T00:00:00.000Z' })], giftCards: [card('G1', 40, paid60())] } },
  { name: 'a_reversal_that_is_not_a_date', about: 'a voidedAt that is not a date cannot be placed after the cutoff: left alone',
    before: { printLog: [job()], giftCards: [card('G1', 40, paid60())] },
    after: { printLog: [job({ voidedAt: 'yesterday' })], giftCards: [card('G1', 40, paid60())] } },
];
// unsettledJobIds over whole books (the one-time pass): only jobs whose restore was made and that disagree.
const UNSETTLED = [
  { name: 'job_lost_its_fields', book: { printLog: [job({ voidedAt: '2026-12-17T08:00:00.000Z' })], giftCards: [card('G1', 100, given60())] } },
  { name: 'card_lost_its_entry', book: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:00:00.000Z' }, counted60))], giftCards: [card('G1', 40, paid60())] } },
  { name: 'agree', book: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:00:00.000Z' }, counted60))], giftCards: [card('G1', 100, given60())] } },
  { name: 'never_restored_old_void', book: { printLog: [job({ voidedAt: '2026-12-17T08:00:00.000Z' })], giftCards: [card('G1', 40, paid60())] } },
  { name: 'old_void_disagreeing', book: { printLog: [job(Object.assign({}, counted60, { voidedAt: '2026-11-01T09:00:00.000Z' }))], giftCards: [card('G1', 40, paid60())] } },
  { name: 'not_reversed', book: { printLog: [job()], giftCards: [card('G1', 40, paid60())] } },
  { name: 'two_hosts_same_money', book: { printLog: [job(Object.assign({ voidedAt: '2026-12-17T08:00:00.000Z' }, counted60))],
    giftCards: [card('G1', 100, paid60().concat([{ orderId: 'J1', amount: -60, at: 'other', restored: true }]))] } },
];

function run(c) {
  const before = clone(c.before);
  const after = clone(c.after);
  const now = c.now !== undefined ? c.now : NOW;
  const today = c.today !== undefined ? c.today : TODAY;
  let said = G.restoreChangedJobs(before, after, { now, today });
  if (c.twice) said = G.restoreChangedJobs(clone(c.before), after, { now, today });
  // Never more back on a card than it paid on the job.
  for (const g of after.giftCards || []) {
    const net = (g.redeemedOrders || []).filter((e) => e.orderId === 'J1').reduce((s, e) => s + e.amount, 0);
    if (net < -0.0005) throw new Error(c.name + ': card ' + g.code + ' got back more than it paid');
  }
  return { name: c.name, about: c.about, now, today, before: c.before, after: c.after, twice: !!c.twice, said,
    giftCards: after.giftCards, printLog: after.printLog };
}

const vectors = {
  _about: 'scripts/write-gift-card-host-restore-vectors.js: lib/gift-card.js restoreChangedJobs (the host gives gift-card money back, #3211). Replay: restoreChangedJobs(before, after, { now, today }) with after copied (it is changed in place; when twice, run it again with a fresh copy of before on the result), then compare said, giftCards and printLog.',
  cases: CASES.map(run),
  unsettled: UNSETTLED.map((u) => ({ name: u.name, book: u.book, out: G.unsettledJobIds(clone(u.book)) })),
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
