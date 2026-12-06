'use strict';
/**
 * One rule for menu paths and arrows in Arabic text (approved Dec 6,
 * ~/Khayt-proposals/arabic-review-dec6/arabic-path-separators.md), held for renderer/locales/ar.js:
 *  - a value with Arabic letters uses ← for a path and never → ▸ ◂ › ‹ outside a U+2066…U+2069
 *    isolate (in RTL text → ▸ point back at the parent, and › ‹ display mirrored, so the source
 *    disagrees with the screen); the one exception is Back, «→ رجوع» (rule 4);
 *  - a value with no Arabic letters never flips the English → to ← (`STL ← 3MF` displays left to
 *    right and says the opposite).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = (lang) => {
  const g = {};
  new Function('globalThis', 'window', fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', `${lang}.js`), 'utf8'))(g, g);
  return g.KhaytLocales[lang];
};
const AR = /[؀-ۿ]/;
const outsideIsolates = (s) => s.replace(/⁦[^⁩]*⁩/g, '');
const BACK = /^→ \S/;   // rule 4: «→ رجوع»

test('Arabic text never points a menu path backwards', () => {
  const ar = load('ar');
  const bad = [];
  for (const [k, v] of Object.entries(ar)) {
    if (typeof v !== 'string' || !AR.test(v)) continue;
    const rest = BACK.test(v) ? v.slice(1) : v;
    if (/[→▸◂›‹]/.test(outsideIsolates(rest))) bad.push(`${k}: ${v}`);
  }
  assert.deepEqual(bad, []);
});

test('an all-Latin value keeps its English arrow', () => {
  const ar = load('ar');
  const en = load('en');
  const bad = [];
  for (const [k, v] of Object.entries(ar)) {
    if (typeof v !== 'string' || AR.test(v)) continue;
    if (v.includes('←') && typeof en[k] === 'string' && en[k].includes('→')) bad.push(`${k}: ${v}`);
  }
  assert.deepEqual(bad, []);
});

test('the review\'s wrong-against-the-code rows say what the code does', () => {
  const ar = load('ar');
  assert.match(ar['mach.nozzle_threshold'], /\(غ\)/, 'grams, as the field takes');
  assert.match(ar['doc.vat'], /ضريبة القيمة المضافة/);
  assert.equal(ar['cn.reversal_of'], 'عكس الفاتورة');
  assert.equal(ar['conv.stl_pick'].includes('→'), true);
  assert.equal(ar['conv.tostl_pick'].includes('→'), true);
  assert.doesNotMatch(ar['calc.elec_preview_local'], /\{cur\}\s*[←→]\s*\{base\}/);
  assert.match(ar['js.reprice_q'], /نسبة إضافة/);
  assert.match(ar['sm.money_vat_by'], /حتى \{date\}/);
  for (const k of ['qpl.store_address_bad', 'ca.kind_not_in_library', 'slicer.args_help']) assert.match(ar[k], /⁦[^⁩]+⁩/, k + ' isolates its Latin run');
});
