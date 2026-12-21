'use strict';
// What the help-screenshot captures showed (Dev Hub, Dec 6; khayt-website draft #210):
//  (1) the VAT summary export was English only, under an Arabic shop;
//  (2) a credit note's negative amount came apart in Arabic (the minus away from its number);
//  (3) the PAID stamp sat over the project line of a tax invoice;
//  (4) the setup wizard's Back pointed forward in Arabic;
//  (5) an Arabic credit note said it reversed an ORDER (عكس الطلب), not an invoice.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
function locale(lang) {
  const g = {};
  new Function('globalThis', 'window', read(`renderer/locales/${lang}.js`))(g, g);
  return g.KhaytLocales[lang];
}
const tFor = (L) => (k, vars) => {
  const s = L[k];
  if (typeof s !== 'string') return k;
  return s.replace(/\{(\w+)\}/g, (m, n) => (vars && vars[n] != null ? String(vars[n]) : m));
};

const VR = require('../lib/vat-return.js');
const boxes = { taxName: 'VAT', isSaudiForm: true, from: '2026-01-01', to: '2026-12-31', box1: 100, box2: 0, box3: 15, box6: 50, box7: 0, box7Known: false, netVat: 15, mode: 'inclusive', ratePct: 15 };

test('(1) the VAT summary in Arabic: right to left, Arabic words, the figures unchanged', () => {
  const html = VR.html(boxes, { shopName: 'ورشة', periodTitle: '2026', currencySymbol: 'SAR', t: tFor(locale('ar')), lang: 'ar', dir: 'rtl' });
  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.match(html, /المبيعات بنسبة صفر/);
  assert.match(html, /الخانة 1/);
  assert.doesNotMatch(html, /Sales at zero rate|Net VAT payable|Box 1/, 'no English left in it');
  assert.match(html, /<td>100\.00<\/td>/);
  assert.ok(html.includes('\u20682026-12-31\u2069'), 'the period\'s dates are isolated, so 2026-12-31 never reads 31-12-2026');
  // Without a translator it is the English document it always was (the Mac parity test pins the bytes).
  const en = VR.html(boxes, { shopName: 'Shop', periodTitle: '2026', currencySymbol: 'SAR' });
  assert.match(en, /Sales at zero rate/);
  assert.doesNotMatch(en, /dir="rtl"/);
  // The export passes the translator and the direction.
  assert.match(read('renderer/operations-extras.js'), /t, lang: \(typeof i18n !== 'undefined' && i18n\.current\) \|\| 'en', dir:/);
});

