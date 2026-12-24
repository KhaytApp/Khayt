'use strict';
/* In a shop linked to Khayt Cloud a restore does not last: the question says so, by kind and number (lib/book-summary.js undone,
 * renderer/settings.js replaceQuestion). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const Book = require('../lib/book-summary.js');
const S = require('../lib/sync.js'), Inbox = require('../lib/cloud-inbox.js');
const src = fs.readFileSync(path.join(__dirname, '../renderer/settings.js'), 'utf8');
const fn = (name) => { const i = src.indexOf('function ' + name + '('); assert.ok(i > 0, name); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
const clone = (o) => JSON.parse(JSON.stringify(o));

test('the shared cases, and the file is the one the script writes', () => {
  const W = require('../scripts/write-restore-undone-vectors.js');
  assert.equal(fs.readFileSync(W.file, 'utf8'), W.text);
  const { cases } = JSON.parse(W.text);
  assert.ok(cases.length >= 14);
  for (const c of cases) assert.deepEqual(Book.undone(c.copy, c.now), c.expect, c.name);
});

test('it says what the sync really does: the copy merged with the cloud, against the copy', () => {
  const merge = (Inbox && Inbox.merge) || globalThis.KhaytCloudInbox.merge;
  const at = '2026-12-01T10:00:00.000Z', job = (id, rev, price) => ({ id, rev, price, project: id, status: 'completed', updatedAt: at });
  const copy = { printLog: [job('same', 1, 1), job('edited', 1, 1), job('deleted', 1, 1), job('only', 1, 1)], tombstones: [] };
  const now = { printLog: [job('same', 1, 1), job('edited', 2, 9), job('new', 1, 5)], tombstones: [{ collection: 'printLog', id: 'deleted', rev: 1, deletedAt: at }] };
  const after = clone(copy);
  S.setScope('restore-undone'); S.seedIndex(after, undefined, { fresh: true });
  merge(after, clone(now), {});
  const was = new Map(copy.printLog.map((o) => [o.id, o])), is = new Map(after.printLog.map((o) => [o.id, o]));
  const real = { deleted: [...was.keys()].filter((id) => !is.has(id)), newer: [...was.keys()].filter((id) => is.has(id) && is.get(id).price !== was.get(id).price), added: [...is.keys()].filter((id) => !was.has(id)) };
  assert.deepEqual(real, { deleted: ['deleted'], newer: ['edited'], added: ['new'] });
  const said = Book.undone(copy, now);
  assert.deepEqual([said.deleted.jobs, said.newer.jobs, said.added.jobs], [1, 1, 1]);
});

test('the question: plain without Khayt Cloud, honest with it', () => {
  const page = (cloud) => {
    const w = vm.createContext({ settings: { cloud }, KhaytBookSummary: Book, fmtCount: String, t: (k, v) => k + (v && v.list ? '=' + v.list : ''),
      buildStoreSnapshot: () => ({ printLog: [], clients: [{ id: 'C', rev: 1 }], tombstones: [{ collection: 'printLog', id: 'J' }] }), printLog: [], clients: [], products: [], expenses: [] });
    w.window = w;
    vm.runInContext(fn('replaceCountsLine') + fn('bookCounts') + fn('replaceQuestion'), w);
    return w;
  };
  const copy = { printLog: [{ id: 'J', rev: 1 }], clients: [] };
  const alone = page(undefined);
  assert.equal(alone.replaceQuestion(alone.bookCounts(copy), 'fallback'), 'set.replace_counts');
  assert.equal(alone.replaceQuestion(null, 'fallback'), 'fallback');
  for (const cloud of [{ shopId: 'S', enabled: true }, { shopId: 'S', enabled: false }]) {
    const w = page(cloud);
    assert.deepEqual(w.replaceQuestion(w.bookCounts(copy), 'fallback').split('\n\n'),
      ['set.replace_counts', 'set.restore_linked', 'set.undone_deleted=search.orders: 1', 'set.undone_added=search.clients: 1']);
    assert.deepEqual(w.replaceQuestion(null, 'fallback').split('\n\n'), ['fallback', 'set.restore_linked'], 'a copy that could not be counted');
  }
});

test('every road that puts an earlier book back asks it, and nothing promises the other devices', () => {
  assert.equal((src.match(/replaceQuestion\(/g) || []).length, 6, 'its definition, backup, off-site, restore point, import, history');
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.equal((main.match(/copySummary\(/g) || []).length, 4, 'its definition, backup, restore point, off-site');
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = fs.readFileSync(path.join(__dirname, `../renderer/locales/${lang}.js`), 'utf8');
    for (const k of ['deleted', 'newer', 'added']) assert.match(L, new RegExp(`"set\\.undone_${k}": "[^"]*\\{list\\}`), lang + ' ' + k);
    assert.match(L, /"cloud\.restored_here": "[^"]*\{rev\}/, lang);
  }
});
