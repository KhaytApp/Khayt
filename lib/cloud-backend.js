'use strict';

/**
 * Desktop-side Khayt Cloud sync client (Phase 1, blob-first, single writer).
 * See docs/KHAYT-3.0-PHASE1-SPEC.md §5.
 *
 * Implements the Phase 0 SyncBackend shape (pushDeltas / pullDeltas / status)
 * over a blob-first protocol: the whole store is end-to-end encrypted (via the
 * injected `crypto` = lib/sync-crypto) and pushed with an optimistic `rev` guard.
 * The desktop is the single writer, so a 409 (another device pushed) is the rare
 * safety-net path: caller pulls, merges, and re-pushes.
 *
 * Pure and testable by construction: `transport` is injected (HTTP in the app,
 * an in-memory server in tests), so this module makes NO hosting assumptions and
 * holds no secrets — the DEK is supplied per call via `getDek()`.
 *
 *   transport({ method, path, headers?, body? }) -> { status, headers?, body? }
 */
/**
 * Delta writes are OFF, and this is the readers-first half of the rollout.
 *
 * A push today ships the whole store. Measured on a real store, that is 9,590 B
 * where the record that actually changed is 1,134 B — and the gap widens every
 * month a shop operates, because blob cost is `store size × saves` while delta
 * cost is flat. docs/KHAYT-CLOUD-COST-PER-SHOP.md §4.
 *
 * Turning it on is NOT a one-line flip, and the reason is worth stating where
 * the flag is rather than in a document nobody reads first. A shop can be
 * running several desktops on different versions. If the server holds
 * `base + deltas` and an OLD desktop pulls, it gets the base alone — a store
 * that is silently missing every delta — merges into it, and pushes the result
 * as a full blob. That push is well-formed and its baseRev is correct, so
 * nothing rejects it, and the newer edits are gone.
 *
 * That is worse than the compression rollout it otherwise resembles: a beta.16
 * client hitting a gzipped blob simply STOPS syncing, loudly. This one keeps
 * working and eats data.
 *
 * The ordering was: ship the reader, let it reach the field, and only then let
 * anything write deltas — and even then the server has to refuse a delta push
 * for a shop that still has a blob-only device attached, which is a server-side
 * decision this module cannot make on its own.
 *
 * **That condition is now met, which is why this is `true`.** khayt-cloud#16
 * holds the gate, and it was read rather than assumed before flipping:
 *
 *   - `shopTakesDeltas()` refuses a chain unless EVERY credential in scope has
 *     announced `X-Delta-Capable: 1`. Unknown counts as blob-only — including a
 *     live token nobody has been observed using, and org siblings, because an
 *     owner at HQ reads a branch's store through `/org/branches/{id}/store`.
 *   - It refuses with **404**, the documented "this server takes no deltas"
 *     answer, so a shop that is not yet eligible falls through to the blob push
 *     below and syncs exactly as it always has. That is what makes flipping this
 *     safe at ANY level of field adoption rather than only at full adoption.
 *   - A full push from a device that never announced capability, while a chain
 *     exists, is refused with **412** and a sentence telling the owner to update.
 *     Loud, and the cursor does not advance, so nothing is lost.
 *
 * The hazard below is therefore still real and its test still passes — what
 * changed is that a chain can no longer exist while a device that would flatten
 * it is attached. Prevention at chain-creation time, not filtering at read time.
 *
 * Flipping this back is safe at any moment: it costs a shop the saving, not its
 * data, and a full push compacts whatever chain had formed.
 */
const DELTA_WRITES = true;

/**
 * When a delta chain has to be reset by a full push.
 *
 * A chain cannot grow forever: a cold device pays for the base PLUS every delta
 * ever appended, and every delta in that pull is one decrypt. Two bounds, and
 * whichever binds first wins.
 *
 * **COMPACT_RATIO — chain bytes ≤ R × base bytes.** Derived rather than picked
 * (`scripts/cloud-cost-model.mjs`): a shop sends `R × base / delta` deltas per
 * cycle and then one base, so
 *
 *     push bytes/month = saves × delta × (1 + 1/R)
 *
 * The store size **cancels**. R alone fixes the push cost as a multiple of the
 * ideal, identically for a hobbyist and a farm, and what it trades against is
 * the cold pull, bounded by `base × (1 + R)`. R = 2 costs 1.50× the ideal for a
 * cold pull of at most 3× a blob — the knee of that curve. R = 10 saves another
 * 0.4× on push and costs 11× on a cold pull, which is a bad trade.
 *
 * **MAX_CHAIN_DELTAS — an absolute count.** The ratio self-scales by store size,
 * which is right for bytes and wrong for TIME: at R = 2 a busy shop would reach
 * ~3,850 deltas, i.e. 3,850 decrypts on a cold pull. The cap bounds that at a
 * fixed latency for every shop. For a small shop the ratio binds first and the
 * cap never applies, which is the intended division of labour.
 */
const COMPACT_RATIO = 2;
const MAX_CHAIN_DELTAS = 1000;

// What may go up is cloud-outbox's decision, not this module's: secrets masked,
// the device-private fields (ntfy topic, webhook URLs) masked, and anything
// sealed on disk masked. The renderer's snapshot already carries masks for the
// first; the second it holds in the clear, because the settings screen shows
// them. Loaded for its side effect: forCloud reads the lists from the global.
require('./store-secret-paths.js');
const { forCloud } = require('./cloud-outbox.js');

/**
 * A failure the shop can act on, rather than a number it cannot.
 *
 * Every non-200 here used to become `push failed: HTTP 413` — and 413 is the
 * plan's size limit, which the server already explains in words the owner can do
 * something about. The badge then said "Sync error" and nothing else, so a shop
 * that had outgrown its plan saw a red light with no reason and no next step,
 * indefinitely. Same for the 412 a build that cannot read a delta chain gets: the
 * whole point of failing loudly is lost if the loud part is a status code.
 *
 * The code is kept as well — it is what a bug report needs — but the server's
 * sentence leads, because that is the half a shop can act on.
 */
