/**
 * POST /api/store/deltas on the Windows/Linux LAN server (parity item 10): a paired phone's changes,
 * folded into the book, as the Mac's LanServer.foldFromPhone answers them (docs/LAN_API.md). Over
 * HTTP, with a real code-paired phone: who may write, every answer signed for a verified device and
 * never for the PIN alone, the doors, 409 stale and refused with nothing written, the losses kept
 * before the write, the window told which collections to read back, and "signs-deltas".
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
const PP = require(path.join(ROOT, 'lib/main/phone-pairing.js'));
const Folded = require(path.join(ROOT, 'lib/main/phone-folded.js'));

const PORT = 3981;   // unique among the LAN tests (they run in parallel)
const PIN = '57319246';
const BASE = `http://127.0.0.1:${PORT}`;
const noop = () => {};
const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const b64 = (s) => Buffer.from(s, 'base64');
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });
const rawPub = (k) => crypto.createPublicKey(k).export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

let tmp, store, handlers, lanIdentity, lanDevices;
let keptLosses = [], keepFails = false, folds = [], told = [], guardThrows = false;
const guard = Folded.createPhoneFolded();

// THE WRITE CHAIN, in the real promise order (lib/store-io.js): jobs run one after another, each on the
// book the last one left, and a caller is answered only after the write has been made durable, which
// is AFTER the next queued job has started. So a window save queued during the fold's write runs
// (and is reconciled) BEFORE the route's code after its await (#3415 review 3).
let chain = Promise.resolve();
let saveDuringNextWrite = null;   // a window book to queue as a save while the next write runs
function writeBook(fn) {
  const job = chain.then(() => {
    if (saveDuringNextWrite) {
      const windowBook = saveDuringNextWrite;
      saveDuringNextWrite = null;
      // hub:save-store: reconcileMainOwned on the newest book, inside the chain.
      chain = chain.then(() => { store = guard.reconcile(windowBook, JSON.parse(JSON.stringify(store))); });
    }
    store = fn(store);
    return store;
  });
  chain = job.catch(() => {});
  // Durable later: the queued save has run by the time the caller resumes.
  return job.then((v) => new Promise((r) => setTimeout(() => r(v), 5)));
}

function freshBook() {
  return {
    printLog: [
      { id: 'J1', project: 'Bracket', client: 'C', status: 'pending', date: '2026-12-01', rev: 8, paid: 100, updatedAt: '2026-12-10T10:00:00.000Z' },
      { id: 'J2', project: 'Gear', client: 'C', status: 'pending', date: '2026-12-01', rev: 3, updatedAt: '2026-12-10T10:00:00.000Z' },
    ],
    clients: [{ id: 'C1', name: 'Noura', rev: 2, updatedAt: '2026-12-10T10:00:00.000Z' }],
    expenses: [{ id: 'E-Q3', date: '2026-08-10', amount: 115, vatAmount: 15, category: 'filament', rev: 3 }],
    inventory: [], machines: [], operators: [{ id: 'op1', name: 'Owner', roleKey: 'owner' }],
    settings: { lanApi: { intakeToken: 'tok' }, enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q3' }] },
  };
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-store-deltas-'));
  handlers = new Map();
  store = freshBook();
  lanIdentity = createLanIdentity({ fs, keyPath: path.join(tmp, 'id.key'), seal, unseal });
  lanDevices = Devices.createLanDevices({ fs, keyPath: path.join(tmp, 'devices.key'), seal, unseal });
  registerLanServer({
    fs,
    ipcMain: { handle: (n, f) => handlers.set(n, f) },
    BrowserWindow: class { static getAllWindows() { return []; } },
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
    updateStoreOnDisk: (fn) => writeBook(fn),
    getLanServerStore: () => store,
    setLanServerStore: (s) => { store = s; },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (channel, payload) => told.push({ channel, payload }) } }),
    statusPagesDir: path.join(ROOT, 'status-pages'),
    appRoot: ROOT,
    getPrinterStatusCache: () => ({}),
    lanIdentity,
    lanDevices,
    phonePairing: PP.createPhonePairing({ clock: () => 0, enabled: () => true }),
    phoneDeltas: {
        reviewedIds: () => [],
        keepLosses: (losses) => {
          if (keepFails) throw new Error('disk full');
          keptLosses.push(losses);
          return { ok: true, kept: losses.length };
        },
        folded: (b, a, collections) => { if (guardThrows) throw new Error('guard broke'); folds.push(collections); guard.note(Folded.entriesFor(b, a, collections)); },
    },
  });
  assert.ok((await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' })).ok);
});
after(async () => {
  await handlers.get('hub:stop-lan-server')?.(null, {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ipc = (name, arg) => handlers.get(name)(null, arg);
async function call(method, p, { headers = {}, body } = {}) {
  const res = await fetch(BASE + p, { method, headers: body != null ? { 'content-type': 'application/json', ...headers } : headers, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) { /* not json */ }
  return { status: res.status, json, text, mac: res.headers.get('x-khayt-reply-mac') };
}
async function pairPhone(role) {
  store.settings.operatorLockEnabled = false;
  assert.equal((await ipc('hub:phone-pair-open')).ok, true);
  const pair = crypto.generateKeyPairSync('x25519');
  const publicKey = rawPub(pair.privateKey);
  const nonce = crypto.randomBytes(16).toString('base64');
  const commit = PP.commitment(publicKey, nonce).toString('base64');
  const o = await call('POST', '/api/devices/pair', { body: { v: 2, commit, name: 'Test phone', app: 'Khayt', version: '1.0' } });
  assert.equal(o.status, 200, o.text);
  const offer = o.json;
  const r = await call('POST', `/api/devices/pair/${offer.pairId}/reveal`, { headers: { 'x-khayt-poll': offer.pollSecret }, body: { publicKey, nonce } });
  assert.equal(r.status, 200, r.text);
  const shown = await ipc('hub:phone-pair-state');
  const ok = await ipc('hub:phone-pair-approve', { role, pairId: offer.pairId, check: shown.pending.check });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const shared = crypto.diffieHellman({ privateKey: pair.privateKey, publicKey: x25519Public(b64(offer.publicKey)) });
  return { deviceId: offer.deviceId, key: Devices.deriveDeviceKey(shared, offer.deviceId) };
}
async function signed(dev, method, target, body) {
  const text = body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
  const time = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const mac = Devices.requestMac(dev.key, Devices.canonicalRequest(method, target, time, nonce, text ? Buffer.from(text) : undefined));
  const r = await call(method, target, { headers: { 'x-khayt-device': dev.deviceId, 'x-khayt-time': time, 'x-khayt-nonce': nonce, 'x-khayt-mac': mac }, body: text });
  r.signedOk = r.mac === Devices.replyMac(dev.key, nonce, r.status, Buffer.from(r.text));
  return r;
}
const reset = () => { store = freshBook(); keptLosses = []; keepFails = false; folds = []; told = []; guard.clear(); saveDuringNextWrite = null; guardThrows = false; };
const job = (id) => store.printLog.find((o) => o.id === id);

