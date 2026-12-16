'use strict';
/**
 * The QC-fail costing vectors (test/fixtures/qc-fail-costing-vectors.json,
 * scripts/write-qc-fail-costing-vectors.js) held to the desktop's own code:
 * renderer/waste.js `failedCostingFor` builds each case's costing, and
 * `attachFailedCost` writes what it costs onto the waste row. The Mac's and
 * the iPhone's side of the same file is
 * mac/KhaytCore/Tests/KhaytCoreTests/QcFailureBookVectorTests.swift, which
 * runs KhaytCore `QcFailureBook.failedCosting` and the engine's real QC
 * failure on the same inputs. No divergences remain (Turki, Dec 16).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('./helpers/qc-fail-costing.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'qc-fail-costing-vectors.json'), 'utf8'));

test('the vectors: 14 cases, covering the meter attempt, no machine and multi-plate, with no divergences', () => {
  assert.equal(V.cases.length, 14);
  const names = V.cases.map((c) => c.name).join('\n');
  for (const must of ['meter attempt', 'no machine', 'multi-plate', 'recorded when it ENDED', 'blank machineId', 'blank tariff']) {
    assert.ok(names.includes(must), must);
  }
  assert.equal(V.cases.filter((c) => c.divergence || c.mac).length, 0);
});

test('a stopped print is costed at the progress recorded when it ended, whatever the printer says now', () => {
  const c = V.cases.find((x) => x.name.includes('recorded when it ENDED'));
  assert.equal(c.input.live.progress, 0);
  assert.equal(c.costing.progress, 40);
  assert.ok(c.attached.costMachine > 0);
});

for (const c of V.cases) {
  test(`desktop: ${c.name}`, () => {
    const i = c.input;
    const got = run({ order: i.order, machines: i.machines, settings: i.settings, ended: i.ended,
      attempt: i.attempt, inspected: i.inspected });
    assert.deepEqual(got.costing, c.costing);
    assert.deepEqual(got.attached, c.attached);
  });
}
