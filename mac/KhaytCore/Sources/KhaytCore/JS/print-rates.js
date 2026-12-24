/**
 * The rates a print costs money at, when nobody has said otherwise.
 *
 * Wear, power, labour and the failure allowance are four of the six things
 * `computePartBaseCost` adds up, and a caller that omits them does not get an
 * error — it gets a price with material in it and nothing else. On a real
 * 272g / 14.9h job that is 20.40 where Khayt's own calculator says 109.40.
 *
 * These numbers are not invented here. They are the values
 * `renderer/index.html` has shipped in the calculator's form since the first
 * release, which is what every shop that has never touched those fields is
 * quoted at:
 *
 *     <input id="wearRate"    value="0.75">
 *     <input id="powerDraw"   value="150">
 *     <input id="elecRate"    value="0.18">
 *     <input id="prepTime"    value="0.25">
 *     <input id="postTime"    value="0.5">
 *     <input id="laborRate"   value="90">
 *     <input id="failureRate" value="10">
 *
 * `test/print-rates.test.js` reads those attributes out of the HTML and
 * requires them to match, so the two cannot drift apart quietly — which is the
 * only failure this module can have.
 */
(function (global) {
  'use strict';

  /** Khayt's own opening figures. Hours, watts, and money per hour or kWh. */
  const DEFAULTS = Object.freeze({
    wearRate: 0.75,      // machine wear, per print hour
    powerDraw: 150,      // watts while printing
    elecRate: 0.18,      // per kWh
    prepTime: 0.25,      // hours before the print
    postTime: 0.5,       // hours after it
    laborRate: 90,       // per hour
    failureRate: 10,     // % added to the whole base
  });

  /** lib/depreciation.js, by whichever route this host loads modules. Absent
   *  (a renderer page that does not load it) means no derived rate at all,
   *  which is the old behaviour. */
  const depreciation = () => {
    if (global.KhaytDepreciation) return global.KhaytDepreciation;
    if (typeof require === 'function') {
      try { return require('./depreciation.js'); } catch (e) { return null; }
    }
    return null;
  };

  /**
   * The most a kWh can cost, in the shop's own currency — one bound for every
   * reader of a shop tariff (settings-edit on the way in; `shopTariff` here,
   * `elecRateFor` in public-quote and the Mac's setup preset on the way out).
   *
   * Per kWh, not per dollar, so it has to fit the currency with the smallest
   * unit Khayt prices in (lib/currencies.js): IQD (~1,300 to the US dollar)
   * and NGN (~1,500). A grid tariff there is tens to a few hundred a kWh,
   * KRW ~100–300, and the dearest real case — diesel off-grid at about
   * US$1/kWh — is ~1,300–1,600 in IQD/NGN. 10,000 leaves ~6× headroom over
   * that while still catching a figure typed in the wrong unit (Wh, or the
   * whole bill). The old 0–100 stored a Korean or Nigerian shop's real 250 as
   * 100, without a word.
   *
   * A value ABOVE it is clamped to it, not ignored: the shop did say a price,
   * and a book holding one (written before this bound, or by hand) is costed
   * at the most this allows rather than falling back to 0.18.
   */
  const MAX_ELEC_RATE = 10000;
  /** The most a preset can say: the tariff's bound, the failure field's own 100, and a million for the rest. */
  const PRESET_MAX = { elecRate: MAX_ELEC_RATE, failureRate: 100 };

  /**
   * A number, or null for "not said". Blank — '' or only whitespace — is not
   * said: `+'  '` is 0 in JavaScript, which costed a preset whose tariff field
   * held a space at a FREE kWh, while public-quote's `elecRateFor` (rightly)
   * read the same space as nothing. Both read it as nothing now. Only a
   * number or a string can say a number (`+[]` and `+true` are not answers),
   * which is the same test `elecRateFor` applies.
   */
  const numeric = (v) => {
    if (typeof v === 'string') { if (v.trim() === '') return null; }
    else if (typeof v !== 'number') return null;   // null, undefined, true, [], {}
    return isFinite(+v) ? +v : null;
  };

  /**
   * The rates for one part, from the shop's own things.
   *
   * Order, and it matters:
   *
   *   1. Khayt's defaults, so nothing is ever silently zero.
   *   1b. The SHOP'S OWN TARIFF, `settings.elecRate` — what a kWh costs this
   *      shop, whichever printer and whichever preset. Before it existed a
   *      tariff could only be written on a preset, so every costing that had
   *      no preset (a failed print, power by machine) was charged Khayt's
   *      0.18. Absent, blank, negative or not a number is "not said", and the
   *      default stands — a book written before the key is costed exactly as
   *      it was. Above `MAX_ELEC_RATE` is clamped to it.
   *      Blank (whitespace too) is "not said" in the preset and machine
   *      steps below as well, so a blank field defers rather than costing 0.
   *   2. A saved printer preset, which is the shop writing down its own rates.
   *   3. The MACHINE the job is on, for the two things a machine knows about
   *      itself — its power draw and its wear rate. `applyMachineToCalculator`
   *      in renderer/build.js applies exactly these two, over everything else,
   *      and says why: "a machine carries the printer identity and the one
   *      printer-specific cost input it knows".
   *
   * Anything a caller has typed for this particular part wins over all of it,
   * which is the caller's business rather than this function's.
   *
   * @param {object} [opts]
   * @param {object} [opts.settings] the shop's settings (only `elecRate` is read)
   * @param {object} [opts.preset]   a row from `printers`
   * @param {object} [opts.machine]  a row from `machines`
   * @param {number} [opts.recentMonthlyHours]  what that machine has printed a
   *   month lately, for a straight-line machine's hourly figure
   */
  function ratesFor(opts) {
    const o = opts || {};
    const out = defaultsFor(o.settings);

    const preset = o.preset;
    if (preset && typeof preset === 'object') {
      for (const key of Object.keys(DEFAULTS)) {
        const v = numeric(preset[key]);
        if (v !== null && v >= 0) out[key] = Math.min(v, PRESET_MAX[key] || 1e6);
      }
    }

    const machine = o.machine;
    if (machine && typeof machine === 'object') {
      for (const key of ['powerDraw', 'wearRate']) {
        const v = numeric(machine[key]);
        if (v !== null) out[key] = v;
      }
      // 4. WHAT THE MACHINE COST, when the shop has said. A machine with a
      //    purchase price, an expected life and a residual value has a wear
      //    rate that is ARITHMETIC rather than a guess — lib/depreciation.js —
      //    and it replaces the flat figure. A machine without one, and every
      //    machine in a book written before the field existed, is costed
      //    exactly as it always was. A part's own wearRate still beats this,
      //    as it beats everything here (the caller's business, see above).
      //
      //    `recentMonthlyHours` is what the machine has actually printed a
      //    month lately; a straight-line machine needs its hours a month to
      //    turn a monthly amount into an hourly one.
      const D = depreciation();
      const derived = D ? D.hourlyRate(machine, { recentMonthlyHours: o.recentMonthlyHours }) : null;
      //
      //    ONLY A POSITIVE ONE. A residual equal to the price leaves nothing to
      //    depreciate and a derived rate of 0, which silently replaced the
      //    flat wear rate and quoted the machine's wear as free. Nothing to
      //    derive from is "no derived rate", and the flat figure stands.
      if (typeof derived === 'number' && derived > 0) out.wearRate = derived;
    }
    return out;
  }

  /**
   * The shop's tariff from its settings, or null when it has not said one.
   * Blank, negative, NaN, Infinity or not a number is "not said"; above
   * `MAX_ELEC_RATE` is clamped to it.
   */
  function shopTariff(settings) {
    if (!settings || typeof settings !== 'object') return null;
    const v = numeric(settings.elecRate);
    return v !== null && v >= 0 ? Math.min(v, MAX_ELEC_RATE) : null;
  }

  /**
   * Khayt's defaults with the shop's own tariff over them — what a part is
   * costed at before any preset or machine has a say. PURE: the settings are
   * the caller's, so each app passes its own and gets a fresh object back.
   *
   * @param {object} [settings] the shop's settings
   */
  function defaultsFor(settings) {
    const out = Object.assign({}, DEFAULTS);
    const tariff = shopTariff(settings);
    if (tariff !== null) out.elecRate = tariff;
    return out;
  }

  /**
   * A part with the rates it is COSTED at: `ratesFor(opts)` under it, and
   * every field the part carries over them. The one merge every costing of a
   * part goes through — the Mac's `costPart` (a job's part, typed or taken
   * from a product), the catalogue (`lib/product-pricing.js`) and the desktop's
   * job-from-product (`appendProductParts`) — so one part cannot cost one
   * figure in the catalogue and another in the job taken from it.
   *
   * For the seven rates, only a NUMBER the part says wins — zero included, and
   * a numeric string ("90", as the desktop form writes it). Absent, null,
   * blank, whitespace or not a number is "not said" and the rate stands: the
   * same `numeric` test a preset and a machine are read with above. A stored
   * `laborRate: null` used to beat the default and cost labour at nothing,
   * while the Mac's sheet (which reads null as a blank field) priced it at the
   * default — a preview the save then did not write.
   *
   * Every other field is the part's, as it was.
   *
   * @param {object} part
   * @param {object} [opts] as `ratesFor`
   */
  function withRates(part, opts) {
    const p = part && typeof part === 'object' ? part : {};
    const rates = ratesFor(opts);
    const out = Object.assign({}, rates, p);
    for (const key of Object.keys(DEFAULTS)) {
      const v = numeric(p[key]);
      out[key] = v !== null ? v : rates[key];
    }
    return out;
  }

  /**
   * A part TAKEN AGAIN (a copy, a reprint, an import), costed from its figures: `withRates`, so a
   * part saved before parts carried their rates is not priced on filament alone (5.20 for a job of
   * 105.58, Dec 24). What it says, a 0 included, stays. A part with neither weight nor print time is
   * left as it is: rates would make a labour-only cost of it, and it is NAMED instead
   * (lib/part-from-print-file.js copyRefusal). The caller keeps the result on the new job's part.
   *
   * `opts.preset`: the rates a new job in the calling app would get, when it has others than Khayt's
   * with the shop's tariff. This rule never picks one itself. `opts.inventory`: a part that says no
   * price for its filament gets the one its spool has in the book.
   */
  function forCopy(part, opts) {
    const p = part && typeof part === 'object' ? part : {};
    const said = (v) => (numeric(v) || 0) > 0;
    if (!said(p.printWeight) && !said(p.printTime)) return Object.assign({}, p);
    return Object.assign(withRates(p, opts), numeric(p.spoolCost) === null ? shelfPrice(p, opts) : {});
  }

  /** `{ spoolCost, spoolWeight }` from the part's spool in the book, as the job sheet reads it (without a tax the shop gets back), or {}. */
  function shelfPrice(part, opts) {
    const o = opts || {};
    if (Array.isArray(part.colours) && part.colours.length) return {};   // several spools blended: not one spool's price
    const spool = part.filamentId && Array.isArray(o.inventory) ? o.inventory.find((s) => s && s.id === part.filamentId) : null;
    return spool ? spoolPrice(spool, o.settings) : {};
  }

  /**
   * What choosing this spool writes on a part: `{ spoolCost, spoolWeight }`, or {} when the book has no price
   * for it. A 0 written there read as free filament, and the part was never named (Dev Hub, Dec 24).
   */
  function spoolPrice(spool, settings) {
    const req = (name, file) => global[name] || (typeof require === 'function' ? require(file) : null);
    const SE = req('KhaytSpoolEdit', './spool-edit.js'), T = req('KhaytTax', './tax.js');
    if (!SE) return {};
    const tax = T ? T.profileFromSettings(settings || {}) : null;
    const price = SE.netCost(spool, !!(tax && tax.rates && tax.rates.length));
    return price > 0 ? { spoolCost: price, spoolWeight: Math.max(1, +spool.spoolWeight || 1000) } : {};
  }

  /**
   * What one gram of a spool costs a job: `spoolPrice` over the spool's SIZE, 0 without a price. Every
   * gram beside a part's first colour is priced here (a second colour, the colour planner, an extra
   * material), as the first colour is: they were divided by what was LEFT on the spool, with the tax the
   * shop gets back still in, so 20 g off a spool with 50 g left cost 36.80 instead of 1.60.
   */
  function gramPrice(spool, settings) {
    const p = spoolPrice(spool, settings);
    return p.spoolCost > 0 ? p.spoolCost / p.spoolWeight : 0;
  }

  /**
   * The spools that leave these parts without a filament price, by name, each once: the part's own when the
   * part says no price, and each extra colour's (`colourLines` as the form holds them, else `colours`),
   * where the book has no price for the spool. For the message beside the parts' names.
   */
  function unpricedSpools(parts, opts) {
    const o = opts || {};
    const names = [];
    const add = (id) => {
      const s = id && Array.isArray(o.inventory) ? o.inventory.find((x) => x && x.id === id) : null;
      if (!s || spoolPrice(s, o.settings).spoolCost) return;
      const name = String(s.material || s.id);
      if (!names.includes(name)) names.push(name);
    };
    for (const p of Array.isArray(parts) ? parts : []) {
      if (!p || typeof p !== 'object') continue;
      if (numeric(p.spoolCost) === null) add(p.filamentId);
      const lines = Array.isArray(p.colourLines) && p.colourLines.length ? p.colourLines : p.colours;
      for (const l of Array.isArray(lines) ? lines : []) if (l && +l.grams > 0) add(l.filamentId);
    }
    return names;
  }

  const DAY = 86400000;
  /** When a preset was marked, in ms. Only the exact form `toISOString` writes. */
  const markedAt = (p) => {
    const v = p && typeof p === 'object' && p.id && typeof p.newJobsAt === 'string' ? p.newJobsAt : '';
    const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) ? Date.parse(v) : NaN;
    return Number.isFinite(at) && new Date(at).toISOString() === v ? at : null;
  };

  /**
   * THE PRESET NEW JOBS START WITH ("Use for new jobs", Figma 419:151): the row of `printers` to hand to
   * `ratesFor` as `preset`, or null for Khayt's defaults with the shop's tariff.
   *
   * The mark is `newJobsAt` (ISO time) on the preset itself, because settings don't sync and records do. Two
   * computers can each mark one before they meet, so the NEWEST mark counts; at the same moment, the smaller
   * id, so every computer picks the same one. Each computer then takes the other marks off (tidyNewJobs), so an
   * older one never comes back when the marked preset is deleted (Dev Hub, Dec 24). A mark dated in the future
   * counts like one made now, the newest there is: no clock is asked, so computers whose clocks differ agree.
   * test/fixtures/new-job-preset-vectors.json.
   */
  function newJobPreset(presets) {
    let best = null;
    for (const p of Array.isArray(presets) ? presets : []) {
      const at = markedAt(p);
      if (at === null) continue;
      if (!best || at > best.at || (at === best.at && String(p.id) < String(best.p.id))) best = { p, at };
    }
    return best ? best.p : null;
  }

  const rowsOf = (presets) => (Array.isArray(presets) ? presets : []).filter((p) => p && typeof p === 'object');
  const unmarked = (p) => { const { newJobsAt: _, ...rest } = p; return rest; };

  /**
   * Mark preset `id` for new jobs, or none (`id` null): the rows to save, changed copies only. Every other mark
   * goes. It is dated now, or just after the newest one there is (a day ahead at most), so a slow clock can't lose to it. [] when
   * nothing changes, or the preset isn't in the list. DELETING the marked preset: this with null, on the rest.
   */
  function markNewJobs(presets, id, now) {
    const rows = rowsOf(presets);
    if (id != null && !rows.some((p) => p.id === id)) return [];
    const marked = rows.filter((p) => 'newJobsAt' in p);
    const now0 = newJobPreset(rows);
    if (id != null && marked.length === 1 && now0 && now0.id === id) return [];
    const newest = Math.max(...marked.map(markedAt).filter((x) => x !== null), -Infinity);
    const at = new Date(Math.min(Math.max(now, newest + 1), now + DAY)).toISOString();
    return rows.filter((p) => (id != null && p.id === id) || 'newJobsAt' in p)
      .map((p) => (id != null && p.id === id ? Object.assign({}, p, { newJobsAt: at }) : unmarked(p)));
  }

  /** After a merge: the rows whose mark lost, without it. [] when there is at most one mark. */
  function tidyNewJobs(presets) {
    const best = newJobPreset(presets);
    return best ? rowsOf(presets).filter((p) => p !== best && 'newJobsAt' in p).map(unmarked) : [];
  }

  /** Is one of the seven rates not said on the part? */
  const missing = (part) => Object.keys(DEFAULTS).some((key) => numeric((part || {})[key]) === null);

  /**
   * A line for a new job's edit history: which parts were costed at today's rates because they said
   * none. For a job made where nobody sees the cart (a phone's import, a reprint without the window).
   */
  const filledEntry = (names, id, at) => ({ id: id || null, at, fields: { ratesFilled: { from: null, to: names.join(', ') } } });

  const api = { DEFAULTS, MAX_ELEC_RATE, ratesFor, defaultsFor, shopTariff, withRates, forCopy, spoolPrice, gramPrice, unpricedSpools, missing, filledEntry, newJobPreset, markNewJobs, tidyNewJobs };
  global.KhaytPrintRates = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);

