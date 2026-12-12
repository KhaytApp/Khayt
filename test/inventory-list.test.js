'use strict';
/**
 * Inventory search, sort and bulk actions (Dec 3 review; Figma 213:151, signed off by Dev Hub):
 * the rules (lib/inventory-list.js) and the window's side (renderer/inventory-list-ui.js).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../lib/inventory-list.js');

const ROOT = path.join(__dirname, '..');
const SPOOLS = [
  { id: 'A', material: 'PLA Matte', colourVariant: 'Black', brand: 'Bambu Lab', locationId: 'L1', lot: 'B-221', weight: 180, cost: 85, spoolWeight: 1000, purchasedAt: '2026-10-01', openedAt: '2026-10-05' },
  { id: 'B', material: 'PLA Basic', colourVariant: 'White', brand: 'Bambu Lab', locationId: 'L1', weight: 720, cost: 75, spoolWeight: 1000, purchasedAt: '2026-11-20' },
  { id: 'C', material: 'PETG HF', colourVariant: 'Orange', brand: 'Bambu Lab', locationId: 'L2', weight: 540, cost: 90, spoolWeight: 1000, purchasedAt: '2026-09-01', openedAt: '2026-09-02', notes: 'for the lamp jobs' },
  { id: 'D', material: 'PLA Silk', colourVariant: 'Gold', brand: 'eSun', locationId: 'L1', weight: 210, cost: 95, spoolWeight: 1000, purchasedAt: '2026-08-01', openedAt: '2026-11-01' },
  { id: 'E', material: 'TPU 95A', colourVariant: 'Clear', brand: 'Snapmaker', locationId: 'L3', weight: 900, cost: 120, spoolWeight: 1000 },
];
const LOCS = [{ id: 'L1', name: 'Shelf A' }, { id: 'L2', name: 'On U1' }, { id: 'L3', name: 'Shelf C' }];

test('search finds material, colour, brand, location, lot and notes; words are ANDed; empty is everything', () => {
  const ids = (term) => L.search(SPOOLS, term, { locations: LOCS }).map((s) => s.id);
  assert.deepEqual(ids('petg'), ['C']);
  assert.deepEqual(ids('esun'), ['D'], 'brand');
  assert.deepEqual(ids('on u1'), ['C'], 'location name (each word: "c" alone would find "Black")');
  assert.deepEqual(ids('b-221'), ['A'], 'lot');
  assert.deepEqual(ids('lamp'), ['C'], 'notes');
  assert.deepEqual(ids('bambu white'), ['B'], 'every word');
  assert.deepEqual(ids('  '), ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(ids('nylon'), []);
});

test('every sort; ties keep the list order; an unknown key is material', () => {
  const ids = (k, ctx) => L.sort(SPOOLS, k, ctx).map((s) => s.id);
  assert.deepEqual(ids('material'), ['C', 'B', 'A', 'D', 'E']);
  assert.deepEqual(ids('left'), ['A', 'D', 'C', 'B', 'E']);
  assert.deepEqual(ids('low', { isLow: (s) => s.weight < 250 }), ['A', 'D', 'C', 'B', 'E']);
  assert.deepEqual(ids('value'), ['E', 'B', 'C', 'D', 'A'], '108, 54, 48.6, 19.95, 15.3');
  assert.deepEqual(ids('newest'), ['B', 'A', 'C', 'D', 'E'], 'no date last');
  assert.deepEqual(ids('oldest_opened'), ['C', 'A', 'D', 'B', 'E'], 'never opened last');
  assert.deepEqual(ids('nonsense'), ids('material'));
  assert.deepEqual(L.SORTS, ['material', 'left', 'low', 'value', 'newest', 'oldest_opened']);
});

test('bulk delete leaves a spool a job holds OUT unless asked, and says which jobs; unknown ids ignored', () => {
  const heldBy = (id) => (id === 'D' ? ['J-104', 'J-105'] : []);
  assert.deepEqual(L.bulkDeletePlan(SPOOLS, ['A', 'D', 'E', 'ZZ'], { heldBy }), { remove: ['A', 'E'], kept: [{ id: 'D', jobs: ['J-104', 'J-105'] }] });
  assert.deepEqual(L.bulkDeletePlan(SPOOLS, ['A', 'D'], { heldBy, includeHeld: true }), { remove: ['A', 'D'], kept: [] });
});

function ui(extra) {
  const box = { console, Date, JSON, Math, Object, Array, String, Number, Boolean, Set, Map };
  box.globalThis = box; box.window = box;
  const listeners = {};
  box.document = { addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }, getElementById: () => null, querySelector: () => null };
  box._fire = (type, target) => { for (const fn of listeners[type] || []) fn({ target, key: target && target.key }); };
  box.t = (k, p) => k + (p ? JSON.stringify(p) : '');
  box.escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  box.localStorage = { _: {}, getItem(k) { return this._[k] || null; }, setItem(k, v) { this._[k] = v; } };
  box.locations = LOCS;
  box.inventory = SPOOLS;
  box.KhaytInventoryList = L;
  Object.assign(box, extra || {});
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/inventory-list-ui.js'), 'utf8'), box);
  return box;
}

test('the window: the rows shown are searched then sorted, and remembered as what "Select N shown" ticks', () => {
  const w = ui();
  const shown = w.KhaytInventoryListUI.visible(SPOOLS, 'bambu').map((s) => s.id);
  assert.deepEqual(shown, ['C', 'B', 'A']);
  assert.deepEqual(w.KhaytInventoryListUI._lastShown(), ['C', 'B', 'A'], 'select-all ticks exactly these');
  w.localStorage.setItem('khayt.inventory.sort', 'left');
  assert.deepEqual(w.KhaytInventoryListUI.visible(SPOOLS, '').map((s) => s.id), ['A', 'D', 'C', 'B', 'E'], 'the remembered sort');
  const cell = w.KhaytInventoryListUI.checkCell(SPOOLS[0]);
  assert.match(cell, /data-inv-check="A"/);
  w.KhaytInventoryListUI.selected.add('A');
  assert.match(w.KhaytInventoryListUI.checkCell(SPOOLS[0]), /checked/);
});

test('wiring: the toolbar, select-all, bulk bar and scripts are on the page; labels print as ONE document', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  for (const id of ['invSearchCount', 'invSort', 'invBulkBar', 'invSelectAll']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.indexOf('../lib/inventory-list.js') < html.indexOf('src="inventory.js"'));
  const inv = fs.readFileSync(path.join(ROOT, 'renderer/inventory.js'), 'utf8');
  assert.match(inv, /async function printSpoolLabel\(itemId\) \{ return printSpoolLabels\(\[itemId\]\); \}/);
  assert.match(inv, /<body>\n\$\{blocks\}\n<script>/, 'every label in one page');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'renderer/inventory-list-ui.js'), 'utf8');
  assert.match(uiSrc, /KhaytSpoolEdit\.transferStock\(item, \{ dest, qty: Math\.round\(\+item\.weight \|\| 0\) \}/, 'move: the Transfer rule, the whole spool');
});

test('#2950 read: holders are open jobs that NAME the spool (even unsliced, 0 g) and printer heads it is loaded on', () => {
  const held = L.holdersOf('D', {
    orders: [
      { id: 'J1', status: 'printing', parts: [{ filamentId: 'D', printWeight: 0 }] },
      { id: 'J2', status: 'completed', parts: [{ filamentId: 'D' }] },
      { id: 'J3', status: 'pending', archived: true, parts: [{ spoolId: 'D' }] },
      { id: 'J4', status: 'pending', parts: [{ colours: [{ filamentId: 'D', grams: 5 }] }] },
    ],
    machines: [{ id: 'M1', name: 'U1', headSpools: { 0: 'A', 2: 'D' } }],
    isOpen: (o) => o.status !== 'completed',
    jobRef: (o) => 'REF-' + o.id,
  });
  assert.deepEqual(held, ['REF-J1', 'REF-J4', 'U1 · head 3']);
});

test('#2950 read: Arabic letter forms fold in the search', () => {
  const ar = [{ id: 'X', material: 'خامة مادة', colourVariant: 'أحمر' }];
  assert.equal(L.search(ar, 'ماده', {}).length, 1, 'ة as ه');
  assert.equal(L.search(ar, 'احمر', {}).length, 1, 'أ as ا');
  assert.equal(L.search(ar, 'خَامة', {}).length, 1, 'no tashkeel');
});

function bulkWorld() {
  const opened = [];
  const toasts = [];
  const inv = SPOOLS.map((x) => Object.assign({}, x));
  const w = ui({
    inventory: inv,
    openFormModal: (cfg) => opened.push(cfg),
    toast: (msg, kind, ms, opts) => toasts.push({ msg, opts }),
    saveAll: () => {}, renderInventory: () => {},
    printLog: [{ id: 'J1', status: 'printing', parts: [{ filamentId: 'D' }] }],
    machines: [],
    KhaytOrderStatus: { isOpen: (o) => o.status !== 'completed' },
    jobRef: (o) => o.id, uid: (p) => p + Math.random().toString(36).slice(2, 6),
    KhaytSpoolEdit: { transferStock: (item, o) => (+item.weight > 0 ? { spools: [Object.assign({}, item, { locationId: o.dest })] } : { refused: 'qty_invalid' }) },
  });
  const tick = (id) => w._fire('change', { checked: true, closest: (sel) => (sel === '[data-inv-check]' ? { checked: true, getAttribute: () => id } : null) });
  const press = (act) => w._fire('click', { closest: (sel) => (sel === '#invBulkBar [data-inv-bulk]' ? { getAttribute: () => act } : null) });
  return { w, opened, toasts, tick, press };
}

test('#2950 read: a spool ticked and then HIDDEN by a search is unticked; bulk acts only on ticked rows shown', () => {
  const { w, tick } = bulkWorld();
  const U = w.KhaytInventoryListUI;
  U.visible(w.inventory, '');
  tick('A'); tick('B'); tick('D');            // three PLA
  U.visible(w.inventory, 'petg');              // the search hides them
  tick('C');                                   // one PETG ticked
  assert.deepEqual(Array.from(U.selected).sort(), ['C'], 'the hidden three are no longer ticked');
});

test('#2950 read: bulk Delete keeps the held spool, deletes the rest, and ONE Undo puts the batch back where it was', () => {
  const { w, opened, toasts, tick, press } = bulkWorld();
  const U = w.KhaytInventoryListUI;
  U.visible(w.inventory, '');
  tick('A'); tick('D'); tick('E');
  press('delete');
  const dlg = opened.pop();
  assert.match(dlg.bodyHtml, /inv\.bulk_delete_kept/, 'D is held by J1: said, and kept');
  dlg.onSave({ querySelector: () => ({ checked: false }) });
  assert.deepEqual(w.inventory.map((i) => i.id), ['B', 'C', 'D'], 'A and E deleted; D kept');
  const undo = toasts.pop().opts.undo;
  undo();
  assert.deepEqual(w.inventory.map((i) => i.id), ['A', 'B', 'C', 'D', 'E'], 'back, in their places');
});

test('#2950 read: Move plans every spool first, skips an empty one and says so', () => {
  const { w, opened, toasts, tick, press } = bulkWorld();
  w.locations = [{ id: 'L9', name: 'Back room' }];
  w.inventory.find((i) => i.id === 'B').weight = 0;
  w.KhaytInventoryListUI.visible(w.inventory, '');
  tick('A'); tick('B');
  press('move');
  opened.pop().onSave({ querySelector: () => ({ value: 'L9' }) });
  assert.equal(w.inventory.find((i) => i.id === 'A').locationId, 'L9');
  assert.equal(w.inventory.find((i) => i.id === 'B').locationId, 'L1', 'the empty one is not moved');
  assert.match(toasts.pop().msg, /inv\.bulk_moved_skipped\{"n":1,"skipped":1\}/);
});
