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
  const fn = src.slice(src.indexOf('function generateCreditNote('), src.indexOf('function generateDeliveryNote('));
  assert.match(fn, /const issued = \{[\s\S]*clientName:[\s\S]*clientSub:[\s\S]*invoiceNumber:[\s\S]*jobRef:[\s\S]*currencySymbol: String\(orderCurrencySymbol\(order\) \|\| ''\),[\s\S]*titleKey: R\.creditNoteTitleKey\(order, settings\),[\s\S]*project:/);
  assert.match(fn, /R\.creditNote\(order, \{[^}]*issued,\s*\}\)/, 'the snapshot goes onto the note');
  assert.match(fn, /currencySymbol: escapeHtml\(issued\.currencySymbol\)/, 'the first print reads the same snapshot, escaped once');
});

test('creditNoteTitleKey: Credit Note, or under ZATCA the tax kind of the invoice it reverses', () => {
  const R = require('../lib/invoice-reversal.js');
  assert.equal(R.creditNoteTitleKey({}, {}), 'doc.credit_note');
  assert.equal(R.creditNoteTitleKey({}, { enableZatca: true }), 'doc.simplified_tax_credit_note');
  assert.equal(R.creditNoteTitleKey({ invoiceType: 'standard' }, { enableZatca: true }), 'doc.tax_credit_note');
});
