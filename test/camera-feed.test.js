'use strict';
// How often a camera is asked, and what each place shows (lib/webcam.js cameraFeed, frameTag,
// frameIsNew), held to test/fixtures/camera-feed-vectors.json for the Mac and the iPhone; and the
// desktop's machine cards actually asking (they never did before Dec 19 2026).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const W = require('../lib/webcam.js');
const V = require('./fixtures/camera-feed-vectors.json');

const ROOT = path.join(__dirname, '..');

test('the printer\'s rate: a card every 2 s, the live view every 1 s', () => {
  assert.equal(W.CAMERA_CARD_EVERY_MS, 2000);
  assert.equal(W.CAMERA_LIVE_EVERY_MS, 1000);
  assert.equal(V.cardEveryMs, W.CAMERA_CARD_EVERY_MS);
  assert.equal(V.liveEveryMs, W.CAMERA_LIVE_EVERY_MS);
});

test('cameraFeed vectors (shared with the Mac and the iPhone)', () => {
  assert.ok(V.feed.length >= 26);
  for (const c of V.feed) assert.deepEqual(W.cameraFeed(c.machine, c.place, c.opts), c.expect, c.name);
});

test('frameTag and frameIsNew vectors', () => {
  for (const c of V.frameTag) assert.equal(W.frameTag(c.hex), c.expect, c.name);
  for (const c of V.frameIsNew) assert.equal(W.frameIsNew(c.lastTag, c.tag), c.expect, c.name);
});

test('a card never holds a stream open when it has a still to poll', () => {
  for (const c of V.feed.filter((x) => x.place === 'card' && x.expect && x.expect.kind === 'stream')) {
    assert.equal(W.snapshotUrlFor(c.machine), '', c.name);
  }
});

test('the proxy tags each frame by its SHA-256 and sends nothing for the frame the caller already has', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'main', 'webcam-proxy.js'), 'utf8');
  assert.match(src, /\{ machineId, since \} = \{\}/);
  assert.match(src, /createHash\('sha256'\)\.update\(buf\)/);
  assert.match(src, /if \(!Webcam\.frameIsNew\(since, tag\)\) return \{ ok: true, unchanged: true, tag \};/);
  // The tag is computed only after every existing check has passed.
  assert.ok(src.indexOf('Webcam.SNAPSHOT_TYPE.test(type)') < src.indexOf("createHash('sha256')"));
  const hex = crypto.createHash('sha256').update(Buffer.from('frame')).digest('hex');
  assert.equal(W.frameTag(hex), 'sha256:' + hex);
});

// ── The desktop's cards ─────────────────────────────────────────────────────
const { JSDOM } = require('jsdom');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STILL_A = 'data:image/png;base64,AAAA';
const STILL_B = 'data:image/png;base64,BBBB';

