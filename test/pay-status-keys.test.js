'use strict';
// The payment chip (renderer/order-flows.js paymentBadge) prints t('pay.' + status) for every status
// lib/order-payment.js statusOf can return. A voided job showed the raw key `pay.voided`, because that
// status had no word in any language (UI review Dec 13). The statuses are read from statusOf itself, so a
// new one without words fails here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '../renderer/locales');
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) require(path.join(dir, f));
const L = global.KhaytLocales || {};

function statuses() {
  const src = fs.readFileSync(path.join(__dirname, '../lib/order-payment.js'), 'utf8');
  const start = src.indexOf('function statusOf(');
  assert.ok(start >= 0, 'statusOf is there');
  // The function body: up to the brace that closes it.
  let depth = 0; let end = -1;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) { end = i; break; }
  }
  const body = src.slice(start, end);
  return [...new Set([...body.matchAll(/return '([a-z_]+)'/g)].map((m) => m[1]))];
}

test('every payment status has its chip word in every language', () => {
  const S = statuses();
  assert.ok(S.includes('voided') && S.includes('paid') && S.includes('unpaid'), 'read the statuses: ' + S.join(', '));
  const langs = Object.keys(L);
  assert.ok(langs.length >= 9, 'all the locales loaded: ' + langs.join(', '));
  for (const lang of langs) {
    for (const s of S) {
      const w = L[lang]['pay.' + s];
      assert.ok(typeof w === 'string' && w.trim() && w !== 'pay.' + s, `${lang} has a word for pay.${s}`);
    }
  }
});

test('the voided chip reads as a word, Arabic included', () => {
  assert.equal(L.en['pay.voided'], 'Voided');
  assert.equal(L.ar['pay.voided'], 'مُلغاة');
});
