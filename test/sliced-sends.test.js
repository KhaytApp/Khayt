'use strict';
/**
 * A sliced G-code is sent by a one-use token that can only name a G-code main
 * itself wrote (lib/main/sliced-sends.js; Dev Hub, Nov 29).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createSlicedSends, TTL_MS } = require('../lib/main/sliced-sends.js');

const TMP = '/tmp-root';
const OUT = path.join(TMP, 'khayt-slice-abc123');
const G = path.join(OUT, 'plate_1.gcode');
const make = (extra) => {
  let t = 1000;
  const removed = [];
  const s = createSlicedSends(Object.assign({ now: () => t, rmDir: (d) => removed.push(d), tmpDir: TMP }, extra));
  return { s, removed, tick: (ms) => { t += ms; } };
};

test('a token is good once, for the machine it was sliced for', () => {
  const { s } = make();
  const token = s.keep({ gcodePath: G, outDir: OUT, machineId: 'M-U1' });
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.deepEqual(s.take(token, 'M-U1'), { gcodePath: G, outDir: OUT });
  assert.equal(s.take(token, 'M-U1'), null, 'a second send with it is refused');
  assert.equal(s.size(), 0);
});

test('another machine, an unknown or malformed token: refused, and a wrong-machine try spends the token', () => {
  const { s, removed } = make();
  const token = s.keep({ gcodePath: G, outDir: OUT, machineId: 'M-U1' });
  assert.equal(s.take(token, 'M-A1'), null, 'sliced for the U1, not the A1');
  assert.equal(s.take(token, 'M-U1'), null, 'spent by the wrong try');
  assert.deepEqual(removed, [OUT], 'its slice is deleted');
  for (const bad of ['', 'nope', 'f'.repeat(47), 'g'.repeat(48), null, 42, { token }]) assert.equal(s.take(bad, 'M-U1'), null, String(bad));
});

test('only a G-code main itself wrote: a .gcode directly inside a khayt-slice- folder in the temp folder', () => {
  const { s } = make();
  const cases = [
    [path.join(TMP, 'khayt-slice-x', 'a.gcode'), path.join(TMP, 'khayt-slice-x'), true],
    ['/Users/someone/Desktop/a.gcode', '/Users/someone/Desktop', false],
    [path.join(TMP, 'other', 'a.gcode'), path.join(TMP, 'other'), false],
    [path.join(TMP, 'khayt-slice-x', 'a.stl'), path.join(TMP, 'khayt-slice-x'), false],
    [path.join(TMP, 'khayt-slice-x', 'sub', 'a.gcode'), path.join(TMP, 'khayt-slice-x'), false],
    [path.join(TMP, 'khayt-slice-x', '..', 'a.gcode'), path.join(TMP, 'khayt-slice-x'), false],
    [path.join(TMP, 'x', 'khayt-slice-y', 'a.gcode'), path.join(TMP, 'x', 'khayt-slice-y'), false],
  ];
  for (const [g, o, ok] of cases) assert.equal(!!s.keep({ gcodePath: g, outDir: o, machineId: 'M-U1' }), ok, g);
  assert.equal(s.keep({ gcodePath: G, outDir: OUT }), null, 'no machine, no token');
});

test('a token expires; an expired or discarded slice is deleted', () => {
  const { s, removed, tick } = make();
  const a = s.keep({ gcodePath: G, outDir: OUT, machineId: 'M-U1' });
  tick(TTL_MS + 1);
  assert.equal(s.take(a, 'M-U1'), null, 'expired');
  assert.deepEqual(removed, [OUT]);
  const b = s.keep({ gcodePath: G, outDir: OUT, machineId: 'M-U1' });
  assert.equal(s.discard(b), true);
  assert.equal(s.take(b, 'M-U1'), null, 'discarded');
  assert.equal(s.discard(b), false);
});
