/**
 * GET /api/orders/:id/timelapse and POST /api/orders/:id/timelapse/keep on the
 * desktop (lib/lan-server.js), the routes the native Mac's LanServer serves
 * (Shop+TimelapseKeep.swift phoneTimelapse / phoneKeepTimelapse). Parity item 11.
 *
 * The answers are lib/timelapse-attach.js phoneState / keepAnswer, held to
 * test/fixtures/timelapse-phone-vectors.json (the Mac's tests can read the same
 * file). The door is the Mac's: a signed, enrolled phone only, its role asked
 * first (lib/device-roles.js, already held to device-roles-vectors.json), every
 * answer signed back. The copy is main's (lib/main/timelapse-keep.js), stubbed.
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
const Attach = require(path.join(ROOT, 'lib/timelapse-attach.js'));
const LanRest = require(path.join(ROOT, 'lib/lan-rest.js'));
const VECTORS = require(path.join(ROOT, 'test/fixtures/timelapse-phone-vectors.json'));

// ── The shared answers ──────────────────────────────────────────────────────

test('vectors: what a phone is told of a job\'s time-lapse', () => {
  assert.ok(VECTORS.phoneState.length >= 10);
  for (const v of VECTORS.phoneState) assert.deepEqual(Attach.phoneState(v.order, v.machine, v.opts), v.expect, v.name);
});

test('vectors: what a phone is told after asking to keep it', () => {
  assert.ok(VECTORS.keepAnswer.length >= 10);
  for (const v of VECTORS.keepAnswer) assert.deepEqual(Attach.keepAnswer(v.result), v.expect, v.name);
  assert.equal(VECTORS.maxBytes, Attach.MAX_BYTES);
});

test('the path: five or six segments, a decoded id that names no other place', () => {
  assert.deepEqual(LanRest.timelapsePath('/api/orders/a1b2/timelapse'), { id: 'a1b2', keep: false });
  assert.deepEqual(LanRest.timelapsePath('/api/orders/a%201/timelapse/keep'), { id: 'a 1', keep: true });
  for (const p of ['/api/orders/a1b2/timelapse/', '/api/orders/a1b2/timelapse/keep/x', '/api/orders//timelapse',
    '/api/orders/a%2Fb/timelapse', '/api/orders/..%2F..%2Fx/timelapse', '/api/orders/%2e%2e/timelapse',
    '/api/orders/a%5Cb/timelapse/keep', '/api/orders/%E0%A4%A/timelapse', '/api/orders/a%00/timelapse',
    '/api/printer/a1b2/timelapse', '/api/orders/a1b2/timelapses']) {
    assert.equal(LanRest.timelapsePath(p), null, p);
  }
});

test('the kept row goes on the job once per video and printer, and the window is told quietly', () => {
  const row = { filename: 'J1-timelapse-x.mp4', originalName: 'v.mp4', size: 10, kind: 'timelapse', from: { machineId: 'M1', video: 'v.mp4' } };
  const cur = { printLog: [{ id: 'J1', status: 'completed', attachedFiles: [{ filename: 'other.pdf' }] }] };
  const r = LanRest.timelapseKept(cur, 'J1', row);
  assert.equal(r.kept, true);
  assert.equal(r.store.printLog[0].attachedFiles.length, 2);
  assert.deepEqual(r.store.printLog[0].attachedFiles[1], row);
  assert.equal(cur.printLog[0].attachedFiles.length, 1, 'pure: the book handed in is not touched');
  assert.equal(r.emit.channel, 'lan-order-updated');
  assert.equal(r.emit.payload.quiet, true, 'not a status move: no "updated from phone" toast');
  assert.deepEqual(r.emit.payload.effects, []);
  assert.equal(LanRest.timelapseKept(r.store, 'J1', row).already, true);
  assert.equal(LanRest.timelapseKept(cur, 'gone', row).gone, true);
  const elsewhere = { ...row, from: { machineId: 'M2', video: 'v.mp4' } };
  assert.equal(LanRest.timelapseKept(r.store, 'J1', elsewhere).kept, true, 'the same name from another printer is another video');
});

// ── The route ───────────────────────────────────────────────────────────────

const PORT = 3971;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });
const U1 = { id: 'M1', name: 'U1', printerApi: { type: 'moonraker', host: '192.168.1.50', port: 7125 } };
const REC = { machineId: 'M1', video: 'plate_1.mp4', bytes: 2048, at: '2026-12-01T10:00:00.000Z' };

let tmp, handlers, store, sent, readToken, keepResult, keepCalls, discarded, copyingNow, historyReads;
let readOnlyNow = false;
const demoted = new Set();
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-lan-timelapse-'));
  handlers = new Map();
  sent = [];
  keepCalls = [];
  discarded = [];
  copyingNow = new Set();
  historyReads = 0;
  const minted = ApiTokens.generateToken({ label: 'reader', scopes: ['orders:read', 'orders:write'] });
  readToken = minted.token;
  store = {
    printLog: [
      { id: 'J1', project: 'Vase', status: 'completed', date: '2026-12-01', printerTimelapse: { ...REC } },
      { id: 'J2', project: 'Lamp', status: 'completed', date: '2026-12-02' },
    ],
    inventory: [], machines: [U1], clients: [],
    settings: { lanApi: { intakeToken: 'tok', apiTokens: [minted.record] } },
  };
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } };
  const real = Devices.createLanDevices({ fs, keyPath: path.join(tmp, 'devices.key'), seal, unseal });
  // A phone the owner later made a viewer: the record the shared rule reads.
  const lanDevices = Object.assign({}, real, {
    rulesRecord: (id) => (demoted.has(id) ? { role: 'viewer', rolesVersion: 1 } : real.rulesRecord(id)),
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
    // Present so POST /api/orders/:id/printed-outside is served: the same door.
    printedOutsideReads: async () => { historyReads += 1; return []; },
    phoneTimelapse: {
      readOnly: () => readOnlyNow,
      copying: (id) => copyingNow.has(id),
      keep: async (id) => { keepCalls.push(id); return typeof keepResult === 'function' ? keepResult(id) : keepResult; },
      discard: (filename) => discarded.push(filename),
    },
  });
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(r && r.ok, JSON.stringify(r));
});
after(async () => {
  await handlers.get('hub:stop-lan-server')?.(null, {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function enrolPhone() {
  const pair = crypto.generateKeyPairSync('x25519');
  const phonePub = crypto.createPublicKey(pair.privateKey).export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');
  const res = await fetch(`${BASE}/api/devices`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-khayt-pin': PIN }, body: JSON.stringify({ publicKey: phonePub, name: 'Phone' }) });
  assert.equal(res.status, 200);
  const out = await res.json();
  const shared = crypto.diffieHellman({ privateKey: pair.privateKey, publicKey: x25519Public(Buffer.from(out.publicKey, 'base64')) });
  return { out, key: Devices.deriveDeviceKey(shared, out.deviceId) };
}
function sign(dev, method, target, body) {
  const time = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const mac = Devices.requestMac(dev.key, Devices.canonicalRequest(method, target, time, nonce, body || Buffer.alloc(0)));
  return { 'x-khayt-device': dev.out.deviceId, 'x-khayt-time': time, 'x-khayt-nonce': nonce, 'x-khayt-mac': mac };
}
const target = (id, keep) => `/api/orders/${id}/timelapse${keep ? '/keep' : ''}`;
const ask = (dev, id) => fetch(BASE + target(id), { headers: sign(dev, 'GET', target(id)) });
const keepIt = (dev, id, body, headers = {}) => fetch(BASE + target(id, true), {
  method: 'POST', headers: { ...headers, ...sign(dev, 'POST', target(id, true), body) }, body,
});
const job = (id) => store.printLog.find((o) => o.id === id);

test('a paired phone is told the state, signed, and where the printer serves it', async () => {
  const dev = await enrolPhone();
  const res = await ask(dev, 'J1');
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('x-khayt-reply-mac'), 'signed back: the phone opens `url` only from a signed answer');
  assert.deepEqual(await res.json(), Attach.phoneState(job('J1'), U1, {}));
  copyingNow.add('J1');
  const busy = await (await ask(dev, 'J1')).json();
  copyingNow.delete('J1');
  assert.equal(busy.copying, true);
  const none = await ask(dev, 'J2');
  assert.deepEqual(await none.json(), { ok: true, state: 'none' });
});

test('refused before anything is read: the bare PIN, an API token, no credentials at all', async () => {
  for (const [method, keep] of [['GET', false], ['POST', true]]) {
    keepCalls.length = 0;
    const pinOnly = await fetch(BASE + target('J1', keep), { method, headers: { 'x-khayt-pin': PIN } });
    assert.equal(pinOnly.status, 403, method);
    assert.deepEqual(await pinOnly.json(), { ok: false, reason: 'device-key-required' });
    const token = await fetch(`${BASE}/v1/orders/J1/timelapse${keep ? '/keep' : ''}`, { method, headers: { authorization: 'Bearer ' + readToken } });
    assert.equal(token.status, 403, method + ' token');
    assert.deepEqual(await token.json(), { ok: false, reason: 'device-key-required' });
    const nobody = await fetch(BASE + target('J1', keep), { method });
    assert.equal(nobody.status, 401, method + ' nobody');
    assert.deepEqual(keepCalls, [], 'the copy was never asked');
  }
});

test('an unsigned body, a phone nobody enrolled, and a signature over another request are refused', async () => {
  const dev = await enrolPhone();
  keepCalls.length = 0;
  const stranger = { out: { deviceId: 'dev_' + crypto.randomBytes(8).toString('hex') }, key: crypto.randomBytes(32) };
  const unknown = await keepIt(stranger, 'J1');
  assert.ok(unknown.status === 401 || unknown.status === 403, 'an unenrolled device: ' + unknown.status);
  const forged = { out: dev.out, key: crypto.randomBytes(32) };
  const badMac = await keepIt(forged, 'J1');
  assert.ok(badMac.status === 401 || badMac.status === 403, 'a wrong key: ' + badMac.status);
  // Signed for J2, sent to J1: the path is in the signature.
  const h = sign(dev, 'POST', target('J2', true));
  const moved = await fetch(BASE + target('J1', true), { method: 'POST', headers: h });
  assert.ok(moved.status === 401 || moved.status === 403, 'a replayed signature on another job: ' + moved.status);
  assert.deepEqual(keepCalls, []);
});

test('a phone demoted to viewer may still read, and may not keep', async () => {
  const dev = await enrolPhone();
  demoted.add(dev.out.deviceId);
  try {
    keepCalls.length = 0;
    const read = await ask(dev, 'J1');
    assert.equal(read.status, 200, 'orders:read stays with a viewer');
    const keep = await keepIt(dev, 'J1');
    assert.equal(keep.status, 403);
    assert.ok(keep.headers.get('x-khayt-reply-mac'), 'the refusal is signed: the phone acts on it');
    assert.deepEqual(await keep.json(), { reason: 'role-scope', required: 'orders:write' });
    assert.deepEqual(keepCalls, [], 'refused before the copy');
    const self = await (await fetch(BASE + '/api/devices/self', { headers: sign(dev, 'GET', '/api/devices/self') })).json();
    assert.ok(!(self.can || []).includes('timelapse-keep'), 'a viewer is not offered Keep as proof');
  } finally { demoted.delete(dev.out.deviceId); }
  const owner = await (await fetch(BASE + '/api/devices/self', { headers: sign(dev, 'GET', '/api/devices/self') })).json();
  assert.ok(owner.can.includes('timelapse-keep'), 'the owner\'s phone is');
});

test('a job the book does not have, or an id that names another place, never reaches the copy', async () => {
  const dev = await enrolPhone();
  keepCalls.length = 0;
  const missing = await ask(dev, 'nope');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { ok: false, reason: 'not-found' });
  const missingKeep = await keepIt(dev, 'nope');
  assert.equal(missingKeep.status, 404);
  for (const id of ['..%2F..%2Fetc', 'a%2Fb', '%2e%2e']) {
    const r = await keepIt(dev, id);
    assert.ok(r.status >= 400 && r.status < 500, id + ': ' + r.status);
  }
  assert.deepEqual(keepCalls, []);
});

test('keep takes no body and no other content type', async () => {
  const dev = await enrolPhone();
  keepCalls.length = 0;
  const withBody = await keepIt(dev, 'J1', Buffer.from('{"filename":"../../x"}'), { 'content-type': 'application/json' });
  assert.equal(withBody.status, 413);
  assert.deepEqual(await withBody.json(), { ok: false, reason: 'no-body-expected' });
  const oddType = await keepIt(dev, 'J1', undefined, { 'content-type': 'text/plain' });
  assert.equal(oddType.status, 415);
  assert.deepEqual(keepCalls, []);
});

test('Keep as proof: copied, put on the job in the book\'s write, the window told quietly', async () => {
  const dev = await enrolPhone();
  sent.length = 0; discarded.length = 0;
  const row = { filename: 'J1-timelapse-mj3k2.mp4', originalName: 'plate_1.mp4', size: 2000, kind: 'timelapse', from: { machineId: 'M1', video: 'plate_1.mp4' } };
  keepResult = { ok: true, row };
  const res = await keepIt(dev, 'J1');
  assert.equal(res.status, 201);
  assert.ok(res.headers.get('x-khayt-reply-mac'));
  assert.deepEqual(await res.json(), { ok: true, state: 'kept', bytes: 2000, filename: 'J1-timelapse-mj3k2.mp4' });
  assert.deepEqual(job('J1').attachedFiles, [row]);
  const told = sent.find((s) => s.channel === 'lan-order-updated');
  assert.ok(told && told.payload.quiet === true && told.payload.id === 'J1');
  assert.deepEqual(discarded, []);
  // Asked again: the record says kept, and a second copy the book does not take is removed.
  keepResult = { ok: true, row: { ...row, filename: 'J1-timelapse-mj3k9.mp4' } };
  const again = await keepIt(dev, 'J1');
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ok: true, state: 'kept' });
  assert.deepEqual(discarded, ['J1-timelapse-mj3k9.mp4']);
  assert.equal(job('J1').attachedFiles.length, 1);
  // A copy under a name the book already holds is that job's proof: never removed.
  keepResult = { ok: true, row };
  const same = await keepIt(dev, 'J1');
  assert.equal(same.status, 200);
  assert.deepEqual(discarded, ['J1-timelapse-mj3k9.mp4'], 'the kept file stays');
  const state = await (await ask(dev, 'J1')).json();
  assert.deepEqual(state, { ok: true, state: 'kept', bytes: 2000 });
});

test('a job deleted while its video was copying keeps no file', async () => {
  const dev = await enrolPhone();
  discarded.length = 0;
  store.printLog.push({ id: 'J3', status: 'completed', printerTimelapse: { ...REC, video: 'p3.mp4' } });
  keepResult = () => {
    store = { ...store, printLog: store.printLog.filter((o) => o.id !== 'J3') };
    return { ok: true, row: { filename: 'J3-timelapse-a.mp4', size: 5, kind: 'timelapse', from: { machineId: 'M1', video: 'p3.mp4' } } };
  };
  const res = await keepIt(dev, 'J3');
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { ok: false, reason: 'no-timelapse' });
  assert.deepEqual(discarded, ['J3-timelapse-a.mp4']);
});

test('the copy\'s refusals reach the phone as the Mac words them', async () => {
  const dev = await enrolPhone();
  const cases = [
    [{ ok: false, reason: 'busy' }, 409, { ok: false, reason: 'copying' }],
    [{ ok: false, reason: 'unreachable' }, 502, { ok: false, reason: 'printer-unreachable' }],
    [{ ok: false, reason: 'no-machine' }, 409, { ok: false, reason: 'no-machine' }],
    [{ ok: false, reason: 'over-budget', bytes: 157286401, maxBytes: 157286400 }, 200, { ok: true, state: 'link', reason: 'over-budget', maxBytes: 157286400, bytes: 157286401 }],
    [{ ok: false, reason: 'size-unknown' }, 200, { ok: true, state: 'link', reason: 'size-unknown', maxBytes: Attach.MAX_BYTES }],
  ];
  for (const [result, status, body] of cases) {
    keepResult = result;
    const res = await keepIt(dev, 'J2');
    assert.equal(res.status, status, result.reason);
    assert.deepEqual(await res.json(), body, result.reason);
  }
  keepResult = () => { throw new Error('socket hang up'); };
  const threw = await keepIt(dev, 'J2');
  assert.equal(threw.status, 502);
});

test('an API token beside a signed phone is refused on every signed-phone route (Fable #3370 M1)', async () => {
  const dev = await enrolPhone();
  const bearer = { authorization: 'Bearer ' + readToken }; // orders:read + orders:write
  const routes = [
    ['GET', target('J1')],
    ['POST', target('J1', true)],
    ['POST', '/api/orders/J1/printed-outside'],
    ['POST', '/api/orders/J1/photos'],
  ];
  for (const viewer of [true, false]) {
    if (viewer) demoted.add(dev.out.deviceId); else demoted.delete(dev.out.deviceId);
    for (const [method, p] of routes) {
      keepCalls.length = 0; historyReads = 0;
      const before = JSON.stringify(store.printLog);
      const res = await fetch(BASE + p, { method, headers: { ...bearer, ...sign(dev, method, p) } });
      const who = (viewer ? 'viewer ' : 'owner ') + method + ' ' + p;
      assert.equal(res.status, 403, who);
      assert.deepEqual(await res.json(), { ok: false, reason: 'device-key-required' }, who);
      assert.deepEqual(keepCalls, [], who + ': the copy was never asked');
      assert.equal(historyReads, 0, who + ': the printer was never asked');
      assert.equal(JSON.stringify(store.printLog), before, who + ': the book is unchanged');
    }
  }
  demoted.delete(dev.out.deviceId);
  // The same phone without the token is served as before.
  assert.equal((await ask(dev, 'J1')).status, 200);
});

test('a book this computer may not write gets no copy: refused before the printer is asked', async () => {
  const dev = await enrolPhone();
  keepCalls.length = 0;
  readOnlyNow = true;
  try {
    const res = await keepIt(dev, 'J1');
    assert.equal(res.status, 409);
    assert.ok(res.headers.get('x-khayt-reply-mac'));
    assert.deepEqual(await res.json(), { ok: false, reason: 'read-only' });
    assert.deepEqual(keepCalls, []);
  } finally { readOnlyNow = false; }
});

test('a retired printer is asked nothing (lib/main/timelapse-keep.js)', async () => {
  const { createTimelapseKeep } = require(path.join(ROOT, 'lib/main/timelapse-keep.js'));
  let asked = 0;
  const book = (m) => ({ machines: [m], printLog: [{ id: 'J9', status: 'completed', printerTimelapse: { ...REC } }] });
  for (const m of [{ ...U1, status: 'retired' }, { ...U1, retiredAt: '2026-11-01' }]) {
    const k = createTimelapseKeep({
      read: async () => { asked += 1; return {}; }, stream: async () => { asked += 1; return null; },
      readBook: () => book(m), updateStoreOnDisk: async () => {}, filesDir: () => tmp, fs,
    });
    assert.deepEqual(await k.keep('J9'), { ok: false, reason: 'no-machine' });
  }
  assert.equal(asked, 0);
});
