'use strict';
/**
 * The business is «الورشة» / «ورشتك» in Arabic, as the rest of the app (and the Mac, #3286) calls it; «متجر»
 * is the ONLINE STORE (the storefront, Salla, Zid, a marketplace). UI review Dec 13, bug 8: four strings called
 * the shop itself «متجر». Guarded both ways: those four say «ورشة», and no Arabic string whose English speaks of
 * the shop or the business (and never of a store) says «متجر».
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

require('../renderer/locales/ar.js');
require('../renderer/locales/en.js');
const AR = globalThis.KhaytLocales.ar;
const EN = globalThis.KhaytLocales.en;

test('the four that called the shop a store now call it the workshop', () => {
  assert.match(AR['exp.receipt_sar'], /وورشتك تسجّل حساباتها/);
  assert.match(AR['cloud.cross_shop'], /ورش خيط الأخرى/);
  assert.match(AR['qpl.v2_reset_confirm'], /^إعادة تعيين كل مفاتيح توقيع روابط الدفع لهذه الورشة؟/);
  assert.match(AR['qpl.v2_reset_confirm'], /وعلى كل متجر مرتبط/, 'a connected STORE is still a store');
  assert.match(AR['qpl.why_tax_body'], /^لا يضيف المتجر ضريبة/, 'the store adds no tax: still the store');
  assert.match(AR['qpl.why_tax_body'], /فالورشة التي لها نسبة ضريبة سيُدفع لها مبلغ خاطئ/);
});

test('no Arabic string calls the shop a store where the English says shop and never store', () => {
  const bad = [];
  for (const k of Object.keys(AR)) {
    const en = EN[k];
    if (!en || !/متجر|متاجر/.test(AR[k])) continue;
    if (/\b(store|stores|storefront|marketplace|platform|Salla|Zid|Shopify)\b/i.test(en)) continue;   // the online store
    if (/shop\.example/.test(en)) continue;                                                          // an example URL
    if (/\b(shop|shops|business|workshop)\b/i.test(en)) bad.push(`${k}: ${AR[k]}`);
  }
  assert.deepEqual(bad, []);
});