function httpFailure(what, res) {
  const said = res && res.body && typeof res.body.error === 'string' && res.body.error.trim();
  const code = `HTTP ${res && res.status}`;
  const err = new Error(said ? `${what}: ${said} (${code})` : `${what}: ${code}`);
  // Kept as a number so a caller can tell a refusal that retrying will never
  // fix (401, 403, 412, 413) from one that time might (5xx).
  err.status = res && res.status;
  // A 423 "shop-deleting" carries the deletion's date; a 401 may carry a reason. Kept so the window can
  // tell a shop waiting to be deleted, or deleted, from a sign-in that ended (lib/cloud-shop-deletion.js).
  const b = res && res.body && typeof res.body === 'object' ? res.body : null;
  if (b && typeof b.reason === 'string') err.reason = b.reason;
  if (b && typeof b.deleteAfter === 'string') err.deleteAfter = b.deleteAfter;
  return err;
}

const META = new Set(['tombstones', 'settings', 'meta']);
const collectionsOf = (snapshot) => Object.keys(snapshot)
  .filter((k) => !META.has(k) && Array.isArray(snapshot[k]));
const keyOf = (coll, rec) => coll + ':' + (rec && rec.id);

/** `collection:id -> rev` for every record in a snapshot. */
function revIndex(snapshot) {
  const m = new Map();
  if (!snapshot || typeof snapshot !== 'object') return m;
  for (const coll of collectionsOf(snapshot)) {
    for (const rec of snapshot[coll]) {
      if (rec && typeof rec === 'object') m.set(keyOf(coll, rec), rec.rev || 0);
    }
  }
  return m;
}

function tombIndex(snapshot) {
  const s = new Set();
  const list = (snapshot && Array.isArray(snapshot.tombstones)) ? snapshot.tombstones : [];
  for (const t of list) if (t) s.add(keyOf(t.collection, t));
  return s;
}

/**
 * May a view restored from disk be adopted against the local store we find on
 * launch? Answering "yes" too readily is the way warm launch turns into data
 * loss, so this is the guard the whole feature rests on.
 *
 * **The hazard.** A retained view says "the server holds these records at these
 * revs", and everything newer than it is what gets pushed. Within a session
 * that claim cannot go stale in a dangerous direction, because the local store
 * only moves forward. Across a restart it can: the store may have been restored
 * from a backup, rolled back by `.prev` recovery, or copied in from another
 * machine. Then local holds an OLDER record than the view says the server has,
 * `changesSincePush` sees a difference, and the older record is pushed over the
 * newer one — on every device, not just this one.
 *
 * A cold pull has no such failure: it returns the server's records and the merge
 * engine keeps the higher rev. So the rule is simply that the cache may only be
 * used where it cannot change that outcome:
 *
 * > Every record the view says the server holds must be present locally at the
 * > same rev or newer — or be locally tombstoned, which is a deletion travelling
 * > forward rather than local state travelling backward.
 *
 * The reverse direction needs no check: records local has and the view does not
 * are ordinary unpushed edits, which is the normal case.
 *
 * Deliberately conservative. A false "no" costs one cold pull — the behaviour of
 * every launch before this existed. A false "yes" costs a shop its data.
 */
function viewSafeForLocal(view, local) {
  if (!view || typeof view !== 'object' || Array.isArray(view)) return false;
  if (!local || typeof local !== 'object' || Array.isArray(local)) return false;

  const localRevs = revIndex(local);
  const localTombs = tombIndex(local);

  for (const coll of collectionsOf(view)) {
    for (const rec of view[coll]) {
      if (!rec || typeof rec !== 'object') continue;
      const k = keyOf(coll, rec);
      if (localRevs.has(k)) {
        // Local is behind the server on a record it still holds: exactly the
        // rollback this guard exists for.
        if (localRevs.get(k) < (rec.rev || 0)) return false;
      } else if (!localTombs.has(k)) {
        // Local no longer has a record the server does, and never deleted it.
        // Whatever removed it, only a cold pull can put it back.
        return false;
      }
    }
  }

  // A record the server has deleted but local still holds, with no local
  // tombstone, is the same rollback seen from the other side — warm, it would
  // be pushed back up and resurrected for everyone.
  for (const k of tombIndex(view)) {
    if (localRevs.has(k) && !localTombs.has(k)) return false;
  }

  return true;
}