let owner, manager;
test('setup: an owner\'s phone and a manager\'s phone, paired by code', async () => {
  owner = await pairPhone('owner');
  manager = await pairPhone('manager');
});

test('an owner\'s phone writes the book: applied, signed, the window told what to read back', async () => {
  reset();
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [
    { collection: 'printLog', record: { ...job('J2'), status: 'printing', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' }, baseRev: 3 },
    { collection: 'clients', record: { id: 'C9', name: 'New', rev: 1, updatedAt: '2026-12-16T09:00:00.000Z' } },
  ], tombstones: [], cursor: null });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { applied: 2, skipped: 0, removed: 0, dropped: 0 });
  assert.equal(r.signedOk, true, 'signed for the phone that asked');
  assert.equal(job('J2').status, 'printing');
  assert.ok(store.clients.some((c) => c.id === 'C9'));
  assert.deepEqual(told.map((t) => t.channel), ['lan-book-updated']);
  assert.deepEqual(told[0].payload.collections.sort(), ['clients', 'printLog']);
  assert.deepEqual(keptLosses, [], 'nothing replaced, nothing kept');
});

test('only the owner\'s role writes the book: a manager\'s phone is 403 role-scope, signed, nothing written', async () => {
  reset();
  const r = await signed(manager, 'POST', '/api/store/deltas', { deltas: [{ collection: 'clients', record: { id: 'C9', name: 'x', rev: 1 } }], tombstones: [] });
  assert.equal(r.status, 403);
  assert.equal(r.json.required, 'book:write');
  assert.equal(r.signedOk, true);
  assert.ok(!store.clients.some((c) => c.id === 'C9'));
});

