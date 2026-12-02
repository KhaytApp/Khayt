'use strict';
/**
 * The LAN PIN has a WHOLE-SERVER cap on the LAN too, not only while the tunnel is up
 * (pre-release review, Dec 1). A guesser on the Wi-Fi rotating its address (IPv6 SLAAC,
 * link-local, aliases) used to get a fresh 10-a-minute bucket per address: ~2,500 guesses a
 * minute. Now 50 wrong from anywhere off this computer shut both gates (the write gate and the
 * PIN-for-GET gate) for the cooldown, as the Mac does; the owner's own browser on this
 * computer (loopback) is not shut out by them.
 *
 * Real server; each connection is given its own address by overriding the server-side socket's
 * remoteAddress (sockets whose localPort is this server's), as a guesser rotating addresses would.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));

const PORT = 3957;
const PIN = '43218765';
const handlers = new Map();
let store;

// Every connection to the server arrives from its own address while `rotate` is on. remoteAddress
// is not configurable, but it reads _getpeername(), which is.
let rotate = false;
const realPeer = net.Socket.prototype._getpeername;
before(async () => {
  net.Socket.prototype._getpeername = function () {
    const real = realPeer.call(this);
    if (!rotate || this.localPort !== PORT || !real || !real.port) return real;
    const p = real.port;
    return { address: `10.5.${(p >> 8) & 255}.${p & 255}`, family: 'IPv4', port: p };   // a fresh address per connection
  };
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
  store = { settings: {}, printLog: [], machines: [], clients: [], inventory: [], waitingList: [], wasteLog: [], tombstones: [] };
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(r && r.ok, JSON.stringify(r));
});
after(async () => {
  net.Socket.prototype._getpeername = realPeer;
  const stop = handlers.get('hub:stop-lan-server');
  if (stop) await stop(null, {});
});

/** One request on its own connection (agent: false), so each gets its own address while rotating. */
function call(method, p, pin, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: p, agent: false,
      headers: Object.assign({ 'x-khayt-pin': pin }, data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('50 wrong PINs from 50 different LAN addresses shut both gates for the whole server; the owner on this computer is not shut out', async () => {
  rotate = true;
  const statuses = [];
  // Half on the write gate, half on the PIN-for-GET gate: one budget for both.
  for (let i = 0; i < 25; i++) statuses.push(await call('PATCH', '/api/orders/NOPE', 'wrong-' + i, { status: 'completed' }));
  for (let i = 0; i < 25; i++) statuses.push(await call('GET', '/api/orders', 'wrong-g' + i));
  assert.ok(statuses.slice(0, 40).every((s) => s === 401), `each a fresh address, so no per-address lockout: ${statuses.slice(0, 40)}`);
  // The budget is spent: the RIGHT PIN from yet another LAN address is refused, on both gates.
  assert.equal(await call('GET', '/api/orders', PIN), 429, 'the PIN-for-GET gate is shut for the whole server');
  assert.equal(await call('PATCH', '/api/orders/NOPE', PIN, { status: 'completed' }), 429, 'the write gate is shut for the whole server');
  // The owner's browser on this computer (loopback) is not held out by a guesser on the Wi-Fi.
  rotate = false;
  assert.equal(await call('GET', '/api/orders', PIN), 200, 'loopback is not on the whole-server budget');
});
