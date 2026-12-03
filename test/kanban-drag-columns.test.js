'use strict';
/**
 * Feature review (Dec 3): dragging a job onto another column did nothing; only the card's menu
 * moved it. A drop on another column now moves the job to that stage through the menu's own path
 * (updateStatus: the stage rules, the actual time and grams on completing, Undo). A drop inside
 * its own column still only reorders. Drives the real renderer/kanban.js with a small fake board.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const COLS = ['pending', 'on_hold', 'printing', 'post', 'qc', 'completed'];

function el(extra) {
  const handlers = {};
  const classes = new Set();
  return Object.assign({
    handlers,
    addEventListener: (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); },
    fire: (type, e) => (handlers[type] || []).forEach((fn) => fn(e)),
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    classes,
    querySelectorAll: () => [],
    contains: () => false,
    dataset: {},
  }, extra || {});
}

function board(printLog) {
  const containers = {};
  const cards = {};
  for (const status of COLS) {
    const inCol = printLog.filter((o) => o.status === status).map((o) => {
      const c = el({ dataset: { orderId: o.id } });
      cards[o.id] = c;
      return c;
    });
    containers[status] = el({ querySelectorAll: (sel) => (/kanban-card/.test(sel) ? inCol : []) });
  }
  const moves = [];
  const box = {
    console, printLog,
    $: (sel) => containers[String(sel).replace('#list-', '')] || null,
    document: { querySelectorAll: () => [] },
    updateStatus: (id, to) => { moves.push([id, to]); },
    prioritySortValue: () => 0,
    saveAll: () => {},
  };
  box.globalThis = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'kanban.js'), 'utf8'), box);
  box.setupKanbanDrag();
  const dragEvent = () => ({ preventDefault() {}, dataTransfer: { setData() {}, effectAllowed: '', dropEffect: '' }, target: { closest: () => null }, clientY: 0 });
  return { box, containers, cards, moves, dragEvent };
}

test('a job dropped on another column moves to that stage, through updateStatus (no confirm dialog loaded: moves)', async () => {
  const b = board([{ id: 'J1', status: 'pending' }, { id: 'J2', status: 'printing' }]);
  b.cards.J1.fire('dragstart', b.dragEvent());
  b.containers.printing.fire('dragover', b.dragEvent());
  assert.ok(b.containers.printing.classes.has('kanban-col-drop'), 'the column says it will take it');
  b.containers.printing.fire('drop', b.dragEvent());
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(b.moves, [['J1', 'printing']]);
  assert.equal(b.containers.printing.classes.has('kanban-col-drop'), false, 'and the outline goes');
});

test('a drop inside its own column does not move the job (it only reorders, as before)', () => {
  const b = board([{ id: 'J1', status: 'pending' }, { id: 'J3', status: 'pending' }]);
  b.cards.J1.fire('dragstart', b.dragEvent());
  b.containers.pending.fire('dragover', b.dragEvent());
  assert.equal(b.containers.pending.classes.has('kanban-col-drop'), false);
  b.containers.pending.fire('drop', b.dragEvent());
  assert.deepEqual(b.moves, []);
});

test('#2928 review: a drop on another column ASKS first; declined, nothing moves (nothing is sent)', async () => {
  const b = board([{ id: 'J1', status: 'printing', project: 'Lamp' }]);
  const asked = [];
  b.box.t = (k, v) => k + (v ? ' ' + JSON.stringify(v) : '');
  b.box.confirmModal = (msg) => { asked.push(msg); return Promise.resolve(false); };
  b.cards.J1.fire('dragstart', b.dragEvent());
  b.containers.completed.fire('drop', b.dragEvent());
  await new Promise((r) => setImmediate(r));
  assert.equal(asked.length, 1);
  assert.match(asked[0], /board\.drag_confirm .*"job":"Lamp".*"stage":"completed"/);
  assert.deepEqual(b.moves, [], 'declined: no move, so no message, webhook or deduction');
});

test('#2928 review: confirmed, the job moves through updateStatus', async () => {
  const b = board([{ id: 'J1', status: 'printing', project: 'Lamp' }]);
  b.box.t = (k) => k;
  b.box.confirmModal = () => Promise.resolve(true);
  b.cards.J1.fire('dragstart', b.dragEvent());
  b.containers.completed.fire('drop', b.dragEvent());
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(b.moves, [['J1', 'completed']]);
});

test('the confirm words are in all nine languages', () => {
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    const L = globalThis.KhaytLocales[lang];
    for (const k of ['board.drag_confirm', 'board.drag_move']) assert.ok(String(L[k] || '').trim(), `${lang} ${k}`);
    assert.match(L['board.drag_confirm'], /\{job\}/);
    assert.match(L['board.drag_confirm'], /\{stage\}/);
  }
});

test('a job with no name is named by its number in the confirm, never by its internal id', async () => {
  const b = board([{ id: 'ord_9f3a2c', status: 'printing', jobNumber: 'INV-2026-0042' }]);
  const asked = [];
  b.box.t = (k, v) => k + (v ? ' ' + JSON.stringify(v) : '');
  b.box.jobRef = (o) => o.jobNumber || o.id;
  b.box.confirmModal = (msg) => { asked.push(msg); return Promise.resolve(false); };
  b.cards.ord_9f3a2c.fire('dragstart', b.dragEvent());
  b.containers.completed.fire('drop', b.dragEvent());
  await new Promise((r) => setImmediate(r));
  assert.match(asked[0], /"job":"INV-2026-0042"/);
  assert.doesNotMatch(asked[0], /ord_9f3a2c/);
});
