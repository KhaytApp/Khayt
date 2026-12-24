'use strict';
/**
 * Writes test/fixtures/payment-captured-vectors.json: what a 'check' makes of the provider's answers
 * (lib/bnpl-requests.js plan, receivedOf). `result` is typed by hand from Tabby's and Tamara's public
 * API docs, never read from the module. Made-up ids and figures; no live call.
 *
 *   node scripts/write-payment-captured-vectors.js
 */
const fs = require('fs');
const path = require('path');
const sar = (amount) => ({ amount, currency: 'SAR' });
const tabby = (name, payment, result, more) => ({ name: 'Tabby: ' + name, args: { provider: 'tabby', id: 'pay-12345678', currency: 'SAR' },
  replies: [{ ok: true, status: 200, data: Object.assign({ amount: '375.00', currency: 'SAR' }, payment) }].concat(more || []), result });
const tamara = (name, order, result, more) => ({ name: 'Tamara: ' + name, args: { provider: 'tamara', id: 'ord-12345678', currency: 'SAR' },
  replies: [{ ok: true, status: 200, data: Object.assign({ total_amount: sar(375) }, order) }].concat(more || []), result });
const caps = (...a) => a.map((amount) => ({ amount }));
const paid = (remoteStatus, received, step) => Object.assign({ ok: true, state: 'paid', remoteStatus }, step ? { step } : {}, { received });
const closed = (remoteStatus) => ({ ok: true, state: 'closed', remoteStatus });
const open = (remoteStatus) => ({ ok: true, state: 'open', remoteStatus });

const cases = [
  tabby('all captured', { status: 'CLOSED', captures: caps('375.00') }, paid('CLOSED', sar(375))),
  tabby('closed after a part was captured', { status: 'CLOSED', captures: caps('100.10', '49.90'), refunds: [] }, paid('CLOSED', sar(150))),
  tabby('closed with nothing captured: cancelled, nothing came in', { status: 'CLOSED', captures: [], refunds: [] }, closed('CLOSED')),
  tabby('captured, then all of it refunded', { status: 'CLOSED', captures: caps('375.00'), refunds: caps('375.00') }, { ...closed('CLOSED'), refunded: true }),
  tabby('captured, then a part refunded: what is left', { status: 'CLOSED', captures: caps('375.00'), refunds: caps('75.00', '0.50') }, { ...paid('CLOSED', sar(299.5)), refunded: true }),
  tabby('closed, captures not listed: not known', { status: 'CLOSED' }, paid('CLOSED', null)),
  tabby('closed, a capture without a readable amount: not known', { status: 'CLOSED', captures: [{ amount: '100.00' }, {}] }, paid('CLOSED', null)),
  tabby('no currency beside it: the one the link asked in', { status: 'CLOSED', currency: undefined, captures: caps('375.00') }, paid('CLOSED', sar(375))),
  tabby('authorised, and Khayt captures all of it', { status: 'AUTHORIZED', captures: [] }, paid('CLOSED', sar(375), 'captured'), [{ ok: true, status: 200, data: { status: 'CLOSED' } }]),
  tabby('a part captured by hand, not closed yet: Khayt waits', { status: 'AUTHORIZED', captures: caps('100.00') }, { ...open('AUTHORIZED'), takenSoFar: sar(100) }),
  tabby('not paid yet', { status: 'CREATED' }, open('CREATED')),
  tamara('all captured', { status: 'fully_captured', captured_amount: sar(375), canceled_amount: sar(0), refunded_amount: sar(0) }, paid('fully_captured', sar(375))),
  tamara('all of what was left after a part was cancelled', { status: 'fully_captured', captured_amount: sar(300), canceled_amount: sar(75) }, paid('fully_captured', sar(300))),
  tamara('all captured, the amount not given: the total less what was cancelled', { status: 'fully_captured', canceled_amount: sar(75) }, paid('fully_captured', sar(300))),
  tamara('a part captured', { status: 'partially_captured', captured_amount: sar(100) }, paid('partially_captured', sar(100))),
  tamara('a part captured, not how much: not known', { status: 'partially_captured' }, paid('partially_captured', null)),
  tamara('a part refunded: not known', { status: 'partially_refunded', captured_amount: sar(375), refunded_amount: sar(75) }, paid('partially_refunded', null)),
  tamara('all refunded', { status: 'fully_refunded', captured_amount: sar(375), refunded_amount: sar(375) }, closed('fully_refunded')),
  tamara('authorised already: the order\'s total', { status: 'authorised', captured_amount: sar(0) }, paid('authorised', sar(375))),
  tamara('approved, and Khayt authorises it', { status: 'approved', captured_amount: sar(0) }, paid('authorised', sar(375), 'authorised'), [{ ok: true, status: 200, data: { status: 'authorised' } }]),
  tamara('cancelled', { status: 'canceled', canceled_amount: sar(375) }, closed('canceled')),
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'payment-captured-vectors.json'), JSON.stringify({
  note: 'Written by scripts/write-payment-captured-vectors.js. Do not edit by hand.', cases }, null, 2) + '\n');
