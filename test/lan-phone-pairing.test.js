/**
 * Pairing a phone by a code, with a role (C1 + C9), on the Windows/Linux LAN
 * server: lib/main/phone-pairing.js (the window and the commit-then-reveal
 * state machine), lib/lan-devices.js admitPhone / rulesRecord, and the routes
 * and role checks in lib/lan-server.js. The Mac's LanConnectorPairing (phone
 * flavour) and LanServer.phonePairRoute / roleRefusal / deviceSelf are the
 * reference: the same statuses and bodies (docs/LAN_API.md).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));
const { createLanIdentity } = require(path.join(ROOT, 'lib/lan-identity.js'));
const Devices = require(path.join(ROOT, 'lib/lan-devices.js'));
const PP = require(path.join(ROOT, 'lib/main/phone-pairing.js'));
const Roles = require(path.join(ROOT, 'lib/device-roles.js'));

const PORT = 3977;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const b64 = (s) => Buffer.from(s, 'base64');
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });
const ed25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
const rawPub = (k) => crypto.createPublicKey(k).export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-phone-pair-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ── The window, on its own (an injected monotonic clock) ──────────────────

function phoneHalf() {
  const pair = crypto.generateKeyPairSync('x25519');
  const publicKey = rawPub(pair.privateKey);
  const nonce = crypto.randomBytes(16).toString('base64');
  return { pair, publicKey, nonce, commit: PP.commitment(publicKey, nonce).toString('base64') };
}
const fakeIdentity = (() => {
  const k = crypto.generateKeyPairSync('ed25519');
  return { publicKey: rawPub(k.privateKey), sign: (m) => crypto.sign(null, Buffer.from(m), k.privateKey).toString('base64') };
})();
function windowAt() {
  let t = 1000;
  const w = PP.createPhonePairing({ clock: () => t, enabled: () => true });
  return { w, advance: (ms) => { t += ms; } };
}
const ask = (w, phone) => w.request({ commit: phone.commit, name: 'Phone', app: 'Khayt', version: '1', address: '10.0.0.2', identity: fakeIdentity });

test('off by default: open does nothing, and enabled() that throws is off', () => {
  const off = PP.createPhonePairing({ clock: () => 0 });
  assert.equal(off.open(), false);
  assert.equal(off.isOpen(), false);
  const throws = PP.createPhonePairing({ clock: () => 0, enabled: () => { throw new Error('x'); } });
  assert.equal(throws.open(), false);
});

test('the window lasts 120 s on the monotonic clock', () => {
  const { w, advance } = windowAt();
  assert.equal(w.open(), true);
  advance(119_999);
  assert.equal(w.isOpen(), true);
  advance(1);
  assert.equal(w.isOpen(), false);
  assert.equal(w.snapshot().lastClosed, 'timedOut');
  assert.deepEqual(ask(w, phoneHalf()), { refusal: 'closed' });
});

test('at most 3 offers per opened window, whatever became of them; then it shuts', () => {
  const { w } = windowAt();
  w.open();
  const one = ask(w, phoneHalf()).offer;
  assert.deepEqual(ask(w, phoneHalf()), { refusal: 'busy' }, 'one request at a time');
  w.deny();
  assert.equal(w.poll(one.pairId, one.pollSecret), 'denied');
  const two = ask(w, phoneHalf()).offer;
  assert.equal(w.reveal(two.pairId, two.pollSecret, phoneHalf().publicKey, crypto.randomBytes(16).toString('base64')), 'refused');
  const three = ask(w, phoneHalf()).offer;
  assert.equal(w.snapshot().offersLeft, 0);
  assert.deepEqual(w.cancel(three.pairId, three.pollSecret), { state: 'cancelled' });
  assert.equal(w.isOpen(), false);
  assert.equal(w.snapshot().lastClosed, 'offersUsed');
  assert.equal(w.poll(three.pairId, three.pollSecret), 'expired');
});

test('a bad commitment spends no offer; an unrevealed offer expires after 30 s and frees the slot', () => {
  const { w, advance } = windowAt();
  w.open();
  assert.deepEqual(w.request({ commit: 'AAAA', identity: fakeIdentity }), { refusal: 'badCommit' });
  assert.deepEqual(w.request({ commit: Buffer.alloc(31).toString('base64'), identity: fakeIdentity }), { refusal: 'badCommit' });
  assert.equal(w.snapshot().offersLeft, 3);
  const p = phoneHalf();
  const o = ask(w, p).offer;
  advance(30_001);
  assert.equal(w.poll(o.pairId, o.pollSecret), 'expired');
  assert.equal(w.reveal(o.pairId, o.pollSecret, p.publicKey, p.nonce), 'unknown', 'too late: it is gone');
  assert.ok(ask(w, phoneHalf()).offer, 'the slot is free');
});

test('reveal: wrong secret spends nothing; a match gives the number; a second is "already"; approve needs the one shown', () => {
  const { w } = windowAt();
  w.open();
  const p = phoneHalf();
  const o = ask(w, p).offer;
  assert.equal(w.reveal(o.pairId, 'not-the-secret', p.publicKey, p.nonce), 'unknown');
  assert.equal(w.snapshot().pending.revealed, false);
  assert.equal(w.approve({ pairId: o.pairId, check: '000000' }, () => assert.fail('nothing to approve yet')), false);
  assert.equal(w.reveal(o.pairId, o.pollSecret, p.publicKey, p.nonce), 'accepted');
  assert.equal(w.reveal(o.pairId, o.pollSecret, p.publicKey, p.nonce), 'already');
  const check = PP.checkNumber(o.deviceId, o.identity, o.publicKey, p.publicKey, p.nonce);
  assert.equal(w.snapshot().pending.check, check);
  assert.equal(w.approve({ pairId: o.pairId, check: check === '000000' ? '000001' : '000000' }, () => assert.fail('another number')), false);
  assert.throws(() => w.approve({ pairId: o.pairId, check }, () => { throw new Error('keychain'); }));
  assert.equal(w.poll(o.pairId, o.pollSecret), 'waiting', 'an enrolment that failed changes nothing');
  let got = null;
  assert.equal(w.approve({ pairId: o.pairId, check }, (r) => { got = r; }), true);
  assert.equal(got.deviceId, o.deviceId);
  assert.equal(got.phonePublic, p.publicKey);
  assert.equal(w.poll(o.pairId, o.pollSecret), 'approved');
  assert.deepEqual(w.cancel(o.pairId, o.pollSecret), { answered: 'approved' }, 'an approval is never undone');
  assert.equal(w.isOpen(), false);
  assert.equal(w.snapshot().lastClosed, 'paired');
  assert.ok(!JSON.stringify(w.snapshot()).includes(o.pollSecret), 'the screen never sees the secret');
});

test('refused reveals: a short nonce, an all-zero key, a key that is not the one committed', () => {
  const zero = Buffer.alloc(32).toString('base64');
  const cases = [
    (p) => { const n = crypto.randomBytes(15).toString('base64'); return { commit: PP.commitment(p.publicKey, n).toString('base64'), key: p.publicKey, nonce: n }; },
    () => { const n = crypto.randomBytes(16).toString('base64'); return { commit: PP.commitment(zero, n).toString('base64'), key: zero, nonce: n }; },
    (p) => ({ commit: p.commit, key: phoneHalf().publicKey, nonce: p.nonce }),
  ];
  for (const make of cases) {
    const { w } = windowAt();
    w.open();
    const c = make(phoneHalf());
    const o = w.request({ commit: c.commit, identity: fakeIdentity }).offer;
    assert.equal(w.reveal(o.pairId, o.pollSecret, c.key, c.nonce), 'refused');
    assert.equal(w.poll(o.pairId, o.pollSecret), 'expired');
  }
});

// ── Over HTTP ─────────────────────────────────────────────────────────────

let store, handlers, lanIdentity, lanDevices, mono = 0, pairOn = true;
let switchCalls = [];
let readsAsked = [], readsFail = false;
const LAPSE_START = Date.UTC(2026, 10, 28, 22, 40, 0) / 1000;
const lapseStamp = (t) => new Date(t * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
const U1_HISTORY = { result: { jobs: [
  { job_id: '0000A1', filename: 'SB_SPHERE_BOLT_PLA_18m.gcode', status: 'completed', start_time: LAPSE_START, end_time: LAPSE_START + 1080, print_duration: 1080.4 },
  { job_id: '0000A0', filename: 'Gold_Whip_Handle.gcode', status: 'cancelled', start_time: LAPSE_START - 13000, end_time: LAPSE_START - 12800, print_duration: 180 },
  { job_id: '00009F', filename: 'Now.gcode', status: 'in_progress', start_time: LAPSE_START + 4000 },
] } };
const U1_CAMERA = { result: [
  { path: `SB_SPHERE_BOLT_PLA_18m_${lapseStamp(LAPSE_START)}.mp4`, modified: LAPSE_START + 1115, size: 35651584 },
  { path: `SB_SPHERE_BOLT_PLA_18m_${lapseStamp(LAPSE_START)}.jpg`, modified: LAPSE_START + 1081, size: 90000 },
] };
const ipc = (name, arg) => handlers.get(name)(null, arg);
function start(pin) { return ipc('hub:start-lan-server', { port: PORT, pin, bindLan: 'loopback' }); }
before(async () => {
  handlers = new Map();
  store = { printLog: [{ id: 'o1', project: 'P', client: 'C', status: 'pending', date: '2026-10-01' }, { id: 'q1', project: 'Q', client: 'C', status: 'quote', date: '2026-10-01' }],
    inventory: [], machines: [], clients: [], settings: { lanApi: { intakeToken: 'tok' } } };
  lanIdentity = createLanIdentity({ fs, keyPath: path.join(tmp, 'id.key'), seal, unseal });
  lanDevices = Devices.createLanDevices({ fs, keyPath: path.join(tmp, 'devices.key'), seal, unseal });
  registerLanServer({
    fs,
    ipcMain: { handle: (n, f) => handlers.set(n, f) },
    BrowserWindow: class { static getAllWindows() { return []; } },
    // The app's own (main.js): it THROWS on a broken body, so a route's 400 is what the app sends.
    safeJsonParse: require('../lib/safe-json.js').safeJsonParse,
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
    lanIdentity,
    lanDevices,
    phonePairing: PP.createPhonePairing({ clock: () => mono, enabled: () => pairOn }),
    // POST /api/network/switch over the same book; what main would publish and tell the window, recorded.
    phoneNetworkSwitch: require('../lib/main/phone-network-switch.js').createPhoneNetworkSwitch({
      getSettings: () => store.settings,
      updateNetwork: async (fn) => {
        const before = (store.settings && store.settings.network) || {};
        const next = fn(before);
        if (next !== before) store = { ...store, settings: { ...store.settings, network: next } };
      },
      publish: async (a) => { switchCalls.push({ publish: a, bookOffline: !!(store.settings.network && store.settings.network.offline) }); return { ok: true, via: 'cloud' }; },
      highestSeen: () => null,
      notify: (n) => switchCalls.push({ notify: n }),
    }),
    // The two printer GETs (main.js printedOutsideReads), standing in: a U1's answers.
    printedOutsideReads: async (machine) => {
      readsAsked.push(machine && machine.id);
      if (readsFail) throw new Error('Printer answered HTTP 503');
      return require('../lib/printed-outside.js').prints(U1_HISTORY, U1_CAMERA);
    },
  });
  assert.ok((await start(PIN)).ok);
});
after(async () => { await handlers.get('hub:stop-lan-server')?.(null, {}); });

const asOwner = () => { store.settings.operatorLockEnabled = false; };
function asOperator(roleKey) {
  store.operators = [{ id: 'op1', name: 'Someone', roleKey }];
  store.settings.operatorLockEnabled = true;
  store.settings.activeOperatorId = roleKey ? 'op1' : null;
}

async function call(method, p, { headers = {}, body } = {}) {
  const res = await fetch(BASE + p, { method, headers: body != null ? { 'content-type': 'application/json', ...headers } : headers, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) { /* not json */ }
  return { status: res.status, json, text, mac: res.headers.get('x-khayt-reply-mac') };
}
const offerOf = (phone, extra = {}) => call('POST', '/api/devices/pair', { body: { v: 2, commit: phone.commit, name: 'Test phone', app: 'Khayt', version: '1.0', ...extra } });

