'use strict';
/**
 * The line under "Let customers price their own model" (lib/quote-sheet-line.js; Figma 167:495):
 * the Mac's states, the window's words, and the wiring.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { lineFor } = require('../lib/quote-sheet-line');
const AT = '2026-12-01T11:05:00.000Z';

test('every state of the Figma frame', () => {
  assert.deepEqual(lineFor(null, { on: true, cloud: false }), { needsCloud: true }, '1 · on, no cloud');
  assert.equal(lineFor({ said: null }, { on: false, cloud: false }), null, 'off, never sent, no cloud: nothing');
  assert.deepEqual(lineFor({ said: 'published', at: AT }, { on: true, cloud: true }), { key: 'lan.qs_published', problem: false, at: AT });
  assert.deepEqual(lineFor({ said: 'withdrawn', at: AT }, { on: false, cloud: true }), { key: 'lan.qs_withdrawn', problem: false, at: AT }, 'shown while off');
  assert.deepEqual(lineFor({ said: 'not_offered', at: AT }, { on: true, cloud: true }), { key: 'lan.qs_not_offered', problem: false, at: AT });
  assert.deepEqual(lineFor({ said: 'failed', detail: 'unauthorised', at: AT }, { on: true, cloud: true }), { key: 'lan.qs_failed', problem: true, at: AT, reasonKey: 'lan.qs_why_401' });
  assert.deepEqual(lineFor({ said: 'failed', detail: 'read_only', status: 403, at: AT }, { on: true, cloud: true }), { key: 'lan.qs_failed', problem: true, at: AT, reasonKey: 'lan.qs_why_403' });
  assert.deepEqual(lineFor({ said: 'failed', detail: 'http', status: 502, at: AT }, { on: true, cloud: true }), { key: 'lan.qs_failed', problem: true, at: AT, reasonKey: 'lan.qs_why_http', code: 502 });
  assert.equal(lineFor({ said: 'failed', detail: 'socket hang up', at: AT }, { on: true, cloud: true }).reasonText, 'socket hang up');
  assert.equal(lineFor({ said: 'nonsense' }, { on: true, cloud: true }), null);
});

test('every word in all nine languages, the http reason with its {code}', () => {
  const keys = ['lan.qs_last', 'lan.qs_published', 'lan.qs_withdrawn', 'lan.qs_not_offered', 'lan.qs_failed', 'lan.qs_needs_cloud', 'lan.qs_why_401', 'lan.qs_why_403', 'lan.qs_why_http'];
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    const L = globalThis.KhaytLocales[lang];
    for (const k of keys) assert.ok(typeof L[k] === 'string' && L[k].trim(), `${lang} ${k}`);
    assert.match(L['lan.qs_why_http'], /\{code\}/, `${lang}: the code is said`);
  }
});

test('wired: the line sits under the switch (outside the fields that hide), the module is loaded, and Save sends now', () => {
  const st = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.js'), 'utf8');
  assert.match(st, /data-i18n="lan\.iq_enable_hint"[\s\S]{0,400}<div id="lanQsLine"[\s\S]{0,200}<div id="lanIqFields"/, 'between the switch and the fields that hide when it is off');
  assert.match(st, /if \(typeof flushSave === 'function'\) await flushSave\(\);\s*if \(window\.hubAPI\?\.quoteSheetPublish\) await window\.hubAPI\.quoteSheetPublish\(\);/, 'Save: book on disk, then send');
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<script src="\.\.\/lib\/quote-sheet-line\.js"><\/script>/);
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(preload, /quoteSheetStatus: +\(\) => ipcRenderer\.invoke\('hub:quote-sheet-status'\)/);
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /const both = \(\) => \{ publishLeadTime\(\); publishQuoteSheet\(\); \};/, 'beside the delivery promise, on its timer');
});
