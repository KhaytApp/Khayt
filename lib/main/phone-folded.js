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
 * So main notes what each fold wrote, INSIDE the fold's own write (before any save queued behind
 * it), and every window save is reconciled against it inside the write chain (lib/store-io.js
 * reconcileMainOwned), on the newest book:
 *
 *   a record the fold wrote     the window's copy missing or at a LOWER rev: the book's copy is
 *                               kept. If the window had EDITED its old copy (it differs from what
 *                               the book held before the fold), that edit is kept as a loss, not
 *                               dropped unsaid. At the SAME rev with other content: the fold's own
 *                               tie rule (lib/sync.js applyDeltas: the later updatedAt, then the
 *                               larger fingerprint), and the copy that loses is kept as a loss.
 *                               At a higher rev (edited here since): the window's.
 *   a record the fold removed   still in the window at a rev no higher than the one removed: left
 *                               out. At a higher rev (edited here after the delete): the window's.
 *   a tombstone the fold wrote  missing from the window's list: put back.
 *   an activity line            missing from the window's log: put back.
 *
 * An entry is forgotten once the window has caught up (the same copy, or its own newer edit or
 * delete). A window that is still BEHIND is told again (`retell`, throttled by main), so it reads
 * the book back; until it does, its saves cannot put the old copies back. There is no time limit
 * on that: a time limit let a window that missed the event overwrite the phone's newer copy once
 * it ran out (#3415 review). The list is BOUNDED by count instead: past MAX entries the oldest go
 * first, but never an entry of the fold being noted, however large it is.
 */

const MAX = 5000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const revOf = (r) => (isObj(r) && typeof r.rev === 'number' && Number.isFinite(r.rev) && r.rev > 0 ? r.rev : 0);
const firstIndex = (rows, id) => (Array.isArray(rows) ? rows.findIndex((r) => isObj(r) && r.id === id) : -1);
const tombKey = (t) => (isObj(t) ? String(t.collection) + ':' + String(t.id) : '');
let _sync = null;
const Sync = () => _sync || (_sync = require('../sync.js'));
const fp = (r, c) => Sync().fingerprint(r, c);

function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}

/** The fold's tie rule (lib/sync.js applyDeltas): true when `a` beats `b` at the same rev. */
function tieWins(a, b, coll) {
  const at = String((a && a.updatedAt) || ''), bt = String((b && b.updatedAt) || '');
  return at !== bt ? at > bt : fp(a, coll) > fp(b, coll);
}

/**
 * opts: { max, keepLoss(losses) (synchronous; what a reconcile replaced, for sync-conflicts/),
 *         retell(collections) (the window is behind on these: tell it to read them back) }.
 * → { note(entries), reconcile(out, newest), size(), clear() }
 */
