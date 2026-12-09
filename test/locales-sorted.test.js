'use strict';
/**
 * The UI strings stay in key order (scripts/locales.js; Dev Hub, Dec 4): a new key goes to its own
 * place, so two PRs that each add a string no longer collide in all 9 files and drop out of the
 * merge queue. Use `npm run locales:add`, or `npm run locales:sort` after a hand edit.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../scripts/locales.js');

const read = (lang) => fs.readFileSync(path.join(L.DIR, lang + '.js'), 'utf8');

test('every locale file is sorted by key, one "  \\"key\\": value," line per string, nothing else', () => {
  for (const lang of L.langs()) {
    const text = read(lang);
    const p = L.parse(text, lang);
    assert.deepEqual(p.other, [], `${lang}: something between the braces that is not a string (a comment?)`);
    assert.deepEqual(L.duplicates(p.entries).map((d) => d.key), [], `${lang}: duplicate keys`);
    if (L.sortText(text, lang) !== text) {
      const bad = p.entries.findIndex((e, i) => i && p.entries[i - 1].key >= e.key);
      assert.fail(`${lang} is not in key order, one string per line${bad > 0 ? ` (first: "${p.entries[bad].key}" after "${p.entries[bad - 1].key}")` : ''}. Run: npm run locales:sort`);
    }
  }
});

test('every language has the same keys as English', () => {
  const en = new Set(L.parse(read('en'), 'en').entries.map((e) => e.key));
  for (const lang of L.langs()) {
    const keys = new Set(L.parse(read(lang), lang).entries.map((e) => e.key));
    assert.deepEqual([...keys].filter((k) => !en.has(k)), [], `${lang}: keys English lacks`);
    assert.deepEqual([...en].filter((k) => !keys.has(k)), [], `${lang}: keys it lacks`);
  }
});

const FILE = (lines) => ['/* x */', '(function (root) {', '  var g = root;', '  g.KhaytLocales = g.KhaytLocales || {};', "  g.KhaytLocales['xx'] = {", ...lines, '};', "})(typeof globalThis !== 'undefined' ? globalThis : window);", ''].join('\n');

test('the tool: sort moves whole lines (no value changes) and refuses a duplicate or a comment', () => {
  const text = FILE(['  "b.x": "B \\"quoted\\" \\u00e9",', '', '  "a.y": "A",  "a.a": "joined on one line",']);
  const out = L.sortText(text, 'xx');
  assert.equal(out, FILE(['  "a.a": "joined on one line",', '  "a.y": "A",', '  "b.x": "B \\"quoted\\" \\u00e9",']), 'joined split, blank dropped, values byte-identical');
  assert.throws(() => L.sortText(FILE(['  "a": "1",', '  "a": "2",']), 'xx'), /duplicate key\(s\): a/);
  assert.throws(() => L.sortText(FILE(['  // a note', '  "a": "1",']), 'xx'), /not a string/);
});

test('the tool: add goes to its sorted place; an existing key needs --replace', () => {
  const text = FILE(['  "a": "1",', '  "c": "3",']);
  assert.equal(L.addToText(text, 'xx', 'b', 'two', false), FILE(['  "a": "1",', '  "b": "two",', '  "c": "3",']));
  assert.throws(() => L.addToText(text, 'xx', 'a', 'x', false), /already there/);
  assert.equal(L.addToText(text, 'xx', 'a', 'x', true), FILE(['  "a": "x",', '  "c": "3",']));
});

test('the tool: rebase puts back THIS branch\'s added, changed and removed keys onto the target, sorted', () => {
  const base = FILE(['  "a": "1",', '  "b": "2",', '  "c": "3",']);
  const ours = FILE(['  "a": "1",', '  "b": "2 (ours)",', '  "d": "4 (ours)",']);          // b changed, c removed, d added
  const theirs = FILE(['  "a": "1 (main)",', '  "b": "2",', '  "c": "3",', '  "e": "5 (main)",']);  // a changed, e added
  const r = L.rebaseText(base, ours, theirs, 'xx');
  assert.equal(r.text, FILE(['  "a": "1 (main)",', '  "b": "2 (ours)",', '  "d": "4 (ours)",', '  "e": "5 (main)",']));
  assert.deepEqual(r.clashes, []);
  // Both sides changed one key: ours is kept and reported.
  const both = L.rebaseText(base, FILE(['  "a": "ours",', '  "b": "2",', '  "c": "3",']), FILE(['  "a": "main",', '  "b": "2",', '  "c": "3",']), 'xx');
  assert.deepEqual(both.clashes, ['a']);
  assert.match(both.text, /"a": "ours"/);
});