function createCloudBackend({ transport, crypto, shopId, getDek, sync, deltaWrites, viewCache, getLocalSnapshot, revMemory, log }) {
  // Where a failure the sync survives is said (#3071 review c): console unless the host passes one.
  const warn = (log && typeof log.warn === 'function') ? (...a) => log.warn(...a) : (...a) => console.warn(...a);
  // A pull's view waits here until the host has SAVED the book it was merged into (commitView,
  // #3071 review a): persisted before that, a quit or a cancelled restore in between left a view
  // newer than the book on disk, and the next launch's pull judged its overwrites against it.
  // Each pull has an id; only that pull's commit writes it (#3091 review). `before` is the backend
  // as it was before the FIRST uncommitted pull, so discardPull can put it back and the next pull
  // asks the server again for what the book never took. A successful push supersedes it.
  let pendingPull = null;   // { id, before: { serverView, lastServerRev, counters, pushedRevs, pushedTombs } }
  let pullSeq = 0;
  // What the server held per record ('collection:id' → rev), kept apart from the view so a view
  // that is missing or refused still leaves the baseline (lib/cloud-view-cache.js loadBaseline).
  let baseline = null;
  if (viewCache && typeof viewCache.loadBaseline === 'function') {
    try { baseline = viewCache.loadBaseline(); } catch (e) { baseline = null; }
  }
  if (typeof transport !== 'function') throw new Error('transport function required');
  if (!crypto || typeof crypto.encryptStore !== 'function') throw new Error('crypto (sync-crypto) required');
  if (!shopId) throw new Error('shopId required');
  if (typeof getDek !== 'function') throw new Error('getDek() required');

  let lastServerRev = 0;
  let statusVal = 'idle';
  /** null = not yet probed; false = server is blob-only, stop asking. */
  let serverTakesDeltas = null;

  /**
   * The store as the server holds it at `lastServerRev` — the thing `?since=`
   * folds onto. null = cold: ask for the base and the whole chain.
   *
   * It has to be its OWN copy, and that is the entire difficulty of the warm
   * pull. The tempting target is the local store, and it is quietly wrong:
   * `applyDeltas` assigns records by reference (`arr[i] = incoming`), and the
   * local store carries edits the server has never seen. Fold onto it and the
   * following `markAllPushed` records those local-only records as already sent,
   * so they never ship again — a data-loss bug wearing the costume of an
   * optimisation.
   *
   * So it is cloned on the way IN (nothing the caller holds can reach into it)
   * and on the way OUT (the caller merges the returned store into local state by
   * reference, and must not thereby be editing our copy of the server's).
   *
   * INVARIANT: `serverView` and `lastServerRev` move together or not at all. A
   * view that lags its rev is worse than no view — `?since=rev` would return the
   * empty slice the server correctly considers complete, and the fold would hand
   * back a store missing everything between the two.
   *
   * With a `viewCache` the pair also OUTLIVES the process, which is what makes
   * launch warm (§7). The invariant is unchanged and the cache is written to
   * respect it: one file, one atomic rename, never one half of the pair. Note
   * that an older pair is not a broken one — `?since=` an older rev returns a
   * longer slice and folds just the same — so a save that never happened costs
   * bytes, not correctness.
   */
  let serverView = null;

  /**
   * Deep copy. JSON round-trip rather than structuredClone because it is exactly
   * what the wire does: the store is JSON on the way to `encryptStore` and comes
   * back JSON-parsed from `decryptStore`, so anything this would drop has already
   * been dropped by the time it could matter.
   */
  const clone = (v) => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));

  /**
   * What this backend has already sent the server: `collection:id -> rev`, plus
   * the tombstones it has sent.
   *
   * It is NOT a cursor, and that is the whole point. The obvious implementation
   * — `extractDeltas(snapshot, maxCursor(lastPushed))` — is broken, because
   * `rev` is a PER-RECORD counter rather than a global sequence. `maxCursor`
   * returns the largest rev in the store, so in a store whose records sit at
   * rev 1, a brand-new record also arrives at rev 1 and `rev > since.rev` is
   * false: the new record is invisible and never ships.
   *
   * The existing engine tests did not catch this because they extract from
   * `{rev: 0}`, which selects everything and never exercises the comparison.
   *
   * Comparing each record's rev against the rev we last sent has no such
   * failure mode: it asks "is this the version they have?", which is the actual
   * question, and it needs nothing global.
   */
  let pushedRevs = new Map();
  let pushedTombs = new Set();

  /** Wire size of the base this backend last published, and the chain on top. */
  let baseWireBytes = 0;
  let chainWireBytes = 0;
  let chainCount = 0;
  /**
   * The server said the chain is full (409 `{ rev, compact: true }`). Its rule
   * has a trigger ours cannot see — base plus chain over the PLAN's size — so a
   * shop near its cap is told to compact while shouldCompact() still says no.
   * `rev` is then our own head, so the ordinary 409 answer (pull, merge,
   * re-push) changes nothing and the next delta is refused the same way:
   * a sync that never finishes. Only a full push clears it.
   */
  let serverWantsCompaction = false;

  const wireSize = (body) => {
    try { return JSON.stringify(body).length; } catch (e) { return 0; }
  };

  /**
   * Has the chain earned a full push? See COMPACT_RATIO / MAX_CHAIN_DELTAS.
   *
   * Unknown base size means the chain cannot be judged against anything, so the
   * count cap is the only guard — never "no opinion", which would let a chain
   * run away on exactly the path where state was lost.
   */
  function shouldCompact() {
    if (serverWantsCompaction) return true;
    if (chainCount >= MAX_CHAIN_DELTAS) return true;
    if (!baseWireBytes) return false;
    return chainWireBytes > COMPACT_RATIO * baseWireBytes;
  }

  /** Record everything in `snapshot` as sent — after a full push, or a pull. */
  function markAllPushed(snapshot) {
    pushedRevs = new Map();
    pushedTombs = new Set();
    if (!snapshot || typeof snapshot !== 'object') return;
    for (const coll of collectionsOf(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (rec && typeof rec === 'object') pushedRevs.set(keyOf(coll, rec), rec.rev || 0);
      }
    }
    for (const t of (Array.isArray(snapshot.tombstones) ? snapshot.tombstones : [])) {
      if (t) pushedTombs.add(keyOf(t.collection, t));
    }
  }

  /**
   * Write the view and its rev where the next launch can find them.
   *
   * Called from every point where the pair moves, and from nowhere else — the
   * counters ride along because a warm launch never sees a cold reply, and
   * `baseWireBytes` is only ever learned from one of those or from this device's
   * own full push. Drop it and the byte half of the compaction policy silently
   * stops applying (§6), leaving only MAX_CHAIN_DELTAS.
   *
   * Failure is swallowed on purpose: a cache that cannot be written must cost a
   * cold pull, never a sync.
   */
  function persistView() {
    if (!viewCache) return;
    // A pulled view not yet merged into a SAVED book is not written (commitView writes it).
    if (pendingPull) return;
    try {
      if (serverView && lastServerRev > 0) {
        const ok = viewCache.save({ rev: lastServerRev, view: serverView, baseWireBytes, chainWireBytes, chainCount });
        // Said, not swallowed (#3071 review c): the next launch then pulls cold and judges its
        // overwrites against the baseline, which is written separately just below.
        if (ok === false) warn('[cloud] the server view could not be kept on disk; the next launch pulls it again');
        baseline = revMapOf(serverView);
        if (typeof viewCache.saveBaseline === 'function') {
          const b = viewCache.saveBaseline(baseline);
          if (b !== true) {
            // The baseline on disk is now OLDER than the book: judged against it, an edit merged
            // since would read as unsent and be reported lost. It is not trusted (in memory, and on
            // disk by its marker) until the next good write; overwrites are logged, not reported.
            baseline = null;
            if (typeof viewCache.distrustBaseline === 'function') { try { viewCache.distrustBaseline(); } catch (e) { /* the marker is best effort too */ } }
            warn('[cloud] the sync baseline could not be kept on disk; overwrites are not reported until it is:', b && b.message);
          }
        }
      } else {
        viewCache.clear();
      }
    } catch (e) { warn('[cloud] keeping the server view failed:', e && e.message); }
  }

  /** 'collection:id' → rev for every record in a store; a missing or bad rev is 0 (#3071 review b). */
  function revMapOf(store) {
    const out = {};
    for (const [coll, rows] of Object.entries(store || {})) {
      if (!Array.isArray(rows)) continue;
      for (const r of rows) if (r && typeof r.id === 'string') out[coll + ':' + r.id] = numRev(r.rev);
    }
    return out;
  }
  function numRev(v) { return Number.isSafeInteger(v) && v > 0 ? v : 0; }

  /**
   * The host has SAVED the book this pull was merged into: the view (and the baseline) may now be
   * kept on disk. Called by main after the window's save of the merged book succeeded.
   */
  function commitView(id) {
    if (!pendingPull || id !== pendingPull.id) return false;   // another pull's, or already settled
    pendingPull = null;
    persistView();
    return true;
  }

  /**
   * The book did NOT take this pull (a Restore cancelled, a save that failed): the backend goes back
   * to where it was before it, so the next pull asks the server for the same changes again, and
   * nothing it held is kept on disk. Only the pull's own id discards it. → true when discarded.
   */
  function discardPull(id) {
    if (!pendingPull || id !== pendingPull.id) return false;
    const b = pendingPull.before;
    serverView = b.serverView;
    lastServerRev = b.lastServerRev;
    baseWireBytes = b.baseWireBytes;
    chainWireBytes = b.chainWireBytes;
    chainCount = b.chainCount;
    pushedRevs = b.pushedRevs;
    pushedTombs = b.pushedTombs;
    pendingPull = null;
    return true;
  }

  /**
   * Drop every claim this backend makes about the server, and start cold.
   *
   * `viewSafeForLocal` catches a rolled-back store at CONSTRUCTION — unlock or
   * launch, against the store on disk. A restore performed while the app is
   * RUNNING never reaches it: the backend is not rebuilt, so the retained view,
   * the rev and the pushed-revs cursor all survive an event that just moved
   * local state backwards. That is the same hazard §7 describes, arriving
   * through the one door the guard does not stand in.
   *
   * What makes it dangerous is the cursor, not the view. `changesSincePush`
   * ships whatever disagrees with `pushedRevs`, and after a restore that is
   * every rolled-back record; the blob path is worse still, because a full push
   * with a baseRev the server accepts replaces the server's newer copy outright
   * and every device pulls the older store down. Neither says anything.
   *
   * So all five pieces go, and the rev with them. `lastServerRev = 0` is the
   * load-bearing one: it makes the next push a blob guarded on rev 0, which the
   * server refuses with a 409 for any shop that has ever pushed — and a 409 is
   * pull → merge → re-push, where the merge engine keeps the higher rev. The
   * restore then costs a cold pull and repairs, instead of succeeding quietly
   * and destroying.
   *
   * Note this is strictly more than `_setServerRev` does: that drops the view
   * and the file but LEAVES `pushedRevs`, so a rolled-back record would still be
   * measured against the revs the server has and shipped as a delta.
   */
  function forgetServerView() {
    pendingPull = null;
    serverView = null;
    lastServerRev = 0;
    pushedRevs = new Map();
    pushedTombs = new Set();
    // Only ever learned from a cold reply or this device's own full push, and
    // both of those are now ahead of us — keeping them would measure the next
    // chain against a base this backend no longer has any claim to.
    baseWireBytes = 0;
    chainWireBytes = 0;
    chainCount = 0;
    serverWantsCompaction = false;
    // On disk too, or the next launch restores the very pair this just declared
    // unusable — and it would restore it against a store that has since been
    // saved, which is the one case `viewSafeForLocal` can be talked into.
    if (viewCache) { try { viewCache.clear(); } catch (e) { /* best effort */ } }
  }

  /**
   * Everything the server does not yet have, in the shape applyDeltas consumes.
   * `settings` is not an array collection, so it is not covered here — a
   * settings change still needs a full push, which is why compaction exists.
   */
  function changesSincePush(snapshot) {
    const deltas = [];
    for (const coll of collectionsOf(snapshot)) {
      for (const rec of snapshot[coll]) {
        if (!rec || typeof rec !== 'object') continue;
        if (pushedRevs.get(keyOf(coll, rec)) !== (rec.rev || 0)) deltas.push({ collection: coll, record: rec });
      }
    }
    const tombstones = (Array.isArray(snapshot.tombstones) ? snapshot.tombstones : [])
      .filter((t) => t && !pushedTombs.has(keyOf(t.collection, t)));
    return { deltas, tombstones, cursor: { rev: 0, ts: '' } };
  }

  /** Delta writes need both the engine and the switch; either missing = blob. */
  const canWriteDeltas = () =>
    !!sync && typeof sync.applyDeltas === 'function'
    && (typeof deltaWrites === 'boolean' ? deltaWrites : DELTA_WRITES);

  /**
   * Fold an encrypted delta chain onto a decrypted base.
   *
   * Each entry is its own ciphertext, so the server stores and returns opaque
   * items and never learns what changed — only that something did, and how big
   * it was. Order is the server's rev order, which is a total order because the
   * optimistic guard refuses anything built on a stale head.
   */
  function foldDeltas(base, deltas) {
    if (!Array.isArray(deltas) || !deltas.length) return base;
    if (!sync || typeof sync.applyDeltas !== 'function') {
      // Refusing beats guessing: a store folded without the engine would be
      // missing exactly the newest edits, which is the failure this whole
      // module is arranged to prevent.
      throw new Error('server returned deltas but no sync engine is available to fold them');
    }
    let store = base;
    for (const d of deltas) {
      const payload = crypto.decryptStore(d.ciphertext, getDek()); // throws on wrong key / tamper
      sync.applyDeltas(store, payload, { appendOnly: [], asSent: true });
    }
    return store;
  }

  /**
   * Pull the store. Understands both shapes: the blob a Phase 1 server returns,
   * and a `{ ciphertext, deltas: [...] }` chain from a delta-capable one.
   *
   * Asks for `?since=` whenever it holds a server view, which is a requirement
   * rather than an optimisation: without it every pull re-downloads the base AND
   * the whole chain, which makes pulls WORSE than blob-only and can cancel the
   * push saving on its own.
   *
   * Which reply came back is decided by the presence of `ciphertext`, not by
   * what was asked for. The server includes the base exactly when the caller is
   * behind it, so a chain that was compacted while this device was away arrives
   * as a cold reply on its own and needs no special case here.
   */
  /** {"collection:id": rev} from `prior` for each record whose rev differs in `next` ({} without a prior view). */
  /**
   * `prior`: the server view before this pull (a store), or, when there is none, the kept baseline
   * ('collection:id' → rev). A record with no numeric rev counts as rev 0 on both sides (#3071
   * review b): it used to get no baseline at all, so an overwrite of it was never reported.
   */
  // Ties this book won before this launch and never sent (lib/sync.js unsentTies): there the server's copy
  // at that rev is not ours, so ours counts as unsent.
  let wonTies = new Map();
  function baseRevsBefore(prior, next) {
    const out = {};
    if (!prior || typeof prior !== 'object' || !next || typeof next !== 'object') return out;
    const isStore = Object.values(prior).some((v) => Array.isArray(v));
    const was = new Map(isStore ? Object.entries(revMapOf(prior)) : Object.entries(prior).filter(([, v]) => Number.isSafeInteger(v)));
    // ANOTHER COPY AT THE SAME REV: a device that won a tie sent its own over the one held here (lib/sync.js
    // winnerSends). An edit made on the copy we held was not made on this one, so the base is the rev before
    // it; without that, a relaunched device replaced the winner's edit and said nothing (T1 of the ties
    // review). Told by the save time and the content, which only the retained copy has: the kept baseline
    // holds revs alone, and says nothing as before.
    const differs = sync && typeof sync.fingerprint === 'function'
      ? (coll, a, b) => String(a.updatedAt || '') !== String(b.updatedAt || '') && sync.fingerprint(a, coll) !== sync.fingerprint(b, coll) : () => false;
    for (const [coll, rows] of Object.entries(next)) {
      if (!Array.isArray(rows)) continue;
      const held = new Map(isStore && Array.isArray(prior[coll]) ? prior[coll].filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]) : []);
      for (const r of rows) {
        if (!r || typeof r.id !== 'string') continue;
        const k = coll + ':' + r.id;
        if (was.has(k) && was.get(k) === numRev(r.rev) && held.has(r.id) && differs(coll, held.get(r.id), r)) out[k] = was.get(k) - 1;
        else if (was.has(k) && was.get(k) !== numRev(r.rev)) out[k] = was.get(k) - (wonTies.get(k) === was.get(k) ? 1 : 0);
      }
    }
    return out;
  }

  async function pull() {
    statusVal = 'syncing';
    try {
      const warm = !!serverView && lastServerRev > 0;
      const res = await transport({
        method: 'GET',
        path: `/v1/shops/${shopId}/store` + (warm ? `?since=${lastServerRev}` : ''),
      });
      // No store on the server — so its head is 0, whatever this device last
      // pushed. Keeping the old rev was a trap: every push then guarded on a
      // head that no longer exists, earned 409 `{ rev: 0 }`, pulled this same
      // 204 and tried again, and the shop never synced. A 204 is safe to
      // believe since a store row whose object is missing answers 500 instead
      // (khayt-cloud #68): this is "nothing here", never "something was lost".
      if (res.status === 204) {
        forgetServerView();
        statusVal = 'idle';
        return { store: null, rev: 0 };
      }
      if (res.status !== 200) throw httpFailure('pull failed', res);
      const { ciphertext, rev, deltas } = res.body || {};

      // ROLLBACK. A reply BELOW the highest revision this device has seen of
      // this shop's cloud has gone backwards: an old store served again. It
      // is refused before anything is decrypted or folded, and held so the
      // shop can say it restored the cloud on purpose (acceptRollback). See
      // lib/cloud-revision-memory.js; the Mac's CloudReader does the same.
      if (revMemory) {
        const seen = revMemory.highest();
        const got = rev || 0;
        if (seen !== null && got < seen) {
          revMemory.refused(got);
          const err = new Error(`The cloud copy went backwards (revision ${got}, this device has seen ${seen}). Nothing was changed.`);
          err.code = 'CLOUD_WENT_BACKWARDS';
          err.seen = seen;
          err.got = got;
          throw err;
        }
      }

      let base;
      if (ciphertext !== undefined && ciphertext !== null) {
        base = crypto.decryptStore(ciphertext, getDek());   // throws on wrong key / tamper
      } else if (warm) {
        // A warm reply deliberately carries no base: the whole point is to fold
        // onto what we already hold. Clone on the way in so folding cannot touch
        // the retained view until we choose to adopt the result.
        base = clone(serverView);
      } else {
        // Asked for everything and got no base. Refusing beats guessing, for the
        // same reason foldDeltas refuses: a store built on the wrong base is
        // missing exactly the edits this module exists to protect.
        throw new Error('pull returned no base and no server view to fold onto');
      }

      const store = foldDeltas(base, deltas);
      const slice = Array.isArray(deltas) ? deltas : [];
      // WHAT THE SERVER HELD BEFORE THIS PULL, per record this pull changes: the baseline an
      // overwrite of an unsent local edit is judged against (lib/sync.js remote_over_local_edit).
      // The renderer's own baseline lives in memory and is gone after a relaunch; this view is
      // persisted (viewCache), so the first pull after a launch still says what it overwrote.
      // No view (the first pull after install, or a cache missing, corrupt or refused): the kept
      // baseline stands in for it (#3071 review a), so an overwrite of an edit this book made since
      // its last push is still reported.
      const baseRevs = baseRevsBefore(serverView || baseline, store);
      // The backend as it was before this pull (kept from the FIRST uncommitted one), for discardPull.
      const before = { serverView, lastServerRev, baseWireBytes, chainWireBytes, chainCount,
        pushedRevs: new Map(pushedRevs), pushedTombs: new Set(pushedTombs) };
      lastServerRev = rev || 0;
      if (revMemory) revMemory.saw(lastServerRev);
      // Whatever we just folded is what the server has, so it is both the
      // baseline the next delta is measured against and the next `?since=` base.
      serverView = store;
      markAllPushed(serverView);

      if (ciphertext !== undefined && ciphertext !== null) {
        // A cold reply shows the whole chain, so adopt it outright — it may be
        // longer than anything this backend appended, because another device
        // pushes onto the same chain.
        baseWireBytes = wireSize({ ciphertext, baseRev: 0 });
        chainCount = slice.length;
        chainWireBytes = slice.reduce((n, d) => n + wireSize(d), 0);
      } else {
        // A warm reply shows only what is NEWER than `since`, so these ADD to
        // what was already known. Replacing them would undercount the chain and
        // let it run past MAX_CHAIN_DELTAS without ever asking for compaction.
        // The base is untouched by any of this, so its size still stands.
        chainCount += slice.length;
        chainWireBytes += slice.reduce((n, d) => n + wireSize(d), 0);
      }
      // Kept on disk only once the host has saved the merged book (commitView with this id).
      pullSeq += 1;
      pendingPull = { id: pullSeq, before: pendingPull ? pendingPull.before : before };
      statusVal = 'idle';
      // Out by clone as well: the caller merges this into local state by
      // reference, and those records must not be ours.
      //
      // `tieStamp`: the server says every device in this shop settles equal-rev ties by stamping
      // (each announces X-Tie-Stamp). The merge of THIS reply may stamp only on this answer, never
      // a remembered one, so an older device attaching turns it off on the next pull. Absent or
      // anything but true means off (lib/sync.js applyDeltas opts.stampTies).
      return { store: clone(store), rev: lastServerRev, tieStamp: !!(res.body && res.body.tieStamp === true), baseRevs, pullId: pullSeq };
    } catch (e) {
      statusVal = 'error';
      throw e;
    }
  }

  /**
   * Push the whole store as an encrypted blob with an optimistic rev guard.
   * Returns { conflict:false, rev } on success, or { conflict:true, serverRev }
   * if the server's rev moved (caller should pull → merge → re-push).
   */
  /**
   * The book for a whole-book send. Who published a job's page last (`portalPageBy`) is no edit and has no
   * version of its own, but 4.17.1 and older read it as one: a copy at the version they hold that differs
   * only there makes them say an edit was replaced. So a job at the server's version goes up with the
   * server's value, and ours with the job's next change.
   */
  function asServerHas(snapshot) {
    const log = snapshot && snapshot.printLog;
    if (!serverView || !Array.isArray(log) || !Array.isArray(serverView.printLog)) return snapshot;
    const there = new Map(serverView.printLog.filter((r) => r && r.id != null).map((r) => [String(r.id), r]));
    return Object.assign({}, snapshot, { printLog: log.map((r) => {
      const s = r && there.get(String(r.id));
      if (!s || (s.rev || 0) !== (r.rev || 0) || JSON.stringify(s.portalPageBy) === JSON.stringify(r.portalPageBy)) return r;
      const out = Object.assign({}, r, { portalPageBy: s.portalPageBy });
      if (s.portalPageBy === undefined) delete out.portalPageBy;
      return out;
    }) });
  }

  async function push(snapshot) {
    statusVal = 'syncing';
    try {
      if (canWriteDeltas() && lastServerRev > 0 && serverTakesDeltas !== false && !shouldCompact()) {
        const sent = await pushDelta(snapshot);
        if (sent) return sent;   // null = server cannot take a delta now; fall through to the blob
      }
      snapshot = asServerHas(snapshot);
      const ciphertext = crypto.encryptStore(forCloud(snapshot), getDek());
      const blobBody = { ciphertext, baseRev: lastServerRev };
      const res = await transport({
        method: 'PUT',
        path: `/v1/shops/${shopId}/store`,
        body: blobBody,
      });
      if (res.status === 409) {
        statusVal = 'idle';
        return { conflict: true, serverRev: (res.body && res.body.rev) || 0 };
      }
      if (res.status !== 200) throw httpFailure('push failed', res);
      lastServerRev = (res.body && res.body.rev) || 0;
      // The server answered this device's own write: that is where it is now,
      // even below an old mark (a whole-store push after a cloud reset).
      if (revMemory) revMemory.confirmed(lastServerRev);
      // A full push republishes the base and compacts the chain, so everything
      // in this snapshot now counts as sent.
      markAllPushed(snapshot);
      wonTies.clear();
      // The server now holds exactly this, so the view moves with the rev — by
      // clone, because the caller goes on editing the snapshot it handed us.
      serverView = clone(snapshot);
      // The chain is gone and this is the base everything is now measured from.
      baseWireBytes = wireSize(blobBody);
      chainWireBytes = 0;
      chainCount = 0;
      serverWantsCompaction = false;
      // The server holds exactly what was pushed, so the view IS the pushed book: kept on disk,
      // and any pending pull is settled (the book it would have merged was just written over it).
      settleAfterPush(snapshot, null);
      statusVal = 'idle';
      return { conflict: false, rev: lastServerRev };
    } catch (e) {
      statusVal = 'error';
      throw e;
    }
  }

  /**
   * Push only what changed since the last successful push, as its own ciphertext.
   *
   * Returns the same shape as push() on success, or **null** when the server has
   * no delta endpoint — the caller then sends the whole blob, which is why a
   * Phase 1 server needs no flag and no version negotiation to keep working.
   * Also null when the server says the chain is full: same remedy, the blob.
   *
   * The cursor advances only on success. A delta that was rejected or never
   * arrived must stay in the next payload, or the change it carried is lost from
   * every device that was not the one holding it.
   */
  async function pushDelta(snapshot) {
    const payload = changesSincePush(snapshot);
    // A copy saved here last, at a version the cloud has another copy of (lib/sync.js tiesToSend). Only once the
    // pull that brought that other copy was merged, so it is named and kept before ours goes over it.
    const ties = !pendingPull && serverView && typeof sync.tiesToSend === 'function' ? sync.tiesToSend(snapshot, serverView) : [];
    const has = new Set(payload.deltas.map((d) => keyOf(d.collection, d.record)));
    for (const d of ties) if (!has.has(keyOf(d.collection, d.record))) payload.deltas.push(d);
    if (!payload.deltas.length && !payload.tombstones.length) {
      // Nothing to send: the book holds everything the view does (an unchanged merge left its pull
      // pending), so the view is kept now, or an idle device would pull it again every launch.
      if (pendingPull && serverView && viewSafeForLocal(serverView, snapshot)) { pendingPull = null; persistView(); }
      statusVal = 'idle';
      return { conflict: false, rev: lastServerRev, noop: true };
    }
    const deltaBody = { ciphertext: crypto.encryptStore(payload, getDek()), baseRev: lastServerRev };
    const res = await transport({
      method: 'POST',
      path: `/v1/shops/${shopId}/deltas`,
      body: deltaBody,
    });
    // No such route on a Phase 1 server. Remember it, so this costs one probe
    // per session rather than a wasted round trip on every save.
    if (res.status === 404 || res.status === 405) { serverTakesDeltas = false; return null; }
    serverTakesDeltas = true;
    // A full chain, not a moved head: push the whole store instead, which is the
    // only thing that compacts it. The delta stays unsent, so nothing is lost.
    if (res.status === 409 && res.body && res.body.compact === true) {
      serverWantsCompaction = true;
      return null;
    }
    // `rev: 0` is the server saying it holds no base at all, so there is no
    // chain to append to and nothing a whole store could overwrite. Send the
    // whole store at baseRev 0, as the Mac app does; the guard still refuses it
    // if another device got there first.
    if (res.status === 409 && res.body && res.body.rev === 0) {
      forgetServerView();
      return null;
    }
    if (res.status === 409) {
      statusVal = 'idle';
      return { conflict: true, serverRev: (res.body && res.body.rev) || 0 };
    }
    if (res.status !== 200) throw httpFailure('delta push failed', res);
    lastServerRev = (res.body && res.body.rev) || 0;
    if (revMemory) revMemory.confirmed(lastServerRev);
    markAllPushed(snapshot);
    // Mirror onto the view exactly what the server appended — the same payload,
    // not the whole snapshot. `settings` is not delta-covered, so the server's
    // copy of it is unchanged and the view's has to be too, or the next warm
    // pull would report a settings change the server never received.
    if (serverView) sync.applyDeltas(serverView, clone(payload), { appendOnly: [], asSent: true });
    chainWireBytes += wireSize(deltaBody);
    // Prefer the server's count: another device may have appended to the same
    // chain, and this backend would otherwise only ever see its own.
    chainCount = (res.body && Number.isFinite(res.body.deltaCount))
      ? res.body.deltaCount : chainCount + 1;
    settleAfterPush(snapshot, payload);
    for (const d of ties) wonTies.delete(keyOf(d.collection, d.record));
    statusVal = 'idle';
    return { conflict: false, rev: lastServerRev, delta: true, ties: ties.map((d) => keyOf(d.collection, d.record)) };
  }

  /**
   * After a successful push (#3091 re-check). A pending pull is settled only when the book that was
   * pushed holds everything the view does (viewSafeForLocal): then the view is kept on disk. When it
   * does not (the Restore dialog still open: pulled, not merged, and an unrelated edit pushed in the
   * background), the pull stays pending and the view is NOT kept, since it is ahead of the book; only
   * what the push itself sent goes into the baseline, so an edit made before that push is still
   * judged against the rev the server had for it. `payload`: the delta sent, or null for a blob.
   */
  function settleAfterPush(snapshot, payload) {
    if (!pendingPull || (serverView && viewSafeForLocal(serverView, snapshot))) {
      pendingPull = null;
      persistView();
      return;
    }
    if (!payload || !viewCache || typeof viewCache.saveBaseline !== 'function') return;
    const next = Object.assign({}, baseline || {});
    for (const d of (Array.isArray(payload.deltas) ? payload.deltas : [])) {
      if (d && d.record && typeof d.record.id === 'string') next[d.collection + ':' + d.record.id] = numRev(d.record.rev);
    }
    for (const t of (Array.isArray(payload.tombstones) ? payload.tombstones : [])) {
      if (t && typeof t.id === 'string') delete next[t.collection + ':' + t.id];
    }
    const b = viewCache.saveBaseline(next);
    if (b === true) baseline = next;
    else {
      baseline = null;
      if (typeof viewCache.distrustBaseline === 'function') { try { viewCache.distrustBaseline(); } catch (e) { /* best effort */ } }
      warn('[cloud] the sync baseline could not be kept on disk; overwrites are not reported until it is:', b && b.message);
    }
  }

  /** A refused look at the history says what the server said ("Only the owner can…"), else its number. */
  const refusedWith = (what, res) => {
    const said = res.body && typeof res.body.error === 'string' ? res.body.error.trim() : '';
    return new Error(said || `${what} failed: HTTP ${res.status}`);
  };

  /** List the shop's server-side snapshot history (metadata only — no ciphertext).
   *  Returns [{ id, rev, createdAt, bytes }] newest-first. */
  async function listSnapshots() {
    const res = await transport({ method: 'GET', path: `/v1/shops/${shopId}/snapshots` });
    if (res.status !== 200) throw refusedWith('snapshots list', res);
    return (res.body && res.body.snapshots) || [];
  }

  /** Fetch one snapshot and decrypt it with the DEK → { store, rev, createdAt }.
   *  Returns null if the snapshot no longer exists (404). Throws on wrong key/tamper. */
  async function getSnapshot(id) {
    const res = await transport({ method: 'GET', path: `/v1/shops/${shopId}/snapshots/${id}` });
    if (res.status === 404) return null;
    if (res.status !== 200) throw refusedWith('snapshot get', res);
    const { ciphertext, rev, createdAt } = res.body || {};
    const store = crypto.decryptStore(ciphertext, getDek()); // throws on wrong key / tamper
    return { store, rev: rev || 0, createdAt: createdAt || null };
  }

  /**
   * Warm launch: adopt the view the last session left on disk, if it is still
   * safe to (§7).
   *
   * Runs last in the factory so nothing it assigns is still in its temporal dead
   * zone, and it is deliberately all-or-nothing — the rev is adopted only
   * together with the view it belongs to.
   *
   * **No local snapshot means no hydration.** The guard cannot run without one,
   * and a cache adopted unchecked is precisely the data-loss path in
   * `viewSafeForLocal`. A caller that wants warm launches has to supply the
   * store to check against; one that does not simply gets today's cold launch.
   */
  function hydrateFromCache() {
    if (!viewCache) return;
    let cached = null;
    try { cached = viewCache.load(); } catch (e) { cached = null; }
    if (!cached) return;

    let local = null;
    try { local = typeof getLocalSnapshot === 'function' ? getLocalSnapshot() : null; } catch (e) { local = null; }

    // Also from a view that is not taken over below: the kept baseline has its revisions. Ties an older
    // version of Khayt left behind are found here the same way.
    try { if (sync && typeof sync.unsentTies === 'function') wonTies = sync.unsentTies(local, cached.view); } catch (e) { wonTies = new Map(); }

    if (!viewSafeForLocal(cached.view, local)) {
      // Not merely unused — deleted. It described a server state this device can
      // no longer reconcile with, and keeping it invites the next launch to make
      // the same judgement against a store that has since moved again.
      try { viewCache.clear(); } catch (e) { /* best effort */ }
      return;
    }

    serverView = cached.view;
    lastServerRev = cached.rev;
    baseWireBytes = cached.baseWireBytes;
    chainWireBytes = cached.chainWireBytes;
    chainCount = cached.chainCount;
    // The view is what the server holds, so it is also the baseline the first
    // delta of this session is measured against — same as after any pull.
    markAllPushed(serverView);
  }
  hydrateFromCache();

  return {
    name: 'cloud',
    // Phase 0 SyncBackend interface
    pushDeltas(snapshot) { return push(snapshot); },
    commitView,
    discardPull,
    pullDeltas() { return pull(); },
    status() { return statusVal; },
    // blob-first helpers / introspection
    push,
    pull,
    listSnapshots,
    getSnapshot,
    serverRev() { return lastServerRev; },
    // The revision last refused for going backwards, or null.
    rollbackRefusal() { return revMemory ? revMemory.refusal() : null; },
    // The shop says the older cloud is right: accept it as the new mark.
    acceptRollback() { return revMemory ? revMemory.accept() : false; },
    // A restore or import has replaced local state — forget the server too.
    // Must be called by whatever applies such a snapshot while the app is
    // running; construction-time `viewSafeForLocal` never sees that event.
    forgetServerView,
    // Moving the rev by hand invalidates the view: the two must agree, and this
    // cannot know what store the new rev corresponds to. Cold is always safe —
    // including on disk, or the next launch would restore the very pair this
    // just declared unusable. NOT a substitute for forgetServerView(): the
    // pushed-revs cursor survives this, and a rolled-back store measured against
    // it still ships its older records.
    _setServerRev(r) { lastServerRev = r | 0; serverView = null; if (viewCache) { try { viewCache.clear(); } catch (e) { /* best effort */ } } },
    // Introspection for tests and for the sync UI, which will need to say which
    // protocol a shop is actually on once delta writes are switchable.
    writesDeltas() { return canWriteDeltas(); },
    pushedCount() { return pushedRevs.size; },
    /** Whether the next pull can ask for `?since=` — i.e. whether it is warm. */
    isWarm() { return !!serverView && lastServerRev > 0; },
    chainState() { return { baseWireBytes, chainWireBytes, chainCount, dueForCompaction: shouldCompact() }; },
  };
}

module.exports = {
  createCloudBackend, DELTA_WRITES, COMPACT_RATIO, MAX_CHAIN_DELTAS, viewSafeForLocal,
};
