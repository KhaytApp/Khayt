'use strict';
/**
 * What a book holds, in the counts a person checks before replacing one with another: jobs,
 * customers, products and expenses (desktop audit item 4: a restore or import used to replace the
 * book with no count at all). Pure; reads only the lengths of the lists, so it never needs a
 * secret decrypted. A list that is not a list counts 0.
 */
(function (global) {
  const len = (v) => (Array.isArray(v) ? v.length : 0);
  function summarize(book) {
    const b = book && typeof book === 'object' && !Array.isArray(book) ? book : {};
    return { jobs: len(b.printLog), customers: len(b.clients), products: len(b.products), expenses: len(b.expenses) };
  }
  const KIND = { printLog: 'jobs', clients: 'customers', products: 'products', expenses: 'expenses', inventory: 'spools', machines: 'printers', printFiles: 'models' };
  // The first four are what `summarize` counts; the rest so that nothing a person made is only "other".
  const KINDS = ['jobs', 'customers', 'products', 'expenses', 'spools', 'printers', 'models', 'other'];
  /* What Khayt puts in a new book by itself (renderer/app-state.js): not made by anyone, so not counted while untouched. */
  const OWN = { waTemplates: ['tpl-ready', 'tpl-confirm', 'tpl-payment'], inventory: ['seed-1', 'seed-2', 'seed-3'] };
  const untouched = (coll, r) => (OWN[coll] || []).includes(r.id) && revOf(r) <= 1;
  // Not records a person restores: the deletions themselves, the diary of what was done; the stock ledger is never deleted.
  const SKIP = ['settings', 'tombstones', 'auditLog'];
  const NEVER_DELETED = ['stockMoves', 'stockSuperseded'];
  const revOf = (r) => (typeof r.rev === 'number' && r.rev > 0 ? r.rev : 0);
  const isRec = (r) => !!r && typeof r === 'object' && typeof r.id === 'string' && r.id !== '';
  /**
   * WHAT THE NEXT SYNC UNDOES when `copy` (a backup, an earlier version) replaces `now`, the book of a shop that syncs.
   * Khayt Cloud keeps what is newer and never brings back what was deleted (lib/sync.js applyDeltas), so after a restore:
   *   deleted  a record of the copy that was deleted since disappears again
   *   newer    a record of the copy that was changed since goes back to its newer version
   *   added    a record made since comes back
   * → { deleted, newer, added }, each { jobs, customers, products, expenses, spools, printers, models, other }, or null
   * when nothing is undone. `now` as this computer holds it: what another device sent since its last pull is not in it.
   * `unsent`: "list:id" of what this computer changed, made or deleted and has not sent. The cloud doesn't have those, so
   * they don't come back: they are lost, and counted by whoever asks, never here.
   */
  function undone(copy, now, unsent) {
    const kept = new Set(Array.isArray(unsent) ? unsent : []);
    const c = copy && typeof copy === 'object' ? copy : {}, n = now && typeof now === 'object' ? now : {};
    const none = () => Object.fromEntries(KINDS.map((k) => [k, 0]));
    const out = { deleted: none(), newer: none(), added: none() };
    const gone = new Set((Array.isArray(n.tombstones) ? n.tombstones : []).filter((x) => x && typeof x === 'object').map((x) => x.collection + ':' + x.id));
    let any = false;
    for (const coll of new Set([...Object.keys(c), ...Object.keys(n)])) {
      if (SKIP.includes(coll) || !(Array.isArray(c[coll]) || Array.isArray(n[coll]))) continue;
      const kind = Object.prototype.hasOwnProperty.call(KIND, coll) ? KIND[coll] : 'other';
      const mine = new Map((Array.isArray(n[coll]) ? n[coll] : []).filter(isRec).map((r) => [r.id, r]));
      const theirs = new Map((Array.isArray(c[coll]) ? c[coll] : []).filter(isRec).map((r) => [r.id, r]));
      for (const [id, r] of theirs) {
        if (kept.has(coll + ':' + id)) continue;
        const m = mine.get(id);
        if (!NEVER_DELETED.includes(coll) && gone.has(coll + ':' + id)) out.deleted[kind]++;
        else if (m && revOf(m) > revOf(r)) out.newer[kind]++;
        else continue;
        any = true;
      }
      for (const [id, r] of mine) if (!theirs.has(id) && !kept.has(coll + ':' + id) && !untouched(coll, r) && (NEVER_DELETED.includes(coll) || !gone.has(coll + ':' + id))) { out.added[kind]++; any = true; }
    }
    return any ? out : null;
  }
  /**
   * WHOSE CLOUD SHOP THE COPY BELONGS TO. A restore takes the copy's link to Khayt Cloud with it, so what happens afterwards
   * goes by the copy's shop, not by this computer's:
   *   none      neither is linked
   *   same      this computer's own shop: the next sync undoes part of it (`undone`)
   *   unlinked  the copy is from before the link: afterwards this computer isn't linked any more
   *   other     the copy is another shop's: afterwards this computer holds that shop
   *   joins     this computer isn't linked and the copy is
   */
  const cloudOf = (book) => { const c = ((book || {}).settings || {}).cloud; return c && typeof c === 'object' ? c : {}; };
  function link(copy, now) {
    const c = cloudOf(copy), n = cloudOf(now), at = (x) => String(x.url || '').trim().replace(/\/+$/, '').toLowerCase();
    if (!c.shopId) return n.shopId ? 'unlinked' : 'none';
    if (!n.shopId) return 'joins';
    return String(c.shopId) === String(n.shopId) && (!at(c) || !at(n) || at(c) === at(n)) ? 'same' : 'other';
  }
  /** What the question before a restore needs: the counts, whose shop it is, and in the same shop what the next sync undoes. */
  function forRestore(copy, now, unsent) {
    const out = Object.assign(summarize(copy), { link: link(copy, now) }), s = (copy && copy.settings) || {};
    if (out.link === 'other') out.shop = [s.bizEn, s.bizAr, cloudOf(copy).email, cloudOf(copy).shopId]
      .map((x) => (typeof x === 'string' ? x.trim() : '')).find((x) => x && x !== 'Khayt' && x !== 'Bed Ready') || '';   // the names a new book starts with say nothing
    if (out.link === 'same') out.undone = undone(copy, now, unsent);
    return out;
  }
  const api = { summarize, undone, link, forRestore, KINDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytBookSummary = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
