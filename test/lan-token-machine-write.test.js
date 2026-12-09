'use strict';
/**
 * A scoped API token never writes machines (Mac LAN audit, Dec 6): lib/api-token-scopes.js answered
 * machines:read for EVERY /machines/* request, so a read-only token could POST maintenance-done. A
 * machine write now asks for machines:write, which no token can be granted. Driven through the
 * desktop's real LAN server (lib/lan-server.js).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));
const { createLanIdentity } = require(path.join(ROOT, 'lib/lan-identity.js'));
const Devices = require(path.join(ROOT, 'lib/lan-devices.js'));
const ApiTokens = require(path.join(ROOT, 'lib/api-tokens.js'));

const PORT = 3967;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });

const jpeg = (n = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(Math.max(0, n - 4))]);
const encodeJobPhoto = (buf) => (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8
  ? { ok: true, thumb: 'data:image/jpeg;base64,VEhVTUI=', full: buf }
  : { ok: false, reason: 'not-an-image' });

let tmp, photosDir, handlers, store, sent, writeToken, readToken, fullToken;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-lan-tokscope-'));
  photosDir = path.join(tmp, 'order-photos');
  fs.mkdirSync(photosDir);
  handlers = new Map();
  sent = [];
  const minted = ApiTokens.generateToken({ label: 'writer', scopes: ['orders:read', 'orders:write'] });
  writeToken = minted.token;
  const reader = ApiTokens.generateToken({ label: 'reader', scopes: ['machines:read'] });
  readToken = reader.token;
  // Every scope a token can be granted: still no machine write.
  const full = ApiTokens.generateToken({ label: 'all', scopes: ApiTokens.SCOPES ? ApiTokens.SCOPES.slice() : ['orders:read', 'orders:write', 'clients:read', 'clients:write', 'inventory:read', 'inventory:write', 'machines:read'] });
  fullToken = full.token;
  store = {
    printLog: [
      { id: 'J1', project: 'Vase', client: 'C', status: 'completed', date: '2026-11-01', printPhotos: [] },
      { id: 'J2', project: 'Lamp', client: 'C', status: 'printing', date: '2026-11-02' },
    ],
    inventory: [], clients: [],
    machines: [{ id: 'M1', name: 'Core One', type: 'fdm', maintenance: [] }],
    settings: { lanApi: { intakeToken: 'tok', apiTokens: [minted.record, reader.record, full.record] } },
  };
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } };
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
    getMainWindow: () => win,
    statusPagesDir: path.join(ROOT, 'status-pages'),
    appRoot: ROOT,
    getPrinterStatusCache: () => ({}),
    orderPhotosDir: () => photosDir,
    encodeJobPhoto,
    lanIdentity: createLanIdentity({ fs, keyPath: path.join(tmp, 'id.key'), seal, unseal }),
    lanDevices: Devices.createLanDevices({ fs, keyPath: path.join(tmp, 'devices.key'), seal, unseal }),
  });
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(r && r.ok, JSON.stringify(r));
});
after(async () => {
  await handlers.get('hub:stop-lan-server')?.(null, {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const call = (tok, method, p) => fetch(BASE + p, { method, headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });

test('a read-only token reads machines, and is refused a machine write with the scope it would need', async () => {
  const ok = await call(readToken, 'GET', '/v1/machines');
  assert.notEqual(ok.status, 403, 'reading is what it was granted');
  for (const p of ['/v1/machines/care/M1/done', '/v1/machines/care/M1/defer']) {
    const res = await call(readToken, 'POST', p);
    assert.equal(res.status, 403, p);
    assert.deepEqual(await res.json(), { error: 'insufficient_scope', required: 'machines:write' });
  }
  assert.deepEqual(store.machines[0].maintenance, [], 'nothing was written');
});

test('even a token holding every grantable scope cannot write machines', async () => {
  const res = await call(fullToken, 'POST', '/v1/machines/care/M1/done');
  assert.equal(res.status, 403);
  assert.equal((await res.json()).required, 'machines:write');
});

test('the shared vectors are what the rule says, and both servers run the same file', () => {
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-api-token-scopes-vectors.js'), '--check'], { stdio: 'pipe' });
  const S = require(path.join(ROOT, 'lib/api-token-scopes.js'));
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/api-token-scopes-vectors.json'), 'utf8'));
  for (const c of v.vectors) assert.equal(S.requiredScope(c.path, c.method), c.required, `${c.method} ${c.path}`);
  assert.ok(!S.SCOPES.includes('machines:write'), 'not grantable');
  assert.equal(fs.readFileSync(path.join(ROOT, 'mac/KhaytCore/Sources/KhaytCore/JS/api-token-scopes.js'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'lib/api-token-scopes.js'), 'utf8'), 'the Mac runs this very file');
});
