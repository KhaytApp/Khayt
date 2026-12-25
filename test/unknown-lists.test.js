'use strict';
/* A list a newer Khayt added is carried along and never deleted (lib/store-validate.js isUnknownList; Dev Hub, Dec 25). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');
const root = path.join(__dirname, '..');

test('the shared cases are what the rule says', () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'write-unknown-lists-vectors.js'), '--check']);
  const V = require('./fixtures/unknown-lists-vectors.json');
  assert.deepEqual([V.names.length, V.books.length, V.saves.length, V.cloud.length], [15, 4, 3, 3]);
  // What main writes itself never goes through the window as somebody's list.
  const { MAIN_OWNED_KEYS } = require('../lib/store-io.js');
  assert.ok(MAIN_OWNED_KEYS.length > 0);
  for (const k of MAIN_OWNED_KEYS) assert.equal(require('../lib/store-validate.js').isUnknownList(k), false, k);
});

const dom = setupDom();
dom.loadI18n();
const Sync = require('../lib/sync.js');
require('../lib/store.js');
globalThis.KhaytStoreValidate = require('../lib/store-validate.js');
globalThis.window.KhaytSync = Sync;
require('../renderer/util.js');
globalThis.KhaytInvoiceLanguage = require('../lib/invoice-language.js');
const Inbox = require('../lib/cloud-inbox.js');
const State = require('../renderer/app-state.js');
for (const f of ['saveAll', 'applyTheme', 'applyMode', 'loadSettingsIntoForm', 'applyOperatorPermissions', 'initialRender', 'refreshCurrencyLabels', 'toast']) globalThis[f] = () => {};
const snap = () => globalThis.KhaytStore.buildSnapshot(State.collectStoreCollections());
const mark = { id: 'm1', rev: 1, updatedAt: '2026-12-20T10:00:00.000Z', marks: { F1: [1, 2] } };

test('the window: a newer list that arrives from the cloud is in the next save, whole, and no deletion is written', () => {
  State.applyStoreFromSnapshot({ settings: { currency: 'SAR' }, printFiles: [{ id: 'F1', rev: 1, name: 'x' }] });
  const local = snap();
  Sync.seedIndex(local);
  Inbox.merge(local, { settings: {}, printFiles: [{ id: 'F1', rev: 1, name: 'x' }], libraryMarks: [mark], tombstones: [] }, {});
  State.applyStoreFromSnapshot(local);
  const next = snap();
  Sync.stampChanges(next);
  assert.deepEqual(next.libraryMarks, [mark]);
  assert.deepEqual(next.tombstones.filter((t) => t.collection === 'libraryMarks'), []);
});

test('the window: a part of the book that does not name the list keeps it; another book in its place does not', () => {
  State.applyStoreFromSnapshot({ settings: {}, libraryMarks: [mark] });
  State.applyStoreFromSnapshot({ clients: [] });
  assert.deepEqual(snap().libraryMarks, [mark]);
  const replace = State.replaceStoreFromSnapshot || globalThis.replaceStoreFromSnapshot;
  assert.equal(typeof replace, 'function');
  replace({ settings: {}, printFiles: [] });
  assert.equal(snap().libraryMarks, undefined);
});