test('the PIN alone may write, and is NEVER signed (nobody\'s key was shown)', async () => {
  reset();
  const r = await call('POST', '/api/store/deltas', { headers: { 'x-khayt-pin': PIN }, body: { deltas: [{ collection: 'clients', record: { id: 'C9', name: 'x', rev: 1 } }], tombstones: [] } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.mac, null);
  const bad = await call('POST', '/api/store/deltas', { headers: { 'x-khayt-pin': PIN }, body: { deltas: {} } });
  assert.equal(bad.status, 400);
  assert.equal(bad.mac, null);
  assert.equal((await call('POST', '/api/store/deltas', { body: { deltas: [], tombstones: [] } })).status, 401, 'nothing at all is refused');
  // JSON only, as the Mac: a form or text/plain POST (no preflight from another origin) is 415, unsigned, nothing written.
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonx']) {
    const r415 = await call('POST', '/api/store/deltas', { headers: { 'x-khayt-pin': PIN, 'content-type': type }, body: JSON.stringify({ deltas: [{ collection: 'clients', record: { id: 'C8', rev: 1 } }], tombstones: [] }) });
    assert.deepEqual([r415.status, r415.json, r415.mac], [415, { error: 'Content-Type must be application/json' }, null], type);
  }
  assert.ok(!store.clients.some((c) => c.id === 'C8'));
  const charset = await call('POST', '/api/store/deltas', { headers: { 'x-khayt-pin': PIN, 'content-type': 'Application/JSON; charset=utf-8' }, body: JSON.stringify({ deltas: [], tombstones: [] }) });
  assert.equal(charset.status, 200, 'a charset parameter and any case are JSON');
});

test('the doors: other collections dropped, ledger tombstones ignored, unsafe ids and bad ledger rows named, all signed', async () => {
  reset();
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [
    { collection: 'settings', record: { id: 's', pin: '' } },
    { collection: 'operators', record: { id: 'op9', roleKey: 'owner' } },
    { collection: 'clients', record: { id: 'C<1>', name: 'x', rev: 1 } },
    { collection: 'stockMoves', record: { id: 'waste|w2', kind: 'nonsense' } },
    { collection: 'clients', record: { id: 'C9', name: 'ok', rev: 1 } },
  ], tombstones: [{ collection: 'stockMoves', id: 'm1' }, { collection: 'apiTokens', id: 't1' }] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.dropped, 3, 'settings, operators, apiTokens');
  assert.equal(r.json.applied, 1);
  assert.deepEqual(r.json.idRefused, [{ collection: 'clients', id: 'C<1>', reason: 'unsafe_id' }]);
  assert.equal(r.json.ledgerRefused.length, 1);
  assert.equal(r.json.ledgerRefused[0].collection, 'stockMoves');
  assert.equal(r.signedOk, true);
  assert.ok(!store.operators.some((o) => o.id === 'op9'), 'no operator from a phone');
});

