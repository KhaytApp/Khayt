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
   *     printNext, makerrun, vault }, conflicts: [] }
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
    // A copy with its own MakerRun or Vault listing, when the kept copy has
    // one too: two listings cannot become one, so the shop decides.
    const conflicts = [];
    for (const id of deleteIds) {
      const f = byId.get(id);
      if (f.makerrunListing && kept.makerrunListing) conflicts.push({ id, code: 'two_makerrun_listings' });
      if (f.vaultFileId && kept.vaultFileId) conflicts.push({ id, code: 'two_vault_copies' });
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
    const carried = { tags: [], notes: 0, group: false, category: false, printNext: false, makerrun: false, vault: false };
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
      if (f.vaultFileId && !kept.vaultFileId) carried.vault = true;
    }
    return { ok: true, keepId, deleteIds, bringAcross: bring, relinks, carried, conflicts: [] };
  }

  /**
   * The book with the merge made, and what Undo needs to put it back.
   * Returns { ok, store, removed: [records], undo } or the plan's refusal.
   * `undo` holds every record as it was before (jobs, products, models, the
   * printLibrary settings), by id.
   */
  function apply(store, choice, ctx) {
    const p = plan(store, choice, ctx);
    if (!p.ok) return p;
    const out = copy(store || {});
    const gone = new Set(p.deleteIds);
    const files = list(out, 'printFiles');
    const kept = files.find((f) => idOf(f) === p.keepId);
    const keptSetups = new Set((Array.isArray(kept.setups) ? kept.setups : []).map(idOf).filter(Boolean));
    const undo = { printLog: [], products: [], printFiles: [], settingsPrintLibrary: null };

    const relinkPart = (part) => {
      if (!isObj(part) || !gone.has(String(part.printFileId))) return false;
      part.printFileId = p.keepId;
      if (part.setupId != null && !keptSetups.has(String(part.setupId))) delete part.setupId;
      return true;
    };
    for (const job of list(out, 'printLog')) {
      if (!isObj(job)) continue;
      const before = copy(job);
      let touched = false;
      for (const part of (Array.isArray(job.parts) ? job.parts : [])) if (relinkPart(part)) touched = true;
      if (isObj(job.quoteFile) && gone.has(String(job.quoteFile.printFileId))) {
        job.quoteFile.printFileId = p.keepId;
        touched = true;
      }
      if (touched) undo.printLog.push(before);
    }
    for (const prod of list(out, 'products')) {
      if (!isObj(prod)) continue;
      const before = copy(prod);
      let touched = false;
      for (const part of (Array.isArray(prod.parts) ? prod.parts : [])) if (relinkPart(part)) touched = true;
      if (touched) undo.products.push(before);
    }

    // The models: superseded links point at the kept copy; what is brought
    // across lands on it; the deleted copies leave the collection.
    const removed = [];
    const keptBefore = copy(kept);
    for (const f of files) {
      if (!isObj(f) || gone.has(idOf(f)) || idOf(f) === p.keepId) continue;
      if (gone.has(String(f.supersededBy))) { undo.printFiles.push(copy(f)); f.supersededBy = p.keepId; }
    }
    if (gone.has(String(kept.supersededBy))) delete kept.supersededBy;
    for (const f of files) {
      if (!isObj(f) || !gone.has(idOf(f))) continue;
      if (p.bringAcross) {
        const tags = Array.isArray(kept.tags) ? kept.tags.slice() : [];
        const have = new Set(tags.map((t) => String(t).toLowerCase()));
        for (const t of (Array.isArray(f.tags) ? f.tags : [])) {
          if (!have.has(String(t).toLowerCase())) { have.add(String(t).toLowerCase()); tags.push(t); }
        }
        if (tags.length) kept.tags = tags;
        const note = String(f.notes || '').trim();
        if (note && note !== String(kept.notes || '').trim() && String(kept.notes || '').indexOf(note) === -1) {
          kept.notes = kept.notes ? `${kept.notes}\n${note}` : note;
        }
        if (!kept.group && f.group) kept.group = f.group;
        if (!kept.folder && f.folder) kept.folder = f.folder;
        if (!kept.category && f.category) kept.category = f.category;
        if (!kept.printNextAt && f.printNextAt) { kept.printNextAt = f.printNextAt; if (f.printNextFor) kept.printNextFor = f.printNextFor; }
        // The manual "log a print" counters add up; the latest print wins.
        if (f.timesPrinted) kept.timesPrinted = (+kept.timesPrinted || 0) + (+f.timesPrinted || 0);
        if (f.timesFailed) kept.timesFailed = (+kept.timesFailed || 0) + (+f.timesFailed || 0);
        if (f.lastPrinted && (!kept.lastPrinted || String(f.lastPrinted) > String(kept.lastPrinted))) kept.lastPrinted = f.lastPrinted;
      }
      if (f.makerrunListing && !kept.makerrunListing) {
        kept.makerrunListing = f.makerrunListing;
        if (f.makerrun) kept.makerrun = f.makerrun;
      }
      if (f.vaultFileId && !kept.vaultFileId) kept.vaultFileId = f.vaultFileId;
      removed.push(copy(f));
    }
    undo.printFiles.push(keptBefore);
    out.printFiles = files.filter((f) => !gone.has(idOf(f)));

    // Which models live on this computer: a deleted one does not.
    const lib = isObj(out.settings) && isObj(out.settings.printLibrary) ? out.settings.printLibrary : null;
    if (lib && Array.isArray(lib.locatedHere) && lib.locatedHere.some((id) => gone.has(String(id)))) {
      undo.settingsPrintLibrary = copy(lib);
      lib.locatedHere = lib.locatedHere.filter((id) => !gone.has(String(id)));
    }
    return { ok: true, store: out, removed, undo, plan: p };
  }

  /**
   * Put a merge back: the removed models return, and every record `apply`
   * changed is restored as it was — by id, so anything else the book gained
   * since (a new job) is kept. A record deleted since is not resurrected.
   */
  function restore(store, applied) {
    if (!applied || !applied.undo) return store;
    const out = copy(store || {});
    const put = (key, rows) => {
      if (!rows.length) return;
      const byId = new Map(rows.map((r) => [idOf(r), r]));
      out[key] = list(out, key).map((r) => (byId.has(idOf(r)) ? copy(byId.get(idOf(r))) : r));
    };
    put('printLog', applied.undo.printLog || []);
    put('products', applied.undo.products || []);
    put('printFiles', applied.undo.printFiles || []);
    const present = new Set(list(out, 'printFiles').map(idOf));
    out.printFiles = list(out, 'printFiles').concat((applied.removed || []).filter((r) => !present.has(idOf(r))).map(copy));
    if (applied.undo.settingsPrintLibrary) {
      out.settings = Object.assign({}, out.settings || {}, { printLibrary: copy(applied.undo.settingsPrintLibrary) });
    }
    return out;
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
