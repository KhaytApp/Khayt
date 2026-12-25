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
function shop({ orders, disk = {}, cloud, answer = async () => ({ ok: true }), pulled = true }) {
  const asked = [], said = [], undo = [];
  const w = {
    printLog: orders, inventory: [], expenses: [], wasteLog: [], timeEntries: [], loyaltyLedger: [], giftCards: [], clients: [], products: [],
    settings: { cloud: cloud || { enabled: true, url: 'https://c', shopId: 's1', token: 'tk' } },
    KhaytRecordDelete: R, KhaytPortalOwner: { portalUrl: (u, k) => u + '/p/' + k }, KhaytCloudSync: { hasPulled: () => pulled }, console, setTimeout, Object, Set, JSON,
    localStorage: { getItem: (k) => (k in disk ? disk[k] : null), setItem: (k, v) => { disk[k] = String(v); } },
    hubAPI: { cloudUnpublish: async (o) => { asked.push(plain(o)); return answer(o); } },
    saves: 0, saveAll() { w.saves += 1; }, confirmModal: async () => true, t: (k) => k,
    toast: (m, kind, ms, o) => { said.push(m); if (o && o.undo) undo.push(o.undo); },
    replaceTrackingToken: (o) => { o.trackingToken = 'new-' + o.id; o.trackingCodeAt = '2026-12-25T08:00:00.000Z'; },
    downloadBlob: () => {}, Blob: class {}, updateStatus: () => {}, answersBeforeDelete: async () => new Map(), saidKept: () => {},
  };
  for (const f of ['renderKanban', 'renderLogs', 'renderAnalytics', 'renderPortfolio', 'renderDashboard', 'renderStorageUsage']) w[f] = () => {};
  w.window = w;
  vm.createContext(w);
  vm.runInContext(takedowns + cutFn(read('renderer/order-flows.js'), 'deleteLog') + cutFn(read('renderer/invoicing.js'), 'rejectQuote') + cutFn(read('renderer/settings.js'), 'pruneArchivedOrders'), w);
  return { w, asked, said, undo, disk };
}
const entries = (s) => Object.values(JSON.parse(s.disk['khayt.portalTakedown.v1'] || '{}')).flat();
const left = (s) => entries(s).map((e) => e.token);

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
  const s = shop({ orders: [quote()], disk: { 'khayt.portalTakedown.v1': JSON.stringify({ 'https://c|s1': [{ token: 'tokQ1', id: 'Q1' }] }) } });
  await s.w.runPortalTakedowns();
  assert.deepEqual(s.asked, []);
  assert.deepEqual(left(s), []);
});
test('an unreadable list is no list', async () => {
  for (const bad of ['{', '[]', '7', '{"https://c|s1":5}', '{"https://c|s1":[null,3,"",{"token":7}]}']) {
    const s = shop({ orders: [], disk: { 'khayt.portalTakedown.v1': bad } });
    await s.w.runPortalTakedowns();
    assert.deepEqual(s.asked, [], bad);
  }
});