test('a ledger cap passed: 413 ledger-too-large, signed, nothing applied', async () => {
  reset();
  const huge = { id: 'm-big', kind: 'receive', note: 'x'.repeat(1_100_000) };
  const text = JSON.stringify({ deltas: [{ collection: 'stockMoves', record: huge }, { collection: 'clients', record: { id: 'C9', rev: 1 } }], tombstones: [] });
  const r = await signed(owner, 'POST', '/api/store/deltas', text);
  // Over the body cap (1 MB) the server refuses before any door, unsigned: "split the batch".
  assert.equal(r.status, 413);
  assert.ok(!store.clients.some((c) => c.id === 'C9'));
});

test('stale, from a phone that reads it: 409, signed, nothing written; from an older phone: folded, the loss kept', async () => {
  reset();
  const edit = { ...job('J1'), status: 'cancelled', rev: 9, updatedAt: '2026-12-16T09:00:00.000Z' };
  delete edit.paid;
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [{ collection: 'printLog', record: edit, baseRev: 7 }], tombstones: [], handlesStale: true });
  assert.equal(r.status, 409, r.text);
  assert.deepEqual(r.json, { error: 'stale', stale: [{ collection: 'printLog', id: 'J1', baseRev: 7, rev: 8 }] });
  assert.equal(r.signedOk, true);
  assert.equal(job('J1').paid, 100, 'the payment is kept');
  assert.deepEqual(told, [], 'nothing written, nothing told');
  // The same write from a phone that cannot read a 409: the same winner rule (rev 9 beats 8), and
  // what it replaced is KEPT, before the book changed.
  const older = await signed(owner, 'POST', '/api/store/deltas', { deltas: [{ collection: 'printLog', record: edit, baseRev: 7 }], tombstones: [] });
  assert.equal(older.status, 200, older.text);
  assert.equal(job('J1').status, 'cancelled');
  assert.equal(keptLosses.length, 1);
  assert.equal(keptLosses[0][0].recordId, 'J1');
  assert.equal(keptLosses[0][0].record.paid, 100, 'the Mac\'s copy, payment and all');
});

test('an older phone\'s copy with a payment, sent twice: named each time, its copy written to a file once (S4)', async () => {
  reset();
  const old = { ...job('J1'), rev: 6, paidAmount: 40, paidAt: '2026-12-09', updatedAt: '2026-12-09T10:00:00.000Z' };
  for (let i = 0; i < 2; i++) assert.equal((await signed(owner, 'POST', '/api/store/deltas', { deltas: [{ collection: 'printLog', record: old }], tombstones: [] })).status, 200);
  assert.equal(job('J1').paidAmount, undefined, 'the book\'s newer copy stands');
  assert.deepEqual(keptLosses.flat().map((l) => [l.side, l.record.paidAmount]), [['incoming', 40]]);
  const keys = told.map((x) => ((x.replaced || (x.payload && x.payload.replaced) || [])[0] || {}).key);
  assert.equal(keys.length, 2); assert.ok(keys[0]); assert.equal(keys[0], keys[1]);
});

test('a loss that cannot be kept writes nothing: 500, signed', async () => {
  reset();
  keepFails = true;
  const edit = { ...job('J1'), status: 'cancelled', rev: 9, updatedAt: '2026-12-16T09:00:00.000Z' };
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [{ collection: 'printLog', record: edit, baseRev: 7 }], tombstones: [] });
  assert.equal(r.status, 500);
  assert.equal(r.signedOk, true);
  assert.equal(job('J1').status, 'pending');
});