function createPhoneFolded(opts) {
  const o = opts || {};
  const max = Number.isInteger(o.max) && o.max > 0 ? o.max : MAX;
  /** key → { collection, id, kind: 'record'|'removed'|'tombstone'|'line', rev, was, batch } */
  const pending = new Map();
  let batch = 0;

  function note(entries) {
    batch++;
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!isObj(e) || typeof e.collection !== 'string' || typeof e.id !== 'string' || !e.id) continue;
      const kind = e.tombstone ? 'tombstone' : e.removed ? 'removed' : e.line ? 'line' : 'record';
      const key = kind + '|' + e.collection + ':' + e.id;
      // Re-noted (a second fold of the record before the window read it back): newest last, for the
      // cap, and the EARLIEST `was` kept: the window's copy is the one from before the FIRST fold, so
      // only a copy that differs from that one was edited there (#3415 review).
      const prior = pending.get(key);
      pending.delete(key);
      const was = prior ? prior.was : (typeof e.was === 'string' ? e.was : null);
      pending.set(key, { collection: e.collection, id: e.id, kind, rev: Number.isFinite(e.rev) ? e.rev : 0, was, batch });
    }
    // The oldest go first, never this fold's own.
    for (const [key, e] of pending) {
      if (pending.size <= max || e.batch === batch) break;
      pending.delete(key);
    }
  }

  /**
   * `out`: the window's book about to be written (changed in place, and returned). `newest`: the
   * newest book (main's copy, inside the chain). Never throws: a guard that fails leaves `out` as
   * the window sent it, which is the behaviour before this existed.
   */
  function reconcile(out, newest) {
    if (!isObj(out) || !isObj(newest) || !pending.size) return out;
    const losses = [];
    const behind = new Set();
    for (const [key, e] of [...pending]) {
      try {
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
          behind.add(e.collection);
          continue;
        }
        const di = firstIndex(newest[e.collection], e.id);
        if (di < 0) { pending.delete(key); continue; }   // removed since: not ours to bring back
        const disk = newest[e.collection][di];
        if (e.kind === 'line') {
          if (win) { pending.delete(key); continue; }
          out[e.collection] = (rows || []).concat([disk]);
          continue;
        }
        if (!win) {
          // Deleted in the window since (it wrote a tombstone for it): the window's decision.
          if ((Array.isArray(out.tombstones) ? out.tombstones : []).some((x) => tombKey(x) === e.collection + ':' + e.id)) { pending.delete(key); continue; }
          out[e.collection] = (rows || []).concat([disk]);
          behind.add(e.collection);
          continue;
        }
        const wr = revOf(win), dr = revOf(disk);
        if (wr > dr) { pending.delete(key); continue; }   // edited here since: the window's
        const take = () => { const next = out[e.collection].slice(); next[wi] = disk; out[e.collection] = next; };
        // A LOWER rev first: the fingerprint leaves rev out, so the same content at a lower rev is
        // still behind (taking it as caught up would put the rev back down).
        if (wr < dr) {
          // The window's copy is from before the fold. Edited there since (not what the book held
          // before the fold): that edit is kept, not dropped unsaid.
          if (e.was !== null && fp(win, e.collection) !== e.was) {
            losses.push({ kind: 'replaced', collection: e.collection, recordId: e.id, record: win, replacedBy: disk });
          }
          take();
          behind.add(e.collection);
          continue;
        }
        if (fp(win, e.collection) === fp(disk, e.collection)) { pending.delete(key); continue; }   // caught up
        // The same rev, other content: the fold's tie rule, and the loser kept.
        if (tieWins(win, disk, e.collection)) {
          losses.push({ kind: 'replaced', collection: e.collection, recordId: e.id, record: disk, replacedBy: win });
        } else {
          losses.push({ kind: 'replaced', collection: e.collection, recordId: e.id, record: win, replacedBy: disk });
          take();
        }
        pending.delete(key);   // settled, as a fold would settle it
      } catch (_) { /* never break the save */ }
    }
    if (losses.length && typeof o.keepLoss === 'function') {
      try { o.keepLoss(losses); } catch (_) { /* the save goes on; the book holds the winner */ }
    }
    if (behind.size && typeof o.retell === 'function') {
      try { o.retell([...behind]); } catch (_) { /* best effort */ }
    }
    return out;
  }

  return { note, reconcile, size: () => pending.size, clear: () => pending.clear() };
}

/**
 * The entries for one fold: what it wrote, from `before` (the book before) and `after` (the book
 * written). Every record of a phone-written collection whose copy changed or appeared (with the
 * fingerprint of the copy it replaced, `was`), every one removed, every tombstone and activity line
 * added.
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
    for (const [id, r] of now) {
      const w = was.get(id);
      if (w === r || (w && canon(w) === canon(r))) continue;
      out.push({ collection: c, id, rev: revOf(r), line, was: w ? fp(w, c) : null });
    }
    if (!line) for (const [id, r] of was) if (!now.has(id)) out.push({ collection: c, id, removed: true, rev: revOf(r) });
  }
  return out;
}

module.exports = { createPhoneFolded, entriesFor, tieWins, MAX };
