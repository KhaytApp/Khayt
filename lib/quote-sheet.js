'use strict';
/**
 * The shop's pricing inputs, published so a storefront can quote an upload
 * with Khayt's own calculator — and the store rebuilt from them.
 *
 * ── WHY ───────────────────────────────────────────────────────────────────
 *
 * athartuwaiq3d.com wants an instant price when a customer uploads a model,
 * and the shop asked that it be Khayt's price, not a second calculator's. The
 * storefront vendors `public-quote.js` and its four dependencies byte for byte
 * and runs `publicQuote()` server side. What it lacks is the shop's inputs,
 * which only the book holds — the same shape of problem as the delivery
 * promise, and the same answer: the Mac publishes them.
 *
 * ── ONE MODULE, BOTH ENDS ─────────────────────────────────────────────────
 *
 * `build(store)` is what the Mac publishes. `toStore(sheet)` is what the
 * storefront rebuilds `publicQuote`'s store from. They live together so the
 * pair can be tested as a pair: a price reached from the shop's real book and
 * a price reached from `toStore(build(book))` must be the SAME number, for any
 * part (test/quote-sheet.test.js). If either end drifts, that test says so.
 *
 * ── WHAT IS IN IT, AND WHAT IS NOT ────────────────────────────────────────
 *
 * Only what the price is computed FROM: the intake-quote config, the material
 * as a cost and a weight (already net of any tax the shop reclaims — the
 * storefront knows nothing of the shop's tax), one printer preset, the
 * packaging cost, the currency, and the estimator the shop's own quotes use,
 * calibration included. Not the inventory, not the queue, not a customer.
 * It is still the shop's cost base and margin, so the cloud serves it only to
 * a holder of the shop's token — never on a public URL.
 *
 * Pure: the clock and the resolved estimator are the caller's.
 */