test('a bare token in the list, from before the entries named the job, still comes down', async () => {
  const s = shop({ orders: [], disk: { 'khayt.portalTakedown.v1': '{"https://c|s1":["tokOld"]}' } });
  await s.w.runPortalTakedowns();
  assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokOld']);
  assert.deepEqual(left(s), []);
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
  Object.assign(w, { tombstones: [], payStatus: () => 'unpaid', orderOwedBase: () => 10, fmtPrice: (n) => `${n} SAR`, fmtCount: String, buildExportPayload: () => ({ printLog: w.printLog }) });
  s.backups = [];
  s.counters = [];
  w.numbersFromMain = async (req) => { s.counters.push([req.op, req.orders.length]); return { ok: true }; };
  w.$ = () => null;
  w.hubAPI.writeBackup = async (json, o) => { s.backups.push([JSON.parse(json).printLog.length, plain(o)]); return '/b/pre-wipe-1.json'; };
  w.hubAPI.cloudPublishedList = async () => { s.looks += 1; return typeof items === 'function' ? items(s) : { ok: true, items }; };
  w.jobRef = String;
  vm.runInContext(answers + ['clearAllCounts', 'clearAllAnswer', 'drawClearAll', 'clearAllLogs'].map((f) => cutFn(intJs, f)).join('\n'), w);
  return s;
}

const UNREAD = [
  ['offline', () => ({ ok: false, error: 'offline' })], ['a thrown error', () => { throw new Error('x'); }],
  ['no answer in time', () => new Promise(() => {})], ['no list', () => ({ ok: true })],
];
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
  ]) test(`${how}: ${why}: deleted as before, page down`, async () => {
    const s = asking({ orders: [quote()] }, items);
    await s.w[how]('Q1'); await tick();
    assert.equal(s.w.printLog.length, 0);
    assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokQ1']);
    assert.deepEqual(s.applied, []);
  });
  for (const [why, items] of UNREAD) test(`${how}: ${why}: the look failed, so the job and its page stay, and the shop is told`, async () => {
    const s = asking({ orders: [quote()] }, items);
    await s.w[how]('Q1'); await tick();
    assert.equal(s.w.printLog.length, 1);
    assert.deepEqual([s.asked, s.applied], [[], []]);
    assert.equal(s.said.at(-1), 'oe.not_checked');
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
for (const how of ['pruneArchivedOrders']) {
  test(`${how}: one look for all; the answered jobs stay and are counted, the other pages come down`, async () => {
    const list = ['A', 'B', 'C', 'D'].map((id) => quote({ id, archived: true, trackingToken: 'tok' + id }));
    const s = asking({ orders: list }, [{ token: 'tokA', action: APPROVED }, { token: 'tokB', payment: PAID }, { token: 'tokC' }]);
    await s.w[how](); for (let i = 0; i < 6; i++) await tick();
    assert.equal(s.looks, 1);
    assert.deepEqual(s.w.printLog.map((o) => o.id), ['A', 'B']);
    assert.deepEqual(s.asked.map((a) => a.pubToken), ['tokC', 'tokD']);
    assert.ok(s.said.includes('oe.kept_answered:2'));
  });
  test(`${how}: the look failed: jobs without a page go, the published ones stay and are named`, async () => {
    const list = ['A', 'B', 'C', 'D', 'E'].map((id) => quote({ id, archived: true, trackingToken: 'tok' + id, cloudPublished: id !== 'B', project: 'Job ' + id }));
    const told = [];
    const s = asking({ orders: list }, UNREAD[0][1], { t: (k, v) => { if (v && v.list) told.push([k, v.list, v.n]); return k; } });
    await s.w[how](); for (let i = 0; i < 6; i++) await tick();
    assert.deepEqual(s.w.printLog.map((o) => o.id), ['A', 'C', 'D', 'E']);
    assert.deepEqual(s.asked, []);
    assert.deepEqual(told, [['sync.and_more', 'Job A · Job C · Job D', 1], ['oe.kept_unchecked', 'sync.and_more', undefined]]);
  });
}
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
  const s = asking({ orders: [quote({ status: 'pending', invoiceNumber: 'INV-1', paymentLog: [{ amount: 5 }, { amount: -5 }] }), quote({ id: 'Q2' })], cloud: {} }, []);
  let asked = null, words = [];
  s.w.confirmModal = async (m, o) => { asked = [m, plain(o)]; return true; };
  s.w.t = (k, v) => { words.push([k, plain(v || null)]); return k; };
  await s.w.clearAllLogs(); await tick();
  assert.equal(asked[0], 'log.clear_q\n\nlog.clear_counts\n\nlog.clear_backup_first');
  assert.equal(asked[1].focusCancel, true);
  assert.deepEqual(words.find((x) => x[0] === 'log.clear_counts')[1], { jobs: '2', invoices: '1', payments: '1', unpaid: '10 SAR (1)' });
  assert.deepEqual(s.backups, [[2, { kind: 'pre-clear', jobs: 2 }]]);
  assert.deepEqual(words.at(-1), ['log.cleared', { file: '/b/pre-wipe-1.json' }]);
  assert.equal(s.w.printLog.length, 0);
});
for (const [why, answer] of [['refused', async () => ({ ok: false, error: 'disk_low' })], ['an old copy kept', async () => ({ ok: true, kept: true, path: '/b/x' })], ['thrown', async () => { throw new Error('x'); }], ['no answer', async () => undefined]]) {
  test(`"Delete all jobs", the backup ${why}: nothing is deleted, no page comes down`, async () => {
    const s = asking({ orders: [quote()], cloud: {} }, []);
    s.w.hubAPI.writeBackup = answer;
    await s.w.clearAllLogs(); await tick();
    assert.deepEqual([s.w.printLog.length, s.asked.length, s.w.saves, s.said.at(-1)], [1, 0, 0, 'log.clear_failed']);
  });
}
test('"Delete all jobs": the owner only, and a job that changed while the backup was written stays', async () => {
  const s = asking({ orders: [quote()], cloud: {} }, [], { currentOperatorRoleKey: () => 'manager' });
  await s.w.clearAllLogs();
  assert.deepEqual([s.w.printLog.length, s.backups.length, s.said.at(-1)], [1, 0, 'log.clear_owner_only']);
  const c = asking({ orders: [quote(), quote({ id: 'Q2' })], cloud: {} }, []);
  c.w.hubAPI.writeBackup = async () => { c.w.printLog[1].notes = 'edited'; return '/b/1.json'; };
  await c.w.clearAllLogs();
  assert.deepEqual(c.w.printLog.map((o) => o.id), ['Q2']);
  assert.equal(c.said.at(-1), 'log.cleared_some', 'never "all jobs deleted" when one stayed');
});
test('"Delete all jobs" in a shop linked to Khayt Cloud, signed in or out: refused before anything is asked, and the button is grey', async () => {
  for (const cloud of [{ enabled: true, url: 'https://c', shopId: 's1' }, { enabled: false, url: 'https://c', shopId: 's1' }]) {
    const s = asking({ orders: [quote()], cloud }, []);
    const b = { disabled: false }, why = { hidden: true };
    let asked = 0;
    Object.assign(s.w, { $: (q) => (q === '#btnClearLogs' ? b : why), confirmModal: async () => { asked += 1; return true; } });
    await s.w.clearAllLogs(); await tick();
    assert.deepEqual([s.w.printLog.length, asked, s.backups.length, s.counters.length, s.w.saves, s.said.at(-1), b.disabled, why.hidden], [1, 0, 0, 0, 0, 'log.clear_linked', true, false]);
    s.w.settings.cloud = {};
    s.w.drawClearAll();
    assert.deepEqual([b.disabled, why.hidden], [false, true]);
  }
});
test('"Delete all jobs": linked to the cloud while the backup was written: nothing goes', async () => {
  const s = asking({ orders: [quote()], cloud: {} }, []);
  s.w.hubAPI.writeBackup = async () => { s.w.settings.cloud = { enabled: true, shopId: 's1' }; return '/b/1.json'; };
  await s.w.clearAllLogs();
  assert.deepEqual([s.w.printLog.length, s.w.saves, s.said.at(-1)], [1, 0, 'log.clear_linked']);
});
test('"Delete all jobs" on a trial copy, or in a backup from before the link, then signing in: the shop keeps its 40 jobs', async () => {
  const S = require('../lib/sync.js');
  require('../lib/cloud-inbox.js');
  const at = '2026-12-01T10:00:00.000Z', jobs = () => Array.from({ length: 40 }, (_, i) => ({ id: 'J' + i, status: 'completed', price: 5, rev: 3, updatedAt: at }));
  for (const how of ['trial copy', 'restored backup']) {
    const s = asking({ orders: jobs(), cloud: {} }, [], { KhaytSync: S });
    const w = s.w, book = () => ({ printLog: w.printLog, clients: w.clients, tombstones: w.tombstones });
    w.clients = [{ id: 'C1', name: 'Noor', rev: 1, updatedAt: at }];
    w.saveAll = () => S.stampChanges(book());
    S.setScope(null); S.seedIndex(book(), undefined, { fresh: how !== 'trial copy' });
    w.clients = []; w.saveAll();
    assert.equal(w.tombstones.length, 1, 'an ordinary delete is still written down');
    w.clients = [{ id: 'C2', name: 'Sami' }];   // typed, and not saved yet
    await w.clearAllLogs();
    assert.deepEqual([w.printLog.length, w.tombstones.map((x) => x.id), w.clients[0].rev], [0, ['C1'], 1], how + ': and the unsaved customer is still seen as new');
    // Signed in to the shop: its own list of what is known, the cloud's book first, then the send.
    if (!S.setScope('shop-' + how).seeded) S.seedIndex(book());
    const local = book();
    globalThis.KhaytCloudInbox.merge(local, { printLog: jobs(), clients: [], tombstones: [] }, {});
    S.stampChanges(local);
    assert.equal(local.printLog.length, 40, how);
    assert.deepEqual(local.tombstones.filter((x) => x.collection === 'printLog'), [], how + ': nothing goes out as deleted');
  }
  S.setScope(null);
});
test('"Delete all jobs": the counters go past the book first; if that fails nothing is deleted', async () => {
  const s = asking({ orders: [quote(), quote({ id: 'Q2' })], cloud: {} }, []);
  await s.w.clearAllLogs();
  assert.deepEqual([s.counters, s.w.printLog.length], [[['pastBook', 2]], 0]);
  const f = asking({ orders: [quote()], cloud: {} }, []);
  f.w.console = { warn() {} };
  f.w.numbersFromMain = async () => { throw new Error('x'); };
  await f.w.clearAllLogs();
  assert.deepEqual([f.w.printLog.length, f.backups.length, f.w.saves, f.said.at(-1)], [1, 0, 0, 'log.clear_numbers_failed']);
});
test('the backup before it is read back and never rotated away, and the button is in Settings\' Data card', () => {
  const main = read('main.js'), page = read('renderer/index.html');
  assert.match(main, /kind === 'pre-clear' \? \{ filename: upgradeBackup\.preWipeBackupName\(/);
  assert.match(main, /if \(kind === 'pre-clear' && !\(Number\.isInteger\(opts\.jobs\) && backupJobCount\(fullPath\) === opts\.jobs\)\) return \{ ok: false/);
  assert.equal(page.split('id="btnClearLogs"').length, 2);
  assert.ok(page.indexOf('id="btnClearLogs"') > page.indexOf('data-i18n="set.data_section"') && page.indexOf('id="btnClearLogs"') < page.indexOf('id="btnReset"'));
});
test('the cloud answering without its list is a failed look, not "no pages"', async () => {
  const CC = require('../lib/cloud-client.js');
  for (const [body, want] of [['{}', null], ['{"items":null}', null], ['{"items":[]}', []]]) {
    const srv = require('node:http').createServer((_q, a) => { a.setHeader('content-type', 'application/json'); a.end(body); });
    await new Promise((up) => srv.listen(0, '127.0.0.1', up));
    try {
      const look = CC.listPublished(`http://127.0.0.1:${srv.address().port}`, 'S1', 't');
      if (want) assert.deepEqual(await look, want); else await assert.rejects(look, /without the list/, body);
    } finally { srv.close(); }
  }
});

/* ---- what the cloud tells as the page goes (`held`), once ---- */
const held = (over) => ({ kind: 'quote', action: null, payment: null, ...over });
/** The window with the texts readable, the activity log a list, and the cloud answering `h` to the delete. */
function going(o, h, over = {}) {
  const log = [];
  const s = asking({ ...o, answer: o.answer || (async () => ({ ok: true, held: h })) }, [], {
    t: (k, v) => (v ? `${k}|${v.name}` : k), clients: [{ id: 'C1' }], logActivity: (a, d, ref) => log.push([a, d, ref]), ...over });
  return Object.assign(s, { log });
}
const NAMED = { project: 'Vase', clientId: 'C1' };
test('deleted, and the customer had paid or approved: said once, with its name, and in the activity log', async () => {
  for (const [what, h, key] of [['paid', held({ payment: PAID }), 'oe.deleted_was_paid'], ['approved', held({ action: APPROVED }), 'oe.deleted_was_approved'],
    ['both: the money first', held({ payment: PAID, action: APPROVED }), 'oe.deleted_was_paid']]) {
    const s = going({ orders: [quote(NAMED)] }, h);
    await s.w.deleteLog('Q1'); await tick(); await tick();
    const line = `${key}|\u2068Vase\u2069`;
    assert.deepEqual(s.said.filter((x) => String(x).startsWith('oe.deleted_was')), [line], what);
    assert.deepEqual(s.log.filter((x) => x[0] === 'portal'), [['portal', line, 'Q1']], what);
    assert.deepEqual(entries(s), [], what);
    assert.deepEqual(s.applied, [], what);
  }
});
test('deleted: what is no news is not said', async () => {
  const key = PO.paymentKey('tokQ1', PAID);
  for (const [what, order, h] of [
    ['nothing held', {}, undefined], ['a payment the job already had', { portalPayments: [{ key }] }, held({ payment: PAID })],
    ['a payment under way', {}, held({ payment: { ...PAID, status: 'pending' } })], ['a decline', {}, held({ action: { type: 'reject' } })],
    ['an approval of an earlier price', {}, held({ lapsedAction: APPROVED, actionStale: true })], ['not a quote', { status: 'pending' }, held({ action: APPROVED })],
  ]) {
    const s = going({ orders: [quote({ ...NAMED, ...order })] }, h);
    await s.w.deleteLog('Q1'); await tick(); await tick();
    assert.equal(s.w.printLog.length, 0, what);
    assert.deepEqual(s.log, [], what);
  }
});
test('the cloud answers after a restart: the entry still names the job, or its number once the customer is erased', async () => {
  for (const [what, clients, name] of [['still there', [{ id: 'C1' }], 'Vase'], ['gone from the book', [], 'Q1']]) {
    const s = going({ orders: [quote(NAMED)], answer: async () => ({ ok: false }) });
    await s.w.deleteLog('Q1'); await tick();
    assert.deepEqual(entries(s), [{ token: 'tokQ1', id: 'Q1', name: 'Vase', quote: true, clientId: 'C1', seen: [] }]);
    const later = going({ orders: [], disk: s.disk }, held({ payment: PAID }), { clients });
    await later.w.runPortalTakedowns();
    assert.deepEqual(later.log, [['portal', `oe.deleted_was_paid|\u2068${name}\u2069`, 'Q1']], what);
  }
});
test('a full erase takes the name off the entries on disk, and only that customer\'s', async () => {
  const s = going({ orders: [quote(NAMED), quote({ id: 'Q2', trackingToken: 'tokQ2', project: 'Lamp', clientId: 'C2' })], answer: async () => ({ ok: false }) });
  s.w.takeDownDeletedPages(s.w.printLog.splice(0)); await tick();
  s.w.forgetNameOnTakedowns('C1');
  assert.deepEqual(entries(s).map((e) => [e.token, e.name]), [['tokQ1', ''], ['tokQ2', 'Lamp']]);
  assert.match(cutFn(clientsJs, 'deleteClient'), /if \(fullErase\) forgetNameOnTakedowns\(clientId\);/);
});
test('a job still in the book takes the answer in: undone, unpublished by hand; an erased customer\'s the payment alone', async () => {
  const h = held({ payment: PAID, action: { ...APPROVED, note: 'call me' } });
  for (const [what, order, item, mayMove] of [['undone meanwhile', {}, { ...h, token: 'tokQ1' }, true],
    ['erased', { clientErasedAt: '2026-12-24' }, { token: 'tokQ1', payment: PAID }, false]]) {
    const got = [];
    const s = going({ orders: [quote({ cloudPublished: false, portalTakedownPending: true, ...order })] }, h,
      { applyPortalResponse: (o, list, token, opts) => got.push([o.id, plain(list), token, plain(opts)]) });
    await s.w.runPortalTakedowns();
    assert.deepEqual(got, [['Q1', [item], 'tokQ1', { quiet: true, mayMove }]], what);
    assert.equal('portalTakedownPending' in s.w.printLog[0], false, what);
    assert.deepEqual(s.log, [], what);
  }
  assert.match(intJs, /order\.cloudPublished = false; saveAll\(\); heldAsItWentDown\(pubToken, u\.held\);/);
});
test('the client hands `held` on, and only an object', async () => {
  const http = require('node:http');
  const C = require('../lib/cloud-client.js');
  for (const [body, want] of [[{ ok: true, held: held({ payment: PAID }) }, { ok: true, held: held({ payment: PAID }) }], [{ ok: true }, { ok: true }], [{ ok: true, held: 'x' }, { ok: true }], [{ ok: true, held: [1] }, { ok: true }],
    [{ ok: true, removed: true }, { ok: true, removed: true }], [{ ok: true, removed: false }, { ok: true, removed: false }], [{ ok: true, removed: false, reason: 'other-shop' }, { ok: true, removed: false, reason: 'other-shop' }], [{ ok: true, removed: 'no', reason: 1 }, { ok: true }]]) {
    const server = http.createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(body)); });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    try { assert.deepEqual(await C.unpublishPortal(`http://127.0.0.1:${server.address().port}`, 's1', 'tk', 'tok'), want); } finally { server.close(); }
  }
});

