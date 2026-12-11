#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the stamp a job's FIRST invoice number brings (lib/order-new.js stampNewlyIssued,
 * takeIssueStamp; #3251 review). What an invoice says about its issue (invoiceBuyer, invoiceType,
 * invoiceTax, invoiceTaxHeld) is only ever right on a numbered job: every stamper numbers first. A
 * stamp on an unnumbered job is early (#2930's Subscriptions window stamped the newest job, quotes
 * included), and stamp-once froze it at the issue: the invoice kept an empty buyer, the old rate and
 * the old seller. So a first number drops it and stamps fresh; a job already numbered keeps its own.
 *
 * Each case: a job as it stands, the book's customers, the settings of the day, one `op`
 *   ensure    ensureInvoiceNumber (every path that gives a first number on approval)
 *   renumber  renumber (a first number given by Renumber)
 *   take      takeIssueStamp: the window's copy taking main's answer (`fields`)
 * and what the job carries after: its number, and the four issue fields (absent = null).
 *
 *   node scripts/write-issue-stamp-vectors.js          write test/fixtures/issue-stamp-vectors.json
 *   node scripts/write-issue-stamp-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/invoice-document.js');
for (const f of ['../lib/pricing.js', '../lib/calculator-cost.js', '../lib/working-week.js']) { try { require(f); } catch (_) { /* optional */ } }
const N = require('../lib/order-new.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'issue-stamp-vectors.json');

// Synthetic shop and buyer. THEN: the day the early stamp was made; NOW: the day the number is given.
const THEN = { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Old Name', addrEn: 'Riyadh', currency: 'SAR', enableZatca: true, invNumYear: 2026, invNumNext: 1 };
const NOW = Object.assign({}, THEN, { vatRate: 5, bizEn: 'New Name' });
const BUYER = { id: 'c1', nameEn: 'Buyer', vat: '311111111111113', cr: '1010' };
const D = require('../lib/invoice-document.js');
// The early stamp the Subscriptions window left, made with THEN and a customer that had no numbers yet.
const early = (job) => { D.stampInvoiceParty(job, { id: 'c1' }, THEN); return job; };
const quote = (extra) => Object.assign({ id: 'QUO-2026-0007', status: 'pending', quoteAcceptedAt: '2026-12-10', clientId: 'c1', price: 100 }, extra || {});

const CASES = [
  { name: 'early stamp on an accepted quote: its first number drops it and stamps the buyer, rate and seller of now',
    op: 'ensure', job: early(quote()), clients: [BUYER], settings: NOW },
  { name: 'early stamp, the customer not in the book: no buyer at all (never an empty one), the tax and kind of now',
    op: 'ensure', job: early(quote()), clients: [], settings: NOW },
  { name: 'early kind, ZATCA off by the time it is numbered: no kind',
    op: 'ensure', job: early(quote()), clients: [BUYER], settings: Object.assign({}, NOW, { enableZatca: false }) },
  { name: 'an early hold (settings were lost) with the settings back: stamped, the hold gone',
    op: 'ensure', job: quote({ invoiceTaxHeld: true }), clients: [BUYER], settings: NOW },
  { name: 'already numbered: nothing given, its stamp as issued',
    op: 'ensure', job: early(quote({ invoiceNum: 'INV-2026-0003', invoiceNumber: 'INV-2026-0003' })), clients: [BUYER], settings: NOW },
  { name: 'still a quote: no number owed, nothing touched',
    op: 'ensure', job: early(quote({ status: 'quote', quoteAcceptedAt: undefined })), clients: [BUYER], settings: NOW },
  { name: 'Renumber gives an accepted quote its first number: the early stamp dropped, stamped now',
    op: 'renumber', job: early(quote()), clients: [BUYER], settings: NOW },
  { name: 'Renumber on a numbered job: a new number, the stamp it was issued with kept',
    op: 'renumber', job: early(quote({ invoiceNum: 'INV-2026-0003', invoiceNumber: 'INV-2026-0003' })), clients: [BUYER], settings: NOW },
  { name: 'the window takes main\'s answer: main\'s stamp whole, a field main has not dropped',
    op: 'take', job: early(quote()), fields: (() => { const j = quote({ invoiceNum: 'INV-2026-0001', invoiceNumber: 'INV-2026-0001' }); N.stampNewlyIssued(j, NOW, []); return j; })() },
];

const ISSUE = N.ISSUE_STAMP_FIELDS;
const clone = (v) => JSON.parse(JSON.stringify(v));
const view = (job) => {
  const out = { invoiceNumber: job.invoiceNumber || null };
  for (const k of ISSUE) out[k] = job[k] === undefined ? null : job[k];
  return out;
};

function run(c) {
  const job = clone(c.job);
  const settings = clone(c.settings || NOW);
  if (c.op === 'ensure') N.ensureInvoiceNumber(job, settings, 2026, [], clone(c.clients));
  else if (c.op === 'renumber') N.renumber(job, settings, [], 2026, clone(c.clients));
  else if (c.op === 'take') N.takeIssueStamp(job, clone(c.fields));
  else throw new Error('unknown op ' + c.op);
  return view(job);
}

const vectors = CASES.map((c) => {
  const v = { name: c.name, op: c.op, job: clone(c.job) };
  if (c.op === 'take') v.fields = clone(c.fields);
  else { v.clients = clone(c.clients); v.settings = clone(c.settings); v.year = 2026; }
  v.expect = run(c);
  return v;
});

// The rule, said once more by hand, so a change to it is a change to these lines too.
const by = (n) => vectors.find((v) => v.name.startsWith(n)).expect;
const must = (ok, what) => { if (!ok) { console.error('issue-stamp vectors: ' + what); process.exit(1); } };
const first = by('early stamp on an accepted quote');
must(first.invoiceNumber === 'INV-2026-0001', 'a first number is given');
must(first.invoiceBuyer && first.invoiceBuyer.vat === '311111111111113' && first.invoiceBuyer.cr === '1010', 'the buyer of now');
must(first.invoiceTax && first.invoiceTax.rates[0].percent === 5 && first.invoiceTax.seller.bizEn === 'New Name', 'the rate and seller of now');
must(by('early stamp, the customer not in').invoiceBuyer === null, 'no empty buyer');
must(by('early kind, ZATCA off').invoiceType === null, 'no kind without ZATCA');
must(by('an early hold').invoiceTaxHeld === null && by('an early hold').invoiceTax, 'the hold released');
const kept = by('already numbered');
must(kept.invoiceTax.rates[0].percent === 15 && kept.invoiceTax.seller.bizEn === 'Old Name', 'a numbered job keeps its stamp');
must(by('Renumber on a numbered').invoiceTax.rates[0].percent === 15, 'renumber keeps an issued stamp');
must(by('Renumber gives').invoiceTax.rates[0].percent === 5, 'renumber stamps a first number fresh');
must(by('the window takes').invoiceBuyer === null && by('the window takes').invoiceTax.rates[0].percent === 5, 'the window takes main whole');

const text = JSON.stringify({
  about: 'A first invoice number drops an early issue stamp and stamps fresh; a numbered job keeps its own (lib/order-new.js stampNewlyIssued, takeIssueStamp, #3251 review). Regenerate with scripts/write-issue-stamp-vectors.js.',
  fields: ISSUE,
  vectors,
}, null, 1) + '\n';

if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('issue-stamp vectors: test/fixtures/issue-stamp-vectors.json is not what the rule says; run scripts/write-issue-stamp-vectors.js'); process.exit(1); }
  console.log('issue-stamp vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + vectors.length + ' vectors');
}
