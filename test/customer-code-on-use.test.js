'use strict';
/** The code of a job's customer link is made when something needs it, never at start (Dev Hub, Dec 25 2026). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const labels = (cloud, job) => {
  const qr = [], saved = [];
  const box = { console, setTimeout: () => 0, crypto: globalThis.crypto, Uint8Array, settings: { cloud }, printLog: [job], clients: [], t: (k) => k, toast() {},
    shownMaterial: (m) => m, saveAll: () => saved.push(job.trackingToken), KhaytLabels: { buildLabelSheet: () => '' },
    document: { getElementById: () => ({ innerHTML: '' }), documentElement: { classList: { add() {}, remove() {} } } }, addEventListener() {} };
  box.window = box; box.globalThis = box;
  box.hubAPI = { generateQR: async (x) => { qr.push(x); return ''; } };
  vm.createContext(box);
  vm.runInContext(read('renderer/util.js'), box); vm.runInContext(read('renderer/labels.js'), box);
  return { qr, saved, print: () => box.printOrderLabels([job.id]) };
};

test('starting the app gives no job a code', () => {
  assert.doesNotMatch(read('renderer/app-state.js'), /trackingToken|TrackingToken/);
});

test('a label gives a job its code, saves it, and keeps it', async () => {
  const job = { id: 'J1', project: 'Vase' };
  const l = labels({ enabled: true, url: 'https://cloud.example/' }, job);
  await l.print(); await l.print();
  assert.match(job.trackingToken, /^[0-9a-f]{32}$/);
  assert.deepEqual(l.qr, Array(2).fill('https://cloud.example/p/' + job.trackingToken));
  assert.deepEqual(l.saved, [job.trackingToken], 'one normal save');
});

test('without Khayt Cloud the label names the job and gives it no code', async () => {
  const job = { id: 'J1' };
  const l = labels({}, job);
  await l.print();
  assert.deepEqual([l.qr, l.saved, job.trackingToken], [['KHAYT-ORDER:J1'], [], undefined]);
});

test('a code made on use is an edit: stamped, sent, and kept by the other computer', () => {
  require('../lib/sync.js');
  const S = globalThis.KhaytSync, clone = (x) => JSON.parse(JSON.stringify(x));
  const agreed = { printLog: [{ id: 'J1', project: 'Vase', rev: 2, updatedAt: '2026-12-24T01:00:00.000Z' }], tombstones: [] };
  S.setScope('code-' + Math.random()); S.seedIndex(clone(agreed)); S.markSynced(clone(agreed));
  const mine = clone(agreed); mine.printLog[0].trackingToken = 'aa';
  S.stampChanges(mine);
  assert.equal(mine.printLog[0].rev, 3);
  const other = clone(agreed);
  S.applyDeltas(other, { deltas: [{ collection: 'printLog', record: mine.printLog[0] }], tombstones: [] });
  assert.equal(other.printLog[0].trackingToken, 'aa');
});
