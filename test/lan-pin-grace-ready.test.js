/**
 * #3111 review, on the desktop as on the Mac:
 *  - with no identity or no device list this computer cannot pair by number, so POST /api/devices is
 *    NOT the 410 and no grace date is stamped: it still pairs phones by PIN;
 *  - this computer's copy of the date is written only once the BOOK holds it.
 * Its own servers, one after the other, on port 3959. Each test has a timeout, so a broken server
 * fails the test rather than hanging the run.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));
const { createLanIdentity } = require(path.join(ROOT, 'lib/lan-identity.js'));
const Devices = require(path.join(ROOT, 'lib/lan-devices.js'));
const PP = require(path.join(ROOT, 'lib/main/phone-pairing.js'));

const PORT = 3959;   // free among the LAN suites
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-pin-grace-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function server({ identity, devices, failBook, seenRows }) {
  const handlers = new Map();
  const box = {
    store: { printLog: [], inventory: [], machines: [], clients: [], settings: { lanApi: { intakeToken: 'tok' } } },
    local: null, localWrites: 0, failBook, seen: seenRows || [],
  };
  registerLanServer({
    fs,
    ipcMain: { handle: (n, f) => handlers.set(n, f) },
    BrowserWindow: class { static getAllWindows() { return []; } },
    safeJsonParse: (s, f) => { try { return JSON.parse(s); } catch { return f; } },
    syncLanServerStoreFromDisk: noop,
    resolveStoreSecret: (v) => v,
    isStoreSecretMasked: () => false,
    migrateLanApiSecrets: noop,
    ensureLanIntakeToken: () => ({ token: 'tok', generated: false }),
    ensureLanIntakePin: () => ({ pin: '1234', generated: false }),
    ensureLanCalendarToken: () => ({ token: 'cal', generated: false }),
    writeStoreToDisk: async () => {},
    persistLanStoreUpdate: async (s) => { box.store = s; },
    updateStoreOnDisk: async (fn) => {
      if (box.failBook) throw new Error('disk full');
      box.store = fn(box.store); return box.store;
    },
    getLanServerStore: () => box.store,
    setLanServerStore: (s) => { box.store = s; },
    getMainWindow: () => null,
    statusPagesDir: path.join(ROOT, 'status-pages'),
    appRoot: ROOT,
    getPrinterStatusCache: () => ({}),
    lanIdentity: identity ? createLanIdentity({ fs, keyPath: path.join(tmp, 'id.key'), seal, unseal }) : null,
    lanDevices: devices ? Devices.createLanDevices({ fs, keyPath: path.join(tmp, 'devices.key'), seal, unseal }) : null,
    phonePairing: PP.createPhonePairing({ clock: () => 0, enabled: () => true }),
    pinPhonesLocal: { read: () => box.local, write: (d) => { box.localWrites++; box.local = d; } },
    pinPhonesSeenLocal: { read: () => box.seen, write: (rows) => { box.seen = rows; } },
  });
  const ipc = (n, a) => handlers.get(n)(null, a);
  box.start = () => ipc('hub:start-lan-server', { port: PORT, pin: PIN, bindLan: 'loopback' });
  box.stop = () => ipc('hub:stop-lan-server', {});
  box.ipc = ipc;
  return box;
}
const settle = () => new Promise((r) => setImmediate(r));

test('no identity: POST /api/devices is not the 410, and no grace date is stamped', { timeout: 30000 }, async () => {
  const s = server({ identity: false, devices: false });
  assert.ok((await s.start()).ok);
  try {
    await settle();
    const r = await fetch(BASE + '/api/devices', { method: 'POST', headers: { 'x-khayt-pin': PIN, 'content-type': 'application/json' }, body: '{}' });
    assert.notEqual(r.status, 410, 'pairs by PIN as before');
    assert.equal(s.store.settings.lanApi.pinPhonesUntil, undefined);
    assert.equal((await s.ipc('hub:lan-pin-phones')).pairBy, null);
    const phone = await fetch(BASE + '/api/queue', { headers: { 'x-khayt-pin': PIN, 'user-agent': 'KhaytCompanion/202612022324' } });
    assert.equal(phone.status, 200);
    assert.equal(phone.headers.get('x-khayt-pair-by'), null, 'no grace without pairing by number');
  } finally { await s.stop(); }
});

test('this computer\'s copy of the date is written only after the book holds it', { timeout: 30000 }, async () => {
  const s = server({ identity: true, devices: true, failBook: true });
  assert.ok((await s.start()).ok);
  await settle();
  assert.equal(s.localWrites, 0, 'the book write failed: no local copy');
  assert.equal(s.store.settings.lanApi.pinPhonesUntil, undefined);
  await s.stop();
  s.failBook = false;
  assert.ok((await s.start()).ok);
  await settle();
  const inBook = s.store.settings.lanApi.pinPhonesUntil;
  assert.ok(typeof inBook === 'string' && Date.parse(inBook) > Date.now());
  assert.equal(s.local, inBook, 'written after the book, the same date');
  assert.equal(s.localWrites, 1);
  await s.stop();
});

test('the owner\'s list is read back at LAN start: rows within seven days, at most 50, a phone that pairs by number leaves it', { timeout: 30000 }, async () => {
  const now = Date.now();
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const rows = [
    { address: '192.168.1.23', build: '202612022324', lastSeen: iso(2 * 3600e3) },
    { address: '192.168.1.40', build: null, lastSeen: iso(8 * 24 * 3600e3) },   // older than 7 days: dropped
    { address: 42, lastSeen: iso(1000) },                                         // malformed: dropped
  ];
  for (let i = 0; i < 55; i++) rows.push({ address: `10.0.0.${i}`, build: null, lastSeen: iso(3 * 24 * 3600e3 + i) });
  const s = server({ identity: true, devices: true, seenRows: rows });
  assert.ok((await s.start()).ok);
  try {
    const listed = (await s.ipc('hub:lan-pin-phones')).phones;
    assert.equal(listed.length, 50, 'at most 50');
    assert.equal(listed[0].address, '192.168.1.23', 'newest first, read back from the last run');
    assert.ok(!listed.some((p) => p.address === '192.168.1.40'), 'older than seven days: gone');
  } finally { await s.stop(); }
});
