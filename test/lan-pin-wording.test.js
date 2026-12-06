'use strict';
/**
 * The owner's LAN PIN is required (8 characters at least): no language may tell the owner that
 * leaving it empty opens access. Arabic and Japanese did (Website lane, Dec 6); they now say what the
 * other seven say.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LANGS = ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
const OPEN = /open access|للوصول المفتوح|空欄で開放|leave (it )?(empty|blank)|اتركه فارغ|vide pour (un )?accès|vacío para|leer lassen|boş bırak|留空/i;

test('no language says an empty LAN PIN means open access', () => {
  for (const lang of LANGS) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', `${lang}.js`), 'utf8');
    const m = src.match(/"lan\.pin": "([^"]*)"/);
    assert.ok(m, lang);
    assert.doesNotMatch(m[1], OPEN, `${lang}: ${m[1]}`);
    assert.match(m[1], /PIN/, `${lang} names the PIN`);
  }
});
