'use strict';
/**
 * #2893 follow-up (Dec 2): writeStoreToDisk (and restoreSnapshotToDisk, which writes through it)
 * published the new book to main's in-memory copy AFTER its awaited write, outside its chain slot.
 * The next writer in line builds from that copy (atomicWriteStoreWith + reconcileMainOwned), so it
 * could take the book as it was BEFORE the write and write that back over it. Now the publish runs
 * inside the slot: whoever is next in line reads this write's result.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStoreIo } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-publish-chain-'));
  let held = null;
  const io = createStoreIo({ app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => false },
    getStore: () => held, onStoreUpdated: (s) => { held = s; } });
  return { dir, io, held: () => held, setHeld: (s) => { held = s; } };
}

test('the writer queued right behind writeStoreToDisk sees its book, not the one before', async () => {
  const w = world();
  try {
    const before = { settings: { lanOwed: [] }, printLog: [] };
    fs.writeFileSync(w.io.dataFilePath(), JSON.stringify(before));
    w.setHeld(before);
    const written = { settings: { lanOwed: [{ id: 'X:completed@1', orderId: 'X', effects: [] }] }, printLog: [{ id: 'X' }] };
    let seen;
    const first = w.io.writeStoreToDisk(written);
    const next = w.io.atomicWriteStoreWith(() => { seen = w.held(); return JSON.stringify(seen); });
    await Promise.all([first, next]);
    assert.equal(seen, written, 'the next writer in line built from the book just written');
    const disk = JSON.parse(fs.readFileSync(w.io.dataFilePath(), 'utf8'));
    assert.equal(disk.settings.lanOwed.length, 1, 'and so did not write the older book back over it');
  } finally { fs.rmSync(w.dir, { recursive: true, force: true }); }
});

test('a failed write publishes nothing', async () => {
  const w = world();
  try {
    const before = { settings: {}, printLog: [] };
    w.setHeld(before);
    let deep = {}; const root = deep;
    for (let i = 0; i < 2000; i++) { deep.a = {}; deep = deep.a; }
    await assert.rejects(w.io.writeStoreToDisk({ settings: {}, printLog: [], x: root }), /too deep/i);
    assert.equal(w.held(), before, 'main keeps the book that is on disk');
  } finally { fs.rmSync(w.dir, { recursive: true, force: true }); }
});
