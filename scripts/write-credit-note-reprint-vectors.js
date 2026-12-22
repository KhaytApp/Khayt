#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for a credit note's paper AS ISSUED (#3197 review): what a reprint prints, so the
 * desktop, the Mac and the phone reprint one paper.
 *
 *   facts   lib/invoice-reversal.js creditNotePaperFacts(note, host): the seller's VAT number and
 *           address as the note kept them, EMPTY INCLUDED (a note issued untaxed reprints with none);
 *           today's only for a field the note never kept. `qr`: 'on' / 'off' as the note's
 *           `issued.zatcaQr` says, 'live' (today's switch) for a note from before the mark.
 *   qr      creditNoteQr(order, note, ctx).show: the note's mark beats today's switch.
 *   freeze  freezeCarriedNote(order, note, { issued, tax, settings, now }): a split's CARRIED note, at its
 *           first print or send, is stamped as a new note is (issuedAt, issued, vat, zatcaQr), once.
 *           With notes after it, it keeps the share they counted it at, so the notes still add up.
 *
 *   node scripts/write-credit-note-reprint-vectors.js          write test/fixtures/credit-note-reprint-vectors.json
 *   node scripts/write-credit-note-reprint-vectors.js --check  exit 1 if the file is not what the rules say
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/invoice-reversal.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-reprint-vectors.json');
const VAT15 = { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };
const HOST = { vatNumber: '300000000000003', shopAddress: 'Riyadh, King Fahd Rd' };
const SHOP_ON = { currency: 'SAR', bizEn: 'Al-Athar', vat: '300000000000003', enableZatca: true };
const SHOP_OFF = Object.assign({}, SHOP_ON, { enableZatca: false });
const ISSUED = { clientName: 'Walk-in', invoiceNumber: 'INV-2026-0001', jobRef: 'J-12', shopName: 'Al-Athar',
  vatNumber: '300000000000003', shopAddress: 'Riyadh, King Fahd Rd' };
const NOW = '2026-12-09T10:00:00.000Z';

const FACTS = [
  { name: 'kept an EMPTY VAT number and address (issued untaxed): none, not today\'s', note: { issued: { vatNumber: '', shopAddress: '' } } },
  { name: 'kept its own VAT number and address: those', note: { issued: { vatNumber: '311111111111113', shopAddress: 'Jeddah' } } },
  { name: 'a snapshot without the seller fields (before #3119): today\'s', note: { issued: { clientName: 'Walk-in' } } },
  { name: 'no snapshot at all (legacy): today\'s, QR by today\'s switch', note: {} },
  { name: 'issued WITH its QR: on', note: { issued: { zatcaQr: '1', vatNumber: '300000000000003' } } },
  { name: 'issued WITHOUT its QR: off', note: { issued: { zatcaQr: '0', vatNumber: '' } } },
].map((c) => Object.assign({ host: HOST }, c, { out: R.creditNotePaperFacts(c.note, HOST) }));

const ORDER = () => ({ id: 'J', price: 1150, status: 'completed', date: '2026-12-01' });
const QR = [
  { name: 'issued without its QR ("0"), ZATCA on today: no QR', mark: '0', settings: SHOP_ON },
  { name: 'issued with its QR ("1"), ZATCA off today: the QR', mark: '1', settings: SHOP_OFF },
  { name: 'no mark, ZATCA on today: the QR', mark: null, settings: SHOP_ON },
  { name: 'no mark, ZATCA off today: no QR', mark: null, settings: SHOP_OFF },
].map((c) => {
  const note = { id: 'n', amount: 115, issuedAt: NOW, issued: c.mark ? { zatcaQr: c.mark } : { clientName: 'Walk-in' },
    vat: { net: 100, vat: 15, total: 115, percent: 15, mode: 'inclusive' } };
  const q = R.creditNoteQr(ORDER(), note, { settings: c.settings, sellerName: 'Al-Athar', vatNumber: '300000000000003',
    figures: { total: 115, vat: 15 } });
  return { name: c.name, mark: c.mark, settings: c.settings, show: !!q.show, ok: q.ok === true };
});

function carried(extra) {
  const order = ORDER();
  order.creditNotes = [{ id: 'CN-SPLIT-P-0', amount: 230, at: '2026-12-02T08:00:00.000Z', reason: 'Carried from P', carried: true }]
    .concat(extra || []);
  return order;
}
const FREEZE = [
  { name: 'a carried note at its first print: dated, snapshotted, its VAT and the QR mark stamped', order: carried(), settings: SHOP_ON },
  { name: 'ZATCA off: frozen with the mark "0"', order: carried(), settings: SHOP_OFF },
  { name: 'a later stamped note counted it at its share: it keeps that share',
    order: carried([{ id: 'CN-2', amount: 115, issuedAt: '2026-12-05T08:00:00.000Z', number: 'CN-2026-0004',
      vat: { net: 100, vat: 15, total: 115, percent: 15, mode: 'inclusive' } }]), settings: SHOP_ON },
  { name: 'already frozen (it has issuedAt): left as it is', order: (() => { const o = carried(); o.creditNotes[0].issuedAt = '2026-12-03T08:00:00.000Z'; return o; })(), settings: SHOP_ON },
].map((c) => {
  const before = JSON.parse(JSON.stringify(c.order));
  const note = c.order.creditNotes[0];
  const frozen = R.freezeCarriedNote(c.order, note, { issued: ISSUED, tax: VAT15, settings: c.settings, now: NOW });
  const again = R.freezeCarriedNote(c.order, note, { issued: Object.assign({}, ISSUED, { clientName: 'Changed' }), tax: VAT15, settings: c.settings, now: '2027-01-01T00:00:00.000Z' });
  if (again) throw new Error(c.name + ': froze twice');
  return { name: c.name, order: before, input: { issued: ISSUED, tax: VAT15, settings: c.settings, now: NOW }, frozen, note: JSON.parse(JSON.stringify(note)) };
});
// The notes add up to the invoice: with a later note, the frozen figures are the share it was counted at.
{
  const c = FREEZE[2];
  const want = R.bookedFigures(c.order, c.order.creditNotes[0], VAT15);
  const got = c.note.vat;
  if (Math.abs(want.vat - got.vat) > 1e-9 || Math.abs(want.total - got.total) > 1e-9) throw new Error('the later-note case moved its share');
}

const text = JSON.stringify({
  about: 'A credit note reprints as issued (#3197 review). facts: lib/invoice-reversal.js creditNotePaperFacts(note, host) — a kept seller field, empty included, else host; qr on/off by issued.zatcaQr, live without. qr: creditNoteQr(order, note, { settings, sellerName, vatNumber, figures }).show follows the mark over today\'s switch. freeze: freezeCarriedNote(order, order.creditNotes[0], input) → frozen, and the note after (a second call with other values changes nothing). Written by scripts/write-credit-note-reprint-vectors.js.',
  facts: FACTS, qr: QR, freeze: FREEZE,
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/credit-note-reprint-vectors.json is not what the rules say: run node scripts/write-credit-note-reprint-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/credit-note-reprint-vectors.json');
}
