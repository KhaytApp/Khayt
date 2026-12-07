#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the VAT a credit note reverses (#3119; lib/invoice-reversal.js creditNote's
 * `vat` stamp, creditNoteSplits, creditNoteFigures, creditNoteQr), for the Mac's and the iPhone's
 * ports. Each story issues its notes on one job, in order, in the tax the invoice was issued with,
 * and states what each note reverses. The generator refuses a file where the rule says otherwise, and
 * refuses any FULL credit whose notes do not add up to the invoice's own split to the last digit.
 *
 *   node scripts/write-credit-note-vat-vectors.js          write test/fixtures/credit-note-vat-vectors.json
 *   node scripts/write-credit-note-vat-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/invoice-reversal.js');
const T = require('../lib/tax.js');
const Q = require('../lib/zatca-qr.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-vat-vectors.json');
const SA = { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };
const ON_TOP = { mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };
const NONE = { mode: 'inclusive', rates: [] };
const ZATCA = { enableZatca: true, currency: 'SAR' };

const CASES = [
  { name: 'tax-inclusive 15%: one note for the whole job gives back the invoice’s VAT exactly',
    price: 980, profile: SA, digits: 2, notes: [980], vatNumber: '300000000000003', settings: ZATCA, full: true,
    for: [{ net: 852.17, vat: 127.83, total: 980 }], vatBlock: true,
    qr: { total: '980.00', vatAmount: '127.83' } },
  { name: 'tax-inclusive 15%: the whole job in three notes adds up to the invoice to the halala',
    price: 980, profile: SA, digits: 2, notes: [333.33, 333.33, 313.34], vatNumber: '300000000000003', settings: ZATCA, full: true,
    for: [{ net: 289.85, vat: 43.48, total: 333.33 }, { net: 289.85, vat: 43.48, total: 333.33 }, { net: 272.47, vat: 40.87, total: 313.34 }],
    vatBlock: true, qr: { total: '313.34', vatAmount: '40.87' } },
  { name: 'tax-inclusive 15%: a partial note reverses its share (50 of 115: 43.48 + 6.52)',
    price: 115, profile: SA, digits: 2, notes: [50], vatNumber: '300000000000003', settings: ZATCA,
    for: [{ net: 43.48, vat: 6.52, total: 50 }], vatBlock: true, qr: { total: '50.00', vatAmount: '6.52' } },
  { name: 'tax on top 15%: the note is in price terms (the net), and gives back its tax with it (40 → 40 + 6)',
    price: 100, profile: ON_TOP, digits: 2, notes: [40], vatNumber: '300000000000003', settings: {},
    for: [{ net: 40, vat: 6, total: 46 }], vatBlock: true, qr: null },
  { name: 'tax on top 15%: the whole job in two notes adds up to the invoice (11.70 → 13.45, as computeTax rounds it)',
    price: 11.7, profile: ON_TOP, digits: 2, notes: [5.85, 5.85], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 5.85, vat: 0.87, total: 6.72 }, { net: 5.85, vat: 0.88, total: 6.73 }], vatBlock: true, qr: null },
  { name: 'Kuwaiti dinar, three digits, tax-inclusive 5%: to the fils (3.333 of 10.500: 3.174 + 0.159)',
    price: 10.5, profile: { mode: 'inclusive', rates: [{ id: 'vat', percent: 5 }] }, digits: 3, notes: [3.333], vatNumber: '1', settings: {},
    for: [{ net: 3.174, vat: 0.159, total: 3.333 }], vatBlock: true, qr: null },
  { name: 'Kuwaiti dinar: the rest of the job closes it to the invoice exactly',
    price: 10.5, profile: { mode: 'inclusive', rates: [{ id: 'vat', percent: 5 }] }, digits: 3, notes: [3.333, 7.167], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 3.174, vat: 0.159, total: 3.333 }, { net: 6.826, vat: 0.341, total: 7.167 }], vatBlock: true, qr: null },
  { name: 'zero-rated (a VAT number, no rate): a VAT block that says 0.00',
    price: 500, profile: NONE, digits: 2, notes: [100], vatNumber: '300000000000003', settings: ZATCA,
    for: [{ net: 100, vat: 0, total: 100 }], vatBlock: true, qr: { total: '100.00', vatAmount: '0.00' } },
  { name: 'not registered (no rate, no VAT number): the total alone, and no QR',
    price: 500, profile: NONE, digits: 2, notes: [100], vatNumber: '', settings: {},
    for: [{ net: 100, vat: 0, total: 100 }], vatBlock: false, qr: null },
  { name: 'ZATCA on with no VAT number: the QR is refused, never drawn short of a tag',
    price: 115, profile: SA, digits: 2, notes: [50], vatNumber: '', settings: ZATCA,
    for: [{ net: 43.48, vat: 6.52, total: 50 }], vatBlock: true, qrMissing: ['inv.qr_missing_vat'] },
];

