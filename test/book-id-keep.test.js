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

test('a window copy holding a DIFFERENT valid id is a replaced book (import, restore, reset): its id is taken, never the old shop\'s', () => {
  const io = harness();
  io.putOnDisk({ settings: { bookId: A } });
  const out = io.mergeStoreSecretsFromDisk({ settings: { bookId: B } });
  assert.equal(out.settings.bookId, B);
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

test('the window gives every replaced book its own id: the file\'s, or a fresh one', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/app-state.js'), 'utf8');
  const fn = src.slice(src.indexOf('function giveReplacedBookAnId'), src.indexOf('function replaceStoreFromSnapshot'));
  const ctx = { crypto: globalThis.crypto, settings: { bookId: B } };
  vm.createContext(ctx);
  vm.runInContext(fn + '; this.give = giveReplacedBookAnId;', ctx);
  ctx.give();
  assert.equal(ctx.settings.bookId, B, 'an imported book keeps the id it came with');
  ctx.settings = {};
  ctx.give();
  assert.match(ctx.settings.bookId, UUID, 'one without gets a fresh one');
  // Every import, restore and the reset call it; the reload of THIS book from disk does not.
  const settingsJs = fs.readFileSync(path.join(__dirname, '..', 'renderer/settings.js'), 'utf8');
  const replaces = (settingsJs.match(/if \(!replaceStoreFromSnapshot\(/g) || []).length;
  const gives = (settingsJs.match(/giveReplacedBookAnId\(\);/g) || []).length;
  assert.equal(gives, replaces + 1, 'each replace, plus the reset');
});