test('sync brings a delete: this computer takes down the page it sent last itself, and no other', async () => {
  const P = require('../lib/portal-refresh.js');
  const by = (id) => ({ portalPageBy: { id, at: '2026-12-25T08:00:00.000Z' } });
  assert.equal(P.pageBy(by('pc-A')).id, 'pc-A', 'the mark as the rule reads it');
  const job = (id, over) => quote({ id, trackingToken: 'tok' + id, ...by('pc-A'), ...over });
  const before = [job('mine'), job('theirs', by('pc-B')), job('nobody', { portalPageBy: undefined }), job('down', { cloudPublished: false }), job('stays'), job('vanished'), job('undone')];
  const run = (self, dead = ['mine', 'theirs', 'nobody', 'down', 'undone']) => {
    const s = shop({ orders: [before[4], quote({ id: 'undone-2', trackingToken: 'tokundone', cloudPublished: false })] });
    Object.assign(s.w, { KhaytPortalRefresh: P, knownComputer: () => self, tombstones: dead.map((id) => ({ collection: 'printLog', id })).concat({ collection: 'clients', id: 'vanished' }) });
    return { s, n: s.w.takeDownSyncedDeletes(before) };
  };
  const a = run('pc-A'); await tick();
  assert.equal(a.n, 1);
  assert.deepEqual(a.s.asked.map((x) => x.pubToken), ['tokmine'], 'not a job that is only missing, nor one that is back under a new id');
  for (const self of [undefined, 'pc-C']) { const x = run(self); await tick(); assert.equal(x.s.asked.length, 0); }
  // Where a pull is applied: the jobs as they were before it, in this order.
  assert.match(read('renderer/settings.js'), /const before = printLog;\s*applyStoreFromSnapshot\(snap\);\s*if \(typeof takeDownSyncedDeletes === 'function'\) takeDownSyncedDeletes\(before\);/);
});

