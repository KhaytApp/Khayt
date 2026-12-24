'use strict';
/**
 * Writes test/fixtures/invoice-qr-vectors.json: the tax QR of an invoice, as issued (lib/zatca-qr.js
 * invoiceQr). All three apps are held to it. The expected figures are typed here by hand; `text` is
 * compared through its five tags, so a case reads as what a scanner shows.
 *
 *   node scripts/write-invoice-qr-vectors.js
 */
const fs = require('fs');
const path = require('path');
const S = { currency: 'SAR', enableZatca: true, vat: '300000000000003' };
const clients = [{ id: 'KW', currency: 'KWD' }, { id: 'SA' }];
const job = (o) => Object.assign({ id: 'J', invoiceNumber: 'INV-2026-0001', date: '2026-12-24' }, o || {});
const made = (o) => Object.assign({ total: 10, vatAmount: 1.3, currency: 'KWD', vatNumber: '300000000000003' }, o || {});
// A kept text with other figures than the rule would write, so a case shows the kept one came back.
const tlv = (tags) => Buffer.concat(tags.map((v, i) => Buffer.concat([Buffer.from([i + 1, Buffer.byteLength(v)]), Buffer.from(v)]))).toString('base64');
const KEPT = tlv(['Old name', '300000000000003', '2026-12-24T10:00:00Z', '10.00', '1.30']);
const COMMA = tlv(['Shop', '300000000000003', '2026-12-24T10:00:00Z', '1,150.00', '150.00']);
const FX = ['inv.qr_foreign_currency'];

