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

// ── over HTTP, on the real server ──

const { registerLanServer } = require(path.join(ROOT, 'lib/lan-server.js'));
const PORT = 3963;
const PIN = '43218765';
const BASE = `http://127.0.0.1:${PORT}`;
const handlers = new Map();
const noop = () => {};
let store;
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
    updateStoreOnDisk: async (fn) => { store = fn(store); return store; },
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
