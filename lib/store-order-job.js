'use strict';
/**
 * A store order as a real job: its lines matched to catalogue products, and
 * the parts it has to print built from them.
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 *
 * A Salla or Zid order webhook wrote a job with a title, a customer and a
 * price, and nothing else: no product, no parts, no grams, no hours. So the
 * job reserved no filament, carried no cost, and the person at the printer
 * had to look the product up by hand. Only the cloud-queue path built parts,
 * and only after somebody pressed Make job.
 *
 * ── THE MATCHING RULE ─────────────────────────────────────────────────────
 *
 * `lib/shelf-sale.js` `matcher` is the one rule, for every door an online
 * order comes through (the Mac's webhook, the desktop's webhook, the cloud
 * queue on both apps):
 *
 *   1. the line's SKU against each product's `sku` and its variants' SKUs;
 *   2. else the line's exact normalised name (English or Arabic);
 *   3. else UNMATCHED. Never a near match, never a guess.
 *
 * An unmatched line stays on the job (`storeLines`, with a "Not matched to a
 * product" note) and the shop picks the product later (`assignLine`).
 *
 * ── THE PARTS ─────────────────────────────────────────────────────────────
 *
 * Built the way a job taken from the catalogue by hand builds them
 * (`appendProductParts` in renderer/inventory.js): each product part at the
 * rates the catalogue costs it at (`KhaytPrintRates.withRates`), its material
 * from the spool it names, and `baseCost` as a LINE total
 * (`KhaytCalculatorCost.partTotalCost`). The product's part count is per ONE
 * piece, so it is multiplied by how many pieces the line prints. A part that
 * names a spool and grams reserves that filament the same way every open job
 * does (`lib/reorder.js committedByItem`): there is no separate reservation
 * record to write.
 *
 * Pure: the book and an id base in, records out. No clock, no randomness.
 */
