'use strict';
/**
 * Board speed for big books (Dec 3 review): the work each screen did once per row is done once per
 * render, and the book's load reads the file once. Every change here is a speed-up that must give
 * the SAME answer as the code it replaced, so each test checks the new path against the old one.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const pick = (r, a) => a[Math.floor(r() * a.length)];

test('Pending: pendingHoursBefore gives every card the hours the old per-card sum gave', () => {
  require('../renderer/app-helpers.js');
  const K = require('../renderer/kanban.js');
  // The rule the card drew, as it was (renderer/kanban.js before this change), per card.
  const old = (sorted, qIdx) => {
    const log = sorted[qIdx];
    const mids = [...new Set((log.parts || []).map((p) => p.machineId).filter(Boolean))];
    const sum = (f) => sorted.slice(0, qIdx).filter(f).reduce((s, o) => s + (+o.printTime || 0), 0);
    if (mids.length > 1) return Math.max(...mids.map((mid) => sum((o) => o.machineId === mid || (o.parts || []).some((p) => p.machineId === mid))));
    if (log.machineId) return sum((o) => o.machineId === log.machineId);
    return sum((o) => !o.machineId);
  };
  const r = rng(7);
  for (let round = 0; round < 60; round++) {
    const n = 1 + Math.floor(r() * 40);
    const sorted = Array.from({ length: n }, (_, i) => ({
      id: 'J' + i,
      printTime: pick(r, [0, 1.5, 2, '3', undefined, 7.25]),
      machineId: pick(r, [undefined, undefined, 'M1', 'M2', 'M3']),
      parts: Array.from({ length: Math.floor(r() * 3) }, () => ({ machineId: pick(r, [undefined, 'M1', 'M2', 'M3']) })),
    }));
    const fast = K.pendingHoursBefore(sorted);
    sorted.forEach((o, i) => assert.equal(fast.get(o), old(sorted, i), `round ${round}, card ${i}`));
  }
});

test('Pending: the card loop reads its position and hours from the column\'s maps, not indexOf and a re-sum', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/kanban.js'), 'utf8');
  assert.doesNotMatch(src, /shown\.indexOf\(log\)/);
  assert.doesNotMatch(src, /sorted\.slice\(0, qIdx\)/);
  assert.match(src, /const etaBefore = status === 'pending' \? pendingHoursBefore\(sorted\) : null;/);
});

test('Inventory: the reserved index agrees with getSpoolReservedGrams for every spool', () => {
  require('../lib/reorder.js');
  require('../renderer/util.js');
  require('../renderer/format.js');
  require('../lib/order-status.js');
  const api = require('../renderer/inventory.js');
  const r = rng(11);
  const spools = ['S1', 'S2', 'S3', 'S4'];
  global.printLog = Array.from({ length: 80 }, (_, i) => ({
    id: 'O' + i,
    status: pick(r, ['pending', 'printing', 'completed', 'cancelled', 'quote', 'on_hold']),
    archived: r() < 0.1,
    parts: Array.from({ length: 1 + Math.floor(r() * 3) }, () => (r() < 0.3
      ? { qty: pick(r, [1, 2, '3', undefined]), colours: [{ filamentId: pick(r, spools), grams: pick(r, [4, 12.5, '9']) }, { filamentId: pick(r, spools), grams: 3 }] }
      : { qty: pick(r, [1, 2]), printWeight: pick(r, [0, 20, 55.5]), filamentId: pick(r, spools), spoolId: pick(r, [undefined, undefined, ...spools]) })),
  }));
  const idx = api.spoolReservedIndex();
  assert.ok(spools.filter((x) => idx.get(x) > 0).length >= 2, 'the fixture reserves real grams');
  for (const s of [...spools, 'NONE']) {
    assert.ok(Math.abs(api.getSpoolReservedGrams(s, idx) - api.getSpoolReservedGrams(s)) < 1e-9, s);
  }
  const src = fs.readFileSync(path.join(ROOT, 'renderer/inventory.js'), 'utf8');
  assert.match(src, /getSpoolReservedGrams\(item\.id, reservedIndex\)/);
  assert.match(src, /const spoolTestCount = testCountOf\.get\(item\.id\) \|\| 0;/);
});

test('Customers: loyalty and tier read from the per-customer index give what the whole book gave', () => {
  const { setupDom } = require('./helpers/dom.js');
  const dom = setupDom();
  try {
    dom.loadI18n();
    require('../lib/loyalty.js');
    require('../renderer/format.js');
    require('../renderer/currency.js');
    require('../lib/tax.js');
    require('../lib/order-status.js');
    require('../lib/client-sources.js');
    require('../renderer/app-helpers.js');
    const C = require('../renderer/clients.js');
    const r = rng(3);
    const ids = ['c1', 'c2', 'c3', 'c4'];
    dom.seedState({
      settings: { loyaltyEnabled: true, enableVat: false, loyaltyPointsPerUnit: 1, loyaltyRedeemRate: 0.01,
        loyaltyTiers: [{ name: 'Gold', minSpend: 500, pointsMultiplier: 2 }, { name: 'Silver', minSpend: 100, pointsMultiplier: 1.5 }] },
      clients: ids.map((id) => ({ id, nameEn: id })),
      printLog: Array.from({ length: 60 }, (_, i) => ({ id: 'o' + i, clientId: pick(r, [...ids, undefined]),
        status: pick(r, ['completed', 'pending', 'delivered', 'cancelled']), price: pick(r, [50, 120, 400, 900]), project: 'x', date: '2026-01-01' })),
      giftCards: [],
      loyaltyLedger: [{ clientId: 'c2', type: 'redeem', points: 30 }],
    });
    const idx = C.clientOrdersIndex();
    assert.ok(ids.some((id) => C.getClientTier(id, idx)), 'some customer has a tier');
    assert.ok(ids.some((id) => C.clientLoyaltyAvailable(id, idx) > 0), 'some customer has points');
    for (const id of [...ids, 'nobody']) {
      assert.equal(C.clientLoyaltyAvailable(id, idx), C.clientLoyaltyAvailable(id), id);
      assert.deepEqual(C.getClientTier(id, idx), C.getClientTier(id), id);
    }
  } finally { dom.teardown(); }
});

test('Startup: the book\'s load hands main the bytes it read (decrypted in a copy) instead of reading the file again', () => {
  const { createStoreIo } = require('../lib/store-io');
  const { safeJsonParse } = require('../lib/safe-json');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-board-speed-'));
  try {
    let held = null;
    const enc = '__enc__' + Buffer.from('s3cret').toString('base64');
    const io = createStoreIo({ app: { getPath: () => dir }, fs, crypto, safeJsonParse,
      safeStorage: { isEncryptionAvailable: () => true, decryptString: (b) => b.toString(), encryptString: (s) => Buffer.from(s) },
      getStore: () => held, onStoreUpdated: (s) => { held = s; } });
    const raw = { settings: { emailConfig: { smtpPassword: enc } }, printLog: [{ id: 'X' }] };
    // No file on disk at all: the old path (a second read) would have handed main nothing.
    io.syncLanServerStoreFromDisk(raw);
    assert.equal(held.settings.emailConfig.smtpPassword, 's3cret', 'main holds the book decrypted');
    assert.equal(raw.settings.emailConfig.smtpPassword, enc, 'the bytes the caller backs up and masks are untouched');
    assert.notEqual(held, raw);
    // Without an argument it still reads the disk, as every other caller expects.
    held = null;
    fs.writeFileSync(io.dataFilePath(), JSON.stringify({ settings: { theme: 'dark' } }));
    io.syncLanServerStoreFromDisk();
    assert.equal(held.settings.theme, 'dark');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /syncLanServerStoreFromDisk\(rec\.data\);/);
});
