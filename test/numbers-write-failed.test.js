'use strict';
// #3178 E2E (run 48261680001): with the book path made a directory, hub:numbers' rename threw EISDIR,
// the window's numbersFromMain rejected, and the intake pass crashed instead of counting a failed save.
// A write that does not land is ANSWERED, by one name (write_failed), never thrown across IPC; the
// intake pass makes no quote from it, counts nothing in, deletes nothing, and lets the hold go.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { registerInvoiceNumbers } = require('../lib/main/invoice-numbers.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function handlerWith(updateStoreOnDisk, bookExists) {
  let handler = null;
  registerInvoiceNumbers({ ipcMain: { handle: (_n, fn) => { handler = fn; } }, updateStoreOnDisk, bookExists });
  return handler;
}

test('a write that does not land is answered write_failed, never thrown, never the OS words', async () => {
  const eisdir = Object.assign(new Error("EISDIR: illegal operation on a directory, rename '/tmp/x.tmp' -> '/tmp/khayt-store.json'"), { code: 'EISDIR' });
  const h = handlerWith(async (fn) => { fn({ settings: {}, printLog: [] }); throw eisdir; }, () => true);
  const r = await h(null, { op: 'quote', year: 2026 });
  assert.deepEqual(r, { ok: false, error: 'write_failed' });
  for (const code of ['ENOSPC', 'EACCES', 'EROFS']) {
    const h2 = handlerWith(async () => { throw Object.assign(new Error(code + ': no'), { code }); }, () => true);
    assert.deepEqual(await h2(null, { op: 'invoice', year: 2026 }), { ok: false, error: 'write_failed' });
  }
});

test('the two named answers stay as they were: no_book_yet and store_unreadable', async () => {
  const unreadable = async () => { throw new Error('store_unreadable'); };
  assert.deepEqual(await handlerWith(unreadable, () => false)(null, { op: 'quote', year: 2026 }), { ok: false, error: 'no_book_yet' });
  assert.deepEqual(await handlerWith(unreadable, () => true)(null, { op: 'quote', year: 2026 }), { ok: false, error: 'store_unreadable' });
});

test('the intake pass treats a number that could not be written as a failed save: no quote, the hold let go', () => {
  const src = read('renderer/integrations.js');
  assert.match(src, /try \{\s*seq = \(typeof nextQuoteSeq === 'function'\) \? await nextQuoteSeq\(\) : [^;]+;\s*\} catch \(e\) \{\s*return \{ ok: false, code: 'number'/);
  assert.match(src, /r\.code === 'file' \|\| r\.code === 'missing-early' \|\| r\.code === 'number'\) && typeof api\.cloudIntakeRelease/);
  // Not "made here": the hold is not renewed for a quote that does not exist.
  assert.match(src, /const madeHere = r && \(\(r\.ok && r\.drained === false\) \|\| \(!r\.ok && \(r\.code === 'write' \|\| r\.code === 'unconfirmed'\)\)\);/);
});

test('the automatic pass does not give up on a number that could not be written: the disk coming back takes it in', () => {
  const src = read('renderer/quote-form-auto-import.js');
  assert.match(src, /if \(!\(r && r\.code === 'number'\)\) state\.gaveUp\.add\(it\.id\);/);
  const smoke = read('scripts/e2e-quote-embed-customers-smoke.mjs');
  assert.match(smoke, /\(await quoteFormAutoImportPass\(\)\) === 1\), 'the disk back: the kept request comes in now'/);
});
