#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/stock-ledger-vectors.json from lib/stock-ledger.js: the
 * stories the Swift twin (KhaytCore StockLedger) and every other app replay.
 *   node scripts/write-stock-ledger-vectors.js           write
 *   node scripts/write-stock-ledger-vectors.js --check   fail if the file differs
 *
 * Revision 5's Phase 0 vectors (stock-ledger-phased-plan.md §6) and the build
 * plan's two (the switch-on covers Phase 1's records; a record in flight
 * across the switch). Sync vectors (the three-device quiet test) are 0.3's and
 * the phone's partial book 0.4's.
 */
const fs = require('fs');
const path = require('path');
const L = require('../lib/stock-ledger.js');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';   // the Mac
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';   // a phone
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';   // a third device (or a forger)
const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';   // a restored install
let tick = 0;
const ctx = (by, n) => ({ by, n, localDate: '2026-12-09', at: '2026-12-09T10:' + String(10 + (tick++ % 50)).padStart(2, '0') + ':00.000Z' });

const empty = (inventory) => ({ inventory: inventory || [{ id: 'S1', weight: 1000 }], stockMoves: [], stockSuperseded: [] });
const clone = (x) => JSON.parse(JSON.stringify(x));
function put(book, res) {
  const r = res && Object.prototype.hasOwnProperty.call(res, 'record') ? res.record : res;
  if (!r) throw new Error('writer refused: ' + (res && res.reason));
  const f = L.fold(book, [r]);
  return { inventory: book.inventory, stockMoves: f.stockMoves, stockSuperseded: f.stockSuperseded };
}
const merge = (book, records) => { const f = L.fold(book, records); return { inventory: book.inventory, stockMoves: f.stockMoves, stockSuperseded: f.stockSuperseded }; };
const last = (book) => book.stockMoves[book.stockMoves.length - 1];

/** What a story expects for each spool, and every record's fingerprint. */
function expect(book, spools, opts) {
  const out = {};
  for (const s of spools) {
    const st = L.spoolState(book, s, opts);
    out[s] = { dg: st.dg, latest: st.latest ? st.latest.id : null, frontier: st.frontier.map((r) => r.id),
      counted: st.counted.map((r) => r.id).sort() };
  }
  const fps = {};
  for (const r of book.stockMoves) if (!L.validate(r)) fps[r.id + '|' + r.by + '|' + r.n] = L.fingerprint(r);
  return { spools: out, fps };
}

const stories = [];
function story(name, book, spools, opts) {
  stories.push(Object.assign({ name, book: clone(book) }, opts ? { opts } : {}, { expect: expect(book, spools, opts) }));
}

// 1. The offline phone and the Mac: finish → return → finish on the Mac, the phone's own finish|1 arrives late.
{
  let mac = empty();
  mac = put(mac, L.checkpoint(mac, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  const phoneView = clone(mac);
  mac = put(mac, L.jobFinish(mac, { jobId: 'J1', draws: [{ spoolId: 'S1', grams: 120 }] }, ctx(A, 2)));
  mac = put(mac, L.jobReturn(mac, 'J1', ctx(A, 3)));
  mac = put(mac, L.jobFinish(mac, { jobId: 'J1', draws: [{ spoolId: 'S1', grams: 50 }] }, ctx(A, 4)));
  const phoneFinish = L.jobFinish(phoneView, { jobId: 'J1', draws: [{ spoolId: 'S1', grams: 100 }] }, ctx(B, 1)).record;
  story('an offline phone finishes J1 while the Mac finished, returned and re-finished it: one finish|1 wins, the return negates it, finish|2 counts', merge(mac, [phoneFinish]), ['S1']);
  story('the same, the phone\'s finish arriving FIRST: the same answer', merge(merge(phoneView, [phoneFinish]), mac.stockMoves), ['S1']);
}

// 2. Two devices finish the same job concurrently with different draws: one counts.
{
  let b0 = empty();
  b0 = put(b0, L.checkpoint(b0, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  const a = L.jobFinish(b0, { jobId: 'J2', draws: [{ spoolId: 'S1', grams: 30 }] }, ctx(A, 2)).record;
  const b = L.jobFinish(b0, { jobId: 'J2', draws: [{ spoolId: 'S1', grams: 31 }] }, ctx(B, 1)).record;
  story('two devices finish J2 at once with different grams: the same id, one winner, counted once', merge(b0, [a, b]), ['S1']);
}

// 3. A weigh-in covers what came before; a draw written after it (naming it) counts.
{
  let bk = empty();
  bk = put(bk, L.spoolReceipt(bk, { spoolId: 'S1', uuid: 'r1', grams: 1000 }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'J3', draws: [{ spoolId: 'S1', grams: 200 }] }, ctx(A, 2)));
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 790, uuid: 'w1' }, ctx(A, 3)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'J4', draws: [{ spoolId: 'S1', grams: 40 }] }, ctx(A, 4)));
  story('a weigh-in at 790 covers the receipt and J3; J4, written after it, counts: 750', bk, ['S1']);
}

