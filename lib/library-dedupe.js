'use strict';

/**
 * Library duplicates: keep one copy of a model, delete the others, and point
 * everything that used a deleted copy at the kept one — the rule behind
 * Library Health's side-by-side compare (Turki, Dec 3;
 * ~/Khayt-proposals/library-duplicates-compare-spec.md). One function for
 * every app, so the Mac, the desktop and the phone relink the same fields.
 *
 * Pure: it reads a book and returns a new one. Moving the deleted copies'
 * FILES to the Trash, and the locked write, are the host's.
 *
 * WHAT POINTS AT A MODEL (the whole list; Dec 3 map of the book):
 *   printLog[].parts[].printFileId   jobs and quotes (a quote is a job)
 *   printLog[].parts[].setupId       a print profile of THAT model: dropped
 *                                    when the kept model has no such setup,
 *                                    so a part never names a profile that is
 *                                    not there
 *   printLog[].quoteFile.printFileId the file a quote was made from
 *   products[].parts[].printFileId   the catalogue (+ setupId, as above)
 *   printFiles[].supersededBy        one model replacing another
 *   settings.printLibrary.locatedHere which models live on THIS computer
 * Everything else about a model (tags, group, category, notes, Print next,
 * MakerRun and Vault listings, the manual print counters) is ON its record,
 * and goes with it unless `bringAcross` carries it onto the kept copy.
 *
 * Print history needs no relink of its own: it is counted from the jobs'
 * `printFileId`, which now name the kept copy.
 */
