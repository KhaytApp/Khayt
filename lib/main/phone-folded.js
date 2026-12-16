'use strict';
/**
 * A PHONE'S FOLD SURVIVES THE WINDOW'S NEXT SAVE (parity item 10, POST /api/store/deltas).
 *
 * The window holds the whole book in memory and saves it whole (hub:save-store). A phone's changes
 * are written by main, inside the write chain, and the window is told (lan-book-updated) so it
 * reads those collections back. Between the two, a save the window had already serialised still
 * carries the OLD copies, and landing after the fold it would put them back: the phone's job edit,
 * its new customer, its delete, gone, after the phone was told 200.
 *
 * So main remembers what each fold wrote, and every window save is reconciled against it INSIDE
 * the write chain (lib/store-io.js reconcileMainOwned), on the newest book:
 *
 *   a record the fold wrote     the window's copy missing or at a LOWER rev: the book's copy is
 *                               kept. The window's copy at the same rev and the same content, or
 *                               at a higher rev (edited here since): the window has caught up, and
 *                               the entry is forgotten.
 *   a record the fold removed   still in the window at a rev no higher than the one removed: left
 *                               out. At a higher rev (edited here after the delete): the window's.
 *   a tombstone the fold wrote  missing from the window's list: put back.
 *   an activity line            missing from the window's log: put back (no rev: present is caught up).
 *
 * BOUNDED: an entry is forgotten once caught up, after TTL_MS whatever happens, and past MAX
 * entries the oldest go first. A window that never reads the book back cannot pin a record for
 * ever; by then its next save takes the fold's copy anyway, or the shop has moved on.
 *
 * The rule of which copy is newer is lib/sync.js's revOf (a positive number, else 0), the rule the
 * fold itself used.
 */

const TTL_MS = 10 * 60 * 1000;
const MAX = 5000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const revOf = (r) => (isObj(r) && typeof r.rev === 'number' && Number.isFinite(r.rev) && r.rev > 0 ? r.rev : 0);
const firstIndex = (rows, id) => (Array.isArray(rows) ? rows.findIndex((r) => isObj(r) && r.id === id) : -1);
const tombKey = (t) => (isObj(t) ? String(t.collection) + ':' + String(t.id) : '');

function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}

/**
 * `now`: () → ms (tests). → { note(entries), reconcile(out, newest), size(), clear() }
 * entries: [{ collection, id, removed?, rev? , tombstone? }] — `rev` read from the book the fold
 * wrote (a removal: the rev the record had when it was removed).
 */