/** The phone's whole side, and the person's Approve. */
async function pairPhone(role, { approveAs = asOwner } = {}) {
  asOwner();
  const opened = await ipc('hub:phone-pair-open');
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const phone = phoneHalf();
  const o = await offerOf(phone);
  assert.equal(o.status, 200, o.text);
  const offer = o.json;
  assert.deepEqual(Object.keys(offer).sort(), ['deviceId', 'identity', 'pairId', 'pollSecret', 'publicKey', 'sig']);
  // The phone checks the identity signed this offer for ITS commit.
  assert.equal(crypto.verify(null, Buffer.from(PP.offerMessage(offer.deviceId, offer.publicKey, phone.commit)), ed25519Public(b64(offer.identity)), b64(offer.sig)), true);
  assert.equal(offer.identity, lanIdentity.identity().publicKey);
  const r = await call('POST', `/api/devices/pair/${offer.pairId}/reveal`, { headers: { 'x-khayt-poll': offer.pollSecret }, body: { publicKey: phone.publicKey, nonce: phone.nonce } });
  assert.deepEqual([r.status, r.json], [200, { state: 'waiting' }]);
  const phoneCheck = PP.checkNumber(offer.deviceId, offer.identity, offer.publicKey, phone.publicKey, phone.nonce);
  const shown = await ipc('hub:phone-pair-state');
  assert.equal(shown.pending.check, phoneCheck, 'both screens show the same number');
  approveAs();
  const approved = await ipc('hub:phone-pair-approve', { role, pairId: offer.pairId, check: shown.pending.check });
  asOwner();
  const shared = crypto.diffieHellman({ privateKey: phone.pair.privateKey, publicKey: x25519Public(b64(offer.publicKey)) });
  return { approved, offer, out: { deviceId: offer.deviceId }, key: Devices.deriveDeviceKey(shared, offer.deviceId) };
}
function sign(dev, method, target, body, { time = Math.floor(Date.now() / 1000), nonce = crypto.randomBytes(16).toString('hex') } = {}) {
  const mac = Devices.requestMac(dev.key, Devices.canonicalRequest(method, target, String(time), nonce, body ? Buffer.from(body) : undefined));
  return { 'x-khayt-device': dev.out.deviceId, 'x-khayt-time': String(time), 'x-khayt-nonce': nonce, 'x-khayt-mac': mac };
}
async function signed(dev, method, target, body) {
  const text = body == null ? undefined : JSON.stringify(body);
  const headers = sign(dev, method, target, text);
  const r = await call(method, target, { headers, body: text });
  r.nonce = headers['x-khayt-nonce'];
  return r;
}
const macOk = (dev, r) => r.mac === Devices.replyMac(dev.key, r.nonce, r.status, Buffer.from(r.text));
// A phone paired on the PIN BEFORE pairing by code was switched on (item 48, Option B): enrolled with
// code pairing off, as such a phone was. It keeps signing afterwards; only NEW PIN pairing is retired.
async function enrolWithPin() {
  const pair = crypto.generateKeyPairSync('x25519');
  const was = pairOn;
  pairOn = false;
  let r;
  try { r = await call('POST', '/api/devices', { headers: { 'x-khayt-pin': PIN }, body: { publicKey: rawPub(pair.privateKey), name: 'PIN phone' } }); }
  finally { pairOn = was; }
  assert.equal(r.status, 200, r.text);
  const shared = crypto.diffieHellman({ privateKey: pair.privateKey, publicKey: x25519Public(b64(r.json.publicKey)) });
  return { out: r.json, key: Devices.deriveDeviceKey(shared, r.json.deviceId) };
}

test('a phone pairs by code: the numbers agree, the person approves with a role, and it signs from then on', async () => {
  const dev = await pairPhone('operator');
  assert.equal(dev.approved.ok, true, JSON.stringify(dev.approved));
  const poll = await call('GET', `/api/devices/pair/${dev.offer.pairId}`, { headers: { 'x-khayt-poll': dev.offer.pollSecret } });
  assert.deepEqual([poll.status, poll.json], [200, { state: 'approved' }]);
  const listed = lanDevices.list().find((d) => d.deviceId === dev.out.deviceId);
  assert.deepEqual([listed.role, listed.codePaired, listed.name], ['operator', true, 'Test phone']);
  const orders = await signed(dev, 'GET', '/api/orders');
  assert.equal(orders.status, 200);
  const self = await signed(dev, 'GET', '/api/devices/self');
  assert.equal(self.status, 200);
  // `can`: an operator may make jobs, so it is offered Duplicate job (POST /api/orders/:id/duplicate).
  assert.deepEqual(self.json, { deviceId: dev.out.deviceId, role: 'operator', scopes: [...Roles.scopesFor('operator')], can: ['duplicate-job', 'mark-delivered', 'qc-fail'] });
  assert.ok(macOk(dev, self), '/api/devices/self is signed back');
});

