/**
 * Sync foundation (Phase 0) — local change-tracking, deltas, and the Sync Engine
 * interface. See docs/KHAYT-3.0-PHASE0-SPEC.md.
 *
 * Cloud-independent by construction: with the default LocalBackend (no-op) this
 * only stamps per-record change metadata (`rev` + `updatedAt`), records
 * tombstones for deletes, and can extract/apply deltas — enabling incremental
 * backups today and cloud sync later. No cloud code lives here.
 *
 * The change-stamper runs at the single save choke point (`_doSave`) and mutates
 * records in place; because the snapshot shares record references with live
 * state, stamping the snapshot stamps the persisted records.
 */
(function (global) {
  'use strict';

  const SCHEMA = 1;
  // Collections that are NOT stamped/tombstoned (meta collections we manage).
  const META_COLLECTIONS = new Set(['tombstones']);
  // Reserved fields excluded from a record's content fingerprint, so stamping
  // them never counts as a content change (the critical idempotency property).
  const RESERVED = new Set(['rev', 'updatedAt']);
  // Fields a READER works out from a library model's file, by collection. Each
  // device re-reads them itself (the Mac's colour sweep writes them unstamped,
  // announce:false), so they are not an edit: left out of the fingerprint, a
  // re-read is never stamped, never a conflict and never a "replaced" loss.
  // Two copies at the same rev that differ only here keep the one read by the
  // higher reader (see applyDeltas). Before this, about half of a Mac's colour
  // re-read reverted on each cloud pull and was logged as a sync loss (beta.40
  // data review, Nov 17).
  const DERIVED = {
    printFiles: new Set(['colors', 'swapCount', 'swapsKnown', 'coloursReader', 'geometryReader', 'coloursUnreadBudget', 'coloursUnreadFile']),
  };
  // Which computer published the customer's page last (lib/portal-refresh.js publishedBy): it travels with
  // the job's next edit and is none itself, so it is left out of the fingerprint too. keepPublisher below.
  const NO_EDIT = { printLog: new Set(['portalPageBy']) };
  const derivedOf = (coll) => (coll && DERIVED[coll]) || null;

  /**
   * One change-index per shop — "collection:id" -> {fp, rev}.
   *
   * This used to be a single Map for the whole process, which is correct only
   * while a process holds exactly one store. `stampChanges` calls a record
   * deleted when it is in the index but absent from the snapshot in front of it,
   * so stamping shop B right after shop A marked every one of A's records as
   * deleted and wrote tombstones for them into B — and tombstones win
   * unconditionally, so those go on to remove live records. Proven in
   * test/phase3-delta-roundtrip.test.js before this existed.
   *
   * That is precisely the shape Phase 3 needs (one device, several branches,
   * merged locally), so the index is keyed by scope. Callers that pass no scope
   * share DEFAULT_SCOPE and behave exactly as before — single-shop users are
   * unaffected, which is asserted rather than assumed.
   */
  const DEFAULT_SCOPE = 'default';
  const indexes = new Map();   // scope -> Map("collection:id" -> {fp, rev})

  /**
   * The scope used when a caller names none — which is every caller in the app.
   *
   * The alternative was to thread a shop id through the three call sites
   * (`_doSave`, load, and the post-merge reseed). Two of them seed the index and
   * one reads it, so any disagreement between them silently empties the index,
   * and an empty index makes `stampChanges` treat every record as new: it bumps
   * every rev, and this device then wins every conflict on the next merge,
   * discarding whatever another device legitimately changed. Holding the scope in
   * one place makes the three agree by construction instead of by review.
   */
  let currentScope = DEFAULT_SCOPE;

  function indexFor(scope) {
    const key = scope || currentScope;
    let m = indexes.get(key);
    if (!m) { m = new Map(); indexes.set(key, m); }
    return m;
  }
  const scopeIndex = indexFor;   // applyDeltas has an indexFor of its own
  function setIndexFor(scope, m) { indexes.set(scope || currentScope, m); }

  function getScope() { return currentScope; }

  /**
   * WHAT IS REMEMBERED COUNTS ONLY ONCE THE BOOK IS WRITTEN (Dec 24 2026). A merge notes in the index which
   * version is now agreed with the cloud, and by that note the next merge judges whether an edit was replaced. When
   * the merge fails after it, or its book is never written, the note says "agreed" about a copy the book doesn't
   * hold, and the second try replaces a person's edit without a word. So the merge marks the index first
   * (lib/cloud-inbox.js), and a host whose write failed puts it back. An entry's lists are replaced, never changed
   * in place, so a flat copy of each is enough.
   */
  function markIndex(scope) {
    const map = indexFor(scope);
    const was = new Map();
    for (const [k, e] of map) was.set(k, Object.assign({}, e));
    return { scope: scope || currentScope, map, was, gone: map.gone ? new Map(map.gone) : null };
  }
  /** The index as it was at `mark`. False when another index stands there since (a reseed, another shop). */
  function putIndexBack(mark) {
    if (!mark || indexes.get(mark.scope) !== mark.map) return false;
    mark.map.clear();
    for (const [k, e] of mark.was) mark.map.set(k, Object.assign({}, e));
    if (mark.gone) mark.map.gone = new Map(mark.gone); else delete mark.map.gone;
    return true;
  }

  /**
   * Point the index at a shop. Pass a falsy id for "no shop" (cloud off).
   *
   * @returns {{ scope: string, seeded: boolean }} — `seeded:false` means the new
   *   scope has no fingerprints yet and the caller MUST seed it before the next
   *   save, for the reason given above. Reported rather than done here because
   *   this module is deliberately given no way to read the store.
   */
  function setScope(scope) {
    const next = scope || DEFAULT_SCOPE;
    if (next !== currentScope) {
      // Learning (or forgetting) what the current store is called is a RENAME,
      // not a switch to another store: connecting a standalone shop to the cloud
      // gives it an id, disconnecting takes it away, and the records on disk are
      // the same records either way. Carrying the fingerprints across keeps the
      // next save from re-stamping the entire store for a change of label.
      //
      // Moving between two real shop ids is a genuine store switch — that is the
      // cross-shop contamination this scoping exists to stop — so nothing is
      // carried, and `seeded:false` tells the caller to seed from the new store.
      const isRename = currentScope === DEFAULT_SCOPE || next === DEFAULT_SCOPE;
      if (isRename && indexes.has(currentScope) && !indexes.has(next)) {
        indexes.set(next, indexes.get(currentScope));
        indexes.delete(currentScope);
      }
      currentScope = next;
    }
    return { scope: currentScope, seeded: indexes.has(currentScope) };
  }

  let backend = null;          // null => LocalBackend (cloud off)
  let statusVal = 'off';

  function nowIso() { return new Date().toISOString(); }

  /** Deterministic, key-sorted serialization (stable across key insertion order). */
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }

  /**
   * Of two copies at the same rev with the same content, whether `incoming`
   * should replace `local` for its DERIVED fields: the higher colour reader,
   * then the higher geometry reader; then a FULL read over one that ran out of
   * budget (`coloursUnreadBudget`/`coloursUnreadFile`), and of two that did, the
   * higher budget; and only then a stable compare, so every device converges
   * on one copy whoever pulled first. Without the budget step a string compare
   * could pick a big Mac's 1-dot over-budget copy over a 3-dot full read on
   * every machine, and that Mac re-read and reverted at each launch (Dev Hub
   * re-review, Nov 17).
   */
  function derivedWins(coll, incoming, local) {
    const derived = derivedOf(coll);
    if (!derived) return false;
    const pick = (r) => { const o = {}; for (const k of derived) if (r[k] !== undefined) o[k] = r[k]; return o; };
    const a = stableStringify(pick(incoming)), b = stableStringify(pick(local));
    if (a === b) return false;
    const reader = (r, k) => (Number.isFinite(+r[k]) ? +r[k] : 0);
    for (const k of ['coloursReader', 'geometryReader']) {
      if (reader(incoming, k) !== reader(local, k)) return reader(incoming, k) > reader(local, k);
    }
    const unread = (r) => r.coloursUnreadBudget !== undefined || r.coloursUnreadFile !== undefined;
    if (unread(incoming) !== unread(local)) return !unread(incoming);
    if (unread(incoming) && reader(incoming, 'coloursUnreadBudget') !== reader(local, 'coloursUnreadBudget')) {
      return reader(incoming, 'coloursUnreadBudget') > reader(local, 'coloursUnreadBudget');
    }
    return a > b;
  }

  /** Content fingerprint of a record, excluding the reserved change-metadata
   *  fields and, given its collection, the fields a reader derives (DERIVED). */
  function fingerprint(rec, coll) {
    const derived = derivedOf(coll);
    const o = {};
    for (const k of Object.keys(rec)) {
      if (RESERVED.has(k)) continue;
      if (derived && derived.has(k)) continue;
      if (NO_EDIT[coll] && NO_EDIT[coll].has(k)) continue;
      o[k] = rec[k];
    }
    return stableStringify(o);
  }

  /**
   * The publisher of the customer's page after two copies of a job met: the newer publish, whichever copy
   * won, and a copy without one never removes it (a phone's, an older app's). → `won` itself when it is right.
   */
  function keepPublisher(won, other) {
    const at = (r) => { const v = r && r.portalPageBy; return v && typeof v === 'object' && typeof v.id === 'string' && v.id && typeof v.at === 'string' ? (Date.parse(v.at) <= 253402300799999 ? Date.parse(v.at) : NaN) : NaN; };   // to the year 9999, as pageBy
    if (codeOf(won) && codeOf(other) && codeOf(won) !== codeOf(other)) return won;   // it published another page (keepCode)
    const a = at(won), b = at(other);
    if (!Number.isFinite(b) || (Number.isFinite(a) && (a > b || (a === b && won.portalPageBy.id >= other.portalPageBy.id)))) return won;
    return Object.assign({}, won, { portalPageBy: other.portalPageBy });
  }

  /* ── ONE CUSTOMER CODE PER JOB ─────────────────────────────────────────
   *
   * `trackingToken` is the address of the customer's page. Two copies of a job met and one of them won whole:
   * a copy without the code won, and the link the customer had was dead (Dev Hub, Dec 25;
   * test/fixtures/customer-code-vectors.json, lib/customer-code.js). The code, and what says whether its page
   * is up, is settled on its own, whichever copy won:
   *   one copy has a code: it stays. Two: the one replaced on purpose last (`trackingCodeAt`), else the one a
   *   page is published under, else the lower in letter order.
   */
  const CODE_FIELDS = ['trackingToken', 'trackingCodeAt', 'cloudPublished', 'portalTakedownPending', 'portalTakedownElsewhere', 'portalPageBy'];
  const codeOf = (r) => (r && typeof r.trackingToken === 'string' ? r.trackingToken : '');
  const codeAt = (r) => { const n = r && typeof r.trackingCodeAt === 'string' ? Date.parse(r.trackingCodeAt) : NaN; return n <= 253402300799999 ? n : -Infinity; };
  /** Whose code stands: 1 for `a`, -1 for `b`, 0 when they have the same one, or none. */
  function codeSide(a, b) {
    const x = codeOf(a), y = codeOf(b);
    if (x === y) return 0;
    if (!x || !y) return x ? 1 : -1;
    const at = codeAt(a), bt = codeAt(b);
    if (at !== bt) return at > bt ? 1 : -1;
    const up = (r) => r.cloudPublished === true;
    if (up(a) !== up(b)) return up(a) ? 1 : -1;
    return x < y ? 1 : -1;
  }
  /** `won` with the code that stands. → `won` itself when it has it. */
  function keepCode(won, other) {
    if (codeSide(won, other) >= 0) return won;
    const out = Object.assign({}, won);
    for (const k of CODE_FIELDS) { delete out[k]; if (other[k] !== undefined) out[k] = other[k]; }
    return out;
  }
  /** Two copies apart in nothing but the code and its page. */
  function apartInCode(a, b) {
    const bare = (r) => { const o = Object.assign({}, r); for (const k of CODE_FIELDS) delete o[k]; return o; };
    return codeSide(a, b) !== 0 && sameContent('printLog', bare(a), bare(b));
  }

  /* ONLY WHAT KHAYT OR META NOTED (the Mac's ModelReadings and DeliveryReports; test/fixtures/own-notes-vectors.json).
   * What a reader found in a library model's file, and what Meta reported on a WhatsApp message, is written
   * without a new version, so two devices hold it differently all the time. A copy that differs in nothing else
   * is nobody's lost work: not kept, not told. Who wins doesn't change. Everything not named here is a person's. */
  const READ = {
    looked: 'photoLookedFor',   // about this computer, not about the file: any file will do
    colours: new Set([...DERIVED.printFiles]),
    parsed: new Set(['printTimeMins', 'filamentGrams', 'filamentType', 'platesRead', 'plateScan', 'plates', 'filaments', 'slicer',
      'triangleCount', 'volumeMm3', 'bbox', 'source', 'exact', 'filamentCost']),
    which: ['files', 'sourceFile', 'activeVersionId'],   // which file the readings are of, besides its content
  };
  const REPORT = new Set(['status', 'statusAt', 'errorCode', 'errorTitle']);
  const isRec = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const said = (v) => (v === undefined ? null : v);
  // Null and missing both say "no value", at every depth (Dev Hub, Dec 24). "" is a value: somebody emptied it.
  const noNulls = (v) => (Array.isArray(v) ? v.map(noNulls)
    : isRec(v) ? Object.fromEntries(Object.keys(v).filter((k) => said(v[k]) !== null).map((k) => [k, noNulls(v[k])])) : said(v));
  const alike = (a, b) => said(a) === said(b) || stableStringify(noNulls(a)) === stableStringify(noNulls(b));
  const keysOf = (a, b) => new Set(Object.keys(a).concat(Object.keys(b)).filter((k) => !RESERVED.has(k)));
  /** What `parsed` holds beside the readings; null when it is no object. */
  function besideReadings(v) {
    if (said(v) === null) return {};
    if (!isRec(v)) return null;
    const o = {};
    for (const k of Object.keys(v)) if (!READ.parsed.has(k) && said(v[k]) !== null) o[k] = v[k];
    return o;
  }
  /** Each version repeats its file's figures. */
  const versionsOf = (v) => (Array.isArray(v) ? v.map((x) => {
    const left = isRec(x) ? besideReadings(x.parsed) : null;
    if (!left) return x;
    const o = Object.assign({}, x, { parsed: left });
    if (!Object.keys(left).length) delete o.parsed;
    return o;
  }) : v);
  function onlyRead(a, b) {
    const sameFile = typeof a.contentHash === 'string' && !!a.contentHash && b.contentHash === a.contentHash && READ.which.every((k) => alike(a[k], b[k]));
    for (const k of keysOf(a, b)) {
      if (k === READ.looked || alike(a[k], b[k])) continue;
      if (!sameFile) return false;
      if (k === 'parsed') {
        const x = besideReadings(a[k]), y = besideReadings(b[k]);
        if (!x || !y || !alike(x, y)) return false;
      } else if (k === 'versions') {
        if (!alike(versionsOf(a[k]), versionsOf(b[k]))) return false;
      } else if (!READ.colours.has(k)) return false;
    }
    return true;
  }
  /** Meta's report stands only on a line with its message's id, which no person types. */
  function onlyReported(a, b) {
    const bare = (log) => (Array.isArray(log) ? log.map((l) => {
      if (!isRec(l) || typeof l.messageId !== 'string' || !l.messageId) return l;
      const o = {};
      for (const k of Object.keys(l)) if (!REPORT.has(k)) o[k] = l[k];
      return o;
    }) : log);
    for (const k of keysOf(a, b)) if (!alike(a[k], b[k]) && !(k === 'commLog' && alike(bare(a[k]), bare(b[k])))) return false;
    return true;
  }
  /**
   * One job, twice, and only one of the two copies has the code of its customer link (`trackingToken`). Apps up to
   * 4.17.2 gave such a job a code at every start: nobody's edit, so whichever copy stands, nothing was lost.
   * What says whether its page is up goes with the code (keepCode), so that isn't lost either.
   */
  function onlyCoded(a, b) {
    if (!a.trackingToken === !b.trackingToken) return false;
    for (const k of keysOf(a, b)) if (!CODE_FIELDS.includes(k) && !alike(a[k], b[k])) return false;
    return true;
  }
  /** Do two copies of a record differ in nothing but its version and what Khayt or Meta noted on it? */
  function onlyNoted(coll, a, b) {
    if (!isRec(a) || !isRec(b)) return false;
    return coll === 'printFiles' ? onlyRead(a, b) : coll === 'clients' ? onlyReported(a, b) : coll === 'printLog' && onlyCoded(a, b);
  }

  /** Array collections in a snapshot, excluding meta collections (e.g. tombstones). */
  function arrayCollections(snapshot) {
    const out = [];
    for (const k of Object.keys(snapshot)) {
      if (META_COLLECTIONS.has(k)) continue;
      if (Array.isArray(snapshot[k])) out.push(k);
    }
    return out;
  }

  /** A record's revision, treating anything missing or malformed as 0. */
  function revOf(rec) {
    return (rec && typeof rec.rev === 'number' && rec.rev > 0) ? rec.rev : 0;
  }

  function ensureId(rec, coll) {
    if (typeof rec.id === 'string' && rec.id) return rec.id;
    const prefix = String(coll).slice(0, 3).toUpperCase() || 'REC';
    rec.id = (typeof global.uid === 'function')
      ? global.uid(prefix)
      : prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5).toUpperCase();
    return rec.id;
  }

  /**
   * THE VERSIONS THIS BOOK HAS HELD, per record: 'rev|updatedAt', the newest HELD_MAX of them, kept on
   * the index entry (in memory, never on the record). A copy that comes back from the cloud and was held
   * here is an ordinary old copy: what replaced it was edited on top of it (see replacedByOurs).
   */
  const HELD_MAX = 40;
  const heldKey = (rec) => (rec && typeof rec.updatedAt === 'string' && rec.updatedAt ? revOf(rec) + '|' + rec.updatedAt : null);
  function noteHeld(e, was, rec) {
    const list = (was && was.held) || null;
    const k = heldKey(rec);
    if (!k || (list && list[list.length - 1] === k)) { if (list) e.held = list; return; }
    e.held = (list || []).concat([k]).slice(-HELD_MAX);
  }

  /**
   * Whether this book once held exactly this copy: true; false when it held ANOTHER copy under that
   * version, so this one is somebody else's edit; null when nobody knows (a relaunch forgets).
   */
  function heldIn(e, rec) {
    const k = heldKey(rec);
    if (!k || !e || !e.held) return null;
    if (e.held.includes(k)) return true;
    const v = revOf(rec) + '|';
    return e.held.some((x) => x.startsWith(v)) ? false : null;
  }
  /** A copy with the same content as the one held, saved at another time: known, but not the newest. */
  function noteAlsoHeld(coll, rec, scope) {
    const e = indexFor(scope).get(coll + ':' + rec.id);
    const k = heldKey(rec);
    if (e && k && !(e.held || []).includes(k)) { const list = e.held || []; e.held = list.slice(0, -1).concat([k], list.slice(-1)).slice(-HELD_MAX); }
  }
  function wasHeld(coll, rec, scope) { return heldIn(indexFor(scope).get(coll + ':' + rec.id), rec); }

  /**
   * What the index knew of a record DELETED here (its held versions, the version the cloud had), kept in
   * memory beside the index, the newest GONE_MAX: an edit from another device the delete refuses is told
   * from the cloud's old copy by it (refusedByDelete).
   */
  const GONE_MAX = 500;
  function noteGone(idx, key, e) {
    if (!idx.gone) idx.gone = new Map();
    idx.gone.delete(key);
    const was = { held: e.held, syncedRev: e.syncedRev };
    // The money it had here when it was deleted: that much the shop knew. (The fingerprint IS the record.)
    if (key.startsWith('printLog:')) { try { was.money = moneyRows(JSON.parse(e.fp)); } catch (_) { /* unknown: all of it is named */ } }
    idx.gone.set(key, was);
    while (idx.gone.size > GONE_MAX) idx.gone.delete(idx.gone.keys().next().value);
  }

  /**
   * Seed the in-memory index from current state WITHOUT bumping anything.
   * Call after load so the next save doesn't see every record as "new".
   * `opts.fresh`: the book was REPLACED (Restore). What was known of the old one, the versions it held and
   * the version agreed with the cloud, is dropped: it describes a book that is gone.
   */
  function seedIndex(snapshot, scope, opts) {
    const fresh = !!(opts && opts.fresh === true);
    const prior = fresh ? null : indexFor(scope);
    const idx = new Map();
    if (prior && prior.gone) idx.gone = prior.gone;
    for (const coll of arrayCollections(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (!rec || typeof rec !== 'object') continue;
        ensureId(rec, coll);
        const key = coll + ':' + rec.id;
        // {fp, rev}: the rev is needed later to stamp a tombstone with the
        // version being deleted, so a stale delete can't outrank a newer edit.
        // syncedRev is carried across a reseed — pullMerge reseeds right after
        // every merge, and wiping it there would throw away the one fact the
        // merge had just established about each record.
        const was = prior && prior.get(key);
        const e = { fp: fingerprint(rec, coll), rev: revOf(rec) };
        // `at`: the record's updatedAt as loaded, the PARENT's time for the next edit (an editor
        // may overwrite updatedAt before stampChanges runs; see nextUpdatedAt).
        if (typeof rec.updatedAt === 'string') e.at = rec.updatedAt;
        if (was && typeof was.syncedRev === 'number') e.syncedRev = was.syncedRev;
        if (was && was.unsent === e.rev) e.unsent = was.unsent;
        noteHeld(e, was, rec);
        idx.set(key, e);
      }
    }
    setIndexFor(scope, idx);
    return idx.size;
  }

  /**
   * Tell the change index these records are KNOWN as they stand, without stamping them: records another
   * writer put in the book (a phone's changes main folded, read back by the window). Without it the next
   * stampChanges takes each for a local edit and bumps its rev and updatedAt, and the phone's next edit
   * from the rev it wrote is refused as stale. `gone`: ids of `coll` that left the book the same way,
   * forgotten so no second delete is stamped for them. Other entries are untouched. → how many entries.
   */
  function markKnown(coll, records, scope, gone) {
    const idx = indexFor(scope);
    let n = 0;
    for (const rec of Array.isArray(records) ? records : []) {
      if (!rec || typeof rec !== 'object' || rec.id == null) continue;
      const key = coll + ':' + rec.id;
      const was = idx.get(key);
      const e = { fp: fingerprint(rec, coll), rev: revOf(rec) };
      if (typeof rec.updatedAt === 'string') e.at = rec.updatedAt;
      if (was && typeof was.syncedRev === 'number') e.syncedRev = was.syncedRev;
      noteHeld(e, was, rec);
      idx.set(key, e);
      n++;
    }
    for (const id of Array.isArray(gone) ? gone : []) if (idx.delete(coll + ':' + id)) n++;
    return n;
  }

  /**
   * Make the next stampChanges treat these records as edited, though the
   * index was seeded from what they hold now. For a repair made at load that
   * must sync (lib/part-ids.js): it runs before seedIndex so every later step
   * sees the repaired record, and this is what still gets it stamped and sent.
   * Only records the index holds are touched; returns how many.
   */
  function markChanged(coll, ids, scope) {
    const idx = indexFor(scope);
    if (!idx) return 0;
    let n = 0;
    for (const id of ids || []) {
      const e = idx.get(coll + ':' + id);
      if (!e || e.fp === null) continue;
      e.fp = null;
      n++;
    }
    return n;
  }

  /**
   * The rev at which this device last agreed with the server about a record, or
   * null when that is not known.
   *
   * Deliberately NOT a field on the record. syncedRev is per-DEVICE state — what
   * *this* machine has exchanged — so storing it on a record that then syncs
   * makes two devices holding the identical record disagree byte for byte. The
   * multishop convergence test catches exactly that, and caught it here.
   *
   * null is the backward-compatible default and means "say nothing": a device
   * that has not pushed or merged since launch has no baseline, and treating
   * unknown as 0 would call every record an unpushed local edit and report a
   * conflict for the whole store. A missed report is acceptable; a false one
   * teaches the shop to ignore the message.
   */
  function syncedRevOf(coll, id, scope) {
    const idx = indexFor(scope);
    const e = idx && idx.get(coll + ':' + id);
    return (e && typeof e.syncedRev === 'number') ? e.syncedRev : null;
  }

  /**
   * Note that the server now holds this device's current version of everything. A send of CHANGES
   * (`opts.changesOnly`) leaves out a copy that won an equal-rev tie here: the server has another copy at
   * that very rev, so ours never went up and is not "synced" (noteUnsent). A send of the whole book has it,
   * and `opts.ties` names those a send of changes did carry (lib/cloud-backend.js): ["collection:id"].
   */
  function markSynced(snapshot, scope, opts) {
    const changesOnly = !!(opts && opts.changesOnly === true);
    const ties = new Set((opts && Array.isArray(opts.ties) && opts.ties) || []);
    const idx = indexFor(scope);
    if (!idx) return 0;
    let n = 0;
    for (const coll of arrayCollections(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (!rec || typeof rec !== 'object' || typeof rec.id !== 'string') continue;
        const key = coll + ':' + rec.id;
        const e = idx.get(key) || { fp: fingerprint(rec, coll), rev: revOf(rec) };
        if (changesOnly && e.unsent === revOf(rec) && !ties.has(key)) continue;
        delete e.unsent;
        if (e.syncedRev !== revOf(rec)) { e.syncedRev = revOf(rec); n++; }
        idx.set(key, e);
      }
    }
    return n;
  }

  /** Record that a version accepted from the server is now the shared baseline. */
  function noteSynced(coll, rec, scope) {
    const idx = indexFor(scope);
    if (!idx || !rec || typeof rec.id !== 'string') return;
    const key = coll + ':' + rec.id;
    const e = idx.get(key) || { fp: fingerprint(rec, coll), rev: revOf(rec) };
    e.syncedRev = revOf(rec);
    delete e.unsent;
    if (typeof rec.updatedAt === 'string') e.at = rec.updatedAt;   // the copy now held: the next edit's parent
    noteHeld(e, e, rec);
    idx.set(key, e);
  }

  /** Our copy won a tie and was not stamped: the server holds another one at this rev, and ours only here. */
  function noteUnsent(coll, rec, scope) {
    const e = indexFor(scope).get(coll + ':' + rec.id);
    if (!e) return;
    e.unsent = revOf(rec);
    e.syncedRev = Math.min(typeof e.syncedRev === 'number' ? e.syncedRev : Infinity, revOf(rec) - 1);
  }

  /**
   * A record the tie-break STAMPED (below): the change index learns its new content and rev, so the
   * next stampChanges sees no change (it would otherwise compare with the content held BEFORE the
   * merge and bump the rev a second time). `syncedRev` is the baseline a later overwrite is judged
   * against (remote_over_local_edit): the stamped rev when the incoming copy won (nothing of ours
   * is in it, so overwriting it loses nothing), the incoming rev when ours won (our edit is in it
   * and not yet sent, so overwriting it IS a loss worth reporting).
   */
  function noteStamped(coll, rec, syncedRev, scope) {
    const idx = indexFor(scope);
    if (!idx || !rec || typeof rec.id !== 'string') return;
    const e = { fp: fingerprint(rec, coll), rev: revOf(rec), syncedRev };
    if (typeof rec.updatedAt === 'string') e.at = rec.updatedAt;
    noteHeld(e, idx.get(coll + ':' + rec.id), rec);
    idx.set(coll + ':' + rec.id, e);
  }

  /**
   * One-time backfill (idempotent): give every record a stable id, and records
   * lacking change metadata `rev:1` + `updatedAt`. Safe to run on every load.
   * Returns the count of records that gained a `rev`.
   */
  function backfill(snapshot, exportedAt) {
    const ts = (typeof exportedAt === 'string' && exportedAt) ? exportedAt : nowIso();
    let n = 0;
    for (const coll of arrayCollections(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (!rec || typeof rec !== 'object') continue;
        ensureId(rec, coll);
        if (typeof rec.rev !== 'number' || rec.rev < 1) { rec.rev = 1; n++; }
        if (typeof rec.updatedAt !== 'string') rec.updatedAt = ts;
      }
    }
    return n;
  }

  /**
   * The updatedAt an edit stamps (design C of the tie stamp, Dec 2026): `now`, unless the copy
   * it was made from says a later time (or the same), and then one millisecond after that. So an
   * edit is LATER than its parent whatever this device's clock says, and a device whose clock
   * runs behind no longer loses an equal-rev tie to the very copy it edited (the tie-break
   * compares updatedAt as strings).
   *
   * `prev` counts only in the EXACT toISOString form (UTC, milliseconds, Z): the form every app
   * writes (Swift's StoreWriter.iso too), and the only one whose string order is its time order,
   * which is what the tie-break compares. Anything else (no Z, which Date.parse reads as LOCAL
   * time; an offset; no milliseconds; "2099"; a number) is ignored, and the edit stamps now.
   *
   * CAPPED at UPDATED_AT_AHEAD_MS (24 h): a parent stamped further ahead than that came from a
   * broken clock, and carrying it would drag every later edit (and the readers that take
   * updatedAt as a date) to that year. Then the edit stamps now, as before this rule, and the
   * record heals on that edit. What that gives up: a device more than 24 h BEHIND still loses an
   * equal-rev tie to its own parent, as before, and the loss is reported as a conflict.
   * Any result that is not a finite time also stamps now. Pure; the answer is toISOString form.
   */
  const ISO_MS_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  const UPDATED_AT_AHEAD_MS = 24 * 3600 * 1000;
  /** The later of two updatedAt values for the index's `at`: an exact ISO form beats any other, and
   *  two exact forms compare as strings (= as times); undefined when neither is a string. */
  function laterAt(a, b) {
    const okA = typeof a === 'string' && ISO_MS_Z.test(a), okB = typeof b === 'string' && ISO_MS_Z.test(b);
    if (okA && okB) return a > b ? a : b;
    if (okA) return a;
    if (okB) return b;
    return typeof b === 'string' ? b : (typeof a === 'string' ? a : undefined);
  }
  function nextUpdatedAt(prev, now) {
    const n = Date.parse(now);
    if (!Number.isFinite(n)) return now;
    const nowIso = new Date(n).toISOString();
    if (typeof prev !== 'string' || !ISO_MS_Z.test(prev)) return nowIso;
    const p = Date.parse(prev);
    if (!Number.isFinite(p) || p < n || p > n + UPDATED_AT_AHEAD_MS) return nowIso;
    const d = new Date(p + 1);
    return Number.isFinite(d.getTime()) ? d.toISOString() : nowIso;
  }

  /**
   * Stamp content changes at save time. Mutates records in place: new/changed
   * records get a bumped `rev` + fresh `updatedAt`; disappeared records become
   * tombstones (pushed into snapshot.tombstones when present). Returns a summary
   * of {created, changed, deleted} for downstream consumers (e.g. audit log).
   */
  /* The stock ledger's collections (item 14, rev 5 §3): append-only and NEVER deleted. A record
   * missing from a save is a device that dropped it (a pre-0.2 full push), never a delete, so no
   * tombstone is written for it: a tombstone would erase it on every other device. Phase 0.2
   * carry-along; the Mac's twin is StoreWriter.neverDeleted. */
  const NEVER_DELETED = Object.freeze(['stockMoves', 'stockSuperseded']);
  function unknownList(coll) {
    let V = global.KhaytStoreValidate;
    if (!V && typeof require === 'function') { try { V = require('./store-validate.js'); } catch (e) { V = null; } }
    return !!(V && typeof V.isUnknownList === 'function' && V.isUnknownList(coll));
  }

  function stampChanges(snapshot, scope) {
    const now = nowIso();
    const lastIndex = indexFor(scope);
    const next = new Map();
    if (lastIndex.gone) next.gone = lastIndex.gone;
    const summary = { created: [], changed: [], deleted: [] };

    for (const coll of arrayCollections(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (!rec || typeof rec !== 'object') continue;
        ensureId(rec, coll);
        const key = coll + ':' + rec.id;
        const fp = fingerprint(rec, coll);
        const prev = lastIndex.get(key);
        let stampedNow = false;
        if (prev === undefined) {
          rec.rev = (typeof rec.rev === 'number' ? rec.rev : 0) + 1;
          rec.updatedAt = nextUpdatedAt(rec.updatedAt, now);
          stampedNow = true;
          summary.created.push({ collection: coll, id: rec.id });
        } else if (prev.fp !== fp) {
          rec.rev = (typeof rec.rev === 'number' ? rec.rev : 0) + 1;
          // The parent's time as the index last saw it, not the edited record's: some editors
          // write updatedAt themselves before this runs, and that would hide the parent's.
          rec.updatedAt = nextUpdatedAt(typeof prev.at === 'string' ? prev.at : rec.updatedAt, now);
          stampedNow = true;
          summary.changed.push({ collection: coll, id: rec.id });
        }
        // Carry the synced baseline across the rebuild. stampChanges runs on EVERY
        // save, so dropping it here would erase the baseline the moment the shop
        // made the very local edit we want to be able to report as lost.
        const e = { fp, rev: revOf(rec) }; // fp excludes reserved fields — stable post-stamp
        // `at`: the time this save stamped; for a record it left alone, the LATER of what the index
        // held and what the record says, so an editor that writes a slow time without changing
        // the content cannot lower the next edit's parent time (exact ISO forms compare as times).
        if (stampedNow) e.at = rec.updatedAt;
        else e.at = laterAt(prev && prev.at, rec.updatedAt);
        if (e.at === undefined) delete e.at;
        if (prev && typeof prev.syncedRev === 'number') e.syncedRev = prev.syncedRev;
        if (prev && prev.unsent === e.rev) e.unsent = prev.unsent;
        noteHeld(e, prev, rec);
        next.set(key, e);
        if (next.gone) next.gone.delete(key);   // deleted, then put back (Undo)
      }
    }

    const tomb = Array.isArray(snapshot.tombstones) ? snapshot.tombstones : null;
    for (const key of lastIndex.keys()) {
      if (next.has(key)) continue;
      const sep = key.indexOf(':');
      const coll = key.slice(0, sep);
      const id = key.slice(sep + 1);
      // Nor a row of a list this version doesn't know: nobody here can have deleted it (lib/store-validate.js isUnknownList).
      if (NEVER_DELETED.includes(coll) || unknownList(coll)) continue;
      summary.deleted.push({ collection: coll, id });
      noteGone(next, key, lastIndex.get(key));
      if (tomb && !tomb.some((t) => t && t.id === id && t.collection === coll)) {
        // Carry the rev that was deleted. Without it a delete outranks every
        // later edit: a tombstone from rev 2 would remove a record another
        // device had since edited to rev 9, and the edit was gone silently.
        const gone = lastIndex.get(key);
        tomb.push({ id, collection: coll, rev: gone ? gone.rev : 0, deletedAt: now });
      }
    }

    capTombstones(tomb);

    setIndexFor(scope, next);
    return summary;
  }

  /**
   * Log collections that drop their own oldest rows at a size cap — the
   * team activity log keeps 2,000 (renderer/app-helpers.js logActivity, and
   * the Mac's Shop.appendActivity).
   *
   * A row the cap trims IS tombstoned, like any other row that disappears:
   * the tombstone is what stops another device, or the cloud, sending the
   * old row back. Without it a merge re-added trimmed rows at the END of the
   * log, and the next trim — by position — kept those old rows and dropped
   * this device's newest ones.
   */
  const CAPPED_LOGS = new Map([['auditLog', 2000]]);

  /**
   * Bound tombstone growth. They are transient delete-markers for sync; once
   * every device has seen a delete they are dead weight. Keeps the most recent
   * set (they are appended oldest-first) so the array cannot grow without limit
   * and bloat every save and every sync blob.
   *
   * ── EACH CAPPED LOG HAS AN ALLOWANCE OF ITS OWN ───────────────────────
   *
   * Once the activity log is full every logged action trims one row, and so
   * leaves one tombstone. Counted in one shared list, a few thousand logged
   * actions pushed out every REAL delete marker — a customer or job deleted
   * a week ago lost its tombstone, and the next device to sync from an older
   * copy brought it back. So the tombstones of each capped log are counted,
   * and evicted, among themselves (TOMB_CAP each), and everything else keeps
   * the TOMB_CAP it always had. Order is kept; only the oldest of a bucket
   * that is over its allowance go.
   *
   * Applied on both paths that add tombstones — the local delete in stampChanges
   * and the propagated one in applyDeltas. Leaving applyDeltas to rely on the
   * next save for trimming would have made the bound a property of the caller
   * rather than of this module. StoreWriter.capTombstones is the Mac's copy.
   */
  const TOMB_CAP = 5000;
  function capTombstones(tomb) {
    if (!Array.isArray(tomb) || tomb.length <= TOMB_CAP) return;
    const counted = new Map();
    const keep = new Array(tomb.length);
    let dropping = false;
    for (let i = tomb.length - 1; i >= 0; i--) {
      const t = tomb[i];
      const bucket = (t && typeof t.collection === 'string' && CAPPED_LOGS.has(t.collection)) ? t.collection : '';
      const n = counted.get(bucket) || 0;
      keep[i] = n < TOMB_CAP;
      if (!keep[i]) dropping = true;
      counted.set(bucket, n + 1);
    }
    if (!dropping) return;
    let w = 0;
    for (let i = 0; i < tomb.length; i++) if (keep[i]) tomb[w++] = tomb[i];
    tomb.length = w;
  }

  /** High-water cursor across the snapshot (rev authoritative; updatedAt advisory). */
  function maxCursor(snapshot) {
    let rev = 0;
    let ts = '';
    for (const coll of arrayCollections(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (!rec || typeof rec !== 'object') continue;
        if (typeof rec.rev === 'number' && rec.rev > rev) rev = rec.rev;
        if (typeof rec.updatedAt === 'string' && rec.updatedAt > ts) ts = rec.updatedAt;
      }
    }
    return { rev, ts };
  }

  /**
   * Extract everything changed since a cursor — the wire format for incremental
   * backup today and cloud sync later. Returns { deltas, tombstones, cursor }.
   */
  function extractDeltas(snapshot, cursor) {
    const since = cursor || { rev: 0, ts: '' };
    const deltas = [];
    for (const coll of arrayCollections(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (!rec || typeof rec !== 'object') continue;
        if (typeof rec.rev === 'number' && rec.rev > (since.rev || 0)) {
          deltas.push({ collection: coll, record: rec });
        }
      }
    }
    const tombstones = (Array.isArray(snapshot.tombstones) ? snapshot.tombstones : [])
      .filter((t) => t && (!since.ts || (t.deletedAt || '') > since.ts));
    return { deltas, tombstones, cursor: maxCursor(snapshot) };
  }

  /**
   * Apply incoming deltas into a target snapshot (mutates it) per the Phase 0
   * conflict policy: LWW by `rev` (rev authoritative); append-only collections
   * never overwrite; tombstones remove. Returns {applied, skipped, removed}.
   */
  /* ── WHAT A DELTA MAY WRITE ─────────────────────────────────────────────
   *
   * A delta names its collection, and the name came from a phone, a cloud or a
   * peer. `if (!Array.isArray(snapshot[coll])) snapshot[coll] = []` turned
   * whatever was there into a list, so one delta naming `settings` replaced the
   * shop's whole settings object (every sealed credential with it) and was
   * written to disk. A security scan found it. A collection is a list of
   * records, or a name the book does not have yet; never an object it has. */
  const NOT_RECORDS = new Set(['settings', 'tombstones', '__proto__', 'constructor', 'prototype']);
  function isRecordCollection(snapshot, coll) {
    if (typeof coll !== 'string' || !/^_?[A-Za-z][A-Za-z0-9_]{0,63}$/.test(coll) || NOT_RECORDS.has(coll)) return false;
    return snapshot[coll] === undefined || Array.isArray(snapshot[coll]);
  }

  /* ── A MASKED SECRET NEVER OVERWRITES A REAL ONE ───────────────────────
   *
   * Phones are sent the book with every credential replaced by the mask
   * (lib/store.js). A phone that edits a machine and sends it back sends the
   * mask too, and a higher rev took it over the real sealed key, so the next
   * poll of that printer failed with a key of "__KHAYT_MASKED__". Anywhere the
   * incoming record holds the mask, the stored value is kept. */
  const SECRET_MASK = '__KHAYT_MASKED__';
  function keepSecrets(existing, incoming) {
    if (incoming === SECRET_MASK) return existing === undefined ? incoming : existing;
    if (!incoming || typeof incoming !== 'object' || !existing || typeof existing !== 'object') return incoming;
    if (Array.isArray(incoming)) {
      return incoming.map((v, k) => keepSecrets(Array.isArray(existing) ? existing[k] : undefined, v));
    }
    const out = {};
    for (const k of Object.keys(incoming)) out[k] = keepSecrets(existing[k], incoming[k]);
    return out;
  }

  /** Whether `incoming` says what `ours` does: a secret it holds masked is not a difference. */
  function sameContent(coll, ours, incoming) {
    const fp = fingerprint(ours, coll);
    return fingerprint(incoming, coll) === fp || fingerprint(keepSecrets(ours, incoming), coll) === fp;
  }

  /**
   * Records of `book` that won an equal-rev tie and never went up: `view` (what the server held) has other
   * content at the same rev. "collection:id" → that rev. For the first pull after a launch, when the index
   * no longer knows (noteUnsent). Only rows saved at different moments are compared: it runs at launch.
   */
  function unsentTies(book, view) {
    const out = new Map();
    for (const coll of arrayCollections(view || {})) {
      if (!book || !Array.isArray(book[coll])) continue;
      const theirs = new Map(view[coll].filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
      for (const r of book[coll]) {
        const t = r && theirs.get(r.id);
        if (t && revOf(r) > 0 && revOf(t) === revOf(r) && t.updatedAt !== r.updatedAt && !sameContent(coll, r, t)) out.set(coll + ':' + r.id, revOf(r));
      }
    }
    return out;
  }

  /** The copy the cloud has, at this very version, lacks the code this one kept (keepCode): it goes up too. */
  function owesCode(coll, ours, theirs) {
    return coll === 'printLog' && !!theirs && revOf(ours) > 0 && revOf(ours) === revOf(theirs) && ours.updatedAt === theirs.updatedAt
      && codeSide(ours, theirs) > 0 && apartInCode(ours, theirs);
  }

  /**
   * The records of `book` to send although the cloud (`view`) has that very version: ours was saved last, so
   * it won the tie here and wins it on every device. Never a ledger row, one deleted here, or an id two
   * records share (either could answer for it, so it would go up again with every send).
   * → [{ collection, record }]. After the send the cloud has this copy, so it is never sent twice.
   */
  function tiesToSend(book, view, opts) {
    const won = unsentTies(book, view);
    const leave = new Set((opts && opts.appendOnly) || NEVER_DELETED);
    const gone = new Set(((book && book.tombstones) || []).filter((t) => t && t.collection).map((t) => t.collection + ':' + t.id));
    const out = [];
    for (const coll of arrayCollections(view)) {
      if (leave.has(coll) || !Array.isArray(book[coll])) continue;
      const theirs = new Map(view[coll].filter((x) => x && typeof x.id === 'string').map((x) => [x.id, x]));
      const times = new Map();
      for (const x of book[coll]) if (x) times.set(x.id, (times.get(x.id) || 0) + 1);
      for (const rec of book[coll]) {
        const k = rec && coll + ':' + rec.id;
        if (!rec || times.get(rec.id) !== 1 || gone.has(k)) continue;
        const t = theirs.get(rec.id);
        if (won.has(k) ? String(rec.updatedAt || '') > String(t.updatedAt || '') : owesCode(coll, rec, t)) out.push({ collection: coll, record: rec });
      }
    }
    return out;
  }

  /* ── TWO RECORDS, ONE ID ────────────────────────────────────────────────
   *
   * Everything below keys a record by its id, so two DIFFERENT records that
   * share one id are, to the merge, one record edited twice — and the
   * higher rev (or the later updatedAt) silently replaced the other. That is
   * exactly what two computers on one book did to jobs: each took the next
   * number from its own counter (settings never sync), both made
   * INV-2026-0042, and the next pull threw a whole job away. New jobs carry a
   * random tag on their id now (lib/order-new.js `mintOrderId`); this is the
   * net under every id made before that, or by a computer not yet updated.
   *
   * A job's `timestamp` is the moment it was created and nothing ever
   * rewrites it, so two jobs whose timestamps name different instants are
   * different jobs, whatever their ids say. Compared as instants, not as
   * text, so a stamp written `…00Z` on one computer and `…00.000Z` on another
   * is still one job. A record without a readable timestamp on either side is
   * assumed to be the same record — the rule that has always applied.
   *
   * The local record is never touched: other records, links and printed
   * papers point at its id. The incoming one is kept beside it under an id
   * made from its own id and creation instant (`collisionId`), so every
   * computer that meets the same pair files it under the same new id, and is
   * reported (`kind: 'id_collision'`) so the shop can be told there are two.
   */
  const ORIGIN_KEYED = new Set(['printLog']);
  function originOf(rec) {
    const t = rec && rec.timestamp;
    if (typeof t !== 'string' || !t) return null;
    const ms = Date.parse(t);
    return Number.isFinite(ms) ? ms : null;
  }
  function differentOrigin(a, b) {
    const x = originOf(a), y = originOf(b);
    return x !== null && y !== null && x !== y;
  }
  function sameOrigin(a, b) {
    const x = originOf(a), y = originOf(b);
    return x !== null && x === y;
  }
  function collisionId(rec) {
    return rec.id + '~' + originOf(rec).toString(36);
  }

  /**
   * WHICH OF A PHONE'S WHOLE-RECORD WRITES ARE STALE (Dev Hub, Dec 4; the reference rule).
   *
   * The phone puts `baseRev` on each delta of a record it edited: the record's rev when it pulled
   * (ios BookReader.annotated). If the book has moved on since (a payment recorded on the computer
   * between the phone's pull and its write), applying the phone's whole record would undo it:
   * equal revs settle by updatedAt, and a phone clock running ahead wins. So a write whose
   * baseRev is not the record's rev NOW is stale, and the route refuses the WHOLE batch
   * (409 { error: 'stale', stale: [...] }, nothing applied) for the phone to pull and redo.
   *
   * Pure: reads, never writes. Returns [{ collection, id, baseRev, rev }]: the deltas first, then
   * the tombstones, each in payload order.
   *   - a delta with no (or a null) baseRev: never stale;
   *   - the record is in the book: stale when its rev (revOf: a positive number, else 0) is not
   *     baseRev (a number or numeric string; anything else is stale and echoed as null);
   *   - the record is NOT in the book (deleted since the pull, tombstoned or not): stale, rev null;
   *   - a TOMBSTONE whose baseRev is not the record's rev now: stale (its own `rev` is not read);
   *     a record already gone, or a tombstone with no (or a null) baseRev, is not.
   * The first row with an id is the record, as applyDeltas finds it.
   *
   * The desktop routes no whole-record phone writes (its phones use the field routes,
   * lib/lan-rest.js); this is the rule the Mac's foldFromPhone implements in Swift and proves
   * against test/fixtures/sync-baserev-vectors.json (generated from here: scripts/
   * write-sync-baserev-vectors.js).
   */
  function staleDeltas(snapshot, payload) {
    const out = [];
    // baseRev as the phone sent it: a number, or a numeric string. Anything else is unknowable.
    const base = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
    const current = (coll, id) => {
      const arr = snapshot && Array.isArray(snapshot[coll]) ? snapshot[coll] : [];
      return arr.find((r) => r && r.id === id) || null;   // the FIRST row with that id, as applyDeltas finds it
    };
    for (const d of (payload && Array.isArray(payload.deltas) ? payload.deltas : [])) {
      if (!d || d.baseRev === undefined || d.baseRev === null) continue;
      const coll = d.collection;
      const id = d.record && typeof d.record.id === 'string' ? d.record.id : null;
      if (!coll || !id) continue;
      const baseRev = base(d.baseRev);
      const cur = current(coll, id);
      if (!cur) { out.push({ collection: coll, id, baseRev, rev: null }); continue; }
      const rev = revOf(cur);                                // the book side, as everywhere: "7", negative, missing → 0
      if (baseRev === null || rev !== baseRev) out.push({ collection: coll, id, baseRev, rev });
    }
    // DELETES (#3014 read): applyDeltas lets a tombstone win unconditionally, so a phone's delete
    // made at rev 7 would remove a job the computer has since paid to rev 8. The phone puts
    // `baseRev` on each tombstone (the rev it held, else the rev it deleted from; iPhone #3013),
    // the same field as on a delta; THAT is checked, never the tombstone's own `rev`. A tombstone
    // with no baseRev (an older phone) is never stale. A record already gone is not stale either:
    // the delete agrees with the book.
    for (const t of (payload && Array.isArray(payload.tombstones) ? payload.tombstones : [])) {
      if (!t || !t.collection || typeof t.id !== 'string') continue;
      if (t.baseRev === undefined || t.baseRev === null) continue;
      const baseRev = base(t.baseRev);
      const cur = current(t.collection, t.id);
      if (!cur) continue;
      const rev = revOf(cur);
      if (baseRev === null || rev !== baseRev) out.push({ collection: t.collection, id: t.id, baseRev, rev });
    }
    return out;
  }


  /* ── STALE AND FILED ON PULL: THE BOOK'S AUTHORITY KEEPS ITS COPY (#88) ─────────────────────
   *
   * ~/Khayt-proposals/sync-stale-on-pull.md, with Dev Hub's review, the filed-period amendment,
   * Amendment 3 and the #3085 Fable review (Dec 6). The cloud pull folds other devices' changes by
   * rev. On the device that HOLDS the shop's book (the authority), two kinds must not win:
   *   - STALE: a payload saying `handlesStale: true` carries the rev each record had when its device
   *     pulled (`baseRev`); the authority's record has moved since. staleDeltas' test, against the
   *     book as it was BEFORE this pull.
   *   - FILED: an expense added, changed (its RAW stored date, amount, VAT, category or deleted flag)
   *     or deleted where the OLD or NEW date is in a VAT return already filed. A date that is not a
   *     readable day, in a shop that has filed returns, is `bad_date`: never "not filed".
   * Both return nothing unless `opts.authority === true`: a follower folds exactly as before.
   *
   * What is never judged (Fable review): a name that is not a record collection (settings,
   * tombstones, constructor: isRecordCollection), a LEDGER (`opts.appendOnly`, the list the merge
   * uses: cloud-inbox APPEND_ONLY), a job whose incoming copy is ANOTHER job sharing the id (it is
   * filed beside, under a collision id; nothing here was replaced), and a rev that is not a whole
   * number below 2^53 on either side (no bump can be computed on it; the fold decides as today).
   *
   * IDEMPOTENT: a change the authority already answered judges as nothing. An incoming rev BELOW
   * the authority's is never flagged (rev-wins drops it on every device, as any older copy; it is
   * also what a replayed, already-answered change looks like), and a change to a record the
   * authority has deleted at a rev at or above the incoming one is answered already.
   *
   * One entry per key: the incoming change of the highest rev; at an equal rev a tombstone, then the
   * greater fingerprint, so the result never depends on payload order.
   */
  const keyOfPull = (coll, id) => coll + '\u0000' + id;
  function firstById(snapshot, coll, id) {
    const arr = snapshot && Array.isArray(snapshot[coll]) ? snapshot[coll] : [];
    return arr.find((r) => r && r.id === id) || null;
  }
  /** A rev the bump can be computed on: a whole number, 0 to 2^53 - 1. Anything else: null. */
  function safeRev(v) {
    const n = v === undefined || v === null ? 0 : v;
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  function tombRevOf(snapshot, coll, id) {
    let top = null;
    for (const t of (snapshot && Array.isArray(snapshot.tombstones) ? snapshot.tombstones : [])) {
      if (t && t.collection === coll && t.id === id) top = Math.max(top === null ? 0 : top, revOf(t));
    }
    return top;
  }
  const incomingFp = (e) => (e.incoming.kind === 'tombstone' ? '' : fingerprint(e.incoming.record, e.collection));
  /** Keep, per key, the highest incoming rev; at an equal rev a tombstone, then the greater fingerprint. */
  function keepHighest(map, entry) {
    const k = keyOfPull(entry.collection, entry.id);
    const was = map.get(k);
    if (!was) { map.set(k, entry); return; }
    if (entry.incomingRev !== was.incomingRev) { if (entry.incomingRev > was.incomingRev) map.set(k, entry); return; }
    const et = entry.incoming.kind === 'tombstone', wt = was.incoming.kind === 'tombstone';
    if (et !== wt) { if (et) map.set(k, entry); return; }
    if (!et && incomingFp(entry) > incomingFp(was)) map.set(k, entry);
  }
  const sortedPull = (map) => Array.from(map.values())
    .sort((a, b) => (a.collection < b.collection ? -1 : a.collection > b.collection ? 1 : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));

  /** May this incoming change be judged at all (see the block above)? */
  function judgeable(local, coll, id, incomingRec, incomingRev, appendOnly) {
    if (!isRecordCollection(local || {}, coll) || appendOnly.has(coll) || typeof id !== 'string') return false;
    if (safeRev(incomingRev) === null) return false;
    const cur = firstById(local, coll, id);
    if (cur) {
      if (safeRev(cur.rev) === null) return false;
      // An older EDIT, or one already answered. Never a delete: a tombstone wins whatever its rev, so
      // a delete at a lower rev still takes the record, and its loss is still recorded (delete_stood).
      if (incomingRec && incomingRev < revOf(cur)) return false;
      if (incomingRec && ORIGIN_KEYED.has(coll) && differentOrigin(cur, incomingRec)) return false;
    } else {
      const tr = tombRevOf(local, coll, id);
      if (tr !== null && tr >= incomingRev) return false;                  // deleted here at or above it
    }
    if (incomingRec && typeof incomingRec.collidedId === 'string') return false;
    return true;
  }
  const appendOnlyOf = (opts) => new Set(Array.isArray(opts && opts.appendOnly) ? opts.appendOnly : []);

  /**
   * → [{ collection, id, baseRev, rev, incomingRev, incoming: { kind: 'delta', record } |
   *   { kind: 'tombstone', tombstone } }], sorted by collection then id. `rev` is the authority's
   * record's rev before the pull (null when it is gone); `baseRev` as staleDeltas echoes it.
   */
  function staleOnPull(local, payloads, opts) {
    if (!opts || opts.authority !== true) return [];
    const appendOnly = appendOnlyOf(opts);
    const found = new Map();
    for (const p of (Array.isArray(payloads) ? payloads : [])) {
      if (!p || p.handlesStale !== true) continue;           // a pusher older than #3053: untouched
      for (const d of (Array.isArray(p.deltas) ? p.deltas : [])) {
        if (!d || !d.record || !judgeable(local, d.collection, d.record.id, d.record, d.record.rev === undefined ? 0 : d.record.rev, appendOnly)) continue;
        const s = staleDeltas(local, { deltas: [d] })[0];
        if (s) keepHighest(found, { ...s, incomingRev: revOf(d.record), incoming: { kind: 'delta', record: d.record } });
      }
      for (const t of (Array.isArray(p.tombstones) ? p.tombstones : [])) {
        if (!t || !judgeable(local, t.collection, t.id, null, t.rev === undefined ? 0 : t.rev, appendOnly)) continue;
        const s = staleDeltas(local, { tombstones: [t] })[0];
        if (s) keepHighest(found, { ...s, incomingRev: revOf(t), incoming: { kind: 'tombstone', tombstone: t } });
      }
    }
    return sortedPull(found);
  }

  /** lib/expense-book.js, where it is loaded (the window's global, or required in Node). */
  function expenseBookModule() {
    if (global.KhaytExpenseBook && typeof global.KhaytExpenseBook.heldByFiled === 'function') return global.KhaytExpenseBook;
    if (typeof require === 'function') { try { return require('./expense-book.js'); } catch (e) { return null; } }
    return null;
  }
  /** A stored category as the filed return reads it: missing, blank and `other` are one bucket. */
  function rawCategory(EB, v) {
    if (v === undefined || v === null || v === '') return 'other';
    const n = typeof v === 'string' ? EB.normaliseCategory(v) : v;
    return n === '' ? 'other' : n;
  }
  /** Absent is absent (undefined and null alike); anything else must be the same value AND type. */
  const sameRaw = (a, b) => ((a === undefined || a === null) ? (b === undefined || b === null) : a === b);
  /** Do two stored expenses differ in what a filed VAT return holds? Raw values, never a form merge. */
  function moneyMovedRaw(EB, a, b) {
    return !sameRaw(a.date, b.date) || !sameRaw(a.amount, b.amount) || !sameRaw(a.vatAmount, b.vatAmount)
      || rawCategory(EB, a.category) !== rawCategory(EB, b.category) || !!a.deleted !== !!b.deleted;
  }

  /**
   * → [{ collection: 'expenses', id, reason: 'filed_period' | 'bad_date', period?, rev, incomingRev,
   * incoming }], as staleOnPull. Authority only; and nothing when the authority cannot read which
   * returns are filed (no settings, no lib/vat-periods.js, or settings lost: settingsLostAt), since
   * it would then bump its own copies over every device's on a guess. No handlesStale gate: a pull
   * answers nobody, and an older pusher simply takes the authority's copy back on its next pull.
   *   - a NEW expense (none in the book) dated in a filed return;
   *   - a CHANGED one whose old or new date is in a filed return, when its raw money fields moved;
   *   - a DELETED one whose date is in a filed return.
   * Where the shop HAS filed returns, a date that is not a readable YYYY-MM-DD day (a number, an
   * instant the raw read does not place, nothing at all on a new expense) is `bad_date`: where it
   * belongs cannot be told, so it is never taken as "not filed".
   */
  function filedOnPull(local, payloads, opts) {
    const o = opts || {};
    if (o.authority !== true) return [];
    const settings = o.settings;
    const EB = expenseBookModule();
    if (!EB || !settings || typeof settings !== 'object' || settings.settingsLostAt) return [];
    if (!isRecordCollection(local || {}, 'expenses') || appendOnlyOf(o).has('expenses')) return [];
    const anyFiled = typeof EB.hasFiledPeriods === 'function' ? EB.hasFiledPeriods(settings) : false;
    // A filed mark, BAD when the shop has filed returns and the date cannot be placed, or null.
    const BAD = { bad: true };
    const placeOf = (raw, required) => {
      if (typeof raw === 'string') {
        const mark = EB.heldByFiled(settings, raw);
        if (mark) return mark;
        return (anyFiled && raw !== '' && !EB.isExpenseDay(raw)) ? BAD : null;
      }
      if (raw === undefined || raw === null) return (anyFiled && required) ? BAD : null;
      return anyFiled ? BAD : null;                       // a number, an object: not a day
    };
    const found = new Map();
    const flag = (id, mark, cur, incomingRev, incoming) => keepHighest(found, Object.assign({
      collection: 'expenses', id, rev: cur ? revOf(cur) : null, incomingRev, incoming,
    }, mark === BAD ? { reason: 'bad_date' } : { reason: 'filed_period', period: mark.period }));
    const ao = appendOnlyOf(o);
    for (const p of (Array.isArray(payloads) ? payloads : [])) {
      if (!p) continue;
      for (const d of (Array.isArray(p.deltas) ? p.deltas : [])) {
        if (!d || d.collection !== 'expenses' || !d.record || typeof d.record.id !== 'string') continue;
        if (!judgeable(local, 'expenses', d.record.id, d.record, d.record.rev === undefined ? 0 : d.record.rev, ao)) continue;
        const cur = firstById(local, 'expenses', d.record.id);
        if (!cur) {
          const mark = placeOf(d.record.date, true);
          if (mark) flag(d.record.id, mark, null, revOf(d.record), { kind: 'delta', record: d.record });
          continue;
        }
        if (!moneyMovedRaw(EB, cur, d.record)) continue;
        const was = placeOf(cur.date, false);
        const mark = (was && was !== BAD) ? was : (placeOf(d.record.date, false) || was);
        if (mark) flag(d.record.id, mark, cur, revOf(d.record), { kind: 'delta', record: d.record });
      }
      for (const t of (Array.isArray(p.tombstones) ? p.tombstones : [])) {
        if (!t || t.collection !== 'expenses' || typeof t.id !== 'string') continue;
        if (!judgeable(local, 'expenses', t.id, null, t.rev === undefined ? 0 : t.rev, ao)) continue;
        const cur = firstById(local, 'expenses', t.id);
        const mark = cur && placeOf(cur.date, false);
        if (mark) flag(t.id, mark, cur, revOf(t), { kind: 'tombstone', tombstone: t });
      }
    }
    return sortedPull(found);
  }

  /**
   * KEEP THE AUTHORITY'S COPY, after the pull's fold. `before`: the book before the pull; `after`:
   * the same book with the pull folded in (MUTATED here); `flagged`: staleOnPull's and filedOnPull's
   * lists together. Per key (a filed or bad_date reason over a stale one when both name it):
   *   - a TOMBSTONE for the key, here before the pull or arriving in it, always wins: the delete
   *     stands everywhere (a tombstone elsewhere refuses any re-add, whatever its rev). When the
   *     authority had the record it keeps it whole as a loss (`delete_stood`, `record`) for the owner
   *     to add again; the key is not in `replaced`. Lifting a tombstone from a payload waits until a
   *     receiver can verify the payload came from the server-recorded bookAuthority.
   *   - the authority had the record, and the change is an EDIT: its own copy goes back, re-stamped
   *     `rev = max(local, incoming) + 1` (the incoming rev is at or above its own: judgeable) and
   *     `updatedAt = nextUpdatedAt(its own, now)`. Its own copy keeps its own secrets.
   *   - the authority did not have it (deleted here, or a new expense into a filed return): the
   *     record is removed and a tombstone written at `max(any tombstone, incoming) + 1`.
   * → { losses: [{ kind: 'replaced', collection, id, reason, period?, incomingRev, incoming } |
   *   { kind: 'delete_stood', ..., record }], replaced: [{ collection, id, rev }] (the incoming revs
   *   beaten, for the authority's next push to carry; a pushing device DISPLAYS them only, never acts
   *   on them: nothing authenticates them yet) }.
   */
  function keepOnPull(before, after, flagged, opts) {
    const now = (opts && opts.now) || nowIso();
    const byKey = new Map();
    const rank = (r) => (r === 'filed_period' ? 2 : r === 'bad_date' ? 1 : 0);
    for (const f of (Array.isArray(flagged) ? flagged : [])) {
      if (!f || typeof f.id !== 'string' || !isRecordCollection(before || {}, f.collection) || !isRecordCollection(after || {}, f.collection)) continue;
      if (!f.incoming || (f.incoming.kind !== 'delta' && f.incoming.kind !== 'tombstone') || safeRev(f.incomingRev) === null) continue;
      const reason = (f.reason === 'filed_period' || f.reason === 'bad_date') ? f.reason : 'stale';
      const entry = { ...f, reason };
      const k = keyOfPull(f.collection, f.id);
      const was = byKey.get(k);
      if (!was) { byKey.set(k, entry); continue; }
      const m = new Map(); m.set(k, was); keepHighest(m, entry);
      const pick = m.get(k);
      const top = rank(was.reason) >= rank(reason) ? was : entry;
      byKey.set(k, { ...pick, reason: top.reason, period: top.period });
    }
    const out = { losses: [], replaced: [] };
    if (!Array.isArray(after.tombstones)) after.tombstones = [];
    for (const f of sortedPull(byKey)) {
      const coll = f.collection, id = f.id;
      const mine = firstById(before, coll, id);
      const incRev = f.incomingRev;
      if (!Array.isArray(after[coll])) after[coll] = [];
      const arr = after[coll];
      const tombBefore = tombRevOf(before, coll, id), tombAfter = tombRevOf(after, coll, id);
      const tombed = f.incoming.kind === 'tombstone' || tombBefore !== null || tombAfter !== null;
      const withPeriod = (loss) => { if (f.reason === 'filed_period' && f.period) loss.period = f.period; return loss; };
      if (mine && tombed) {
        // The delete stands (Amendment 3); the record is kept as a loss. When what was judged is an EDIT
        // above the tombstone (a delete and a later stale edit in one pull), the tombstone goes above that
        // edit too (review 2), so the delete reaches devices that took the edit, and a replay is answered.
        const tombTop = Math.max(tombBefore === null ? 0 : tombBefore, tombAfter === null ? 0 : tombAfter);
        if (f.incoming.kind === 'delta' && incRev >= tombTop) {
          after.tombstones = after.tombstones.filter((t) => !(t && t.collection === coll && t.id === id));
          after.tombstones.push({ id, collection: coll, rev: incRev + 1, deletedAt: now });
          for (let i = arr.length - 1; i >= 0; i--) if (arr[i] && arr[i].id === id) arr.splice(i, 1);
        }
        out.losses.push(withPeriod({ kind: 'delete_stood', collection: coll, id, reason: f.reason, incomingRev: incRev,
          incoming: f.incoming, record: JSON.parse(JSON.stringify(mine)) }));
        continue;
      }
      if (mine) {
        const kept = JSON.parse(JSON.stringify(mine));
        kept.rev = Math.max(revOf(mine), incRev) + 1;
        kept.updatedAt = nextUpdatedAt(mine.updatedAt, now);
        const at = arr.findIndex((r) => r && r.id === id);
        if (at === -1) arr.push(kept); else arr[at] = kept;
      } else {
        for (let i = arr.length - 1; i >= 0; i--) if (arr[i] && arr[i].id === id) arr.splice(i, 1);
        const top = Math.max(tombBefore === null ? 0 : tombBefore, tombAfter === null ? 0 : tombAfter, incRev) + 1;
        after.tombstones = after.tombstones.filter((t) => !(t && t.collection === coll && t.id === id));
        after.tombstones.push({ id, collection: coll, rev: top, deletedAt: now });
      }
      out.losses.push(withPeriod({ kind: 'replaced', collection: coll, id, reason: f.reason, incomingRev: incRev, incoming: f.incoming }));
      out.replaced.push({ collection: coll, id, rev: incRev });
    }
    return out;
  }

  /**
   * THE PUSHING DEVICE'S NOTICE (Dev Hub review 3): "your change to X was replaced" only when an
   * authority's payload names, in its `replaced` envelope, EXACTLY a rev this device pushed. A
   * later edit on the authority (a higher rev, a different copy, no envelope) is never a notice.
   * `pushed`: [{ collection, id, rev }] this device sent. → the matches, in pushed order.
   */
  function replacedNotices(pushed, payloads) {
    const named = new Set();
    for (const p of (Array.isArray(payloads) ? payloads : [])) {
      for (const r of (p && Array.isArray(p.replaced) ? p.replaced : [])) {
        if (r && r.collection && typeof r.id === 'string') named.add(keyOfPull(r.collection, r.id) + '\u0000' + revOf(r));
      }
    }
    return (Array.isArray(pushed) ? pushed : [])
      .filter((x) => x && named.has(keyOfPull(x.collection, x.id) + '\u0000' + revOf(x)));
  }

  /**
   * A FROZEN CREDIT NOTE STAYS FROZEN (#3197 re-check). A credit note is frozen when its paper is
   * first issued: `issuedAt`, the `issued` snapshot (its QR mark inside it), its `vat` figures and its
   * `number`. A copy of the job saved or synced from before that (a stale window save, a device that
   * had not seen the print) holds the note without them, and taking that copy whole would unfreeze it:
   * the next print would freeze it again under a NEW date. So for each note `winner` holds UNFROZEN (no
   * `issuedAt`), the frozen set is taken from `other`'s note of the same id, whatever the revs. The
   * winner's other fields are its own. → `winner`, or a copy of it when a note was taken back.
   */
  const FROZEN_NOTE_FIELDS = ['issuedAt', 'issued', 'vat'];
  function keepFrozenCreditNotes(winner, other) {
    if (!winner || typeof winner !== 'object' || !Array.isArray(winner.creditNotes)) return winner;
    const theirs = new Map();
    for (const n of (other && Array.isArray(other.creditNotes) ? other.creditNotes : [])) {
      if (n && n.id != null && typeof n.issuedAt === 'string' && n.issuedAt) theirs.set(String(n.id), n);
    }
    if (!theirs.size) return winner;
    let changed = false;
    const notes = winner.creditNotes.map((n) => {
      if (!n || n.id == null || (typeof n.issuedAt === 'string' && n.issuedAt)) return n;
      const f = theirs.get(String(n.id));
      if (!f) return n;
      changed = true;
      const next = Object.assign({}, n);
      for (const k of FROZEN_NOTE_FIELDS) if (f[k] !== undefined) next[k] = JSON.parse(JSON.stringify(f[k]));
      if (!(typeof next.number === 'string' && next.number) && typeof f.number === 'string' && f.number) next.number = f.number;
      return next;
    });
    return changed ? Object.assign({}, winner, { creditNotes: notes }) : winner;
  }

  /* ── AN EDIT FROM ANOTHER DEVICE THAT THIS BOOK'S NEWER COPY REPLACED (Dec 2026) ─────────────────
   *
   * The shop saves a job twice before it syncs (version 9). A phone records a payment on version 7 and
   * sends 8, and the cloud takes it. Then 9 beats 8, here and everywhere: the payment is gone. Which
   * copy wins does not change; that it cost something is now said, and the losing copy is kept.
   *
   * ONE RULE for a pull and for a send (a host that reads the cloud and sends its higher versions asks it
   * before it overwrites): replacedByOurs(ours, theirs, { collection, base, held }).
   *   `base`: the version both sides last agreed on, null when nobody knows.
   *   `held`: true when this book once held exactly `theirs` (noteHeld); false when it held ANOTHER copy
   *   under that version; null when nobody knows.
   * → null when nothing was lost, else { key, money }.
   *   - Same content, or a copy this book held: null.
   *   - `theirs` at or below `base`: the ordinary old copy the cloud keeps until this book is sent. null,
   *     unless `held` is false: two devices both made that version (8 sent here, 9 not yet; a phone still
   *     on 7 sent its own 8), and theirs is somebody else's edit.
   *   - `base` not known: only said when `theirs` holds money ours lacks. An old copy looks the same.
   *   `key` names the edit, so a host says it once however often the cloud sends it.
   *   `money`: payments and refunds on a job that ours does not have (missingMoney). It is a QUESTION for
   *   the shop, never added: a payment somebody took off here looks exactly the same.
   */
  const milliOf = (v) => Math.round((Number.isFinite(+v) ? +v : 0) * 1000);
  /** A stored day, or a moment as the day it is where the shop is; null when there is none. */
  function dayOf(v) {
    if (v === undefined || v === null || v === '') return null;
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    if (isNaN(d.getTime())) return s.slice(0, 10);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  /**
   * Money a job says came in or went back, one row each, in thousandths: { type, amount, at, method, loose,
   * extra }. A reversal is its own row in the log and leaves the payment's own row standing, so a payment
   * the shop cleared is still here. `loose`: a row standing for money with no row of its own (an older
   * record, a combined first entry), matched on amount and day, whatever its method.
   */
  function moneyRows(job) {
    const j = job && typeof job === 'object' ? job : {};
    const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
    const out = [];
    const add = (type, amount, at, method, loose, extra) => {
      if (amount > 0) out.push({ type, amount, at: dayOf(at), method: method || null, loose: !!loose, extra: !!extra });
    };
    const pav = j.paidAfterVoid && typeof j.paidAfterVoid === 'object' ? j.paidAfterVoid : {};
    const op = j.overpaid && typeof j.overpaid === 'object' ? j.overpaid : {};
    const log = list(j.paymentLog);
    let logged = 0;
    const lowered = [];
    for (const e of log) {
      const a = milliOf(e.amount);
      logged += a;
      if (a < 0) lowered.push({ amount: -a, at: dayOf(e.at) });
      else add('payment', a, e.noDate === true ? null : e.at, e.method, e.combined === true);
    }
    // Paid and not in the log (an older app, or a job from before the log): one row for the rest.
    add('payment', milliOf(j.paidAmount) - milliOf(pav.amount) - logged, j.paidAt, j.paymentMethod, true);
    const after = list(pav.receipts);
    if (after.length) for (const r of after) add('payment', milliOf(r.amount), r.at, r.method, !r.method);
    else add('payment', milliOf(pav.amount), pav.at, null, true);
    // Kept above the bill. Not when the log shows the same sum taken off the job that day: that is money
    // already counted, moved here by a price cut or a credit note.
    for (const r of list(op.receipts)) {
      const a = milliOf(r.gross !== undefined && r.gross !== null ? r.gross : r.amount);
      const at = dayOf(r.at);
      const i = lowered.findIndex((x) => x.amount === a && x.at === at);
      if (i !== -1) { lowered.splice(i, 1); continue; }
      add('payment', a, r.at, r.method, !r.method, true);
    }
    // A carry onto another job is no refund.
    for (const r of list(op.refunds).concat(list(pav.refunds))) if (r.kind !== 'carried') add('refund', milliOf(r.amount), r.at, r.method, !r.method);
    return out;
  }
  /**
   * What `theirs` holds and `ours` lacks: rows matched on type, amount, day and method, each used once, so
   * two equal payments against one is one missing. → [{ type, amount, at, method }], the job's currency.
   */
  function missingMoney(ours, theirs, known) { return unmatchedMoney(Array.isArray(known) ? known.slice() : moneyRows(ours), theirs); }
  /** missingMoney, on `have` (used up in place: what is left of it had no match in `theirs`). */
  function unmatchedMoney(have, theirs) {
    const want = moneyRows(theirs);
    const left = [];
    const take = (w, loose) => {
      const i = have.findIndex((h) => h.type === w.type && h.amount === w.amount
        && (h.at === w.at || (loose && (h.at === null || w.at === null)))
        && (h.method === w.method || (loose && (h.loose || w.loose))));
      if (i === -1) return false;
      have.splice(i, 1);
      return true;
    };
    for (const w of want.filter((x) => !take(x, false))) if (!take(w, true)) left.push(w);
    // One payment the bill split in two (what the job took, and what was kept above it) is one payment.
    const out = left.filter((x) => !x.extra);
    for (const x of left.filter((y) => y.extra)) {
      const with_ = out.find((o) => o.type === 'payment' && !o.extra && !o.joined && o.at === x.at && o.method === x.method);
      if (with_) { with_.amount += x.amount; with_.joined = true; } else out.push(x);
    }
    return out.map((x) => ({ type: x.type, amount: x.amount / 1000, at: x.at, method: x.method }));
  }

  /**
   * THE COPY HERE IS REPLACED BY ANOTHER DEVICE'S (rule R1, Dev Hub Dec 24): the payments and refunds it held
   * and the incoming one lacks. Whatever the versions say, and also when the version agreed with the cloud is
   * not known, that money is on no other copy: the copy is kept and the money is named.
   * A total with no rows of its own (a payment plan, an older job) grows without a trace, so against such a
   * total in the incoming copy only the shortfall counts.
   * → null | { key, money }
   */
  function moneyTaken(ours, theirs) {
    if (!ours || !theirs) return null;
    const have = moneyRows(theirs);
    const loose = moneyRows(ours).filter((x) => x.loose && x.type === 'payment');
    let money = unmatchedMoney(have, ours);
    if (money.length && loose.length) {
      let more = have.filter((x) => x.loose && x.type === 'payment').reduce((s, x) => s + x.amount, 0);
      money = money.map((m) => {
        const milli = milliOf(m.amount);
        if (m.type !== 'payment' || !more || !loose.some((x) => x.amount === milli && x.at === m.at)) return m;
        const cover = Math.min(more, milli);
        more -= cover;
        return Object.assign({}, m, { amount: (milli - cover) / 1000 });
      }).filter((m) => m.amount > 0);
    }
    return money.length ? { key: `own:${ours.id}:${revOf(ours)}:${shortHash(fingerprint(ours, 'printLog'))}`, money } : null;
  }

  /**
   * The conflicts still to be said, against `jobs` as they are NOW: money of a copy replaced here (`own`) that
   * is in the job again is not asked for a second time.
   */
  function stillTaken(conflicts, jobs) {
    const now = new Map();
    for (const j of Array.isArray(jobs) ? jobs : []) if (j && typeof j.id === 'string' && !now.has(j.id)) now.set(j.id, j);
    return (conflicts || []).map((c) => {
      if (!c || c.own !== true || !now.has(c.id)) return c;
      const lost = moneyTaken(c.discarded, now.get(c.id));
      return lost ? Object.assign({}, c, { money: lost.money }) : null;
    }).filter(Boolean);
  }
  /** FNV-1a, 32 bits, over the UTF-16 units: eight hex digits. A name for an edit, not a secret. */
  function shortHash(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(16).padStart(8, '0');
  }
  function replacedByOurs(ours, theirs, info) {
    const { collection, base, held } = info || {};
    if (!ours || !theirs || held === true) return null;
    const fp = fingerprint(theirs, collection);
    if (fp === fingerprint(ours, collection) || onlyNoted(collection, ours, keepSecrets(ours, theirs))) return null;
    const known = typeof base === 'number';
    if (known && revOf(theirs) <= base && held !== false) return null;
    const money = collection === 'printLog' ? missingMoney(ours, theirs) : [];
    if (!known && !money.length) return null;
    return { key: `${collection}:${theirs.id}:${revOf(theirs)}:${shortHash(fp)}`, money };
  }

  /**
   * The same question for a record DELETED here: did the delete take another device's edit along?
   * refusedByDelete(tombRev, theirs, { collection, base, held }) → null | { key, money }.
   *   A version above the one the delete saw is an edit, as is one above `base`, or one this book held
   *   ANOTHER copy of. A copy this book held, or one nobody can place, is the cloud's old copy: null.
   *   `money`: the payments and refunds on that copy the job did not have here when it was deleted
   *   (`had`, its moneyRows then); all of them when that is not known.
   */
  function refusedByDelete(tombRev, theirs, info) {
    const { collection, base, held, had } = info || {};
    if (!theirs) return null;
    const rev = revOf(theirs);
    if (!(rev > tombRev)) {
      if (held === true) return null;
      if (held !== false && !(typeof base === 'number' && rev > base)) return null;
    }
    const money = collection === 'printLog' ? missingMoney({}, theirs, had) : [];
    return { key: `${collection}:${theirs.id}:${rev}:${shortHash(fingerprint(theirs, collection))}`, money };
  }

  /**
   * A phone's changes over the shop's Wi-Fi that left no trace: its copy of a job lost to the book's newer
   * one. `book` is the book AFTER the fold. Only money is said: the main process does not know which
   * versions the book held, so a push sent twice looks like an old copy.
   * → [{ key, money, record, collection, id, replacedBy }]
   */
  function replacedOverWifi(book, payload) {
    const jobs = new Map();
    for (const r of (book && Array.isArray(book.printLog) ? book.printLog : [])) if (r && typeof r.id === 'string' && !jobs.has(r.id)) jobs.set(r.id, r);
    const out = [];
    for (const d of (payload && Array.isArray(payload.deltas) ? payload.deltas : [])) {
      const theirs = d && d.collection === 'printLog' && d.record && typeof d.record === 'object' ? d.record : null;
      const ours = theirs ? jobs.get(theirs.id) : null;
      const lost = ours ? replacedByOurs(ours, theirs, { collection: 'printLog', base: null, held: null }) : null;
      if (lost) out.push({ key: lost.key, money: lost.money, record: theirs, collection: 'printLog', id: theirs.id, replacedBy: ours });
    }
    return out;
  }

  /** What a notice calls a record: its own name, a spool's brand and material, else its id. */
  function noticeName(r, id) {
    const x = r || {};
    const spool = [x.brand, x.material].filter((v) => typeof v === 'string' && v.trim()).join(' ');
    return String(x.project || x.name || x.title || spool || id || '').slice(0, 40);
  }

  /** Another device's copy with money ours lacked, taken by a delete made on yet another device. */
  const awayMoney = (c) => c.deletedAway === true && Array.isArray(c.money) && c.money.length > 0;
  /** This book's own copy, replaced, with money the copy in its place lacks (moneyTaken). */
  const ownMoney = (c) => c.own === true && Array.isArray(c.money) && c.money.length > 0;

  /**
   * The edits of other devices this book lost, for the host to say: refused because this book's copy is
   * newer, or because the record was deleted here (`deleted`); or gone with a delete made on another device
   * (`away`, only with money: one without is said by summarizeDiscardedEdits).
   * And the other way round (`own`): this book's copy, replaced, held money the other lacks.
   * → [{ key, collection, id, name, record, money, deleted, away, own, apart }]. `record` is the copy that lost.
   */
  function summarizeReplacedByOurs(conflicts) {
    return (conflicts || []).filter((c) => c && (c.kind === 'ours_over_incoming' || c.deletedHere === true || awayMoney(c) || ownMoney(c))).map((c) => {
      const r = c.discarded || {};
      return { key: c.key, collection: c.collection, id: c.id, record: r, money: c.money || [], name: noticeName(r, c.id), deleted: c.deletedHere === true, away: c.deletedAway === true, own: c.own === true, apart: c.apart === true };
    });
  }

  function applyDeltas(snapshot, payload, opts) {
    opts = opts || {};
    const appendOnly = new Set(opts.appendOnly || []);
    const scope = opts.scope;
    // `recorded`: tombstones this merge added, raised or trimmed. They change
    // the book without applying or removing a record, so a host that skips
    // saving a merge that changed nothing has to count them (cloud-sync.js).
    const result = { applied: 0, skipped: 0, removed: 0, recorded: 0, conflicts: [], touched: [] };
    // Which records were applied (#3213 review): a host that settles after a merge reads only these.
    const touch = (coll, rec) => { if (rec && rec.id != null) result.touched.push({ collection: coll, id: String(rec.id) }); };
    // Settle equal-rev ties by stamping (see the tie branch). Off unless the host knows every
    // device in the shop stamps; off, the result and the book are exactly what they were.
    const stampTies = opts.stampTies === true;
    const winnerSends = opts.winnerSends === true;
    // {"collection:id": rev}: what the host's retained server copy held, for records the index has no
    // baseline for (see remote_over_local_edit). Absent: as before.
    const baseRevs = opts && opts.baseRevs && typeof opts.baseRevs === 'object' ? opts.baseRevs : null;
    if (stampTies) result.stamped = [];
    // Say what this book's newer copy cost another device (replacedByOurs). Only a merge into the shop's
    // book asks (lib/cloud-inbox.js); folding the server's own chain never does. The host's record of what
    // the server held comes first: it names only records changed there since, by somebody else.
    const saysReplaced = opts.saysReplaced === true;
    // The other way round: money on this book's copy that the copy taken in its place lacks (moneyTaken).
    // Asked by the same merge, and by a phone's fold (lib/lan-store-deltas.js, saysTaken).
    const takenConflict = (coll, ours, theirs) => {
      const lost = coll === 'printLog' && (saysReplaced || opts.saysTaken === true) ? moneyTaken(ours, theirs) : null;
      return lost ? { own: true, key: lost.key, money: lost.money } : null;
    };
    const replacedConflict = (coll, ours, theirs, tied) => {
      if (!saysReplaced) return null;
      const k = coll + ':' + theirs.id;
      let base = baseRevs && typeof baseRevs[k] === 'number' ? baseRevs[k] : syncedRevOf(coll, theirs.id, scope);
      // Two edits at one rev were both made on the rev before it, whatever is remembered: a tie an older Khayt
      // left behind is replaced now, so it is named now.
      if (tied) base = Math.min(base === null || base === undefined ? Infinity : base, revOf(theirs) - 1);
      const lost = replacedByOurs(ours, theirs, { collection: coll, base, held: wasHeld(coll, theirs, scope) });
      return lost ? { collection: coll, id: theirs.id, kind: 'ours_over_incoming', localRev: revOf(ours), incomingRev: revOf(theirs),
        tookIncoming: false, discarded: theirs, discardedSide: 'incoming', key: lost.key, money: lost.money } : null;
    };

    // An edit refused by a delete in this book (refusedByDelete). `deletedHere`: the payload does not know of
    // the delete, or this process saw it made; otherwise it was made on another device.
    // This book's copy, as it was before this merge took another device's newer one: "collection:id" → record.
    // A delete in the same payload then removes THEIR copy, not ours (see the tombstones below).
    const tookOver = new Map();
    const noteTaken = (coll, before) => { const k = coll + ':' + before.id; if (saysReplaced && !tookOver.has(k)) tookOver.set(k, before); };
    const sentTombs = saysReplaced ? new Set(((payload && payload.tombstones) || []).filter((t) => t && t.collection).map((t) => t.collection + ':' + t.id)) : null;
    const refusedConflict = (coll, tomb, theirs) => {
      const plain = { collection: coll, id: theirs.id, kind: 'delete_over_edit',
        tombRev: revOf(tomb), localRev: revOf(theirs), discarded: theirs,
        // The record discarded is the OTHER device's edit, refused by a delete made here
        // (#3071 review f): not a record of this book removed.
        discardedSide: 'incoming' };
      if (!saysReplaced) return revOf(theirs) > revOf(tomb) ? plain : null;
      const k = coll + ':' + theirs.id;
      const idx = scopeIndex(scope);
      const gone = (idx.gone && idx.gone.get(k)) || null;
      const base = baseRevs && typeof baseRevs[k] === 'number' ? baseRevs[k] : (gone ? gone.syncedRev : undefined);
      const lost = refusedByDelete(revOf(tomb), theirs, { collection: coll, base, held: heldIn(gone, theirs), had: gone ? gone.money : undefined });
      return lost ? Object.assign(plain, { key: lost.key, money: lost.money }, gone || !sentTombs.has(k) ? { deletedHere: true } : {}) : null;
    };

    // Deletes this side already knows about. The tombstone rule below ("a delete
    // must not be undone by a stale delta re-adding the record") only ever
    // covered tombstones arriving IN the payload — never the ones the target
    // already holds. So a record deleted here and not yet seen by the peer came
    // straight back through the unseen-record branch: pullMerge() on unlock or
    // after a 409 re-added every client, order or spool the shop had just
    // deleted, and the next save persisted the resurrection.
    const localTombs = new Map();
    for (const t of (Array.isArray(snapshot.tombstones) ? snapshot.tombstones : [])) {
      // A ledger record is never deleted (NEVER_DELETED, Phase 0.2): a tombstone for one, whatever
      // wrote it, refuses nothing, or a re-add of the record would be turned away for ever.
      if (t && t.collection && t.id && !NEVER_DELETED.includes(t.collection)) localTombs.set(t.collection + ':' + t.id, t);
    }

    /* WHERE A RECORD IS, BY ITS ID, without scanning the collection.
     *
     * Every delta asked `arr.findIndex(r => r.id === id)`, and a pull sends
     * every record as a delta: on a 16k-model library a pull that changed
     * nothing compared 16k ids against 16k rows, ~0.4 s of the ~1.1 s merge on
     * the window's thread (desktop measurement, Nov 30). Now one map per
     * collection, built on first use, giving EXACTLY what findIndex gave: the
     * FIRST row with that id (a collection holding a duplicate id still
     * resolves to the first). It is kept true as the merge writes: a push adds
     * its index (only ever for an id not there, so "first" holds); a
     * replacement in place keeps its id (keepSecrets copies the incoming id);
     * a splice shifts every later row, so the map is dropped and rebuilt on
     * the next lookup. Nothing else writes these arrays in here. */
    const idIndex = new Map();
    const indexFor = (arr) => {
      let m = idIndex.get(arr);
      if (!m) {
        m = new Map();
        for (let k = 0; k < arr.length; k++) {
          const r = arr[k];
          if (r && !m.has(r.id)) m.set(r.id, k);
        }
        idIndex.set(arr, m);
      }
      return m;
    };
    const indexOfId = (arr, id) => { const k = indexFor(arr).get(id); return k === undefined ? -1 : k; };
    const pushed = (arr) => {
      const m = idIndex.get(arr);
      const r = arr[arr.length - 1];
      if (m && r && !m.has(r.id)) m.set(r.id, arr.length - 1);
    };

    for (const d of (payload && payload.deltas) || []) {
      const coll = d && d.collection;
      let incoming = d && d.record;
      if (!coll || !incoming || typeof incoming.id !== 'string') { result.skipped++; continue; }
      if (!isRecordCollection(snapshot, coll)) { result.skipped++; continue; }
      if (!Array.isArray(snapshot[coll])) snapshot[coll] = [];
      const arr = snapshot[coll];
      let i = indexOfId(arr, incoming.id);
      if (ORIGIN_KEYED.has(coll)) {
        if (i !== -1 && differentOrigin(arr[i], incoming)) {
          // Same id, different job: keep both (see "TWO RECORDS, ONE ID").
          const asId = collisionId(incoming);
          const local = arr[i];
          incoming = Object.assign({}, incoming, { id: asId, collidedId: incoming.id });
          // One id, so perhaps one worked-out code: two customers never share a page. It gets its own when used.
          if (codeOf(incoming) && codeOf(incoming) === codeOf(local) && opts.asSent !== true) for (const k of CODE_FIELDS) delete incoming[k];
          i = indexOfId(arr, asId);
          if (i === -1) {
            result.conflicts.push({
              collection: coll, id: incoming.collidedId, kind: 'id_collision',
              storedAs: asId, kept: local, incoming,
            });
          }
        } else if (i === -1 && typeof incoming.collidedId === 'string') {
          // Another computer filed one of OUR jobs under a collision id. The job
          // is already here under its own id; taking the copy would list it twice.
          const ownAt = indexOfId(arr, incoming.collidedId);
          const own = ownAt === -1 ? undefined : arr[ownAt];
          if (own && sameOrigin(own, incoming)) { result.skipped++; continue; }
        }
      }
      if (i === -1) {
        const tomb = localTombs.get(coll + ':' + incoming.id);
        if (tomb) {
          // Deleted here. Stay deleted — symmetrical with the incoming-tombstone
          // rule, so both devices converge on "gone" instead of one resurrecting
          // it forever. Announce it only when a real edit is being discarded: an
          // incoming rev at or below the one the delete saw is usually the peer
          // echoing back a record it has not yet learned is gone (refusedByDelete
          // tells the two apart).
          const refused = refusedConflict(coll, tomb, incoming);
          if (refused) result.conflicts.push(refused);
          result.skipped++;
          continue;
        }
        arr.push(incoming); pushed(arr); result.applied++; touch(coll, incoming); noteSynced(coll, incoming, scope); continue;
      }
      if (appendOnly.has(coll)) { result.skipped++; continue; }
      const held = arr[i];   // this device's copy before the rule below decides
      const curRev = revOf(arr[i]);
      const inRev = revOf(incoming);
      if (inRev > curRev) {
        // A higher rev wins — that has always been the rule and it does not change
        // here. What changes is that we notice when winning costs something.
        //
        // `rev` is a per-record counter, not a causal clock, so "higher" does not
        // mean "descended from". A peer that edited the same record twice arrives
        // at rev 7 while this device sits at its own rev 6 from a single edit, and
        // that edit was overwritten with nothing said anywhere. The shop's
        // corrected phone number simply stopped existing, on one machine.
        //
        // syncedRev is the version the server last had from us. If the local rev
        // has moved past it, this record holds work the incoming version cannot
        // contain. Same outcome, but the discarded copy is handed to the host so
        // someone can be told. An unknown baseline says nothing: see syncedRevOf.
        // The in-memory baseline, or, when this process has none (the first pull after a relaunch:
        // the index is rebuilt by seedIndex from the book, which holds no syncedRev), the rev the
        // host's own retained copy of the server held for it (opts.baseRevs: lib/cloud-backend.js
        // pull, from its persisted server view). Without either, an unsent edit made before a
        // quit was overwritten unreported (#3069-era audit, item 2).
        let base = syncedRevOf(coll, incoming.id, scope);
        if (base === null && baseRevs && typeof baseRevs[coll + ':' + incoming.id] === 'number') base = baseRevs[coll + ':' + incoming.id];
        const taken = takenConflict(coll, arr[i], incoming);
        if (taken || (base !== null && curRev > base && fingerprint(incoming, coll) !== fingerprint(arr[i], coll)
          && !onlyNoted(coll, arr[i], keepSecrets(arr[i], incoming)))) {
          result.conflicts.push({
            collection: coll, id: incoming.id, kind: 'remote_over_local_edit',
            localRev: curRev, incomingRev: inRev, syncedRev: base,
            discarded: arr[i], tookIncoming: true, ...(taken || {}),
          });
        }
        noteTaken(coll, held);
        arr[i] = keepSecrets(arr[i], incoming); result.applied++; touch(coll, incoming);
        noteSynced(coll, incoming, scope);
      }
      else if (inRev < curRev) {
        result.skipped++;
        const lost = replacedConflict(coll, arr[i], incoming);
        if (lost) result.conflicts.push(lost);
      }
      else {
        // Same rev, different content: two devices edited independently from the
        // same base. Skipping used to mean each device kept its own copy and
        // they diverged permanently, with nothing to tell anyone.
        //
        // One of the two edits is lost either way — `rev` is a per-record counter,
        // not a causal clock, so there is no information here to merge on. What
        // this does buy is CONVERGENCE: every device applies the same rule and
        // ends up with the same record, instead of each believing it is right.
        // Tie-break on updatedAt, then on a stable fingerprint compare so the
        // outcome never depends on who pulled first.
        if (!sameContent(coll, arr[i], incoming)) {
          const curT = String(arr[i].updatedAt || '');
          const inT = String(incoming.updatedAt || '');
          const takeIncoming = inT !== curT
            ? inT > curT
            // Alike but for the code: the copy that has the right one, so the copy sent for it is taken.
            : coll === 'printLog' && apartInCode(arr[i], incoming) ? codeSide(arr[i], incoming) < 0
            : fingerprint(incoming, coll) > fingerprint(arr[i], coll);
          const before = arr[i];   // this device's copy, kept for the report if the tie takes the other
          // Read before anything is stamped below: a stamp moves the baseline it is judged by.
          const tieLost = takeIncoming ? null : replacedConflict(coll, before, incoming, winnerSends && inT !== curT);
          if (takeIncoming) noteTaken(coll, before);
          if (stampTies) {
            // SETTLING A TIE IS AN EDIT MADE ON TOP OF THE INCOMING COPY (opts.stampTies, Dec 2026).
            // Whichever copy wins, the content this device now holds differs from one side's at
            // the SAME rev, which is two holes: a phone that pulled that rev passes the baseRev
            // check (staleDeltas) against content it never saw, and a copy that wins LOCALLY never
            // leaves this device (the outbox sends only a higher rev), so the devices stay apart
            // for good. So the kept copy gets rev = inRev + 1 and keeps the winner's updatedAt, on
            // BOTH sides of the tie. Every device picks the same winner and stamps the same rev,
            // so when two stamps meet it is a re-send (a skip); anyone else applies a stamp as an
            // ordinary higher rev, never a tie, so it is never stamped again.
            //
            // GATED, default off (= the rule without it, byte for byte). A device on an older lib
            // that wins a tie locally does not stamp and does not send, so a newer device's stamp
            // at the rev it is about to edit at would strand that edit: a payment kept on one
            // machine and later erased with nothing said. The host turns this on only when every
            // device in the shop stamps (the cloud's `tieStamp` on the reply that brought the tie).
            // Turning it OFF is not free either: a stamp still in the chain then meets devices that
            // no longer stamp, so one that edited at that rev and wins the tie locally strands the
            // edit the same way, until every device has pulled past the stamp. Low-probability (it
            // takes an old client attaching, which is the mixed case anyway), and not closed here.
            const kept = takeIncoming ? keepSecrets(arr[i], incoming) : arr[i];
            const stamped = Object.assign({}, kept, { rev: inRev + 1 });
            arr[i] = stamped; result.applied++; touch(coll, stamped);
            noteStamped(coll, stamped, takeIncoming ? inRev + 1 : inRev, scope);
            result.stamped.push({ collection: coll, id: incoming.id, rev: inRev + 1, baseRev: inRev, kept: takeIncoming ? 'incoming' : 'local' });
          }
          else if (takeIncoming) { arr[i] = keepSecrets(arr[i], incoming); result.applied++; touch(coll, incoming); noteSynced(coll, incoming, scope); }
          else if (winnerSends && inT !== curT) {
            // OURS WON, SO OURS GOES UP (opts.winnerSends, Dec 24). Nothing sent a copy at the version the cloud
            // already has, so each device kept its own until the job was edited again, and then one of them lost it.
            // It goes up AS IT IS, at the same version: every device, an older app too, takes the copy saved last at
            // an equal version. NEVER RAISED here: a device on an older app that has not pulled yet would make its
            // next edit at that very raised version, win the tie on its own screen, and never send it. A payment
            // was lost that way without a word (stampTies above is gated for the same reason).
            // The host sends it (lib/cloud-backend.js, tiesToSend); it is not "synced" until then.
            result.skipped++; noteUnsent(coll, arr[i], scope);
            (result.resend || (result.resend = [])).push({ collection: coll, id: incoming.id, rev: inRev });
          }
          // Saved at the same moment: one edit, whose fields an app version tidied. Not an edit left unsent.
          else { result.skipped++; if (inT !== curT) noteUnsent(coll, arr[i], scope); }
          // A tie that TOOK the incoming copy cost this device its own edit: say so, with the copy
          // (kind tie_over_local_edit, `discarded`), like remote_over_local_edit. It used to carry
          // no kind, so the reporters, which go by kind, said nothing (audit item 1). A tie this
          // device won costs the OTHER device its edit: said here too (ours_over_incoming), as an older
          // app there says nothing.
          // Two copies apart only in what a reader or Meta noted: one of them stands, and nobody's edit was lost.
          result.conflicts.push(takeIncoming && onlyNoted(coll, before, keepSecrets(before, incoming)) ? { collection: coll, id: incoming.id, rev: inRev, tookIncoming: true }
            : takeIncoming
            ? { collection: coll, id: incoming.id, rev: inRev, tookIncoming: true, kind: 'tie_over_local_edit',
                localRev: inRev, incomingRev: inRev, discarded: before, ...(takenConflict(coll, before, incoming) || {}) }
            // `apart`: not sent (no rule above), so ours stays here and theirs in the cloud until the record is edited again.
            : Object.assign({ collection: coll, id: incoming.id, rev: inRev, tookIncoming: false }, tieLost ? Object.assign(tieLost, stampTies || winnerSends || inT === curT ? {} : { apart: true }) : {}));
        } else if (derivedWins(coll, incoming, arr[i])) {
          // The same content, read by a later reader (or, read alike, the one
          // every device picks): take it quietly. Not a conflict and not a
          // loss, since neither copy holds an edit the other lacks.
          arr[i] = keepSecrets(arr[i], incoming); result.applied++; touch(coll, incoming); noteSynced(coll, incoming, scope);
        } else {
          result.skipped++;   // identical content — not a conflict, just a re-send
          // Held all the same: two devices can give one content two times, and an edit made here next is
          // made on top of both.
          noteAlsoHeld(coll, incoming, scope);
          const e = scopeIndex(scope).get(coll + ':' + incoming.id);
          if (e && e.unsent === inRev) { delete e.unsent; e.syncedRev = inRev; }   // it went up after all
        }
      }
      // A frozen credit note is never unfrozen by the copy that won (#3197 re-check), either way round.
      // A freeze carried onto the winner is a CHANGE to it, so it is stamped above both revs (#3197
      // re-check 2): the outbox sends a record whose rev is past the server's, so the freeze reaches the
      // server and every device, instead of sitting here while an unfrozen copy freezes again elsewhere
      // under a new date. No loop: the copy that comes back is the same content at the same rev (a skip).
      const oursWon = arr[i] === held;
      // `asSent`: a copy of what the server holds stays exactly that (lib/cloud-backend.js).
      if (coll === 'printLog' && arr[i] && opts.asSent !== true) {
        // The code first: the publisher is the one of the page that stands.
        const own = keepCode(keepCode(arr[i], held), incoming);
        if (own !== arr[i]) { arr[i] = own; result.recorded++; }
        if (codeOf(held) && codeOf(incoming) && codeOf(held) !== codeOf(incoming)) {
          (result.codes || (result.codes = [])).push({ id: incoming.id, kept: codeOf(own), lost: codeOf(own) === codeOf(held) ? incoming : held });
        }
        // The cloud's copy lacks it: ours goes up AS IT IS, never raised (winnerSends, above; tiesToSend).
        if (winnerSends && owesCode(coll, own, incoming) && !(result.resend || []).some((x) => x.collection === coll && x.id === incoming.id)) {
          (result.resend || (result.resend = [])).push({ collection: coll, id: incoming.id, rev: inRev });
        }
        const by = keepPublisher(keepPublisher(arr[i], held), incoming);
        if (by !== arr[i]) { arr[i] = by; result.recorded++; }   // no edit: saved, never stamped or sent
      }
      if (coll === 'printLog' && arr[i]) {
        const before = arr[i];
        const kept = keepFrozenCreditNotes(before, oursWon ? incoming : held);
        if (kept !== before) {
          const rev = Math.max(revOf(before), inRev) + 1;
          arr[i] = Object.assign({}, kept, { rev });
          noteStamped(coll, arr[i], inRev, scope);
          (result.stamped || (result.stamped = [])).push({ collection: coll, id: incoming.id, rev, baseRev: inRev, kept: 'frozen_credit_note' });
        }
      }
    }

    for (const t of (payload && payload.tombstones) || []) {
      if (!t || !t.collection || !t.id) continue;
      // A tombstone names a list of records, never `settings` or a prototype key (audit item 5):
      // the same guard the deltas above pass, or one could be recorded against, and splice, a
      // collection that is not one.
      if (typeof t.id !== 'string' || !isRecordCollection(snapshot, t.collection)) { result.skipped++; continue; }
      // THE STOCK LEDGER IS NEVER DELETED (Phase 0.2, gate A): an incoming tombstone for stockMoves or
      // stockSuperseded is IGNORED. Not applied (the record stays), not recorded (so it refuses no
      // later re-add, and is never passed on). No 0.2 app writes one; a device that dropped the
      // ledger and tombstoned what it lost must not erase it everywhere else.
      if (NEVER_DELETED.includes(t.collection)) { result.skipped++; continue; }

      // Keep the tombstone, not just its effect.
      //
      // This loop used to delete the record and move on, so the receiving device
      // carried out the delete without ever learning that a delete had happened.
      // A third device still holding the record then pushed it straight back —
      // accepted, because with no local tombstone the unseen-record branch above
      // has nothing to refuse it with — while the device that pressed delete does
      // hold the tombstone and stays deleted. Two devices disagree, permanently,
      // and neither has any way to notice. Reproduced with three devices before
      // this existed; see test/tombstone-propagation.test.js.
      //
      // The earlier fix made the DELETING device immune. Recording the tombstone
      // here is what extends that to every device the delete reaches, which is
      // what makes the local-tombstone defence above worth anything.
      //
      // Recorded even when this side has no such record: a device that is simply
      // behind is the one that most needs to know, and dropping the tombstone was
      // how it stayed behind.
      const key = t.collection + ':' + t.id;
      if (!Array.isArray(snapshot.tombstones)) snapshot.tombstones = [];
      const known = localTombs.get(key);
      if (!known) {
        const copy = { id: t.id, collection: t.collection, rev: revOf(t), deletedAt: t.deletedAt };
        snapshot.tombstones.push(copy);
        localTombs.set(key, copy);
        result.recorded++;
      } else if (revOf(t) > revOf(known)) {
        // Same id deleted at a higher rev elsewhere. Keep the higher one, so the
        // delete_over_edit report stays accurate rather than under-reporting.
        known.rev = revOf(t);
        result.recorded++;
      }
      const heldBefore = snapshot.tombstones.length;
      capTombstones(snapshot.tombstones);
      if (snapshot.tombstones.length !== heldBefore) result.recorded++;

      if (!Array.isArray(snapshot[t.collection])) continue;
      const arr = snapshot[t.collection];
      const i = indexOfId(arr, t.id);
      if (i === -1) continue;
      // Tombstones win unconditionally, on purpose: a delete must not be undone
      // by a stale delta re-adding the record (see sync-foundation.test.js).
      //
      // The cost is that a delete also outranks a genuinely newer edit made on
      // another device — delete at rev 2 removes a record edited to rev 9. Both
      // cannot be fixed with `rev` alone, because a counter cannot tell "stale
      // delete" from "stale re-add"; that needs a causal clock. The tombstone
      // carries the rev it deleted (see stampChanges), which lets us at least
      // KNOW when a delete is discarding a newer edit.
      const removed = arr[i];
      const localRev = revOf(removed);
      const tombRev = revOf(t);
      arr.splice(i, 1); idIndex.delete(arr); result.removed++;
      // Delete still wins — reversing that silently would resurrect deleted
      // records — but it is no longer silent. When the record here was edited
      // (localRev) after the delete saw it (tombRev), report the discarded edit
      // so a shop learns an order it just changed was removed on another device,
      // instead of the change vanishing without a trace. A one-click cross-device
      // "restore" is deliberately not offered: the tombstone wins on every other
      // device too, so a restored record would just be deleted again on the next
      // sync — an honest "this was lost" beats a button that quietly fails.
      if (localRev > tombRev) {
        const lost = { collection: t.collection, id: t.id, kind: 'delete_over_edit', tombRev, localRev, discarded: removed };
        // What went is another device's edit, taken over ours a moment ago: said and kept as theirs, beside
        // our own edit, with the money our copy lacked. `deletedAway`: the delete was made on another device.
        const ours = tookOver.get(key);
        if (ours) {
          Object.assign(lost, { discardedSide: 'incoming', deletedAway: true, key: `${key}:${localRev}:${shortHash(fingerprint(removed, t.collection))}`,
            money: t.collection === 'printLog' ? missingMoney(ours, removed) : [] });
        }
        result.conflicts.push(lost);
      }
    }
    return result;
  }

  // ---- Sync Engine backend interface (LocalBackend = no-op; cloud is opt-in) ----
  const LocalBackend = {
    name: 'local',
    pushDeltas() { return Promise.resolve({ newCursor: null }); },
    pullDeltas() { return Promise.resolve({ deltas: [], tombstones: [], newCursor: null }); },
    status() { return 'off'; },
  };

  function setBackend(b) { backend = b || null; statusVal = backend ? 'idle' : 'off'; }
  function getBackend() { return backend; }
  function status() { return backend ? statusVal : 'off'; }

  /**
   * Reduce a merge's conflicts to what the UI needs to announce a delete that
   * discarded a local edit. Pure — no DOM, no i18n — so the message logic is
   * testable away from the renderer glue that calls toast()/t().
   * @returns {{count:number, firstName:string}} count 0 means nothing to show.
   */
  function summarizeDiscardedEdits(conflicts) {
    const discarded = (conflicts || []).filter((c) => c && c.kind === 'delete_over_edit' && c.deletedHere !== true && !awayMoney(c));
    if (!discarded.length) return { count: 0, firstName: '' };
    const r = discarded[0].discarded || {};
    const firstName = noticeName(r, discarded[0].id);
    return { count: discarded.length, firstName };
  }

  /**
   * Local edits that a newer version from another device wrote over.
   *
   * Kept separate from summarizeDiscardedEdits because the cause and the advice
   * differ: a delete_over_edit record is gone everywhere and there is nothing to
   * look at; this one still exists, showing the other machine's version, so the
   * useful advice is "look at it again". Same shape so the host can treat them
   * alike.
   * @returns {{count:number, firstName:string}} count 0 means nothing to show.
   */
  function summarizeOverwrittenEdits(conflicts) {
    // One that held money is named by its amount instead (summarizeReplacedByOurs `own`).
    const lost = (conflicts || []).filter((c) => c && (c.kind === 'remote_over_local_edit' || c.kind === 'tie_over_local_edit') && !ownMoney(c));
    if (!lost.length) return { count: 0, firstName: '' };
    const r = lost[0].discarded || {};
    const firstName = noticeName(r, lost[0].id);
    return { count: lost.length, firstName };
  }

  /**
   * What a merge TOOK from this book, as named losses the host keeps (the Mac's
   * SyncLosses file shape: { kind, collection, recordId, record, replacedBy }):
   * an edit overwritten by a higher rev or by an equal-rev tie ('replaced', with
   * what replaced it, read from `after`), and a local edit a delete removed
   * ('removed'). `after`: the book once merged.
   */
  function lossesFromConflicts(conflicts, after) {
    const now = new Map();
    for (const coll of arrayCollections(after || {})) {
      for (const r of after[coll]) if (r && typeof r.id === 'string') now.set(coll + ':' + r.id, r);
    }
    const out = [];
    const seen = new Set();
    for (const c of conflicts || []) {
      if (!c || typeof c.collection !== 'string' || typeof c.id !== 'string' || !c.discarded) continue;
      const key = c.collection + ':' + c.id;
      // One loss a record, and one for each other device's copy (`key`): a merge can cost both.
      const once = c.key || key;
      if (seen.has(once)) continue;
      if (c.kind === 'remote_over_local_edit' || c.kind === 'tie_over_local_edit') {
        out.push({ kind: 'replaced', collection: c.collection, recordId: c.id, record: c.discarded, replacedBy: now.get(key) || null });
      } else if (c.kind === 'ours_over_incoming') {
        // Another device's edit this book's newer copy replaced: `record` is theirs, `replacedBy` ours, the
        // other way round from every other 'replaced', and `side` says so.
        out.push({ kind: 'replaced', side: 'incoming', collection: c.collection, recordId: c.id, record: c.discarded, replacedBy: now.get(key) || null });
      } else if (c.kind === 'delete_over_edit' && c.discardedSide === 'incoming' && !now.has(key)) {
        // Another device's edit, refused because the record was deleted here (#3071 review f).
        out.push({ kind: 'edit_refused', collection: c.collection, recordId: c.id, record: c.discarded, replacedBy: null });
      } else if (c.kind === 'delete_over_edit' && !now.has(key)) {
        out.push({ kind: 'removed', collection: c.collection, recordId: c.id, record: c.discarded, replacedBy: null });
      } else continue;
      seen.add(once);
    }
    return out;
  }

  /**
   * Find records that are present despite having been deleted.
   *
   * Until the tombstone fix, `applyDeltas` honoured "a delete must not be undone
   * by a stale delta" only for tombstones arriving in the payload, never those
   * the store already held — so a record deleted here, whose delete the server
   * had not yet seen, was pushed back in by the next pull and persisted by the
   * next save. That shipped in v3.3.0 and every 3.4 beta. Fixing it stops new
   * cases; it cannot un-resurrect the ones already written to disk.
   *
   * The state is self-evident once you look for it: the store holds BOTH a
   * tombstone for an id AND a live record with that id. That cannot happen any
   * other way — ids are never derived from external data (`ensureId` and
   * `uniqueLanId` are both timestamp+random), so a deleted id is never reused,
   * and there is no undo-delete or merging restore anywhere in the app.
   *
   * Deliberately REPORT-ONLY. Re-deleting automatically would be a second silent
   * data change on top of the first, and the shop may well have worked on the
   * record in the weeks since it came back. Naming it lets the owner decide.
   *
   * Best-effort by construction: tombstones are capped at 5000 and pruned
   * oldest-first, so a resurrection whose tombstone has since aged out is
   * invisible here. It under-reports; it does not invent.
   */
  function findResurrected(snapshot) {
    const out = [];
    if (!snapshot || typeof snapshot !== 'object') return out;
    const tombs = Array.isArray(snapshot.tombstones) ? snapshot.tombstones : [];
    for (const t of tombs) {
      if (!t || !t.collection || !t.id) continue;
      const arr = snapshot[t.collection];
      if (!Array.isArray(arr)) continue;
      const rec = arr.find((r) => r && r.id === t.id);
      if (rec) out.push({ collection: t.collection, id: t.id, deletedAt: t.deletedAt || '', record: rec });
    }
    return out;
  }

  /**
   * Reduce findResurrected() to what the UI needs to announce it. Pure — no DOM,
   * no i18n — mirroring summarizeDiscardedEdits.
   * @returns {{count:number, firstName:string}} count 0 means nothing to show.
   */
  function summarizeResurrected(found) {
    const list = found || [];
    if (!list.length) return { count: 0, firstName: '' };
    const r = list[0].record || {};
    const firstName = String(r.project || r.name || r.nameEn || r.title || list[0].id || '').slice(0, 40);
    return { count: list.length, firstName };
  }

  const api = {
    keepFrozenCreditNotes,
    NEVER_DELETED,
    SCHEMA,
    arrayCollections,
    fingerprint,
    seedIndex,
    markIndex, putIndexBack,
    markChanged,
    markKnown,
    backfill,
    findResurrected,
    summarizeResurrected,
    stampChanges,
    extractDeltas,
    applyDeltas,
    staleDeltas,
    staleOnPull,
    filedOnPull,
    keepOnPull,
    replacedNotices,
    nextUpdatedAt,
    UPDATED_AT_AHEAD_MS,
    // This lib can settle ties by stamping (applyDeltas opts.stampTies). A host announces it to the
    // cloud (X-Tie-Stamp) from this fact, the way X-Delta-Capable follows the delta engine.
    STAMPS_TIES: true,
    markSynced,
    summarizeOverwrittenEdits, lossesFromConflicts,
    onlyNoted, codeSide, keepCode, refusedByDelete, replacedOverWifi, replacedByOurs, missingMoney, moneyTaken, stillTaken, unsentTies, tiesToSend, noticeName, summarizeReplacedByOurs,
    syncedRevOf,
    summarizeDiscardedEdits,
    maxCursor,
    CAPPED_LOGS,
    setBackend,
    getBackend,
    status,
    LocalBackend,
    setScope,
    getScope,
    DEFAULT_SCOPE,
    // test-only helpers. With no scope they span every shop, which is what a
    // test asking for a clean slate means; pass one to touch a single shop.
    _resetIndex(scope) {
      if (scope === undefined) { indexes.clear(); currentScope = DEFAULT_SCOPE; }
      else indexes.delete(scope || currentScope);
    },
    _indexSize(scope) {
      if (scope === undefined) {
        let n = 0;
        for (const m of indexes.values()) n += m.size;
        return n;
      }
      return indexFor(scope).size;
    },
    _scopes() { return [...indexes.keys()]; },
  };

  Object.assign(global, { KhaytSync: api });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
