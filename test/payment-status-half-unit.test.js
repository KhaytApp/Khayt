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

test('payment-status vectors replay: float noise is paid, a whole unit owed is partial, a paid job owes nothing', () => {
  const M = require('../lib/order-money.js');
  for (const v of V.vectors) {
    const job = Object.assign({ id: 'J', paidGross: true, status: 'completed', date: '2026-12-01' }, JSON.parse(JSON.stringify(v.job)));
    const settings = { currency: v.shop, tax: v.tax ? tax(v.tax) : undefined };
    const book = [job];
    if (v.carry) {
      const donor = { id: 'V1', price: v.carry, paidAmount: v.carry, paidGross: true, status: 'completed', date: '2026-11-20', clientId: job.clientId,
        voidedAt: '2026-11-25T10:00:00Z', paidAtVoid: v.carry };
      book.push(donor);
      P.carryAfterVoid(donor, job, { id: 'carry_1', amount: v.carry, at: '2026-12-02' }, { settings, clients: v.clients, orders: book });
    }
    const ctx = { settings, clients: v.clients, orders: book };
    assert.equal(P.statusOf(job, ctx), v.status, v.name);
    assert.equal(Math.round(M.orderOwedRaw(job, ctx) * 1000) / 1000, v.owed, v.name);
    assert.equal(P.manualCap(job, ctx).owedNow, v.owedNow, v.name);
  }
  assert.ok(V.vectors.some((v) => v.strictWas === 'partial' && v.status === 'paid'), 'the float cases are in the file');
  assert.ok(V.vectors.some((v) => v.withoutClients && v.withoutClients.status !== v.status), 'the customer-currency case is in the file');
});

test('#3147 review: the desktop passes its customers wherever it records a payment or reads what is owed', () => {
  const fs = require('fs');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const of = read('renderer/order-flows.js');
  assert.equal((of.match(/settings, orders: printLog/g) || []).length, 0, 'every order-flows money ctx carries clients');
  assert.ok((of.match(/settings, clients, orders: printLog/g) || []).length >= 6);
  assert.match(read('renderer/bnpl-watch.js'), /KhaytBnplConfirm\.recordPaid\(order, live, localDateStr\(\),\s*\{ settings, clients: typeof clients !== 'undefined' \? clients : \[\], orders: printLog, overpaidWrites: true, received: r\.received \}\)/);
  assert.match(read('lib/bnpl-confirm.js'), /\{ today: today \|\| null, settings: c\.settings, clients: c\.clients, orders: c\.orders, received: true \}/);
  assert.match(read('renderer/app-helpers.js'), /rules\.statusOf\(order, \{[^}]*clients: \(typeof clients !== 'undefined'\) \? clients : undefined \}\)/);
  const jp = read('renderer/job-page.js');
  assert.doesNotMatch(jp, /settings: global\.settings(?!, clients)/, 'job page ctx carries clients');
  assert.doesNotMatch(jp, /OP\.(owedBackOf|carryExcessOf|carriesToUndo)\(o, (book|global\.printLog \|\| \[\])\)/, 'owed back is read with the ctx');
  for (const f of ['renderer/analytics.js', 'renderer/logs.js']) {
    assert.doesNotMatch(read(f), /owedBackOf\((o|log), printLog\)/, `${f}: owed back with the ctx`);
  }
  assert.match(read('lib/bnpl-requests.js'), /const book = \{ settings, clients: c\.clients, orders: c\.orders \};/);
});

test('#3145 review: payment terms judge paid at the job\'s own digits (its customer\'s currency)', () => {
  require('../lib/payment-terms.js');
  const T = globalThis.KhaytPaymentTerms;
  const customer = { id: 'C', currency: 'KWD', paymentTermsDays: 30 };
  // One fils short is still owed: read at two digits, half a cent would have called it paid.
  const job = { id: 'J', price: 10, paidAmount: 9.999, paidGross: true, status: 'completed', date: '2026-10-01', clientId: 'C' };
  assert.equal(T.overdue(job, customer, '2026-12-08'), true);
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

test('#3156 review: on 30,000 random jobs, status, owed and owed-now never disagree at the half-unit edge', () => {
  const M = require('../lib/order-money.js');
  let seed = 3156;
  const r = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let edges = 0;
  for (let i = 0; i < 30000; i++) {
    const [cur, d] = [['SAR', 2], ['KWD', 3], ['JPY', 0]][i % 3];
    const at = (x, k) => Math.round(x * 10 ** k) / 10 ** k;
    const price = at(r() * 3000 + 1, d + 1);
    const job = { id: 'J', price, paidGross: true, status: 'completed', currency: cur };
    if (r() < 0.3) job.giftCardDiscount = at(r() * price * 0.3, d);
    const mode = [null, 'exclusive'][Math.floor(r() * 2)];
    const ctx = { settings: { currency: cur, tax: mode ? tax(mode) : undefined }, orders: [job] };
    const cash = P.cashDueRaw(job, ctx).cash;
    // Around the edge: exactly half a unit, just under, just over, or a whole unit off.
    const nudge = [0, 0.5, 0.49, 0.51, 1, 0.46][Math.floor(r() * 6)] / 10 ** d;
    job.paidAmount = Math.max(0, at(cash - nudge, d + 4));
    const status = P.statusOf(job, ctx);
    const owed = M.orderOwedRaw(job, ctx);
    const owedNow = P.manualCap(job, ctx).owedNow;
    if (status === 'paid') {
      assert.equal(owed, 0, `${cur} ${price} paid ${job.paidAmount}: paid, owed ${owed}`);
      assert.equal(owedNow, 0, `${cur} ${price} paid ${job.paidAmount}: paid, owed now ${owedNow}`);
    } else if (status === 'partial') {
      edges += nudge > 0 && nudge <= 0.51 / 10 ** d ? 1 : 0;
      assert.ok(owed > 0 && owedNow > 0, `${cur} ${price} paid ${job.paidAmount}: partial, owed ${owed}, owed now ${owedNow}`);
    }
  }
  assert.ok(edges > 1000, `edge cases reached: ${edges}`);
});