function world(machine, hub) {
  const dom = new JSDOM('<!doctype html><html><body><div id="modalMount"></div><div class="mach-cam" data-cam="M1"></div></body></html>', { url: 'http://localhost/' });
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

test('a card asks with the tag it shows, keeps the picture on "unchanged", and draws a new frame', async () => {
  const asks = [];
  const answers = [
    { ok: true, dataUrl: STILL_A, tag: 'sha256:' + 'a'.repeat(64) },
    { ok: true, unchanged: true, tag: 'sha256:' + 'a'.repeat(64) },
    { ok: true, dataUrl: STILL_B, tag: 'sha256:' + 'b'.repeat(64) },
  ];
  const hub = { webcamSnapshot: async (o) => { asks.push(o); return answers.shift(); } };
  const m = { id: 'M1', name: 'U1', webcam: { enabled: true, snapshotUrl: 'http://192.168.1.50/server/files/camera/monitor.jpg' } };
  const w = world(m, hub);
  try {
    const tile = document.querySelector('[data-cam="M1"]');
    await w.M.refreshMachineCameras();
    assert.equal(asks[0].since, '', 'the first ask has no tag');
    const img = tile.querySelector('img');
    assert.equal(img.getAttribute('src'), STILL_A);
    await w.M.refreshMachineCameras();
    assert.equal(asks[1].since, 'sha256:' + 'a'.repeat(64), 'the next ask sends the tag it shows');
    assert.equal(tile.querySelector('img'), img, 'unchanged: the same picture stays');
    assert.equal(img.getAttribute('src'), STILL_A);
    await w.M.refreshMachineCameras();
    assert.equal(tile.querySelector('img'), img, 'a new frame goes into the same picture (no flicker)');
    assert.equal(img.getAttribute('src'), STILL_B);
  } finally { w.done(); }
});

test('two callers at once share one pass: each camera is asked once', async () => {
  let asked = 0;
  const hub = { webcamSnapshot: async () => { asked += 1; await sleep(5); return { ok: true, dataUrl: STILL_A, tag: '' }; } };
  const m = { id: 'M1', name: 'U1', webcam: { enabled: true, snapshotUrl: 'http://192.168.1.50/snap' } };
  const w = world(m, hub);
  try {
    await Promise.all([w.M.refreshMachineCameras(), w.M.refreshMachineCameras()]);
    assert.equal(asked, 1);
  } finally { w.done(); }
});

// ── What must hold for a stream (Dev Hub, Dec 19) ─────────────────────────────

test('(a) the window CSP never widens img-src to http:, https:, a LAN address or *', () => {
  const metaOf = (f) => fs.readFileSync(path.join(ROOT, 'renderer', f), 'utf8').match(/img-src ([^;"]+)/)[1].trim();
  assert.equal(metaOf('index.html'), "'self' data: blob:");
  assert.equal(metaOf('bedready.html'), "'self' data: blob:");
  const header = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').match(/"img-src ([^"]+)"/)[1].trim();
  assert.equal(header, "'self' data: blob: https://*.supabase.co", 'the header CSP: only the Bed Ready cover host');
  for (const v of [metaOf('index.html'), header]) {
    assert.doesNotMatch(v, /(^|\s)(https?:|\*)(\s|$)/, 'no bare scheme and no *');
    assert.doesNotMatch(v, /\b(192\.168|10\.|172\.)/, 'no LAN address');
  }
});

test('(a) so the desktop asks with canStream: false, and its pages never get a camera address', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'machines.js'), 'utf8');
  const calls = src.match(/W\.cameraFeed\([^)]*\)/g) || [];
  assert.equal(calls.length, 2, 'the cards and the live view');
  for (const c of calls) assert.match(c, /\{ canStream: false \}/, c);
  assert.doesNotMatch(src, /webcam\.streamUrl\)/, 'the renderer never reads a stream address for an <img>');
  // A camera with both: the live view polls the proxy and never puts the stream in the page.
  let asked = 0;
  const hub = { webcamSnapshot: async () => { asked += 1; return { ok: true, dataUrl: STILL_A }; } };
  const m = { id: 'M1', name: 'Voron', printerApi: { type: 'moonraker', host: '192.168.1.50' },
    webcam: { enabled: true, snapshotUrl: 'http://192.168.1.50/webcam/?action=snapshot', streamUrl: 'http://192.168.1.50/webcam/?action=stream', streamType: 'mjpeg' } };
  const w = world(m, hub);
  try {
    w.M.openCameraLive('M1');
    await sleep(20);
    const img = document.querySelector('#camLiveOverlay .cam-live-img');
    assert.equal(img.getAttribute('src'), STILL_A);
    assert.equal(asked, 1);
    assert.doesNotMatch(document.documentElement.outerHTML, /192\.168\.1\.50/, 'no camera address anywhere in the page');
    document.querySelector('[data-cam-live="close"]').click();
    await w.M.refreshMachineCameras();
    assert.doesNotMatch(document.documentElement.outerHTML, /192\.168\.1\.50/, 'nor on the card');
  } finally { w.done(); }
});

