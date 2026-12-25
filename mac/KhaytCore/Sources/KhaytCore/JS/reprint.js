'use strict';
/**
 * A linked reprint: a NEW job made to replace one that failed, carrying the
 * link both ways.
 *
 * ── WHY THIS IS A MODULE ──────────────────────────────────────────────────
 *
 * It lived in `renderer/order-flows.js` (`applyReprintMeta`), so only the
 * desktop could make one. With `settings.qc.enabled` on, the desktop marks a
 * job that failed inspection scrapped and offers Scrap or a linked reprint;
 * the Mac sent the same job back to Pending instead, so `lib/qc-metrics.js`
 * (first-pass yield collapses a `reprintChain`, RMA counts `reprintOf`) never
 * saw a single Mac reprint. The rule is here now and both apps run it.
 *
 * ── WHAT IT NEVER DOES ────────────────────────────────────────────────────
 *
 * It never touches the original's material accounting. The failed job's
 * filament is already gone — deducted at completion, booked in the waste log
 * by `lib/qc-failure.js`. The reprint is a fresh job that draws its own
 * filament when it is printed.
 *
 * `apply` and `markScrapped` change the records they are handed IN PLACE,
 * as the desktop's flow always has. `create` works on copies.
 */
(function (global) {
  function sibling(name, file) {
    const g = global[name];
    if (g) return g;
    if (typeof require !== 'function') return null;
    try { return require(file); } catch (e) { return null; }
  }
  const arrayOf = (v) => (Array.isArray(v) ? v : []);
  const num = (v, d) => {
    const n = +v;
    return Number.isFinite(n) ? n : d;
  };

  /** How much history a job keeps — the cap every status push uses. */
  const HISTORY_CAP = 200;

  /** The first job of a reprint chain. */
  function chainRoot(order) {
    if (!order) return null;
    return order.reprintChain || (order.reprintOf ? null : order.id) || order.id;
  }

  /**
   * The link a reprint of `original` carries. `reason` is `qc_fail`, `rma` or
   * `manual`; `cost` is `shop` (no charge — our defect) or `billable`.
   */
  function metaFor(original, reason, cost) {
    const o = original || {};
    return {
      of: o.id || null,
      reason: reason || 'manual',
      cost: cost === 'shop' ? 'shop' : 'billable',
      chain: o.reprintChain || o.id || null,
    };
  }

  /**
   * Stamp the link onto a freshly-created job and back-reference the original
   * in `log`. A shop-cost reprint carries no charge; a billable one keeps its
   * price.
   */
  function apply(newOrder, meta, log) {
    if (!newOrder || !meta) return newOrder;
    newOrder.reprintOf = meta.of || null;
    newOrder.reprintReason = meta.reason || 'manual';
    newOrder.reprintCost = meta.cost || 'billable';
    newOrder.reprintChain = meta.chain || meta.of || newOrder.id;
    if (meta.cost === 'shop') {
      newOrder.price = 0;
      newOrder.priceBeforeDiscount = null;
      newOrder.reprintNoCharge = true;
      newOrder.paymentStatus = 'paid';
      newOrder.paidAmount = 0;
    }
    const orig = arrayOf(log).find((o) => o && o.id === meta.of);
    if (orig) {
      if (!Array.isArray(orig.reprintedInto)) orig.reprintedInto = [];
      if (!orig.reprintedInto.includes(newOrder.id)) orig.reprintedInto.push(newOrder.id);
      // RMA reprint: link the warranty record to the replacement order.
      if (meta.reason === 'rma' && orig.rma && !orig.rma.reprintId) orig.rma.reprintId = newOrder.id;
    }
    return newOrder;
  }

  /**
   * A job that failed inspection with QC switched on: terminal, kept as a
   * scrapped record in the QC stage. Its filament is already booked as waste.
   */
  function markScrapped(order, at) {
    if (!order) return order;
    order.scrapped = true;
    if (!Array.isArray(order.statusHistory)) order.statusHistory = [];
    order.statusHistory.push({ status: 'qc', at, note: 'QC failed' });
    if (order.statusHistory.length > HISTORY_CAP) order.statusHistory = order.statusHistory.slice(-HISTORY_CAP);
    return order;
  }

  /**
   * What `lib/order-new.js newOrder` is handed to make the reprint: the
   * original's parts (fresh ids, `baseCost` as a line total — what the
   * desktop loads into the calculator), its customer, product, discount,
   * shipping and extra lines, all back in the shop's currency
   * (`inShopCurrency`), and the shop's default margin.
   *
   * `book` is `{ settings, inventory, consumables }`; `idBase` names the parts.
   *
   * A part whose cost cannot be worked out again (the rule Duplicate has,
   * lib/part-from-print-file.js copyMarked) carries NO `baseCost`: unknown, not
   * 0, and not labour alone. `out.uncosted` names them ([] when there are none).
   */
  function input(original, book, idBase) {
    const o = original || {};
    const b = book || {};
    const settings = b.settings || {};
    const N = sibling('KhaytOrderNew', './order-new.js');
    const CC = sibling('KhaytCalculatorCost', './calculator-cost.js');
    const PR = sibling('KhaytPrintRates', './print-rates.js');
    if (!PR) throw new Error('KhaytReprint needs KhaytPrintRates');
    const shop = N && typeof N.inShopCurrency === 'function'
      ? N.inShopCurrency(o, settings)
      : { shippingCost: o.shippingCost, extraLines: arrayOf(o.extraLines), parts: arrayOf(o.parts) };
    const ctx = { inventory: arrayOf(b.inventory), settings, consumables: arrayOf(b.consumables) };
    // A once-labour job keeps a product's labour and packaging at the ORDER
    // level: its product parts carry orderLevelCosts and are re-costed
    // without them by that mark; a hand part keeps its own labour (release
    // money review M1: an order-wide option dropped ~164 from a reprint).
    const once = num(o.labourCost, 0) > 0 || num(o.packagingCost, 0) > 0;
    const costed = arrayOf(shop.parts).filter((p) => p && typeof p === 'object' && !Array.isArray(p)).map((p, i) => {
      // Rates the part does not say, filled as a new job's are, and kept on the new part.
      const copy = Object.assign(PR.forCopy(p, { settings, preset: b.rates, inventory: ctx.inventory }), { id: `${idBase}-P${i + 1}`, partStatus: 'pending' });
      copy.baseCost = CC && typeof CC.partTotalCost === 'function' ? +CC.partTotalCost(copy, ctx) || 0 : num(p.baseCost, 0);
      return copy;
    });
    const F = sibling('KhaytPartFromPrintFile', './part-from-print-file.js');
    if (!F) throw new Error('KhaytReprint needs KhaytPartFromPrintFile');
    const refused = F.copyRefusal(o, costed);
    const uncosted = (refused && refused.parts) || [];
    const parts = F.copyMarked(o, costed).map((p) => { if (!p.uncosted) return p; const { uncosted: _, ...rest } = p; return rest; });
    const margin = typeof settings.defaultMargin === 'number' && Number.isFinite(settings.defaultMargin)
      ? settings.defaultMargin : 30;
    const out = {
      parts,
      uncosted,
      ...(shop.noRate ? { noRate: shop.noRate } : {}),
      project: o.project || '',
      clientId: o.clientId || null,
      productId: o.productId || null,
      currency: o.currency || undefined,
      margin,
      discountPct: num(o.discountPct, 0),
      shippingCost: num(shop.shippingCost, 0),
      extraLines: arrayOf(shop.extraLines),
      clientRef: o.clientRef || null,
    };
    if (once) { out.labourCost = num(o.labourCost, 0); out.packagingCost = num(o.packagingCost, 0); }
    if (arrayOf(o.components).length) {
      out.components = arrayOf(o.components).map((c) => Object.assign({}, c));
      out.assemblyQty = num(o.assemblyQty, 1) > 0 ? num(o.assemblyQty, 1) : 1;
    }
    return out;
  }

  /**
   * `made` (or inShopCurrency's answer) without its amounts in a currency nobody has a rate for: 10 pounds of
   * shipping on a reprint kept in riyals read as 10 riyals. The old job keeps them (Fable T-L2, Dec 24).
   */
  function withoutUnrated(made) {
    if (!made || !made.noRate) return made;
    const P = sibling('KhaytPricing', './pricing.js');
    return Object.assign({}, made, {
      shippingCost: 0,
      extraLines: arrayOf(made.extraLines).filter((l) => l && P.isPercentLine(l)),
      parts: arrayOf(made.parts).map((p) => { if (!p || typeof p !== 'object') return p; const { agreedPrice: _, ...rest } = p; return rest; }),
    });
  }

  /**
   * May the customer be CHARGED for a reprint made of `input`? null, or
   * `{ reason: 'parts_uncosted', parts: [names] }`: a price made of the other
   * parts, or of labour alone, would be too low, and the original's price is
   * never taken without asking (Dev Hub, Dec 24). A typed `price` (0 included)
   * is the shop's own. A reprint the shop pays for is never refused.
   * `{ reason: 'no_rate', currency }` when the original has shipping, a fixed
   * line or an agreed price in a currency nobody has a rate for.
   */
  function refusal(made, cost, price) {
    const names = arrayOf(made && made.uncosted);
    if (cost === 'shop' || typedPrice(price) !== null) return null;
    if (made && made.noRate) return { reason: 'no_rate', currency: made.noRate };
    if (!names.length) return null;
    return { reason: 'parts_uncosted', parts: names.slice() };
  }
  const typedPrice = (v) => {
    const n = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? +v : NaN;
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  /**
   * Make the linked reprint of `originalId` in `printLog`, through the shared
   * `newOrder`. Returns `{ order, printLog, settings }` — the new job first in
   * the log, the original carrying `reprintedInto` — or null when the original
   * is not in the log, or `{ refused: { reason, parts?, currency? } }` when it is billable
   * and `refusal` says no: nothing is made, linked or numbered then. `ctx.price`
   * is a price typed for it, in the job's currency. `uncosted` in the answer
   * names the parts of a reprint that was made whose cost is not known.
   *
   * `ctx` is `newOrder`'s (`{ settings, now, tokens, consumables, clients }`)
   * plus `inventory`, `reason`, `cost` and `partIdBase`. `ctx.settings` is
   * advanced (the invoice counter), so the caller writes it back with the log.
   * `ctx.offline` (a phone writing its own book, whose settings travel no
   * outbox): no number is allocated and no counter moves, as for every job the
   * phone makes (`KhaytOrderNew.newOrder`'s `offline`); `ctx.tokens.id` then
   * makes the counter-free id, and `ctx.numberOwed` marks the job for the computer that owns the
   * counter to number on arrival (`KhaytOrderNew.numberOnArrival`).
   */
  function create(originalId, printLog, ctx) {
    const c = ctx || {};
    const N = sibling('KhaytOrderNew', './order-new.js');
    if (!N) throw new Error('KhaytReprint needs KhaytOrderNew');
    const log = arrayOf(printLog).map((o) => (o && typeof o === 'object' ? Object.assign({}, o) : o));
    const original = log.find((o) => o && o.id === originalId);
    if (!original) return null;
    const settings = Object.assign({}, c.settings || {});
    const { uncosted, noRate, ...from } = withoutUnrated(input(original, {
      settings, inventory: c.inventory, consumables: c.consumables, rates: c.rates,
    }, c.partIdBase || `${originalId}-R`));
    const refused = refusal({ uncosted, noRate }, c.cost, c.price);
    if (refused) return { refused };
    if (c.cost !== 'shop' && typedPrice(c.price) !== null) from.priceOverride = typedPrice(c.price);
    const made = N.newOrder(from, {
      settings, orders: log, now: c.now, tokens: c.tokens,
      consumables: c.consumables, clients: c.clients, offline: c.offline === true,
      numberOwed: c.offline === true ? c.numberOwed : undefined,
    });
    // The customer's name travels on the record, as every other job's does.
    if (original.client && !made.client) made.client = original.client;
    // Nobody saw a cart: the job itself says which parts were costed at today's rates.
    const PR = sibling('KhaytPrintRates', './print-rates.js');
    const names = arrayOf(original.parts).filter((p) => p && typeof p === 'object' && !Array.isArray(p))
      .map((p, i) => (made.parts[i] && num(made.parts[i].baseCost, 0) > 0 && PR.missing(p) ? sibling('KhaytPartFromPrintFile', './part-from-print-file.js').nameOf(p, i) : null)).filter(Boolean);
    if (names.length) made.editHistory = [PR.filledEntry(names, `${made.id}-rates`, new Date(typeof c.now === 'number' ? c.now : c.now || Date.now()).toISOString())];
    apply(made, metaFor(original, c.reason || 'qc_fail', c.cost), log);
    return { order: made, printLog: [made].concat(log), settings, uncosted };
  }

  /* ── A CUSTOMER-REPORTED DEFECT (RMA) ─────────────────────────────────────
   *
   * A delivered job the customer came back about. The desktop's RMA sheet
   * (renderer/order-flows.js openRmaModal) wrote `order.rma` inline; the rule
   * is here so the Mac writes the same record. A `reprint` resolution is
   * followed by a linked reprint (`create`, reason `rma`), which fills in
   * `rma.reprintId` through `apply`; within warranty the shop pays for it.
   */
  const RMA_RESOLUTIONS = ['reprint', 'refund', 'declined'];

  /** Inside the warranty window: `warrantyDays` (30 when unset) since delivery. */
  function withinWarranty(deliveredAt, warrantyDays, nowMs) {
    if (!deliveredAt) return false;
    const days = (typeof warrantyDays === 'number' && warrantyDays >= 0) ? warrantyDays : 30;
    const delivered = new Date(deliveredAt).getTime();
    if (!Number.isFinite(delivered)) return false;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    return (now - delivered) <= days * 86400000;
  }

  /**
   * Record the RMA on the job, in place. `opts` is `{ reason, resolution,
   * withinWarranty, reportedBy, now }`. Returns `{ order, reprintCost }` —
   * `reprintCost` is what `create` should be asked for when the resolution is
   * a reprint (`shop` within warranty, else `billable`), null otherwise.
   */
  function openRma(order, opts) {
    const o = opts || {};
    if (!order) return null;
    const resolution = RMA_RESOLUTIONS.includes(o.resolution) ? o.resolution : 'reprint';
    const within = !!o.withinWarranty;
    order.rma = {
      reportedAt: o.now,
      reportedBy: o.reportedBy || null,
      reason: String(o.reason == null ? '' : o.reason).trim() || null,
      withinWarranty: within,
      resolution,
      reprintId: null,
    };
    return { order, reprintCost: resolution === 'reprint' ? (within ? 'shop' : 'billable') : null };
  }

  const api = { HISTORY_CAP, chainRoot, metaFor, apply, markScrapped, input, refusal, withoutUnrated, create,
                RMA_RESOLUTIONS, withinWarranty, openRma };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytReprint = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