(function (global) {
  /** Siblings, found at CALL time: the Mac loads modules in its own order. */
  function sibling(name, file) {
    const g = global[name];
    if (g) return g;
    if (typeof require !== 'function') return null;
    try { return require(file); } catch (e) { return null; }
  }

  const str = (v) => String(v == null ? '' : v);
  const num = (v, d) => {
    const n = +v;
    return Number.isFinite(n) ? n : d;
  };
  /** The most of one thing a line can ask for — `lib/shelf-sale.js MAX_QTY`. */
  const MAX_QTY = 100000;
  const count = (v) => Math.max(0, Math.min(MAX_QTY, Math.floor(num(v, 0))));

  /** The words a job carries for a line it could not place. In the book, so English, like the shelf note. */
  const NOT_MATCHED = 'Not matched to a product';

  function unmatchedNote(line) {
    const l = line || {};
    return `${NOT_MATCHED}: ${str(l.name)} × ${Math.max(1, count(l.qty))}`
      + (l.sku ? ` (SKU ${str(l.sku)})` : '');
  }

  /**
   * A product's parts for `units` pieces, as a hand-made job from the
   * catalogue has them. `book` is `{ settings, inventory, consumables }`;
   * `idBase` makes each part's id (`<idBase>-P1`, …) so the same delivery
   * always builds the same ids.
   */
  /**
   * A product's line of `units` pieces: { parts, labourCost, packagingCost }.
   * A product with its own rates (labour once) goes through
   * lib/product-pricing.js productJobParts, as a hand-made job from it does:
   * parts without labour and packaging, which the job carries ONCE for the
   * line, prep once + post × units (KhaytOrderMoney.lineLabour; Turki, Nov
   * 19), and ceil(units / perBox) boxes. Any other product (no rates, or
   * labourPerPart): each part rated and costed unmarked, the old labour
   * sum, prep on every piece, as the catalogue costs it.
   */
  function productLine(product, units, book, idBase) {
    const PP = sibling('KhaytProductPricing', './product-pricing.js');
    const n = Math.max(1, count(units));
    const once = PP && typeof PP.usesProductRates === 'function' && PP.usesProductRates(product)
      && product.labourPerPart !== true && typeof PP.productJobParts === 'function';
    if (!once) return { parts: productParts(product, n, book, idBase), labourCost: 0, packagingCost: 0 };
    const b = book || {};
    const jp = PP.productJobParts(product, { inventory: b.inventory || [], settings: b.settings || {}, consumables: b.consumables || [], units: n, preset: newRates(b) });
    const parts = jp.parts.map((p, i) => Object.assign({}, p, {
      id: `${idBase}-P${i + 1}`, qty: Math.min(MAX_QTY, p.qty), partStatus: 'pending',
      baseCost: +(+p.baseCost || 0).toFixed(4),
    }));
    return { parts, labourCost: +jp.labourCost || 0, packagingCost: +jp.packagingCost || 0 };
  }

  /** The rates a new job starts with (`book.printers`), for what a product's part doesn't say. */
  const newRates = (b) => { const PR = sibling('KhaytPrintRates', './print-rates.js'); return PR && b ? PR.newJobPreset(b.printers) : null; };
  function productParts(product, units, book, idBase) {
    const PR = sibling('KhaytPrintRates', './print-rates.js');
    const CC = sibling('KhaytCalculatorCost', './calculator-cost.js');
    const b = book || {};
    const settings = b.settings || {};
    const inventory = Array.isArray(b.inventory) ? b.inventory : [];
    const consumables = Array.isArray(b.consumables) ? b.consumables : [];
    const n = Math.max(1, count(units));
    const out = [];
    const rows = product && Array.isArray(product.parts) ? product.parts : [];
    rows.forEach((part, i) => {
      if (!part || typeof part !== 'object') return;
      const rated = PR && typeof PR.withRates === 'function' ? PR.withRates(part, { settings, preset: newRates(b) }) : Object.assign({}, part);
      // Unmarked (no labourPerLine): the old labour sum, as the catalogue
      // costs a product without rates (Turki, Nov 19, option ii).
      const copy = Object.assign({}, rated, { id: `${idBase}-P${i + 1}` });
      if (!copy.material && copy.filamentId) {
        const inv = inventory.find((x) => x && x.id === copy.filamentId);
        if (inv) copy.material = inv.material;
      }
      const perPiece = Math.max(1, count(part.qty) || 1);
      copy.qty = Math.min(MAX_QTY, perPiece * n);
      copy.partStatus = 'pending';
      copy.baseCost = CC && typeof CC.partTotalCost === 'function'
        ? +CC.partTotalCost(copy, { inventory, settings, consumables }) || 0
        : 0;
      out.push(copy);
    });
    return out;
  }

  /** `material` and `printTime` as `lib/order-new.js newOrder` sums them. */
  function summary(parts) {
    const list = Array.isArray(parts) ? parts : [];
    return {
      material: [...new Set(list.map((p) => p && p.material))].join(', '),
      printTime: +list.reduce((s, p) => s + num(p && p.printTime, 0), 0).toFixed(1),
    };
  }

  /** The product's components for `made` assembled pieces, and what they cost. */
  function componentFields(product, made, consumables) {
    const components = (Array.isArray(product.components) ? product.components : [])
      .filter((c) => c && c.consumableId).map((c) => Object.assign({}, c));
    const perOne = num(product.assemblyQty, 0) > 0 ? num(product.assemblyQty, 1) : 1;
    const assemblyQty = perOne * Math.max(1, count(made));
    const out = { components, assemblyQty };
    const N = sibling('KhaytOrderNew', './order-new.js');
    if (components.length && N && typeof N.componentsCost === 'function') {
      try {
        const cost = N.componentsCost(components, assemblyQty, consumables);
        if (cost > 0) out.componentsCost = +cost.toFixed(2);
      } catch (e) { /* no calculator here: the components still travel */ }
    }
    return out;
  }

  /**
   * The lines of a `lib/shelf-sale.js` reading as the job keeps them, and the
   * notes for the ones that matched nothing.
   */
  function linesOf(reading) {
    const storeLines = [];
    const notes = [];
    for (const line of (reading && Array.isArray(reading.lines)) ? reading.lines : []) {
      const row = {
        name: str(line.name),
        qty: Math.max(1, count(line.qty)),
        productId: line.productId ? str(line.productId) : null,
        matchedBy: line.productId ? (line.matchedBy || 'name') : null,
      };
      if (line.sku) row.sku = str(line.sku);
      storeLines.push(row);
      if (!row.productId) notes.push(unmatchedNote(row));
    }
    return { storeLines, notes };
  }

  /**
   * What a reading of an order becomes on its job.
   *
   * `reading` is `KhaytShelfSale.readLines`' answer, taken against the shelf
   * BEFORE this order came off it. Each matched line prints what the shelf
   * does not cover (`toPrint`); an order the shelf covers whole keeps parts for
   * every piece, because that job is recorded finished and its parts are what
   * the sale cost — the Mac's cloud-queue path (`printOnly`) does the same.
   *
   * `productId` (and the product's components) only when every matched line is
   * ONE product: a basket of two things is not either of them.
   */
  function build(reading, book, idBase) {
    const b = book || {};
    const byId = new Map((Array.isArray(b.products) ? b.products : [])
      .filter((p) => p && p.id).map((p) => [str(p.id), p]));
    const { storeLines, notes } = linesOf(reading);
    const all = !!(reading && reading.allFromShelf);
    const lines = (reading && Array.isArray(reading.lines)) ? reading.lines : [];
    const parts = [];
    let labourCost = 0, packagingCost = 0;
    const made = new Map();
    lines.forEach((line, i) => {
      const product = line.productId ? byId.get(str(line.productId)) : null;
      if (!product) {
        // An id the reading trusted but this book has not got: unmatched.
        if (storeLines[i].productId) {
          storeLines[i].productId = null;
          storeLines[i].matchedBy = null;
          notes.push(unmatchedNote(storeLines[i]));
        }
        return;
      }
      const units = all ? count(line.qty) : count(line.toPrint);
      made.set(str(product.id), (made.get(str(product.id)) || 0) + units);
      if (units > 0) {
        const one = productLine(product, units, b, `${idBase}-L${i + 1}`);
        parts.push(...one.parts);
        labourCost += one.labourCost; packagingCost += one.packagingCost;
      }
    });
    const out = { storeLines, notes, parts, productId: null };
    // A product's labour and packaging once per line, on the job (absent when 0).
    if (labourCost > 0) out.labourCost = +labourCost.toFixed(4);
    if (packagingCost > 0) out.packagingCost = +packagingCost.toFixed(4);
    if (made.size === 1) {
      const [id, units] = [...made][0];
      out.productId = id;
      Object.assign(out, componentFields(byId.get(id), units, b.consumables));
    }
    return out;
  }

  /** The order with `build`'s answer on it. Nothing changes for an empty basket. */
  function apply(order, job) {
    if (!job || !job.storeLines.length) return order;
    const next = Object.assign({}, order, { storeLines: job.storeLines });
    if (job.parts.length) {
      next.parts = job.parts;
      Object.assign(next, summary(job.parts));
    }
    // The rebuild's once-costs replace the order's: a 0 (or none) means the
    // job carries none now, so the key goes rather than a stale figure staying
    // (a job that once had a product's labour, rebuilt from one without rates).
    for (const key of ['labourCost', 'packagingCost']) {
      if (job[key] > 0) next[key] = job[key];
      else delete next[key];
    }
    if (job.productId) {
      next.productId = job.productId;
      next.components = job.components;
      next.assemblyQty = job.assemblyQty;
      if (job.componentsCost > 0) next.componentsCost = job.componentsCost;
    }
    if (job.notes.length) {
      next.notes = [str(order.notes)].concat(job.notes).filter(Boolean).join('\n');
    }
    return next;
  }

  /**
   * The shop picked the product for a line nothing matched.
   *
   * Returns the order with that line placed, its parts added (for every piece
   * the line asked for — the shelf was read when the order arrived, and is not
   * read again here), the "Not matched" note for it removed, and `productId`
   * set when every placed line is now that one product. `book` is
   * `{ settings, inventory, consumables }`, for the parts' cost. Returns null when
   * there is nothing to do: no such line, a line already placed, no product.
   */
  function assignLine(order, index, product, book) {
    const o = order && typeof order === 'object' ? order : null;
    const lines = o && Array.isArray(o.storeLines) ? o.storeLines : [];
    const line = lines[index];
    if (!line || line.productId || !product || !product.id) return null;
    const next = Object.assign({}, o);
    next.storeLines = lines.map((l, i) => (i === index
      ? Object.assign({}, l, { productId: str(product.id), matchedBy: 'shop' }) : l));
    delete next.storeLines[index].unpriced;   // its parts say what is missing now, by their own names
    const placedLine = productLine(product, Math.max(1, count(line.qty)), book, `${str(o.id)}-L${index + 1}`);
    const added = placedLine.parts;
    // Its once-costs join the job's (lib/order-money.js jobFixedCost).
    if (placedLine.labourCost > 0) next.labourCost = +((+o.labourCost || 0) + placedLine.labourCost).toFixed(4);
    if (placedLine.packagingCost > 0) next.packagingCost = +((+o.packagingCost || 0) + placedLine.packagingCost).toFixed(4);
    // The Mac's cloud queue keeps an unmatched line as a bare part named after
    // it (no weight, no spool, no model). Placed now, that stand-in is replaced
    // rather than printed beside the real parts.
    const had = (Array.isArray(o.parts) ? o.parts : []).slice();
    const standIn = had.findIndex((p) => p && str(p.name) === str(line.name)
      && !(num(p.printWeight, 0) > 0) && !p.filamentId && !p.printFileId);
    if (standIn >= 0) had.splice(standIn, 1);
    next.parts = had.concat(added);
    Object.assign(next, summary(next.parts));
    const note = unmatchedNote(line);
    const kept = str(o.notes).split('\n');
    const at = kept.indexOf(note);
    if (at >= 0) kept.splice(at, 1);
    next.notes = kept.join('\n');
    const placed = new Set(next.storeLines.filter((l) => l.productId).map((l) => l.productId));
    if (placed.size === 1) {
      const units = next.storeLines.filter((l) => l.productId === str(product.id))
        .reduce((s, l) => s + Math.max(1, count(l.qty)), 0);
      if (!o.productId) {
        next.productId = str(product.id);
        Object.assign(next, componentFields(product, units, (book || {}).consumables));
      }
    } else if (placed.size > 1 && o.productId) {
      // Two products now: the job is not one of them. Its components stay —
      // they are still things the first product needs.
      next.productId = null;
    }
    return next;
  }

  /**
   * The price of a job whose customer paid `total`, tax and shipping in it. A shop that adds tax on top
   * keeps its price without tax: 115 taken as it stood was billed at 132.25. In every other shop the price
   * is what was paid. The PAYMENT stays whole (lib/webstore-order.js paidTotal). Not every total can be
   * reached by a price: then the bill is the nearest below, never one the customer still owes.
   *
   * At the places of `code`, the order's currency (the shop's when not given), and never fewer than two: a
   * dinar price worked to two was billed up to 0.019 under what was paid. The bill is asked of orderGrossRaw,
   * the one the payment is held to, so this follows it when a bill with tax on top gets three decimals too;
   * until then it has two, and a dinar bill can be up to 0.009 under.
   *
   * `whole`: `total` is what the store received, already at its currency's decimals (receivedInFull), and is
   * the price as it stands: a dinar order of 12.345 is a job of 12.345, not 12.35 with 0.005 owed.
   */
  function priceOfPaid(total, settings, whole, code) {
    const T = sibling('KhaytTax', './tax.js');
    const C = sibling('KhaytCurrencies', './currencies.js'), M = sibling('KhaytOrderMoney', './order-money.js');
    const currency = str(code) || shopCode(settings);
    const d = Math.max(2, C ? C.minorDigits(currency) : 2), unit = Math.pow(10, d);
    const paid = whole ? num(total, 0) : +num(total, 0).toFixed(d);
    const profile = T && settings ? T.profileFromSettings(settings) : null;
    if (!profile || profile.mode !== 'exclusive' || !profile.rates.length || !(paid > 0)) return paid;
    const bill = (price) => (M ? M.orderGrossRaw({ price, currency }, { settings, clients: [] }) : T.computeTax(price, profile).total);
    let steps = Math.round((paid / T.grossFactor(profile.rates) + Number.EPSILON) * unit);
    for (let i = 0; i < 12 && steps > 0 && bill(steps / unit) > paid; i += 1) steps -= 1;
    return steps / unit;
  }

  /**
   * A PAID STORE ORDER IS A JOB (Dev Hub, Dec 24): the customer has bought it, so there is no quote to answer.
   * Moves `order` from quote to pending, in place; true when it did. Called once its payment is on it: by the
   * import (when KhaytWebstoreOrder.comesInAsJob) and when the shop records what was paid at the store. One
   * still waiting for its amount or its price stays a quote. The host then gives it its invoice number
   * (KhaytOrderNew.invoiceNumberOwed says yes), BEFORE anything goes to the accounts.
   * `at`: ISO time; `today`: the local day; `computer`: this computer's id, when known. Without a number it is
   * MARKED as waiting for one in the same write (KhaytOrderNew.markNumberPending), so a save that fails or a
   * quit before the number is given never leaves it without. test/fixtures/store-paid-job-vectors.json.
   */
  function fileAsJob(order, at, today, computer) {
    const N = sibling('KhaytOrderNew', './order-new.js');
    const P = sibling('KhaytOrderPayment', './order-payment.js');
    const F = sibling('KhaytPartFromPrintFile', './part-from-print-file.js');
    if (!order || order.status !== 'quote' || order.voidedAt || order.creditedAt) return false;
    if (order.storePaidUnknown || (P && (P.storePaidWaits(order) || P.storeAsksFirst(order)))) return false;
    if (F && F.priceNeeded(order)) return false;
    order.status = 'pending';
    order.quoteAcceptedAt = today;
    const h = (Array.isArray(order.statusHistory) ? order.statusHistory : []).concat({ status: 'pending', at });
    order.statusHistory = h.length > 200 ? h.slice(-200) : h;
    if (N && !order.invoiceNumber && !order.invoiceNum) N.markNumberPending(order, at, computer);
    return true;
  }

  /** A store sells in the shop's currency; its order's lines are read without prices when it says another. */
  const shopCode = (settings) => str((settings || {}).currency).toUpperCase() || 'SAR';
  function shopLines(W, reading, payload, settings) {
    const lines = (reading && Array.isArray(reading.lines)) ? reading.lines : [];
    if (!W || !W.paidInAnother(payload, shopCode(settings))) return lines;
    return lines.map((l) => { if (!l || typeof l !== 'object') return l; const { unitPrice: _, ...rest } = l; return rest; });
  }

  /** `paidTotal`, unless only part of the order was paid or money went back: what is left is not its price. */
  const wholeTotal = (W, payload) => (W && W.storeState(payload)
    ? NaN : num((payload || {}).paidTotal, NaN));

  /**
   * What the customer paid for this order, or null when the order carried no
   * price — `lib/webstore-order.js linePrices`, the rule the Mac's cloud queue
   * prices with (`onlinePricing`): each line at its own `unitPrice` when it
   * came with one, else the product's catalogue price; and when no line
   * carried a price, the payload's `paidTotal` if there is one. Null means the
   * caller falls back to costing the job (cost plus margin).
   *
   * Tax: a line's `unitPrice` is the catalogue's price, which is what the
   * book's `price` holds (pre-tax on a shop that adds tax on top), so it is
   * taken as it stands — the same as the Mac. A webhook order's lines are not
   * priced here: its price is the platform's own total (`storefront-webhook`, by priceOfPaid).
   */
  function orderPrice(reading, payload, book) {
    const W = sibling('KhaytWebstoreOrder', './webstore-order.js');
    const b = book || {};
    const got = W ? W.receivedInFull(payload, shopCode(b.settings)) : null;
    if (got !== null) return priceOfPaid(got, b.settings, true);
    const lines = shopLines(W, reading, payload, b.settings);
    const anyPaid = lines.some((l) => l && typeof l.unitPrice === 'number');
    if (W && typeof W.linePrices === 'function' && anyPaid) {
      const r = W.linePrices(lines.map((l) => ({
        qty: l.qty, productId: l.productId || null,
        ...(typeof l.unitPrice === 'number' ? { unitPrice: l.unitPrice } : {}),
      })), { products: b.products || [], settings: b.settings || {} });
      if (r.priced) return r.total;
    }
    const said = wholeTotal(W, payload);
    return Number.isFinite(said) && said >= 0 ? priceOfPaid(said, b.settings) : null;
  }

  /**
   * What this order is asked for, WHOLE or not at all: `{ price, unpriced }`.
   *
   * A basket was priced at whatever could be priced: an unmatched line, or a product with neither a price
   * nor figures, was sold inside the other lines' total, or at 0 (Dev Hub, Dec 24). And the cost it fell
   * back to was only that of the pieces still to print, without the labour a product carries once.
   *
   * What the store received for an order paid in full comes first (KhaytWebstoreOrder.receivedInFull): a
   * store discount or shipping is in it, so the job owes nothing. A price in another currency isn't read.
   *
   * Then, in order: every line at its price (its own, else its product's published or typed one); else the
   * order's own `paidTotal`, without the tax a shop adds on top (priceOfPaid); else each line without a price at its product's cost for EVERY piece, labour,
   * packaging and components in it, through `priceOf(cost)` (the host's margin). A line nothing can price
   * (no product, or a part with neither weight nor print time, printed or not, or with no price for its filament) leaves `price` null, and `unpriced`
   * holds the places of those lines.
   */
  function askingPrice(reading, payload, book, priceOf) {
    const W = sibling('KhaytWebstoreOrder', './webstore-order.js');
    const F = sibling('KhaytPartFromPrintFile', './part-from-print-file.js');
    const M = sibling('KhaytOrderMoney', './order-money.js');
    const b = book || {};
    const got = W.receivedInFull(payload, shopCode(b.settings));
    if (got !== null) return { price: priceOfPaid(got, b.settings, true), unpriced: [] };
    const lines = shopLines(W, reading, payload, b.settings);
    const said = wholeTotal(W, payload);
    // A total of 0 is "paid 0" only on an order that says it is paid; else nobody has said what it costs.
    const paid = said > 0 || (said === 0 && W.paidState(payload) === 'paid') ? priceOfPaid(said, b.settings) : null;
    const anyPaid = lines.some((l) => l && typeof l.unitPrice === 'number');
    if (!anyPaid && paid !== null) return { price: paid, unpriced: [] };
    const rows = W.linePrices(lines.map((l) => ({
      qty: l.qty, productId: l.productId || null,
      ...(typeof l.unitPrice === 'number' ? { unitPrice: l.unitPrice } : {}),
    })), { products: b.products || [], settings: b.settings || {} }).lines;
    if (paid !== null && rows.some((r) => r.unit === null)) return { price: paid, unpriced: [] };
    const unpriced = [];
    let total = 0;
    rows.forEach((row, i) => {
      if (row.unit !== null) { total += row.total; return; }
      const job = build({ lines: [lines[i]], allFromShelf: true }, b, 'ASK');
      const bare = !job.parts.length || (F && F.bareMarked(job.parts).some((x) => x && (x.uncosted || F.figures(x) === 'service')));
      const cost = bare ? 0 : M.jobCost(job);
      const price = cost > 0 && typeof priceOf === 'function' ? num(priceOf(cost), 0) : 0;
      if (price > 0) total += price; else unpriced.push(i);
    });
    return rows.length && !unpriced.length ? { price: +total.toFixed(2), unpriced } : { price: null, unpriced };
  }

  /** The lines on a job that still want a product. */
  function unmatched(order) {
    const lines = order && Array.isArray(order.storeLines) ? order.storeLines : [];
    return lines.map((l, index) => ({ index, line: l })).filter((x) => x.line && !x.line.productId);
  }

  /**
   * A Salla or Zid order from before Dec 2026, priced at the platform's total, which has the tax in it, in
   * a shop that adds tax on top: `{ platform, reported, billed, over, invoiced }`, or null. It MAY be
   * billed too high, so it is only said, and nothing is changed. `reported` is the price it came in with
   * (before the first change of price in its history); an order recorded since says it in `platformTotal`
   * and is never listed. A split job is billed on its parts, and credit notes come off what is billed.
   * Until `overChecked`. `ctx` = { settings, clients, orders }. test/fixtures/store-billed-over-vectors.json.
   */
  function billedOver(order, ctx) {
    const o = order || {};
    if (!['salla', 'zid'].includes(o.source) || o.platformTotal != null || o.storeTotalCheckedAt) return null;
    if (o.voidedAt || o.status === 'cancelled' || o.nonBusiness === true) return null;
    const M = sibling('KhaytOrderMoney', './order-money.js'), T = sibling('KhaytTax', './tax.js');
    const N = sibling('KhaytOrderNew', './order-new.js');
    const c = ctx || {}, settings = c.settings || {};
    const history = Array.isArray(o.editHistory) ? o.editHistory : [];
    if (history.length >= 100) return null;   // lib/order-edit.js keeps the last 100: the first price is gone
    const first = history.find((e) => e && e.fields && e.fields.price);
    const reported = num(first ? first.fields.price.from : o.price, 0);
    if (!(reported > 0)) return null;
    let jobs = [o];
    if (o.status === 'split') {
      const ids = Array.isArray(o.splitInto) ? o.splitInto : [];
      jobs = (Array.isArray(c.orders) ? c.orders : []).filter((x) => x && ids.includes(x.id));
      if (!ids.length || jobs.length !== ids.length) return null;
      jobs = jobs.filter((x) => !x.voidedAt && x.status !== 'cancelled');
    }
    const onTop = (x) => {
      const p = T.issuedProfile(x.invoiceTax) || T.profileFromSettings(settings);
      return !!p && p.mode === 'exclusive' && p.rates.length > 0;
    };
    if (!jobs.some(onTop)) return null;
    const billed = +jobs.reduce((sum, x) => sum + M.orderGrossRaw(x, { settings, clients: c.clients })
      - (Array.isArray(x.creditNotes) ? x.creditNotes : []).reduce((s, n) => s + num(n && n.amount, 0), 0), 0).toFixed(2);
    const over = +(billed - reported).toFixed(2);
    if (over < 0.02) return null;   // a price of two decimals can miss the total by a cent
    return { platform: o.source, reported, billed, over, invoiced: jobs.some((x) => N.wasIssued(x, settings)) };
  }

  /** "I've checked it": billedOver never lists the job again. Nothing else changes. */
  function overChecked(order, now) {
    if (!order || order.storeTotalCheckedAt) return { repeat: true, effects: [] };
    order.storeTotalCheckedAt = now || null;
    return { ok: true, effects: [{ type: 'save' }, { type: 'render' }] };
  }

  const api = { NOT_MATCHED, billedOver, overChecked, unmatchedNote, productLine, productParts, summary, linesOf, build, apply, assignLine, unmatched, orderPrice, askingPrice, priceOfPaid, fileAsJob };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytStoreOrderJob = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
