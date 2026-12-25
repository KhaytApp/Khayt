/**
 * Taking the cloud's copy down, and merging it into this device's book.
 *
 * The other direction from `lib/cloud-outbox.js`, and the dangerous one: the
 * outbox appends to a chain nobody has to obey, while this REPLACES records in
 * a shop's own book. Everything here was `pullMerge` in
 * `renderer/cloud-sync.js` plus a constant in `renderer/settings.js`, which
 * between them meant a second host could not merge without writing the rule a
 * second time — and a second opinion about which of two edits wins is the one
 * thing sync must never have.
 *
 * WHAT IT DOES NOT TOUCH. `extractDeltas` walks array collections and
 * tombstones and nothing else, so **settings never come down**. That is not an
 * oversight to be fixed later: a shop's cloud address, its tax registration and
 * its printer addresses belong to the machine in front of you, and a merge that
 * quietly replaced them would be the worst kind of surprise. The desktop has
 * always behaved this way; saying so here is the point.
 */
(function (global) {
  'use strict';

  /**
   * Collections a merge may add to and never overwrite.
   *
   * These are LEDGERS: an entry is written once and read for ever after. Two
   * devices that both logged waste on Tuesday have two entries, not one that
   * won — and a merge that let a later rev replace an earlier entry would erase
   * a record of something that actually happened. `applyDeltas` skips an
   * incoming record whose id is already present in one of these.
   *
   * `_auditLog` is here beside `auditLog` because both names have been used.
   */
  const APPEND_ONLY = Object.freeze([
    'loyaltyLedger', 'wasteLog', 'machMaintLog', 'envLogs',
    'shiftLogs', 'timeEntries', 'auditLog', '_auditLog',
    // The stock ledger (item 14): carried as append-only from Phase 0.2; the winner fold is 0.3.
    'stockMoves', 'stockSuperseded',
  ]);

  /**
   * Merge the cloud's store into this device's, in place.
   *
   * `local` IS MUTATED and is also returned — returned because a caller across
   * a JavaScriptCore bridge gets a copy of what it passed in, so a mutation it
   * cannot see is a merge that never happened.
   *
   * The payload is every revisioned record the server holds, expressed as a
   * delta chain of one: `extractDeltas(server, {rev: 0, ts: ''})`. A cursor of
   * zero selects everything with a rev, which is the whole store, and the
   * tombstones with it. `applyDeltas` then decides record by record, by the
   * same higher-rev rule every device uses.
   *
   * ALL OR NOTHING: when it throws, the book and what the engine remembers of it are as they were, so the next
   * try finds, and names, the same replaced edits. A host that could not write the merged book calls takeBack().
   *
   * @returns {{store: object, applied: number, skipped: number,
   *            removed: number, conflicts: Array}}
   */
  let lastMark = null;
  function merge(local, server, opts) {
    const sync = global.KhaytSync;
    lastMark = sync && typeof sync.markIndex === 'function' ? sync.markIndex() : null;
    const putBack = holdBook(local);
    try { return mergeInto(local, server, opts); } catch (e) { putBack(); takeBack(); throw e; }
  }
  /** Forget what the last merge taught the engine: its book was not written. False when there is nothing to put back. */
  function takeBack() {
    const mark = lastMark;
    lastMark = null;
    return !!(mark && global.KhaytSync.putIndexBack(mark));
  }
  /**
   * The book as it is, to be put back in place: the arrays are the window's own, live ones. The merge replaces
   * records; only jobs and delete marks are also changed in place, so those keep a flat copy of their fields.
   * For a host too, when a step of its own fails before the lost copies are written. Call the answer at once,
   * with nothing awaited since: it takes away whatever a person typed in between.
   */
  function holdBook(book) {
    if (!book || typeof book !== 'object') return () => {};
    const was = Object.keys(book).map((k) => ({ k, v: book[k], rows: Array.isArray(book[k]) ? book[k].slice() : null }));
    const fields = [].concat(...['printLog', 'tombstones'].map((k) => (Array.isArray(book[k]) ? book[k] : [])))
      .filter((r) => r && typeof r === 'object').map((r) => [r, Object.assign({}, r)]);
    return () => {
      for (const [r, f] of fields) { for (const k of Object.keys(r)) if (!(k in f)) delete r[k]; Object.assign(r, f); }
      for (const k of Object.keys(book)) if (!was.some((w) => w.k === k)) delete book[k];
      for (const w of was) {
        book[w.k] = w.v;
        if (w.rows) { w.v.length = 0; for (const r of w.rows) w.v.push(r); }
      }
    };
  }
  function mergeInto(local, server, opts) {
    const sync = global.KhaytSync;
    if (!sync || typeof sync.applyDeltas !== 'function') {
      throw new Error('cloud-inbox: the merge engine is not loaded');
    }
    const payload = sync.extractDeltas(server || {}, { rev: 0, ts: '' });
    // ── AND WHAT ARRIVED WITHOUT A REV ─────────────────────────────────────
    //
    // `extractDeltas` takes only records with a rev, and a record created on
    // a Mac before it stamped new records (alpha.81 and earlier) reached the
    // cloud with none — so it never came down to any other device, until its
    // first edit. Such a record is taken only where this book has no record
    // of that id at all, as rev 1: it adds what is missing and can never
    // overwrite anything here. A tombstone still removes it.
    const have = new Set();
    for (const [coll, rows] of Object.entries(local || {})) {
      if (!Array.isArray(rows)) continue;
      for (const r of rows) if (r && typeof r === 'object' && r.id != null) have.add(coll + ':' + r.id);
    }
    const colls = typeof sync.arrayCollections === 'function'
      ? sync.arrayCollections(server || {}) : [];
    for (const coll of colls) {
      const rows = server[coll];
      if (!Array.isArray((local || {})[coll]) && local && local[coll] !== undefined) continue;
      for (const r of rows) {
        if (!r || typeof r !== 'object' || r.id == null) continue;
        if (typeof r.rev === 'number' && r.rev > 0) continue;
        if (have.has(coll + ':' + r.id)) continue;
        payload.deltas.push({ collection: coll, record: Object.assign({}, r, { rev: 1 }) });
      }
    }
    // A RECORD ID FROM ANOTHER DEVICE must be safe to carry (lib/store-validate.js isSafeRecordId,
    // markup hardening PR A item 3): a record or tombstone whose id is not is left out and named
    // (idRefused), never applied. The rest of the pull merges as before.
    const SV = global.KhaytStoreValidate
      || (typeof require === 'function' ? (() => { try { return require('./store-validate.js'); } catch (e) { return null; } })() : null);
    const idRefused = [];
    if (SV && typeof SV.isSafeRecordId === 'function') {
      payload.deltas = (payload.deltas || []).filter((d) => {
        const id = d && d.record ? d.record.id : undefined;
        if (SV.isSafeRecordId(id)) return true;
        idRefused.push({ collection: d && d.collection, id: typeof id === 'string' ? id.slice(0, 64) : null, reason: 'unsafe_id' });
        return false;
      });
      payload.tombstones = (payload.tombstones || []).filter((t) => {
        if (t && SV.isSafeRecordId(t.id)) return true;
        idRefused.push({ collection: t && t.collection, id: t && typeof t.id === 'string' ? t.id.slice(0, 64) : null, reason: 'unsafe_id' });
        return false;
      });
    }
    // stampTies only when the caller says the shop's every device stamps (the pull reply's
    // tieStamp); otherwise the merge is exactly what it was.
    const stampTies = !!(opts && opts.stampTies === true);
    // The host's record of what the server held (the pull's baseRevs), for an overwrite judged
    // after a relaunch: passed through only when given.
    const applyOpts = stampTies ? { appendOnly: APPEND_ONLY.slice(), stampTies: true } : { appendOnly: APPEND_ONLY.slice() };
    // Another device's edit that this book's newer copy beats is named in `conflicts` (lib/sync.js replacedByOurs).
    applyOpts.saysReplaced = true;
    // Only from a host that sends a copy which won a tie (`resend` below): without the word, such a copy stays
    // here and the conflict says so (`apart`; lib/sync.js winnerSends).
    if (opts && opts.winnerSends === true) applyOpts.winnerSends = true;
    if (opts && opts.baseRevs && typeof opts.baseRevs === 'object') applyOpts.baseRevs = opts.baseRevs;
    // THE LEDGER DOOR (Mac audit M3): stock rows from the cloud are judged by the ledger's own record
    // rules before they are kept. The pull is the server's whole book every round, so nothing here can
    // refuse the round (it would refuse every round for ever, #3220 review): a bad or oversized row is
    // QUARANTINED, left out and named in ledgerRefused, and the rest of the book merges.
    const SL = global.KhaytStockLedger
      || (typeof require === 'function' ? (() => { try { return require('./stock-ledger.js'); } catch (e) { return null; } })() : null);
    let ledgerRefused = [];
    if (SL && typeof SL.doorCheck === 'function') {
      const door = SL.doorCheck(payload.deltas, { mode: 'quarantine' });
      payload.deltas = door.deltas;
      ledgerRefused = door.ledgerRefused;
    }
    // THE INVOICE NUMBER IS WRITE-ONCE (Dev Hub, Dec 18; lib/order-new.js keepNumbers): a copy of a
    // job that left a device before the number reached it never takes away the number this book holds.
    const N = global.KhaytOrderNew
      || (typeof require === 'function' ? (() => { try { return require('./order-new.js'); } catch (e) { return null; } })() : null);
    const numbered = N && typeof N.keepNumbers === 'function' && local && Array.isArray(local.printLog)
      ? JSON.parse(JSON.stringify(local.printLog.filter((o) => N.hasInvoiceNumber(o) || N.hasProof(o)))) : null;
    // Which jobs the book held, and whether marked: a marker an edit ADDS to one held unmarked is
    // not honoured (lib/order-new.js dropAddedMarkers; Fable, #3446 re-review).
    const marks = N && typeof N.dropAddedMarkers === 'function' && local && Array.isArray(local.printLog)
      ? local.printLog.filter((o) => o && typeof o === 'object' && o.id != null).map((o) => ({ id: o.id, numberOwed: o.numberOwed })) : null;
    // Jobs waiting for their number, as this book had them (lib/order-new.js keepWaits).
    const waits = N && typeof N.heldWaits === 'function' && local ? N.heldWaits(local.printLog) : [];
    const report = sync.applyDeltas(local || {}, payload, applyOpts) || {};
    const droppedMarkers = marks && Array.isArray(local.printLog) ? N.dropAddedMarkers(local.printLog, marks) : [];
    // The copies this merge brought, compared even where the book's stood on rev (Fable L9 on #3520).
    const brought = (Array.isArray(payload.deltas) ? payload.deltas : [])
      .filter((d) => d && d.collection === 'printLog' && d.record && typeof d.record === 'object').map((d) => d.record);
    const waited = waits.length && Array.isArray(local.printLog) ? N.keepWaits(local.printLog, waits, brought) : { numbered: [], marks: [] };
    const settledNumbers = [];
    const keptNumbers = numbered && Array.isArray(local.printLog) && (numbered.length || brought.length)
      ? N.keepNumbers(local.printLog, numbered, { incoming: brought, settled: settledNumbers }) : [];
    return {
      store: local,
      // Jobs whose invoice number, or whose claim on one, the merge would have dropped, kept (ids).
      keptNumbers: keptNumbers.concat(waited.numbered.filter((id) => !keptNumbers.includes(id)), waited.marks),
      // Jobs that came with a second number, settled to one (lib/order-new.js keepNumbers; ids).
      settledNumbers,
      // Jobs whose added marker the merge dropped (ids): the book's copy is not the cloud's, so the
      // host stamps them and the cleared copy goes back up, or a phone keeps the marker and refuses
      // Share and Print on the job (Fable, Mac #3481 review).
      droppedMarkers,
      // Stock rows refused at the door: [{ collection, id, reason }] (id null when the row has none).
      ledgerRefused,
      applied: report.applied || 0,
      skipped: report.skipped || 0,
      removed: report.removed || 0,
      // Tombstones added, raised or trimmed: a change to the book with no
      // record applied or removed (lib/sync.js applyDeltas).
      recorded: (report.recorded || 0) + waited.numbered.length + waited.marks.length,
      // A local edit thrown away because the record was deleted elsewhere.
      // Delete wins — but not silently, which is what this list is for.
      conflicts: report.conflicts || [],
      // Ties settled by stamping (stampTies only): each is a local change to push.
      stamped: report.stamped || [],
      // Copies of this book that won a tie and go up as they are (winnerSends): [{ collection, id, rev }].
      resend: report.resend || [],
      // Jobs whose two copies had two customer codes (lib/sync.js keepCode): [{ id, kept, lost: the copy whose code went }].
      codes: report.codes || [],
      // The records the merge applied, for a host that acts on them (#3213 review).
      touched: report.touched || [],
      // Records and tombstones left out for an id that cannot be used safely: [{ collection, id, reason }].
      idRefused,
    };
  }

  const api = { APPEND_ONLY, merge, takeBack, holdBook };
  Object.assign(global, { KhaytCloudInbox: api });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
