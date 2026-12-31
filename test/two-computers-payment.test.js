'use strict';
/**
 * TWO COMPUTERS, ONE JOB, ONE PAYMENT (Dev Hub, Dec 24). The real files, once per computer: the window's
 * sync and its notices (renderer/cloud-sync.js, renderer/settings.js), the merge, the cloud backend with its
 * cache, and the kept copies. Only the cloud itself is a stand-in: base, chain, 409 on a moved head.
 *
 * On 4.17.0 the payment was gone in most of these with nothing said and nothing kept. The rule held here:
 * where a payment is not in the job at the end, it was named on the computer that recorded it or on the one
 * whose copy won, once, and the copy holding it is on disk.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), os = require('node:os');
const ROOT = path.join(__dirname, '..');
const cryptoBox = require('../lib/sync-crypto.js');
const { createCloudBackend } = require('../lib/cloud-backend.js');
const { createViewCache } = require('../lib/cloud-view-cache.js');
const Losses = require('../lib/sync-losses.js');
const mainSync = require('../lib/sync.js');
const DEK = require('node:crypto').randomBytes(32);
const clone = (v) => JSON.parse(JSON.stringify(v));
const START_MS = Date.parse('2026-12-24T09:00:00.000Z');
let now = START_MS;
class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }
const dirs = [];
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-two-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function cloud({ tieStamp = false, full = {} } = {}) {
  let base = null; const chain = [];
  const head = () => (chain.length ? chain[chain.length - 1].rev : base ? base.rev : 0);
  return async ({ method, path: raw, body }) => {
    const [p, q] = String(raw).split('?');
    if (method === 'GET') {
      if (!base) return { status: 204 };
      const s = new URLSearchParams(q || '').get('since');
      const out = { rev: head(), deltas: chain.filter((x) => x.rev > Number(s || 0)), tieStamp };
      if (s === null || Number(s) < base.rev) out.ciphertext = base.ciphertext;
      return clone({ status: 200, body: out });
    }
    if ((body.baseRev || 0) !== head()) return { status: 409, body: { rev: head() } };
    if (full.on && /\/deltas$/.test(p)) return { status: 409, body: { rev: head(), compact: true } };   // the chain is full: the whole book, please
    const next = { rev: head() + 1, ciphertext: body.ciphertext };
    if (/\/deltas$/.test(p)) { chain.push(next); return { status: 200, body: { rev: next.rev, deltaCount: chain.length } }; }
    base = next; full.base = next; chain.length = 0;
    return { status: 200, body: { rev: next.rev } };
  };
}

/** lib/sync.js as 4.17.1 has it on this point: the page's publisher counts as content, and nothing carries it over. */
function without(src) {
  const out = src.replace("NO_EDIT = { printLog: new Set(['portalPageBy']) }", 'NO_EDIT = {}').replace('const by = keepPublisher(keepPublisher(arr[i], held), incoming);', 'const by = arr[i];');
  assert.equal(out.length < src.length - 50, true, 'both places are there');
  return out;
}