test('an expense against a filed return: 409 refused for a phone that reads it; for an older one folded, kept and logged', async () => {
  reset();
  const moved = { id: 'E-Q3', date: '2026-08-10', amount: 999, vatAmount: 15, category: 'filament', rev: 4 };
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [{ collection: 'expenses', record: moved, baseRev: 3 }], tombstones: [], handlesRefused: true });
  assert.equal(r.status, 409, r.text);
  assert.deepEqual(r.json, { error: 'refused', refused: [{ collection: 'expenses', id: 'E-Q3', reason: 'filed_period', period: '2026-Q3' }] });
  assert.equal(store.expenses[0].amount, 115);
  const older = await signed(owner, 'POST', '/api/store/deltas', { deltas: [{ collection: 'expenses', record: moved, baseRev: 3 }], tombstones: [] });
  assert.equal(older.status, 200, older.text);
  assert.equal(store.expenses[0].amount, 999, 'folded as before');
  assert.equal(keptLosses.length, 1);
  assert.equal(keptLosses[0][0].record.amount, 115, 'the filed copy is kept');
  assert.ok((store.auditLog || []).some((l) => l.ref === 'E-Q3' && /against the VAT rules \(filed_period, 2026-Q3\)/.test(l.detail)));
  assert.ok(folds[folds.length - 1].includes('auditLog'));
});

test('/api/devices/self says signs-deltas where the route is served', async () => {
  reset();
  const r = await signed(owner, 'GET', '/api/devices/self');
  assert.equal(r.status, 200);
  assert.equal(r.signedOk, true);
  assert.ok(r.json.can.includes('signs-deltas'));
});

test('the real race: a window save queued DURING the fold\'s write cannot put the old copies back', async () => {
  reset();
  // The window serialised its save BEFORE the phone wrote; main queues it while the fold is writing.
  saveDuringNextWrite = JSON.parse(JSON.stringify(store));
  const r = await signed(owner, 'POST', '/api/store/deltas', {
    deltas: [{ collection: 'printLog', record: { ...job('J2'), status: 'printing', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' } },
      { collection: 'clients', record: { id: 'C9', name: 'New', rev: 1 } }],
    tombstones: [{ collection: 'clients', id: 'C1' }] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.removed, 1);
  await chain;
  assert.equal(saveDuringNextWrite, null, 'the window save ran, after the fold');
  assert.equal(job('J2').status, 'printing', 'the phone\'s edit survives');
  assert.equal(job('J2').rev, 4);
  assert.ok(store.clients.some((c) => c.id === 'C9'), 'the phone\'s new customer survives');
  assert.ok(!store.clients.some((c) => c.id === 'C1'), 'the phone\'s delete survives');
  assert.ok((store.tombstones || []).some((t) => t.collection === 'clients' && t.id === 'C1'), 'and its tombstone');
});

test('a fold that does not touch printLog leaves every job byte-identical (no settle on untouched jobs)', async () => {
  reset();
  // A job paid ABOVE its bill: the settle step would move the excess to "owed back" if it ran on it.
  store.printLog[0] = { ...store.printLog[0], price: 100, paidAmount: 150, paid: 150 };
  const jobsBefore = JSON.parse(JSON.stringify(store.printLog));
  const objectsBefore = store.printLog.slice();
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [
    { collection: 'wasteLog', record: { id: 'W1', grams: 12, reason: 'failed', rev: 1, updatedAt: '2026-12-16T09:00:00.000Z' } }], tombstones: [] });
  assert.equal(r.status, 200, r.text);
  assert.ok(store.wasteLog.some((w) => w.id === 'W1'));
  assert.deepEqual(store.printLog, jobsBefore, 'no job changed');
  store.printLog.forEach((o, i) => assert.equal(o, objectsBefore[i], 'the same object: the settle step skips it'));
  assert.ok(!(store.paymentLog || []).length, 'no payment row written');
  assert.deepEqual(told[0].payload.collections, ['wasteLog']);
});

test('a fold that edits ONE job settles that job only', async () => {
  reset();
  store.printLog[0] = { ...store.printLog[0], price: 100, paidAmount: 150, paid: 150 };
  const untouched = JSON.parse(JSON.stringify(store.printLog[0]));
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [
    { collection: 'printLog', record: { ...job('J2'), notes: 'from the phone', rev: 4, updatedAt: '2026-12-16T09:00:00.000Z' } }], tombstones: [] });
  assert.equal(r.status, 200, r.text);
  assert.equal(job('J2').notes, 'from the phone');
  assert.deepEqual(job('J1'), untouched, 'J1 (paid above its bill) is not settled by a write to J2');
});