test('left from an earlier start: only after the first pull, so a page published again elsewhere stays up', async () => {
  const s = shop({ orders: [quote()], pulled: false, answer: async () => ({ ok: false }) });
  await s.w.deleteLog('Q1'); await tick();
  assert.equal(s.asked.length, 1, 'deleted in this session: at once, pulled or not');
  const start = shop({ orders: [], disk: s.disk, pulled: false });
  await start.w.runPortalTakedowns();
  assert.deepEqual([start.asked.length, left(start)], [0, ['tokQ1']]);
  const back = shop({ orders: [quote({ id: 'Q9' })], disk: s.disk });   // the pull brought it back, with its page
  await back.w.runPortalTakedowns();
  assert.deepEqual([back.asked.length, left(back)], [0, []]);
  // The real sync says so only after a merge, and forgets it when sync stops or starts anew.
  assert.match(read('renderer/settings.js'), /await KhaytCloudSync\.pullMerge\(\);\s*KhaytCloudSync\.syncNow\(\);\s*if \(typeof runPortalTakedowns === 'function'\) runPortalTakedowns\(\);/);
});
test('two branches, each its own cloud shop and book: a delete at one never takes a page of the other down', async () => {
  const P = require('../lib/portal-refresh.js');
  // Branch B's book began as a copy of A's, so both hold job X with the same page, sent from this computer.
  const X = quote({ id: 'X', trackingToken: 'tokX', portalPageBy: { id: 'pc-1', at: '2026-12-25T08:00:00.000Z' } });
  const cloud = (shopId) => ({ enabled: true, url: 'https://c', shopId, token: 't-' + shopId });
  const at = (shopId, book, dead, disk) => {
    const s = shop({ orders: book, cloud: cloud(shopId), disk, answer: async (o) => (o.shopId === 'A' ? { ok: true, removed: true } : { ok: true, removed: false, reason: 'other-shop' }) });   // the page is A's
    Object.assign(s.w, { KhaytPortalRefresh: P, knownComputer: () => 'pc-1', tombstones: dead.map((id) => ({ collection: 'printLog', id })) });
    return s;
  };
  // B deletes X, and this computer, signed in to B, hears of it: it asks as B, which doesn't own the page.
  const b = at('B', [], ['X']);
  assert.equal(b.w.takeDownSyncedDeletes([X]), 1); await tick();
  assert.deepEqual(b.asked.map((a) => [a.shopId, a.token]), [['B', 't-B']]);
  assert.ok(b.said.includes('cloud.portal_other_shop'), 'and the owner hears that it is still online');
  // Signed in to A: B's list is not A's. A's own pull brings A's deletions only, and X is in A's book.
  const a = at('A', [X], [], b.disk);
  assert.equal(a.w.takeDownSyncedDeletes([X]), 0);
  await a.w.runPortalTakedowns();
  assert.deepEqual(a.asked, []);
  // Changed over from A to B in one window: a job B doesn't have, and whose deletion B doesn't name, stays up.
  const over = at('B', [], ['other']);
  assert.equal(over.w.takeDownSyncedDeletes([X]), 0);
});

