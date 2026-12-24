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
  assert.match(s, /if \(out\.refused === 'paid_above_bill'\) \{\s*toast\(t\(out\.plan \? 'pay\.paid_above_bill_plan' : 'pay\.paid_above_bill', \{ paid: fmtPay\(out\.paid\), bill: fmtPay\(out\.bill\), excess: fmtPay\(out\.excess\) \}\), 'error', 15000\);\s*return false;/);
  // Said BEFORE Save too, by the same rule, and Save is off.
  assert.match(s, /const cut = live && P\.paidAboveBill \? P\.paidAboveBill\(order, draft\.paidAmount, \{ settings, clients, orders: printLog,\s*refuseOverCap: true, overpaidWrites: true, keepExcessAsOwedBack: draft\.keepExcess === true \}\) : null;/);
  assert.match(s, /if \(save\) save\.disabled = over \|\| between \|\| !!cut \|\| confirmLower \|\| \(payMode === 'this' && !thisValid\(\)\);/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    for (const key of ['pay.paid_above_bill', 'pay.paid_above_bill_plan']) {
      const v = g.KhaytLocales[l][key];
      assert.ok(v, `${l} ${key}`);
      for (const k of ['{paid}', '{bill}', '{excess}']) assert.ok(v.includes(k), `${l} ${key} ${k}`);
    }
  }
});

test('review 1: kept owed-back money does not hide the loss (price 900, 1000 paid, 150 kept, re-saved at 1150)', () => {
  for (const key of ['manual:old', 'portal:pay_1']) {
    const job = { id: 'J', price: 900, paidAmount: 1000, paidGross: true, status: 'completed', date: '2026-12-01', paymentMethod: 'cash', paidAt: '2026-12-01',
      overpaid: { receipts: [{ key, amount: 150, at: '2026-12-01' }] } };
    const before = JSON.stringify(job);
    const c = { settings: { currency: 'SAR' }, orders: [job], today: '2026-12-08', refuseOverCap: true, overpaidWrites: true };
    const r = P.recordPayment(job, { amount: 1150, method: 'card', paidAt: '2026-12-01' }, c);
    assert.equal(r.refused, 'paid_above_bill', key);
    assert.equal(r.excess, 100);
    assert.equal(JSON.stringify(job), before, 'nothing changed');
    assert.deepEqual(P.paidAboveBill(job, 1150, c), { paid: 1000, bill: 900, excess: 100, plan: false }, 'the sheet warns with the same figures');
  }
});

test('review 7: a payment plan\'s floor is at the currency\'s digits', () => {
  const job = { id: 'K', price: 20, currency: 'KWD', paidAmount: 10.345, paidGross: true, status: 'completed', date: '2026-12-01',
    instalmentBase: 0, instalments: [{ amount: 10.345, paid: true, recorded: true }] };
  const r = P.recordPayment(job, { amount: 10.341, method: 'cash', paidAt: '2026-12-08' }, { settings: { currency: 'KWD' }, orders: [job], today: '2026-12-08' });
  assert.equal(r.refused, 'plan_recorded');
  assert.equal(r.floor, 10.345, 'not cut to 10.35 or 10.34');
});

