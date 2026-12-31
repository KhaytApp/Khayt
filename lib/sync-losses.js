'use strict';
/**
 * Named losses: what a cloud merge took from this book, kept on disk (main process only).
 *
 * lib/sync.js lossesFromConflicts names them ({ kind, collection, recordId, record, replacedBy });
 * this keeps them in `sync-conflicts/` beside the book, one file per merge, as the Mac's
 * SyncLosses does (mac/KhaytCore/Sources/KhaytApp/SyncSafety.swift): `sync-<UTC time>.json`
 * holding { at, losses }, never synced, kept 60 days and at most 200 files.
 *
 * SEALED WHOLE: these are whole customer records, so the file's body is sealed with the OS keychain
 * key (main passes Electron safeStorage as `seal`) and the file holds only
 * { v: 1, sealed: true, data: <base64> }. (encryptForDisk would not do: it seals only the store's
 * secret fields and visits none of these, #3071 review.) Where the keychain is not available the file
 * is written as the book itself is, private to this user (0600), and says so: { v: 1, sealed: false,
 * at, losses }. Never a silent downgrade: the result says which.
 */

const KEEP_DAYS = 60;
const KEEP_FILES = 200;
const MAX_LOSSES = 500;
const KINDS = new Set(['replaced', 'removed', 'edit_refused']);

/** The losses worth keeping out of what the renderer sent, or null when it is not a list. */
function cleanLosses(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const l of list.slice(0, MAX_LOSSES)) {
    if (!l || typeof l !== 'object' || !KINDS.has(l.kind)) continue;
    if (typeof l.collection !== 'string' || !/^_?[A-Za-z][A-Za-z0-9_]{0,63}$/.test(l.collection)) continue;
    if (typeof l.recordId !== 'string' || !l.recordId || l.recordId.length > 200) continue;
    if (!l.record || typeof l.record !== 'object' || Array.isArray(l.record)) continue;
    // `side` 'incoming': `record` is ANOTHER device's copy and `replacedBy` this book's. Absent: this book's.
    out.push(Object.assign({ kind: l.kind }, l.side === 'incoming' ? { side: 'incoming' } : {}, { collection: l.collection, recordId: l.recordId, record: l.record,
      replacedBy: l.replacedBy && typeof l.replacedBy === 'object' && !Array.isArray(l.replacedBy) ? l.replacedBy : null }));
  }
  return out;
}

/** `sync-2026-12-06T09-30-00-000Z.json`, the Mac's name for one merge's file. */
function fileName(now) {
  return 'sync-' + new Date(now).toISOString().replace(/:/g, '-').replace('.', '-') + '.json';
}

/** Now, or the next moment no file is named after: two merges in one millisecond are two files. */
function freeMoment(dir, io) {
  let now = typeof io.now === 'number' ? io.now : Date.now();
  while (io.fs.existsSync && io.fs.existsSync(io.path.join(dir, fileName(now)))) now++;
  return now;
}

/** The file names to drop: older than KEEP_DAYS, then the oldest beyond KEEP_FILES; `keep` never. */
function toPrune(names, now, keep) {
  const oldest = new Date(now).getTime() - KEEP_DAYS * 86400000;
  const at = (n) => {
    const m = /^sync-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/.exec(n);
    return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
  };
  const files = names.filter((n) => Number.isFinite(at(n))).sort().reverse();   // newest first
  const drop = [];
  let kept = 0;
  for (const n of files) {
    if (n === keep) { kept++; continue; }
    if (at(n) < oldest || kept >= KEEP_FILES) drop.push(n); else kept++;
  }
  return drop;
}

/** The file body for { at, losses }: sealed when `seal` (string → Buffer, or null) gives one. */
function serialize(payload, seal) {
  const text = JSON.stringify(payload);
  const sealed = typeof seal === 'function' ? seal(text) : null;
  if (sealed && sealed.length) return { body: JSON.stringify({ v: 1, sealed: true, data: Buffer.from(sealed).toString('base64') }), sealed: true };
  return { body: JSON.stringify(Object.assign({ v: 1, sealed: false }, payload)), sealed: false };
}