// 4. A print the weigh-in didn't know about counts after it (twice), until "this print was before the weigh-in".
{
  let b0 = empty();
  b0 = put(b0, L.checkpoint(b0, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  const phonePrint = L.jobFinish(b0, { jobId: 'J5', draws: [{ spoolId: 'S1', grams: 100 }] }, ctx(B, 1)).record;
  let mac = put(b0, L.checkpoint(b0, { spoolId: 'S1', grams: 900, uuid: 'w1' }, ctx(A, 2)));
  const both = merge(mac, [phonePrint]);
  story('a phone print the Mac\'s weigh-in never saw counts after it: 800 (the known limit, shown to the owner)', both, ['S1']);
  const fixed = put(both, L.checkpoint(both, { spoolId: 'S1', grams: 900, uuid: 'w2' }, ctx(A, 3)));
  story('"This print was before the weigh-in": a checkpoint at 900 covering it settles the spool at 900', fixed, ['S1']);
}

// 5. Forged covers: a pre-listed future job id, and a real id with a wrong fp, cover nothing.
{
  let bk = empty();
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'J6', draws: [{ spoolId: 'S1', grams: 100 }] }, ctx(A, 2)));
  const w0 = bk.stockMoves[0];
  const forged = { id: 'checkpoint|S1|forged', kind: 'checkpoint', setTo: { spoolId: 'S1', dg: 10000 },
    covers: [{ id: 'job|J7|finish|1', fp: 'f'.repeat(64) }, { id: 'job|J6|finish|1', fp: '0'.repeat(64) },
      { id: w0.id, fp: L.fingerprint(w0) }],
    after: { S1: w0.id }, by: C, n: 1, localDate: '2026-12-09', at: '2026-12-09T11:00:00.000Z' };
  bk = put(bk, forged);
  const j7 = L.jobFinish(bk, { jobId: 'J7', draws: [{ spoolId: 'S1', grams: 70 }] }, ctx(A, 3)).record;
  j7.after = {};   // written by a device that never held the forged checkpoint
  bk = merge(bk, [j7]);
  story('a forged weigh-in pre-listing J7 and J6 with the wrong fingerprint covers neither: both still count', bk, ['S1']);
}

// 6. Two concurrent weigh-ins, then a third that saw both: the third is the latest.
{
  let b0 = empty();
  b0 = put(b0, L.checkpoint(b0, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  const w1 = L.checkpoint(b0, { spoolId: 'S1', grams: 950, uuid: 'w1' }, ctx(A, 2)).record;
  const w2 = L.checkpoint(b0, { spoolId: 'S1', grams: 940, uuid: 'w2' }, ctx(B, 1)).record;
  const both = merge(b0, [w1, w2]);
  story('two weigh-ins made without seeing each other: both on the frontier, the winner order picks one', both, ['S1']);
  const w3 = put(both, L.checkpoint(both, { spoolId: 'S1', grams: 930, uuid: 'w3' }, ctx(C, 1)));
  story('a third weigh-in that saw both is after both: it is the latest, 930', w3, ['S1']);
}

// 7. Equal fingerprints: two devices write the same return; `by` decides, the loser leaves a stub.
{
  let bk = empty();
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'J8', draws: [{ spoolId: 'S1', grams: 60 }] }, ctx(A, 2)));
  const ra = L.jobReturn(bk, 'J8', ctx(B, 7)).record;
  const rb = L.jobReturn(bk, 'J8', ctx(A, 3)).record;
  story('two devices return J8 with the same content: the smaller install id wins, the other is a stub, 1000', merge(bk, [ra, rb]), ['S1']);
}

// 8. A restored install: a new `by` reusing n 1 never collides with the old one.
{
  let bk = empty();
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(B, 1)));
  bk = put(bk, L.waste(bk, { wasteId: 'X1', draws: [{ spoolId: 'S1', grams: 12 }] }, ctx(D, 1)));
  bk = put(bk, L.waste(bk, { wasteId: 'X2', draws: [{ spoolId: 'S1', grams: 8 }] }, ctx(B, 2)));
  story('a restored phone writes under a new install id from n 1: its waste and the old install\'s both count, 980', bk, ['S1']);
}

