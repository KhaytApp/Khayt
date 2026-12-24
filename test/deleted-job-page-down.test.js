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
    downloadBlob: () => {}, Blob: class {}, updateStatus: () => {}, answersBeforeDelete: async () => new Map(), saidKept: () => {},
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

/* ---- an answer the shop hasn't seen, looked for before the delete ---- */
const PO = require('../lib/portal-owner.js');
const intJs = read('renderer/integrations.js');
const answers = intJs.slice(intJs.indexOf('const ANSWER_WAIT_MS'), intJs.indexOf('/**\n * The approvals that wait on the shop'));
const APPROVED = { type: 'approve', at: '2026-12-24T10:00:00Z' };
const PAID = { status: 'paid', amount: 20, reference: 'r1', at: '2026-12-24T10:00:00Z' };

/** The same window with the cloud's list. `items` may be a function (what it answers, or how long it takes). */
function asking(o, items, over = {}) {
  const s = shop(o);
  const { w } = s;
  s.looks = 0; s.applied = [];
  Object.assign(w, {
    KhaytPortalOwner: PO, Map, Promise, clearTimeout, localDateStr: () => '2026-12-24',
    setTimeout: (f, ms) => setTimeout(f, ms >= 5000 ? 20 : ms), countPhrase: (k, n) => `${k}:${n}`,
    applyPortalResponse: (order, list, token, opts) => {
      s.applied.push([order.id, plain(opts)]);
      const said = PO.responseFor(list, token, order, {});
      if (said.advance && opts.mayMove) order.status = 'pending';
      const pay = list.find((x) => x.token === token).payment;
      if (pay) order.portalPayments = [{ key: PO.portalPaymentQuestion(list, token, { ...order, portalPayments: [] }, {}) && 'k', amount: pay.amount }];
    },
  }, over);
  Object.assign(w, { payStatus: () => 'unpaid', orderOwedBase: () => 10, fmtPrice: (n) => `${n} SAR`, fmtCount: String, buildExportPayload: () => ({ printLog: w.printLog }) });
  s.backups = [];
  w.hubAPI.writeBackup = async (json, o) => { s.backups.push([JSON.parse(json).printLog.length, plain(o)]); return '/b/pre-wipe-1.json'; };
  w.hubAPI.cloudPublishedList = async () => { s.looks += 1; return typeof items === 'function' ? items(s) : { ok: true, items }; };
  vm.runInContext(answers + cutFn(intJs, 'clearAllCounts') + cutFn(intJs, 'clearAllLogs'), w);
  return s;
}

for (const how of ['deleteLog', 'rejectQuote']) {
  test(`${how}: the customer has just approved: the quote stays, moves on, keeps its page, and the shop is told`, async () => {
    const s = asking({ orders: [quote()] }, [{ token: 'tokQ1', action: APPROVED }]);
    await s.w[how]('Q1'); await tick();
    assert.equal(s.w.printLog[0].status, 'pending');
    assert.deepEqual(s.asked, []);
    assert.equal(s.said.at(-1), 'oe.just_approved');
    assert.deepEqual(s.applied, [['Q1', { quiet: true, told: true, mayMove: true }]]);
  });
  test(`${how}: the customer has just paid: the job stays`, async () => {
    const s = asking({ orders: [quote({ cloudDeposit: 20 })] }, [{ token: 'tokQ1', payment: PAID }]);
    await s.w[how]('Q1'); await tick();
    assert.equal(s.w.printLog.length, 1);
    assert.equal(s.said.at(-1), 'oe.just_paid');
    assert.deepEqual(s.asked, []);
  });
  for (const [why, items] of [
    ['nothing new', [{ token: 'tokQ1', action: null }]], ['a decline', [{ token: 'tokQ1', action: { type: 'reject' } }]],
    ['an approval of an earlier price', [{ token: 'tokQ1', action: null, lapsedAction: APPROVED, actionStale: true }]],
    ['another job\'s approval', [{ token: 'other', action: APPROVED }]],
    ['offline', () => ({ ok: false, error: 'offline' })], ['a thrown error', () => { throw new Error('x'); }],
    ['no answer in time', () => new Promise(() => {})], ['no list', () => ({ ok: true })],
  ]) test(`${how}: ${why}: deleted as before, page down`, async () => {
    const s = asking({ orders: [quote()] }, items);
    await s.w[how]('Q1'); await tick();
    assert.equal(s.w.printLog.length, 0);
    assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokQ1']);
    assert.deepEqual(s.applied, []);
  });
}
test('someone who may not move jobs is told once; the second delete goes through', async () => {
  const s = asking({ orders: [quote()] }, [{ token: 'tokQ1', action: APPROVED }], { operatorCan: () => false });
  await s.w.deleteLog('Q1');
  assert.equal(s.w.printLog[0].status, 'quote');
  await s.w.deleteLog('Q1');
  assert.equal(s.w.printLog.length, 0);
});
test('the automatic look takes the answer in while this one waits: the job stays all the same', async () => {
  const s = asking({ orders: [quote()] }, (x) => { x.w.printLog[0].status = 'pending'; return { ok: true, items: [{ token: 'tokQ1', action: APPROVED }] }; });
  await s.w.deleteLog('Q1');
  assert.equal(s.w.printLog.length, 1);
  assert.equal(s.said.at(-1), 'oe.just_approved');
  const p = asking({ orders: [quote()] }, (x) => { x.w.printLog[0].portalPayments = [{ key: 'k' }]; return { ok: true, items: [{ token: 'tokQ1' }] }; });
  await p.w.deleteLog('Q1');
  assert.equal(p.said.at(-1), 'oe.just_paid');
});
test('no page, or not signed in: the cloud is not asked', async () => {
  const none = asking({ orders: [quote({ cloudPublished: false })] }, []);
  await none.w.deleteLog('Q1');
  const out = asking({ orders: [quote()], cloud: { enabled: false, url: 'https://c', shopId: 's1' } }, []);
  await out.w.deleteLog('Q1');
  assert.deepEqual([none.looks, out.looks, none.w.printLog.length, out.w.printLog.length], [0, 0, 0, 0]);
});
for (const how of ['pruneArchivedOrders', 'clearAllLogs']) {
  test(`${how}: one look for all; the answered jobs stay and are counted, the other pages come down`, async () => {
    const list = ['A', 'B', 'C', 'D'].map((id) => quote({ id, archived: true, trackingToken: 'tok' + id }));
    const s = asking({ orders: list }, [{ token: 'tokA', action: APPROVED }, { token: 'tokB', payment: PAID }, { token: 'tokC' }]);
    await s.w[how](); for (let i = 0; i < 6; i++) await tick();
    assert.equal(s.looks, 1);
    assert.deepEqual(s.w.printLog.map((o) => o.id), ['A', 'B']);
    assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokC', 'tokD']);
    assert.ok(s.said.includes('oe.kept_answered:2'));
  });
}
test('"Clear all" takes every page down, and leaves a job that came in meanwhile', async () => {
  const s = asking({ orders: [quote()] }, (x) => { x.w.printLog.push(quote({ id: 'NEW', trackingToken: 'tokN' })); return { ok: true, items: [] }; });
  await s.w.clearAllLogs(); await tick();
  assert.deepEqual(s.w.printLog.map((o) => o.id), ['NEW']);
  assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokQ1']);
  assert.equal(s.said.at(-1), 'log.cleared');
});
test('"Prune archived jobs": a job sync changed or un-archived while the cloud was asked stays, page and all', async () => {
  const list = ['A', 'B', 'C'].map((id) => quote({ id, archived: true, trackingToken: 'tok' + id }));
  const s = asking({ orders: list }, (x) => {
    x.w.printLog = x.w.printLog.map((o) => (o.id === 'A' ? { ...o, notes: 'edited on another computer' } : o.id === 'B' ? { ...o, archived: false } : o));
    return { ok: true, items: [] };
  });
  await s.w.pruneArchivedOrders(); for (let i = 0; i < 6; i++) await tick();
  assert.deepEqual(s.w.printLog.map((o) => o.id), ['A', 'B']);
  assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokC']);
});

