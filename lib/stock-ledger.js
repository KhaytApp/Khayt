'use strict';
/**
 * The stock ledger's rules (item 14, Phase 0.1): every gram that goes on or
 * off a spool is one append-only, synced, dated record in `stockMoves`, and a
 * spool's remaining figure is WORKED OUT from them, never written.
 *
 * The design is ~/Khayt-proposals/stock-ledger-phased-plan.md, revision 5
 * (four Fable reviews), and the build is stock-ledger-build-plan.md. Section
 * numbers below (§x) are revision 5's. NOTHING CALLS THIS YET: Phase 0 ships
 * the rules, Phase 1 the writers, Phase 2 the readers and the owner's switch.
 *
 * THE RECORD (`stockMoves`)
 *   { id, kind, draws?, setTo?, covers?, after, jobId?, transition?, seq?,
 *     wasteId?, poId?, lineId?, lot?, by, n, localDate, at }
 *   kind     job | waste | waste-undo | receipt | checkpoint | open | legacy
 *   draws    [{ spoolId, dg }]: signed integer DECI-grams, − off the shelf
 *   setTo    { spoolId, dg }: a checkpoint, open or legacy says the spool IS this
 *   covers   [{ id, fp }]: the records a checkpoint already counted (§2.2)
 *   after    { spoolId: id }: the latest checkpoint its writer held (§2.2)
 *   by, n    the writer's install id (UUID) and its counter (§1.3)
 *
 * The spool's synced amount today is `inventory[].weight` (grams left): the
 * field rev 5 calls `remainingWire`.
 *
 * Pure and JavaScriptCore-safe: no Node API, no clock, no I/O. SHA-256 is
 * here, in plain JavaScript, because the rules run in Node, the desktop's
 * window, JavaScriptCore and Khayt Cloud's mobile client alike. The Mac and
 * the iPhone run the Swift twin (KhaytCore `StockLedger`), held to
 * test/fixtures/stock-ledger-vectors.json. Under Node it is `module.exports`;
 * elsewhere the `KhaytStockLedger` global.
 */
