'use strict';
/**
 * The desktop PIN pad's attempt limit: the Mac's numbers and rule
 * (lib/main/pin-lockout.js; OperatorLock.swift).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPinLockout, TRIES, BASE_MS, MAX_MS } = require('../lib/main/pin-lockout.js');

const make = (saved) => {
  let t = 1_000_000;
  let disk = saved || null;
  const L = createPinLockout({ load: () => disk, save: (r) => { disk = r; }, now: () => t });
  return { L, tick: (ms) => { t += ms; }, now: () => t, disk: () => disk };
};

test('the Mac\'s numbers: ten tries, a minute, doubling, never past fifteen minutes', () => {
  assert.equal(TRIES, 10);
  assert.equal(BASE_MS, 60_000);
  assert.equal(MAX_MS, 15 * 60_000);
});

test('nine wrong leave the pad open; the tenth closes it for a minute', () => {
  const { L, now } = make();
  for (let i = 0; i < 9; i++) assert.equal(L.wrong(), 0, `wrong ${i + 1}`);
  assert.equal(L.wrong(), now() + 60_000);
  assert.equal(L.coolingUntil(), now() + 60_000);
});

test('after a cooldown one more wrong closes it again, twice as long, up to fifteen minutes; waiting gives nothing back', () => {
  const { L, tick, now } = make();
  for (let i = 0; i < 10; i++) L.wrong();
  const lengths = [];
  for (let n = 0; n < 6; n++) {
    tick(MAX_MS + 1);
    assert.equal(L.coolingUntil(), 0, 'the cooldown ended by itself');
    const until = L.wrong();
    lengths.push((until - now()) / 60_000);
  }
  assert.deepEqual(lengths, [2, 4, 8, 15, 15, 15]);
});

test('a right one forgives everything; a cooldown is never longer than the cap, whatever the file says', () => {
  const { L, tick, disk } = make();
  for (let i = 0; i < 10; i++) L.wrong();
  tick(BASE_MS + 1);
  L.right();
  assert.deepEqual(disk(), { count: 0, until: 0, lockouts: 0 });
  for (let i = 0; i < 9; i++) assert.equal(L.wrong(), 0, 'ten tries again');
  // A tampered or clock-skewed record cannot hold the pad shut for a year.
  const far = make({ count: 9, until: 1_000_000 + 365 * 24 * 3600_000, lockouts: 99 });
  assert.equal(far.L.coolingUntil(), far.now() + MAX_MS);
});

test('it survives a restart: the record is read back', () => {
  const a = make();
  for (let i = 0; i < 10; i++) a.L.wrong();
  const b = make(a.disk());
  assert.equal(b.L.coolingUntil() > 0, true, 'still cooling after a restart');
  for (const bad of [null, {}, { count: -3, until: 'x', lockouts: 1.5 }]) assert.equal(make(bad).L.coolingUntil(), 0, JSON.stringify(bad));
});
