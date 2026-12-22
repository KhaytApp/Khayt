'use strict';
/**
 * A credit note keeps how it was ISSUED (Dev Hub, Dec 3; split off the job page's Invoice block so
 * the Mac's "Print again", #2954, can use it): lib/invoice-reversal.js creditNote records a snapshot
 * of whom and what the paper said, and creditNoteHtml prefers it, so a reprint is the note as issued,
 * never re-derived from the job and the customer as they are later.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/invoice-reversal');

test('a credit note keeps how it was issued (strings only, known keys only)', () => {
  const order = { id: 'J1', price: 680, project: 'Desk organiser' };
  const out = R.creditNote(order, { amount: 100, reason: 'one cup cracked', now: '2026-12-02T10:00:00.000Z', id: 'CN-a',
    issued: { clientName: 'Sara Example', invoiceNumber: 'INV-2026-0031', jobRef: 'JOB-31', currencySymbol: 'SAR', titleKey: 'doc.simplified_tax_credit_note', project: 'Desk organiser', evil: 'x', clientSub: 42 } });
  assert.equal(out.ok, true);
  assert.deepEqual(out.note.issued, { clientName: 'Sara Example', invoiceNumber: 'INV-2026-0031', jobRef: 'JOB-31', currencySymbol: 'SAR', titleKey: 'doc.simplified_tax_credit_note', project: 'Desk organiser' });
  const bare = R.creditNote(order, { amount: 10, now: '2026-12-03T10:00:00.000Z', id: 'CN-b' });
  assert.equal(bare.note.issued, undefined, 'no snapshot given: none kept');
});

test('Print again prints the note AS ISSUED: renamed customer, new invoice number, a new job name and ZATCA switched off later change nothing', () => {
  const order = { id: 'J1', price: 680, project: 'Desk organiser', jobNumber: 'JOB-31', invoiceType: 'simplified' };
  const issuedCtx = { settings: { enableZatca: true }, clientName: 'Sara Example', invoiceNumber: 'INV-2026-0031', jobRef: 'JOB-31', currencySymbol: 'SAR' };
  const { note } = R.creditNote(order, { amount: 100, reason: 'one cup cracked', now: '2026-12-02T10:00:00.000Z', id: 'CN-a',
    issued: { clientName: 'Sara Example', invoiceNumber: 'INV-2026-0031', jobRef: 'JOB-31', currencySymbol: 'SAR', titleKey: 'doc.simplified_tax_credit_note', project: 'Desk organiser' } });
  const atIssue = R.creditNoteHtml(order, note, issuedCtx).html;
  // Later: the customer renamed, the job renamed and renumbered, ZATCA off, another currency.
  order.project = 'Something else';
  const later = { settings: { enableZatca: false }, clientName: 'Renamed Customer', invoiceNumber: 'INV-2027-0001', jobRef: 'JOB-99', currencySymbol: 'USD' };
  const again = R.creditNoteHtml(order, note, later).html;
  assert.equal(again, atIssue, 'byte-identical to the paper issued');
  assert.match(again, /Sara Example/); assert.doesNotMatch(again, /Renamed Customer|INV-2027|USD|Something else/);
  assert.match(again, /doc\.simplified_tax_credit_note/, 'the title it was issued under');
  assert.match(again, /2026-12-02/, 'its own date (no "today" passed)');
});

test('the snapshot is data: its currency symbol is escaped, and only a credit note title is honoured', () => {
  const order = { id: 'J1', price: 50 };
  const note = { id: 'CN-x', amount: 5, issuedAt: '2026-12-02', issued: { currencySymbol: '<img src=x onerror=alert(1)>', titleKey: 'iu.owed.section', clientName: '<b>x</b>' } };
  const html = R.creditNoteHtml(order, note, { settings: {} }).html;
  assert.doesNotMatch(html, /<img|<b>x/, 'nothing from the snapshot reaches the page unescaped');
  assert.match(html, /doc\.credit_note/, 'an unknown title key falls back to the credit note title');
  // An older note with no snapshot still prints with the host's values.
  const old = R.creditNoteHtml(order, { id: 'CN-o', amount: 5, issuedAt: '2026-11-01' }, { clientName: 'Now Customer', currencySymbol: 'SAR' }).html;
  assert.match(old, /Now Customer/);
});

test('the desktop writes the snapshot when it issues a note, and prints from it', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer/invoicing.js'), 'utf8');
  const fn = src.slice(src.indexOf('function creditNoteIssuedNow('), src.indexOf('function generateDeliveryNote('));
  assert.match(fn, /const issued = creditNoteIssuedNow\(order, S, R, linkedClient\);/);
  assert.match(fn, /return \{[\s\S]*clientName:[\s\S]*clientSub:[\s\S]*invoiceNumber:[\s\S]*jobRef:[\s\S]*currencySymbol: String\(orderCurrencySymbol\(order\) \|\| ''\),[\s\S]*titleKey: R\.creditNoteTitleKey\(order, settings\),[\s\S]*project:/);
  assert.match(fn, /R\.creditNote\(order, \{[^}]*\bissued,/, 'the snapshot goes onto the note');
  assert.match(fn, /currencySymbol: escapeHtml\(issued\.currencySymbol\)/, 'the first print reads the same snapshot, escaped once');
});

test('creditNoteTitleKey: Credit Note, or under ZATCA the tax kind of the invoice it reverses', () => {
  const R = require('../lib/invoice-reversal.js');
  assert.equal(R.creditNoteTitleKey({}, {}), 'doc.credit_note');
  assert.equal(R.creditNoteTitleKey({}, { enableZatca: true }), 'doc.simplified_tax_credit_note');
  assert.equal(R.creditNoteTitleKey({ invoiceType: 'standard' }, { enableZatca: true }), 'doc.tax_credit_note');
});

// ── #2977 read (Dec 4): the date, the language, the shop and the original date are the issued ones ──
require('../lib/invoice-language.js');   // the REAL language rule, so "byte-identical" means it

const i18nOf = (current) => ({ current, tIn: (l, k) => '{' + l + ':' + k + '}' });

function issueAt(order, settings, lang, extra) {
  return R.creditNote(order, { amount: 100, reason: 'cracked', now: '2026-12-02T10:00:00.000Z', id: 'CN-a',
    issued: Object.assign({ clientName: 'Sara Example', invoiceNumber: 'INV-2026-0031', jobRef: 'JOB-31', currencySymbol: 'SAR',
      titleKey: R.creditNoteTitleKey(order, settings), project: order.project, shopName: 'Atelier Example',
      invoiceDate: order.date, secondLang: R.creditNoteSecondLanguage(settings, lang) }, extra || {}) }).note;
}

test('HIGH: a host passing today (both do) still prints the note\'s OWN date on a reprint', () => {
  const order = { id: 'J1', price: 680, project: 'Desk organiser', date: '2026-11-20' };
  const settings = { enableZatca: true };
  const note = issueAt(order, settings, 'en');
  const atIssue = R.creditNoteHtml(order, note, { settings, i18n: i18nOf('en'), today: '2026-12-02', shopName: 'Atelier Example' }).html;
  const reprint = R.creditNoteHtml(order, note, { settings, i18n: i18nOf('en'), today: '2027-03-15', shopName: 'Atelier Example', reprint: true }).html;
  assert.match(reprint, /2026-12-02T10:00:00\.000Z/, 'the issue date');
  assert.doesNotMatch(reprint, /2027-03-15/, 'never the reprint date');
  assert.equal(reprint, atIssue, 'byte-identical, with today passed');
});

test('MED: issued bilingual under ZATCA, reprinted after ZATCA off and "single", a renamed shop and a new invoice date: the same paper', () => {
  const order = { id: 'J1', price: 680, project: 'Desk organiser', date: '2026-11-20', invoiceType: 'simplified' };
  const atSettings = { enableZatca: true, invoiceBilingual: 'auto' };
  assert.equal(R.creditNoteSecondLanguage(atSettings, 'en'), 'ar', 'ZATCA: Arabic second (the real rule)');
  const note = issueAt(order, atSettings, 'en');
  const atIssue = R.creditNoteHtml(order, note, { settings: atSettings, i18n: i18nOf('en'), today: '2026-12-02', shopName: 'Atelier Example' }).html;
  assert.match(atIssue, /\{ar:doc\.simplified_tax_credit_note\}/, 'the Arabic title line, through tIn');
  // Later: ZATCA off, one language, the shop renamed, the job re-dated.
  order.date = '2027-01-01';
  const later = { enableZatca: false, invoiceBilingual: 'single' };
  assert.equal(R.creditNoteSecondLanguage(later, 'en'), 'none');
  const reprint = R.creditNoteHtml(order, note, { settings: later, i18n: i18nOf('en'), today: '2027-03-15', shopName: 'Renamed Shop', reprint: true }).html;
  assert.equal(reprint, atIssue, 'byte-identical: the Arabic line, the shop and the original date kept');
  assert.doesNotMatch(reprint, /Renamed Shop|2027-01-01/);
  assert.match(reprint, /2026-11-20/, 'the invoice date it reversed');
});

test('the second-language decision is data: only a language code or none is kept or honoured', () => {
  const order = { id: 'J1', price: 50 };
  const bad = R.creditNote(order, { amount: 5, now: '2026-12-02', id: 'CN-b', issued: { secondLang: 'ar"><script>', clientName: 'X' } }).note;
  assert.equal(bad.issued.secondLang, undefined);
  const html = R.creditNoteHtml(order, { id: 'CN-c', amount: 5, issuedAt: '2026-12-02', issued: { secondLang: '../x' } }, { settings: {}, i18n: i18nOf('en') }).html;
  assert.doesNotMatch(html, /\.\.\/x/);
});

test('LOW: an old note with no snapshot, REPRINTED, says it shows current details; the same note on issue does not', () => {
  const order = { id: 'J1', price: 50, project: 'Cup' };
  const old = { id: 'CN-o', amount: 5, issuedAt: '2026-11-01' };
  const t = (k) => '[' + k + ']';
  const reprint = R.creditNoteHtml(order, old, { settings: {}, t, clientName: 'Now Customer', reprint: true }).html;
  assert.match(reprint, /\[cn\.reprinted_current\]/);
  assert.match(reprint, /Now Customer/);
  const first = R.creditNoteHtml(order, old, { settings: {}, t, clientName: 'Now Customer' }).html;
  assert.doesNotMatch(first, /cn\.reprinted_current/, 'a first print (the Mac today) is not marked');
  const kept = R.creditNoteHtml(order, issueAt({ id: 'J2', price: 680, project: 'Desk' }, {}, 'en'), { settings: {}, t, reprint: true }).html;
  assert.doesNotMatch(kept, /cn\.reprinted_current/, 'a note with its snapshot is the paper issued: no mark');
});

test('the desktop freezes shop, invoice date and second language too', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer/invoicing.js'), 'utf8');
  const fn = src.slice(src.indexOf('function creditNoteIssuedNow('), src.indexOf('function generateDeliveryNote('));
  // The seller as the INVOICE was issued (#3119: lib/invoice-document.js issuedSettings), with its VAT
  // number and address frozen too.
  // The invoice's PRINTED day (lib/payment-terms.js paperDate: a late-numbered phone job's issueDate),
  // else the job's own date (Dev Hub, Dec 21).
  assert.match(fn, /shopName: String\(sellerField\('biz'\) \|\| ''\),[\s\S]{0,400}?invoiceDate: String\(\(window\.KhaytPaymentTerms && typeof window\.KhaytPaymentTerms\.paperDate === 'function'\s*\? window\.KhaytPaymentTerms\.paperDate\(order\) : ''\) \|\| order\.date \|\| ''\),\s*secondLang: R\.creditNoteSecondLanguage\(settings, i18n\.current\),\s*vatNumber: String\(S\.vat \|\| ''\)\.trim\(\),\s*shopAddress: String\(sellerField\('addr'\) \|\| ''\)\.trim\(\),/);
  assert.match(fn, /const S = InvoiceDocument\(\)\.issuedSettings\(order, settings\);/);
  assert.match(fn, /shopName: issued\.shopName, logo: safeBizLogo\(\)/);
});
