/**
 * POST /api/orders/:id/qc-fail on the desktop (lib/lan-server.js): the door
 * around lib/lan-rest.js orderQcFail (held to its vectors in
 * test/qc-fail-route-vectors.test.js). A signed, enrolled phone only, its role
 * asked first (orders:write); every answer signed; a retry with the same
 * Idempotency-Key replayed, never booked twice; a busy book and a refusal
 * never kept for the key; the window told of the waste row and the spools.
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

const PORT = 3960;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });

let tmp, handlers, store, sent, writeToken;
const roles = new Map();
let seq = 0;

/** A fresh job in QC, on the book, for each test: tests never share a job. */
function jobInQc() {
  const id = 'J' + (++seq);
  store.printLog.push({ id, status: 'qc', project: 'Brackets', material: 'PLA', machineId: 'M1', actualPrintTime: 2,
    parts: [{ id: 'p-' + id, filamentId: 'S1', printWeight: 50, qty: 1 }],
    statusHistory: [{ status: 'qc', at: '2026-12-17T08:00:00.000Z' }] });
  return id;
}
const job = (id) => store.printLog.find((o) => o.id === id);
const spool = () => store.inventory.find((s) => s.id === 'S1').weight;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-lan-qcfail-'));
  handlers = new Map();
  sent = [];
  const w = ApiTokens.generateToken({ label: 'writer', scopes: ['orders:read', 'orders:write'] });
  writeToken = w.token;
  store = {
    printLog: [{ id: 'P1', status: 'printing', parts: [] }],
    inventory: [{ id: 'S1', material: 'PLA', weight: 1000, spoolWeight: 1000, cost: 80 }],
    wasteLog: [], machines: [{ id: 'M1', name: 'MK4', powerDraw: 100, wearRate: 1 }], clients: [], consumables: [],
    settings: { currency: 'SAR', qc: { enabled: true }, elecRate: 0.2, lanApi: { intakeToken: 'tok', apiTokens: [w.record] } },
  };
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => { sent.push({ channel, payload }); } } };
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
const failPath = (id) => `/api/orders/${id}/qc-fail`;
async function fail(dev, id, obj, headers = {}) {
  // A phone always sends its severity (the sheet starts unpicked and holds Fail QC until one is).
  const body = Buffer.from(JSON.stringify({ severity: 'major', ...(obj || {}) }));
  const signed = sign(dev, 'POST', failPath(id), body);
  // A fresh Idempotency-Key unless the test names one; null sends none.
  const h = { 'idempotency-key': key(), ...headers };
  if (h['idempotency-key'] === null) delete h['idempotency-key'];
  const res = await fetch(BASE + failPath(id), { method: 'POST', headers: { 'content-type': 'application/json', ...h, ...signed }, body });
  const text = await res.text();
  return { res, text, json: () => JSON.parse(text), nonce: signed['x-khayt-nonce'] };
}
const signedFor = (dev, r) => r.res.headers.get('x-khayt-reply-mac') === Devices.replyMac(dev.key, r.nonce, r.res.status, Buffer.from(r.text, 'utf8'));
const key = () => 'qc-' + crypto.randomBytes(6).toString('hex');

test('no severity is refused (severity_required), signed, and nothing is written; never filed as major', async () => {
  const dev = await enrolPhone('operator');
  const id = await jobInQc();
  const before = JSON.stringify(store);
  for (const severity of [undefined, null, '']) {
    const r = await fail(dev, id, { weight: 5, severity });
    assert.equal(r.res.status, 400, String(severity));
    assert.equal(r.json().code, 'severity_required');
    assert.ok(signedFor(dev, r));
  }
  assert.equal(JSON.stringify(store), before);
});

