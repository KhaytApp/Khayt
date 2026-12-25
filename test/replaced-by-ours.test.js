'use strict';
/**
 * A payment recorded on a phone, replaced by this computer's newer copy (Dec 24 2026): the copy that wins
 * does not change, but it is said, once, with the amount, and the other copy is kept (lib/sync.js
 * replacedByOurs; renderer/cloud-sync.js pullMerge; renderer/settings.js reportReplacedByOurs).
 */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const S = require('../lib/sync.js');
const Inbox = require('../lib/cloud-inbox.js');
const Money = require('../lib/order-money.js');
const sync = require('../renderer/cloud-sync.js');
const V = require('../scripts/write-replaced-by-ours-vectors.js');

const clone = (o) => JSON.parse(JSON.stringify(o));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const StoreDeltas = require('../lib/lan-store-deltas.js');
const Losses = require('../lib/sync-losses.js');
const T1 = '2026-12-24T08:00:00.000Z', T2 = '2026-12-24T09:00:00.000Z', T3 = '2026-12-24T10:00:00.000Z';
const job = (rev, at, x) => ({ id: 'J1', project: 'Desk sign', rev, updatedAt: at, status: 'pending', price: 100, paidAmount: 0, timestamp: 1, ...x });
const PAID = { paidAmount: 40, paidAt: '2026-12-24', paymentMethod: 'cash', paymentLog: [{ at: '2026-12-24', amount: 40, method: 'cash' }] };
const book = (j) => ({ printLog: [clone(j)], tombstones: [], settings: {} });

beforeEach(() => { sync.stop(); S._resetIndex(); });

/** The app's own order: the book at 7 is agreed with the cloud, then saved here until it is `mine`. */
function agreedAt7(mine) { S.seedIndex(book(job(7, T1))); S.markSynced(book(job(7, T1))); S.markKnown('printLog', [mine]); }
const lost = (r) => r.conflicts.filter((c) => c.kind === 'ours_over_incoming');

test('the vectors are the rule\'s own answers', () => {
  assert.equal(fs.readFileSync(V.OUT, 'utf8'), V.text());
});

test('stated by hand: what is asked about, and what is not', () => {
  const by = new Map(JSON.parse(fs.readFileSync(V.OUT, 'utf8')).cases.map((c) => [c.name, c.expect]));
  const amounts = (n) => { assert.ok(by.has(n), n); const e = by.get(n); return e && e.money.map((m) => `${m.type} ${m.amount}`); };
  assert.deepEqual(amounts('version 9 against the phone\'s 8 with a payment'), ['payment 40']);
  assert.deepEqual(amounts('both version 8, ours saved later'), ['payment 40']);
  assert.deepEqual(amounts('an edit from another computer, no money in it'), []);
  assert.equal(amounts('an ordinary old copy: the version both sides agreed on'), null);
  assert.equal(amounts('a copy this book held itself'), null);
  assert.equal(amounts('cleared here with a reversal, agreed version not known'), null);
  assert.deepEqual(amounts('cleared by 4.14 (the row is gone), agreed version not known: asked'), ['payment 40']);
  assert.equal(amounts('cleared by 4.14, on top of the very version that held it'), null);
  assert.deepEqual(amounts('two equal payments against one'), ['payment 40']);
  assert.deepEqual(amounts('the same payment on both sides, in another place in the list'), []);
  assert.deepEqual(amounts('one payment above the bill is one payment'), ['payment 150']);
  assert.deepEqual(amounts('a price cut there moved money it already held: no new payment'), []);
  assert.deepEqual(amounts('a refund after a void'), ['refund 60']);
  assert.deepEqual(amounts('another copy held under the very version agreed on: theirs is somebody else\'s edit'), ['payment 40']);
  assert.equal(amounts('the version agreed on, and nobody knows what was held under it: the ordinary old copy'), null);
});

test('stated by hand: a job deleted here, and a phone on the shop\'s Wi-Fi', () => {
  const v = JSON.parse(fs.readFileSync(V.OUT, 'utf8'));
  const said = (rows) => rows.map((c) => (Array.isArray(c.expect) ? c.expect.flatMap((x) => x.money) : c.expect && c.expect.money)).map((m) => m && m.map((x) => x.amount));
  assert.deepEqual(said(v.deleted), [[40], [40], null, null, [40], null, [], []]);
  assert.deepEqual(said(v.wifi), [[40], [], [], [], []]);
});

