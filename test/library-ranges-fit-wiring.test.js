/**
 * Parity item 8A wiring: the desktop library draws the Mac's printer-fit chips
 * and Ranges through lib/, never a second rule (Figma 7Iqw0GcrLLRW7CLDEhTa1P 178:151).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const pf = fs.readFileSync(path.join(root, 'renderer/printfiles.js'), 'utf8');

test('tiles get their chips from lib, in one line under the facts', () => {
  assert.match(pf, /<div class="pf-chips">\$\{metaChips\(rec\)\}<\/div>\n\s*\$\{fitChipsHtml\(rec\)\}/);
  assert.match(pf, /FC\.leading\(FC\.row\(fitStates\(rec\)\), _fitsOn \|\| null\)/, 'the Fits machine leads');
  assert.match(pf, /FC\.state\(bounds, m\.bed/, 'readiness is the lib\'s, bed and spools together');
  assert.match(pf, /FC\.visible\(row, 3\)/, 'at most three, then +N');
});

test('the grid and every facet count are narrowed by the same ranges and Fits', () => {
  assert.match(pf, /rows = rows\.filter\(\(r\) => passesRangesFits\(r, prices, today\)\)/);
  assert.match(pf, /function rowsExcept\(field\)[\s\S]{0,1000}passesRangesFits\(r, prices, today\)/);
  assert.match(pf, /RG\.matches\(r, figuresFor\(rec, prices\), today\)/);
  assert.match(pf, /RG\.parseNumber\(el\.value\)/, 'typed figures read the Mac\'s way');
  assert.match(pf, /rangesPopoverHtml\(rowsExcept\('ranges'\)\)/, 'the unknowns are counted before the ranges remove them');
});

test('both entry points load the two libs', () => {
  for (const html of ['renderer/index.html', 'renderer/bedready.html']) {
    const h = fs.readFileSync(path.join(root, html), 'utf8');
    for (const lib of ['library-ranges.js', 'library-fit-chips.js']) {
      const i = h.indexOf(`../lib/${lib}`); const j = h.indexOf('src="printfiles.js"');
      assert.ok(i > 0 && i < j, `${html}: ${lib} before printfiles.js`);
    }
  }
});

test('every new string is in all nine languages with its placeholders', () => {
  const keys = [...new Set([...pf.matchAll(/t\('(plib\.(?:fits?|fit_|ranges)[a-z_0-9]*)'/g)].map((m) => m[1]))];
  const dyn = ['plib.fit_state_ready', 'plib.fit_state_ready_turned', 'plib.fit_state_needs_swap', 'plib.fit_state_fits', 'plib.fit_state_fits_turned',
    'plib.ranges_last_7', 'plib.ranges_last_30', 'plib.ranges_last_90'];
  const all = [...new Set([...keys.filter((k) => !k.endsWith('_')), ...dyn])];
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    global.window = global.window || {};
    require(`../renderer/locales/${lang}.js`);
    const L = (global.KhaytLocales || window.KhaytLocales)[lang];
    for (const k of all) assert.ok(L[k], `${lang}: ${k}`);
    assert.match(L['plib.ranges_on'], /\{n\}/, `${lang}: ranges_on`);
    assert.match(L['plib.ranges_unknown_n'], /\{n\}/, `${lang}: unknown_n`);
    assert.match(L['plib.ranges_price'], /\{currency\}/, `${lang}: price`);
  }
});
