'use strict';
/**
 * test/fixtures/zatca-reported-vectors.json: which jobs lib/zatca-qr.js reportedForeign lists (an invoice
 * sent to ZATCA with another currency's amounts as riyals). Expected values by hand.
 * Run: node scripts/write-zatca-reported-vectors.js
 */
const fs = require('fs');
const path = require('path');
const at = '2026-11-02T09:00:00.000Z';
const settings = { currency: 'SAR' };
const clients = [{ id: 'US', currency: 'USD' }];
const cases = [
  { why: 'accepted, the job in dollars', order: { id: 'J', currency: 'USD', zatcaSubmission: { status: 'accepted', at } }, want: { currency: 'USD', sure: true, at } },
  { why: 'accepted, only the customer in dollars', order: { id: 'J', clientId: 'US', zatcaSubmission: { status: 'accepted', at } }, want: { currency: 'USD', sure: true, at } },
  { why: 'no answer: it may have arrived', order: { id: 'J', currency: 'USD', zatcaSubmission: { status: 'error', at } }, want: { currency: 'USD', sure: false, at } },
  { why: 'accepted earlier, no answer to a later try', order: { id: 'J', currency: 'USD', zatcaSubmission: { status: 'error', at: '2026-11-03T09:00:00.000Z' } }, log: [{ orderId: 'J', status: 'accepted', at }], want: { currency: 'USD', sure: true, at } },
  { why: 'accepted earlier, a later try rejected', order: { id: 'J', currency: 'USD', zatcaSubmission: { status: 'rejected', at: '2026-11-03T09:00:00.000Z' } }, log: [{ orderId: 'J', status: 'accepted', at }], want: { currency: 'USD', sure: true, at } },
  { why: 'rejected: not reported', order: { id: 'J', currency: 'USD', zatcaSubmission: { status: 'rejected', at } }, log: [{ orderId: 'OTHER', status: 'accepted', at }], want: null },
  { why: 'in riyals', order: { id: 'J', zatcaSubmission: { status: 'accepted', at } }, want: null },
  { why: 'never sent', order: { id: 'J', currency: 'USD' }, want: null },
  { why: 'the shop has checked it', order: { id: 'J', currency: 'USD', zatcaSubmission: { status: 'accepted', at }, zatcaCurrencyCheckedAt: at }, want: null },
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'zatca-reported-vectors.json'),
  JSON.stringify({ note: 'Written by scripts/write-zatca-reported-vectors.js. Do not edit by hand.', settings, clients, cases }, null, 1) + '\n');