test('8 saved and sent, 9 not sent yet, and a phone still on 7 sent its own 8: named (M1)', () => {
  const b = book(job(7, T1));
  S.seedIndex(b); S.markSynced(b);
  b.printLog[0].status = 'printing'; S.stampChanges(b); S.markSynced(b);
  b.printLog[0].status = 'done'; S.stampChanges(b);
  assert.equal(b.printLog[0].rev, 9);
  const [c] = lost(Inbox.merge(b, book(job(8, T2, PAID)), {}));
  assert.equal(c.money[0].amount, 40);
  assert.equal(b.printLog[0].paidAmount, 0);
});

test('the same content saved at two times is one copy: an edit on top of it loses nothing', () => {
  const b = book(job(1, T1));
  S.seedIndex(b); S.markSynced(b);
  const theirs = book(job(1, T2));   // two computers gave an old record its first version themselves
  Inbox.merge(b, theirs, {});
  b.printLog[0].status = 'printing'; S.stampChanges(b);
  assert.deepEqual(lost(Inbox.merge(b, theirs, {})), []);
});

test('after Restore the index knows nothing of the replaced book (M2)', () => {
  const taken = book(job(6, T2, PAID));
  S.seedIndex(taken); S.markSynced(taken);
  const b = book(job(5, T1));
  S.seedIndex(b, undefined, { fresh: true });
  for (const status of ['printing', 'done']) { b.printLog[0].status = status; S.stampChanges(b); }
  assert.equal(b.printLog[0].rev, 7);
  assert.equal(lost(Inbox.merge(b, book(job(6, T2, PAID)), {}))[0].money[0].amount, 40);
  assert.match(read('renderer/app-state.js'), /seedIndex\(collectStoreCollections\(\), undefined, \{ fresh: true \}\)/);
});

test('deleted here after two saves: said as deleted here, with the payment, and the cloud\'s own old copy is not (L1)', () => {
  const del = () => {
    S._resetIndex();
    const b = book(job(7, T1));
    S.seedIndex(b); S.markSynced(b);
    for (const status of ['printing', 'done']) { b.printLog[0].status = status; S.stampChanges(b); }
    b.printLog = []; S.stampChanges(b);
    assert.equal(b.tombstones[0].rev, 9);
    return b;
  };
  let b = del();
  const r = Inbox.merge(b, book(job(8, T2, PAID)), {});
  const [c] = r.conflicts;
  assert.equal(c.kind, 'delete_over_edit');
  assert.equal(c.deletedHere, true);
  assert.equal(c.money[0].amount, 40);
  assert.deepEqual(b.printLog, []);
  assert.equal(S.summarizeDiscardedEdits(r.conflicts).count, 0, 'not also "deleted on another device"');
  b = del();
  assert.deepEqual(Inbox.merge(b, book(job(7, T1)), {}).conflicts, []);
  // The cloud knows of the delete and this process did not make it: the old text stands.
  S._resetIndex();
  const away = { printLog: [], settings: {}, tombstones: [{ id: 'J1', collection: 'printLog', rev: 7, deletedAt: T1 }] };
  const r2 = Inbox.merge(clone(away), { ...clone(away), printLog: [job(8, T2, PAID)] }, {});
  assert.equal(r2.conflicts[0].deletedHere, undefined);
  assert.equal(S.summarizeDiscardedEdits(r2.conflicts).count, 1);
});

test('the kept file says whose copy it holds (L4)', () => {
  const mine = job(9, T3, { status: 'printing' });
  agreedAt7(mine);
  const local = book(mine);
  const r = Inbox.merge(local, book(job(8, T2, PAID)), {});
  assert.equal(Losses.cleanLosses(S.lossesFromConflicts(r.conflicts, local))[0].side, 'incoming');
  assert.equal('side' in Losses.cleanLosses([{ kind: 'replaced', side: 'x', collection: 'printLog', recordId: 'J1', record: { id: 'J1' } }])[0], false);
});

