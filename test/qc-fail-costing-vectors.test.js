'use strict';
/**
 * The QC-fail costing vectors (test/fixtures/qc-fail-costing-vectors.json,
 * scripts/write-qc-fail-costing-vectors.js) held to the desktop's own code:
 * renderer/waste.js `failedCostingFor` builds each case's costing, and
 * lib/failed-print-cost.js `breakdown` costs it. The Mac's side of the same
 * file is mac/KhaytCore/Tests/KhaytCoreTests/QcFailureBookVectorTests.swift,
 * which runs KhaytCore `QcFailureBook.failedCosting` (moved from the Mac app
 * so the iPhone runs it too).
 *
 * Three cases are NAMED divergences: both apps' answers recorded, neither
 * fixed here (a decision, not a bug fix in a move).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('./helpers/qc-fail-costing.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'qc-fail-costing-vectors.json'), 'utf8'));

test('the vectors: 13 cases, the meter attempt, no machine, multi-plate, and the three known divergences', () => {
  assert.equal(V.cases.length, 13);
  const names = V.cases.map((c) => c.name).join('\n');
  for (const must of ['meter attempt', 'no machine', 'multi-plate']) assert.match(names, new RegExp(must));
  assert.deepEqual(V.cases.filter((c) => c.divergence).map((c) => c.divergence),
    ['blank-elecRate', 'progress-source', 'blank-machine-id']);
});

for (const c of V.cases) {
  test(`desktop: ${c.name}`, () => {
    const i = c.input;
    const got = run({ order: i.order, machines: i.machines, settings: i.settings, ended: i.ended,
      attempt: i.attempt, inspected: i.inspected });
    assert.deepEqual(got.costing, c.desktop.costing);
    assert.deepEqual(got.cost, c.desktop.cost);
    if (!c.divergence) { assert.equal(c.mac, undefined, 'the Mac answers the same'); return; }
    // The Mac's recorded costing, costed by the same rule.
    const mac = run({ order: i.order, costingOverride: c.mac.costing });
    assert.deepEqual(mac.cost, c.mac.cost);
    assert.equal(c.moneyDiffers, JSON.stringify(mac.cost) !== JSON.stringify(c.desktop.cost));
  });
}
