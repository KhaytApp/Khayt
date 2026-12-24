'use strict';
/**
 * test/fixtures/credit-note-money-vectors.json: what a credit note keeps of its MONEY words
 * (`issued.currencySymbol`, `issued.currency`, `issued.digits`), and what a reprint makes of them.
 * freeze: lib/invoice-reversal.js freezeCarriedNote on a carried note (no `issuedAt`) with today's
 * `passed` words. places: notePlaces. Expected values by hand; the Mac and the phone hold to this file.
 * Run: node scripts/write-credit-note-money-vectors.js
 */
const fs = require('fs');
const path = require('path');
const KWD = { currencySymbol: 'KWD', currency: 'KWD', digits: '3' };
const SAR = { currencySymbol: 'SAR', currency: 'SAR', digits: '2' };
const freeze = [
  { why: 'never printed: today\'s words', had: null, passed: KWD, want: KWD },
  { why: 'printed on a phone in dinars, today in riyals: the paper\'s words stay', had: KWD, passed: SAR, want: KWD },
  { why: 'symbol and decimals kept, no code, the same symbol today: today\'s code is added', had: { currencySymbol: 'KWD', digits: '3' }, passed: KWD, want: KWD },
  { why: 'symbol and decimals kept, no code, another symbol today: no code is made up', had: { currencySymbol: 'KWD', digits: '3' }, passed: SAR, want: { currencySymbol: 'KWD', digits: '3' } },
  { why: 'only a symbol kept: its decimals aren\'t known and stay missing', had: { currencySymbol: 'KWD' }, passed: KWD, want: { currencySymbol: 'KWD', currency: 'KWD' } },
  { why: 'only a code kept', had: { currency: 'KWD' }, passed: SAR, want: { currency: 'KWD' } },
  { why: 'decimals that are no number of places are not kept', had: null, passed: { ...KWD, digits: '12' }, want: { currencySymbol: 'KWD', currency: 'KWD' } },
];
const places = [
  { why: 'as issued, whatever the job says today', digits: '3', today: 2, want: 3 },
  { why: 'a yen\'s none', digits: '0', today: 2, want: 0 },
  { why: 'from before it was kept: the app\'s own rule', digits: null, today: 3, want: 3 },
  { why: 'not a number of places: the app\'s own rule', digits: 'x', today: 2, want: 2 },
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-money-vectors.json'),
  JSON.stringify({ note: 'Written by scripts/write-credit-note-money-vectors.js. Do not edit by hand.', freeze, places }, null, 1) + '\n');