test('an operator\'s phone fails a job in QC: 200 signed, scrapped, its waste booked, the grams off the spool, the window told', async () => {
  const dev = await enrolPhone('operator');
  const id = jobInQc();
  const g0 = spool();
  const w0 = store.wasteLog.length;
  sent.length = 0;
  const r = await fail(dev, id, { weight: 20, failureType: 'warping', reason: 'lifted' });
  assert.equal(r.res.status, 200, r.text);
  assert.ok(signedFor(dev, r), 'signed for this request');
  const out = r.json();
  assert.equal(out.ending, 'scrap');
  assert.equal(job(id).scrapped, true);
  assert.equal(job(id).status, 'qc');
  assert.equal(job(id).qcStatus, 'fail');
  assert.equal(store.wasteLog.length, w0 + 1);
  assert.equal(store.wasteLog[0].orderId, id);
  assert.equal(store.wasteLog[0].failureType, 'warping');
  assert.equal(spool(), g0 - 20);
  const told = sent.find((s) => s.channel === 'lan-order-updated' && s.payload.id === id);
  assert.ok(told, 'the window is told');
  assert.equal(told.payload.waste.id, store.wasteLog[0].id);
  assert.deepEqual(told.payload.spools.map((s) => [s.id, s.weight]), [['S1', g0 - 20]]);
  assert.equal(told.payload.effects[0].event, 'qc_failed');
  assert.ok(told.payload.owed, 'the webhook is owed with the write (lib/lan-owed.js)');
});

test('QC switched off: back to Pending, never cancelled', async () => {
  const dev = await enrolPhone('operator');
  const id = jobInQc();
  store.settings = { ...store.settings, qc: { enabled: false } };
  try {
    const r = await fail(dev, id, { weight: 5 });
    assert.equal(r.res.status, 200, r.text);
    assert.equal(r.json().ending, 'requeue');
    assert.equal(job(id).status, 'pending');
    assert.equal(job(id).statusHistory.at(-1).note, 'QC failed');
  } finally { store.settings = { ...store.settings, qc: { enabled: true } }; }
  const other = jobInQc();
  const c = await fail(dev, other, { outcome: 'cancel' });
  assert.equal(c.res.status, 400);
  assert.equal(c.json().code, 'cancel_not_an_outcome');
  assert.ok(signedFor(dev, c));
  assert.equal(job(other).status, 'qc');
});

test('the role is asked first: a viewer may not fail a job', async () => {
  const viewer = await enrolPhone('viewer');
  const id = jobInQc();
  const r = await fail(viewer, id, {});
  assert.equal(r.res.status, 403);
  assert.ok(signedFor(viewer, r));
  assert.deepEqual(r.json(), { reason: 'role-scope', required: 'orders:write' });
  assert.ok(!job(id).qcStatus, 'nothing written');
});

test('a signed phone only: the PIN, an API token and a token beside a signed phone are refused', async () => {
  const id = jobInQc();
  const pin = await fetch(BASE + failPath(id), { method: 'POST', headers: { 'content-type': 'application/json', 'x-khayt-pin': PIN }, body: '{}' });
  assert.equal(pin.status, 403);
  assert.equal((await pin.json()).reason, 'device-key-required');
  const tok = await fetch(`${BASE}/v1/orders/${id}/qc-fail`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + writeToken }, body: '{}' });
  assert.equal(tok.status, 403);
  const dev = await enrolPhone('owner');
  const beside = await fail(dev, id, {}, { authorization: 'Bearer ' + writeToken });
  assert.equal(beside.res.status, 403);
  assert.equal(beside.json().reason, 'device-key-required');
  assert.ok(signedFor(dev, beside));
  assert.ok(!job(id).qcStatus, 'nothing written');
});

test('a retry with the same Idempotency-Key replays the answer: the grams come off once', async () => {
  const dev = await enrolPhone('operator');
  const id = jobInQc();
  const k = key();
  const g0 = spool();
  const w0 = store.wasteLog.length;
  const first = await fail(dev, id, { weight: 30 }, { 'idempotency-key': k });
  assert.equal(first.res.status, 200, first.text);
  const again = await fail(dev, id, { weight: 30 }, { 'idempotency-key': k });
  assert.equal(again.res.status, 200);
  assert.equal(again.res.headers.get('idempotency-replayed'), 'true');
  assert.equal(again.text, first.text);
  assert.ok(signedFor(dev, again), 'the replay is signed for the retry');
  assert.equal(spool(), g0 - 30, 'once');
  assert.equal(store.wasteLog.length, w0 + 1, 'one waste row');
  // With no key, the same request again is refused by the rule: the job is scrapped now.
  const bare = await fail(dev, id, { weight: 30 });
  assert.equal(bare.res.status, 409);
  assert.equal(bare.json().code, 'scrapped');
  assert.equal(spool(), g0 - 30);
});

