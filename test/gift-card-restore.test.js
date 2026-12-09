'use strict';
// A job voided or credited in full gives its gift-card money back to the cards it came from, and the
// journal closes the job's receivable (money fuzz r6, Dec 9). Vectors shared with the Mac.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
for (const f of ['currencies', 'tax', 'business-scope', 'order-money', 'order-payment']) require('../lib/' + f + '.js');
const GC = require('../lib/gift-card.js');
const JR = require('../lib/journal-rows.js');
const V = require('./fixtures/gift-card-restore-vectors.json');

test('restore vectors replay: each card gets back what it paid, once', () => {
  for (const v of V.vectors) {
    const r = GC.restoreOnReversal(JSON.parse(JSON.stringify(v.before.cards)), JSON.parse(JSON.stringify(v.before.order)), { now: v.now });
    if (!v.out.ok) { assert.equal(r.reason, v.out.reason, v.name); continue; }
    assert.deepEqual(r.restored, v.out.restored, v.name);
    assert.deepEqual(r.cards.map((c) => c.balance), v.out.balances, v.name);
    assert.equal(r.order.giftCardRestored, v.out.giftCardRestored, v.name);
    assert.equal(GC.restoreOnReversal(r.cards, r.order, { now: v.now }).reason, 'alreadyRestored', v.name);
  }
  assert.doesNotThrow(() => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-gift-card-restore-vectors.js'), '--check']));
});

test('the journal books the restore on its day, so the voided job\'s receivable and the card liability close', () => {
  const v = V.vectors[0];   // 600 by card + 400 cash, voided
  const o = Object.assign({}, v.after.order);
  const rows = JR.journalRows ? JR.journalRows([o], { settings: { currency: 'SAR' } }) : null;
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'journal-rows.js'), 'utf8');
  assert.match(src, /push\(d, o\.id, 'Gift card back', [^\n]+'Accounts Receivable', giftBack, 0\);/);
  assert.match(src, /push\(d, o\.id, 'Gift card back', [^\n]+'Gift Card Liability', 0, giftBack\);/);
  if (Array.isArray(rows)) {
    const sum = (acct) => Math.round(rows.filter((r) => r.account === acct).reduce((s, r) => s + (r.debit || 0) - (r.credit || 0), 0) * 100) / 100;
    assert.equal(sum('Accounts Receivable'), 0);
    assert.equal(sum('Gift Card Liability'), 0);
  }
});

test('the desktop restores the cards on a void and on a credit in full, before the save', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  assert.match(src, /if \(out\.waste\) wasteLog\.unshift\(out\.waste\);\s*restoreGiftCardsOnReversal\(order\);\s*saveAll\(\);/);
  assert.match(src, /if \(order\.creditedAt\) restoreGiftCardsOnReversal\(order\);\s*saveAll\(\);/);
});
