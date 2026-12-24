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
  const KIND = { printLog: 'jobs', clients: 'customers', products: 'products', expenses: 'expenses' };
  const KINDS = ['jobs', 'customers', 'products', 'expenses', 'other'];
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
   * → { deleted, newer, added }, each { jobs, customers, products, expenses, other }, or null when nothing is undone.
   * `now` as this computer holds it: what another device sent since its last pull is not in it.
   */
  function undone(copy, now) {
    const c = copy && typeof copy === 'object' ? copy : {}, n = now && typeof now === 'object' ? now : {};
    const none = () => ({ jobs: 0, customers: 0, products: 0, expenses: 0, other: 0 });
    const out = { deleted: none(), newer: none(), added: none() };
    const gone = new Set((Array.isArray(n.tombstones) ? n.tombstones : []).filter((x) => x && typeof x === 'object').map((x) => x.collection + ':' + x.id));
    let any = false;
    for (const coll of new Set([...Object.keys(c), ...Object.keys(n)])) {
      if (SKIP.includes(coll) || !(Array.isArray(c[coll]) || Array.isArray(n[coll]))) continue;
      const kind = Object.prototype.hasOwnProperty.call(KIND, coll) ? KIND[coll] : 'other';
      const mine = new Map((Array.isArray(n[coll]) ? n[coll] : []).filter(isRec).map((r) => [r.id, r]));
      const theirs = new Map((Array.isArray(c[coll]) ? c[coll] : []).filter(isRec).map((r) => [r.id, r]));
      for (const [id, r] of theirs) {
        const m = mine.get(id);
        if (!NEVER_DELETED.includes(coll) && gone.has(coll + ':' + id)) out.deleted[kind]++;
        else if (m && revOf(m) > revOf(r)) out.newer[kind]++;
        else continue;
        any = true;
      }
      for (const id of mine.keys()) if (!theirs.has(id) && (NEVER_DELETED.includes(coll) || !gone.has(coll + ':' + id))) { out.added[kind]++; any = true; }
    }
    return any ? out : null;
  }
  const api = { summarize, undone, KINDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytBookSummary = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