/** A computer with its own book, window code and folders. `diskFull`: the kept copies cannot be written. */
function computer(server, start, { older = false } = {}) {
  const pc = { book: clone(start), said: [], asked: [], dir: temp(), diskFull: false };
  const g = { console: { log() {}, warn() {}, error() {}, info() {} }, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Date: FakeDate, URL, TextEncoder, TextDecoder };
  vm.createContext(g); g.window = vm.runInContext('globalThis', g); g.self = g.window;
  const loaded = new Map();
  const load = (f) => {
    if (loaded.has(f)) return loaded.get(f).exports;
    const m = { exports: {} }; loaded.set(f, m);
    vm.runInContext('(function(module,exports,require,__dirname,__filename){' + (older && f.endsWith('lib/sync.js') ? without(fs.readFileSync(f, 'utf8')) : fs.readFileSync(f, 'utf8')) + '\n})', g, { filename: f })(m, m.exports,
      (r) => (r.startsWith('.') ? load(require.resolve(path.resolve(path.dirname(f), r))) : require(r)), path.dirname(f), f);
    return m.exports;
  };
  pc.older = older;
  for (const f of ['sync.js', 'order-money.js', 'tax.js', 'order-new.js', 'order-payment.js', 'cloud-inbox.js']) load(path.join(ROOT, 'lib', f));
  const S = g.KhaytSync, sync = load(path.join(ROOT, 'renderer/cloud-sync.js'));
  const views = temp();
  const make = () => createCloudBackend({ shopId: 's1', transport: server, crypto: cryptoBox, getDek: () => DEK,
    sync: { ...mainSync, tiesToSend: (b, v) => (pc.ties417 ? [] : mainSync.tiesToSend(b, v)) }, getLocalSnapshot: () => clone(pc.book),
    viewCache: createViewCache({ dir: views, shopId: 's1', crypto: cryptoBox, getDek: () => DEK }) });
  let backend = make();
  const en = Object.fromEntries([...fs.readFileSync(path.join(ROOT, 'renderer/locales/en.js'), 'utf8').matchAll(/^\s*("sync\.[a-z_]+"): (".*"),$/gm)].map((m) => [JSON.parse(m[1]), JSON.parse(m[2])]));
  const save = () => S.stampChanges(pc.book);
  Object.assign(g, { t: (k, v) => String(en[k] || k).replace(/\{(\w+)\}/g, (a, x) => (v && v[x] !== undefined ? v[x] : a)), toast: (m) => pc.said.push(m),
    localStorage: { m: {}, getItem(k) { return this.m[k] ?? null; }, setItem(k, v) { this.m[k] = v; } },
    fmtMoneyIn: (n, c) => `${Number(n).toFixed(2)} ${c}`, orderCurrency: () => 'SAR', clients: [], giftCards: [], REPLACED_MONEY_ONE_BY_ONE: 3,
    buildStoreSnapshot: () => clone(pc.book), applyStoreFromSnapshot: (x) => { pc.book = clone(x); }, saveAll: save, flushSave: async () => true,
    document: { getElementById: () => null, querySelectorAll: (q) => { pc.asked.push(q); return []; } } });
  Object.defineProperty(g, 'printLog', { get: () => pc.book.printLog });
  Object.defineProperty(g, 'settings', { get: () => pc.book.settings });
  const wire = async (f) => { try { return { ok: true, ...(await f()) }; } catch (e) { return { ok: false, error: String(e.message), status: e.status }; } };
  g.hubAPI = { cloudPush: (s) => wire(() => backend.push(clone(s))), cloudPull: () => wire(() => { if (pc.offline) throw new Error('offline'); return backend.pull(); }), cloudCommitView: async (i) => backend.commitView(i), cloudDiscardPull: async (i) => backend.discardPull(i),
    syncKeepLosses: async (l) => { if (pc.whileWriting) await pc.whileWriting(); if (pc.diskFull) throw new Error('disk full'); if (pc.refuses) l = l.map((x, i) => (pc.refuses === 'first' && i ? x : { ...x, recordId: 5 })); now += 1; return Losses.keepLosses(pc.dir, clone(l), { fs, path, now, seal: null, writePrivateSync: (F, p, b) => F.writeFileSync(p, b) }); } };
  const src = fs.readFileSync(path.join(ROOT, 'renderer/settings.js'), 'utf8');
  for (const f of src.match(/^(?:async )?function \w+\([\s\S]*?\n\}\n/gm)) if (!/^(async )?function (t|toast|saveAll|flushSave)\(/.test(f)) vm.runInContext(f, g);
  const at = src.indexOf('\nconst toldReplaced = {');
  assert.ok(at > 0, 'what was told is remembered in settings.js toldReplaced');
  vm.runInContext(src.slice(at, src.indexOf('\n};\n', at) + 4).replace('const ', 'var '), g);
  // `ties417`: what 4.17 does with a tie it wins: the copy stays here at its rev, and is not sent.
  const apply = S.applyDeltas; S.applyDeltas = (b, p, o) => apply(b, p, pc.ties417 ? { ...o, winnerSends: false } : o);
  S.seedIndex(pc.book);
  sync.configure(vm.runInContext('Object.assign(cloudSyncDeps(), { pullFirst: true })', g));
  Object.assign(pc, {
    job: () => pc.book.printLog[0], stamp: save,
    sync, send: () => sync.syncNow(), owed: () => sync.writeOwed(), offline: false, pull: () => sync.pullMerge(), status: () => sync.status(),
    edit(f) { now += 60000; f(pc.job()); save(); },
    kept: () => fs.readdirSync(pc.dir).flatMap((f) => Losses.parse(fs.readFileSync(path.join(pc.dir, f), 'utf8')).losses),
    /** Closed, updated from 4.17.0 and opened again: that version told and kept nothing of a tie. */
    updated() { pc.ties417 = false; sync.stop(); pc.said.length = 0; g.localStorage.m = {}; g.toldReplaced.known = null; for (const f of fs.readdirSync(pc.dir)) fs.rmSync(path.join(pc.dir, f)); pc.restart(); },
    /** Closed and opened again; `forget`: its copy of what the cloud held is gone too. */
    /** Signed out and in again to the same shop, by the nth sign-in road in settings.js that does not pull by itself. */
    signInAgain(road) { const roads = [...src.matchAll(/^    (?:    )?if \(window\.KhaytCloudSync\) KhaytCloudSync\.configure\((.*)\);$/gm)].map((m) => m[1]);
      assert.equal(roads.length, 2, 'log in, join a team'); sync.stop(); S._resetIndex(); S.seedIndex(pc.book); backend = make(); sync.configure(vm.runInContext(roads[road], g)); },
    failMerge(on) { const I = g.KhaytCloudInbox; if (on) { pc.merge = I.merge; I.merge = () => { throw new Error('a record it cannot read'); }; } else I.merge = pc.merge; },
    restart(forget) { g.toldReplaced.known = null; S._resetIndex(); S.seedIndex(pc.book); if (forget) for (const f of fs.readdirSync(views)) fs.rmSync(path.join(views, f), { recursive: true }); backend = make();
      sync.configure(vm.runInContext('Object.assign(cloudSyncDeps(), { pullFirst: true })', g)); },
  });
  return pc;
}

// Enough of a book that a change goes up as a change, not as the whole book.
const FILL = Array.from({ length: 200 }, (_, i) => ({ id: 'P' + i, name: 'Product ' + i, rev: 1, updatedAt: '2026-12-01T08:00:00.000Z', notes: 'x'.repeat(40 + i) }));
const BOOK = { products: FILL, tombstones: [], settings: { currency: 'SAR' },
  printLog: [{ id: 'J1', project: 'Desk sign', rev: 5, updatedAt: '2026-12-24T08:00:00.000Z', status: 'pending', price: 100, paidAmount: 0, timestamp: '2026-12-24T07:00:00.000Z', notes: '' }] };
const pay = (o) => Object.assign(o, { paidAmount: 40, paymentStatus: 'partial', paidAt: '2026-12-24', paymentLog: [{ at: '2026-12-24', amount: 40, method: 'cash' }] });
const note = (s) => (o) => { o.notes = s; };
async function two(opts) {
  now = START_MS;
  const server = cloud(opts), A = computer(server, BOOK), B = computer(server, BOOK);
  assert.equal((await A.send()).ok, true); await B.pull(); assert.equal((await B.send()).ok, true);
  A.said.length = 0; B.said.length = 0;
  return { A, B, settle: async () => { for (let i = 0; i < 3; i++) { await A.pull(); await A.send(); await B.pull(); await B.send(); } } };
}
const OWN = /^A payment of 40\.00 SAR on “Desk sign” was saved on this computer, but it was replaced .* Check the job before you enter the payment again\.$/;
const THEIRS = /^A payment of 40\.00 SAR on “Desk sign” was recorded on another device, but this computer's newer copy replaced it\./;
const about = (pc, re) => pc.said.filter((m) => re.test(m)).length;
const keptPaid = (pc) => pc.kept().filter((l) => l.record.paidAmount === 40).length;

/** The payment left A's book: A says so once, with the amount and the job, and holds the copy. */
function toldAtA(A) {
  assert.equal(A.job().paidAmount, 0, 'never added back by itself');
  assert.equal(about(A, OWN), 1, JSON.stringify(A.said));
  assert.equal(A.said.filter((m) => /worth a look/.test(m)).length, 0, 'not said a second time without the amount');
  assert.equal(keptPaid(A), 1);
}

const CASES = [
  ['A pays and sends; B edits twice and sends', async (A, B) => { A.edit(pay); await A.send(); B.edit(note('one')); B.edit(note('two')); await B.send(); }, true],
  ['the same, B closed before it sends', async (A, B) => { A.edit(pay); await A.send(); B.edit(note('one')); B.edit(note('two')); B.restart(); await B.pull(); await B.send(); }, true],
  ['A pays and has not sent; B sends a newer copy', async (A, B) => { A.edit(pay); B.edit(note('one')); B.edit(note('two')); await B.send(); await A.send(); }],
  ['the same, A closed before it syncs', async (A, B) => { A.edit(pay); B.edit(note('one')); B.edit(note('two')); await B.send(); A.restart(); await A.pull(); await A.send(); }],
  ['the same, and A no longer knows what the cloud held', async (A, B) => { A.edit(pay); B.edit(note('one')); B.edit(note('two')); await B.send(); A.restart(true); await A.pull(); await A.send(); }],
  ['one edit each, A\'s wins and stays here; B edits again', async (A, B) => { B.edit(note('one')); await B.send(); A.edit(pay); await A.send(); B.edit(note('two')); await B.send(); }],
  ['one edit each, ties are stamped, B saved last', async (A, B) => { A.edit(pay); await A.send(); B.edit(note('one')); await B.send(); }, true, { tieStamp: true }],
];
for (const [name, act, atB, opts] of CASES) {
  test(name, async () => {
    const { A, B, settle } = await two(opts);
    await act(A, B); await settle();
    assert.deepEqual(A.job(), B.job(), 'one job on both');
    toldAtA(A);
    if (atB) { assert.equal(about(B, THEIRS), 1, JSON.stringify(B.said)); assert.equal(keptPaid(B), 1); }
  });
}

test('one edit each: the copy saved last goes up at once, the other computer takes it, and the edit it replaced is said and kept', async () => {
  const { A, B, settle } = await two();
  B.edit(note('one')); await B.send(); A.edit(pay); await A.send();
  assert.equal(A.job().rev, 6, 'sent as it is: never one version up (see below)');
  await B.pull();
  assert.deepEqual(B.job(), A.job(), 'without another edit');
  assert.equal(B.job().paidAmount, 40);
  assert.equal(A.said.length, 1, JSON.stringify(A.said)); assert.match(A.said[0], /Desk sign/);
  assert.equal(A.kept().filter((l) => l.record.notes === 'one').length, 1);
  await settle(); A.restart(); await settle();
  assert.deepEqual([A.job().rev, B.job().rev, A.said.length], [6, 6, 1], 'it settles, once');
  assert.equal(B.said.length, 1, JSON.stringify(B.said)); assert.match(B.said[0], /^An edit you made to “Desk sign” was replaced/);
});

test('the winning copy meets a payment made meanwhile: the later edit stands, and what it replaced is said', async () => {
  for (const restart of [false, true]) {
    const { A, B, settle } = await two();
    B.edit(note('one')); await B.send(); A.edit(pay); await A.send();
    B.edit(note('two')); if (restart) B.restart(); await B.send(); await settle();
    assert.deepEqual(A.job(), B.job()); assert.equal(A.job().notes, 'two');
    assert.equal(A.job().paidAmount, 0);
    assert.equal(about(A, OWN) + about(B, THEIRS) >= 1, true, JSON.stringify([A.said, B.said]));
    assert.equal(keptPaid(A) + keptPaid(B) >= 1, true);
  }
});

test('beside a computer on 4.17: its next payment, made before it pulled the winning copy, is not stranded', async () => {
  // Raised one version, the winning copy sat exactly where 4.17's next edit lands: it won the tie on its own
  // screen, 4.17 never sent it, and the next edit here erased the payment with nothing said anywhere.
  const { A, B, settle } = await two();
  B.ties417 = true;
  B.edit(note('one')); await B.send(); A.edit(note('mine')); await A.send();
  B.edit(pay); await B.send();
  await A.pull();
  assert.equal(A.job().paidAmount, 40, 'it went up as an ordinary newer copy');
  A.edit(note('more')); await A.send(); await settle();
  assert.deepEqual(A.job(), B.job()); assert.equal(A.job().paidAmount, 40);
});

test('the replaced copy cannot be written: the winning copy waits here, and goes up once it can', async () => {
  const { A, B, settle } = await two();
  B.edit(pay); await B.send(); A.edit(note('mine')); A.diskFull = true; await A.send(); await A.send();
  assert.equal(A.status(), 'held'); await B.pull();
  assert.equal(B.job().paidAmount, 40, 'the payment is still in the cloud');
  A.diskFull = false; await A.send(); await settle();
  assert.deepEqual(A.job(), B.job()); assert.equal(A.job().notes, 'mine');
  assert.equal(about(A, THEIRS), 1, JSON.stringify(A.said)); assert.equal(keptPaid(A), 1);
});

test('a tie 4.17 left behind is settled by the first pull after the update: said, kept, and the same on both', async () => {
  for (const [theirs, said] of [[note('one'), /Desk sign/], [pay, THEIRS]]) {
    const { A, B, settle } = await two();
    A.ties417 = true;
    B.edit(theirs); await B.send(); A.edit(note('mine')); await A.send(); await settle();
    assert.notDeepEqual(A.job(), B.job(), '4.17 leaves the two apart');
    A.updated(); await settle();
    assert.deepEqual(A.job(), B.job()); assert.equal(B.job().notes, 'mine');
    assert.equal(A.said.length, 1, JSON.stringify(A.said)); assert.match(A.said[0], said);
    assert.equal(A.kept().length, 1);
  }
});

test('the copy cannot be written: the job stays as it is here until it can, and nothing is said before', async () => {
  const { A, B, settle } = await two();
  A.edit(pay); B.edit(note('one')); B.edit(note('two')); await B.send();
  A.diskFull = true;
  await A.send(); await A.send();
  assert.equal(A.job().paidAmount, 40, 'still in the book');
  assert.equal(A.status(), 'held');
  assert.deepEqual(A.said, []);
  await B.pull();
  assert.equal(B.job().notes, 'two', 'and the cloud keeps the newer copy');
  A.diskFull = false;
  await A.send(); await settle();
  toldAtA(A);
  assert.deepEqual(A.job(), B.job());
  assert.equal(A.status(), 'synced');
});

test('the disk is full when an edit without money is replaced: said that no copy could be saved, and written once it can', async () => {
  const { A, B, settle } = await two();
  A.edit(note('mine')); B.edit(note('one')); B.edit(note('two')); await B.send();
  A.diskFull = true; await A.send();
  assert.equal(A.job().notes, 'two', 'the newer copy is taken, as ever');
  assert.equal(about(A, /was replaced by a newer version/), 1);
  assert.equal(about(A, /couldn’t save a copy/), 1);
  await A.send(); await A.send();
  assert.equal(about(A, /couldn’t save a copy/), 1, 'said once');
  assert.equal(A.kept().length, 0);
  assert.equal(about(A, /is saved now/), 0);
  A.diskFull = false; await A.send(); await settle();
  assert.equal(about(A, /is saved now\. You can close Khayt/), 1, 'said once, when it is');
  assert.ok(A.asked.some((q) => /copy-not-kept/.test(q)), 'and the notice that asked to leave Khayt open is taken down');
  assert.deepEqual(A.kept().map((l) => [l.kind, l.recordId, l.record.notes, l.replacedBy.notes]), [['replaced', 'J1', 'mine', 'two']]);
  assert.equal(A.status(), 'synced');
  await A.send(); assert.equal(A.kept().length, 1, 'written once');
});

test('nothing is said when no payment is lost: an ordinary edit on top of the payment', async () => {
  const { A, B, settle } = await two();
  A.edit(pay); await A.send(); await B.pull(); B.edit(note('packed')); await B.send(); await settle();
  assert.equal(A.job().paidAmount, 40);
  assert.deepEqual([A.said, B.said, A.kept(), B.kept()], [[], [], [], []]);
});

test('ties an older Khayt left behind are found from what it kept: the later replacement is said, with and without money', async () => {
  for (const [mine, said] of [[note('mine'), /Desk sign/], [pay, OWN]]) {
    const { A, B, settle } = await two();
    A.ties417 = true;
    B.edit(note('one')); await B.send(); A.edit(mine); await A.send(); await settle();
    // Updated: the new version starts with the book and the saved view only, both at the same rev.
    A.updated();
    B.edit(note('two')); await B.send(); await settle();
    assert.equal(A.job().notes, 'two');
    assert.equal(A.said.length, 1, JSON.stringify(A.said));
    assert.match(A.said[0], said);
  }
});

test('fields an app version tidied on one computer are not an edit: a later change is not called a loss', async () => {
  const { A, B, settle } = await two();
  // Content differs, version and time do not.
  A.job().notes = 'tidied'; A.restart(); await A.pull(); await A.send();
  assert.equal(A.job().notes, 'tidied', 'the copy here won the tie');
  B.edit(note('two')); await B.send(); await settle();
  assert.equal(A.job().notes, 'two');
  assert.deepEqual(A.said, []);
});

test('an old tie, the first pull after the update fails, and the job is edited: nothing goes up before a pull', async () => {
  const { A, B, settle } = await two();
  A.ties417 = true;
  B.edit(pay); await B.send(); A.edit(note('mine')); await A.send();
  A.updated(); A.offline = true;
  assert.equal((await A.pull()).ok, false);
  A.edit(note('mine 2'));
  assert.equal((await A.send()).ok, false);
  assert.equal(A.status(), 'error');
  A.offline = false;
  await A.send(); await settle();
  assert.equal(B.job().notes, 'mine 2');
  assert.equal(about(A, THEIRS), 1, JSON.stringify(A.said));
  assert.equal(keptPaid(A), 1);
});

for (const [road, name] of [[0, 'log in'], [1, 'join a team']]) {
  test(`signed in again (${name}): the kept copy of the cloud is no reason to send before a pull was merged`, async () => {
    const { A, B, settle } = await two();
    A.ties417 = true;
    B.edit(pay); await B.send(); A.edit(note('mine')); await A.send();
    A.updated(); A.signInAgain(road);
    A.edit(note('mine 2')); await A.send(); await settle();
    assert.equal(B.job().notes, 'mine 2');
    assert.equal(about(A, THEIRS), 1, JSON.stringify(A.said));
    assert.equal(keptPaid(A), 1);
  });
}

test('a merge that keeps failing: nothing is sent over the cloud, it is shown as a sync error (not "offline"), and it goes on once it works', async () => {
  const { A, B, settle } = await two();
  B.edit(pay); B.edit(note('two')); await B.send();
  A.restart(); A.failMerge(true);
  A.edit(note('mine'));
  for (let i = 0; i < 3; i++) {
    const r = await A.send();
    assert.equal(r.ok, false); assert.match(r.error, /cannot read/);
    assert.equal(A.status(), 'error');
  }
  await B.pull();
  assert.equal(B.job().paidAmount, 40, 'the payment is still in the cloud');
  A.failMerge(false);
  assert.equal((await A.send()).ok, true); await settle();
  assert.deepEqual(A.job(), B.job());
  assert.equal(A.job().paidAmount, 40);
});

// Dev Hub, Dec 24: said as "a payment was replaced", it could be entered a second time.
test('a payment cleared or lowered on purpose on another computer is quiet here', async () => {
  const P = require('../lib/order-payment.js');
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [], today: '2026-12-24', now: '2026-12-24T12:00:00.000Z' };
  const acts = { cleared: (o) => { P.clearPayment(o, ctx); }, lowered: (o) => { P.recordPayment(o, 25, ctx); } };
  const jobs = { 'with its rows': pay, 'an older job, a total and no rows': (o) => { pay(o); delete o.paymentLog; } };
  for (const [job, made] of Object.entries(jobs)) for (const [act, change] of Object.entries(acts)) for (const base of ['known', 'known after a restart', 'none']) {
    const { A, B, settle } = await two();
    A.edit(made); await settle();
    assert.equal(B.job().paidAmount, 40);
    A.said.length = 0; B.said.length = 0;
    if (base !== 'known') B.restart(base === 'none');
    A.edit(change); assert.notEqual(A.job().paidAmount, 40, act);
    await settle();
    const what = `${job}, ${act}, base ${base}`;
    assert.deepEqual(A.job(), B.job(), what);
    assert.deepEqual(B.said, [], what); assert.deepEqual(A.said, [], what);
  }
});

