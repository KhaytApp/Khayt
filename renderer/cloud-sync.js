/**
 * Stage C — auto-sync controller. Orchestrates the Phase-0 delta engine
 * (KhaytSync) over the cloud blob push/pull so changes sync in the background
 * without the user clicking "Sync now".
 *
 * Design:
 *   - Debounced push after saves (coalesces bursts of edits into one upload).
 *   - On a push conflict (server has newer data), pull → merge locally with
 *     KhaytSync.applyDeltas (LWW by rev; append-only collections never
 *     overwritten; tombstones remove) → re-push once.
 *   - Single-flight: never two pushes at once; a save during a push queues one
 *     follow-up.
 *
 * Cloud-independent and side-effect-free until configure() is called with the
 * real push/pull/snapshot deps, so the app runs identically with cloud off.
 * All I/O is injected, which keeps the merge logic unit-testable without IPC.
 */
(function (global) {
  'use strict';

  const DEFAULT_DEBOUNCE_MS = 2500;
  const DEFAULT_RETRY_BASE_MS = 5000;       // first auto-retry after a failed sync
  const DEFAULT_RETRY_MAX_MS = 5 * 60 * 1000; // backoff ceiling (5 min)

  let deps = null;          // { push, pull, buildSnapshot, applySnapshot, save, debounceMs?, retryBaseMs?, retryMaxMs? }
  let timer = null;
  let retryTimer = null;    // pending auto-retry after an offline/error failure
  let retryAttempt = 0;     // backoff exponent; reset on success / new edit / flush
  let inFlight = false;
  let pendingAfter = false; // a change arrived mid-sync → run once more after
  let statusVal = 'off';    // off | idle | syncing | synced | conflict | locked | offline | error
  let lastError = null;
  let lastCode = null;
  let listeners = [];
  // A refusal no retry can fix — docs/api-contract.md in khayt-cloud: 412 is
  // "stop syncing and tell the user to update. Do not retry"; 413 is the plan's
  // size limit; 401/403 are a sign-in that is rejected or may not write. Each
  // used to retry on the backoff for as long as the app was open. The next
  // edit or an explicit Sync now still tries again, which is how a shop that
  // updated, upgraded or signed back in gets moving without restarting.
  const REFUSALS = new Set([401, 403, 412, 413]);
  let refused = false;
  // 401: Khayt Cloud no longer takes this device's sign-in (a password reset replaces the shop's
  // token, khayt-cloud #256). Nothing is sent until the person signs in again (signedInAgain()):
  // every edit used to send one more request the server could only refuse. Local data is untouched.
  let signInNeeded = false;
  const SIGN_IN_AGAIN = 'SIGN_IN_AGAIN';
  // A SHOP WAITING TO BE DELETED, OR DELETED (khayt-cloud #267/#268; lib/cloud-shop-deletion.js, whose
  // vectors the Mac and the phone run). A push answered 423 "shop-deleting" makes this device read-only:
  // pushes pause (edits stay on this computer) until the deletion's date, or until the cloud says it is
  // not pending any more (shopDeletionStatus). A 401 at or after a remembered date is the shop DELETED,
  // never "sign in again": syncing stops for good. The memo is device-local (deps.deletion get/set).
  const SHOP_DELETING = 'SHOP_DELETING';
  const SHOP_DELETED = 'SHOP_DELETED';
  let shopDeleted = false;
  let resumeTimer = null;
  function Del() { return global.KhaytCloudShopDeletion || null; }
  function memoNow() {
    const D = Del();
    let m = null;
    try { m = deps && deps.deletion && typeof deps.deletion.get === 'function' ? deps.deletion.get() : null; } catch (e) { m = null; }
    return D ? D.fromStatus(m, null) : (m || {});
  }
  function keepMemo(m) {
    try { if (deps && deps.deletion && typeof deps.deletion.set === 'function') deps.deletion.set(m); } catch (e) { /* a note, never a failure */ }
  }
  let recheckTimer = null;
  function clearResume() {
    if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
    if (recheckTimer) { clearInterval(recheckTimer); recheckTimer = null; }
  }
  /** Ask the cloud whether the deletion still waits (deps.deletionStatus: GET /v1/account/delete-shop). */
  async function askStatus() {
    if (!deps || typeof deps.deletionStatus !== 'function') return null;
    try { return await deps.deletionStatus(); } catch (e) { return null; }
  }
  /**
   * Paused by a 423 until the date: one timer to the date, never a retry each tick or edit. While paused
   * the cloud is ASKED (not written to) every RECHECK_MS whether the deletion still waits, so a cancel
   * made elsewhere (the emailed link, the web area) sends what waited without a restart (#3193 review).
   */
  function pausedNow() {
    const D = Del();
    if (!D) return false;
    const m = memoNow();
    if (!D.pushesPaused(m, Date.now())) return false;
    if (!resumeTimer) {
      // setTimeout holds at most ~24.8 days; a longer wait re-arms when it fires.
      const ms = Math.min(D.resumeInMs(m, Date.now()), 0x7fffffff);
      resumeTimer = setTimeout(() => { resumeTimer = null; if (deps) flush(); }, ms);
    }
    if (!recheckTimer && deps && typeof deps.deletionStatus === 'function') {
      recheckTimer = setInterval(async () => {
        const r = await askStatus();
        if (r && r.ok && r.status === 200 && r.body) shopDeletionStatus(r.body);
      }, D.RECHECK_MS || 30 * 60 * 1000);
      if (recheckTimer && typeof recheckTimer.unref === 'function') recheckTimer.unref();
    }
    return true;
  }
  /**
   * The refusal's code: a 401 is "sign in again", and holds every push until then; a 423 shop-deleting
   * pauses them until the date. A 401 at or after a remembered deletion date is NOT "deleted" by itself
   * (#3193 review 1): the cloud is asked once (GET /v1/account/delete-shop) and only a 401 there too says
   * deleted (lib/cloud-shop-deletion.js afterCheck). A cancel by the emailed link then reads as a sign-in.
   */
  async function noteRefusal(status, code, res) {
    const D = Del();
    if (D && (status === 401 || status === 423)) {
      const r = D.classify(memoNow(), { status, body: { reason: res && res.reason, deleteAfter: res && res.deleteAfter } }, { now: Date.now() });
      if (r.kind === 'deleting') {
        keepMemo(r.memo); pausedNow();
        // Refused at or after its own date (a #276 hold): held RECHECK_MS, and the date it is held to asked.
        if (r.memo.heldUntil) askStatus().then((g) => { if (g && g.ok && g.status === 200 && g.body) shopDeletionStatus(g.body); });
        return SHOP_DELETING;
      }
      if (r.kind === 'check') {
        const g = await askStatus();
        const after = D.afterCheck(memoNow(), g && g.ok ? { status: g.status, body: g.body } : { status: 0 }, { now: Date.now() });
        keepMemo(after.memo);
        if (after.kind === 'deleted') { shopDeleted = true; clearResume(); return SHOP_DELETED; }
      }
    }
    if (status === 401) { signInNeeded = true; return SIGN_IN_AGAIN; }
    return code || null;
  }
  /** The cloud accepted a write or a read: nothing remembered about a deletion stands (#3193 review 1). */
  function noteAccepted() {
    const D = Del();
    if (!D) return;
    const m = memoNow();
    if (m.deleteAfter || m.readOnly) { keepMemo(D.accepted(m)); clearResume(); }
  }

  function clearRetry() { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } }

  /** Schedule an automatic retry after a transient failure, backing off
   *  exponentially (base · 2^attempt, capped). A new edit or flush() supersedes. */
  function scheduleRetry() {
    if (!deps || inFlight) return;
    clearRetry();
    const base = (deps && typeof deps.retryBaseMs === 'number') ? deps.retryBaseMs : DEFAULT_RETRY_BASE_MS;
    const max = (deps && typeof deps.retryMaxMs === 'number') ? deps.retryMaxMs : DEFAULT_RETRY_MAX_MS;
    const delay = Math.min(base * Math.pow(2, retryAttempt), max);
    retryAttempt++;
    retryTimer = setTimeout(() => { retryTimer = null; syncNow(); }, delay);
  }

  function setStatus(s, detail) {
    if (!deps && s !== 'off') return;   // stopped meanwhile: a round that ends now says nothing
    statusVal = s;
    if (detail && detail.error) lastError = detail.error;
    // Why the last attempt was refused, when there is a code for it; cleared by
    // anything that is not an error, so a resolved refusal does not linger.
    lastCode = (s === 'error' && detail && detail.code) ? detail.code : null;
    for (const fn of listeners) { try { fn(s, detail || {}); } catch (e) { /* listener must not break sync */ } }
  }

  /** Subscribe to status changes; returns an unsubscribe fn. */
  function onStatus(fn) {
    listeners.push(fn);
    try { fn(statusVal, {}); } catch (e) { /* ignore */ }
    return () => { listeners = listeners.filter((f) => f !== fn); };
  }

  /** Turn auto-sync on with the live I/O deps (called after unlock). */
  // NOTHING IS SENT BEFORE ONE PULL OF THIS SESSION HAS BEEN MERGED (deps.pullFirst). When the first pull
  // fails (offline at launch) and the cloud has not moved, it takes a send as it comes: a copy of the job
  // this book tied with before the launch, and the payment on it, went with nothing said. Not asked for by
  // a restored snapshot, which is meant to replace what the cloud holds.
  let needsPull = false;
  let fetches = 0;   // merged, or nothing there
  let owesFetch = null;   // { status, detail }: a fetch that is still to come. As long as it is, no send says "synced".
  let fetchTimer = null;
  let pulledNow = false;   // this session has seen the cloud's book (renderer/clients.js runPortalTakedowns)
  function configure(d) {
    deps = d || null;
    pulledNow = false;
    needsPull = !!(deps && deps.pullFirst === true);
    signInNeeded = false;
    shopDeleted = false;
    clearResume();
    // Paused by a 423 before this session: ask once now whether the deletion was cancelled elsewhere.
    if (deps && Del() && Del().pushesPaused(memoNow(), Date.now())) {
      pausedNow();
      askStatus().then((g) => { if (g && g.ok && g.status === 200 && g.body) shopDeletionStatus(g.body); });
    }
    if (deps) { setStatus('idle'); } else { setStatus('off'); }
  }

  /** Turn auto-sync off (called on lock / sign-out). */
  function stop(why) {
    // Signed out: the next shop doesn't inherit this one's refused copy, once nothing of it is owed any more.
    if (why === 'signed-out') { if (unwritten.length) clearLater = true; else someRefused = false; }
    doneNow.clear(); saidNow.clear(); heldBack.clear(); owed = null;
    if (timer) { clearTimeout(timer); timer = null; }
    clearRetry();
    clearResume();
    if (windowTimer) { clearTimeout(windowTimer); windowTimer = null; }
    newerSince = 0; knownRev = 0;
    if (fetchTimer) { clearTimeout(fetchTimer); fetchTimer = null; }
    owesFetch = null;
    deps = null; pulledNow = false; inFlight = false; pendingAfter = false; retryAttempt = 0;
    setStatus('off');
  }

  function isOn() { return !!deps; }
  /** Has this session taken in the cloud's book since sync was switched on? */
  function hasPulled() { return pulledNow; }
  function status() { return statusVal; }
  function error() { return lastError; }
  function refusalCode() { return lastCode; }
  function needsSignIn() { return signInNeeded; }
  /** { deleted, readOnly, deleteAfter }: what this device knows of its shop's deletion. */
  function shopDeletion() {
    const m = memoNow();
    return { deleted: shopDeleted, readOnly: !shopDeleted && !!(Del() && Del().pushesPaused(m, Date.now())), deleteAfter: m.deleteAfter || null };
  }
  /**
   * GET /v1/account/delete-shop answered `body`: remember its date (the one to show), or, pending:false,
   * forget the deletion and send what waited. Returns the new state.
   */
  function shopDeletionStatus(body) {
    const D = Del();
    if (!D) return shopDeletion();
    const before = memoNow();
    const after = D.fromStatus(before, body);
    keepMemo(after);
    if (body && body.pending === false && before.readOnly) { clearResume(); if (deps && !signInNeeded && !shopDeleted) flush(); }
    return shopDeletion();
  }
  /** Signed in again (a new token in main): sending resumes, starting with what waited. */
  function signedInAgain() {
    signInNeeded = false;
    // Signed in: the shop is there, whatever a dead token made it look like (#3193 re-check).
    if (shopDeleted || memoNow().deleteAfter) { shopDeleted = false; clearResume(); if (Del()) keepMemo(Del().blank()); }
    return deps ? flush() : Promise.resolve({ ok: false, error: 'off' });
  }

  /** Debounced trigger — call on every save. Coalesces bursts into one push. */
  function scheduleSync() {
    if (!deps) return;
    if (signInNeeded) return;   // held until the person signs in again; the edit stays local
    if (shopDeleted || pausedNow()) return;   // deleted, or read-only until the date: the edit stays local
    if (inFlight) { pendingAfter = true; return; }
    // A fresh edit supersedes any pending backoff retry and resets the backoff.
    clearRetry(); retryAttempt = 0;
    if (timer) clearTimeout(timer);
    const ms = (deps && typeof deps.debounceMs === 'number') ? deps.debounceMs : DEFAULT_DEBOUNCE_MS;
    timer = setTimeout(() => { timer = null; syncNow(); }, ms);
  }

  /** Force an immediate sync, resetting backoff. Call when connectivity returns
   *  (e.g. the window 'online' event) to flush changes stranded while offline. */
  function flush() {
    if (!deps) return Promise.resolve({ ok: false, error: 'off' });
    clearRetry(); retryAttempt = 0;
    return syncNow();
  }

  /**
   * Push now (resolving one conflict via pull+merge+re-push). Returns
   * {ok, rev} | {ok:false, error}. Safe to call directly (e.g. a manual button).
   */
  async function syncNow() {
    if (!deps) return { ok: false, error: 'off' };
    if (signInNeeded) {
      setStatus('error', { error: lastError, refused: true, code: SIGN_IN_AGAIN });
      return { ok: false, error: 'signin' };
    }
    if (shopDeleted) {
      setStatus('error', { error: lastError, refused: true, code: SHOP_DELETED });
      return { ok: false, error: 'deleted' };
    }
    if (pausedNow()) {
      setStatus('error', { error: lastError, refused: true, code: SHOP_DELETING });
      return { ok: false, error: 'shop-deleting' };
    }
    if (inFlight) { pendingAfter = true; return { ok: false, error: 'in-flight' }; }
    if (timer) { clearTimeout(timer); timer = null; }
    clearRetry();
    inFlight = true;
    refused = false;
    setStatus('syncing');
    // Everything in the book at this moment is in what is pushed below; told to the host on success
    // (deps.onSynced), so it can tell a deletion made since from one the cloud already has.
    const startedAt = new Date().toISOString();
    const d = deps, over = () => deps !== d;   // see pullAndMerge
    try {
      await keepHeldBack();
      if (unwritten.length) await writeOwed();
      if (over()) return { ok: false, error: 'off' };
      // A newer copy waits for ours to be written down: only a pull brings it again.
      let r = needsPull || [...heldBack.values()].some((h) => h.own) ? { conflict: true, newer: false } : await deps.push(snapshotToSend());
      if (r && r.conflict) {
        const merged = over() ? null : await pullMerge();
        if (over()) return { ok: false, error: 'off' };
        if (merged.code === 'WINDOW_OPEN') { if (r.newer !== false && !newerSince) newerSince = Date.now(); setStatus('window'); return merged; }
        if (!merged.ok) {
          // A cloud that went backwards is a refusal too: retrying would only
          // be refused again until the shop decides (lib/cloud-revision-memory.js).
          refused = REFUSALS.has(merged.status) || merged.status === 423 || merged.code === 'CLOUD_WENT_BACKWARDS';
          const why = await noteRefusal(merged.status, merged.code, merged);
          setStatus('error', { error: merged.error, refused, code: why });
          return merged;
        }
        r = await deps.push(snapshotToSend()); // re-push the merged result
      }
      if (over()) return { ok: false, error: 'off' };
      if (r && r.ok && !r.conflict) {
        // The server now has this version of every record. Noting it per record is
        // what lets a later merge tell an edit the server never saw from one it
        // sent us. Device-local (it lives in the change index, not on the record),
        // so it neither travels nor churns a fingerprint.
        try {
          if (global.KhaytSync && global.KhaytSync.markSynced) {
            // Changes only (lib/cloud-backend.js pushDelta): of the copies that won a tie here, `ties` were among them.
            global.KhaytSync.markSynced(withoutHeldBack(deps.buildSnapshot()), undefined, { changesOnly: r.delta === true || r.noop === true, ties: r.ties });
          }
        } catch (e) { /* the baseline is an aid to reporting, never a reason to fail a push */ }
        if (!heldBack.size && typeof deps.onSynced === 'function') { try { deps.onSynced(startedAt); } catch (e) { /* a note, never a failure */ } }
        // A write the cloud took: no deletion stands (cancelled, maybe from the emailed link).
        try { noteAccepted(); } catch (e) { /* a note */ }
        if (!heldBack.size && !unwritten.length) retryAttempt = 0;
        // Sent, but not everything: said as long as it lasts, with the job's name (heldRecords).
        knownRev = Math.max(knownRev, +r.rev || 0);
        if (owesFetch && !heldBack.size) setStatus(owesFetch.status, owesFetch.detail);
        else setStatus(heldBack.size ? 'held' : 'synced', { rev: r.rev });
        return { ok: true, rev: r.rev };
      }
      if (r && r.error === 'locked') { setStatus('locked'); return { ok: false, error: 'locked' }; }
      if (r && r.conflict) { setStatus('conflict'); return { ok: false, error: 'conflict' }; }
      refused = !!(r && (REFUSALS.has(r.status) || r.status === 423));
      const why = await noteRefusal(r && r.status, null, r);
      setStatus('error', { error: (r && r.error) || 'push failed', refused, code: why });
      return { ok: false, error: (r && r.error) || 'push failed' };
    } catch (e) {
      if (over()) return { ok: false, error: 'off' };
      // Thrown = transport/offline failure: keep the local change and auto-retry
      // with backoff (also flushed immediately if the 'online' event fires).
      setStatus('offline', { error: String(e && e.message || e) });
      return { ok: false, error: String(e && e.message || e) };
    } finally {
      inFlight = false;
      if (pendingAfter) { pendingAfter = false; scheduleSync(); }
      // A fresh edit (pendingAfter) already re-scheduled a push; otherwise, if
      // this attempt left us offline/errored, queue an automatic backoff retry.
      // So is a record held back until the copy it replaces is kept.
      else if (statusVal === 'offline' || (statusVal === 'error' && !refused && !owesFetch) || statusVal === 'held' || ((statusVal === 'synced' || owesFetch) && unwritten.length)) scheduleRetry();
    }
  }

  // Edits from another device this book replaced or deleted (lib/sync.js replacedByOurs, refusedByDelete:
  // the conflicts with a `key`). `doneNow`: said AND the other copy kept, in memory and across launches where
  // the host keeps them (deps.told: { has(key), add(keys) }). `saidNow`: said, the copy not kept yet.
  const doneNow = new Set();
  const saidNow = new Set();
  const isEdit = (c) => !!(c && typeof c.key === 'string' && c.key);
  function alreadyDone(key) {
    if (doneNow.has(key)) return true;
    try { return !!(deps.told && deps.told.has(key)); } catch (e) { return false; }
  }
  function noteDone(keys) {
    for (const k of keys) doneNow.add(k);
    if (keys.length && deps.told) { try { deps.told.add(keys); } catch (e) { /* said again after a relaunch */ } }
  }

  /* A COPY THAT COULD NOT BE KEPT IS NOT REPLACED YET. Sending this book's record would take the other
   * device's edit out of the cloud, the last place that holds it. So the record is left out of the send:
   * the cloud's own copy goes in its place, which sends nothing for it, and the write is tried again before
   * every send until it lands. "collection:id" → { key, loss, theirs, away }. */
  const heldBack = new Map();
  /** What is held back now, as the cloud has it: [{ collection, id, record }]. */
  function heldRecords() { return [...heldBack.values()].map((h) => ({ collection: h.loss.collection, id: h.loss.recordId, record: h.theirs })); }
  function snapshotToSend() {
    const snap = deps.buildSnapshot();
    if (!heldBack.size) return snap;
    const out = Object.assign({}, snap);
    // One pass over each list, however many are held back: 2,000 models took a list of 2,000 apart 2,000 times.
    const byColl = new Map(), undelete = new Set();
    for (const [k, h] of heldBack) {
      const coll = h.loss.collection;
      if (!byColl.has(coll)) byColl.set(coll, new Map());
      byColl.get(coll).set(h.loss.recordId, h.theirs);
      // A delete made on another device is in the cloud beside that copy: it stays.
      if (!h.away) undelete.add(k);
    }
    for (const [coll, theirs] of byColl) {
      const rows = (Array.isArray(out[coll]) ? out[coll] : []).map((x) => {
        if (!x || !theirs.has(x.id)) return x;
        const t = theirs.get(x.id);
        theirs.delete(x.id);   // the first of that id, as before
        return t;
      });
      out[coll] = rows.concat([...theirs.values()]);
    }
    if (undelete.size && Array.isArray(out.tombstones)) out.tombstones = out.tombstones.filter((t) => !(t && undelete.has(t.collection + ':' + t.id)));
    return out;
  }
  /** The book without the records held back: the cloud does not have them, so they are not "synced". */
  function withoutHeldBack(snap) {
    if (!heldBack.size) return snap;
    const out = Object.assign({}, snap);
    for (const coll of new Set([...heldBack.values()].map((h) => h.loss.collection))) {
      if (Array.isArray(out[coll])) out[coll] = out[coll].filter((x) => !(x && heldBack.has(coll + ':' + x.id)));
    }
    return out;
  }
  /**
   * `losses` to disk, a file's worth at a time. `on`: what is there now, a Set of "collection:id". `left`: the
   * losses still to be written, because the disk refused or the host's file was full. `refused`: how many rows the
   * host will never take, which are in neither.
   */
  let keeper = null, tellKept = null;   // the host's own, also after a lock or a sign-out
  const under = new Set(), handed = new Set();   // being written now; of those, the ones the host already has
  async function writeLosses(losses) {
    const on = new Set(), left = new Set();
    let refused = 0;
    if (deps && typeof deps.keepLosses === 'function') { keeper = deps.keepLosses; tellKept = deps.onCopiesKept; }
    for (const l of losses) under.add(l);
    for (let i = 0; i < losses.length; i += A_FILE) {
      if (going) { for (const l of losses.slice(i)) left.add(l); break; }   // sendOwed() has handed these over
      const some = losses.slice(i, i + A_FILE);
      let answer = null;
      for (const l of some) handed.add(l);
      try { answer = await keeper(some); } catch (e) { answer = null; }
      if (!answer || !answer.ok) { for (const l of losses.slice(i)) left.add(l); break; }
      if (answer.more > 0) for (const l of some.slice(-answer.more)) left.add(l);
      if (Array.isArray(answer.rows)) for (const k of answer.rows) on.add(k);
      else for (const l of some) if (!left.has(l)) on.add(l.collection + ':' + l.recordId);
      refused += some.filter((l) => !left.has(l) && !on.has(l.collection + ':' + l.recordId)).length;
    }
    for (const l of losses) { under.delete(l); handed.delete(l); }
    return { on, left, refused };
  }
  async function keepHeldBack() {
    // `own`: this book's copy still stands (see pullMerge); the next pull asks again, so nothing is written here.
    const waiting = [...heldBack.values()].filter((h) => !h.own);
    if (!waiting.length) return;
    const { on } = await writeLosses(waiting.map((h) => h.loss));
    const done = [];
    for (const [k, h] of [...heldBack]) if (on.has(k)) { heldBack.delete(k); done.push(h.key); }
    noteDone(done);   // in one call: each writes the whole list
  }

  /* THIS BOOK'S OWN COPIES THAT COULD NOT BE WRITTEN (disk full). The book has the newer ones by now, so these are
   * the last there are: held here and written as soon as the disk takes them, a file's worth at a time. Said when
   * it happens (deps.onConflicts, `notKept`). In memory only: another place on the same full disk would fail too, and
   * the window's own storage would hold customers unsealed. Not cleared by a lock or a sign-out. */
  let unwritten = [];
  const A_FILE = 500;   // lib/sync-losses.js MAX_LOSSES
  let writing = null;   // one at a time: a sync and a quit would write the same copy twice
  let merging = null;   // a merge's own write: what the disk refuses of it is owed only when it ends
  let going = false;   // the window is going: sendOwed() has handed everything over, and nothing is written twice
  const gave = new WeakSet();   // what it handed over: owed again only if the host didn't take it
  let clearLater = false;   // signed out with copies still owed: `someRefused` ends when they are written
  let someRefused = false;   // one of them is in no file, and never will be: "kept now" would not be true
  function writeOwed() {
    if (merging) return merging.then(writeOwed);
    if (going || !unwritten.length) return Promise.resolve();
    writing = writing || (async () => {
      const some = unwritten.slice();
      const { left, refused } = await writeLosses(some);
      if (refused) { someRefused = true; clearLater = false; }
      unwritten = unwritten.filter((l) => left.has(l) || !some.includes(l));
      // Said that it wasn't kept: so it is said that it is.
      if (!unwritten.length && !someRefused && typeof tellKept === 'function') { try { tellKept(); } catch (e) { /* a notice, never a failure */ } }
      if (!unwritten.length && clearLater) { someRefused = false; clearLater = false; }
    })().finally(() => { writing = null; });
    return writing;
  }
  /** The window is going and waits for nothing: every copy the host doesn't have yet is handed to it at once. */
  function sendOwed() {
    if (!keeper || going) return;
    going = true;
    const rest = [...new Set([...under, ...unwritten])].filter((l) => !handed.has(l));
    for (const l of rest) gave.add(l);
    unwritten = unwritten.filter((l) => !gave.has(l));
    for (let i = 0; i < rest.length; i += A_FILE) {
      const some = rest.slice(i, i + A_FILE), back = () => { for (const l of some) unwritten.push(JSON.parse(JSON.stringify(l))); if (deps) scheduleRetry(); };
      try { Promise.resolve(keeper(some)).then((r) => { if (!r || !r.ok) back(); }, back); } catch (e) { back(); }
    }
  }
  /** The window is shown again after all: it writes its own copies as before. */
  function shownAgain() { going = false; }
  /** What a merge took from this book, written; of `own` (this book's copies) the ones the disk refused are owed. */
  async function writeMerged(losses, own) {
    const job = writeLosses(losses).then((r) => {
      for (const l of r.left) if (own.has(l) && !gave.has(l)) unwritten.push(JSON.parse(JSON.stringify(l)));
      if (r.refused) { someRefused = true; clearLater = false; }
      return r;
    });
    const mine = merging = Promise.all([merging, job]);
    try { return await job; } finally { if (merging === mine) merging = null; }
  }

  /**
   * OUR OWN COPY, with a payment the newer one lacks, could not be written to disk: it stays in the book as
   * it was, and nothing is said, until the copy is kept. The cloud's stays in the cloud, and the next round
   * pulls again.
   */
  function keepOurs(c, loss, merged, local, store) {
    const rows = Array.isArray(local[c.collection]) ? local[c.collection] : [];
    const at = rows.findIndex((x) => x && x.id === c.id);
    const theirs = ((store && store[c.collection]) || []).find((x) => x && x.id === c.id);
    if (at === -1 || !theirs) return;   // gone with a delete in the same pull
    rows[at] = c.discarded;
    c.stands = true;
    for (const k of ['keptNumbers', 'droppedMarkers', 'settledNumbers']) if (Array.isArray(merged[k])) merged[k] = merged[k].filter((id) => id !== c.id);
    heldBack.set(c.collection + ':' + c.id, { key: c.key, loss, theirs, own: true });
  }

  /**
   * Pull the server store and merge it into local state via the Phase-0 engine.
   * Used on unlock/launch and inside conflict resolution. Mutates local state +
   * persists. Returns {ok, rev, empty?} | {ok:false, error}.
   */
  async function pullMerge() {
    // A MERGE THAT FAILS IS NOT "OFFLINE": the cloud answered, and trying again gives the same. Shown as a sync
    // error with its reason, and tried again; nothing is sent over a copy that was never merged (needsPull).
    const at = { merging: false };
    try {
      const r = await pullAndMerge(at);
      if (r.ok) { needsPull = false; owesFetch = null; fetches++; knownRev = Math.max(knownRev, +r.rev || 0); if (deps) pulledNow = true; }   // merged, or nothing there: an answer alone is not enough
      return r;
    } catch (e) {
      if (!at.merging) throw e;
      console.error('cloud sync: the merge failed:', e);
      return { ok: false, error: String(e && e.message || e), status: null, code: 'MERGE_FAILED' };
    }
  }
  /** One pull, never beside a send (renderer/portal-watch.js asks before it takes over another computer's page). */
  async function pullOnce() {
    for (let i = 0; inFlight && i < 80; i++) await new Promise((done) => setTimeout(done, 100));
    // Nor while the shop waits to be deleted: the book is held as it is until the date (pausedNow).
    if (!deps || inFlight || signInNeeded || shopDeleted || pausedNow()) return { ok: false, error: 'off' };
    inFlight = true;
    try { return await pullMerge(); }
    catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    finally { inFlight = false; if (pendingAfter) { pendingAfter = false; scheduleSync(); } }
  }

  /**
   * "SYNC NOW": FETCH, THEN SEND. A send alone is refused only when the cloud is newer AND there is something to send:
   * with nothing to send, the button said "Synced" while another computer's work waited (Dec 25). Two quick presses are
   * one round. → { ok, sent, fetched, held, rev, error, code }: `ok` only when both are true; `error` is the one that isn't.
   */
  let round = null;
  function syncBoth() { return both(false); }
  function both(again) {
    if (fetchTimer) { clearTimeout(fetchTimer); fetchTimer = null; }
    round = round || fetchAndSend(again).finally(() => { round = null; });
    return round;
  }
  async function fetchAndSend(again) {
    for (let i = 0; inFlight && i < 600; i++) await new Promise((done) => setTimeout(done, 100));   // a round of its own first
    if (!deps) return { ok: false, sent: false, fetched: false, error: 'off' };
    const d = deps, before = fetches;
    setStatus('syncing');
    const got = await pullOnce();
    const why = got.ok || deps !== d ? null : await noteRefusal(got.status, got.code, got);
    if (!got.ok && deps === d) {
      owesFetch = got.code === 'WINDOW_OPEN' ? { status: 'window' } : { status: 'error', detail: { error: got.error, code: why || got.code } };
      // Once more by itself, not where the cloud refused; a closed window starts its own round (waitForWindow).
      if (!again && got.code !== 'WINDOW_OPEN' && !REFUSALS.has(got.status) && got.status !== 423 && got.code !== 'CLOUD_WENT_BACKWARDS') {
        fetchTimer = setTimeout(() => { fetchTimer = null; if (deps === d) both(true); }, typeof d.retryBaseMs === 'number' ? d.retryBaseMs : DEFAULT_RETRY_BASE_MS);
      }
    }
    const sent = await syncNow();
    if (deps !== d) return { ok: false, sent: false, fetched: false, error: 'off' };
    const fetched = fetches > before, held = sent.ok && statusVal === 'held';
    if (!sent.ok) return { ok: false, sent: false, fetched, error: sent.error, code: sent.code || lastCode };
    return { ok: fetched && !held, sent: true, fetched, held, rev: sent.rev, error: fetched ? undefined : got.error, code: fetched ? lastCode : why || got.code || null };
  }

  /* A MERGE WHOSE NOTICES OR SAVE DID NOT HAPPEN: something failed after the shared rule had run. The rule has
   * learned the new versions and finds nothing the second time, so what it found is kept here, and said and
   * saved with the next round (Dec 24). */
  let owed = null;
  function withOwed(merged) {
    const was = owed;
    owed = merged;
    if (!was) return merged;
    const name = (c) => JSON.stringify([c.collection, c.id, c.kind, c.key, c.localRev, c.incomingRev, c.tombRev, (c.discarded || {}).updatedAt]);
    const same = (a, b) => !!a && !!b && name(a) === name(b);
    // Said in the round that failed; one whose copy could not be kept yet is tried again (saidNow: not said again).
    const told = (was.told || []).filter((c) => c && c.kept !== false);
    const again = (merged.conflicts || []).filter((c) => !told.some((x) => same(x, c)));
    merged.conflicts = (was.conflicts || []).filter((c) => c && !again.some((x) => same(x, c)))
      .map((c) => { const n = Object.assign({}, c); for (const k of ['kept', 'stands', 'heldBack', 'notKept']) delete n[k]; return n; }).concat(again);
    for (const k of ['applied', 'removed', 'recorded']) merged[k] = (merged[k] || 0) + (was[k] || 0);
    for (const k of ['keptNumbers', 'droppedMarkers', 'settledNumbers']) if (was[k] || merged[k]) merged[k] = [...new Set((was[k] || []).concat(merged[k] || []))];
    for (const k of ['resend', 'touched', 'codes']) if (was[k] || merged[k]) merged[k] = (was[k] || []).concat(merged[k] || []);
    return merged;
  }
  /* NOTHING IS MERGED WHILE A WINDOW IS OPEN (Dec 25). An open window holds the records it was opened with, and a merge puts
   * others in their place: Save then wrote into a copy nobody reads, said "Saved", and what was typed was gone. So the
   * merge waits until the last window is closed; what was saved in it then meets the other copy like any edit. */
  let windowTimer = null;
  // Something newer is known to be in the cloud since then: after ten minutes the open window says so, once (deps.onWindowWait).
  let newerSince = 0;
  let knownRev = 0;   // the cloud's revision this book has met: a fetched one above it is newer
  const WINDOW_SAY_MS = 10 * 60 * 1000;
  function sayInWindow() {
    if (!(newerSince > 0) || Date.now() - newerSince < (deps.windowSayMs || WINDOW_SAY_MS)) return;
    newerSince = -1;
    if (typeof deps.onWindowWait === 'function') { try { deps.onWindowWait(); } catch (e) { /* a notice, never a failure */ } }
  }
  const windowOpen = () => { try { return !!(deps && typeof deps.windowOpen === 'function' && deps.windowOpen()); } catch (e) { return false; } };
  function waitForWindow() {
    owesFetch = { status: 'window' };   // a send that goes through meanwhile isn't "synced": the fetched book still waits
    if (!windowTimer && deps) windowTimer = setTimeout(() => { windowTimer = null; if (windowOpen()) { sayInWindow(); waitForWindow(); } else if (deps) { newerSince = 0; syncBoth(); } }, deps.windowPollMs || 1000);
    return { ok: false, error: 'window-open', code: 'WINDOW_OPEN' };
  }
  async function pullAndMerge(at) {
    if (!deps) return { ok: false, error: 'off' };
    if (windowOpen()) return waitForWindow();
    const d = deps;   // stopped, or begun anew for another book, while an answer was out: this round is over
    const r = await d.pull();
    if (deps !== d) return { ok: false, error: 'off' };
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'pull failed', status: (r && r.status) || null, code: (r && r.code) || null, reason: (r && r.reason) || null, deleteAfter: (r && r.deleteAfter) || null };
    try { noteAccepted(); } catch (e) { /* a read the cloud answered: no deletion stands */ }
    if (!r.store) return { ok: true, rev: r.rev || 0, empty: true }; // nothing on the server yet
    if (windowOpen()) {   // opened while the answer was on its way
      if (!newerSince && !(r.rev <= knownRev)) newerSince = Date.now();
      return waitForWindow();
    }
    at.merging = true;
    const local = deps.buildSnapshot();
    // #88: the device holding the shop's book keeps its copy of a record a stale or filed-period
    // change would replace (lib/sync.js staleOnPull, filedOnPull, keepOnPull). Only when the host says
    // this device IS that authority, which the desktop does not yet (it needs the server-recorded
    // bookAuthority, Dev Hub Dec 6): until then this is skipped and the pull folds exactly as before.
    const authorityBefore = (deps.authority === true && Array.isArray(r.payloads) && r.payloads.length)
      ? JSON.parse(JSON.stringify(local)) : null;
    // `lib/cloud-inbox.js`, so the native Mac app merges by the same rule
    // rather than by a second copy of these three lines. `deps.appendOnly` is
    // no longer consulted: the list is the module's, which is the only way two
    // hosts cannot disagree about which collections are ledgers.
    // Stamp ties only on the word of THIS reply (lib/cloud-backend.js pull: tieStamp).
    // UNTIL THE LOST COPIES ARE HANDED OVER, A FAILURE PUTS EVERYTHING BACK (Dev Hub, Dec 24): the merge works on
    // the window's own lists, and an ordinary save would write the cloud's copy over an edit nobody was told of.
    const book = global.KhaytCloudInbox.holdBook(local), was = { owed, held: [...heldBack] };
    const putBack = () => {
      book();
      if (global.KhaytCloudInbox.takeBack()) owed = was.owed;   // else what it found stays owed
      heldBack.clear();
      for (const [k, h] of was.held) heldBack.set(k, h);
    };
    let merged, losses = [];
    // In one go, and put back in the same moment it fails: nothing typed or paid can come between.
    try {
      merged = withOwed(global.KhaytCloudInbox.merge(local, r.store, Object.assign({ stampTies: r.tieStamp === true, winnerSends: true },
        r.baseRevs && typeof r.baseRevs === 'object' ? { baseRevs: r.baseRevs } : {})));
      // Stock records from another device the ledger door left out (Mac audit M3, #3220 review): the rest
      // merged; the host says so (each record once per session, as every round pulls the whole book).
      if (merged && Array.isArray(merged.ledgerRefused) && merged.ledgerRefused.length && typeof deps.onLedgerRefused === 'function') {
        try { deps.onLedgerRefused(merged.ledgerRefused); } catch (e) { /* surfacing must never break the sync */ }
      }
      if (deps.authority === true && Array.isArray(r.payloads) && r.payloads.length) {
        const S = global.KhaytSync;
        const appendOnly = global.KhaytCloudInbox.APPEND_ONLY.slice();   // the ledgers the merge never overwrites
        const flagged = S.staleOnPull(authorityBefore, r.payloads, { authority: true, appendOnly })
          .concat(S.filedOnPull(authorityBefore, r.payloads, { authority: true, settings: authorityBefore.settings, appendOnly }));
        if (flagged.length) {
          const kept = S.keepOnPull(authorityBefore, local, flagged);
          merged.applied += kept.losses.length;                     // the book changed: saved and pushed
          merged.conflicts = (merged.conflicts || []).concat(kept.losses);
          if (typeof deps.noteReplaced === 'function') { try { deps.noteReplaced(kept.replaced); } catch (e) { /* the envelope is a courtesy */ } }
        }
      }
      // ONCE PER EDIT: the cloud goes on holding an edit this book's newer copy replaced until this book is
      // sent, and every round pulls the whole book (a refused send, tried again, would say it each time).
      if ((merged.conflicts || []).some(isEdit)) merged.conflicts = merged.conflicts.filter((c) => !(isEdit(c) && alreadyDone(c.key)));
      // Asked anew of what the cloud holds now; one whose copy still cannot be kept is held back again below.
      heldBack.clear();
      // What the merge took from this book, kept on disk as named losses (sync-conflicts/, the
      // Mac's shape) before anything else is said about it.
      if (merged.conflicts && merged.conflicts.length && typeof deps.keepLosses === 'function' && global.KhaytSync.lossesFromConflicts) {
        losses = global.KhaytSync.lossesFromConflicts(merged.conflicts, local);
      }
    } catch (e) { putBack(); throw e; }
    // From here a person may type while the copies are written; a later failure is `owed`.
    if (losses.length) {
      const lossOf = new Map(losses.map((l) => [l.record, l]));
      const { on, left } = await writeMerged(losses, new Set(merged.conflicts.filter((c) => !isEdit(c)).map((c) => lossOf.get(c.discarded))));
      if (deps !== d) return { ok: false, error: 'off' };
      for (const c of merged.conflicts) {
        if (!isEdit(c)) {
          if (left.has(lossOf.get(c.discarded))) c.notKept = true;
          continue;
        }
        const k = c.collection + ':' + c.id;
        c.kept = on.has(k);
        const loss = lossOf.get(c.discarded);
        // Not written: next round. A row the host will never take is sent.
        const again = !c.kept && left.has(loss);
        if (c.own === true) { if (again) keepOurs(c, loss, merged, local, r.store); continue; }
        if (again) heldBack.set(k, { key: c.key, loss, theirs: c.discarded, away: c.deletedAway === true });
      }
    }
    merged.conflicts = (merged.conflicts || []).filter((c) => !(c && c.stands));
    // A merge can discard a local edit whose record was deleted on another
    // device (delete wins, but no longer silently). Hand those to the host so it
    // can tell the user; kept as an injected hook so this module stays UI-free.
    const edits = (merged.conflicts || []).filter(isEdit);
    if (edits.length) {
      for (const c of edits) if (heldBack.has(c.collection + ':' + c.id)) c.heldBack = true;
      merged.conflicts = merged.conflicts.filter((c) => !(isEdit(c) && saidNow.has(c.key)));
      if (global.KhaytSync.stillTaken) merged.conflicts = global.KhaytSync.stillTaken(merged.conflicts, local.printLog);
    }
    if (merged.conflicts && merged.conflicts.length && typeof deps.onConflicts === 'function') {
      try { deps.onConflicts(merged.conflicts); } catch (e) { /* surfacing must never break the sync */ }
    }
    for (const c of edits) saidNow.add(c.key);
    if (owed) owed = Object.assign({}, merged, { conflicts: [], told: merged.conflicts || [] });   // said; the save is still to come
    noteDone(edits.filter((c) => c.kept === true).map((c) => c.key));
    // NOTHING CHANGED, NOTHING WRITTEN (desktop hang plan C, Nov 30). A pull
    // that applied, removed and recorded nothing leaves `local` exactly as it
    // was built, and applying it, reseeding and saving it cost a full save
    // (~0.2-0.5 s on a 16k-model library) for no change. Every caller pushes
    // straight after (syncNow re-pushes; enableCloudAutoSync calls syncNow),
    // so a server that is behind still gets this side's records.
    // A tie settled by stamping (stampTies) is counted in `applied`, the side this device kept as
    // well as the side it took, so a stamp is never "nothing changed": it is saved and re-pushed.
    // Nothing changed: nothing to save, and nothing to commit (#3091 review). The pull stays
    // pending until a later pull's commit or a push keeps the view.
    // A copy that won a tie goes up (`resend`): the pull is committed below, or the push would not send it.
    if (!merged.applied && !merged.removed && !merged.recorded && !(merged.resend || []).length) { owed = null; return { ok: true, rev: r.rev, merged, unchanged: true }; }
    deps.applySnapshot(local);
    // Reseed the change-index to the merged baseline so the subsequent save
    // doesn't re-stamp the just-merged records as fresh changes (avoids churn).
    try { if (global.KhaytSync.seedIndex) global.KhaytSync.seedIndex(deps.buildSnapshot()); } catch (e) { /* non-fatal */ }
    // A number the merge KEPT from a copy that came without it (lib/cloud-inbox.js keptNumbers) is this
    // book's own change: stamped so the save below gives it a new rev and pushes it, or the cloud keeps
    // the unnumbered copy and every pull fights the same tie (Fable, #3446).
    try {
      if (Array.isArray(merged.keptNumbers) && merged.keptNumbers.length && global.KhaytSync.markChanged) {
        global.KhaytSync.markChanged('printLog', merged.keptNumbers);
      }
      // So is a marker the merge DROPPED (lib/cloud-inbox.js droppedMarkers): the cloud and the phones
      // hold the marked copy, and a phone refuses Share and Print on it until the cleared one arrives
      // with a higher rev (Fable, Mac #3481 review).
      if (Array.isArray(merged.droppedMarkers) && merged.droppedMarkers.length && global.KhaytSync.markChanged) {
        global.KhaytSync.markChanged('printLog', merged.droppedMarkers);
      }
    } catch (e) { /* non-fatal: pushed with the job's next edit */ }
    // A price cut that came in and left a job paid above its bill (#120): settled AFTER the baseline is
    // seeded, so the settle is this device's own change, saved and pushed (deps.afterMerge).
    if (typeof deps.afterMerge === 'function') { try { deps.afterMerge(merged); } catch (e) { /* never blocks the merge */ } }
    deps.save();
    owed = null;
    await commitView(r.pullId);
    return { ok: true, rev: r.rev, merged };
  }

  /**
   * The pulled view may be kept on disk only once the book it was merged into is SAVED (#3071
   * review a): deps.commitView writes the save now and, when it landed, tells main to keep the view.
   * A host without it keeps the view in memory only, and the next launch pulls it again.
   */
  async function commitView(pullId) {
    if (!deps || typeof deps.commitView !== 'function') return;
    try { await deps.commitView(pullId); } catch (e) { /* the view stays unkept: a dearer pull next launch, never a wrong one */ }
  }

  const api = {
    configure, stop, isOn, hasPulled, status, error, refusalCode, onStatus, needsSignIn, signedInAgain, shopDeletion, shopDeletionStatus,
    SHOP_DELETING, SHOP_DELETED,
    scheduleSync, syncNow, syncBoth, windowOpen, pullMerge, pullOnce, flush, heldRecords, writeOwed, sendOwed, shownAgain, refusedOne: () => someRefused,
    DEFAULT_DEBOUNCE_MS, DEFAULT_RETRY_BASE_MS, DEFAULT_RETRY_MAX_MS,
  };

  Object.assign(global, { KhaytCloudSync: api });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
