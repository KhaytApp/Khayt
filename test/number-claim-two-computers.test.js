'use strict';
/**
 * ONE WAITING JOB, SEVERAL COMPUTERS, ONE CLOUD (Dev Hub Dec 24): through the real sync client
 * (renderer/cloud-sync.js), the real merge (lib/cloud-inbox.js) and the rule of whose turn it is
 * (lib/order-new.js numberTurn). The cloud takes an upload only on top of the copy it was based on.
 * Every case ends with one number given, and the same one everywhere.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const L = (f) => require(path.join(__dirname, '..', 'lib', f));
const N = L('order-new.js');
const clone = (v) => JSON.parse(JSON.stringify(v));
const H = 3600000, T0 = Date.parse('2026-12-24T09:00:00.000Z');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cloud-sync.js'), 'utf8');

function world(mark) {
  const w = { now: T0, given: [], cloud: { rev: 1, book: null } };
  const job = { id: 'QUO-2026-0001', status: 'pending', project: 'Vase', rev: 1, updatedAt: new Date(T0).toISOString(), pendingNumber: true, pendingNumberAt: new Date(T0).toISOString(), ...mark };
  w.cloud.book = clone({ printLog: [job] });
  w.computer = (id, { skew = 0, sync = true, old = false } = {}) => {
    const time = () => w.now + skew;
    class D extends Date { constructor(...a) { if (a.length) super(...a); else super(time()); } static now() { return time(); } }
    // Its own copy of the sync client and rules, on its own clock.
    const box = { console, setTimeout: () => 0, clearTimeout: () => {}, Date: D, JSON, Set, Map };
    box.globalThis = box; box.global = box; box.window = box;
    vm.createContext(box);
    for (const f of ['sync.js', 'order-new.js', 'cloud-inbox.js']) {
      let s = fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
      if (old && f === 'cloud-inbox.js') s = s.replace(/N\.keepWaits\([^)]*\)/, '{ numbered: [], marks: [] }');
      vm.runInContext(s, box);
    }
    vm.runInContext(SRC, box);
    const c = { id, old, book: clone(w.cloud.book), base: w.cloud.rev, syncedAt: null };
    c.job = () => c.book.printLog[0];
    const S = box.KhaytSync;
    S.seedIndex(c.book);
    c.edit = (f) => { f(c.job()); S.stampChanges(c.book); };
    const deps = {
      buildSnapshot: () => clone(c.book),
      applySnapshot: (s) => { c.book = clone(s); },
      save: () => { S.stampChanges(c.book); },   // as every save does (renderer/app-state.js)
      push: async (s) => {
        if (c.base !== w.cloud.rev) return { conflict: true };
        w.cloud = { rev: w.cloud.rev + 1, book: clone(s) }; c.base = w.cloud.rev; return { ok: true, rev: w.cloud.rev };
      },
      pull: async () => { c.base = w.cloud.rev; return { ok: true, rev: w.cloud.rev, store: clone(w.cloud.book) }; },
      onSynced: (at) => { c.syncedAt = at; },
    };
    if (sync) box.KhaytCloudSync.configure(deps);
    c.sync = async () => { const r = await box.KhaytCloudSync.syncNow(); assert.ok(r.ok, JSON.stringify(r)); w.now += 1000; };
    // renderer/invoicing.js sweepUnnumbered
    c.look = () => {
      const o = c.job(), turn = N.numberTurn(o, id, time(), { on: sync, syncedAt: c.syncedAt });
      if (turn === 'claim') c.edit((j) => N.claimNumber(j, id, new Date(time()).toISOString(), c.syncedAt));
      if (turn === 'date') c.edit((j) => { j.pendingNumberAt = new Date(time()).toISOString(); });
      if (turn === 'ask') { const n = `INV-${id}-${w.given.length + 1}`; w.given.push(n); c.edit((j) => { j.invoiceNumber = n; j.invoiceNum = n; N.clearNumberPending(j); }); }
      w.now += 1000;
      return turn;
    };
    return c;
  };
  w.settle = async (...cs) => {
    for (let i = 0; i < 4; i++) for (const c of cs) { await c.sync(); if (!c.old) c.look(); }
    for (let i = 0; i < 2; i++) for (const c of cs) await c.sync();
  };
  w.one = (...cs) => {
    assert.equal(w.given.length, 1, w.given.join(', ') || 'none given');
    for (const c of cs) { assert.equal(c.job().invoiceNumber, w.given[0], c.id); assert.equal(c.job().pendingNumber, undefined, c.id); }
    assert.equal(w.cloud.book.printLog[0].invoiceNumber, w.given[0]);
  };
  return w;
}

test('names nobody, two computers open: both claim in the same minute, one asks', async () => {
  const w = world(), a = w.computer('A'), b = w.computer('B');
  assert.deepEqual([a.look(), b.look()], ['claim', 'claim']);
  await a.sync();
  assert.equal(a.look(), 'ask');     // confirmed: the cloud took it
  await b.sync();
  assert.equal(b.look(), '');        // B's name is newer, and gives way
  await w.settle(a, b); w.one(a, b);
});

test('the same, B the first to sync', async () => {
  const w = world(), a = w.computer('A'), b = w.computer('B');
  a.look(); b.look();
  await b.sync(); await a.sync();
  assert.deepEqual([a.look(), b.look()], ['', 'ask']);
  await w.settle(b, a); w.one(a, b);
});

test('the loser edited the job more often, so its revision is far ahead', async () => {
  const w = world(), a = w.computer('A'), b = w.computer('B');
  a.look(); b.look();
  for (let i = 0; i < 5; i++) b.edit((j) => { j.notes = 'v' + i; });
  await a.sync(); a.look();
  await b.sync();
  assert.equal(b.look(), '');
  assert.equal(b.job().notes, 'v4');
  await w.settle(a, b); w.one(a, b);
  assert.equal(a.job().notes, 'v4');
});

test('the computer that marked it was away for a week, and another took over', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A'), b = w.computer('B');
  await b.sync();
  assert.equal(b.look(), '');
  w.now += 25 * H;
  assert.equal(b.look(), 'claim'); await b.sync(); assert.equal(b.look(), 'ask'); await b.sync();
  w.now += 6 * 24 * H;
  assert.equal(a.look(), 'claim');   // back, before its first sync: it does not ask
  await w.settle(a, b); w.one(a, b);
});

test('away for a week, and nobody took over: it asks after one sync', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A');
  w.now += 168 * H;
  assert.equal(a.look(), 'claim'); await a.sync(); assert.equal(a.look(), 'ask');
  await w.settle(a); w.one(a);
});

for (const [name, skew] of [['a day and a half behind', -36 * H], ['a day and a half ahead', 36 * H]]) {
  test(`names nobody, one clock ${name}`, async () => {
    const w = world(), a = w.computer('A', { skew }), b = w.computer('B');
    a.look(); b.look();
    await a.sync(); a.look(); await a.sync(); await b.sync(); b.look();
    await w.settle(a, b); w.one(a, b);
  });
}

test('marked by a clock two days ahead, on a computer that is gone: a day, no more', async () => {
  const w = world({ pendingNumberBy: 'A', pendingNumberAt: new Date(T0 + 48 * H).toISOString() }), b = w.computer('B');
  assert.equal(b.look(), 'date'); await b.sync();
  w.now += 23 * H; assert.equal(b.look(), '');
  w.now += 2 * H; assert.equal(b.look(), 'claim'); await b.sync(); assert.equal(b.look(), 'ask');
  await w.settle(b); w.one(b);
});

test('sync switched off: at once, with nobody to ask first', () => {
  const w = world(), a = w.computer('A', { sync: false });
  assert.equal(a.look(), 'ask');
  assert.equal(w.given.length, 1);
});

test('a released version in the middle sends the job back as it had it: the claim stands', async () => {
  const w = world(), a = w.computer('A'), b = w.computer('B'), old = w.computer('OLD', { old: true });
  a.look(); await a.sync(); await b.sync();
  // (An older version's own launch look asks for any waiting job: that one can't be changed from here.)
  for (let i = 0; i < 3; i++) old.edit((j) => { j.notes = 'old ' + i; });
  await old.sync();
  assert.equal(w.cloud.book.printLog[0].pendingNumberBy, undefined, 'the older version did erase it');
  await b.sync();
  assert.equal(b.job().pendingNumberBy, 'A');
  assert.equal(b.look(), '');
  assert.equal(a.look(), 'ask');
  await w.settle(a, b, old); w.one(a, b, old);
});

test('a released version erased the claim before B ever saw it: B finds the number and takes none', async () => {
  const w = world(), a = w.computer('A'), b = w.computer('B'), old = w.computer('OLD', { old: true });
  a.look(); await a.sync();
  for (let i = 0; i < 3; i++) old.edit((j) => { j.notes = 'old ' + i; });
  await old.sync();
  a.look();                              // confirmed before: A asks
  assert.equal(b.look(), 'claim');
  for (let i = 0; i < 5; i++) b.edit((j) => { j.notes = 'b ' + i; });   // B's copy the newest by far
  await a.sync(); await b.sync();
  assert.equal(b.job().invoiceNumber, w.given[0]);
  assert.equal(b.look(), '');
  await w.settle(a, b, old); w.one(a, b, old);
});
