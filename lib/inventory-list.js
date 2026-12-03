/**
 * The Inventory list's search, sort and bulk delete (Dec 3 review; Figma 7Iqw0GcrLLRW7CLDEhTa1P page
 * 213:151, signed off by Dev Hub). Pure: the window hands in what it knows (locations, the grams a
 * job has reserved, which jobs) and gets back what to show or do.
 *
 * - SEARCH finds a spool by its material, colour name, brand, location name, lot or notes.
 * - SORT is one of SORTS; ties keep the list's own order (a stable sort).
 * - BULK DELETE leaves out a spool a job has reserved or is using unless asked (Dev Hub: a bulk
 *   delete is easy to over-select); one spool's Delete is unchanged.
 */
(function (global) {
  const low = (s) => String(s == null ? '' : s).toLowerCase();
  /**
   * Text as a search compares it: lower case, and Arabic letter forms folded the way the shop's
   * other searches fold them — ا أ إ آ as ا, ة as ه, ى as ي, no tashkeel — so "مادة" finds "ماده".
   */
  const fold = (s) => low(s).replace(/[\u064B-\u0652\u0670]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  const num = (v) => { const n = +v; return Number.isFinite(n) ? n : 0; };

  /** The sorts the menu offers, in its order. The first is the default. */
  const SORTS = Object.freeze(['material', 'left', 'low', 'value', 'newest', 'oldest_opened']);

  /** The words a spool is found by (lower case). */
  function haystack(item, ctx) {
    const c = ctx || {};
    const locs = Array.isArray(c.locations) ? c.locations : [];
    const loc = item.locationId ? (locs.find((l) => l && l.id === item.locationId) || {}).name : '';
    return [item.material, item.colourVariant, item.colorName, item.brand, loc, item.lot, item.notes, item.note]
      .map(fold).filter(Boolean).join('\n');
  }

  /** The spools a search finds; every spool for an empty one. Words are ANDed ("petg orange"). */
  function search(items, term, ctx) {
    const list = Array.isArray(items) ? items : [];
    const words = fold(term).trim().split(/\s+/).filter(Boolean);
    if (!words.length) return list.slice();
    return list.filter((i) => { if (!i) return false; const h = haystack(i, ctx); return words.every((w) => h.indexOf(w) !== -1); });
  }

  /** What a spool is worth on the shelf: its cost × what is left of the spool (as the valuation reads it). */
  function valueOf(item) {
    return num(item.cost) > 0 && num(item.weight) > 0 ? num(item.cost) / Math.max(1, num(item.spoolWeight) || 1000) * num(item.weight) : 0;
  }

  /**
   * The spools in `key`'s order (SORTS; anything else is 'material'). `ctx.isLow(item)` answers
   * "low first" (the window's isLowStock); a stable sort, so ties keep the list's order.
   */
  function sort(items, key, ctx) {
    const c = ctx || {};
    const list = (Array.isArray(items) ? items : []).map((item, i) => ({ item, i }));
    const k = SORTS.indexOf(key) === -1 ? 'material' : key;
    const name = (x) => low([x.material, x.colourVariant].filter(Boolean).join(' '));
    const time = (s) => { const t = Date.parse(String(s || '')); return Number.isFinite(t) ? t : null; };
    const cmp = {
      material: (a, b) => name(a).localeCompare(name(b)),
      left: (a, b) => num(a.weight) - num(b.weight),
      low: (a, b) => {
        const la = typeof c.isLow === 'function' && c.isLow(a) ? 0 : 1;
        const lb = typeof c.isLow === 'function' && c.isLow(b) ? 0 : 1;
        return la - lb || num(a.weight) - num(b.weight);
      },
      value: (a, b) => valueOf(b) - valueOf(a),
      newest: (a, b) => (time(b.purchasedAt || b.createdAt) || 0) - (time(a.purchasedAt || a.createdAt) || 0),
      // Never opened goes last: it is not aging on the shelf.
      oldest_opened: (a, b) => { const ta = time(a.openedAt), tb = time(b.openedAt); if (ta === null && tb === null) return 0; if (ta === null) return 1; if (tb === null) return -1; return ta - tb; },
    }[k];
    list.sort((x, y) => cmp(x.item, y.item) || x.i - y.i);
    return list.map((x) => x.item);
  }

  /**
   * Who holds a spool, for the deletes (#2950 read): every OPEN, unarchived job with a part that
   * names it — by `spoolId`, `filamentId` or one of its colours, even before it is sliced (0 g) — and
   * every printer head it is loaded on (`machine.headSpools`). `ctx`: `{ orders, machines,
   * isOpen(order), jobRef(order) }`. → ['J-104', 'U1 · head 1', …]; [] when nothing holds it.
   */
  function holdersOf(spoolId, ctx) {
    const c = ctx || {};
    const out = [];
    const uses = (p) => !!p && ((p.spoolId || p.filamentId) === spoolId
      || (Array.isArray(p.colours) && p.colours.some((x) => x && x.filamentId === spoolId)));
    for (const o of Array.isArray(c.orders) ? c.orders : []) {
      if (!o || o.archived || (typeof c.isOpen === 'function' && !c.isOpen(o))) continue;
      if ((o.parts || []).some(uses)) out.push(typeof c.jobRef === 'function' ? c.jobRef(o) : o.id);
    }
    for (const m of Array.isArray(c.machines) ? c.machines : []) {
      const h = m && m.headSpools && typeof m.headSpools === 'object' ? m.headSpools : {};
      for (const head of Object.keys(h)) {
        if (h[head] === spoolId) out.push(`${m.name || m.id} · ${typeof c.headLabel === 'function' ? c.headLabel(head) : 'head ' + (Number(head) + 1)}`);
      }
    }
    return out;
  }

  /**
   * What a bulk delete of `ids` does: `{ remove: [ids], kept: [{ id, jobs: [refs] }] }`.
   * `ctx.heldBy(id)` names the jobs that have reserved the spool or are using it ([] when none).
   * Those are KEPT unless `ctx.includeHeld` (the confirm's "also delete reserved spools", off by
   * default). Ids not in the inventory are ignored.
   */
  function bulkDeletePlan(items, ids, ctx) {
    const c = ctx || {};
    const have = new Set((Array.isArray(items) ? items : []).filter(Boolean).map((i) => i.id));
    const remove = [];
    const kept = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      if (!have.has(id)) continue;
      const jobs = typeof c.heldBy === 'function' ? (c.heldBy(id) || []).filter(Boolean) : [];
      if (jobs.length && !c.includeHeld) kept.push({ id, jobs });
      else remove.push(id);
    }
    return { remove, kept };
  }

  const api = { SORTS, search, sort, valueOf, bulkDeletePlan, holdersOf, haystack, fold };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytInventoryList = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
