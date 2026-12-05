'use strict';
/** This computer's confirmation before a connector's first send (lib/main/connector-confirmations.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const M = require('../lib/plugin-manifest.js');
const { createConfirmations, KEPT } = require('../lib/main/connector-confirmations.js');
// Shop keys as lib/plugin-manifest.js connectorShopKey gives them (the app's only source).
const bookKeyOf = (name) => (name ? M.connectorShopKey({ bookId: require('node:crypto').createHash('md5').update(name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') }) : '');
const LAMHA = require('../plugins/samples/lamha-shipping.json');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-confirm-')), 'connector-confirmations.json');
const G = M.grantFor(LAMHA);
const wider = Object.assign({}, G, { domains: G.domains.concat(['example.com']), routes: G.routes.concat(['example.com order.id']) });
const narrower = Object.assign({}, G, { fields: G.fields.slice(1), routes: G.routes.filter((r) => !r.endsWith(' ' + G.fields[0])) });

test('nothing is confirmed until this computer says so; then the grant it said yes to, and anything narrower', () => {
  const C = createConfirmations({ file: tmp() });
  const book = bookKeyOf('/shop/a/khayt-store.json');
  assert.equal(C.isConfirmed(book, 'lamha', G), false);
  C.confirm(book, 'lamha', G, ['lamha']);
  assert.equal(C.isConfirmed(book, 'lamha', G), true);
  assert.equal(C.isConfirmed(book, 'lamha', narrower), true, 'an update that narrows keeps the yes (grantWithin)');
  assert.equal(C.isConfirmed(book, 'lamha', wider), false, 'one that widens asks again');
  assert.equal(C.isConfirmed(book, 'slack', G), false, 'per connector');
});

test('a yes never carries over to another book on the same computer', () => {
  const C = createConfirmations({ file: tmp() });
  C.confirm(bookKeyOf('/shop/a/khayt-store.json'), 'lamha', G, ['lamha']);
  assert.equal(C.isConfirmed(bookKeyOf('/shop/b/khayt-store.json'), 'lamha', G), false);
});

test('no grant, no book or no id: never confirmed', () => {
  const C = createConfirmations({ file: tmp() });
  const book = bookKeyOf('/shop/a/khayt-store.json');
  assert.equal(C.confirm(book, 'lamha', null, []), false, 'grantCanonical "" is never confirmed');
  assert.equal(C.confirm('', 'lamha', G, []), false);
  assert.equal(C.confirm(book, '', G, []), false);
  assert.equal(C.isConfirmed(book, 'lamha', null), false);
  assert.equal(bookKeyOf(''), '');
});

test('confirming, or prune, drops this book\'s yeses for connectors it no longer has, and only this book\'s', () => {
  const C = createConfirmations({ file: tmp() });
  const a = bookKeyOf('/shop/a/khayt-store.json'), b = bookKeyOf('/shop/b/khayt-store.json');
  C.confirm(a, 'slack', G, ['slack']); C.confirm(b, 'slack', G, ['slack']);
  C.confirm(a, 'lamha', G, ['lamha']);           // book a no longer has slack
  assert.equal(C.isConfirmed(a, 'slack', G), false);
  assert.equal(C.isConfirmed(b, 'slack', G), true, 'another book is untouched');
  assert.equal(C.prune(a, []), 1);
  assert.equal(C.isConfirmed(a, 'lamha', G), false);
});

test('the file is written whole (temp then rename), private, and unreadable means nothing confirmed', () => {
  const file = tmp();
  const C = createConfirmations({ file });
  C.confirm(bookKeyOf('/x'), 'lamha', G, ['lamha']);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['connector-confirmations.json'], 'no temp file left behind');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, '{not json');
  assert.equal(C.isConfirmed(bookKeyOf('/x'), 'lamha', G), false);
});

test('at most KEPT (200, as the Mac) yeses across every book, the newest kept', () => {
  let t = 0;
  const C = createConfirmations({ file: tmp(), now: () => ++t });
  assert.equal(KEPT, 200);
  for (let i = 0; i <= KEPT; i++) C.confirm(bookKeyOf('/b' + i), 'c', G, ['c']);
  assert.equal(Object.keys(C.read().yeses).length, KEPT);
  assert.equal(C.isConfirmed(bookKeyOf('/b0'), 'c', G), false, 'the oldest goes');
  assert.equal(C.isConfirmed(bookKeyOf('/b' + KEPT), 'c', G), true);
});
