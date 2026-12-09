'use strict';
// A printer's camera tile shows the whole frame, never a crop (Turki, Dec 9; the Mac's tile cut the
// U1's bed). Source pin on renderer/machines.js refreshMachineCameras.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'machines.js'), 'utf8');

test('the camera tile letterboxes (contain), never crops (cover)', () => {
  const fn = src.slice(src.indexOf('async function refreshMachineCameras'), src.indexOf('async function refreshMachineCameras') + 2500);
  assert.match(fn, /object-fit:contain;/);
  assert.doesNotMatch(fn, /object-fit:cover/);
});

test('a camera turned a quarter is laid out in the turned box, so rotated it fills the tile', () => {
  assert.match(src, /const quarter = \[90, 270\]\.includes\(Math\.abs\(\+\(m\.webcam && m\.webcam\.rotate\) \|\| 0\) % 360\);/);
  assert.match(src, /quarter \? 'width:120px;height:160px;flex:none;' : 'width:100%;height:100%;'/);
  // The tile it fits: 160×120, centred, clipped.
  assert.match(src, /class="mach-cam" data-cam="\$\{escapeHtml\(m\.id\)\}" style="[^"]*width:160px;height:120px;[^"]*overflow:hidden;display:flex;align-items:center;justify-content:center;/);
});
