'use strict';
// A payment typed above what is owed: "Record {cap} and keep {rest} as owed back" (Mac lane via Dev Hub,
// Dec 7). Before this, the sheet said "record the cap, then refund or carry the rest", but nothing could
// record the rest: the sheet refused, and only the portal path wrote overpaid money. The rule is
// lib/order-payment.js recordPayment's keepExcessAsOwedBack; its stories are test/fixtures/overpaid-vectors.json
// (cases 30–36, which the Mac runs too). This file pins the desktop sheet that asks for it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
const Pay = require('../lib/order-payment.js');

const job = (over) => Object.assign({ id: 'A', status: 'completed', price: 1150, paidAmount: 0, paymentStatus: 'unpaid', paidGross: true, date: '2026-11-01' }, over || {});
const ctxFor = (book, extra) => Object.assign({ settings: { currency: 'SAR' }, orders: book, today: '2026-11-03', refuseOverCap: true }, extra || {});

test('the vectors hold for the new cases (30–36), and the generator agrees with the file', () => {
  const v = require('./fixtures/overpaid-vectors.json').vectors;
  for (const n of ['30.', '30b.', '31.', '32.', '33.', '34.', '35.', '36.', '37.', '38.', '38b.', '38c.', '39.', '39b.', '40.', '41.', '42.', '42b.', '43.', '44.', '45.', '46.', '47.', '48.', '49.']) assert.ok(v.some((c) => c.name.startsWith(n)), `case ${n}`);
  const r = require('child_process').spawnSync(process.execPath, [path.join(root, 'scripts', 'write-overpaid-vectors.js'), '--check']);
  assert.equal(r.status, 0, String(r.stdout) + String(r.stderr));
});

test('kept: paid at the cap, the rest owed back, and the effects of a recorded payment', () => {
  const a = job(); const book = [a];
  const ctx = ctxFor(book, { keepExcessAsOwedBack: true, overpaidWrites: true });
  const r = Pay.recordPayment(a, { amount: 1200, method: 'cash', paidAt: '2026-11-03', key: 'manual:t1' }, ctx);
  assert.equal(r.overpaid, 50);
  assert.equal(a.paidAmount, 1150);
  assert.equal(Pay.owedBackOf(a, book, ctx), 50);
  assert.equal(a.overpaid.receipts[0].key, 'manual:t1');
  assert.equal(a.overpaid.receipts[0].method, 'cash');
  assert.ok(r.notices.some((n) => n.key === 'pay.kept_owed_back' && n.amount === 50));
  // Once more: nothing changes, nothing is sent (no second webhook or "payment received" email).
  const again = Pay.recordPayment(a, { amount: 1200, method: 'cash', paidAt: '2026-11-03', key: 'manual:t1' }, ctx);
  assert.deepEqual(again, { notices: [], effects: [], overpaid: 0, repeat: true });
  assert.equal(a.overpaid.receipts.length, 1);
});

test('the sheet: one key per opening, the second button only when there is something new to keep, the flags', () => {
  const src = read('renderer/order-flows.js');
  assert.match(src, /const sheetKey = 'manual:' \+/);
  assert.match(src, /key: `\$\{sheetKey\}:\$\{draft\.paidAmount\}`,/, 'one key per sheet AND figure');
  assert.match(src, /keepExcessAsOwedBack: draft\.keepExcess === true, overpaidWrites: true/);
  // The box opens at what the customer paid IN ALL (paid + kept still held), on a first payment too, and
  // the save passes what it opened at (the delta rule, money fuzz r1).
  assert.match(src, /draft\.paidAmount = Math\.round\(\(\(\+order\.paidAmount > 0 \? \+order\.paidAmount : draft\.paidAmount\) \+ keptBack\)/);
  // The preflight reads the same delta as the save (#3187 review 1).
  assert.match(src, /const over = live && rest >= half;/);
  assert.match(src, /const between = live && delta < 0 && -delta > toGrid\(mineHeld \+ m\.paidBefore\) \+ half;/);
  assert.match(src, /t\('pay\.kept_line', \{ kept: fmtPay\(keptBack\) \}\)/);
  assert.match(src, /draft\.keepExcess = false;   \/\/ a new figure is asked about again/);
  // Through the modal's own Save (one save at a time), never a second path that could double up.
  assert.match(src, /draft\.keepExcess = true;\s*if \(save\) \{ save\.disabled = false; save\.click\(\); \}/);
  assert.match(src, /if \(out\.repeat\) return true;/);
  assert.match(src, /clearPayment\(order, \{ today: localDateStr\(\), settings, clients, orders: printLog \}\)/, 'Clear payment checks refunds and carries against the book, and dates its reversal (#3108)');
});

test('the words: the sub-line no longer promises a refund nothing could record, in all nine languages', () => {
  const load = (l) => { const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g); return g.KhaytLocales[l]; };
  const en = load('en');
  assert.match(en['pay.over_owed_sub'], /keep the rest as customer credit/);
  assert.equal(en['pay.keep_excess'], 'Record {cap} and keep {rest} as customer credit');
  for (const l of ['ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = load(l);
    for (const k of ['pay.over_owed', 'pay.over_owed_sub', 'pay.keep_excess', 'pay.kept_owed_back', 'pay.clear_owed_back_moved',
      'pay.below_kept_head', 'pay.below_kept_sub', 'pay.kept_line', 'pay.below_kept_sub_portal', 'pay.taken_back']) {
      assert.ok(L[k] && L[k] !== en[k], `${l} ${k}`);
      for (const ph of (en[k].match(/\{\w+\}/g) || [])) assert.ok(L[k].includes(ph), `${l} ${k} keeps ${ph}`);
    }
  }
});

test('the Mac passes the book to Clear payment, and says why it is refused', () => {
  const engine = read('mac/KhaytCore/Sources/KhaytCore/KhaytEngine.swift');
  // `today` since the #3171 follow-up: the correction's day is the shop's own (Self.localDay()).
  assert.match(engine, /public func clearPayment\(order: JSONValue, orders: \[JSONValue\]\? = nil, today: String\? = nil\)/);
  assert.match(engine, /Array\.isArray\(ARG1\) \? \{ orders: ARG1 \} : \{\}/, 'no book is NOT an empty book');
  const money = read('mac/KhaytCore/Sources/KhaytApp/Shop+Money.swift');
  assert.match(money, /engine\.clearPayment\(order: order, orders: Self\.rows\(root, "printLog"\),\s*today: Self\.localDay\(\)\)/);
  assert.match(money, /if out\.refused == "owed_back_moved" \{\s*throw MoveRefused\(sentence: self\.words\.callIt\("pay\.clear_owed_back_moved"\)\)/);
});
