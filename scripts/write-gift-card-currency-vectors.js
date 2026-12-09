#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: a gift card (the shop's money) redeemed on a job billed in another currency (money
 * fuzz g1, Dec 9). lib/gift-card.js redeem converts the job's debt at the job's own rate: the card falls
 * by the shop's value, the debt by the same value in the job's currency, each at its own digits.
 *
 *   node scripts/write-gift-card-currency-vectors.js          write test/fixtures/gift-card-currency-vectors.json
 *   node scripts/write-gift-card-currency-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
for (const f of ['currencies', 'tax', 'business-scope', 'order-money']) require('../lib/' + f + '.js');
const GC = require('../lib/gift-card.js');
const M = global.KhaytOrderMoney;
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'gift-card-currency-vectors.json');

const SHOP = { currency: 'SAR', exchangeRates: { KWD: 12.2, JPY: 0.025, USD: 3.75 } };
const job = (x) => Object.assign({ id: 'J', status: 'completed', date: '2026-12-01' }, x);
const CASES = [
  { name: 'a riyal job: unchanged (min of the balance and the debt)', balance: 500, order: job({ price: 300 }), clients: [] },
  { name: 'a dinar job (saved rate 12.2), the card covers part: 500 SAR off the card, 40.984 KWD off the debt', balance: 500, order: job({ price: 400, currency: 'KWD', fxRate: 12.2 }), clients: [] },
  { name: 'a dinar job, the card covers it all: 4880 SAR off the card, the whole 400 KWD', balance: 5000, order: job({ price: 400, currency: 'KWD', fxRate: 12.2 }), clients: [] },
  { name: 'a yen job, the card covers it all: 12.50 SAR off the card, 500 JPY', balance: 500, order: job({ price: 500, currency: 'JPY', fxRate: 0.025 }), clients: [] },
  { name: 'a yen job, the card covers part: 10 SAR off the card, 400 JPY (whole yen)', balance: 10, order: job({ price: 500, currency: 'JPY', fxRate: 0.025 }), clients: [] },
  { name: 'a job in its customer\'s currency (no currency of its own), at Settings\' rate', balance: 500, order: job({ price: 100, clientId: 'c1' }), clients: [{ id: 'c1', currency: 'USD' }] },
  { name: 'a dinar job with a 100 KWD credit note: the card pays what is still owed (300 KWD = 3660 SAR)', balance: 5000, order: job({ price: 400, currency: 'KWD', fxRate: 12.2, creditNotes: [{ id: 'n', amount: 100 }] }), clients: [] },
  { name: 'a foreign job with no rate anywhere: refused, never read 1:1', balance: 500, order: job({ price: 400, currency: 'GBP' }), clients: [] },
  { name: 'a genuine 1:1 rate (an AED job saved at 1): a rate, not missing', balance: 500, order: job({ price: 200, currency: 'AED', fxRate: 1 }), clients: [] },
];
// A yen SHOP (#3208 review 1): 22,732.5 owed on a 50,000 card leaves whole yen on the card.
CASES.push({ name: 'a yen shop, 22732.5 owed: the card falls by whole yen', balance: 50000, order: job({ price: 22732.5 }), clients: [], shop: { currency: 'JPY' } });
const vectors = CASES.map((c) => {
  const card = { code: 'GIFT', balance: c.balance, initialBalance: c.balance, redeemedOrders: [] };
  const r = GC.redeem(card, c.order, { today: '2026-12-09', now: '2026-12-09T09:00:00Z', settings: c.shop || SHOP, orders: [c.order], clients: c.clients });
  const out = r.ok
    ? { ok: true, amount: r.amount, cardAmount: r.cardAmount, cardBalance: r.card.balance, giftCardDiscount: r.order.giftCardDiscount,
        redeemed: r.card.redeemedOrders[r.card.redeemedOrders.length - 1],
        owedAfter: Math.round(M.orderOwedRaw(Object.assign({}, c.order, r.order), { settings: c.shop || SHOP, clients: c.clients }) * 1000) / 1000 }
    : { ok: false, reason: r.reason };
  return { name: c.name, settings: c.shop || SHOP, balance: c.balance, order: c.order, clients: c.clients, out };
});
// The card and the debt fall by the same value: card units vs the debt's credit at the job's rate.
for (const v of vectors) {
  if (!v.out.ok) continue;
  const rate = v.order.fxRate || (v.clients[0] && SHOP.exchangeRates[v.clients[0].currency]) || 1;
  if (Math.abs(v.out.amount * rate - v.out.cardAmount) > 0.01) throw new Error(`${v.name}: the card fell ${v.out.cardAmount}, the debt ${v.out.amount} × ${rate}`);
}
const text = JSON.stringify({
  about: 'lib/gift-card.js redeem(card, order, { settings, orders, clients }) on a job billed in another currency: the card (the shop\'s money) falls by cardAmount, the job\'s debt by amount in its own currency (orderToBase at the job\'s saved fxRate, else Settings\'), each at its currency\'s digits; a card covering the whole debt clears it exactly; a foreign job with no rate is refused giftCardNoRate. Written by scripts/write-gift-card-currency-vectors.js.',
  vectors,
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/gift-card-currency-vectors.json is not what the rule says: run node scripts/write-gift-card-currency-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/gift-card-currency-vectors.json');
}
