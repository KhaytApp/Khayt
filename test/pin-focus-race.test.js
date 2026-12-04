'use strict';
/**
 * e2e-pin-recovery flake (Dec 3): "timed out … waiting for the new-PIN fields to hold 12 / 12";
 * the CI pad read `newA: "1212", newB: "", focused: "pinNewA"`. Not the test's typing: the new-PIN
 * step focused its first field 30 ms AFTER it was drawn, so whoever had already moved to the second
 * field (the test, a fast hand, a password manager) had focus pulled back mid-entry. The deferred
 * focus now leaves focus alone once it is inside the dialog (renderer/ops-locations.js
 * focusUnlessMoved). This replays the CI order deterministically, with fake timers.
 */
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

function draw(doc) {
  const overlay = doc.createElement('div');
  overlay.id = 'pinPadOverlay';
  overlay.innerHTML = '<input id="pinNewA"><input id="pinNewB">';
  doc.body.appendChild(overlay);
  return { overlay, a: overlay.querySelector('#pinNewA'), b: overlay.querySelector('#pinNewB') };
}
// What Playwright's fill does: focus the field, then insert into WHATEVER is focused.
function fillLikePlaywright(doc, el, text, between) {
  el.focus();
  if (between) between();
  doc.activeElement.value = (doc.activeElement.value || '') + text;
}

test('the CI order, replayed: the second field is being filled when the deferred focus fires', () => {
  const dom = setupDom();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const doc = globalThis.document;
    require('../renderer/ops-locations.js');
    const focusUnlessMoved = globalThis.focusUnlessMoved || globalThis.window.focusUnlessMoved;
    assert.equal(typeof focusUnlessMoved, 'function');

    // The OLD rule (a bare deferred focus): reproduces the CI pad exactly.
    let w = draw(doc);
    setTimeout(() => w.a.focus(), 30);
    fillLikePlaywright(doc, w.a, '12');
    fillLikePlaywright(doc, w.b, '12', () => mock.timers.tick(30));
    assert.deepEqual([w.a.value, w.b.value, doc.activeElement.id], ['1212', '', 'pinNewA'], 'the old rule loses the second field');
    w.overlay.remove();

    // The NEW rule: the same order, both fields hold what was typed.
    w = draw(doc);
    focusUnlessMoved(w.overlay, w.a, 30);
    fillLikePlaywright(doc, w.a, '12');
    fillLikePlaywright(doc, w.b, '12', () => mock.timers.tick(30));
    assert.deepEqual([w.a.value, w.b.value, doc.activeElement.id], ['12', '12', 'pinNewB']);
    w.overlay.remove();

    // And when nobody has moved yet, it still puts the cursor in the first field.
    w = draw(doc);
    focusUnlessMoved(w.overlay, w.a, 30);
    mock.timers.tick(30);
    assert.equal(doc.activeElement.id, 'pinNewA');
    // A step already replaced by the time the timer fires is left alone.
    const gone = draw(doc);
    focusUnlessMoved(gone.overlay, gone.a, 30);
    gone.overlay.remove();
    assert.doesNotThrow(() => mock.timers.tick(30));
  } finally { mock.timers.reset(); dom.teardown(); }
});

test('both pin-pad steps use it: no bare deferred focus is left on the recovery or new-PIN step', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/ops-locations.js'), 'utf8');
  const pad = src.slice(src.indexOf('function openPinPadModal'), src.indexOf('function currentOperatorRoleKey'));
  assert.match(pad, /focusUnlessMoved\(overlay, input, 30\);/);
  assert.match(pad, /focusUnlessMoved\(overlay, a, 30\);/);
  assert.doesNotMatch(pad, /setTimeout\(\(\) => (input|a)\?\.focus\(\), 30\)/);
});

test('no dialog defers a bare focus any more (#2974 follow-up): every one goes through focusUnlessMoved', () => {
  const dir = path.join(__dirname, '..', 'renderer');
  const bare = /setTimeout\(\(\) => [^;]*\.focus\(\)/;
  // printfiles.js focuses its own inline name / search field at 0 ms and selects it: not a dialog.
  const allowed = new Set(['printfiles.js']);
  const found = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js') && !allowed.has(x))) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
      if (bare.test(line) && !/^\s*\*/.test(line)) found.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(found, []);
  assert.match(fs.readFileSync(path.join(dir, 'util.js'), 'utf8'), /function focusUnlessMoved\(overlay, el, ms\)/, 'one helper, in util.js (both entry points load it)');
});