test('(b) no user:password, token, key or password ever reaches a stream address', () => {
  const api = { type: 'moonraker', host: '192.168.1.50' };
  const s = (streamUrl, printerApi = api) => W.mjpegStreamUrlFor({ printerApi, webcam: { enabled: true, streamUrl } });
  for (const q of ['token', 'access_token', 'auth', 'apikey', 'api_key', 'key', 'password', 'pass', 'pwd', 'secret', 'sig', 'signature', 'code', 'access_code', 'Token', 'APIKEY']) {
    assert.equal(s(`http://192.168.1.50/stream?${q}=x`), '', q);
  }
  assert.equal(s('http://u:p@192.168.1.50/stream'), '');
  assert.equal(s('http://u@192.168.1.50/stream'), '');
  assert.equal(s('http://192.168.1.50/webcam/?action=stream'), 'http://192.168.1.50/webcam/?action=stream');
  // A printer that needs a key keeps its own camera on the proxy, which sends the key in a header.
  for (const printerApi of [
    { type: 'octoprint', host: '192.168.1.40', apiKey: 'K' },
    { type: 'prusalink', host: '192.168.1.40', apiKey: 'K' },
    { type: 'bambu', host: '192.168.1.40', accessCode: 'K' },
  ]) {
    assert.equal(s('http://192.168.1.40/webcam/?action=stream', printerApi), '', printerApi.type);
  }
  // Every stream any vector plays is free of all of these.
  for (const c of V.feed.filter((x) => x.expect && x.expect.kind === 'stream')) {
    assert.equal(W.hasCredentialParam(c.expect.url), false, c.name);
    assert.doesNotMatch(c.expect.url, /@/, c.name);
  }
});

test('(c) a redirect away from the camera fails closed: the proxy follows none', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'main', 'webcam-proxy.js'), 'utf8');
  const snap = src.slice(src.indexOf("ipcMain.handle('hub:webcam-snapshot'"));
  assert.match(snap, /redirect: 'manual'/, 'the still is fetched without following redirects');
  for (const status of [301, 302, 303, 307, 308]) {
    assert.deepEqual(W.checkSnapshotHeaders(status, 'image/jpeg', '10'), { ok: false, reason: 'redirect_refused' }, String(status));
  }
  // And it is refused before the body is read or the frame is tagged.
  assert.ok(snap.indexOf('checkSnapshotHeaders') < snap.indexOf('arrayBuffer()'));
  assert.ok(snap.indexOf('checkSnapshotHeaders') < snap.indexOf("createHash('sha256')"));
});

test('the live view skips a frame it already shows, and asks again with its tag', async () => {
  const asks = [];
  const answers = [
    { ok: true, dataUrl: STILL_A, tag: 'sha256:' + 'a'.repeat(64) },
    { ok: true, unchanged: true, tag: 'sha256:' + 'a'.repeat(64) },
  ];
  const hub = { webcamSnapshot: async (o) => { asks.push(o); return answers.shift() || { ok: true, unchanged: true }; } };
  const m = { id: 'M1', name: 'U1', webcam: { enabled: true, snapshotUrl: 'http://192.168.1.50/server/files/camera/monitor.jpg' } };
  const w = world(m, hub);
  try {
    w.M.openCameraLive('M1');
    await sleep(1150);
    const overlay = document.getElementById('camLiveOverlay');
    const img = overlay.querySelector('.cam-live-img');
    assert.equal(asks.length, 2, 'asked on opening, then about a second after the answer');
    assert.equal(asks[1].since, 'sha256:' + 'a'.repeat(64));
    assert.equal(img.getAttribute('src'), STILL_A, 'unchanged keeps the picture');
    assert.equal(overlay.querySelector('.cam-live-msg').hidden, true, 'and says nothing');
    overlay.querySelector('[data-cam-live="close"]').click();
  } finally { w.done(); }
});

test('renderMachines fills the camera tiles and starts the card loop', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'machines.js'), 'utf8');
  const render = src.slice(src.indexOf('function renderMachines()'), src.indexOf('function sizeCameraBox'));
  assert.match(render, /refreshMachineCameras\(\);\s*\n\s*startCameraCards\(\);/);
  const loop = src.slice(src.indexOf('function startCameraCards()'), src.indexOf(' * THE LARGER LIVE VIEW'));
  assert.match(loop, /W\.CAMERA_CARD_EVERY_MS/, 'the card rate comes from lib/webcam.js');
  assert.match(loop, /document\.hidden/, 'a hidden window asks nothing');
  assert.match(loop, /offsetParent !== null/, 'nor does a list that is not on screen');
});