/** Read one file's body back to { at, losses } (`unseal`: Buffer → string). null when unreadable. */
function parse(body, unseal) {
  let o;
  try { o = JSON.parse(String(body)); } catch (e) { return null; }
  if (!o || o.v !== 1) return null;
  const more = (x) => (Number.isSafeInteger(x) && x > 0 ? x : 0);
  if (o.sealed !== true) return { at: o.at, losses: Array.isArray(o.losses) ? o.losses : [], more: more(o.more) };
  if (typeof unseal !== 'function' || typeof o.data !== 'string') return null;
  try { const p = JSON.parse(unseal(Buffer.from(o.data, 'base64'))); return { at: p.at, losses: Array.isArray(p.losses) ? p.losses : [], more: more(p.more) }; }
  catch (e) { return null; }
}

/**
 * Keep one merge's losses: validate, write `sync-<time>.json` into `dir` (writePrivate: 0600), prune.
 * `io`: { fs, path, writePrivateSync, seal, now }. → { ok, kept, file, sealed } | { ok: false, error }.
 */
/**
 * The write of keepLosses alone, SYNCHRONOUS (a phone's fold keeps what it takes INSIDE the book's write, before
 * the book changes, as the Mac's SyncLosses.keep does): → the same answer, with the file name for the prune. Throws when
 * the file cannot be written, so the write it guards does not go ahead.
 */
function keepLossesSync(dir, losses, io) {
  const clean = cleanLosses(losses);
  if (!clean) return { ok: false, error: 'Invalid data' };
  const more = Math.max(0, losses.length - MAX_LOSSES);
  if (!clean.length) return { ok: true, kept: 0, more };
  const now = freeMoment(dir, io);
  const name = fileName(now);
  const payload = { at: new Date(now).toISOString(), losses: clean };
  if (more) payload.more = more;
  const { body, sealed } = serialize(payload, io.seal);
  io.writePrivateSync(io.fs, io.path.join(dir, name), body);
  return { ok: true, kept: clean.length, file: name, sealed, more, now };
}

/** Drop the files past KEEP_DAYS / KEEP_FILES, never the one named keep. Best effort. */
async function pruneLosses(dir, keep, now, io) {
  try {
    for (const old of toPrune(await io.fs.promises.readdir(dir), now, keep)) await io.fs.promises.unlink(io.path.join(dir, old)).catch(() => {});
  } catch (e) { /* pruning is best effort; the new file is written */ }
}

async function keepLosses(dir, losses, io) {
  const clean = cleanLosses(losses);
  if (!clean) return { ok: false, error: 'Invalid data' };
  // Past MAX_LOSSES in one merge the rest are not kept, but they are COUNTED, in the file and in the
  // answer, so the window can say "and N more" (#3071 review d): they used to vanish unsaid.
  const more = Math.max(0, losses.length - MAX_LOSSES);
  if (!clean.length) return { ok: true, kept: 0, more, rows: [] };
  const now = freeMoment(dir, io);
  const name = fileName(now);
  const payload = { at: new Date(now).toISOString(), losses: clean };
  if (more) payload.more = more;
  const { body, sealed } = serialize(payload, io.seal);
  io.writePrivateSync(io.fs, io.path.join(dir, name), body);
  try {
    for (const old of toPrune(await io.fs.promises.readdir(dir), now, name)) await io.fs.promises.unlink(io.path.join(dir, old)).catch(() => {});
  } catch (e) { /* pruning is best effort; the new file is written */ }
  // `rows`: the records in the file, so the window says "kept", and sends, only what is.
  return { ok: true, kept: clean.length, file: name, sealed, more, rows: clean.map((l) => l.collection + ':' + l.recordId) };
}

module.exports = { cleanLosses, fileName, toPrune, serialize, parse, keepLosses, keepLossesSync, pruneLosses, KEEP_DAYS, KEEP_FILES, MAX_LOSSES };