(function (root) {

const KINDS = Object.freeze(['job', 'waste', 'waste-undo', 'receipt', 'checkpoint', 'open', 'legacy']);
const CHECKPOINT_KINDS = Object.freeze(['checkpoint', 'open', 'legacy']);
const MAX_DG = 10000000;          // ±1,000 kg, in deci-grams
const COVERS_CAP = 2000;          // §2.2
// The longest id a covers entry may name: the store's SAFE_ID_MAX (lib/store-validate.js), so a
// checkpoint's size is bounded by COVERS_CAP × (COVER_ID_MAX + a 64-hex fingerprint + its JSON), which
// is what the doors' row cap is derived from (markup hardening PR A, #3220 follow-up).
const COVER_ID_MAX = 200;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SEQ = /^[1-9]\d{0,8}$/;
const REV = /^(0|[1-9]\d{0,14})$/;

// ── SHA-256, over the UTF-8 of a string ─────────────────────────────────────

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function utf8(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
      else c = 0xfffd;
    } else if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function sha256Hex(str) {
  const bytes = utf8(str);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 0x100000000), lo = bitLen >>> 0;
  bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
             (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const W = new Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < bytes.length; off += 64) {
    for (let t = 0; t < 16; t++) {
      W[t] = ((bytes[off + 4 * t] << 24) | (bytes[off + 4 * t + 1] << 16) | (bytes[off + 4 * t + 2] << 8) | bytes[off + 4 * t + 3]) >>> 0;
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map((x) => ('00000000' + x.toString(16)).slice(-8)).join('');
}

// ── Canonical JSON and the fingerprint (§2.1) ──────────────────────────────

/** Sorted keys (UTF-16 order), no space, strings as JSON.stringify writes them; integers only. */
function canonical(v) {
  if (v === null) return 'null';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

const given = (x) => x !== undefined && x !== null;

/** What the fingerprint covers: the event's content, never who wrote it or when. */
function content(r) {
  const c = {};
  c.kind = r.kind;
  if (Array.isArray(r.draws)) c.draws = r.draws.map((d) => ({ spoolId: d.spoolId, dg: d.dg }));
  if (given(r.setTo)) c.setTo = { spoolId: r.setTo.spoolId, dg: r.setTo.dg };
  if (Array.isArray(r.covers)) c.covers = r.covers.map((e) => ({ id: e.id, fp: e.fp }));
  for (const k of ['jobId', 'transition', 'seq', 'wasteId', 'poId', 'lineId']) if (given(r[k])) c[k] = r[k];
  return c;
}

const FP = new WeakMap();
/** SHA-256 (lowercase hex) of the canonical content. Defined for valid records. */
function fingerprint(r) {
  if (r && typeof r === 'object' && FP.has(r)) return FP.get(r);
  const fp = sha256Hex(canonical(content(r)));
  if (r && typeof r === 'object') FP.set(r, fp);
  return fp;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);   // UTF-16 code units

/**
 * The winner order for one id (§2.1): smaller fingerprint, then smaller `by`,
 * then smaller `n`, then the smaller canonical `after`. `after` is outside the
 * fingerprint (it says what the writer held, not what happened), so a reused
 * (by, n) with a different `after` would otherwise tie and leave whichever
 * arrived first (#3176 review 2). < 0: a wins.
 */
function order(a, b) {
  return cmp(fingerprint(a), fingerprint(b)) || cmp(String(a.by), String(b.by)) || (a.n - b.n)
    || cmp(canonical(isObj(a.after) ? a.after : {}), canonical(isObj(b.after) ? b.after : {}));
}

// ── Ids (§1.2) ─────────────────────────────────────────────────────────────

const part = (s) => typeof s === 'string' && s.length > 0 && s.indexOf('|') === -1;

/** What an id says, or null. `|`-separated; no part may be empty or hold a `|`. */
function parseId(id) {
  if (typeof id !== 'string') return null;
  const p = id.split('|');
  if (p.some((x) => x.length === 0)) return null;
  switch (p[0]) {
    case 'job':
      if (p.length === 4 && (p[2] === 'finish' || p[2] === 'return') && SEQ.test(p[3])) {
        return { kind: 'job', jobId: p[1], transition: p[2], seq: Number(p[3]) };
      }
      return null;
    case 'waste':
      if (p.length === 2) return { kind: 'waste', wasteId: p[1] };
      if (p.length === 3 && p[2] === 'undo') return { kind: 'waste-undo', wasteId: p[1] };
      return null;
    case 'receipt':
      if (p.length !== 4) return null;
      if (p[1] === 'spool') return { kind: 'receipt', spoolId: p[2], uuid: p[3] };
      return { kind: 'receipt', poId: p[1], lineId: p[2], uuid: p[3] };
    case 'checkpoint':
      return p.length === 3 ? { kind: 'checkpoint', spoolId: p[1], uuid: p[2] } : null;
    case 'open':
      return p.length === 4 && SEQ.test(p[1]) ? { kind: 'open', epochN: Number(p[1]), epochId: p[2], spoolId: p[3] } : null;
    case 'legacy':
      return p.length === 4 && REV.test(p[3]) ? { kind: 'legacy', spoolId: p[1], updatedAt: p[2], rev: Number(p[3]) } : null;
    default:
      return null;
  }
}

const ids = Object.freeze({
  finish: (jobId, seq) => 'job|' + jobId + '|finish|' + seq,
  ret: (jobId, seq) => 'job|' + jobId + '|return|' + seq,
  waste: (wasteId) => 'waste|' + wasteId,
  wasteUndo: (wasteId) => 'waste|' + wasteId + '|undo',
  receipt: (poId, lineId, uuid) => 'receipt|' + poId + '|' + lineId + '|' + uuid,
  spoolReceipt: (spoolId, uuid) => 'receipt|spool|' + spoolId + '|' + uuid,
  checkpoint: (spoolId, uuid) => 'checkpoint|' + spoolId + '|' + uuid,
  open: (epochN, epochId, spoolId) => 'open|' + epochN + '|' + epochId + '|' + spoolId,
  legacy: (spoolId, updatedAt, rev) => 'legacy|' + spoolId + '|' + updatedAt + '|' + rev,
});

// ── Validation, from the record alone (§2.3) ───────────────────────────────

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const dgOk = (x) => Number.isInteger(x) && Math.abs(x) <= MAX_DG;
const drawOk = (d) => isObj(d) && part(d.spoolId) && dgOk(d.dg);
const isDrawKind = (r, p) => p.kind === 'waste' || p.kind === 'receipt' || (p.kind === 'job' && p.transition === 'finish');

/** null when the record is well-formed, else why it isn't. Every receiver drops the same records. */
function validate(r) {
  if (!isObj(r)) return 'not_object';
  const p = parseId(r.id);
  if (!p) return 'bad_id';
  if (r.kind !== p.kind) return 'kind_mismatch';
  if (p.kind === 'job' && (r.jobId !== p.jobId || r.transition !== p.transition || r.seq !== p.seq)) return 'id_fields';
  if ((p.kind === 'waste' || p.kind === 'waste-undo') && r.wasteId !== p.wasteId) return 'id_fields';
  if (p.kind === 'receipt' && p.poId !== undefined && (r.poId !== p.poId || r.lineId !== p.lineId)) return 'id_fields';
  if (p.kind === 'receipt' && p.poId === undefined && (given(r.poId) || given(r.lineId))) return 'id_fields';
  if (isDrawKind(r, p)) {
    if (!Array.isArray(r.draws) || !r.draws.every(drawOk)) return 'bad_draws';
    if (p.kind === 'receipt' && p.spoolId !== undefined && !r.draws.every((d) => d.spoolId === p.spoolId)) return 'bad_draws';
  } else if (given(r.draws) && !(Array.isArray(r.draws) && r.draws.length === 0)) return 'bad_draws';
  if (CHECKPOINT_KINDS.includes(p.kind)) {
    if (!isObj(r.setTo) || !part(r.setTo.spoolId) || !dgOk(r.setTo.dg) || r.setTo.spoolId !== p.spoolId) return 'bad_setTo';
    if (!Array.isArray(r.covers) || r.covers.length > COVERS_CAP
        || !r.covers.every((e) => isObj(e) && typeof e.id === 'string' && e.id.length > 0 && e.id.length <= COVER_ID_MAX && typeof e.fp === 'string' && HEX64.test(e.fp))) return 'bad_covers';
  } else {
    if (given(r.setTo)) return 'bad_setTo';
    if (given(r.covers)) return 'bad_covers';
  }
  if (!isObj(r.after) || !Object.keys(r.after).every((k) => part(k) && typeof r.after[k] === 'string' && r.after[k].length > 0)) return 'bad_after';
  if (typeof r.by !== 'string' || !UUID.test(r.by)) return 'bad_by';
  if (!Number.isSafeInteger(r.n) || r.n < 1) return 'bad_n';
  if (typeof r.at !== 'string' || !ISO.test(r.at)) return 'bad_at';
  if (typeof r.localDate !== 'string' || !DAY.test(r.localDate)) return 'bad_date';
  return null;
}

// ── The book's ledger, folded: one winner per id (§2.1, §3) ─────────────────

const list = (book, key) => (book && Array.isArray(book[key]) ? book[key] : []);

/**
 * null when a `stockSuperseded` stub is well-formed, else why not (Mac audit M3): an object with a
 * non-empty string `id` (its sync key: a stub without one cannot be compared or merged) and a non-empty
 * string `of` (the move it lost). The reader (index) and the doors (doorCheck) use this one rule.
 */
function validateSuperseded(s) {
  if (!isObj(s)) return 'not_object';
  if (typeof s.id !== 'string' || s.id.length === 0) return 'bad_id';
  if (typeof s.of !== 'string' || s.of.length === 0) return 'bad_of';
  return null;
}

// ── The doors (Mac audit M3): what a write from ANOTHER device may add ─────
//
// A phone's LAN write (the Mac's /api/store deltas) and the cloud inbox merge carry stock rows into
// this book. Each row is judged by the record rules above (validate, validateSuperseded); a row that
// fails is refused and NAMED, never kept. A device's own book on load is NOT judged here: it stays
// carried whole (Phase 0.2), so no device forgets rows another kept.
// Caps, for what one write may be: DOOR_MAX_ROWS ledger rows per collection and DOOR_ROW_BYTES of JSON
// (UTF-8) per row.
//   A LAN write (mode 'refuse', the default): over a cap the whole write is refused (the Mac answers
//   413 {reason: 'ledger-too-large', collection}), never trimmed. The phone sends it again smaller.
//   The cloud pull (mode 'quarantine'): the server's WHOLE book every round, and ledger tombstones are
//   ignored, so a refusal there would refuse every round for ever (#3220 review). An oversized row is
//   skipped and named like an invalid one (reason 'too_large'); there is no row count.
// DOOR_ROW_BYTES is derived from COVERS_CAP so a checkpoint the writers can make never reaches it: 512
// bytes per covered entry (a 64-hex fingerprint, an id of up to ~400 characters and the JSON around
// them), which a 2,000-entry checkpoint of UUID-length ids (269,106 bytes) is far inside.
const DOOR_MAX_ROWS = 50000;
const DOOR_ROW_BYTES = COVERS_CAP * 512;   // 1,024,000
const LEDGER = Object.freeze(['stockMoves', 'stockSuperseded']);

/** The UTF-8 length of a JSON value, without TextEncoder (JavaScriptCore-safe). */
function jsonBytes(v) {
  let s;
  try { s = JSON.stringify(v); } catch (e) { return Infinity; }
  if (typeof s !== 'string') return 0;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/**
 * Judge the ledger rows of one incoming write. `deltas`: [{ collection, record }] (other collections
 * pass untouched). opts.mode: 'refuse' (a LAN write, the default) or 'quarantine' (the cloud pull).
 * opts.maxRows: the per-collection count cap in 'refuse' (default DOOR_MAX_ROWS); 'quarantine' has none.
 * Returns { ok: true, deltas, ledgerRefused: [{ collection, id, reason }] } with the refused rows taken
 * out (id null when the row has none), or, in 'refuse' only, { ok: false, status: 413, body: { reason:
 * 'ledger-too-large', collection } } when a cap is passed: nothing of the write is to be applied.
 */
function doorCheck(deltas, opts) {
  const o = opts || {};
  const quarantine = o.mode === 'quarantine';
  const maxRows = quarantine ? null : (Number.isInteger(o.maxRows) && o.maxRows > 0 ? o.maxRows : DOOR_MAX_ROWS);
  const list0 = Array.isArray(deltas) ? deltas : [];
  const counts = { stockMoves: 0, stockSuperseded: 0 };
  for (const d of list0) if (d && LEDGER.includes(d.collection)) counts[d.collection] += 1;
  for (const c of LEDGER) if (maxRows !== null && counts[c] > maxRows) return { ok: false, status: 413, body: { reason: 'ledger-too-large', collection: c } };
  const kept = [];
  const ledgerRefused = [];
  for (const d of list0) {
    if (!d || !LEDGER.includes(d.collection)) { kept.push(d); continue; }
    const r = d.record;
    const big = jsonBytes(r) > DOOR_ROW_BYTES;
    if (big && !quarantine) return { ok: false, status: 413, body: { reason: 'ledger-too-large', collection: d.collection } };
    const why = big ? 'too_large' : d.collection === 'stockMoves' ? validate(r) : validateSuperseded(r);
    if (why) { ledgerRefused.push({ collection: d.collection, id: isObj(r) && typeof r.id === 'string' ? r.id : null, reason: why }); continue; }
    kept.push(d);
  }
  return { ok: true, deltas: kept, ledgerRefused };
}

/** Winners by id, stubs by the id they lost, and what was dropped. */
function index(book) {
  const winners = new Map();
  const dropped = [];
  const stubs = new Map();
  for (const s of list(book, 'stockSuperseded')) {
    if (validateSuperseded(s)) continue;
    if (!stubs.has(s.of)) stubs.set(s.of, []);
    stubs.get(s.of).push(s);
  }
  for (const r of list(book, 'stockMoves')) {
    const why = validate(r);
    if (why) { dropped.push({ id: isObj(r) && typeof r.id === 'string' ? r.id : null, reason: why }); continue; }
    const have = winners.get(r.id);
    if (!have || order(r, have) < 0) winners.set(r.id, r);
  }
  return { winners, stubs, dropped };
}

const stubOf = (r) => ({ id: r.id + '|' + r.by + '|' + r.n, of: r.id, by: r.by, n: r.n, fp: fingerprint(r) });
/** The same record: nothing that the winner order reads differs. */
const same = (a, b) => order(a, b) === 0;

/**
 * Fold `incoming` records into the book's ledger: every id keeps its §2.1
 * winner, and every loser leaves a permanent stub in `stockSuperseded`. An
 * invalid record is dropped (and named). Returns the new collections; the
 * book is not touched.
 */
function fold(book, incoming) {
  const moves = list(book, 'stockMoves').slice();
  const superseded = list(book, 'stockSuperseded').slice();
  const stubIds = new Set(superseded.filter(isObj).map((s) => s.id));
  const at = new Map();
  const dropped = [];
  moves.forEach((r, i) => { if (!validate(r)) { const j = at.get(r.id); if (j === undefined || order(r, moves[j]) < 0) at.set(r.id, i); } });
  let changed = false;
  const lose = (r) => { const s = stubOf(r); if (!stubIds.has(s.id)) { stubIds.add(s.id); superseded.push(s); changed = true; } };
  for (const r of Array.isArray(incoming) ? incoming : []) {
    const why = validate(r);
    if (why) { dropped.push({ id: isObj(r) && typeof r.id === 'string' ? r.id : null, reason: why }); continue; }
    const i = at.get(r.id);
    if (i === undefined) { at.set(r.id, moves.length); moves.push(r); changed = true; continue; }
    const have = moves[i];
    if (same(r, have)) continue;
    if (order(r, have) < 0) { lose(have); moves[i] = r; changed = true; } else lose(r);
  }
  return { stockMoves: moves, stockSuperseded: superseded, dropped, changed };
}

// ── What a record does to one spool ────────────────────────────────────────

const isCheckpointKind = (r) => CHECKPOINT_KINDS.includes(r.kind);
const sumOn = (r, s) => (Array.isArray(r.draws) ? r.draws.reduce((t, d) => t + (d.spoolId === s ? d.dg : 0), 0) : 0);

/** The id whose winner a return or an undo negates, or null. */
function targetId(r) {
  if (r.kind === 'job' && r.transition === 'return') return ids.finish(r.jobId, r.seq);
  if (r.kind === 'waste-undo') return ids.waste(r.wasteId);
  return null;
}

function touches(r, s, idx) {
  if (isCheckpointKind(r)) return r.setTo.spoolId === s;
  const t = targetId(r);
  if (t) { const w = idx.winners.get(t); return !!w && w.draws.some((d) => d.spoolId === s); }
  return r.draws.some((d) => d.spoolId === s);
}

/** Deci-grams this record moves on spool `s` (a return negates whichever record wins its finish). */
function effect(r, s, idx) {
  if (isCheckpointKind(r)) return 0;
  const t = targetId(r);
  if (t) { const w = idx.winners.get(t); return w ? -sumOn(w, s) : 0; }
  return sumOn(r, s);
}

/**
 * The epoch whose `open` records count: ONLY the capability's (§4.1), never
 * worked out from the records. A record can name any epoch, so a guessed one
 * (`open|999999999|z|S`) would otherwise outrank the real switch-on and blank
 * every other spool (#3176 review 5). No capability, no opens.
 */
function winningEpoch(opts) {
  if (opts && isObj(opts.epoch) && Number.isSafeInteger(opts.epoch.epochN) && opts.epoch.epochN >= 1
      && part(opts.epoch.epochId)) {
    return { epochN: opts.epoch.epochN, epochId: opts.epoch.epochId };
  }
  return null;
}

function isCheckpointFor(r, s, epoch) {
  if (!isCheckpointKind(r) || r.setTo.spoolId !== s) return false;
  if (r.kind !== 'open') return true;
  const p = parseId(r.id);
  return !!epoch && p.epochN === epoch.epochN && p.epochId === epoch.epochId;
}

/** A covers entry counts only when its fp matches the record held under that id, or a stub of it (§2.2). */
function coverHolds(e, idx) {
  const w = idx.winners.get(e.id);
  if (w && fingerprint(w) === e.fp) return true;
  return (idx.stubs.get(e.id) || []).some((s) => s.fp === e.fp);
}
const covers = (cp, id, idx) => Array.isArray(cp.covers) && cp.covers.some((e) => e.id === id && coverHolds(e, idx));

/** Checkpoint `c` is before `w` on spool `s`: `w` names it in `after`, or covers it (§2.2). */
const before = (c, w, s, idx) => (isObj(w.after) && w.after[s] === c.id) || covers(w, c.id, idx);

/**
 * Everything about one spool: the latest checkpoint L, the frontier (the
 * checkpoints nothing follows; more than one is a concurrent weigh-in), L's
 * ANCESTORS (every checkpoint L follows, directly or through another), the
 * records that count after L, and what is left, in deci-grams.
 *
 * COVERAGE IS CARRIED THROUGH THE ANCESTORS (#3176 review 1, rev 5 §2.2 as
 * amended): a weigh-in covers only the tail since the checkpoint it followed,
 * so a record an EARLIER weigh-in already counted is covered by that one.
 * Reading only L's own list counted it again (finish 19.7 → weigh 150.5 →
 * weigh 22.5 read 2.8). A partial book must therefore hold L's ancestors:
 * `keepFor` says what.
 */
function spoolState(book, s, opts, idxIn) {
  const idx = idxIn || index(book);
  const epoch = winningEpoch(opts);
  const all = Array.from(idx.winners.values());
  const cps = all.filter((r) => isCheckpointFor(r, s, epoch));
  let frontier = cps.filter((c) => !cps.some((w) => w !== c && before(c, w, s, idx)));
  if (frontier.length === 0 && cps.length) frontier = cps.slice();   // a cycle (forged): the winner order still picks one
  frontier.sort(order);
  const L = frontier.length ? frontier[0] : null;
  const later = new Set();
  const ancestors = [];
  if (L) {
    later.add(L.id);
    for (const x of cps) if (x !== L && before(L, x, s, idx)) later.add(x.id);
    const seen = new Set([L.id]);
    const queue = [L];
    while (queue.length) {
      const w = queue.shift();
      // The walk passes THROUGH an open of another epoch (#3176 re-check 1): it is kept out of the
      // frontier, but what it covered stays covered. Stopping there counted the open's history again.
      for (const c of all) {
        if (!isCheckpointKind(c) || !isObj(c.setTo) || c.setTo.spoolId !== s) continue;
        if (seen.has(c.id) || !before(c, w, s, idx)) continue;
        seen.add(c.id); ancestors.push(c); queue.push(c);
      }
    }
    ancestors.sort((a, b) => cmp(a.id, b.id));
  }
  const coverers = L ? [L].concat(ancestors) : [];
  const counted = all.filter((r) => !isCheckpointKind(r) && touches(r, s, idx)
    && (!L || (isObj(r.after) && later.has(r.after[s])) || !coverers.some((c) => covers(c, r.id, idx))));
  const dg = (L ? L.setTo.dg : 0) + counted.reduce((t, r) => t + effect(r, s, idx), 0);
  return { spoolId: s, dg, latest: L, frontier, ancestors, counted, epoch };
}

/**
 * What a PARTIAL book (a phone's) must hold for spool `s` to read exactly as
 * the whole book does: the latest checkpoint, its ancestors (whose covers say
 * what is already counted), every record that counts after it, and the
 * finish or waste each counted return or undo negates. Sorted ids.
 *
 * Move ids only: the slice must ALSO carry the book's whole `stockSuperseded`
 * (#3176 re-check 2). A cover matches a loser's stub as well as a winner, so
 * a slice without the stubs reads differently (39-45 of 18,000 fuzzed cases).
 * Stubs are small and append-only; send them all.
 */
function keepFor(book, s, opts) {
  const idx = index(book);
  const st = spoolState(book, s, opts, idx);
  const ids = new Set();
  if (st.latest) ids.add(st.latest.id);
  for (const a of st.ancestors) ids.add(a.id);
  for (const r of st.counted) {
    ids.add(r.id);
    const t = targetId(r);
    if (t && idx.winners.has(t)) ids.add(t);
  }
  return Array.from(ids).sort(cmp);
}

/** What is left on spool `s`, in deci-grams. Below zero is allowed: only the screen clamps (§1.1). */
function remaining(book, s, opts) { return spoolState(book, s, opts).dg; }

// ── Writers: each returns { record } or { record: null, reason } ───────────

/**
 * Grams to deci-grams, half away from zero (Dev Hub, Dec 9: as the display
 * rounds). Only a real, finite NUMBER is an amount: no `Number()` coercion,
 * which reads " " and null as 0 g (#3176 review 9). null otherwise.
 */
function toDg(grams) {
  if (typeof grams !== 'number' || !Number.isFinite(grams)) return null;
  const r = Math.floor(Math.abs(grams) * 10 + 0.5 + 1e-9);
  return r === 0 ? 0 : (grams < 0 ? -r : r);
}

function base(ctx) {
  return { by: ctx.by, n: ctx.n, localDate: ctx.localDate, at: ctx.at };
}

/** Every writer validates what it is about to return (#3176 review 4): never a record its own rule would drop. */
function checked(record) {
  const why = validate(record);
  return why ? { record: null, reason: why } : { record };
}

/** Merge a writer's draws per spool, drop zeros, sort by spool id. `sign`: −1 off the shelf, +1 on. */
function draws(input, sign) {
  const by = new Map();
  for (const d of Array.isArray(input) ? input : []) {
    if (!isObj(d) || !part(d.spoolId)) return null;
    const dg = toDg(d.grams);
    if (dg === null || dg < 0) return null;
    by.set(d.spoolId, (by.get(d.spoolId) || 0) + sign * dg);
  }
  return Array.from(by.entries()).filter(([, dg]) => dg !== 0).sort((a, b) => cmp(a[0], b[0]))
    .map(([spoolId, dg]) => ({ spoolId, dg }));
}

/** `after`: the latest checkpoint this writer holds for each spool it touches. */
function afterFor(book, spoolIds, opts, idx) {
  const out = {};
  for (const s of spoolIds.slice().sort(cmp)) {
    const st = spoolState(book, s, opts, idx);
    if (st.latest) out[s] = st.latest.id;
  }
  return out;
}

function finishes(idx, jobId) {
  const finished = new Set(), returned = new Set();
  for (const r of idx.winners.values()) {
    if (r.kind !== 'job' || r.jobId !== jobId) continue;
    (r.transition === 'finish' ? finished : returned).add(r.seq);
  }
  return { finished, returned };
}

/**
 * A job's finish (§1.1): one record holding every spool it drew from. A no-op
 * while an unreturned finish of this job is held, so a device with a stale
 * job row can't write a second one. `seq` = 1 + the HIGHEST seq of this job
 * held, finish or return: a device holding only `return|2` writes `finish|3`,
 * never a `finish|2` that the held return would negate (#3176 review 3).
 * `input`: { jobId, draws: [{ spoolId, grams }] }, grams taken OFF (≥ 0).
 */
function jobFinish(book, input, ctx, opts) {
  const idx = index(book);
  if (!isObj(input) || !part(input.jobId)) return { record: null, reason: 'bad_input' };
  const { finished, returned } = finishes(idx, input.jobId);
  if ([...finished].some((q) => !returned.has(q))) return { record: null, reason: 'already_finished' };
  const d = draws(input.draws, -1);
  if (!d) return { record: null, reason: 'bad_draws' };
  const seq = Math.max(0, ...finished, ...returned) + 1;
  return checked(Object.assign({ id: ids.finish(input.jobId, seq), kind: 'job', jobId: input.jobId, transition: 'finish', seq,
    draws: d, after: afterFor(book, d.map((x) => x.spoolId), opts, idx) }, base(ctx)));
}

/** A job moved back from finished: returns the latest unreturned finish, negated at read time. */
function jobReturn(book, jobId, ctx, opts) {
  const idx = index(book);
  if (!part(jobId)) return { record: null, reason: 'bad_input' };
  const { finished, returned } = finishes(idx, jobId);
  const open = [...finished].filter((q) => !returned.has(q)).sort((a, b) => b - a);
  if (!open.length) return { record: null, reason: 'not_finished' };
  const seq = open[0];
  const target = idx.winners.get(ids.finish(jobId, seq));
  const record = Object.assign({ id: ids.ret(jobId, seq), kind: 'job', jobId, transition: 'return', seq,
    after: afterFor(book, target.draws.map((x) => x.spoolId), opts, idx) }, base(ctx));
  return checked(record);
}

/** Waste logged against spools: `input` { wasteId, draws: [{ spoolId, grams }] }. */
function waste(book, input, ctx, opts) {
  const idx = index(book);
  if (!isObj(input) || !part(input.wasteId)) return { record: null, reason: 'bad_input' };
  if (idx.winners.has(ids.waste(input.wasteId))) return { record: null, reason: 'already_logged' };
  const d = draws(input.draws, -1);
  if (!d) return { record: null, reason: 'bad_draws' };
  const record = Object.assign({ id: ids.waste(input.wasteId), kind: 'waste', wasteId: input.wasteId, draws: d,
    after: afterFor(book, d.map((x) => x.spoolId), opts, idx) }, base(ctx));
  return checked(record);
}

/** A waste entry deleted: its grams go back on (negates whichever record wins the waste id). */
function wasteUndo(book, wasteId, ctx, opts) {
  const idx = index(book);
  if (!part(wasteId)) return { record: null, reason: 'bad_input' };
  const target = idx.winners.get(ids.waste(wasteId));
  if (!target) return { record: null, reason: 'no_waste' };
  if (idx.winners.has(ids.wasteUndo(wasteId))) return { record: null, reason: 'already_undone' };
  const record = Object.assign({ id: ids.wasteUndo(wasteId), kind: 'waste-undo', wasteId,
    after: afterFor(book, target.draws.map((x) => x.spoolId), opts, idx) }, base(ctx));
  return checked(record);
}

/** One delivery on a purchase-order line: `input` { poId, lineId, uuid, draws: [{ spoolId, grams }] }, grams put ON. */
function receipt(book, input, ctx, opts) {
  const idx = index(book);
  if (!isObj(input) || !part(input.poId) || input.poId === 'spool' || !part(input.lineId) || !part(input.uuid)) {
    return { record: null, reason: 'bad_input' };
  }
  const d = draws(input.draws, 1);
  if (!d) return { record: null, reason: 'bad_draws' };
  const record = Object.assign({ id: ids.receipt(input.poId, input.lineId, input.uuid), kind: 'receipt',
    poId: input.poId, lineId: input.lineId, draws: d, after: afterFor(book, d.map((x) => x.spoolId), opts, idx) }, base(ctx));
  if (given(input.lot)) record.lot = String(input.lot);
  return checked(record);
}

/** A spool created with an amount: `input` { spoolId, uuid, grams }. */
function spoolReceipt(book, input, ctx, opts) {
  const idx = index(book);
  if (!isObj(input) || !part(input.spoolId) || !part(input.uuid)) return { record: null, reason: 'bad_input' };
  const d = draws([{ spoolId: input.spoolId, grams: input.grams }], 1);
  if (!d) return { record: null, reason: 'bad_draws' };
  const record = Object.assign({ id: ids.spoolReceipt(input.spoolId, input.uuid), kind: 'receipt', draws: d,
    after: afterFor(book, [input.spoolId], opts, idx) }, base(ctx));
  return checked(record);
}

const coverEntry = (r) => ({ id: r.id, fp: fingerprint(r) });
const byId = (a, b) => cmp(a.id, b.id);

/**
 * A weigh-in or a correction: the spool IS `grams` (§2.2). It covers every
 * record that counts after the latest checkpoint, and every frontier
 * checkpoint, so it follows them all. `input` { spoolId, grams, uuid }.
 */
function checkpoint(book, input, ctx, opts) {
  const idx = index(book);
  if (!isObj(input) || !part(input.spoolId) || !part(input.uuid)) return { record: null, reason: 'bad_input' };
  const dg = toDg(input.grams);
  if (dg === null || Math.abs(dg) > MAX_DG) return { record: null, reason: 'bad_amount' };
  const st = spoolState(book, input.spoolId, opts, idx);
  const seen = new Map();
  for (const r of st.counted.concat(st.frontier)) seen.set(r.id, coverEntry(r));
  const cov = Array.from(seen.values()).sort(byId);
  if (cov.length > COVERS_CAP) return { record: null, reason: 'covers_cap' };
  const record = Object.assign({ id: ids.checkpoint(input.spoolId, input.uuid), kind: 'checkpoint',
    setTo: { spoolId: input.spoolId, dg }, covers: cov,
    after: st.latest ? { [input.spoolId]: st.latest.id } : {} }, base(ctx));
  return checked(record);
}

/** Every record this book holds whose effect on spool `s` is known: the opening covers all of them. */
function heldFor(idx, s) {
  const out = [];
  for (const r of idx.winners.values()) {
    if (isCheckpointKind(r)) { if (r.setTo.spoolId === s) out.push(r); continue; }
    const t = targetId(r);
    if (t) { const w = idx.winners.get(t); if (w && w.draws.some((d) => d.spoolId === s)) out.push(r); continue; }
    if (r.draws.some((d) => d.spoolId === s)) out.push(r);
  }
  return out;
}

/**
 * THE SWITCH-ON IS THE MIGRATION (build plan §3). For every spool in the book
 * with an amount, an `open` checkpoint at that amount covering EVERY record of
 * the spool this book holds: Phase 1 wrote each of them and the absolute
 * amount, so the amount already includes them. A return whose finish isn't
 * held is left out (its effect isn't known). A spool with no amount is
 * skipped (`never_weighed`); one with more than 2,000 records, `covers_cap`.
 * `ctx.n` is the first counter; each record takes the next.
 */
function openings(book, epoch, ctx) {
  const idx = index(book);
  if (!isObj(epoch) || !Number.isSafeInteger(epoch.epochN) || epoch.epochN < 1 || !part(epoch.epochId)) {
    return { records: [], skipped: [], reason: 'bad_epoch' };
  }
  const records = [], skipped = [];
  let n = ctx.n;
  const spools = list(book, 'inventory').filter((x) => isObj(x) && typeof x.id === 'string')
    .slice().sort((a, b) => cmp(a.id, b.id));
  for (const sp of spools) {
    if (!part(sp.id)) { skipped.push({ spoolId: sp.id, reason: 'bad_spool_id' }); continue; }
    const dg = toDg(sp.weight);   // only a real number is an amount: " " and null are not 0 g
    if (dg === null) { skipped.push({ spoolId: sp.id, reason: 'never_weighed' }); continue; }
    const cov = heldFor(idx, sp.id).map(coverEntry).sort(byId);
    if (cov.length > COVERS_CAP) { skipped.push({ spoolId: sp.id, reason: 'covers_cap' }); continue; }
    const made = checked(Object.assign({ id: ids.open(epoch.epochN, epoch.epochId, sp.id), kind: 'open',
      setTo: { spoolId: sp.id, dg }, covers: cov, after: {} },
      { by: ctx.by, n, localDate: ctx.localDate, at: ctx.at }));
    if (!made.record) { skipped.push({ spoolId: sp.id, reason: made.reason }); continue; }
    n++;
    records.push(made.record);
  }
  return { records, skipped, reason: null };
}

/**
 * An OLD device's absolute write after the switch (§4.2), converted by the
 * host. `w` { spoolId, updatedAt, rev, grams, baseGrams, coversBefore? }:
 *   baseGrams   the wire amount at the write's base rev; null when the base
 *               is unknown (no base rev, a base the record has moved past, or
 *               a base compacted away): no conversion, a checker entry.
 *   coversBefore  on Cloud, the spool's records before the write's row in the
 *               chain (the same for every client); absent on LAN, where the
 *               one hub covers what it holds as it folds.
 * Unchanged against its base (a rename, a colour) converts nothing.
 */
function legacyFromWrite(book, w, ctx) {
  const idx = index(book);
  if (!isObj(w) || !part(w.spoolId) || typeof w.updatedAt !== 'string' || !part(w.updatedAt)
      || !Number.isSafeInteger(w.rev) || w.rev < 0) {
    return { record: null, checker: null, reason: 'bad_input' };
  }
  const dg = toDg(w.grams);
  if (dg === null) return { record: null, checker: null, reason: 'bad_amount' };
  const baseDg = toDg(w.baseGrams);   // not a real number: the base is unknown
  if (baseDg === null) {
    return { record: null, checker: { spoolId: w.spoolId, reason: 'no_base', dg }, reason: 'no_base' };
  }
  if (baseDg === dg) return { record: null, checker: null, reason: 'unchanged' };
  const cov = (Array.isArray(w.coversBefore) ? w.coversBefore.filter((e) => isObj(e) && typeof e.id === 'string' && HEX64.test(String(e.fp)))
    .map((e) => ({ id: e.id, fp: e.fp })) : heldFor(idx, w.spoolId).map(coverEntry)).sort(byId);
  if (cov.length > COVERS_CAP) return { record: null, checker: { spoolId: w.spoolId, reason: 'covers_cap', dg }, reason: 'covers_cap' };
  const made = checked(Object.assign({ id: ids.legacy(w.spoolId, w.updatedAt, w.rev), kind: 'legacy',
    setTo: { spoolId: w.spoolId, dg }, covers: cov, after: {} }, base(ctx)));
  if (!made.record) return { record: null, checker: { spoolId: w.spoolId, reason: made.reason, dg }, reason: made.reason };
  return { record: made.record, checker: null, reason: null };
}

// ── The checker (§5) ───────────────────────────────────────────────────────

/**
 * What the owner should look at: spools whose worked-out figure differs from
 * the synced amount (only spools with a checkpoint: before one, there is
 * nothing to compare), concurrent weigh-ins, spools with no checkpoint at all
 * ("Weigh this spool", build plan §3.3), and records dropped as invalid.
 */
function check(book, opts) {
  const idx = index(book);
  const differs = [], concurrent = [], unweighed = [];
  const spools = list(book, 'inventory').filter((x) => isObj(x) && part(x.id)).slice().sort((a, b) => cmp(a.id, b.id));
  for (const sp of spools) {
    const st = spoolState(book, sp.id, opts, idx);
    if (st.frontier.length > 1) concurrent.push({ spoolId: sp.id, checkpoints: st.frontier.map((r) => r.id).sort(cmp) });
    if (!st.latest) { unweighed.push(sp.id); continue; }
    const wire = toDg(sp.weight);
    if (wire === null || wire !== st.dg) differs.push({ spoolId: sp.id, derivedDg: st.dg, wireDg: wire });
  }
  return { differs, concurrent, unweighed, dropped: idx.dropped.slice() };
}

const api = Object.freeze({
  KINDS, CHECKPOINT_KINDS, MAX_DG, COVERS_CAP, COVER_ID_MAX, DOOR_MAX_ROWS, DOOR_ROW_BYTES,
  sha256Hex, canonical, content, fingerprint, order, parseId, ids, validate, validateSuperseded, doorCheck,
  index, fold, remaining, spoolState, keepFor, toDg,
  jobFinish, jobReturn, waste, wasteUndo, receipt, spoolReceipt, checkpoint, openings, legacyFromWrite, check,
});
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (root) root.KhaytStockLedger = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
