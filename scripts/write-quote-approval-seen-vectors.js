'use strict';
/**
 * Writes test/fixtures/quote-approval-seen-vectors.json: an approval from the quote page on the shop's own
 * Wi-Fi counts only for the price and currency the page showed (lib/lan-quote-page.js
 * applyQuoteApprovalToStore, `seen`). The answers are typed by hand; test/quote-approval-seen.test.js holds
 * the code to them.
 *
 *   node scripts/write-quote-approval-seen-vectors.js
 */
const fs = require('node:fs');
const path = require('node:path');
const sar = { settings: { currency: 'SAR' }, clients: [] };
const at = (price, more) => ({ id: 'Q', status: 'quote', price, ...more });
const cases = [
  { name: 'the price the page showed', order: at(100), seen: { price: 100, currency: 'SAR' }, shows: 'SAR', want: 'approved' },
  { name: 'raised since', order: at(200), seen: { price: 100, currency: 'SAR' }, shows: 'SAR', want: 'price_changed' },
  { name: 'raised by one halala', order: at(100.01), seen: { price: 100, currency: 'SAR' }, shows: 'SAR', want: 'price_changed' },
  { name: 'raised by one fils, in dinars', order: at(100.001, { currency: 'KWD' }), seen: { price: 100, currency: 'KWD' }, shows: 'KWD', want: 'price_changed' },
  { name: 'lowered since: still a yes', order: at(80), seen: { price: 100, currency: 'SAR' }, shows: 'SAR', want: 'approved' },
  { name: 'the same figure in another currency', order: at(100, { currency: 'USD' }), seen: { price: 100, currency: 'SAR' }, shows: 'USD', want: 'price_changed' },
  { name: 'lower, but in another currency', order: at(80, { currency: 'USD' }), seen: { price: 100, currency: 'SAR' }, shows: 'USD', want: 'price_changed' },
  { name: 'a foreign job at its own currency', order: at(100, { currency: 'USD' }), seen: { price: 100, currency: 'USD' }, shows: 'USD', want: 'approved' },
  { name: 'the customer\'s currency, when the job names none', order: at(100, { clientId: 'C' }), clients: [{ id: 'C', currency: 'EUR' }],
    seen: { price: 100, currency: 'EUR' }, shows: 'EUR', want: 'approved' },
  { name: 'no currency known anywhere: none is shown, none is compared', order: at(100), settings: {}, seen: { price: 100, currency: '' }, shows: '', want: 'approved' },
  { name: 'a page opened before this version says nothing: as before', order: at(200), seen: {}, shows: 'SAR', want: 'approved' },
  { name: 'the owner\'s own approval passes nothing', order: at(200), seen: null, shows: 'SAR', want: 'approved' },
  { name: 'a price that is not a number is not a price seen', order: at(200), seen: { price: '100', currency: 'SAR' }, shows: 'SAR', want: 'approved' },
  { name: 'already approved: said first, whatever the price', order: { ...at(200), status: 'pending' }, seen: { price: 100, currency: 'SAR' }, shows: 'SAR', want: 'cannot_approve' },
  { name: 'expired: said first', order: at(200, { quoteExpiresAt: '2026-12-01' }), seen: { price: 100, currency: 'SAR' }, shows: 'SAR', want: 'expired' },
].map(({ settings, clients, order, seen, shows, want, name }) => ({ name, store: { settings: settings || sar.settings, clients: clients || [], printLog: [order] }, seen, shows, want }));
if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'quote-approval-seen-vectors.json'),
    JSON.stringify({ now: '2026-12-24T12:00:00.000Z', cases }, null, 1) + '\n');
  console.log(cases.length + ' cases');
}
module.exports = { cases };