test('(1) every summary string in all nine languages, each with the placeholders its English has', () => {
  const keys = Object.keys(locale('en')).filter((k) => k.startsWith('vatr.'));
  assert.equal(keys.length, 19);
  for (const lang of ['ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = locale(lang), E = locale('en');
    for (const k of keys) {
      assert.ok(L[k], `${lang} ${k}`);
      for (const ph of (E[k].match(/\{\w+\}/g) || [])) assert.ok(L[k].includes(ph), `${lang} ${k} keeps ${ph}`);
    }
  }
});

test('(2) a credit note\'s negative amounts keep the minus with the number (bdi)', () => {
  const src = read('lib/invoice-reversal.js');
  // Every negative figure goes through ONE helper that keeps the minus inside the <bdi> (#3119: the
  // line, the net, the VAT and the total).
  // A zero prints without the minus (Fable on #3513, MED2), still inside the <bdi>.
  assert.match(src, /const neg = \(x, fmt\) => \{ const s = \(fmt \|\| money\)\(x\); return \/\[1-9\]\/\.test\(s\) \? `<bdi>−\$\{esc\(s\)\}<\/bdi>` : `<bdi>\$\{esc\(s\)\}<\/bdi>`; \};/);
  assert.equal((src.match(/\$\{neg\(/g) || []).length, 4, 'the line, the net, the VAT and the total');
  assert.doesNotMatch(src, /(?<!<bdi)>−\$\{esc\(/, 'no bare minus left');
  // The name and each part of the contact line too, as the invoice does (lib/invoice-document.js isolate):
  // the capture showed «.Khalid M» and «0011 999 53 966+».
  assert.match(src, /<div class="name"><bdi>\$\{esc\(clientName\)\}<\/bdi><\/div>/);
  assert.match(src, /split\(' · '\)\.map\(\(bit\) => `<bdi>\$\{esc\(bit\)\}<\/bdi>`\)\.join\(' · '\)/);
});

test('(3) PAID is in the document\'s flow under its details, never laid over the lines', () => {
  const doc = read('lib/invoice-document.js');
  assert.match(doc, /<\/div>\$\{stamp && stamp\.kind === 'paid' \? `\n {10}\$\{paidStampHtml\}` : ''\}\n {8}<\/div>/, 'inside the doc column, after the details');
  assert.match(doc, /\$\{reversalBanner\}\$\{stamp && stamp\.kind !== 'paid' \? paidStampHtml : ''\}/, 'only the reversal mark stays at the head');
  for (const f of ['renderer/invoice.css', 'ios/KhaytCompanion/Resources/invoice.css', 'mac/KhaytCore/Sources/KhaytApp/Resources/invoice.css']) {
    const css = read(f);
    const rule = css.slice(css.indexOf('.inv .inv-stamp {'), css.indexOf('}', css.indexOf('.inv .inv-stamp {')));
    assert.match(rule, /position: static;/, f);
    assert.doesNotMatch(rule, /position: absolute|top: 130px/, f);
  }
});

test('(4)(5) Arabic: Back points back; a credit note reverses the invoice', () => {
  const ar = locale('ar');
  assert.equal(ar['wiz.back'], '→ رجوع');
  assert.equal(ar['cn.reversal_of'], 'عكس الفاتورة');
});

// The second pass (Dev Hub, Dec 7), from help-screenshot run 47706416674.
test('(a) every part of an invoice line\'s detail is isolated, so "4 hrs" stays "4 hrs" in Arabic', () => {
  const doc = read('lib/invoice-document.js');
  assert.match(doc, /\]\.filter\(Boolean\)\.map\(\(bit\) => isolate\(bit, escapeHtml\)\)\.join\(' · '\);/);
  assert.match(doc, /<div class="meta">\$\{meta\}<\/div>/, 'escaped once, part by part, not again');
  assert.match(read('test/fixtures/invoices/paid-with-bank.html'), /<div class="meta"><bdi>[^<]+<\/bdi> · <bdi>/);
});

test('(b) a column\'s second-language label sits where its header does, in both directions and all three copies', () => {
  for (const f of ['renderer/invoice.css', 'ios/KhaytCompanion/Resources/invoice.css', 'mac/KhaytCore/Sources/KhaytApp/Resources/invoice.css']) {
    const css = read(f);
    for (const rule of ['.inv[dir="rtl"] table.lines thead th .sub { text-align: right; }',
      '.inv[dir="ltr"] table.lines thead th .sub { text-align: left; }',
      '.inv table.lines thead th:nth-child(2) .sub { text-align: center; }',
      '.inv[dir="rtl"] table.lines thead th.th-amount .sub { text-align: left; }',
      '.inv[dir="ltr"] table.lines thead th.th-amount .sub { text-align: right; }']) assert.ok(css.includes(rule), `${f}: ${rule}`);
    // The centre rule comes after the direction rules (same specificity), so it wins for the quantity.
    assert.ok(css.indexOf('th:nth-child(2) .sub') > css.indexOf('.inv[dir="ltr"] table.lines thead th .sub'), f);
  }
});

test('(c) the VAT summary in Arabic says ضريبة القيمة المضافة for the default name, and a typed name as typed', () => {
  const ar = { shopName: 'ورشة', periodTitle: '2026', currencySymbol: 'SAR', t: tFor(locale('ar')), lang: 'ar', dir: 'rtl' };
  const html = VR.html(boxes, ar);
  assert.match(html, /صافي ضريبة القيمة المضافة المستحقة/);
  assert.doesNotMatch(html.replace(/<style>[\s\S]*?<\/style>/, ''), /\bVAT\b/, 'no Latin VAT left in the Arabic summary');
  assert.match(VR.html(Object.assign({}, boxes, { taxName: 'GST' }), ar), /صافي GST المستحقة/, 'a custom name is kept');
  assert.match(VR.html(boxes, Object.assign({}, ar, { t: tFor(locale('en')), lang: 'en', dir: 'ltr' })), /Net VAT payable/);
});
