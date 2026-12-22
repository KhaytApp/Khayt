'use strict';
// Money fuzz p1/p2 (Dec 9): a payment plan reads what the job owes from the WHOLE book.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the shared vectors are what the rules say (regenerate with scripts/write-plan-chase-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'write-plan-chase-vectors.js'), '--check'], { stdio: 'pipe', env: Object.assign({}, process.env, { TZ: 'UTC' }) });
});

test('the plan dialog, the reminder and the Settings warning are given the book and the customers', () => {
  assert.match(read('renderer/payment-plan-dialog.js'), /const ctxOf = \(\) => \(\{ settings, today: localDateStr\(\), orders: typeof printLog !== 'undefined' \? printLog : \[\],\s*clients: typeof clients !== 'undefined' \? clients : \[\] \}\);/);
  assert.match(read('renderer/notifications.js'), /KhaytPaymentPlan\.dueRows\(o, today, \{ settings, orders: printLog, clients:/);
  assert.match(read('renderer/settings.js'), /KhaytPaymentPlan\.overBilledPlans\(typeof printLog !== 'undefined' \? printLog : \[\], \{ settings, clients:/);
});
