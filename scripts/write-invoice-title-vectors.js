#!/usr/bin/env node
'use strict';
/**
 * Shared cases for the title and the ZATCA QR of an invoice and of its credit note when no VAT is charged
 * (lib/invoice-document.js zatcaPaper, invoiceTitleKeyOf; lib/invoice-reversal.js creditNoteTitleKey, creditNoteQr).
 * Dev Hub, Dec 24 2026: with VAT off a paper is a plain "Invoice" without the QR; an issued invoice keeps its title.
 *
 *   node scripts/write-invoice-title-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
const D = require('../lib/invoice-document.js');
const R = require('../lib/invoice-reversal.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'invoice-title-vectors.json');

const vat = (percent) => ({ name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: percent == null ? [] : [{ id: 'vat', label: 'VAT', percent }] });
const shop = (percent, over) => Object.assign({ enableZatca: true, tax: vat(percent), vat: '300000000000003', bizEn: 'Shop' }, over || {});
const issued = (over) => Object.assign({ name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [], vatNumber: '', seller: {} }, over || {});
const CASES = [
  { name: 'ZATCA on, VAT 15%, not issued', order: {}, settings: shop(15), title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'ZATCA on, VAT off, not issued', order: {}, settings: shop(null), title: 'doc.invoice', qr: false },
  { name: 'ZATCA on, a rate of 0%: still taxed, at zero', order: {}, settings: shop(0), title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'ZATCA off, VAT 15%', order: {}, settings: shop(15, { enableZatca: false }), title: 'doc.invoice', qr: false },
  { name: 'the older settings, VAT switched off', order: {}, settings: { enableZatca: true, enableVat: false, vatRate: 15 }, title: 'doc.invoice', qr: false },
  { name: 'the older settings, VAT switched on', order: {}, settings: { enableZatca: true, enableVat: true, vatRate: 15 }, title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'the older settings, VAT on at 0%', order: {}, settings: { enableZatca: true, enableVat: true, vatRate: 0 }, title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'the switch on at 0%, as Settings writes it: no rate listed', order: {}, settings: shop(null, { enableVat: true, vatRate: 0 }), title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'the switch off, as Settings writes it', order: {}, settings: shop(null, { enableVat: false, vatRate: 15 }), title: 'doc.invoice', qr: false },
  { name: 'issued before this rule with VAT off: keeps its title', order: { invoiceNumber: 'INV-1', invoiceType: 'simplified', invoiceTax: issued() }, settings: shop(null), title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'issued before stamps with VAT off: keeps its title', order: { invoiceNumber: 'INV-1' }, settings: shop(null), title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'issued with VAT off, VAT switched on since: stays plain', order: { invoiceNumber: 'INV-1', invoiceType: 'simplified', invoiceTax: issued({ untaxed: true }) }, settings: shop(15), title: 'doc.invoice', qr: false },
  { name: 'issued with VAT, VAT switched off since: stays a tax invoice', order: { invoiceNumber: 'INV-1', invoiceType: 'simplified', invoiceTax: issued({ rates: [{ id: 'vat', label: 'VAT', percent: 15, compound: false }] }) }, settings: shop(null), title: 'doc.simplified_tax_invoice', qr: true },
  { name: 'a standard invoice', order: { invoiceNumber: 'INV-1', invoiceType: 'standard', invoiceTax: issued() }, settings: shop(15), title: 'doc.tax_invoice', qr: true },
  { name: 'the mark must be true itself, not a text', order: { invoiceNumber: 'INV-1', invoiceTax: issued({ untaxed: 'true' }) }, settings: shop(null), title: 'doc.simplified_tax_invoice', qr: true },
];
/** Issuing: which stamp is marked `untaxed`. `now` false: stamped later for an invoice already issued. */
const ISSUE = [
  { name: 'issued now, VAT off', settings: shop(null), now: true, untaxed: true },
  { name: 'issued now, a rate of 0%', settings: shop(0), now: true, untaxed: false },
  { name: 'issued now, the switch on at 0%', settings: shop(null, { enableVat: true, vatRate: 0 }), now: true, untaxed: false },
  { name: 'issued now, 15%', settings: shop(15), now: true, untaxed: false },
  { name: 'issued now, ZATCA off', settings: shop(null, { enableZatca: false }), now: true, untaxed: false },
  { name: 'stamped later, VAT off', settings: shop(null), now: false, untaxed: false },
];
/** Given out without the code, and printed again so (the Mac lane's cases, #3631). */
const KEPT = [
  {"name": "a missing switch was filled in: a numbered invoice without a kind was given out without the code", "order": {"invoiceNumber": "INV-1"}, "settings": {"enableZatca": true, "tax": {"name": "VAT", "mode": "inclusive", "registration": "VAT No.", "rates": [{"id": "vat", "label": "VAT", "percent": 15}]}, "zatcaAssumed": true}, "qr": false},
  {"name": "the same book, an invoice with its kind", "order": {"invoiceNumber": "INV-2", "invoiceType": "simplified"}, "settings": {"enableZatca": true, "tax": {"name": "VAT", "mode": "inclusive", "registration": "VAT No.", "rates": [{"id": "vat", "label": "VAT", "percent": 15}]}, "zatcaAssumed": true}, "qr": true},
  {"name": "the same book, the next invoice", "order": {}, "settings": {"enableZatca": true, "tax": {"name": "VAT", "mode": "inclusive", "registration": "VAT No.", "rates": [{"id": "vat", "label": "VAT", "percent": 15}]}, "zatcaAssumed": true}, "qr": true},
  {"name": "a book whose switch was always there: it printed the code", "order": {"invoiceNumber": "INV-1"}, "settings": {"enableZatca": true, "tax": {"name": "VAT", "mode": "inclusive", "registration": "VAT No.", "rates": [{"id": "vat", "label": "VAT", "percent": 15}]}}, "qr": true},
  {"name": "the mark must be true itself", "order": {"invoiceNumber": "INV-1"}, "settings": {"enableZatca": true, "tax": {"name": "VAT", "mode": "inclusive", "registration": "VAT No.", "rates": [{"id": "vat", "label": "VAT", "percent": 15}]}, "zatcaAssumed": "yes"}, "qr": true},
  {"name": "first issued with ZATCA off", "order": {"invoiceNumber": "INV-3", "invoiceType": "simplified", "invoiceTax": {"ownWords": true}}, "settings": {"enableZatca": true, "tax": {"name": "VAT", "mode": "inclusive", "registration": "VAT No.", "rates": [{"id": "vat", "label": "VAT", "percent": 15}]}}, "qr": false}
];
/** A missing switch: how it reads, and whether it is written out with `zatcaAssumed`. */
const SWITCH = [
  {"name": "missing, VAT charged by the switch", "settings": {"bizEn": "Shop", "enableVat": true, "vatRate": 15}, "on": true, "written": true},
  {"name": "missing, VAT charged by the profile", "settings": {"bizEn": "Shop", "tax": {"name": "VAT", "mode": "inclusive", "registration": "VAT No.", "rates": [{"id": "vat", "label": "VAT", "percent": 15}]}}, "on": true, "written": true},
  {"name": "missing, no VAT: nothing is written", "settings": {"bizEn": "Shop", "enableVat": false, "vatRate": 15}, "on": false, "written": false},
  {"name": "stored off", "settings": {"bizEn": "Shop", "enableVat": true, "enableZatca": false}, "on": false, "written": false},
  {"name": "stored on", "settings": {"bizEn": "Shop", "enableVat": false, "enableZatca": true}, "on": true, "written": false},
  {"name": "lost settings", "settings": {}, "on": false, "written": false}
];
const copy = (v) => JSON.parse(JSON.stringify(v));

