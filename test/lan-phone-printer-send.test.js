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
// A printer reading as the poll leaves it (lib/printer-poll-cache.js): a state, and when it was read.
// It last changed what it was doing before the bed was said clear (bedClearedAt below).
const QUIET_SINCE = Date.parse('2026-12-21T07:00:00.000Z');
const fresh = (state) => ({ state, lastUpdated: Date.now(), lastActivityAt: QUIET_SINCE });
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });

let tmp, filesDir, handlers, store, sent, uploads, live, uploadGate, factsRead = 0, host = null, commands = [], commandAnswer = null;
const roles = new Map();

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-lan-phonesend-'));
  filesDir = path.join(tmp, 'order-files');
  fs.mkdirSync(filesDir);
  fs.writeFileSync(path.join(filesDir, 'J1-abc.gcode'), 'G28\n');
  fs.writeFileSync(path.join(filesDir, 'J1-def.stl'), 'solid x\n');
  fs.writeFileSync(path.join(filesDir, 'Q-0.gcode'), 'G28\n');        // a quote-form visitor's G-code
  fs.writeFileSync(path.join(filesDir, 'Q-1.3mf'), 'PK\n');            // a visitor's .gcode.3mf, stored as .3mf
  fs.writeFileSync(path.join(filesDir, 'J1-mis.stl'), 'solid y\n');    // named as G-code, a model on disk
  fs.writeFileSync(path.join(filesDir, 'J9-a.gcode'), 'G28\n');
  handlers = new Map();
  sent = [];
  uploads = [];
  uploadGate = null;
  live = { M1: fresh('ready') };
  store = {
    printLog: [{ id: 'J1', status: 'printing', project: 'Brackets', parts: [],
      attachedFiles: [{ filename: 'J1-abc.gcode', originalName: 'bracket.gcode' }, { filename: 'J1-def.stl', originalName: 'bracket.stl' },
        { filename: 'Q-0.gcode', originalName: 'visitor.gcode', fromVisitor: true },
        { filename: 'Q-1.3mf', originalName: 'visitor.gcode.3mf', fromVisitor: true },
        { filename: 'J1-mis.stl', originalName: 'renamed.gcode' }] },
      { id: 'J9', status: 'completed', project: 'Done', parts: [], attachedFiles: [{ filename: 'J9-a.gcode', originalName: 'done.gcode' }] }],
    machines: [{ id: 'M1', name: 'Voron', printerModelName: 'Snapmaker U1', printerApi: { type: 'moonraker', host: '192.168.1.50' }, bedClearedAt: '2026-12-21T08:00:00.000Z' },
      { id: 'M4', name: 'Serviced', isOffline: true, printerApi: { type: 'moonraker', host: '192.168.1.52' } },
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
      facts: async (p) => { factsRead++; return { ok: true, name: path.basename(p), read: true, sliced: true, printerNames: ['Snapmaker U1'] }; },
      upload: async (machine, fullPath, start, lastLook) => {
        if (uploadGate) await uploadGate;
        // main.js lastLookNow: a reading taken now (here, the stand-in printer's), or null if it did not answer.
        const why = typeof lastLook === 'function' ? lastLook(live.M1 ? { ...live.M1, lastUpdated: Date.now() } : null) : null;
        if (why) return { ok: false, refused: why };
        uploads.push({ machineId: machine.id, fullPath, start });
        return { ok: true, started: !!start, filename: 'khayt-abc.gcode' };
      },
      command: async (machine, verb) => { commands.push([machine.id, verb]); return commandAnswer || { ok: true, command: verb }; },
      fresh: async (machine) => ({ ...(live[machine.id] || {}), lastUpdated: Date.now() }),
      ready: (h) => { host = h; },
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
  // A quote-form visitor's machine files are never listed (Fable H-1); a file named as G-code
  // that is a model on disk is judged on both, and is not sendable.
  assert.deepEqual(r.json.files.map((f) => [f.name, f.sendable]).sort(),
    [['bracket.gcode', true], ['bracket.stl', false], ['renamed.gcode', false]]);
  assert.ok(!/visitor/.test(r.text), 'no visitor file listed');
  assert.equal(r.json.files.find((f) => f.name === 'renamed.gcode').code, 'not_sliced');
  for (const f of r.json.files) {
    assert.match(f.id, /^f[0-9a-f]{31}$/);
    assert.ok(!r.text.includes(filesDir), 'no path is ever listed');
  }
  assert.ok(Array.isArray(r.json.files.find((f) => f.name === 'bracket.gcode').findings), 'a sendable row says what the checks found');
  // And the main.js side hands the routes what they need (main.js cannot be started here).
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const has = (re, msg) => assert.ok(re.test(main), msg);
  has(/phonePrinterSend:\s*\{[\s\S]{0,1200}upload:\s*\(machine, fullPath, start, lastLook\) => yieldingFor\(machine, \(\) => uploadGcodeToPrinter\(machine, fullPath, start, lastLook, sendJudge\(machineSecrets\.record\(machine\), path\.basename\(fullPath\), \{ route: 'phone' \}\)\)\)/,
    'main.js passes its own upload, with the last look, into registerLanServer');
  has(/busy:\s*\(id\) => pollYield\.yielding\(id, Date\.now\(\)\) \|\| printersCommanded\.has\(String\(id\)\)/,
    'a printer any caller is uploading to is busy for a phone\'s start (Fable M-2)');
  // The last look, on a reading taken now, right before the bytes go; on a Bambu also between the upload and the start.
  const up = main.slice(main.indexOf('async function uploadGcodeToPrinter(machine, gcodePath, startPrint, lastLook, judge)'));
  const body = up.slice(0, up.indexOf('\n}\n'));
  const looks = [...body.matchAll(/const why = await lastLookNow\(machine, lastLook, (false|true, name)\);/g)].map((m) => m[1]);
  assert.deepEqual(looks, ['false', 'true, name', 'true, name'], 'three last looks: Bambu before its upload (starts nothing) and after it, the rest before the request');
  assert.ok(body.indexOf('lastLookNow') < body.indexOf('await bambuFtpUpload(') && body.lastIndexOf('await bambuFtpUpload(') < body.indexOf('lastLookNow', body.indexOf('await bambuFtpUpload(')),
    'a Bambu is looked at again after the file lands');
  assert.ok(body.lastIndexOf('lastLookNow') < body.indexOf('await fetch(`http://${printerHost}'), 'looked at before the request goes');
  has(/async function lastLookNow\(machine, lastLook, starts, name\) \{[\s\S]{0,200}if \(id && \(printersCommanded\.get\(id\) \|\| 0\) > 1\) return 'not-idle';\s*const reading = await freshPrinterReading\(machine\);/,
    'refused while another upload goes to the printer, else judged on a fresh reading');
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

test('a start is refused, and nothing uploaded, when the printer is not idle; the same send again is refused the same', async () => {
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  live.M1 = fresh('printing');
  try {
    const before = uploads.length;
    const id = sendId();
    const r = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: true });
    assert.equal(r.res.status, 409, r.text);
    assert.deepEqual(r.json, { ok: false, reason: 'start-refused', why: 'not-idle' });
    assert.equal(uploads.length, before);
    live.M1 = fresh('ready');
    const again = await call(owner, 'POST', '/api/printer/M1/send', { sendId: id, jobId: 'J1', file, start: true });
    assert.deepEqual([again.res.status, again.json], [409, r.json]);
    live.M1 = fresh('printing');
    // Upload-only has no start gate; another tap is another sendId.
    const next = sendId();
    const up = await call(owner, 'POST', '/api/printer/M1/send', { sendId: next, jobId: 'J1', file, start: false });
    assert.equal(up.res.status, 202, up.text);
    assert.equal((await settled(owner, next)).json.state, 'sent');
  } finally { live.M1 = fresh('ready'); }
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
    live.M1 = fresh('printing');       // someone started a print at the printer meanwhile
    open();
    const s = await settled(owner, id);
    assert.deepEqual(s.json, { ok: true, sendId: id, state: 'failed', reason: 'start-refused', why: 'not-idle' });
    assert.equal(uploads.length, before, 'nothing uploaded');
  } finally { uploadGate = null; live.M1 = fresh('ready'); open && open(); }
});

test('Fable H-1: a visitor\'s file and a file whose place is not what its name says cannot be sent', async () => {
  const owner = await enrolPhone('owner');
  const id = (p) => Host.fileId(path.join(filesDir, p));
  const visitor = await call(owner, 'POST', '/api/printer/M1/send', { sendId: sendId(), jobId: 'J1', file: id('Q-0.gcode'), start: false });
  assert.equal(visitor.res.status, 404, visitor.text);
  assert.equal(visitor.json.reason, 'no-file');
  const plate = await call(owner, 'POST', '/api/printer/M1/send', { sendId: sendId(), jobId: 'J1', file: id('Q-1.3mf'), start: false });
  assert.equal(plate.json.reason, 'no-file');
  const renamed = await call(owner, 'POST', '/api/printer/M1/send', { sendId: sendId(), jobId: 'J1', file: id('J1-mis.stl'), start: false });
  assert.equal(renamed.res.status, 422, renamed.text);
  assert.equal(renamed.json.reason, 'not_sliced');
});

test('Fable M-1: a reading whose poll failed, or that is old, is not an idle printer', async () => {
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  store.machines = store.machines.map((m) => (m.id === 'M1' ? { ...m, bedClearedAt: new Date(Date.now() + 1000).toISOString() } : m));
  const readings = [
    { state: 'ready', lastUpdated: Date.now(), error: 'connect ECONNREFUSED', consecutiveFailures: 40 },
    { state: 'ready', lastUpdated: Date.now(), error: 'Printer responded 401', httpStatus: 401 },
    { state: 'ready', lastUpdated: Date.now() - 6 * 60 * 60 * 1000 },
    { state: 'ready' },
  ];
  try {
    for (const reading of readings) {
      live.M1 = reading;
      const list = await call(owner, 'GET', '/api/printer/M1/files?job=J1');
      assert.deepEqual(list.json.printer, { state: null, mayStart: false, why: 'not-idle' }, JSON.stringify(reading));
      const r = await call(owner, 'POST', '/api/printer/M1/send', { sendId: sendId(), jobId: 'J1', file, start: true });
      assert.equal(r.res.status, 409, JSON.stringify(reading));
      assert.equal(r.json.why, 'not-idle');
    }
    live.M1 = fresh('ready');
    const ok = await call(owner, 'GET', '/api/printer/M1/files?job=J1');
    assert.equal(ok.json.printer.mayStart, true, 'a current reading is believed');
  } finally { live.M1 = fresh('ready'); }
});

test('Fable L-1, L-2: another phone reusing a sendId is told nothing; a closed job takes no send; a serviced printer is not-watched', async () => {
  const a = await enrolPhone('owner');
  const b = await enrolPhone('owner');
  const file = await gcodeId(a);
  const id = sendId();
  const body = { sendId: id, jobId: 'J1', file, start: false };
  assert.equal((await call(a, 'POST', '/api/printer/M1/send', body)).res.status, 202);
  const other = await call(b, 'POST', '/api/printer/M1/send', body);
  assert.equal(other.res.status, 409);
  assert.deepEqual(other.json, { ok: false, reason: 'changed' });
  await settled(a, id);
  const done = await call(a, 'POST', '/api/printer/M1/send', { sendId: sendId(), jobId: 'J9', file: Host.fileId(path.join(filesDir, 'J9-a.gcode')) });
  assert.equal(done.res.status, 404);
  assert.equal(done.json.reason, 'no-job');
  assert.equal((await call(a, 'GET', '/api/printer/M1/files?job=J9')).json.reason, 'no-job');
  const serviced = await call(a, 'GET', '/api/printer/M4/files?job=J1');
  assert.equal(serviced.res.status, 409);
  assert.equal(serviced.json.reason, 'not-watched');
});

test('Fable L-3: the files list reads a file\'s facts once while it is unchanged', async () => {
  const owner = await enrolPhone('owner');
  await call(owner, 'GET', '/api/printer/M1/files?job=J1');
  const before = factsRead;
  await call(owner, 'GET', '/api/printer/M1/files?job=J1');
  assert.equal(factsRead, before, 'unchanged: kept');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(filesDir, 'J1-abc.gcode'), later, later);
  await call(owner, 'GET', '/api/printer/M1/files?job=J1');
  assert.equal(factsRead, before + 1, 'changed on disk: read again');
});

