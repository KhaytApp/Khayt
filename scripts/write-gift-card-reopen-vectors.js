#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: a restore onto an expired gift card reopens it (Turki, item 96 (a), Dec 10).
 * lib/gift-card.js reopenOnRestore(card, today, why, orderId). For the Mac's and the iPhone's twins.
 *
 * Expired means what status() means: expiresAt BEFORE the restore day. A card expiring that very day is
 * still valid and keeps its date; a card with no expiry keeps none. A reopened card's expiry is the
 * restore day + REOPEN_DAYS (calendar days), and its `reopens` list gains { at, from, to, why, orderId }.
 *   node scripts/write-gift-card-reopen-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
const G = require('../lib/gift-card.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'gift-card-reopen-vectors.json');
const card = (over) => Object.assign({ code: 'GIFT1', balance: 0, initialBalance: 100 }, over);

const CASES = [
  { name: 'expired_reopens_for_90_days', about: 'expired on 2026-11-30, restored on 2026-12-10: reopened until 2027-03-10, the note says when, from and to, and why',
    card: card({ expiresAt: '2026-11-30' }), today: '2026-12-10', why: 'void', orderId: 'J1' },
  { name: 'expiry_today_is_still_valid', about: 'expires on the restore day itself: still valid (status() reads expiresAt < today), the date is unchanged, no note',
    card: card({ expiresAt: '2026-12-10' }), today: '2026-12-10', why: 'void', orderId: 'J1' },
  { name: 'not_expired_unchanged', about: 'expires after the restore day: unchanged, even if it is sooner than 90 days away',
    card: card({ expiresAt: '2026-12-20' }), today: '2026-12-10', why: 'credit', orderId: 'J1' },
  { name: 'no_expiry_stays_none', about: 'a card with no expiry keeps none',
    card: card({ expiresAt: null }), today: '2026-12-10', why: 'void', orderId: 'J1' },
  { name: 'blank_expiry_stays_blank', about: 'a blank expiry is no expiry (status() reads it so): unchanged',
    card: card({ expiresAt: '' }), today: '2026-12-10', why: 'void', orderId: 'J1' },
  { name: 'across_a_year_end', about: 'restored on 2026-12-31: reopened until 2027-03-31 (calendar days, not months)',
    card: card({ expiresAt: '2026-06-01' }), today: '2026-12-31', why: 'credit', orderId: 'J2' },
  { name: 'across_a_leap_february', about: 'restored on 2028-02-10 (2028 is a leap year): reopened until 2028-05-10',
    card: card({ expiresAt: '2028-02-01' }), today: '2028-02-10', why: 'void', orderId: 'J3' },
  { name: 'reopened_twice_keeps_both_notes', about: 'a card reopened before, expired again and restored again: a second note is added after the first',
    card: card({ expiresAt: '2027-01-01', reopens: [{ at: '2026-10-03', from: '2026-09-30', to: '2027-01-01', why: 'void', orderId: 'J0' }] }),
    today: '2027-02-01', why: 'credit', orderId: 'J4' },
  { name: 'no_order_id', about: 'no order id given: the note carries none',
    card: card({ expiresAt: '2026-11-30' }), today: '2026-12-10', why: 'void' },
  // #3226 review:
  { name: 'expired_yesterday', about: 'expired the day before the restore: reopened (the smallest expired gap)',
    card: card({ expiresAt: '2026-12-09' }), today: '2026-12-10', why: 'void', orderId: 'J5' },
  { name: 'lands_on_feb_29', about: 'restored on 2027-12-01: 90 days on is 2028-02-29, a leap day',
    card: card({ expiresAt: '2027-11-01' }), today: '2027-12-01', why: 'credit', orderId: 'J6' },
  { name: 'today_a_timestamp_is_refused', about: 'a today that is a timestamp, not a day: refused bad_today, the card unchanged (never a quiet not-reopened)',
    card: card({ expiresAt: '2026-11-30' }), today: '2026-12-10T09:00:00.000Z', why: 'void', orderId: 'J7' },
  { name: 'today_an_impossible_day_is_refused', about: 'a today shaped like a day that does not exist (30 February): refused bad_today',
    card: card({ expiresAt: '2026-11-30' }), today: '2026-02-30', why: 'void', orderId: 'J7' },
  { name: 'today_month_13_is_refused', about: 'month 13: refused bad_today',
    card: card({ expiresAt: '2026-11-30' }), today: '2026-13-45', why: 'void', orderId: 'J7' },
  { name: 'whitespace_expiry_is_no_expiry', about: 'an expiry of only spaces is no expiry (status() trims it too): unchanged, not reopened',
    card: card({ expiresAt: '   ' }), today: '2026-12-10', why: 'void', orderId: 'J8' },
];

const vectors = {
  _about: 'scripts/write-gift-card-reopen-vectors.js: lib/gift-card.js reopenOnRestore (Turki item 96 (a)). Replay: reopenOnRestore(card, today, why, orderId) and compare reopened, refused (bad_today when today is not a real YYYY-MM-DD day; null otherwise), expiresAt (the card after) and reopens (the card after; null when it has none). An expiry of only spaces is no expiry.',
  REOPEN_DAYS: G.REOPEN_DAYS,
  cases: CASES.map((c) => {
    const r = G.reopenOnRestore(JSON.parse(JSON.stringify(c.card)), c.today, c.why, c.orderId);
    return Object.assign({ name: c.name, about: c.about, card: c.card, today: c.today, why: c.why },
      c.orderId != null ? { orderId: c.orderId } : {},
      { reopened: r.reopened, refused: r.refused || null, expiresAt: r.card.expiresAt === undefined ? null : r.card.expiresAt, reopens: r.card.reopens || null });
  }),
};
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/gift-card-reopen-vectors.json is not what the rule says: run node scripts/write-gift-card-reopen-vectors.js'); process.exit(1); }
  console.log('gift-card reopen vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/gift-card-reopen-vectors.json');
}
