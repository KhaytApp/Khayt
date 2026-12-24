'use strict';
/**
 * The library's RANGES — print time, filament, price, times printed and the
 * day a model was added — with the Mac's rules (LibraryQuery.Ranges in
 * mac/KhaytCore/Sources/KhaytCore/LibraryQuery.swift), so the desktop and the
 * Mac narrow the same library the same way and a saved search means the same
 * thing on both.
 *
 *   · A model whose figure is NOT KNOWN never matches a range: "under two
 *     hours" is not a claim about a model nobody has timed. `unknownCount`
 *     says how many each range leaves out, so a range is never silent about
 *     what it cannot see.
 *   · A bound typed the wrong way round (min above max) is the range between
 *     the two, the way the shop meant it.
 *   · Print time is kept in MINUTES (the slicer's unit); the bar shows hours.
 *   · "Added in the last N days" counts back from today, so a saved search for
 *     it still means "recent" next month. Days are book-calendar YYYY-MM-DD
 *     strings, compared as strings.
 *
 * `toJson` / `fromJson` write and read the `ranges` object exactly as the
 * Mac's LibraryQuery.json does: only what is set, read back leniently.
 *
 * Pure: no DOM, no store. Used by renderer/printfiles.js.
 */
(function (global) {

const KEYS = ['minutes', 'grams', 'price', 'timesPrinted'];

const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A bound with neither end set. */
function bound(min, max) { return { min: fin(min), max: fin(max) }; }

function boundActive(b) { return !!b && (b.min != null || b.max != null); }

/** Is `value` inside `b`? An inactive bound lets everything through; unknown is never inside. */
function boundContains(b, value) {
  if (!boundActive(b)) return true;
  const v = fin(value);
  if (v == null) return false;
  let lo = b.min, hi = b.max;
  if (lo != null && hi != null && lo > hi) { const t = lo; lo = hi; hi = t; }
  if (lo != null && v < lo) return false;
  if (hi != null && v > hi) return false;
  return true;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `day` (YYYY-MM-DD) moved by `n` days, as YYYY-MM-DD — UTC parts, never a local clock. */
function addDays(day, n) {
  const m = DAY.exec(String(day || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

function daysActive(a) { return !!a && (!!a.from || !!a.to || (a.lastDays || 0) > 0); }

/** The first and last day `a` covers as of `today`. */
function daysSpan(a, today) {
  if (a && a.lastDays > 0) {
    const start = addDays(today, -(a.lastDays - 1));
    return start ? { from: start, to: today } : { from: null, to: null };
  }
  const from = (a && a.from) || null, to = (a && a.to) || null;
  if (from && to && from > to) return { from: to, to: from };
  return { from, to };
}

function daysContains(a, day, today) {
  if (!daysActive(a)) return true;
  if (typeof day !== 'string' || day.length !== 10) return false;
  const s = daysSpan(a, today);
  if (s.from && day < s.from) return false;
  if (s.to && day > s.to) return false;
  return true;
}

/** Nothing set. */
function empty() {
  return { minutes: bound(), grams: bound(), price: bound(), timesPrinted: bound(), added: { from: null, to: null, lastDays: null } };
}

function isActive(r) { return !!r && (KEYS.some((k) => boundActive(r[k])) || daysActive(r.added)); }

function activeCount(r) {
  if (!r) return 0;
  return KEYS.filter((k) => boundActive(r[k])).length + (daysActive(r.added) ? 1 : 0);
}

/**
 * Does a model with these figures pass every range that is set?
 * `f` = { minutes, grams, price, timesPrinted, addedDay } — each null when unknown.
 */
function matches(r, f, today) {
  if (!r) return true;
  const x = f || {};
  return boundContains(r.minutes, x.minutes) && boundContains(r.grams, x.grams)
    && boundContains(r.price, x.price) && boundContains(r.timesPrinted, x.timesPrinted)
    && daysContains(r.added, x.addedDay, today);
}

/**
 * How many of `figures` one range leaves out ONLY because their figure is not
 * known (the "N with no figure left out" note). `kind` is a KEYS entry or 'added'.
 */
function unknownCount(r, kind, figures) {
  const list = Array.isArray(figures) ? figures : [];
  if (kind === 'added') {
    if (!r || !daysActive(r.added)) return 0;
    return list.filter((f) => !(f && typeof f.addedDay === 'string' && f.addedDay.length === 10)).length;
  }
  if (!r || !boundActive(r[kind])) return 0;
  return list.filter((f) => fin(f && f[kind]) == null).length;
}

/** The `ranges` object as the Mac's LibraryQuery.json writes it: only what is set. */
function toJson(r) {
  const o = {};
  if (!r) return o;
  for (const k of KEYS) {
    const b = r[k];
    if (!boundActive(b)) continue;
    const j = {};
    if (b.min != null) j.min = b.min;
    if (b.max != null) j.max = b.max;
    o[k] = j;
  }
  if (daysActive(r.added)) {
    const d = {};
    if (r.added.from) d.from = r.added.from;
    if (r.added.to) d.to = r.added.to;
    if (r.added.lastDays > 0) d.lastDays = r.added.lastDays;
    o.added = d;
  }
  return o;
}

/** Read a `ranges` object leniently: a wrong type is off, never fatal. */
function fromJson(o) {
  const r = empty();
  if (!o || typeof o !== 'object' || Array.isArray(o)) return r;
  for (const k of KEYS) {
    const b = o[k];
    if (b && typeof b === 'object') r[k] = bound(b.min, b.max);
  }
  const a = o.added;
  if (a && typeof a === 'object') {
    r.added = {
      from: typeof a.from === 'string' && DAY.test(a.from) ? a.from : null,
      to: typeof a.to === 'string' && DAY.test(a.to) ? a.to : null,
      lastDays: Number.isInteger(a.lastDays) && a.lastDays > 0 ? a.lastDays : null,
    };
  }
  return r;
}

/**
 * A figure typed into a range field — the Mac's RangeNumber.parse, to the
 * letter. `1.5`, `1,5` and `١٫٥` are one and a half; `1,000`, `1,000.5` and
 * `١٬٠٠٠` are a thousand (and a half). A comma is a decimal point only when
 * there is no other point and it is not grouping three digits — `1,000` read
 * as 1 made a grams range "from 1,000" mean "from 1". '' and anything
 * unreadable or negative is null (an open end).
 */
function digitValue(ch) {
  const c = ch.codePointAt(0);
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x0660 && c <= 0x0669) return c - 0x0660;
  if (c >= 0x06F0 && c <= 0x06F9) return c - 0x06F0;
  return null;
}
function parseNumber(typed) {
  const chars = [...String(typed == null ? '' : typed).trim()];
  const hasPoint = chars.some((ch) => ch === '.' || ch === '\u066B');
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const v = digitValue(ch);
    if (v != null) out += String(v);
    else if (ch === '\u066C') continue;
    else if (ch === '.' || ch === '\u066B') out += '.';
    else if (ch === ',') {
      if (hasPoint) continue;
      const rest = chars.slice(i + 1);
      let digits = 0;
      while (digits < rest.length && digitValue(rest[digits]) != null) digits++;
      const grouping = digits === 3 && (rest.length === 3 || rest[3] === ',') && /[^0-]/.test(out);
      if (grouping) continue;
      out += '.';
    } else if (ch === '-') out += '-';
    else return null;
  }
  if (!out) return null;
  const n = Number(out);
  return Number.isFinite(n) && n >= 0 && !/^-/.test(out) ? n : null;
}

/**
 * The price a range reads for each library model: the Mac's
 * LibraryDisplay.pricesByFile. A catalogue product whose every part is ONE and
 * the same library model gives that model its final price; the first such
 * product in the catalogue's own order wins, so the figure never depends on
 * iteration order. `finalOf(product)` is the caller's final price (> 0 counts).
 */
function pricesByFile(products, finalOf) {
  const out = new Map();
  for (const p of Array.isArray(products) ? products : []) {
    if (!p || !p.id) continue;
    const parts = Array.isArray(p.parts) ? p.parts : [];
    if (!parts.length) continue;
    let only = null; let single = true;
    for (const part of parts) {
      const f = part && typeof part.printFileId === 'string' ? part.printFileId : '';
      if (!f) { single = false; break; }
      if (only == null) only = f; else if (only !== f) { single = false; break; }
    }
    if (!single || !only || out.has(only)) continue;
    let final = null;
    try { final = fin(finalOf ? finalOf(p) : null); } catch (_) { final = null; }
    if (final != null && final > 0) out.set(only, final);
  }
  return out;
}

/**
 * One model's figures as the ranges read them — the Mac's LibraryFacts.of
 * without the mesh estimate (the desktop keeps no per-model estimate; a model
 * with only a mesh is "no figure", which a range leaves out and counts).
 * `opts` = { price, today } ; `addedDay` from createdAt in the book's calendar.
 */
function figuresOf(rec, opts) {
  const r = rec || {};
  // The first file's figures are not the whole print's (part-from-print-file.js severalFiles).
  const PF = global.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
  const several = !!(PF && PF.severalFiles(r));
  const p = several ? {} : r.parsed || {};
  const minutes = fin(Number(p.printTimeMins)) > 0 ? Number(p.printTimeMins) : null;
  const colourGrams = (!several && Array.isArray(r.colors) ? r.colors : []).reduce((n, c) => n + Math.max(0, fin(Number(c && c.grams)) || 0), 0);
  const grams = fin(Number(p.filamentGrams)) > 0 ? Number(p.filamentGrams) : colourGrams > 0 ? colourGrams : null;
  const price = fin(opts && opts.price) > 0 ? opts.price : null;
  const timesPrinted = Number.isInteger(r.timesPrinted) && r.timesPrinted >= 0 ? r.timesPrinted : 0;
  const addedDay = opts && typeof opts.dayOf === 'function' ? opts.dayOf(r.createdAt) : null;
  return { minutes, grams, price, timesPrinted, addedDay: typeof addedDay === 'string' && addedDay.length === 10 ? addedDay : null };
}

const api = { KEYS, pricesByFile, figuresOf, empty, bound, boundActive, boundContains, daysActive, daysSpan, daysContains, addDays,
              isActive, activeCount, matches, unknownCount, toJson, fromJson, parseNumber };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytLibraryRanges = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
