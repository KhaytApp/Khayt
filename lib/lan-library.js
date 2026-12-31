'use strict';
/**
 * The library as the phone sees it: `GET /api/library` and the figures
 * `POST /api/library/{id}/estimate` prices from (docs/LAN_API.md).
 *
 * The library stays on the computer — at 10,000 models it is a quarter of a real
 * book and is left out of the phone's working set — so the phone asks for one
 * page at a time and the search runs here.
 *
 * Pure: no fs, no network. The routes in lib/lan-server.js read the files.
 */

const Organise = require('./organise.js');
const LibraryArchive = require('./library-archive.js');
const PrintHistory = require('./print-history.js');
const ColourFamily = require('./colour-family.js');
const ModelFileType = require('./model-file-type.js');
const { severalFiles } = require('./part-from-print-file.js');

const ESTIMABLE = new Set(['stl', 'obj', '3mf', 'gcode', 'gco']);
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

const str = (v) => (v == null ? '' : String(v));
const fold = (s) => str(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const pos = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

const nameOf = (rec) => str(rec.name).trim()
  || str(rec.sourceFile && rec.sourceFile.originalName).trim()
  || str(rec.sourceFile && rec.sourceFile.filename).trim()
  || str(rec.id);
const extOf = (rec) => str(rec.sourceFile && rec.sourceFile.ext).toLowerCase();
const tagsOf = (rec) => (Array.isArray(rec.tags) ? rec.tags.map(str).filter(Boolean) : []);
const hasThumb = (rec) => !!(rec.thumbFile || rec.thumb || rec.userPhoto);

function haystack(rec) {
  return fold([
    nameOf(rec), rec.originalName, rec.sourceFile && rec.sourceFile.originalName,
    Organise.groupOf(rec), tagsOf(rec).join(' '), Organise.categoryOf(rec),
  ].map(str).join(' '));
}

/** Is `folder` the record's own folder or one above it? `""` is above everything. */
const isUnder = (recFolder, folder) => !folder || recFolder === folder || recFolder.startsWith(folder + '/');

/** One record as the phone gets it. Anything the book does not have is left out. */
/** The record's figures belong to older bytes (`figuresStaleFor`, the Mac's vault apply). */
const figuresStale = (rec) => !!(rec && rec.figuresStaleFor && String(rec.figuresStaleFor).trim());

function itemOf(rec, history) {
  // Figures from older bytes are not sent as the model's (beta.8 review M1):
  // the phone then asks for an estimate, which says it is one.
  // Nor the first file's as the whole print's: `files` says how many there are.
  const files = severalFiles(rec);
  const p = (rec.parsed && typeof rec.parsed === 'object' && !figuresStale(rec) && !files) ? rec.parsed : {};
  const out = { id: str(rec.id), name: nameOf(rec), folder: Organise.groupOf(rec) };
  const category = Organise.categoryOf(rec);
  if (category) out.category = category;
  const tags = tagsOf(rec);
  if (tags.length) out.tags = tags;
  if (rec.material) out.material = str(rec.material);
  const ext = extOf(rec);
  if (ext) out.ext = ext;
  const size = pos(rec.sourceFile && rec.sourceFile.size);
  if (size) out.size = size;
  out.favorite = !!rec.favorite;
  // The record's own counter, or what the jobs say when that is more
  // (lib/print-history.js): a job made from the model is a print of it.
  // Without a job naming it, the record is sent exactly as it stands.
  const entry = history && Object.prototype.hasOwnProperty.call(history, rec.id) ? history[rec.id] : null;
  if (entry) {
    const printed = PrintHistory.merge(rec, entry);
    out.timesPrinted = printed.timesPrinted;
    if (printed.lastPrinted) out.lastPrinted = str(printed.lastPrinted);
  } else {
    if (typeof rec.timesPrinted === 'number') out.timesPrinted = rec.timesPrinted;
    if (rec.lastPrinted) out.lastPrinted = str(rec.lastPrinted);
  }
  out.thumb = hasThumb(rec);
  if (files) out.files = files;
  out.estimable = !files && !!(rec.sourceFile && rec.sourceFile.filename && ESTIMABLE.has(ext));
  // What a slicer recorded, or null — never a made-up 0.
  out.printTimeMins = pos(p.printTimeMins);
  out.grams = pos(p.filamentGrams);
  if (Array.isArray(p.plates) && p.plates.length) {
    out.plates = p.plates.filter(Boolean).map((pl, i) => {
      const o = { index: Number.isInteger(pl.index) ? pl.index : i + 1 };
      if (pl.name) o.name = str(pl.name);
      o.printTimeMins = pos(pl.printTimeMins);
      o.grams = pos(pl.filamentGrams);
      return o;
    });
  }
  if (Array.isArray(rec.colors)) {
    const colors = rec.colors.filter((c) => c && c.hex).map((c) => {
      const o = { hex: str(c.hex) };
      const g = files ? null : pos(c.grams);
      if (g) o.grams = g;
      return o;
    });
    if (colors.length) out.colors = colors;
  }
  // The swap count and whether a slicer counted it (lib/thumbnail-extract.js
  // applyColours), as the record holds them, so a phone can say "about N
  // swaps" the way the Mac and desktop cards do. Left out when the record has
  // none: an older record's swapsKnown is worked out from its print time by
  // the reader (renderer/printfiles.js swapsKnown), never guessed here.
  if (Number.isInteger(rec.swapCount) && rec.swapCount >= 0) out.swapCount = rec.swapCount;
  if (rec.swapsKnown === true || rec.swapsKnown === false) out.swapsKnown = rec.swapsKnown;
  if (rec.testedNotes) out.testedNotes = str(rec.testedNotes);
  return out;
}

/** `colour=blue,black` as the keys it names that exist; anything else is ignored. */
function keysOf(text, known) {
  const want = new Set(str(text).toLowerCase().split(',').map((k) => k.trim()).filter(Boolean));
  return known.filter((k) => want.has(k));
}

/** Which rows of the two menus are chosen. */
function chosen(opts) {
  return { colours: keysOf(opts.colour, ColourFamily.TOKENS), types: keysOf(opts.type, ModelFileType.TYPES) };
}

/** Does this model pass both menus as chosen? True for every model when nothing is. */
function passes(rec, pick) {
  if (pick.colours.length && !ColourFamily.tokensOf(rec.colors).some((t) => pick.colours.includes(t))) return false;
  return !pick.types.length || pick.types.includes(ModelFileType.typeOf(rec));
}

/**
 * The two filter menus the phone draws, counted and applied.
 *
 * ── THE MAC'S OWN RULE, OVER THE WIRE ─────────────────────────────────────
 * Several rows of one menu are OR ("red or orange"); the two menus narrow
 * together, and with the search or the folder. Each menu is COUNTED over
 * everything except its own choice — the search, the folder and the OTHER
 * menu — so choosing Blue does not zero every other colour, and a shop can
 * see what adding Black would bring. Every key is always in the counts,
 * zeros included: a menu whose rows come and go is a menu nobody learns.
 *
 * A multicolour model is under each of its families and under `multi`; a
 * model with no colour stored is under `none` (lib/colour-family.js).
 */
function narrow(base, opts) {
  const { colours, types } = chosen(opts);
  const rows = base.map((r) => ({ r, tokens: ColourFamily.tokensOf(r.colors), type: ModelFileType.typeOf(r) }));
  const colourOk = (x) => !colours.length || x.tokens.some((t) => colours.includes(t));
  const typeOk = (x) => !types.length || types.includes(x.type);
  const colour = {}; const type = {};
  for (const k of ColourFamily.TOKENS) colour[k] = 0;
  for (const k of ModelFileType.TYPES) type[k] = 0;
  for (const x of rows) {
    if (typeOk(x)) for (const t of x.tokens) colour[t] += 1;
    if (colourOk(x)) type[x.type] += 1;
  }
  return { matched: rows.filter((x) => colourOk(x) && typeOk(x)).map((x) => x.r), facets: { colour, type } };
}

function byFavouriteThenName(a, b) {
  if (!!a.favorite !== !!b.favorite) return a.favorite ? -1 : 1;
  return nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base', numeric: true });
}

/**
 * When the model was added, in milliseconds, or null when the record does not
 * say. A real book holds both kinds: numbers from the apps' own imports (some
 * with decimals) and texts from older ones, with six decimals of a second.
 *
 * Read strictly, never with a bare `Date.parse`: the Mac and the iPhone sort
 * by the same rule in Swift, and what `Date.parse` makes of an odd text is this
 * engine's own guess. A time without a zone is no date here, because each
 * computer would read it in its own.
 */
function addedAt(rec) {
  const v = rec.createdAt;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? (v > 1e11 ? v : v * 1000) : null;
  if (typeof v !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d+))?(Z|[+-]\d{2}:\d{2}))?$/.exec(v.trim());
  if (!m) return null;
  // 31 February is not 3 March.
  const day = Date.parse(`${m[1]}T00:00:00.000Z`);
  if (!Number.isFinite(day) || new Date(day).getUTCDate() !== Number(m[1].slice(8))) return null;
  const at = m[2] ? Date.parse(`${m[1]}T${m[2]}.${(m[3] || '').slice(0, 3).padEnd(3, '0')}${m[4]}`) : day;
  return Number.isFinite(at) && at > 0 ? at : null;
}

