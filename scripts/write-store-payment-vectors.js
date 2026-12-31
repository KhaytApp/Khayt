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
 *
 * `asks`: for each act, storePaymentAnswer(order, act) as [answer, key]. `state` is storeAsksFirst or the wait's
 * own ('paid', 'reserved'), and is in every answer.
 *
 * `notPaid`: "It wasn't paid", storeNotPaid(order): `ok`, the whole job `after` it, and the `effects` asked for.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const none = { currency: 'SAR', enableVat: false, defaultMargin: 30 };
const kwd = () => ({ ...none, currency: 'KWD' });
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
  C('the same on a shop that adds tax on top: nothing says whether the store\'s prices have it, so it is asked', 'medusa', P('paid', undefined, 'SAR'), [L(50, 2)], W('paid', 'ok', 100, flag('no_amount'), 0, 115), onTop),
  C('the same with the tax in the price', 'medusa', P('paid', undefined, 'SAR'), [L(50, 2)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0), included),
  C('tax on top, only the older word: asked too', 'shopify', { paymentStatus: 'paid' }, [L(100)], W('paid', 'ok', 100, flag('no_amount'), 0, 115), onTop),
  // ── the currency's own decimals ────────────────────────────────────────
  C('dinars: 12.345 paid is a job of 12.345, nothing owed', 'shopify', P('paid', 12.345, 'KWD'), [L(12.345)], W('paid', 'ok', 12.345, rec(12.345, 'store'), 12.345, 0), kwd()),
  C('dinars: 7.999', 'shopify', P('paid', 7.999, 'KWD'), [L(8)], W('paid', 'ok', 7.999, rec(7.999, 'store'), 7.999, 0), kwd()),
  C('dinars: a fourth decimal is rounded', 'shopify', P('paid', 12.3446, 'KWD'), [L(8)], W('paid', 'ok', 12.345, rec(12.345, 'store'), 12.345, 0), kwd()),
  C('riyals with a third decimal: price and payment agree', 'shopify', P('paid', 12.345, 'SAR'), [L(12)], W('paid', 'ok', 12.35, rec(12.35, 'store'), 12.35, 0)),
  C('riyals from a sum of doubles', 'shopify', P('paid', 66.72999999999999, 'SAR'), [L(60)], W('paid', 'ok', 66.73, rec(66.73, 'store'), 66.73, 0)),
  // ── amounts that are no amount: never 0 ────────────────────────────────
  C('an amount as plain text', 'shopify', P('paid', '80.50', 'SAR'), [L(100)], W('paid', 'ok', 80.5, rec(80.5, 'store'), 80.5, 0)),
  ...[[[5], 'a list'], [[], 'an empty list'], [true, 'true'], [false, 'false'], ['0x10', 'hexadecimal text'], ['1e3', 'text with an exponent'], ['80,50', 'text with a comma'], ['', 'empty text'], [-5, 'below 0'], [1e9, 'a billion'], [null, 'null']]
    .map(([v, name]) => C(`${name} is no amount: the lines, as when none is sent`, 'shopify', P('paid', v, 'SAR'), [L(100)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0))),
  C('no amount, tax on top, and one that can\'t be read: asked', 'shopify', P('paid', [5], 'SAR'), [L(100)], W('paid', 'ok', 100, flag('no_amount'), 0, 115), onTop),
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
  C('a state this Khayt does not know: nothing recorded, whatever the older words say', 'shopify', { paid: true, paymentStatus: 'paid', ...P('charged_back', 100, 'SAR') }, [L(100)], W('unknown', 'payment_unknown', 100, nothing, 0, 100)),
  C('nor is its total the price', 'shopify', { paid: true, paidTotal: 30, ...P('charged_back', 30, 'SAR') }, [L()], W('unknown', 'payment_unknown', null, nothing, 0, null)),
  C('an empty state is no state: the older words are read', 'shopify', { paymentStatus: 'paid', ...P('', 100, 'SAR') }, [L(100)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0)),
  C('storePayment that is no object', 'shopify', { paymentStatus: 'paid', storePayment: 'paid' }, [L(100)], W('paid', 'ok', 100, rec(100, 'lines'), 100, 0)),
  // ── the older words alone: each store's own, over paid: true ───────────
  ...[
    ['medusa', 'captured', 'paid'], ['medusa', 'authorized', 'authorized'], ['shopify', 'Authorised', 'authorized'], ['medusa', 'partially_captured', 'partly_paid'],
    ['medusa', 'partially_authorized', 'partly_paid'], ['medusa', 'partially_refunded', 'refunded'], ['medusa', 'refunded', 'refunded'],
    ['medusa', 'canceled', 'cancelled'], ['woocommerce', 'processing', 'paid'], ['woocommerce', 'completed', 'paid'],
    ['woocommerce', 'refunded', 'refunded'], ['woocommerce', 'cancelled', 'cancelled'], ['shopify', 'partially_paid', 'partly_paid'],
    ['shopify', 'partially_refunded', 'refunded'], ['shopify', 'voided', 'cancelled'], ['salla', 'canceled', 'cancelled'],
    ['salla', 'restored', 'refunded'], ['zid', 'Partially Paid', 'partly_paid'], ['zid', 'refunded', 'refunded'],
  ].map(([source, word, state]) => C(`${source} says "${word}" beside paid: true`, source, { paid: true, paymentStatus: word }, [L(100)],
    state === 'authorized' ? W('authorized', 'ok', 100, flag('reserved'), 0, 100)
      : state === 'paid' ? W('paid', 'ok', 100, rec(100, 'lines'), 100, 0) : W(state, state, 100, nothing, 0, 100))),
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
  // A state on a store's order; a form or a hand request never gets one.
  if (!c.payload.source || c.payload.source === 'generic') continue;
  const sent = (c.payload.storePayment || {}).state, word = String(c.payload.paymentStatus || '');
  if (sent === 'charged_back') c.want.marks.storePaymentState = 'unknown';
  else if (c.want.state === 'refunded') c.want.marks.storePaymentState = sent === 'partly_refunded' || (!sent && word.startsWith('partially')) ? 'partly_refunded' : 'refunded';
  else if (['partly_paid', 'cancelled'].includes(c.want.state)) c.want.marks.storePaymentState = c.want.state;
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

