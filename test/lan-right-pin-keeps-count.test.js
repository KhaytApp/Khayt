/**
 * A right PIN does not clear its /64's failure count (#3110 review; the Mac's #105, the same test).
 * The PIN is the lowest-entropy secret: a genuine phone's right PIN on the same prefix kept resetting a
 * guesser's count. The count only expires, so an owner who mistyped twice carries those two for a
 * minute. The whole-server backoff still resets on a right PIN, as before.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));

const PORT = 3999;   // 3991-3998 are taken by the other LAN suites
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const handlers = new Map();
const noop = () => {};
const SECRET = 'shop-secret-value';

let store = {
  printLog: [], inventory: [], printers: [], machines: [], waitingList: [], tombstones: [],
  clients: [{ id: 'C1', name: 'Real Customer', phone: '+966500000000' }],
  settings: {
    currency: 'SAR',
    lanApi: { intakeToken: 'tok', sallaWebhookSecret: SECRET },
  },
};

before(async () => {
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
    persistLanStoreUpdate: async (s) => { store = s; },
    updateStoreOnDisk: async (fn) => { store = fn(store); return store; },
    getLanServerStore: () => store,
    setLanServerStore: (s) => { store = s; },
    getMainWindow: () => null,
    statusPagesDir: path.join(ROOT, 'status-pages'),
    appRoot: ROOT,
    getPrinterStatusCache: () => ({}),
  });
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(r && r.ok, `server did not start: ${JSON.stringify(r)}`);
});

after(async () => {
  const stop = handlers.get('hub:stop-lan-server');
  if (stop) await stop(null, {});
});

test('6 wrong, the right PIN (200), 4 wrong: the right PIN is now 429', async () => {
  const get = (pin) => fetch(`${BASE}/api/clients`, { headers: { 'x-khayt-pin': pin } }).then((r) => r.status);
  for (let i = 0; i < 6; i++) assert.equal(await get(`wrong${i}`), 401);
  assert.equal(await get(PIN), 200, 'the right PIN still works under the limit');
  for (let i = 6; i < 10; i++) await get(`wrong${i}`);
  assert.equal(await get(PIN), 429, 'the right PIN did not reset the count: ten wrong in all, locked');
});