// 9. Two epochs: only the winning epoch's opens count.
{
  let bk = empty([{ id: 'S1', weight: 800 }]);
  const e1 = L.openings(empty([{ id: 'S1', weight: 1000 }]), { epochN: 1, epochId: 'e1' }, ctx(A, 1)).records;
  const e2 = L.openings(bk, { epochN: 2, epochId: 'e2' }, ctx(B, 1)).records;
  bk = merge(bk, e1.concat(e2));
  story('switched on, off and on again: epoch 2\'s open (800) counts, epoch 1\'s is ignored', bk, ['S1']);
  story('the capability names epoch 1: its open (1000) counts', bk, ['S1'], { epoch: { epochN: 1, epochId: 'e1' } });
  const tie = L.openings(empty([{ id: 'S1', weight: 700 }]), { epochN: 2, epochId: 'd2' }, ctx(C, 1)).records;
  story('two switch-ons at once with the same epochN: the smaller epochId wins (d2, 700)', merge(bk, tie), ['S1']);
}

// 10. The switch-on covers Phase 1's records; one in flight across the switch counts after.
{
  let p1 = empty([{ id: 'S1', weight: 880 }]);
  p1 = put(p1, L.spoolReceipt(p1, { spoolId: 'S1', uuid: 'r1', grams: 1000 }, ctx(A, 1)));
  p1 = put(p1, L.jobFinish(p1, { jobId: 'J9', draws: [{ spoolId: 'S1', grams: 120 }] }, ctx(A, 2)));
  const phoneOffline = L.jobFinish(p1, { jobId: 'J10', draws: [{ spoolId: 'S1', grams: 100 }] }, ctx(B, 1)).record;
  const on = merge(p1, L.openings(p1, { epochN: 1, epochId: 'e1' }, ctx(A, 3)).records);
  story('the switch-on at 880 covers Phase 1\'s receipt and J9 (already in the 880): 880, nothing counted twice', on, ['S1']);
  story('a phone\'s Phase 1 finish made offline before the switch arrives after it: it counts, 780', merge(on, [phoneOffline]), ['S1']);
}

// 11. A spool never weighed: no open; its records from zero.
{
  let bk = empty([{ id: 'S2' }]);
  bk = put(bk, L.spoolReceipt(bk, { spoolId: 'S2', uuid: 'r2', grams: 500 }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'J11', draws: [{ spoolId: 'S2', grams: 50 }] }, ctx(A, 2)));
  bk = merge(bk, L.openings(bk, { epochN: 1, epochId: 'e1' }, ctx(A, 3)).records);
  story('a spool with no amount gets no open: its receipt and print from zero, 450', bk, ['S2']);
}

// 12. A draw on a spool this book doesn't hold is kept and ignored; an invalid record is dropped at read.
{
  let bk = empty();
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'J12', draws: [{ spoolId: 'S1', grams: 10 }, { spoolId: 'SX', grams: 20 }] }, ctx(A, 2)));
  bk.stockMoves.push({ id: 'job|J13|finish|1', kind: 'job', jobId: 'J13', transition: 'finish', seq: 1,
    draws: [{ spoolId: 'S1', dg: 1.5 }], after: {}, by: A, n: 3, localDate: '2026-12-09', at: '2026-12-09T12:00:00.000Z' });
  story('J12 also drew from a spool this book doesn\'t hold (kept, ignored); a record with half a deci-gram is dropped: 990', bk, ['S1']);
}

// 13. A forged `after` cycle: two checkpoints each claiming to follow the other; the winner order still picks one.
{
  const cpA = { id: 'checkpoint|S1|ca', kind: 'checkpoint', setTo: { spoolId: 'S1', dg: 5000 }, covers: [],
    after: { S1: 'checkpoint|S1|cb' }, by: A, n: 1, localDate: '2026-12-09', at: '2026-12-09T12:00:00.000Z' };
  const cpB = { id: 'checkpoint|S1|cb', kind: 'checkpoint', setTo: { spoolId: 'S1', dg: 6000 }, covers: [],
    after: { S1: 'checkpoint|S1|ca' }, by: B, n: 1, localDate: '2026-12-09', at: '2026-12-09T12:00:00.000Z' };
  story('two checkpoints each naming the other in `after` (forged): no frontier, the winner order picks one', merge(empty(), [cpA, cpB]), ['S1']);
}