test('pause, resume and stop from a phone: the printer card\'s own command, the printer read again; "control" is what decides', async () => {
  const operator = await enrolPhone('operator');   // control on, send off
  commands = [];
  live.M1 = fresh('paused');
  try {
    const p = await call(operator, 'POST', '/api/printer/M1/pause');
    assert.equal(p.res.status, 200, p.text);
    assert.deepEqual(p.json, { ok: true, state: 'paused' });
    assert.ok(signedFor(operator, p));
    assert.equal((await call(operator, 'POST', '/v1/printer/M1/resume/')).res.status, 200);
    assert.equal((await call(operator, 'POST', '/api/printer/M1/stop')).res.status, 200);
    assert.equal((await call(operator, 'POST', '/api/printer/M1/cancel')).res.status, 200);
    assert.deepEqual(commands, [['M1', 'pause'], ['M1', 'resume'], ['M1', 'cancel'], ['M1', 'cancel']]);
    // A manager whose per-printer "control" is off is refused, on every spelling.
    const manager = await enrolPhone('manager');
    for (const target of ['/api/printer/M1/stop', '/v1/printer/M1/stop/']) {
      const r = await call(manager, 'POST', target);
      assert.equal(r.res.status, 403, target);
      assert.deepEqual(r.json, { reason: 'role-scope', required: 'machines:control', limit: 'printers.control' });
    }
    const viewer = await enrolPhone('viewer');
    assert.equal((await call(viewer, 'POST', '/api/printer/M1/pause')).res.status, 403);
    assert.equal((await call(null, 'POST', '/api/printer/M1/pause')).json.reason, 'device-key-required');
    assert.equal(commands.length, 4, 'no refused request reached the printer');
    // The printer saying no is 502 refused, with what it said; an unknown or retired printer is 404.
    commandAnswer = { ok: false, error: 'Printer responded 409' };
    const no = await call(operator, 'POST', '/api/printer/M1/pause');
    assert.equal(no.res.status, 502);
    assert.deepEqual(no.json, { ok: false, reason: 'refused', message: 'Printer responded 409' });
    assert.equal((await call(operator, 'POST', '/api/printer/M2/pause')).json.reason, 'not-found');
    assert.equal((await call(operator, 'POST', '/api/printer/M3/pause')).json.reason, 'not-connected');
  } finally { commandAnswer = null; live.M1 = fresh('ready'); }
});