(function (global) {
/**
 * WHAT A MONEY REPORT HAS TO SAY ABOUT ITS OWN FIGURES (Figma 426:151; Dev Hub, Dec 24).
 *
 *   estimated    a printed part saved without its rates costs filament alone, so the product looked
 *                more profitable than it is. It is costed with today's rates, and the figure is marked.
 *                A part whose filament price only the book knows gets that price, marked the same way.
 *                What isn't known stays as saved: a part whose filament has no price anywhere
 *                (lib/part-from-print-file.js materialUnknown), one with neither weight nor time, and one
 *                sold at an agreed price.
 *   unconverted  a job in another currency with no exchange rate, on the job or in Settings: its
 *                amount counts as if it were the shop's (lib/order-money.js convertToBase), and it is named.
 *   unpriced     a job whose price nobody has set (priceNeeded): left out of the totals, not counted as
 *                a sale at 0 with its full cost, and named.
 *
 * Nothing stored changes. One rule for break-even, profit by product, best use of the printer and profit
 * and loss, on the desktop. A rule in lib/ applies it only when its caller hands it `noteCtx` (this `ctx`):
 * an app that shows neither the sign nor the lines keeps the figures it had (Dev Hub, Dec 24). KhaytReportNotes, here because it is about parts saved without their rates: test/fixtures/report-notes-vectors.json.
 *
 * `ctx`: { settings, clients, inventory, preset, currencies }. `preset` is the one new jobs start with
 * (newJobPreset, above); `currencies` the codes the app knows.
 */
const reach = (name, file) => global[name]
  || (typeof require === 'function' ? (() => { try { return require(file); } catch (_) { return null; } })() : null);
const Rates = () => global.KhaytPrintRates;
const Figures = () => reach('KhaytPartFromPrintFile', './part-from-print-file.js');
const Money = () => reach('KhaytOrderMoney', './order-money.js');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const partsOf = (o) => (isObj(o) && Array.isArray(o.parts) ? o.parts : []);

/**
 * Does only the book know what this part's filament costs? It says no price and its spool has one. Costed
 * as saved, its filament was free: a part with all its rates never got the price.
 */
function onShelf(part, ctx) {
  const said = part.spoolCost;
  if (said !== undefined && said !== null && said !== '') return false;
  const c = ctx || {};
  if ((Array.isArray(part.colours) && part.colours.length) || !part.filamentId || !Array.isArray(c.inventory)) return false;
  const spool = c.inventory.find((s) => s && s.id === part.filamentId);
  return !!spool && Rates().gramPrice(spool, c.settings) > 0;
}

/** The part with today's rates and spool price where it was saved without its own, or null when it is costed as saved. */
function filled(part, ctx) {
  const R = Rates();
  const F = Figures();
  if (!R || !F || !isObj(part)) return null;
  // A price typed for the part is what it was sold at, saved as a number or as text ("30").
  const agreed = part.agreedPrice;
  if (agreed !== null && agreed !== undefined && typeof agreed !== 'boolean' && String(agreed).trim() !== '' && Number(agreed) >= 0) return null;
  const c = ctx || {};
  if (!F.measured(part) || (!R.missing(part) && !onShelf(part, c))) return null;
  const made = R.forCopy(part, { settings: c.settings, preset: c.preset, inventory: c.inventory });
  return F.materialUnknown(part, made) ? null : made;
}

/** The part to cost in a report. */
const costed = (part, ctx) => filled(part, ctx) || part;

const estimated = (order, ctx) => partsOf(order).some((p) => filled(p, ctx) !== null);

/** The currency code of a job counted without being converted, or null. */
function unconverted(order, ctx) {
  const M = Money();
  if (!M || !isObj(order)) return null;
  const c = ctx || {};
  const settings = c.settings || {};
  const base = settings.currency || 'SAR';
  const code = M.orderCurrency(order, { settings, clients: c.clients || [] }, c.currencies);
  if (!code || code === base) return null;
  const saved = Number(order.fxRate);
  if (order.currency === code && Number.isFinite(saved) && saved > 0) return null;
  return +((settings.exchangeRates || {})[code]) > 0 ? null : code;
}

/** Has nobody set this job's price yet? */
function unpriced(order) {
  const F = Figures();
  return !!(F && F.priceNeeded(order));
}

const nameOf = (o) => String(o.project || '').trim() || String(o.id || '');

/** What to say under a report made of these jobs. */
function notesOf(orders, ctx) {
  const out = { estimated: 0, unconverted: [], unpriced: [] };
  for (const o of Array.isArray(orders) ? orders : []) {
    if (!isObj(o)) continue;
    if (unpriced(o)) { out.unpriced.push({ id: o.id, name: nameOf(o) }); continue; }
    if (estimated(o, ctx)) out.estimated += 1;
    const code = unconverted(o, ctx);
    if (code) out.unconverted.push({ id: o.id, name: nameOf(o), currency: code });
  }
  return out;
}

/** Several reports' notes as one: a job named in two of them is named once. */
function joined(list) {
  const out = { estimated: 0, unconverted: [], unpriced: [] };
  for (const n of Array.isArray(list) ? list : []) {
    if (!n) continue;
    out.estimated += n.estimated || 0;
    for (const k of ['unconverted', 'unpriced']) {
      for (const j of n[k] || []) if (!out[k].some((x) => x.id === j.id && x.name === j.name)) out[k].push(j);
    }
  }
  return out;
}

const api = { filled, onShelf, costed, estimated, unconverted, unpriced, notesOf, joined };
if (typeof module !== 'undefined' && module.exports) module.exports.reportNotes = api;
global.KhaytReportNotes = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
