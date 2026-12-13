'use strict';
/**
 * The printed invoice ends Total, (Credit notes), Paid, Balance due (UI review Dec 13, item A). It ended on
 * "Total due" even when the job was paid, beside a PAID stamp, so a paid invoice read as a bill. The rule is
 * lib/invoice-document.js invoicePaidRows, held by test/fixtures/invoice-paid-rows-vectors.json (the Mac
 * prints the same invoice from the same file); the paper is drawn through the real renderer/invoicing.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'order-payment']) {
  try { require(`../lib/${f}.js`); } catch (e) { /* optional */ }
}
const D = require('../lib/invoice-document.js');
const T = require('../lib/tax.js');
const { render } = require('./helpers/invoice-harness.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'invoice-paid-rows-vectors.json'), 'utf8'));

test('the vectors are what the rule writes', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-invoice-paid-rows-vectors.js'), '--check'], { stdio: 'pipe' });
  assert.ok(V.vectors.length >= 13);
});

for (const v of V.vectors) {
  test(`vectors: ${v.name}`, () => {
    const got = D.invoicePaidRows(v.order, T.profileFromSettings(v.settings), { settings: v.settings, clients: [], orders: [v.order].concat(v.book) });
    assert.deepEqual(got, v.expect);
    if (got) assert.equal(Math.round((got.total - got.credited - got.paid) * 100) || 0, Math.round(got.due * 100) || 0, 'the rows add up, to the cent');
  });
}

test('the rows add up to the cent across random jobs (Total - Credit notes - Paid = Balance due)', () => {
  let seed = 7;
  const r = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 2000; i++) {
    const cur = ['SAR', 'KWD', 'JPY', 'USD'][i % 4];
    const price = Math.round(r() * 100000) / 1000;
    const o = { id: 'R' + i, status: 'completed', currency: cur, price, paidAmount: Math.round(r() * price * 1.2 * 1000) / 1000 };
    if (r() < 0.3) o.creditNotes = [{ id: 'c', amount: Math.round(r() * price * 50) / 100 }];
    const s = { currency: cur, tax: { name: 'VAT', mode: r() < 0.5 ? 'inclusive' : 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
    const g = D.invoicePaidRows(o, T.profileFromSettings(s), { settings: s, clients: [], orders: [o] });
    if (!g) continue;
    assert.equal(Math.round((g.total - g.credited - g.paid) * 100) || 0, Math.round(g.due * 100) || 0, JSON.stringify({ o, g }));
    assert.ok(g.paid >= 0 && g.paid <= g.total + 1e-9, JSON.stringify({ o, g }));
  }
});

test('the rows are never written without the money rules: no rows, the old "Total due"', () => {
  const saved = globalThis.KhaytOrderMoney;
  delete globalThis.KhaytOrderMoney;
  try { assert.equal(D.invoicePaidRows({ id: 'A', price: 10, status: 'completed' }, {}, {}), null); } finally { globalThis.KhaytOrderMoney = saved; }
});

// ── On paper ─────────────────────────────────────────────────────────────────────────────────────────
const SHOP = { currency: 'SAR', bizEn: 'Sample Shop', enableVat: true, vatRate: 15, tax: { name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
const JOB = (extra) => Object.assign({ id: 'INV-1', invoiceNumber: 'INV-2026-0001', date: '2026-12-01', status: 'completed', price: 1150, currency: 'SAR', parts: [{ name: 'Bracket', qty: 1 }] }, extra);
const row = (html, cls) => {
  const m = html.match(new RegExp(`<div class="row ${cls}">[\\s\\S]*?<span class="label-en">([^<]*)</span>[\\s\\S]*?<span class="v">([^<]*)<`));
  return m ? { label: m[1], value: m[2] } : null;
};

test('a paid invoice: Total, Paid, Balance due 0.00, and no "Total due"', () => {
  const html = render(JOB({ paidAmount: 1150, paymentStatus: 'paid' }), { settings: SHOP });
  assert.deepEqual(row(html, 'total'), { label: 'Total', value: '1,150.00' });
  assert.deepEqual(row(html, 'paid'), { label: 'Paid', value: '1,150.00' });
  assert.deepEqual(row(html, 'grand balance-due'), { label: 'Balance due', value: '0.00' });
  assert.doesNotMatch(html, />Total due</);
  assert.match(html, /data-stamp="paid"/, 'the PAID stamp is still there');
  const at = (re) => html.search(re);
  assert.ok(at(/class="row total"/) < at(/class="row paid"/) && at(/class="row paid"/) < at(/class="row grand balance-due"/), 'in that order');
});

test('part paid: what was paid, and what is still due', () => {
  const html = render(JOB({ paidAmount: 400, paymentStatus: 'partial' }), { settings: SHOP });
  assert.equal(row(html, 'paid').value, '400.00');
  assert.equal(row(html, 'grand balance-due').value, '750.00');
  assert.equal(row(html, 'credited'), null, 'no credit-note row without a note');
});

test('a credit note gets its own row, so the paper adds up', () => {
  const html = render(JOB({ paidAmount: 500, paymentStatus: 'partial', creditNotes: [{ id: 'c', amount: 150 }] }), { settings: SHOP });
  assert.deepEqual(row(html, 'credited'), { label: 'Credit notes', value: '−150.00' });
  assert.equal(row(html, 'paid').value, '500.00');
  assert.equal(row(html, 'grand balance-due').value, '500.00');
});

test('bilingual paper: each row in both languages, as the grand row is', () => {
  const html = render(JOB({ paidAmount: 1150, paymentStatus: 'paid' }), { settings: Object.assign({}, SHOP, { contentLangs: ['ar', 'en'] }), language: 'ar' });
  const labels = {};
  for (const cls of ['total', 'paid', 'grand balance-due']) {
    const m = html.match(new RegExp(`<div class="row ${cls}">[\\s\\S]*?</div>`));
    assert.ok(m, cls);
    const two = m[0].match(/<span class="label-en">([^<]*)<\/span>\s*<span class="label-ar[^"]*">([^<]*)<\/span>/);
    assert.ok(two, `${cls} carries the second language`);
    labels[cls] = two.slice(1);
  }
  // The harness translates through English only (plain-ar.html prints "Total due" twice too); the
  // Arabic words themselves are held below, against the ar table.
  assert.deepEqual(labels.total, ['Total', 'Total']);
  const box = { globalThis: {} }; box.globalThis = box;
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'ar.js'), 'utf8'), box);
  const AR = box.KhaytLocales.ar;
  assert.deepEqual([AR['doc.total'], AR['doc.paid'], AR['doc.balance_due']], ['الإجمالي', 'المدفوع', 'الرصيد المستحق']);
});