// T1 of the ties review (Dec 24): the copy the cloud held changed at the SAME version, so a reopened computer
// took it for the one it had worked on, and replaced the edit without a word.
for (const [mine, name] of [[note('mine'), 'a plain edit'], [pay, 'a payment']]) {
  test(`the loser of a tie was reopened before it synced: ${name} its next copy replaces is said and kept`, async () => {
    const { A, B, settle } = await two();
    B.edit(note('theirs')); await B.send();      // version 6 in the cloud
    A.edit(mine);                                // its own version 6, saved later
    B.edit(note('theirs 2'));                    // version 7 on B, not sent yet
    B.restart();
    await A.send();                              // A wins the tie and sends its copy
    await settle();
    assert.deepEqual(A.job(), B.job());
    assert.equal(A.job().notes, 'theirs 2');
    assert.equal(B.said.length, 1, JSON.stringify(B.said));
    assert.equal(B.kept().filter((l) => (name === 'a payment' ? l.record.paidAmount === 40 : l.record.notes === 'mine')).length, 1);
  });
}

test('a tie taken, and a computer reopened after it: an edit made on that copy replaces nothing', async () => {
  const { A, B, settle } = await two();
  B.edit(note('theirs')); await B.send(); A.edit(note('mine')); await A.send(); await settle();
  assert.equal(B.job().notes, 'mine');
  for (const pc of [B, A]) {
    A.said.length = 0; B.said.length = 0;
    const kept = [A, B].map((x) => x.kept().length);
    pc.restart(); pc.edit(note('next ' + (pc === A))); await settle();
    assert.deepEqual(A.job(), B.job());
    assert.deepEqual([...A.said, ...B.said], []);
    assert.deepEqual([A, B].map((x) => x.kept().length), kept);
  }
});

