'use strict';
/**
 * Idempotency-Key on the LAN API's create routes (lib/lan-idempotency.js;
 * docs/LAN_API.md). A phone's retry, or a second tap while the first is
 * still saving, must not create twice. The key/scope vectors are
 * test/fixtures/lan-idempotency-vectors.json, which the Mac's LanServer
 * mirror reads too.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const I = require(path.join(ROOT, 'lib/lan-idempotency.js'));
const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/lan-idempotency-vectors.json'), 'utf8'));

// ── the rule ──

test('validKey and scopeOf: the shared vectors', () => {
  for (const v of V.validKey) assert.equal(I.validKey(v.key), v.valid, JSON.stringify(v.key));
  for (const v of V.scopeOf) assert.equal(I.scopeOf(v.device), v.scope, JSON.stringify(v.device));
});

test('applies: the four create routes, POST only', () => {
  for (const p of ['/api/orders', '/api/inventory', '/api/waste', '/api/expense']) {
    assert.equal(I.applies('POST', p), true, p);
    assert.equal(I.applies('GET', p), false, p);
  }
  assert.equal(I.applies('POST', '/api/quote'), false);
  assert.equal(I.applies('PATCH', '/api/orders'), false);
});

test('applies: the keyed actions, on ANY write method; never a read, an empty id or another path (Dec 3)', () => {
  const keyed = ['/api/orders/A1', '/api/orders/A1/payment', '/api/orders/A1/shared', '/api/orders/A1/ship',
    '/api/orders/A1/shipped', '/api/orders/A1/printed-outside', '/api/orders/A1/edit', '/api/orders/A1/revise',
    '/api/waiting-list/W1/take', '/api/machines/care/T1/done', '/api/machines/care/T1/defer', '/api/suppliers'];
  for (const p of keyed) {
    for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) assert.equal(I.applies(m, p), true, `${m} ${p}`);
    for (const m of ['GET', 'HEAD', 'OPTIONS']) assert.equal(I.applies(m, p), false, `${m} ${p}`);
  }
  for (const p of ['/api/orders//payment', '/api/orders/A1/approve', '/api/orders/A1/payment/x', '/api/waiting-list/W1',
    '/api/machines/care/T1/other', '/api/machines/care//done', '/api/supplier', '/api/orders/A1/quote-url']) {
    assert.equal(I.applies('POST', p), false, p);
  }
  // The method is in the key: a PATCH and a POST with one key are two entries.
  assert.notEqual(I.keyOf('PATCH', '/api/orders/A1', 'k'), I.keyOf('POST', '/api/orders/A1', 'k'));
});

test('a payment sent again with its key and another amount is refused, never replayed as the first', () => {
  const s = I.createStore({ now: () => 1000 });
  const key = I.keyOf('POST', '/api/orders/A1/payment', 'pay-1');
  assert.equal(s.begin('device:d', key, 'sha-of-70').state, 'new');
  s.finish('device:d', key, 200, '{"ok":true}');
  assert.equal(s.begin('device:d', key, 'sha-of-70').state, 'replay');
  assert.equal(s.begin('device:d', key, 'sha-of-90').state, 'mismatch', 'a different body is refused (422)');
});

test('the store: new, in flight, replay, mismatch; scopes apart; 5xx and abort keep nothing; 10 minutes from the finish', () => {
  let t = 1000;
  const s = I.createStore({ now: () => t });
  assert.deepEqual(s.begin('pin', 'k1', 'h1'), { state: 'new' });
  assert.deepEqual(s.begin('pin', 'k1', 'h1'), { state: 'in-flight' });
  assert.deepEqual(s.begin('pin', 'k1', 'h2'), { state: 'mismatch' });
  assert.deepEqual(s.begin('device:d1', 'k1', 'h1'), { state: 'new' }, 'another scope is another key');
  s.finish('pin', 'k1', 201, '{"id":"A"}');
  assert.deepEqual(s.begin('pin', 'k1', 'h1'), { state: 'replay', status: 201, body: '{"id":"A"}' });
  assert.deepEqual(s.begin('pin', 'k1', 'h2'), { state: 'mismatch' });
  // a 4xx is kept too: the same request gets the same answer
  s.begin('pin', 'k4', 'h'); s.finish('pin', 'k4', 400, '{"error":"project is required"}');
  assert.equal(s.begin('pin', 'k4', 'h').status, 400);
  // a 5xx, or an answer that never finished, keeps nothing: the retry runs
  s.begin('pin', 'k5', 'h'); s.finish('pin', 'k5', 503, 'busy');
  assert.deepEqual(s.begin('pin', 'k5', 'h'), { state: 'new' });
  s.begin('pin', 'k6', 'h'); s.abort('pin', 'k6');
  assert.deepEqual(s.begin('pin', 'k6', 'h'), { state: 'new' });
  s.abort('pin', 'k1');   // after the finish: a no-op
  assert.equal(s.begin('pin', 'k1', 'h1').state, 'replay');
  // one that never answers is taken as abandoned after IN_FLIGHT_MS, and only then
  s.begin('pin', 'k7', 'h');
  t += I.IN_FLIGHT_MS - 1;
  assert.deepEqual(s.begin('pin', 'k7', 'h'), { state: 'in-flight' }, 'still running: never run twice');
  t += 1;
  assert.deepEqual(s.begin('pin', 'k7', 'h'), { state: 'new' }, 'abandoned: the retry runs');
  t -= I.IN_FLIGHT_MS;
  // kept 10 minutes from the finish
  t += I.TTL_MS - 1;
  assert.equal(s.begin('pin', 'k1', 'h1').state, 'replay');
  t += 2;
  assert.deepEqual(s.begin('pin', 'k1', 'h1'), { state: 'new' }, 'expired: a new request');
});

test('the store: at most `max`, the oldest finished dropped first, one in flight never dropped', () => {
  const s = I.createStore({ now: () => 0, max: 3 });
  s.begin('pin', 'running', 'h');                       // never finishes
  for (const k of ['a', 'b', 'c']) { s.begin('pin', k, 'h'); s.finish('pin', k, 201, k); }
  assert.equal(s.size(), 3);
  assert.equal(s.begin('pin', 'running', 'h').state, 'in-flight', 'still there');
  assert.equal(s.begin('pin', 'a', 'h').state, 'new', 'the oldest finished went');
  assert.equal(s.begin('pin', 'c', 'h').state, 'replay');
});

test('money writes: the shared vectors, and keptFor', () => {
  for (const v of V.money) {
    assert.equal(I.isMoney(v.method, v.path), v.money, `${v.method} ${v.path}`);
    assert.equal(I.keptFor(v.method, v.path), v.money ? I.MONEY_TTL_MS : I.TTL_MS);
  }
  assert.equal(I.MONEY_TTL_MS, 48 * 60 * 60 * 1000);
});

test('the store: a payment key is kept 48 h, an ordinary one 10 minutes (#2975 read)', () => {
  let t = 0;
  const s = I.createStore({ now: () => t });
  const pay = I.keyOf('POST', '/api/orders/A1/payment', 'pay-1');
  const exp = I.keyOf('POST', '/api/expense', 'exp-1');
  const job = I.keyOf('POST', '/api/inventory', 'spool-1');
  for (const k of [pay, exp, job]) { s.begin('device:d', k, 'h'); s.finish('device:d', k, 201, k); }
  // 11 minutes on: the payment and the expense replay; an ordinary key (a spool) is gone
  t = 11 * 60 * 1000;
  assert.equal(s.begin('device:d', pay, 'h').state, 'replay', 'a payment retried at 11 minutes ran again');
  assert.equal(s.begin('device:d', exp, 'h').state, 'replay');
  assert.equal(s.begin('device:d', job, 'h').state, 'new');
  t = I.MONEY_TTL_MS - 1;
  assert.equal(s.begin('device:d', pay, 'h').state, 'replay');
  t = I.MONEY_TTL_MS + 1;
  assert.equal(s.begin('device:d', pay, 'h').state, 'new', 'kept past 48 h');
});

test('the store: a new job retried at 11 minutes replays its first answer (Dev Hub, Dec 4)', () => {
  let t = 0;
  const s = I.createStore({ now: () => t });
  const create = I.keyOf('POST', '/api/orders', 'job-1');
  assert.equal(s.begin('device:d', create, 'h').state, 'new');
  s.finish('device:d', create, 201, '{"ok":true,"order":{"id":"J1"}}');
  t = 11 * 60 * 1000;
  assert.deepEqual(s.begin('device:d', create, 'h'),
    { state: 'replay', status: 201, body: '{"ok":true,"order":{"id":"J1"}}' }, 'a second job would be made');
});

test('the store: money keys are their own pool, so ordinary traffic cannot push one out', () => {
  const s = I.createStore({ now: () => 0, max: 3, moneyMax: 2 });
  const pay = (n) => I.keyOf('POST', `/api/orders/J${n}/payment`, `p${n}`);
  s.begin('pin', pay(1), 'h'); s.finish('pin', pay(1), 201, '1');
  for (const k of ['a', 'b', 'c', 'd', 'e']) { s.begin('pin', k, 'h'); s.finish('pin', k, 201, k); }
  assert.equal(s.begin('pin', pay(1), 'h').state, 'replay', 'five ordinary keys evicted a payment');
  assert.equal(s.begin('pin', 'b', 'h').state, 'new', 'the ordinary pool kept more than its cap');
  // and the money pool has its own cap, oldest finished first
  for (const n of [2, 3]) { s.begin('pin', pay(n), 'h'); s.finish('pin', pay(n), 201, String(n)); }
  assert.equal(s.begin('pin', pay(1), 'h').state, 'new', 'the money pool kept more than its cap');
  assert.equal(s.begin('pin', pay(3), 'h').state, 'replay');
});

// ── over HTTP, on the real server ──

const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));
const PORT = 3963;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const handlers = new Map();
const noop = () => {};
let store;
let hold = null;
const freshStore = () => ({ expenses: [], inventory: [], settings: {}, printLog: [], machines: [], clients: [], waitingList: [], wasteLog: [], tombstones: [] });

before(async () => {
  store = freshStore();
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
    // `hold`: a write that waits (a slow disk), so a test can drop the phone mid-write.
    updateStoreOnDisk: async (fn) => { if (hold) await hold; store = fn(store); return store; },
    getLanServerStore: () => store,
    setLanServerStore: (s) => { store = s; },
    getMainWindow: () => null,
    statusPagesDir: path.join(ROOT, 'status-pages'),
    appRoot: ROOT,
    getPrinterStatusCache: () => ({}),
    receiptsDir: () => fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'khayt-idem-')),
  });
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: PIN, bindLan: 'loopback' });
  assert.ok(r && r.ok, `server did not start: ${JSON.stringify(r)}`);
});

after(async () => {
  const stop = handlers.get('hub:stop-lan-server');
  if (stop) await stop(null, {});
});

const post = (route, payload, { key, pin = PIN } = {}) => fetch(`${BASE}${route}`, {
  method: 'POST',
  headers: Object.assign({ 'content-type': 'application/json', 'x-khayt-pin': pin }, key !== undefined ? { 'idempotency-key': key } : {}),
  body: typeof payload === 'string' ? payload : JSON.stringify(payload),
});

test('POST /api/orders twice with one key: ONE job; the repeat replays the first answer byte for byte, marked replayed', async () => {
  store = freshStore();
  const a = await post('/api/orders', { project: 'Bracket kit', client: 'Test client' }, { key: 'take-a-job-0001' });
  const aText = await a.text();
  assert.equal(a.status, 201, aText);
  assert.equal(a.headers.get('idempotency-replayed'), null);
  const b = await post('/api/orders', { project: 'Bracket kit', client: 'Test client' }, { key: 'take-a-job-0001' });
  assert.equal(b.status, 201);
  assert.equal(b.headers.get('idempotency-replayed'), 'true');
  assert.equal(await b.text(), aText, 'the same answer, the same job id');
  assert.equal(store.printLog.length, 1, 'one job');
});

test('the same key with a different body: 422, nothing created', async () => {
  store = freshStore();
  assert.equal((await post('/api/orders', { project: 'One' }, { key: 'k-422' })).status, 201);
  const r = await post('/api/orders', { project: 'Two' }, { key: 'k-422' });
  assert.equal(r.status, 422);
  assert.deepEqual(await r.json(), { error: 'idempotency_key_reused' });
  assert.equal(store.printLog.length, 1);
});

test('a bad key: 400 and nothing written; no key: as before (two posts, two jobs)', async () => {
  store = freshStore();
  const bad = await post('/api/orders', { project: 'X' }, { key: 'has space' });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'bad_idempotency_key' });
  assert.equal(store.printLog.length, 0);
  await post('/api/orders', { project: 'X' });
  await post('/api/orders', { project: 'X' });
  assert.equal(store.printLog.length, 2, 'without the header nothing changes');
});

test('a refused request (wrong PIN) stores nothing: the same key then creates normally', async () => {
  store = freshStore();
  const wrong = await post('/api/orders', { project: 'Y' }, { key: 'k-auth', pin: '00000000' });
  assert.equal(wrong.status, 401);
  const ok = await post('/api/orders', { project: 'Y' }, { key: 'k-auth' });
  assert.equal(ok.status, 201);
  assert.equal(ok.headers.get('idempotency-replayed'), null, 'not a replay of the 401');
  assert.equal(store.printLog.length, 1);
});

test('inventory, waste and expense: a repeat with the key creates once', async () => {
  store = freshStore();
  const spool = { material: 'PLA', color: '#080A0D', weight: 1000, cost: 80 };
  await post('/api/inventory', spool, { key: 'inv-1' });
  const again = await post('/api/inventory', spool, { key: 'inv-1' });
  assert.equal(again.headers.get('idempotency-replayed'), 'true');
  assert.equal(store.inventory.length, 1);
  const waste = { material: 'PLA', weight: 12, reason: 'failed print', deduct: true };
  const w1 = await post('/api/waste', waste, { key: 'waste-1' });
  const w2 = await post('/api/waste', waste, { key: 'waste-1' });
  assert.equal(w1.status, 201, 'the waste entry is made');
  assert.equal(w2.headers.get('idempotency-replayed'), 'true');
  assert.equal(store.wasteLog.length, 1);
  assert.equal(store.inventory[0].weight, 988, 'the spool is charged once, not twice');
  const exp = { amount: 25, category: 'filament', note: 'spool run' };
  await post('/api/expense', exp, { key: 'exp-1' });
  await post('/api/expense', exp, { key: 'exp-1' });
  assert.equal(store.expenses.length, 1);
});

// Correctness review, Dec 1 (Turki's double job): the phone drops the connection while the
// create is still being written, then retries with the same key. ONE job.
test('the phone drops the socket MID-WRITE and retries: 409 in flight while the write lands, then the replay; ONE job', async () => {
  store = freshStore();
  let release;
  hold = new Promise((r) => { release = r; });
  const http = require('node:http');
  const body = JSON.stringify({ project: 'Lamp shade', client: 'Test client' });
  await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method: 'POST', path: '/api/orders', agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-khayt-pin': PIN, 'idempotency-key': 'drop-mid-write-1' } });
    req.on('error', () => resolve());       // the drop, from this side
    req.end(body);
    setTimeout(() => { req.destroy(); resolve(); }, 150);   // the write is waiting on `hold` now
  });
  await new Promise((r) => setTimeout(r, 50));
  // Bounded: before the fix the retry RAN the create again, and its write waits on `hold` too.
  const retry = await fetch(`${BASE}/api/orders`, { method: 'POST', signal: AbortSignal.timeout(2000),
    headers: { 'content-type': 'application/json', 'x-khayt-pin': PIN, 'idempotency-key': 'drop-mid-write-1' },
    body: JSON.stringify({ project: 'Lamp shade', client: 'Test client' }) }).catch((e) => ({ status: 'ran again (no answer: ' + e.name + ')' }));
  assert.equal(retry.status, 409, 'still being written: in flight, NOT run again');
  assert.equal(store.printLog.length, 0);
  release(); hold = null;
  for (let i = 0; i < 50 && store.printLog.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 30));
  const again = await post('/api/orders', { project: 'Lamp shade', client: 'Test client' }, { key: 'drop-mid-write-1' });
  assert.equal(again.status, 201);
  assert.equal(again.headers.get('idempotency-replayed'), 'true', 'the first answer, given after the phone left, is replayed');
  assert.equal(store.printLog.length, 1, 'ONE job');
});
