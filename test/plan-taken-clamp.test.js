'use strict';
// #3236 review LOW: a row's `taken` stamp is a finite, non-negative number (or a plain decimal string), capped
// at the row's figure. lib/payment-plan.js rowTaken and the plan_recorded floor in lib/order-payment.js read it
// by the same rule; this holds the floor's copy to rowTaken over the shared vectors' odd stamps.
const { test } = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const PP = require('../lib/payment-plan.js');
const P = require('../lib/order-payment.js');
const V = require('./fixtures/plan-row-taken-vectors.json');
const clone = (o) => JSON.parse(JSON.stringify(o));

test('rowTaken over the odd stamps: only real numbers count, capped at the figure', () => {
  for (const { row, out } of V.rowTaken) assert.equal(Math.round(PP.rowTaken(row) * 1000) / 1000, out, JSON.stringify(row));
  // Values JSON cannot carry: NaN and Infinity are no stamp.
  assert.equal(PP.rowTaken({ amount: 500, taken: NaN }), 500);
  assert.equal(PP.rowTaken({ amount: 500, taken: Infinity }), 500);
});

test('the plan_recorded floor reads each row by the same rule as rowTaken', () => {
  const ctx = { settings: { currency: 'SAR' }, today: '2026-12-10' };
  let checked = 0;
  for (const { row } of V.rowTaken) {
    const held = PP.rowTaken(row);
    if (!(held >= 0.02)) continue;   // a floor of nothing refuses nothing
    const order = { id: 'N', status: 'completed', price: 1000, paidAmount: 1000, instalmentBase: 0, paymentStatus: 'partial',
      instalments: [Object.assign({ id: 'r1', paid: true, recorded: true }, clone(row))] };
    const below = P.recordPayment(clone(order), { amount: Math.round((held - 0.01) * 100) / 100, method: 'cash', paidAt: '2026-12-10' }, ctx);
    assert.equal(below.refused, 'plan_recorded', 'below ' + JSON.stringify(row));
    const at = P.recordPayment(clone(order), { amount: Math.round(held * 100) / 100, method: 'cash', paidAt: '2026-12-10' }, ctx);
    assert.notEqual(at.refused, 'plan_recorded', 'at ' + JSON.stringify(row));
    checked += 1;
  }
  assert.ok(checked >= 15, `${checked} stamps checked against the floor`);
});

test('the dialog asks about the base applyPlan will save: paid rows read by rowTaken, not their figure', () => {
  require('../renderer/payment-plan-dialog.js');
  const D = globalThis.KhaytPaymentPlanDialog;
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [], today: '2026-12-10' };
  // A plan from before the base was kept: r1 (500) was collected short at 400, and 300 came in outside the plan.
  const order = { id: 'N', status: 'completed', price: 1200, paidAmount: 700, paymentStatus: 'partial',
    instalments: [{ id: 'r1', amount: 500, taken: 400, paid: true, recorded: true }, { id: 'r2', amount: 500, paid: false }] };
  const rows = clone(order.instalments);
  const asked = D.noBaseFigure(order, rows, 2);
  assert.equal(asked, 300);   // reading the figure (500) would have asked about 200
  const saved = clone(order);
  ctx.orders = [saved];
  const r = PP.applyPlan(saved, rows, ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(saved.instalmentBase, asked);
  // A legacy row with no stamp reads its figure, as before; odd stamps read as no stamp.
  assert.equal(D.noBaseFigure({ paidAmount: 700 }, [{ id: 'a', amount: 500, paid: true }], 2), 200);
  assert.equal(D.noBaseFigure({ paidAmount: 700 }, [{ id: 'a', amount: 500, taken: ' ', paid: true }], 2), 200);
  assert.equal(D.noBaseFigure({ paidAmount: 700 }, [{ id: 'a', amount: 500, taken: 900, paid: true }], 2), 200);
  // Never below nothing.
  assert.equal(D.noBaseFigure({ paidAmount: 100 }, [{ id: 'a', amount: 500, paid: true }], 2), 0);
});