test('the pair routes: 404 off, 403 closed, 400 bad body, 409 busy, 421 not local', async () => {
  pairOn = false;
  try {
    const off = await offerOf(phoneHalf());
    assert.deepEqual([off.status, off.json], [404, { error: 'not_found' }]);
    assert.deepEqual(await ipc('hub:phone-pair-open'), { ok: false, error: 'off' });
  } finally { pairOn = true; }
  await ipc('hub:phone-pair-close');
  const closed = await offerOf(phoneHalf());
  assert.equal(closed.status, 403);
  assert.equal(closed.json.reason, 'pairing-closed');
  asOwner();
  await ipc('hub:phone-pair-open');
  for (const body of [{ commit: phoneHalf().commit }, { v: 1, commit: phoneHalf().commit }, { v: 2 }, 'not json']) {
    const r = await call('POST', '/api/devices/pair', { body });
    assert.deepEqual([r.status, r.json], [400, { error: 'commit' }], JSON.stringify(body));
  }
  const short = await offerOf({ commit: Buffer.alloc(16).toString('base64') });
  assert.deepEqual([short.status, short.json], [400, { error: 'commit' }]);
  assert.equal((await ipc('hub:phone-pair-state')).offersLeft, 3, 'none of those spent an offer');
  assert.equal((await offerOf(phoneHalf())).status, 200);
  const busy = await offerOf(phoneHalf());
  assert.equal(busy.status, 409);
  assert.equal(busy.json.reason, 'pairing-busy');
  // A Host that is not this computer (DNS rebinding) is 421.
  const status = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: '/api/devices/pair', method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); });
    r.on('error', reject);
    r.end(JSON.stringify({ v: 2, commit: phoneHalf().commit }));
  });
  assert.equal(status, 421);
  await ipc('hub:phone-pair-close');
});

test('reveal, poll and cancel: every status the phone acts on', async () => {
  asOwner();
  await ipc('hub:phone-pair-open');
  const p = phoneHalf();
  const { json: o } = await offerOf(p);
  const poll = (secret = o.pollSecret) => call('GET', `/api/devices/pair/${o.pairId}`, { headers: { 'x-khayt-poll': secret } });
  assert.deepEqual((await poll()).json, { state: 'waiting' });
  const wrong = await poll('nope');
  assert.deepEqual([wrong.status, wrong.json], [404, { state: 'unknown' }]);
  const unknownId = await call('GET', '/api/devices/pair/zzzzzzzzzzzz', { headers: { 'x-khayt-poll': o.pollSecret } });
  assert.deepEqual([unknownId.status, unknownId.json], [404, { state: 'unknown' }]);
  const badId = await call('GET', '/api/devices/pair/NOT-AN-ID', { headers: { 'x-khayt-poll': o.pollSecret } });
  assert.deepEqual([badId.status, badId.json], [404, { state: 'unknown' }]);
  const reveal = (secret, body) => call('POST', `/api/devices/pair/${o.pairId}/reveal`, { headers: { 'x-khayt-poll': secret }, body });
  const w404 = await reveal('nope', { publicKey: p.publicKey, nonce: p.nonce });
  assert.deepEqual([w404.status, w404.json], [404, { state: 'unknown' }], 'the wrong secret spends nothing');
  const ok = await reveal(o.pollSecret, { publicKey: p.publicKey, nonce: p.nonce });
  assert.deepEqual([ok.status, ok.json], [200, { state: 'waiting' }]);
  const again = await reveal(o.pollSecret, { publicKey: p.publicKey, nonce: p.nonce });
  assert.deepEqual([again.status, again.json], [409, { reason: 'already-revealed' }]);
  const del = (secret = o.pollSecret) => call('DELETE', `/api/devices/pair/${o.pairId}`, { headers: { 'x-khayt-poll': secret } });
  assert.deepEqual([(await del('nope')).status, (await del('nope')).json], [404, { state: 'unknown' }]);
  const c = await del();
  assert.deepEqual([c.status, c.json], [200, { state: 'cancelled' }]);
  assert.deepEqual((await poll()).json, { state: 'expired' });
  const c2 = await del();
  assert.deepEqual([c2.status, c2.json], [409, { state: 'expired' }]);
  assert.equal((await ipc('hub:phone-pair-state')).pending, null, 'the person\'s screen goes back to waiting');
  // A bad reveal expires its offer.
  const q = phoneHalf();
  const { json: o2 } = await offerOf(q);
  const bad = await call('POST', `/api/devices/pair/${o2.pairId}/reveal`, { headers: { 'x-khayt-poll': o2.pollSecret }, body: { publicKey: phoneHalf().publicKey, nonce: q.nonce } });
  assert.deepEqual([bad.status, bad.json], [403, { state: 'expired', reason: 'bad-reveal' }]);
  // That was the second offer of three, and the window is still open for the third.
  assert.equal((await ipc('hub:phone-pair-state')).offersLeft, 1);
  await ipc('hub:phone-pair-close');
});

test('the window shuts after 120 s on the monotonic clock, and with the server', async () => {
  asOwner();
  await ipc('hub:phone-pair-open');
  mono += 120_000;
  assert.equal((await offerOf(phoneHalf())).status, 403);
  assert.equal((await ipc('hub:phone-pair-state')).lastClosed, 'timedOut');
  await ipc('hub:phone-pair-open');
  await handlers.get('hub:stop-lan-server')(null, {});
  assert.equal((await ipc('hub:phone-pair-state')).lastClosed, 'serverStopped');
  assert.deepEqual(await ipc('hub:phone-pair-open'), { ok: false, error: 'server_stopped' });
  assert.ok((await start(PIN)).ok);
  await fetch(`${BASE}/api/status?format=json`).catch(() => {});
});

test('who may approve: the owner any role, a manager up to manager, nobody else', async () => {
  // A manager may open and approve up to manager, never owner.
  asOperator('manager');
  assert.deepEqual((await ipc('hub:phone-pair-state')).grantable, ['manager', 'operator', 'viewer']);
  assert.equal((await ipc('hub:phone-pair-state')).defaultRole, 'operator');
  const refused = await pairPhone('owner', { approveAs: () => asOperator('manager') });
  assert.deepEqual(refused.approved, { ok: false, error: 'role_not_grantable' });
  assert.equal(lanDevices.rulesRecord(refused.out.deviceId), null, 'nothing enrolled');
  await ipc('hub:phone-pair-close');
  const mgr = await pairPhone('manager', { approveAs: () => asOperator('manager') });
  assert.equal(mgr.approved.ok, true);
  assert.equal((await signed(mgr, 'GET', '/api/devices/self')).json.role, 'manager');
  // Operators, viewers and nobody signed in under the lock may not open it.
  for (const who of ['operator', 'viewer', null]) {
    asOperator(who);
    assert.deepEqual(await ipc('hub:phone-pair-open'), { ok: false, error: 'not_permitted' }, String(who));
    assert.deepEqual(await ipc('hub:phone-pair-approve', { role: 'viewer', pairId: 'x', check: '1' }), { ok: false, error: 'not_permitted' });
  }
  asOwner();
  // The owner may give owner; a number that is not the one shown enrols nothing.
  await ipc('hub:phone-pair-open');
  const p = phoneHalf();
  const { json: o } = await offerOf(p);
  await call('POST', `/api/devices/pair/${o.pairId}/reveal`, { headers: { 'x-khayt-poll': o.pollSecret }, body: { publicKey: p.publicKey, nonce: p.nonce } });
  const check = (await ipc('hub:phone-pair-state')).pending.check;
  assert.deepEqual(await ipc('hub:phone-pair-approve', { role: 'owner', pairId: o.pairId, check: check === '123456' ? '654321' : '123456' }), { ok: false, error: 'nothing_to_approve' });
  assert.equal((await ipc('hub:phone-pair-approve', { role: 'owner', pairId: o.pairId, check })).ok, true);
  assert.equal(lanDevices.rulesRecord(o.deviceId).role, 'owner');
});

test('deny answers that request and keeps the window open', async () => {
  asOwner();
  await ipc('hub:phone-pair-open');
  const p = phoneHalf();
  const { json: o } = await offerOf(p);
  await ipc('hub:phone-pair-deny');
  assert.deepEqual((await call('GET', `/api/devices/pair/${o.pairId}`, { headers: { 'x-khayt-poll': o.pollSecret } })).json, { state: 'denied' });
  assert.equal((await ipc('hub:phone-pair-state')).open, true);
  await ipc('hub:phone-pair-close');
});

