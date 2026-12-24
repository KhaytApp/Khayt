'use strict';
/**
 * Writes test/fixtures/payment-link-notice-vectors.json: lib/bnpl-confirm.js linkNotices and noteCheck.
 * `want` is typed by hand (Dev Hub's decisions, Dec 24), never read from the module. Made-up figures.
 *
 *   node scripts/write-payment-link-notice-vectors.js
 */
const fs = require('fs');
const path = require('path');
const sar = (amount) => ({ amount, currency: 'SAR' });
const NOW = '2026-12-24T09:00:00.000Z';
const OLD = '2026-11-10T09:00:00.000Z', NEW = '2026-12-20T09:00:00.000Z';
const link = (x) => ({ provider: 'tabby', id: 'L1', amount: 375, currency: 'SAR', createdAt: NEW, state: 'open', ...x });
const booked = (got, x) => link({ state: 'paid', remoteStatus: 'CLOSED', recordedAt: '2026-12-21', recordedAmount: got, received: sar(got), ...x });
const job = (links, x) => ({ id: 'J', status: 'pending', price: 375, paidAmount: 0, currency: 'SAR', bnplLinks: links, ...x });
const old = (x) => link({ createdAt: OLD, ...x });
const n = (kind, amount) => [{ id: 'L1', kind, amount, asked: 375, currency: 'SAR' }];
const CASES = [
  ['a part captured by hand, still open', job([link({ remoteStatus: 'AUTHORIZED', takenByHand: sar(100) })]), n('by_hand', 100)],
  ['the same, taken care of', job([link({ remoteStatus: 'AUTHORIZED', takenByHand: sar(100), notedFor: 'by_hand' })]), []],
  ['open, nothing captured', job([link({ remoteStatus: 'AUTHORIZED' })]), []],
  ['a part booked', job([booked(100)], { paidAmount: 100 }), n('part', 100)],
  ['a part booked, its hand-captured notice taken care of before', job([booked(100, { notedFor: 'by_hand' })], { paidAmount: 100 }), n('part', 100)],
  ['a part booked, the rest paid another way since', job([booked(100)], { paidAmount: 375 }), []],
  ['all of it booked', job([booked(375)], { paidAmount: 375 }), []],
  ['all of it booked, the price raised since', job([booked(375)], { price: 500, paidAmount: 375 }), []],
  ['what is left after a refund', job([booked(299.5, { refunded: true })], { paidAmount: 299.5 }), n('refund', 299.5)],
  ['a part held, not booked: its own notice', job([booked(100, { unapplied: true, recordedAmount: 0 })]), []],
  ['booked by a Khayt that kept no amount: not known', job([link({ state: 'paid', recordedAt: '2026-12-21' })], { paidAmount: 100 }), []],
  ['30 days, never opened', job([old({ remoteStatus: 'CREATED' })]), []],
  ['30 days, Tamara: never opened', job([old({ provider: 'tamara', remoteStatus: 'new' })]), []],
  ['30 days, authorised', job([old({ remoteStatus: 'AUTHORIZED' })]), n('unfinished', null)],
  ['30 days, a part captured by hand and never closed', job([old({ remoteStatus: 'AUTHORIZED', takenByHand: sar(100) })]), n('unfinished', null)],
  ['30 days, Tamara approved', job([old({ provider: 'tamara', remoteStatus: 'approved' })]), n('unfinished', null)],
  ['30 days, Tamara updated', job([old({ provider: 'tamara', remoteStatus: 'updated' })]), n('unfinished', null)],
  ['30 days, no check ever succeeded', job([old()]), n('unfinished', null)],
  ['30 days, the last check failed', job([old({ remoteStatus: 'CREATED', checkFailedAt: '2026-12-09T09:00:00.000Z' })]), n('unfinished', null)],
  ['a failed check inside the 30 days', job([link({ checkFailedAt: NEW })]), []],
  ['30 days, the job is paid', job([old({ remoteStatus: 'AUTHORIZED' })], { paidAmount: 375 }), []],
  ['30 days, the job is cancelled', job([old({ remoteStatus: 'AUTHORIZED' })], { status: 'cancelled' }), []],
  ['30 days, the invoice is voided', job([old({ remoteStatus: 'AUTHORIZED' })], { voidedAt: '2026-12-01' }), []],
  ['30 days, a newer link was paid', job([old({ remoteStatus: 'AUTHORIZED' }), booked(375, { id: 'L2' })], { price: 500, paidAmount: 375 }), []],
  ['30 days, an older link was paid', job([booked(375, { id: 'L0', createdAt: '2026-11-01T09:00:00.000Z' }), old({ remoteStatus: 'AUTHORIZED' })], { price: 500, paidAmount: 375 }), n('unfinished', null)],
  ['30 days, taken care of', job([old({ remoteStatus: 'AUTHORIZED', notedFor: 'unfinished' })]), []],
  ['closed by the provider', job([old({ state: 'closed', remoteStatus: 'EXPIRED' })]), []],
  ['no date: not known how old', job([link({ createdAt: '', remoteStatus: 'AUTHORIZED' })]), []],
  ['another service', job([old({ provider: 'stripe', remoteStatus: 'AUTHORIZED' })]), []],
  ['no links', job([]), []],
];
const CHECKS = [
  ['a first failure is kept', {}, { ok: false }, true, { checkFailedAt: NOW }],
  ['a second failure keeps the first time', { checkFailedAt: NEW }, { ok: false }, false, { checkFailedAt: NEW }],
  ['a check that succeeds', { checkFailedAt: NEW }, { ok: true, state: 'open' }, true, {}],
  ['nothing new', {}, { ok: true, state: 'open' }, false, {}],
  ['a part captured by hand', {}, { ok: true, state: 'open', takenSoFar: sar(100) }, true, { takenByHand: sar(100) }],
  ['more captured by hand', { takenByHand: sar(100) }, { ok: true, state: 'open', takenSoFar: sar(150) }, true, { takenByHand: sar(150) }],
  ['captured, not how much', {}, { ok: true, state: 'open', takenSoFar: null }, false, {}],
  ['closed by Tabby, a part given back', { takenByHand: sar(100) }, { ok: true, state: 'paid', refunded: true }, true, { refunded: true }],
];
fs.writeFileSync(path.join(__dirname, '../test/fixtures/payment-link-notice-vectors.json'), JSON.stringify({
  about: 'lib/bnpl-confirm.js. cases: linkNotices(job, { settings, now }) as [{ id, kind, amount, asked, currency }]. checks: noteCheck(link, answer, now): `changed` and the link after. Written by scripts/write-payment-link-notice-vectors.js; do not edit by hand.',
  now: NOW, settings: { currency: 'SAR' },
  cases: CASES.map(([why, j, want]) => ({ why, job: j, want })),
  checks: CHECKS.map(([why, l, answer, changed, want]) => ({ why, link: l, answer, changed, want })),
}, null, 1) + '\n');
