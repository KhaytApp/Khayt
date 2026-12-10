'use strict';
// A payment plan's floor holds against the PAID a Record-payment save leaves, not the typed box
// (money fuzz p3, Dec 9; a regression from #3187). Vectors shared with the Mac.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const V = require('./fixtures/plan-floor-delta-vectors.json');

test('plan-floor vectors: refused before anything changes; never a row saying paid for money the job does not hold', () => {
  assert.equal(V.vectors.length, 4);
  for (const v of V.vectors) {
    assert.ok(v.unallocated >= -0.005, v.name);
    if (v.refused) {
      assert.equal(v.refused, 'plan_recorded', v.name);
      assert.deepEqual(v.after, v.before, v.name + ': nothing changed');
    }
  }
  assert.equal(V.vectors[0].refused, 'plan_recorded', 'the p3 story: 1100 typed would leave 800 paid under a 1000 floor');
  assert.equal(V.vectors[2].refused, null, 'a floor the save stays above is recorded');
  // The writer regenerates exactly this file from the rule (it throws on a negative unallocated).
  assert.doesNotThrow(() => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-plan-floor-delta-vectors.js'), '--check']));
});