const SELLER = 'Al-Athar 3D Print Studio';

function run(c) {
  const order = { id: 'J1', price: c.price, currency: 'SAR' };
  c.notes.forEach((amt, i) => {
    const r = R.creditNote(order, { amount: amt, reason: 'x', now: `2026-12-0${i + 1}T10:00:00Z`, id: 'n' + i, tax: c.profile, digits: c.digits });
    if (!r.ok) throw new Error(`${c.name}: note ${i} refused (${r.error})`);
  });
  const notes = order.creditNotes.map((n) => ({ net: n.vat.net, vat: n.vat.vat, total: n.vat.total }));
  const inv = R.invoiceSplit(c.price, c.profile, c.digits);
  if (c.full) {
    const sum = (k) => R.roundAt(notes.reduce((s, n) => s + n[k], 0), c.digits);
    for (const k of ['net', 'vat', 'total']) {
      if (sum(k) !== inv[k]) throw new Error(`${c.name}: the notes' ${k} ${sum(k)} is not the invoice's ${inv[k]}`);
    }
  }
  if (c.digits === 2) {
    const ct = T.computeTax(c.price, c.profile);
    if (inv.net !== ct.subtotal || inv.vat !== ct.taxTotal || inv.total !== ct.total) throw new Error(`${c.name}: the invoice split is not computeTax's`);
  }
  const last = order.creditNotes[order.creditNotes.length - 1];
  const fig = R.creditNoteFigures(order, last, c.profile, c.digits);
  const qr = R.creditNoteQr(order, last, { settings: c.settings, sellerName: SELLER, vatNumber: c.vatNumber, figures: fig });
  return {
    invoice: inv, notes, percent: R.ratePercent(c.profile),
    vatBlock: fig.percent > 0 || !!c.vatNumber,
    qr: qr.show ? (qr.ok ? { total: qr.fields.total, vatAmount: qr.fields.vatAmount, tlv: Q.buildTLV(qr.fields) } : { missing: qr.missing }) : null,
  };
}

function build() {
  return {
    about: 'lib/invoice-reversal.js (#3119). Each story issues `notes` (amounts in PRICE terms: the gross on a tax-inclusive shop, the net on a tax-on-top one) in order on one job priced `price`, in `profile` at `digits`; `notes` out is each note\'s stamped {net, vat, total}. `vatBlock`: the document prints Net / VAT / Total (else the total alone). `qr`: the Phase 1 QR for the LAST note (positive tags 4 and 5, the timestamp its issuedAt, seller "' + SELLER + '"), or why not, or null when the shop is not on ZATCA. Written by scripts/write-credit-note-vat-vectors.js.',
    vectors: CASES.map((c) => {
      const out = run(c);
      if (JSON.stringify(out.notes) !== JSON.stringify(c.for)) throw new Error(`${c.name}: reversed ${JSON.stringify(out.notes)}, the case is for ${JSON.stringify(c.for)}`);
      if (out.vatBlock !== c.vatBlock) throw new Error(`${c.name}: vatBlock ${out.vatBlock}`);
      if (c.qr === null && out.qr !== null) throw new Error(`${c.name}: a QR where none is due`);
      if (c.qr && (!out.qr || out.qr.total !== c.qr.total || out.qr.vatAmount !== c.qr.vatAmount)) throw new Error(`${c.name}: QR ${JSON.stringify(out.qr)}`);
      if (c.qrMissing && JSON.stringify(out.qr && out.qr.missing) !== JSON.stringify(c.qrMissing)) throw new Error(`${c.name}: QR ${JSON.stringify(out.qr)}`);
      return { name: c.name, price: c.price, profile: c.profile, digits: c.digits, vatNumber: c.vatNumber, settings: c.settings,
        amounts: c.notes, invoice: out.invoice, notes: out.notes, percent: out.percent, vatBlock: out.vatBlock, qr: out.qr };
    }),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/credit-note-vat-vectors.json is not what the rule says: run node scripts/write-credit-note-vat-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote', path.relative(path.join(__dirname, '..'), OUT));
}
