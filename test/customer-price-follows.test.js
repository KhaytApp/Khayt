'use strict';
/** What a customer sees of a job whose price nobody has set: that it will follow, never a 0, an Approve or a payment. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
for (const m of ['tax', 'currencies', 'order-money', 'order-payment', 'part-from-print-file']) require(`../lib/${m}.js`);
const Q = require('../lib/lan-quote-page.js');
const P = require('../lib/portal-refresh.js');

const waiting = (over = {}) => ({ id: 'QUO-1', status: 'quote', project: 'Lamps', price: 0, priceToSet: true, quoteApprovalToken: 't',
  parts: [{ id: 'a', name: 'Secret bracket', qty: 1, printWeight: 50, printTime: 3 }], ...over });
const page = (order, more = {}) => Q.renderLanQuoteApprovalPage({ order, shopName: 'Shop', approvePath: '/order/QUO-1/approve', approvalToken: 't', currencyLabel: 'SAR', ...more });

test('the quote page: no total and no Approve, only that the price will follow', () => {
  const html = page(waiting());
  assert.ok(html.includes('The price will follow. You can approve the quote once it has a price.'));
  assert.doesNotMatch(html, /approveBtn|Approve Quote|>Total<|0 SAR|filament|part cost|no known/i);
});

test('in the nine languages, Arabic from the right, any other in English', () => {
  assert.deepEqual(Object.keys(Q.PRICE_FOLLOWS).sort(), ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']);
  for (const [lang, text] of Object.entries(Q.PRICE_FOLLOWS)) {
    const html = page(waiting(), { lang });
    assert.ok(html.includes(`<p class="note" lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">${text}</p>`), lang);
  }
  for (const lang of ['xx', 'toString', '"><b>', null]) assert.ok(page(waiting(), { lang }).includes(Q.PRICE_FOLLOWS.en));
});

test('expired and approved keep their own sentence, without a total of 0', () => {
  for (const [state, says] of [[{ expired: true }, 'This quote has expired'], [{ alreadyApproved: true }, 'Quote approved']]) {
    const html = page(waiting(), state);
    assert.ok(html.includes(says));
    assert.doesNotMatch(html, />Total<|approveBtn/);
  }
});

test('a price, a free job included, shows as before', () => {
  for (const [order, total] of [[waiting({ price: 90, priceToSet: undefined }), '90 SAR'], [waiting({ priceToSet: undefined }), '0 SAR']]) {
    const html = page(order);
    assert.ok(html.includes(`<td>Total</td><td style="text-align:right;">${total}</td>`) && html.includes('id="approveBtn"'));
  }
});

const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [], today: '2026-12-24', shopName: 'Shop' };
const PAY = 'https://pay.example/x';

test('the portal: an unpriced quote with a deposit says so and asks for nothing', () => {
  const sent = P.payloadFor(waiting({ cloudDeposit: 50, cloudPayUrl: PAY }), ctx);
  assert.equal(sent.payload.priceToSet, true);
  for (const k of ['amount', 'depositAmount', 'payUrl', 'balanceDue']) assert.equal(k in sent.payload, false, k);
  assert.equal('due' in sent, false);
  assert.equal(sent.payload.paid, false, 'and nobody has paid it');
  const job = P.payloadFor(waiting({ status: 'pending', cloudPayUrl: PAY }), ctx);
  assert.deepEqual([job.payload.priceToSet, 'payUrl' in job.payload, 'due' in job], [true, false, false]);
});

test('the portal: a free job, and a priced quote with a deposit, have no mark', () => {
  const free = P.payloadFor(waiting({ priceToSet: undefined, priceSource: 'override', priceOverride: 0 }), ctx);
  assert.equal('priceToSet' in free.payload, false);
  const priced = P.payloadFor(waiting({ price: 200, priceToSet: undefined, cloudDeposit: 50, cloudPayUrl: PAY }), ctx);
  assert.equal('priceToSet' in priced.payload, false);
  assert.deepEqual([priced.payload.amount, priced.payload.depositAmount, priced.payload.payUrl], ['200.00', '50.00', PAY]);
  assert.deepEqual(priced.due, { kind: 'deposit', minor: 5000, code: 'SAR' });
});