test('roles on every signed request: refused 403 role-scope, signed, before the route runs', async () => {
  const viewer = await pairPhone('viewer');
  const operator = await pairPhone('operator');
  const manager = await pairPhone('manager');
  assert.equal((await signed(viewer, 'GET', '/api/orders')).status, 200);
  const waste = await signed(viewer, 'POST', '/api/waste', { grams: 3 });
  assert.deepEqual([waste.status, waste.json], [403, { reason: 'role-scope', required: 'waste:write' }]);
  assert.ok(macOk(viewer, waste), 'the refusal verifies under the phone\'s key, over its nonce');
  // Pricing through a job update is quote:write, whatever the route's scope.
  const before = JSON.stringify(store.printLog);
  const price = await signed(operator, 'PATCH', '/api/orders/o1', { price: 5 });
  assert.deepEqual([price.status, price.json], [403, { reason: 'role-scope', required: 'quote:write' }]);
  const accept = await signed(operator, 'PATCH', '/api/orders/q1', { status: 'pending' });
  assert.deepEqual([accept.status, accept.json], [403, { reason: 'role-scope', required: 'quote:write' }], 'moving a quote on is pricing');
  assert.equal(JSON.stringify(store.printLog), before, 'the route never ran');
  assert.notEqual((await signed(operator, 'PATCH', '/api/orders/o1', { notes: 'x' })).json?.reason, 'role-scope');
  // The book, and enrolling another device, are beyond a manager.
  const book = await signed(manager, 'POST', '/api/store/deltas', { ops: [] });
  assert.deepEqual([book.status, book.json], [403, { reason: 'role-scope', required: 'book:write' }]);
  // With code pairing off, so the role table (not the retired-PIN-pairing 410) is what answers.
  pairOn = false;
  let enrol;
  try { enrol = await signed(manager, 'POST', '/api/devices', { publicKey: phoneHalf().publicKey, name: 'x' }); } finally { pairOn = true; }
  assert.deepEqual([enrol.status, enrol.json], [403, { reason: 'role-scope', required: 'owner' }], 'a route the table does not name is the owner\'s');
  assert.ok(macOk(manager, enrol));
  // The queue page, outside /api, is the owner's too.
  assert.equal((await signed(viewer, 'GET', '/')).status, 403);
});

test('fails closed: an encoded slash, a dot segment or a control character in the path is the owner\'s', async () => {
  const manager = await pairPhone('manager');
  // Sent as written (http.request), since fetch would fold a dot segment away before signing.
  const raw = (target, text) => new Promise((resolve, reject) => {
    const headers = { 'content-type': 'application/json', ...sign(manager, 'POST', target, text) };
    const r = http.request({ host: '127.0.0.1', port: PORT, path: target, method: 'POST', headers, agent: false }, (res) => {
      let body = ''; res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
    });
    r.on('error', reject);
    r.end(text);
  });
  for (const target of ['/api/orders/o1%2Fapprove', '/api/orders/o1%00', '/api/orders/a%5Cb', '/api/orders/o1%2F..%2Fapprove']) {
    const r = await raw(target, JSON.stringify({ status: 'pending' }));
    assert.deepEqual([r.status, r.json], [403, { reason: 'role-scope', required: 'owner' }], target);
  }
  // A literal dot segment is folded by the URL parser BEFORE routing, and the
  // rule is asked about the route it folds to, never another: here a create
  // with a price, which is quote:write and beyond an operator.
  const operator = await pairPhone('operator');
  const text = JSON.stringify({ project: 'x', price: 9 });
  const folded = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: '/api/orders/o1/%2e%2e', method: 'POST', agent: false,
      headers: { 'content-type': 'application/json', ...sign(operator, 'POST', '/api/orders/o1/%2e%2e', text) } }, (res) => {
      let body = ''; res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
    });
    r.on('error', reject);
    r.end(text);
  });
  assert.deepEqual([folded.status, folded.json], [403, { reason: 'role-scope', required: 'quote:write' }]);
});

test('a code-paired device whose role is garbled or lost reads as the least, never the owner', async () => {
  for (const role of ['superuser', 'Owner', 'owner ']) {
    const serverKey = crypto.generateKeyPairSync('x25519');
    const phone = crypto.generateKeyPairSync('x25519');
    const deviceId = PP.freshDeviceId();
    assert.deepEqual(lanDevices.admitPhone({ serverPrivate: serverKey.privateKey, phonePublic: rawPub(phone.privateKey), deviceId, name: 'G', role, pin: PIN }), { deviceId });
    const dev = { out: { deviceId }, key: Devices.deriveDeviceKey(crypto.diffieHellman({ privateKey: phone.privateKey, publicKey: serverKey.publicKey }), deviceId) };
    const self = await signed(dev, 'GET', '/api/devices/self');
    assert.deepEqual([self.status, self.json.role, self.json.scopes], [200, 'viewer', [...Roles.scopesFor('viewer')]], role);
    assert.equal((await signed(dev, 'GET', '/api/store')).status, 403);
  }
  // A record that says code-paired but lost its role and its version still carries the version to the rule.
  const keyPath = path.join(tmp, 'garbled.key');
  fs.writeFileSync(keyPath, JSON.stringify({ v: 1, pinSalt: crypto.randomBytes(32).toString('base64'), pinTag: '',
    devices: [{ deviceId: 'dev_GarbledPhone0001', name: 'x', key: crypto.randomBytes(32).toString('base64'), createdAt: 'a', lastSeenAt: 'a', codePaired: true }] }));
  const devs = Devices.createLanDevices({ fs, keyPath });
  assert.equal(Roles.roleOf(devs.rulesRecord('dev_GarbledPhone0001')), 'viewer');
});

test('/api/devices/self: the PIN without a device signature is 403 device-auth; a PIN-paired phone is the owner', async () => {
  const r = await call('GET', '/api/devices/self', { headers: { 'x-khayt-pin': PIN } });
  assert.deepEqual([r.status, r.json], [403, { reason: 'device-auth' }]);
  const pinPhone = await enrolWithPin();
  const self = await signed(pinPhone, 'GET', '/api/devices/self');
  assert.deepEqual([self.status, self.json.role], [200, 'owner']);
  assert.ok(macOk(pinPhone, self));
  assert.equal((await signed(pinPhone, 'GET', '/api/clients')).status, 200, 'the owner PIN phone is unchanged');
});

test('a PIN change signs out PIN-paired phones only; with the PIN cleared or short, everyone is refused', async () => {
  const code = await pairPhone('operator');
  const pinPhone = await enrolWithPin();
  assert.equal((await signed(pinPhone, 'GET', '/api/orders')).status, 200);
  await handlers.get('hub:stop-lan-server')(null, {});
  try {
    assert.ok((await start('98765432abc')).ok);
    await fetch(`${BASE}/api/status?format=json`).catch(() => {});
    assert.equal((await signed(code, 'GET', '/api/orders')).status, 200, 'paired by code: no PIN to change');
    const gone = await signed(pinPhone, 'GET', '/api/orders');
    assert.deepEqual([gone.status, gone.json], [401, { reason: 'device-unknown' }]);
    await handlers.get('hub:stop-lan-server')(null, {});
    assert.ok((await start('')).ok);
    await fetch(`${BASE}/api/status?format=json`).catch(() => {});
    const cleared = await signed(code, 'GET', '/api/orders');
    assert.equal(cleared.status, 401, 'no PIN: refused');
    assert.equal((await signed(code, 'GET', '/api/queue')).status, 401);
    assert.deepEqual(await ipc('hub:phone-pair-open'), { ok: false, error: 'pin' });
    await handlers.get('hub:stop-lan-server')(null, {});
    assert.ok((await start('1234')).ok);
    await fetch(`${BASE}/api/status?format=json`).catch(() => {});
    const short = await signed(code, 'GET', '/api/orders');
    assert.deepEqual([short.status, short.json.reason], [401, 'pin-too-short']);
    await handlers.get('hub:stop-lan-server')(null, {});
    assert.ok((await start(PIN)).ok);
    await fetch(`${BASE}/api/status?format=json`).catch(() => {});
    assert.equal((await signed(code, 'GET', '/api/orders')).status, 200, 'and it is still paired once a PIN is set');
  } finally {
    await handlers.get('hub:stop-lan-server')(null, {});
    assert.ok((await start(PIN)).ok);
  }
});

test('Remove signs a code-paired phone out: device-revoked, signed', async () => {
  await fetch(`${BASE}/api/status?format=json`).catch(() => {});
  const code = await pairPhone('viewer');
  assert.deepEqual(await ipc('hub:lan-device-remove', code.out.deviceId), { ok: true });
  const r = await signed(code, 'GET', '/api/orders');
  assert.deepEqual([r.status, r.json], [401, { reason: 'device-revoked' }]);
  assert.ok(macOk(code, r));
});