(function (global) {
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const copy = (v) => JSON.parse(JSON.stringify(v));
  /* JSON with every object's keys in order, at every level (#2952 review): two values that differ only
   * in the order their keys were written compare equal, as they do in the Mac's twin, whose JSON
   * objects have no order. What Undo compares must not depend on which app wrote a record last. */
  const sorted = (v) => {
    if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : sorted(x)));
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = sorted(v[k]);
      return o;
    }
    return v;
  };
  const canon = (v) => JSON.stringify(sorted(v));
  const list = (store, key) => (store && Array.isArray(store[key]) ? store[key] : []);
  const idOf = (r) => (isObj(r) && r.id != null ? String(r.id) : '');

  /**
   * What a merge would do, or why it cannot.
   *
   *   choice: { keepId, deleteIds: [...], bringAcross?: true }
   *   ctx:    { linkedElsewhere?: [ids] }  copies another computer links
   *                                        (#2865): never deleted from here
   *
   * Returns { ok:false, code, ids? } or
   *   { ok:true, keepId, deleteIds, relinks: { jobs, parts, quoteFiles,
   *     products, superseded }, carried: { tags, notes, group, category,
   *     printNext, makerrun }, conflicts: [] }
   */
  function plan(store, choice, ctx) {
    const c = choice || {};
    const keepId = c.keepId == null ? '' : String(c.keepId);
    const deleteIds = Array.from(new Set((Array.isArray(c.deleteIds) ? c.deleteIds : []).map(String)));
    const files = list(store, 'printFiles');
    const byId = new Map(files.map((f) => [idOf(f), f]));
    if (!keepId || !byId.has(keepId)) return { ok: false, code: 'keep_missing' };
    if (!deleteIds.length) return { ok: false, code: 'nothing_to_delete' };
    // The last copy can never be deleted: the kept one is never also deleted.
    if (deleteIds.indexOf(keepId) !== -1) return { ok: false, code: 'keep_is_deleted' };
    const missing = deleteIds.filter((id) => !byId.has(id));
    if (missing.length) return { ok: false, code: 'delete_missing', ids: missing };
    const elsewhere = new Set(((ctx && ctx.linkedElsewhere) || []).map(String));
    const held = deleteIds.filter((id) => elsewhere.has(id));
    if (held.length) return { ok: false, code: 'lives_elsewhere', ids: held };

    const gone = new Set(deleteIds);
    const kept = byId.get(keepId);
    // A copy in the Khayt Vault is never merged away: its Vault file is keyed
    // to the copy's own folder, and a listing moved onto the kept copy would
    // name a file the kept copy does not have (#2952 read, H4). The shop
    // takes it out of the Vault first.
    const inVault = deleteIds.filter((id) => byId.get(id).vaultFileId);
    if (inVault.length) return { ok: false, code: 'vault_listing', ids: inVault };
    // A copy with its own MakerRun listing, when the kept copy has one too:
    // two listings cannot become one, so the shop decides.
    const conflicts = [];
    for (const id of deleteIds) {
      const f = byId.get(id);
      if (f.makerrunListing && kept.makerrunListing) conflicts.push({ id, code: 'two_makerrun_listings' });
    }
    if (conflicts.length) return { ok: false, code: 'listings_conflict', conflicts };

    const relinks = { jobs: 0, parts: 0, quoteFiles: 0, products: 0, superseded: 0 };
    for (const job of list(store, 'printLog')) {
      let touched = false;
      for (const p of (isObj(job) && Array.isArray(job.parts) ? job.parts : [])) {
        if (isObj(p) && gone.has(String(p.printFileId))) { relinks.parts += 1; touched = true; }
      }
      if (isObj(job) && isObj(job.quoteFile) && gone.has(String(job.quoteFile.printFileId))) {
        relinks.quoteFiles += 1; touched = true;
      }
      if (touched) relinks.jobs += 1;
    }
    for (const prod of list(store, 'products')) {
      if ((isObj(prod) && Array.isArray(prod.parts) ? prod.parts : [])
        .some((p) => isObj(p) && gone.has(String(p.printFileId)))) relinks.products += 1;
    }
    for (const f of files) if (isObj(f) && gone.has(String(f.supersededBy))) relinks.superseded += 1;

    const bring = c.bringAcross !== false;
    const carried = { tags: [], notes: 0, group: false, category: false, printNext: false, makerrun: false };
    if (bring) {
      const have = new Set((Array.isArray(kept.tags) ? kept.tags : []).map((t) => String(t).toLowerCase()));
      for (const id of deleteIds) {
        const f = byId.get(id);
        for (const t of (Array.isArray(f.tags) ? f.tags : [])) {
          const k = String(t).toLowerCase();
          if (!have.has(k)) { have.add(k); carried.tags.push(String(t)); }
        }
        if (f.notes && String(f.notes).trim() && String(f.notes).trim() !== String(kept.notes || '').trim()) carried.notes += 1;
        if (!kept.group && f.group) carried.group = true;
        if (!kept.category && f.category) carried.category = true;
        if (!kept.printNextAt && f.printNextAt) carried.printNext = true;
      }
    }
    // A listing moves with the model it lists, whatever bringAcross says: a
    // listing left on a deleted record would point at nothing.
    for (const id of deleteIds) {
      const f = byId.get(id);
      if (f.makerrunListing && !kept.makerrunListing) carried.makerrun = true;
    }
    return { ok: true, keepId, deleteIds, bringAcross: bring, relinks, carried, conflicts: [] };
  }

  /**
   * The book with the merge made, and a JOURNAL of exactly what it changed,
   * field by field, for Undo.
   *
   * Returns { ok, store, removed: [records], journal, plan } or the plan's
   * refusal. The journal names fields, never whole records: Undo must not
   * put back a job as it was before the merge, because the job may have been
   * paid since (#2952 read, H2).
   *
   *   journal = {
   *     keepId, removed: [the deleted records, whole — they are re-added],
   *     links:  [{ coll, id, part, index, from, setupId? }]  a part's link
   *             [{ coll, id, quoteFile: true, from }]         a quote's file
   *     superseded: [{ id, from }]     a model's supersededBy
   *     keptSuperseded: id | null      the kept copy's own supersededBy, cleared
   *     keptSet: { field: [was, now] } fields set on the kept copy
   *     tagsAdded: [], notesAdded: [], counters: { timesPrinted, timesFailed }
   *     locatedHere: [ids taken out]
   *     bookId: the book the merge was made in (ctx.bookId), or null
   *   }
   *
   * A HOST'S UNDO (#2952 review): take the journal BEFORE awaiting the write (and give it back only
   * if the write fails), so a second press can't replay it; and refuse it in any other book than
   * `bookId`. restore() itself is idempotent on the original ids as well.
   */
  function apply(store, choice, ctx) {
    const p = plan(store, choice, ctx);
    if (!p.ok) return p;
    const out = copy(store || {});
    const gone = new Set(p.deleteIds);
    const files = list(out, 'printFiles');
    const kept = files.find((f) => idOf(f) === p.keepId);
    const keptSetups = new Set((Array.isArray(kept.setups) ? kept.setups : []).map(idOf).filter(Boolean));
    const journal = {
      keepId: p.keepId, removed: [], links: [], superseded: [], keptSuperseded: null,
      keptSet: {}, tagsAdded: [], notesAdded: [], counters: {}, locatedHere: [], listingFrom: null,
      bookId: ctx && ctx.bookId != null ? String(ctx.bookId) : null,
    };

    const relinkParts = (coll, row) => {
      const all = Array.isArray(row.parts) ? row.parts : [];
      all.forEach((part, index) => {
        if (!isObj(part) || !gone.has(String(part.printFileId))) return;
        // A part with no id is found again by where it was AND what it is:
        // its index, how many parts the row had, and every field but the
        // link (#2952 second read). Undo skips it unless all three match.
        const entry = { coll, id: idOf(row), part: part.id == null ? null : String(part.id), index,
          count: all.length, sig: partSig(part), from: String(part.printFileId) };
        part.printFileId = p.keepId;
        if (part.setupId != null && !keptSetups.has(String(part.setupId))) {
          entry.setupId = part.setupId;
          delete part.setupId;
        }
        journal.links.push(entry);
      });
    };
    for (const job of list(out, 'printLog')) {
      if (!isObj(job)) continue;
      relinkParts('printLog', job);
      if (isObj(job.quoteFile) && gone.has(String(job.quoteFile.printFileId))) {
        journal.links.push({ coll: 'printLog', id: idOf(job), quoteFile: true, from: String(job.quoteFile.printFileId) });
        job.quoteFile.printFileId = p.keepId;
      }
    }
    for (const prod of list(out, 'products')) if (isObj(prod)) relinkParts('products', prod);

    for (const f of files) {
      if (!isObj(f) || gone.has(idOf(f)) || idOf(f) === p.keepId) continue;
      if (gone.has(String(f.supersededBy))) {
        journal.superseded.push({ id: idOf(f), from: String(f.supersededBy) });
        f.supersededBy = p.keepId;
      }
    }
    if (gone.has(String(kept.supersededBy))) {
      journal.keptSuperseded = String(kept.supersededBy);
      delete kept.supersededBy;
    }
    // A field set on the kept copy, remembered with what it was.
    const set = (field, value) => {
      if (!(field in journal.keptSet)) journal.keptSet[field] = [kept[field] === undefined ? null : copy(kept[field]), null];
      kept[field] = value;
      journal.keptSet[field][1] = copy(value);
    };
    for (const f of files) {
      if (!isObj(f) || !gone.has(idOf(f))) continue;
      if (p.bringAcross) {
        const tags = Array.isArray(kept.tags) ? kept.tags.slice() : [];
        const have = new Set(tags.map((t) => String(t).toLowerCase()));
        for (const t of (Array.isArray(f.tags) ? f.tags : [])) {
          if (!have.has(String(t).toLowerCase())) {
            have.add(String(t).toLowerCase());
            tags.push(t);
            journal.tagsAdded.push(t);
          }
        }
        if (tags.length) kept.tags = tags;
        const note = String(f.notes || '').trim();
        if (note && note !== String(kept.notes || '').trim() && String(kept.notes || '').indexOf(note) === -1) {
          kept.notes = kept.notes ? `${kept.notes}\n${note}` : note;
          journal.notesAdded.push(note);
        }
        if (!kept.group && f.group) set('group', f.group);
        if (!kept.folder && f.folder) set('folder', f.folder);
        if (!kept.category && f.category) set('category', f.category);
        if (!kept.printNextAt && f.printNextAt) {
          set('printNextAt', f.printNextAt);
          if (f.printNextFor) set('printNextFor', f.printNextFor);
        }
        // The manual "log a print" counters add up; the latest print wins.
        for (const c of ['timesPrinted', 'timesFailed']) {
          const n = +f[c] || 0;
          if (n) {
            kept[c] = (+kept[c] || 0) + n;
            journal.counters[c] = (journal.counters[c] || 0) + n;
          }
        }
        if (f.lastPrinted && (!kept.lastPrinted || String(f.lastPrinted) > String(kept.lastPrinted))) set('lastPrinted', f.lastPrinted);
      }
      // A MakerRun listing moves with the model it lists, whatever
      // bringAcross says: left on a deleted record it would point at nothing.
      if (f.makerrunListing && !kept.makerrunListing) {
        journal.listingFrom = idOf(f);
        set('makerrunListing', f.makerrunListing);
        if (f.makerrun) set('makerrun', f.makerrun);
      }
      journal.removed.push(copy(f));
    }
    out.printFiles = files.filter((f) => !gone.has(idOf(f)));

    // Which models live on this computer: a deleted one does not.
    const lib = isObj(out.settings) && isObj(out.settings.printLibrary) ? out.settings.printLibrary : null;
    if (lib && Array.isArray(lib.locatedHere)) {
      journal.locatedHere = lib.locatedHere.filter((id) => gone.has(String(id))).map(String);
      if (journal.locatedHere.length) lib.locatedHere = lib.locatedHere.filter((id) => !gone.has(String(id)));
    }
    return { ok: true, store: out, removed: journal.removed, journal, plan: p };
  }

  // A part as it is apart from its link: what Undo matches an id-less part by.
  // Not its id either: the Mac gives a part without one an id of its own
  // (`PRT-…`) in the background, and a part that got one after the merge is
  // still the same part.
  const partSig = (part) => {
    const o = {};
    for (const k of Object.keys(part)) if (k !== 'printFileId' && k !== 'setupId' && k !== 'id') o[k] = part[k];
    return canon(o);
  };
  // Fields that only mean something together: put back together, or not at all.
  const PAIRS = [['printNextAt', 'printNextFor'], ['makerrunListing', 'makerrun']];

  const same = (a, b) => canon(a === undefined ? null : a) === canon(b === undefined ? null : b);

  /**
   * Put a merge back — ONLY what it changed, and only where the book still
   * holds what the merge wrote (#2952 read, H2). A job paid since stays paid;
   * a link the shop has since pointed somewhere else stays there; a tag the
   * shop has since removed is not re-removed.
   *
   *   ids: { [deleted id]: id to restore it under }. The host mints these:
   *   a deleted id has a tombstone, and a record re-added under it would be
   *   deleted again by the next sync, so it comes back under a new id and
   *   every link it gets back names the new one. The host moves its files to
   *   the new id's folder (#2952 read, H1).
   *
   * Returns { store, ids, listingStayed } — the ids actually used.
   *
   * ONCE ONLY (#2952 review): each copy comes back carrying `restoredFrom: <its original id>`. If
   * any deleted copy is already in the book (under its original id, or as some record's
   * `restoredFrom`), this merge was undone already, here or on another device whose Undo has
   * synced: nothing changes, and the answer is { store, ids: {}, listingStayed: false,
   * alreadyUndone: true }. All or nothing, never half a restore.
   *
   * opts.bookId: the book this is asked in. A journal made in another book is refused
   * ({ refused: 'other_book' }, nothing changes).
   */
  function restore(store, applied, ids, opts) {
    const j = applied && (applied.journal || applied);
    if (!j || !Array.isArray(j.removed)) return { store, ids: {} };
    if (j.bookId != null && opts && opts.bookId != null && String(opts.bookId) !== String(j.bookId)) {
      return { store, ids: {}, listingStayed: false, refused: 'other_book' };
    }
    {
      const held = list(store, 'printFiles').filter(isObj);
      const there = new Set(held.map(idOf));
      for (const r of held) if (r.restoredFrom != null) there.add(String(r.restoredFrom));
      if (j.removed.some((r) => there.has(idOf(r)))) return { store, ids: {}, listingStayed: false, alreadyUndone: true };
    }
    const out = copy(store || {});
    const map = {};
    for (const r of j.removed) {
      const old = idOf(r);
      map[old] = ids && ids[old] ? String(ids[old]) : old;
    }
    const now = (old) => map[old] || old;
    const keepId = String(j.keepId);

    // The deleted copies come back, under their new ids, each naming the copy it was.
    const back = j.removed.map((r) => {
      const c = copy(r);
      c.id = now(idOf(r));
      c.restoredFrom = idOf(r);
      if (c.supersededBy != null && map[String(c.supersededBy)]) c.supersededBy = map[String(c.supersededBy)];
      return c;
    });
    out.printFiles = list(out, 'printFiles').concat(back);

    // Links: back to the deleted copy only where they still name the kept one.
    const rows = (coll) => new Map(list(out, coll).filter(isObj).map((r) => [idOf(r), r]));
    const byColl = { printLog: rows('printLog'), products: rows('products') };
    for (const l of (Array.isArray(j.links) ? j.links : [])) {
      const row = byColl[l.coll] && byColl[l.coll].get(String(l.id));
      if (!row) continue;
      if (l.quoteFile) {
        if (isObj(row.quoteFile) && String(row.quoteFile.printFileId) === keepId) row.quoteFile.printFileId = now(l.from);
        continue;
      }
      const parts = Array.isArray(row.parts) ? row.parts : [];
      let part;
      if (l.part != null) part = parts.find((x) => isObj(x) && String(x.id) === l.part);
      else if (parts.length === l.count && isObj(parts[l.index]) && partSig(parts[l.index]) === l.sig) part = parts[l.index];
      if (!isObj(part) || String(part.printFileId) !== keepId) continue;
      part.printFileId = now(l.from);
      if (l.setupId != null && part.setupId == null) part.setupId = l.setupId;
    }
    const models = new Map(list(out, 'printFiles').filter(isObj).map((r) => [idOf(r), r]));
    for (const s of (Array.isArray(j.superseded) ? j.superseded : [])) {
      const m = models.get(String(s.id));
      if (m && String(m.supersededBy) === keepId) m.supersededBy = now(s.from);
    }

    // The kept copy: each field the merge set goes back only if it still
    // holds what the merge put there.
    const kept = models.get(keepId);
    let listingBack = true;
    let listingStayed = false;
    if (kept) {
      if (j.keptSuperseded && kept.supersededBy == null) kept.supersededBy = now(j.keptSuperseded);
      const set = j.keptSet || {};
      const groups = PAIRS.map((g) => g.filter((f) => f in set)).filter((g) => g.length);
      const paired = new Set(PAIRS.flat());
      for (const f of Object.keys(set)) if (!paired.has(f)) groups.push([f]);
      for (const g of groups) {
        // Every field of the group still as the merge left it, or none moves.
        const untouched = g.every((f) => same(kept[f], set[f][1]));
        if (g[0] === 'makerrunListing') listingBack = untouched;
        if (!untouched) continue;
        for (const f of g) { if (set[f][0] == null) delete kept[f]; else kept[f] = copy(set[f][0]); }
      }
      if (Array.isArray(kept.tags) && (j.tagsAdded || []).length) {
        const added = new Set(j.tagsAdded.map(String));
        kept.tags = kept.tags.filter((t) => !added.has(String(t)));
        if (!kept.tags.length) delete kept.tags;
      }
      for (const note of (j.notesAdded || [])) {
        const text = String(kept.notes || '');
        if (text.trim() === note) delete kept.notes;
        else if (text.indexOf(`\n${note}`) !== -1) kept.notes = text.replace(`\n${note}`, '');
      }
      for (const [c, n] of Object.entries(j.counters || {})) {
        const have = +kept[c] || 0;
        if (have < n) continue;
        if (have === n) delete kept[c]; else kept[c] = have - n;
      }
    }

    const lib = isObj(out.settings) && isObj(out.settings.printLibrary) ? out.settings.printLibrary : null;
    if (lib && (j.locatedHere || []).length) {
      const here = Array.isArray(lib.locatedHere) ? lib.locatedHere.slice() : [];
      for (const old of j.locatedHere) if (here.indexOf(now(old)) === -1) here.push(now(old));
      lib.locatedHere = here;
    }
    // A MakerRun listing the shop changed since the merge (a draft
    // published) stays on the kept copy, and the restored copy does not get
    // the old one too: one listing on two models is what the merge refuses.
    if (j.listingFrom && !listingBack) {
      const restored = models.get(now(j.listingFrom));
      if (restored) { delete restored.makerrunListing; delete restored.makerrun; }
      listingStayed = !!(kept && kept.makerrunListing);
    }
    return { store: out, ids: map, listingStayed };
  }

  /**
   * The suggested choice for a group (spec §2): for SAME-FILE copies, keep
   * the one with the most use — prints, then jobs, then the oldest — and
   * delete the rest, except copies another computer links, which stay. For
   * LOOKS-THE-SAME copies nothing is suggested (they may be mirrored parts).
   *
   *   uses: { [id]: { prints, jobs } } as the host counts them
   */
  function suggest(store, ids, kind, uses, ctx) {
    const group = (Array.isArray(ids) ? ids : []).map(String);
    if (kind !== 'sameFile' || group.length < 2) return { keepId: null, deleteIds: [] };
    const files = new Map(list(store, 'printFiles').map((f) => [idOf(f), f]));
    const elsewhere = new Set(((ctx && ctx.linkedElsewhere) || []).map(String));
    const u = uses || {};
    const ranked = group.filter((id) => files.has(id)).sort((a, b) => {
      const ua = u[a] || {}, ub = u[b] || {};
      if ((+ub.prints || 0) !== (+ua.prints || 0)) return (+ub.prints || 0) - (+ua.prints || 0);
      if ((+ub.jobs || 0) !== (+ua.jobs || 0)) return (+ub.jobs || 0) - (+ua.jobs || 0);
      const da = String((files.get(a) || {}).addedAt || (files.get(a) || {}).createdAt || '');
      const db = String((files.get(b) || {}).addedAt || (files.get(b) || {}).createdAt || '');
      return da < db ? -1 : da > db ? 1 : (a < b ? -1 : 1);
    });
    const keepId = ranked[0] || null;
    return { keepId, deleteIds: ranked.slice(1).filter((id) => !elsewhere.has(id)) };
  }

  const api = { plan, apply, restore, suggest };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLibraryDedupe = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
