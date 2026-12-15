'use strict';
/**
 * Jobs: Board, List and Table are three views of one page (C4 PR 3, Figma 302:151, A).
 *
 * The queue's head says "Jobs" and carries one control, Board | List | Table, in words. Table is
 * the jobs table (#logs-tab): its own sidebar entry folds away, its head carries the same control
 * with Table pressed, and the Jobs entry stays lit while it is open. The tab, its id and every
 * route to it are unchanged, so nothing that opens the table by id moves.
 *
 * The switch is the real switchTab, lifted out of renderer/shell.js and run in JSDOM over the real
 * sidebar and heads from renderer/index.html.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];

function views(doc, sel) {
  return Array.from(doc.querySelectorAll(`${sel} .seg.jobs-views button`), (b) => ({
    id: b.id,
    key: b.querySelector('[data-i18n]')?.getAttribute('data-i18n'),
    pressed: b.getAttribute('aria-pressed'),
    icon: !!b.querySelector('[data-khayt-icon]'),
  }));
}

test('the queue and the table share one head: "Jobs", then Board | List | Table in words', () => {
  const doc = new JSDOM(read('renderer/index.html')).window.document;
  for (const [sel, pressedTable] of [['#queue-tab', 'false'], ['#logs-tab', 'true']]) {
    assert.equal(doc.querySelector(`${sel} h3 [data-i18n]`).getAttribute('data-i18n'), 'tab.queue', `${sel}: the title is Jobs`);
    const v = views(doc, sel);
    assert.deepEqual(v.map((b) => b.key), ['queue.board_view', 'queue.list_view', 'queue.table_view'], `${sel}: the order`);
    assert.ok(v.every((b) => !b.icon), `${sel}: words, no icons (the frame)`);
    assert.equal(v[2].pressed, pressedTable, `${sel}: Table pressed only on the table`);
  }
  assert.ok(doc.getElementById('btnQueueViewTable').classList.contains('biz-only'), 'Table follows the table: business shops only');
  // The ids the queue's own code and the e2e smoke use stay put.
  for (const id of ['btnQueueView', 'btnQueueViewList', 'logs-tab', 'tabbtn-logs-tab', 'tabbtn-queue-tab']) {
    assert.ok(doc.getElementById(id), `#${id} is still there`);
  }
});

test('the table\'s own sidebar entry is folded away; the stylesheet is linked', () => {
  const css = read('renderer/css/jobs-views.css');
  assert.match(css, /\.khayt-navitem\[data-tab="logs-tab"\]\s*\{\s*display:\s*none\s*!important;/);
  assert.match(read('renderer/index.html'), /<link rel="stylesheet" href="css\/jobs-views\.css" \/>/);
});

test('"Table" is a word in all nine languages', () => {
  for (const lang of LANGS) {
    assert.match(read(`renderer/locales/${lang}.js`), /"queue\.table_view": "[^"]+"/, lang);
  }
});

/** The real switchTab from shell.js, over the real sidebar and tab sections. */
function shell() {
  const dom = new JSDOM(read('renderer/index.html'), { runScripts: 'outside-only' });
  const w = dom.window;
  const src = read('renderer/shell.js');
  const start = src.indexOf('function switchTab(tabId) {');
  const end = src.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start, 'switchTab is in shell.js');
  const body = src.slice(start, end + 2);
  w.settings = { mode: 'professional' };
  w.BIZ_TABS = []; w.PRO_TABS = [];
  w.$ = (s) => w.document.querySelector(s);
  w.$$ = (s) => Array.from(w.document.querySelectorAll(s));
  // Whatever else it calls (the tabs' renderers, the chrome) is out of scope here: no-ops.
  for (const m of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1];
    if (['function', 'if', 'for', 'return', 'switchTab', 'catch', 'forEach', 'toggle', 'setAttribute'].includes(name)) continue;
    if (w[name] === undefined) w[name] = () => {};
  }
  w.eval(body);
  const lit = () => Array.from(w.document.querySelectorAll('.tab-btn.khayt-navitem.on'), (b) => b.dataset.tab);
  const active = () => w.document.querySelector('.tab-content.active')?.id;
  return { w, lit, active };
}

test('opening the table lights Jobs in the sidebar; the table itself is the tab shown', () => {
  const { w, lit, active } = shell();
  w.switchTab('logs-tab');
  assert.equal(active(), 'logs-tab');
  assert.deepEqual(lit(), ['queue-tab']);
  assert.equal(w.document.getElementById('tabbtn-queue-tab').getAttribute('aria-current'), 'page');
  assert.equal(w.document.getElementById('tabbtn-logs-tab').getAttribute('aria-current'), 'false');
  w.switchTab('queue-tab');
  assert.equal(active(), 'queue-tab');
  assert.deepEqual(lit(), ['queue-tab']);
  w.switchTab('clients-tab');
  assert.deepEqual(lit(), ['clients-tab'], 'every other tab lights its own entry, as before');
});

test('the view buttons: Table opens the table; Board and List on the table come back in that view', () => {
  const src = read('renderer/wire-events.js');
  assert.match(src, /\$\('#btnQueueViewTable'\)\?\.addEventListener\('click', \(\) => switchTab\('logs-tab'\)\);/);
  for (const [id, view] of [['btnLogsViewBoard', 'kanban'], ['btnLogsViewList', 'list']]) {
    const m = src.match(new RegExp(`\\$\\('#${id}'\\)\\?\\.addEventListener\\('click', \\(\\) => \\{([\\s\\S]*?)\\}\\);`));
    assert.ok(m, `#${id} has a handler`);
    assert.match(m[1], /switchTab\('queue-tab'\);[\s\S]*setQueueView\?\.\('/ );
    assert.match(m[1], new RegExp(`setQueueView\\?\\.\\('${view}'\\)`), `#${id} opens ${view}`);
  }
});
