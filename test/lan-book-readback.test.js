'use strict';
/**
 * The window reading back what main wrote from a phone (lan-book-updated; #3415 review 2 and 4):
 * renderer/app-boot.js mergeCollectionsFromDisk, run for real in a VM with lib/sync.js's change index.
 *
 * - a save still in saveAll's debounce is written FIRST, and again if an edit arrived during the read;
 *   with nothing pending nothing is written (a save on its way is waited for), so one phone push is
 *   one write and one redraw, not three and two;
 * - a job missing its date, status or project is completed in place before it is merged and told;
 * - the redraw is the screens of the changed collections (renderAfterBookUpdate), not initialRender,
 *   and a field being typed in keeps its text, focus and caret;
 * - the read-back is merged INTO the objects the window holds (an open editor keeps its record);
 * - a record the book deleted leaves; one the window made and the book has not seen stays;
 * - the read-back records are KNOWN to the change index, so the next save does not re-stamp them.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function fnSource(src, header) {
  const i = src.indexOf(header);
  assert.ok(i >= 0, header + ' not found');
  const open = src.indexOf('{', i + header.length - 1);
  let depth = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error('unbalanced');
}

function windowWith({ held, disk, onFlush, pending = false, inFlight = null }) {
  const order = [];
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const ctx = {
    console, order, Sync,
    _saveAllTimer: pending ? 1 : null,
    _saveChain: inFlight,
    KhaytStoreValidate: require(path.join(ROOT, 'lib/store-validate.js')),
    held,
    collectStoreCollections: () => ctx.held,
    applyStoreFromSnapshot: (part) => { for (const k of Object.keys(part)) ctx.held[k] = part[k].filter((r) => r && typeof r === 'object'); },
    flushSave: async () => { order.push('flush'); ctx._saveAllTimer = null; if (onFlush) onFlush(ctx); },
    window: { KhaytSync: Sync, hubAPI: { loadStore: async () => { order.push('load'); return JSON.parse(JSON.stringify(disk)); } } },
    KhaytSync: Sync,
  };
  vm.createContext(ctx);
  vm.runInContext(fnSource(read('renderer/app-boot.js'), 'async function mergeCollectionsFromDisk(names) {'), ctx);
  return ctx;
}

test('the handler reads back through the merge and re-renders; it no longer swaps whole collections', () => {
  const src = read('renderer/app-boot.js');
  const h = fnSource(src, 'window.hubAPI?.onLanBookUpdated?.(async (payload) => {');
  assert.match(h, /mergeCollectionsFromDisk\(names\)/);
  assert.match(h, /renderAfterBookUpdate\(names\)/);
  assert.doesNotMatch(h, /initialRender\(/, 'every push re-ran the boot checks and redrew every screen');
  assert.doesNotMatch(h, /applyStoreFromSnapshot\(/, 'whole collections swapped for new objects');
});

test('pending edits are saved first; the read-back is merged INTO the window\'s objects', async () => {
  const j1 = { id: 'J1', status: 'pending', rev: 3, stale: true };
  const j2 = { id: 'J2', status: 'pending', rev: 5 };
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4 }, { id: 'J2', status: 'pending', rev: 5 }], tombstones: [] };
  const ctx = windowWith({ held: { printLog: [j1, j2], tombstones: [] }, disk, pending: true });
  assert.equal(await ctx.mergeCollectionsFromDisk(['printLog']), true);
  assert.deepEqual(ctx.order, ['flush', 'load'], 'a pending save is written before the book is read');
  assert.equal(ctx.held.printLog[0], j1, 'the same object an open editor holds');
  assert.equal(ctx.held.printLog[1], j2);
  assert.equal(j1.status, 'printing');
  assert.equal(j1.rev, 4);
  assert.ok(!('stale' in j1), 'a field the book no longer has is removed');
});

test('an edit made while the book was being read is saved too, before anything is merged', async () => {
  const disk = { clients: [{ id: 'C1', name: 'Disk', rev: 2 }], tombstones: [] };
  let flushes = 0;
  const ctx = windowWith({ held: { clients: [{ id: 'C1', name: 'Disk', rev: 2 }], tombstones: [] }, disk, pending: true,
    onFlush: (c) => { flushes++; c._saveAllTimer = flushes === 1 ? 1 : null; } });   // an edit lands during the first read
  await ctx.mergeCollectionsFromDisk(['clients']);
  assert.deepEqual(ctx.order, ['flush', 'load', 'flush', 'load']);
});

test('a record the book deleted leaves; one this window made that the book has not seen stays', async () => {
  const disk = { clients: [{ id: 'C2', name: 'Kept', rev: 1 }], tombstones: [{ collection: 'clients', id: 'C1', rev: 2 }] };
  const mine = { id: 'C9', name: 'Typed just now', rev: 1 };
  const ctx = windowWith({ held: { clients: [{ id: 'C1', name: 'Gone', rev: 2 }, { id: 'C2', name: 'Kept', rev: 1 }, mine], tombstones: [] }, disk });
  await ctx.mergeCollectionsFromDisk(['clients', 'tombstones']);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.held.clients.map((c) => c.id))), ['C2', 'C9']);
  assert.equal(ctx.held.clients[1], mine);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.held.tombstones)), disk.tombstones);
});

test('the read-back is KNOWN to the change index: the next save does not re-stamp what the phone wrote', async () => {
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const held = { printLog: [{ id: 'J1', status: 'pending', rev: 3, updatedAt: '2026-12-16T08:00:00.000Z' }], clients: [{ id: 'C1', name: 'Gone', rev: 2 }], tombstones: [] };
  Sync.seedIndex(held);
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' }], clients: [],
    tombstones: [{ collection: 'clients', id: 'C1', rev: 2, deletedAt: '2026-12-16T09:00:00.000Z' }] };
  const ctx = windowWith({ held, disk });
  await ctx.mergeCollectionsFromDisk(['printLog', 'clients', 'tombstones']);
  const snap = { printLog: ctx.held.printLog, clients: ctx.held.clients, tombstones: ctx.held.tombstones };
  const summary = Sync.stampChanges(snap);
  assert.deepEqual(summary.changed, [], 'nothing taken for a local edit');
  assert.equal(snap.printLog[0].rev, 4, 'the phone\'s rev, not 5');
  assert.equal(snap.printLog[0].updatedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(snap.tombstones.length, 1, 'no second delete stamped for the phone\'s');
  // And an edit made here afterwards IS stamped, from the phone's rev.
  snap.printLog[0].notes = 'here';
  assert.deepEqual(Sync.stampChanges(snap).changed, [{ collection: 'printLog', id: 'J1' }]);
  assert.equal(snap.printLog[0].rev, 5);
});

test('markKnown touches only the records it is given', () => {
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const book = { clients: [{ id: 'A', name: 'a', rev: 1 }, { id: 'B', name: 'b', rev: 1 }] };
  Sync.seedIndex(book);
  book.clients[0].name = 'edited here';
  book.clients[1] = { id: 'B', name: 'from the phone', rev: 2 };
  assert.equal(Sync.markKnown('clients', [book.clients[1]]), 1);
  const s = Sync.stampChanges(book);
  assert.deepEqual(s.changed, [{ collection: 'clients', id: 'A' }], 'A is still an unsaved local edit');
});

test('still being edited after the last try: the record edited during the read is left, the rest merged (#3415 review c)', async () => {
  const j1 = { id: 'J1', status: 'pending', rev: 3 };
  const j2 = { id: 'J2', status: 'pending', rev: 5 };
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4 }, { id: 'J2', status: 'ready', rev: 6 }], tombstones: [] };
  const ctx = windowWith({ held: { printLog: [j1, j2], tombstones: [] }, disk, pending: true,
    onFlush: (c) => { c._saveAllTimer = 1; } });   // an edit is always pending: every try
  const load = ctx.window.hubAPI.loadStore;
  let typed = 0;
  ctx.window.hubAPI.loadStore = async () => { j1.notes = 'typed during read ' + (++typed); return load(); };
  await ctx.mergeCollectionsFromDisk(['printLog']);
  assert.equal(ctx.order.filter((x) => x === 'flush').length, 3, 'three tries');
  assert.equal(j1.notes, 'typed during read 3', 'the edit made during the last read is not overwritten');
  assert.equal(j1.status, 'pending');
  assert.equal(j2.status, 'ready', 'the rest is merged');
  assert.equal(ctx.held.printLog[0], j1);
});

test('nothing pending: NOTHING is written; a save already on its way is waited for, then the book is read', async () => {
  const disk = { clients: [{ id: 'C1', name: 'From the phone', rev: 3 }], tombstones: [] };
  let landed = false;
  const inFlight = new Promise((r) => setTimeout(() => { landed = true; r(true); }, 20));
  const ctx = windowWith({ held: { clients: [{ id: 'C1', name: 'Old', rev: 2 }], tombstones: [] }, disk, inFlight });
  const load = ctx.window.hubAPI.loadStore;
  ctx.window.hubAPI.loadStore = async () => { assert.ok(landed, 'the book was read before the save on its way landed'); return load(); };
  await ctx.mergeCollectionsFromDisk(['clients']);
  assert.deepEqual(ctx.order, ['load'], 'a whole-book save with nothing to save');
  assert.equal(ctx.held.clients[0].name, 'From the phone');
});

test('ONE push, ONE write: with nothing pending, the window saves nothing that main would tell it again', async () => {
  // The window's own save is the only way a second tell happens (main's guard reads its older copies
  // as behind). Nothing pending: no save at all, so nothing for the guard to read.
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4 }], tombstones: [] };
  const ctx = windowWith({ held: { printLog: [{ id: 'J1', status: 'pending', rev: 3 }], tombstones: [] }, disk });
  await ctx.mergeCollectionsFromDisk(['printLog']);
  assert.equal(ctx.order.filter((x) => x === 'flush').length, 0);
});

test('a job missing its date, status or project is completed IN PLACE, and the next save does not re-stamp it', async () => {
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const j1 = { id: 'J1', status: 'pending', date: '2026-12-15', project: 'Bracket', rev: 3 };
  const held = { printLog: [j1], tombstones: [] };
  Sync.seedIndex(held);
  // The phone wrote it with no date and no project.
  const disk = { printLog: [{ id: 'J1', status: 'printing', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' }], tombstones: [] };
  const ctx = windowWith({ held, disk });
  // The real applyStoreFromSnapshot runs normalizeStoreSnapshot: model it, so a copy would show.
  const V = require(path.join(ROOT, 'lib/store-validate.js'));
  ctx.applyStoreFromSnapshot = (part) => { const { normalized } = V.normalizeStoreSnapshot(part); for (const k of Object.keys(normalized)) ctx.held[k] = normalized[k]; };
  await ctx.mergeCollectionsFromDisk(['printLog']);
  assert.equal(ctx.held.printLog[0], j1, 'detached: the window holds a copy, and an open editor saves into nothing');
  assert.equal(j1.date, '');
  assert.equal(j1.project, '');
  assert.equal(j1.status, 'printing');
  const summary = Sync.stampChanges({ printLog: ctx.held.printLog });
  assert.deepEqual(summary.changed, [], 're-stamped: the phone\'s next edit from rev 4 would be refused as stale');
  assert.equal(j1.rev, 4);
});

/** renderAfterBookUpdate, run for real against a small DOM stand-in, with `openTab` the screen on show. */
function renderWith(names, { openTab = 'logs-tab', replaceInput = false } = {}) {
  const calls = [];
  const elements = new Map();
  const mk = (id, tag) => ({ id, tagName: tag, value: '', selectionStart: 0, selectionEnd: 0,
    focus() { doc.activeElement = this; }, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } });
  const doc = {
    activeElement: null,
    getElementById: (id) => elements.get(id) || null,
    querySelector: (sel) => (sel === '.tab-content.active' && openTab ? { id: openTab } : null),
  };
  const search = mk('logSearch', 'INPUT');
  elements.set('logSearch', search);
  search.focus(); search.value = 'brack'; search.selectionStart = search.selectionEnd = 5;
  const ctx = {
    console, document: doc, calls,
    i18n: { applyToDom: () => calls.push('i18n') }, refreshCurrencyLabels: () => calls.push('currency'),
    initialRender: () => calls.push('initialRender'),
    checkRecurringOrders: () => calls.push('checkRecurringOrders'),
    // The real switchTab draws the screen as opening it does; the list redraw rebuilds the search box.
    switchTab: (tab) => {
      calls.push('switchTab:' + tab);
      if (replaceInput) {
        elements.set('logSearch', mk('logSearch', 'INPUT'));
        doc.activeElement = { tagName: 'BODY' };
      }
    },
  };
  for (const f of ['updateTabBadges', 'updateWaitingBadge', 'renderMachines', 'renderLogs', 'renderClients']) ctx[f] = () => calls.push(f);
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const src = read('renderer/app-boot.js');
  // The tab list, the table and the function sit together in the source: one slice holds them all.
  const start = src.indexOf('const BOOK_TABS');
  const fn = fnSource(src, 'function renderAfterBookUpdate(names) {');
  const end = src.indexOf(fn) + fn.length;
  assert.ok(start >= 0 && end > start);
  vm.runInContext(src.slice(start, end) + '\nrenderAfterBookUpdate(' + JSON.stringify(names) + ');', ctx);
  return { calls, doc, elements };
}

