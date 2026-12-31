'use strict';
/**
 * Fill a part in from the print file it will be printed from.
 *
 * A catalog part was created with `printWeight: 0, printTime: 0` and the shop
 * typed both in by hand — while the print library sat beside it holding exactly
 * those numbers, parsed out of the g-code at import.
 *
 * The order editor is only half a step ahead: it has a print-file picker, and
 * picking a file fills in THE FILENAME and nothing else:
 *
 *     if (rec && ref && !ref.value) ref.value = rec.originalName || rec.name;
 *
 * Weight, time, material, layer height and nozzle were all sitting in the record
 * and none of them moved.
 *
 * ── Two sources, and they answer different questions ────────────────────────
 * `parsed` is what the SLICER said: print time and filament grams for that
 * exact g-code. It is the authority on the numbers, and it is empty for any file
 * the library only has metadata about — a record made from a printer's own
 * history has no file on disk to parse, which is a legitimate state and not a
 * failure.
 *
 * `setups[]` is what the SHOP found: which machine, which material, which layer
 * height, and how many of those runs came out. It is the authority on how the
 * file is actually printed, and it exists for files with no g-code at all.
 *
 * So this reads both and says WHERE EACH FIELD CAME FROM, because a weight from
 * the slicer and a weight somebody typed are not the same claim, and a shop
 * pricing a job deserves to know which it has.
 *
 * Pure: no DOM, no fs, no Electron.
 */