const ELSEWHERE = { ok: true, removed: false, reason: 'other-shop' };
test('a page of another account: said once with its address, the mark stays, and it is not asked for again', async () => {
  const jobs = () => [quote({ cloudPublished: false, portalTakedownPending: true, clientErasedAt: '2026-12-25' })];
  const s = shop({ orders: jobs(), answer: async () => ELSEWHERE });
  const log = [], says = [];
  s.w.logActivity = (kind, text, id) => log.push([kind, id]); s.w.t = (k, v) => { if (k === 'cloud.portal_other_shop') says.push(v.page.replace(/[\u2068\u2069]/g, '')); return k; };
  await s.w.runPortalTakedowns(); await s.w.runPortalTakedowns();
  assert.equal(s.asked.length, 1);
  assert.deepEqual(says, ['https://c/p/tokQ1'], 'an erased customer: the page is named by its address');
  assert.deepEqual(log, [['portal', 'Q1']]);
  assert.equal(s.w.printLog[0].portalTakedownPending, true);
  assert.equal(s.w.saves, 1);
  // Signed in to the account it belongs to: asked again, and taken down there.
  s.w.settings.cloud = { ...s.w.settings.cloud, shopId: 's2' };
  s.w.hubAPI.cloudUnpublish = async (o) => { s.asked.push(plain(o)); return { ok: true, removed: true }; };
  await s.w.runPortalTakedowns();
  assert.equal(s.asked[1].shopId, 's2');
  assert.deepEqual(['portalTakedownPending' in s.w.printLog[0], 'portalTakedownElsewhere' in s.w.printLog[0]], [false, false]);
});

