'use strict';
/**
 * The payment plan dialog's Record payment and Covered buttons (renderer/payment-plan-dialog.js
 * collectRow), replayed against the shared vectors (Dev Hub, Dec 10). When the draft is the stored
 * plan and the base is set, a row is collected on the STORED plan; the old path re-saved it first,
 * and a carry that came in after the plan (plan-chase p1: 2 × 500 on 1000, 600 carried) made that
 * save refuse over_owed, so the shop could not collect the 400 that IS owed. A changed draft, or no
 * base, is still saved first. The Mac and the phone run the same rule.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'calculator-cost', 'order-new', 'order-edit']) require('../lib/' + f + '.js');
const PP = require('../lib/payment-plan.js');
require('../renderer/payment-plan-dialog.js');
const D = globalThis.KhaytPaymentPlanDialog;
const CHASE = require('./fixtures/plan-chase-vectors.json');
const APPLY = require('./fixtures/payment-plan-apply-vectors.json');
const clone = (o) => JSON.parse(JSON.stringify(o));
const r3 = (n) => Math.round(n * 1000) / 1000;

test('plan-chase: every collect op through the dialog says what the lib says', () => {
  let replayed = 0;
  for (const c of CHASE.cases) {
    if (!c.ops.some((o) => o.op === 'collect')) continue;
    const book = clone(c.book);
    const N = book.find((o) => o.id === 'N');
    const ctx = { settings: c.settings, clients: [], orders: book, today: c.today };
    c.ops.forEach((op, k) => {
      if (op.op !== 'collect') return;
      const rows = clone(N.instalments);              // the dialog opens on the stored rows
      const r = D.collectRow(N, rows, op.row, 'record', { method: 'cash', paidAt: c.today }, ctx);
      const want = c.said[k];
      const got = { op: 'collect', row: op.row, ok: r.ok, reason: r.reason || null, paid: r.ok ? r3(r.paid) : 0, paidAmount: r3(N.paidAmount || 0), owes: r3(PP.owedNow(N, ctx)) };
      assert.deepEqual(got, want, c.name + ' / ' + op.row);
      replayed += 1;
    });
  }
  assert.ok(replayed >= 2, 'the p1 collects were replayed');
});

test('with #3236: p1 through the dialog stamps what r1 took (400), and a later price rise collects on the stored plan', () => {
  const c = CHASE.cases.find((x) => x.name === 'p1_collect_rows_after_a_carry');
  const book = clone(c.book);
  const N = book.find((o) => o.id === 'N');
  const ctx = { settings: c.settings, clients: [], orders: book, today: c.today };
  const r1 = D.collectRow(N, clone(N.instalments), 'r1', 'record', { method: 'cash', paidAt: c.today }, ctx);
  assert.equal(r1.ok, true, r1.reason);
  const row1 = N.instalments.find((x) => x.id === 'r1');
  assert.equal(row1.taken, 400, 'r1 holds the 400 it took, not its 500');
  assert.equal(PP.rowTaken(row1), 400);
  // The price goes up by 50: the unchanged draft collects r2 on the stored plan, and the floor (400) lets it.
  N.price = 1050;
  assert.equal(D.draftIsStored(N, clone(N.instalments)), true);
  const r2 = D.collectRow(N, clone(N.instalments), 'r2', 'record', { method: 'cash', paidAt: c.today }, ctx);
  assert.equal(r2.ok, true, r2.reason);
  assert.equal(r2.paid, 50);
  assert.equal(N.paidAmount, 450);
  assert.equal(N.instalments.find((x) => x.id === 'r2').taken, 50);
});

test('plan-chase p1: the old save-first path is what refused the 400 still owed', () => {
  const c = CHASE.cases.find((x) => x.name === 'p1_collect_rows_after_a_carry');
  const book = clone(c.book);
  const N = book.find((o) => o.id === 'N');
  const ctx = { settings: c.settings, clients: [], orders: book, today: c.today };
  const before = clone(N);
  const saved = PP.applyPlan(N, clone(N.instalments), ctx);
  assert.equal(saved.ok, false);
  assert.equal(saved.reason, 'over_owed', 'saving the unchanged plan is refused after the carry');
  assert.deepEqual(N, before, 'and wrote nothing');
  assert.equal(D.draftIsStored(N, clone(N.instalments)), true, 'so the dialog does not re-save it');
});

test('the apply vectors\' record and cover cases with a base: the dialog says what the lib says', () => {
  const ctx = { settings: {}, today: '2026-11-18' };
  let replayed = 0;
  for (const c of APPLY.cases) {
    if (c.op !== 'record' && c.op !== 'cover') continue;
    const order = Object.assign(clone(APPLY.base), clone(c.order));
    if (typeof order.instalmentBase !== 'number') continue;   // no base: the dialog asks, then saves first (below)
    const before = clone(order);
    const r = D.collectRow(order, clone(order.instalments || []), c.rowId, c.op, clone(c.payment || null), ctx);
    assert.equal(r.ok, c.want.ok, c.why + ': ' + r.reason);
    if (!c.want.ok) { assert.equal(r.reason, c.want.reason, c.why); assert.deepEqual(order, before, 'a refusal writes nothing: ' + c.why); continue; }
    if (c.want.paidAmount !== undefined) assert.equal(order.paidAmount, c.want.paidAmount, c.why);
    if (c.want.rowRecorded) assert.equal(PP.rowState(order.instalments.find((x) => x.id === c.want.rowRecorded)), 'recorded', c.why);
    replayed += 1;
  }
  assert.ok(replayed >= 5, `${replayed} record/cover cases replayed`);
});

test('PART: a part-covered row is collected on the stored plan, its remainder only', () => {
  const ctx = { settings: {}, today: '2026-11-18' };
  const parts = APPLY.cases.filter((c) => /^PART:/.test(c.why));
  assert.ok(parts.length >= 2);
  for (const c of parts) {
    const order = Object.assign(clone(APPLY.base), clone(c.order));
    const rows = clone(order.instalments);
    assert.equal(D.draftIsStored(order, rows), true, c.why);
    const r = D.collectRow(order, rows, c.rowId, 'record', clone(c.payment), ctx);
    assert.equal(r.ok, c.want.ok, c.why + ': ' + r.reason);
    if (c.want.paidAmount !== undefined) assert.equal(order.paidAmount, c.want.paidAmount, c.why);
  }
});

test('a changed draft, or no base, is saved first, as before', () => {
  const ctx = { settings: {}, today: '2026-11-18' };
  const c = APPLY.cases.find((x) => { const o = Object.assign(clone(APPLY.base), x.order);
    return x.op === 'record' && x.want.ok && typeof o.instalmentBase === 'number' && (o.instalments || []).filter((r) => r.id !== x.rowId).length >= 1; });
  assert.ok(c, 'a record case with another row to edit');
  const order = Object.assign(clone(APPLY.base), clone(c.order));
  const rows = clone(order.instalments);
  const other = rows.find((x) => x.id !== c.rowId && !x.paid) || rows.find((x) => x.id !== c.rowId);
  other.note = 'moved to Friday';
  assert.equal(D.draftIsStored(order, rows), false, 'an edit makes the draft differ');
  const r = D.collectRow(order, rows, c.rowId, 'record', clone(c.payment), ctx);
  assert.equal(r.ok, true, r.reason);
  assert.equal(order.instalments.find((x) => x.id === other.id).note, 'moved to Friday', 'the edit was saved with the payment');
  // Added or removed rows differ too, and a plan without a base is never "stored".
  assert.equal(D.draftIsStored(order, clone(order.instalments).slice(1)), false);
  const noBase = clone(order); delete noBase.instalmentBase;
  assert.equal(D.draftIsStored(noBase, clone(noBase.instalments)), false);
  for (const bad of [NaN, -1, Infinity, '0']) assert.equal(D.draftIsStored(Object.assign(clone(order), { instalmentBase: bad }), clone(order.instalments)), false, 'base ' + String(bad));
  // A refused save still refuses the payment and writes nothing.
  const over = Object.assign(clone(APPLY.base), clone(c.order));
  const big = clone(over.instalments); big.find((x) => !x.paid).amount = 999999;
  const snap = clone(over);
  const r2 = D.collectRow(over, big, c.rowId, 'record', clone(c.payment), ctx);
  assert.equal(r2.ok, false);
  assert.deepEqual(over, snap);
});

test('both buttons go through collectRow; nothing else saves before collecting', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'payment-plan-dialog.js'), 'utf8');
  const body = (name) => { const i = src.indexOf('async function ' + name + '('); return src.slice(i, src.indexOf('\n    }\n', i)); };
  for (const name of ['record', 'cover']) {
    assert.match(body(name), /collectRow\(order, rows, row\.id, '(record|cover)'/, name);
    assert.doesNotMatch(body(name), /applyPlan|recordRowPayment|coverRow/, name + ' calls the lib only through collectRow');
  }
});