/**
 * Newest first. Favourites are NOT put first: they would push the new models
 * off the page. Models without a date come last, and equal ones go by id, so
 * the order is the same on every call and a page never skips or repeats one.
 */
function newestFirst(recs) {
  return recs.map((r) => ({ r, at: addedAt(r), id: str(r.id) })).sort((a, b) => {
    if (a.at !== b.at) return a.at === null ? 1 : b.at === null ? -1 : b.at - a.at;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }).map((x) => x.r);
}

/**
 * One page of the library.
 *
 * @param {Array} printFiles  the book's `printFiles`
 * @param {{q?: string, folder?: string, offset?: number|string, limit?: number|string,
 *   colour?: string, type?: string, sort?: string, deep?: string, orders?: Array}} opts  `orders` is the
 *   book's `printLog`: each model's times printed and last printed are read
 *   off its jobs as well (lib/print-history.js). `colour` and `type` are
 *   comma-separated filter keys (`narrow`). `sort` is `newest` or `name` (the
 *   default); `deep: '1'` lists everything under the folder, not only what is
 *   filed directly in it.
 */
function list(printFiles, opts = {}) {
  // A model archived on the Mac (archivedAt) is out of the phone's library —
  // items, folder counts and paging — as the Mac's own LAN listing does
  // (Shop+PhoneLibrary.swift).
  const recs = (Array.isArray(printFiles) ? printFiles : [])
    .filter((r) => r && typeof r === 'object' && r.id && !LibraryArchive.isArchived(r));
  const words = fold(opts.q).split(/\s+/).filter(Boolean);
  const offset = Math.max(0, parseInt(opts.offset, 10) || 0);
  const asked = parseInt(opts.limit, 10);
  const limit = Number.isFinite(asked) ? Math.min(MAX_LIMIT, Math.max(1, asked)) : DEFAULT_LIMIT;

  // ── WHAT THE MENUS ARE COUNTED OVER ──────────────────────────────────────
  // `scope` is everything the phone is looking INTO: a search's results, or
  // the folder and all that is under it. The two menus and "N of M" are
  // counted over that. `matched` is what the list itself shows: the same for
  // a search, and only the models filed directly in the folder otherwise.
  //
  // They were one thing at first, and at the top of a real library (two
  // loose models, the rest in folders) Red read 0 and was greyed while the
  // Home folder beside it said "2": the menu counted the two loose models
  // and the folder counted its subtree (the iPhone lane, Nov 2026). One
  // scope for both, which is also a search's.
  let matched;
  let scope;
  const folders = [];
  if (words.length) {
    // A search covers the whole library, whatever folder the phone was in.
    matched = recs.filter((r) => { const h = haystack(r); return words.every((w) => h.includes(w)); });
    scope = matched;
  } else {
    const folder = Organise.normalise(opts.folder);
    matched = recs.filter((r) => Organise.groupOf(r) === folder);
    scope = recs.filter((r) => { const f = Organise.groupOf(r); return f === folder || isUnder(f, folder); });
    // The sub-folders FOLLOW the two menus: a folder is listed for the models
    // under it that pass, at their count, so a tap never opens a folder the
    // filter has emptied (the iPhone lane, Nov 2026). With nothing chosen
    // every model passes and this is the library's own shape, as before.
    const pick = chosen(opts);
    const subs = new Map();
    for (const r of recs) {
      const f = Organise.groupOf(r);
      if (!f || f === folder || !isUnder(f, folder) || !passes(r, pick)) continue;
      const rest = folder ? f.slice(folder.length + 1) : f;
      const name = rest.split('/')[0];
      if (!name) continue;
      const path = folder ? `${folder}/${name}` : name;
      subs.set(path, (subs.get(path) || 0) + 1);
    }
    for (const [path, count] of subs) folders.push({ path, name: path.split('/').pop(), count });
    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  }
  const inScope = narrow(scope, opts);
  const deep = str(opts.deep) === '1';
  const newest = opts.sort === 'newest';
  matched = deep || scope === matched ? inScope.matched : narrow(matched, opts).matched;
  if (newest) matched = newestFirst(matched);
  else matched.sort(byFavouriteThenName);
  const history = Array.isArray(opts.orders) ? PrintHistory.byFile(opts.orders) : null;
  return {
    // `total` pages `items`: the models listed here. In a folder that is only
    // the ones filed directly in it.
    total: matched.length, offset, folders,
    // "26 of 312": the models in scope that pass both menus, of all in scope.
    // In a folder both count everything under it, as its sub-folders' counts
    // and the menus do; for a search `matchedTotal` is `total`.
    matchedTotal: inScope.matched.length,
    unfilteredTotal: scope.length,
    // An older computer sends no `facets`; that is how a phone knows not to
    // draw the two menus.
    facets: inScope.facets,
    // What was done, not what was asked. An older computer sends neither: that
    // is how a phone knows not to offer "Newest first".
    sort: newest ? 'newest' : 'name', deep,
    items: matched.slice(offset, offset + limit).map((r) => itemOf(r, history)),
  };
}

