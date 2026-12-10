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

test('#3226 review: a today that is not a real day is refused loudly; a whitespace expiry is no expiry', () => {
  const card = { code: 'A', balance: 0, expiresAt: '2026-11-30' };
  for (const bad of ['2026-12-10T09:00:00.000Z', new Date('2026-12-10T00:00:00Z'), '2026-02-30', '2026-13-45', '', null, undefined]) {
    const r = G.reopenOnRestore(card, bad, 'void', 'J1');
    assert.equal(r.refused, 'bad_today', String(bad));
    assert.equal(r.reopened, false);
    assert.equal(r.card, card, 'the card unchanged');
  }
  assert.equal(G.reopenOnRestore(card, '2026-12-10', 'void', 'J1').refused, undefined, 'a good day is not refused');
  const blank = { code: 'B', balance: 5, expiresAt: '   ' };
  assert.equal(G.status(blank, '2026-12-10'), 'active', 'status() reads spaces as no expiry');
  assert.equal(G.reopenOnRestore(blank, '2026-12-10', 'void', 'J1').reopened, false);
});
