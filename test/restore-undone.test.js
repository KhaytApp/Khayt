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
  const { cases, links } = JSON.parse(W.text);
  assert.ok(cases.length >= 17 && links.length >= 9);
  for (const c of cases) assert.deepEqual(Book.undone(c.copy, c.now, c.unsent), c.expect, c.name);
  for (const c of links) assert.equal(Book.link(c.copy, c.now), c.expect, c.name);
  assert.deepEqual(links.map((c) => c.expect), ['none', 'same', 'same', 'same', 'unlinked', 'other', 'other', 'joins', 'unlinked']);
  const by = (n) => cases.find((c) => c.name.startsWith(n)).expect;
  const some = (o) => Object.fromEntries(Object.entries(o).filter(([, n]) => n));
  assert.deepEqual(some(by('spools, printers').added), { spools: 1, printers: 1, models: 1, other: 1 });
  assert.deepEqual(some(by('what a new book').added), { spools: 1, other: 1 }, 'the two a person changed');
  const never = by('never sent');
  assert.deepEqual([some(never.deleted), some(never.newer), some(never.added)], [{}, { jobs: 1 }, { jobs: 1 }]);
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

/** The question's own functions out of the window. */
const line = (name) => { const i = src.indexOf('const ' + name + ' = '); assert.ok(i > 0, name); return src.slice(i, src.indexOf('\n', i) + 1); };
const page = (cloud, over = {}) => {
  const w = vm.createContext({ settings: { cloud }, KhaytBookSummary: Book, fmtCount: String, t: (k, v) => k + (v ? '=' + JSON.stringify(v).replace(/["{}\u2068\u2069]/g, '') : ''), setTimeout, clearTimeout, Promise,
    buildStoreSnapshot: () => ({ settings: { cloud }, printLog: [], clients: [{ id: 'C', rev: 1 }], tombstones: [{ collection: 'printLog', id: 'J' }] }), printLog: [], clients: [], products: [], expenses: [], ...over });
  w.window = w;
  vm.runInContext(['replaceCountsLine', 'kindList', 'bookCounts', 'replaceQuestion'].map(fn).join('') + 'async ' + fn('beforeReplace') + 'async ' + fn('syncAfterReplace') + line('unsentLine'), w);
  return w;
};
const HERE = { shopId: 'S', enabled: true, url: 'https://c' };
const copyOf = (cloud, more) => ({ printLog: [{ id: 'J', rev: 1 }], clients: [], settings: { cloud, ...more } });

test('the question goes by the copy\'s own shop: not linked, from before the link, the same shop, another shop', () => {
  const ask = (cloud, copy, at) => { const w = page(cloud); return w.replaceQuestion(w.bookCounts(copy, (at || {}).unsent), 'fallback', at).split('\n\n'); };
  const counts = 'set.replace_lists=mine:set.replace_empty,theirs:search.orders: 1';
  assert.deepEqual(ask(undefined, copyOf(undefined)), [counts], 'never linked: plain');
  assert.deepEqual(ask(undefined, copyOf(HERE)), [counts, 'set.restore_joins']);
  for (const enabled of [true, false]) {
    const c = { ...HERE, enabled };
    assert.deepEqual(ask(c, copyOf(HERE)), [counts, 'set.restore_linked', 'set.undone_deleted=list:search.orders: 1', 'set.undone_added=list:search.clients: 1']);
    // What was never sent is lost, not coming back; the cloud that could not be asked may hold more.
    assert.deepEqual(ask(c, copyOf(HERE), { sure: false, unsent: ['clients:C', 'printLog:J'] }), [counts, 'set.restore_linked', 'set.undone_more', 'set.reset_unsent=n:2']);
    assert.deepEqual(ask(c, copyOf(undefined), { unsent: ['clients:C'] }), [counts, 'set.restore_unlinks', 'set.reset_unsent=n:1'], 'nothing is said to come back');
    assert.deepEqual(ask(c, copyOf({ shopId: 'T', url: 'https://c' }, { bizEn: 'Other Shop' })), [counts, 'set.restore_other=shop:Other Shop']);
    assert.deepEqual(ask(c, copyOf({ shopId: 'T', url: 'https://c', email: 'x@example.com' }, { bizEn: 'Khayt' })).at(-1), 'set.restore_other=shop:x@example.com');
  }
  const w = page(HERE);
  assert.deepEqual(w.replaceQuestion(null, 'fallback').split('\n\n'), ['fallback', 'set.restore_linked'], 'a copy that could not be counted');
  assert.deepEqual(w.replaceQuestion(null, 'fallback', { sure: true, unsent: null }).split('\n\n').at(-1), 'set.reset_unsent=n:1', 'not known: never "nothing is lost"');
});

test('before the question the cloud is asked once; offline, signed out or never linked it goes on without', async () => {
  const run = async (cloud, sync) => {
    const did = [];
    const w = page(cloud, { flushSave: async () => did.push('flush'), unsentKeys: () => ['printLog:X'], KhaytCloudSync: sync && { isOn: () => sync.on, pullOnce: async () => { did.push('pull'); return sync.answer; } } });
    return [JSON.parse(JSON.stringify(await w.beforeReplace())), did];
  };
  assert.deepEqual(await run(undefined, { on: false }), [{ sure: true, unsent: [] }, ['flush']]);
  assert.deepEqual(await run(HERE, { on: true, answer: { ok: true } }), [{ sure: true, unsent: ['printLog:X'] }, ['flush', 'pull', 'flush']]);
  assert.deepEqual(await run(HERE, { on: true, answer: { ok: false } }), [{ sure: false, unsent: ['printLog:X'] }, ['flush', 'pull', 'flush']]);
  assert.deepEqual(await run(HERE, { on: false }), [{ sure: false, unsent: ['printLog:X'] }, ['flush']]);
});

test('after another shop\'s copy, or one from before the link, this shop gets nothing more; in the same shop the first request is a pull', async () => {
  const sync = require('../renderer/cloud-sync.js');
  const tick = () => new Promise((d) => setTimeout(d, 15));
  for (const [what, copy, wants] of [['other', copyOf({ shopId: 'T', url: 'https://c' }), []], ['unlinked', copyOf(undefined), []], ['same', copyOf(HERE), ['pull', 'push:1']]]) {
    let book = { printLog: [{ id: 'A', rev: 1 }], tombstones: [] }, locked = 0, go = null;
    const asked = [];
    const deps = () => ({ debounceMs: 1, appendOnly: [], buildSnapshot: () => clone(book), applySnapshot: (s) => { book = s; }, save() {},
      push: async (s) => { asked.push('push:' + s.printLog.length); return { ok: true, rev: 3 }; }, pull: async () => { asked.push('pull'); return { ok: true, store: null, rev: 2 }; } });
    // A round is under way: its pull answers only after the book was replaced.
    sync.configure({ ...deps(), pullFirst: true, pull: () => new Promise((d) => { go = () => d({ ok: true, store: { printLog: [{ id: 'OLD-SHOP', rev: 1 }], tombstones: [] }, rev: 2 }); }) });
    const round = sync.syncNow(); await tick();
    const w = page(HERE, { KhaytCloudSync: sync, cloudSyncDeps: deps, hubAPI: { cloudLock: async () => { locked += 1; } } });
    await w.syncAfterReplace(copy);
    book = clone(copy);
    go(); await round; await tick(); sync.scheduleSync(); await tick(); await tick();
    assert.deepEqual(asked, wants, what);
    assert.deepEqual(book.printLog.map((o) => o.id), ['J'], what + ': the old round put nothing into the new book');
    assert.deepEqual([locked, sync.isOn()], what === 'same' ? [0, true] : [1, false], what);
    sync.stop('signed-out');
  }
  // It runs before the window takes the restored book, on every road.
  assert.match(src, /await syncAfterReplace\(restored\);\s*if \(!replaceStoreFromSnapshot\(restored\)\) return null;/);
});

test('version history: the server view is forgotten and the cloud\'s book comes first', () => {
  const body = fn('applyCloudSnapshotRestore');
  assert.match(body, /^function applyCloudSnapshotRestore\(store, people\) \{\s*(?:\/\/.*\n\s*)*await forgetCloudServerView\(\);/);
  assert.match(body, /configure\(Object\.assign\(cloudSyncDeps\(\), \{ pullFirst: true \}\)\); KhaytCloudSync\.syncNow\(\);/);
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