// #3242 review LOWs (Fable, Dec 11).
test('LOW 1: the figure the dialog asks is the one applyPlan saves, to the thousandth', () => {
  require('../renderer/payment-plan-dialog.js');
  const D = globalThis.KhaytPaymentPlanDialog;
  // SAR (2 places), paid 700.005, r1 took 400: at the job's places it asked 300.01 and saved 300.005.
  const order = { id: 'N', status: 'completed', price: 1200, paidAmount: 700.005, paymentStatus: 'partial',
    instalments: [{ id: 'r1', amount: 500, taken: 400, paid: true, recorded: true }, { id: 'r2', amount: 500, paid: false }] };
  const asked = D.noBaseFigure(order, clone(order.instalments));
  const saved = clone(order);
  assert.equal(PP.applyPlan(saved, clone(order.instalments), { settings: { currency: 'SAR' }, clients: [], orders: [saved], today: '2026-12-11' }).ok, true);
  assert.equal(asked, 300.005);
  assert.equal(saved.instalmentBase, asked);
});

test('LOW 2: a row figure counts only as a finite amount of at least nothing, in rowTaken and the floor alike', () => {
  for (const row of [{ amount: -5 }, { amount: -5, taken: 10 }, { amount: '1e400' }, { amount: '1e400', taken: 10 }, { amount: NaN }, { amount: Infinity }, { amount: -Infinity, taken: 3 }]) {
    assert.equal(PP.rowTaken(row), 0, JSON.stringify(row) + ' ' + String(row.amount));
  }
  assert.equal(PP.rowTaken({ amount: '500' }), 500);
  // The floor's copy agrees: a plan whose only paid row has a negative figure holds nothing up.
  const ctx = { settings: { currency: 'SAR' }, today: '2026-12-11' };
  const order = { id: 'N', status: 'completed', price: 1000, paidAmount: 100, instalmentBase: 0, paymentStatus: 'partial',
    instalments: [{ id: 'r1', amount: -5, taken: 10, paid: true, recorded: true }] };
  assert.notEqual(P.recordPayment(clone(order), { amount: 0.01, method: 'cash', paidAt: '2026-12-11' }, ctx).refused, 'plan_recorded');
});

test('LOW 3: one reading of "has a base" for the dialog, applyPlan and the collect paths', () => {
  require('../renderer/payment-plan-dialog.js');
  const D = globalThis.KhaytPaymentPlanDialog;
  for (const b of [0, 300.005]) assert.equal(PP.hasBase({ instalmentBase: b }), true, String(b));
  for (const b of [NaN, Infinity, -1, -0.001, '300', null, true, undefined]) assert.equal(PP.hasBase({ instalmentBase: b }), false, String(b));
  assert.equal(PP.hasBase(null), false);
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [], today: '2026-12-11' };
  const rows = [{ id: 'r1', amount: 400, paid: false }, { id: 'r2', amount: 400, paid: false }];   // the 800 owed
  for (const bad of [NaN, -50]) {
    const order = { id: 'N', status: 'completed', price: 1000, paidAmount: 200, paymentStatus: 'partial', instalmentBase: bad, instalments: clone(rows) };
    ctx.orders = [order];
    // The dialog does not collect on a stored plan with no real base...
    assert.equal(D.draftIsStored(order, clone(rows)), false, String(bad));
    // ...the lib refuses to collect on it (no_base) rather than read a negative or NaN start; with no
    // base nothing is outside the plan, so nothing is covered either...
    assert.equal(PP.recordRowPayment(clone(order), 'r1', { method: 'cash', paidAt: '2026-12-11' }, ctx).reason, 'no_base', String(bad));
    assert.equal(PP.coverRow(clone(order), 'r1', ctx).reason, 'not_covered', String(bad));
    // ...and saving it sets the base, as for a plan from before the base was kept.
    const saved = clone(order);
    saved.instalmentBase = bad;
    ctx.orders = [saved];
    assert.equal(PP.applyPlan(saved, clone(rows), ctx).ok, true, String(bad));
    assert.equal(saved.instalmentBase, 200, String(bad));
    assert.equal(D.draftIsStored(saved, clone(saved.instalments)), true, String(bad));
  }
  // collectionTotals and allocate read it the same way: a negative base is no base.
  const paidRow = [{ id: 'p', amount: 100, paid: true }];
  assert.equal(PP.collectionTotals({ price: 1000, paidAmount: 0, instalments: paidRow, instalmentBase: -50 }).paidAmount, 100);
  assert.equal(PP.collectionTotals({ price: 1000, paidAmount: 0, instalments: paidRow, instalmentBase: 50 }).paidAmount, 150);
  assert.equal(PP.allocate({ paidAmount: 100, instalmentBase: -50, instalments: [] }, ctx).unallocated, 0);
});

