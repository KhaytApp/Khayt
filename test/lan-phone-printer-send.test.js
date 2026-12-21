/**
 * Send to printer from a paired phone, on the desktop (lib/lan-server.js + lib/phone-printer-send-host.js),
 * as the Mac serves it (Shop+PhonePrinterSend.swift, #3504, #3519). Driven through the REAL lan-server,
 * so a module nothing calls fails here (the Website lane's finding, Dec 21: lib/phone-printer-send.js sat
 * on main with no caller and the desktop answered 404).
 *
 *   GET  /api/printer/:id/files?job=   POST /api/printer/:id/send   GET /api/printer/sends/:sendId
 *
 * A signed, enrolled phone only; its role (machines:control) and the shop's per-printer "send" asked on
 * every spelling of the route (H1); this computer's staff lock NOT asked (M4); a start only on an idle
 * printer whose bed was said clear; once per sendId; a send's status only to whoever made it.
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
const Host = require(path.join(ROOT, 'lib/phone-printer-send-host.js'));

const PORT = 3961;
const PIN = '58213476';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });

let tmp, filesDir, handlers, store, sent, uploads, live, uploadGate;
const roles = new Map();

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-lan-phonesend-'));
  filesDir = path.join(tmp, 'order-files');
  fs.mkdirSync(filesDir);
  fs.writeFileSync(path.join(filesDir, 'J1-abc.gcode'), 'G28\n');
  fs.writeFileSync(path.join(filesDir, 'J1-def.stl'), 'solid x\n');
  handlers = new Map();
  sent = [];
  uploads = [];
  uploadGate = null;
  live = { M1: { state: 'ready' } };
  store = {
    printLog: [{ id: 'J1', status: 'printing', project: 'Brackets', parts: [],
      attachedFiles: [{ filename: 'J1-abc.gcode', originalName: 'bracket.gcode' }, { filename: 'J1-def.stl', originalName: 'bracket.stl' }] }],
    machines: [{ id: 'M1', name: 'Voron', printerApi: { type: 'moonraker', host: '192.168.1.50' }, bedClearedAt: '2026-12-21T08:00:00.000Z' },
      { id: 'M2', name: 'Old', status: 'retired', printerApi: { type: 'moonraker', host: '192.168.1.51' } },
      { id: 'M3', name: 'Bare' }],
    inventory: [], wasteLog: [], clients: [], consumables: [],
    // The staff lock is ON with nobody signed in: this computer's own Send would be refused (M4).
    settings: { currency: 'SAR', operatorLockEnabled: true, lanApi: { intakeToken: 'tok' },
      roleLimits: { operator: { printers: { send: false, control: true } }, manager: { printers: { control: false } } } },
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
    getPrinterStatusCache: () => live,
    lanIdentity: createLanIdentity({ fs, keyPath: path.join(tmp, 'id.key'), seal, unseal }),
    lanDevices,
    // What main.js hands over (main.js registerLanServer phonePrinterSend), with the printer stubbed.
    phonePrinterSend: {
      jobFiles: (job) => Host.attachedFiles(job, { dir: filesDir, fs, path }),
      facts: async (p) => ({ ok: true, name: path.basename(p), sliced: false }),
      upload: async (machine, fullPath, start, lastLook) => {
        if (uploadGate) await uploadGate;
        const why = typeof lastLook === 'function' ? lastLook() : null;
        if (why) return { ok: false, refused: why };
        uploads.push({ machineId: machine.id, fullPath, start });
        return { ok: true, started: !!start, filename: 'khayt-abc.gcode' };
      },
      busy: () => false,
      readOnly: () => false,
      logPath: path.join(tmp, 'phone-sends.json'),
    },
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
async function call(dev, method, target, obj) {
  const body = obj === undefined ? undefined : Buffer.from(JSON.stringify(obj));
  const headers = dev ? sign(dev, method, target, body) : { 'x-khayt-pin': PIN };
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + target, { method, headers, body });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = null; }
  return { res, text, json, nonce: headers['x-khayt-nonce'] };
}
const signedFor = (dev, r) => r.res.headers.get('x-khayt-reply-mac') === Devices.replyMac(dev.key, r.nonce, r.res.status, Buffer.from(r.text, 'utf8'));
const sendId = () => 'send-' + crypto.randomBytes(8).toString('hex');
async function settled(dev, id) {
  for (let i = 0; i < 50; i++) {
    const r = await call(dev, 'GET', `/api/printer/sends/${id}`);
    if (r.json && r.json.state !== 'sending') return r;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error('the send never settled');
}
async function gcodeId(dev) {
  const r = await call(dev, 'GET', '/api/printer/M1/files?job=J1');
  return r.json.files.find((f) => f.name === 'bracket.gcode').id;
}

test('wiring: lan-server itself loads the send host and the shared rules, and answers the routes (not 404)', async () => {
  const loaded = Object.keys(require.cache);
  assert.ok(loaded.some((k) => k.endsWith(path.join('lib', 'phone-printer-send-host.js'))), 'lan-server requires phone-printer-send-host');
  assert.ok(loaded.some((k) => k.endsWith(path.join('lib', 'phone-printer-send.js'))), 'the host requires the shared rules');
  const owner = await enrolPhone('owner');
  const r = await call(owner, 'GET', '/api/printer/M1/files?job=J1');
  assert.equal(r.res.status, 200, r.text);
  assert.ok(signedFor(owner, r));
  assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.printer, { state: 'ready', mayStart: true, why: null });
  // The sliced file first and sendable, with its checks; the model last, not sendable. Ids never paths.
  assert.deepEqual(r.json.files.map((f) => [f.name, f.sendable]), [['bracket.gcode', true], ['bracket.stl', false]]);
  for (const f of r.json.files) {
    assert.match(f.id, /^f[0-9a-f]{31}$/);
    assert.ok(!r.text.includes(filesDir), 'no path is ever listed');
  }
  assert.ok(Array.isArray(r.json.files[0].findings), 'a sendable row says what the checks found');
  // And the main.js side hands the routes what they need (main.js cannot be started here).
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /phonePrinterSend:\s*\{[\s\S]{0,1200}upload:\s*\(machine, fullPath, start, lastLook\) => yieldingFor\(machine, async \(\) => \{\s*const why = typeof lastLook === 'function' \? lastLook\(\) : null;\s*if \(why\) return \{ ok: false, refused: why \};\s*return uploadGcodeToPrinter\(machine, fullPath, start\);/,
    'main.js passes its own upload, with the last look before the bytes go, into registerLanServer');
});

test('an owner\'s phone sends and starts a print: 202, then printing; the run written on the job; the window told; the staff lock not asked (M4)', async () => {
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  const id = sendId();
  const r = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: true });
  assert.equal(r.res.status, 202, r.text);
  assert.deepEqual(r.json, { ok: true, sendId: id, state: 'sending' });
  assert.ok(signedFor(owner, r));
  const s = await settled(owner, id);
  assert.deepEqual(s.json, { ok: true, sendId: id, state: 'printing' });
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].fullPath, path.join(filesDir, 'J1-abc.gcode'));
  assert.equal(uploads[0].start, true);
  const job = store.printLog.find((o) => o.id === 'J1');
  assert.equal(job.machineId, 'M1');
  const run = job.printRuns[job.printRuns.length - 1];
  assert.equal(run.machineId, 'M1');
  assert.equal(run.started, true);
  assert.equal(run.file, 'bracket.gcode');
  const told = sent.find((m) => m.channel === 'lan-order-updated' && m.payload.id === 'J1');
  assert.ok(told && told.payload.changed.printRuns, 'the window takes the run before its next save');
  // A retry with the same sendId is told how it went and sends nothing; a different body under it is `changed`.
  const again = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: true });
  assert.equal(again.res.status, 200);
  assert.equal(again.json.state, 'printing');
  assert.equal(uploads.length, 1);
  const changed = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: false });
  assert.equal(changed.res.status, 409);
  assert.equal(changed.json.reason, 'changed');
  // Only whoever made the send hears of it.
  const other = await enrolPhone('owner');
  const nosy = await call(other, 'GET', `/api/printer/sends/${id}`);
  assert.equal(nosy.res.status, 404);
  assert.equal(nosy.json.reason, 'unknown-send');
});

test('a start is refused, and nothing uploaded, when the printer is not idle; the sendId is given back', async () => {
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  live.M1 = { state: 'printing' };
  try {
    const before = uploads.length;
    const id = sendId();
    const r = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: true });
    assert.equal(r.res.status, 409, r.text);
    assert.deepEqual(r.json, { ok: false, reason: 'start-refused', why: 'not-idle' });
    assert.equal(uploads.length, before);
    // Upload-only has no start gate, and the same sendId is free again.
    const up = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: false });
    assert.equal(up.res.status, 202, up.text);
    assert.equal((await settled(owner, id)).json.state, 'sent');
  } finally { live.M1 = { state: 'ready' }; }
});

test('a start after the last "Bed is clear" is on the bed: the next start is refused bed-not-clear', async () => {
  const owner = await enrolPhone('owner');
  const r = await call(owner, 'GET', '/api/printer/M1/files?job=J1');
  // The earlier test started a print on M1 after its bedClearedAt.
  assert.equal(r.json.printer.mayStart, false);
  assert.equal(r.json.printer.why, 'bed-not-clear');
});

test('refusals: an unknown file, a path for a file, a bad body, a retired or unconnected printer, an unknown job', async () => {
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  const cases = [
    ['/api/printer/M1/send', { sendId: sendId(), jobId: 'J1', file: 'f' + '0'.repeat(31) }, 404, 'no-file'],
    ['/api/printer/M1/send', { sendId: sendId(), jobId: 'J1', file: '../../etc/passwd' }, 400, 'bad-body'],
    ['/api/printer/M1/send', { sendId: sendId(), jobId: 'J1', file, extra: 1 }, 400, 'bad-body'],
    ['/api/printer/M1/send', { sendId: 'short', jobId: 'J1', file }, 400, 'bad-body'],
    ['/api/printer/M2/send', { sendId: sendId(), jobId: 'J1', file }, 404, 'not-found'],
    ['/api/printer/M3/send', { sendId: sendId(), jobId: 'J1', file }, 409, 'not-connected'],
    ['/api/printer/M1/send', { sendId: sendId(), jobId: 'NOPE', file }, 404, 'no-job'],
  ];
  for (const [target, body, status, reason] of cases) {
    const r = await call(owner, 'POST', target, body);
    assert.equal(r.res.status, status, `${target} ${JSON.stringify(body)}: ${r.text}`);
    assert.equal(r.json.reason, reason);
    assert.ok(signedFor(owner, r));
  }
  const noJob = await call(owner, 'GET', '/api/printer/M1/files?job=NOPE');
  assert.equal(noJob.json.reason, 'no-job');
});

test('the shop\'s per-printer "send" limit is asked on every spelling of the three routes (H1); "control" is not what decides', async () => {
  const operator = await enrolPhone('operator');     // send: false, control: true
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  const spellings = [
    ['GET', '/api/printer/M1/files?job=J1'],
    ['GET', '/v1/printer/M1/files?job=J1'],
    ['POST', '/api/printer/M1/send'],
    ['POST', '/api/printer/M1/send/'],
    ['POST', '/v1/printer/M1/send'],
    ['POST', '/v1/printer/M1/send/'],
    ['GET', `/api/printer/sends/${sendId()}`],
    ['GET', `/api/printer/sends/${sendId()}/`],
  ];
  for (const [method, target] of spellings) {
    const r = await call(operator, method, target, method === 'POST' ? { sendId: sendId(), jobId: 'J1', file } : undefined);
    assert.equal(r.res.status, 403, `${method} ${target}: ${r.text}`);
    assert.deepEqual(r.json, { reason: 'role-scope', required: 'machines:control', limit: 'printers.send' });
  }
  // A manager whose "control" is off but "send" is not: the send is allowed.
  const manager = await enrolPhone('manager');
  const r = await call(manager, 'GET', '/api/printer/M1/files?job=J1');
  assert.equal(r.res.status, 200, r.text);
  // A viewer never.
  const viewer = await enrolPhone('viewer');
  const v = await call(viewer, 'GET', '/api/printer/M1/files?job=J1');
  assert.equal(v.res.status, 403);
  assert.equal(v.json.reason, 'role-scope');
});

test('the PIN alone, with no phone\'s signature, is refused: device-key-required', async () => {
  const r = await call(null, 'GET', '/api/printer/M1/files?job=J1');
  assert.equal(r.res.status, 403, r.text);
  assert.equal(r.json.reason, 'device-key-required');
});

test('/api/devices/self says "printer-send" where the phone may send, and not otherwise', async () => {
  const canOf = async (role) => {
    const dev = await enrolPhone(role);
    const r = await call(dev, 'GET', '/api/devices/self');
    return (r.json && r.json.can) || [];
  };
  assert.ok((await canOf('owner')).includes('printer-send'));
  assert.ok((await canOf('manager')).includes('printer-send'));
  assert.ok(!(await canOf('operator')).includes('printer-send'), 'the shop took Send away from operators');
  assert.ok(!(await canOf('viewer')).includes('printer-send'));
});

test('two requests with one sendId at once: one send, the other told how it went', async () => {
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  const before = uploads.length;
  let open;
  uploadGate = new Promise((res) => { open = res; });
  try {
    const id = sendId();
    const body = { sendId: id, jobId: 'J1', file, start: false };
    const [a, b] = await Promise.all([call(owner, 'POST', '/api/printer/M1/send', body), call(owner, 'POST', '/api/printer/M1/send', body)]);
    assert.deepEqual([a.res.status, b.res.status].sort(), [200, 202]);
    open();
    await settled(owner, id);
    assert.equal(uploads.length, before + 1);
  } finally { uploadGate = null; open && open(); }
});

test('the start gate is asked once more right before the bytes go: a printer that turned busy after the 202 gets nothing', async () => {
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  // A fresh bed: the earlier start on M1 is cleared.
  store.machines = store.machines.map((m) => (m.id === 'M1' ? { ...m, bedClearedAt: new Date(Date.now() + 1000).toISOString() } : m));
  const before = uploads.length;
  let open;
  uploadGate = new Promise((res) => { open = res; });
  try {
    const id = sendId();
    const r = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: true });
    assert.equal(r.res.status, 202, r.text);
    live.M1 = { state: 'printing' };       // someone started a print at the printer meanwhile
    open();
    const s = await settled(owner, id);
    assert.deepEqual(s.json, { ok: true, sendId: id, state: 'failed', reason: 'refused', message: 'not-idle' });
    assert.equal(uploads.length, before, 'nothing uploaded');
  } finally { uploadGate = null; live.M1 = { state: 'ready' }; open && open(); }
});
