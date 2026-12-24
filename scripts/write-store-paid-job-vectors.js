'use strict';
/**
 * test/fixtures/store-paid-job-vectors.json: a paid store order is a job, not a quote.
 *   `comes`: KhaytWebstoreOrder.comesInAsJob(payload, order, { settings, clients }) → want
 *   `files`: KhaytStoreOrderJob.fileAsJob(order, at, today) → want.filed, and the order's `want.order` after it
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
  return { why, order, at, today, want: { filed, owed: filed && !order.invoiceNumber, order: filed
    ? { ...order, status: 'pending', quoteAcceptedAt: today, statusHistory: [...(order.statusHistory || []), { status: 'pending', at }] } : order } }; };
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
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'store-paid-job-vectors.json'), JSON.stringify({ comes, files }, null, 1) + '\n');
console.log(`${comes.length} payloads, ${files.length} jobs`);
