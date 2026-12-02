/**
 * Printer-fit chips on desktop library tiles — the Mac's rules, case for case
 * (mac/KhaytCore/Tests/KhaytCoreTests/ModelReadinessTests.swift and the rules in
 * LibraryFitChips.swift), so a desktop tile and a Mac tile agree on every printer.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/library-fit-chips.js');

const u1 = { x: 270, y: 270, z: 270 };
const small = { x: 200, y: 200, z: 4.56 };      // the Mac test's own figures
const huge = { x: 1141.57, y: 757.09, z: 207.37 };

test('too big is too big whatever is loaded', () => {
  for (const s of [true, false, null]) assert.equal(C.state(huge, u1, s), 'tooBig');
  assert.equal(C.canStart(C.state(huge, u1, true)), false);
});

test('on the bed, the spools decide', () => {
  assert.equal(C.state(small, u1, true), 'ready');
  assert.equal(C.state(small, u1, false), 'needsSwap');
  assert.equal(C.state(small, u1, null), 'fits');
  assert.ok(C.canStart('ready') && C.canStart('readyTurned'));
  assert.ok(!C.canStart('needsSwap') && !C.canStart('fits'));
});

test('a quarter turn is still ready, and too tall never is', () => {
  const bed = { x: 250, y: 200, z: 250 };
  const long = { x: 190, y: 240, z: 10 };
  assert.equal(C.state(long, bed, true), 'readyTurned');
  assert.equal(C.state(long, bed, null), 'fitsTurned');
  assert.equal(C.state({ x: 190, y: 240, z: 400 }, bed, true), 'tooBig');
});

test('unknown is not a refusal: no bed or no mesh leaves the spools to answer', () => {
  assert.equal(C.state(null, u1, true), 'ready');
  assert.equal(C.state(huge, null, true), 'ready');
  assert.equal(C.state(null, null, null), null);
});

test('a row: ready, then swap, then fits, each in machine order; too big left off; unknown absent', () => {
  const r = C.row([
    { id: 'm1', name: 'Prusa MK4S', state: 'fits' },
    { id: 'm2', name: 'Bambu Lab X1 Carbon', state: 'needsSwap' },
    { id: 'm3', name: 'Snapmaker U1', state: 'readyTurned' },
    { id: 'm4', name: 'Tiny', state: 'tooBig' },
    { id: 'm5', name: 'Unknown', state: null },
    { id: 'm6', name: 'Bambu A1', state: 'ready' },
  ]);
  assert.deepEqual(r.chips.map((c) => [c.machineId, c.tone, c.turned, c.label]), [
    ['m3', 'ready', true, 'U1'], ['m6', 'ready', false, 'Bambu A1'], ['m2', 'swap', false, 'X1 Carbon'], ['m1', 'fits', false, 'Prusa MK4S'],
  ]);
  assert.equal(r.tooBigEverywhere, false);
});

test('too big for every machine that said anything is one chip; nothing known is nothing', () => {
  assert.deepEqual(C.row([{ id: 'a', name: 'A', state: 'tooBig' }, { id: 'b', name: 'B', state: null }]), { chips: [], tooBigEverywhere: true });
  assert.deepEqual(C.row([{ id: 'b', name: 'B', state: null }]), { chips: [], tooBigEverywhere: false });
  assert.deepEqual(C.row([]), { chips: [], tooBigEverywhere: false });
});

test('leading: the Fits-filter machine comes first; unchanged when it has no chip', () => {
  const r = C.row([{ id: 'a', name: 'A', state: 'ready' }, { id: 'b', name: 'B', state: 'fits' }]);
  assert.deepEqual(C.leading(r, 'b').chips.map((c) => c.machineId), ['b', 'a']);
  assert.equal(C.leading(r, 'zzz'), r);
  assert.equal(C.leading(r, null), r);
});

test('short names: the Mac\'s own examples, then an ellipsis', () => {
  assert.equal(C.short('Bambu X1C'), 'Bambu X1C');
  assert.equal(C.short('Snapmaker U1'), 'U1');
  assert.equal(C.short('Prusa CORE One'), 'CORE One');
  assert.equal(C.short('Bambu Lab X1 Carbon'), 'X1 Carbon');
  assert.equal(C.short('Supercalifragilistic'), 'Supercali…');
});

test('shows: every known state but a refusal — the Fits filter keeps exactly those tiles', () => {
  for (const s of ['ready', 'readyTurned', 'needsSwap', 'fits', 'fitsTurned']) assert.ok(C.shows(s), s);
  assert.ok(!C.shows('tooBig') && !C.shows(null));
});

test('visible: at most N chips, the rest are "+N"', () => {
  const r = { chips: [1, 2, 3, 4, 5].map((i) => ({ machineId: String(i) })) };
  assert.deepEqual(C.visible(r, 3).shown.length, 3);
  assert.equal(C.visible(r, 3).more, 2);
  assert.equal(C.visible({ chips: [] }, 3).more, 0);
});
