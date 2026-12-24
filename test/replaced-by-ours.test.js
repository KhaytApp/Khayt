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

test('a tie: said by the side whose copy won, whether or not ties are stamped, and only once when they are', () => {
  for (const stampTies of [false, true]) {
    S._resetIndex();
    const mine = job(8, T3, { status: 'printing' });
    agreedAt7(mine);
    const local = book(mine);
    assert.equal(lost(Inbox.merge(local, book(job(8, T2, PAID)), { stampTies })).length, 1, `stampTies ${stampTies}`);
    assert.equal(local.printLog[0].paidAmount, 0);
    if (stampTies) assert.equal(lost(Inbox.merge(local, book(job(8, T2, PAID)), { stampTies })).length, 0);
  }
  // Theirs saved later wins, as before: this book's own edit is the one reported.
  S._resetIndex();
  const mine = job(8, T2, { status: 'printing' });
  agreedAt7(mine);
  const r = Inbox.merge(book(mine), book(job(8, T3, PAID)), {});
  assert.deepEqual(r.conflicts.map((c) => c.kind), ['tie_over_local_edit']);
});

test('the version the cloud held before is believed over this computer\'s own note', () => {
  // A send notes the book as it is AFTER the send, so an edit made meanwhile reads as agreed.
  const mine = job(9, T3, { status: 'printing' });
  S.seedIndex(book(mine)); S.markSynced(book(mine));
  assert.equal(lost(Inbox.merge(book(mine), book(job(9, T2, PAID)), {})).length, 0);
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

/** The controller with a send that is refused `refusals` times after the pull. */
function shop({ refusals = 0, keep = async (l) => ({ ok: true, kept: l.length, more: 0 }), told } = {}) {
  const mine = job(9, T3, { status: 'printing' });
  agreedAt7(mine);
  let state = book(mine), first = true, left = refusals;
  const seen = { kept: [], said: [] };
  const deps = {
    debounceMs: 5, buildSnapshot: () => clone(state), applySnapshot: (s) => { state = clone(s); }, save() {},
    pull: async () => ({ ok: true, rev: 8, store: book(job(8, T2, PAID)), baseRevs: { 'printLog:J1': 7 } }),
    push: async () => { if (first) { first = false; return { ok: true, conflict: true }; } if (left-- > 0) { first = true; return { ok: false, error: 'refused', status: 413 }; } return { ok: true, rev: 9 }; },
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

test('remembered across a launch only when the other copy was kept', async () => {
  for (const ok of [true, false]) {
    const keys = [];
    const told = { has: (k) => keys.includes(k), add: (k) => keys.push(...k) };
    const s = shop({ told, keep: async () => { if (!ok) throw new Error('disk full'); return { ok: true, kept: 1, more: 0 }; } });
    await sync.syncNow();
    assert.equal(s.seen.said.length, 1);
    assert.equal(keys.length, ok ? 1 : 0);
    sync.stop(); S._resetIndex();
  }
});

/** renderer/settings.js reportReplacedByOurs, on its own. */
function notices(conflicts, extra = {}) {
  const src = read('renderer/settings.js');
  const from = src.indexOf('function reportReplacedByOurs(');
  const out = [];
  const words = Object.fromEntries([...read('renderer/locales/en.js').matchAll(/^\s*("sync\.replaced_[a-z_]+"): (".*"),$/gm)].map((m) => [JSON.parse(m[1]), JSON.parse(m[2])]));
  const ctx = { KhaytSync: S, settings: { currency: 'SAR' }, console: { warn() {} }, toast: (m, k, ms, o) => out.push({ m, o }),
    t: (k, v) => String(words[k]).replace(/\{(\w+)\}/g, (_, n) => v[n]),
    orderCurrency: (o) => Money.orderCurrency(o, { settings: { currency: 'SAR' }, clients: [] }),
    fmtMoneyIn: (n, c) => `${c} ${n}`, ...extra };
  vm.runInNewContext(src.slice(from, src.indexOf('\n}\n', from) + 2) + '\nreportReplacedByOurs(C)', Object.assign(ctx, { C: conflicts }));
  return out;
}

test('the notice: one a payment, in the job\'s own currency, on screen until closed', () => {
  const c = (id, x, money, kept) => ({ kind: 'ours_over_incoming', collection: 'printLog', id, key: id, kept, money, discarded: job(8, T2, { id, ...x }) });
  const out = notices([c('A', { currency: 'USD' }, [{ type: 'payment', amount: 40 }, { type: 'refund', amount: 5 }], true)]);
  assert.equal(out[0].m, 'A payment of USD 40 on Desk sign was recorded on another device, but this computer\'s newer copy replaced it. Check the job, and enter the payment again if it\'s missing.');
  assert.match(out[1].m, /^A refund of USD 5 on Desk sign/);
  assert.equal(out[0].o.sticky, true);
  assert.equal(notices([c('A', {}, [], true)])[0].m, 'A change to Desk sign from another device was replaced by this computer\'s newer copy. The other copy is kept.');
  assert.equal(notices([c('A', {}, [], false)])[0].m, 'A change to Desk sign from another device was replaced by this computer\'s newer copy.');
  assert.equal(notices([c('A', {}, [], true), c('B', {}, [], true)])[0].m, '2 changes from another device were replaced by this computer\'s newer copies. The other copies are kept.');
});

test('the window wires it: said with the other conflicts, remembered on this device', () => {
  const src = read('renderer/settings.js');
  assert.match(src, /reportOverwrittenEdits\(conflicts\); reportReplacedByOurs\(conflicts\);/);
  assert.match(src, /told: toldReplaced,/);
});
