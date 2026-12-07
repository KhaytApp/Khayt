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
      const out = R.creditNote(order, { amount: amt, now: 'x', id: 'n' + order.creditNotes?.length, tax: profile });
      assert.equal(out.ok, true);
      left = R.creditRoom(order);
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

test('#3122: a note is worked to its invoice\'s digits — two for every job from before, three for one stamped at three', () => {
  const ten = { mode: 'inclusive', rates: [{ percent: 10 }] };
  const old = { id: 'B', price: 10 };
  R.creditNote(old, { amount: 10, now: 'x', id: 'a', tax: ten, digits: 3 });
  assert.equal(old.creditNotes[0].vat.vat, T.computeTax(10, ten).taxTotal, 'a profile without digits is two: the 0.91 its invoice charged');
  assert.equal(old.creditNotes[0].vat.vat, 0.91);
  const fils = { id: 'F', price: 10 };
  const ten3 = Object.assign({ digits: 3 }, ten);
  R.creditNote(fils, { amount: 3.3333, now: 'x', id: 'a', tax: ten3 });
  assert.equal(fils.creditNotes[0].amount, 3.333, 'to the fils');
  R.creditNote(fils, { now: 'x', id: 'b', tax: ten3 });
  const sum = (k) => R.roundAt(fils.creditNotes.reduce((s, n) => s + n.vat[k], 0), 3);
  assert.equal(sum('vat'), T.computeTax(10, ten3).taxTotal, 'the notes give back the 0.909 the invoice charged');
  assert.equal(T.computeTax(10, ten3).taxTotal, 0.909);
});