test('a phone on the Wi-Fi with an older copy: the payment is kept and handed to the window (L3)', () => {
  const b = book(job(9, T3, { status: 'printing' }));
  const push = { deltas: [{ collection: 'printLog', baseRev: 7, record: job(8, T2, PAID) }], tombstones: [] };
  const f = StoreDeltas.fold(b, clone(push), { now: T3 });
  assert.equal(f.store.printLog[0].paidAmount, 0);
  assert.equal(f.replaced[0].money[0].amount, 40);
  const [l] = f.losses.filter((x) => x.side === 'incoming');
  assert.equal(l.record.paidAmount, 40);
  assert.equal(l.replacedBy.rev, 9);
  // Taken, then sent again after this computer edited the job: nothing was lost.
  const b2 = book(job(7, T1));
  StoreDeltas.fold(b2, clone(push), { now: T3 });
  Object.assign(b2.printLog[0], { status: 'printing', rev: 9, updatedAt: T3 });
  assert.deepEqual(StoreDeltas.fold(b2, clone(push), { now: T3 }).replaced, []);
  assert.match(read('lib/lan-server.js'), /replaced: folded\.replaced\.map/);
  assert.match(read('renderer/app-boot.js'), /reportReplacedOverWifi\(payload && payload\.replaced\)/);
});

test('9 beats the phone\'s 8: the job is unchanged, the payment is not added, and it is named', () => {
  const mine = job(9, T3, { status: 'printing' });
  agreedAt7(mine);
  const local = book(mine);
  const r = Inbox.merge(local, book(job(8, T2, PAID)), {});
  assert.deepEqual(local.printLog, [mine]);
  const [c] = lost(r);
  assert.equal(c.money[0].amount, 40);
  const [l] = S.lossesFromConflicts(r.conflicts, local);
  assert.equal(l.kind, 'replaced');
  assert.equal(l.record.paidAmount, 40);
  assert.equal(l.replacedBy.rev, 9);
});

test('a tie: said by the side whose copy won, whether or not ties are stamped, and under one key until this book is sent', () => {
  for (const stampTies of [false, true]) {
    S._resetIndex();
    const mine = job(8, T3, { status: 'printing' });
    agreedAt7(mine);
    const local = book(mine);
    const [first] = lost(Inbox.merge(local, book(job(8, T2, PAID)), { stampTies }));
    assert.equal(first.money[0].amount, 40, `stampTies ${stampTies}`);
    assert.equal(local.printLog[0].paidAmount, 0);
    // The cloud still holds it: found again, so a copy that could not be kept stays held back; the host says a key once.
    if (stampTies) assert.deepEqual(lost(Inbox.merge(local, book(job(8, T2, PAID)), { stampTies })).map((c) => c.key), [first.key]);
  }
  // Theirs saved later wins, as before: this book's own edit is the one reported.
  S._resetIndex();
  const mine = job(8, T2, { status: 'printing' });
  agreedAt7(mine);
  const r = Inbox.merge(book(mine), book(job(8, T3, PAID)), {});
  assert.deepEqual(r.conflicts.map((c) => c.kind), ['tie_over_local_edit']);
});

test('an edit made during a send reads as agreed: the cloud\'s different copy under that version is still named', () => {
  // A send notes the book as it is AFTER the send.
  const mine = job(9, T3, { status: 'printing' });
  S.seedIndex(book(mine)); S.markSynced(book(mine));
  assert.equal(lost(Inbox.merge(book(mine), book(job(9, T2, PAID)), {})).length, 1);
  assert.equal(lost(Inbox.merge(book(mine), book(job(9, T2, PAID)), { baseRevs: { 'printLog:J1': 7 } })).length, 1);
});

test('a copy this book once held says nothing: our own send whose answer was lost, a phone\'s edit taken over Wi-Fi', () => {
  S.seedIndex(book(job(7, T1))); S.markSynced(book(job(7, T1)));
  const held = job(8, T2, PAID);
  S.markKnown('printLog', [held]);
  const b = book(Object.assign(clone(held), { status: 'printing' }));
  S.stampChanges(b);
  assert.equal(b.printLog[0].rev, 9);
  assert.equal(lost(Inbox.merge(b, book(held), { baseRevs: { 'printLog:J1': 7 } })).length, 0);
});

