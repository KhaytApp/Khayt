'use strict';
/**
 * The payment plan's S1 rule (lib/payment-plan.js) as shared vectors, for the native Swift port the
 * iPhone and the Mac use (KhaytCore PaymentPlanRules, #3192). The Swift replays every vector
 * (PaymentPlanRulesVectorTests); this keeps the file what the rule says.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

test('the vectors are what lib/payment-plan.js says (regenerate with scripts/write-payment-plan-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-payment-plan-vectors.js'), '--check'], { stdio: 'pipe' });
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/payment-plan-vectors.json'), 'utf8'));
  assert.ok(file.vectors.length >= 250);
  const reasons = new Set(file.vectors.map((v) => v.apply.reason));
  for (const r of ['over_owed', 'paid_row_locked', 'paid_needs_payment', 'bad_amount', 'voided', 'cancelled']) assert.ok(reasons.has(r), r);
  const first = file.vectors[0];
  assert.equal(first.apply.ok, true);
  assert.equal(first.apply.instalmentBase, 380, 'a new plan keeps what was paid as its base');
  assert.deepEqual(file.monthly[1].schedule.map((s) => s.dueDate), ['2026-02-28', '2026-03-30', '2026-04-29'], 'a plan made on the 31st does not skip February');
});
