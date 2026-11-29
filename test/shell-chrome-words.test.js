'use strict';
/**
 * The words around the page stay in the shop's language (Dev Hub, Nov 29).
 *
 * In Arabic, the Workbench sidebar still said "Work / Shop / Money / Tools",
 * its status bar "orders · printing · kg today · Updated 07:56", and the
 * date under the title "Sunday, November 29, 2026". Two causes:
 *   · they were drawn once, at boot or on a tab switch, and never again on
 *     a language change;
 *   · the shells' `tr(key, 'English')` fell back to English, and five of the
 *     status bar's keys were in no locale at all, so those states were
 *     English in every language.
 * This holds the fix: every word the shells say is a key in all nine
 * locales, there is no English fallback to hide a missing one, and a
 * language change redraws the chrome.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SHELLS = ['renderer/themes/workbench/shell.js', 'renderer/themes/vivid/shell.js'];
const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];

function keysSaidBy(src) {
  const keys = new Set();
  for (const m of src.matchAll(/\btr\(\s*'([A-Za-z0-9_.]+)'/g)) keys.add(m[1]);
  for (const m of src.matchAll(/labelKey:\s*'([A-Za-z0-9_.]+)'/g)) keys.add(m[1]);
  // The sync segment passes its key through seg(cls, key, tick).
  for (const m of src.matchAll(/seg\('[a-z-]+',\s*'([A-Za-z0-9_.]+)'/g)) keys.add(m[1]);
  return keys;
}

test('every word the Workbench and Vivid shells say is a key in all nine locales', () => {
  const keys = new Set();
  for (const f of SHELLS) for (const k of keysSaidBy(read(f))) keys.add(k);
  for (const k of ['workbench.group.work', 'workbench.group.money', 'workbench.status.updated', 'workbench.status.kg',
    'workbench.status.syncing', 'workbench.status.offline', 'workbench.status.locked', 'workbench.status.conflict',
    'workbench.status.sync_error', 'vivid.status.updated']) {
    assert.ok(keys.has(k), `the scan finds ${k}`);
  }
  for (const lang of LANGS) {
    const loc = read(`renderer/locales/${lang}.js`);
    for (const k of keys) assert.match(loc, new RegExp(`"${k.replace(/\./g, '\\.')}": "[^"]+"`), `${lang}: ${k}`);
  }
});

test('no English fallback: tr() is the locale or nothing, and no word is written into the markup', () => {
  for (const f of SHELLS) {
    const src = read(f);
    assert.match(src, /const tr = \(k, params\) => \(\(typeof t === 'function'\) \? t\(k, params\) : k\);/, f);
    assert.doesNotMatch(src, /\btr\([^()]*,\s*'[^']*'\s*\)/, `${f}: a tr(key, 'English') fallback`);
    assert.doesNotMatch(src, /tr\(grp\.labelKey, grp\.label\)/, `${f}: a group heading's English fallback`);
    assert.doesNotMatch(src, /\} kg<\/b>/, `${f}: "kg" written into the markup`);
  }
});

test('a language change redraws the title, the date and the theme\'s chrome; the date is the desktop\'s own', () => {
  const shell = read('renderer/shell.js');
  assert.match(shell, /document\.addEventListener\('languagechange', \(\) => \{\s*syncChromeForTab\(/, 'redrawn on a language change');
  const fn = shell.slice(shell.indexOf('function syncChromeForTab('), shell.indexOf('function syncTopbarTitle('));
  for (const call of ['syncTopbarTitle(tabId)', 'syncWorkbenchPageHead(tabId)', 'syncCommandPageHead(tabId)', 'syncVividPageHead(tabId)']) {
    assert.ok(fn.includes(call), call);
  }
  const sw = shell.slice(shell.indexOf('function switchTab('));
  assert.match(sw, /syncChromeForTab\(tabId\);/, 'a tab switch draws it the same way');
  // The date under the title: the desktop's own locale tag (lib/print-date.js
  // localeTagFor through renderer/format.js), the Gregorian calendar pinned.
  const title = shell.slice(shell.indexOf('function syncTopbarTitle('), shell.indexOf('function syncTopbarTitle(') + 1200);
  assert.match(title, /toLocaleDateString\(localeTag\(\), \{/);
  for (const f of SHELLS) assert.match(read(f), /toLocaleTimeString\(localeTag\(\)/, `${f}: "Updated" time in the shop's locale`);
});