test('folding the server\'s own chain says nothing', () => {
  agreedAt7(job(9, T3, { status: 'printing' }));
  const r = S.applyDeltas(book(job(9, T3, { status: 'printing' })), { deltas: [{ collection: 'printLog', record: job(8, T2, PAID) }] }, {});
  assert.deepEqual(r.conflicts, []);
});

test('deleted here with a payment on it: only money it did not have here is named (S1)', () => {
  const had = job(7, T1, PAID);
  const drop = (rev) => { S.seedIndex(book(had), undefined, { fresh: true }); S.markSynced(book(had)); const b = { printLog: [], settings: {}, tombstones: [] }; S.stampChanges(b); assert.equal(b.tombstones[0].rev, rev); return b; };
  // Another device changed its note: the shop had seen the 40 when it deleted the job.
  let r = Inbox.merge(drop(7), book(job(8, T2, { ...PAID, notes: 'call' })), {});
  assert.deepEqual(r.conflicts.map((c) => [c.deletedHere, c.money]), [[true, []]]);
  // Another payment of 40 beside it is news.
  const two = { paidAmount: 80, paymentLog: [...PAID.paymentLog, { at: '2026-12-25', amount: 40, method: 'cash' }] };
  r = Inbox.merge(drop(7), book(job(8, T2, { ...PAID, ...two })), {});
  assert.equal(r.conflicts[0].money.reduce((s, m) => s + m.amount, 0), 40);
});

/** This computer's own edit at 8, another device's at 10 with a payment, and a third one's delete at 9, in one pull. */
function threeWay(theirs = PAID, own = { status: 'printing' }) {
  const mine = job(8, T2, own);
  agreedAt7(mine);
  const b = book(mine);
  const pulled = { ...book(job(10, T3, theirs)), tombstones: [{ id: 'J1', collection: 'printLog', rev: 9, deletedAt: T3 }] };
  return { b, pulled };
}

test('our edit, another device\'s payment and a third one\'s delete in one merge: both copies kept, the payment named', () => {
  let { b, pulled } = threeWay();
  let r = Inbox.merge(b, pulled, {});
  assert.deepEqual(b.printLog, []);
  let losses = S.lossesFromConflicts(r.conflicts, b);
  assert.deepEqual(losses.map((l) => [l.kind, l.record.status, l.record.paidAmount]), [['replaced', 'printing', 0], ['edit_refused', 'pending', 40]]);
  assert.equal(Losses.cleanLosses(losses).length, 2);
  let said = S.summarizeReplacedByOurs(r.conflicts);
  assert.deepEqual(said.map((x) => [x.away, x.deleted, x.money.map((m) => m.amount)]), [[true, false, [40]]]);
  assert.equal(S.summarizeDiscardedEdits(r.conflicts).count, 0, 'not said a second time without the money');
  assert.equal(S.summarizeOverwrittenEdits(r.conflicts).count, 1, 'our own edit, as before');
  // Money ours held too is no news; the copy is kept all the same, and the old notice says it.
  S._resetIndex();
  ({ b, pulled } = threeWay({ ...PAID, notes: 'call' }, { ...PAID, status: 'printing' }));
  r = Inbox.merge(b, pulled, {});
  losses = S.lossesFromConflicts(r.conflicts, b);
  assert.equal(losses.length, 2);
  assert.deepEqual(S.summarizeReplacedByOurs(r.conflicts), []);
  assert.equal(S.summarizeDiscardedEdits(r.conflicts).count, 1);
  // No edit of our own: one copy, theirs, with its payment.
  S._resetIndex(); agreedAt7(job(7, T1));
  b = book(job(7, T1));
  r = Inbox.merge(b, threeWay().pulled, {});
  assert.deepEqual(S.lossesFromConflicts(r.conflicts, b).map((l) => l.record.paidAmount), [40]);
  assert.equal(S.summarizeReplacedByOurs(r.conflicts).length, 1);
});

