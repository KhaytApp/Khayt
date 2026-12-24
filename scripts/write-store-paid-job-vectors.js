'use strict';
/**
 * test/fixtures/store-paid-job-vectors.json: a paid store order is a job, not a quote.
 *   `comes`: KhaytWebstoreOrder.comesInAsJob(payload, order, { settings, clients }) → want
 *   `files`: KhaytStoreOrderJob.fileAsJob(order, at, today) → want.filed, and the order's `want.order` after it
 *            Without a number the order is marked as waiting for one: `pendingNumber`, since `at`, by `computer`
 *   `days`:  KhaytWebstoreOrder.dayPaid(paidAt, filedAt, { today, timeZone }) → want
 *   `button`: KhaytOrderPayment.storePaidDay(order, { today, timeZone }) → want
 *   `pays`:  KhaytOrderPayment.recordPayment(order, { amount, method, paidAt: today }, { settings, clients: [], orders: [],
 *            today, now, computer }) → want.filed, want.status, and the effect types in order
 *   `asks`:  KhaytOrderNew.mayAskNumber(order, computer, now) → want
 *   `holds`: KhaytAccountingPush.waitsForNumber(order, settings) → want.waits; hold(order, at) → want.mark; released → want.released
 *   `owed`:  after filing, KhaytOrderNew.invoiceNumberOwed(order, settings)
 */
