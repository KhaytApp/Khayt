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

test('sync exports the never-deleted list the Mac mirrors', () => {
  assert.deepEqual([...engine().NEVER_DELETED], LEDGER);
  const swift = fs.readFileSync(path.join(__dirname, '..', 'mac', 'KhaytCore', 'Sources', 'KhaytCore', 'StoreWriter.swift'), 'utf8');
  assert.match(swift, /neverDeleted: Set<String> = \["stockMoves", "stockSuperseded"\]/);
});