test('that copy could not be kept: the cloud goes on holding it, and the delete stays', async () => {
  const { b, pulled } = threeWay();
  let state = b, first = true, ok = false;
  const sent = [], said = [];
  sync.configure({ debounceMs: 5, buildSnapshot: () => clone(state), applySnapshot: (s) => { state = clone(s); }, save() {},
    pull: async () => ({ ok: true, rev: 10, store: clone(pulled), baseRevs: { 'printLog:J1': 7 } }),
    push: async (snap) => { if (first) { first = false; return { ok: true, conflict: true }; } sent.push(clone(snap)); return { ok: true, rev: 11 }; },
    keepLosses: async (l) => { if (!ok) throw new Error('disk full'); return { ok: true, kept: l.length, more: 0 }; }, onConflicts: (c) => said.push(...clone(c)) });
  await sync.syncNow();
  assert.deepEqual([sent[0].printLog.map((x) => x.paidAmount), sent[0].tombstones.length, sync.status()], [[40], 1, 'held']);
  ok = true;
  await sync.syncNow();
  assert.deepEqual([sent[1].printLog, sent[1].tombstones.length, sync.status()], [[], 1, 'synced']);
  assert.equal(said.filter((c) => c.deletedAway).length, 1, 'said once');
});

/** The controller with a send that is refused `refusals` times after the pull. */
function shop({ gone = false, refusals = 0, keep = async (l) => ({ ok: true, kept: l.length, more: 0 }), told } = {}) {
  const mine = job(9, T3, { status: 'printing' });
  agreedAt7(mine);
  let state = gone ? { printLog: [], settings: {}, tombstones: [{ id: 'J1', collection: 'printLog', rev: 9, deletedAt: T3 }] } : book(mine), first = true, left = refusals;
  const seen = { kept: [], said: [], sent: [] };
  const deps = {
    debounceMs: 5, buildSnapshot: () => clone(state), applySnapshot: (s) => { state = clone(s); }, save() {},
    pull: async () => ({ ok: true, rev: 8, store: book(job(8, T2, PAID)), baseRevs: { 'printLog:J1': 7 } }),
    push: async (snap) => { seen.sent.push(clone(snap)); if (first) { first = false; return { ok: true, conflict: true }; } if (left-- > 0) { first = true; return { ok: false, error: 'refused', status: 413 }; } return { ok: true, rev: 9 }; },
    keepLosses: async (l) => { seen.kept.push(...clone(l)); return keep(l); },
    onConflicts: (c) => seen.said.push(...clone(c)),
    told,
  };
  sync.configure(deps);
  return { seen, state: () => state };
}

test('said and kept once, though the send is refused and tried again', async () => {
  const s = shop({ refusals: 2 });
  for (let i = 0; i < 3; i++) await sync.syncNow();
  assert.equal(s.seen.kept.length, 1);
  assert.equal(s.seen.said.filter((c) => c.kind === 'ours_over_incoming').length, 1);
  assert.equal(s.seen.said[0].kept, true);
  assert.equal(s.state().printLog[0].paidAmount, 0, 'never added');
});

test('a copy that cannot be kept is not replaced in the cloud: said once, tried again, then sent (L2)', async () => {
  for (const refuses of [async () => { throw new Error('disk full'); }, async () => ({ ok: false }), async (l) => ({ ok: true, kept: 0, more: l.length, rows: [] })]) {
    const keys = [];
    const told = { has: (k) => keys.includes(k), add: (k) => keys.push(...k) };
    let ok = false;
    const s = shop({ told, keep: async (l) => (ok ? { ok: true, kept: l.length, more: 0, rows: l.map((x) => x.collection + ':' + x.recordId) } : refuses(l)) });
    assert.equal((await sync.syncNow()).ok, true);
    assert.equal(s.seen.sent.at(-1).printLog[0].rev, 8, 'the cloud keeps the phone\'s copy');
    assert.equal(s.seen.sent.at(-1).printLog[0].paidAmount, 40);
    assert.equal(s.state().printLog[0].rev, 9, 'this book is untouched');
    assert.equal(s.seen.said[0].heldBack, true);
    assert.equal(sync.status(), 'held', 'not "synced" while something could not be sent (S2)');
    assert.deepEqual(sync.heldRecords().map((h) => [h.collection, h.id, h.record.paidAmount]), [['printLog', 'J1', 40]]);
    assert.deepEqual(keys, []);
    await sync.syncNow();
    assert.equal(s.seen.sent.at(-1).printLog[0].rev, 8, 'still waiting');
    ok = true;
    await sync.syncNow();
    assert.equal(s.seen.sent.at(-1).printLog[0].rev, 9);
    assert.equal(s.seen.said.length, 1, 'said once');
    assert.equal(keys.length, 1);
    assert.equal(sync.status(), 'synced');
    assert.deepEqual(sync.heldRecords(), []);
    sync.stop(); S._resetIndex();
  }
});

