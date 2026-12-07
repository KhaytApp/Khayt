#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for an issued invoice's tax and seller (lib/invoice-document.js invoiceTaxOf,
 * stampInvoiceTax, issuedSettings), for the Mac's and the iPhone's ports. An issued invoice was
 * redrawn from TODAY's settings, so a reprint after a rate, mode, VAT number or name change showed
 * different VAT and a different seller from the paper the customer holds (Dev Hub, Dec 7, before
 * #3119). Each case stamps a job with the settings of the day it was issued, then draws it with the
 * settings of a later day, and states what the issued invoice must say: the profile (lib/tax.js
 * profileFromSettings of the drawn settings), its VAT figures for the job's price, the VAT number,
 * and the seller's name and address in English and Arabic (lib/content-languages.js read).
 *
 *   node scripts/write-invoice-tax-stamp-vectors.js          write test/fixtures/invoice-tax-stamp-vectors.json
 *   node scripts/write-invoice-tax-stamp-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const T = require('../lib/tax.js');
const D = require('../lib/invoice-document.js');
const N = require('../lib/order-new.js');
const L = require('../lib/content-languages.js');
require('../lib/pnl-report.js');
const M = require('../lib/order-money.js');
const VR = require('../lib/vat-return.js');
const J = require('../lib/journal-rows.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'invoice-tax-stamp-vectors.json');

const SA = { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia', addrAr: 'الرياض', currency: 'SAR', enableZatca: true };

const CASES = [
  { name: 'drawn on the day it was issued: the stamp says what today says',
    price: 980, issued: SA, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'the rate moved from 15% to 20% after issue: the invoice keeps 15%',
    price: 980, issued: SA, later: Object.assign({}, SA, { vatRate: 20 }),
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'the VAT number, the name and the address changed after issue: the invoice keeps its seller',
    price: 980, issued: SA, later: Object.assign({}, SA, { vat: '399999999999993', bizEn: 'New Name Ltd', bizAr: 'اسم جديد', addrEn: 'Jeddah' }),
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'a language added after issue does not appear on the old invoice (its Arabic name is the one it had)',
    price: 100, issued: Object.assign({}, SA, { bizAr: '' }), later: Object.assign({}, SA, { bizAr: 'اسم أضيف لاحقًا' }),
    for: { percent: 15, mode: 'inclusive', vat: 13.04, total: 100, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'Al-Athar 3D Print Studio', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'the shop moved from tax-inclusive to tax-on-top after issue: the invoice stays inclusive',
    price: 115, issued: SA, later: Object.assign({}, SA, { tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } }),
    for: { percent: 15, mode: 'inclusive', vat: 15, total: 115, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'issued tax-on-top with two rates: both kept, the tax on top of the price',
    price: 1000, issued: { vat: '27AAAAA0000A1Z5', bizEn: 'Pune Prints', tax: { name: 'GST', mode: 'exclusive', registration: 'GSTIN', rates: [{ id: 'cgst', label: 'CGST', percent: 9 }, { id: 'sgst', label: 'SGST', percent: 9 }] } },
    later: { vat: '27AAAAA0000A1Z5', bizEn: 'Pune Prints', tax: { name: 'GST', mode: 'exclusive', registration: 'GSTIN', rates: [{ id: 'gst', label: 'GST', percent: 12 }] } },
    for: { percent: 18, mode: 'exclusive', vat: 180, total: 1180, vatNumber: '27AAAAA0000A1Z5', bizEn: 'Pune Prints', bizAr: 'Pune Prints', addrEn: '' } },
  { name: 'not registered when issued, registered since: the invoice still charges no tax and names no VAT number',
    price: 500, issued: { bizEn: 'Small Shop' }, later: { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Small Shop' },
    for: { percent: 0, mode: 'inclusive', vat: 0, total: 500, vatNumber: '', bizEn: 'Small Shop', bizAr: 'Small Shop', addrEn: '' } },
  { name: 'zero-rated when issued (a VAT number, no rate): the number is kept and the tax is nil',
    price: 500, issued: { vat: '300000000000003', bizEn: 'Zero Rated Co' }, later: { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Zero Rated Co' },
    for: { percent: 0, mode: 'inclusive', vat: 0, total: 500, vatNumber: '300000000000003', bizEn: 'Zero Rated Co', bizAr: 'Zero Rated Co', addrEn: '' } },
  { name: 'a job issued before the stamp existed draws live, as it always did',
    price: 980, issued: null, later: Object.assign({}, SA, { vatRate: 20 }),
    for: { percent: 20, mode: 'inclusive', vat: 163.33, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'a stamp that is not usable (synced garbage: rates not a list) draws live',
    price: 980, stamp: { mode: 'inclusive', rates: 'x', vatNumber: '1' }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'compound rates are kept: 5% then 9.975% on the base plus the first (tax on top)',
    price: 100, issued: { bizEn: 'Montreal Prints', vat: 'QC1', tax: { name: 'GST/QST', mode: 'exclusive', registration: 'GST No.', rates: [{ id: 'gst', label: 'GST', percent: 5 }, { id: 'qst', label: 'QST', percent: 9.975, compound: true }] } },
    later: { bizEn: 'Montreal Prints', vat: 'QC1', tax: { name: 'GST', mode: 'exclusive', registration: 'GST No.', rates: [{ id: 'gst', label: 'GST', percent: 5 }] } },
    for: { percent: 14.975, mode: 'exclusive', vat: 15.47, total: 115.47, vatNumber: 'QC1', bizEn: 'Montreal Prints', bizAr: 'Montreal Prints', addrEn: '' }, owed: 115.47 },
  { name: 'issued tax-on-top, the shop moved to tax-inclusive since: still on top (100 owes 115)',
    price: 100, issued: Object.assign({}, SA, { tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } }), later: SA,
    for: { percent: 15, mode: 'exclusive', vat: 15, total: 115, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' }, owed: 115 },
  { name: 'issued 1000 + 15% on top (1150), the rate moved to 20%: 1150 is still what is owed, not 1200',
    price: 1000, issued: { bizEn: 'X', vat: '1', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } },
    later: { bizEn: 'X', vat: '1', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 20 }] } },
    for: { percent: 15, mode: 'exclusive', vat: 150, total: 1150, vatNumber: '1', bizEn: 'X', bizAr: 'X', addrEn: '' }, owed: 1150 },
  { name: 'settings absent or empty when the number was given: NO stamp (one from nothing would print no VAT and no seller for good)',
    price: 980, issued: {}, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'unusable stamp: a percent written as text',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: '15' }], vatNumber: '1', seller: { bizEn: 'X' } }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'unusable stamp: a VAT number that is not text',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: 10 }], vatNumber: 300000000000003, seller: { bizEn: 'X' } }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'unusable stamp: no seller',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: 10 }], vatNumber: '1' }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'unusable stamp: a seller name that is not text',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: 10 }], vatNumber: '1', seller: { bizEn: 7 } }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'unusable stamp: rates summing past 100%',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'a', percent: 60 }, { id: 'b', percent: 50 }], vatNumber: '1', seller: { bizEn: 'X' } }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'boundary: a 0% rate is a usable stamp that charges nothing (today’s 15% does not apply)',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: 0 }], vatNumber: '1', seller: { bizEn: 'X' } }, later: SA,
    for: { percent: 0, mode: 'inclusive', vat: 0, total: 980, vatNumber: '1', bizEn: 'X', bizAr: 'X', addrEn: '' } },
  { name: 'boundary: a 100% rate is usable (200 inclusive is 100 + 100)',
    price: 200, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: 100 }], vatNumber: '1', seller: { bizEn: 'X' } }, later: SA,
    for: { percent: 100, mode: 'inclusive', vat: 100, total: 200, vatNumber: '1', bizEn: 'X', bizAr: 'X', addrEn: '' } },
  { name: 'a stamp’s unknown seller key is dropped, its known ones kept',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: 15 }], vatNumber: '1', seller: { bizEn: 'Kept', smtpPass: 'x' } }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '1', bizEn: 'Kept', bizAr: 'Kept', addrEn: '' } },
  { name: 'a stamp with a rate over 100% is not usable and draws live',
    price: 980, stamp: { mode: 'inclusive', rates: [{ id: 'vat', percent: 150 }], vatNumber: '1', seller: { bizEn: 'X' } }, later: SA,
    for: { percent: 15, mode: 'inclusive', vat: 127.83, total: 980, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'numbered while the settings were LOST (only settingsLostAt and the counter): no stamp, the job is held and draws live; restored to 15% on top, a 1000 job owes 1150',
    price: 1000, issued: { settingsLostAt: '2026-12-07T09:00:00.000Z', invNumNext: 4, invNumYear: 2026 },
    later: Object.assign({}, SA, { taxMode: 'exclusive', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } }),
    held: true, owed: 1150,
    for: { percent: 15, mode: 'exclusive', vat: 150, total: 1150, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'held, then its number asked for again with the settings still lost: still held, still no stamp',
    price: 1000, issued: { settingsLostAt: '2026-12-07T09:00:00.000Z', invNumNext: 4, invNumYear: 2026 },
    then: { settingsLostAt: '2026-12-07T09:00:00.000Z', invNumNext: 5, invNumYear: 2026 },
    later: SA, held: true,
    for: { percent: 15, mode: 'inclusive', vat: 130.43, total: 1000, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
  { name: 'held, then its number asked for again once the settings are back: stamped then, and that stamp is kept when the rate moves later',
    price: 1000, issued: { settingsLostAt: '2026-12-07T09:00:00.000Z', invNumNext: 4, invNumYear: 2026 },
    then: SA, later: Object.assign({}, SA, { vatRate: 20 }), held: false,
    for: { percent: 15, mode: 'inclusive', vat: 130.43, total: 1000, vatNumber: '300000000000003', bizEn: 'Al-Athar 3D Print Studio', bizAr: 'استوديو الأثر', addrEn: 'Riyadh, Saudi Arabia' } },
];

function run(c) {
  // Issued THROUGH THE REAL NUMBERING PATH (lib/order-new.js ensureInvoiceNumber, which writes the
  // counter into the settings and then stamps), not by calling the stamp: the Mac lane's #3120 find
  // was a counter making empty settings look loaded.
  const order = { id: 'QUO-2026-0001', jobNumber: 'QUO-2026-0001', status: 'pending', quoteAcceptedAt: '2026-12-01', price: c.price };
  if (c.issued) {
    const given = N.ensureInvoiceNumber(order, JSON.parse(JSON.stringify(c.issued)), 2026, [], []);
    if (!given) throw new Error(`${c.name}: no number was given`);
  }
  // A number asked for AGAIN (lib/order-new.js ensureInvoiceNumber on a job that has one): gives none,
  // and stamps a job held while the settings were lost, if these settings are real.
  if (c.then && N.ensureInvoiceNumber(order, JSON.parse(JSON.stringify(c.then)), 2026, [], [])) throw new Error(`${c.name}: a second number was given`);
  if (c.held !== undefined && !!order.invoiceTaxHeld !== c.held) throw new Error(`${c.name}: held ${!!order.invoiceTaxHeld}, the case is for ${c.held}`);
  if (c.held && order.invoiceTax) throw new Error(`${c.name}: a held job carries a stamp`);
  if (c.stamp) order.invoiceTax = c.stamp;
  if (order.invoiceTax) {
    const stampedOnce = JSON.stringify(order.invoiceTax);
    D.stampInvoiceTax(order, c.later);   // a second stamp never changes the first
    if (JSON.stringify(order.invoiceTax) !== stampedOnce) throw new Error(`${c.name}: a second stamp changed the first`);
  }
  const S = D.issuedSettings(order, c.later);
  const p = T.profileFromSettings(S);
  const tax = T.computeTax(c.price, p);
  // What is owed, the VAT return's line and the ZATCA submission, for the same job on the same later
  // day: one invoice, so all four say what the paper says.
  const owed = M.orderGrossRaw(order, { settings: c.later });
  const job = Object.assign({}, order, { status: 'completed', date: '2026-12-01' });
  const ret = VR.boxes([job], [], { settings: c.later, from: '2026-12-01', to: '2026-12-31', revenueOf: (o) => +o.price || 0 });
  const x = D.zatcaXmlFields(job, c.later, { uuid: 'u1', invoiceCounter: 1, lang: 'en' });
  const xml = { total: x.total, subtotal: x.subtotal, vatAmount: x.vatAmount, vatRate: x.vatRate, vatNumber: x.vatNumber, sellerName: x.sellerName };
  if (xml.total !== tax.total || xml.vatAmount !== tax.taxTotal) throw new Error(`${c.name}: the submission ${JSON.stringify(xml)} is not the printed invoice`);
  if (owed !== (p.mode === 'exclusive' && p.rates.length ? tax.total : c.price)) throw new Error(`${c.name}: owed ${owed}, the invoice bills ${tax.total}`);
  // The journal export, as renderer/integrations.js books it (the job's own split, lib/tax.js
  // profileForOrder): its receivable is what is owed, or it never clears (#3120 re-review N1).
  const rows = J.journalRowsFor(job, { orders: [job], settings: c.later, currency: 'SAR',
    net: (pp) => { const t = T.computeTax(pp, T.profileForOrder(job, c.later)); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
  const ar = rows.find((r) => r[2] === 'Invoice' && r[4] === 'Accounts Receivable');
  const journalAR = ar ? +ar[5] : null;
  if (journalAR !== owed) throw new Error(`${c.name}: the journal books ${journalAR} receivable, ${owed} is owed`);
  const retVat = Math.round(ret.box3 * 100) / 100;
  if (p.rates.length && retVat !== tax.taxTotal) throw new Error(`${c.name}: the VAT return says ${retVat}, the invoice ${tax.taxTotal}`);
  return {
    owed, journalAR, vatReturn: { box1: Math.round(ret.box1 * 100) / 100, box2: Math.round(ret.box2 * 100) / 100, box3: retVat }, xml,
    stamp: order.invoiceTax || null, held: !!order.invoiceTaxHeld,
    drawn: {
      percent: Math.round(p.rates.reduce((s, r) => s + r.percent, 0) * 10000) / 10000,
      mode: p.mode, vat: tax.taxTotal, total: tax.total,
      vatNumber: String(S.vat || ''),
      bizEn: L.read(S, 'biz', 'en', S), bizAr: L.read(S, 'biz', 'ar', S), addrEn: L.read(S, 'addr', 'en', S),
    },
  };
}

function build() {
  return {
    about: 'lib/invoice-document.js invoiceTaxOf / stampInvoiceTax / issuedSettings. `issued`: the settings on the day the number was given (null: a job from before the stamp); `stamp`: a stamp given as is (synced data); `then`: settings its number is asked for with AGAIN (lib/order-new.js ensureInvoiceNumber gives none, and stamps a job `held` because its settings were lost — `settingsLostAt` — if these are real); `held`: the job carries `invoiceTaxHeld` after that (no stamp); `later`: the settings the invoice is drawn with. `drawn` is what the issued invoice must say; `owed` (lib/order-money.js orderGrossRaw), `journalAR` (the receivable lib/journal-rows.js books for the invoice, split per job), `vatReturn` (lib/vat-return.js boxes, the job alone, completed 2026-12-01) and `xml` (lib/invoice-document.js zatcaXmlFields, the Phase 2 submission) are the same job on the same later day, and the generator refuses any that disagree with the paper. Written by scripts/write-invoice-tax-stamp-vectors.js.',
    vectors: CASES.map((c) => {
      const out = run(c);
      if (JSON.stringify(out.drawn) !== JSON.stringify(c.for)) throw new Error(`${c.name}: drew ${JSON.stringify(out.drawn)}, the case is for ${JSON.stringify(c.for)}`);
      if (c.owed !== undefined && out.owed !== c.owed) throw new Error(`${c.name}: owed ${out.owed}, the case is for ${c.owed}`);
      // `then` and `held` only on the cases that have them (#3120 follow-up), so the earlier cases read as before.
      return Object.assign({ name: c.name, price: c.price, issued: c.issued || null }, c.then ? { then: c.then } : {},
        { givenStamp: c.stamp || null, later: c.later, stamp: out.stamp }, c.held !== undefined ? { held: out.held } : {},
        { drawn: out.drawn, owed: out.owed, journalAR: out.journalAR, vatReturn: out.vatReturn, xml: out.xml });
    }),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/invoice-tax-stamp-vectors.json is not what the rule says: run node scripts/write-invoice-tax-stamp-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote', path.relative(path.join(__dirname, '..'), OUT));
}
