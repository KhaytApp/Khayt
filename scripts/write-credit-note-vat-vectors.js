#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the VAT a credit note reverses (#3119/#3132; lib/invoice-reversal.js creditNote's
 * `vat` stamp, nextNoteFigures, bookedFigures, creditNoteFigures, creditNoteQr), the contract the Mac
 * and the iPhone ports are held to. Each story issues its notes on one job, in order — each STAMPED in
 * the tax the invoice was issued with, or UNSTAMPED as an older app wrote it — and states what each
 * note reverses. The generator refuses a file where the rule says otherwise, and for EVERY story:
 *   - the invoice split is lib/tax.js computeTax's, to the cent (notes are to the cent, as the invoice);
 *   - a FULL credit's notes add up to the invoice's own figures, exactly;
 *   - lib/journal-rows.js books each note at the figures the story states, and a full credit leaves
 *     nothing on Revenue, VAT Payable or Accounts Receivable.
 *
 *   node scripts/write-credit-note-vat-vectors.js          write test/fixtures/credit-note-vat-vectors.json
 *   node scripts/write-credit-note-vat-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/invoice-reversal.js');
const T = require('../lib/tax.js');
const Q = require('../lib/zatca-qr.js');
const J = require('../lib/journal-rows.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-vat-vectors.json');
const VAT = (p, mode) => ({ mode: mode || 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: p }] });
const SA = VAT(15);
const ON_TOP = VAT(15, 'exclusive');
const NONE = { mode: 'inclusive', rates: [] };
const ZATCA = { enableZatca: true, currency: 'SAR' };
const n = (amount) => ({ amount });                 // stamped, in the story's profile
const old = (amount) => ({ amount, unstamped: true });   // as an older app wrote it: no `vat`

