'use strict';
/**
 * Section headings are written in sentence case (C2, Figma 298:151 panel A; Dec 15).
 *
 * The small capitals that used to hide how a heading was written are gone on the desktop
 * (css/design-scale.css), so "Cash Flow" now shows as "Cash Flow" beside "Recent activity".
 * Every English heading a .card-head shows, in index.html and in the screens that build one,
 * capitalises its first word only. Acronyms (VAT, NPS) stay as they are.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function english() {
  const out = {};
  for (const m of read('renderer/locales/en.js').matchAll(/^\s*"([^"]+)":\s*("(?:[^"\\]|\\.)*"),?\s*$/gm)) out[m[1]] = JSON.parse(m[2]);
  return out;
}

function headingKeys() {
  const files = ['renderer/index.html', ...fs.readdirSync(path.join(ROOT, 'renderer'))
    .filter((f) => f.endsWith('.js') && !f.startsWith('bedready')).map((f) => `renderer/${f}`)];
  const keys = new Map();
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/card-head/g)) {
      const win = src.slice(m.index, m.index + 400);
      const end = win.search(/<\/h[1-6]>|<\/div>/);
      const seg = end > 0 ? win.slice(0, end) : win.slice(0, 250);
      for (const k of seg.matchAll(/data-i18n="([^"]+)"|\bt\(\s*'([^']+)'/g)) keys.set(k[1] || k[2], f);
    }
  }
  return keys;
}

const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'by', 'for', 'to', 'in', 'on', 'per', 'vs', 'with', 'at', 'from']);
const titleCaseWords = (s) => s.replace(/\(.*?\)/g, '').replace(/^\d+\.\s*/, '').split(/\s+/).filter(Boolean).slice(1)
  .filter((w) => /^[A-Z][a-z]/.test(w) && !SMALL.has(w.toLowerCase()));

test('the checker tells a Title Case heading from a sentence', () => {
  assert.deepEqual(titleCaseWords('Cash Flow'), ['Flow']);
  assert.deepEqual(titleCaseWords('1. Part & material'), []);
  assert.deepEqual(titleCaseWords('VAT return'), []);
  assert.deepEqual(titleCaseWords('Customer satisfaction (NPS)'), []);
});

test('every English section heading is in sentence case', () => {
  const en = english();
  const keys = headingKeys();
  assert.ok(keys.size > 50, `found ${keys.size} heading keys`);
  const bad = [];
  for (const [key, file] of keys) {
    const v = en[key];
    if (v && titleCaseWords(v).length) bad.push(`${key} (${file}): "${v}"`);
  }
  assert.deepEqual(bad, [], 'write these in sentence case');
});

test('the English fallbacks beside a heading say the same as en.js', () => {
  const en = english();
  const heads = headingKeys();
  for (const f of ['renderer/analytics.js', 'renderer/inventory.js']) {
    for (const m of read(f).matchAll(/t\(\s*'([^']+)'\s*\)\s*\|\|\s*'((?:[^'\\]|\\.)*)'/g)) {
      const [, key, fallback] = m;
      if (!heads.has(key) || !en[key]) continue;
      assert.equal(fallback.replace(/\\'/g, "'"), en[key], `${f}: ${key}`);
    }
  }
});