test('the same for a job that was deleted, and for its undo', async () => {
  const s = shop({ orders: [quote()], answer: async () => ELSEWHERE });
  await s.w.deleteLog('Q1'); await tick();
  await s.w.runPortalTakedowns();
  assert.equal(s.asked.length, 1);
  assert.deepEqual(entries(s).map((e) => e.elsewhere), [true]);
  assert.ok(s.said.includes('cloud.portal_other_shop'));
  const back = { order: quote() };
  s.w.unpublishRestored([back]);
  assert.deepEqual([back.order.portalTakedownPending, back.order.portalTakedownElsewhere], [true, 'https://c|s1']);
});

test('a page of another account, its job deleted or its customer erased: asked for once under the other sign-in', async () => {
  const erased = quote({ id: 'E', trackingToken: 'tokE', cloudPublished: false, portalTakedownPending: true, clientErasedAt: '2026-12-25' });
  const s = shop({ orders: [quote(), erased], answer: async () => ELSEWHERE });
  await s.w.deleteLog('Q1'); await tick(); await tick();
  assert.deepEqual(entries(s).map((e) => [e.token, e.elsewhere]).sort(), [['tokE', true], ['tokQ1', true]]);
  assert.ok(!JSON.stringify(entries(s).find((e) => e.token === 'tokE')).includes('"id"'), 'an erased customer: the page alone');
  const as = (shopId, o) => shop({ orders: [], disk: s.disk, cloud: { enabled: true, url: 'https://c', shopId, token: 't' }, ...o });
  // Not before that shop's book was seen; not at another server; not a page a job there shows its customer.
  const early = as('s2', { pulled: false }); await early.w.runPortalTakedowns(); assert.equal(early.asked.length, 0);
  const far = shop({ orders: [], disk: s.disk, cloud: { enabled: true, url: 'https://c2', shopId: 's2', token: 't' } }); await far.w.runPortalTakedowns(); assert.equal(far.asked.length, 0);
  const shown = as('s2', { orders: [quote({ id: 'theirs' })], answer: async () => ELSEWHERE }); await shown.w.runPortalTakedowns();
  assert.deepEqual(shown.asked.map((x) => x.pubToken), ['tokE']);
  // tokE isn't s2's: nothing changes, nothing is said, and it isn't asked for as s2 again.
  assert.deepEqual([shown.said, left(shown).sort()], [[], ['tokE', 'tokQ1']]);
  await shown.w.runPortalTakedowns(); assert.equal(shown.asked.length, 1);
  // s3 owns both.
  const own = as('s3', { answer: async () => ({ ok: true, removed: true }) }); await own.w.runPortalTakedowns(); await own.w.runPortalTakedowns();
  assert.deepEqual(own.asked.map((x) => [x.shopId, x.pubToken]).sort(), [['s3', 'tokE'], ['s3', 'tokQ1']]);
  assert.deepEqual(entries(own).sort((a, b) => (a.token < b.token ? -1 : 1)), [{ token: 'tokE' }, { token: 'tokQ1' }]);
  // Back at the first shop: the cloud has no such page any more, so the erased job is done and the list is empty.
  const home = shop({ orders: [{ ...erased, portalTakedownElsewhere: 'https://c|s1' }], disk: s.disk, answer: async () => ({ ok: true, removed: false }) });
  await home.w.runPortalTakedowns();
  assert.deepEqual(home.asked.map((x) => x.pubToken).sort(), ['tokE', 'tokQ1']);
  assert.deepEqual([entries(home), 'portalTakedownPending' in home.w.printLog[0], 'portalTakedownElsewhere' in home.w.printLog[0]], [[], false, false]);
});

