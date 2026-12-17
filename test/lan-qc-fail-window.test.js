'use strict';
/**
 * The window's half of a phone's Fail QC (POST /api/orders/:id/qc-fail, lib/lan-rest.js
 * orderQcFail): renderer/app-boot.js onLanOrderUpdated, run for real in a VM. The job's fields,
 * the waste row and the spools the write changed are taken into the window's copy BEFORE its
 * save, or that save would write the shelf back as it was and drop the row.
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

const payload = () => ({
  id: 'J1', status: 'qc', changed: { qcStatus: 'fail', scrapped: true }, removed: [],
  effects: [{ type: 'webhook', event: 'qc_failed' }],
  waste: { id: 'W-new', orderId: 'J1', weight: 20 },
  spools: [{ id: 'S1', material: 'PLA', weight: 980 }],
});

test('the waste row and the changed spools are taken before the save, the job\'s fields too', () => {
  const w = windowWith();
  w.handler(payload());
  const save = w.calls.find((c) => c[0] === 'save');
  assert.deepEqual(save, ['save', ['W-new', 'W-old'], [980, 500]], 'the save writes the new row and the new weight');
  assert.equal(w.printLog[0].scrapped, true);
  assert.equal(w.printLog[0].qcStatus, 'fail');
  // The spool is taken WHOLE: a field the write no longer holds is not kept.
  assert.deepEqual(w.inventory[0], { id: 'S1', material: 'PLA', weight: 980 });
  assert.ok(w.calls.some((c) => c[0] === 'renderWasteLog'));
});

test('told twice, the row is added once; a spool the window does not hold is not invented', () => {
  const w = windowWith();
  w.handler(payload());
  const p = payload();
  p.spools.push({ id: 'S9', weight: 1 });
  w.handler(p);
  assert.deepEqual(w.wasteLog.map((x) => x.id), ['W-new', 'W-old']);
  assert.deepEqual(w.inventory.map((s) => s.id), ['S1', 'S2']);
});

test('a move with no waste (a board move from a phone) changes neither list', () => {
  const w = windowWith();
  w.handler({ id: 'J1', status: 'pending', changed: { status: 'pending' }, removed: [], effects: [] });
  assert.deepEqual(w.wasteLog.map((x) => x.id), ['W-old']);
  assert.deepEqual(w.inventory.map((s) => s.weight), [1000, 500]);
  assert.ok(!w.calls.some((c) => c[0] === 'renderWasteLog'));
});

test('prototype keys in a spool are not written onto the window\'s object', () => {
  const w = windowWith();
  const p = payload();
  p.spools = [JSON.parse('{"id":"S1","weight":970,"__proto__":{"polluted":1}}')];
  w.handler(p);
  assert.equal(w.inventory[0].weight, 970);
  assert.equal(({}).polluted, undefined);
  assert.equal(w.inventory[0].polluted, undefined);
});