(function (global) {
  const PQ = global.KhaytPublicQuote
    || (typeof require === 'function' ? require('./public-quote.js') : null);
  const Tax = global.KhaytTax
    || (typeof require === 'function' ? (() => { try { return require('./tax.js'); } catch (_) { return null; } })() : null);

  const num = (v) => { const n = +v; return Number.isFinite(n) ? n : 0; };
  /** The X-Intake-File-Capable level the DESKTOP's import works at (renderer/integrations.js takeIntakeAsQuote). */
  const INTAKE_FILE_LEVEL = 4;
  const PRINTER_FIELDS = ['wearRate', 'powerDraw', 'elecRate', 'laborRate', 'failureRate', 'prepTime', 'postTime'];

  /**
   * The sheet this book would publish, or null when there is nothing to
   * publish — public pricing is off, or the shop has not said what to charge
   * (no material, no printer). Null is how the Mac WITHDRAWS a sheet.
   *
   * `ctx`: `{ now: Date, staleAfterHours, estimatorOpts }` — the estimator
   * exactly as the Mac's own quote resolves it (`KhaytStl.fromSettings` plus
   * the book's calibration), so the web and the LAN price one part alike.
   */
  function build(store, ctx) {
    const c = ctx || {};
    const s = (store && store.settings) || {};
    const cfg = (s.lanApi && s.lanApi.intakeQuote) || {};
    if (!cfg.enabled) return null;
    const reclaims = !!(Tax && Tax.profileFromSettings && (Tax.profileFromSettings(s).rates || []).length);
    const basis = PQ.materialBasis(cfg, store && store.inventory, reclaims);
    if (!basis) return null;
    const preset = cfg.presetId ? ((store && store.printers) || []).find((p) => p && p.id === cfg.presetId) : null;
    if (!preset) return null;

    let name = '', materialType = 'fdm';
    if (cfg.filamentId) {
      const item = ((store && store.inventory) || []).find((i) => i && i.id === cfg.filamentId);
      if (item) { name = String(item.material || ''); materialType = String(item.materialType || 'fdm'); }
    }
    const printer = {};
    for (const k of PRINTER_FIELDS) printer[k] = num(preset[k]);
    // A preset that says nothing about electricity is charged the SHOP's
    // tariff (settings.elecRate) — resolved here by the same rule
    // `publicQuote` uses, so the storefront needs no settings to agree.
    if (PQ.elecRateFor) printer.elecRate = PQ.elecRateFor(preset, s);
    // The shop's fixed costs per print hour, RESOLVED here, because the
    // storefront has no book to resolve them from — and only when the shop
    // turned the line on, so a sheet from any other book is the sheet it was.
    const now = c.now instanceof Date ? c.now : new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const overheadPerHour = PQ.overheadPerHourFor ? PQ.overheadPerHourFor(store, today) : 0;
    const offers = offersFrom(store, c);
    const estimator = {};
    for (const [k, v] of Object.entries(c.estimatorOpts || {})) {
      if (typeof v === 'number' && Number.isFinite(v)) estimator[k] = v;
    }
    return {
      v: 1,
      computedAt: (c.now instanceof Date ? c.now : new Date()).toISOString(),
      staleAfterHours: num(c.staleAfterHours) || 168,
      currency: String(s.currency || ''),
      marginPct: num(cfg.marginPct),
      minPrice: num(cfg.minPrice),
      wastePct: num(cfg.wastePct),
      packagingCost: num(s.defaultPackagingCost),
      material: { spoolCost: basis.spoolCost, spoolWeight: basis.spoolWeight, name, materialType },
      printer,
      estimator,
      ...(overheadPerHour > 0 ? { overheadPerHour } : {}),
      // The materials the customer picks from (khayt-cloud #237); absent when the shop chose none.
      ...(offers.length ? { offers } : {}),
      // The X-Intake-File-Capable level the PUBLISHING app's import works at (khayt-cloud #237 point
      // 7): the cloud lets the form take several files only from a shop whose sheet says 4. Given by
      // the caller, never assumed: the Mac builds its sheet from this file too, and its import saves
      // one file until it does more, so a sheet it publishes must not claim 4.
      ...(Number.isInteger(c.intakeFileLevel) && c.intakeFileLevel >= 1 && c.intakeFileLevel <= 4 ? { intakeFileLevel: c.intakeFileLevel } : {}),
    };
  }

  /** At most this many materials on the form, and colours per material (khayt-cloud #237's limits). */
  const MAX_OFFERS = 8;
  const MAX_COLOURS = 24;

  /** A spool's colour as the customer reads it: its own name, else one from its hex (ctx.colourName), else the hex. */
  function colourOf(spool, ctx) {
    const named = String((spool && (spool.colourVariant || spool.colorName)) || '').trim();
    if (named) return named.slice(0, 40);
    const hex = String((spool && spool.color) || '').trim();
    if (hex && ctx && typeof ctx.colourName === 'function') {
      try { const n = String(ctx.colourName(hex) || '').trim(); if (n) return n.slice(0, 40); } catch (_) { /* fall through */ }
    }
    return hex.slice(0, 40);
  }

  /**
   * The materials on the quote form (khayt-cloud #237; Figma 160:151 frame F; Dev Hub, Dec 3):
   * `settings.lanApi.intakeQuote.offers` — the shop's choice, `[{ material, colors: [name] }]` —
   * read against Inventory NOW. A colour is offered only while a spool of it has filament left; a
   * material with none of its chosen colours in stock is left out. Each is priced at the DEAREST per
   * kg among its chosen colours in stock, net of a reclaimed tax (lib/public-quote.js materialBasis's
   * rule), so the form never quotes below what a spool cost; the range covers the rest. Names and
   * colours only reach the customer (the cloud never shows a cost). At most 8, 24 colours each.
   */
  function offersFrom(store, ctx) {
    const s = (store && store.settings) || {};
    const cfg = (s.lanApi && s.lanApi.intakeQuote) || {};
    const picks = Array.isArray(cfg.offers) ? cfg.offers.filter((o) => o && typeof o.material === 'string' && o.material.trim()) : [];
    if (!picks.length) return [];
    const inv = Array.isArray(store && store.inventory) ? store.inventory : [];
    const reclaims = !!(Tax && Tax.profileFromSettings && (Tax.profileFromSettings(s).rates || []).length);
    const SE = global.KhaytSpoolEdit || null;
    const costOf = (i) => ((SE && typeof SE.netCost === 'function' && i.cost != null) ? SE.netCost(i, reclaims) : num(i.unitCost ?? i.cost ?? i.price));
    const weightOf = (i) => num(i.spoolWeight ?? i.unitWeight) || 1000;
    const low = (v) => String(v || '').trim().toLowerCase();
    const out = [];
    const seen = new Set();
    for (const pick of picks) {
      if (out.length >= MAX_OFFERS) break;
      const material = pick.material.trim().slice(0, 60);
      if (seen.has(low(material))) continue;
      const want = new Set((Array.isArray(pick.colors) ? pick.colors : []).map(low).filter(Boolean));
      const spools = inv.filter((i) => i && low(i.material) === low(material) && num(i.weight) > 0 && costOf(i) > 0
        && want.has(low(colourOf(i, ctx))));
      if (!spools.length) continue;
      seen.add(low(material));
      const dearest = spools.slice().sort((a, b) => costOf(b) / weightOf(b) - costOf(a) / weightOf(a))[0];
      const colors = [];
      const names = new Set();
      for (const sp of spools) {
        const name = colourOf(sp, ctx);
        if (names.has(low(name)) || colors.length >= MAX_COLOURS) continue;
        names.add(low(name));
        const hex = String(sp.color || '').trim();
        colors.push(/^#[0-9a-f]{6}$/i.test(hex) ? { name, hex: hex.toUpperCase() } : { name });
      }
      out.push({
        id: 'm-' + low(material).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) + '-' + out.length,
        name: material,
        materialType: String(dearest.materialType || 'fdm'),
        spoolCost: Math.round(costOf(dearest) * 100) / 100,
        spoolWeight: weightOf(dearest),
        colors,
      });
    }
    return out;
  }

  /**
   * The store `publicQuote` needs, rebuilt from a sheet: public pricing on, a
   * flat material basis (already net), one preset, nothing else. Pass
   * `sheet.estimator` as `deps.estimatorOpts` beside it.
   */
  function toStore(sheet) {
    const q = sheet || {};
    const m = q.material || {};
    return {
      settings: {
        currency: q.currency || '',
        defaultPackagingCost: num(q.packagingCost),
        lanApi: { intakeQuote: {
          enabled: true, presetId: 'sheet',
          spoolCost: num(m.spoolCost), spoolWeight: num(m.spoolWeight),
          marginPct: num(q.marginPct), minPrice: num(q.minPrice), wastePct: num(q.wastePct),
        } },
      },
      printers: [Object.assign({ id: 'sheet' }, q.printer || {})],
      inventory: [],
      printLog: [],
      // Already resolved by `build` — see `overheadPerHourFor` in public-quote.
      // 0 for a sheet without one, which is every sheet published before it.
      overheadPerHour: num(q.overheadPerHour),
    };
  }

  /** Whether a sheet is too old to quote from, by its own `staleAfterHours`. */
  function stale(sheet, now) {
    const at = Date.parse(sheet && sheet.computedAt);
    if (!Number.isFinite(at)) return true;
    const hours = num(sheet.staleAfterHours) || 168;
    return ((now instanceof Date ? now.getTime() : Date.now()) - at) > hours * 3600 * 1000;
  }

  const api = { build, toStore, stale, offersFrom, colourOf, PRINTER_FIELDS, MAX_OFFERS, INTAKE_FILE_LEVEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytQuoteSheet = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
