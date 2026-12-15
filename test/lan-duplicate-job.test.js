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
let sendThrows = false;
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
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => { if (sendThrows) throw new Error('renderer gone'); sent.push({ channel, payload }); } } };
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
const copyAs = (dev, id, obj, headers = {}) => copySigned(dev, id, obj, headers).then((r) => r.res);
/** The request and the nonce it went with: an answer is signed over THIS nonce. */
async function copySigned(dev, id, obj, headers = {}) {
  const body = Buffer.from(JSON.stringify(obj || {}));
  const signed = sign(dev, 'POST', dupPath(id), body);
  const res = await fetch(BASE + dupPath(id), { method: 'POST', headers: { 'content-type': 'application/json', ...headers, ...signed }, body });
  const text = await res.text();
  return { res: Object.assign(res, { json: async () => JSON.parse(text) }), text, nonce: signed['x-khayt-nonce'] };
}
/** The phone's own check: the MAC over this request's nonce, the status and the exact bytes. */
const signedFor = (dev, r) => r.res.headers.get('x-khayt-reply-mac') === Devices.replyMac(dev.key, r.nonce, r.res.status, Buffer.from(r.text, 'utf8'));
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

test('a signed phone only: the PIN, an API token, a token beside a signed phone are refused (Fable on #3373, H2)', async () => {
  const n = count();
  const pin = await fetch(BASE + dupPath('J1'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-khayt-pin': PIN }, body: '{}' });
  assert.equal(pin.status, 403);
  assert.equal((await pin.json()).reason, 'device-key-required');
  for (const t of [writeToken, readToken]) {
    const tok = await fetch(`${BASE}/v1/orders/J1/duplicate`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: '{}' });
    assert.equal(tok.status, 403);
  }
  const dev = await enrolPhone('owner');
  const beside = await copySigned(dev, 'J1', {}, { authorization: 'Bearer ' + writeToken });
  assert.equal(beside.res.status, 403);
  assert.equal(JSON.parse(beside.text).reason, 'device-key-required');
  assert.ok(signedFor(dev, beside), 'the refusal is signed');
  assert.equal(count(), n, 'nothing written');
});

test('a retry with the same Idempotency-Key replays the first copy and makes no second', async () => {
  const dev = await enrolPhone('operator');
  const n = count();
  const key = 'dup-' + crypto.randomBytes(6).toString('hex');
  const first = await copyAs(dev, 'J1', {}, { 'idempotency-key': key });
  assert.equal(first.status, 201);
  const a = await first.json();
  const again = await copySigned(dev, 'J1', {}, { 'idempotency-key': key });
  assert.equal(again.res.status, 201);
  assert.equal(again.res.headers.get('idempotency-replayed'), 'true');
  assert.deepEqual(JSON.parse(again.text), a);
  // Fable on #3373, H1: an unsigned replay read as "unknown" sent the person to
  // press again. Signed over the RETRY's nonce, not the first request's.
  assert.ok(signedFor(dev, again), 'the replay is signed for this request');
  assert.equal(count(), n + 1, 'one copy');
  const other = await copySigned(dev, 'J1', { project: 'x' }, { 'idempotency-key': key });
  assert.equal(other.res.status, 422);
  assert.ok(signedFor(dev, other), 'the reused-key refusal is signed');
  const bad = await copySigned(dev, 'J1', {}, { 'idempotency-key': 'not a key!' });
  assert.equal(bad.res.status, 400);
  assert.ok(signedFor(dev, bad), 'the bad-key refusal is signed');
  assert.equal(count(), n + 1);
});

test('"duplicate-job" is in a phone\'s can when its role may make jobs', async () => {
  const self = async (dev) => (await fetch(BASE + '/api/devices/self', { headers: sign(dev, 'GET', '/api/devices/self') })).json();
  assert.ok((await self(await enrolPhone('operator'))).can.includes('duplicate-job'));
  assert.ok(!((await self(await enrolPhone('viewer'))).can || []).includes('duplicate-job'));
});

test('a book not read yet: 503 busy, signed, and NOT kept for the key (Fable on #3373, M3)', async () => {
  // A manager: the gate finds no job and asks the stricter quote:write, which
  // an operator does not hold — its 403 comes before the key is looked at, so
  // that one is never kept either (asserted below).
  const dev = await enrolPhone('manager');
  const op = await enrolPhone('operator');
  const book = store;
  const key = 'dup-' + crypto.randomBytes(6).toString('hex');
  store = {};
  let busy;
  try { busy = await copySigned(dev, 'J1', {}, { 'idempotency-key': key }); } finally { store = book; }
  assert.equal(busy.res.status, 503, busy.text);
  assert.equal(busy.res.headers.get('retry-after'), '2');
  assert.deepEqual(JSON.parse(busy.text), { ok: false, reason: 'busy' });
  assert.ok(signedFor(dev, busy));
  const opKey = 'dup-' + crypto.randomBytes(6).toString('hex');
  store = {};
  let early;
  try { early = await copySigned(op, 'J1', {}, { 'idempotency-key': opKey }); } finally { store = book; }
  assert.equal(early.res.status, 403);
  const n0 = count();
  assert.equal((await copySigned(op, 'J1', {}, { 'idempotency-key': opKey })).res.status, 201, 'the operator\'s retry runs');
  assert.equal(count(), n0 + 1);
  const n = count();
  const retry = await copySigned(dev, 'J1', {}, { 'idempotency-key': key });
  assert.equal(retry.res.status, 201, 'the retry runs: a busy answer is never replayed');
  assert.equal(retry.res.headers.get('idempotency-replayed'), null);
  assert.equal(count(), n + 1);
});

test('the copy charges the shop\'s overhead per print hour, read from the book', async () => {
  const dev = await enrolPhone('operator');
  const keep = store.settings;
  store = { ...store, settings: { ...keep, fixedCosts: [{ name: 'Rent', amount: 2500 }], overheadPerHour: { enabled: true, monthlyHours: 500 } } };
  try {
    const r = await copyAs(dev, 'J1', {});
    assert.equal(r.status, 201);
    assert.equal(store.printLog[0].overheadCost, 20, '2 parts × 2 h at 5');
  } finally { store = { ...store, settings: keep }; }
});

test('the window not told is not a failed copy: 201, written once', async () => {
  const dev = await enrolPhone('operator');
  const n = count();
  sendThrows = true;
  let r;
  try { r = await copyAs(dev, 'J1', {}); } finally { sendThrows = false; }
  assert.equal(r.status, 201);
  assert.equal(count(), n + 1);
});