function build() {
  const cases = CASES.map((c) => {
    const S = D.issuedSettings(c.order, c.settings);
    const title = D.invoiceTitleKeyOf(c.order, S), qr = D.zatcaPaper(c.order, S);
    if (title !== c.title || qr !== c.qr) throw new Error(`${c.name}: ${title} ${qr}, the case is for ${c.title} ${c.qr}`);
    const plain = !!(c.order.invoiceTax && c.order.invoiceTax.untaxed === true) || !c.settings.enableZatca;
    const note = { title: R.creditNoteTitleKey(c.order, S), qr: R.creditNoteQr(c.order, { id: 'n', amount: 1 }, { settings: S, sellerName: 'Shop', vatNumber: '300000000000003', figures: { total: 1, vat: 0 } }).show };
    if (plain !== (note.title === 'doc.credit_note') || plain === note.qr) throw new Error(`${c.name}: the credit note says ${JSON.stringify(note)}`);
    return { name: c.name, order: c.order, settings: c.settings, title, qr, creditNote: note };
  });
  const issue = ISSUE.map((c) => {
    const o = D.stampInvoiceTax({ id: 'J1' }, copy(c.settings), { newlyIssued: c.now });
    const untaxed = !!(o.invoiceTax && o.invoiceTax.untaxed === true);
    if (untaxed !== c.untaxed) throw new Error(`${c.name}: ${untaxed}`);
    return { name: c.name, settings: c.settings, newlyIssued: c.now, untaxed };
  });
  for (const c of KEPT) {
    const qr = D.zatcaPaper(c.order, D.issuedSettings(c.order, c.settings));
    const note = R.creditNoteTitleKey(c.order, c.settings);
    if (qr !== c.qr || (note !== 'doc.credit_note') !== c.qr) throw new Error(`${c.name}: ${qr} ${note}`);
  }
  for (const c of SWITCH) {
    const s = copy(c.settings), on = D.sayZatca(s), written = JSON.stringify(s) !== JSON.stringify(c.settings);
    if (on !== c.on || written !== c.written || (written && !(s.enableZatca === true && s.zatcaAssumed === true))) throw new Error(`${c.name}: ${on} ${written}`);
  }
  return { about: 'The title of an invoice and whether it is a ZATCA paper with a QR (lib/invoice-document.js invoiceTitleKeyOf, zatcaPaper), and its credit note. '
    + 'With ZATCA on, the VAT switch (enableVat) off and no rate listed the paper is a plain Invoice without the QR; a rate of 0% is still taxed. An issued invoice keeps what its paper said: only invoiceTax.untaxed === true, '
    + 'written when it is issued (issue), is a plain one. Written by scripts/write-invoice-title-vectors.js; do not edit by hand.', cases, issue, kept: KEPT, switch: SWITCH };
}
const text = JSON.stringify(build(), null, 1) + '\n';
if (process.argv.includes('--check')) {
  if ((fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '') !== text) { console.error('invoice-title-vectors.json is stale: run node scripts/write-invoice-title-vectors.js'); process.exit(1); }
  console.log('invoice-title vectors ok');
} else { fs.writeFileSync(OUT, text); console.log('wrote ' + path.relative(process.cwd(), OUT)); }