/**
 * The slicer's own figures for a model, or for one of its plates, in the shape
 * lib/public-quote.js prices (a lib/model-intake.js result). Null when the book
 * has none, and the file has to be measured instead.
 *
 * @returns {object|null|false}  false when `plate` names no plate on the model
 */
function recordedFigures(rec, plate) {
  const p = (rec && rec.parsed && typeof rec.parsed === 'object') ? rec.parsed : {};
  // Measured from older bytes: none recorded for THESE (beta.8 review M1).
  // A plate that exists is still not refused as unknown.
  // So are the first file's figures for a print of several (severalFiles).
  if (figuresStale(rec) || severalFiles(rec)) {
    if (plate != null && plate !== '') {
      const want = parseInt(plate, 10);
      const plates = Array.isArray(p.plates) ? p.plates.filter(Boolean) : [];
      if (!plates.some((pl, i) => (Number.isInteger(pl.index) ? pl.index : i + 1) === want)) return false;
    }
    return null;
  }
  let mins = p.printTimeMins, grams = p.filamentGrams;
  if (plate != null && plate !== '') {
    const want = parseInt(plate, 10);
    const plates = Array.isArray(p.plates) ? p.plates.filter(Boolean) : [];
    const at = plates.findIndex((pl, i) => (Number.isInteger(pl.index) ? pl.index : i + 1) === want);
    if (at < 0) return false;
    mins = plates[at].printTimeMins; grams = plates[at].filamentGrams;
  }
  if (!pos(mins) || !pos(grams)) return null;
  return {
    kind: extOf(rec) || null, exact: true, source: 'slicer',
    printTimeMins: mins, filamentGrams: grams,
    slicer: p.slicer ? str(p.slicer) : null, geometry: null, risk: null, warnings: [],
  };
}

