/**
 * POST /api/orders/:id/duplicate on the desktop (lib/lan-server.js) — the door
 * around lib/lan-rest.js orderDuplicate (held to its vectors in
 * test/duplicate-job-vectors.test.js): the role asked first (orders:write, a
 * quote's copy quote:write), every answer to a signed request signed, a retry
 * with the same Idempotency-Key replayed rather than copied again, and
 * "duplicate-job" in a phone's `can` when its role may make jobs.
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

const PORT = 3964;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });

const part = { name: 'Bracket', material: 'PLA', printWeight: 40, printTime: 2, spoolCost: 90, spoolWeight: 1000, qty: 2, baseCost: 7.2, partStatus: 'done', actualGrams: 41 };
let tmp, handlers, store, sent, writeToken, readToken;
const roles = new Map();   // deviceId → role the rule reads

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-lan-duplicate-'));
  handlers = new Map();
  sent = [];
  const w = ApiTokens.generateToken({ label: 'writer', scopes: ['orders:read', 'orders:write'] });
  const r = ApiTokens.generateToken({ label: 'reader', scopes: ['orders:read'] });
  writeToken = w.token; readToken = r.token;
  store = {
    printLog: [
      { id: 'J1', jobNumber: 'INV-2025-0001', project: 'Brackets', status: 'completed', clientId: 'C1', currency: 'SAR', price: 30, paidAmount: 30, parts: [{ ...part, id: 'P1' }] },
      { id: 'Q1', jobNumber: 'QUO-2025-0001', project: 'Offer', status: 'quote', parts: [{ ...part, id: 'P2' }] },
    ],
    inventory: [], machines: [{ id: 'M1', name: 'U1' }], clients: [{ id: 'C1', name: 'Sara' }], consumables: [],
    settings: { currency: 'SAR', defaultMargin: 35, lanApi: { intakeToken: 'tok', apiTokens: [w.record, r.record] } },
  };
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } };
  const real = Devices.createLanDevices({ fs, keyPath: path.join(tmp, 'devices.key'), seal, unseal });
  const lanDevices = Object.assign({}, real, {
    rulesRecord: (id) => (roles.has(id) ? { role: roles.get(id), rolesVersion: 1 } : real.rulesRecord(id)),
  });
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
    lanIdentity: createLanIdentity({ fs, keyPath: path.join(tmp, 'id.key'), seal, unseal }),
    lanDevices,
  });
  const started = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(started && started.ok, JSON.stringify(started));
});
after(async () => {
  await handlers.get('hub:stop-lan-server')?.(null, {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function enrolPhone(role) {
  const pair = crypto.generateKeyPairSync('x25519');
  const phonePub = crypto.createPublicKey(pair.privateKey).export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');
  const res = await fetch(`${BASE}/api/devices`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-khayt-pin': PIN }, body: JSON.stringify({ publicKey: phonePub, name: 'Phone' }) });
  assert.equal(res.status, 200);
  const out = await res.json();
  const shared = crypto.diffieHellman({ privateKey: pair.privateKey, publicKey: x25519Public(Buffer.from(out.publicKey, 'base64')) });
  if (role) roles.set(out.deviceId, role);
  return { out, key: Devices.deriveDeviceKey(shared, out.deviceId) };
}
function sign(dev, method, target, body) {
  const time = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const mac = Devices.requestMac(dev.key, Devices.canonicalRequest(method, target, time, nonce, body || Buffer.alloc(0)));
  return { 'x-khayt-device': dev.out.deviceId, 'x-khayt-time': time, 'x-khayt-nonce': nonce, 'x-khayt-mac': mac };
}
const dupPath = (id) => `/api/orders/${id}/duplicate`;
const copyAs = (dev, id, obj, headers = {}) => {
  const body = Buffer.from(JSON.stringify(obj || {}));
  return fetch(BASE + dupPath(id), { method: 'POST', headers: { 'content-type': 'application/json', ...headers, ...sign(dev, 'POST', dupPath(id), body) }, body });
};
const count = () => store.printLog.length;

test('a paired phone copies a job: 201, signed, the copy first in the book, the window told', async () => {
  const dev = await enrolPhone('operator');
  const n = count(); sent.length = 0;
  const res = await copyAs(dev, 'J1', {});
  assert.equal(res.status, 201);
  assert.ok(res.headers.get('x-khayt-reply-mac'), 'signed: the phone trusts only a signed 201');
  const out = await res.json();
  assert.equal(out.ok, true);
  assert.equal(out.duplicateOf, 'J1');
  assert.equal(count(), n + 1);
  const copy = store.printLog[0];
  assert.equal(copy.id, out.order.id);
  assert.equal(copy.clientId, 'C1');
  assert.equal(copy.paidAmount || 0, 0);
  assert.equal(copy.status, 'pending');
  assert.ok(copy.parts.every((p) => p.actualGrams === undefined && p.partStatus === 'pending'));
  assert.ok(sent.some((s) => s.channel === 'lan-order-created' && s.payload.order.id === copy.id));
});

test('the role is asked first: a viewer may not copy; an operator may not copy a quote; a manager may', async () => {
  const n = count();
  const viewer = await enrolPhone('viewer');
  const v = await copyAs(viewer, 'J1', {});
  assert.equal(v.status, 403);
  assert.ok(v.headers.get('x-khayt-reply-mac'));
  assert.deepEqual(await v.json(), { reason: 'role-scope', required: 'orders:write' });
  const operator = await enrolPhone('operator');
  const o = await copyAs(operator, 'Q1', {});
  assert.equal(o.status, 403);
  assert.deepEqual(await o.json(), { reason: 'role-scope', required: 'quote:write' });
  assert.equal(count(), n, 'nothing written');
  const manager = await enrolPhone('manager');
  const m = await copyAs(manager, 'Q1', {});
  assert.equal(m.status, 201);
  const q = await m.json();
  assert.equal(q.order.status, 'quote');
  assert.equal(q.order.dueDate, null);
});

test('refusals are signed and write nothing: a field a copy does not take, an unknown job, a quote\'s due date', async () => {
  const dev = await enrolPhone('manager');
  const n = count();
  const price = await copyAs(dev, 'J1', { price: 1 });
  assert.equal(price.status, 400);
  assert.ok(price.headers.get('x-khayt-reply-mac'));
  assert.deepEqual(await price.json(), { error: 'Not a field a copy takes', code: 'bad_field', field: 'price' });
  const gone = await copyAs(dev, 'nope', {});
  assert.equal(gone.status, 404);
  assert.ok(gone.headers.get('x-khayt-reply-mac'));
  assert.equal((await gone.json()).code, 'gone');
  const due = await copyAs(dev, 'Q1', { dueDate: '2026-12-20' });
  assert.equal(due.status, 400);
  assert.equal((await due.json()).code, 'quote_has_no_due');
  assert.equal(count(), n);
});

test('the three fields a phone may set', async () => {
  const dev = await enrolPhone('operator');
  const res = await copyAs(dev, 'J1', { project: 'Second batch', dueDate: '2026-12-20', machineId: 'M1' });
  assert.equal(res.status, 201);
  const copy = store.printLog[0];
  assert.equal(copy.project, 'Second batch');
  assert.equal(copy.dueDate, '2026-12-20');
  assert.equal(copy.machineId, 'M1');
  assert.equal(copy.machine, 'U1');
});

test('the owner PIN alone may copy (unsigned, as today); an API token a job but not a quote', async () => {
  const pin = await fetch(BASE + dupPath('J1'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-khayt-pin': PIN }, body: '{}' });
  assert.equal(pin.status, 201);
  assert.equal(pin.headers.get('x-khayt-reply-mac'), null);
  const tok = await fetch(`${BASE}/v1/orders/J1/duplicate`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + writeToken }, body: '{}' });
  assert.equal(tok.status, 201);
  const n = count();
  const quote = await fetch(`${BASE}/v1/orders/Q1/duplicate`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + writeToken }, body: '{}' });
  assert.equal(quote.status, 403);
  assert.deepEqual(await quote.json(), { error: 'insufficient_scope', required: 'quotes:write' });
  const reader = await fetch(`${BASE}/v1/orders/J1/duplicate`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + readToken }, body: '{}' });
  assert.equal(reader.status, 403);
  assert.equal(count(), n);
});

test('a retry with the same Idempotency-Key replays the first copy and makes no second', async () => {
  const dev = await enrolPhone('operator');
  const n = count();
  const key = 'dup-' + crypto.randomBytes(6).toString('hex');
  const first = await copyAs(dev, 'J1', {}, { 'idempotency-key': key });
  assert.equal(first.status, 201);
  const a = await first.json();
  const again = await copyAs(dev, 'J1', {}, { 'idempotency-key': key });
  assert.equal(again.status, 201);
  assert.equal(again.headers.get('idempotency-replayed'), 'true');
  assert.deepEqual(await again.json(), a);
  assert.equal(count(), n + 1, 'one copy');
  const other = await copyAs(dev, 'J1', { project: 'x' }, { 'idempotency-key': key });
  assert.equal(other.status, 422);
  assert.equal(count(), n + 1);
});

test('"duplicate-job" is in a phone\'s can when its role may make jobs', async () => {
  const self = async (dev) => (await fetch(BASE + '/api/devices/self', { headers: sign(dev, 'GET', '/api/devices/self') })).json();
  assert.ok((await self(await enrolPhone('operator'))).can.includes('duplicate-job'));
  assert.ok(!((await self(await enrolPhone('viewer'))).can || []).includes('duplicate-job'));
});
