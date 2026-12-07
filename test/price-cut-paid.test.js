'use strict';
/**
 * #3109: a price cut below what was paid never drops the money in silence on a re-save of the Record
 * payment sheet (lib/order-payment.js recordPayment, `paid_above_bill`).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
const P = require('../lib/order-payment.js');

test('the vectors are what the rule says (regenerate with scripts/write-price-cut-paid-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/write-price-cut-paid-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('the issue\'s own case: paid 1150, price 1000, re-saved at 1150 is refused and nothing is lost', () => {
  const job = { id: 'J', price: 1000, paidAmount: 1150, paidGross: true, status: 'completed', date: '2026-12-01' };
  const r = P.recordPayment(job, { amount: 1150, method: 'cash', paidAt: '2026-12-08' },
    { settings: { currency: 'SAR' }, orders: [job], today: '2026-12-08', refuseOverCap: true, overpaidWrites: true });
  assert.equal(r.refused, 'paid_above_bill');
  assert.deepEqual([r.paid, r.bill, r.excess], [1150, 1000, 150]);
  assert.equal(job.paidAmount, 1150, 'the money paid is still on the job');
});

test('the sheet says so in every language, and changes nothing', () => {
  const s = read('renderer/order-flows.js');
  assert.match(s, /if \(out\.refused === 'paid_above_bill'\) \{\s*toast\(t\('pay\.paid_above_bill', \{ paid: fmtPay\(out\.paid\), bill: fmtPay\(out\.bill\), excess: fmtPay\(out\.excess\) \}\), 'error', 15000\);\s*return false;/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    const v = g.KhaytLocales[l]['pay.paid_above_bill'];
    assert.ok(v, l);
    for (const k of ['{paid}', '{bill}', '{excess}']) assert.ok(v.includes(k), `${l} ${k}`);
  }
});
