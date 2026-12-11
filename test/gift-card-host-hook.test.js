'use strict';
// The desktop gives the gift-card money back for a job voided or credited in full on another device
// (#3211, #3214's interim): its cloud merge (renderer/settings.js afterMerge), through lib/gift-card.js
// restoreChangedJobs, deciding from the cards' entries (#3243 review), and a card that had expired is
// reopened (reopenOnRestore, item 96 (a)). The rule itself is held by the shared vectors
// (gift-card-host-restore). The LAN path waits for a desktop phone route that reverses a job (#3243 review).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const G = require('../lib/gift-card.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const AT = '2026-12-17T08:00:00.000Z';
const card = (expiresAt, entries) => ({ id: 'gc-G1', code: 'G1', balance: 40, initialBalance: 100, expiresAt,
  redeemedOrders: entries || [{ orderId: 'J1', amount: 60, at: '2026-11-01' }] });
const job = (over) => Object.assign({ id: 'J1', status: 'completed', price: 100, paidAmount: 40, giftCardDiscount: 60, giftCardCode: 'G1' }, over || {});
const touched = (...xs) => ({ touched: xs.map(([collection, id]) => ({ collection, id })) });

/** renderer/settings.js restoreGiftCardsAfterMerge, run on its own over a small book. */
function mergeHook(book, opts) {
  const src = read('renderer/settings.js');
  const start = src.indexOf('function restoreGiftCardsAfterMerge(merged)');
  assert.ok(start > 0);
  const end = src.indexOf('\n}\n', start) + 3;
  const toasts = [];
  const store = new Map((opts && opts.swept) ? [['khayt.giftRestoreSweep.v1.|', '1']] : []);
  const ctx = vm.createContext({ window: { KhaytGiftCard: G }, printLog: book.printLog, giftCards: book.giftCards, settings: {},
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    localDateStr: () => '2026-12-17', t: (k, v) => k + ':' + JSON.stringify(v), toast: (m) => toasts.push(m), Date, Array, String, Set, JSON, Object });
  vm.runInContext(src.slice(start, end) + '\nthis.hook = restoreGiftCardsAfterMerge;', ctx);
  return { run: (merged) => ctx.hook(merged), toasts, store };
}

test('cloud merge: a job the merge applied gives the card back, the card object kept, an expired card reopened', () => {
  const book = { printLog: [job({ voidedAt: AT })], giftCards: [card('2026-12-08')] };
  const cardObj = book.giftCards[0];
  const h = mergeHook(book);
  h.run(touched(['printLog', 'J1']));
  assert.equal(book.giftCards[0], cardObj, 'the same card object, so an open screen keeps it');
  assert.equal(cardObj.balance, 100);
  assert.equal(cardObj.expiresAt, '2027-03-17');
  assert.equal(book.printLog[0].giftCardRestored, 60);
  h.run(touched(['printLog', 'J1']));
  assert.equal(cardObj.balance, 100, 'the next pull gives nothing more');
  assert.deepEqual(h.toasts, []);
});

test('cloud merge: a reversed job the merge did NOT apply is left alone (the sweep done); a deleted card is said', () => {
  const book = { printLog: [job({ voidedAt: AT })], giftCards: [card(null)] };
  mergeHook(book, { swept: true }).run(touched(['printLog', 'OTHER']));
  assert.equal(book.giftCards[0].balance, 40);
  const gone = { printLog: [job({ voidedAt: AT })], giftCards: [] };
  const h = mergeHook(gone, { swept: true });
  h.run(touched(['printLog', 'J1']));
  assert.equal(h.toasts.length, 1);
  assert.match(h.toasts[0], /^gc\.restore_unreturned:/);
});

test('MED 1: a job that came back without its restore fields is rebuilt from the card, and nothing is said', () => {
  const given = [{ orderId: 'J1', amount: 60, at: '2026-11-01' }, { orderId: 'J1', amount: -60, at: AT, restored: true }];
  const book = { printLog: [job({ voidedAt: AT, note: 'edited on the phone' })], giftCards: [Object.assign(card(null, given), { balance: 100 })] };
  const h = mergeHook(book, { swept: true });
  h.run(touched(['printLog', 'J1']));
  assert.deepEqual(h.toasts, [], 'no false "could not go back"');
  assert.equal(book.giftCards[0].balance, 100, 'nothing goes back twice');
  assert.equal(book.printLog[0].giftCardRestored, 60);
  assert.deepEqual(book.printLog[0].giftCardRestores, [{ at: AT, amount: 60 }]);
});

test('MED 1 mirror: a card that came back without its restore entry gets the money back when only the card was merged', () => {
  const counted = { giftCardRestored: 60, giftCardRestoredAt: AT, giftCardRestores: [{ at: AT, amount: 60 }] };
  const book = { printLog: [job(Object.assign({ voidedAt: AT }, counted))], giftCards: [card(null)] };
  const h = mergeHook(book, { swept: true });
  h.run(touched(['giftCards', 'gc-G1']));
  assert.equal(book.giftCards[0].balance, 100);
  assert.deepEqual(book.printLog[0].giftCardRestores, [{ at: AT, amount: 60 }], 'the job already counts it: no second row');
  assert.deepEqual(h.toasts, []);
});

test('LOW: once per device and shop, the whole book\'s disagreeing restores are set right, and old unrestored voids are not', () => {
  const counted = { giftCardRestored: 60, giftCardRestoredAt: AT, giftCardRestores: [{ at: AT, amount: 60 }] };
  const book = { printLog: [job(Object.assign({ voidedAt: AT }, counted)), job({ id: 'OLD', voidedAt: AT, giftCardDiscount: 20 })],
    giftCards: [card(null, [{ orderId: 'J1', amount: 60 }, { orderId: 'OLD', amount: 20 }])] };
  const h = mergeHook(book);
  h.run(touched());
  assert.equal(book.giftCards[0].balance, 100, 'J1\'s 60 back; the old void\'s 20 left for the shop to decide');
  assert.equal(book.printLog[1].giftCardRestored, undefined);
  assert.equal(h.store.get('khayt.giftRestoreSweep.v1.|'), '1');
  book.giftCards[0].redeemedOrders = book.giftCards[0].redeemedOrders.filter((e) => !e.restored);
  h.run(touched());
  assert.equal(book.giftCards[0].balance, 100, 'swept once: a later pull with nothing touched looks at nothing');
});

test('cloud merge: afterMerge hands it the merge; the desktop void passes the shop\'s day; no LAN path yet', () => {
  const src = read('renderer/settings.js');
  const after = src.slice(src.indexOf('afterMerge: (merged) =>'), src.indexOf('onSynced:'));
  assert.match(after, /restoreGiftCardsAfterMerge\(merged\);/);
  assert.match(read('renderer/invoicing.js'), /restoreOnReversal\(giftCards, order, \{ now: new Date\(\)\.toISOString\(\), today: localDateStr\(\) \}\)/);
  assert.doesNotMatch(read('lib/lan-server.js'), /restoreChangedJobs/);
});