test('#3139: the BNPL watch records through recordPaid, keeping what is above the bill as owed back', () => {
  const w = read('renderer/bnpl-watch.js');
  assert.match(w, /const out = KhaytBnplConfirm\.recordPaid\(order, live, localDateStr\(\),\s*\{ settings, clients: typeof clients !== 'undefined' \? clients : \[\], orders: printLog, overpaidWrites: true, received: r\.received \}\);/);
  assert.match(w, /if \(out\.overpaid > 0\) toast\(t\('pay\.overpaid'/);
  assert.doesNotMatch(w, /recordPayment\(order,\s*KhaytBnplConfirm\.paymentFor/, 'the old path that cut the excess is gone');
  const B = require('../lib/bnpl-confirm.js');
  const job = { id: 'J', price: 1000, paidAmount: 0, paidGross: true, status: 'completed', date: '2026-12-01' };
  const out = B.recordPaid(job, { provider: 'tamara', id: 'ord_1', amount: 1150, currency: 'SAR' }, '2026-12-08', { settings: { currency: 'SAR' }, orders: [job], overpaidWrites: true });
  assert.equal(job.paidAmount, 1000);
  assert.equal(out.overpaid, 150);
  assert.equal(P.owedBackOf(job, [job], { settings: { currency: 'SAR' } }), 150);
  assert.ok(out.notices.some((n) => n.key === 'pay.overpaid' && n.amount === 150));
});

test('#3141 review: the same link confirmed on two computers converges, and a synced copy re-checked changes nothing', () => {
  const B = require('../lib/bnpl-confirm.js');
  const base = { id: 'J', price: 1000, paidAmount: 0, paidGross: true, status: 'completed', date: '2026-12-01',
    bnplLinks: [{ provider: 'tabby', id: 'pay_1', amount: 1150, currency: 'SAR', state: 'open' }] };
  const ctx = (o) => ({ settings: { currency: 'SAR' }, orders: [o], overpaidWrites: true });
  const a = JSON.parse(JSON.stringify(base));
  const b = JSON.parse(JSON.stringify(base));
  B.recordPaid(a, a.bnplLinks[0], '2026-12-08', ctx(a));
  B.recordPaid(b, b.bnplLinks[0], '2026-12-08', ctx(b));
  assert.deepEqual(a, b, 'each computer writes the same job');
  // Whichever copy sync keeps, the next watch run on it is a repeat: nothing moves.
  const merged = JSON.parse(JSON.stringify(a));
  const before = JSON.stringify(merged);
  const again = B.recordPaid(merged, merged.bnplLinks[0], '2026-12-09', ctx(merged));
  assert.equal(again.repeat, true);
  assert.equal(JSON.stringify(merged), before);
  assert.equal(P.owedBackOf(merged, [merged], ctx(merged)), 150);
});

test('#3141 review: a job already paid in full moves no money and tells the shop, in every language', () => {
  const w = read('renderer/bnpl-watch.js');
  assert.match(w, /else if \(out\.unapplied\) toast\(t\('bnpl\.already_paid', said\)/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    const v = g.KhaytLocales[l]['bnpl.already_paid'];
    assert.ok(v, l);
    for (const k of ['{service}', '{amount}', '{project}']) assert.ok(v.includes(k), `${l} ${k}`);
  }
});

test('#3141 re-check: a held payment is a lasting review item: the job page, the attention list, and its words', () => {
  const jp = read('renderer/job-page.js');
  assert.match(jp, /BC\.unappliedLinks \? BC\.unappliedLinks\(o\) : \[\]/);
  assert.match(jp, /data-jp="bnpl-apply" data-link=/);
  assert.match(jp, /data-jp="bnpl-same" data-link=/);
  assert.match(jp, /settleUnapplied\(openId, b\.dataset\.link, b\.dataset\.jp === 'bnpl-apply'\)/);
  assert.match(jp, /BC\.applyUnapplied\(o, linkId, today, \{ settings: global\.settings, clients: global\.clients, orders: global\.printLog \|\| \[\], overpaidWrites: true \}\)/);
  const A = require('../lib/attention.js');
  const job = { id: 'J', project: 'P', status: 'completed', price: 1000, paidAmount: 1000 };
  const { items } = A.selectAttention({ machines: [], orders: [], statusCache: {}, now: Date.now(), bnplUnapplied: [{ order: job, provider: 'tabby', amount: 1000 }] });
  assert.ok(items.some((x) => x.kind === 'bnpl_unapplied' && x.id === 'J' && x.amount === 1000));
  const dash = read('renderer/dashboard.js');
  assert.equal((dash.match(/bnplUnapplied: bnplUnappliedOf\(/g) || []).length, 2, 'both renders pass it');
  assert.match(dash, /a\.kind === 'bnpl_unapplied'/);
  const w = read('renderer/bnpl-watch.js');
  assert.match(w, /if \(!out\.unapplied\) \{\s*const name = [^\n]*\n\s*toast\(t\('bnpl\.confirmed'/, 'only the right notice');
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    const L = g.KhaytLocales[l];
    for (const k of ['bnpl.unapplied_line', 'bnpl.apply', 'bnpl.same_payment', 'bnpl.applied', 'bnpl.dismissed', 'dash.attn_bnpl']) assert.ok(L[k], `${l} ${k}`);
    for (const k of ['{service}', '{amount}']) assert.ok(L['bnpl.unapplied_line'].includes(k) && L['dash.attn_bnpl'].includes(k), `${l} ${k}`);
  }
});

test('#3141 re-check: a payment in the job\'s own currency is worked to its places, not two; one with no currency is held', () => {
  require('../lib/order-money.js');
  const B = require('../lib/bnpl-confirm.js');
  const job = { id: 'K', price: 10, currency: 'KWD', paidAmount: 0, paidGross: true, status: 'completed', date: '2026-12-01',
    bnplLinks: [{ provider: 'tabby', id: 'pay_k', amount: 10.345, currency: 'KWD', state: 'open' }] };
  B.recordPaid(job, job.bnplLinks[0], '2026-12-08', { settings: { currency: 'KWD' }, orders: [job], overpaidWrites: true });
  assert.equal(P.owedBackOf(job, [job], { settings: { currency: 'KWD' } }), 0.345);
  const bare = { id: 'B', price: 10, currency: 'KWD', paidAmount: 0, bnplLinks: [{ provider: 'tabby', id: 'pay_b', amount: 10, state: 'open' }] };
  assert.equal(B.recordPaid(bare, bare.bnplLinks[0], '2026-12-08', { settings: { currency: 'KWD' }, orders: [bare], overpaidWrites: true }).heldFor, 'currency');
  assert.equal(bare.paidAmount, 0, 'never guessed');
});

test('#3141 re-check: confirming or applying a Tabby/Tamara payment never lowers what the job holds, and loses nothing', () => {
  const B = require('../lib/bnpl-confirm.js');
  let seed = 3141;
  const r = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 3000; i++) {
    const price = Math.round(r() * 200000) / 100 + 1;
    const paid = r() < 0.3 ? price + Math.round(r() * 30000) / 100 : Math.round(r() * price * 100) / 100;
    const linkAmount = Math.round(r() * price * 120) / 100 + 0.01;
    const job = { id: 'J', price, paidAmount: paid, paidGross: true, status: 'completed', date: '2026-12-01', paymentMethod: 'cash', paidAt: '2026-12-01',
      bnplLinks: [{ provider: 'tabby', id: 'p' + i, amount: linkAmount, currency: 'SAR', state: 'open' }] };
    const ctx = { settings: { currency: 'SAR' }, orders: [job], overpaidWrites: true };
    const owedBackBefore = P.owedBackOf(job, [job], ctx);
    const out = B.recordPaid(job, job.bnplLinks[0], '2026-12-08', ctx);
    if (out.unapplied) {
      if (r() < 0.5) job.price = Math.round(job.price * (0.8 + r() * 0.5) * 100) / 100;   // a price change before Apply
      const before = +job.paidAmount;
      B.applyUnapplied(job, job.bnplLinks[0].id, '2026-12-09', ctx);
      assert.ok(+job.paidAmount >= before - 1e-9, `apply lowered paid: ${before} → ${job.paidAmount}`);
    }
    assert.ok(+job.paidAmount >= paid - 1e-9, `price ${price}, paid ${paid}, link ${linkAmount}: paid lowered to ${job.paidAmount}`);
    // Conservation: every riyal of the link is on the job or owed back (when it was applied at all).
    if (!B.unappliedLinks(job).length) {
      const owedBack = P.owedBackOf(job, [job], ctx) - owedBackBefore;
      const added = +job.paidAmount - paid;
      assert.ok(Math.abs(added + owedBack - linkAmount) < 0.011, `price ${price}, paid ${paid}, link ${linkAmount}: ${added} on the job + ${owedBack} owed back`);
    }
  }
});

test('item 80 B: with askOverCap the price-cut save is ASKED (nothing changed); without it, refused as before; a plan stays refused', () => {
  const V = require('./fixtures/price-cut-paid-vectors.json').vectors.filter((v) => v.via === 'sheet' && !v.received);
  let asked = 0;
  for (const v of V) {
    if (v.refused === 'paid_above_bill' && !v.plan) {
      assert.ok(v.asked && v.asked.ask === 'paid_above_bill' && v.asked.unchanged === true && v.asked.excess === v.excess, v.name);
      asked++;
    } else {
      assert.equal(v.asked, null, v.name);
    }
  }
  assert.ok(asked >= 8, 'the asked cases are in the file');
  assert.ok(V.some((v) => v.plan && v.refused === 'paid_above_bill' && v.asked === null && v.askedRefused === 'paid_above_bill'), 'a plan stays refused with the flag');
});

test('item 80 B: Keep as owed back / Refund now replay (resolvePaidAboveBill), the refund exactly the difference, once per key', () => {
  const V = require('./fixtures/price-cut-paid-vectors.json').vectors.filter((v) => v.choice);
  assert.ok(V.length >= 10);
  for (const v of V) {
    const job = Object.assign({ id: 'J1', paidGross: true, status: 'completed', date: '2026-12-01' }, JSON.parse(JSON.stringify(v.job)));
    const settings = Object.assign({ currency: v.currency }, v.tax ? { tax: v.tax } : {});
    const ctx = { settings, orders: [job], today: '2026-12-08', refuseOverCap: true, overpaidWrites: true, keepExcessAsOwedBack: v.keepExcess };
    const pay = { amount: v.typed, method: 'cash', paidAt: v.paidAt, key: 'manual:sheet:' + v.typed };
    const asked = P.recordPayment(JSON.parse(JSON.stringify(job)), pay, Object.assign({}, ctx, { askOverCap: true }));
    assert.equal(asked.ask, 'paid_above_bill', v.name);
    if (v.cutAgainTo != null) job.price = v.cutAgainTo;
    const answer = Object.assign({}, pay, { excess: v.askedExcess != null ? v.askedExcess : asked.excess });
    const res = P.resolvePaidAboveBill(job, answer, v.choice, ctx);
    if (v.answer.refused) { assert.equal(res.refused, v.answer.refused, v.name); assert.equal(job.paidAmount, v.job.paidAmount); continue; }
    assert.ok(!res.refused, `${v.name}: ${res.refused}`);
    if (v.choice === 'refund') {
      assert.equal(res.refund, v.answer.refund, v.name);
      if (!v.refundCancelled) assert.ok(!P.recordRefund(job, { amount: res.refund, at: '2026-12-08', method: 'cash' }, [job], ctx).refused);
    } else {
      assert.equal(res.refund, undefined);
    }
    if (v.choiceTwice) assert.equal(P.resolvePaidAboveBill(job, answer, v.choice, ctx).repeat, true);
    assert.equal(job.paidAmount, v.answer.paidAfter, v.name);
    assert.equal(job.paidAt, v.answer.paidAt, v.name);
    assert.equal(P.owedBackOf(job, [job], ctx), v.answer.owedBack, v.name);
  }
  // No question, no answer: a save the rule would not cut is refused here (the sheet records it as usual).
  const plain = { id: 'J2', price: 1000, paidAmount: 500, paidGross: true, status: 'completed' };
  assert.equal(P.resolvePaidAboveBill(plain, { amount: 800, key: 'k' }, 'keep', { settings: { currency: 'SAR' }, orders: [plain] }).refused, 'no_question');
  assert.equal(plain.paidAmount, 500);
  assert.equal(P.resolvePaidAboveBill(plain, { amount: 800, key: 'k' }, 'maybe', {}).refused, 'bad_choice');
});

test('item 80 B review: on 4,000 random price-cut jobs, Keep never lowers what was paid plus what is kept (except to a figure typed lower)', () => {
  let seed = 3150;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let answered = 0;
  for (let i = 0; i < 4000; i++) {
    const cur = ['SAR', 'KWD', 'JPY'][i % 3];
    const d = cur === 'KWD' ? 3 : cur === 'JPY' ? 0 : 2;
    const at = (x) => Math.round(x * 10 ** d) / 10 ** d;
    const paid = at(200 + rnd() * 2000);
    const job = { id: 'J', price: at(paid * (0.4 + rnd() * 0.55)), paidAmount: paid, paidGross: true, status: 'completed', currency: cur,
      paymentMethod: 'cash', paidAt: '2026-12-01' };
    if (rnd() < 0.4) job.overpaid = { receipts: [{ key: 'manual:old', amount: at(rnd() * 300), at: '2026-12-01' }], refunds: [] };
    const settings = Object.assign({ currency: cur }, rnd() < 0.3 ? { tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } } : {});
    const keptWas = (job.overpaid ? job.overpaid.receipts : []).reduce((s, x) => s + x.amount, 0);
    const keepExcess = rnd() < 0.3;
    const typed = at(paid + keptWas + (keepExcess ? rnd() * 200 : (rnd() < 0.3 ? -rnd() * 100 : 0)));
    const ctx = { settings, orders: [job], today: '2026-12-08', refuseOverCap: true, overpaidWrites: true, keepExcessAsOwedBack: keepExcess };
    const pay = { amount: typed, method: 'cash', paidAt: '2026-12-03', key: 'manual:s' + i };
    const asked = P.recordPayment(JSON.parse(JSON.stringify(job)), pay, Object.assign({}, ctx, { askOverCap: true }));
    if (asked.ask !== 'paid_above_bill') continue;
    const res = P.resolvePaidAboveBill(job, Object.assign({}, pay, { excess: asked.excess }), rnd() < 0.5 ? 'keep' : 'refund', ctx);
    if (res.refused) { assert.equal(job.paidAmount, paid, `refused ${res.refused} changed the job`); continue; }
    answered++;
    const keptNow = job.overpaid.receipts.reduce((s, x) => s + x.amount, 0);
    assert.ok(job.paidAmount + keptNow >= Math.min(paid + keptWas, typed) - 0.5 / 10 ** d,
      `${cur} price ${job.price} paid ${paid} kept ${keptWas} typed ${typed}: ${job.paidAmount} + ${keptNow}`);
    assert.equal(Math.round(job.paidAmount * 10 ** d) / 10 ** d, job.paidAmount, 'paid at the job\'s digits');
  }
  assert.ok(answered > 500, `answered ${answered}`);
});

test('item 80 B: the desktop sheet asks with two buttons (Figma 257:151) and Refund now opens the refund sheet with exactly the difference', () => {
  const of = read('renderer/order-flows.js');
  assert.match(of, /refuseOverCap: true, askOverCap: true,/);
  assert.match(of, /id="_payKeepOwed"/);
  assert.match(of, /id="_payRefundNow"/);
  assert.match(of, /if \(out\.ask === 'paid_above_bill'\) \{/);
  assert.match(of, /PaymentRules\(\)\.resolvePaidAboveBill\(order, \{/);
  assert.match(of, /openRecordRefund\(order\.id, res\.refund\)/);
  assert.match(of, /draft\.priceCutChoice = null;/, 'a new figure is asked again');
  assert.match(of, /draft\.priceCutExcess = cut\.excess;/, 'the figure asked about goes with the answer');
  assert.match(of, /excess: draft\.priceCutExcess,/);
  assert.match(of, /keepExcessAsOwedBack: draft\.keepExcess === true \}\);\n\s+if \(res\.refused\)/, 'the sheet\'s ctx goes through');
  for (const k of ['changed', 'below_kept', 'would_lose']) assert.ok(of.includes(`${k}: t(`), k);
  const jp = read('renderer/job-page.js');
  assert.match(jp, /function openRefundAfterVoid\(id, amount(?:, afterRecorded)?\)/);
  assert.match(jp, /const prefill = typeof amount === 'number' && amount > 0 \? Math\.min\(amount, owed\) : owed;/);
  assert.match(jp, /openRecordRefund: openRefundAfterVoid/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    const L = g.KhaytLocales[l];
    for (const k of ['pay.price_below_changed']) assert.ok(L[k] && L[k].includes('{excess}'), `${l} ${k}`);
    assert.ok(L['pay.price_below_would_lose'], `${l} would_lose`);
    for (const k of ['pay.price_below_paid_head', 'pay.price_below_paid_sub', 'pay.price_below_keep', 'pay.price_below_refund']) {
      assert.ok(L[k] && L[k].includes('{excess}'), `${l} ${k}`);
    }
  }
});
