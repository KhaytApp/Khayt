'use strict';
// Turki, item 96 (a), Dec 10: a restore onto an expired gift card reopens it for 90 days.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const G = require('../lib/gift-card.js');

test('the shared vectors are what the rule says (regenerate with scripts/write-gift-card-reopen-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-gift-card-reopen-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('expired reopens for REOPEN_DAYS; expiring today, later, or never is unchanged', () => {
  assert.equal(G.REOPEN_DAYS, 90);
  const r = G.reopenOnRestore({ code: 'A', balance: 0, expiresAt: '2026-11-30' }, '2026-12-10', 'void', 'J1');
  assert.equal(r.reopened, true);
  assert.equal(r.card.expiresAt, '2027-03-10');
  assert.equal(G.status(r.card, '2026-12-10'), 'used', 'reopened, and the restore itself puts the balance back');
  assert.deepEqual(r.card.reopens, [{ at: '2026-12-10', from: '2026-11-30', to: '2027-03-10', why: 'void', orderId: 'J1' }]);
  for (const expiresAt of ['2026-12-10', '2027-01-01', null, '']) {
    const card = { code: 'A', balance: 0, expiresAt };
    const out = G.reopenOnRestore(card, '2026-12-10', 'void', 'J1');
    assert.equal(out.reopened, false, String(expiresAt));
    assert.equal(out.card, card, 'the same card, untouched');
  }
});

test('pure: the card passed in is never changed', () => {
  const card = { code: 'A', balance: 0, expiresAt: '2026-11-30' };
  const before = JSON.stringify(card);
  G.reopenOnRestore(card, '2026-12-10', 'credit', 'J1');
  assert.equal(JSON.stringify(card), before);
});
