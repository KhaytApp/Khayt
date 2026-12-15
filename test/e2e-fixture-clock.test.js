'use strict';
/**
 * An e2e fixture must not put "today at a fixed time" in the future.
 *
 * scripts/e2e-machine-needs-smoke.mjs stamped a finished print at 00:05 today. Run between
 * midnight and 00:05 (the merge queue at 00:04 UTC, Dec 15), that finish was still to come, so
 * "Bed is clear" stamped before it and the bed stayed waiting: a red queue run that no wait could
 * fix. A fixed hour on TODAY is clamped to the past (Math.min with a moment ago); a fixed hour on
 * an earlier day is always past and fine.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'scripts');
const scripts = fs.readdirSync(DIR).filter((f) => /^e2e-.*\.m?js$/.test(f));

// `const x = new Date(); x.setHours(…)`: today at a fixed time, unclamped.
const UNCLAMPED_TODAY = /\b(\w+)\s*=\s*new Date\(\s*\)\s*;\s*\1\.setHours\(/;

test('the check finds today-at-a-fixed-hour, and lets a clamped or earlier day through', () => {
  assert.match('const today = new Date(); today.setHours(0, 5, 0, 0);', UNCLAMPED_TODAY);
  assert.doesNotMatch('const today = new Date(Math.min(new Date(now).setHours(0, 5, 0, 0), now - 60000));', UNCLAMPED_TODAY);
  assert.doesNotMatch('const yest = new Date(now - 86400000); yest.setHours(18, 40, 0, 0);', UNCLAMPED_TODAY);
});

test('no e2e fixture stamps today at a fixed hour that can still be ahead', () => {
  assert.ok(scripts.length > 10, `found ${scripts.length} e2e scripts`);
  const bad = scripts.filter((f) => UNCLAMPED_TODAY.test(fs.readFileSync(path.join(DIR, f), 'utf8')));
  assert.deepEqual(bad, [], 'clamp it: new Date(Math.min(new Date(now).setHours(h, m), now - 60000))');
});

test('the machine-needs fixture finishes the CORE One print in the past at any hour', () => {
  const src = fs.readFileSync(path.join(DIR, 'e2e-machine-needs-smoke.mjs'), 'utf8');
  const line = src.match(/^const today = (.+);$/m);
  assert.ok(line, 'the today stamp');
  // Evaluate it at 00:04 local, the minute the queue failed: the finish must be before now.
  const at = new Date(2026, 11, 15, 0, 4, 6).getTime();
  const today = new Function('now', `return ${line[1]};`)(at);
  assert.ok(today.getTime() < at, `finish ${today.toISOString()} is before ${new Date(at).toISOString()}`);
  // And after 00:05 it is still 00:05 today, as the screens expect.
  const later = new Date(2026, 11, 15, 9, 0, 0).getTime();
  assert.equal(new Function('now', `return ${line[1]};`)(later).getHours(), 0);
});
