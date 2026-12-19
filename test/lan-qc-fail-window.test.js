'use strict';
/**
 * The window's half of a phone's Fail QC (POST /api/orders/:id/qc-fail, lib/lan-rest.js
 * orderQcFail): renderer/app-boot.js onLanOrderUpdated, run for real in a VM. The job's fields,
 * the waste row and its draw are taken into the window's copy BEFORE its save, or that save
 * would write the shelf back as it was and drop the row. The draw is taken as a CHANGE to the
 * window's own spools (Fable on #3432, M1), so a desk deduction not yet saved is kept.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'renderer/app-boot.js'), 'utf8');

function fnSource(header) {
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

function windowWith() {
  const calls = [];
  const ctx = {
    console, calls,
    printLog: [{ id: 'J1', status: 'qc', project: 'Brackets' }],
    wasteLog: [{ id: 'W-old' }],
    inventory: [{ id: 'S1', material: 'PLA', weight: 1000, note: 'kept?' }, { id: 'S2', material: 'PETG', weight: 500 }],
    settings: {},
    document: { querySelector: () => null },
    saveAll: () => calls.push(['save', ctx.wasteLog.map((w) => w.id), ctx.inventory.map((s) => s.weight)]),
    renderWasteLog: () => calls.push(['renderWasteLog']),
    renderInventory: () => calls.push(['renderInventory']),
    renderLogs: () => {}, renderKanban: () => {}, renderDashboard: () => {},
    runStatusEffects: (o, effs) => calls.push(['effects', effs.map((e) => e.type)]),
    toast: () => {}, t: (k) => k,
    window: { hubAPI: { onLanOrderUpdated: (fn) => { ctx.handler = fn; } } },
  };
  vm.createContext(ctx);
  vm.runInContext(fnSource('function takeLanWasteAndSpools(payload) {'), ctx);
  vm.runInContext(fnSource('if (window.hubAPI?.onLanOrderUpdated) {'), ctx);
  assert.equal(typeof ctx.handler, 'function');
  return ctx;
}

const line = { orderId: 'J1', project: 'Brackets', weightUsed: 20, date: '2026-12-17', wasteId: 'W-new' };
const payload = () => ({
  id: 'J1', status: 'qc', changed: { qcStatus: 'fail', scrapped: true }, removed: [],
  effects: [{ type: 'webhook', event: 'qc_failed' }],
  waste: { id: 'W-new', orderId: 'J1', weight: 20, drawn: [{ spoolId: 'S1', grams: 20 }] },
  spools: [{ id: 'S1', material: 'PLA', weight: 980, usageHistory: [Object.assign({}, line)] }],
});

test('the waste row and the draw are taken before the save, the job\'s fields too', () => {
  const w = windowWith();
  w.handler(payload());
  const save = w.calls.find((c) => c[0] === 'save');
  assert.deepEqual(save, ['save', ['W-new', 'W-old'], [980, 500]], 'the save writes the new row and the new weight');
  assert.equal(w.printLog[0].scrapped, true);
  assert.equal(w.printLog[0].qcStatus, 'fail');
  // A change, not the disk's spool whole: this window's own fields stay, the book's usage line is added.
  // (Through JSON: the window's array is made in the VM's realm.)
  assert.deepEqual(JSON.parse(JSON.stringify(w.inventory[0])), { id: 'S1', material: 'PLA', weight: 980, note: 'kept?', usageHistory: [line] });
  assert.ok(w.calls.some((c) => c[0] === 'renderWasteLog'));
});

test('a desk deduction still waiting for its save is kept: the phone\'s grams come off on top (M1)', () => {
  const w = windowWith();
  // The desk took 30 g off S1 and wrote its own row; the save has not run, so the disk still
  // says 1000 and the book's write answered S1 = 980.
  w.inventory[0].weight = 970;
  w.wasteLog.unshift({ id: 'W-desk', orderId: 'J1', weight: 30, drawn: [{ spoolId: 'S1', grams: 30 }] });
  w.handler(payload());
  assert.equal(w.inventory[0].weight, 950, 'both failures come off the shelf, not just the phone\'s');
  assert.deepEqual(w.wasteLog.map((x) => x.id), ['W-new', 'W-desk', 'W-old']);
  const save = w.calls.find((c) => c[0] === 'save');
  assert.deepEqual(save[2], [950, 500]);
});

test('a draw that spilled onto a second spool comes off both; a draw never goes below empty', () => {
  const w = windowWith();
  w.inventory[1].weight = 5;   // the desk used most of S2 meanwhile
  const p = payload();
  p.waste.drawn = [{ spoolId: 'S1', grams: 20 }, { spoolId: 'S2', grams: 40 }];
  w.handler(p);
  assert.deepEqual(w.inventory.map((s) => s.weight), [980, 0]);
});

test('told twice, the draw is taken once; a spool the window does not hold is not invented', () => {
  const w = windowWith();
  w.handler(payload());
  const p = payload();
  p.waste.drawn.push({ spoolId: 'S9', grams: 1 });
  p.spools.push({ id: 'S9', weight: 1 });
  w.handler(p);
  assert.deepEqual(w.wasteLog.map((x) => x.id), ['W-new', 'W-old']);
  assert.deepEqual(w.inventory.map((s) => s.id), ['S1', 'S2']);
  assert.deepEqual(w.inventory.map((s) => s.weight), [980, 500], 'the second telling takes nothing more');
  assert.equal(w.inventory[0].usageHistory.length, 1);
});

test('a row the window already read from disk is not drawn again', () => {
  const w = windowWith();
  w.wasteLog.unshift({ id: 'W-new' });
  w.inventory[0].weight = 980;
  w.handler(payload());
  assert.deepEqual(w.inventory.map((s) => s.weight), [980, 500]);
});

test('a move with no waste (a board move from a phone) changes neither list', () => {
  const w = windowWith();
  w.handler({ id: 'J1', status: 'pending', changed: { status: 'pending' }, removed: [], effects: [] });
  assert.deepEqual(w.wasteLog.map((x) => x.id), ['W-old']);
  assert.deepEqual(w.inventory.map((s) => s.weight), [1000, 500]);
  assert.ok(!w.calls.some((c) => c[0] === 'renderWasteLog'));
});

test('prototype keys in a sent usage line are not written onto the window\'s object', () => {
  const w = windowWith();
  const p = payload();
  p.spools = [{ id: 'S1', weight: 970, usageHistory: [JSON.parse('{"wasteId":"W-new","weightUsed":20,"__proto__":{"polluted":1}}')] }];
  w.handler(p);
  assert.equal(w.inventory[0].weight, 980, 'the weight is the window\'s own less the draw, not the sent 970');
  assert.equal(({}).polluted, undefined);
  assert.equal(w.inventory[0].usageHistory[0].polluted, undefined);
  assert.equal(vm.runInContext('({}).polluted', w), undefined, 'nor onto the window\'s Object.prototype');
});

test('a phone\'s Fail QC says what happened and redraws Analytics (L5)', () => {
  const said = [];
  let drawn = 0;
  const w = windowWith();
  w.toast = (msg) => said.push(msg);
  w.renderAnalytics = () => { drawn++; };
  w.handler(payload());
  assert.deepEqual(said, ['ord.qc_failed_phone_scrap'], 'scrapped, not "status → qc"');
  assert.equal(drawn, 1);
  const r = windowWith();
  const told = [];
  r.toast = (msg) => told.push(msg);
  const p = payload();
  p.status = 'pending';
  p.changed = { qcStatus: 'fail', status: 'pending' };
  r.handler(p);
  assert.deepEqual(told, ['ord.qc_failed_phone_requeue']);
});

test('a board move from a phone keeps its status toast and does not redraw Analytics', () => {
  const said = [];
  let drawn = 0;
  const w = windowWith();
  w.toast = (msg) => said.push(msg);
  w.renderAnalytics = () => { drawn++; };
  w.handler({ id: 'J1', status: 'pending', changed: { status: 'pending' }, removed: [], effects: [] });
  assert.equal(said.length, 1);
  assert.match(said[0], /ord.status_updated_phone/);
  assert.equal(drawn, 0);
});