test('a deletion waits the same way: the cloud keeps the job until the payment\'s copy is here', async () => {
  let ok = false;
  const s = shop({ keep: async (l) => { if (!ok) throw new Error('disk full'); return { ok: true, kept: l.length, more: 0 }; }, gone: true });
  await sync.syncNow();
  assert.equal(s.seen.sent.at(-1).printLog[0].paidAmount, 40);
  assert.deepEqual(s.seen.sent.at(-1).tombstones, []);
  assert.equal(s.state().tombstones.length, 1);
  ok = true;
  await sync.syncNow();
  assert.deepEqual(s.seen.sent.at(-1).printLog, []);
  assert.equal(s.seen.sent.at(-1).tombstones.length, 1);
});

/** renderer/settings.js reportReplacedByOurs, on its own. */
function notices(conflicts, extra = {}) {
  const src = read('renderer/settings.js');
  const from = src.indexOf('function reportReplacedByOurs(');
  const out = [];
  const words = Object.fromEntries([...read('renderer/locales/en.js').matchAll(/^\s*("sync\.[a-z_]+"): (".*"),$/gm)].map((m) => [JSON.parse(m[1]), JSON.parse(m[2])]));
  const ctx = { KhaytSync: S, settings: { currency: 'SAR' }, console: { warn() {} }, toast: (m, k, ms, o) => out.push({ m, o }),
    t: (k, v) => String(words[k]).replace(/\{(\w+)\}/g, (_, n) => v[n]),
    orderCurrency: (o) => Money.orderCurrency(o, { settings: { currency: 'SAR' }, clients: [] }),
    fmtMoneyIn: (n, c) => `${c} ${n}`, ...extra };
  vm.runInNewContext('const REPLACED_MONEY_ONE_BY_ONE = 3;' + src.slice(from, src.indexOf('\n}\n', from) + 2) + '\nreportReplacedByOurs(C)', Object.assign(ctx, { C: conflicts }));
  return out;
}

const c = (id, x, money, more) => ({ kind: 'ours_over_incoming', collection: 'printLog', id, key: id, money, discarded: job(8, T2, { id, ...x }), ...more });
const pay = (amount) => ({ type: 'payment', amount });

test('the notice: one a payment, in the job\'s own currency, on screen until closed', () => {
  const out = notices([c('A', { currency: 'USD' }, [pay(40), { type: 'refund', amount: 5 }])]);
  assert.equal(out[0].m, 'A payment of USD 40 on “Desk sign” was recorded on another device, but this computer\'s newer copy replaced it. Check the job, and enter the payment again if it\'s missing.');
  assert.match(out[1].m, /^A refund of USD 5 on “Desk sign”/);
  assert.equal(out[0].o.sticky, true);
  assert.deepEqual(notices([c('A', {}, [])]).map((x) => x.m), ['A change to “Desk sign” from another device was replaced by this computer\'s newer copy.']);
  assert.deepEqual(notices([c('A', {}, []), c('B', {}, [])]).map((x) => x.m), ['2 changes from another device were replaced by this computer\'s newer copies.']);
});

test('three payments get a notice each; more are one, with the number and the first three jobs (L5)', () => {
  assert.equal(notices(['A', 'B', 'C'].map((n) => c(n, { project: n }, [pay(1)]))).length, 3);
  const four = notices(['A', 'B', 'C', 'D'].map((n) => c(n, { project: n }, [pay(1)])));
  assert.equal(four.length, 1);
  assert.match(four[0].m, /^4 payments or refunds .*: “A”, “B”, “C” and 1 more\. Check these jobs/);
  assert.equal(four[0].o.sticky, true);
  assert.match(notices([c('A', {}, [1, 2, 3, 4].map(pay))])[0].m, /^4 payments .*: “Desk sign”\. Check/);
});

