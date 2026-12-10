'use strict';
// The hosts give the gift-card money back for a job voided or credited in full elsewhere (#3211, #3214's
// interim): the desktop's LAN write wrapper (lib/lan-server.js) and its cloud merge (renderer/settings.js
// afterMerge), both through lib/gift-card.js restoreChangedJobs, and a card that had expired is reopened
// (reopenOnRestore, item 96 (a)). The rule itself is held by the shared vectors (gift-card-host-restore).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const G = require('../lib/gift-card.js');
const L = require('../lib/lan-server.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const card = (expiresAt) => ({ id: 'gc-G1', code: 'G1', balance: 40, initialBalance: 100, expiresAt, redeemedOrders: [{ orderId: 'J1', amount: 60, at: '2026-11-01' }] });
const job = (over) => Object.assign({ id: 'J1', status: 'completed', price: 100, paidAmount: 40, giftCardDiscount: 60, giftCardCode: 'G1' }, over || {});

test('LAN: a phone write that voids a gift-card job gives the card its money back, reopened when expired', () => {
  const cur = { printLog: [job(), job({ id: 'J2', giftCardDiscount: 0 })], giftCards: [card('2026-11-30')] };
  const next = { ...cur, printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' }), cur.printLog[1]] };
  const said = L.restoreGiftCardsOnWrite(cur, next, new Date(2026, 11, 10, 12, 0, 0));
  assert.equal(said.length, 1);
  assert.equal(next.giftCards[0].balance, 100);
  assert.equal(next.giftCards[0].expiresAt, '2027-03-10');
  assert.equal(next.printLog[0].giftCardRestored, 60);
  assert.equal(cur.giftCards[0].balance, 40, 'the book before the write is not changed');
  // What the window is told: the job's restore fields, nothing unreturned.
  const lines = L.giftLinesFor(next, said);
  assert.deepEqual(lines, [{ id: 'J1', fields: { giftCardRestored: 60, giftCardRestoredAt: next.printLog[0].giftCardRestoredAt, giftCardRestores: next.printLog[0].giftCardRestores }, unreturned: 0 }]);
  // A retried write gives nothing more: a job that has had it all back is not looked at again.
  assert.deepEqual(L.restoreGiftCardsOnWrite(cur, next, new Date(2026, 11, 10, 12, 5)), []);
  assert.equal(next.giftCards[0].balance, 100);
  // A write that changed nothing, or none at all, does nothing.
  assert.deepEqual(L.restoreGiftCardsOnWrite(cur, cur), []);
  assert.deepEqual(L.restoreGiftCardsOnWrite(cur, null), []);
});

test('LAN: a card deleted since is said (unreturned), with no fields to take', () => {
  const cur = { printLog: [job()], giftCards: [] };
  const next = { ...cur, printLog: [job({ creditedAt: '2026-12-10T08:59:00.000Z' })] };
  const said = L.restoreGiftCardsOnWrite(cur, next, new Date(2026, 11, 10, 12));
  assert.deepEqual(L.giftLinesFor(next, said), [{ id: 'J1', fields: null, unreturned: 60 }]);
});

test('LAN: the restore day is this computer\'s own calendar day', () => {
  assert.equal(L.localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.equal(L.localDay(new Date(2026, 11, 31, 0, 0)), '2026-12-31');
});

test('LAN: every phone write goes through the restore, and the window is told once it lands', () => {
  const src = read('lib/lan-server.js');
  const wrap = src.slice(src.indexOf('const updateStoreOnDisk = (fn) =>'), src.indexOf('// The PIN the running server was started with'));
  assert.match(wrap, /settleChangedJobs\(cur, out\)/);
  assert.match(wrap, /restoreGiftCardsOnWrite\(cur, out\)/);
  assert.match(wrap, /webContents\.send\('lan-gift-cards-restored'/);
  assert.ok(wrap.indexOf("send('lan-gift-cards-restored'") > wrap.indexOf('const tell'), 'told after the write, not inside it');
  assert.match(read('preload.js'), /onLanGiftCardsRestored: 'lan-gift-cards-restored'/);
  const boot = read('renderer/app-boot.js');
  assert.match(boot, /onLanGiftCardsRestored\?\.\(/);
  assert.match(boot, /applyStoreFromSnapshot\(\{ giftCards: fresh\.giftCards \}\)/);
});

/** renderer/settings.js restoreGiftCardsAfterMerge, run on its own over a small book. */
function mergeHook(book) {
  const src = read('renderer/settings.js');
  const start = src.indexOf('function restoreGiftCardsAfterMerge(ids)');
  assert.ok(start > 0);
  const end = src.indexOf('\n}\n', start) + 3;
  const toasts = [];
  const ctx = vm.createContext({ window: { KhaytGiftCard: G }, printLog: book.printLog, giftCards: book.giftCards,
    localDateStr: () => '2026-12-10', t: (k, v) => k + ':' + JSON.stringify(v), toast: (m) => toasts.push(m), Date, Array, String, Set, JSON, Object });
  vm.runInContext(src.slice(start, end) + '\nthis.hook = restoreGiftCardsAfterMerge;', ctx);
  return { run: (ids) => ctx.hook(new Set(ids)), toasts };
}

test('cloud merge: a job the merge applied gives the card back, the card object kept, an expired card reopened', () => {
  const book = { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [card('2026-12-01')] };
  const cardObj = book.giftCards[0];
  const h = mergeHook(book);
  h.run(['J1']);
  assert.equal(book.giftCards[0], cardObj, 'the same card object, so an open screen keeps it');
  assert.equal(cardObj.balance, 100);
  assert.equal(cardObj.expiresAt, '2027-03-10');
  assert.equal(book.printLog[0].giftCardRestored, 60);
  h.run(['J1']);
  assert.equal(cardObj.balance, 100, 'the next pull gives nothing more');
  assert.deepEqual(h.toasts, []);
});

test('cloud merge: a reversed job the merge did NOT apply is left alone; a deleted card is said', () => {
  const book = { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [card(null)] };
  mergeHook(book).run(['OTHER']);
  assert.equal(book.giftCards[0].balance, 40);
  const gone = { printLog: [job({ voidedAt: '2026-12-10T08:59:00.000Z' })], giftCards: [] };
  const h = mergeHook(gone);
  h.run(['J1']);
  assert.equal(h.toasts.length, 1);
  assert.match(h.toasts[0], /^gc\.restore_unreturned:/);
});

test('cloud merge: afterMerge runs it on the jobs the merge applied; the desktop void passes the shop\'s day', () => {
  const src = read('renderer/settings.js');
  const after = src.slice(src.indexOf('afterMerge: (merged) =>'), src.indexOf('onSynced:'));
  assert.match(after, /restoreGiftCardsAfterMerge\(ids\);/);
  assert.match(read('renderer/invoicing.js'), /restoreOnReversal\(giftCards, order, \{ now: new Date\(\)\.toISOString\(\), today: localDateStr\(\) \}\)/);
});