test('Customers open, a phone records a payment: the Customers screen is redrawn, balances and all (Fable, #3425)', () => {
  assert.deepEqual(renderWith(['printLog'], { openTab: 'clients-tab' }).calls,
    ['switchTab:clients-tab', 'updateTabBadges', 'i18n', 'currency']);
  assert.deepEqual(renderWith(['expenses'], { openTab: 'analytics-tab' }).calls, ['switchTab:analytics-tab', 'i18n', 'currency']);
  assert.deepEqual(renderWith(['clients'], { openTab: 'logs-tab' }).calls, ['switchTab:logs-tab', 'i18n', 'currency'],
    'a customer renamed on the phone shows in the job list');
});

test('never the boot checks, never a screen holding unsaved inputs, nothing for what no screen shows', () => {
  for (const n of ['printLog', 'clients', 'expenses', 'waitingList', 'inventory']) {
    const c = renderWith([n], { openTab: 'dashboard-tab' }).calls;
    assert.ok(!c.includes('initialRender') && !c.includes('checkRecurringOrders'), n);
  }
  assert.deepEqual(renderWith(['suppliers'], { openTab: 'settings-tab' }).calls, [], 'settings is never redrawn under someone');
  assert.deepEqual(renderWith(['printLog'], { openTab: 'calculator-tab' }).calls, ['updateTabBadges', 'i18n', 'currency']);
  assert.deepEqual(renderWith(['machMaintTasks'], { openTab: 'settings-tab' }).calls, ['renderMachines', 'i18n', 'currency']);
  assert.deepEqual(renderWith(['waitingList'], { openTab: 'queue-tab' }).calls, ['switchTab:queue-tab', 'updateWaitingBadge', 'i18n', 'currency']);
  assert.deepEqual(renderWith(['tombstones', 'auditLog'], { openTab: 'logs-tab' }).calls, [], 'nothing on screen shows these');
  assert.deepEqual(renderWith(['printLog'], { openTab: null }).calls, ['updateTabBadges', 'i18n', 'currency']);
});