// What each act may do: `want[act]` is storePaymentAnswer(order, act), [answer, key]; `state` in all of them.
const ACTS = ['pay_link', 'reminder', 'webhook', 'invoice', 'auto', 'follow_up', 'auto_follow_up', 'statement'];
const all = (f) => Object.fromEntries(ACTS.map((a) => [a, f(a)]));
const free = all(() => ['allow', '']);
const byState = (state) => all((a) => (['auto', 'auto_follow_up', 'statement'].includes(a) ? ['refuse', 'pay.store_state_' + state]
  : a === 'follow_up' && ['partly_refunded', 'refunded', 'cancelled'].includes(state) ? ['refuse', 'store.follow_up_gone'] : ['ask', 'store.ask_' + state]));
const waiting = (state) => all((a) => (['auto', 'auto_follow_up', 'statement'].includes(a) ? ['refuse', state === 'paid' ? 'pay.store_unknown' : 'pay.store_reserved']
  : a === 'invoice' ? (state === 'paid' ? ['refuse', 'store.invoice_first'] : ['ask', 'store.ask_reserved'])
    : ['refuse', state === 'paid' ? 'store.paid_hint' : 'store.reserved_hint']));
const S = (why, order, state, acts) => ({ why, settings: none, order: job({ storePaidUnknown: undefined, ...order }), want: { state, ...acts } });
const asks = [
  ...['partly_paid', 'partly_refunded', 'refunded', 'cancelled', 'unknown'].map((s) => S(`"${s}" at the store: nothing by itself, asked first by hand`, { storePaymentState: s }, s, byState(s))),
  S('a state from a newer Khayt is unknown', { storePaymentState: 'charged_back' }, 'unknown', byState('unknown')),
  S('a quote too', { storePaymentState: 'partly_paid', status: 'quote' }, 'partly_paid', byState('partly_paid')),
  S('a payment is recorded: it no longer matters', { storePaymentState: 'partly_paid', paidAmount: 40, paymentStatus: 'partial' }, '', free),
  S('voided', { storePaymentState: 'refunded', voidedAt: '2026-12-20' }, '', free),
  S('credited in full', { storePaymentState: 'refunded', creditedAt: '2026-12-20' }, '', free),
  S('the job itself is cancelled', { storePaymentState: 'cancelled', status: 'cancelled' }, '', free),
  S('split: its parts carry it', { storePaymentState: 'partly_paid', status: 'split' }, '', free),
  S('not marked', {}, '', free),
  S('paid at the store, amount unknown', { storePaidUnknown: true }, 'paid', waiting('paid')),
  S('reserved on the card: an invoice may go out, asked first', { storePaidUnknown: true, storePaidReserved: true }, 'reserved', waiting('reserved')),
  S('both marks: the unknown payment comes first', { storePaidUnknown: true, storePaymentState: 'refunded' }, 'paid', waiting('paid')),
  S('paid in full and still a quote: no follow-up', { status: 'quote', paidAmount: 100, paymentStatus: 'paid' }, '', { ...free, follow_up: ['refuse', 'store.follow_up_paid'], auto_follow_up: ['refuse', 'store.follow_up_paid'] }),
  S('a deposit on a quote: still followed up', { status: 'quote', paidAmount: 40, paymentStatus: 'partial' }, '', free),
];