test('POST /api/printer/{id}/bed-clear (the Mac\'s shape): a signed phone of operator and up stamps bedClearedAt; a viewer, the bare PIN, an unknown or retired printer are refused', async () => {
  store.machines = [{ id: 'm1', name: 'U1' }, { id: 'm2', name: 'Old', status: 'retired' }];
  const viewer = await pairPhone('viewer');
  const operator = await pairPhone('operator');
  const v = await signed(viewer, 'POST', '/api/printer/m1/bed-clear');
  assert.deepEqual([v.status, v.json], [403, { reason: 'role-scope', required: 'machines:control' }]);
  assert.equal(store.machines[0].bedClearedAt, undefined, 'a viewer writes nothing');
  const before = Date.now();
  const ok = await signed(operator, 'POST', '/api/printer/m1/bed-clear');
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.ok, true);
  assert.ok(Date.parse(ok.json.bedClearedAt) >= before - 5);
  assert.equal(store.machines[0].bedClearedAt, ok.json.bedClearedAt, 'the same write as the desk\'s button');
  assert.ok(macOk(operator, ok), 'signed back');
  assert.deepEqual((await signed(operator, 'POST', '/api/printer/nope/bed-clear')).json, { ok: false, reason: 'not-found' });
  const retired = await signed(operator, 'POST', '/api/printer/m2/bed-clear');
  assert.deepEqual([retired.status, retired.json], [404, { ok: false, reason: 'not-found' }]);
  assert.equal(store.machines[1].bedClearedAt, undefined);
  const bare = await call('POST', '/api/printer/m1/bed-clear', { headers: { 'x-khayt-pin': PIN } });
  assert.deepEqual([bare.status, bare.json], [403, { ok: false, reason: 'device-key-required' }]);
  const pinPhone = await enrolWithPin();   // a PIN-paired phone is the owner
  assert.equal((await signed(pinPhone, 'POST', '/api/printer/m1/bed-clear')).status, 200);
});

test('review of 4.12.0, MED-5: a phone meets the shop\'s per-printer limits (Roles ▸ Printers "control"), as the desktop\'s buttons do', async () => {
  store.machines = [{ id: 'm1', name: 'U1' }];
  const prevSettings = store.settings;
  store.settings = Object.assign({}, prevSettings, { roleLimits: { operator: { printers: { control: false } } } });
  try {
    const operator = await pairPhone('operator');
    const manager = await pairPhone('manager');
    const r = await signed(operator, 'POST', '/api/printer/m1/bed-clear');
    assert.deepEqual([r.status, r.json], [403, { reason: 'role-scope', required: 'machines:control', limit: 'printers.control' }]);
    assert.ok(macOk(operator, r), 'the refusal is signed back');
    assert.equal(store.machines[0].bedClearedAt, undefined, 'nothing written');
    assert.equal((await signed(manager, 'POST', '/api/printer/m1/bed-clear')).status, 200, 'a role the shop did not limit still may');
    // The owner is never limited, whatever a limit row says.
    store.settings = Object.assign({}, prevSettings, { roleLimits: { operator: { printers: { control: false } }, owner: { printers: { control: false } } } });
    const owner = await enrolWithPin();
    assert.equal((await signed(owner, 'POST', '/api/printer/m1/bed-clear')).status, 200);
    // And reading is untouched: the limit is on control, not on seeing the printers.
    assert.equal((await signed(operator, 'GET', '/api/machines')).status, 200);
  } finally { store.settings = prevSettings; }
});

// ── POST /api/network/switch: the Mac's route on Windows/Linux (Dev Hub, Nov 26) ──

test('POST /api/network/switch: an owner\'s phone turns the switch on and off, every answer signed; the window is told and the other computers told in the right order', async () => {
  const prev = store.settings;
  store.settings = { ...prev, network: { offline: false, keep: ['storefront'], changedAt: '2026-11-20T10:00:00.000Z', changedBy: 'Desk' } };
  switchCalls = [];
  try {
    const owner = await enrolWithPin();
    const self = await signed(owner, 'GET', '/api/devices/self');
    assert.deepEqual(self.json.can, ['network-switch', 'duplicate-job', 'cancel-job', 'decline-quote', 'mark-delivered', 'qc-fail'], 'an owner\'s phone is told the route is here');
    // ON, keeping cloud: published FIRST (the book still off), then written, then the window told.
    const on = await signed(owner, 'POST', '/api/network/switch', { offline: true, keep: ['cloud'], seen: '2026-11-20T10:00:00Z', seenKeep: ['storefront'] });
    assert.equal(on.status, 200, on.text);
    assert.ok(macOk(owner, on), 'signed back');
    assert.equal(on.json.ok, true);
    assert.deepEqual([on.json.network.offline, on.json.network.keep, on.json.network.changedBy], [true, ['cloud'], 'PIN phone']);
    assert.ok(Date.parse(on.json.network.changedAt) > Date.parse('2026-11-20T10:00:00.000Z'), 'a new stamp, forward only');
    assert.deepEqual(store.settings.network.offline, true);
    assert.equal(store.settings.network.via, 'cloud', 'the cloud took it, so the 15-minute check keeps running offline');
    assert.deepEqual(switchCalls.map((c) => (c.publish ? `publish:${c.publish.offline}:book-${c.bookOffline}` : 'notify')), ['publish:true:book-false', 'notify']);
    // OFF: written first, then the other computers told what the book holds.
    switchCalls = [];
    const off = await signed(owner, 'POST', '/api/network/switch', { offline: false, seen: on.json.network.changedAt });
    assert.equal(off.status, 200, off.text);
    assert.equal(store.settings.network.offline, false);
    assert.deepEqual(store.settings.network.keep, ['cloud'], 'no keep sent: left as it is');
    assert.deepEqual(switchCalls.map((c) => (c.publish ? `publish:${c.publish.offline}:book-${c.bookOffline}` : 'notify')), ['notify', 'publish:false:book-false']);
    // A Keep tick alone moves neither the stamp nor the name.
    const at = store.settings.network.changedAt;
    const tick = await signed(owner, 'POST', '/api/network/switch', { offline: false, keep: ['cloud', 'ai'], seen: at, seenKeep: ['cloud'] });
    assert.equal(tick.status, 200, tick.text);
    assert.deepEqual([store.settings.network.changedAt, store.settings.network.keep], [at, ['cloud', 'ai']]);
  } finally { store.settings = prev; }
});

test('POST /api/network/switch: stale, refused and malformed requests change nothing', async () => {
  const prev = store.settings;
  store.settings = { ...prev, network: { offline: false, keep: ['storefront', 'a-purpose-from-a-newer-app'], changedAt: '2026-11-20T10:00:00.000Z', changedBy: 'Desk' } };
  const before = JSON.stringify(store.settings.network);
  try {
    const owner = await enrolWithPin();
    // Stale `seen`, and stale `seenKeep` (a Keep ticked at the desk meanwhile): 409 with what is true now.
    const stale = await signed(owner, 'POST', '/api/network/switch', { offline: true, seen: '2026-11-19T10:00:00.000Z' });
    assert.deepEqual([stale.status, stale.json.reason, stale.json.network.offline], [409, 'changed', false]);
    assert.ok(macOk(owner, stale));
    assert.deepEqual(stale.json.network.keep, ['storefront'], 'only the purposes this computer shows a phone');
    assert.equal((await signed(owner, 'POST', '/api/network/switch', { offline: true, seenKeep: [] })).json.reason, 'changed');
    // Keep: `lan`, `switch-sync` and an unknown id are refused, not dropped.
    for (const keep of [['lan'], ['switch-sync'], ['nope'], [7]]) {
      const r = await signed(owner, 'POST', '/api/network/switch', { offline: true, keep });
      assert.deepEqual([r.status, r.json.reason], [400, 'bad-keep'], JSON.stringify(keep));
    }
    for (const body of [{}, { offline: 'yes' }, { offline: true, keep: 'cloud' }, { offline: true, seen: 5 }, { offline: true, seenKeep: [1] }]) {
      const r = await signed(owner, 'POST', '/api/network/switch', body);
      assert.deepEqual([r.status, r.json.reason], [400, 'bad-body'], JSON.stringify(body));
    }
    const big = await signed(owner, 'POST', '/api/network/switch', { offline: true, pad: 'x'.repeat(5000) });
    assert.deepEqual([big.status, big.json.reason], [400, 'bad-body'], 'over 4 KB');
    assert.equal(JSON.stringify(store.settings.network), before, 'nothing written');
    // Not the owner: refused before the route, signed.
    const operator = await pairPhone('operator');
    const op = await signed(operator, 'POST', '/api/network/switch', { offline: true });
    assert.deepEqual([op.status, op.json], [403, { reason: 'role-scope', required: 'owner' }]);
    assert.ok(macOk(operator, op));
    const opSelf = await signed(operator, 'GET', '/api/devices/self');
    assert.ok(!(opSelf.json.can || []).includes('network-switch'), 'no control offered to a phone that may not use it');
    // The PIN alone is not a phone.
    const bare = await call('POST', '/api/network/switch', { headers: { 'x-khayt-pin': PIN }, body: { offline: true } });
    assert.deepEqual([bare.status, bare.json], [403, { ok: false, reason: 'device-key-required' }]);
    assert.equal(JSON.stringify(store.settings.network), before, 'still nothing written');
    // Keep sent while the book holds a purpose this computer does not know: that one is left there.
    const kept = await signed(owner, 'POST', '/api/network/switch', { offline: false, keep: ['cloud'], seen: '2026-11-20T10:00:00.000Z' });
    assert.equal(kept.status, 200, kept.text);
    assert.deepEqual(store.settings.network.keep, ['cloud', 'a-purpose-from-a-newer-app']);
  } finally { store.settings = prev; }
});