/** The screens a tab draws when opened, read from switchTab, and the collections each one's file reads. */
function tabReads() {
  const { PHONE_WRITABLE } = require(path.join(ROOT, 'lib/lan-store-deltas.js'));
  const shell = read('renderer/shell.js');
  const body = fnSource(shell, 'function switchTab(tabId) {');
  const defined = new Map();
  for (const f of fs.readdirSync(path.join(ROOT, 'renderer')).filter((x) => x.endsWith('.js'))) {
    const text = read('renderer/' + f);
    for (const m of text.matchAll(/^(?:async )?function ([A-Za-z0-9_]+)\(/gm)) if (!defined.has(m[1])) defined.set(m[1], text);
  }
  const reads = (text) => PHONE_WRITABLE.filter((n) => new RegExp('(^|[^\'"`\\w.$])' + n + '(\\.|\\[|\\)|,|;|\\s)', 'm').test(text));
  const out = new Map();
  for (const m of body.matchAll(/if \(tabId === '([a-z-]+)'[^)]*\)\s*(\{[^}]*\}|[^;\n]*;)/g)) {
    const fns = [...m[2].matchAll(/([A-Za-z0-9_]+)\(\)/g)].map((x) => x[1]).filter((f) => defined.has(f));
    const set = new Set(out.get(m[1]) || []);
    for (const f of fns) for (const n of reads(defined.get(f))) set.add(n);
    out.set(m[1], [...set]);
  }
  return out;
}

