#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/quote-contact-match-vectors.json FROM the shared rule (#2961): who a typed
 * request LOOKS LIKE, and what the shop's Link / Keep separate may do with the customer the import
 * made. lib/webstore-order.js (contactSuggestionOf, madeCustomerUntouched, madeForPending,
 * madeClientRemovable, phoneKey) and lib/quote-followup.js (contactSuggestionPending) are the
 * reference; the Mac writes the same rule in Swift and proves it against this file (Turki, Dec 4:
 * no new JS on the Mac). test/quote-contact-match-vectors.test.js fails if the two drift.
 *
 *   node scripts/write-quote-contact-match-vectors.js            write the file
 *   node scripts/write-quote-contact-match-vectors.js --check    exit 1 if it is out of date
 *
 * SYNTHETIC data only (the repository is public): example.com addresses, 0500000xxx numbers.
 */
const fs = require('fs');
const path = require('path');
const W = require('../lib/webstore-order.js');
const F = require('../lib/quote-followup.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'quote-contact-match-vectors.json');

const A = { id: 'C-A', name: 'Test Customer A', email: 'customer.a@example.com', phone: '+966500000001' };
const B = { id: 'C-B', name: 'Test Customer B', email: 'customer.b@example.com', phone: '+966500000002' };
const H = { id: 'C-H', nameEn: 'Household Member', email: '', phone: '+966500000009' };
const BOOK = [A, B, H];

const phoneKeyCases = [
  ['international with spaces', '+966 50 000 0001'],
  ['local Saudi mobile', '0500000001'],
  ['digits with country code', '966500000001'],
  ['not a phone', 'call me'],
  ['empty', ''],
];

const suggestionCases = [
  ['email AND phone of one customer: both, preselected', { email: 'Customer.A@Example.com', phone: '0500000001' }],
  ['email only matches: email, not preselected', { email: 'customer.a@example.com', phone: '0500000077' }],
  ['phone only matches: phone, not preselected (a household may share it)', { email: 'someone.new@example.com', phone: '+966 50 000 0009' }],
  ['email names A, phone names B: email wins (an address is one person\'s)', { email: 'customer.a@example.com', phone: '0500000002' }],
  ['a name alone never matches', { name: 'Test Customer A' }],
  ['looks like nobody: null', { email: 'stranger@example.com', phone: '0500000099' }],
  ['a store order is never asked about (platform source): null', { source: 'salla', email: 'customer.a@example.com', phone: '0500000001' }],
  ['a store order by scoped ref: null', { ref: 'zid:#1042', email: 'customer.a@example.com' }],
  ['the contact field read as an email', { contact: 'customer.b@example.com' }],
  ['the contact field read as a phone', { contact: '0500000002' }],
];

const madeAs = { name: 'Walk In', email: 'walk.in@example.com', phone: '+966500000050' };
const untouchedCases = [
  ['exactly as made (id, rev, updatedAt aside): untouched', Object.assign({ id: 'M1', rev: 3, updatedAt: '2026-12-01T10:00:00.000Z' }, madeAs), madeAs],
  ['a note added since: not untouched', Object.assign({ id: 'M1', note: 'prefers PETG' }, madeAs), madeAs],
  ['a field changed: not untouched', Object.assign({ id: 'M1' }, madeAs, { phone: '+966500000051' }), madeAs],
  ['a field from madeAs missing now: not untouched', { id: 'M1', name: 'Walk In', email: 'walk.in@example.com' }, madeAs],
  ['no madeAs to compare: not untouched', Object.assign({ id: 'M1' }, madeAs), null],
];

const made = Object.assign({ id: 'M1' }, madeAs);
const pendingJob = (over) => Object.assign({ id: 'J1', clientId: 'M1', contactSuggestion: { clientId: 'C-A', madeClientId: 'M1', madeAs } }, over || {});
const pendingCases = [
  ['a suggestion naming a customer still in the book, not yet linked: pending', pendingJob(), BOOK.concat([made])],
  ['already linked to the suggested customer: not pending', pendingJob({ clientId: 'C-A' }), BOOK.concat([made])],
  ['the suggested customer is gone from the book: not pending', pendingJob({ contactSuggestion: { clientId: 'C-GONE', madeClientId: 'M1', madeAs } }), BOOK.concat([made])],
  ['no suggestion: not pending', { id: 'J2', clientId: 'C-A' }, BOOK],
];

const storeWith = (jobs, extra) => Object.assign({ clients: BOOK.concat([made]), printLog: jobs }, extra || {});
const madeForCases = [
  ['the same requester again (same email and phone): reuse the made customer', { email: 'walk.in@example.com', phone: '0500000050' }, storeWith([pendingJob()])],
  ['the same phone but a different email: a different person, no reuse', { email: 'other.person@example.com', phone: '0500000050' }, storeWith([pendingJob()])],
  ['phone only, while the made customer has an email: no reuse', { phone: '0500000050' }, storeWith([pendingJob()])],
  ['the suggestion was answered (job linked): no reuse', { email: 'walk.in@example.com', phone: '0500000050' }, storeWith([pendingJob({ clientId: 'C-A' })])],
  ['no contact given: null', { name: 'Walk In' }, storeWith([pendingJob()])],
];

const removableCases = [
  ['untouched and used by nothing else: ok', storeWith([]), pendingJob()],
  ['another job is on the made customer: used', storeWith([{ id: 'J9', clientId: 'M1' }]), pendingJob()],
  ['edited since the import: edited', Object.assign(storeWith([]), { clients: BOOK.concat([Object.assign({ note: 'x' }, made)]) }), pendingJob()],
  ['the made customer is gone: gone', Object.assign(storeWith([]), { clients: BOOK }), pendingJob()],
  ['no made customer on the job: none', storeWith([]), { id: 'J3', clientId: 'C-A' }],
];

function build() {
  return {
    about: 'Generated by scripts/write-quote-contact-match-vectors.js from lib/webstore-order.js and lib/quote-followup.js (the reference). '
      + 'Do not edit by hand. Synthetic data only. Sections: phoneKey (phone → digits key; "" when not a phone), contactSuggestionOf '
      + '(payload + clients → { clientId, name, matched, preselect } or null; a name alone never matches; email wins over phone; a store '
      + 'order is never asked about), madeCustomerUntouched (made customer vs madeAs; id/rev/updatedAt aside), contactSuggestionPending '
      + '(job + clients), madeForPending (payload + { clients, printLog } → { clientId, madeAs } or null), madeClientRemovable '
      + '({ clients, printLog, … } + job → { ok, reason }).',
    clients: BOOK,
    phoneKey: phoneKeyCases.map(([name, input]) => ({ name, input, expect: W.phoneKey(input) })),
    contactSuggestionOf: suggestionCases.map(([name, payload]) => ({ name, payload, expect: W.contactSuggestionOf(payload, BOOK) })),
    madeCustomerUntouched: untouchedCases.map(([name, m, as]) => ({ name, made: m, madeAs: as, expect: W.madeCustomerUntouched(m, as) })),
    contactSuggestionPending: pendingCases.map(([name, job, clients]) => ({ name, job, clients, expect: F.contactSuggestionPending(job, clients) })),
    madeForPending: madeForCases.map(([name, payload, store]) => ({ name, payload, store, expect: W.madeForPending(payload, store) })),
    madeClientRemovable: removableCases.map(([name, store, job]) => ({ name, store, job, expect: W.madeClientRemovable(store, job) })),
  };
}

if (require.main === module) {
  const text = JSON.stringify(build(), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (now !== text) { console.error('test/fixtures/quote-contact-match-vectors.json is out of date: node scripts/write-quote-contact-match-vectors.js'); process.exit(1); }
    console.log('quote-contact-match vectors up to date');
  } else {
    fs.writeFileSync(OUT, text);
    const d = build();
    console.log('wrote', path.relative(process.cwd(), OUT), ['phoneKey', 'contactSuggestionOf', 'madeCustomerUntouched', 'contactSuggestionPending', 'madeForPending', 'madeClientRemovable'].map((k) => `${k} ${d[k].length}`).join(', '));
  }
}

module.exports = { build, OUT };