test('the shared vectors: hasBase', () => {
  for (const { order, out } of V.hasBase) assert.equal(PP.hasBase(order), out, JSON.stringify(order));
});

test('#3245 review: the plan_recorded floor reads the base by hasBase and keeps the rows', () => {
  const SAR = { currency: 'SAR', shopName: 'S' };
  const book = (base) => ({ id: 'N', status: 'completed', date: '2026-12-01', price: 1000, paidAmount: 500, paymentStatus: 'partial', instalmentBase: base,
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-05', paid: true, paidAt: '2026-12-05', recorded: true, method: 'cash' },
      { id: 'r2', amount: 500, dueDate: '2026-12-08', paid: false, paidAt: null }] });
  const save = (o, amount) => P.recordPayment(o, { amount, method: 'cash', paidAt: '2026-12-11' },
    { settings: SAR, clients: [], orders: [o], today: '2026-12-11' });
  for (const base of [NaN, -50, Infinity, -Infinity]) {
    // planFloorOf (the take-back's floor): the rows' 500, never NaN and never 450.
    assert.equal(P.planFloorOf(book(base), { settings: SAR }), 500, String(base));
    // The payment sheet: 499 is refused at a floor of 500, and 500 is allowed.
    const below = save(book(base), 499);
    assert.equal(below && below.refused, 'plan_recorded', String(base));
    assert.equal(below.floor, 500, String(base));
    const at = save(book(base), 500);
    assert.ok(!(at && at.refused), String(base));
  }
  // A real base still adds: 50 + the rows' 500.
  assert.equal(P.planFloorOf(book(50), { settings: SAR }), 550);
  // A job with no base number at all has no plan floor, as before.
  assert.equal(P.planFloorOf(book(undefined), { settings: SAR }), null);
  // The floor counts what a row took, not its figure (r1 collected short at 400).
  const short = book(0);
  short.instalments[0].taken = 400;
  assert.equal(P.planFloorOf(short, { settings: SAR }), 400);
});

test('the shared vectors: floorBase (the rows\' floor holds whatever the base says)', () => {
  const SAR = { currency: 'SAR', shopName: 'S' };
  const legacy = (base) => ({ id: 'N', status: 'completed', date: '2026-12-01', price: 1000, paidAmount: 500, paymentStatus: 'partial', instalmentBase: Number(base),
    instalments: [{ id: 'r1', amount: 500, dueDate: '2026-12-05', note: '', paid: true, paidAt: '2026-12-05', recorded: true, method: 'cash' },
      { id: 'r2', amount: 500, dueDate: '2026-12-08', note: '', paid: false, paidAt: null }] });
  assert.deepEqual(V.floorBase.map((x) => x.base), ['NaN', '-50', 'Infinity', '0', '50']);
  for (const { base, floor, saves } of V.floorBase) {
    assert.equal(P.planFloorOf(legacy(base), { settings: SAR }), floor, base);
    assert.equal(floor, base === '50' ? 550 : 500, base);
    for (const s of saves) {
      const o = legacy(base);
      const r = P.recordPayment(o, { amount: s.amount, method: 'cash', paidAt: V.cases[0].today }, { settings: SAR, clients: [], orders: [o], today: V.cases[0].today });
      assert.equal((r && r.refused) || null, s.refused, base + ' ' + s.amount);
      if (s.refused) assert.equal(r.floor, s.floor, base);
    }
  }
});