test('every tab whose screens read what a phone writes is redrawn; the rest are named, with the reason', () => {
  const src = read('renderer/app-boot.js');
  const tabs = new Function(src.slice(src.indexOf('const BOOK_TABS'), src.indexOf(';', src.indexOf('const BOOK_TABS')) + 1) + ' return BOOK_TABS;')();
  // Screens that hold their own unsaved inputs, or show none of the book: redrawn when opened only.
  const NOT_REDRAWN = {
    'settings-tab': 'forms being edited',
    'calculator-tab': 'a quote being typed',
    'printfiles-tab': 'the library, not the book; its redraw also moves thumbnails to disk',
    'converter-tab': 'a file being converted', 'colorstudio-tab': 'a design being edited', 'hueforge-tab': 'a design being edited',
    'connectedapps-tab': 'connections, not the book',
  };
  const seen = tabReads();
  assert.ok(seen.size >= 15, 'switchTab read: ' + [...seen.keys()].join(', '));
  for (const [tab, collections] of seen) {
    if (NOT_REDRAWN[tab]) continue;
    if (collections.length) assert.ok(tabs.includes(tab), tab + ' shows ' + collections.join(', ') + ' and is left stale');
  }
  for (const tab of tabs) assert.ok(seen.has(tab), tab + ' is not a tab switchTab draws');
  for (const tab of Object.keys(NOT_REDRAWN)) assert.ok(!tabs.includes(tab), tab);
  assert.ok((seen.get('clients-tab') || []).includes('printLog'), 'the reader scan sees Customers reading the jobs');
});

