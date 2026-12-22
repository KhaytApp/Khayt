const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { anchorTimeLeft, mergePollSuccess, mergePollFailure } = require('../lib/printer-poll-cache.js');

/**
 * Time left counted down from the last whole-percent step, not climbing between steps
 * (the Dec 13 printer watch). The vectors are shared with KhaytCore's TimeLeftAnchor.swift,
 * so the desktop's card and the Mac's say the same thing.
 */
const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/time-left-anchor-vectors.json'), 'utf8'));

function viaRule(polls) {
  let anchor = null;
  return polls.map((p) => {
    const out = anchorTimeLeft(anchor, p, p.t * 1000);
    anchor = out.anchor;
    return out.timeRemaining === undefined ? null : out.timeRemaining;
  });
}

// The way the desktop actually runs it: every poll folded into the cache entry by mergePollSuccess.
function viaCache(polls) {
  let entry = null;
  return polls.map((p) => {
    entry = mergePollSuccess(entry, p, p.t * 1000);
    return entry.timeRemaining === undefined ? null : entry.timeRemaining;
  });
}

test('every hand case, through the rule and through the poll cache', () => {
  assert.ok(V.cases.length >= 12);
  for (const c of V.cases) {
    assert.deepEqual(viaRule(c.polls), c.shown, c.name);
    assert.deepEqual(viaCache(c.polls), c.shown, `${c.name} (cache)`);
  }
});

test('the three Dec 13 jobs, through the rule and through the poll cache', () => {
  assert.equal(V.real.length, 3);
  for (const j of V.real) {
    assert.deepEqual(viaRule(j.polls), j.shown, j.name);
    assert.deepEqual(viaCache(j.polls), j.shown, `${j.name} (cache)`);
  }
});

test('anchored is closer to when each job really ended, and never further on the worst poll', () => {
  const meanAbs = (vals, j) => vals.reduce((a, v, i) => a + Math.abs(v - (j.endsAt - j.polls[i].t)), 0) / vals.length;
  const worst = (vals, j) => Math.max(...vals.map((v, i) => Math.abs(v - (j.endsAt - j.polls[i].t))));
  for (const j of V.real) {
    const raw = j.polls.map((p) => p.timeRemaining);
    assert.ok(worst(j.shown, j) <= worst(raw, j) + 1, `${j.name}: worst`);
  }
  // The long job, where a percent is ~7.6 minutes: 5.2 min mean error before, 1.2 after.
  const long = V.real.find((j) => /12h45m/.test(j.name));
  assert.ok(meanAbs(long.shown, long) < meanAbs(long.polls.map((p) => p.timeRemaining), long) / 3);
});

test('a failed poll keeps the anchor; the next answer counts from the step, not from the failure', () => {
  const p = (t, left) => ({ state: 'printing', progressSource: 'm73', filename: 'a.gcode', progress: 40, timeRemaining: left });
  let e = mergePollSuccess(null, p(0, 3600), 0);
  e = mergePollFailure(e, 'timeout', 30000);
  assert.deepEqual(e.timeLeftAnchor, { filename: 'a.gcode', progress: 40, left: 3600, at: 0 });
  e = mergePollSuccess(e, p(60, 3700), 60000);
  assert.equal(e.timeRemaining, 3540);
});

test('a machine that is not printing carries no anchor', () => {
  const e = mergePollSuccess(null, { state: 'complete', progressSource: 'm73', filename: 'a.gcode', progress: 100, timeRemaining: 0 }, 0);
  assert.equal(e.timeLeftAnchor, undefined);
  assert.equal(e.timeRemaining, 0);
});
