'use strict';
/**
 * A QC failure asked for from another device: lib/qc-failure.js `plan` held to
 * test/fixtures/qc-fail-route-vectors.json (scripts/write-qc-fail-route-vectors.js),
 * and lib/lan-rest.js orderQcFail, the one write behind POST /api/orders/:id/qc-fail:
 * the failure, the waste row, the grams off the shelf and the ending, never a cancel.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Q = require('../lib/qc-failure.js');
const LanRest = require('../lib/lan-rest.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'qc-fail-route-vectors.json'), 'utf8'));

test('the vectors: every refusal code and both endings are covered', () => {
  assert.ok(V.cases.length >= 50);
  const codes = new Set(V.cases.map((c) => (c.expected.ok ? 'ok:' + c.expected.ending : c.expected.code)));
  for (const must of ['ok:scrap', 'ok:requeue', 'bad_body', 'cancel_not_an_outcome', 'bad_outcome', 'bad_weight',
    'bad_severity', 'not_in_qc', 'scrapped', 'outcome_changed', 'inspector_required', 'wip_blocked', 'move_refused']) {
    assert.ok(codes.has(must), must);
  }
  // Cancelled is never an ending, in any case.
  assert.ok(V.cases.every((c) => !c.expected.ok || Q.OUTCOMES.includes(c.expected.ending)));
  assert.deepEqual([...Q.OUTCOMES], ['scrap', 'requeue']);
});

for (const c of V.cases) {
  test(`plan: ${c.name}`, () => {
    const i = c.input;
    let asked = 0;
    const got = Q.plan(i.order, i.body, { settings: i.settings, gate: (o, to) => { asked++; assert.equal(to, 'pending'); return i.gate; } });
    assert.deepEqual(got, c.expected);
    // The gate is asked only for the move back to Pending, and only once nothing else refused.
    if (got.ok && got.ending === 'scrap') assert.equal(asked, 0);
  });
}

// ── lib/lan-rest.js orderQcFail ─────────────────────────────────────────────

const NOW = Date.parse('2026-12-17T09:00:00.000Z');
const ctx = { nowMs: NOW, rand: 'ab12', today: '2026-12-17' };
function book(qc) {
  return {
    settings: { qc, elecRate: 0.2 },
    machines: [{ id: 'M1', name: 'MK4', powerDraw: 100, wearRate: 1 }],
    inventory: [{ id: 'S1', material: 'PLA', weight: 1000, spoolWeight: 1000, cost: 80 }, { id: 'S2', material: 'PETG', weight: 500, spoolWeight: 1000, cost: 90 }],
    consumables: [],
    wasteLog: [{ id: 'W-old', material: 'PLA', weight: 5 }],
    printLog: [
      { id: 'J1', status: 'qc', project: 'Brackets', material: 'PLA', machineId: 'M1', actualPrintTime: 2,
        parts: [{ id: 'p1', filamentId: 'S1', printWeight: 50, qty: 1 }],
        statusHistory: [{ status: 'qc', at: '2026-12-17T08:00:00.000Z' }] },
      { id: 'J2', status: 'printing', parts: [] },
    ],
  };
}
const frozen = (b) => JSON.stringify(b);

test('QC on: scrapped in QC, the failure and its waste row written, the grams off the spool, one write', () => {
  const cur = book({ enabled: true });
  const was = frozen(cur);
  const r = LanRest.orderQcFail(cur, 'J1', { weight: 20, failureType: 'warping', severity: 'minor', reason: 'lifted', inspector: 'Noura' }, ctx);
  assert.equal(frozen(cur), was, 'the book handed in is not touched');
  assert.equal(r.status, 200);
  assert.equal(r.body.ending, 'scrap');
  const job = r.store.printLog.find((o) => o.id === 'J1');
  assert.equal(job.status, 'qc');
  assert.equal(job.scrapped, true);
  assert.equal(job.qcStatus, 'fail');
  assert.equal(job.inspector, 'Noura');
  assert.deepEqual(job.defects.map((d) => [d.type, d.severity, d.note]), [['warping', 'minor', 'lifted']]);
  assert.equal(job.statusHistory.at(-1).note, 'QC failed');
  assert.equal(r.store.wasteLog.length, 2);
  const w = r.store.wasteLog[0];
  assert.equal(w.id, 'WASTE-' + NOW + '-ab12');
  assert.equal(w.orderId, 'J1');
  assert.equal(w.weight, 20);
  assert.equal(w.date, '2026-12-17');
  assert.equal(w.cost, 1.6);
  assert.ok(w.costMachine > 0 && w.costFull > w.cost, 'the whole cost beside the filament');
  assert.equal(r.store.inventory.find((s) => s.id === 'S1').weight, 980);
  assert.equal(r.store.inventory.find((s) => s.id === 'S2').weight, 500);
  assert.equal(r.body.deducted, 20);
  assert.deepEqual(r.emit.payload.spools.map((s) => [s.id, s.weight]), [['S1', 980]]);
  assert.equal(r.emit.payload.waste.id, w.id);
  assert.deepEqual(r.emit.payload.effects, [{ type: 'webhook', event: 'qc_failed' }]);
  assert.equal(r.emit.channel, 'lan-order-updated');
  assert.equal(r.emit.payload.changed.scrapped, true);
});

test('QC off: back to Pending by the status move, its history noted, what the move owes after qc_failed', () => {
  const r = LanRest.orderQcFail(book({ enabled: false }), 'J1', { weight: 10 }, ctx);
  assert.equal(r.status, 200);
  assert.equal(r.body.ending, 'requeue');
  const job = r.store.printLog.find((o) => o.id === 'J1');
  assert.equal(job.status, 'pending');
  assert.ok(!job.scrapped);
  assert.equal(job.qcStatus, 'fail');
  const last = job.statusHistory.at(-1);
  assert.equal(last.status, 'pending');
  assert.equal(last.note, 'QC failed');
  const types = r.emit.payload.effects.map((e) => e.type + (e.event ? ':' + e.event : ''));
  assert.equal(types[0], 'webhook:qc_failed');
  assert.ok(types.includes('webhook:status_changed'));
  assert.ok(!types.some((t) => t === 'save' || /^toast/.test(t) || t === 'render'), types.join());
  assert.equal(r.store.inventory.find((s) => s.id === 'S1').weight, 990);
});

test('never cancelled: an outcome of cancel is refused and nothing is written', () => {
  for (const qc of [{ enabled: true }, { enabled: false }]) {
    const r = LanRest.orderQcFail(book(qc), 'J1', { outcome: 'cancel', weight: 10 }, ctx);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'cancel_not_an_outcome');
    assert.equal(r.store, undefined);
  }
});

test('refusals write nothing: unknown job, not in QC, scrapped, the setting changed, the move refused', () => {
  const r404 = LanRest.orderQcFail(book({ enabled: true }), 'NOPE', {}, ctx);
  assert.equal(r404.status, 404);
  assert.equal(r404.body.code, 'gone');
  const r1 = LanRest.orderQcFail(book({ enabled: true }), 'J2', { weight: 5 }, ctx);
  assert.deepEqual([r1.status, r1.body.code, r1.store], [409, 'not_in_qc', undefined]);
  const done = LanRest.orderQcFail(book({ enabled: true }), 'J1', {}, ctx).store;
  const again = LanRest.orderQcFail(done, 'J1', { weight: 5 }, ctx);
  assert.deepEqual([again.status, again.body.code, again.store], [409, 'scrapped', undefined]);
  const changed = LanRest.orderQcFail(book({ enabled: true }), 'J1', { outcome: 'requeue' }, ctx);
  assert.deepEqual([changed.status, changed.body.code, changed.body.params], [409, 'outcome_changed', { ending: 'scrap' }]);
  // A WIP limit on Pending refuses the move, and so the failure: nothing booked.
  const full = book({ enabled: false });
  full.settings.wipLimits = { pending: 1 };
  full.settings.wipEnforceHardLimit = true;
  full.printLog.push({ id: 'J3', status: 'pending', parts: [] });
  const wip = LanRest.orderQcFail(full, 'J1', { weight: 5 }, ctx);
  assert.deepEqual([wip.status, wip.body.code, wip.store], [409, 'wip_blocked', undefined]);
  assert.deepEqual(wip.body.params, { col: 'pending', n: 1 });
});

test('the same request on the book it wrote is refused, so a replayed write can never take the grams twice', () => {
  const first = LanRest.orderQcFail(book({ enabled: false }), 'J1', { weight: 10 }, ctx);
  const second = LanRest.orderQcFail(first.store, 'J1', { weight: 10 }, ctx);
  assert.equal(second.status, 409);
  assert.equal(second.store, undefined);
});