test('a server that doesn\'t say whose page it was: the other list stays as it is', async () => {
  const s = shop({ orders: [quote()], answer: async () => ELSEWHERE });
  await s.w.deleteLog('Q1'); await tick();
  const b = shop({ orders: [], disk: s.disk, cloud: { enabled: true, url: 'https://c', shopId: 's2', token: 't' }, answer: async () => ({ ok: true }) });
  await b.w.runPortalTakedowns();
  assert.deepEqual(entries(b).map((e) => [e.token, e.elsewhere]), [['tokQ1', true]]);
});

test('a reset takes a delete with it that never left this computer: the page waits for the shop\'s book', async () => {
  const s = shop({ orders: [quote()], pulled: false, answer: async () => ({ ok: false, error: 'offline' }) });
  await s.w.deleteLog('Q1'); await tick();
  assert.equal(s.asked.length, 1);
  s.w.forgetNamesOnTakedowns();
  assert.deepEqual(entries(s), [{ token: 'tokQ1' }]);
  // Signed in again in the same window, before the first pull: not asked for.
  await s.w.runPortalTakedowns();
  assert.equal(s.asked.length, 1);
  // The book comes with the job and its page: both stay.
  s.w.printLog = [quote()]; s.w.KhaytCloudSync.hasPulled = () => true;
  await s.w.runPortalTakedowns();
  assert.deepEqual([s.asked.length, entries(s)], [1, []]);
  // Deleted on the other computers too, the page comes down.
  const t2 = shop({ orders: [quote()], answer: async () => ({ ok: false }) });
  await t2.w.deleteLog('Q1'); await tick(); t2.w.forgetNamesOnTakedowns();
  t2.w.hubAPI.cloudUnpublish = async (o) => { t2.asked.push(plain(o)); return { ok: true, removed: true }; };
  await t2.w.runPortalTakedowns();
  assert.deepEqual([t2.asked.length, entries(t2)], [2, []]);
});

test('an answer that says no more than before means what it did; no such page is finished too', async () => {
  for (const answer of [{ ok: true }, { ok: true, removed: true }, { ok: true, removed: false }]) {
    const s = shop({ orders: [quote({ cloudPublished: false, portalTakedownPending: true })], answer: async () => answer });
    await s.w.runPortalTakedowns();
    assert.equal('portalTakedownPending' in s.w.printLog[0], false, JSON.stringify(answer));
    assert.deepEqual(s.said, []);
  }
});

test('"Unpublish" on such a page: the job stays published, and says why', () => {
  assert.match(read('renderer/integrations.js'), /if \(pageOfAnotherShop\(u\)\) sayPageElsewhere\(pubToken, order\.id\);[^\n]*\n\s*else if \(u\.ok\) \{ order\.cloudPublished = false;/);
});