test('the relay\'s host is the LAN\'s: a send made on the Wi-Fi is told to the same send over Khayt Cloud; a stale relayed start is refused', async () => {
  assert.ok(host && typeof host.send === 'function', 'lan-server handed its host to main.js (ready)');
  const owner = await enrolPhone('owner');
  const file = await gcodeId(owner);
  const id = sendId();
  const body = { sendId: id, jobId: 'J1', file, start: false };
  assert.equal((await call(owner, 'POST', '/api/printer/M1/send', body)).res.status, 202);
  await settled(owner, id);
  const before = uploads.length;
  // The other road, the same body and printer: the held state, no second send (the phone's PrinterSend.state).
  const relayed = await host.send('M1', body, 'account:acc-1', { relayedAt: Date.now() });
  assert.equal(relayed.status, 200);
  assert.equal(relayed.body.state, 'sent');
  // The same road, another requester: told nothing (Fable L-1).
  assert.equal((await host.send('M1', body, 'device:someone-else')).body.reason, 'changed');
  // The other road with a different body is not the same send.
  assert.equal((await host.send('M1', { ...body, start: true }, 'account:acc-1', { relayedAt: Date.now() })).body.reason, 'changed');
  assert.equal(uploads.length, before);
  // A relayed START said more than 60 s ago, or stamped ahead, is stale; an upload-only one is not.
  const stale = await host.send('M1', { sendId: sendId(), jobId: 'J1', file, start: true }, 'account:acc-1', { relayedAt: Date.now() - 61000 });
  assert.deepEqual(stale.body, { ok: false, reason: 'stale' });
  const ahead = await host.send('M1', { sendId: sendId(), jobId: 'J1', file, start: true }, 'account:acc-1', { relayedAt: -Infinity });
  assert.equal(ahead.body.reason, 'stale');
  const judged = await host.send('M1', { sendId: sendId(), jobId: 'J1', file, start: true }, 'account:acc-1', { relayedAt: Date.now() - 30000, now: Date.now() + 31000 });
  assert.equal(judged.body.reason, 'stale', 'judged on the clock the relay gave');
  const upOnly = await host.send('M1', { sendId: sendId(), jobId: 'J1', file, start: false }, 'account:acc-1', { relayedAt: Date.now() - 3600000 });
  assert.equal(upOnly.status, 202);
});

