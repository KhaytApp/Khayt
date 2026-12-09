'use strict';
// scripts/ci-full-gate.sh decides whether a PULL REQUEST runs the heavy Mac and
// iPhone jobs itself (the merge queue always does). Dec 1 2026.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ci-full-gate.sh');

function gate(files, { label = false, drift = false } = {}) {
  const out = execFileSync('bash', [SCRIPT], {
    input: files.join('\n') + '\n',
    env: { ...process.env, FULL_LABEL: String(label), DRIFT: String(drift) },
    stdio: ['pipe', 'pipe', 'ignore'],
  }).toString().trim();
  return out === 'full=true';
}

test('a PR with no risky path and no label skips the heavy jobs', () => {
  assert.equal(gate(['lib/order-new.js', 'renderer/app.js', 'changelog.d/x.md']), false);
  assert.equal(gate(['mac/KhaytCore/Sources/KhaytApp/Shop.swift']), false, 'the Mac app alone: the queue tests it');
});

test('the full-ci label, or a bundled lib/ file changed without its synced copy, runs them', () => {
  assert.equal(gate(['lib/order-new.js'], { label: true }), true);
  assert.equal(gate(['lib/order-new.js'], { drift: true }), true);
});

test('KhaytCore sources, ios/, the workflows and the Swift package run them', () => {
  for (const p of ['mac/KhaytCore/Sources/KhaytCore/Engine.swift',
                   'ios/KhaytCompanion/Views/Queue.swift', '.github/workflows/ci.yml', '.github/workflows/ios-contract.yml',
                   'mac/KhaytCore/Package.swift', 'mac/KhaytCore/Package.resolved']) {
    assert.equal(gate(['README.md', p]), true, p);
  }
  // The synced copies run them too (Dev Hub, Dec 7: the #3097 money review found a Swift caller of a
  // changed lib rule that a skipped Mac job never tested). Withdraws the Dec 1 exemption.
  assert.equal(gate(['lib/order-new.js', 'mac/KhaytCore/Sources/KhaytCore/JS/order-new.js']), true);
  assert.equal(gate(['mac/KhaytCore/Sources/KhaytCore/JS/order-new.js', 'mac/KhaytCore/Sources/KhaytCore/Engine.swift']), true);
  // Near misses are not risky.
  assert.equal(gate(['mac/KhaytCore/Sources/KhaytApp/KhaytCoreNotes.swift', 'docs/ios/notes.md']), false);
});

test('both workflows ask the gate on pull_request only, and the merge queue never does', () => {
  for (const wf of ['ci.yml', 'ios-contract.yml']) {
    const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', wf), 'utf8');
    assert.match(text, /scripts\/ci-full-gate\.sh/, `${wf} uses the gate`);
    assert.match(text, /\[ "\$EVENT" = "pull_request" \]/, `${wf} gates pull_request only`);
    assert.match(text, /types: \[opened, synchronize, reopened, labeled\]/, `${wf} reruns when full-ci is added`);
  }
});
