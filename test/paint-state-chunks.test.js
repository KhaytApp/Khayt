'use strict';
/**
 * A painted leaf's state, as Orca writes it (Snapmaker/OrcaSlicer 2.4.1 TriangleSelector.cpp):
 * "11", then (state - 3) in 4-bit chunks LSB first, a chunk of 1111 meaning "+15, another chunk
 * follows". Every encoder/decoder here used one chunk, so state 18 (1111) made Orca read the next
 * triangle's bits as its own, and Snapmaker Orca's GUI crashed on import (the BedReady lane,
 * Nov 30: a 32-colour file crashed it every time).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/mf-mesh');
const FS = require('../lib/full-spectrum');

// Orca's own reader, written from TriangleSelector::deserialize, to check against.
function orcaStates(hex, leaves) {
  const bits = M.hexToBits(hex);
  let p = 0;
  const rd = (k) => { let n = 0; for (let i = 0; i < k; i++) n |= (bits[p++] || 0) << i; return n; };
  const out = [];
  for (let l = 0; l < leaves; l++) {
    assert.equal(rd(2), 0, 'a leaf');
    const lo = rd(2);
    if (lo !== 3) { out.push(lo); continue; }
    let num = 0, code;
    while ((code = rd(4)) === 15) num++;
    out.push(code + 15 * num + 3);
  }
  return out;
}

test('every state round-trips, and Orca\'s own reader reads what we write (17, 18, 19, 32, 33…)', () => {
  for (let s = 0; s <= 64; s++) {
    const hex = M.encodeSolidPaint(s);
    assert.equal(M.dominantState(hex), s, `dominantState(${s})`);
    assert.deepEqual([...M.leafStates(hex)], [s], `leafStates(${s})`);
    assert.deepEqual(orcaStates(hex, 1), [s], `Orca reads ${s}`);
  }
  assert.equal(M.encodeSolidPaint(18), '0FC', '18 is 11 + 1111 (+15, go on) + 0000, not a bare 1111');
  assert.equal(M.encodeSolidPaint(17), 'EC', '17 still fits one chunk');
});

test('THE BUG: a state-18 leaf followed by another leaf; both read right, nothing misaligns', () => {
  const bits = [];
  bits.push(0, 0); M.pushPaintState(bits, 18);
  bits.push(0, 0); M.pushPaintState(bits, 1);
  const hex = M.bitsToHex(bits);
  assert.deepEqual(orcaStates(hex, 2), [18, 1], 'Orca reads 18 then 1');
  // What the old one-chunk writer produced for the same two leaves: Orca misreads it.
  const old = [0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0];
  assert.notDeepEqual(orcaStates(M.bitsToHex(old), 2), [18, 1], 'the old encoding is the misaligned one');
});

test('Full Spectrum remaps a source with 18+ states and writes state 18 the way Orca reads it', () => {
  const src = M.encodeSolidPaint(20);                  // a Bambu source's 20th filament
  const out = FS.remapPaintCode(src, (s) => (s === 20 ? 18 : s));
  assert.deepEqual(orcaStates(out, 1), [18]);
  assert.equal(FS.remapPaintCode(M.encodeSolidPaint(5), (s) => s), M.encodeSolidPaint(5), 'small states unchanged');
});

test('a crafted stream of 1111 chunks stops; it does not run away', () => {
  const hex = 'F'.repeat(4000) + 'C';
  const s = M.dominantState(hex);
  assert.ok(Number.isFinite(s) && s < 5000, `bounded (${s})`);
});
