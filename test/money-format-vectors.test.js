'use strict';
/**
 * How money is SHOWN (lib/currencies.js formatMoney), held to test/fixtures/money-format-vectors.json,
 * which the Mac's Money.text is ported against. The desktop's fmtMoneyMinor (renderer/currency.js)
 * must give the same text for every case.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const V = JSON.parse(read('test/fixtures/money-format-vectors.json')).vectors;
const amountOf = (a) => (a === 'NaN' ? NaN : a);

test('the vectors are what the rule says (regenerate with scripts/write-money-format-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-money-format-vectors.js'), '--check'], { stdio: 'pipe' });
  assert.ok(V.length >= 20);
  const C = require('../lib/currencies.js');
  for (const v of V) assert.equal(C.formatMoney(amountOf(v.amount), v.currency), v.en, `${v.amount} ${v.currency}`);
});

test('the desktop shows exactly the vectors (renderer/currency.js fmtMoneyMinor)', () => {
  const ctx = { console, settings: { currency: 'SAR' } };
  ctx.globalThis = ctx; ctx.window = ctx; ctx.global = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('lib/currencies.js'), ctx);
  vm.runInContext('function fmtMoney(n) { return (Math.round((+n || 0) * 100) / 100).toFixed(2); }', ctx);
  vm.runInContext(read('renderer/currency.js'), ctx);
  assert.equal(typeof ctx.fmtMoneyMinor, 'function');
  for (const v of V) assert.equal(ctx.fmtMoneyMinor(amountOf(v.amount), v.currency), v.en, `${v.amount} ${v.currency}`);
});

test('the shown figure IS the recorded one: formatMoney writes out toMinor, for every vector', () => {
  const C = require('../lib/currencies.js');
  for (const v of V) {
    const m = C.toMinor(amountOf(v.amount), v.currency);
    const shown = v.en.replace(/[^0-9.-]/g, '');
    const asMinor = Math.round(Number(shown) * Math.pow(10, v.minorDigits));
    assert.equal(asMinor + 0, (m === null ? 0 : m) + 0, `${v.amount} ${v.currency}`);
  }
  assert.equal(C.formatMoney(-10.125, 'SAR'), '-10.13 SAR', 'away from zero, both signs');
});