// ── Printed outside Khayt, from a phone (Figma page 29, frame 6) ────────────
const U1M = { id: 'mu1', name: 'Baby U1', printerApi: { type: 'moonraker', host: '192.168.1.20' } };
const X1M = { id: 'mx1', name: 'X1C', printerApi: { type: 'bambu', host: '192.168.1.21' } };

test('GET /api/machines/{id}/history: a signed phone gets the ended prints, newest first, each time-lapse by size only', async () => {
  store.machines = [U1M, X1M, { id: 'mold', name: 'Old', status: 'retired', printerApi: { type: 'moonraker', host: '192.168.1.22' } }];
  readsAsked = []; readsFail = false;
  const viewer = await pairPhone('viewer');
  const r = await signed(viewer, 'GET', '/api/machines/mu1/history');
  assert.equal(r.status, 200, r.text);
  assert.ok(macOk(viewer, r), 'signed back');
  assert.deepEqual(r.json, { prints: [
    { id: '0000A1', filename: 'SB_SPHERE_BOLT_PLA_18m.gcode', status: 'completed', endedAt: '2026-11-28T22:58:00.000Z', durationS: 1080, timelapse: { sizeBytes: 35651584 } },
    { id: '0000A0', filename: 'Gold_Whip_Handle.gcode', status: 'cancelled', endedAt: new Date((LAPSE_START - 12800) * 1000).toISOString(), durationS: 180, timelapse: null },
  ] }, 'the one still printing is left out; no camera name or path is sent');
  assert.ok(!/\.mp4|\.jpg|https?:/.test(r.text), 'no file name, path or URL reaches the phone');
  assert.deepEqual(readsAsked, ['mu1']);
  assert.deepEqual([(await signed(viewer, 'GET', '/api/machines/nope/history')).status, (await signed(viewer, 'GET', '/api/machines/nope/history')).json], [404, { error: 'Machine not found' }]);
  assert.equal((await signed(viewer, 'GET', '/api/machines/mold/history')).status, 404, 'a retired printer is not found');
  const bambu = await signed(viewer, 'GET', '/api/machines/mx1/history');
  assert.equal(bambu.status, 409);
  assert.match(bambu.json.error, /does not keep a history/);
  readsFail = true;
  const down = await signed(viewer, 'GET', '/api/machines/mu1/history');
  readsFail = false;
  assert.deepEqual([down.status, down.json.code], [502, 'printer-unreadable']);
  const bare = await call('GET', '/api/machines/mu1/history', { headers: { 'x-khayt-pin': PIN } });
  assert.deepEqual([bare.status, bare.json], [403, { ok: false, reason: 'device-key-required' }], 'the bare PIN is refused');
});

test('POST /api/orders/{id}/printed-outside: one write (printer, time-lapse when none, finish when asked); the server matches the video itself', async () => {
  store.machines = [U1M, X1M];
  store.printLog = [
    { id: 'po1', project: 'Bolt', status: 'printing', date: '2026-11-28', parts: [] },
    { id: 'po2', project: 'Had one', status: 'pending', date: '2026-11-28', printerTimelapse: { machineId: 'mu1', video: 'Earlier_20260101000000.mp4', at: 'x' } },
    { id: 'poq', project: 'Quote', status: 'quote', date: '2026-11-28' },
  ];
  const viewer = await pairPhone('viewer');
  const operator = await pairPhone('operator');
  const job = (id) => store.printLog.find((o) => o.id === id);
  // A viewer may not write; nothing is read from the printer for it.
  readsAsked = [];
  const v = await signed(viewer, 'POST', '/api/orders/po1/printed-outside', { machineId: 'mu1', historyId: '0000A1', finish: false });
  assert.deepEqual([v.status, v.json.reason], [403, 'role-scope']);
  assert.deepEqual(readsAsked, [], 'refused before the printer is asked');
  // Refusals before the printer is asked.
  const ask = (id, b) => signed(operator, 'POST', `/api/orders/${id}/printed-outside`, b);
  assert.deepEqual([(await ask('nope', { machineId: 'mu1', historyId: '0000A1' })).status, (await ask('nope', { machineId: 'mu1', historyId: '0000A1' })).json], [404, { error: 'Order not found' }]);
  assert.equal((await ask('poq', { machineId: 'mu1', historyId: '0000A1' })).status, 409, 'a quote is not given a print');
  assert.deepEqual((await ask('po1', { machineId: 'nope', historyId: '0000A1' })).json, { error: 'Machine not found' });
  assert.equal((await ask('po1', { machineId: 'mx1', historyId: '0000A1' })).status, 409, 'a printer with no history');
  assert.equal((await ask('po1', { machineId: 'mu1', historyId: '0000A1', finish: 'yes' })).status, 400);
  assert.deepEqual(readsAsked, [], 'none of those asked the printer');
  // A print the history does not hold, and a path or URL the phone tries to slip in, change nothing.
  const gone = await ask('po1', { machineId: 'mu1', historyId: 'ffffff', video: 'http://evil/x.mp4', printerTimelapse: { video: '../../etc/passwd' } });
  assert.deepEqual([gone.status, gone.json.code], [409, 'not-in-history']);
  assert.equal(job('po1').machineId, undefined);
  // The write.
  const ok = await ask('po1', { machineId: 'mu1', historyId: '0000A1', finish: false, printerTimelapse: { video: 'evil.mp4' } });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(macOk(operator, ok), 'signed back');
  assert.equal(ok.json.timelapseKept, true);
  assert.equal(job('po1').machineId, 'mu1');
  assert.equal(job('po1').status, 'printing', 'finish: false leaves the status');
  assert.equal(job('po1').printerTimelapse.video, `SB_SPHERE_BOLT_PLA_18m_${lapseStamp(LAPSE_START)}.mp4`, 'the server\'s own match, never the phone\'s');
  assert.equal(job('po1').printerTimelapse.machineId, 'mu1');
  assert.ok(!job('po1').printRuns, 'not a send: no printRun');
  // A job that has a time-lapse keeps its own; finish runs the ordinary move.
  const kept = await ask('po2', { machineId: 'mu1', historyId: '0000A1', finish: true });
  assert.equal(kept.status, 200, kept.text);
  assert.equal(kept.json.timelapseKept, false);
  assert.equal(job('po2').printerTimelapse.video, 'Earlier_20260101000000.mp4');
  assert.equal(job('po2').status, 'completed', 'finish: the ordinary move to completed');
  // The bare PIN is refused.
  const bare = await call('POST', '/api/orders/po1/printed-outside', { headers: { 'x-khayt-pin': PIN, 'content-type': 'application/json' }, body: JSON.stringify({ machineId: 'mu1', historyId: '0000A1' }) });
  assert.deepEqual([bare.status, bare.json], [403, { ok: false, reason: 'device-key-required' }]);
});

test('the two routes are mapped for a phone\'s role: reading a printer\'s history, and writing a job', () => {
  assert.equal(Roles.requiredScope('/api/machines/mu1/history', 'GET'), 'machines:read');
  assert.equal(Roles.requiredScope('/api/orders/o1/printed-outside', 'POST'), 'orders:write');
});

