#!/usr/bin/env node
/*
 * Writes test/fixtures/store-payment-vectors.json: what a store order says of the money, and what the job
 * made from it is priced at, records as paid, and asks the shop. Shared by the desktop, the Mac and Khayt
 * Cloud (which must send `storePayment` as these payloads have it).
 *
 * `want.state`     KhaytWebstoreOrder.paidState
 * `want.reason`    KhaytWebstoreOrder.decide(...).reason
 * `want.price`     KhaytStoreOrderJob.askingPrice(...).price, null when it waits for the shop
 * `want.payment`   KhaytWebstoreOrder.storePayment
 * `want.paid`, `want.owed`   on the job, after the payment is recorded with KhaytOrderPayment.recordPayment
 * `want.marks`     the fields KhaytOrderPayment.applyStorePayment leaves on the job, beside the payment's own
 *
 * `answers`: a job already marked. `waits` storePaidWaits, `offer` storePaidOffer (what the app offers to
 * record, null when it can't yet), and the marks left after `record` (recordPayment of that amount) and
 * after `notPaid` (storeNotPaid). While it waits, no payment link and no reminder.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const none = { currency: 'SAR', enableVat: false, defaultMargin: 30 };
const onTop = { currency: 'SAR', defaultMargin: 30, tax: { name: 'Tax', mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent: 15 }] } };
const included = { currency: 'SAR', enableVat: true, vatRate: 15, defaultMargin: 30 };
// The Vase has no price; the Dragon's is typed in the catalogue.
const products = [{ id: 'P1', nameEn: 'Vase', parts: [] }, { id: 'P2', nameEn: 'Dragon', priceOverride: 40, parts: [] }];

const L = (unitPrice, qty = 1, productId = 'P1') => ({ name: productId === 'P2' ? 'Dragon' : 'Vase', qty, productId, ...(unitPrice === undefined ? {} : { unitPrice }) });
const P = (state, received, currency) => ({ storePayment: { state, ...(received === undefined ? {} : { received }), ...(currency ? { currency } : {}) } });
const rec = (amount, from) => ({ action: 'record', amount, from });
const flag = (reason) => ({ action: 'flag', reason });
const nothing = { action: 'none' };
const C = (why, source, payload, lines, want, settings = none) => ({
  why, settings, payload: { source, ...(source ? { ref: `${source}:1` } : {}), ...payload, lines }, want });
const W = (state, reason, price, payment, paid, owed) => ({ state, reason, price, payment, paid, owed });

const cases = [
  // ── storePayment: paid in full ─────────────────────────────────────────
  C('paid what the lines say', 'shopify', P('paid', 100, 'SAR'), [L(100)], W('paid', 'ok', 100, rec(100, 'store'), 100, 0)),
  C('a store discount: 80 paid for lines of 100 is a job of 80, nothing owed', 'shopify', P('paid', 80, 'SAR'), [L(100)], W('paid', 'ok', 80, rec(80, 'store'), 80, 0)),
  C('shipping: 125 paid for lines of 100 is a job of 125', 'woocommerce', P('paid', 125, 'SAR'), [L(100)], W('paid', 'ok', 125, rec(125, 'store'), 125, 0)),
  C('tax on top: 92 paid is a price of 80', 'shopify', P('paid', 92, 'SAR'), [L(100)], W('paid', 'ok', 80, rec(92, 'store'), 92, 0), onTop),
  C('tax in the price: 92 paid is a price of 92', 'shopify', P('paid', 92, 'SAR'), [L(100)], W('paid', 'ok', 92, rec(92, 'store'), 92, 0), included),
  C('tax on top, a total no price gives exactly: the bill is a cent under, never over', 'shopify', P('paid', 100.01, 'SAR'), [L(100)], W('paid', 'ok', 86.96, rec(100.01, 'store'), 100, 0), onTop),
  C('no line has a price, the store says what it received', 'etsy', P('paid', 60, 'SAR'), [L()], W('paid', 'ok', 60, rec(60, 'store'), 60, 0)),
  C('the catalogue has a price: the money that moved wins', 'etsy', P('paid', 30, 'SAR'), [L(undefined, 1, 'P2')], W('paid', 'ok', 30, rec(30, 'store'), 30, 0)),
  C('it received nothing for a paid order: free', 'shopify', P('paid', 0, 'SAR'), [L(100)], W('paid', 'ok', 0, nothing, 0, 0)),
  // ── …and without an amount ─────────────────────────────────────────────
  C('Medusa today: a state and a currency, no amount. The lines are added up', 'medusa', P('paid', undefined, 'SAR'), [L(50, 2)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0)),
  C('the same on a shop that adds tax on top: the tax was paid too', 'medusa', P('paid', undefined, 'SAR'), [L(50, 2)], W('paid', 'ok', 100, rec(115, 'lines'), 115, 0), onTop),
  C('an amount without a currency is not read', 'shopify', P('paid', 80), [L(100)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0)),
  C('paid, no amount, a price in the catalogue: asked, never the job\'s own bill', 'medusa', P('paid', undefined, 'SAR'), [L(undefined, 1, 'P2')], W('paid', 'ok', 40, flag('no_amount'), 0, 40)),
  C('paid, no amount and no price', 'medusa', P('paid', undefined, 'SAR'), [L()], W('paid', 'ok', null, flag('no_amount'), 0, null)),
  C('paid, lines at 0 and no amount: nothing says how much', 'medusa', P('paid', undefined, 'SAR'), [L(0)], W('paid', 'ok', 0, flag('no_amount'), 0, 0)),
  // ── another currency ───────────────────────────────────────────────────
  C('paid in dollars: nothing recorded, the dollar price is not read as riyals', 'shopify', P('paid', 30, 'USD'), [L(30)], W('paid', 'ok', null, flag('currency'), 0, null)),
  C('paid in dollars, a price in the catalogue: priced from it, the payment asked', 'shopify', P('paid', 12, 'USD'), [L(12, 1, 'P2')], W('paid', 'ok', 40, flag('currency'), 0, 40)),
  C('dollars with no amount', 'medusa', P('paid', undefined, 'USD'), [L(30)], W('paid', 'ok', null, flag('currency'), 0, null)),
  // ── reserved, partly paid, gone back ───────────────────────────────────
  C('reserved on the card, not collected: the job is made, no payment', 'medusa', P('authorized', undefined, 'SAR'), [L(100)], W('authorized', 'ok', 100, flag('reserved'), 0, 100)),
  C('partly paid: the price stays, a person decides', 'shopify', P('partly_paid', 30, 'SAR'), [L(100)], W('partly_paid', 'partly_paid', 100, nothing, 0, 100)),
  C('partly paid and no line has a price: what was paid is not the price', 'shopify', P('partly_paid', 30, 'SAR'), [L()], W('partly_paid', 'partly_paid', null, nothing, 0, null)),
  C('partly refunded', 'woocommerce', { paid: true, ...P('partly_refunded', 60, 'SAR') }, [L(100)], W('refunded', 'refunded', 100, nothing, 0, 100)),
  C('refunded', 'etsy', P('refunded', 0, 'SAR'), [L(100)], W('refunded', 'refunded', 100, nothing, 0, 100)),
  C('cancelled', 'medusa', { paid: true, ...P('cancelled') }, [L(100)], W('cancelled', 'cancelled', 100, nothing, 0, 100)),
  C('unpaid', 'zid', P('unpaid', 0, 'SAR'), [L(100)], W('unpaid', 'unpaid', 100, nothing, 0, 100)),
  // As Khayt Cloud sends them when the store gives no amount (its review, Dec 24).
  C('partly paid, no amount: a person decides, the lines are not what was paid', 'medusa', P('partly_paid', undefined, 'SAR'), [L(100)], W('partly_paid', 'partly_paid', 100, nothing, 0, 100)),
  C('partly refunded, no amount', 'shopify', P('partly_refunded', undefined, 'SAR'), [L(100)], W('refunded', 'refunded', 100, nothing, 0, 100)),
  C('refunded, no amount', 'medusa', P('refunded', undefined, 'SAR'), [L(100)], W('refunded', 'refunded', 100, nothing, 0, 100)),
  C('unpaid, no amount', 'shopify', P('unpaid', undefined, 'SAR'), [L(100)], W('unpaid', 'unpaid', 100, nothing, 0, 100)),
  C('cancelled, with a currency', 'zid', P('cancelled', undefined, 'SAR'), [L(100)], W('cancelled', 'cancelled', 100, nothing, 0, 100)),
  C('storePayment wins over the older words', 'shopify', { paid: false, paymentStatus: 'pending', ...P('paid', 100, 'SAR') }, [L(100)], W('paid', 'ok', 100, rec(100, 'store'), 100, 0)),
  C('a state this Khayt does not know: the older words are read', 'shopify', { paymentStatus: 'paid', ...P('charged_back', 100, 'SAR') }, [L(100)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0)),
  C('storePayment that is no object', 'shopify', { paymentStatus: 'paid', storePayment: 'paid' }, [L(100)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0)),
  // ── the older words alone: each store's own, over paid: true ───────────
  ...[
    ['medusa', 'captured', 'paid'], ['medusa', 'authorized', 'paid'], ['medusa', 'partially_captured', 'partly_paid'],
    ['medusa', 'partially_authorized', 'partly_paid'], ['medusa', 'partially_refunded', 'refunded'], ['medusa', 'refunded', 'refunded'],
    ['medusa', 'canceled', 'cancelled'], ['woocommerce', 'processing', 'paid'], ['woocommerce', 'completed', 'paid'],
    ['woocommerce', 'refunded', 'refunded'], ['woocommerce', 'cancelled', 'cancelled'], ['shopify', 'partially_paid', 'partly_paid'],
    ['shopify', 'partially_refunded', 'refunded'], ['shopify', 'voided', 'cancelled'], ['salla', 'canceled', 'cancelled'],
    ['salla', 'restored', 'refunded'], ['zid', 'Partially Paid', 'partly_paid'], ['zid', 'refunded', 'refunded'],
  ].map(([source, word, state]) => C(`${source} says "${word}" beside paid: true`, source, { paid: true, paymentStatus: word }, [L(100)],
    state === 'paid' ? W('paid', 'ok', 100, rec(100, 'lines'), 100, 0) : W(state, state, 100, nothing, 0, 100))),
  C('Etsy, paid', 'etsy', { paid: true }, [L(100)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0)),
  C('Salla without a word', 'salla', {}, [L(100)], W('unknown', 'payment_unknown', 100, nothing, 0, 100)),
  C('Shopware without a word', 'shopware', {}, [L(100)], W('unknown', 'payment_unknown', 100, nothing, 0, 100)),
  C('not paid', 'medusa', { paid: false, paymentStatus: 'not_paid' }, [L(100)], W('unpaid', 'unpaid', 100, nothing, 0, 100)),
  // ── not a store ────────────────────────────────────────────────────────
  C('a form that says it is paid is not believed', 'generic', { ref: 'generic:1', paid: true, ...P('paid', 100, 'SAR') }, [L(100)], W('paid', 'hand_request', 100, nothing, 0, 100)),
  C('nor a request with no store at all', '', { paid: true, ...P('paid', 100, 'SAR') }, [L(100)], W('paid', 'hand_request', 100, nothing, 0, 100)),
];

for (const c of cases) {
  const p = c.want.payment;
  c.want.marks = p.action === 'flag' ? { storePaidUnknown: true, ...(p.reason === 'reserved' ? { storePaidReserved: true } : {}) }
    : p.from === 'lines' ? { storePaidFrom: 'lines' } : {};
}

const job = (x) => ({ id: 'J', status: 'pending', price: 100, paidAmount: 0, paymentStatus: 'unpaid', currency: 'SAR', storePaidUnknown: true, ...x });
const A = (why, order, waits, offer, x = {}) => ({ why, settings: x.settings || none, order: job(order), want: { waits, offer, ...(offer ? { record: {} } : {}), ...(waits ? { notPaid: {} } : {}) } });
const answers = [
  A('paid at the store, amount unknown: all that is owed is offered', {}, true, 100),
  A('a quote too', { status: 'quote' }, true, 100),
  A('tax on top: the offer has the tax', {}, true, 115, { settings: onTop }),
  A('reserved on the card', { storePaidReserved: true }, true, 100),
  A('no price yet: nothing to offer, and still no link', { price: 0, priceToSet: true }, true, null),
  A('a price of 0: nothing to offer', { price: 0 }, true, null),
  A('a payment is recorded: it no longer waits', { paidAmount: 40, paymentStatus: 'partial' }, false, null),
  A('voided', { voidedAt: '2026-12-20' }, false, null),
  A('cancelled', { status: 'cancelled' }, false, null),
  A('split: its parts wait, not it', { status: 'split' }, false, null),
  A('not marked', { storePaidUnknown: undefined }, false, null),
  A('a mark that is not true', { storePaidUnknown: 'yes' }, false, null),
];

const file = path.join(__dirname, '..', 'test', 'fixtures', 'store-payment-vectors.json');
fs.writeFileSync(file, JSON.stringify({ products, cases, answers }, null, 1) + '\n');
console.log(`${cases.length} cases, ${answers.length} answers`);
