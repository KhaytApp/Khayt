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
    // Tests only: which "address" a request comes from (one test machine has one), and a short idle.
    lanPreBody: {
      addressOf: (r) => r.headers['x-test-addr'] || 'one', idleMs: 1500,
      // who is enrolled: ids starting dev_ok; dev_throw is a sealed key file that cannot be read
      knows: (id) => { if (id === 'dev_throw') throw new Error('keychain locked'); return String(id).startsWith('dev_ok'); },
    },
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
    let text = '', closed = false, reset = false;
    sock.on('data', (d) => { text += d; });
    sock.on('close', () => { closed = true; });
    sock.on('error', (e) => { if (e && (e.code === 'ECONNRESET' || e.code === 'EPIPE')) reset = true; });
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
      resolve({ code, closed, reset, sock });
    }, waitMs);
  });
}

test('an Idempotency-Key create over 1 MB is refused (413) from its Content-Length, before a byte or a PIN', async () => {
  const r = await raw({ headers: { 'Idempotency-Key': 'big-1' }, length: 2 * 1048576 });
  assert.equal(r.code, '413');
  r.sock.destroy();
});

test('a body that GROWS past 1 MB (chunked, no length) is refused the moment it does, and the connection closed', async () => {
  // The server used to destroy the socket as soon as the 413 was written while the client was
  // still sending: a TCP reset, and the client dropped the unread 413 (~1 run in 3 read 'none').
  // It now half-closes and drains (lib/lan-server.js lingerClose): the 413 always arrives.
  const r = await raw({ headers: { 'Idempotency-Key': 'big-2' }, length: null, send: 1200 * 1024, waitMs: 600 });
  assert.equal(r.code, '413', 'the refusal reaches the client');
  assert.equal(r.closed, true, 'not read to the end');
  assert.equal(r.reset, false, 'closed, not reset');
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

const settle = () => new Promise((r) => setTimeout(r, 250));

test('at most 16 bodies read at once for the whole server (from four addresses): the 17th is told busy (503)', async () => {
  const held = [];
  for (let a = 0; a < 4; a++) for (let i = 0; i < 4; i++) {
    const h = await raw({ headers: { 'x-khayt-device': `dev_ok_${a}_${i}`, 'x-test-addr': 'addr-' + a }, length: 1000, send: 10, waitMs: 20 });
    held.push(h);
  }
  for (const h of held) assert.equal(h.code, 'none', 'each of the 16 is being read');
  const extra = await raw({ headers: { 'x-khayt-device': 'dev_ok_x', 'x-test-addr': 'addr-9' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(extra.code, '503');
  for (const h of held) h.sock.destroy();
  extra.sock.destroy();
  await settle();
  const after1 = await raw({ headers: { 'Idempotency-Key': 'after-1' }, length: 2, send: 2, waitMs: 400 });
  assert.notEqual(after1.code, '503', 'the slots come back when the connections close');
  after1.sock.destroy();
  await settle();
});

// ── MED-1 (security review, Dec 2): the pre-auth buffer cannot be starved ───────────────────

test('one address holds at most 4 slots: its 5th is busy, and another address is still read', async () => {
  const held = [];
  for (let i = 0; i < 4; i++) held.push(await raw({ headers: { 'x-khayt-device': 'dev_ok_hog' + i, 'x-test-addr': 'hog' }, length: 1000, send: 10, waitMs: 20 }));
  const fifth = await raw({ headers: { 'x-khayt-device': 'dev_ok_hog5', 'x-test-addr': 'hog' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(fifth.code, '503', 'the same address: busy');
  const other = await raw({ headers: { 'x-khayt-device': 'dev_ok_phone', 'x-test-addr': 'phone' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(other.code, 'none', 'another address is still being read, not busy');
  for (const h of [...held, fifth, other]) h.sock.destroy();
  await settle();
});

test('the review\'s attack: 16 slow bodies under a made-up device id take NO slot, so a real request still gets in', async () => {
  const junk = [];
  for (let i = 0; i < 16; i++) junk.push(await raw({ headers: { 'x-khayt-device': 'dev_junk' + i, 'x-test-addr': 'attacker' }, length: 100000, send: 10, waitMs: 20 }));
  const after2 = await raw({ headers: { 'Idempotency-Key': 'real-1', 'x-test-addr': 'phone' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(after2.code, 'none', 'not 503: being read');
  const unknown = await raw({ method: 'GET', p: '/api/devices/self', headers: { 'x-khayt-device': 'dev_junk_x', 'x-khayt-pin': PIN, 'x-test-addr': 'attacker' }, length: 0, waitMs: 300 });
  assert.equal(unknown.code, '401', 'an id nobody enrolled is refused by the route, as before, not 503');
  for (const h of [...junk, after2, unknown]) h.sock.destroy();
  await settle();
});

test('a Host that is not this computer\'s is refused (421) before a byte is read', async () => {
  const r = await raw({ headers: { 'Idempotency-Key': 'host-1', Host: 'evil.example.com' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(r.code, '421');
  r.sock.destroy();
  await settle();
});

test('a body that stops sending is dropped after the idle limit (408), and its slot comes back', async () => {
  const held = [];
  for (let i = 0; i < 4; i++) held.push(await raw({ headers: { 'Idempotency-Key': 'stall-' + i, 'x-test-addr': 'staller' }, length: 1000, send: 10, waitMs: 20 }));
  const busy = await raw({ headers: { 'Idempotency-Key': 'stall-5', 'x-test-addr': 'staller' }, length: 1000, send: 10, waitMs: 200 });
  assert.equal(busy.code, '503');
  await new Promise((r) => setTimeout(r, 1900));   // past the 1.5 s idle limit
  const back = await raw({ headers: { 'Idempotency-Key': 'stall-6', 'x-test-addr': 'staller' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(back.code, 'none', 'the stalled ones were dropped: the address is read again');
  for (const h of [...held, busy, back]) h.sock.destroy();
  await settle();
});

// ── the review of #2891 (Dec 2) ─────────────────────────────────────────────────────────────

test('the enrolment lookup throwing (a sealed key file not readable for a moment) is answered, device-unknown, never left hanging', async () => {
  const r = await raw({ method: 'GET', p: '/api/devices/self', headers: { 'x-khayt-device': 'dev_throw', 'x-khayt-pin': PIN }, length: 0, waitMs: 600 });
  assert.equal(r.code, '401', 'answered, as verify() always answered it');
  r.sock.destroy();
  await settle();
});

test('anonymous reads (an Idempotency-Key create, nobody enrolled named) take at most 4 of the 16, whatever addresses they use', async () => {
  const anon = [];
  for (let a = 0; a < 4; a++) anon.push(await raw({ headers: { 'Idempotency-Key': 'anon-' + a, 'x-test-addr': 'net-' + a }, length: 1000, send: 10, waitMs: 20 }));
  for (const h of anon) assert.equal(h.code, 'none');
  const fifth = await raw({ headers: { 'Idempotency-Key': 'anon-5', 'x-test-addr': 'net-5' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(fifth.code, '503', 'a fifth anonymous one, from a fresh address: busy');
  const phone = await raw({ headers: { 'x-khayt-device': 'dev_ok_phone2', 'x-test-addr': 'phone' }, length: 1000, send: 10, waitMs: 300 });
  assert.equal(phone.code, 'none', 'a paired phone is still read');
  for (const h of [...anon, fifth, phone]) h.sock.destroy();
  await settle();
});

test('through the tunnel every request shares ONE bucket: X-Forwarded-For (the client\'s to write) cannot dodge it or name a victim', () => {
  const { preBodyAddress } = require(path.join(ROOT, 'lib/lan-server.js'));
  assert.equal(preBodyAddress('127.0.0.1', '203.0.113.9', true), 'tunnel');
  assert.equal(preBodyAddress('::1', '198.51.100.1, 10.0.0.2', true), 'tunnel', 'any claim, one bucket');
  assert.equal(preBodyAddress('::ffff:127.0.0.1', '192.168.1.20', true), 'tunnel', 'naming a phone on the Wi-Fi takes nothing of its');
  assert.equal(preBodyAddress('127.0.0.1', '', true), '127.0.0.1', 'a tunnel that sends no header: the loopback bucket, capped the same');
  assert.equal(preBodyAddress('192.168.1.20', '203.0.113.9', true), '192.168.1.20', 'on the Wi-Fi the header means nothing');
  assert.equal(preBodyAddress('127.0.0.1', '203.0.113.9', false), '127.0.0.1', 'no tunnel: the socket');
  assert.equal(preBodyAddress('::ffff:192.168.1.30', null, false), '192.168.1.30');
});
