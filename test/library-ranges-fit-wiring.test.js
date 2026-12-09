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
  assert.match(pf, /const extras = extrasCtx\(''\);\n\s*if \(extras\) rows = rows\.filter\(\(r\) => passesExtras\(r, extras\)\)/);
  assert.match(pf, /function rowsExcept\(field\)[\s\S]{0,600}const extras = extrasCtx\(field\);[\s\S]{0,120}passesExtras\(r, extras\)/);
  assert.match(pf, /RG\.matches\(_rangesNow\(\), figuresFor\(rec, c\.prices, c\.hist\), c\.today\)/);
  assert.match(pf, /RG\.parseNumber\(el\.value\)/, 'typed figures read the Mac\'s way');
  assert.match(pf, /rangesPopoverHtml\(rowsExcept\('ranges'\)\)/, 'the unknowns are counted before the ranges remove them');
});

test('both entry points load the two libs', () => {
  for (const html of ['renderer/index.html', 'renderer/bedready.html']) {
    const h = fs.readFileSync(path.join(root, html), 'utf8');
    for (const lib of ['library-ranges.js', 'library-fit-chips.js', 'print-history.js', 'search-text.js', 'library-saved-searches.js']) {
      const i = h.indexOf(`../lib/${lib}`); const j = h.indexOf('src="printfiles.js"');
      assert.ok(i > 0 && i < j, `${html}: ${lib} before printfiles.js`);
    }
    assert.ok(h.indexOf('../lib/search-text.js') < h.indexOf('../lib/library-saved-searches.js'), `${html}: the fold before the saved searches`);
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

test('8B: smart folders and saved searches go through lib, on the Mac\'s list', () => {
  assert.match(pf, /focusBarHtml\(\) \+ smartBarHtml\(\) \+ archivedBarHtml\(\)/, 'the row sits above the folders');
  assert.match(pf, /settings\[_SS\(\)\.KEY\] = _SS\(\)\.encode\(list\)/, 'written only through the lib\'s encode');
  assert.match(pf, /_SS\(\)\.all\(typeof settings/, 'read only through the lib');
  assert.match(pf, /SS\.queryOf\(barNow\(\), o\.query\)/, 'Update keeps the Mac-only keys');
  assert.match(pf, /SS\.inBuiltIn\(b\.flag, smartFacts/, 'counts use the same rule as the grid');
  assert.match(pf, /PH\.merge\(rec, hist && hist\[rec\.id\]\)\.timesPrinted/, 'printed is the Mac\'s printCount');
  assert.match(pf, /new Date\(\)\.toISOString\(\)/, 'createdAt as the Mac writes it');
  assert.match(pf, /confirmModal\(t\('plib\.sf_delete_title'/, 'delete asks first');
  // every built-in has a label in all nine languages
  const keys = [...new Set([...pf.matchAll(/t\('(plib\.(?:sf|mo)_[a-z_A-Z]*)'/g)].map((m) => m[1]))].filter((k) => !k.endsWith('_'))
    .concat(['plib.sf_ready', 'plib.sf_never_printed', 'plib.sf_no_figures', 'plib.sf_in_catalogue',
      'plib.mo_colours', 'plib.mo_fileTypes', 'plib.mo_creator', 'plib.mo_readyOn', 'plib.mo_printNext', 'plib.mo_duplicates', 'plib.mo_storage', 'plib.mo_fromWeb']);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    const L = (global.KhaytLocales || window.KhaytLocales)[lang];
    for (const k of keys) assert.ok(L[k], `${lang}: ${k}`);
    for (const [k, ph] of [['plib.sf_copy_name', /\{name\}[\s\S]*\{n\}/], ['plib.sf_delete_title', /\{name\}/], ['plib.sf_mac_only', /\{list\}/], ['plib.sf_update_help', /\{name\}/]]) assert.match(L[k], ph, `${lang}: ${k}`);
  }
});

// ── Dec 2 review (Dev Hub) ──

test('a render works the dear facts out once: fit per model across renders, the rest per pass', () => {
  // Fit states are kept per model until its fit inputs or the printers' change.
  assert.match(pf, /const hit = _fitMemo\.get\(rec\);\n\s*if \(hit && hit\.env === env\.sig && hit\.inputs === inputs\) return hit\.states;/);
  assert.match(pf, /function fitInputs\(rec\)[\s\S]{0,400}rec\.geometryKey[\s\S]{0,200}rec\.material[\s\S]{0,40}colours/);
  // Prices, print history and the catalogue once per pass; each render starts a fresh pass.
  assert.match(pf, /function pricesNow\(\) \{ return _passed\('prices'/);
  assert.match(pf, /function printedMap\(\) \{\n\s*return _passed\('printed'/);
  assert.match(pf, /const catalogueIds = \(\) => _passed\('catalogue'/);
  assert.match(pf, /function renderList\(\) \{\n\s*_passMemo = null;/);
  assert.match(pf, /function renderPrintFiles\(\) \{\n\s*_passMemo = null;/);
  // A saved search is counted without sorting.
  assert.match(pf, /if \(countOnly\) return rows;/);
  assert.match(pf, /filtered\(_query, true\)\.length/);
});

test('the search box matches folded text, the Mac\'s way, on the grid and every facet', () => {
  assert.match(pf, /const q = foldQuery\(query\);/);
  assert.match(pf, /rows\.filter\(\(r\) => hayOf\(r\)\.includes\(q\)\)/);
  assert.match(pf, /const q = foldQuery\(_query\);/);
  assert.match(pf, /if \(q && !hayOf\(r\)\.includes\(q\)\) return false;/);
  assert.doesNotMatch(pf, /\(r\.material \|\| ''\)\)\.toLowerCase\(\)\.includes\(q\)/, 'no unfolded match left');
});

test('Health "Show" and Find Similar clear every other narrowing, smart folders included', () => {
  assert.match(pf, /function setFocus\(ids, label, note\) \{[\s\S]{0,500}_fitsOn = ''; _ranges = null; _smart = ''; _openSearch = ''; _editSearch = '';/);
});

test('Enter in the name box does not save while an input method is composing', () => {
  assert.match(pf, /e\.key === 'Enter' && !e\.isComposing && e\.keyCode !== 229\) \{ e\.preventDefault\(\); nameOk\(\); \}/);
});

test('the Mac-only note names the Mac\'s search words', () => {
  assert.match(pf, /if \(k === 'words'\) return `\$\{t\('plib\.mo_words'\)\} \(\$\{\(words \|\| \[\]\)\.join\(' '\)\}\)`;/);
});