/**
 * The spool a library model is costed with: the shop's spool of the material
 * the model was sliced for, else its first spool with a cost. The Mac's
 * `Shop.spool(for:file:among:)`, so both computers cost a model alike.
 */
function spoolFor(material, inventory) {
  const costed = (Array.isArray(inventory) ? inventory : []).filter((s) => s && s.id && Number(s.cost) > 0);
  if (!costed.length) return null;
  const w = str(material).trim().toLowerCase();
  if (w) {
    const hit = costed.find((s) => {
      const m = str(s.materialType || s.material).toLowerCase();
      return m === w || m.startsWith(w + ' ') || m.startsWith(w + '+') || str(s.material).toLowerCase().startsWith(w);
    });
    if (hit) return hit;
  }
  return costed[0];
}

/**
 * The owner's price for a library model: what the calculator's "from a model"
 * gives, the way the Mac's "Quote this model…" does — the model's figures
 * (`partPatch`), the shop's rates (`ratesFor`), the spool of its material, the
 * shop's default margin, and its overhead when that is on. Not the customer
 * intake form's settings: the owner prices whether or not that form is set up.
 *
 * @param {object} a
 * @param {object} a.rec       the library record
 * @param {?number} a.plate    one plate, or null for the whole model
 * @param {?{grams:number, hours:number, reliable?:boolean, exact?:boolean}} a.measured
 *   what the file in the vault gave, when the book holds no figures
 * @param {object} a.store
 * @param {number} a.qty
 * @param {object} a.deps      { partPatch, ratesFor, computePartBaseCost, quoteTotal, overheadPerHour }
 */
