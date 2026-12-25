'use strict';
/**
 * Board cards could not open their job (UI review Dec 13, bug 6): only the small buttons on a card did
 * anything. Clicking a card now opens the job page, as a row in the list view does (queue-list.js), never a
 * click on a control inside it nor the click a drag ends on; from the keyboard the card takes focus and
 * Enter or Space opens it. Drives the real renderer/kanban.js card and its wiring in a DOM.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const opened = [];
after(() => { for (const w of opened) w.close(); });

function board() {
  const dom = new JSDOM('<!doctype html><body><div id="list-pending"></div></body>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  w.eval('var settings = { currency: "SAR", mode: "business" }, printLog = [{ id: "J1", status: "pending", project: "Bracket" }], clients = [];');
  Object.assign(w, {
    t: (k) => k, shownMaterial: require('../lib/invoice-document.js').shownMaterial, escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    clientById: () => null, localName: () => '', fmtOrderPrice: (n) => String(n), fmtJobPrice: (o) => String(o.price), priceIsTbd: () => false, paymentBadge: () => '',
    formatDueDateBadge: () => '', jobRef: (o) => o.id, safeCssColor: (c) => c,
    KhaytOrderStatus: { isFinished: () => false },
  });
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  w.eval(read('renderer/kanban.js'));
  const opens = [];
  w.openJobPage = (id) => opens.push(id);
  const html = w.renderStudioKanbanCard({
    log: { id: 'J1', status: 'pending', project: 'Bracket', parts: [], price: 100, printTime: 2 },
    status: 'pending', _pl: 'normal', pausedClass: '', cardClientAccent: '', partColourHtml: '', partsLabel: '1 part',
    machineBadge: '', operatorBadge: '', kanbanSplitBadge: '', kanbanSubBadge: '', qcBadge: '',
    postCheckHtml: '', resinCheckHtml: '', timerBadge: '', etaBadge: '', topChip: '',
    actions: '<button class="btn small primary" data-act="status" data-id="J1" data-to="printing">Start</button>',
  });
  w.document.getElementById('list-pending').innerHTML = html;
  w.setupKanbanDrag();
  const card = w.document.querySelector('.kanban-card');
  const key = (k, target) => (target || card).dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  return { w, card, opens, key };
}

test('clicking the card opens its job', () => {
  const b = board();
  b.card.querySelector('.khayt-kcard-pills, .meta, div').click();
  assert.deepEqual(b.opens, ['J1']);
  b.card.click();
  assert.deepEqual(b.opens, ['J1', 'J1']);
});

test('a button on the card does its own thing, and never also opens the job', () => {
  const b = board();
  const btns = [...b.card.querySelectorAll('button')];
  assert.ok(btns.length >= 2, 'the card has its buttons');
  for (const btn of btns) btn.click();
  assert.deepEqual(b.opens, []);
});

test('the click a drag ends on does not open the job', () => {
  const b = board();
  b.card.classList.add('dragging');
  b.card.click();
  assert.deepEqual(b.opens, []);
});

test('from the keyboard: the card takes focus, Enter or Space opens it, a key on a button does not', () => {
  const b = board();
  assert.equal(b.card.getAttribute('tabindex'), '0');
  assert.ok(b.card.classList.contains('is-openable'));
  b.key('Enter');
  b.key(' ');
  b.key('a');
  assert.deepEqual(b.opens, ['J1', 'J1']);
  b.key('Enter', b.card.querySelector('button'));
  assert.deepEqual(b.opens, ['J1', 'J1'], 'Enter on Start is Start');
});

test('the card looks clickable, in both entry points', () => {
  assert.match(read('renderer/css/board-cards.css'), /\.kanban-card\.is-openable \{ cursor: pointer; \}/);
  for (const f of ['renderer/index.html', 'renderer/bedready.html']) assert.ok(read(f).includes('href="css/board-cards.css"'), f);
});