const CASES = [
  { name: 'SAR, tax-inclusive 15%: one note for the whole job gives back the invoice exactly',
    price: 980, currency: 'SAR', profile: SA, notes: [n(980)], vatNumber: '300000000000003', settings: ZATCA, full: true,
    for: [{ net: 852.17, vat: 127.83, total: 980 }], vatBlock: true, qr: { total: '980.00', vatAmount: '127.83' } },
  { name: 'SAR, tax-inclusive 15%: the whole job in three notes adds up to the invoice to the halala',
    price: 980, currency: 'SAR', profile: SA, notes: [n(333.33), n(333.33), n(313.34)], vatNumber: '300000000000003', settings: ZATCA, full: true,
    for: [{ net: 289.85, vat: 43.48, total: 333.33 }, { net: 289.85, vat: 43.48, total: 333.33 }, { net: 272.47, vat: 40.87, total: 313.34 }],
    vatBlock: true, qr: { total: '313.34', vatAmount: '40.87' } },
  { name: 'SAR, tax-inclusive 15%: a partial note reverses its share (50 of 115: 43.48 + 6.52)',
    price: 115, currency: 'SAR', profile: SA, notes: [n(50)], vatNumber: '300000000000003', settings: ZATCA,
    for: [{ net: 43.48, vat: 6.52, total: 50 }], vatBlock: true, qr: { total: '50.00', vatAmount: '6.52' } },
  { name: 'tax on top 15%: the note is in price terms (the net), and gives back its tax with it (40 → 40 + 6)',
    price: 100, currency: 'SAR', profile: ON_TOP, notes: [n(40)], vatNumber: '300000000000003', settings: {},
    for: [{ net: 40, vat: 6, total: 46 }], vatBlock: true, qr: null },
  { name: 'tax on top 15%: the whole job in two notes adds up to the invoice (11.70 → 13.45, as computeTax rounds it)',
    price: 11.7, currency: 'SAR', profile: ON_TOP, notes: [n(5.85), n(5.85)], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 5.85, vat: 0.87, total: 6.72 }, { net: 5.85, vat: 0.88, total: 6.73 }], vatBlock: true, qr: null },
  { name: 'BHD, tax-inclusive 10%: to the cent, as its invoice is today (10.000 → VAT 0.91, not 0.909; #3122 brings the third digit to all at once)',
    price: 10, currency: 'BHD', profile: VAT(10), notes: [n(10)], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 9.09, vat: 0.91, total: 10 }], vatBlock: true, qr: null },
  { name: 'OMR, tax on top 5%: the note agrees with its invoice (12.345 + 5% is 12.96 owed, so the note is 12.96)',
    price: 12.345, currency: 'OMR', profile: VAT(5, 'exclusive'), notes: [n(12.35)], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 12.35, vat: 0.61, total: 12.96 }], vatBlock: true, qr: null },
  { name: 'JPY, tax-inclusive 10%: to the cent, as its invoice is today',
    price: 1100, currency: 'JPY', profile: VAT(10), notes: [n(550), n(550)], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 500, vat: 50, total: 550 }, { net: 500, vat: 50, total: 550 }], vatBlock: true, qr: null },
  { name: 'two rates on top (9% + 9%): one note for the whole job is the invoice',
    price: 1000, currency: 'INR', profile: { mode: 'exclusive', rates: [{ id: 'cgst', percent: 9 }, { id: 'sgst', percent: 9 }] }, notes: [n(1000)], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 1000, vat: 180, total: 1180 }], vatBlock: true, qr: null },
  { name: 'compound rates on top (5%, then 9.975% on base plus the first): a partial note, then the rest',
    price: 100, currency: 'CAD', profile: { mode: 'exclusive', rates: [{ id: 'gst', percent: 5 }, { id: 'qst', percent: 9.975, compound: true }] }, notes: [n(30), n(70)], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 30, vat: 4.64, total: 34.64 }, { net: 70, vat: 10.83, total: 80.83 }], vatBlock: true, qr: null },
  { name: 'an unstamped note (an older app), then a stamped one for the rest: it closes the invoice exactly',
    price: 143.36, currency: 'SAR', profile: SA, notes: [old(5.4), n(137.96)], vatNumber: '1', settings: {}, full: true,
    for: [{ net: 4.7, vat: 0.7, total: 5.4 }, { net: 119.96, vat: 18, total: 137.96 }], vatBlock: true, qr: null },
  { name: 'a legacy over-credit (no tax known, 80 and 80 on a price of 100): each reprints its own amount, as it always did',
    price: 100, currency: 'SAR', profile: null, notes: [old(80), old(80)], vatNumber: '', settings: {},
    for: [{ net: 80, vat: 0, total: 80 }, { net: 80, vat: 0, total: 80 }], vatBlock: false, qr: null },
  { name: 'a job in USD on a SAR shop, with its rate stored (3.75): the QR states riyals',
    price: 100, currency: 'USD', fxRate: 3.75, profile: SA, notes: [n(100)], vatNumber: '300000000000003', settings: ZATCA, full: true,
    for: [{ net: 86.96, vat: 13.04, total: 100 }], vatBlock: true, qr: { total: '375.00', vatAmount: '48.90' } },
  { name: 'a job in USD with no rate stored: no honest riyal figure, so the QR is refused',
    price: 100, currency: 'USD', profile: SA, notes: [n(100)], vatNumber: '300000000000003', settings: ZATCA, full: true,
    for: [{ net: 86.96, vat: 13.04, total: 100 }], vatBlock: true, qrMissing: ['inv.qr_foreign_currency'] },
  { name: 'zero-rated (a VAT number, no rate): a VAT block that says 0.00',
    price: 500, currency: 'SAR', profile: NONE, notes: [n(100)], vatNumber: '300000000000003', settings: ZATCA,
    for: [{ net: 100, vat: 0, total: 100 }], vatBlock: true, qr: { total: '100.00', vatAmount: '0.00' } },
  { name: 'not registered (no rate, no VAT number): the total alone, and no QR',
    price: 500, currency: 'SAR', profile: NONE, notes: [n(100)], vatNumber: '', settings: {},
    for: [{ net: 100, vat: 0, total: 100 }], vatBlock: false, qr: null },
  { name: 'ZATCA on with no VAT number: the QR is refused, never drawn short of a tag',
    price: 115, currency: 'SAR', profile: SA, notes: [n(50)], vatNumber: '', settings: ZATCA,
    for: [{ net: 43.48, vat: 6.52, total: 50 }], vatBlock: true, qrMissing: ['inv.qr_missing_vat'] },
];

const SELLER = 'Al-Athar 3D Print Studio';
const r2 = (x) => Math.round(x * 100) / 100;

