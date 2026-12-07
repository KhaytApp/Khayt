'use strict';
/**
 * The VAT a credit note reverses (#3119; lib/invoice-reversal.js): split by remainder in the tax the
 * invoice was issued with, stamped on the note, printed with the seller's VAT number and address, a
 * Phase 1 QR, and booked in the journal at the figures its paper prints.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const T = require('../lib/tax.js');
const R = require('../lib/invoice-reversal.js');
const D = require('../lib/invoice-document.js');
const J = require('../lib/journal-rows.js');

const SA = { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };
const ON_TOP = { mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

test('the vectors are what the rule says (regenerate with scripts/write-credit-note-vat-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-credit-note-vat-vectors.js'), '--check'], { stdio: 'pipe' });
  assert.ok(JSON.parse(read('test/fixtures/credit-note-vat-vectors.json')).vectors.length >= 10);
});

test('an invoice\'s split is computeTax\'s to the cent, both modes, one and two rates, compound', () => {
  const profiles = [SA, ON_TOP, { mode: 'exclusive', rates: [{ percent: 9 }, { percent: 9 }] }, { mode: 'inclusive', rates: [{ percent: 5 }, { percent: 9.975, compound: true }] }];
  for (let c = 1; c < 120000; c += 7) {
    for (const p of profiles) {
      const a = R.invoiceSplit(c / 100, p, 2);
      const b = T.computeTax(c / 100, p);
      assert.deepEqual([a.net, a.vat, a.total], [b.subtotal, b.taxTotal, b.total], `${c / 100} ${p.mode}`);
    }
  }
});

test('any run of notes: a full credit gives back the invoice exactly; every prefix is the VAT return\'s remainder', () => {
  const r = rng(3119);
  for (let i = 0; i < 2000; i++) {
    const profile = r() < 0.5 ? SA : ON_TOP;
    const price = Math.round(r() * 500000) / 100 + 0.01;
    const order = { id: 'J', price };
    let left = price;
    while (left >= 0.01) {
      const amt = r() < 0.3 ? left : Math.max(0.01, Math.round(r() * left * 100) / 100);
      const out = R.creditNote(order, { amount: amt, now: 'x', id: 'n' + order.creditNotes?.length, tax: profile, digits: 2 });
      assert.equal(out.ok, true);
      left = R.creditRoom(order, 2);
      // What has been reversed so far is the invoice less the split of what is left: the VAT return's figure.
      const done = order.creditNotes.reduce((s, n) => s + n.vat.vat, 0);
      const expect = T.computeTax(price, profile).taxTotal - T.computeTax(Math.round((price - R.credited(order)) * 100) / 100, profile).taxTotal;
      assert.equal(R.roundAt(done, 2), R.roundAt(expect, 2), `price ${price}, after ${order.creditNotes.length} notes`);
    }
    const inv = T.computeTax(price, profile);
    const sum = (k) => R.roundAt(order.creditNotes.reduce((s, n) => s + n.vat[k], 0), 2);
    assert.equal(sum('vat'), inv.taxTotal, `full credit VAT, ${price}`);
    assert.equal(sum('total'), inv.total, `full credit total, ${price}`);
  }
});

test('a stamp that is not a usable figure (synced data) is worked out again, never printed', () => {
  const order = { id: 'J', price: 115, creditNotes: [{ id: 'a', amount: 50, vat: { net: 'x', vat: 1, total: 1 } }] };
  assert.deepEqual(R.creditNoteFigures(order, order.creditNotes[0], SA, 2), { net: 43.48, vat: 6.52, total: 50, percent: 15, mode: 'inclusive' });
  order.creditNotes[0].vat = { net: 10, vat: 1, total: 50, percent: 15 };   // does not add up
  assert.equal(R.creditNoteFigures(order, order.creditNotes[0], SA, 2).vat, 6.52);
});

test('the journal books a stamped note at the figures its paper prints', () => {
  const o = { id: 'J', price: 980, date: '2026-11-28', status: 'completed' };
  D.stampInvoiceTax(o, { enableVat: true, vatRate: 15, bizEn: 'X' });
  R.creditNote(o, { amount: 333.33, now: '2026-12-01T10:00:00Z', id: 'a', number: 'CN-2026-0001', tax: SA, digits: 2 });
  const rows = J.journalRowsFor(o, { orders: [o], currency: 'SAR', net: (p) => { const t = T.computeTax(p, SA); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
  const vatRow = rows.find((r) => r[2] === 'Credit Note' && r[4] === 'VAT Payable');
  const arRow = rows.find((r) => r[2] === 'Credit Note' && r[4] === 'Accounts Receivable');
  assert.equal(+vatRow[5], o.creditNotes[0].vat.vat);
  assert.equal(+arRow[6], o.creditNotes[0].vat.total);
});

test('the document: seller VAT number and address, Net / VAT / Total as negatives, the QR box; the not-registered shop the total alone', () => {
  const t = (k, v) => (v ? `${k}:${JSON.stringify(v)}` : k);
  const o = { id: 'J', price: 115 };
  const r = R.creditNote(o, { amount: 50, now: '2026-12-07T10:00:00Z', id: 'a', tax: SA, digits: 2,
    issued: { shopName: 'Al-Athar', vatNumber: '300000000000003', shopAddress: 'Riyadh' } });
  const html = R.creditNoteHtml(o, r.note, { t, settings: { enableZatca: true }, taxProfile: SA, digits: 2, qr: { show: true }, qrSvg: '<svg id="q"/>' }).html;
  for (const want of ['<bdi>VAT 300000000000003</bdi>', '<p>Riyadh</p>', 'cn.net_amount', '<bdi>−43.48</bdi>', '<bdi>−6.52</bdi>', '<bdi>−50.00</bdi>', '<svg id="q"/>']) {
    assert.ok(html.includes(want), want);
  }
  const plain = { id: 'K', price: 500 };
  const r2 = R.creditNote(plain, { amount: 100, now: 'x', id: 'b', tax: { mode: 'inclusive', rates: [] }, digits: 2 });
  const h2 = R.creditNoteHtml(plain, r2.note, { t }).html;
  assert.ok(!h2.includes('cn.net_amount') && !h2.includes('qr-box') && h2.includes('<bdi>−100.00</bdi>'));
});

test('a Kuwaiti dinar credit is kept to the fils; two digits stay the default', () => {
  const o = { id: 'J', price: 10.5 };
  assert.equal(R.creditRoom(o, 3), 10.5);
  R.creditNote(o, { amount: 3.333, now: 'x', id: 'a', digits: 3 });
  assert.equal(o.creditNotes[0].amount, 3.333);
  const p = { id: 'P', price: 10.5 };
  R.creditNote(p, { amount: 3.333, now: 'x', id: 'a' });
  assert.equal(p.creditNotes[0].amount, 3.33, 'without digits, as before');
});

test('the desktop issues the note in the invoice\'s issued tax and draws its QR', () => {
  const s = read('renderer/invoicing.js');
  const fn = s.slice(s.indexOf('async function generateCreditNote('), s.indexOf('function generateDeliveryNote('));
  assert.match(fn, /const S = InvoiceDocument\(\)\.issuedSettings\(order, settings\);\s*const taxProfile = KhaytTax\.profileFromSettings\(S\);/);
  assert.match(fn, /tax: taxProfile, digits,/);
  assert.match(fn, /const qr = R\.creditNoteQr\(order, out\.note, \{ settings: S, sellerName: issued\.shopName, vatNumber: issued\.vatNumber, figures \}\);/);
  assert.match(fn, /qrSvg = await window\.hubAPI\.generateQR\(buildZatcaTLV\(qr\.fields\)/);
  assert.match(s, /const creditRoom = Reversal\(\)\.creditRoom\(order, cnDigits\);/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    assert.ok(g.KhaytLocales[l]['cn.net_amount'], l);
  }
  assert.equal(read('mac/KhaytCore/Sources/KhaytCore/JS/invoice-reversal.js'), read('lib/invoice-reversal.js'), 'the Mac and the iPhone run this very file');
});
