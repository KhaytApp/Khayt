'use strict';
/**
 * Deleting a job takes its customer page down (renderer/clients.js, THE PAGE OF A JOB THAT WAS DELETED).
 * Before, the page stayed up and a deleted quote could still be opened and approved.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const R = require('../lib/record-delete.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const clientsJs = read('renderer/clients.js');
const cutFn = (src, name) => { const i = src.indexOf(`function ${name}(`); const at = src.slice(i - 6, i) === 'async ' ? i - 6 : i; return src.slice(at, src.indexOf('\n}\n', i) + 3); };
const takedowns = clientsJs.slice(clientsJs.indexOf('let _portalTakedownsRunning'), clientsJs.indexOf('/**\n * A price-list or address row worth keeping'));
const plain = (x) => JSON.parse(JSON.stringify(x));
const tick = () => new Promise((r) => setTimeout(r, 0));
const quote = (over) => ({ id: 'Q1', status: 'quote', trackingToken: 'tokQ1', cloudPublished: true, price: 50, ...over });

/** One window. `disk` is its localStorage, which outlives it. */
function shop({ orders, disk = {}, cloud, answer = async () => ({ ok: true }) }) {
  const asked = [], said = [], undo = [];
  const w = {
    printLog: orders, inventory: [], expenses: [], wasteLog: [], timeEntries: [], loyaltyLedger: [], giftCards: [], clients: [], products: [],
    settings: { cloud: cloud || { enabled: true, url: 'https://c', shopId: 's1', token: 'tk' } },
    KhaytRecordDelete: R, console, setTimeout, Object, Set, JSON,
    localStorage: { getItem: (k) => (k in disk ? disk[k] : null), setItem: (k, v) => { disk[k] = String(v); } },
    hubAPI: { cloudUnpublish: async (o) => { asked.push(plain(o)); return answer(o); } },
    saves: 0, saveAll() { w.saves += 1; }, confirmModal: async () => true, t: (k) => k,
    toast: (m, kind, ms, o) => { said.push(m); if (o && o.undo) undo.push(o.undo); },
    downloadBlob: () => {}, Blob: class {}, updateStatus: () => {},
  };
  for (const f of ['renderKanban', 'renderLogs', 'renderAnalytics', 'renderPortfolio', 'renderDashboard', 'renderStorageUsage']) w[f] = () => {};
  w.window = w;
  vm.createContext(w);
  vm.runInContext(takedowns + cutFn(read('renderer/order-flows.js'), 'deleteLog') + cutFn(read('renderer/invoicing.js'), 'rejectQuote') + cutFn(read('renderer/settings.js'), 'pruneArchivedOrders'), w);
  return { w, asked, said, undo, disk };
}
const left = (s) => Object.values(JSON.parse(s.disk['khayt.portalTakedown.v1'] || '{}')).flat();