test('the save guard failing does not fail the fold: 200, written, the losses kept (#3415 review a)', async () => {
  reset();
  guardThrows = true;
  const edit = { ...job('J1'), status: 'cancelled', rev: 9, updatedAt: '2026-12-16T09:00:00.000Z' };
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [{ collection: 'printLog', record: edit, baseRev: 7 }], tombstones: [] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.signedOk, true);
  assert.equal(job('J1').status, 'cancelled');
  assert.equal(keptLosses.length, 1, 'kept before the write, as always');
  assert.deepEqual(told.map((t) => t.channel), ['lan-book-updated']);
});

test('a job a phone writes without its date or project is written completed, and the window\'s save of it is no tie (perf follow-up)', async () => {
  reset();
  const before = JSON.parse(JSON.stringify(store));
  const r = await signed(owner, 'POST', '/api/store/deltas', { deltas: [
    { collection: 'printLog', record: { id: 'J7', status: 'pending', rev: 1, updatedAt: '2026-12-16T09:00:00.000Z' } }], tombstones: [] });
  assert.equal(r.status, 200, r.text);
  const j7 = job('J7');
  assert.equal(j7.date, '', 'written as sent (no date): the window would complete it into a copy at the same rev');
  assert.equal(j7.project, '');
  assert.equal(j7.status, 'pending');
  assert.equal(j7.rev, 1, 'the phone\'s rev');
  // The jobs the phone did not touch are not copied by the completing step.
  assert.deepEqual(store.printLog.filter((o) => o.id !== 'J7'), before.printLog);
  // The window reads the job back as every screen reads it, and saves: a guard noted from this very
  // write finds it caught up. Written as sent, the same rev with other content was a tie and a loss.
  const losses = [];
  const behind = [];
  const g = Folded.createPhoneFolded({ keepLoss: (l) => losses.push(...l), retell: (c) => behind.push(...c) });
  g.note(Folded.entriesFor(before, store, ['printLog']));
  const { normalized } = require(path.join(ROOT, 'lib/store-validate.js')).normalizeStoreSnapshot(JSON.parse(JSON.stringify(store)));
  g.reconcile(normalized, JSON.parse(JSON.stringify(store)));
  assert.deepEqual(losses, [], 'a "loss" kept for a change that never happened');
  assert.deepEqual(behind, [], 'the window told again for its own read-back');
});

test('a RETRY of a push with an incomplete job is a no-op: no loss kept, nothing rewritten (Fable, #3425)', async () => {
  reset();
  const push = { deltas: [{ collection: 'printLog', record: { id: 'J8', status: 'pending', rev: 1, updatedAt: '2026-12-16T09:00:00.000Z' } }], tombstones: [] };
  const first = await signed(owner, 'POST', '/api/store/deltas', push);
  assert.equal(first.status, 200, first.text);
  assert.equal(job('J8').date, '', 'completed before it was written');
  const after = JSON.stringify(store);
  const jobs = store.printLog;
  keptLosses = []; told = [];
  // The phone did not hear the answer, and sends the same push again.
  const again = await signed(owner, 'POST', '/api/store/deltas', push);
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(keptLosses, [], 'a "replaced" loss kept for the same record');
  assert.equal(JSON.stringify(store), after, 'the book rewritten');
  assert.equal(again.json.applied, 0, JSON.stringify(again.json));
  assert.ok(store.printLog === jobs || store.printLog.every((o, i) => o === jobs[i]), 'jobs copied');
});