test('"Delete all jobs" says what goes, saves and checks a backup first, and names it', async () => {
  const s = asking({ orders: [quote({ status: 'pending', invoiceNumber: 'INV-1', paymentLog: [{ amount: 5 }, { amount: -5 }] }), quote({ id: 'Q2' })] }, []);
  let asked = null, words = [];
  s.w.confirmModal = async (m, o) => { asked = [m, plain(o)]; return true; };
  s.w.t = (k, v) => { words.push([k, plain(v || null)]); return k; };
  await s.w.clearAllLogs(); await tick();
  assert.equal(asked[0], 'log.clear_q\n\nlog.clear_counts\n\nlog.clear_backup_first');
  assert.equal(asked[1].focusCancel, true);
  assert.deepEqual(words.find((x) => x[0] === 'log.clear_counts')[1], { jobs: '2', invoices: '1', payments: '1', unpaid: '10 SAR (1)' });
  assert.deepEqual(s.backups, [[2, { kind: 'pre-clear' }]]);
  assert.deepEqual(words.at(-1), ['log.cleared', { file: '/b/pre-wipe-1.json' }]);
  assert.equal(s.w.printLog.length, 0);
});
for (const [why, answer] of [['refused', async () => ({ ok: false, error: 'disk_low' })], ['an old copy kept', async () => ({ ok: true, kept: true, path: '/b/x' })], ['thrown', async () => { throw new Error('x'); }], ['no answer', async () => undefined]]) {
  test(`"Delete all jobs", the backup ${why}: nothing is deleted, no page comes down`, async () => {
    const s = asking({ orders: [quote()] }, []);
    s.w.hubAPI.writeBackup = answer;
    await s.w.clearAllLogs(); await tick();
    assert.deepEqual([s.w.printLog.length, s.asked.length, s.w.saves, s.said.at(-1)], [1, 0, 0, 'log.clear_failed']);
  });
}
test('"Delete all jobs": the owner only, and a job that changed while the backup was written stays', async () => {
  const s = asking({ orders: [quote()] }, [], { currentOperatorRoleKey: () => 'manager' });
  await s.w.clearAllLogs();
  assert.deepEqual([s.w.printLog.length, s.backups.length, s.said.at(-1)], [1, 0, 'log.clear_owner_only']);
  const c = asking({ orders: [quote(), quote({ id: 'Q2' })] }, []);
  c.w.hubAPI.writeBackup = async () => { c.w.printLog[1].notes = 'edited'; return '/b/1.json'; };
  await c.w.clearAllLogs();
  assert.deepEqual(c.w.printLog.map((o) => o.id), ['Q2']);
});
test('the backup before it is read back and never rotated away, and the button is in Settings\' Data card', () => {
  const main = read('main.js'), page = read('renderer/index.html');
  assert.match(main, /kind === 'pre-clear' \? \{ filename: upgradeBackup\.preWipeBackupName\(/);
  assert.match(main, /if \(kind === 'pre-clear' && !isGoodBackupCopy\(fullPath\)\) return \{ ok: false/);
  assert.equal(page.split('id="btnClearLogs"').length, 2);
  assert.ok(page.indexOf('id="btnClearLogs"') > page.indexOf('data-i18n="set.data_section"') && page.indexOf('id="btnClearLogs"') < page.indexOf('id="btnReset"'));
});