// ── PHONES STILL ON THE PIN: SEVEN DAYS' GRACE (item 67) ─────────────────
test('the grace: stamped once at start; during it the header and the owner list; after it 401 before the PIN; scripts and signed phones untouched', async () => {
  pairOn = true;
  const until = store.settings.lanApi.pinPhonesUntil;
  assert.ok(typeof until === 'string' && Date.parse(until) > Date.now(), 'stamped at start: now + 7 days');
  const UA = 'KhaytCompanion/202612022324 CFNetwork/3826.500.111 Darwin/25.0.0';
  // A wrong PIN lists nothing: only a phone whose PIN passed is the owner's to see (#3111 review).
  const stranger = await fetch(BASE + '/api/queue', { headers: { 'x-khayt-pin': 'not-the-pin', 'user-agent': 'KhaytCompanion/209901010000' } });
  assert.equal(stranger.status, 401);
  assert.ok(!(await ipc('hub:lan-pin-phones')).phones.some((p) => p.build === '209901010000'), 'a wrong PIN is not listed');
  const res = await fetch(BASE + '/api/queue', { headers: { 'x-khayt-pin': PIN, 'user-agent': UA } });
  assert.equal(res.status, 200, 'during the grace: answered as today');
  assert.equal(res.headers.get('x-khayt-pair-by'), until);
  const listed = await ipc('hub:lan-pin-phones');
  assert.equal(listed.pairBy, until);
  assert.ok(listed.phones.some((p) => p.build === '202612022324'), 'the phone is on the owner list');
  // A script on the documented header: no header, never refused by this rule.
  const script = await fetch(BASE + '/api/queue', { headers: { 'x-khayt-pin': PIN, 'user-agent': 'curl/8.7.1' } });
  assert.equal(script.headers.get('x-khayt-pair-by'), null);
  // After the date (a book synced with an EARLIER one moves it at once): 401 before the PIN, a wrong
  // PIN included, and not counted.
  store.settings.lanApi.pinPhonesUntil = '2026-01-01T00:00:00.000Z';
  try {
    for (const pin of [PIN, 'wrong-pin']) {
      const r = await fetch(BASE + '/api/queue', { headers: { 'x-khayt-pin': pin, 'user-agent': UA } });
      assert.equal(r.status, 401, pin);
      assert.deepEqual(await r.json(), { reason: 'pair-by-number-required', pairBy: '2026-01-01T00:00:00.000Z', error: 'Pair this phone again by number.' });
      assert.equal(r.headers.get('x-khayt-pair-by'), '2026-01-01T00:00:00.000Z');
    }
    for (let i = 0; i < 12; i++) await fetch(BASE + '/api/queue', { headers: { 'x-khayt-pin': 'w' + i, 'user-agent': UA } });
    assert.equal((await call('GET', '/api/queue', { headers: { 'x-khayt-pin': PIN } })).status, 200, 'none of those counted as a wrong PIN');
    // A signed phone after the date: untouched.
    const dev = await pairPhone('operator');
    assert.equal((await signed(dev, 'GET', '/api/queue')).status, 200);
    // A VERIFIED signature from that address takes it off the owner's list (here, the same address).
    assert.equal((await ipc('hub:lan-pin-phones')).phones.length, 0, 'signed: off the list');
  } finally { store.settings.lanApi.pinPhonesUntil = until; }
});

// ── PIN PAIRING FOR PHONES IS RETIRED (item 48, Option B; test/fixtures/pin-pairing-retired-vectors.json) ──
// The fixture is the Mac lane's, byte for byte (also in the iPhone's and the Mac's PRs). LAST in this
// file: its locked-out case trips the PIN lockout for this address.
test('while pairing by code is on, enrolling on the PIN is 410 for every shape, enrols nothing, and counts no PIN failure', async () => {
  const V = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/pin-pairing-retired-vectors.json'), 'utf8'));
  assert.ok(V.cases.length >= 5);
  pairOn = true;
  const send = (pin) => call('POST', '/api/devices', {
    headers: pin ? { 'x-khayt-pin': pin } : {},
    body: { publicKey: rawPub(crypto.generateKeyPairSync('x25519').privateKey), name: 'Test phone' },
  });
  const pinOf = { right: PIN, wrong: '00000000', none: null, 'right-locked-out': PIN, 'right-window-open': PIN };
  const before = lanDevices.list().length;
  const order = ['right', 'wrong', 'none', 'right-window-open', 'right-locked-out'];   // the lockout last
  for (const kind of order) {
    for (const c of V.cases.filter((x) => x.pin === kind)) {
      if (kind === 'right-window-open') { asOwner(); const o = await ipc('hub:phone-pair-open'); assert.equal(o.ok, true, JSON.stringify(o)); }
      if (kind === 'right-locked-out') {
        // Not counted as PIN failures first: fifteen wrong ones here, and the PIN still opens a PIN route.
        for (let i = 0; i < 15; i++) assert.equal((await send('00000000')).status, V.status);
        assert.equal((await call('GET', '/api/queue', { headers: { 'x-khayt-pin': PIN } })).status, 200, 'the 410s were not counted against the PIN');
        // Then really locked out, by wrong PINs elsewhere.
        for (let i = 0; i < 12; i++) await call('GET', '/api/queue', { headers: { 'x-khayt-pin': 'wrong' + i } });
      }
      const r = await send(pinOf[kind]);
      assert.equal(r.status, c.status, `${c.name}: ${r.status} ${r.text}`);
      assert.deepEqual(r.json, V.body, c.name);
      assert.equal(c.enrols, false);
      assert.equal(c.countsAsWrongPin, false);
    }
  }
  assert.equal(lanDevices.list().length, before, 'nothing enrolled');
});

// ── Cancel and Delivered over the LAN (J11 B2) ─────────────────────────────

const jobs = () => JSON.stringify(store.printLog);
function addJobs() {
  const extra = [
    { id: 'b2-run', project: 'Run', client: 'C', status: 'printing', date: '2026-12-01', price: 90, paidAmount: 30 },
    { id: 'b2-run2', project: 'Run 2', client: 'C', status: 'pending', date: '2026-12-01' },
    { id: 'b2-qc', project: 'Inspect', client: 'C', status: 'qc', date: '2026-12-01' },
    { id: 'b2-q', project: 'Quote', client: 'C', status: 'quote', date: '2026-12-01' },
    { id: 'b2-done', project: 'Done', client: 'C', status: 'completed', date: '2026-12-01', completedAt: '2026-12-10T10:00:00.000Z' },
  ];
  store = { ...store, printLog: store.printLog.filter((o) => !String(o.id).startsWith('b2-')).concat(extra) };
}
const statusOf = (id) => store.printLog.find((o) => o.id === id).status;

test('B2: a manager without the grant is refused 403 role-scope, the book untouched; with it the job cancels', async () => {
  addJobs();
  const dev = await pairPhone('manager');
  const before = jobs();
  const refused = await signed(dev, 'PATCH', '/api/orders/b2-run', { status: 'cancelled' });
  assert.deepEqual([refused.status, refused.json], [403, { reason: 'role-scope', required: 'orders:cancel' }]);
  assert.ok(macOk(dev, refused), 'the refusal is signed');
  assert.equal(jobs(), before);
  let self = await signed(dev, 'GET', '/api/devices/self');
  assert.ok(!self.json.scopes.includes('orders:cancel') && !self.json.can.includes('cancel-job'));
  assert.ok(self.json.can.includes('decline-quote') && self.json.can.includes('mark-delivered'));

  // Only the owner at this computer ticks it.
  asOperator('manager');
  assert.deepEqual(await ipc('hub:lan-device-grant', { deviceId: dev.out.deviceId, grant: 'orders:cancel', on: true }), { ok: false, error: 'not_permitted' });
  asOwner();
  assert.deepEqual(await ipc('hub:lan-device-grant', { deviceId: dev.out.deviceId, grant: 'orders:cancel', on: true }), { ok: true });
  self = await signed(dev, 'GET', '/api/devices/self');
  assert.ok(self.json.scopes.includes('orders:cancel') && self.json.can.includes('cancel-job'));

  const ok = await signed(dev, 'PATCH', '/api/orders/b2-run', { status: 'cancelled' });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(macOk(dev, ok), 'the cancel is signed back');
  assert.deepEqual([ok.json.ok, ok.json.order.id, ok.json.order.status], [true, 'b2-run', 'cancelled']);
  assert.equal(statusOf('b2-run'), 'cancelled');
  assert.equal(store.printLog.find((o) => o.id === 'b2-run').paidAmount, 30, 'payments kept');

  // Again: the same answer, nothing written.
  const mid = jobs();
  const again = await signed(dev, 'PATCH', '/api/orders/b2-run', { status: 'cancelled' });
  assert.deepEqual([again.status, again.json.order.status], [200, 'cancelled']);
  assert.equal(jobs(), mid);

  // QC: the gate's refusal as is.
  const qc = await signed(dev, 'PATCH', '/api/orders/b2-qc', { status: 'cancelled' });
  assert.deepEqual([qc.status, qc.json], [409, { error: 'Move refused', code: 'qc_fail_not_cancel', params: {} }]);
  assert.equal(statusOf('b2-qc'), 'qc');

  // A demotion clears the grant; promoted again, still refused until the owner ticks it again.
  assert.deepEqual(await ipc('hub:lan-device-role', { deviceId: dev.out.deviceId, role: 'viewer' }), { ok: true });
  assert.equal((await signed(dev, 'PATCH', '/api/orders/b2-run2', { status: 'cancelled' })).status, 403);
  assert.deepEqual(await ipc('hub:lan-device-role', { deviceId: dev.out.deviceId, role: 'manager' }), { ok: true });
  const still = await signed(dev, 'PATCH', '/api/orders/b2-run2', { status: 'cancelled' });
  assert.deepEqual([still.status, still.json.required], [403, 'orders:cancel']);
  assert.equal(statusOf('b2-run2'), 'pending');
});