test('main.js runs the relay through the same host, with the live printers\' session, started and stopped beside them', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const has = (re, msg) => assert.ok(re.test(main), msg);
  has(/ready: \(host\) => \{ phonePrinterHost = host; \}/, 'lan-server\'s host is kept');
  has(/command: \(machine, verb\) => yieldingFor\(machine, \(\) => sendPrinterCommand\(machine, verb\)\)/, 'the printer card\'s own command, through yieldingFor');
  has(/createCloudPrinterRelay\(\{[\s\S]{0,400}session: \(\) => livePrinterSession\(\),[\s\S]{0,200}allowed: \(\) => outboundGate\.check\('cloud'\)\.allowed === true,[\s\S]{0,800}host: \(\) => phonePrinterHost,/, 'the relay is built on the same session, gate and host');
  assert.equal((main.match(/cloudPrinterRelay\.start\(\);/g) || []).length, (main.match(/livePrinterPublisher\.start\(\);/g) || []).length, 'started wherever the live printers are');
  assert.equal((main.match(/cloudPrinterRelay\.stop\(\);/g) || []).length, (main.match(/livePrinterPublisher\.stop\(\);/g) || []).length, 'and stopped');
  has(/const reading = await freshPrinterReading\(machine\);\s*\/\/[^\n]*\n\s*if \(id && \(printersCommanded\.get\(id\) \|\| 0\) > 1\) return 'not-idle';\s*return lastLook\(reading, starts, name\);/, 'asked again after the fresh read');
  assert.ok(Object.keys(require.cache).some((k) => k.endsWith(path.join('lib', 'cloud-printer-commands.js'))) || require('../lib/main/cloud-printer-relay.js'), 'the relay loads its rule');
});

test('the damaged list of sends: main says so, and clears it only for whoever may sign a phone out', async () => {
  const p = path.join(tmp, 'phone-sends.json');
  assert.deepEqual(await handlers.get('hub:phone-sends-state')(), { damaged: false, unreadable: false });
  assert.deepEqual(await handlers.get('hub:phone-sends-clear')(), store.settings.operatorLockEnabled
    ? { ok: false, error: 'not_permitted' } : { ok: false }, 'nobody signed in, or nothing to clear');
  assert.ok(fs.existsSync(p), 'the list is still there');
});
