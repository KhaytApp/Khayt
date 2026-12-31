'use strict';
/**
 * Take job and Save as quote sat greyed out on a new job with no reason (UI review Dec 13, bug 5): the sheet
 * kept the refusal line quiet for an empty new job, rightly (it is not refused, just not ready), and so said
 * nothing at all. Now a calm hint says what it waits for, and names a part typed into the add row but not
 * added. Drives the real renderer/job-sheet.js in a DOM with the real lib rules index.html loads.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const LIBS = (read('renderer/index.html').match(/src="\.\.\/lib\/[^"]+\.js"/g) || []).map((m) => m.slice(8, -1));
const opened = [];
after(() => { for (const w of opened) w.close(); });

function sheet() {
  const dom = new JSDOM('<!doctype html><div id="modalMount"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  w.eval('var settings = { currency: "SAR", mode: "business" }, printLog = [], clients = [], inventory = [], machines = [], products = [], expenses = [];');
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.i18n = { current: 'en', t: w.t };
  w.shownMaterial = require('../lib/invoice-document.js').shownMaterial;
  w.escapeHtml = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) };
  w.toast = () => {};
  w.localeTag = () => 'en-US';
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  for (const f of LIBS) { try { w.eval(read(f.replace('../', ''))); } catch (e) { /* a lib this sheet never reaches */ } }
  for (const f of ['renderer/format.js', 'renderer/currency.js', 'renderer/shell.js', 'renderer/job-sheet.js']) w.eval(read(f));
  w.openJobSheet(null);
  const doc = w.document;
  const q = (k) => doc.querySelector(`[data-js="${k}"]`);
  const fire = (el, type) => el.dispatchEvent(new w.Event(type, { bubbles: true }));
  return {
    w, doc, q,
    hint: () => doc.getElementById('jsReadyHint'),
    save: () => doc.querySelector('#modalMount [data-act="save"]'),
    type: (k, v) => { q(k).value = String(v); fire(q(k), 'input'); },
    add: () => q('pAdd').click(),
  };
}

test('a new, empty job says what Take job waits for, calmly, and Save points at it', () => {
  const s = sheet();
  assert.equal(s.save().disabled, true);
  assert.equal(s.hint().hidden, false);
  assert.equal(s.hint().textContent, 'js.need_part');
  assert.equal(s.hint().getAttribute('role'), 'status', 'a status, not the red alert');
  assert.equal(s.save().getAttribute('aria-describedby'), 'jsReadyHint');
  const refused = s.doc.querySelector('.js-refused');
  assert.ok(!refused || refused.hidden, 'the refusal line stays quiet: an empty job is not refused');
});

test('a part typed but not added is named, with the button that adds it', () => {
  const s = sheet();
  s.type('pName', 'Bracket');
  assert.equal(s.hint().textContent, 'js.need_part_typed {"name":"Bracket"}');
  s.type('pName', '');
  assert.equal(s.hint().textContent, 'js.need_part', 'cleared again');
  s.type('pGrams', 40);
  assert.match(s.hint().textContent, /^js\.need_part_typed /, 'grams alone count as typed');
});

test('once a part is added the hint goes, and Save is free', () => {
  const s = sheet();
  s.type('pName', 'Bracket');
  s.type('pGrams', 40);
  s.type('pHours', 2);
  s.add();
  assert.equal(s.hint().hidden, true);
  assert.equal(s.hint().textContent, '');
  // No spool chosen: its filament's cost isn't known, so the job waits for a price (Dec 24).
  assert.equal(s.save().disabled, true);
  s.type('price', 30);
  assert.equal(s.save().disabled, false);
  assert.equal(s.save().hasAttribute('aria-describedby'), false);
});

test('every locale has both keys', () => {
  for (const lang of ['en', 'ar', 'fr', 'de', 'es', 'ja', 'zh', 'tr', 'pt-BR']) {
    const src = read(`renderer/locales/${lang}.js`);
    assert.match(src, /"js\.need_part": "/, lang);
    assert.match(src, /"js\.need_part_typed": "[^"]*\{name\}/, lang);
  }
});