test('a quote and a voided invoice keep "Total due" and print no Paid rows', () => {
  for (const o of [JOB({ status: 'quote' }), JOB({ voidedAt: '2026-12-03T09:00:00.000Z' })]) {
    const html = render(o, { settings: SHOP });
    assert.match(html, />Total due</, JSON.stringify(o.status || o.voidedAt));
    assert.equal(row(html, 'paid'), null);
  }
});

test('a proforma and a cancelled job keep "Total due" and print no Paid rows (#3301 review)', () => {
  const proforma = render(JOB({ paidAmount: 400, paymentStatus: 'partial' }), { settings: SHOP }, { proforma: true });
  assert.match(proforma, /proforma-watermark/, 'it is the proforma');
  assert.match(proforma, />Total due</);
  assert.equal(row(proforma, 'paid'), null);
  assert.equal(row(proforma, 'grand balance-due'), null);
  const cancelled = render(JOB({ status: 'cancelled', paidAmount: 400, paymentStatus: 'partial' }), { settings: SHOP });
  assert.match(cancelled, />Total due</);
  assert.equal(row(cancelled, 'paid'), null);
});

test('on paper, money carried in from a voided invoice is Paid: the desktop hands the document the book (#3301 review)', () => {
  const old = { id: 'B', status: 'completed', price: 300, currency: 'SAR', paidAmount: 300, paymentStatus: 'paid', voidedAt: '2026-12-02T08:00:00.000Z', date: '2026-11-30' };
  const o = JOB({ paidAmount: 850, paymentStatus: 'paid', carriedFrom: { jobId: 'B', amount: 300, currency: 'SAR', at: '2026-12-02T09:00:00.000Z', id: 'k1' } });
  const html = render(o, { settings: SHOP, printLog: [o, old] });
  assert.equal(row(html, 'paid').value, '1,150.00');
  assert.equal(row(html, 'grand balance-due').value, '0.00');
  // Without the book the carry cannot count: what the Mac printed before its engine passed `orders`.
  const blind = render(o, { settings: SHOP });
  assert.equal(row(blind, 'grand balance-due').value, '300.00', 'the book is what makes the difference');
});

