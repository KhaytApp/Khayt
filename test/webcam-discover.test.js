'use strict';
// "A camera answers on this printer" (Mac #3161, desktop Figma 258:151): main's hub:webcam-discover runs
// lib/webcam.js discoverySteps on the machine's own host, read-only, and the card offers what answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { registerWebcamProxy } = require('../lib/main/webcam-proxy.js');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

function harness(machines, routes) {
  const handlers = {};
  registerWebcamProxy({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, path, lanServerStore: { machines } });
  const asked = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    asked.push({ url: String(url), redirect: opts && opts.redirect });
    const r = routes(String(url));
    if (!r) return new Response('nope', { status: 404 });
    return new Response(r.body, { status: r.status || 200, headers: r.headers || {} });
  };
  return { discover: (id) => handlers['hub:webcam-discover'](null, { machineId: id }), asked, restore: () => { global.fetch = realFetch; } };
}

const u1 = { id: 'U1', name: 'Baby U1', printerApi: { type: 'moonraker', host: '192.168.1.50', port: 7125 } };

test('a U1 on stock firmware: no registered camera, but its camera folder holds monitor.jpg, which answers', async () => {
  const h = harness([u1], (url) => {
    if (url.includes('/server/webcams/list')) return { body: JSON.stringify({ result: { webcams: [] } }), headers: { 'content-type': 'application/json' } };
    if (url.includes('/server/files/list?root=camera')) return { body: JSON.stringify({ result: [{ path: 'monitor.jpg', modified: 1765180000, size: 100 }] }), headers: { 'content-type': 'application/json' } };
    if (url.includes('/server/files/camera/monitor.jpg')) return { body: JPEG, headers: { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) } };
    return null;
  });
  try {
    const r = await h.discover('U1');
    assert.equal(r.ok, true);
    assert.equal(r.source, 'camera_files');
    assert.match(r.found.snapshotUrl, /:7125\/server\/files\/camera\/monitor\.jpg$/);
    assert.equal(r.kind, 'new');
    // Read-only, on the printer's own host, never following a redirect.
    assert.ok(h.asked.every((a) => a.redirect === 'manual'), 'no redirects');
    assert.ok(h.asked.every((a) => new URL(a.url).hostname === '192.168.1.50'), 'own host only');
  } finally { h.restore(); }
});

test('nothing answers: no offer, and a redirect or a non-image is never taken as a camera', async () => {
  const h = harness([u1], (url) => {
    if (url.includes('8080')) return { status: 302, body: '', headers: { location: 'http://203.0.113.9/x.jpg' } };
    if (url.includes('/webcam/')) return { body: '<html>login</html>', headers: { 'content-type': 'text/html' } };
    return null;
  });
  try {
    const r = await h.discover('U1');
    assert.equal(r.ok, true);
    assert.equal(r.found, null);
    assert.ok(!h.asked.some((a) => a.url.includes('203.0.113.9')), 'the redirect target was never asked');
  } finally { h.restore(); }
});

test('the saved camera answering again is "same", which the card never offers', async () => {
  const saved = { ...u1, webcam: { enabled: true, snapshotUrl: 'http://192.168.1.50:7125/server/files/camera/monitor.jpg' } };
  const h = harness([saved], (url) => (url.endsWith('monitor.jpg') ? { body: JPEG, headers: { 'content-type': 'image/jpeg' } } : null));
  try {
    const r = await h.discover('U1');
    assert.equal(r.kind, 'same');
  } finally { h.restore(); }
});

test('an unknown machine is refused; a list too large is not read', async () => {
  const h = harness([u1], (url) => (url.includes('/list') ? { body: 'x', headers: { 'content-length': String(10 * 1024 * 1024), 'content-type': 'application/json' } } : null));
  try {
    assert.equal((await h.discover('nope')).error, 'unknown_machine');
    const r = await h.discover('U1');
    assert.equal(r.found, null);
    assert.ok(r.tried.some((x) => x.error === 'too_large'));
  } finally { h.restore(); }
});

