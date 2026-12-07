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