test('payments on jobs deleted here are counted apart from those on jobs still here', () => {
  const gone = { kind: 'delete_over_edit', deletedHere: true };
  const names = ['A', 'B', 'C', 'D'];
  const both = notices(names.map((n) => c(n, { project: n }, [pay(1)])).concat(names.map((n) => c('x' + n, { project: 'x' + n }, [pay(1)], gone))));
  assert.equal(both.length, 2);
  assert.match(both[0].m, /^4 payments .*“A”, “B”, “C” and 1 more\. Check these jobs/);
  assert.equal(both[1].m, '4 payments or refunds recorded on another device were on jobs you deleted here: “xA”, “xB”, “xC” and 1 more. Check whether you still owe these customers anything.');
  assert.equal(both[1].o.sticky, true);
  // And apart from those on jobs another device deleted.
  const away = { kind: 'delete_over_edit', discardedSide: 'incoming', deletedAway: true };
  assert.match(notices([c('A', {}, [pay(40)], away)])[0].m, /^“Desk sign” was deleted on another device, and a payment of SAR 40 recorded on another device went with it\. If you received/);
  assert.match(notices(names.map((n) => c(n, { project: n }, [pay(1)], away)))[0].m, /^4 payments or refunds .* were on jobs since deleted on another device: /);
  // Three of each: a notice each, never "more than three".
  assert.equal(notices(names.slice(1).map((n) => c(n, { project: n }, [pay(1)])).concat(names.slice(1).map((n) => c('x' + n, { project: 'x' + n }, [pay(1)], gone)))).length, 6);
});

test('deleted here, a spool\'s name, and a copy that is still waiting to be kept', () => {
  const gone = { kind: 'delete_over_edit', deletedHere: true };
  assert.match(notices([c('A', {}, [pay(40)], gone)])[0].m, /^“Desk sign” was deleted on this computer, and a payment of SAR 40 recorded on another device went with it\./);
  assert.equal(notices([c('A', {}, [], gone)])[0].m, 'A change to “Desk sign” from another device was dropped, because “Desk sign” was deleted on this computer.');
  const spool = { ...c('SP1', {}, []), collection: 'inventory', discarded: { id: 'SP1', brand: 'Acme', material: 'PLA', rev: 8 } };
  assert.match(notices([spool])[0].m, /“Acme PLA”/);
  assert.match(notices([spool], { _spoolLabel: () => 'Acme PLA red' })[0].m, /“Acme PLA red”/);
  const held = notices([c('A', {}, [], { heldBack: true })]);
  assert.match(held[1].m, /hasn't sent this computer's copy yet\. It will try again\.$/);
});

test('the window wires it: said with the other conflicts, remembered on this device', () => {
  const src = read('renderer/settings.js');
  assert.match(src, /reportOverwrittenEdits\(conflicts\); reportCopiesNotKept\(conflicts\); reportReplacedByOurs\(conflicts\);/);
  assert.match(src, /told: toldReplaced,/);
});

test('the sync status names what could not be sent, in both places it shows (S2)', () => {
  const src = read('renderer/settings.js');
  const from = src.indexOf('function syncHeldText(');
  const text = (held, prefix, extra = {}) => vm.runInNewContext(src.slice(from, src.indexOf('\n}\n', from) + 2) + `\nsyncHeldText(${JSON.stringify(prefix)})`, {
    KhaytSync: S, t: (k, v) => k + JSON.stringify(v), window: { KhaytCloudSync: 1 }, KhaytCloudSync: { heldRecords: () => held }, ...extra });
  const one = { collection: 'printLog', id: 'J1', record: job(8, T2) };
  assert.equal(text([one], 'cloud.status_held'), 'cloud.status_held{"job":"Desk sign"}');
  assert.equal(text([one, one], 'workbench.status.held'), 'workbench.status.held_many{"n":2}');
  assert.equal(text([{ collection: 'inventory', id: 'S1', record: {} }], 'cloud.status_held', { _spoolLabel: () => 'PLA red' }), 'cloud.status_held{"job":"PLA red"}');
  assert.match(src, /if \(s === 'held'\) return syncHeldText\('cloud\.status_held'\)/);
  assert.match(read('renderer/themes/workbench/shell.js'), /case 'held':.*syncHeldText\('workbench\.status\.held'\)/);
});