// "It wasn't paid": storeNotPaid(order) run on the job. `ok`, and the whole job afterwards: the three marks
// go, everything else stays; a job that isn't waiting is not touched.
const Pay = require('../lib/order-payment.js');
const N = (why, order) => {
  const before = job(order), after = JSON.parse(JSON.stringify(before));
  const r = Pay.storeNotPaid(after);
  return { why, order: before, want: { ok: r.ok, words: Pay.storeNotPaidWords(before), after, effects: r.effects.map((e) => e.type) } };
};
const notPaid = [
  N('paid at the store, amount unknown', {}),
  N('the day it was paid there goes too', { storePaidAt: '2026-12-22T10:00:00Z' }),
  N('reserved on the card', { storePaidReserved: true }),
  N('a quote too', { status: 'quote' }),
  N('no price yet: that mark stays', { price: 0, priceToSet: true }),
  N('nothing is waiting', { storePaidUnknown: undefined }),
  ...['refunded', 'cancelled', 'partly_refunded', 'partly_paid', 'unknown', 'a_newer_state'].map((s) => N('the store said: ' + s, { storePaidUnknown: undefined, storePaymentState: s })),
  N('refunded, with a day: every mark goes', { storePaidUnknown: undefined, storePaymentState: 'refunded', storePaidAt: '2026-12-22T10:00:00Z' }),
  N('both marks: the wait is what is asked about, and both go', { storePaymentState: 'refunded' }),
  N('refunded, and a payment was recorded already', { storePaidUnknown: undefined, storePaymentState: 'refunded', paidAmount: 40, paymentStatus: 'partial' }),
  N('refunded, voided', { storePaidUnknown: undefined, storePaymentState: 'refunded', voidedAt: '2026-12-20' }),
  N('refunded, credited in full', { storePaidUnknown: undefined, storePaymentState: 'refunded', creditedAt: '2026-12-20' }),
  N('refunded, split', { storePaidUnknown: undefined, storePaymentState: 'refunded', status: 'split' }),
  N('a payment was recorded already', { paidAmount: 100, paymentStatus: 'paid' }),
  N('part of it was recorded already', { paidAmount: 40, paymentStatus: 'partial' }),
  N('the job is cancelled', { status: 'cancelled' }),
  N('split: its parts are asked', { status: 'split' }),
  N('voided', { voidedAt: '2026-12-20' }),
  N('credited in full', { creditedAt: '2026-12-20' }),
];

const file = path.join(__dirname, '..', 'test', 'fixtures', 'store-payment-vectors.json');
fs.writeFileSync(file, JSON.stringify({ products, cases, answers, asks, notPaid }, null, 1) + '\n');
console.log(`${cases.length} cases, ${answers.length} answers, ${asks.length} asks, ${notPaid.length} notPaid`);