/* ---- who published the page last, beside a computer on 4.17.1 (lib/cloud-backend.js asServerHas) ---- */
const PAGE = (id) => (o) => { o.portalPageBy = { id, at: new Date(now).toISOString() }; };
async function besideOlder() {
  now = START_MS;
  const full = { on: false }, server = cloud({ full }), A = computer(server, BOOK), B = computer(server, BOOK, { older: true });
  assert.equal((await A.send()).ok, true); await B.pull(); assert.equal((await B.send()).ok, true);
  A.said.length = 0; B.said.length = 0;
  // An edit elsewhere in the book, sent with every book in one piece.
  const whole = async (pc) => { now += 60000; pc.book.products[0].notes += '!'; pc.stamp(); full.on = true; assert.equal((await pc.send()).ok, true); full.on = false; };
  /** The job in the last whole book the cloud took. */
  const sentJob = () => cryptoBox.decryptStore(full.base.ciphertext, DEK).printLog[0];
  return { A, B, whole, sentJob };
}
test('a page published here and nothing else changed: the whole book tells the older computer of no replaced edit', async () => {
  const { A, B, whole, sentJob } = await besideOlder();
  A.edit((o) => { note('first')(o); PAGE('pc-a')(o); }); await A.send(); await B.pull();
  const there = clone(B.job());
  assert.equal(there.portalPageBy.id, 'pc-a');
  now += 60000;
  PAGE('pc-a')(A.job());                      // Publish on A: no edit, no new version
  await whole(A); await B.pull(); await B.send();
  assert.equal(B.book.products[0].notes.endsWith('!'), true, 'the whole book arrived');
  assert.deepEqual([B.said, B.kept(), B.job()], [[], [], there]);
  assert.deepEqual(sentJob(), there, 'the job went up as the cloud had it');
  assert.equal(A.job().portalPageBy.at > there.portalPageBy.at, true);
  assert.equal(A.job().portalPageBy.id, 'pc-a', 'and A still knows its own page');
  // It goes along with the job's next change.
  A.edit(note('from A')); await A.send(); await B.pull();
  assert.deepEqual([B.job().notes, (B.job().portalPageBy || {}).id, B.said], ['from A', 'pc-a', []]);
});
test('a newer copy that came without the publisher keeps it here, and the whole book says nothing of it there', async () => {
  const { A, B, whole, sentJob } = await besideOlder();
  A.edit((o) => { note('one')(o); PAGE('pc-a')(o); }); await A.send();
  await B.pull();
  B.edit((o) => { note('two')(o); delete o.portalPageBy; }); await B.send();   // as a phone's older copy would
  await A.pull();
  assert.deepEqual([A.job().notes, A.job().portalPageBy.id], ['two', 'pc-a']);
  for (const again of [1, 2]) { await whole(A); await B.pull(); await B.send(); assert.deepEqual([B.said, B.kept(), sentJob()], [[], [], B.job()], 'round ' + again); }
  A.restart(); await A.pull(); await whole(A); await B.pull();
  assert.deepEqual([B.said, B.kept(), A.job().portalPageBy.id], [[], [], 'pc-a']);
});