function ownerQuote({ rec, plate, measured, store, qty, deps }) {
  const settings = (store && store.settings) || {};
  const n = Math.max(1, Math.min(1000, Math.round(Number(qty) || 1)));
  const refuse = (reason) => ({ ok: false, reason });

  // Nor measured: the caller would measure the first file (severalFiles).
  const files = severalFiles(rec);
  if (files) return { ok: false, reason: 'several-files', files };

  // One plate: the record as the shared rule reads it, with that plate's own
  // figures in place of the whole file's.
  let r = rec;
  if (plate != null) {
    const p = recordedFigures(rec, plate);
    if (!p) return refuse('no-numbers');
    r = { ...rec, colors: [], parsed: { ...(rec.parsed || {}), printTimeMins: p.printTimeMins, filamentGrams: p.filamentGrams, plates: undefined } };
  }
  const patch = deps.partPatch(r) || {};
  const part = { ...(patch.fields || {}) };
  let exact = part.printWeight > 0 && part.printTime > 0;
  let reliable = true;
  if (!exact && measured) {
    if (!(part.printWeight > 0) && measured.grams > 0) part.printWeight = measured.grams;
    if (!(part.printTime > 0) && measured.hours > 0) part.printTime = measured.hours;
    // A sliced file read off the disk is as good as figures in the book.
    exact = !!measured.exact;
    reliable = measured.reliable !== false;
  }
  if (!(part.printWeight > 0) || !(part.printTime > 0)) return refuse('no-numbers');

  const spool = spoolFor(part.material, store && store.inventory);
  if (spool) {
    part.filamentId = spool.id;
    part.material = str(spool.material);
    part.spoolCost = Number(spool.cost);
    part.spoolWeight = Math.max(1, Number(spool.spoolWeight) || 1000);
  }
  part.qty = n;
  // A new quote: prep once for the line, post per piece (labourPerLine).
  const costed = { ...deps.ratesFor({ settings, preset: require('./print-rates.js').newJobPreset(store && store.printers) }), ...part, labourPerLine: true };
  const ctx = { inventory: (store && store.inventory) || [], settings, consumables: (store && store.consumables) || [] };
  let unit;
  try { unit = deps.computePartBaseCost(costed, ctx); } catch (_) { return refuse('no-price'); }
  if (!Number.isFinite(unit) || unit <= 0) return refuse('no-price');

  const margin = typeof settings.defaultMargin === 'number' && Number.isFinite(settings.defaultMargin) ? settings.defaultMargin : 30;
  const overhead = Math.max(0, Number(deps.overheadPerHour) || 0);
  let total;
  try {
    total = deps.quoteTotal({
      baseCost: unit * n, qty: 1, margin, discountPct: 0, shippingCost: 0,
      rushEnabled: false, business: true, agreedAmount: 0,
      ...(overhead > 0 ? { overheadPerHour: overhead, printHours: part.printTime * n } : {}),
    });
  } catch (_) { return refuse('no-price'); }
  const price = Math.round((Number(total && total.total) || 0) * 100) / 100;
  if (!(price > 0)) return refuse('no-price');
  return {
    ok: true, price, currency: settings.currency || null, qty: n,
    // Per piece, as the intake estimate and the Mac answer.
    grams: Math.round(part.printWeight * 10) / 10,
    hours: Math.round(part.printTime * 100) / 100,
    exact, reliable,
  };
}

module.exports = { list, itemOf, addedAt, recordedFigures, ownerQuote, spoolFor, isArchived: LibraryArchive.isArchived, ESTIMABLE, MAX_LIMIT, DEFAULT_LIMIT };
