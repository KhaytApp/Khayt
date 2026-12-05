'use strict';
/** This computer's confirmation before a connector's first send (lib/main/connector-confirmations.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConfirmations, bookKeyOf, MAX_BOOKS } = require('../lib/main/connector-confirmations.js');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-confirm-')), 'connector-confirmations.json');

test('nothing is confirmed until this computer says so, and then only that exact grant', () => {
  const C = createConfirmations({ file: tmp() });
  const book = bookKeyOf('/shop/a/khayt-store.json');
  assert.equal(C.isConfirmed(book, 'lamha', 'g2-A'), false);
  C.confirm(book, 'lamha', 'g2-A');
  assert.equal(C.isConfirmed(book, 'lamha', 'g2-A'), true);
  assert.equal(C.isConfirmed(book, 'lamha', 'g2-B'), false, 'a grant that asks for more reads differently: ask again');
  assert.equal(C.isConfirmed(book, 'slack', 'g2-A'), false, 'per connector');
});

test('a confirmation never carries over to another book on the same computer', () => {
  const C = createConfirmations({ file: tmp() });
  C.confirm(bookKeyOf('/shop/a/khayt-store.json'), 'lamha', 'g2-A');
  assert.equal(C.isConfirmed(bookKeyOf('/shop/b/khayt-store.json'), 'lamha', 'g2-A'), false);
});

test('empty or missing inputs never confirm anything', () => {
  const C = createConfirmations({ file: tmp() });
  const book = bookKeyOf('/shop/a/khayt-store.json');
  assert.equal(C.confirm(book, 'lamha', ''), false, 'no grant (grantCanonical gives "") is never confirmed');
  assert.equal(C.confirm('', 'lamha', 'g2-A'), false);
  assert.equal(C.confirm(book, '', 'g2-A'), false);
  assert.equal(C.isConfirmed(book, 'lamha', ''), false);
  assert.equal(bookKeyOf(''), '');
});

test('prune forgets connectors no longer installed in that book only', () => {
  const C = createConfirmations({ file: tmp() });
  const a = bookKeyOf('/shop/a/khayt-store.json'), b = bookKeyOf('/shop/b/khayt-store.json');
  C.confirm(a, 'lamha', 'x'); C.confirm(a, 'slack', 'y'); C.confirm(b, 'slack', 'z');
  assert.equal(C.prune(a, ['lamha']), 1);
  assert.equal(C.isConfirmed(a, 'slack', 'y'), false);
  assert.equal(C.isConfirmed(a, 'lamha', 'x'), true);
  assert.equal(C.isConfirmed(b, 'slack', 'z'), true, 'another book is untouched');
});

test('the file is written whole (temp then rename), private, and an unreadable file means nothing confirmed', () => {
  const file = tmp();
  const C = createConfirmations({ file });
  C.confirm(bookKeyOf('/x'), 'lamha', 'g');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['connector-confirmations.json'], 'no temp file left behind');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, '{not json');
  assert.equal(C.isConfirmed(bookKeyOf('/x'), 'lamha', 'g'), false);
});

test('at most MAX_BOOKS books are kept, dropping the longest unused', () => {
  const C = createConfirmations({ file: tmp() });
  for (let i = 0; i <= MAX_BOOKS; i++) C.confirm(bookKeyOf('/b' + i), 'c', 'g');
  assert.equal(Object.keys(C.read().books).length, MAX_BOOKS);
  assert.equal(C.isConfirmed(bookKeyOf('/b0'), 'c', 'g'), false);
  assert.equal(C.isConfirmed(bookKeyOf('/b' + MAX_BOOKS), 'c', 'g'), true);
});
