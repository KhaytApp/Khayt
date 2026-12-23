'use strict';
/**
 * DOES A PART HAVE ANYTHING TO PRICE IT FROM?
 *
 * A part with no weight and no print time is still costed: at the shop's
 * labour alone. Measured with the default rates: cost 74.25, price 111.38 at a
 * 50% markup, with no material and no machine time in it. It looks like a real
 * price. And a job whose parts carry no cost at all was "recalculated" from 120
 * to 0. "Missing" and "really 0" are told apart HERE, once, for Recalculate,
 * Duplicate, the product editor and the storefront (Dev Hub, Dec 23). The Mac
 * and the phone run test/fixtures/part-figures-vectors.json.
 *
 * Pure: records in, words out.
 */
(function (global) {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  /** A real number: a blank, null, true or a word is not one ("" is 0 to `+`). */
  const real = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? (Number.isFinite(+v) ? +v : null) : null);
  const above0 = (v) => (real(v) || 0) > 0;
  const some = (v) => (typeof v === 'string' ? v.trim() !== '' : v !== undefined && v !== null);

  /** Agreed with the customer: 0 is an agreement too (lib/order-new.js isAgreed). */
  const agreed = (p) => { const v = real(p.agreedPrice); return v !== null && v >= 0; };

  /**
   * What the part says about its print:
   *   'full'       weight and time
   *   'no_time', 'no_weight'   one of them: some shops price by the other alone
   *   'none'       neither, though it is printed
   *   'service'    neither, and nothing says it is printed: no file, no filament
   */
  function figures(part) {
    const p = isObj(part) ? part : {};
    const w = above0(p.printWeight), h = above0(p.printTime);
    if (w && h) return 'full';
    if (w) return 'no_time';
    if (h) return 'no_weight';
    return ['printFileId', 'fileRef', 'filamentId', 'material'].some((k) => some(p[k])) ? 'none' : 'service';
  }

  /** A part's name for a sentence: its own, else its file's, else its place in the list. */
  function nameOf(part, i) {
    const p = isObj(part) ? part : {};
    return String(p.name || '').trim() || String(p.fileRef || '').trim() || `#${i + 1}`;
  }
  const named = (parts, test) => (Array.isArray(parts) ? parts : [])
    .map((p, i) => (isObj(p) && test(p) ? nameOf(p, i) : null)).filter(Boolean);

  /**
   * The job's parts that hold no cost a price can be made of. An agreed price
   * is one. A cost above 0 is one, whatever made it. A cost of 0 is one when
   * the part has figures (its rates came to 0) or is a service; on a printed
   * part with neither figure it is only the empty field. No cost written at
   * all never is: 0 was read for it.
   */
  function uncosted(parts) {
    return named(parts, (p) => {
      if (agreed(p)) return false;
      const cost = real(p.baseCost);
      return cost === null || cost < 0 || (cost === 0 && figures(p) === 'none');
    });
  }

  /**
   * May the job be priced again from what it holds?
   * null, or { reason: 'nothing_to_price' } (no part, no component: an extra
   * line is no proof of a price), or { reason: 'parts_uncosted', parts: [names] }.
   */
  function repriceRefusal(order) {
    const o = isObj(order) ? order : {};
    const parts = (Array.isArray(o.parts) ? o.parts : []).filter(isObj);
    const components = above0(o.componentsCost)
      || (Array.isArray(o.components) && o.components.some((c) => isObj(c) && c.consumableId && above0(c.qty)));
    if (!parts.length && !components) return { reason: 'nothing_to_price' };
    const names = uncosted(o.parts);
    return names.length ? { reason: 'parts_uncosted', parts: names } : null;
  }

  const RATES = ['spoolCost', 'wearRate', 'powerDraw', 'elecRate', 'laborRate'];

  /**
   * The same question for a COPY, whose parts are costed again (`costedParts`,
   * lib/record-duplicate.js jobInput, in the original's order). A cost worked
   * out now counts, except on a printed part with neither figure: that one is
   * labour alone, and counts only if the original was sold at a cost. A 0
   * worked out now counts when the part says a rate it was worked out from.
   */
  function copyRefusal(original, costedParts) {
    const o = isObj(original) ? original : {};
    const fresh = Array.isArray(costedParts) ? costedParts : [];
    const parts = (Array.isArray(o.parts) ? o.parts : []).filter(isObj)
      .map((p, i) => (figures(p) !== 'none' && isObj(fresh[i]) && (above0(fresh[i].baseCost) || (real(fresh[i].baseCost) === 0 && RATES.some((k) => real(p[k]) !== null))) ? Object.assign({}, p, { baseCost: fresh[i].baseCost }) : p));
    return repriceRefusal(Object.assign({}, o, { parts }));
  }

  /**
   * What is missing from a product's (or a job's) parts:
   * `none`: printed parts with neither figure, so a worked-out price is labour
   * alone; `one`: parts with only one of the two, worth a warning.
   * A part with an agreed price needs neither.
   */
  function missing(parts) {
    return {
      none: named(parts, (p) => !agreed(p) && figures(p) === 'none'),
      one: named(parts, (p) => !agreed(p) && ['no_time', 'no_weight'].includes(figures(p))),
    };
  }

  /** A price somebody typed on the product; 0 is a decision (lib/product-price.js finalPrice). */
  const typedPrice = (product) => { const v = real(isObj(product) ? product.priceOverride : null); return v !== null && v >= 0; };

  /** A product whose price was worked out from labour alone: nobody typed one, and a printed part has neither figure. */
  function labourOnly(product) {
    const p = isObj(product) ? product : {};
    return !typedPrice(p) && missing(p.parts).none.length > 0;
  }

  /**
   * The parts of a JOB whose cost is labour alone, for a warning; [] when its
   * price was typed. A part without any cost is not one: `uncosted` names it.
   */
  function labourOnlyParts(order) {
    const o = isObj(order) ? order : {};
    if (o.priceSource === 'override' || typedPrice(o)) return [];
    return named(o.parts, (p) => !agreed(p) && figures(p) === 'none' && above0(p.baseCost));
  }

  const api = { figures, nameOf, uncosted, repriceRefusal, copyRefusal, missing, typedPrice, labourOnly, labourOnlyParts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPartFigures = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
