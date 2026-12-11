#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: what a paid plan row HOLDS (#3233 review, Dec 10). For the Mac's and the iPhone's
 * ports of lib/payment-plan.js and lib/order-payment.js.
 *
 * A row collected short (the job owed less than the row: a carry, a credit note) used to be stamped
 * paid at its full figure, so the plan_recorded floor and every sum of the rows counted money that
 * never came in. Now recordRowPayment stamps `taken` (its own payment plus the outside money it
 * absorbed, `part`), coverRow stamps the full figure, and rowTaken reads `taken`, or the amount for a
 * row from before (an older book reads exactly as it did).
 *
 * Ops, in order on the same book (ctx { settings, clients: [], orders: book, today }):
 *   collect  recordRowPayment(N, row, { method: 'cash', paidAt: today }, ctx)
 *   cover    coverRow(N, row, ctx)
 *   sheet    recordPayment(N, { amount, method: 'cash', paidAt: today }, ctx)  (the payment sheet's save)
 *   price    N.price = value  (the price edited)
 * After each: ok, reason, paid (what a collect took), paidAmount, owes (owedNow), unallocated
 * (allocate), and each row's { id, paid, taken: rowTaken }.
 *   node scripts/write-plan-row-taken-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');
const PP = require('../lib/payment-plan.js');
const Rev = require('../lib/invoice-reversal.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'plan-row-taken-vectors.json');
const TODAY = '2026-12-10';
const SAR = { currency: 'SAR', shopName: 'S' };
const KWD = { currency: 'KWD', shopName: 'S' };
const r3 = (n) => Math.round((+n || 0) * 1000) / 1000;
const clone = (v) => JSON.parse(JSON.stringify(v));

function planned(id, price, rows, over, settings) {
  const o = Object.assign({ id, status: 'completed', date: '2026-12-01', price }, over || {});
  const r = PP.applyPlan(o, rows, { settings: settings || SAR, today: '2026-12-01' });
  if (!r.ok) throw new Error('plan refused: ' + r.reason);
  return o;
}
// A book from before `taken`: r1 recorded paid at 500 with no stamp.
const legacyBook = () => [{ id: 'N', status: 'completed', date: '2026-12-01', price: 1000, paidAmount: 500, paymentStatus: 'partial', instalmentBase: 0,
  instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-05', note: '', paid: true, paidAt: '2026-12-05', recorded: true, method: 'cash' },
    { id: 'r2', amount: 500, dueDate: '2026-12-08', note: '', paid: false, paidAt: null }] }];
const two500 = () => [{ id: 'r1', amount: 500, dueDate: '2026-12-05' }, { id: 'r2', amount: 500, dueDate: '2026-12-08' }];
// plan-chase p1: 2 × 500 on 1000, then 600 carried in from a voided invoice (owes 400).
function p1Book() {
  const V = { id: 'V', status: 'completed', date: '2026-11-01', price: 600, paidAmount: 600, paidGross: true, paidAt: '2026-11-02' };
  const N = planned('N', 1000, two500());
  const book = [V, N];
  Rev.voidInvoice(V, { reason: 'x', now: '2026-12-02T09:00:00.000Z', today: '2026-12-02' });
  const r = P.carryAfterVoid(V, N, { id: 'c1', amount: 600, at: '2026-12-02' }, { settings: SAR, clients: [], orders: book });
  if (r && r.refused) throw new Error('carry refused: ' + r.refused);
  return book;
}

const CASES = [
  { name: 'p1_short_then_price_up', about: 'r1 collected short (400 of 500, after a 600 carry), then the price goes 1000 → 1050: r2 takes the 50 now owed. The floor is the 400 r1 took, not its 500.',
    make: p1Book, ops: [{ op: 'collect', row: 'r1' }, { op: 'price', value: 1050 }, { op: 'collect', row: 'r2' }] },
  { name: 'p1_sheet_resave_400', about: 'after r1 is collected short, saving 400 again on the payment sheet is allowed: 400 is what was recorded',
    make: p1Book, ops: [{ op: 'collect', row: 'r1' }, { op: 'sheet', amount: 400 }] },
  { name: 'p1_sheet_below_taken', about: 'and saving 399 is refused plan_recorded: below what r1 took',
    make: p1Book, ops: [{ op: 'collect', row: 'r1' }, { op: 'sheet', amount: 399 }] },
  { name: 'p1_price_1200', about: 'r1 short at 400, price 1200: r2 takes 200 and holds 200, so the rows hold 600, the money received',
    make: p1Book, ops: [{ op: 'collect', row: 'r1' }, { op: 'price', value: 1200 }, { op: 'collect', row: 'r2' }] },
  { name: 'cover_whole', about: '500 recorded on the sheet covers r1 whole; Covered stamps it holding its full 500, and r2 then takes its 500',
    make: () => [planned('N', 1000, two500())], ops: [{ op: 'sheet', amount: 500 }, { op: 'cover', row: 'r1' }, { op: 'collect', row: 'r2' }] },
  { name: 'part_then_collect', about: '400 from outside covers r1 (300) and 100 of r2; collecting r2 takes the 200 left and r2 holds 300 (its 200 and the 100 it absorbed), so nothing outside is counted twice',
    make: () => [planned('N', 900, [{ id: 'r1', amount: 300, dueDate: '2026-12-05' }, { id: 'r2', amount: 300, dueDate: '2026-12-06' }, { id: 'r3', amount: 300, dueDate: '2026-12-07' }])],
    ops: [{ op: 'sheet', amount: 400 }, { op: 'collect', row: 'r2' }, { op: 'collect', row: 'r3' }] },
  { name: 'kwd_short_take_at_three_places', settings: KWD,
    about: 'KWD (3 places): a 10.000 job with rows 6.000 and 4.000; 5.875 recorded on the sheet covers nothing whole (r1 holds 5.875 of 6), so collecting r1 takes 0.125 and it holds 6.000; the price drops to 9.875 and r2 is collected short at 3.875, stamped 3.875 (never 3.88)',
    make: () => [planned('N', 10, [{ id: 'r1', amount: 6, dueDate: '2026-12-05' }, { id: 'r2', amount: 4, dueDate: '2026-12-06' }], null, KWD)],
    ops: [{ op: 'sheet', amount: 5.875 }, { op: 'collect', row: 'r1' }, { op: 'price', value: 9.875 }, { op: 'collect', row: 'r2' }] },
  { name: 'kwd_cover_at_three_places', settings: KWD,
    about: 'KWD: 6.125 recorded on the sheet covers r1 (6.125) whole; Covered stamps it 6.125, and r2 then takes 3.875',
    make: () => [planned('N', 10, [{ id: 'r1', amount: 6.125, dueDate: '2026-12-05' }, { id: 'r2', amount: 3.875, dueDate: '2026-12-06' }], null, KWD)],
    ops: [{ op: 'sheet', amount: 6.125 }, { op: 'cover', row: 'r1' }, { op: 'collect', row: 'r2' }] },
  { name: 'legacy_rows_read_as_before', about: 'a book from before `taken`: r1 recorded paid at 500 with no taken reads 500, so the floor is 500 and 450 is refused plan_recorded, exactly as before',
    make: legacyBook,
    ops: [{ op: 'sheet', amount: 450 }, { op: 'collect', row: 'r2' }] },
];

function snapshot(N, ctx) {
  const al = PP.allocate(N, ctx);
  return { paidAmount: r3(N.paidAmount), owes: r3(PP.owedNow(N, ctx)), unallocated: r3(al.unallocated),
    rows: (N.instalments || []).map((r) => ({ id: r.id, paid: !!r.paid, taken: r.paid ? r3(PP.rowTaken(r)) : 0 })) };
}

function run(c) {
  const settings = c.settings || SAR;
  const book = c.make();
  const stored = clone(book);
  const ctx = { settings, clients: [], orders: book, today: TODAY };
  const N = book.find((o) => o.id === 'N');
  const said = c.ops.map((st) => {
    let r;
    if (st.op === 'collect') r = PP.recordRowPayment(N, st.row, { method: 'cash', paidAt: TODAY }, ctx);
    else if (st.op === 'cover') r = PP.coverRow(N, st.row, ctx);
    else if (st.op === 'sheet') { const o = P.recordPayment(N, { amount: st.amount, method: 'cash', paidAt: TODAY }, ctx); r = { ok: !(o && o.refused), reason: (o && o.refused) || null }; }
    else if (st.op === 'price') { N.price = st.value; r = { ok: true }; }
    else throw new Error('op ' + st.op);
    return Object.assign({ op: st.op, ok: !!r.ok, reason: r.reason || null, paid: st.op === 'collect' && r.ok ? r3(r.paid) : 0 }, snapshot(N, ctx));
  });
  // The invariant the cases exist for: the paid rows never hold more than was received for them.
  for (const s of said) {
    const held = s.rows.reduce((t, x) => t + x.taken, 0);
    if (held > s.paidAmount - (N.instalmentBase || 0) + 0.005) throw new Error(c.name + ': the rows hold more than was received');
  }
  return { name: c.name, about: c.about, settings, today: TODAY, book: stored, ops: c.ops, said };
}

const ROW_TAKEN = [
  { amount: 500 }, { amount: 500, taken: 400 }, { amount: 500, taken: 0 }, { amount: 500, taken: 600 },
  { amount: 500, taken: -1 }, { amount: 500, taken: '400' }, { amount: 500, taken: ' 400.5 ' }, { amount: 500, taken: '' },
  { amount: 500, taken: ' ' }, { amount: 500, taken: [] }, { amount: 500, taken: [400] }, { amount: 500, taken: true },
  { amount: 500, taken: false }, { amount: 500, taken: null }, { amount: 500, taken: {} }, { amount: 500, taken: '4e2' },
  { amount: 500, taken: '-1' }, { amount: 500, taken: 'abc' }, { amount: '373.34', taken: 373.34 }, { amount: 0, taken: 10 },
  { amount: 6.125, taken: 6.1255 },
  // The figure itself (#3242 review LOW): a finite amount of at least nothing; a negative, a text that
  // overflows or one that is not a number reads nothing, with or without a stamp.
  { amount: -5 }, { amount: -5, taken: 10 }, { amount: '1e400' }, { amount: '1e400', taken: 10 }, { amount: 'abc' },
  { amount: null }, { amount: '500' }, {},
];
// Does the plan have its starting point (hasBase, #3242 review LOW)? A finite number of at least nothing.
// (NaN and Infinity cannot travel in JSON; the tests hold them.)
const HAS_BASE = [{ instalmentBase: 0 }, { instalmentBase: 300.005 }, { instalmentBase: -1 }, { instalmentBase: -0.001 },
  { instalmentBase: '300' }, { instalmentBase: null }, { instalmentBase: true }, {}];
// The plan_recorded floor reads the base the same way (#3245 review): a base that is not a finite number of
// at least nothing counts as nothing, and the rows' floor still stands. Before, a NaN base made the floor
// NaN (nothing refused) and a base of -50 lowered it to 450. `base` is a text read with Number(), so NaN
// and Infinity can travel.
const FLOOR_BASES = ['NaN', '-50', 'Infinity', '0', '50'];
function floorBase(base) {
  const save = (amount) => {
    const o = legacyBook()[0];
    o.instalmentBase = Number(base);
    const r = P.recordPayment(o, { amount, method: 'cash', paidAt: TODAY }, { settings: SAR, clients: [], orders: [o], today: TODAY });
    return { amount, refused: (r && r.refused) || null, floor: r && r.refused ? r.floor : null };
  };
  const o = legacyBook()[0];
  o.instalmentBase = Number(base);
  const floor = P.planFloorOf(o, { settings: SAR });
  return { base, floor, saves: [save(floor - 1), save(floor)] };
}

const vectors = {
  _about: 'scripts/write-plan-row-taken-vectors.js: what a paid plan row holds (#3233 review). recordRowPayment stamps `taken` (its payment + the outside money it absorbed), coverRow stamps the full amount; rowTaken reads taken, or the amount for a row from before. The plan_recorded floor (recordPayment), allocate, the base and collectionTotals read rowTaken. '
    + 'ctx { settings, clients: [], orders: book, today }. Ops in order on the same book: collect = recordRowPayment(N, row, { method: "cash", paidAt: today }, ctx); cover = coverRow(N, row, ctx); sheet = recordPayment(N, { amount, method: "cash", paidAt: today }, ctx); price = N.price = value. '
    + 'After each: ok, reason, paid (a collect\'s take), paidAmount, owes (owedNow), unallocated (allocate), rows [{ id, paid, taken: rowTaken }].',
  cases: CASES.map(run),
  // rowTaken over odd stamps (#3236 review LOW): only a finite, non-negative number or a plain decimal string is a
  // stamp, and a stamp is capped at the row's own figure; anything else reads the figure.
  rowTaken: ROW_TAKEN.map((row) => ({ row, out: r3(PP.rowTaken(row)) })),
  // hasBase: the dialog, applyPlan (a plan without one gets one set), coverRow and recordRowPayment (no_base) read it alike.
  hasBase: HAS_BASE.map((order) => ({ order, out: PP.hasBase(order) })),
  // floorBase: the legacy book (r1 recorded paid at 500, no stamp) with instalmentBase = Number(base).
  // floor = planFloorOf(order, { settings }); saves = recordPayment of floor - 1 (refused plan_recorded, at
  // that floor) and of floor (allowed), each on a fresh book. The rows' 500 holds whatever the base says.
  floorBase: FLOOR_BASES.map(floorBase),
};
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/plan-row-taken-vectors.json is not what the rules say: run node scripts/write-plan-row-taken-vectors.js'); process.exit(1); }
  console.log('plan row taken vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/plan-row-taken-vectors.json');
}
