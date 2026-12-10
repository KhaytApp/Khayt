#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: the stock ledger's DOORS (Mac audit M3). What a write from another device (a phone's
 * LAN deltas on the Mac; the cloud inbox merge on both) may add to stockMoves and stockSuperseded:
 * lib/stock-ledger.js doorCheck(deltas, { maxRows }) and validateSuperseded(stub).
 *
 * Each case: the incoming deltas (other collections pass untouched), the option, and what doorCheck
 * answered: { ok, keptIds, ledgerRefused } or { ok: false, status: 413, body }.
 *   node scripts/write-stock-ledger-door-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
const SL = require('../lib/stock-ledger.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'stock-ledger-door-vectors.json');
const BY = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';

// A well-formed record of each shape, built by the ledger's own writers where one exists, so the
// vector never pins a shape the writers would not make.
function goodWaste(n) {
  const out = SL.waste({}, { wasteId: 'w' + n, draws: [{ spoolId: 's1', grams: 12.5 }] },
    { by: BY, n, at: '2026-12-09T10:00:00.000Z', localDate: '2026-12-09' });
  if (!out || !out.record) throw new Error('waste writer refused: ' + JSON.stringify(out && out.reason));
  return out.record;
}
const stub = (id, of) => ({ id, of, by: BY, n: 1, fp: 'a'.repeat(64) });
const uuid = (i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
// A checkpoint at COVERS_CAP with UUID-length covered ids: the largest row the writers make.
function fullCheckpoint() {
  const r = { id: SL.ids.checkpoint('s1', uuid(999999)), kind: 'checkpoint', setTo: { spoolId: 's1', dg: 0 },
    covers: Array.from({ length: SL.COVERS_CAP }, (_, i) => ({ id: 'waste|' + uuid(i), fp: 'a'.repeat(64) })),
    after: {}, by: BY, n: 1, at: '2026-12-09T10:00:00.000Z', localDate: '2026-12-09' };
  if (SL.validate(r)) throw new Error('full checkpoint invalid: ' + SL.validate(r));
  return r;
}
const d = (collection, record) => ({ collection, record });

const CASES = [
  { name: 'good_rows_kept', about: 'a valid move and a valid stub are kept; a job row passes untouched',
    deltas: () => [d('stockMoves', goodWaste(1)), d('stockSuperseded', stub('x|' + BY + '|1', 'x')), d('printLog', { id: 'J1', rev: 2 })] },
  { name: 'bad_move_refused_and_named', about: 'a move whose kind does not match its id is refused (kind_mismatch) and named; the rest of the write is kept',
    deltas: () => [d('stockMoves', Object.assign(goodWaste(2), { kind: 'receipt' })), d('stockMoves', goodWaste(3))] },
  { name: 'move_without_id', about: 'a move with no id: refused bad_id, named with id null',
    deltas: () => [d('stockMoves', { kind: 'waste' })] },
  { name: 'not_an_object', about: 'a row that is not an object: refused not_object, id null',
    deltas: () => [d('stockMoves', 'oops'), d('stockSuperseded', [1, 2])] },
  { name: 'stub_without_id', about: 'a stub with no id (its sync key): refused bad_id',
    deltas: () => [d('stockSuperseded', { of: 'x' })] },
  { name: 'stub_without_of', about: 'a stub with an empty `of`: refused bad_of',
    deltas: () => [d('stockSuperseded', { id: 's1', of: '' })] },
  { name: 'full_checkpoint_passes', about: 'a checkpoint at COVERS_CAP (2000) with UUID-length covered ids is a valid row well inside the size cap, on a LAN write',
    deltas: () => [d('stockMoves', fullCheckpoint())], summarise: true },
  { name: 'row_over_the_cap_refuses_a_lan_write', about: 'a LAN write (mode refuse, the default) with one row past DOOR_ROW_BYTES of JSON: the whole write refused, 413 ledger-too-large, nothing kept (never trimmed)',
    deltas: () => [d('stockMoves', goodWaste(4)), d('stockSuperseded', Object.assign(stub('big', 'x'), { pad: 'x'.repeat(SL.DOOR_ROW_BYTES) }))] },
  { name: 'too_many_rows_refuses_the_write', about: 'more rows in one collection than the cap (maxRows 3 here; the default is 50,000): 413, nothing kept',
    maxRows: 3, deltas: () => [1, 2, 3, 4].map((i) => d('stockSuperseded', stub('s' + i, 'x'))) },
  { name: 'cloud_pull_has_no_row_count', about: 'the cloud pull (mode quarantine, the whole book every round): no row count; any count is judged row by row',
    mode: 'quarantine', maxRows: 3, deltas: () => [1, 2, 3, 4].map((i) => d('stockSuperseded', stub('s' + i, 'x'))) },
  { name: 'cloud_pull_quarantines_an_oversized_row', about: 'the cloud pull never refuses the round (it would refuse every round for ever): an oversized row is left out and named too_large, the rest is kept',
    mode: 'quarantine', deltas: () => [d('stockMoves', goodWaste(5)), d('stockSuperseded', Object.assign(stub('big', 'x'), { pad: 'x'.repeat(SL.DOOR_ROW_BYTES) }))] },
  { name: 'multibyte_counts_as_utf8', about: 'the size cap counts UTF-8 bytes, not characters: 520,000 Arabic letters are under 1,024,000 characters but 1,040,000 bytes, so the LAN write is refused',
    deltas: () => [d('stockSuperseded', Object.assign(stub('ar', 'x'), { note: 'ب'.repeat(520000) }))] },
  { name: 'multibyte_under_the_cap', about: 'the same at 400,000 letters (800,000 bytes): kept',
    deltas: () => [d('stockSuperseded', Object.assign(stub('ar', 'x'), { note: 'ب'.repeat(400000) }))] },
];

function run(c) {
  const deltas = c.deltas();
  const opts = ('maxRows' in c || c.mode) ? Object.assign({}, 'maxRows' in c ? { maxRows: c.maxRows } : {}, c.mode ? { mode: c.mode } : {}) : undefined;
  const out = SL.doorCheck(deltas, opts);
  const said = out.ok
    ? { ok: true, keptIds: out.deltas.map((x) => x.collection + ':' + (x.record && x.record.id)), ledgerRefused: out.ledgerRefused }
    : { ok: false, status: out.status, body: out.body };
  // The pad / note rows are rebuilt by the port from `about`; storing them whole would make a 512 KiB
  // fixture. Each such row is stored as its stub plus { padTo, char }.
  const stored = deltas.map((x) => {
    const r = x.record;
    if (r && typeof r === 'object' && typeof r.pad === 'string') return { collection: x.collection, record: Object.assign({}, r, { pad: undefined }), pad: { field: 'pad', char: 'x', count: r.pad.length } };
    if (r && typeof r === 'object' && typeof r.note === 'string' && r.note.length > 1000) return { collection: x.collection, record: Object.assign({}, r, { note: undefined }), pad: { field: 'note', char: 'ب', count: r.note.length } };
    // The full checkpoint is rebuilt by the port from its recipe (2000 covers of 'waste|' + uuid(i)).
    if (c.summarise && r && Array.isArray(r.covers)) return { collection: x.collection, record: Object.assign({}, r, { covers: undefined }), covers: { count: r.covers.length, id: "'waste|' + uuid(i)", uuid: "'00000000-0000-4000-8000-' + i padded to 12", fp: 'a'.repeat(64) }, bytes: Buffer.byteLength(JSON.stringify(r)) };
    return x;
  });
  return Object.assign({ name: c.name, about: c.about }, c.mode ? { mode: c.mode } : {}, 'maxRows' in c ? { maxRows: c.maxRows } : {}, { deltas: stored, said });
}

const vectors = {
  _about: 'scripts/write-stock-ledger-door-vectors.js: the stock ledger doors (Mac audit M3), lib/stock-ledger.js doorCheck. '
    + 'Replay: rebuild each delta (a `pad` entry means record[pad.field] = pad.char repeated pad.count times; a `covers` entry is the recipe for the full checkpoint), call doorCheck(deltas, { mode, maxRows } as given), and compare `said`. '
    + `Caps: DOOR_MAX_ROWS ${SL.DOOR_MAX_ROWS} per collection per LAN write, DOOR_ROW_BYTES ${SL.DOOR_ROW_BYTES} (COVERS_CAP × 512) of UTF-8 JSON per row. `
    + 'mode "refuse" (a LAN write, the default): over a cap, 413 {reason: "ledger-too-large", collection}, nothing applied. mode "quarantine" (the cloud pull, the whole book every round): no row count, and an oversized row is left out and named too_large; the round is never refused. A refused row: {collection, id (null when none), reason}.',
  caps: { maxRows: SL.DOOR_MAX_ROWS, rowBytes: SL.DOOR_ROW_BYTES },
  cases: CASES.map(run),
};
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/stock-ledger-door-vectors.json is not what the rules say: run node scripts/write-stock-ledger-door-vectors.js'); process.exit(1); }
  console.log('stock-ledger door vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/stock-ledger-door-vectors.json');
}
