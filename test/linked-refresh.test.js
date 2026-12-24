'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/linked-refresh');
const V = require('./fixtures/linked-refresh-vectors.json');

const plain = (v) => JSON.parse(JSON.stringify(v));
for (const c of V.look) test('look: ' + c.name, () => assert.deepEqual(R.look(c), c.want));
for (const c of V.settled) test('settled: ' + c.name, () => assert.equal(R.settled(c.first, c.second), c.want));
for (const c of V.elsewhere) test('elsewhere: ' + c.name, () => assert.equal(R.elsewhere(c.record, c.links, c.computer, c.platform), c.want));
for (const c of V.behind) test('behind: ' + c.name, () => assert.equal(R.behind(c.record, c.was, c.now, c.platform), c.want));
// Two computers, one path in a cloud folder that reaches each of them at its own time.
test('two computers never answer each other in turns, and end on the file both have', () => {
  const v1 = { size: 100, mtimeMs: 50000, hash: 'v1' }, v2 = { size: 120, mtimeMs: 90000, hash: 'v2' };
  const book = { id: 'A', path: '/L/a.stl', size: 100, hash: 'v1', date: 50000 };
  const mac = (id, file) => ({ id, file, seen: { path: '/L/a.stl', ...file } });
  const a = mac('a', v1), b = mac('b', v1);
  book.by = 'a';
  let writes = 0;
  const pass = (m) => {
    book.other = R.elsewhere(book, [], { id: 'copied', reader: m.id, label: 'Studio Mac' }, 'mac');   // the folder list does not sync
    const got = R.look({ records: [{ ...book }], files: [{ path: '/L/a.stl', size: m.file.size, mtimeMs: m.file.mtimeMs }],
      roots: ['/L'], remembered: { A: m.seen }, platform: 'mac' });
    if (got.reread.includes('A') && m.file.hash !== book.hash && !R.behind(book, m.seen, m.file, 'mac')) {
      Object.assign(book, { size: m.file.size, hash: m.file.hash, date: m.file.mtimeMs, by: m.id }); writes += 1;
    }
    m.seen = { path: '/L/a.stl', ...m.file };
  };
  const rounds = () => { for (let i = 0; i < 5; i += 1) { pass(b); pass(a); } };
  a.file = v2; rounds();                       // saved on A, not yet on B
  assert.deepEqual([book.hash, writes], ['v2', 1]);
  b.file = v2; rounds();                       // now on B
  assert.deepEqual([book.hash, writes], ['v2', 1]);
  a.file = v1; rounds();                       // the old version put back on A, with its old date
  assert.deepEqual([book.hash, writes], ['v1', 2]);
  b.file = v1; rounds();
  assert.deepEqual([book.hash, writes], ['v1', 2]);
  Object.assign(book, { size: 100, hash: 'v0', date: 10000, by: 'a' }); rounds();   // a restored backup
  assert.deepEqual([book.hash, writes], ['v1', 3]);
});
for (const c of V.moved) test('moved: ' + c.name, () => assert.deepEqual(R.moved(c.missing, c.fresh, c.taken, c.platform), c.want));
for (const c of V.relocated) test('relocated: ' + c.name, () => {
  const before = plain(c.record);
  assert.deepEqual(plain(R.relocated(c.record, c.path, c.platform)), c.want);
  assert.deepEqual(c.record, before, 'the record given is not changed');
});
for (const c of V.refreshed) test('refreshed: ' + c.name, () => {
  const before = plain(c.record);
  assert.deepEqual(plain(R.refreshed(c.record, c.read)), c.want);
  assert.deepEqual(c.record, before, 'the record given is not changed');
  if (c.want) assert.equal(R.refreshed(c.want, c.read), null, 'read once more: nothing left to write');
});