test('own host only: a camera list naming another LAN address is not asked and not offered', async () => {
  const h = harness([u1], (url) => {
    if (url.includes('/server/webcams/list')) return { body: JSON.stringify({ result: { webcams: [{ name: 'cam', enabled: true, snapshot_url: 'http://192.168.1.77/snap.jpg', stream_url: 'http://192.168.1.77/stream' }] } }), headers: { 'content-type': 'application/json' } };
    if (url.includes('192.168.1.77')) return { body: JPEG, headers: { 'content-type': 'image/jpeg' } };
    return null;
  });
  try {
    const r = await h.discover('U1');
    assert.equal(r.found, null);
    assert.ok(!h.asked.some((a) => a.url.includes('192.168.1.77')), 'the other address was never asked');
    assert.ok(r.tried.some((x) => x.error === 'other_host'));
  } finally { h.restore(); }
});

test('Turn on through applyEdit: a U1 dead :8080 stream is dropped; a stream on its own address or rtsp is kept', () => {
  const ME = require('../lib/machine-edit.js');
  const api = { type: 'moonraker', host: '192.168.1.50', port: 7125 };
  const still = 'http://192.168.1.50:7125/server/files/camera/monitor.jpg';
  const run = (webcam) => { const m = { id: 'U1', printerApi: api, webcam }; ME.applyEdit(m, { webcam: { snapshotUrl: still, enabled: true } }, {}); return m.webcam; };
  const dead = run({ enabled: false, snapshotUrl: 'http://192.168.1.50:8080/?action=snapshot', streamUrl: 'http://192.168.1.50:8080/?action=stream' });
  assert.equal(dead.streamUrl, '');
  assert.equal(dead.snapshotUrl, still);
  assert.equal(dead.enabled, true);
  const own = run({ enabled: false, snapshotUrl: 'http://192.168.1.50/webcam/?action=snapshot', streamUrl: 'http://192.168.1.50:8080/?action=stream' });
  assert.equal(own.streamUrl, 'http://192.168.1.50:8080/?action=stream');
  const rtsp = run({ enabled: false, snapshotUrl: 'http://192.168.1.50:8080/?action=snapshot', streamUrl: 'rtsp://192.168.1.50:8080/live' });
  assert.equal(rtsp.streamUrl, 'rtsp://192.168.1.50:8080/live');
});

test('a printer address on this computer (loopback) is refused before anything is fetched', async () => {
  const local = { id: 'L', printerApi: { type: 'moonraker', host: '127.0.0.1', port: 7125 } };
  const h = harness([local], () => ({ body: JPEG, headers: { 'content-type': 'image/jpeg' } }));
  try {
    const r = await h.discover('L');
    assert.equal(r.found, null);
    assert.equal(h.asked.length, 0, 'nothing was fetched');
  } finally { h.restore(); }
});

test('the card: asked once per launch, offered only when not the saved camera and not put off, Turn on saves it switched on', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'machines.js'), 'utf8');
  assert.match(src, /_camLooked\.add\(m\.id\);\n\s+const r = await window\.hubAPI\.webcamDiscover/, 'marked before the await');
  assert.match(src, /if \(!found \|\| r\.kind === 'same'\) continue;/);
  assert.match(src, /camNotNow\(\)\.has\(`\$\{m\.id\}\|\$\{found\.snapshotUrl\}`\)/);
  assert.match(src, /const cam = \{ snapshotUrl: found\.snapshotUrl, enabled: true \};/);
  assert.match(src, /KhaytMachineEdit\.applyEdit\(next, \{ webcam: cam \}, \{\}\)/);
  assert.doesNotMatch(src.slice(src.indexOf('function camFoundHtml'), src.indexOf('function drawCamFound')), /--warning/, 'the status line is plain grey');
  assert.match(src, /operatorCan\('inventory', 'edit'\)/);
  const pre = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(pre, /webcamDiscover: \(o\)\s+=> ipcRenderer\.invoke\('hub:webcam-discover', o\)/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', `${l}.js`), 'utf8'))(g, g);
    for (const k of ['cam.found_none', 'cam.found_title', 'cam.found_note', 'cam.found_turn_on', 'cam.found_not_now', 'cam.found_on_done']) assert.ok(g.KhaytLocales[l][k], `${l} ${k}`);
  }
});