test('quitting tries a copy the disk refused once more, and two tries at once write it once', async () => {
  const { A, B } = await two();
  A.edit(note('mine')); B.edit(note('one')); B.edit(note('two')); await B.send();
  A.diskFull = true; await A.send();
  assert.equal(A.kept().length, 0);
  await A.owed(); assert.equal(A.kept().length, 0, 'still full: it stays owed');
  A.diskFull = false;
  await Promise.all([A.owed(), A.owed()]);
  assert.deepEqual(A.kept().map((l) => l.record.notes), ['mine']);
  await A.owed(); assert.equal(A.kept().length, 1);
  // The window's quit: after the book, also when the book could not be written, and before it says it is done.
  const boot = fs.readFileSync(path.join(ROOT, 'renderer/app-boot.js'), 'utf8');
  assert.match(boot, /\.then\(\(\) => flushSave\(\)\)\s*\.catch\([^\n]*\)[\s\S]{0,200}\.then\(\(\) => \(typeof KhaytCloudSync !== 'undefined' && KhaytCloudSync\.writeOwed \? KhaytCloudSync\.writeOwed\(\)/);
});

test('quitting, locking or closing the window while a merge still writes its copies: each is kept, and said when it is', async () => {
  const many = { ...BOOK, printLog: Array.from({ length: 1200 }, (_, i) => ({ ...BOOK.printLog[0], id: 'J' + i, project: 'Sign ' + i })) };
  for (const way of ['quit', 'lock and quit', 'the window closes']) {
    now = START_MS;
    const server = cloud(), A = computer(server, many), B = computer(server, many);
    await A.send(); await B.pull(); await B.send();
    now += 60000; for (const o of A.book.printLog) o.notes = 'mine'; A.stamp();
    for (const n of ['one', 'two']) { now += 60000; for (const o of B.book.printLog) o.notes = n; B.stamp(); }
    await B.send();
    let first; const started = new Promise((go) => { first = go; }), hold = {};
    A.whileWriting = () => { A.whileWriting = null; first(); return new Promise((go) => { hold.go = go; }); };
    const sync = A.send(); await started;
    if (way === 'lock and quit') A.sync.stop();
    if (way === 'the window closes') { A.sync.sendOwed(); await new Promise((r) => setImmediate(r)); assert.equal(A.kept().length, 700, 'the ones the host didn\'t have yet, without waiting'); }
    const quit = A.owed(); hold.go(); await quit;
    assert.equal(new Set(A.kept().map((l) => l.recordId)).size, 1200, way);
    await sync; A.sync.sendOwed(); await A.owed();
    assert.equal(A.kept().length, 1200, `${way}: each once, also when the window lives on`);
  }
  // Written only after a lock: the notice goes too. With one the host refuses, "kept now" is never said.
  for (const bad of [false, true]) {
    const { A, B } = await two();
    A.edit(note('mine')); B.edit(note('one')); B.edit(note('two')); await B.send();
    A.diskFull = true; await A.send(); A.sync.stop(); A.diskFull = false; A.refuses = bad; A.said.length = 0;
    await A.owed();
    assert.deepEqual([A.said.length, A.kept().length], bad ? [0, 0] : [1, 1]);
  }
  // One merge: a row the host refuses is in its first file, and the disk is full at the second. What is owed is written
  // later, and "kept now" still isn't said, for one copy is in no file. After a sign-out the next shop starts clean.
  now = START_MS;
  const server = cloud(), A = computer(server, many), B = computer(server, many);
  await A.send(); await B.pull(); await B.send();
  now += 60000; for (const o of A.book.printLog) o.notes = 'mine'; A.stamp();
  for (const n of ['one', 'two']) { now += 60000; for (const o of B.book.printLog) o.notes = n; B.stamp(); }
  await B.send();
  A.refuses = 'first'; A.whileWriting = () => { A.whileWriting = () => { A.whileWriting = null; A.diskFull = true; }; };
  await A.send(); A.refuses = false; A.diskFull = false; A.said.length = 0;
  await A.owed();
  assert.deepEqual([A.kept().length, A.said.length], [1199, 0]);
  A.sync.stop('signed-out');
  assert.match(fs.readFileSync(path.join(ROOT, 'renderer/settings.js'), 'utf8'), /async function signOutOfCloud\(\) \{\n[^\n]*KhaytCloudSync\.stop\('signed-out'\)/);
  // The window was going and is shown again: from then on its copies are written and owed as before, none twice.
  {
    const { A, B } = await two();
    const clash = async (n) => { A.edit(note('mine ' + n)); B.edit(note('one ' + n)); B.edit(note('two ' + n)); await B.pull(); await B.send(); };
    await clash(1); A.diskFull = true; await A.send(); assert.equal(A.kept().length, 0);
    A.sync.sendOwed(); await A.owed(); assert.equal(A.kept().length, 0, 'the disk was still full');
    A.diskFull = false; A.sync.shownAgain(); await A.owed();
    assert.equal(A.kept().length, 1, 'what the host could not take is owed again');
    A.sync.sendOwed(); A.sync.shownAgain(); await A.owed(); assert.equal(A.kept().length, 1);
  }
  // Signed out with copies still owed: the refused one is forgotten when those are written, not before.
  {
    now = START_MS;
    const server = cloud(), A = computer(server, many), B = computer(server, many);
    await A.send(); await B.pull(); await B.send();
    now += 60000; for (const o of A.book.printLog) o.notes = 'mine'; A.stamp();
    for (const n of ['one', 'two']) { now += 60000; for (const o of B.book.printLog) o.notes = n; B.stamp(); }
    await B.send();
    A.refuses = 'first'; A.whileWriting = () => { A.whileWriting = () => { A.whileWriting = null; A.diskFull = true; }; };
    await A.send(); A.refuses = false; A.said.length = 0;
    A.sync.stop('signed-out'); A.diskFull = false; await A.owed();
    assert.deepEqual([A.kept().length, A.said.length], [1199, 0], 'the old shop is not told "kept now"');
    assert.equal(A.sync.refusedOne(), false, 'and the next shop starts clean');
  }
  const boot = fs.readFileSync(path.join(ROOT, 'renderer/app-boot.js'), 'utf8'), upd = fs.readFileSync(path.join(ROOT, 'renderer/update-ui.js'), 'utf8');
  assert.match(boot, /'pagehide', \(\) => \{[^}]*flushSave\(\)[\s\S]{0,120}sendOwed\(\)/);
  assert.match(boot, /'pageshow', \(\) => \{[^\n]*shownAgain\(\)/);
  assert.match(upd, /'flushSave'\);[\s\S]*withTimeout\(KhaytCloudSync\.writeOwed\(\), 10_000[\s\S]*installUpdate/);
});

test('more own edits replaced in one merge than one file holds: every one is kept, none only counted', async () => {
  for (const full of [false, true]) {
    now = START_MS;
    const many = { ...BOOK, printLog: Array.from({ length: 1200 }, (_, i) => ({ ...BOOK.printLog[0], id: 'J' + i, project: 'Sign ' + i })) };
    const server = cloud(), A = computer(server, many), B = computer(server, many);
    assert.equal((await A.send()).ok, true); await B.pull(); await B.send();
    now += 60000; for (const o of A.book.printLog) o.notes = 'mine'; A.stamp();
    for (const n of ['one', 'two']) { now += 60000; for (const o of B.book.printLog) o.notes = n; B.stamp(); }
    await B.send();
    A.diskFull = full; await A.send();
    if (full) { assert.equal(A.kept().length, 0); A.diskFull = false; await A.owed(); }
    const kept = A.kept();
    assert.equal(new Set(kept.map((l) => l.recordId)).size, 1200, `disk full first: ${full}`);
    assert.equal(kept.length, 1200, 'each once');
    assert.ok(A.book.printLog.every((o) => o.notes === 'two'));
  }
});
