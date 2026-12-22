'use strict';
/**
 * Stock ledger Phase 0.2, the carry-along (item 14, build plan §2 / §4.2): every app KEEPS
 * `stockMoves` and `stockSuperseded` without reading them, so a book holding ledger records
 * survives a load, a save, a full push to another device and back, and a whole-store merge.
 * Nothing writes a record yet (Phase 1); this ships first (release gate A) so that no device
 * that will see a record can drop it.
 *
 * The Mac's half (no tombstone on a save, a phone's records accepted, their tombstones
 * dropped, staleWrites skipping them) is StockLedgerCarryTests.swift.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ENGINE = path.join(__dirname, '..', 'lib', 'sync.js');
/** Each device its own engine: the save index is module state. */
function engine() { delete require.cache[require.resolve(ENGINE)]; return require(ENGINE); }
require('../lib/store-validate.js');
const V = global.KhaytStoreValidate;
const inbox = require('../lib/cloud-inbox.js');
const L = require('../lib/stock-ledger.js');

const LEDGER = ['stockMoves', 'stockSuperseded'];
const by = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ctx = (n) => ({ by, n, localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' });

/** A book with real ledger records: a weigh-in, a finish, and a superseded stub. */
function ledgerBook() {
  let b = { printLog: [], clients: [], inventory: [{ id: 'S1', weight: 1000 }], stockMoves: [], stockSuperseded: [], tombstones: [] };
  const put = (w) => { b.stockMoves.push(w.record); };
  put(L.checkpoint(b, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(1)));
  put(L.jobFinish(b, { jobId: 'J1', draws: [{ spoolId: 'S1', grams: 25 }] }, ctx(2)));
  b.stockSuperseded.push({ id: 'job|J0|finish|1|' + by + '|9', of: 'job|J0|finish|1', by, n: 9, fp: 'a'.repeat(64) });
  return b;
}
const ids = (rows) => (rows || []).map((r) => r.id).sort();

test('the three renderer lists and the validator all carry both ledger collections', () => {
  for (const c of LEDGER) assert.ok(V.ARRAY_COLLECTIONS.includes(c), c + ' missing from ARRAY_COLLECTIONS');
  const state = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-state.js'), 'utf8');
  const collect = state.match(/function collectStoreCollections\(\)\s*\{[\s\S]*?\n\}/)[0];
  const restore = state.match(/function applyStoreFromSnapshot\([\s\S]*?\n\}/)[0];
  for (const c of LEDGER) {
    assert.match(collect, new RegExp('\\b' + c + '\\b'), c + ' is not saved');
    assert.match(restore, new RegExp('if \\(store\\.' + c + '\\)'), c + ' is not restored');
  }
});

test('a load keeps every ledger record, and only objects', () => {
  const b = ledgerBook();
  b.stockMoves.push('junk', null, 7);
  const out = V.normalizeStoreSnapshot(JSON.parse(JSON.stringify(b))).normalized;
  assert.deepEqual(ids(out.stockMoves), ids(ledgerBook().stockMoves));
  assert.deepEqual(ids(out.stockSuperseded), ids(ledgerBook().stockSuperseded));
});

test('a save never tombstones a ledger record, even when one goes missing', () => {
  const E = engine();
  const b = ledgerBook();
  E.stampChanges(b);
  for (const r of b.stockMoves) assert.ok(r.rev >= 1, 'a ledger record is stamped like any record, so it syncs');
  // A pre-0.2 device's full push, or a bug, leaves the save without them:
  const after = { ...b, stockMoves: [], stockSuperseded: [], tombstones: [] };
  const summary = E.stampChanges(after);
  assert.deepEqual(after.tombstones, [], 'a tombstone would erase the record on every other device');
  assert.equal(summary.deleted.length, 0);
  // An ordinary record still tombstones, so the exemption is only the ledger's.
  const c = { ...after, clients: [{ id: 'C1', name: 'x' }] };
  E.stampChanges(c);
  const d = { ...c, clients: [], tombstones: [] };
  E.stampChanges(d);
  assert.deepEqual(d.tombstones.map((t) => t.collection), ['clients']);
});

test('the mixed-version full push: a desktop\'s book goes to a Mac and back, and nothing is lost', () => {
  // The desktop saves its book; the Mac takes everything it holds (a full push is every rev'd record).
  const desk = engine(), mac = engine();
  const book = ledgerBook();
  desk.stampChanges(book);
  const up = desk.extractDeltas(book, { rev: 0, ts: '' });
  assert.deepEqual(up.tombstones.filter((t) => LEDGER.includes(t.collection)), []);
  const macBook = { printLog: [], clients: [], inventory: [], tombstones: [] };   // a Mac that has never seen one
  mac.applyDeltas(macBook, up, { appendOnly: inbox.APPEND_ONLY.slice() });
  assert.deepEqual(ids(macBook.stockMoves), ids(book.stockMoves));
  assert.deepEqual(ids(macBook.stockSuperseded), ids(book.stockSuperseded));
  // The Mac's book comes back to a desktop that has dropped its copy (a pre-0.2 save on that host).
  const back = mac.extractDeltas(macBook, { rev: 0, ts: '' });
  const bare = { printLog: [], clients: [], inventory: book.inventory, tombstones: [] };
  desk.applyDeltas(bare, back, { appendOnly: inbox.APPEND_ONLY.slice() });
  assert.deepEqual(ids(bare.stockMoves), ids(book.stockMoves));
  assert.deepEqual(ids(bare.stockSuperseded), ids(book.stockSuperseded));
  // And the records read the same on both: 975 g.
  assert.equal(L.remaining(bare, 'S1'), L.remaining(book, 'S1'));
  assert.equal(L.remaining(bare, 'S1'), 9750);
});

test('a whole-store merge adds ledger records, keeps the ones the server lacks, and never overwrites one', () => {
  const E = engine();
  global.KhaytSync = E;
  const server = ledgerBook();
  E.stampChanges(server);
  const local = { printLog: [], clients: [], inventory: [], tombstones: [] };
  inbox.merge(local, server);
  assert.deepEqual(ids(local.stockMoves), ids(server.stockMoves));
  // A server that lacks them (written by a pre-0.2 device): the local copy stays.
  inbox.merge(local, { printLog: [], clients: [], inventory: [], tombstones: [] });
  assert.deepEqual(ids(local.stockMoves), ids(server.stockMoves));
  // The same id with other content at a higher rev: append-only keeps what is held (the winner is 0.3).
  const held = JSON.stringify(local.stockMoves.find((r) => r.id === 'job|J1|finish|1'));
  const other = JSON.parse(JSON.stringify(server));
  const f = other.stockMoves.find((r) => r.id === 'job|J1|finish|1');
  f.draws = [{ spoolId: 'S1', dg: -999 }]; f.rev = 50;
  inbox.merge(local, other);
  assert.equal(JSON.stringify(local.stockMoves.find((r) => r.id === 'job|J1|finish|1')), held);
});

// #3189 review 1: a 0.2 device must not DELETE a ledger record it receives. An incoming ledger
// tombstone is ignored everywhere: not applied, not recorded (so it refuses no re-add), not sent on.
test('an incoming ledger tombstone is ignored: inbox.merge keeps the record, and a re-add still applies', () => {
  const local = ledgerBook();
  const held = ids(local.stockMoves);
  const tomb = { collection: 'stockMoves', id: 'job|J1|finish|1', rev: 9, deletedAt: '2026-12-09T12:00:00.000Z' };
  const stub = { collection: 'stockSuperseded', id: local.stockSuperseded[0].id, rev: 9, deletedAt: '2026-12-09T12:00:00.000Z' };
  const server = { printLog: [], clients: [], inventory: [], tombstones: [tomb, stub] };
  inbox.merge(local, server);
  assert.deepEqual(ids(local.stockMoves), held, 'a server tombstone erased a ledger record');
  assert.equal(local.stockSuperseded.length, 1, 'a server tombstone erased a superseded stub');
  assert.equal((local.tombstones || []).filter((t) => LEDGER.includes(t.collection)).length, 0,
    'a ledger tombstone was recorded, so it would refuse a re-add and be passed on');
  // A device that lost the record and gets it back: the re-add applies.
  const lost = ledgerBook();
  const back = lost.stockMoves.find((r) => r.id === 'job|J1|finish|1');
  lost.stockMoves = lost.stockMoves.filter((r) => r.id !== 'job|J1|finish|1');
  inbox.merge(lost, { printLog: [], clients: [], inventory: [], tombstones: [tomb] });
  inbox.merge(lost, { printLog: [], clients: [], inventory: [], stockMoves: [back], tombstones: [] });
  assert.ok(lost.stockMoves.some((r) => r.id === 'job|J1|finish|1'), 'the re-add was refused');
});

test('applyDeltas ignores a ledger tombstone, even one this book already holds; an ordinary one still deletes', () => {
  const S = engine();
  const book = ledgerBook();
  book.clients = [{ id: 'C1', rev: 1 }];
  // A ledger tombstone already in the book (an older app wrote it): it refuses no record.
  book.tombstones = [{ collection: 'stockMoves', id: 'checkpoint|S9|w9', rev: 3 }];
  const r = S.applyDeltas(book, {
    deltas: [{ collection: 'stockMoves', record: { id: 'checkpoint|S9|w9', kind: 'checkpoint', rev: 1 } }],
    tombstones: [{ collection: 'stockMoves', id: 'job|J1|finish|1', rev: 9 }, { collection: 'clients', id: 'C1', rev: 2 }],
  });
  assert.ok(book.stockMoves.some((m) => m.id === 'job|J1|finish|1'), 'a ledger tombstone removed a record');
  assert.ok(book.stockMoves.some((m) => m.id === 'checkpoint|S9|w9'), 'a held ledger tombstone refused a record');
  assert.equal(book.clients.length, 0, 'an ordinary tombstone must still delete');
  assert.equal(r.removed, 1);
});

test('the outbox neither sends a ledger tombstone nor holds a ledger record back for one', () => {
  const O = require('../lib/cloud-outbox.js');
  const send = O.changesToSend || (global.KhaytCloudOutbox && global.KhaytCloudOutbox.changesToSend);
  assert.equal(typeof send, 'function');
  const local = ledgerBook();
  local.tombstones = [{ collection: 'stockMoves', id: 'checkpoint|S9|w9', rev: 3 }, { collection: 'clients', id: 'C9', rev: 2 }];
  const server = { stockMoves: [], stockSuperseded: [],
    tombstones: [{ collection: 'stockMoves', id: 'job|J1|finish|1', rev: 9 }] };
  const out = send(local, server);
  assert.deepEqual(out.tombstones.map((t) => t.collection), ['clients'], 'a ledger tombstone was sent on');
  assert.ok(out.deltas.some((d) => d.collection === 'stockMoves' && d.record.id === 'job|J1|finish|1'),
    'a server ledger tombstone held a record back');
});

test('sync exports the never-deleted list the Mac mirrors', () => {
  assert.deepEqual([...engine().NEVER_DELETED], LEDGER);
  const swift = fs.readFileSync(path.join(__dirname, '..', 'mac', 'KhaytCore', 'Sources', 'KhaytCore', 'StoreWriter.swift'), 'utf8');
  assert.match(swift, /neverDeleted: Set<String> = \["stockMoves", "stockSuperseded"\]/);
});
