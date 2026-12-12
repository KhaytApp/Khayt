'use strict';
// Wording the website's translators found wrong on the Mac, checked on the desktop's locales (Dec 2026).
//  - The calculator's "Create order & send to queue" is the OK of "Create a numbered order …?"; five
//    locales said "save the quote", the action the same dialog tells you NOT to use.
//  - French writes TVA. Five strings said VAT, beside forty that say TVA.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = (lang) => {
  const p = path.join(__dirname, '..', 'renderer', 'locales', lang + '.js');
  delete require.cache[require.resolve(p)];
  const before = globalThis.KhaytLocales;
  globalThis.KhaytLocales = {};
  try {
    const mod = require(p);
    return (mod && typeof mod === 'object' && Object.keys(mod).length > 50) ? mod : Object.values(globalThis.KhaytLocales)[0];
  } finally { globalThis.KhaytLocales = before; }
};

test('"Create order & send to queue" creates an order in every language, never "save the quote"', () => {
  const quoteWord = { es: /cotizaci/i, fr: /devis/i, de: /Angebot/, ja: /見積/, zh: /报价/, 'pt-BR': /orçamento/i, tr: /teklif/i, ar: /عرض سعر/ };
  for (const [lang, re] of Object.entries(quoteWord)) {
    const s = load(lang)['calc.quote.save'];
    assert.ok(s, lang + ' has the string');
    assert.doesNotMatch(s, re, `${lang}: "${s}" names the quote, but the button creates an order`);
  }
});

test('French says TVA, never VAT', () => {
  const fr = load('fr');
  const bad = Object.entries(fr).filter(([, v]) => typeof v === 'string' && /\bVAT\b/.test(v)).map(([k]) => k);
  assert.deepEqual(bad, []);
});
