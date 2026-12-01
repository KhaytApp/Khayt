'use strict';
/**
 * What the LAN server reads into memory before any route (pre-release review, Dec 1), and the
 * idempotency scope and key (lib/lan-idempotency.js scopeOf, keyOf: pinned vectors the Mac
 * mirrors once it bundles the file).
 *
 * Bodies are read up front only for a device-signed request or an Idempotency-Key on a create
 * route; 1 MB, or the photo limit on the expense and job-photo routes; an over-limit body is
 * refused (Content-Length up front, or the moment it grows past) and the connection closed;
 * at most 16 requests and 32 MB being read at once for the whole server.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const I = require('../lib/lan-idempotency');
const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));

// ── the shared vectors (both apps) ──────────────────────────────────────────────────────────
test('scopeOf: the signed device, else the API token, else the PIN', () => {
  assert.equal(I.scopeOf({ ok: true, deviceId: 'dev-1' }, 'tok_9'), 'device:dev-1', 'a signed device wins');
  assert.equal(I.scopeOf({ ok: false, deviceId: 'dev-1' }, 'tok_9'), 'token:tok_9', 'an unverified device is not a scope');
  assert.equal(I.scopeOf(null, 'tok_9'), 'token:tok_9');
  assert.equal(I.scopeOf(null, ''), 'pin');
  assert.equal(I.scopeOf(null, undefined), 'pin');
  assert.equal(I.scopeOf(undefined), 'pin');
});

test('keyOf: "METHOD /api/path key"; one key on two routes is two keys', () => {
  assert.equal(I.keyOf('POST', '/api/orders', 'take-a-job-0001'), 'POST /api/orders take-a-job-0001');
  assert.equal(I.keyOf('post', '/api/inventory', 'k'), 'POST /api/inventory k', 'the method upper-cased');
  assert.notEqual(I.keyOf('POST', '/api/orders', 'k'), I.keyOf('POST', '/api/waste', 'k'));
  const s = I.createStore();
  assert.equal(s.begin('pin', I.keyOf('POST', '/api/orders', 'k'), 'h').state, 'new');
  assert.equal(s.begin('pin', I.keyOf('POST', '/api/waste', 'k'), 'other-body').state, 'new', 'not a mismatch: another route');
  assert.equal(s.begin('token:a', I.keyOf('POST', '/api/orders', 'k'), 'h').state, 'new', 'another token: another bucket');
});

// ── the server ──────────────────────────────────────────────────────────────────────────────
const PORT = 3956;
const PIN = '43218765';
const handlers = new Map();
let store;

before(async () => {
  registerLanServer({
    fs, ipcMain: { handle: (n, f) => handlers.set(n, f) },
    BrowserWindow: class { static getAllWindows() { return []; } },
    safeJsonParse: (s, f) => { try { return JSON.parse(s); } catch { return f; } },
    syncLanServerStoreFromDisk: () => {}, resolveStoreSecret: (v) => v, isStoreSecretMasked: () => false,
    migrateLanApiSecrets: () => {},
    ensureLanIntakeToken: () => ({ token: 'tok', generated: false }), ensureLanIntakePin: () => ({ pin: '1234', generated: false }),
    ensureLanCalendarToken: () => ({ token: 'cal', generated: false }),
    writeStoreToDisk: async () => {}, persistLanStoreUpdate: async (s) => { store = s; },
    updateStoreOnDisk: async (fn) => { store = fn(store); return store; },
    getLanServerStore: () => store, setLanServerStore: (s) => { store = s; },
    getMainWindow: () => null,
    statusPagesDir: path.join(ROOT, 'status-pages'), appRoot: ROOT, getPrinterStatusCache: () => ({}),
  });
  store = { settings: {}, printLog: [], machines: [], clients: [], inventory: [], waitingList: [], wasteLog: [], tombstones: [], expenses: [] };
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(r && r.ok, JSON.stringify(r));
});
after(async () => { const stop = handlers.get('hub:stop-lan-server'); if (stop) await stop(null, {}); });

/**
 * A raw request: the head, then `send` bytes of body (of a declared `length`, or chunked when
 * null), then it waits. Resolves with the status line's code (or 'none') and whether the server
 * closed the connection.
 */
function raw({ method = 'POST', p = '/api/orders', headers = {}, length = null, send = 0, waitMs = 400 }) {
  return new Promise((resolve) => {
    const sock = net.connect(PORT, '127.0.0.1');
    let text = '', closed = false;
    sock.on('data', (d) => { text += d; });
    sock.on('close', () => { closed = true; });
    sock.on('error', () => {});
    sock.on('connect', () => {
      const h = Object.assign({ Host: `127.0.0.1:${PORT}` }, headers,
        length != null ? { 'Content-Length': String(length) } : { 'Transfer-Encoding': 'chunked' });
      sock.write(`${method} ${p} HTTP/1.1\r\n` + Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      if (send) {
        const chunk = Buffer.alloc(64 * 1024, 0x61);
        let left = send;
        while (left > 0) {
          const n = Math.min(left, chunk.length);
          if (length == null) sock.write(n.toString(16) + '\r\n'), sock.write(chunk.subarray(0, n)), sock.write('\r\n');
          else sock.write(chunk.subarray(0, n));
          left -= n;
        }
      }
    });
    setTimeout(() => {
      const code = (/^HTTP\/1\.1 (\d{3})/.exec(text) || [])[1] || 'none';
      resolve({ code, closed, sock });
    }, waitMs);
  });
}

test('an Idempotency-Key create over 1 MB is refused (413) from its Content-Length, before a byte or a PIN', async () => {
  const r = await raw({ headers: { 'Idempotency-Key': 'big-1' }, length: 2 * 1048576 });
  assert.equal(r.code, '413');
  r.sock.destroy();
});

test('a body that GROWS past 1 MB (chunked, no length) is refused the moment it does, and the connection closed', async () => {
  const r = await raw({ headers: { 'Idempotency-Key': 'big-2' }, length: null, send: 1200 * 1024, waitMs: 600 });
  assert.equal(r.code, '413');
  assert.equal(r.closed, true, 'not read to the end');
});

test('the expense route keeps its photo limit: 2 MB is read, not refused as too large', async () => {
  const r = await raw({ p: '/api/expense', headers: { 'Idempotency-Key': 'photo-1' }, length: 2 * 1048576, send: 2 * 1048576, waitMs: 800 });
  assert.notEqual(r.code, '413', 'a receipt photo fits');
  r.sock.destroy();
});

test('an Idempotency-Key on a route it does not apply to is not read up front (no 413 from the key alone)', async () => {
  const r = await raw({ p: '/api/status', method: 'GET', headers: { 'Idempotency-Key': 'nope-1' }, length: 0, waitMs: 300 });
  assert.notEqual(r.code, '413');
  r.sock.destroy();
});

test('at most 16 bodies read at once for the whole server: the 17th is told busy (503)', async () => {
  const held = [];
  for (let i = 0; i < 16; i++) held.push(await raw({ headers: { 'Idempotency-Key': 'slow-' + i }, length: 1000, send: 10, waitMs: 20 }));
  const extra = await raw({ headers: { 'Idempotency-Key': 'slow-x' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(extra.code, '503');
  for (const h of held) h.sock.destroy();
  extra.sock.destroy();
  await new Promise((r) => setTimeout(r, 200));
  // and once they have gone, a request is read again
  const after1 = await raw({ headers: { 'Idempotency-Key': 'after-1' }, length: 2, send: 2, waitMs: 400 });
  assert.notEqual(after1.code, '503', 'the slots come back when the connections close');
  after1.sock.destroy();
});
