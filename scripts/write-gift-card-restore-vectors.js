#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: a job voided or credited in full gives its gift-card money back to the cards it came
 * from (money fuzz r6, Dec 9; lib/gift-card.js restoreOnReversal), and the journal books it on that day
 * (lib/journal-rows.js) so the job's receivable closes.
 *
 *   node scripts/write-gift-card-restore-vectors.js          write test/fixtures/gift-card-restore-vectors.json
 *   node scripts/write-gift-card-restore-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
for (const f of ['currencies', 'tax', 'business-scope', 'order-money', 'order-payment']) require('../lib/' + f + '.js');
const GC = require('../lib/gift-card.js');
const Rev = require('../lib/invoice-reversal.js');
const JR = require('../lib/journal-rows.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'gift-card-restore-vectors.json');
const SHOP = { currency: 'SAR', exchangeRates: { KWD: 12.2 } };
const NOW = '2026-10-10T09:00:00.000Z';
const TODAY = '2026-10-10';   // the shop's day: a card given money back after it expired reopens from it (item 96 (a))

function card(code, balance) { return GC.newCard({ code, initialBalance: balance }, { existing: [], id: code, now: '2026-10-01T09:00:00Z' }).card; }
function redeem(c, o, opts) {
  const r = GC.redeem(c, o, Object.assign({ today: '2026-10-02', now: '2026-10-02T09:00:00Z', settings: SHOP, orders: [o] }, opts));
  Object.assign(c, r.card); Object.assign(o, r.order);
}
const arOf = (o) => {
  const rows = (typeof JR.journalRowsFor === 'function' ? JR.journalRowsFor : JR.orderRows)(o, { settings: SHOP, orders: [o] }) || [];
  const sum = (acct) => Math.round(rows.filter((r) => r.account === acct).reduce((s, r) => s + (r.debit || 0) - (r.credit || 0), 0) * 1000) / 1000;
  return { ar: sum('Accounts Receivable'), giftLiability: sum('Gift Card Liability') };
};

const STORIES = [
  ['voided: 600 by gift card + 400 cash on a 1000 job → the card gets its 600 back', () => {
    const o = { id: 'G', status: 'completed', date: '2026-10-01', price: 1000 };
    const c = card('GIFT1', 600); redeem(c, o);
    o.paidAmount = 400; o.paidAt = '2026-10-02';
    Rev.voidInvoice(o, { reason: 'cancelled', now: NOW, today: '2026-10-10' });
    return { cards: [c], o };
  }],
  ['credited in full: a 300 job paid by a 500 card → the card gets its 300 back', () => {
    const o = { id: 'C', status: 'completed', date: '2026-10-01', price: 300 };
    const c = card('GIFT2', 500); redeem(c, o);
    Rev.creditNote(o, { amount: 300, reason: 'returned', now: NOW, id: 'CN-1' });
    return { cards: [c], o };
  }],
  ['two cards on one job: each gets back what it paid', () => {
    const o = { id: 'T', status: 'completed', date: '2026-10-01', price: 1000 };
    const a = card('GIFTA', 300); const b = card('GIFTB', 500);
    redeem(a, o); redeem(b, o);
    Rev.voidInvoice(o, { reason: 'cancelled', now: NOW, today: '2026-10-10' });
    return { cards: [a, b], o };
  }],
  ['two cards, one deleted since: only the card still there gets its share back, and the job records only that', () => {
    const o = { id: 'D', status: 'completed', date: '2026-10-01', price: 1000 };
    const a = card('GIFTA2', 300); const b = card('GIFTB2', 500);
    redeem(a, o); redeem(b, o);
    Rev.voidInvoice(o, { reason: 'cancelled', now: NOW, today: '2026-10-10' });
    return { cards: [b], o };   // GIFTA2 deleted
  }],
  ['every card that paid deleted since: refused (cardGone), nothing changes', () => {
    const o = { id: 'E', status: 'completed', date: '2026-10-01', price: 1000 };
    const a = card('GIFTA3', 300); redeem(a, o);
    Rev.voidInvoice(o, { reason: 'cancelled', now: NOW, today: '2026-10-10' });
    return { cards: [card('OTHER', 100)], o };
  }],
  ['a credit note in full after a void: already restored at the void, nothing twice', () => {
    const o = { id: 'V', status: 'completed', date: '2026-10-01', price: 300 };
    const c = card('GIFTV', 500); redeem(c, o);
    Rev.voidInvoice(o, { reason: 'cancelled', now: NOW, today: '2026-10-10' });
    const r = GC.restoreOnReversal([c], o, { now: NOW });
    Object.assign(c, r.cards[0]); Object.assign(o, r.order);
    o.creditedAt = '2026-10-11T09:00:00.000Z';
    return { cards: [c], o };
  }],
  ['not voided or credited: nothing given back', () => {
    const o = { id: 'N', status: 'completed', date: '2026-10-01', price: 300 };
    const c = card('GIFTN', 500); redeem(c, o);
    return { cards: [c], o };
  }],
  ['voided after the card expired: the card gets its 300 back and is reopened for 90 days from the restore day', () => {
    const o = { id: 'R', status: 'completed', date: '2026-10-01', price: 300 };
    const c = card('GIFTR', 500); redeem(c, o);
    c.expiresAt = '2026-10-05';
    Rev.voidInvoice(o, { reason: 'cancelled', now: NOW, today: '2026-10-10' });
    return { cards: [c], o };
  }],
  ['voided, no card on it: nothing to give back', () => {
    const o = { id: 'X', status: 'completed', date: '2026-10-01', price: 300, paidAmount: 300, paidAt: '2026-10-02' };
    Rev.voidInvoice(o, { reason: 'cancelled', now: NOW, today: '2026-10-10' });
    return { cards: [card('GIFTX', 500)], o };
  }],
];
const vectors = STORIES.map(([name, make]) => {
  const { cards, o } = make();
  const before = { cards: JSON.parse(JSON.stringify(cards)), order: JSON.parse(JSON.stringify(o)) };
  const r = GC.restoreOnReversal(cards, o, { now: NOW, today: TODAY });
  const after = r.ok ? { cards: r.cards, order: r.order } : null;
  const again = r.ok ? GC.restoreOnReversal(r.cards, r.order, { now: NOW, today: TODAY }) : null;
  return { name, now: NOW, today: TODAY, before, out: r.ok ? { ok: true, restored: r.restored, unreturned: r.unreturned, reopened: r.reopened,
    balances: r.cards.map((c) => c.balance), giftCardRestored: r.order.giftCardRestored, giftCardRestoredAt: r.order.giftCardRestoredAt,
    againReason: again && again.reason } : { ok: false, reason: r.reason, unreturned: r.unreturned }, after };
});
for (const v of vectors) {
  if (!v.out.ok) continue;
  if (v.out.againReason !== 'alreadyRestored' && v.out.againReason !== 'cardGone') throw new Error(`${v.name}: restored twice`);
  for (let i = 0; i < v.before.cards.length; i++) {
    const paid = v.before.cards[i].redeemedOrders.filter((e) => e.orderId === v.before.order.id).reduce((s, e) => s + e.amount, 0);
    if (!(paid > 0)) continue;
    if (Math.abs(v.out.balances[i] - (v.before.cards[i].balance + paid)) > 0.0005) throw new Error(`${v.name}: card ${i} not given back exactly`);
  }
}
const text = JSON.stringify({
  about: 'lib/gift-card.js restoreOnReversal(cards, order, { now, today }): a job voided or credited in full gives each card back what it paid on the job (its redeemedOrders for the job, net of earlier restores), in the card\'s own money, as a negative entry { restored: true }, and a card that had expired is reopened for 90 days from today (reopened); the job records giftCardRestored (its own currency) and giftCardRestoredAt, which lib/journal-rows.js books as Dr Accounts Receivable / Cr Gift Card Liability on that day. Once only. Written by scripts/write-gift-card-restore-vectors.js.',
  vectors,
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/gift-card-restore-vectors.json is not what the rule says: run node scripts/write-gift-card-restore-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/gift-card-restore-vectors.json');
}
void arOf;
