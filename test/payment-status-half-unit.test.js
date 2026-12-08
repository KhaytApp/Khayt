'use strict';
// lib/order-payment.js statusOf: paid to within half a minor unit of the job's currency (#3142 review).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const V = require('./fixtures/payment-status-vectors.json');

const tax = (mode) => ({ name: 'VAT', mode, registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] });

test('payment-status vectors are what the rule says (--check)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-payment-status-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('payment-status vectors replay: float noise is paid, a whole unit owed is partial', () => {
  for (const v of V.vectors) {
    const job = Object.assign({ id: 'J', paidGross: true, status: 'completed', date: '2026-12-01' }, JSON.parse(JSON.stringify(v.job)));
    const ctx = { settings: { currency: v.currency, tax: v.tax ? tax(v.tax) : undefined } };
    assert.equal(P.statusOf(job, ctx), v.status, v.name);
  }
  assert.ok(V.vectors.some((v) => v.strictWas === 'partial' && v.status === 'paid'), 'the float cases are in the file');
});

test('half a unit moves nothing else: every answer that changed was within half a minor unit of due', () => {
  let seed = 3142;
  const r = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const at = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
  let moved = 0;
  for (const [cur, d] of [['SAR', 2], ['KWD', 3], ['JPY', 0], ['USD', 2]]) {
    for (let i = 0; i < 5000; i++) {
      const mode = [null, 'exclusive', 'inclusive'][Math.floor(r() * 3)];
      const price = at(r() * 3000 + 1, d);
      const job = { id: 'J', price, paidGross: true, status: 'completed', currency: cur };
      if (r() < 0.3) job.giftCardDiscount = at(r() * price * 0.3, d);
      if (r() < 0.3) job.creditNotes = [{ amount: at(r() * price * 0.3, d), date: '2026-12-01' }];
      const ctx = { settings: { currency: cur, tax: mode ? tax(mode) : undefined } };
      const raw = P.cashDueRaw(job, ctx);
      const k = r();
      job.paidAmount = Math.max(0, k < 0.5 ? at(raw.cash, d) : k < 0.75 ? at(raw.cash, d) + (Math.floor(r() * 5) - 2) / 10 ** d : at(r() * raw.cash, d));
      const now = P.statusOf(job, ctx);
      const due = Math.max(0, raw.gross - raw.credited);
      const paid = job.paidAmount + (+job.giftCardDiscount || 0);
      const strict = due <= 0 ? 'paid' : paid <= 0 ? 'unpaid' : paid >= due ? 'paid' : 'partial';
      if (strict === now) continue;
      moved++;
      assert.equal(strict, 'partial', `${cur} ${price}: only partial → paid may move`);
      assert.equal(now, 'paid');
      assert.ok(due - paid < 0.5 / 10 ** d, `${cur} ${price} paid ${paid} due ${due}: moved by more than half a unit`);
    }
  }
  assert.ok(moved > 0, 'the sweep reaches the float cases');
});

test('exactly half a unit short is still partial (2150.5 yen due shows as 2151)', () => {
  const job = { id: 'J', price: 1870, paidAmount: 2150, paidGross: true, status: 'completed', currency: 'JPY' };
  const ctx = { settings: { currency: 'JPY', tax: tax('exclusive') } };
  assert.equal(P.cashDueRaw(job, ctx).gross, 2150.5);
  assert.equal(P.statusOf(job, ctx), 'partial');
});
