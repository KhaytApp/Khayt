'use strict';
/**
 * settings.bookId: a book's own id, the shop's identity for a computer's connector yes off Khayt
 * Cloud (connectors v1.1, #3020 re-review 2). Written ONCE by main on the first confirm and never
 * regenerated: a save from the window's stale copy must not drop it (lib/store-io.js
 * keepBookIdFromDisk). But it never carries one shop's id into ANOTHER book: an import, a restore
 * or a reset gives the new book its own (renderer giveReplacedBookAnId; restoreSnapshotToDisk).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { harness } = require('./helpers/store-io-harness.js');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test('a save from the window\'s stale copy (no id yet) keeps the id main wrote', () => {
  const io = harness();
  io.putOnDisk({ settings: { bookId: A, shopName: 'Test shop' } });
  const out = io.mergeStoreSecretsFromDisk({ settings: { shopName: 'Test shop' } });
  assert.equal(out.settings.bookId, A);
});

test('a window copy cannot replace it with something that is not an id, nor clear it', () => {
  const io = harness();
  io.putOnDisk({ settings: { bookId: A } });
  for (const bad of ['', 'not-an-id', 42, null]) {
    const out = io.mergeStoreSecretsFromDisk({ settings: { bookId: bad } });
    assert.equal(out.settings.bookId, A, JSON.stringify(bad));
  }
});

test('a window copy holding a DIFFERENT valid id cannot change the disk\'s (a stale copy, or a cloud merge applied in the window)', () => {
  const io = harness();
  io.putOnDisk({ settings: { bookId: A } });
  const out = io.mergeStoreSecretsFromDisk({ settings: { bookId: B } });
  assert.equal(out.settings.bookId, A, 'only main changes a valid id, when the book is replaced (hub:replace-book-id)');
});

test('no valid id on disk yet: a valid one from the window is kept, junk is dropped', () => {
  const io = harness();
  io.putOnDisk({ settings: {} });
  assert.equal(io.mergeStoreSecretsFromDisk({ settings: { bookId: B } }).settings.bookId, B);
  assert.equal('bookId' in io.mergeStoreSecretsFromDisk({ settings: { bookId: 'x' } }).settings, false);
});

test('neither has one: none is invented on a save (main writes it on the first confirm)', () => {
  const io = harness();
  io.putOnDisk({ settings: {} });
  const out = io.mergeStoreSecretsFromDisk({ settings: {} });
  assert.equal('bookId' in out.settings, false);
});

test('a restore takes the BACKUP\'s id; a backup from before ids gets a new one, never the replaced book\'s', async () => {
  const io = harness();
  io.putOnDisk({ settings: { bookId: A } });
  const r1 = await io.restoreSnapshotToDisk({ settings: { bookId: B } });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(io.readStoreDecryptedFromDisk().settings.bookId, B, 'the same shop\'s backup keeps its id');
  io.putOnDisk({ settings: { bookId: A } });
  await io.restoreSnapshotToDisk({ settings: {} });
  const got = io.readStoreDecryptedFromDisk().settings.bookId;
  assert.match(got, UUID);
  assert.notEqual(got, A, 'an id-less backup is a book of its own');
});

test('the window asks MAIN to write a replaced book\'s id: the file\'s own when valid, else none (main makes a fresh one)', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/app-state.js'), 'utf8');
  const fn = src.slice(src.indexOf('function giveReplacedBookAnId'), src.indexOf('function replaceStoreFromSnapshot'));
  const asked = [];
  const ctx = { crypto: globalThis.crypto, Promise, settings: { bookId: B },
    window: { hubAPI: { replaceBookId: async (c) => { asked.push(c); return { ok: true, bookId: c || '33333333-3333-4333-8333-333333333333' }; } } } };
  vm.createContext(ctx);
  vm.runInContext(fn + '; this.give = giveReplacedBookAnId;', ctx);
  await ctx.give();
  assert.equal(ctx.settings.bookId, B, 'an imported book keeps the id it came with');
  ctx.settings = {};
  await ctx.give();
  assert.deepEqual(asked, [B, null]);
  assert.equal(ctx.settings.bookId, '33333333-3333-4333-8333-333333333333', 'one without gets the fresh id main wrote');
  // Every import, restore and the reset call it; the reload of THIS book from disk does not.
  const settingsJs = fs.readFileSync(path.join(__dirname, '..', 'renderer/settings.js'), 'utf8');
  const replaces = (settingsJs.match(/if \(!replaceStoreFromSnapshot\(/g) || []).length;
  const gives = (settingsJs.match(/giveReplacedBookAnId\(\);/g) || []).length;
  assert.equal(gives, replaces + 1, 'each replace, plus the reset');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /ipcMain\.handle\('hub:replace-book-id'/);
});
