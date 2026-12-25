'use strict';
/**
 * Writes test/fixtures/portal-response-vectors.json: what a customer's answer on the cloud page means for
 * the job (lib/portal-owner.js responseFor) and the line that says it (responseLine). The answers are typed
 * by hand; test/portal-response-vectors.test.js holds the code to them.
 *
 *   node scripts/write-portal-response-vectors.js
 */
const fs = require('node:fs');
const path = require('node:path');
const quote = { status: 'quote' };
const item = (action, more) => ({ token: 'T', action, ...more });
const said = (response, more) => ({ found: true, response, paid: false, advance: false, stale: false, held: '', declinedNew: false, note: '', ...more });
const line = (key, tone, mark, paidNote) => ({ key: 'cloud.' + key, tone, mark, paidNote: paidNote === true });
// What the customer saw when they approved, against what the job asks for now. `ctx`: the shop.
const ctx = { settings: { currency: 'SAR' }, clients: [{ id: 'C', currency: 'USD' }], orders: [] };
const saw = (amount, code, currency) => item({ type: 'approve', at: 1, priceSeen: { amount, currency: currency === undefined ? code : currency, ...(code ? { code } : {}) } }, { actionStale: false });
const at = (price, more) => ({ id: 'J', status: 'quote', price, currency: 'SAR', ...more });
const moves = { want: said('approved', { advance: true }), line: line('portal_approved', 'live', '✓') };
const waits = { want: said('approved', { held: 'behind' }), line: line('portal_approved_behind', 'wait', '') };
const cases = [
  { name: 'approved: a quote moves on', item: item({ type: 'approve' }), order: quote,
    want: said('approved', { advance: true }), line: line('portal_approved', 'live', '✓') },
  { name: 'approved, and the job was already moved on', item: item({ type: 'approve' }), order: { status: 'pending' },
    want: said('approved'), line: line('portal_approved', 'live', '✓') },
  { name: 'approved, but the page still shows an earlier version of the job', item: item({ type: 'approve' }), order: { status: 'quote', portalRepublishOwed: true },
    want: said('approved', { held: 'behind' }), line: line('portal_approved_behind', 'wait', '') },
  { name: 'approved, and the cloud refused the newer version', item: item({ type: 'approve' }), order: { status: 'quote', portalRepublishGaveUp: true },
    want: said('approved', { held: 'gave_up' }), line: line('portal_approved_gave_up', 'wait', '') },
  { name: 'approved and already moved on, with an update owed: nothing is held', item: item({ type: 'approve' }), order: { status: 'pending', portalRepublishOwed: true },
    want: said('approved'), line: line('portal_approved', 'live', '✓') },
  { name: 'approved at an earlier price: the job stays a quote', item: item({ type: 'approve' }, { actionStale: true }), order: quote,
    want: said('approved', { stale: true }), line: line('portal_approved_earlier', 'wait', '') },
  { name: 'approved at an earlier price, with the deposit paid', item: item({ type: 'approve' }, { actionStale: true, payment: { status: 'paid' } }), order: quote,
    want: said('approved', { stale: true, paid: true }), line: line('portal_approved_earlier', 'wait', '', true) },
  { name: 'approved again after an earlier price: the new answer counts',
    item: item({ type: 'approve', previous: [{ type: 'approve', at: 1, amount: '100.00', currency: 'SAR' }] }, { actionStale: false }), order: quote,
    want: said('approved', { advance: true }), line: line('portal_approved', 'live', '✓') },
  { name: 'actionStale that is not true is not stale', item: item({ type: 'approve' }, { actionStale: 'true' }), order: quote,
    want: said('approved', { advance: true }), line: line('portal_approved', 'live', '✓') },
  { name: 'a lapsed approval in the newer shape: no action, and the answer beside it',
    item: item(null, { actionStale: true, lapsedAction: { type: 'approve', at: 1, note: '', quoteSig: 'q1', priceSeen: { amount: '100.00', currency: 'SAR', code: 'SAR' } } }), order: quote,
    want: said('approved', { stale: true }), line: line('portal_approved_earlier', 'wait', '') },
  { name: 'the newer shape without actionStale is a lapsed approval all the same',
    item: item(null, { lapsedAction: { type: 'approve' } }), order: quote,
    want: said('approved', { stale: true }), line: line('portal_approved_earlier', 'wait', '') },
  { name: 'a new answer stands before a lapsed one', item: item({ type: 'approve' }, { actionStale: false, lapsedAction: { type: 'approve' } }), order: quote,
    want: said('approved', { advance: true }), line: line('portal_approved', 'live', '✓') },
  { name: 'approved, while the price is still to be set: never moved on', item: item({ type: 'approve' }, { actionStale: false }), order: { status: 'quote', price: 0, priceToSet: true, parts: [] },
    want: said('approved', { held: 'unpriced' }), line: line('portal_approved_unpriced', 'wait', '') },
  { name: 'a lapsed approval, while the price is still to be set: there is no new price to answer',
    item: item(null, { actionStale: true, lapsedAction: { type: 'approve' } }), order: { status: 'quote', price: 0, priceToSet: true, parts: [] },
    want: said('approved', { stale: true, held: 'unpriced' }), line: line('portal_approved_unpriced', 'wait', '') },
  { name: 'the price to be set is said before the page being behind', item: item({ type: 'approve' }), order: { status: 'quote', price: 0, priceToSet: true, parts: [], portalRepublishOwed: true },
    want: said('approved', { held: 'unpriced' }), line: line('portal_approved_unpriced', 'wait', '') },
  { name: 'approved an earlier price, then declined the new one', item: item({ type: 'reject', note: 'Too much', previous: [{ type: 'approve', at: 1, amount: '100.00', currency: 'SAR' }] }, { actionStale: false }), order: quote,
    want: said('declined', { declinedNew: true, note: 'Too much' }), line: line('portal_declined_new', 'late', '✗') },
  { name: 'and that decline is itself of an earlier version now', item: item({ type: 'reject', previous: [{ type: 'approve' }] }, { actionStale: true }), order: quote,
    want: said('declined', { stale: true }), line: line('portal_declined_earlier', 'wait', '') },
  { name: 'declined twice: an ordinary decline', item: item({ type: 'reject', previous: [{ type: 'reject' }, { type: 'approve' }] }), order: quote,
    want: said('declined'), line: line('portal_declined', 'late', '✗') },
  { name: 'declined, with a note', item: item({ type: 'reject', note: 'Too much' }), order: quote,
    want: said('declined', { note: 'Too much' }), line: line('portal_declined', 'late', '✗') },
  { name: 'declined, by the older word', item: item({ type: 'decline' }), order: quote,
    want: said('declined'), line: line('portal_declined', 'late', '✗') },
  { name: 'declined an earlier version', item: item({ type: 'reject' }, { actionStale: true }), order: quote,
    want: said('declined', { stale: true }), line: line('portal_declined_earlier', 'wait', '') },
  { name: 'no answer yet: nothing is stale', item: item(null, { actionStale: true }), order: quote,
    want: said('none'), line: line('portal_no_response', 'muted', '') },
  { name: 'no answer, deposit paid', item: item(null, { payment: { status: 'paid' } }), order: quote,
    want: said('none', { paid: true }), line: line('portal_deposit_paid', 'live', '✓') },
  { name: 'saw 100, the job is 150 and its page has not caught up, with no mark on the job', item: saw('100.00', 'SAR'), order: at(150), ctx, ...waits },
  { name: 'saw 100, the job is 100', item: saw('100.00', 'SAR'), order: at(100), ctx, ...moves },
  { name: 'approved at 0 with the 0 confirmed: nothing was held back from them', item: saw('0.00', 'SAR'), order: at(0), ctx, ...moves },
  { name: 'saw 100, the job is 150 and the cloud refused the new page: it is not on its way', item: saw('100.00', 'SAR'), order: at(150, { portalRepublishGaveUp: true }), ctx,
    want: said('approved', { held: 'gave_up' }), line: line('portal_approved_gave_up', 'wait', '') },
  { name: 'saw 100, the job is 90', item: saw('100.00', 'SAR'), order: at(90), ctx, ...moves },
  { name: 'saw 1,250.00 written with a separator', item: saw('1,250.00', 'SAR'), order: at(1250), ctx, ...moves },
  { name: 'a comma that does not part thousands ("1,50"): not known, so held', item: saw('1,50', 'SAR'), order: at(100), ctx, ...waits },
  { name: 'the page they saw had no amount, and the job has a price', item: saw(null, 'SAR'), order: at(100), ctx, ...waits },
  { name: 'saw 100 riyals, the job is 90 dollars', item: saw('100.00', 'SAR'), order: at(90, { currency: 'USD' }), ctx, ...waits },
  { name: 'the job is in its customer\'s currency, and so was the page', item: saw('100.00', 'USD', '$'), order: at(100, { currency: undefined, clientId: 'C' }), ctx, ...moves },
  { name: 'the code is compared whatever its case', item: saw('100.00', 'sar'), order: at(100), ctx, ...moves },
  { name: 'the customer saw the price with tax: 115 for a job of 100', item: saw('115.00', 'SAR'), order: at(100), ctx: { ...ctx, settings: { currency: 'SAR', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } } }, ...moves },
  { name: 'saw 100, and tax on top makes it more', item: saw('100.00', 'SAR'), order: at(100), ctx: { ...ctx, settings: { currency: 'SAR', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } } }, ...waits },
  { name: 'thousandths of a dinar', item: saw('10.250', 'KWD'), order: at(10.251, { currency: 'KWD' }), ctx, ...waits },
  { name: 'a cloud from before priceSeen: as before', item: item({ type: 'approve' }), order: at(150), ctx, ...moves },
  { name: 'already moved on: nothing is held, whatever was seen', item: saw('100.00', 'SAR'), order: at(150, { status: 'pending' }), ctx,
    want: said('approved'), line: line('portal_approved', 'live', '✓') },
  { name: 'another link', item: { token: 'OTHER', action: { type: 'approve' } }, order: quote,
    want: { found: false, response: 'none', paid: false, advance: false, stale: false }, line: line('portal_no_response', 'muted', '') },
];
if (require.main === module) {
  const out = path.join(__dirname, '..', 'test', 'fixtures', 'portal-response-vectors.json');
  fs.writeFileSync(out, JSON.stringify({ token: 'T', cases }, null, 1) + '\n');
  console.log(cases.length + ' cases');
}
module.exports = { cases };
