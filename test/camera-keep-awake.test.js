/**
 * lib/main/camera-keep-awake.js: a Snapmaker U1's camera kept awake while held, through
 * the printer's own resolved host, with only the one allowed frame; nothing for any other
 * camera; released, the socket closes and no stop is sent.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCameraKeepAwake } = require('../lib/main/camera-keep-awake.js');

const U1 = {
  id: 'u1',
  printerApi: { type: 'moonraker', host: 'u1.local', port: 7125 },
  webcam: { enabled: true, snapshotUrl: 'http://u1.local/server/files/camera/monitor.jpg' },
};
const settle = () => new Promise((r) => setImmediate(r));

function rig() {
  const sockets = [];
  const timers = [];
  class FakeWS {
    constructor(url, opts) { this.url = url; this.opts = opts; this.sent = []; this.closed = false; sockets.push(this); }
    send(f) { this.sent.push(f); }
    close() { this.closed = true; }
  }
  const k = createCameraKeepAwake({
    WebSocket: FakeWS,
    resolve: async (host) => (host === 'u1.local' ? { ok: true, urlHost: '192.168.1.40' } : { ok: false }),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
  });
  return { k, sockets, timers };
}

test('a U1 is held: one socket to its resolved address, the one allowed frame, renewed every minute', async () => {
  const r = rig();
  assert.equal(r.k.hold(U1), true);
  await settle();
  assert.equal(r.sockets.length, 1);
  const s = r.sockets[0];
  assert.match(s.url, /^ws:\/\/192\.168\.1\.40:7125\/websocket$/);
  s.onopen();
  assert.equal(s.sent.length, 1);
  const frame = JSON.parse(s.sent[0]);
  assert.equal(frame.method, 'camera.start_monitor');
  assert.deepEqual(frame.params, { domain: 'lan', interval: 0 });
  // Answered: the socket closes.
  s.onmessage({ data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: {} }) });
  assert.equal(s.closed, true);
  // Renewed a minute later.
  const renew = r.timers.find((t) => t.fn && t.ms === 60000);
  assert.ok(renew);
  renew.fn();
  await settle();
  assert.equal(r.sockets.length, 2);
});

test('released: the socket closes, nothing more is asked, and no stop is ever sent', async () => {
  const r = rig();
  r.k.hold(U1);
  await settle();
  const s = r.sockets[0];
  s.onopen();
  r.k.release('u1');
  assert.equal(s.closed, true);
  assert.deepEqual(r.k.holding(), []);
  assert.ok(r.timers.every((t) => t.fn === null || t.ms !== 60000));
  assert.ok(s.sent.every((f) => !/stop/.test(f)));
});

test('any other camera needs nothing; a host that does not resolve onto the LAN opens nothing', async () => {
  const r = rig();
  assert.equal(r.k.hold({ id: 'p', printerApi: { type: 'prusalink', host: 'p.local' }, webcam: { enabled: true, snapshotUrl: 'http://p.local/api/v1/cameras/snap' } }), false);
  assert.equal(r.k.hold(Object.assign({}, U1, { id: 'u2', printerApi: { type: 'moonraker', host: 'elsewhere.example', port: 7125 }, webcam: { enabled: true, snapshotUrl: 'http://elsewhere.example/server/files/camera/monitor.jpg' } })), true);
  await settle();
  assert.equal(r.sockets.length, 0);
});
