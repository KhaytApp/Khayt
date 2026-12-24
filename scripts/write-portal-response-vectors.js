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
const said = (response, more) => ({ found: true, response, paid: false, advance: false, stale: false, note: '', ...more });
const line = (key, tone, mark, paidNote) => ({ key: 'cloud.' + key, tone, mark, paidNote: paidNote === true });
const cases = [
  { name: 'approved: a quote moves on', item: item({ type: 'approve' }), order: quote,
    want: said('approved', { advance: true }), line: line('portal_approved', 'live', '✓') },
  { name: 'approved, and the job was already moved on', item: item({ type: 'approve' }), order: { status: 'pending' },
    want: said('approved'), line: line('portal_approved', 'live', '✓') },
  { name: 'approved, but the page still shows an earlier version of the job', item: item({ type: 'approve' }), order: { status: 'quote', portalRepublishOwed: true },
    want: said('approved'), line: line('portal_approved', 'live', '✓') },
  { name: 'approved, and the cloud refused the newer version', item: item({ type: 'approve' }), order: { status: 'quote', portalRepublishGaveUp: true },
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
  { name: 'another link', item: { token: 'OTHER', action: { type: 'approve' } }, order: quote,
    want: { found: false, response: 'none', paid: false, advance: false, stale: false }, line: line('portal_no_response', 'muted', '') },
];
if (require.main === module) {
  const out = path.join(__dirname, '..', 'test', 'fixtures', 'portal-response-vectors.json');
  fs.writeFileSync(out, JSON.stringify({ token: 'T', cases }, null, 1) + '\n');
  console.log(cases.length + ' cases');
}
module.exports = { cases };