for (const how of ['deleteLog', 'rejectQuote']) {
  test(`${how}: the page comes down at once, and nothing is left to do`, async () => {
    const s = shop({ orders: [quote()] });
    await s.w[how]('Q1'); await tick();
    assert.equal(s.w.printLog.length, 0);
    assert.deepEqual(s.asked, [{ url: 'https://c', shopId: 's1', token: 'tk', pubToken: 'tokQ1' }]);
    assert.deepEqual(left(s), []);
  });
  test(`${how}: the cloud can't be reached: kept over a restart, and tried until it says yes`, async () => {
    const s = shop({ orders: [quote()], answer: async () => ({ ok: false, error: 'offline' }) });
    await s.w[how]('Q1'); await tick();
    assert.deepEqual(left(s), ['tokQ1']);
    const later = shop({ orders: [], disk: s.disk });
    await later.w.runPortalTakedowns();
    assert.deepEqual(later.asked.map((a) => a.pubToken), ['tokQ1']);
    assert.deepEqual(left(later), []);
    await later.w.runPortalTakedowns();
    assert.equal(later.asked.length, 1, 'not asked again');
  });
  test(`${how}: undone, the job is back unpublished, and says so`, async () => {
    const s = shop({ orders: [quote()] });
    await s.w[how]('Q1'); await tick();
    s.undo[0](); await tick();
    assert.equal(s.w.printLog[0].cloudPublished, false);
    assert.equal(s.w.printLog[0].trackingToken, 'tokQ1');
    assert.equal('portalTakedownPending' in s.w.printLog[0], false);
    assert.equal(s.said.at(-1), 'oe.restored_unpublished');
  });
}
test('undone before the page is down: marked, so it is not published over, until the cloud has said yes', async () => {
  let up = false;
  const s = shop({ orders: [quote()], answer: async () => ({ ok: up }) });
  await s.w.deleteLog('Q1'); await tick();
  s.undo[0](); await tick();
  assert.equal(s.w.printLog[0].portalTakedownPending, true);
  assert.deepEqual(left(s), []);
  up = true;
  await s.w.runPortalTakedowns();
  assert.equal('portalTakedownPending' in s.w.printLog[0], false);
  assert.equal(s.w.printLog[0].cloudPublished, false);
});
test('undone while the request is out: the mark comes off by itself', async () => {
  let release; const wait = new Promise((r) => { release = r; });
  const s = shop({ orders: [quote()], answer: async () => { await wait; return { ok: true }; } });
  await s.w.deleteLog('Q1');
  s.undo[0]();
  assert.equal(s.w.printLog[0].portalTakedownPending, true);
  release(); await tick(); await tick(); await tick();
  assert.equal('portalTakedownPending' in s.w.printLog[0], false);
  assert.deepEqual(left(s), []);
});
test('a job that was never published: no request, nothing said', async () => {
  const s = shop({ orders: [quote({ cloudPublished: false })] });
  await s.w.deleteLog('Q1'); s.undo[0](); await tick();
  assert.deepEqual(s.asked, []);
  assert.equal(s.said.includes('oe.restored_unpublished'), false);
  assert.equal('khayt.portalTakedown.v1' in s.disk, false);
});
test('a job that may not be deleted keeps its page', async () => {
  const s = shop({ orders: [quote({ invoiceNumber: 'INV-1' })] });
  await s.w.deleteLog('Q1'); await tick();
  assert.equal(s.w.printLog.length, 1);
  assert.deepEqual(s.asked, []);
});
test('"Prune archived jobs" takes the pages of the removed jobs down, and no others', async () => {
  const s = shop({ orders: [quote({ archived: true }), quote({ id: 'A2', archived: true, cloudPublished: false, trackingToken: 'tokA2' }), quote({ id: 'K', trackingToken: 'tokK' })] });
  await s.w.pruneArchivedOrders(); await tick();
  assert.deepEqual(s.w.printLog.map((o) => o.id), ['K']);
  assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokQ1']);
});
test('another shop signed in meanwhile is never asked for this shop\'s page', async () => {
  const s = shop({ orders: [quote()], cloud: { enabled: false, url: 'https://c', shopId: 's1' } });   // signed out
  await s.w.deleteLog('Q1'); await tick();
  assert.deepEqual(s.asked, []);
  const other = shop({ orders: [], disk: s.disk, cloud: { enabled: true, url: 'https://c', shopId: 's2', token: 'x' } });
  await other.w.runPortalTakedowns();
  assert.deepEqual(other.asked, []);
  const back = shop({ orders: [], disk: s.disk });
  await back.w.runPortalTakedowns();
  assert.deepEqual(back.asked.map((a) => a.pubToken), ['tokQ1']);
});
test('a publish that lands after the delete is taken down again', async () => {
  const s = shop({ orders: [] });
  assert.equal(s.w.takeDownIfDeleted(quote()), true); await tick();
  assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokQ1']);
  const there = shop({ orders: [quote()] });
  assert.equal(there.w.takeDownIfDeleted(quote()), false);
  assert.deepEqual(there.asked, []);
  const src = read('renderer/integrations.js');
  assert.equal(src.split('takeDownIfDeleted(order)').length - 1, 2, 'asked after both publishes');
});
test('a job restored from a backup with its page keeps it', async () => {
  const s = shop({ orders: [quote()], disk: { 'khayt.portalTakedown.v1': JSON.stringify({ 'https://c|s1': ['tokQ1'] }) } });
  await s.w.runPortalTakedowns();
  assert.deepEqual(s.asked, []);
  assert.deepEqual(left(s), []);
});
test('an unreadable list is no list', async () => {
  for (const bad of ['{', '[]', '7', '{"https://c|s1":5}', '{"https://c|s1":[null,3]}']) {
    const s = shop({ orders: [], disk: { 'khayt.portalTakedown.v1': bad } });
    await s.w.runPortalTakedowns();
    assert.deepEqual(s.asked, [], bad);
  }
});
