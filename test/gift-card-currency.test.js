'use strict';
// A gift card (the shop's money) redeemed on a job billed in another currency (money fuzz g1, Dec 9).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
for (const f of ['currencies', 'tax', 'business-scope', 'order-money']) require('../lib/' + f + '.js');
const GC = require('../lib/gift-card.js');
const V = require('./fixtures/gift-card-currency-vectors.json');

test('gift-card currency vectors replay (shared with the Mac)', () => {
  for (const v of V.vectors) {
    const card = { code: 'GIFT', balance: v.balance, initialBalance: v.balance, redeemedOrders: [] };
    const r = GC.redeem(card, v.order, { today: '2026-12-09', now: '2026-12-09T09:00:00Z', settings: v.settings, orders: [v.order], clients: v.clients });
    if (!v.out.ok) { assert.deepEqual({ ok: r.ok, reason: r.reason }, v.out, v.name); continue; }
    assert.equal(r.amount, v.out.amount, v.name);
    assert.equal(r.cardAmount, v.out.cardAmount, v.name);
    assert.equal(r.card.balance, v.out.cardBalance, v.name);
    assert.equal(r.order.giftCardDiscount, v.out.giftCardDiscount, v.name);
  }
  assert.doesNotThrow(() => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-gift-card-currency-vectors.js'), '--check']));
});

test('the g1 story: a 500 SAR card no longer pays a 400 KWD debt, nor is it emptied by 500 JPY', () => {
  const kwd = V.vectors.find((v) => /covers part: 500 SAR/.test(v.name)).out;
  assert.equal(kwd.cardAmount, 500);
  assert.equal(kwd.owedAfter, 359.016, 'the rest of the dinar debt is still owed');
  const jpy = V.vectors.find((v) => /yen job, the card covers it all/.test(v.name)).out;
  assert.equal(jpy.cardBalance, 487.5, 'the card keeps what 500 yen did not cost');
});

test('the desktop hands redeem the settings, the book and the customers, and says what left the card', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'operations-extras.js'), 'utf8');
  assert.match(src, /settings, orders: printLog, clients: typeof clients !== 'undefined' \? clients : \[\],/);
  assert.match(src, /const spent = typeof done\.cardAmount === 'number' \? done\.cardAmount : done\.amount;/);
});