test('B2: a cancel replays by Idempotency-Key: the lost reply asked again gets the same answer', async () => {
  addJobs();
  const dev = await pairPhone('manager');
  assert.deepEqual(await ipc('hub:lan-device-grant', { deviceId: dev.out.deviceId, grant: 'orders:cancel', on: true }), { ok: true });
  const text = JSON.stringify({ status: 'cancelled' });
  const send = async () => {
    const headers = { ...sign(dev, 'PATCH', '/api/orders/b2-run2', text), 'idempotency-key': 'b2-cancel-1' };
    return call('PATCH', '/api/orders/b2-run2', { headers, body: text });
  };
  const first = await send();
  assert.equal(first.status, 200, first.text);
  const written = jobs();
  const replay = await send();
  assert.deepEqual([replay.status, replay.json], [first.status, first.json]);
  assert.equal(jobs(), written);
});

test('B2: declining a quote needs only quote:write; an operator cannot', async () => {
  addJobs();
  const op = await pairPhone('operator');
  const no = await signed(op, 'PATCH', '/api/orders/b2-q', { status: 'cancelled' });
  assert.deepEqual([no.status, no.json], [403, { reason: 'role-scope', required: 'quote:write' }]);
  assert.equal(statusOf('b2-q'), 'quote');
  const mgr = await pairPhone('manager');
  const yes = await signed(mgr, 'PATCH', '/api/orders/b2-q', { status: 'cancelled' });
  assert.equal(yes.status, 200, yes.text);
  assert.equal(statusOf('b2-q'), 'cancelled');
});

test('B2: POST /delivered: an operator hands a finished job over; again is unchanged; not finished 409; a viewer 403', async () => {
  addJobs();
  const op = await pairPhone('operator');
  const out = await signed(op, 'POST', '/api/orders/b2-done/delivered', {});
  assert.equal(out.status, 200, out.text);
  assert.ok(macOk(op, out));
  const job = store.printLog.find((o) => o.id === 'b2-done');
  assert.deepEqual(out.json, { ok: true, order: { id: 'b2-done', status: 'completed', deliveredAt: job.deliveredAt } });
  // As the desk's own Delivered (#3409 review): the customer's update is owed with the write (lib/lan-owed.js).
  const owedFor = () => ((store.settings && store.settings.lanOwed) || []).filter((e) => e && e.orderId === 'b2-done');
  assert.equal(owedFor().length, 1);
  assert.deepEqual(owedFor()[0].effects.map((e) => e.type), ['customer_update']);
  const written = jobs();
  const again = await signed(op, 'POST', '/api/orders/b2-done/delivered', {});
  assert.deepEqual([again.status, again.json.unchanged], [200, true]);
  assert.equal(jobs(), written);
  assert.equal(owedFor().length, 1, 'again owes nothing more');
  const early = await signed(op, 'POST', '/api/orders/b2-run2/delivered', {});
  assert.deepEqual([early.status, early.json], [409, { error: 'Only a finished job can be marked delivered.', code: 'not_completed' }]);
  const viewer = await pairPhone('viewer');
  const refused = await signed(viewer, 'POST', '/api/orders/b2-done/delivered', {});
  assert.deepEqual([refused.status, refused.json], [403, { reason: 'role-scope', required: 'orders:write' }]);
});

test('B2: pairing never carries a grant in, whatever the phone sends', async () => {
  const dev = await pairPhone('manager');
  const listed = lanDevices.list().find((d) => d.deviceId === dev.out.deviceId);
  assert.equal(listed.grants, undefined);
  assert.equal(lanDevices.rulesRecord(dev.out.deviceId).grants, undefined);
});

test('B2 review #1: PATCH on any order sub-path is no move: refused before routing, the book untouched (#3409 review)', async () => {
  addJobs();
  const op = await pairPhone('operator');
  const mgr = await pairPhone('manager');
  assert.deepEqual(await ipc('hub:lan-device-grant', { deviceId: mgr.out.deviceId, grant: 'orders:cancel', on: true }), { ok: true });
  const owner = await pairPhone('owner');
  const subs = ['photos', 'timelapse/keep', 'printed-outside', 'duplicate', 'approve', 'payment', 'shared', 'ship', 'shipped', 'delivered', 'quote-url'];
  const before = jobs();
  for (const sub of subs) {
    for (const [id, body] of [['b2-run', { status: 'cancelled' }], ['b2-q', { status: 'pending' }]]) {
      for (const dev of [op, mgr]) {
        const out = await signed(dev, 'PATCH', `/api/orders/${id}/${sub}`, body);
        assert.deepEqual([out.status, out.json], [403, { reason: 'role-scope', required: 'owner' }], `${sub} ${body.status}`);
        assert.ok(macOk(dev, out), 'signed back');
      }
      // An owner's phone passes the gate, and the server no longer reads a sub-path as a move.
      const own = await signed(owner, 'PATCH', `/api/orders/${id}/${sub}`, body);
      assert.notEqual(own.status, 200, `owner ${sub} ${body.status}: ${own.text}`);
    }
  }
  assert.equal(jobs(), before, 'no job moved');
  assert.deepEqual([statusOf('b2-run'), statusOf('b2-q')], ['printing', 'quote']);
});

test('B2 review: EVERY answer from the cancel and from Delivered is signed over the request\'s nonce (#3408 requires it)', async () => {
  addJobs();
  store = { ...store, printLog: store.printLog.concat([{ id: 'b2-void', project: 'Void', client: 'C', status: 'completed', date: '2026-12-01', voidedAt: '2026-12-02' }]) };
  const mgr = await pairPhone('manager');
  assert.deepEqual(await ipc('hub:lan-device-grant', { deviceId: mgr.out.deviceId, grant: 'orders:cancel', on: true }), { ok: true });
  const plain = await pairPhone('manager');
  const op = await pairPhone('operator');
  const viewer = await pairPhone('viewer');
  const owner = await pairPhone('owner');
  const raw = async (dev, method, p, text, extra = {}) => {
    const h = sign(dev, method, p, text);
    const r = await call(method, p, { headers: { ...h, ...extra }, body: text });
    return { ...r, nonce: h['x-khayt-nonce'] };
  };
  const cases = [
    // [label, phone, method, path, body text, extra headers, status]
    ['cancel 200', mgr, 'PATCH', '/api/orders/b2-run', '{"status":"cancelled"}', { 'idempotency-key': 'sig-c-1' }, 200],
    ['cancel replay', mgr, 'PATCH', '/api/orders/b2-run', '{"status":"cancelled"}', { 'idempotency-key': 'sig-c-1' }, 200],
    ['cancel again (no write)', mgr, 'PATCH', '/api/orders/b2-run', '{"status":"cancelled"}', {}, 200],
    ['cancel 403 role-scope', plain, 'PATCH', '/api/orders/b2-run2', '{"status":"cancelled"}', {}, 403],
    // An unknown job's cancel is the owner's by the rule (a manager's is a signed 403 above): the 404 is an owner's phone's.
    ['cancel 404', owner, 'PATCH', '/api/orders/nope', '{"status":"cancelled"}', {}, 404],
    ['cancel 409 qc_fail_not_cancel', mgr, 'PATCH', '/api/orders/b2-qc', '{"status":"cancelled"}', {}, 409],
    ['cancel 409 not_cancellable', mgr, 'PATCH', '/api/orders/b2-void', '{"status":"cancelled"}', {}, 409],
    ['cancel 400 bad JSON', mgr, 'PATCH', '/api/orders/b2-run2', '{"status":', {}, 400],
    ['cancel 422 key reused', mgr, 'PATCH', '/api/orders/b2-run', '{"status":"printing"}', { 'idempotency-key': 'sig-c-1' }, 422],
    ['delivered 200', op, 'POST', '/api/orders/b2-done/delivered', '{}', { 'idempotency-key': 'sig-d-1' }, 200],
    ['delivered replay', op, 'POST', '/api/orders/b2-done/delivered', '{}', { 'idempotency-key': 'sig-d-1' }, 200],
    ['delivered unchanged', op, 'POST', '/api/orders/b2-done/delivered', '{}', {}, 200],
    ['delivered 403 role-scope', viewer, 'POST', '/api/orders/b2-done/delivered', '{}', {}, 403],
    ['delivered 404', op, 'POST', '/api/orders/nope/delivered', '{}', {}, 404],
    ['delivered 409 not_completed', op, 'POST', '/api/orders/b2-run2/delivered', '{}', {}, 409],
    ['delivered 400 bad JSON', op, 'POST', '/api/orders/b2-done/delivered', '{', {}, 400],
  ];
  for (const [label, dev, method, p, text, extra, status] of cases) {
    const out = await raw(dev, method, p, text, extra);
    assert.equal(out.status, status, `${label}: ${out.text}`);
    assert.ok(macOk(dev, out), `${label}: signed over this request's nonce`);
  }
});
