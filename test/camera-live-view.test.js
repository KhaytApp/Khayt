'use strict';
// The camera tile takes the frame's own shape, and opens the larger live view (desktop Figma page
// 268:151, the Mac's 363:221). The shared sizing rule is lib/webcam.js fitBox, with vectors the Mac
// replays; the dialog asks nothing after it closes and never logs the camera's address.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { JSDOM } = require('jsdom');
const W = require('../lib/webcam.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const V = JSON.parse(read('test/fixtures/camera-fit-vectors.json'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const URL_STREAM = 'http://192.168.1.50/webcam/?action=stream';
const URL_SNAP = 'http://192.168.1.50/webcam/?action=snapshot';

test('fitBox vectors (shared with the Mac): the frame\'s own shape, a quarter turn swaps it, 16:9 first, fit in the cap', () => {
  for (const v of V.vectors) assert.deepEqual(W.fitBox(v.frame, v.rotate, v.max), v.out, v.name);
  assert.doesNotThrow(() => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-camera-fit-vectors.js'), '--check']));
});

function world(machine, hub) {
  const dom = new JSDOM('<!doctype html><html><body><div id="modalMount"></div></body></html>', { url: 'http://localhost/' });
  global.window = dom.window;
  global.document = dom.window.document;
  global.CSS = { escape: (s) => String(s) };
  dom.window.hubAPI = hub;
  global.machines = [machine];
  global.t = (k) => k;
  global.escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  global.safeImageSrc = (u) => (/^data:image\/(png|jpeg);base64,/.test(String(u)) ? String(u) : '');
  global.toast = () => {};
  global.KhaytWebcam = W;
  delete require.cache[require.resolve('../renderer/machines.js')];
  const M = require('../renderer/machines.js');
  return { dom, M, done: () => dom.window.close() };
}

test('the live view asks for a snapshot while open, and nothing after Close; the picture is dropped', async () => {
  let asked = 0;
  const hub = { webcamSnapshot: async () => { asked += 1; return { ok: true, dataUrl: 'data:image/png;base64,AAAA' }; } };
  const m = { id: 'M1', name: 'Big U1', webcam: { enabled: true, snapshotUrl: URL_SNAP, rotate: 0 } };
  const w = world(m, hub);
  try {
    w.M.openCameraLive('M1');
    await sleep(20);
    const overlay = document.getElementById('camLiveOverlay');
    assert.ok(overlay, 'open');
    assert.equal(overlay.querySelector('#camLiveTitle').textContent, 'Big U1 · cam.live');
    assert.equal(asked, 1, 'asked once on opening');
    const img = overlay.querySelector('.cam-live-img');
    assert.equal(img.getAttribute('src'), 'data:image/png;base64,AAAA');
    // Before the first frame's size is known: 16:9 inside the cap (720 wide in a wide window).
    const box = overlay.querySelector('.cam-live-frame');
    assert.equal(box.style.width, '720px');
    assert.equal(box.style.height, '405px');
    overlay.querySelector('[data-cam-live="close"]').click();
    assert.equal(document.getElementById('camLiveOverlay'), null, 'gone');
    assert.equal(img.hasAttribute('src'), false, 'the picture is dropped');
    await sleep(1200);
    assert.equal(asked, 1, 'nothing asked after Close');
  } finally { w.done(); }
});

test('Esc closes it too, and a camera error never logs the camera\'s address', async () => {
  let asked = 0;
  const hub = { webcamSnapshot: async () => { asked += 1; throw new Error('connect ECONNREFUSED ' + URL_SNAP); } };
  const m = { id: 'M1', name: 'Big U1', webcam: { enabled: true, snapshotUrl: URL_SNAP } };
  const w = world(m, hub);
  const logged = [];
  const err = console.error;
  console.error = (...a) => logged.push(a.map(String).join(' '));
  try {
    w.M.openCameraLive('M1');
    await sleep(20);
    assert.equal(document.querySelector('.cam-live-msg').textContent, 'cam.offline');
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(document.getElementById('camLiveOverlay'), null, 'Esc closes');
    await sleep(1200);
    assert.equal(asked, 1, 'nothing asked after Esc');
    assert.ok(logged.length >= 1, 'the failure is logged');
    for (const line of logged) assert.doesNotMatch(line, /192\.168|webcam|snapshot\?|action=/, 'no camera address in the log');
  } finally { console.error = err; w.done(); }
});

// The window's CSP allows images only from 'self', data: and blob:, so a stream address in an
// <img> was always blocked, and it put the camera's address in the page. Since Dec 19 2026 the
// desktop shows proxied stills only (lib/webcam.js cameraFeed, canStream: false).
test('a stream-only camera says it is offline, and its address never reaches the page', async () => {
  const hub = { webcamSnapshot: async () => { throw new Error('not for a stream'); } };
  const m = { id: 'M1', name: 'Baby U1', webcam: { enabled: true, streamUrl: URL_STREAM, rotate: 90 } };
  const w = world(m, hub);
  try {
    w.M.openCameraLive('M1');
    const overlay = document.getElementById('camLiveOverlay');
    const img = overlay.querySelector('.cam-live-img');
    assert.equal(img.hasAttribute('src'), false);
    assert.equal(overlay.querySelector('.cam-live-msg').textContent, 'cam.offline');
    assert.ok(!document.documentElement.outerHTML.includes(URL_STREAM), 'the stream address is not in the page');
    // Turned a quarter: a 9:16 box, the picture laid out turned (480×270 before its rotation).
    const box = overlay.querySelector('.cam-live-frame');
    assert.equal(box.style.height, '480px');
    assert.equal(box.style.width, '270px');
    assert.equal(img.style.width, '480px');
    assert.match(img.style.transform, /rotate\(90deg\)/);
    overlay.querySelector('[data-cam-live="close"]').click();
    assert.equal(document.getElementById('camLiveOverlay'), null);
  } finally { w.done(); }
});

test('the tile opens the live view, takes the frame\'s own shape, and the dialog\'s CSS loads in both windows', () => {
  const src = read('renderer/machines.js');
  assert.match(src, /class="mach-cam" data-cam="\$\{m\.id\}" role="button" tabindex="0"[^>]*width:160px;height:90px;/);
  assert.match(src, /const CAM_TILE_MAX = \{ w: 160, h: 160 \};/);
  assert.match(src, /el\.addEventListener\('click', \(\) => openCameraLive\(m\.id\)\);/);
  assert.match(src, /object-fit:contain;/);
  assert.doesNotMatch(src.slice(src.indexOf('async function refreshMachineCameras')), /object-fit:cover/);
  for (const html of ['renderer/index.html', 'renderer/bedready.html']) assert.match(read(html), /css\/camera-live\.css/, html);
});