test('this computer\'s own payment, replaced: vectors, said once with the amount, not when it is entered again', () => {
  const v = JSON.parse(read('test/fixtures/replaced-by-ours-vectors.json'));
  assert.ok(v.taken.length >= 9 && v.still.length >= 4);
  for (const x of v.taken) assert.deepEqual(S.moneyTaken(x.ours, x.theirs), x.expect, x.name);
  for (const x of v.still) {
    const lost = S.moneyTaken(x.ours, { ...x.ours, rev: 7, paidAmount: 0, paymentLog: [] });
    const [left] = S.stillTaken([{ own: true, id: x.ours.id, collection: 'printLog', key: lost.key, money: lost.money, discarded: x.ours }], x.now ? [x.now] : []);
    assert.deepEqual(left ? left.money : null, x.expect, x.name);
  }
  const mine = { kind: 'remote_over_local_edit', own: true };
  const [one] = notices([c('A', { currency: 'USD' }, [pay(40)], mine)]);
  assert.equal(one.m, 'A payment of USD 40 on “Desk sign” was saved on this computer, but it was replaced by a newer copy of the job from another device, without that payment. Check the job before you enter the payment again.');
  assert.equal(one.o.sticky, true);
  assert.match(notices([c('A', {}, [{ type: 'refund', amount: 5 }], mine)])[0].m, /^A refund of SAR 5 .* enter the refund again\.$/);
  const many = notices(['A', 'B', 'C', 'D'].map((n) => c(n, { project: n }, [pay(1)], mine)));
  assert.deepEqual(many.map((x) => x.m), ['4 payments or refunds saved on this computer were replaced by newer copies of the jobs from other devices, without those payments or refunds: “A”, “B”, “C” and 1 more. Check these jobs before you enter anything again.']);
  assert.equal(S.summarizeOverwrittenEdits([c('A', {}, [pay(40)], mine)]).count, 0, 'not said a second time without the amount');
});

test('an older phone over the Wi-Fi, whose higher copy lacks a payment in the book: kept and named', () => {
  for (const rev of [7, 6]) {
    const b = book(job(6, T2, PAID));
    // No handlesStale and no baseRev: the phone is not refused, as before (docs/LAN_API.md).
    const f = StoreDeltas.fold(b, { deltas: [{ collection: 'printLog', record: job(rev, T3, { notes: 'from the phone' }) }], tombstones: [] }, { now: T3 });
    assert.equal(f.store.printLog[0].notes, 'from the phone', `rev ${rev}: the phone's copy stands, as before`);
    const kept = f.losses.filter((l) => l.recordId === 'J1');
    assert.deepEqual(kept.map((l) => [l.kind, l.side, l.record.paidAmount]), [['replaced', undefined, 40]]);
    assert.deepEqual(f.replaced.map((x) => [x.own, x.id, x.money.map((m) => m.amount)]), [[true, 'J1', [40]]]);
  }
  assert.match(read('lib/lan-server.js'), /x\.own \? 'remote_over_local_edit' : 'ours_over_incoming'/);
  assert.match(read('renderer/settings.js'), /KhaytSync\.stillTaken\(fresh, /);
});

test('a machine whose key is masked in the cloud is not a tie: nothing said, nothing left unsent', () => {
  S._resetIndex();
  const here = { id: 'M1', name: 'U1', accessCode: '__enc__real', rev: 4, updatedAt: T2 };
  const there = { ...here, accessCode: '__KHAYT_MASKED__', updatedAt: T1 };
  const b = { machines: [clone(here)], printLog: [], settings: {}, tombstones: [] };
  S.seedIndex(b); S.markSynced(b);
  const r = Inbox.merge(b, { machines: [there], printLog: [], settings: {}, tombstones: [] }, {});
  assert.deepEqual(r.conflicts, []);
  assert.equal(b.machines[0].accessCode, '__enc__real');
  assert.equal(S.syncedRevOf('machines', 'M1'), 4);
  assert.equal(S.unsentTies(b, { machines: [there] }).size, 0);
});