test('a refusal is not kept for the key: once the owner changes the setting, the same retry is judged again', async () => {
  const dev = await enrolPhone('operator');
  const id = jobInQc();
  const k = key();
  const first = await fail(dev, id, { outcome: 'requeue' }, { 'idempotency-key': k });
  assert.equal(first.res.status, 409);
  assert.deepEqual(first.json().params, { ending: 'scrap' });
  store.settings = { ...store.settings, qc: { enabled: false } };
  try {
    const retry = await fail(dev, id, { outcome: 'requeue' }, { 'idempotency-key': k });
    assert.equal(retry.res.status, 200, retry.text);
    assert.equal(retry.res.headers.get('idempotency-replayed'), null);
    assert.equal(job(id).status, 'pending');
  } finally { store.settings = { ...store.settings, qc: { enabled: true } }; }
});

test('a book not read yet: 503 busy, signed, and not kept for the key', async () => {
  const dev = await enrolPhone('operator');
  const id = jobInQc();
  const k = key();
  const book = store;
  store = {};
  let busy;
  try { busy = await fail(dev, id, {}, { 'idempotency-key': k }); } finally { store = book; }
  assert.equal(busy.res.status, 503, busy.text);
  assert.equal(busy.res.headers.get('retry-after'), '2');
  assert.deepEqual(busy.json(), { ok: false, reason: 'busy' });
  assert.ok(signedFor(dev, busy));
  const retry = await fail(dev, id, {}, { 'idempotency-key': k });
  assert.equal(retry.res.status, 200, 'the retry runs: a busy answer is never replayed');
  assert.equal(retry.res.headers.get('idempotency-replayed'), null);
});

test('refusals are signed and write nothing: unknown job, not in QC, bad JSON, a bad weight', async () => {
  const dev = await enrolPhone('operator');
  const gone = await fail(dev, 'nope', {});
  assert.equal(gone.res.status, 404);
  assert.equal(gone.json().code, 'gone');
  assert.ok(signedFor(dev, gone));
  const printing = await fail(dev, 'P1', {});
  assert.equal(printing.res.status, 409);
  assert.equal(printing.json().code, 'not_in_qc');
  const id = jobInQc();
  const body = Buffer.from('{not json');
  const signed = sign(dev, 'POST', failPath(id), body);
  const bad = await fetch(BASE + failPath(id), { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key(), ...signed }, body });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'bad_body');
  const weight = await fail(dev, id, { weight: -5 });
  assert.equal(weight.res.status, 400);
  assert.equal(weight.json().code, 'bad_weight');
  assert.ok(!job(id).qcStatus);
});

test('an Idempotency-Key is required: without one, 400 signed and nothing written (Fable on #3432, L1)', async () => {
  const dev = await enrolPhone('operator');
  const id = jobInQc();
  const r = await fail(dev, id, { weight: 10 }, { 'idempotency-key': null });
  assert.equal(r.res.status, 400);
  assert.equal(r.json().code, 'idempotency_key_required');
  assert.ok(signedFor(dev, r));
  assert.ok(!job(id).qcStatus, 'nothing written');
  // The same request with a key goes through.
  const ok = await fail(dev, id, { weight: 10 });
  assert.equal(ok.res.status, 200);
});

test('"qc-fail" is in a phone\'s can when its role may write jobs', async () => {
  const self = async (dev) => (await fetch(BASE + '/api/devices/self', { headers: sign(dev, 'GET', '/api/devices/self') })).json();
  assert.ok((await self(await enrolPhone('operator'))).can.includes('qc-fail'));
  assert.ok(!((await self(await enrolPhone('viewer'))).can || []).includes('qc-fail'));
});