(function (global) {

  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  /**
   * How many files a print is made of, when its figures can't be used: 0 for
   * one file or none, else the number of files.
   *
   * `parsed` and `colors[].grams` are read from the FIRST file alone, and the
   * others keep no figures. So a figure in twelve pieces was priced, weighed and
   * timed as its head, and called complete (since 3.7.0, found Dec 23 2026).
   * Until every file has figures of its own, the whole is NOT KNOWN.
   *
   * Every reader of a model's weight or time asks this first. It counts as
   * lib/print-file-parts.js partsOf does, and stands here because the Mac runs
   * this file and not that one. Vectors: test/fixtures/several-files-vectors.json.
   */
  function severalFiles(rec) {
    const isFile = (f) => !!(f && typeof f === 'object' && f.filename);
    const files = (rec && Array.isArray(rec.files) ? rec.files : []).filter(isFile);
    const first = rec && isFile(rec.sourceFile) && !files.some((f) => String(f.filename) === String(rec.sourceFile.filename));
    const n = files.length + (first ? 1 : 0);
    return n > 1 ? n : 0;
  }

  /**
   * @param {object} rec     a print-file record
   * @param {string} setupId which of its setups to prefer, if any
   * @returns {{fields: object, from: object, missing: string[], setup: object|null, files: number}}
   *   `fields` is a patch to merge onto a part — only keys with a real value.
   *   `from` maps each field to 'slicer' or 'setup', so the UI can say so.
   *   `missing` names what could not be filled, so the UI can say THAT too
   *   rather than silently leaving zeros the shop believes were filled in.
   *   `files` is severalFiles(rec): above 0, weight and time are missing for
   *   that reason, and `describe` says so.
   */
  function partPatch(rec, setupId) {
    const fields = {};
    const from = {};
    const missing = [];
    if (!rec) return { fields, from, missing: ['printWeight', 'printTime', 'material'], setup: null, files: 0 };

    // ── FIGURES FROM OLDER BYTES ARE NOT FIGURES ──────────────────────────
    //
    // `figuresStaleFor` (written by the Mac when another Mac's new version
    // of the file arrives through the vault) says the slicer's time and
    // weight on this record were measured from the PREVIOUS bytes. Priced as
    // if sliced, a model twice the weight quoted at the old grams, labelled
    // exact (beta.8 review M1). So they are missing here, as for a file never
    // sliced: an estimate fills them, and says so.
    const stale = !!(rec.figuresStaleFor && String(rec.figuresStaleFor).trim());
    const files = severalFiles(rec);
    const parsed = stale || files ? {} : (rec.parsed || {});
    const setups = Array.isArray(rec.setups) ? rec.setups : [];
    // The named setup, else the one the shop has had most success with, else the
    // first. "Most ok runs" beats "most recent": a setup that worked eleven
    // times is a better default than one tried once yesterday.
    const setup = (setupId && setups.find((s) => s.id === setupId))
      || [...setups].sort((a, b) => (b.ok || 0) - (a.ok || 0))[0]
      || null;

    // ── A MULTI-COLOUR FILE WEIGHS WHAT ITS COLOURS WEIGH ─────────────────
    //
    // `parsed.filamentGrams` is the single figure a one-material slice
    // reports. A toolchanger does not produce one: the U1, the XL and an AMS
    // slice write a weight PER FILAMENT, which the library keeps as
    // `colors[].grams` and leaves `parsed` empty.
    //
    // So the rule reported "no weight" for every multi-colour file, and a
    // product made from one came out costing nothing. Measured on the shop's
    // own library, 2026-09-16: of 152 files, three carried a weight and ALL
    // THREE carried it this way — the single-figure branch had never once
    // matched there, and a 57.18 g dragon read as zero.
    //
    // The sum is the slicer's own arithmetic, not an estimate, so it is
    // labelled `slicer` exactly as the single figure is.
    const colourGrams = (stale || files ? [] : Array.isArray(rec.colors) ? rec.colors : [])
      .reduce((sum, c) => sum + Math.max(0, num(c && c.grams) || 0), 0);
    const grams = num(parsed.filamentGrams) || (colourGrams > 0 ? colourGrams : null);
    if (grams) { fields.printWeight = grams; from.printWeight = 'slicer'; }
    else missing.push('printWeight');

    // parsed keeps MINUTES; a part keeps HOURS. Getting this wrong by a factor
    // of sixty would not look like an error, it would look like a very fast
    // printer — so the conversion lives here, once, next to the field it feeds.
    const mins = num(parsed.printTimeMins);
    if (mins) { fields.printTime = Math.round((mins / 60) * 10000) / 10000; from.printTime = 'slicer'; }
    else missing.push('printTime');

    // Material: the setup knows what the shop actually ran, the slicer knows
    // what the file was sliced for, and the record's own field is the fallback.
    const material = (setup && setup.material) || parsed.filamentType
      || ((stale || files) && rec.parsed && rec.parsed.filamentType) || rec.material || '';
    if (material) {
      fields.material = material;
      from.material = (setup && setup.material) ? 'setup' : 'slicer';
    } else missing.push('material');

    if (setup) {
      const lh = num(setup.layerHeightMm);
      if (lh) { fields.layerHeight = lh; from.layerHeight = 'setup'; }
      if (setup.colour) { fields.colour = setup.colour; from.colour = 'setup'; }
      if (setup.machineId) { fields.machineId = setup.machineId; from.machineId = 'setup'; }
    }

    // Always, so the part and the file stay joined and a re-slice can be
    // followed back to the listing it feeds.
    fields.printFileId = rec.id;
    if (setup) fields.setupId = setup.id;
    if (!fields.fileRef) fields.fileRef = rec.originalName || rec.name || '';

    // The bought-in pieces one print of this model uses (magnets, inserts):
    // the file's "Consumables per print", carried onto the part so a product
    // and the job made from it cost and deduct them (#1743).
    if (Array.isArray(rec.consumables) && rec.consumables.length) {
      fields.consumables = rec.consumables.filter((c) => c && c.consumableId).map((c) => ({ ...c }));
    }

    return { fields, from, missing, setup, stale, files };
  }

  /**
   * A one-line summary of what a fill actually did, for the shop to read.
   * Deliberately says what was NOT filled: a silent partial fill leaves zeros
   * that look typed.
   */
  function describe(patch, t) {
    const tr = typeof t === 'function' ? t : () => '';
    if (!patch) return '';
    if (patch.files) {
      return tr('pf.several_files', { n: String(patch.files) })
        || `This print has ${patch.files} files, and Khayt can't add them up yet. Enter the weight and time for all of them.`;
    }
    const got = Object.keys(patch.from || {}).length;
    if (!got) {
      return tr('pf.fill_none')
        || 'That file has no slicer data and no recorded setup — nothing to fill in yet.';
    }
    const parts = [];
    if (patch.from.printWeight === 'slicer' || patch.from.printTime === 'slicer') {
      parts.push(tr('pf.fill_slicer') || 'weight and time from the slicer');
    }
    if (patch.setup) {
      parts.push((tr('pf.fill_setup') || 'material and layer height from the setup')
        + (patch.setup.name ? ` "${patch.setup.name}"` : ''));
    }
    let s = (tr('pf.filled') || 'Filled in') + ' ' + parts.join(', ');
    if (patch.missing && patch.missing.length) {
      s += ' — ' + (tr('pf.fill_missing') || 'still needs') + ': ' + patch.missing.join(', ');
    }
    return s;
  }

  /**
   * Apply a patch to a part WITHOUT overwriting anything already filled in.
   *
   * Linking a print file used to record the link and nothing else: the weight
   * and the time sat at zero until the shop noticed a separate "fill" button and
   * pressed it. The numbers were one click away and looked like numbers somebody
   * had entered, which is the worst of both.
   *
   * Filling only the EMPTY fields is the same rule the nozzle threshold settled
   * on: suggest, never rewrite. A shop that weighed the part itself and typed
   * 41.5 keeps 41.5 when it links the file the part is printed from — the slicer
   * is an estimate and the scale is not.
   *
   * @returns {{applied: string[], kept: string[]}} what was filled, and what was
   *          left alone because it already had a value.
   */
  function autoFill(part, patch) {
    const out = { applied: [], kept: [] };
    if (!part || !patch || !patch.fields) return out;
    for (const [key, value] of Object.entries(patch.fields)) {
      const cur = part[key];
      // 0 and '' are "not filled in yet" for every field this touches: a part
      // that weighs nothing or takes no time is not a part.
      const empty = cur === undefined || cur === null || cur === '' || cur === 0
        || (Array.isArray(cur) && cur.length === 0);
      if (empty) { part[key] = value; out.applied.push(key); }
      else if (cur !== value) out.kept.push(key);
    }
    return out;
  }

  /**
   * ── DOES A PART HAVE ANYTHING TO PRICE IT FROM? ────────────────────────
   *
   * A part with no weight and no print time is still costed: at the shop's
   * labour alone. Measured with the default rates: cost 74.25, price 111.38 at a
   * 50% markup, with no material and no machine time in it. It looks like a real
   * price. And a job whose parts carry no cost at all was "recalculated" from 120
   * to 0. "Missing" and "really 0" are told apart HERE, once, for Recalculate,
   * Duplicate, the product editor and the storefront (Dev Hub, Dec 23).
   * Vectors: test/fixtures/part-figures-vectors.json, for the Swift port too.
   */
  const partFigures = (() => {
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

    /** Is there a weight or a print time to work a cost out from? */
    const measured = (part) => ['full', 'no_time', 'no_weight'].includes(figures(part));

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
     * Would a cost worked out for this part leave its material out? `p` as saved, `costed` as costed again.
     * A weight without a price for its filament (a saved 0 is one; the book's counts, print-rates forCopy),
     * or a print time alone on a part that says no rate either: filling its rates in would price it
     * without a material nobody knows.
     */
    function materialUnknown(p, costed) {
      if (above0(p.printWeight) || above0(p.supportWeight)) return real(p.spoolCost) === null && !above0(isObj(costed) ? costed.spoolCost : null);
      return figures(p) === 'no_weight' && !RATES.some((k) => k !== 'spoolCost' && real(p[k]) !== null);
    }

    /**
     * The same question for a COPY, whose parts are costed again (`costedParts`,
     * lib/record-duplicate.js jobInput: one for each part record of the original,
     * in its order). The copy is PRICED from that fresh cost, so the fresh cost
     * decides, never the one the original was sold at: a part with 50 g, 3 h and
     * a stored cost of 20 but no price and no rates came out at 0, and turned 120 into 17.
     *   above 0   counts, except on a printed part with neither figure: that is
     *             labour alone, and counts only if the original was sold at a cost
     *             nor on one with a weight that says no price for its filament,
     *             whatever rates it has: no price without its material (Dev Hub, Dec 24)
     *   0         counts when the part says a rate it was worked out from, or
     *             was 0 in the original too; never on a printed part without figures
     */
    function judgedCopy(original, costedParts) {
      const o = isObj(original) ? original : {};
      const fresh = Array.isArray(costedParts) ? costedParts : [];
      let n = 0;
      const parts = (Array.isArray(o.parts) ? o.parts : []).map((p) => {
        if (!isObj(p)) return p;
        const f = fresh[n++];
        const cost = isObj(f) ? real(f.baseCost) : null;
        const bare = figures(p) === 'none';
        const noFilament = materialUnknown(p, f);
        const counts = cost > 0 ? (!bare || above0(p.baseCost)) && !noFilament
          : cost === 0 && !bare && (RATES.some((k) => real(p[k]) !== null) || real(p.baseCost) === 0);
        return Object.assign({}, p, { baseCost: counts ? cost : null });
      });
      return Object.assign({}, o, { parts });
    }
    const copyRefusal = (original, costedParts) => repriceRefusal(judgedCopy(original, costedParts));

    /**
     * The costed parts for a screen where they can still be completed: one the
     * refusal names carries no cost and is marked `uncosted`, the rest are as
     * they came. A finished job cannot be edited, so its copy is where the
     * figures or a price are typed (Dev Hub, Dec 24).
     */
    function copyMarked(original, costedParts) {
      const judged = judgedCopy(original, costedParts).parts.filter(isObj);
      return (Array.isArray(costedParts) ? costedParts : []).map((p, i) => {
        if (!judged[i] || !uncosted([judged[i]]).length) return p;
        const { baseCost, unitCost, ...rest } = p;
        return Object.assign(rest, { uncosted: true });
      });
    }

    /**
     * A PRODUCT's parts with a weight and no price saved for their filament (a saved 0 is one), by name:
     * what they cost isn't known, for the catalogue to say. An agreed price needs none.
     */
    const noMaterialPrice = (p) => !agreed(p) && (above0(p.printWeight) || above0(p.supportWeight)) && real(p.spoolCost) === null;
    const withoutMaterialPrice = (parts) => named(parts, noMaterialPrice);

    /**
     * Parts just costed from a PRODUCT, for a cart: a printed part with neither
     * figure was costed at labour alone, and one with a weight and no price for its
     * filament at everything but its material (Dev Hub, Dec 24), so it carries no
     * cost and is marked `uncosted`. An agreed price needs neither.
     */
    function bareMarked(parts) {
      return (Array.isArray(parts) ? parts : []).map((p) => {
        if (!isObj(p) || agreed(p) || (figures(p) !== 'none' && !noMaterialPrice(p))) return p;
        const { baseCost, unitCost, ...rest } = p;
        return Object.assign(rest, { uncosted: true });
      });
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

    /**
     * A JOB WHOSE PRICE NOBODY HAS SET: null, or { parts: [names without a cost] }.
     * A phone's job comes in with the price it gave; without one, and with a part
     * no cost can be made of, it was booked at 0, which reads as "free" (Dev Hub,
     * Dec 24). It now carries `priceToSet` until somebody types a price (0 is one,
     * lib/order-edit.js applyEdit) or it is priced from its parts. Until then no
     * invoice, link or quote goes out. A total above 0 typed in an app that doesn't
     * know the mark counts too, and so does one it worked out from the parts, once
     * every part has a cost (workedOutElsewhere).
     */
    function priceNeeded(order) {
      const o = isObj(order) ? order : {};
      if (o.priceToSet !== true || (o.priceSource === 'override' && above0(o.price))) return null;
      // A store order's lines nothing could price (lib/store-order-job.js askingPrice), as the shop knows them.
      const lines = (Array.isArray(o.storeLines) ? o.storeLines : []).filter((l) => isObj(l) && l.unpriced === true)
        .map((l) => String(l.name || '').trim()).filter(Boolean);
      const parts = lines.length ? lines : uncosted(o.parts);
      return !parts.length && workedOutElsewhere(o) ? null : { parts };
    }

    /**
     * A price an older version worked out from the job's parts, keeping the mark it doesn't know (Mac
     * 4.0.0-beta.49, desktop 4.17.1). Its edit history shows it: a price above 0 in one entry with the
     * parts, or with the markup (Recalculate), which this version never writes while the mark is on. An added charge or shipping raises the total too, and
     * leaves no such entry: that is still no price. The newest entry decides: worked out to 40 and then
     * back to 0, a charge added later is not a price. A history cut short loses its oldest entries, so
     * the job is asked about again.
     */
    function workedOutElsewhere(o) {
      if (!above0(o.price) || !Array.isArray(o.parts) || !o.parts.length) return false;
      const priced = (Array.isArray(o.editHistory) ? o.editHistory : [])
        .map((e) => (isObj(e) && isObj(e.fields) ? e.fields : {})).filter((f) => isObj(f.price));
      const above = (f) => !!f && above0(f.price.to);
      return above(priced[priced.length - 1]) && above(priced.filter((f) => isObj(f.parts) || isObj(f.marginPct)).pop());
    }

    /**
     * The price a device or a script sent with a new job: the number, or null for none. Text counts when it
     * is plainly a number ("40"). An empty or blank text, false, a list and any other text are no price, never
     * a 0: a form's empty field used to make a free job. A number no price can be (`canBePrice`) comes back
     * too, one past what a number holds as the largest there is; the caller refuses it or takes it as none.
     */
    function givenPrice(v) {
      const n = typeof v === 'number' ? v
        : typeof v === 'string' && /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v.trim()) ? Number(v) : NaN;
      if (Number.isNaN(n)) return null;
      return Math.max(-Number.MAX_VALUE, Math.min(Number.MAX_VALUE, n)) + 0;
    }

    /** From 0 to ten billion, the cloud's own limit for an amount due (lib/cloud-client.js): 1e308 was saved as Infinity. */
    const PRICE_MAX = 1e10;
    const canBePrice = (n) => typeof n === 'number' && n >= 0 && n <= PRICE_MAX;

    /**
     * A job that has just been made, and what the sender gave as its price (null = nothing): null when it
     * HAS a price, else the names of the parts without a cost ([] when it simply has none). No price
     * given and nothing worth one in it is "still to be set", never a job for free: a phone without its
     * own book sends a new job with no parts and an empty price box (Dev Hub, Dec 24). Shipping alone is
     * no price for the job. A typed 0, and a part agreed at 0, are; and so is what a discount took off
     * on purpose: `priceBeforeDiscount` (no shipping in it) says a price could be worked out.
     */
    function leftUnpriced(given, order) {
      if (given !== null && given !== undefined) return null;
      const o = isObj(order) ? order : {};
      const names = uncosted(o.parts);
      if (names.length) return names;
      if ((Array.isArray(o.parts) ? o.parts : []).some((p) => isObj(p) && agreed(p))) return null;
      if (real(o.discountPct) > 0 && real(o.priceBeforeDiscount) > 0) return null;
      return (real(o.price) || 0) - (real(o.shippingCost) || 0) > 0 ? null : [];
    }

    return { priceNeeded, givenPrice, canBePrice, PRICE_MAX, leftUnpriced, materialUnknown, withoutMaterialPrice, figures, measured, nameOf, uncosted, repriceRefusal, copyRefusal, copyMarked, bareMarked, missing, typedPrice, labourOnly, labourOnlyParts };
  })();

  const api = { partPatch, describe, autoFill, severalFiles };
  Object.assign(api, partFigures);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPartFromPrintFile = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
