'use strict';
/**
 * EVERY ROAD TO AN INVOICE NUMBER, SEVERAL COMPUTERS, ONE CLOUD (Fable M1, L2; Dev Hub Dec 24): the window's own
 * code (renderer/invoicing.js, from `_ensuring` to `ensureNumberOnDisk`), the real sync client, merge and main
 * (lib/main/invoice-numbers.js). An automatic ask goes by the turn; a person gets the number at once; two numbers
 * that happen all the same leave the first one standing and the other written down.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
require('../lib/sync.js');
const Main = require('../lib/main/invoice-numbers.js');
const clone = (v) => JSON.parse(JSON.stringify(v));
const H = 3600000, T0 = Date.parse('2026-12-24T09:00:00.000Z');
const INV = read('renderer/invoicing.js');
const from = INV.indexOf('const _ensuring = new Map();'), end = INV.indexOf('async function ensureNumberOnDisk(');
const DOOR = INV.slice(from, INV.indexOf('\n}\n', end) + 3);
const tick = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

function world(mark) {
  const w = { now: T0, given: [], cloud: { rev: 1, book: null } };
  const iso = () => new Date(T0).toISOString();
  w.cloud.book = { printLog: [{ id: 'QUO-2026-0001', status: 'pending', project: 'Vase', rev: 1, updatedAt: iso(), pendingNumber: true, pendingNumberAt: iso(), ...mark }] };
  let next = 0;
  w.computer = (id, { skew = 0, sync = true, me = id, book } = {}) => {
    const time = () => w.now + skew;
    class D extends Date { constructor(...a) { if (a.length) super(...a); else super(time()); } static now() { return time(); } }
    const box = { console: { ...console, warn: () => {} }, setTimeout: () => 0, clearTimeout: () => {}, Date: D, JSON, Set, Map, Promise };
    box.globalThis = box; box.global = box; box.window = box;
    vm.createContext(box);
    for (const f of ['lib/sync.js', 'lib/order-new.js', 'lib/cloud-inbox.js', 'renderer/cloud-sync.js']) vm.runInContext(read(f), box);
    const c = { id, online: true, fails: false, base: w.cloud.rev, asked: 0 };
    const S = box.KhaytSync;
    let disk = null;
    Object.assign(box, {
      printLog: clone(book || w.cloud.book).printLog,
      settings: { currency: 'SAR', invNumYear: 2026, invNumNext: 100 * ++next, cloud: { enabled: true, shopId: 's', url: 'u' } },
      store: {}, syncedAtKey: () => 'k', hasMainNumbers: () => true, OrderNew: () => box.KhaytOrderNew,
      adoptSelf: async () => me, knownComputer: () => me, adoptSeen: async () => ({}), flushSave: async () => {},
      saveAll: () => { const b = { printLog: box.printLog }; S.stampChanges(b); disk = clone({ ...b, settings: box.settings }); },
      numbersFromMain: async (req) => {
        c.asked++;
        if (c.fails) throw new Error('write_failed');
        const r = Main.numbersOp(clone(disk), clone(req), new Date(time()), { computer: me });
        if (!r.result.ok) return r.result;
        disk = clone(r.book); box.settings = { ...clone(r.book.settings), cloud: box.settings.cloud };
        if (r.result.number && !w.given.includes(r.result.number)) w.given.push(r.result.number);
        return clone(r.result);
      },
    });
    box.localStorage = { getItem: (k) => (k in box.store ? box.store[k] : null), setItem: (k, v) => { box.store[k] = v; } };
    if (!sync) box.settings.cloud.enabled = false;
    vm.runInContext(DOOR + '\nthis.askClaimedNumbers = askClaimedNumbers; this.sweepUnnumbered = sweepUnnumbered; this.ensureNumberOnDisk = ensureNumberOnDisk;', box);
    S.seedIndex({ printLog: box.printLog }); box.saveAll();
    const deps = {
      buildSnapshot: () => clone({ printLog: box.printLog }),
      applySnapshot: (s) => { box.printLog = clone(s).printLog; },
      save: () => box.saveAll(),
      push: async (s) => {
        if (!c.online) throw new Error('offline');
        if (c.base !== w.cloud.rev) return { conflict: true };
        w.cloud = { rev: w.cloud.rev + 1, book: clone(s) }; c.base = w.cloud.rev; return { ok: true, rev: w.cloud.rev };
      },
      pull: async () => { if (!c.online) throw new Error('offline'); c.base = w.cloud.rev; return { ok: true, rev: w.cloud.rev, store: clone(w.cloud.book) }; },
      onSynced: (at) => { box.store.k = String(at); box.askClaimedNumbers(); },
    };
    if (sync) box.KhaytCloudSync.configure(deps);
    c.job = () => box.printLog[0];
    c.edit = (f) => { f(c.job()); box.saveAll(); };
    c.sync = async () => { await box.KhaytCloudSync.syncNow(); await tick(); w.now += 1000; };
    c.timer = async () => { await box.sweepUnnumbered(); await tick(); w.now += 1000; };
    c.prints = async () => { const n = await box.ensureNumberOnDisk('QUO-2026-0001', { person: true }); await tick(); w.now += 1000; return n; };
    c.auto = async (o) => { const n = await box.ensureNumberOnDisk('QUO-2026-0001', o); await tick(); w.now += 1000; return n; };
    c.syncOff = () => { box.settings.cloud.enabled = false; box.KhaytCloudSync.stop(); };
    c.settings = () => box.settings;
    return c;
  };
  w.settle = async (...cs) => { for (let i = 0; i < 4; i++) for (const c of cs) await c.sync(); };
  w.one = (...cs) => { assert.equal(w.given.length, 1, w.given.join(', ') || 'none given'); w.same(...cs); };
  // Two were given: the same one stands everywhere, and the other is written down once.
  w.two = (...cs) => {
    assert.equal(w.given.length, 2, w.given.join(', '));
    w.same(...cs);
    const o = cs[0].job();
    assert.deepEqual([o.invoiceNumber, ...(o.voidedNumbers || []).map((v) => v.number)].sort(), [...w.given].sort());
    return o;
  };
  w.same = (...cs) => { for (const c of cs) { assert.equal(c.job().invoiceNumber, cs[0].job().invoiceNumber); assert.ok(w.given.includes(c.job().invoiceNumber), c.id); assert.equal(c.job().pendingNumber, undefined, c.id); assert.deepEqual(clone(c.job().voidedNumbers || []), clone(cs[0].job().voidedNumbers || [])); } };
  return w;
}

test('the timer never asks by itself in a shop that syncs: it syncs, and asks after it', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A');
  a.online = false; await a.timer();
  assert.equal(a.asked, 0, 'offline: not asked');
  a.online = true; await a.timer(); await a.sync();
  w.one(a);
});

test('P3: marked by A, B prints meanwhile: A takes B\'s number', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A'), b = w.computer('B');
  a.online = false; await a.timer();
  assert.ok(await b.prints()); await b.sync();
  a.online = true; for (let i = 0; i < 4; i++) a.edit((j) => { j.notes = 'a' + i; });
  await a.timer();
  await w.settle(a, b); w.one(a, b);
  assert.equal(a.job().notes, 'a3');
});

test('P3b: the same against a claim A has confirmed', async () => {
  const w = world({ pendingNumberBy: undefined }), a = w.computer('A'), b = w.computer('B');
  a.fails = true; await a.timer(); await a.sync(); await a.sync();
  assert.equal(a.job().pendingNumberBy, 'A');
  assert.ok(await b.prints()); await b.sync();
  a.fails = false; await a.timer();
  await w.settle(a, b); w.one(a, b);
});

test('a person who prints takes the number another computer gave', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A'), b = w.computer('B');
  await a.sync(); await a.sync();
  assert.equal(w.given.length, 1);
  assert.equal(await b.prints(), w.given[0]);
  assert.equal(b.asked, 0);
  w.one(a, b);
});

test('an automatic ask waits for the computer that is named; a person does not', async () => {
  const w = world({ pendingNumberBy: 'A' }), b = w.computer('B');
  for (const o of [{}, { mine: true }, { synced: true }]) assert.equal(await b.auto(o), null);
  assert.equal(b.asked, 0);
  assert.ok(await b.prints());
  w.one(b);
});

test('main refuses an automatic ask for a job another computer has, whatever the window thinks', () => {
  const book = { settings: { currency: 'SAR' }, printLog: [{ id: 'QUO-2026-0001', status: 'pending', pendingNumber: true, pendingNumberBy: 'A', pendingNumberAt: new Date(T0).toISOString() }] };
  const ask = (more, h, computer = 'B') => Main.numbersOp(clone(book), { op: 'ensure', orderId: 'QUO-2026-0001', ...more }, new Date(T0 + h * H), { computer });
  assert.deepEqual(ask({}, 1).result, { ok: true, number: null, held: true });
  assert.deepEqual(clone(ask({}, 1).book), book);
  assert.ok(ask({ person: true }, 1).result.number);
  assert.ok(ask({}, 24).result.number);
  assert.ok(ask({}, 1, 'A').result.number);
});

test('nobody marked it (an old accepted quote, now paid): claimed, synced, then asked', async () => {
  const w = world({ pendingNumber: undefined, pendingNumberAt: undefined, quoteAcceptedAt: '2026-12-20' }), a = w.computer('A'), b = w.computer('B');
  assert.equal(await a.auto(), null);
  assert.equal(await b.auto(), null);
  await w.settle(a, b); w.one(a, b);
});

test('P17: a payment on a job with a mark that names nobody claims it when Khayt recorded it by itself', async () => {
  const w = world({ pendingNumberBy: undefined }), a = w.computer('A'), b = w.computer('B');
  a.online = false; assert.equal(await a.auto({ mine: false }), null);
  await b.auto({ mine: false }); await b.sync();
  a.online = true;
  await w.settle(b, a); w.one(a, b);
});

test('paid or imported here: this computer asks at once', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A');
  assert.ok(await a.auto({ mine: true }));
  assert.equal(w.given.length, 1);
});

test('both print while neither can sync: the first given stands, the other is void and to be checked', async () => {
  const w = world(), a = w.computer('A'), b = w.computer('B');
  a.online = b.online = false;
  const n = await a.prints(); await b.prints();
  a.online = b.online = true;
  await w.settle(b, a);
  const o = w.two(a, b);
  assert.equal(o.invoiceNumber, n);
  assert.deepEqual(o.voidedNumbers.map((v) => [v.by, v.reason, v.ok]), [['B', 'duplicate', undefined]]);
});

test('the same, but only the second was on paper: that one stands', async () => {
  const w = world(), a = w.computer('A'), b = w.computer('B');
  a.online = b.online = false;
  await a.prints(); const n = await b.prints();
  b.edit((j) => { j.invoiceQr = { text: 'q' }; });
  a.online = b.online = true;
  await w.settle(a, b);
  assert.equal(w.two(a, b).invoiceNumber, n);
});

test('P14: the marker\'s clock two days behind: two at worst, one written down', async () => {
  const w = world({ pendingNumberBy: 'A', pendingNumberAt: new Date(T0 - 48 * H).toISOString() }), a = w.computer('A', { skew: -48 * H }), b = w.computer('B');
  a.online = false; assert.ok(await a.auto({ mine: true }));   // its own fresh mark
  await b.timer(); await b.sync(); await b.sync();
  a.online = true;
  await w.settle(b, a); w.two(a, b);
});

test('P15: a computer 30 hours ahead takes over a fresh claim', async () => {
  const w = world({ pendingNumberBy: undefined }), a = w.computer('A'), b = w.computer('B', { skew: 30 * H });
  a.fails = true; await a.timer(); await a.sync(); await a.sync();
  await b.timer(); await b.sync(); await b.sync(); await b.sync();
  assert.equal(w.given.length, 1);
  a.fails = false; await a.timer();
  await w.settle(a, b); w.one(a, b);
});

test('P7: two computers with one Khayt id', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A'), b = w.computer('B', { me: 'A' });
  assert.ok(await a.auto({ mine: true })); assert.ok(await b.auto({ mine: true }));
  await w.settle(a, b); w.two(a, b);
});

test('P6: claimed, then sync switched off here: asked at once, and the other computer\'s number is not lost', async () => {
  const w = world({ pendingNumberBy: undefined }), a = w.computer('A'), b = w.computer('B');
  a.online = false; await a.timer();
  assert.equal(a.asked, 0);
  await b.timer(); await b.sync(); await b.sync();
  a.syncOff(); await a.timer();
  assert.equal(w.given.length, 2);
  // Switched on again later: the merge of the two copies.
  const mine = { printLog: [clone(a.job())] };
  require('../lib/cloud-inbox.js').merge(mine, { printLog: [clone(b.job())] });
  const book = mine.printLog;
  assert.deepEqual([book[0].invoiceNumber, ...book[0].voidedNumbers.map((v) => v.number)].sort(), [...w.given].sort());
});

test('P9: a restored backup with its own fresh mark syncs first, and finds the number', async () => {
  const w = world({ pendingNumberBy: 'A' }), a = w.computer('A'), old = clone(w.cloud.book);
  await a.sync(); await a.sync();
  assert.equal(w.given.length, 1);
  const back = w.computer('A2', { me: 'A', book: old });
  back.base = 1;
  await back.timer(); await back.sync();
  assert.equal(back.asked, 0);
  w.one(a, back);
});

test('L1: the last sync was noted by a clock two hours ahead: it confirms nothing later', async () => {
  const w = world({ pendingNumberBy: undefined }), a = w.computer('A', { skew: 2 * H }), b = w.computer('B');
  const N = require('../lib/order-new.js');
  const o = clone(w.cloud.book.printLog[0]), seen = new Date(T0 + 2 * H).toISOString();
  N.claimNumber(o, 'A', new Date(T0).toISOString(), seen);
  assert.equal(N.numberTurn(o, 'A', T0 + 3 * H, { on: true, syncedAt: seen }), '');
  await a.timer(); await b.timer(); await w.settle(a, b); w.one(a, b);
});

test('sync off: at once', async () => {
  const w = world({ pendingNumberBy: undefined }), a = w.computer('A', { sync: false });
  await a.timer();
  assert.equal(w.given.length, 1);
  assert.equal(a.job().invoiceNumber, w.given[0]);
});

/* ---------- every caller ---------- */
test('every caller says who asks', () => {
  const calls = [];
  const walk = (d) => { for (const f of fs.readdirSync(path.join(__dirname, '..', d), { withFileTypes: true })) {
    if (f.isDirectory()) { if (f.name !== 'locales') walk(d + '/' + f.name); } else if (f.name.endsWith('.js')) {
      for (const m of read(d + '/' + f.name).matchAll(/^(?!\s*(?:\*|\/\/|(?:async )?function)).*?\bensureNumberOnDisk\(([^;]*?)\)(?=[;). ]|$)/gm)) calls.push(`${d}/${f.name}: ${m[1]}`);
    } } };
  walk('renderer');
  assert.deepEqual(calls.sort(), [
    'renderer/app-boot.js: id',
    'renderer/expenses.js: order.id',
    'renderer/integrations.js: order.id, { mine: true }',
    'renderer/invoicing.js: id, { synced }',
    'renderer/invoicing.js: o.id, { synced: true }',
    'renderer/invoicing.js: order.id, { person: !auto }',
    'renderer/invoicing.js: order.id, { person: true }',
    'renderer/invoicing.js: order.id, { person: true }',
    'renderer/lan-owed-drain.js: order.id',
    'renderer/order-flows.js: order.id, { mine: !auto }',
  ]);
  assert.match(read('renderer/integrations.js'), /updateStatus\(order\.id, 'pending', \{ auto: o\.quiet === true \}\)/);
});