const fs = require('node:fs');
const path = require('node:path');
const none = { currency: 'SAR' };
const onTop = { currency: 'SAR', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const L = (unitPrice, qty = 1) => ({ name: 'Vase', qty, unitPrice });
const pay = (source, state, received, extra) => ({ source, ref: '1', lines: [L(100)],
  ...(state ? { storePayment: { state, ...(received === undefined ? {} : { received }), currency: 'SAR' } } : {}), ...extra });
const C = (why, payload, want, settings = none) => ({ why, payload, settings, want });
const comes = [
  C('paid, and the store says how much', pay('salla', 'paid', 100), true),
  C('paid, received 0: free', pay('shopify', 'paid', 0), true),
  C('paid, no amount: the lines are added up', pay('medusa', 'paid'), true),
  C('the same in a shop that adds tax on top: asked first', pay('medusa', 'paid'), false, onTop),
  C('paid, no amount and no prices', pay('medusa', 'paid', undefined, { lines: [{ name: 'Vase', qty: 1 }] }), false),
  C('paid in another currency', pay('shopify', 'paid', 100, { storePayment: { state: 'paid', received: 100, currency: 'USD' } }), false),
  ...['authorized', 'partly_paid', 'partly_refunded', 'refunded', 'cancelled', 'unpaid', 'on_hold'].map((s) => C(s, pay('shopify', s, 100, { paid: true }), false)),
  C('an older cloud: paid, and the lines say how much', pay('shopify', '', undefined, { paid: true }), true),
  C('a request typed into a form is a quote, whatever it says', { title: 'Vase', paid: true, lines: [L(100)] }, false),
];
const base = { id: 'QUO-2026-0001-ab12cd34', status: 'quote', price: 100, paidAmount: 100, paymentStatus: 'paid', statusHistory: [{ status: 'quote', at: '2026-12-24T08:00:00.000Z' }] };
const at = '2026-12-24T09:00:00.000Z', today = '2026-12-24';
const F = (why, over, filed) => { const order = { ...base, ...over };
  return { why, order, at, today, computer: 'PC-1', want: { filed, owed: filed && !order.invoiceNumber, order: filed
    ? { ...order, status: 'pending', quoteAcceptedAt: today, statusHistory: [...(order.statusHistory || []), { status: 'pending', at }],
      ...(order.invoiceNumber ? {} : { pendingNumber: true, pendingNumberAt: at, pendingNumberBy: 'PC-1' }) } : order } }; };
const files = [
  F('a paid quote', {}, true),
  F('no history yet', { statusHistory: undefined }, true),
  F('free', { price: 0, paidAmount: 0, paymentStatus: 'unpaid' }, true),
  F('its price is still to be set', { price: 0, paidAmount: 0, paymentStatus: 'unpaid', priceToSet: true }, false),
  F('its amount is not known', { paidAmount: 0, paymentStatus: 'unpaid', storePaidUnknown: true }, false),
  F('reserved on the card', { paidAmount: 0, paymentStatus: 'unpaid', storePaidUnknown: true, storePaidReserved: true }, false),
  F('refunded at the store', { paidAmount: 0, paymentStatus: 'unpaid', storePaymentState: 'refunded' }, false),
  F('all from the shelf, completed already', { status: 'completed' }, false),
  F('a job already', { status: 'printing' }, false),
  F('voided', { voidedAt: at }, false),
  F('numbered already: the number stays', { invoiceNumber: 'INV-2026-0007' }, true),
];
const Dz = 'Asia/Riyadh';
const Y = (why, paidAt, filedAt, want, timeZone = Dz) => ({ why, paidAt, filedAt, today, timeZone, want });
const days = [
  Y('the store says when', '2026-12-20T10:00:00Z', '2026-12-23T08:00:00.000Z', '2026-12-20'),
  Y('it does not: the day the order reached the cloud', undefined, '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('21:30 UTC is the next day in Riyadh', '2026-12-20T21:30:00Z', undefined, '2026-12-21'),
  Y('and still the same day in New York', '2026-12-20T21:30:00Z', undefined, '2026-12-20', 'America/New_York'),
  Y('another year: the tax falls in it', '2025-12-31T20:59:59Z', undefined, '2025-12-31'),
  Y('one second later in Riyadh', '2025-12-31T21:00:00Z', undefined, '2026-01-01'),
  Y('an offset', '2026-12-20T23:30:00+03:00', undefined, '2026-12-20'),
  Y('a future time: not used', '2026-12-29T10:00:00Z', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('text without a zone: not used', '2026-12-20T10:00:00', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('a day alone: not used', '2026-12-20', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('before 2000: not used', '1999-12-31T10:00:00Z', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('a number: not used', 1766224800, '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('a cloud clock ahead of this computer: today', undefined, '2026-12-25T08:00:00.000Z', today),
  Y('nothing to go by: today', undefined, undefined, today),
];
const wait = { ...base, paidAmount: 0, paymentStatus: 'unpaid', storePaidUnknown: true, intakeAt: '2026-12-23T08:00:00.000Z' };
const B = (why, over, want) => ({ why, order: { ...wait, ...over }, today, timeZone: Dz, want });
const button = [
  B('paid at the store, and when', { storePaidAt: '2026-12-20T10:00:00Z' }, '2026-12-20'),
  B('paid at the store: the day the order came in', {}, '2026-12-23'),
  B('reserved: collected now, not then', { storePaidReserved: true }, today),
  B('partly paid: the rest comes in now', { storePaidUnknown: undefined, storePaymentState: 'partly_paid' }, today),
  B('an ordinary job', { storePaidUnknown: undefined }, today),
];
const out = ['webhook', 'order_webhook', 'email', 'accounting', 'republish_portal'];
const G = (why, over, amount, status, filed = status === 'pending', settings = none) => ({ why, order: { ...wait, ...over }, amount, today, now: Date.parse(at), computer: 'PC-1', settings,
  want: { filed, status, ...(filed ? { numberBefore: out } : {}) } });
const pays = [
  G('paid at the store, now recorded in full', {}, 100, 'pending'),
  G('reserved, now collected', { storePaidReserved: true }, 100, 'pending'),
  G('partly paid at the store, now all of it', { storePaidUnknown: undefined, storePaymentState: 'partly_paid' }, 100, 'pending'),
  G('only a part: still a quote', {}, 40, 'quote'),
  G('with tax on top, the price alone is a part', {}, 100, 'quote', false, onTop),
  G('with tax on top, all of it', {}, 115, 'pending', true, onTop),
  ...['refunded', 'partly_refunded', 'cancelled', 'unknown'].map((s) => G(`${s} at the store: money typed says nothing about the order`, { storePaidUnknown: undefined, storePaymentState: s }, 100, 'quote')),
  G('an ordinary quote paid in full: a payment is not a yes', { storePaidUnknown: undefined }, 100, 'quote'),
  G('a job already', { status: 'printing' }, 100, 'printing', false),
  G('numbered already', { invoiceNumber: 'INV-2026-0007' }, 100, 'pending'),
];
const pend = { id: 'QUO-2026-0001', status: 'pending', pendingNumber: true, pendingNumberAt: at, pendingNumberBy: 'PC-1' };
const K = (why, over, computer, hours, want) => ({ why, order: { ...pend, ...over }, computer, now: Date.parse(at) + hours * 3600000, want });
const asks = [
  K('the computer that marked it', {}, 'PC-1', 0, true),
  K('another one: not yet', {}, 'PC-2', 1, false),
  K('another one, just under a day', {}, 'PC-2', 23.99, false),
  K('another one, a day later', {}, 'PC-2', 24, true),
  K('a computer that does not know its id: not yet', {}, null, 1, false),
  K('marked by nobody, as before this rule', { pendingNumberBy: undefined, pendingNumberAt: undefined }, 'PC-2', 0, true),
  K('numbered meanwhile', { invoiceNumber: 'INV-2026-0007' }, 'PC-1', 0, false),
  K('not marked', { pendingNumber: undefined }, 'PC-1', 0, false),
];
const books = { currency: 'SAR', accountingSync: { enabled: true, webhookUrl: 'https://books.test/x' } };
const held = { accountingPushFailedAt: '2026-12-23T09:00:00.000Z', accountingPushError: 'no invoice number yet' };
const mark = { accountingPushFailedAt: at, accountingPushError: 'no invoice number yet' };
const H = (why, over, waits, mk, released) => ({ why, order: { ...base, ...over }, settings: books, at, want: { waits, mark: mk, released } });
const holds = [
  H('paid, the quote not accepted', {}, 'quote', mark, false),
  H('the same, marked already: not marked again', held, 'quote', null, false),
  H('on hold before it was accepted', { status: 'on_hold', hasQuote: true, statusHistory: [] }, 'quote', mark, false),
  H('accepted, no number yet', { status: 'pending', quoteAcceptedAt: today }, 'number', mark, false),
  H('accepted and numbered: it goes', { status: 'pending', quoteAcceptedAt: today, invoiceNumber: 'INV-2026-0007', ...held }, '', null, true),
  H('a phone job another computer numbers', { id: 'MOB-1', status: 'pending', statusHistory: [], numberOwed: 'PC-2' }, 'number', mark, false),
  H('a job that never was a quote', { id: 'INV-2026-0003', status: 'pending', statusHistory: [] }, '', mark, false),
  H('failed for another reason: the launch retries it, not this', { status: 'pending', quoteAcceptedAt: today, invoiceNumber: 'INV-2026-0007', accountingPushFailedAt: at, accountingPushError: 'HTTP 500' }, '', mark, false),
  H('sent under the quote\'s number by an older version: left as it is', { accountingPushedAt: at, status: 'pending', quoteAcceptedAt: today, invoiceNumber: 'INV-2026-0007' }, '', mark, false),
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'store-paid-job-vectors.json'), JSON.stringify({ comes, files, days, button, pays, asks, holds }, null, 1) + '\n');
console.log(`${comes.length} payloads, ${files.length} jobs, ${days.length} days, ${button.length} buttons, ${pays.length} payments, ${asks.length} asks, ${holds.length} held`);