function createPhoneFolded(opts) {
  const o = opts || {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const ttl = Number.isFinite(o.ttlMs) && o.ttlMs > 0 ? o.ttlMs : TTL_MS;
  const max = Number.isInteger(o.max) && o.max > 0 ? o.max : MAX;
  /** key → { collection, id, kind: 'record'|'removed'|'tombstone'|'line', rev, at } */
  const pending = new Map();

  function note(entries) {
    const at = now();
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!isObj(e) || typeof e.collection !== 'string' || typeof e.id !== 'string' || !e.id) continue;
      const kind = e.tombstone ? 'tombstone' : e.removed ? 'removed' : e.line ? 'line' : 'record';
      const key = kind + '|' + e.collection + ':' + e.id;
      pending.delete(key);   // re-noted: newest last, for the cap
      pending.set(key, { collection: e.collection, id: e.id, kind, rev: Number.isFinite(e.rev) ? e.rev : 0, at });
    }
    while (pending.size > max) pending.delete(pending.keys().next().value);
  }

  /**
   * `out`: the window's book about to be written (changed in place, and returned). `newest`: the
   * newest book (main's copy, inside the chain). Never throws: a guard that fails leaves `out` as
   * the window sent it, which is the behaviour before this existed.
   */
  function reconcile(out, newest) {
    if (!isObj(out) || !isObj(newest) || !pending.size) return out;
    const t = now();
    for (const [key, e] of [...pending]) {
      try {
        if (t - e.at > ttl) { pending.delete(key); continue; }
        if (e.kind === 'tombstone') {
          const disk = (Array.isArray(newest.tombstones) ? newest.tombstones : []).find((x) => tombKey(x) === e.collection + ':' + e.id);
          if (!disk) { pending.delete(key); continue; }
          if (!Array.isArray(out.tombstones)) out.tombstones = [];
          if (out.tombstones.some((x) => tombKey(x) === e.collection + ':' + e.id)) { pending.delete(key); continue; }
          out.tombstones = out.tombstones.concat([disk]);
          continue;
        }
        const rows = Array.isArray(out[e.collection]) ? out[e.collection] : null;
        const wi = rows ? firstIndex(rows, e.id) : -1;
        const win = wi >= 0 ? rows[wi] : null;
        if (e.kind === 'removed') {
          if (!win) { pending.delete(key); continue; }   // gone in the window too: caught up
          if (revOf(win) > e.rev) { pending.delete(key); continue; }   // edited here after: the window's
          if (firstIndex(newest[e.collection], e.id) >= 0) { pending.delete(key); continue; }   // back in the book since
          out[e.collection] = rows.filter((r, i) => i !== wi);
          continue;
        }
        const di = firstIndex(newest[e.collection], e.id);
        if (di < 0) { pending.delete(key); continue; }   // removed since: not ours to bring back
        // Deleted in the window since (it wrote a tombstone for it): the window's decision, not a stale copy.
        if (!win && (Array.isArray(out.tombstones) ? out.tombstones : []).some((x) => tombKey(x) === e.collection + ':' + e.id)) { pending.delete(key); continue; }
        const disk = newest[e.collection][di];
        if (e.kind === 'line') {
          if (win) { pending.delete(key); continue; }
          out[e.collection] = (rows || []).concat([disk]);
          continue;
        }
        if (!win) { out[e.collection] = (rows || []).concat([disk]); continue; }
        const wr = revOf(win), dr = revOf(disk);
        if (wr > dr || (wr === dr && canon(win) === canon(disk))) { pending.delete(key); continue; }
        if (wr < dr) { const next = rows.slice(); next[wi] = disk; out[e.collection] = next; }
        // Same rev, different content: an edit here that did not bump the rev. Left as the window
        // has it (the fold's own rule would tie it on updatedAt); kept pending until the TTL.
      } catch (_) { /* never break the save */ }
    }
    return out;
  }

  return { note, reconcile, size: () => pending.size, clear: () => pending.clear() };
}

/**
 * The entries for one fold: what it wrote, from `before` (the book before) and `after` (the book
 * written). Every record of a phone-written collection whose copy changed or appeared, every one
 * removed, every tombstone and activity line added.
 */
function entriesFor(before, after, collections) {
  const out = [];
  const b = isObj(before) ? before : {}, a = isObj(after) ? after : {};
  for (const c of Array.isArray(collections) ? collections : []) {
    if (c === 'tombstones') {
      const had = new Set((Array.isArray(b.tombstones) ? b.tombstones : []).map((x) => canon(x)));
      for (const x of Array.isArray(a.tombstones) ? a.tombstones : []) {
        if (!had.has(canon(x)) && isObj(x) && typeof x.collection === 'string' && typeof x.id === 'string') out.push({ collection: x.collection, id: x.id, tombstone: true });
      }
      continue;
    }
    const was = new Map(), now = new Map();
    for (const r of Array.isArray(b[c]) ? b[c] : []) if (isObj(r) && typeof r.id === 'string' && !was.has(r.id)) was.set(r.id, r);
    for (const r of Array.isArray(a[c]) ? a[c] : []) if (isObj(r) && typeof r.id === 'string' && !now.has(r.id)) now.set(r.id, r);
    const line = c === 'auditLog';
    for (const [id, r] of now) if (!was.has(id) || canon(was.get(id)) !== canon(r)) out.push({ collection: c, id, rev: revOf(r), line });
    if (!line) for (const [id, r] of was) if (!now.has(id)) out.push({ collection: c, id, removed: true, rev: revOf(r) });
  }
  return out;
}

module.exports = { createPhoneFolded, entriesFor, TTL_MS, MAX };
