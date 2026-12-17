'use strict';
(function (global) {

/**
 * IDEMPOTENCY-KEY ON THE LAN API'S CREATE ROUTES (Dev Hub, Nov 30, for the
 * iPhone lane's PR B; agreed with the Mac lane). The Mac's LanServer.swift
 * keeps its own store, with the same rules, and takes scopeOf and keyOf from
 * THIS file once it bundles it (#2823); until then its scope is the older
 * device-or-'pin' one, with no token or route in the key. A phone that retries a create after a timeout, or a
 * second tap while the first is still saving, must not make a second job,
 * spool, waste entry or expense.
 *
 *   Routes      POST /api/orders, /api/inventory, /api/waste, /api/expense
 *               (and their /v1 aliases); and since Dec 3 ANY write method on
 *               the keyed actions (KEYED_ACTIONS: a job's PATCH, payment,
 *               shared, ship, shipped, printed-outside, edit, revise; a
 *               waiting-list take; printer care; suppliers). No header: as before.
 *   Key         `Idempotency-Key`, 1–64 of [A-Za-z0-9-]; else 400
 *               { error: 'bad_idempotency_key' } and nothing is written.
 *   Scope       `device:<deviceId>` when the request's device signature
 *               verified; else `token:<tokenId>` for an API-token caller (the
 *               token record's id, lanApi.apiTokens[].id); else 'pin' (the
 *               shop itself). Asked AFTER auth and the role check, so a refused
 *               request stores nothing. (Two integrations each with its own
 *               token no longer share one bucket: review, Dec 1.)
 *   Key id      keyOf(method, path, key): "POST /api/orders <key>", the path in
 *               its /api form (the /v1 alias mapped), no query: one key on two
 *               routes is two keys.
 *   Fingerprint SHA-256 of the raw body bytes, as received.
 *   First use   the route runs; its status and body are kept, unless the
 *               status is 5xx or the answer never finished (a retry then
 *               runs again).
 *   Repeat      same fingerprint: the kept status and body, byte for byte,
 *               with `Idempotency-Replayed: true`; nothing is created.
 *               Different fingerprint: 422 { error: 'idempotency_key_reused' }.
 *               Still running: 409 { error: 'idempotency_in_flight' },
 *               Retry-After: 1.
 *   Kept        10 minutes from when the first answer finished; in memory
 *               (a restart forgets); at most 2000, the oldest dropped first.
 *   Money       (Dec 4, #2975 read) a write that ADDS money each time it runs
 *               (MONEY_ACTIONS: a new job, a job's payment, a new expense) is kept 48 h,
 *               not 10 minutes: a phone that lost a payment's answer and
 *               retries after an app restart, 11 minutes on, ran it again. Its
 *               own pool of at most 500, the oldest finished dropped first, so
 *               a busy hour of ordinary keys cannot push a payment's key out,
 *               nor a run of payments the ordinary ones. keptFor(method, path).
 *   In flight   until the route ANSWERS, even when the phone has dropped the
 *               connection meanwhile (correctness review, Dec 1: abandoning it
 *               on the socket's close let the phone's retry run the create
 *               again while the first write was still landing: two jobs). The
 *               route's own answer, given after the close, is what a retry is
 *               replayed. One that has not answered in IN_FLIGHT_MS (2 min) is
 *               taken as abandoned: the next use runs again.
 *
 * Pure apart from the clock, which is injectable.
 */

const KEY_RE = /^[A-Za-z0-9-]{1,64}$/;
const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 2000;
const IN_FLIGHT_MS = 2 * 60 * 1000;
const MONEY_TTL_MS = 48 * 60 * 60 * 1000;
const MONEY_MAX = 500;
const ROUTES = Object.freeze(['/api/orders', '/api/inventory', '/api/waste', '/api/expense']);

/**
 * The writes that add money each time they run: their keys are kept
 * MONEY_TTL_MS. A new job is among them (Dev Hub, Dec 4): a create retried
 * after 10 minutes made a second job, which is money owed twice on paper even
 * when no deposit came with it (the LAN create takes none today).
 */
const MONEY_ACTIONS = Object.freeze([
  /^\/api\/orders$/,
  /^\/api\/orders\/[^/]+\/payment$/,
  // A copy takes an invoice number and adds a receivable: a retry after a restart replays it.
  /^\/api\/orders\/[^/]+\/duplicate$/,
  // A failed QC books waste and takes grams off the shelf: a retry after a restart would take them twice.
  /^\/api\/orders\/[^/]+\/qc-fail$/,
  /^\/api\/expense$/,
]);

/** Whether a write's key is a money key (the /v1 alias already mapped to /api). */
function isMoney(method, pathname) {
  return WRITES_SET.has(String(method || '').toUpperCase()) && typeof pathname === 'string'
    && MONEY_ACTIONS.some((re) => re.test(pathname));
}

/** How long a key for this write is kept after its answer, in ms. */
function keptFor(method, pathname) {
  return isMoney(method, pathname) ? MONEY_TTL_MS : TTL_MS;
}

/** Whether `key` (a header value) is a key this server accepts. */
function validKey(key) {
  return typeof key === 'string' && KEY_RE.test(key);
}

/**
 * The manager phone's routes and the job writes a phone keys (Dec 3,
 * manager-routes-contract.md): ANY write method, not only POST. A payment
 * whose answer was lost and is sent again is not naturally a no-op the way a
 * create's duplicate is caught or a status move to the same status is, so the
 * key covers it. `PATCH /api/orders/:id` is here because the phone already
 * sends a key on it. One segment for each `:id`, never empty.
 */
const WRITES = Object.freeze(['POST', 'PATCH', 'PUT', 'DELETE']);
const WRITES_SET = new Set(WRITES);
const KEYED_ACTIONS = Object.freeze([
  /^\/api\/orders\/[^/]+$/,
  /^\/api\/orders\/[^/]+\/(payment|shared|ship|shipped|delivered|qc-fail|printed-outside|edit|revise|duplicate)$/,
  /^\/api\/waiting-list\/[^/]+\/take$/,
  /^\/api\/machines\/care\/[^/]+\/(done|defer)$/,
  /^\/api\/suppliers$/,
]);

/** Whether a request is one this rule applies to (the /v1 alias already mapped to /api). */
function applies(method, pathname) {
  if (method === 'POST' && ROUTES.indexOf(pathname) >= 0) return true;
  if (WRITES.indexOf(String(method || '').toUpperCase()) < 0 || typeof pathname !== 'string') return false;
  return KEYED_ACTIONS.some((re) => re.test(pathname));
}

/** The scope a key lives in: the signed device, else the API token, else the PIN. */
function scopeOf(device, tokenId) {
  if (device && device.ok === true && typeof device.deviceId === 'string' && device.deviceId) return 'device:' + device.deviceId;
  if (typeof tokenId === 'string' && tokenId) return 'token:' + tokenId;
  return 'pin';
}

/** The id a key is kept under within its scope: the method and the route are part of it. */
function keyOf(method, path, key) {
  return String(method || '').toUpperCase() + ' ' + String(path || '') + ' ' + String(key || '');
}

/**
 * An in-memory store. `begin` before the route runs; `finish` with what it
 * answered; `abort` when it answered 5xx or never finished.
 *
 *   begin(scope, key, fingerprint) →
 *     { state: 'new' }                          run the route
 *     { state: 'replay', status, body }         answer this, run nothing
 *     { state: 'mismatch' }                     422
 *     { state: 'in-flight' }                    409
 */
function createStore(opts) {
  const o = opts || {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const ttl = Number.isFinite(o.ttlMs) ? o.ttlMs : TTL_MS;
  const max = Number.isFinite(o.max) ? o.max : MAX_ENTRIES;
  const inFlightMs = Number.isFinite(o.inFlightMs) ? o.inFlightMs : IN_FLIGHT_MS;
  const moneyTtl = Number.isFinite(o.moneyTtlMs) ? o.moneyTtlMs : MONEY_TTL_MS;
  const moneyMax = Number.isFinite(o.moneyMax) ? o.moneyMax : MONEY_MAX;
  const map = new Map();   // insertion order = age
  const id = (scope, key) => scope + '\n' + key;
  // `key` is keyOf's "METHOD path key": a money write's is kept longer, apart.
  const moneyKey = (key) => {
    const parts = String(key).split(' ');
    return parts.length >= 3 && isMoney(parts[0], parts[1]);
  };

  function sweep() {
    const t = now();
    for (const [k, e] of map) {
      if (e.done ? e.expiresAt <= t : t - e.startedAt >= inFlightMs) map.delete(k);   // expired, or abandoned
    }
    // Each pool over its cap: the oldest FINISHED entry of THAT pool goes
    // first; one still running is never dropped.
    for (const [money, cap] of [[false, max], [true, moneyMax]]) {
      let count = 0;
      for (const e of map.values()) if (!!e.money === money) count++;
      for (const [k, e] of map) {
        if (count <= cap) break;
        if (e.done && !!e.money === money) { map.delete(k); count--; }
      }
    }
  }

  function begin(scope, key, fingerprint) {
    sweep();
    const k = id(scope, key);
    const e = map.get(k);
    if (!e) {
      map.set(k, { fingerprint, done: false, startedAt: now(), money: moneyKey(key) });
      return { state: 'new' };
    }
    if (e.fingerprint !== fingerprint) return { state: 'mismatch' };
    if (!e.done) return { state: 'in-flight' };
    return { state: 'replay', status: e.status, body: e.body };
  }

  function finish(scope, key, status, body) {
    const k = id(scope, key);
    const e = map.get(k);
    if (!e || e.done) return;
    if (!(Number.isInteger(status) && status >= 200 && status < 500)) { map.delete(k); return; }
    e.done = true;
    e.status = status;
    e.body = body == null ? '' : String(body);
    e.expiresAt = now() + (e.money ? moneyTtl : ttl);
    // re-inserted so the map's order is the order answers finished in
    map.delete(k);
    map.set(k, e);
    sweep();
  }

  function abort(scope, key) {
    const k = id(scope, key);
    const e = map.get(k);
    if (e && !e.done) map.delete(k);
  }

  return { begin, finish, abort, size: () => map.size };
}

const api = { KEY_RE, TTL_MS, MAX_ENTRIES, IN_FLIGHT_MS, MONEY_TTL_MS, MONEY_MAX, ROUTES, WRITES, KEYED_ACTIONS,
  MONEY_ACTIONS, validKey, applies, scopeOf, keyOf, isMoney, keptFor, createStore };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (global) global.KhaytLanIdempotency = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
