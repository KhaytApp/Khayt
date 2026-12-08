#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the credit note's ZATCA mark (lib/invoice-reversal.js creditNote `issued.zatcaQr`):
 * whether the note was issued WITH its ZATCA QR ("1") or without ("0"), kept on its `issued` snapshot so a
 * reprint follows the paper given and not today's switch. Written only from the shop's own settings
 * (more than the numbering counters, not seen lost); left unset otherwise, as the iPhone's #3170 does.
 * "1" when ZATCA is on and the note carries a tax profile, a 0% one included (the phone's `tax != nil`).
 *
 *   node scripts/write-credit-note-zatca-mark-vectors.js          write test/fixtures/credit-note-zatca-mark-vectors.json
 *   node scripts/write-credit-note-zatca-mark-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/invoice-reversal.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-zatca-mark-vectors.json');
const VAT15 = { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };
const NONE = { mode: 'inclusive', rates: [] };
const SHOP = { currency: 'SAR', bizEn: 'Al-Athar', vat: '300000000000003' };

const CASES = [
  { name: 'ZATCA on, the note carries 15% VAT: "1"', settings: Object.assign({ enableZatca: true }, SHOP), tax: VAT15, zatcaQr: '1' },
  { name: 'ZATCA off, 15% VAT: "0"', settings: Object.assign({ enableZatca: false }, SHOP), tax: VAT15, zatcaQr: '0' },
  { name: 'ZATCA on, a zero-rated note (a tax profile charging no rate): still a tax document, "1"', settings: Object.assign({ enableZatca: true }, SHOP), tax: NONE, zatcaQr: '1' },
  { name: 'ZATCA on, no tax profile given at all: "0"', settings: Object.assign({ enableZatca: true }, SHOP), tax: null, zatcaQr: '0' },
  { name: 'settings seen LOST (settingsLostAt): left unset', settings: { enableZatca: true, settingsLostAt: '2026-12-01T00:00:00.000Z', cnNumNext: 3 }, tax: VAT15, zatcaQr: null },
  { name: 'only the numbering counters (settings not loaded): left unset', settings: { cnNumNext: 3, cnNumYear: 2026 }, tax: VAT15, zatcaQr: null },
  { name: 'no settings passed: left unset', settings: null, tax: VAT15, zatcaQr: null },
];

function run(c) {
  const order = { id: 'J', price: 1150, status: 'completed', date: '2026-12-01' };
  const opts = { amount: 115, reason: 'Return', now: '2026-12-08T10:00:00.000Z', id: 'CN-x', number: 'CN-2026-0003',
    issued: { clientName: 'Walk-in', invoiceNumber: 'INV-2026-0001' } };
  if (c.tax) opts.tax = c.tax;
  if (c.settings) opts.settings = c.settings;
  const out = R.creditNote(order, opts);
  if (!out.ok) throw new Error(c.name + ': ' + out.error);
  const got = out.note.issued && Object.prototype.hasOwnProperty.call(out.note.issued, 'zatcaQr') ? out.note.issued.zatcaQr : null;
  if (got !== c.zatcaQr) throw new Error(c.name + ': zatcaQr ' + JSON.stringify(got));
  return { name: c.name, settings: c.settings, tax: c.tax, zatcaQr: got };
}

const text = JSON.stringify({
  about: 'lib/invoice-reversal.js creditNote(order, { amount 115 on a 1150 job, issued {…}, tax, settings }): the note\'s `issued.zatcaQr` ("1" ZATCA on and the note carries a tax profile, 0% included; "0" otherwise; null = left unset when the settings are not the shop\'s: lost, counters only, or absent). Written by scripts/write-credit-note-zatca-mark-vectors.js.',
  vectors: CASES.map(run),
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/credit-note-zatca-mark-vectors.json is not what the rule says: run node scripts/write-credit-note-zatca-mark-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/credit-note-zatca-mark-vectors.json');
}