test('what is drawn outside the open screen is named for the collections it shows', () => {
  const { PHONE_WRITABLE } = require(path.join(ROOT, 'lib/lan-store-deltas.js'));
  const src = read('renderer/app-boot.js');
  const table = src.slice(src.indexOf('const BOOK_UPDATE_RENDERS'), src.indexOf('const BOOK_UPDATE_UNSHOWN'));
  for (const k of table.matchAll(/^\s+([A-Za-z]+):/gm)) assert.ok(PHONE_WRITABLE.includes(k[1]), k[1]);
  // The Jobs count on its tab button counts open jobs; the waiting-list count counts the list.
  assert.match(table, /printLog: \['updateTabBadges'\]/);
  assert.match(table, /waitingList: \['updateWaitingBadge'\]/);
  assert.match(fnSource(read('renderer/notifications.js'), 'function updateTabBadges() {'), /printLog\.filter/);
});

test('a search box a redraw replaced keeps its text, focus and caret', () => {
  const { doc, elements } = renderWith(['printLog'], { openTab: 'logs-tab', replaceInput: true });
  const now = elements.get('logSearch');
  assert.equal(doc.activeElement, now, 'focus lost to the redraw');
  assert.equal(now.value, 'brack');
  assert.equal(now.selectionStart, 5);
  assert.equal(now.selectionEnd, 5);
});

test('an edit whose save began while the book was being read is never overwritten by the older read (Fable, #3425)', async () => {
  const Sync = require(path.join(ROOT, 'lib/sync.js'));
  const j1 = { id: 'J1', status: 'pending', notes: '', rev: 3 };
  const held = { printLog: [j1], tombstones: [] };
  Sync.seedIndex(held);
  // The book on disk, read before the shop's edit was saved.
  const disk = { printLog: [{ id: 'J1', status: 'pending', notes: '', rev: 3 }], tombstones: [] };
  const ctx = windowWith({ held, disk });
  const load = ctx.window.hubAPI.loadStore;
  ctx.window.hubAPI.loadStore = async () => {
    const book = await load();
    // While the read is awaited, the shop types and the 300 ms timer fires: its save starts and the timer clears.
    j1.notes = 'call the customer'; j1.rev = 4;
    ctx._saveAllTimer = null;
    return book;
  };
  await ctx.mergeCollectionsFromDisk(['printLog']);
  assert.equal(ctx.held.printLog[0].notes, 'call the customer', 'the older read overwrote the edit');
  assert.equal(ctx.held.printLog[0].rev, 4);
});