const cases = [
  { name: 'a job in riyals', job: job({ clientId: 'SA' }), total: 1150, vatAmount: 150, want: { total: '1150.00', vatAmount: '150.00', keep: made({ total: 1150, vatAmount: 150, currency: 'SAR' }) } },
  { name: 'a job in dinars with its saved rate', job: job({ clientId: 'KW', currency: 'KWD', fxRate: 12.2 }), total: 10, vatAmount: 1.3, want: { total: '122.00', vatAmount: '15.86', keep: made() } },
  { name: 'a job in dinars with no saved rate: no QR, and kept as refused', job: job({ clientId: 'KW', currency: 'KWD' }), total: 10, vatAmount: 1.3, want: { refused: FX, keep: made() } },
  { name: 'issued now, the currency only its customer\'s (the mark in the tax stamp), no saved rate: refused and kept', job: job({ clientId: 'KW', invoiceTax: { currency: 'KWD' } }), total: 10, vatAmount: 1.3, want: { refused: FX, keep: made() } },
  { name: 'the same, with a saved rate', job: job({ clientId: 'KW', fxRate: 12.2, invoiceTax: { currency: 'KWD' } }), total: 10, vatAmount: 1.3, want: { total: '122.00', vatAmount: '15.86', keep: made() } },
  { name: 'issued while the settings were lost: today\'s rule', job: job({ clientId: 'KW', invoiceTaxHeld: true }), total: 10, vatAmount: 1.3, want: { refused: FX, keep: made() } },
  { name: 'a kept text with a comma in its amount is made again', job: job({ clientId: 'SA', invoiceQr: made({ total: 1150, vatAmount: 150, currency: 'SAR', text: COMMA }) }), total: 1150, vatAmount: 150, want: { total: '1150.00', vatAmount: '150.00', keep: made({ total: 1150, vatAmount: 150, currency: 'SAR' }) } },
  { name: 'issued before: no currency of its own, first drawn by the rule of then, and kept', job: job({ clientId: 'KW' }), total: 10, vatAmount: 1.3, want: { total: '10.00', vatAmount: '1.30', keep: made() } },
  { name: 'kept, and the paper says the same: the kept QR', job: job({ clientId: 'KW', invoiceQr: made({ text: KEPT }) }), total: 10, vatAmount: 1.3, want: { text: KEPT, keep: null } },
  { name: 'kept, and the job has a currency and a rate since: still the kept QR', job: job({ clientId: 'KW', currency: 'KWD', fxRate: 12.2, invoiceQr: made({ text: KEPT }) }), total: 10, vatAmount: 1.3, want: { text: KEPT, keep: null } },
  { name: 'refused at issue, and still no rate: the reprint says why, never the old rule', job: job({ clientId: 'KW', invoiceQr: made({ refused: FX }) }), total: 10, vatAmount: 1.3, want: { refused: FX, keep: null } },
  { name: 'refused at issue, and the job has a rate since: the QR appears and is kept', job: job({ clientId: 'KW', currency: 'KWD', fxRate: 12.2, invoiceQr: made({ refused: FX }) }), total: 10, vatAmount: 1.3, want: { total: '122.00', vatAmount: '15.86', keep: made() } },
  { name: 'kept, and the total changed: a new QR by the new rule', job: job({ clientId: 'KW', fxRate: 12.2, currency: 'KWD', invoiceQr: made({ text: KEPT }) }), total: 20, vatAmount: 2.6, want: { total: '244.00', vatAmount: '31.72', keep: made({ total: 20, vatAmount: 2.6 }) } },
  { name: 'kept from the rule of then, the total changed, no currency of its own: the new rule refuses', job: job({ clientId: 'KW', invoiceQr: made({ text: KEPT }) }), total: 20, vatAmount: 2.6, want: { refused: FX, keep: made({ total: 20, vatAmount: 2.6 }) } },
  { name: 'only the VAT changed: a new QR', job: job({ clientId: 'SA', invoiceQr: made({ total: 1150, vatAmount: 100, currency: 'SAR', text: KEPT }) }), total: 1150, vatAmount: 150, want: { total: '1150.00', vatAmount: '150.00', keep: made({ total: 1150, vatAmount: 150, currency: 'SAR' }) } },
  { name: 'no VAT number, the tax not stamped at issue: refused, not kept', job: job({ clientId: 'SA' }), vat: '', total: 115, vatAmount: 15, want: { refused: ['inv.qr_missing_vat'], keep: null } },
  { name: 'no VAT number, the tax stamped at issue: refused and kept', job: job({ clientId: 'SA', invoiceTax: { mode: 'inclusive' } }), vat: '', total: 115, vatAmount: 15, want: { refused: ['inv.qr_missing_vat'], keep: made({ total: 115, vatAmount: 15, currency: 'SAR', vatNumber: '' }) } },
  { name: 'not numbered yet: nothing kept', job: job({ invoiceNumber: undefined, clientId: 'SA' }), total: 115, vatAmount: 15, want: { total: '115.00', vatAmount: '15.00', keep: null } },
  { name: 'a kept entry that cannot be read is no entry', job: job({ clientId: 'SA', invoiceQr: { text: '<svg>', total: 115, vatAmount: 15, currency: 'SAR', vatNumber: '300000000000003' } }), total: 115, vatAmount: 15, want: { total: '115.00', vatAmount: '15.00', keep: made({ total: 115, vatAmount: 15, currency: 'SAR' }) } },
];
// A signed (Phase 2) invoice, and one reported to ZATCA: riyals only, by the job's full currency rule.
const phase2 = [
  { name: 'the shop\'s currency', job: job({ clientId: 'SA' }), ok: true },
  { name: 'no currency of its own, a customer in dinars', job: job({ clientId: 'KW' }), ok: false },
  { name: 'in dinars', job: job({ currency: 'KWD', fxRate: 12.2 }), ok: false },
];
// `invoiceTax.currency` when an invoice is issued (lib/order-new.js stampIssued, newlyIssued); null: not written.
const issue = [
  { name: 'a customer in dinars', job: { id: 'J', clientId: 'KW' }, currency: 'KWD' },
  { name: 'a customer in the shop\'s currency', job: { id: 'J', clientId: 'SA' }, currency: null },
  { name: 'a job with a currency of its own', job: { id: 'J', clientId: 'KW', currency: 'SAR' }, currency: null },
  { name: 'no customer', job: { id: 'J' }, currency: null },
];
// A credit note's QR (lib/invoice-reversal.js creditNoteQr), from the currency code kept at its issue
// (`issued.currency`). figures: the note's total and VAT.
const note = (currency) => ({ id: 'CN1', issuedAt: '2026-12-24T10:00:00Z', issued: Object.assign({ currencySymbol: 'KWD' }, currency ? { currency } : {}) });
const bare = (currencySymbol, digits) => ({ id: 'CN1', issuedAt: '2026-12-24T10:00:00Z', issued: { currencySymbol, digits } });
const creditNotes = [
  { name: 'in dinars by its customer, no saved rate: refused', job: job({ clientId: 'KW' }), note: note('KWD'), total: 10, vat: 1.3, want: { refused: FX } },
  { name: 'in dinars with a saved rate', job: job({ clientId: 'KW', currency: 'KWD', fxRate: 12.2 }), note: note('KWD'), total: 10, vat: 1.3, want: { total: '122.00', vatAmount: '15.86' } },
  { name: 'in riyals, over a thousand: plain digits', job: job({ clientId: 'SA' }), note: note('SAR'), total: 1150, vat: 150, want: { total: '1150.00', vatAmount: '150.00' } },
  { name: 'issued before the code was kept: as it was drawn then', job: job({ clientId: 'KW' }), note: note(''), total: 10, vat: 1.3, want: { total: '10.00', vatAmount: '1.30' } },
  // `digits` kept, no code (a phone's or a Mac's note from the versions between).
  { name: 'decimals kept, no code, the symbol is the job\'s own currency\'s', job: job({ clientId: 'KW', currency: 'KWD', fxRate: 12.2 }), note: bare('KWD', '3'), total: 10, vat: 1.3, want: { total: '122.00', vatAmount: '15.86' } },
  { name: 'decimals kept, no code, the riyal\'s own symbol: riyals', job: job({ clientId: 'SA' }), note: bare('SAR', '2'), total: 115, vat: 15, want: { total: '115.00', vatAmount: '15.00' } },
  { name: 'decimals kept, no code, another symbol: refused, never read as riyals', job: job({ clientId: 'KW' }), note: bare('KWD', '3'), total: 10, vat: 1.3, want: { refused: ['inv.qr_currency_unknown'] } },
  { name: 'decimals kept, no code, the symbol contradicts the job: refused', job: job({ clientId: 'KW', currency: 'USD', fxRate: 3.75 }), note: bare('KWD', '3'), total: 10, vat: 1.3, want: { refused: ['inv.qr_currency_unknown'] } },
  { name: 'decimals kept, no code, the riyal\'s symbol on a job now in dollars: the note\'s symbol wins', job: job({ clientId: 'KW', currency: 'USD', fxRate: 3.75 }), note: bare('SAR', '2'), total: 115, vat: 15, want: { total: '115.00', vatAmount: '15.00' } },
  { name: 'decimals kept, no code, a sign Khayt does not write for SAR: refused', job: job({ clientId: 'SA' }), note: bare('\uFDFC', '2'), total: 115, vat: 15, want: { refused: ['inv.qr_currency_unknown'] } },
  { name: 'neither decimals nor code: as it was drawn then, whatever its symbol', job: job({ clientId: 'KW' }), note: { id: 'CN1', issuedAt: '2026-12-01T10:00:00Z', issued: { currencySymbol: 'KWD' } }, total: 10, vat: 1.3, want: { total: '10.00', vatAmount: '1.30' } },
];
const out = path.join(__dirname, '..', 'test', 'fixtures', 'invoice-qr-vectors.json');
fs.writeFileSync(out, JSON.stringify({ note: 'Written by scripts/write-invoice-qr-vectors.js. Do not edit by hand.', settings: S, clients, sellerName: 'Shop', timestamp: '2026-12-24T10:00:00Z', cases, phase2, issue, creditNotes }, null, 2) + '\n');