test('#3132 review 2: unstamped notes (an older app) then stamped ones always close the invoice exactly, and the journal agrees', () => {
  const J = require('../lib/journal-rows.js');
  const r = rng(3132);
  for (let i = 0; i < 3000; i++) {
    const profile = r() < 0.5 ? SA : ON_TOP;
    const price = Math.round(r() * 300000) / 100 + 1;
    const order = { id: 'J', price, status: 'completed', date: '2026-11-28', creditNotes: [] };
    // One to three notes as an older app wrote them, then stamped ones for the rest.
    const olds = 1 + Math.floor(r() * 3);
    for (let k = 0; k < olds && R.creditRoom(order) > 0.02; k++) {
      order.creditNotes.push({ id: 'o' + k, number: 'CN-O' + k, amount: Math.max(0.01, Math.round(r() * R.creditRoom(order) * 50) / 100) });
    }
    let k = 0;
    while (R.creditRoom(order) >= 0.01) {
      const left = R.creditRoom(order);
      const amt = r() < 0.4 ? left : Math.max(0.01, Math.round(r() * left * 100) / 100);
      assert.equal(R.creditNote(order, { amount: amt, now: 'x', id: 's' + k, number: 'CN-S' + k++, tax: profile }).ok, true);
    }
    const inv = T.computeTax(price, profile);
    const figs = order.creditNotes.map((n) => R.creditNoteFigures(order, n, profile));
    for (const [k2, want] of [['vat', inv.taxTotal], ['total', inv.total]]) {
      assert.equal(R.roundAt(figs.reduce((s, f) => s + f[k2], 0), 2), want, `price ${price}, ${profile.mode}: ${k2}`);
    }
    const rows = J.journalRowsFor(order, { orders: [order], currency: 'SAR', net: (p) => { const t = T.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
    for (const acct of ['Revenue', 'VAT Payable', 'Accounts Receivable']) {
      const bal = R.roundAt(rows.filter((row) => row[4] === acct && (row[2] === 'Invoice' || row[2] === 'Credit Note')).reduce((s, row) => s + (+row[5] || 0) - (+row[6] || 0), 0), 2);
      assert.equal(bal + 0, 0, `price ${price}, ${profile.mode}: ${acct} left at ${bal}`);   // + 0: -0 is nothing left too
    }
    const M = require('../lib/order-money.js');
    const ctx = { settings: { currency: 'SAR', tax: profile }, clients: [] };
    assert.equal(R.roundAt(M.orderDueRaw(order, ctx) - M.orderCreditedDueRaw(order, ctx), 2) + 0, 0, `price ${price}, ${profile.mode}: still owed after a full credit`);
  }
});

test('#3132 review 4: a reprint never changes a paper already given (a legacy over-credit reprints its own amount)', () => {
  const o = { id: 'J', price: 100, creditNotes: [{ id: 'a', amount: 80 }, { id: 'b', amount: 80 }] };
  for (const n of o.creditNotes) assert.equal(R.creditNoteFigures(o, n).total, 80);
  const html = R.creditNoteHtml(o, o.creditNotes[1], { t: (k) => k }).html;
  assert.ok(html.includes('<bdi>−80.00</bdi>') && !html.includes('−20.00'));
});

test('#3132 review 5: on a tax-on-top shop, what is owed drops by exactly what the note prints', () => {
  require('../lib/tax.js');
  const M = require('../lib/order-money.js');
  const D = require('../lib/invoice-document.js');
  const r = rng(5);
  for (let i = 0; i < 4000; i++) {
    const price = Math.round(r() * 300000) / 100 + 1;
    const o = { id: 'J', price, currency: 'SAR' };
    D.stampInvoiceTax(o, { bizEn: 'X', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } });
    const before = M.orderGrossRaw(o, {}) - M.orderCreditedDueRaw(o, {});
    const out = R.creditNote(o, { amount: Math.max(0.01, Math.round(r() * price * 100) / 100), now: 'x', id: 'a', tax: ON_TOP });
    const after = M.orderGrossRaw(o, {}) - M.orderCreditedDueRaw(o, {});
    assert.equal(R.roundAt(before - after, 2), out.note.vat.total, `price ${price}, note ${out.note.amount}`);
  }
});

test('order-money reads a stamp by the same rule as stampedFigures (it keeps its own copy: no extra global)', () => {
  const src = read('lib/order-money.js');
  const fn = new Function(src.slice(src.indexOf('  function stampedCreditTotal('), src.indexOf('\n  }\n', src.indexOf('  function stampedCreditTotal(')) + 4) + '; return stampedCreditTotal;')();
  const r = rng(8);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  for (let i = 0; i < 20000; i++) {
    const net = pick([10, 43.48, -1, NaN, 'x', 869.57, 0, -885]);
    const vat = pick([6.52, 1, 0, -0.5, 130.43, 1000]);
    const v = pick([null, 'x', { net, vat, total: pick([net + vat, 50, 1000, 16.52, -2]), percent: pick([15, -1, 0, 'y']), mode: pick(['inclusive', 'exclusive', undefined]) }]);
    const amt = pick([50, 10, 43.48, 1000, 16.52]);
    const want = R.stampedFigures(v, amt);
    assert.equal(fn(v, amt), want ? want.total : null, JSON.stringify([v, amt]));
  }
});

test('#3132 re-check A: a new note never stamps a VAT below nothing or above its total, and the journal still balances', () => {
  const J = require('../lib/journal-rows.js');
  const o = { id: 'J', price: 4.41, status: 'completed', date: '2026-11-28', creditNotes: [] };
  R.creditNote(o, { amount: 2.16, now: 'x', id: 'a', number: 'CN-A', tax: SA });
  o.creditNotes.push({ id: 'b', number: 'CN-B', amount: 0.88 });
  const out = R.creditNote(o, { amount: 0.01, now: 'x', id: 'c', number: 'CN-C', tax: SA });
  assert.ok(out.note.vat.vat >= 0 && out.note.vat.vat <= out.note.vat.total, JSON.stringify(out.note.vat));
  const r = rng(41);
  for (let i = 0; i < 20000; i++) {
    const profile = r() < 0.5 ? SA : ON_TOP;
    const ord = { id: 'J', price: Math.round(r() * 2000) / 100 + 0.05, status: 'completed', date: '2026-11-28', creditNotes: [] };
    for (let k = 0; k < 6 && R.creditRoom(ord) >= 0.01; k++) {
      const amt = Math.max(0.01, Math.round(r() * R.creditRoom(ord) * 100) / 100);
      if (r() < 0.4) ord.creditNotes.push({ id: 'u' + k, number: 'CN-U' + k, amount: amt });
      else {
        const n = R.creditNote(ord, { amount: amt, now: 'x', id: 's' + k, number: 'CN-S' + k, tax: profile }).note;
        assert.ok(n.vat.vat >= 0 && n.vat.vat <= n.vat.total && n.vat.net >= 0, JSON.stringify([ord.price, n.vat]));
      }
    }
    const rows = J.journalRowsFor(ord, { orders: [ord], currency: 'SAR', net: (p) => { const t = T.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
    for (const doc of new Set(rows.filter((x) => x[2] === 'Credit Note').map((x) => x[1]))) {
      const own = rows.filter((x) => x[1] === doc && x[2] === 'Credit Note');
      assert.equal(R.roundAt(own.reduce((s, x) => s + (+x[5] || 0) - (+x[6] || 0), 0), 2) + 0, 0, `${ord.price} ${doc} unbalanced`);
    }
  }
});

test('#3132 re-check B: an unstamped note is booked, owed and remaindered by one rule (160.20 + 15%, 0.90 then the rest)', () => {
  const J = require('../lib/journal-rows.js');
  const M = require('../lib/order-money.js');
  const D = require('../lib/invoice-document.js');
  const o = { id: 'J', price: 160.2, currency: 'SAR', status: 'completed', date: '2026-11-28', creditNotes: [{ id: 'u', number: 'CN-U', amount: 0.9 }] };
  D.stampInvoiceTax(o, { bizEn: 'X', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } });
  R.creditNote(o, { now: 'x', id: 's', number: 'CN-S', tax: ON_TOP });
  const rows = J.journalRowsFor(o, { orders: [o], currency: 'SAR', net: (p) => { const t = T.computeTax(p, ON_TOP); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
  for (const acct of ['Revenue', 'VAT Payable', 'Accounts Receivable']) {
    const bal = R.roundAt(rows.filter((x) => x[4] === acct).reduce((s, x) => s + (+x[5] || 0) - (+x[6] || 0), 0), 2);
    assert.equal(bal + 0, 0, acct);
  }
  assert.equal(R.roundAt(M.orderGrossRaw(o, {}) - M.orderCreditedDueRaw(o, {}), 2) + 0, 0, 'nothing left owed');
});

test('#3132 re-check: notes already issued (unstamped) keep main\'s journal rows and what is owed, to the bit', () => {
  // main's arithmetic before #3119, written out: the journal books each note at its share of the bill,
  // rounded with Math.round at the currency's digits in turn; what is owed scales their SUM once.
  require('../lib/currencies.js');
  const J = require('../lib/journal-rows.js');
  const M = require('../lib/order-money.js');
  const r = rng(54);
  for (const cur of ['SAR', 'BHD', 'JPY']) for (const mode of ['inclusive', 'exclusive']) for (let i = 0; i < 1500; i++) {
    const prof = { mode, rates: [{ id: 'vat', label: 'VAT', percent: [15, 5, 10][i % 3] }] };
    const price = Math.round((0.5 + r() * (r() < 0.3 ? 20 : 2000)) * 100) / 100;
    const notes = []; let left = price;
    for (let k = 0; k < 1 + (i % 3) && left > 0.02; k++) {
      const amt = Math.max(0.01, Math.round(r() * left * 0.7 * 100) / 100);
      notes.push({ id: 'n' + k, number: 'CN-' + k, amount: amt, issuedAt: '2026-02-01T10:00:00Z' });
      left = Math.round((left - amt) * 100) / 100;
    }
    const o = { id: 'J', price, currency: cur, status: 'completed', date: '2026-01-01', creditNotes: notes };
    const net = (p) => { const t = T.computeTax(p, prof); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; };
    const rows = J.journalRowsFor(o, { orders: [o], currency: cur, net }).filter((x) => x[2] === 'Credit Note');
    const dg = globalThis.KhaytCurrencies.minorDigits(cur);
    const rd = (n) => Math.round(n * Math.pow(10, dg)) / Math.pow(10, dg);
    const t = net(price); const vat = rd(t.taxTotal); const bill = rd(rd(t.subtotal) + vat);
    const gross = bill > price ? bill / price : 1;
    const want = [];
    for (const n of notes) {
      if (!(rd(n.amount) > 0)) continue;   // a note under the currency's least unit books nothing, as on main
      const g = rd(rd(n.amount) * gross); const gv = bill > 0 ? rd(g * vat / bill) : 0;
      want.push(['Revenue', rd(g - gv).toFixed(dg), '']);
      if (gv > 0) want.push(['VAT Payable', gv.toFixed(dg), '']);
      want.push(['Accounts Receivable', '', g.toFixed(dg)]);
    }
    assert.deepEqual(rows.map((x) => x.slice(4, 7)), want, `${cur} ${mode} ${price} ${JSON.stringify(notes.map((n) => n.amount))}`);
    const ctx = { settings: { currency: cur, tax: prof }, clients: [] };
    const due = M.orderDueRaw(o, ctx);
    const sum = notes.reduce((s, n) => s + n.amount, 0);
    const mainOff = due > price ? Math.round(sum * (due / price) * 100) / 100 : sum;
    assert.equal(M.orderCreditedDueRaw(o, ctx), mainOff, `${cur} ${mode} ${price}: owed`);
  }
});

test('#3132 re-check C: a stamp with a debit in it is refused, by both readers', () => {
  const v = { net: -885, vat: 1000, total: 115, percent: 15 };
  assert.equal(R.stampedFigures(v, 115), null);
  assert.equal(R.stampedFigures({ net: 120, vat: -5, total: 115, percent: 15 }, 115), null);
  assert.equal(R.stampedFigures({ net: 0, vat: 115, total: 115, percent: 15 }, 115).total, 115, 'all VAT is still a credit');
});

test('#3132 review 8: a stamp is THIS note\'s, or it is not used', () => {
  const o = { id: 'J', price: 115, creditNotes: [{ id: 'a', amount: 50, vat: { net: 869.57, vat: 130.43, total: 1000, percent: 15 } }] };
  assert.equal(R.stampedFigures(o.creditNotes[0].vat, 50), null, 'a total of 1000 on a note of 50 is refused');
  assert.equal(R.creditNoteFigures(o, o.creditNotes[0], SA).total, 50, 'and the note is read as unstamped');
});

test('the desktop issues the note in the invoice\'s issued tax and draws its QR', () => {
  const s = read('renderer/invoicing.js');
  const fn = s.slice(s.indexOf('async function generateCreditNote('), s.indexOf('function generateDeliveryNote('));
  assert.match(fn, /const stampAfter = !order\.invoiceTax;\s*const S = InvoiceDocument\(\)\.issuedSettings\(order, settings\);\s*const taxProfile = KhaytTax\.profileFromSettings\(S\);/, '#3132 review 3: an unstamped invoice takes today\'s tax for its first note');
  assert.match(fn, /if \(!out\.ok\) \{[^\n]*return; \}\s*if \(stampAfter && !order\.invoiceTax\) InvoiceDocument\(\)\.stampInvoiceTax\(order, settings\);/, 're-check E: and is stamped only once the note is issued');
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
