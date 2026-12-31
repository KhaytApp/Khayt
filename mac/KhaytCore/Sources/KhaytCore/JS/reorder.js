'use strict';
(function () {

/**
 * Reorder suggestions — consumption-aware restocking.
 *
 * Beyond the existing "low stock" badge (weight ≤ reorder point), this estimates
 * how fast each spool is consumed from completed-order history, projects
 * days-until-empty, and suggests how much to reorder to cover a target horizon.
 *
 * Pure + injected: the caller passes `partGrams` (the app's partGramsConsumed,
 * which mirrors the real deduction) and `isLow` (isLowStock), plus `now`, so the
 * whole thing is unit-testable with no globals.
 */

const DAY_MS = 86400000;

/** Best-effort completion timestamp (ms) for an order, or null. */
function completionMs(order) {
  const cand = order && (order.completedAt || order.deliveredAt);
  if (cand) { const t = Date.parse(cand); if (!Number.isNaN(t)) return t; }
  const hist = order && Array.isArray(order.statusHistory) ? order.statusHistory : [];
  for (let i = hist.length - 1; i >= 0; i--) {
    const h = hist[i];
    if (h && (h.status === 'completed' || h.status === 'delivered') && h.at) {
      const t = Date.parse(h.at); if (!Number.isNaN(t)) return t;
    }
  }
  return null;
}

/** Grams consumed per spool id over the window → { [spoolId]: gramsPerDay }. */
function consumptionByItem(orders, opts) {
  opts = opts || {};
  const partGrams = typeof opts.partGrams === 'function' ? opts.partGrams : (p) => (+(p && p.grams) || 0);
  const windowDays = opts.windowDays > 0 ? opts.windowDays : 30;
  const now = opts.now || 0;
  const since = now - windowDays * DAY_MS;
  const totals = {};
  for (const order of (orders || [])) {
    if (!order) continue;
    const done = completionMs(order);
    if (done == null || done < since || done > now) continue;
    const parts = Array.isArray(order.parts) ? order.parts : [];
    for (const p of parts) {
      for (const d of partDraws(p, partGrams, true)) if (d.id) totals[d.id] = (totals[d.id] || 0) + d.grams;
    }
  }
  const rates = {};
  for (const key of Object.keys(totals)) rates[key] = totals[key] / windowDays;
  return rates;
}

/** Open (not yet consumed) orders whose parts commit grams against a spool. */
const OPEN_STATUSES = new Set(['pending', 'queued', 'printing', 'post', 'qc', 'on_hold']);

/**
 * DOES THIS JOB STILL TAKE FILAMENT OFF THE SHELF?
 *
 * Open work (no status at all reads as pending), not archived, and its material not taken yet:
 * a job marked `materialDeducted` never draws again (lib/order-deduction.js), so what it used is
 * already missing from the spool's weight and must not be counted a second time.
 */
function reserves(order) {
  return !!order && OPEN_STATUSES.has(order.status || 'pending') && !order.archived && !order.materialDeducted;
}

/**
 * What one part takes, spool by spool → [{ id, grams }]; `id` null when no spool is chosen.
 *
 * The one place that decides it: the reorder list, the shelf's reservations, the over-commit
 * check and the demand card all read this. A multicolour part takes each colour from its own
 * filament (`colours[].filamentId`, grams per piece times qty), a plain part its whole weight
 * from the spool it names, less what a spool switch already took off other spools
 * (`additionalSpools`), as the finished job draws it (lib/order-deduction.js claimsFor). `used`: a
 * finished part, so those other spools count too, each for its own grams.
 */
function partDraws(p, partGrams, used) {
  if (!p) return [];
  const id = (x) => (x == null || x === '' ? null : x);
  const num = (x) => { const n = +x; return Number.isFinite(n) && n > 0 ? n : 0; };
  if (Array.isArray(p.colours) && p.colours.length) {
    const q = Math.max(1, num(p.qty));
    return p.colours.filter(Boolean).map((c) => ({ id: id(c.filamentId), grams: num(c.grams) * q })).filter((d) => d.grams > 0);
  }
  const grams = typeof partGrams === 'function' ? partGrams : (x) => x.grams;
  const others = (Array.isArray(p.additionalSpools) ? p.additionalSpools : []).filter(Boolean).map((a) => ({ id: id(a.spoolId), grams: num(a.weight) }));
  const left = num(grams(p)) - others.reduce((s, a) => s + a.grams, 0);
  const own = left > 0 ? [{ id: id(p.spoolId) || id(p.filamentId), grams: left }] : [];
  return used ? own.concat(others.filter((a) => a.grams > 0)) : own;
}

/** Grams already committed by OPEN orders per spool id → { [spoolId]: grams }. */
function committedByItem(orders, opts) {
  opts = opts || {};
  const partGrams = typeof opts.partGrams === 'function' ? opts.partGrams : (p) => (+(p && p.grams) || 0);
  const totals = {};
  for (const order of (orders || [])) {
    if (!reserves(order) || (opts.excludeOrderId != null && order.id === opts.excludeOrderId)) continue;
    for (const p of (Array.isArray(order.parts) ? order.parts : [])) {
      for (const d of partDraws(p, partGrams)) if (d.id) totals[d.id] = (totals[d.id] || 0) + d.grams;
    }
  }
  return totals;
}

/**
 * WHAT THE OPEN JOBS NEED, SPOOL BY SPOOL — the "Pipeline demand" card.
 *
 * The reorder list's own rule (`committedByItem`), so the two never disagree about a spool. Grams
 * whose part names no spool, or one that is gone from the shelf, can't be weighed against
 * anything: they come back apart, with the jobs, so that somebody can choose one.
 *
 * `opts.shows(item)` leaves out spools a screen does not show (another location's), and the jobs
 * that draw only on those.
 *
 * @returns {{ jobs: number, spools: Array<{ id, item, needG, haveG, shortG, jobs }>,
 *   unchosen: null|{ needG, jobs: Array<{ id, project }> } }} short spools first, then by need
 */
function demandByItem(orders, inventory, opts) {
  opts = opts || {};
  const shelf = new Map((inventory || []).filter((i) => i && i.id).map((i) => [i.id, i]));
  const rows = new Map(), loose = { needG: 0, jobs: [] };
  const shows = typeof opts.shows === 'function' ? opts.shows : () => true;
  let jobs = 0;
  for (const order of (orders || [])) {
    if (!reserves(order)) continue;
    const mine = new Map();
    let without = 0;
    for (const p of (Array.isArray(order.parts) ? order.parts : [])) {
      for (const d of partDraws(p, opts.partGrams)) {
        if (d.id && shelf.has(d.id)) { if (shows(shelf.get(d.id))) mine.set(d.id, (mine.get(d.id) || 0) + d.grams); }
        else without += d.grams;
      }
    }
    if (mine.size || without > 0) jobs++;
    for (const [id, g] of mine) {
      const r = rows.get(id) || { needG: 0, jobs: 0 };
      r.needG += g; r.jobs++; rows.set(id, r);
    }
    if (without > 0) { loose.needG += without; loose.jobs.push({ id: order.id, project: order.project || '' }); }
  }
  const spools = [...rows].map(([id, r]) => {
    const item = shelf.get(id), haveG = Math.max(0, +item.weight || 0);
    const over = r.needG - haveG;
    return { id, item, needG: r.needG, haveG, shortG: over > 1e-9 ? over : 0, jobs: r.jobs };
  });
  const order = new Map(spools.map((r, i) => [r.id, i]));
  spools.sort((a, b) => (b.shortG > 0) - (a.shortG > 0) || b.needG - a.needG || order.get(a.id) - order.get(b.id));
  return { jobs, spools, unchosen: loose.jobs.length ? loose : null };
}

/**
 * The grams one part draws from one spool.
 *
 * Colour-aware: a multicolour part spreads its demand across each colour's
 * own filament (`colours[].filamentId`, grams per unit times qty), which is how
 * the completion draws it (`lib/order-deduction.js`). A single-colour part draws
 * its whole weight from the spool it names.
 */
function partGramsForSpool(p, spoolId, partGrams) {
  return partDraws(p, partGrams).reduce((s, d) => s + (d.id === spoolId ? d.grams : 0), 0);
}

/**
 * WOULD SAVING THESE PARTS PROMISE A SPOOL MORE THAN IT HOLDS?
 *
 * The desktop's save-time "over-committed" check, lifted so the macOS app asks
 * the same question. For each spool the parts draw from: what OPEN jobs
 * (`OPEN_STATUSES`, not archived, not the job being edited) already reserve,
 * plus what these parts need, against what is on the spool. A cancelled job or
 * a quote reserves nothing.
 *
 * @returns {Array<{ spoolId, spoolName, needed, available }>} one per spool
 *   that would be over-committed; `available` is what is left after the other
 *   jobs' reservations, never below 0.
 */
function overcommitWarnings(parts, orders, inventory, opts) {
  opts = opts || {};
  const partGrams = opts.partGrams;
  const needBySpool = {};
  for (const part of (Array.isArray(parts) ? parts : [])) {
    for (const d of partDraws(part, partGrams)) if (d.id) needBySpool[d.id] = (needBySpool[d.id] || 0) + d.grams;
  }
  const reservedBySpool = committedByItem(orders, { partGrams, excludeOrderId: opts.excludeOrderId });
  const warnings = [];
  for (const key of Object.keys(needBySpool)) {
    const needed = needBySpool[key];
    if (!(needed > 0)) continue;
    const item = (inventory || []).find(i => i && i.id === key);
    if (!item) continue;
    const weight = +item.weight || 0;
    const reserved = reservedBySpool[key] || 0;
    if (reserved + needed > weight + 1e-9) {
      warnings.push({
        spoolId: key,
        spoolName: String(item.material == null ? '' : item.material),
        needed,
        available: Math.max(0, weight - reserved),
      });
    }
  }
  return warnings;
}

/**
 * How long one item lasts at the rate it is being used.
 *
 * The arithmetic `reorderSuggestions` has always done, lifted out so the shelf
 * can ask the same question about EVERY spool without the reorder list's
 * filter. Two callers, one sum: a shelf saying "empty in 9 days" beside a
 * reorder list that thinks it is 14 would be worse than neither.
 *
 * `daysLeft` is null for "cannot say" — nothing used in the window, so there is
 * no rate to project. That is not "lasts forever": a spool nobody has printed
 * with this month has an unknown future, not an infinite one, and a screen that
 * writes ∞ over it is lying with more confidence than a blank.
 *
 * `emptyAt` is `now` plus that many days, and is an ESTIMATE from a trailing
 * 30-day average — fine for "order more this week", not for a promise to a
 * customer. Callers that show a date should round it to the day.
 */
function runway(item, gramsPerDay, committedG, now) {
  const weight = +(item && item.weight) || 0;
  const committed = +committedG || 0;
  // Headroom after work already in the queue, which is what is actually
  // available to a new job.
  const available = Math.max(0, weight - committed);
  const rate = +gramsPerDay || 0;
  let daysLeft = null;
  if (rate > 0) daysLeft = available / rate;
  else if (committed > weight) daysLeft = 0;   // already oversold, rate unknown
  return {
    weight,
    committedG: committed,
    available,
    gramsPerDay: rate,
    daysLeft,
    emptyAt: daysLeft === null || !now ? null : now + daysLeft * DAY_MS,
  };
}

/**
 * The runway for every item on the shelf, urgent or not.
 *
 * Unfiltered on purpose — `reorderSuggestions` answers "what should I buy",
 * and this answers "how long has this one got", which a shelf asks of a spool
 * that is in no trouble at all.
 *
 * @returns {Object<string, ReturnType<typeof runway>>} keyed by item id
 */
function runwayByItem(inventory, orders, opts) {
  opts = opts || {};
  const rates = consumptionByItem(orders, opts);
  const committed = committedByItem(orders, opts);
  const out = {};
  for (const item of (inventory || [])) {
    if (!item || !item.id) continue;
    out[item.id] = runway(item, rates[item.id], committed[item.id], opts.now || 0);
  }
  return out;
}

/**
 * Suggest reorders. Returns items that are low OR projected to deplete within
 * `leadDays`, each with { item, weight, committedG, available, gramsPerDay,
 * daysLeft, low, suggestG }, sorted most-urgent first. Open orders' committed
 * grams are subtracted from on-hand stock, so the forecast accounts for work
 * already in the queue (not just past usage velocity).
 */
function reorderSuggestions(inventory, orders, opts) {
  opts = opts || {};
  const isLow = typeof opts.isLow === 'function' ? opts.isLow : () => false;
  const leadDays = opts.leadDays > 0 ? opts.leadDays : 14;
  const targetDays = opts.targetDays > 0 ? opts.targetDays : 45;
  const rates = consumptionByItem(orders, opts);
  const committed = committedByItem(orders, opts);
  const out = [];
  for (const item of (inventory || [])) {
    if (!item || !item.id) continue;
    // One arithmetic, shared with the shelf — see `runway`.
    const r = runway(item, rates[item.id], committed[item.id], opts.now || 0);
    const { weight, committedG, available, gramsPerDay } = r;
    // This function has always treated "no rate" as infinite runway for the
    // purpose of NOT listing the item; `runway` reports it as null, which is
    // the more honest answer for a screen. Same decision, different word.
    const daysLeft = r.daysLeft === null ? Infinity : r.daysLeft;
    const low = !!isLow(item);
    // Surface if low, projected to deplete within leadDays, OR open orders already
    // exceed stock.
    if (!low && daysLeft > leadDays && committedG <= weight) continue;
    // Cover targetDays of usage beyond what's available, plus any shortfall now.
    const needG = gramsPerDay > 0
      ? Math.max(0, Math.ceil(gramsPerDay * targetDays - available))
      : Math.max(0, Math.ceil(committedG - weight));
    out.push({
      item,
      id: item.id,
      label: item.name || item.material || item.id,
      weight,
      committedG: Math.round(committedG),
      available: Math.round(available),
      gramsPerDay: Math.round(gramsPerDay * 10) / 10,
      daysLeft: daysLeft === Infinity ? null : Math.round(daysLeft),
      low,
      suggestG: needG,
    });
  }
  // Urgency: lowest daysLeft first (null/unknown last but still listed because low).
  out.sort((a, b) => {
    const da = a.daysLeft == null ? Infinity : a.daysLeft;
    const db = b.daysLeft == null ? Infinity : b.daysLeft;
    if (da !== db) return da - db;
    return (b.low ? 1 : 0) - (a.low ? 1 : 0);
  });
  return out;
}

/** Ids of the items an open purchase order (not received, not cancelled) already covers. */
function onOrder(purchaseOrders) {
  return new Set((purchaseOrders || []).filter((po) => po && po.itemId && po.status !== 'received' && po.status !== 'cancelled').map((po) => po.itemId));
}

/**
 * RUNNING SHORT — the one list of what to buy: low, promised to open jobs beyond what is there, or
 * empty within `leadDays` (`reorderSuggestions`), in that function's order.
 *
 * Each row also says how much. `aboutG` is what brings the shelf back to twice its reorder point after
 * the open jobs, or what `targetDays` of use needs, whichever is more. `orderG` is that in whole spools
 * (`opts.sizeOf(item)`, else `item.reorderQty`, else 1,000), at least one, because nobody sells 390 g.
 *
 * @param {(item) => number} opts.pointOf the item's reorder point
 * @param {(item) => number} [opts.sizeOf] what one order of it is, in its own unit (a bottle, a sheet)
 * @returns {Array<suggestion & { pointG, shortG, aboutG, orderG, ordered: boolean }>}
 */
function runningShort(inventory, orders, opts) {
  opts = opts || {};
  const pointOf = typeof opts.pointOf === 'function' ? opts.pointOf : (i) => i.reorderPoint;
  const covered = onOrder(opts.purchaseOrders);
  return reorderSuggestions(inventory, orders, opts).map((s) => {
    const pointG = Math.max(0, +pointOf(s.item) || 0), have = Math.max(0, s.weight);
    const aboutG = Math.max(0, s.suggestG, Math.ceil(2 * pointG + s.committedG - have));
    const own = typeof opts.sizeOf === 'function' ? +opts.sizeOf(s.item) : +s.item.reorderQty || +s.item.spoolWeight;
    const size = own > 0 ? own : 1000;
    const orderG = size * Math.max(1, Math.ceil(aboutG / size));
    // As spools only where a full one's weight is known and it comes out whole.
    const full = +s.item.spoolWeight, spools = full > 0 && orderG % full === 0 ? orderG / full : null;
    return { ...s, pointG, shortG: Math.max(0, s.committedG - have), aboutG, orderG, spools, ordered: covered.has(s.item.id) };
  });
}

/** Build a plain-text reorder list to paste/send to a supplier. */
function reorderText(suggestions, opts) {
  opts = opts || {};
  const header = opts.header || 'Reorder list:';
  const lines = (suggestions || []).map((s) => {
    const name = s.label || s.id;
    if (s.suggestG > 0) return `- ${name}: ~${Math.round(s.suggestG)} g`;
    if (s.low) return `- ${name}: restock`;
    return `- ${name}`;
  });
  return lines.length ? header + '\n' + lines.join('\n') : '';
}

/**
 * Pick which reorder suggestions should become *new* draft POs: only items with
 * a positive suggested quantity that don't already have an open (draft/ordered,
 * not-yet-received) purchase order — so auto-drafting never piles up duplicates.
 * Pure: caller passes suggestions + the current purchaseOrders list.
 */
function itemsNeedingDraftPo(suggestions, purchaseOrders) {
  const openByItem = onOrder(purchaseOrders);
  return (suggestions || []).filter((s) => s && s.suggestG > 0 && s.item && !openByItem.has(s.item.id));
}

/** Leading material-family token, e.g. "PETG Black" → "PETG". */
function famToken(s) {
  const m = String(s == null ? '' : s).toUpperCase().match(/[A-Z][A-Z0-9+]*/);
  return m ? m[0] : '';
}

/**
 * A material name folded for comparison: case ignored, and `-`, `_` and runs
 * of spaces all one separator — "PLA-CF", "pla_cf" and "PLA  CF" are one name.
 */
function foldMaterial(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[\s_-]+/g, ' ').trim();
}

/** Does folded name `a` contain folded name `b` as whole words? "pctg" does
 *  not contain "pc"; "pla cf black" contains "pla cf". */
function containsWords(a, b) {
  return (' ' + a + ' ').includes(' ' + b + ' ');
}

/**
 * Find the supplier price-list entry that best matches a material, across all
 * suppliers. Returns { supplierId, supplierName, pricePerKg } or null. Pure:
 * caller passes the suppliers array.
 *
 * Matches are ranked by how CLOSE they are, and price only breaks a tie within
 * the closest rank:
 *
 *   4  the same name, folded;
 *   3  one name inside the other as whole words — and of those, the one
 *      sharing the MOST of the name, so "PLA-CF Black" beats "PLA" for a
 *      PLA-CF spool, while a plain PLA spool, which shares only "pla" with
 *      both "PLA Black" and "PLA-CF Black", takes the cheaper of them;
 *   2  the same family token (PLA == "PLA Black");
 *   1  one name inside the other anywhere, the last resort.
 *
 * Letting the cheapest loose match win priced a PLA-CF draft from a plain PLA
 * entry at 60/kg although a PLA-CF entry sat beside it.
 */
function supplierPriceFor(suppliers, material) {
  const fam = famToken(material);
  const ml = foldMaterial(material);
  let best = null;
  let bestRank = 0;
  let bestShared = 0;
  for (const s of (suppliers || [])) {
    for (const e of (s && s.priceList) || []) {
      const pk = +(e && e.pricePerKg) || 0;
      if (!(pk > 0)) continue;
      const em = foldMaterial(e && e.material);
      if (!em) continue;
      let rank = 0;
      if (ml && em === ml) rank = 4;
      else if (ml && (containsWords(ml, em) || containsWords(em, ml))) rank = 3;
      else if (fam && famToken(em) === fam) rank = 2;
      else if (ml && (ml.includes(em) || em.includes(ml))) rank = 1;
      if (!rank || rank < bestRank) continue;
      // How much of the name the two share: the shorter one, when one sits
      // inside the other.
      const shared = rank === 3 ? Math.min(em.length, ml.length) : 0;
      if (rank === bestRank && best) {
        if (shared !== bestShared) {
          if (shared < bestShared) continue;
        } else if (pk >= best.pricePerKg) continue;
      }
      best = { supplierId: s.id, supplierName: s.name || '', pricePerKg: pk };
      bestRank = rank;
      bestShared = shared;
    }
  }
  return best;
}

/**
 * WHAT A GRAM OF THIS MATERIAL COSTS, for a purchase order to be priced at.
 *
 * ── THE FAULT THIS CARRIES THE SCAR OF ────────────────────────────────────
 *
 * A purchase order's `qty` is in GRAMS and its `unitPrice` is per gram, so the
 * two multiply out directly. `item.cost` is the cost of the WHOLE SPOOL — the
 * stock valuation divides it by `spoolWeight`, the CSV import maps `costPerKg`
 * onto it, and `calculator-cost.js` divides it too. Returning it undivided made
 * every auto-drafted order about 1000x too expensive: 750 g of an 85 SAR spool
 * asking for 63,750 instead of 63.75.
 *
 * The supplier branch always divided. Only the fallback forgot, which is why
 * `lib/po-audit.js` exists at all.
 *
 * Lifted out of `renderer/inventory.js` so the macOS app can draft an order
 * without a second copy of the division that went wrong.
 *
 * @param {object} item        the spool
 * @param {object[]} suppliers the shop's suppliers, for a quoted price
 * @returns {{perG: number, supplierId: string|null, supplierName: string}}
 *   `perG` is 0 when nothing prices this material — the caller writes no price
 *   rather than a price of nothing.
 */
function perGramPriceFor(item, suppliers) {
  const row = item || {};
  const quoted = supplierPriceFor(suppliers, row.material);
  if (quoted && quoted.pricePerKg > 0) {
    return {
      perG: Math.round((quoted.pricePerKg / 1000) * 1e6) / 1e6,
      supplierId: quoted.supplierId,
      supplierName: quoted.supplierName,
    };
  }
  const perSpool = +row.cost || 0;
  const perG = perSpool > 0
    ? perSpool / Math.max(1, +row.spoolWeight || 1000)
    : (row.costPerKg ? +row.costPerKg / 1000 : 0);
  return {
    perG: perG > 0 ? Math.round(perG * 1e6) / 1e6 : 0,
    supplierId: row.supplierId || null,
    supplierName: '',
  };
}

/**
 * The shopping list: every filament at or under its reorder point, grouped by
 * who sells it, with what is on the shelf and how much to buy.
 *
 * Lifted out of `renderer/inventory.js openShoppingList` so the Mac's list is
 * the same list. A planning aid, not a purchase: nothing here orders anything.
 *
 * The supplier is the one `perGramPriceFor` would price the material from,
 * else the spool's own `supplierId`, else `noSupplier` (the caller's words).
 * Groups are in the order `Array.prototype.sort` gives their names, as the
 * desktop always listed them.
 *
 * @param {object[]} inventory
 * @param {object[]} suppliers
 * @param {{isLow: function, noSupplier?: string}} opts
 * @returns {Array<{supplier: string, items: Array<{id, name, have, buy, color}>}>}
 */
function shoppingList(inventory, suppliers, opts) {
  const o = opts || {};
  const isLow = typeof o.isLow === 'function' ? o.isLow : () => false;
  const noSupplier = o.noSupplier || 'No supplier set';
  const sellers = Array.isArray(suppliers) ? suppliers : [];
  const groups = {};
  (Array.isArray(inventory) ? inventory : []).filter((item) => item && isLow(item)).forEach((item) => {
    let supName = '';
    try {
      const price = perGramPriceFor(item, sellers);
      supName = (price && price.supplierName) || '';
    } catch (e) { /* ignore */ }
    if (!supName && item.supplierId) {
      const s = sellers.find((x) => x && x.id === item.supplierId);
      supName = (s && s.name) || '';
    }
    if (!supName) supName = noSupplier;
    (groups[supName] = groups[supName] || []).push({
      id: item.id == null ? '' : String(item.id),
      name: item.material || 'Filament',
      have: Math.round(+item.weight || 0),
      buy: Math.round(+item.reorderQty || 1000),
      color: item.color || '#888',
    });
  });
  return Object.keys(groups).sort().map((supplier) => ({ supplier, items: groups[supplier] }));
}

/**
 * The list as plain text, to paste into a message: a title line, a blank,
 * then each supplier and its items as "  • Name   120 g → 1000 g".
 */
function shoppingListText(groups, title) {
  const textLines = [String(title || ''), ''];
  (Array.isArray(groups) ? groups : []).forEach((g) => {
    textLines.push(g.supplier);
    g.items.forEach((r) => {
      textLines.push(`  • ${r.name}   ${r.have} g → ${r.buy} g`);
    });
    textLines.push('');
  });
  return textLines.join('\n');
}

const api = { DAY_MS, OPEN_STATUSES, reserves, partDraws, demandByItem, partGramsForSpool, overcommitWarnings, perGramPriceFor, completionMs, runway, runwayByItem, consumptionByItem, committedByItem, reorderSuggestions, runningShort, onOrder, reorderText, itemsNeedingDraftPo, supplierPriceFor, famToken, shoppingList, shoppingListText };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.KhaytReorder = api;

})();
