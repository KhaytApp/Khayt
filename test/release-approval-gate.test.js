'use strict';
/**
 * Turki, Dec 5: a desktop release waits for his approval before it is published or submitted to
 * the Store. release.yml's `publish` and `submit-store` jobs run in the `release` environment,
 * whose required reviewer is a repository setting (docs/RELEASE-APPROVAL.md). Pinned here so
 * the gate cannot be dropped from a job by an edit nobody notices.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');

/** The text of one top-level job, up to the next one (two-space indent). */
function job(name) {
  const at = yml.indexOf('\n  ' + name + ':\n');
  assert.ok(at > 0, 'job ' + name + ' exists');
  const rest = yml.slice(at + 1);
  const next = rest.slice(1).search(/\n  [a-z][a-z0-9_-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

test('the jobs that make a release public or send it to the Store wait for the release environment', () => {
  for (const name of ['publish', 'submit-store']) {
    assert.match(job(name), /\n    environment: release\n/, name + ' runs in the release environment');
  }
});

test('the build jobs do not wait: a tag still builds everything into the draft', () => {
  for (const name of ['create-release', 'build-windows', 'build-linux', 'build-mac']) {
    assert.doesNotMatch(job(name), /\n    environment:/, name + ' builds without waiting');
  }
});

test('the settings it needs are written down', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/RELEASE-APPROVAL.md'), 'utf8');
  for (const s of ['Required reviewers', 'Prevent self-review', 'v*', 'without**', 'protection']) assert.ok(doc.includes(s), s);
});
