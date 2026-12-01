'use strict';
(function (global) {
/**
 * Saved searches and built-in smart folders: the desktop's port of the Mac's
 * `LibrarySavedSearch` and `LibrarySmartFolder` (KhaytCore/LibraryQuery.swift,
 * KhaytApp/Shop+LibraryQuery.swift). Parity item 8B, Figma
 * 7Iqw0GcrLLRW7CLDEhTa1P 182:152.
 *
 * ── IN THE BOOK ───────────────────────────────────────────────────────────
 *
 * `settings.librarySavedSearches` = [{ id, name, query, createdAt }], in the
 * SAME shape the Mac reads and writes. Settings never sync between devices
 * (lib/sync.js), so a search saved here is not sent to a Mac: the shape is
 * shared so that a book opened by the other app (a restore, a shop moving to
 * the Mac) keeps its searches, and neither app loses the other's keys:
 *   id         "LSS-" + 8 lowercase hex characters
 *   name       clean(): whitespace runs made one space, trimmed, cut at 60
 *   query      the Mac's LibraryQuery JSON: only what is set
 *   createdAt  ISO-8601 UTC with milliseconds, "2026-12-01T09:30:00.000Z"
 * Reading drops junk rows and keeps the FIRST of a repeated id.
 *
 * ── WHAT THE DESKTOP OWNS IN A QUERY ──────────────────────────────────────
 *
 * The desktop's filter bar sets `DESKTOP_KEYS`. Everything else in a query
 * (colours, creator, fileTypes, printNext, duplicates, storage, readyOn,
 * fromWeb, sort, and any key a newer Mac writes) is the Mac's: the desktop
 * never applies it, never drops it, and lists it (`macOnly`) so the screen
 * can say which filters it is not applying. The desktop writes only Mac keys:
 * the Mac re-encodes a query when it renames or replaces a search, so a
 * desktop-only key would be lost there. The sidebar folder (group) is not in
 * a query on either app.
 */

const KEY = 'librarySavedSearches';
const NAME_MAX = 60;

/** Query keys the desktop sets from its own bar. */
const DESKTOP_KEYS = ['text', 'tag', 'category', 'uncategorised', 'unfiled', 'archived', 'fitsOn', 'ranges',
  'readyAnywhere', 'neverPrinted', 'noFigures', 'inCatalogue'];

/** The built-in smart folders the desktop can work out (Mac order), and the query flag each one is. */
const BUILT_INS = [
  { id: 'ready', flag: 'readyAnywhere', key: 'plib.sf_ready' },
  { id: 'neverPrinted', flag: 'neverPrinted', key: 'plib.sf_never_printed' },
  { id: 'noFigures', flag: 'noFigures', key: 'plib.sf_no_figures' },
  { id: 'inCatalogue', flag: 'inCatalogue', key: 'plib.sf_in_catalogue' },
];
const FLAGS = BUILT_INS.map((b) => b.flag);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A name as kept (Mac `LibrarySavedSearch.clean`). */
function clean(typed) {
  if (typeof typed !== 'string') return '';
  const words = typed.split(/\s+/u).filter(Boolean);
  // Cut by characters (Swift `prefix` counts grapheme clusters; code points are close enough
  // and never split a surrogate pair).
  return Array.from(words.join(' ')).slice(0, NAME_MAX).join('');
}

const fold = (s) => String(s).toLowerCase();

/** One row from the book, or null when it is junk (Mac `init?(json:)`). */
function fromRow(row) {
  if (!isObj(row) || typeof row.id !== 'string' || !row.id || typeof row.name !== 'string') return null;
  const name = clean(row.name);
  if (!name) return null;
  return { id: row.id, name, query: isObj(row.query) ? row.query : {}, createdAt: typeof row.createdAt === 'string' ? row.createdAt : '' };
}

/** What the settings hold: junk dropped, the first of a repeated id kept. */
function all(settings) {
  const rows = settings && Array.isArray(settings[KEY]) ? settings[KEY] : [];
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const s = fromRow(row);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
  }
  return out;
}

/** The list as written back: exactly {id, name, query, createdAt}. */
function encode(list) {
  return list.map((s) => ({ id: s.id, name: s.name, query: s.query, createdAt: s.createdAt }));
}

/** A new id, as the Mac makes one. */
function newId(rand) {
  const uuid = rand || ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : null);
  const hex = uuid ? uuid.replace(/-/g, '') : Array.from({ length: 8 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return 'LSS-' + hex.slice(0, 8).toLowerCase();
}

// ── The list rules (Mac `saving`/`renaming`/`replacing`/`duplicating`/`deleting`) ──

/** Keep `query` under `name`: the same name (case folded) replaces that one in place, keeping its id. Null when the name is empty. */
function saving(name, query, list, id, at) {
  const n = clean(name);
  if (!n) return null;
  const out = list.slice();
  const i = out.findIndex((s) => fold(s.name) === fold(n));
  if (i >= 0) { out[i] = { ...out[i], query, name: n }; return out; }
  out.push({ id, name: n, query, createdAt: at });
  return out;
}

/** Rename one. Null when the name is empty, the id is gone, or another search has the name. */
function renaming(id, name, list) {
  const n = clean(name);
  const i = list.findIndex((s) => s.id === id);
  if (!n || i < 0) return null;
  if (list.some((s) => s.id !== id && fold(s.name) === fold(n))) return null;
  const out = list.slice();
  out[i] = { ...out[i], name: n };
  return out;
}

/** Replace one's query, keeping its name and place. */
function replacing(id, query, list) {
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const out = list.slice();
  out[i] = { ...out[i], query };
  return out;
}

/** A copy just after the original, named copyName(name, n) with the first n (2, 3, …) no other search has. */
function duplicating(id, list, nid, at, copyName) {
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const taken = new Set(list.map((s) => fold(s.name)));
  let n = 2;
  let name = clean(copyName(list[i].name, n));
  while (taken.has(fold(name)) && n < 1000) { n += 1; name = clean(copyName(list[i].name, n)); }
  const out = list.slice();
  out.splice(i + 1, 0, { id: nid, name, query: list[i].query, createdAt: at });
  return out;
}

function deleting(id, list) {
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const out = list.slice();
  out.splice(i, 1);
  return out;
}

// ── The desktop's bar ⇄ a query ──

/**
 * The query for the desktop's bar. `base` is the query being updated (a
 * search saved on the Mac): its Mac-only keys are kept as they are, and every
 * desktop key is set from the bar or removed. `rangesJson` is
 * KhaytLibraryRanges.toJson (null when no range is on).
 *
 * bar = { text, tag, category, uncategorised, unfiled, archived, fitsOn, ranges, smart }
 * where `smart` is the open built-in's flag, or ''.
 */
function queryOf(bar, base) {
  const q = {};
  if (isObj(base)) for (const [k, v] of Object.entries(base)) if (!DESKTOP_KEYS.includes(k)) q[k] = v;
  const b = bar || {};
  if (typeof b.text === 'string' && b.text.trim()) q.text = b.text;
  for (const k of ['tag', 'category', 'fitsOn']) {
    if (typeof b[k] === 'string' && b[k].trim()) q[k] = b[k].trim();
  }
  for (const k of ['uncategorised', 'unfiled', 'archived']) if (b[k] === true) q[k] = true;
  if (b.smart && FLAGS.includes(b.smart)) q[b.smart] = true;
  if (isObj(b.ranges) && Object.keys(b.ranges).length) q.ranges = b.ranges;
  return q;
}

/**
 * The desktop's bar for a query, and the Mac-only keys it holds (which the
 * desktop does not apply). Read leniently, as the Mac does: a value of the
 * wrong type is off. Several built-in flags at once open the first.
 */
function barOf(query) {
  const q = isObj(query) ? query : {};
  const str = (k) => (typeof q[k] === 'string' && q[k].trim() ? q[k].trim() : '');
  const bar = {
    text: typeof q.text === 'string' ? q.text : '',
    tag: str('tag'),
    category: str('category'),
    uncategorised: q.uncategorised === true,
    unfiled: q.unfiled === true,
    archived: q.archived === true,
    fitsOn: str('fitsOn'),
    ranges: isObj(q.ranges) ? q.ranges : null,
    smart: FLAGS.find((f) => q[f] === true) || '',
  };
  const macOnly = Object.keys(q).filter((k) => !DESKTOP_KEYS.includes(k) && isActive(k, q[k]));
  return { bar, macOnly };
}

/** Whether a Mac-only key actually narrows (an empty list or a false flag does not). */
function isActive(k, v) {
  if (k === 'sort') return false; // the order is not a filter
  if (v === true) return true;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  if (isObj(v)) return Object.keys(v).length > 0;
  return false;
}

/** Two queries ask the same thing (key order aside). For "Update Search". */
function sameQuery(a, b) {
  const norm = (v) => {
    if (Array.isArray(v)) return v.map(norm);
    if (isObj(v)) return Object.keys(v).sort().reduce((o, k) => { o[k] = norm(v[k]); return o; }, {});
    return v;
  };
  return JSON.stringify(norm(a || {})) === JSON.stringify(norm(b || {}));
}

// ── The built-ins ──

/**
 * Whether a model is in a built-in folder. `facts` = { readyAnywhere,
 * printed, hasFigures, inCatalogue } worked out by the caller from the same
 * libs the tiles use:
 *   readyAnywhere  ready (or ready turned) on some machine that says what it has loaded
 *   printed        times printed > 0, the larger of the record's counter and its finished jobs
 *                  (lib/print-history.js merge, the Mac's printCount)
 *   hasFigures     a print time or a weight is known
 *   inCatalogue    a catalogue product is made from it
 */
function inBuiltIn(flag, facts) {
  const f = facts || {};
  switch (flag) {
    case 'readyAnywhere': return f.readyAnywhere === true;
    case 'neverPrinted': return f.printed !== true;
    case 'noFigures': return f.hasFigures !== true;
    case 'inCatalogue': return f.inCatalogue === true;
    default: return true;
  }
}

/** Ids of print files a catalogue product is made from (any part). */
function catalogueFileIds(products) {
  const ids = new Set();
  for (const p of Array.isArray(products) ? products : []) {
    if (!p || p.archived || p.deletedAt) continue;
    for (const part of Array.isArray(p.parts) ? p.parts : []) if (part && part.printFileId) ids.add(part.printFileId);
    if (p.printFileId) ids.add(p.printFileId);
  }
  return ids;
}

const api = {
  KEY, NAME_MAX, DESKTOP_KEYS, BUILT_INS, FLAGS,
  clean, fromRow, all, encode, newId,
  saving, renaming, replacing, duplicating, deleting,
  queryOf, barOf, sameQuery, inBuiltIn, catalogueFileIds,
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytLibrarySavedSearches = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