// ── The other sections ─────────────────────────────────────────────────────

const rounding = [0, 0.04, 0.05, -0.05, 0.15, 1.25, 2.675, 12.35, 120, 999.99, -3.3333, 1234.5678]
  .map((g) => ({ grams: g, dg: L.toDg(g) }));

const fpRecords = [
  { id: 'job|J1|finish|1', kind: 'job', jobId: 'J1', transition: 'finish', seq: 1, draws: [{ spoolId: 'S1', dg: -1200 }],
    after: {}, by: A, n: 1, localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' },
  { id: 'job|طلب "خيط"\t🧵|finish|1', kind: 'job', jobId: 'طلب "خيط"\t🧵', transition: 'finish', seq: 1,
    draws: [{ spoolId: 'S\\1', dg: -5 }, { spoolId: 'S/2', dg: 7 }], after: {}, by: A, n: 2, localDate: '2026-12-09', at: '2026-12-09T10:00:00Z' },
  { id: 'checkpoint|S1|u', kind: 'checkpoint', setTo: { spoolId: 'S1', dg: 0 }, covers: [], after: {}, by: B, n: 1,
    localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' },
  { id: 'job|J2|return|3', kind: 'job', jobId: 'J2', transition: 'return', seq: 3, draws: [], after: {}, by: C, n: 9,
    localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' },
  { id: 'receipt|PO-1|L2|u9', kind: 'receipt', poId: 'PO-1', lineId: 'L2', lot: 'LOT-7', draws: [{ spoolId: 'S1', dg: 10000 }],
    after: { S1: 'checkpoint|S1|u' }, by: A, n: 3, localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' },
];
const fingerprints = fpRecords.map((r) => ({ record: r, canonical: L.canonical(L.content(r)), fp: L.fingerprint(r) }));

const ok = fpRecords[0];
const v = (name, mutate) => { const r = clone(ok); mutate(r); return { name, record: r, reason: L.validate(r) }; };
const validation = [
  { name: 'a well-formed finish', record: ok, reason: L.validate(ok) },
  v('the kind does not match the id', (r) => { r.kind = 'waste'; }),
  v('the jobId field differs from the id', (r) => { r.jobId = 'J2'; }),
  v('seq 0 in the id', (r) => { r.id = 'job|J1|finish|0'; r.seq = 0; }),
  v('an id with an empty part', (r) => { r.id = 'job||finish|1'; r.jobId = ''; }),
  v('a draw of half a deci-gram', (r) => { r.draws[0].dg = 1.5; }),
  v('a draw beyond ±10,000,000', (r) => { r.draws[0].dg = 10000001; }),
  v('a spool id holding a pipe', (r) => { r.draws[0].spoolId = 'S|1'; }),
  v('no `after`', (r) => { delete r.after; }),
  v('an install id that is not a UUID', (r) => { r.by = 'phone-1'; }),
  v('n 0', (r) => { r.n = 0; }),
  v('an at without a zone', (r) => { r.at = '2026-12-09T10:00:00'; }),
  v('a local date in another form', (r) => { r.localDate = '09/12/2026'; }),
  v('a finish carrying a setTo', (r) => { r.setTo = { spoolId: 'S1', dg: 1 }; }),
  v('a finish carrying covers', (r) => { r.covers = []; }),
  { name: 'a return carrying draws', record: Object.assign(clone(fpRecords[3]), { draws: [{ spoolId: 'S1', dg: 5 }] }), reason: null },
  { name: 'a checkpoint without covers', record: (() => { const r = clone(fpRecords[2]); delete r.covers; return r; })(), reason: null },
  { name: 'a checkpoint whose setTo names another spool', record: Object.assign(clone(fpRecords[2]), { setTo: { spoolId: 'S2', dg: 1 } }), reason: null },
  { name: 'a covers fingerprint in upper case', record: Object.assign(clone(fpRecords[2]), { covers: [{ id: 'x', fp: 'A'.repeat(64) }] }), reason: null },
  { name: 'a spool receipt naming a PO', record: { id: 'receipt|spool|S1|u', kind: 'receipt', poId: 'PO-1', draws: [{ spoolId: 'S1', dg: 1 }],
    after: {}, by: A, n: 1, localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' }, reason: null },
  { name: 'a spool receipt drawing on another spool', record: { id: 'receipt|spool|S1|u', kind: 'receipt', draws: [{ spoolId: 'S2', dg: 1 }],
    after: {}, by: A, n: 1, localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' }, reason: null },
  { name: 'an open with epoch 0', record: { id: 'open|0|e|S1', kind: 'open', setTo: { spoolId: 'S1', dg: 1 }, covers: [],
    after: {}, by: A, n: 1, localDate: '2026-12-09', at: '2026-12-09T10:00:00.000Z' }, reason: null },
].map((x) => Object.assign(x, { reason: L.validate(x.record) }));

// Fold: arrival order never changes the outcome; a same record twice is one; a loser leaves one stub.
const f0 = empty();
const fa = L.jobFinish(f0, { jobId: 'JF', draws: [{ spoolId: 'S1', grams: 5 }] }, ctx(A, 1)).record;
const fb = L.jobFinish(f0, { jobId: 'JF', draws: [{ spoolId: 'S1', grams: 6 }] }, ctx(B, 1)).record;
const bad = Object.assign(clone(fa), { n: -1 });
const foldCases = [[fa, fb], [fb, fa], [fa, fa, fb, fb], [bad, fa]].map((incoming, i) => {
  const out = L.fold(f0, incoming);
  return { name: ['a then b', 'b then a', 'each twice', 'an invalid one first'][i], book: f0, incoming,
    expect: { moves: out.stockMoves.map((r) => r.id + '|' + r.by + '|' + r.n), stubs: out.stockSuperseded.map((s) => s.id),
      dropped: out.dropped } };
});

// Writers: what each returns, exactly.
const wbook = (() => {
  let bk = empty([{ id: 'S1', weight: 1000 }, { id: 'S2', weight: 500 }]);
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'JW', draws: [{ spoolId: 'S1', grams: 10 }] }, ctx(A, 2)));
  bk = put(bk, L.waste(bk, { wasteId: 'XW', draws: [{ spoolId: 'S1', grams: 3 }] }, ctx(A, 3)));
  return bk;
})();
const W = (name, fn, args, c, opts) => {
  const res = L[fn].apply(null, [wbook].concat(args, [c], opts ? [opts] : []));
  return { name, fn, args, ctx: c, opts: opts || null, expect: res };
};
const writers = [
  W('a finish over two spools, the same spool twice merged, sorted, after per spool', 'jobFinish',
    [{ jobId: 'JN', draws: [{ spoolId: 'S2', grams: 5.04 }, { spoolId: 'S1', grams: 10 }, { spoolId: 'S2', grams: 1 }] }], ctx(B, 1)),
  W('a second finish of JW while it is unreturned: a no-op', 'jobFinish', [{ jobId: 'JW', draws: [{ spoolId: 'S1', grams: 1 }] }], ctx(B, 2)),
  W('the return of JW', 'jobReturn', ['JW'], ctx(B, 3)),
  W('a return of a job never finished', 'jobReturn', ['JZ'], ctx(B, 4)),
  W('waste on S2 (no checkpoint: no after)', 'waste', [{ wasteId: 'XN', draws: [{ spoolId: 'S2', grams: 2 }] }], ctx(B, 5)),
  W('waste logged twice', 'waste', [{ wasteId: 'XW', draws: [{ spoolId: 'S1', grams: 3 }] }], ctx(B, 6)),
  W('waste undone', 'wasteUndo', ['XW'], ctx(B, 7)),
  W('a delivery on a PO line, with its lot', 'receipt', [{ poId: 'PO-9', lineId: 'L1', uuid: 'd1', lot: 'LOT-1', draws: [{ spoolId: 'S1', grams: 1000 }] }], ctx(B, 8)),
  W('a PO id spelled "spool" is refused', 'receipt', [{ poId: 'spool', lineId: 'L1', uuid: 'd2', draws: [{ spoolId: 'S1', grams: 1 }] }], ctx(B, 9)),
  W('a spool created with 750 g', 'spoolReceipt', [{ spoolId: 'S3', uuid: 'c1', grams: 750 }], ctx(B, 10)),
  W('a weigh-in covering the finish, the waste and the frontier', 'checkpoint', [{ spoolId: 'S1', grams: 987.25, uuid: 'w9' }], ctx(B, 11)),
  W('negative grams in a finish are refused', 'jobFinish', [{ jobId: 'JQ', draws: [{ spoolId: 'S1', grams: -1 }] }], ctx(B, 12)),
];

const opening = (() => {
  let bk = empty([{ id: 'S1', weight: 987.65 }, { id: 'S2' }, { id: 'S|3', weight: 5 }, { id: 'S4', weight: '' }]);
  bk = put(bk, L.jobFinish(bk, { jobId: 'JO', draws: [{ spoolId: 'S1', grams: 12 }] }, ctx(A, 1)));
  bk.stockMoves.push({ id: 'job|JX|return|1', kind: 'job', jobId: 'JX', transition: 'return', seq: 1, after: {}, by: B, n: 1,
    localDate: '2026-12-09', at: '2026-12-09T12:00:00.000Z' });
  const c = ctx(A, 5);
  return { name: 'the switch-on: S1 opens at 987.65 g covering JO (not JX\'s return, whose finish isn\'t held); S2 and S4 never weighed; S|3 refused',
    book: bk, epoch: { epochN: 3, epochId: 'E3' }, ctx: c, expect: L.openings(bk, { epochN: 3, epochId: 'E3' }, c) };
})();

const legacy = (() => {
  let bk = empty();
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'JL', draws: [{ spoolId: 'S1', grams: 100 }] }, ctx(A, 2)));
  const c = ctx(A, 3);
  const w = { spoolId: 'S1', updatedAt: '2026-12-09T13:00:00.000Z', rev: 7 };
  const cases = [
    ['an old device renames the spool: the amount it carries equals its base, nothing converted', Object.assign({}, w, { grams: 900, baseGrams: 900 })],
    ['an old device sets 400 g on LAN: a legacy checkpoint covering what the hub holds', Object.assign({}, w, { grams: 400, baseGrams: 900 })],
    ['on Cloud: covers come from the chain, not the host', Object.assign({}, w, { grams: 400, baseGrams: 900, coversBefore: [{ id: bk.stockMoves[0].id, fp: L.fingerprint(bk.stockMoves[0]) }] })],
    ['no base rev: no conversion, a checker entry', Object.assign({}, w, { grams: 400, baseGrams: null })],
  ];
  return { book: bk, ctx: c, cases: cases.map(([name, x]) => ({ name, write: x, expect: L.legacyFromWrite(bk, x, c) })) };
})();

const checker = (() => {
  let bk = empty([{ id: 'S1', weight: 1000 }, { id: 'S2', weight: 400 }, { id: 'S3', weight: 300 }]);
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S1', grams: 1000, uuid: 'w0' }, ctx(A, 1)));
  bk = put(bk, L.jobFinish(bk, { jobId: 'JC', draws: [{ spoolId: 'S1', grams: 25 }] }, ctx(A, 2)));
  bk = put(bk, L.checkpoint(bk, { spoolId: 'S2', grams: 400, uuid: 'w1' }, ctx(A, 3)));
  const b0 = clone(bk);
  bk = merge(bk, [L.checkpoint(b0, { spoolId: 'S2', grams: 390, uuid: 'w2' }, ctx(B, 1)).record,
    L.checkpoint(b0, { spoolId: 'S2', grams: 410, uuid: 'w3' }, ctx(C, 1)).record]);
  bk.stockMoves.push({ id: 'nonsense', kind: 'job' });
  return { name: 'S1 differs (975 worked out, 1000 synced); S2 has two concurrent weigh-ins; S3 has no checkpoint; one record dropped',
    book: bk, expect: L.check(bk) };
})();

const out = {
  about: 'lib/stock-ledger.js (item 14 Phase 0.1; design ~/Khayt-proposals/stock-ledger-phased-plan.md rev 5). Amounts in deci-grams. '
    + 'Every app replays: rounding (grams→dg, half away from zero), fingerprints (canonical JSON + SHA-256), validation, fold, '
    + 'stories (per spool: dg, latest, frontier, counted; and every record\'s fp, keyed id|by|n), writers (exact records), '
    + 'the switch-on, legacy conversion and the checker. Written by scripts/write-stock-ledger-vectors.js.',
  rounding, fingerprints, validation, fold: foldCases, stories, writerBook: wbook, writers, opening, legacy, checker,
};
const file = path.join(__dirname, '..', 'test', 'fixtures', 'stock-ledger-vectors.json');
const text = JSON.stringify(out, null, 1) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (have !== text) { console.error('stock-ledger-vectors.json is not what lib/stock-ledger.js writes: run node scripts/write-stock-ledger-vectors.js'); process.exit(1); }
  console.log('stock-ledger vectors: up to date');
} else {
  fs.writeFileSync(file, text);
  console.log(`wrote ${stories.length} stories, ${writers.length} writers, ${validation.length} validation cases`);
}