test('every locale has the four labels', () => {
  for (const lang of ['en', 'ar', 'fr', 'de', 'es', 'ja', 'zh', 'tr', 'pt-BR']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', `${lang}.js`), 'utf8');
    for (const k of ['doc.total', 'doc.paid', 'doc.balance_due', 'doc.credit_notes']) assert.ok(src.includes(`"${k}": "`), `${lang} ${k}`);
  }
});

test('the desktop hands the invoice its book, so a carried-in payment counts', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  assert.match(src, /orders: typeof printLog !== 'undefined' \? printLog : \[\],/);
});

// ── Paper money is grouped (item A) ──────────────────────────────────────────────────────────────────
test('grouping vectors: the invoice and the statement copies say the same', () => {
  const S = require('../lib/shop-documents.js');
  assert.ok(V.grouping.length >= 10);
  for (const g of V.grouping) {
    assert.equal(D.groupDigits(g.input), g.expect, `invoice ${g.input}`);
    assert.equal(S.groupDigits(g.input), g.expect, `statement ${g.input}`);
  }
  assert.equal(D.groupDigits(null), null);
  assert.equal(D.groupDigits(1234567), '1,234,567');
});

test('the invoice groups every figure, though the host hands it plain ones', () => {
  const html = render(JOB({ price: 12650, paidAmount: 5000, paymentStatus: 'partial', shippingCost: 1500 }), { settings: SHOP },
    { total: '12650.00', vatAmount: '1650.00', subtotal: '11000.00', subtotalShown: '11000.00' });
  assert.equal(row(html, 'total').value, '12,650.00');
  assert.equal(row(html, 'paid').value, '5,000.00');
  assert.equal(row(html, 'grand balance-due').value, '7,650.00');
  assert.match(html, /11,000\.00/, 'the subtotal the host passed');
  assert.match(html, /1,650\.00/, 'the VAT the host passed');
  assert.match(html, /1,500\.00/, 'shipping');
  assert.doesNotMatch(html, /\b12650\.00\b|\b11000\.00\b/, 'no plain thousand left on the paper');
});

test('a quote, which still ends on "Total due", groups the total the host hands it', () => {
  const html = render(JOB({ status: 'quote', price: 12650 }), { settings: SHOP }, { total: '12650.00' });
  assert.match(html, /<div class="row grand">[\s\S]*?<span class="v">12,650\.00<span class="unit">/);
});

test('the credit note groups its figures, though the host hands it a plain formatter', () => {
  const R = require('../lib/invoice-reversal.js');
  const o = { id: 'J1', price: 12500, date: '2026-12-01', status: 'delivered', creditNotes: [{ id: 'c1', amount: 2500, reason: 'r', issuedAt: '2026-12-02T00:00:00.000Z', number: 'CN-2026-0001' }] };
  const html = R.creditNoteHtml(o, o.creditNotes[0], { t: (k) => k, fmtMoney: (n) => (+n).toFixed(2) }).html;
  assert.match(html, /2,500\.00/);
  assert.doesNotMatch(html, /\b2500\.00\b/);
});

test('the client statement groups its figures', () => {
  const SD = require('../lib/shop-documents.js');
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const c = {
    t: (k) => '[' + k + ']', tIn: (l, k) => '{' + l + ':' + k + '}', lang: 'en', escapeHtml: esc, settings: {},
    clients: [{ id: 'C1', name: 'Sample', addresses: [] }], shopName: 'Sample Shop', safeBizLogo: '', brandMark: '',
    safeCssColor: (v, fb) => fb, jobRef: (o) => String(o.id), localName: (x) => x.name, formatPrintDate: (d) => d,
    today: '2026-12-13', localeTag: 'en-GB', fmtPrice: (n) => n.toFixed(2) + ' SAR',
    orderRevenueBase: (o) => +o.price || 0, orderToBase: (n) => n, payStatus: (o) => o.paymentStatus || 'unpaid',
    orderOwedBase: (o) => Math.max(0, (+o.price || 0) - (+o.paidAmount || 0)),
  };
  const orders = [{ id: 'A', clientId: 'C1', date: '2026-12-01', status: 'completed', price: 12500, paidAmount: 2000, paymentStatus: 'partial' }];
  const html = SD.clientStatementHtml(c.clients[0], orders, c);
  assert.match(html, /12,500\.00 SAR/);
  assert.match(html, /10,500\.00 SAR/);
  assert.doesNotMatch(html, /12500\.00|10500\.00/);
});
