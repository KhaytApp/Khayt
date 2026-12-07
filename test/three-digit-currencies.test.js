'use strict';
/**
 * Money worked to a job's own digits (#3122): computeTax at the profile's `digits`, the job's digits from
 * the job alone (its stamp, or `moneyDigits` frozen when it was created), and every reader following.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const T = require('../lib/tax.js');
require('../lib/currencies.js');
const R = require('../lib/invoice-reversal.js');
require('../lib/pricing.js');
const N = require('../lib/order-new.js');
const D = require('../lib/invoice-document.js');

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

test('the vectors are what the rule says (regenerate with scripts/write-three-digit-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/write-three-digit-vectors.js'), '--check'], { stdio: 'pipe' });
  const v = JSON.parse(read('test/fixtures/three-digit-vectors.json')).vectors;
  assert.ok(v.some((x) => x.stamp && x.stamp.digits === 3), 'a stamp at three, for the Mac and the iPhone to read');
  assert.ok(v.some((x) => x.issue === 'oldStamp' && x.digits === 2));
});

test('tax.js\'s three-digit currencies are lib/currencies.js\'s, exactly', () => {
  const src = read('lib/currencies.js');
  const table = JSON.parse(src.match(/const MINOR_DIGITS = (\{[^}]*\})/)[1].replace(/(\w+):/g, '"$1":'));
  const three = Object.keys(table).filter((k) => table[k] === 3).sort();
  assert.deepEqual([...T.THREE_DIGIT].sort(), three);
  for (const c of three) assert.equal(T.currencyDigits(c), 3);
  for (const c of ['SAR', 'USD', 'JPY', 'KRW', '', null]) assert.equal(T.currencyDigits(c), 2, 'never fewer than two: ' + c);
});

test('at three digits the credit note\'s split is computeTax\'s exactly (both modes, two rates, compound)', () => {
  const r = rng(3122);
  const profiles = [
    { mode: 'inclusive', rates: [{ percent: 10 }], digits: 3 },
    { mode: 'exclusive', rates: [{ percent: 5 }], digits: 3 },
    { mode: 'exclusive', rates: [{ percent: 9 }, { percent: 9 }], digits: 3 },
    { mode: 'inclusive', rates: [{ percent: 5 }, { percent: 9.975, compound: true }], digits: 3 },
  ];
  for (let i = 0; i < 200000; i++) {
    const p = profiles[i % profiles.length];
    const price = Math.round(r() * 5000000) / 1000;
    const a = R.invoiceSplit(price, p, 3);
    const t = T.computeTax(price, p);
    assert.deepEqual([a.net, a.vat, a.total], [t.subtotal, t.taxTotal, t.total], `${price} ${JSON.stringify(p)}`);
  }
});

test('at two digits nothing moves: a profile without digits, or with any other, is round2 as before', () => {
  const r = rng(2);
  for (let i = 0; i < 20000; i++) {
    const price = Math.round(r() * 500000) / 1000;
    const base = T.computeTax(price, { mode: 'exclusive', rates: [{ percent: 15 }] });
    for (const d of [2, 0, 4, '3', null]) assert.deepEqual(T.computeTax(price, { mode: 'exclusive', rates: [{ percent: 15 }], digits: d }), base);
  }
});

test('a job\'s digits come from the job alone: two computers with different settings agree', () => {
  const fils = { id: 'A', price: 12.345, moneyDigits: 3 };
  const old = { id: 'B', price: 12.345, currency: 'BHD' };   // from before #3122: no moneyDigits
  for (const s of [{ currency: 'SAR' }, { currency: 'BHD' }, {}]) {
    assert.equal(T.orderDigits(fils, s), 3);
    assert.equal(T.orderDigits(old, s), 2);
  }
  // A stamp decides once it is there: its digits, or two when written before #3122.
  const stamped = Object.assign({ invoiceNumber: 'INV-1', invoiceTax: { mode: 'inclusive', rates: [], vatNumber: '', seller: {}, digits: 3 } }, old);
  assert.equal(T.orderDigits(stamped, {}), 3);
  const oldStamp = { id: 'C', moneyDigits: 3, invoiceNumber: 'INV-2', invoiceTax: { mode: 'inclusive', rates: [], vatNumber: '', seller: {} } };
  assert.equal(T.orderDigits(oldStamp, {}), 2, 'a stamp without digits was issued at two');
});

test('newOrder freezes three digits on a job in a three-digit currency (the shop\'s or its own), and nothing on others', () => {
  const mk = (settings, input) => N.newOrder(Object.assign({ parts: [], margin: 0, manualPrice: 12.345 }, input || {}), { settings, orders: [], now: new Date('2026-12-07T10:00:00Z'), tokens: {} });
  assert.equal(mk({ currency: 'BHD' }).moneyDigits, 3, 'a BHD shop\'s own job (its currency left unset)');
  assert.equal('moneyDigits' in mk({ currency: 'SAR' }), false);
  assert.equal('moneyDigits' in mk({ currency: 'JPY' }), false);
  assert.equal('moneyDigits' in mk({ currency: 'SAR', exchangeRates: { KWD: 12.2 } }, { currency: 'KWD' }), false,
    'a KWD job on a SAR shop stays at two: its VAT return and P&L are in riyals');
  assert.equal(mk({ currency: 'BHD', exchangeRates: { KWD: 1.22 } }, { currency: 'KWD' }).moneyDigits, 3, 'a KWD job on a BHD shop');
});

test('the stamp writes the job\'s digits, and the reprint reads them', () => {
  const settings = { bizEn: 'X', vat: '1', tax: { name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 10 }] } };
  const o = { id: 'J', price: 12.345, moneyDigits: 3, invoiceNumber: 'INV-1' };
  D.stampInvoiceTax(o, settings);
  assert.equal(o.invoiceTax.digits, 3);
  assert.equal(T.computeTax(12.345, T.profileFromSettings(D.issuedSettings(o, settings))).taxTotal, 1.122);
  const two = { id: 'K', price: 12.345, invoiceNumber: 'INV-2' };
  D.stampInvoiceTax(two, settings);
  assert.equal('digits' in two.invoiceTax, false);
  assert.equal(T.profileFromSettings(settings).digits, undefined, 'a shop\'s own settings never carry digits');
});

test('the desktop draws, credits and the LAN takes payments at the job\'s digits', () => {
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /KhaytTax\.orderDigits\(order, S\)\) === 3\) _taxProfile\.digits = 3;/);
  assert.match(inv, /function creditNoteDigits\(order\) \{\s*return KhaytTax\.orderDigits\(order, settings\);/);
  assert.match(inv, /if \(digits === 3\) taxProfile\.digits = 3;/);
  const rest = read('lib/lan-rest.js');
  assert.match(rest, /OM\.moneyDigitsOf\(before\)/);
  assert.match(read('lib/order-payment.js'), /M\.moneyDigitsOf\(order\)/);
});

test('the LAN manager payment pays a fils-priced job in full', () => {
  require('../lib/order-money.js');
  require('../lib/order-payment.js');
  const L = require('../lib/lan-rest.js');
  const settings = { currency: 'BHD', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 5 }] } };
  const job = { id: 'J', price: 12.345, moneyDigits: 3, status: 'completed', date: '2026-12-01', paidAmount: 0 };
  const cur = { settings, printLog: [job] };
  const fn = L.orderPayment || (L.routes && L.routes.orderPayment);
  assert.equal(typeof fn, 'function', 'lan-rest exports orderPayment');
  const r = fn(cur, 'J', { amount: 12.962 }, { now: '2026-12-07T10:00:00Z', today: '2026-12-07' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.store.printLog[0].paidAmount, 12.962);
  const over = fn(r.store, 'J', { amount: 0.001 }, { now: '2026-12-07T10:00:00Z', today: '2026-12-07' });
  assert.equal(over.status, 409, 'nothing left owed');
});

// ── #3136 review: every paper and page for a job at its digits; splits, edits and new jobs keep them ──

test('the papers format at the job\'s digits: invoice, its pay QR amount, the quote page; the credit note already did', () => {
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /function jobMoneyFmt\(order, s, proforma\) \{/);
  assert.match(inv, /fmtMoney: jobMoneyFmt\(order, docSettings, !!\(money && money\.proforma\)\)/, 'every figure invoiceHtml prints');
  assert.match(inv, /const fmtJob    = jobMoneyFmt\(order, S, proforma\);\s*const total     = fmtJob\(_tax\.total\);\s*const vatAmount = fmtJob\(vatAmt\);\s*const subtotal  = fmtJob\(exVat\);/);
  assert.match(inv, /const subtotalShown = fmtJob\(/);
  assert.match(inv, /const payAmt = fmtJob\(milestone/);
  assert.match(inv, /fmtMoney: \(n\) => R\.roundAt\(n, digits\)\.toFixed\(digits\)/, 'the credit note');
  const qa = read('renderer/app-exports.js');
  assert.match(qa, /const _tp = KhaytTax\.profileForOrder\(order, settings\);/);
  assert.equal((qa.match(/_qaMoney\(/g) || []).length, 4, 'every money figure on the quote page');
  assert.equal(T.formatAt(12.9615, 3), '12.962');
  for (const n of [0, 1.005, 12.345, -3.335, 1e6 + 0.125]) {
    assert.equal(T.formatAt(n, 2), (Math.round((+n || 0) * 100) / 100).toFixed(2), 'at two it is fmtMoney to the character: ' + n);
  }
});

test('the VAT return prints at the shop currency\'s digits', () => {
  const VR = require('../lib/vat-return.js');
  const tx = { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 5 }] };
  const job = { id: 'J', price: 12.345, moneyDigits: 3, status: 'completed', date: '2026-12-01', currency: 'BHD' };
  const bhd = VR.boxes([job], [], { settings: { currency: 'BHD', tax: tx }, from: '2026-12-01', to: '2026-12-31', revenueOf: () => 12.345 });
  assert.equal(bhd.digits, 3);
  assert.match(VR.html(bhd, { periodTitle: 'Dec' }), />0\.617</);
  const sar = VR.boxes([{ id: 'S', price: 100, status: 'completed', date: '2026-12-01' }], [], { settings: { currency: 'SAR', tax: tx }, from: '2026-12-01', to: '2026-12-31', revenueOf: () => 100 });
  assert.equal(sar.digits, 2);
  assert.match(VR.html(sar, { periodTitle: 'Dec' }), />5\.00</);
});

test('the statement: a fils job paid in full closes at zero; a job from before stays at two', () => {
  require('../lib/order-payment.js');
  const M = require('../lib/order-money.js');
  const SD = require('../lib/shop-documents.js');
  const settings = { currency: 'BHD', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 5 }] } };
  const mctx = { settings, clients: [] };
  const c = {
    t: (k) => k, escapeHtml: (x) => String(x), settings, clients: [{ id: 'C1', name: 'S' }], localName: (x) => x.name, jobRef: (o) => o.id,
    fmtPrice: (n) => T.formatAt(n, 3), today: '2026-12-08',
    orderToBase: (n, o) => M.orderToBase(n, o, mctx), orderOwedBase: (o) => M.orderOwedBase(o, mctx),
    orderRevenueBase: (o) => M.orderRevenueBase(o, mctx), payStatus: () => 'paid',
  };
  const job = { id: 'J', clientId: 'C1', status: 'completed', date: '2026-12-01', price: 12.345, moneyDigits: 3, paidAmount: 12.962, paidGross: true, paidAt: '2026-12-02',
    paymentLog: [{ at: '2026-12-02', amount: 12.962, method: 'cash' }] };
  const L = SD.statementLedger('C1', [job], c, {});
  assert.equal(L.closing + 0, 0, JSON.stringify(L.lines.map((l) => [l.kind, l.amount])));
  assert.ok(L.lines.some((l) => l.kind === 'invoice' && l.amount === 12.962));
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /const stDigits = KhaytTax\.currencyDigits\(settings\.currency\);/);
  assert.match(inv, /\{ range, fmtPrice: stPrice \}/);
});

test('a split shares money in the job\'s unit, and its parts keep its digits', () => {
  const S = require('../lib/split-order.js');
  const out = S.splitMoney({ price: 12.345, paid: 12.962, credited: 0, costs: [1, 1, 1], digits: 3 });
  assert.equal(R.roundAt(out.reduce((s, x) => s + x.price, 0), 3), 12.345);
  assert.ok(out.every((x) => Math.round(x.price * 1000) === x.price * 1000 || Math.abs(x.price * 1000 - Math.round(x.price * 1000)) < 1e-6));
  const two = S.splitMoney({ price: 12.345, paid: 0, credited: 0, costs: [1, 1, 1] });
  assert.deepEqual(two.map((x) => x.price), S.splitMoney({ price: 12.345, paid: 0, credited: 0, costs: [1, 1, 1], digits: 2 }).map((x) => x.price), 'two is the default, as before');
  assert.equal(R.roundAt(two.reduce((s, x) => s + x.price, 0), 2), 12.35);
  const flows = read('renderer/order-flows.js');
  assert.match(flows, /digits: KhaytTax\.orderDigits\(order, settings\),/);
  assert.match(flows, /\.\.\.\(order\.moneyDigits === 3 \? \{ moneyDigits: 3 \} : \{\}\),/);
});

test('an edited price keeps the job\'s digits', () => {
  const E = require('../lib/order-edit.js');
  const fils = E.applyEdit({ id: 'J', price: 1, moneyDigits: 3, status: 'pending' }, { price: 12.3456 }, {});
  const old = E.applyEdit({ id: 'K', price: 1, status: 'pending' }, { price: 12.3456 }, {});
  const priceOf = (r) => r.changes.price.to;
  assert.equal(priceOf(fils), 12.346);
  assert.equal(priceOf(old), 12.35);
});

test('the LAN payment: less than the job\'s unit is 400 positive_only, voided or not, as before', () => {
  require('../lib/order-money.js');
  require('../lib/order-payment.js');
  const L = require('../lib/lan-rest.js');
  const cur = { settings: { currency: 'SAR' }, printLog: [{ id: 'J', price: 10, status: 'completed', voidedAt: '2026-12-01', paidAmount: 0 }] };
  const r = L.orderPayment(cur, 'J', { amount: 0.004 }, { now: '2026-12-08T10:00:00Z', today: '2026-12-08' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'positive_only');
});

test('recurring and subscription jobs freeze their digits as newOrder does', () => {
  const src = read('renderer/currency.js');
  assert.match(src, /T\.currencyDigits\(job\.currency \|\| base\) === 3 && T\.currencyDigits\(base\) === 3\) job\.moneyDigits = 3;/);
  const RO = require('../lib/recurring-orders.js');
  assert.equal(typeof RO, 'object');
  assert.match(read('lib/recurring-orders.js'), /T\.currencyDigits\(job\.currency \|\| base\) === 3 && T\.currencyDigits\(base\) === 3\) job\.moneyDigits = 3;/);
});

test('the invoice summary rows (items subtotal, discount, rush, shipping) are at the profile\'s digits', () => {
  const p3 = { mode: 'exclusive', rates: [{ percent: 5 }], digits: 3 };
  assert.equal(D.invoiceSummary({ price: 12.345, shippingCost: 1.111 }, p3).itemsSubtotal, 11.234);
  assert.equal(D.invoiceSummary({ price: 12.345, shippingCost: 1.111 }, { mode: 'exclusive', rates: [{ percent: 5 }] }).itemsSubtotal, 11.23, 'two, as before');
});

test('an unstamped note with no tax known prints its own amount at the caller\'s digits', () => {
  const o = { id: 'J', price: 20, creditNotes: [{ id: 'a', amount: 12.345 }] };
  assert.equal(R.creditNoteFigures(o, o.creditNotes[0], null, 3).total, 12.345);
  assert.equal(R.creditNoteFigures(o, o.creditNotes[0], null).total, 12.35, 'two by default, as before');
  const p3 = { mode: 'inclusive', rates: [{ percent: 10 }], digits: 3 };
  assert.equal(R.creditNoteFigures(o, o.creditNotes[0], p3).total, 12.345, 'with a three-digit profile, pro rata at three');
});