function run(c) {
  const order = Object.assign({ id: 'J1', price: c.price, currency: c.currency, status: 'completed', date: '2026-11-28' }, c.fxRate ? { fxRate: c.fxRate } : {});
  c.notes.forEach((x, i) => {
    const base = { id: 'n' + i, reason: 'x', issuedAt: `2026-12-0${i + 1}T10:00:00Z`, number: `CN-2026-000${i + 1}` };
    // An UNSTAMPED note is as an older app wrote it, straight into the book (no cap, no `vat`): that is
    // how a legacy over-credit exists at all, since creditNote caps a note at what is left.
    if (x.unstamped || !c.profile) {
      if (!Array.isArray(order.creditNotes)) order.creditNotes = [];
      order.creditNotes.push(Object.assign(base, { amount: x.amount }));
      return;
    }
    const r = R.creditNote(order, { amount: x.amount, reason: 'x', now: base.issuedAt, id: base.id, number: base.number, tax: c.profile });
    if (!r.ok) throw new Error(`${c.name}: note ${i} refused (${r.error})`);
  });
  const notes = order.creditNotes.map((x) => {
    const f = R.creditNoteFigures(order, x, c.profile);
    return { net: f.net, vat: f.vat, total: f.total };
  });
  if (c.profile) {
    const inv = R.invoiceSplit(c.price, c.profile, 2);
    const ct = T.computeTax(c.price, c.profile);
    if (inv.net !== ct.subtotal || inv.vat !== ct.taxTotal || inv.total !== ct.total) throw new Error(`${c.name}: the invoice split is not computeTax's`);
    if (c.full) {
      for (const k of ['net', 'vat', 'total']) {
        const sum = r2(notes.reduce((s, x) => s + x[k], 0));
        if (sum !== inv[k]) throw new Error(`${c.name}: the notes' ${k} ${sum} is not the invoice's ${inv[k]}`);
      }
    }
    // The journal books each note as stated, and a full credit leaves nothing behind.
    const rows = J.journalRowsFor(order, { orders: [order], currency: 'SAR',
      net: (p) => { const t = T.computeTax(p, c.profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
    order.creditNotes.forEach((x, i) => {
      const doc = R.creditNoteNumber(order, x);
      const ar = rows.find((row) => row[1] === doc && row[2] === 'Credit Note' && row[4] === 'Accounts Receivable');
      if (!ar || r2(+ar[6]) !== notes[i].total) throw new Error(`${c.name}: the journal books note ${i} at ${ar && ar[6]}, its paper says ${notes[i].total}`);
    });
    if (c.full) {
      const bal = (acct) => r2(rows.filter((row) => row[4] === acct && (row[2] === 'Invoice' || row[2] === 'Credit Note')).reduce((s, row) => s + (+row[5] || 0) - (+row[6] || 0), 0));
      for (const acct of ['Revenue', 'VAT Payable', 'Accounts Receivable']) {
        if (bal(acct) !== 0) throw new Error(`${c.name}: a full credit leaves ${bal(acct)} on ${acct}`);
      }
    }
  }
  const last = order.creditNotes[order.creditNotes.length - 1];
  const fig = R.creditNoteFigures(order, last, c.profile);
  const qr = R.creditNoteQr(order, last, { settings: c.settings, sellerName: SELLER, vatNumber: c.vatNumber, figures: fig });
  return {
    notes, stamped: order.creditNotes.map((x) => !!x.vat),
    percent: c.profile ? R.ratePercent(c.profile) : 0,
    vatBlock: fig.percent > 0 || !!c.vatNumber,
    qr: qr.show ? (qr.ok ? { total: qr.fields.total, vatAmount: qr.fields.vatAmount, tlv: Q.buildTLV(qr.fields) } : { missing: qr.missing }) : null,
  };
}

function build() {
  return {
    about: 'lib/invoice-reversal.js (#3119/#3132). Each story issues `notes` in order on one job priced `price` in `currency` (amounts in PRICE terms: the gross on a tax-inclusive shop, the net on a tax-on-top one); a note `stamped` false was written by an older app (no `vat`). `profile` is the tax the invoice was issued with (null: none known). `notes` out is what each note reverses and prints, to the cent, as the invoice is. `vatBlock`: the document prints Net / VAT / Total. `qr`: the Phase 1 QR for the LAST note (positive tags 4 and 5, the timestamp its issuedAt, seller "' + SELLER + '"), or why not, or null off ZATCA. The generator checks every story against computeTax, a full credit against the invoice, and lib/journal-rows.js. Written by scripts/write-credit-note-vat-vectors.js.',
    vectors: CASES.map((c) => {
      const out = run(c);
      if (JSON.stringify(out.notes) !== JSON.stringify(c.for)) throw new Error(`${c.name}: reversed ${JSON.stringify(out.notes)}, the case is for ${JSON.stringify(c.for)}`);
      if (out.vatBlock !== c.vatBlock) throw new Error(`${c.name}: vatBlock ${out.vatBlock}`);
      if (c.qr === null && out.qr !== null) throw new Error(`${c.name}: a QR where none is due`);
      if (c.qr && (!out.qr || out.qr.total !== c.qr.total || out.qr.vatAmount !== c.qr.vatAmount)) throw new Error(`${c.name}: QR ${JSON.stringify(out.qr)}`);
      if (c.qrMissing && JSON.stringify(out.qr && out.qr.missing) !== JSON.stringify(c.qrMissing)) throw new Error(`${c.name}: QR ${JSON.stringify(out.qr)}`);
      return { name: c.name, price: c.price, currency: c.currency, fxRate: c.fxRate || null, profile: c.profile, vatNumber: c.vatNumber, settings: c.settings,
        amounts: c.notes.map((x) => x.amount), stamped: out.stamped, notes: out.notes, percent: out.percent, vatBlock: out.vatBlock, qr: out.qr };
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
