/**
 * Which files of an import are ONE print, decided from names alone.
 *
 * Turki, Dec 4 2026: "I did an import from Downloads and even though some
 * folders contained multiple parts for a single print they were added as
 * independent parts." Both apps imported every model file as its own record;
 * a 60-part Charmander became 60 models.
 *
 * This is the desktop's rule. The Mac runs its own Swift port
 * (mac/KhaytCore/Sources/KhaytCore/ImportPlanner.swift); both are held to
 * test/fixtures/import-grouping-vectors.json, so a folder imports the same on
 * every computer. Change this rule, then run `node
 * scripts/import-grouping-vectors.js` and move the Swift with it. It reads NAMES and SIZES
 * only — never a file's bytes — so it is milliseconds on 2,000 files and runs
 * away from any window. The apps walk the disk, call `plan`, show the review
 * sheet when `needsReview`, and write.
 *
 * ── THE SHAPES IT KNOWS (Turki's own Downloads, names only) ──────────────────
 *   1. a flat folder of a few parts            → one model, its files as parts
 *   2. parts under STLs/, renders, a .txt       → one model; pictures; notes
 *   3. a folder of folders, each a print        → a collection (group path)
 *   4. a kit: obj_22_GuideRail, obj_29_Knob     → one model, many parts
 *   5. a catalogue of separate accessories      → a collection of models
 *   6. a zip                                    → unpacked by the app; same rules
 *
 * ── WHAT IT RETURNS ─────────────────────────────────────────────────────────
 * `plan(files, opts)` → {
 *   groups: [{ key, name, unit, groupPath, kind, files, whole, pictures,
 *              notes, leftInFolder, confidence, why }],
 *   leftInFolder, needsReview, modelCount }
 *   kind        'single'   one model file — imported as today
 *               'parts'    several files, ONE print → one record, files[]
 *               'variants' the same print in versions (v2, 0.2, supported)
 *                          → separate records, one stack
 *   groupPath   the collection it belongs to (the existing group field), or null
 *   confidence  'sure' | 'unsure'; an unsure group defaults to Keep separate
 *   why         a reason CODE, worded by each app
 *
 * Keys and choices: `choiceKey(root, names)` keys a remembered answer by the
 * folder AND its file set, so a folder whose files changed is asked again;
 * `modelCount(plan, choices)` is the live count the sheet shows.
 */
(function (global) {
'use strict';

const MODEL_EXT = new Set(['stl', '3mf', 'obj', 'step', 'stp', 'amf', 'ply', 'gcode', 'bgcode']);
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'gif']);
const NOTE_EXT = new Set(['txt', 'md']);
const DOC_EXT = new Set(['pdf', 'doc', 'docx', 'rtf', 'txt', 'md', 'odt', 'pages']);
/** A note at most this big is appended to the model's notes. */
const NOTE_MAX_BYTES = 8 * 1024;
/** More model files than this, with little in common, is a pack — asked. */
const MANY = 40;

// ── Folder names that are about the FORMAT or STATE of a file, never a model.
// The Mac's `ImportGrouping.notAName` / `containerWords`, moved here so both
// apps fold the same folders.
const NOT_A_NAME = new Set([
  'stl', 'stls', '3mf', '3mfs', 'obj', 'step', 'stp', 'gcode', 'gcodes',
  'bgcode', 'ctb', 'lys', 'amf', 'ply', 'chitubox', 'lychee', 'cbddlp',
  'bambu', 'prusa', 'cura', 'orca', 'elegoo', 'anycubic', 'creality',
  'supported', 'presupported', 'pre-supported', 'pre supported',
  'unsupported', 'supports', 'support', 'split', 'whole', 'solid',
  'hollow', 'hollowed', 'test', 'tests', 'sample', 'samples',
  'files', 'file', 'models', 'model', 'parts', 'part', 'print', 'prints',
  'printable', 'printables', 'printing', 'output', 'outputs', 'export',
  'exports', 'source', 'sources', 'src', 'raw', 'new', 'final', 'finals',
  'misc', 'other', 'others', 'extra', 'extras', 'assets', 'downloads',
  'images', 'image', 'photos', 'photo', 'renders', 'render', 'preview',
  'previews', 'docs', 'doc', 'documents', 'readme', 'license', 'licence',
  'textures', 'texture', 'scenes', 'scene', 'thumbnails', 'thumbs',
]);
const CONTAINER_WORDS = new Set([
  'stl', 'stls', '3mf', '3mfs', 'obj', 'objs', 'step', 'stp', 'gcode', 'gcodes',
  'ply', 'amf', 'ctb', 'lys', 'files', 'file', 'folder', 'folders',
  'single', 'singles', 'part', 'parts', 'non', 'modified', 'unmodified',
  'colored', 'coloured', 'uncolored', 'uncoloured', 'color', 'colour',
  'multicolor', 'multicolour', 'multi', 'mono',
  'pictures', 'picture', 'pics', 'pic', 'media', 'images', 'image',
  'photos', 'photo', 'renders', 'render', 'previews', 'preview',
  'documentation', 'docs', 'doc', 'instructions', 'instruction', 'gearlist',
  'model', 'models', 'print', 'prints', 'printable', 'ready', 'for', 'and', 'only',
  'supported', 'presupported', 'unsupported', 'supports', 'pre',
  'bambu', 'prusa', 'cura', 'orca', 'elegoo', 'anycubic', 'creality', 'chitubox', 'lychee',
]);
/** A folder named like this holds separate products, not one print. */
const SEPARATE_WORDS = new Set(['collection', 'collections', 'set', 'sets', 'pack', 'packs', 'accessories',
  'accessory', 'bundle', 'bundles', 'assortment', 'catalogue', 'catalog', 'variety']);
/** Words that name a piece of one print. */
const PART_WORDS = new Set(['body', 'base', 'top', 'bottom', 'lid', 'cap', 'left', 'right', 'arm', 'arms',
  'leg', 'legs', 'head', 'tail', 'wing', 'wings', 'tire', 'tyre', 'wheel', 'wheels', 'nail', 'nails',
  'hand', 'hands', 'foot', 'feet', 'torso', 'hair', 'eye', 'eyes', 'ear', 'ears', 'mouth', 'tongue',
  'front', 'back', 'side', 'inner', 'outer', 'upper', 'lower', 'shell', 'cover', 'door', 'roof',
  'stand', 'mount', 'bracket', 'clip', 'pin', 'pins', 'hinge', 'knob', 'handle', 'part', 'piece',
  'underbody', 'chassis', 'line', 'insert', 'plate', 'frame', 'panel', 'a', 'b', 'c', 'l', 'r']);
/** A file that is the WHOLE thing, beside its pieces. Kept, as a part marked whole. */
const WHOLE_WORDS = new Set(['complete', 'assembled', 'assembly', 'full', 'whole', 'combined', 'merged']);
/** A token that says which VERSION of the same print a file is. */
const VARIANT_RE = /^(?:v\d+|ver\d+|\d+(?:\.\d+)?(?:mm|cm|in|inch|inches|%|x)?|scaled?|small|medium|large|xl|mini|presupported|supported|unsupported|hollow|hollowed|solid)$/;

// ── Names ─────────────────────────────────────────────────────────────────

function extOf(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}
function baseName(path) { const i = path.lastIndexOf('/'); return i < 0 ? path : path.slice(i + 1); }
/** `obj_22_GuideRail.stp.stl` → `obj_22_GuideRail` (a second model extension too). */
function stemOf(name) {
  let s = name.replace(/\.[A-Za-z0-9]+$/, '');
  const inner = /\.([A-Za-z0-9]+)$/.exec(s);
  if (inner && MODEL_EXT.has(inner[1].toLowerCase())) s = s.slice(0, -inner[0].length);
  return s;
}
/** `[FDM] 01 - Dragon (v2)` → `dragon`: the Mac's `strip`. */
function strip(folder) {
  let t = String(folder).toLowerCase();
  // `[FDM]`, `(v2)`: anywhere, because packs put them at either end.
  t = t.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  // A leading `01 - `, `1.`, `02_`, `3)` — a number and then a separator.
  // (`\x29` is `)`: written so, a bare one here unbalances a bracket count.)
  t = t.replace(/^\s*\d+(?:\s+|\s*[-._\x29]+\s*)/, '');
  return t.replace(/^[ \-_.]+|[ \-_.]+$/g, '');
}
function words(name) { return strip(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean); }
function isContainer(name) {
  const w = words(name).filter((x) => isNaN(Number(x)));
  return w.length > 0 && w.every((x) => CONTAINER_WORDS.has(x) || NOT_A_NAME.has(x));
}
/** A folder name that names something (the Mac's `meaningful`). */
function meaningful(folder) {
  const trimmed = String(folder || '').trim();
  if (!trimmed) return false;
  const bare = strip(trimmed);
  if (!bare || NOT_A_NAME.has(bare) || !isNaN(Number(bare))) return false;
  return !isContainer(trimmed);
}
/** How a folder name reads as a model's name (the Mac's `display`). */
function display(folder) {
  let s = String(folder).replace(/\+/g, ' ');
  s = s.replace(/[-_](?:model[-_])?files$|[-_]stls?$/i, '');
  if (!s.includes(' ')) {
    s = s.replace(/_/g, ' ');
    if (!s.includes(' ') && (s.match(/-/g) || []).length >= 3) s = s.replace(/-/g, ' ');
  } else {
    s = s.replace(/(?<=\p{L})_(?=\p{Lu})/gu, ' ');
  }
  const bar = s.indexOf(' | ');
  if (bar > 0 && s.slice(0, bar).trim()) s = s.slice(0, bar);
  // A trailing site id: `…-1234567`.
  s = s.replace(/[-_ ]\d{5,}$/, '');
  // A trailing format word after a space: `Satoru Gojo Stls`, `Dragon files`.
  s = s.replace(/\s+(?:stls?|3mfs?|objs?|files|models?)$/i, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s || String(folder).trim();
}
/** A file name's tokens: lowercased, `obj_N_` gone, camelCase and separators split. */
function tokens(stem) {
  return stem
    .replace(/^obj_\d+_/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}.%]+/u)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
}
/** The longest prefix (≥ 4 letters, cut at a separator) shared by a share of the names. */
function sharedStem(stems, share) {
  const lows = stems.map((s) => s.toLowerCase().replace(/^obj_\d+_/, ''));
  const need = Math.ceil(lows.length * share);
  const counts = new Map();
  for (const s of lows) {
    const seen = new Set();
    // Every prefix that ends where a word ends.
    for (let i = 4; i <= s.length; i++) {
      if (i === s.length || /[^a-z0-9]/.test(s[i]) || (/[a-z]/.test(s[i - 1]) && /[0-9]/.test(s[i]))) {
        const p = s.slice(0, i).replace(/[^a-z0-9]+$/, '');
        if (p.length >= 4 && !seen.has(p)) { seen.add(p); counts.set(p, (counts.get(p) || 0) + 1); }
      }
    }
  }
  let best = '';
  for (const [p, n] of counts) if (n >= need && p.length > best.length) best = p;
  return best;
}

// ── Grouping ──────────────────────────────────────────────────────────────

/** Folders, root first, with trailing format/state folders folded away. */
function unitOf(dirs) {
  const d = dirs.slice();
  while (d.length > 1 && !meaningful(d[d.length - 1])) d.pop();
  return d;
}

function classifyUnit(unitName, models) {
  const stems = models.map((m) => stemOf(baseName(m.path)));
  const toks = stems.map(tokens);
  const n = models.length;
  const nameWords = new Set(words(unitName).filter((w) => w.length >= 3 && !CONTAINER_WORDS.has(w)));
  const separateWord = words(unitName).some((w) => SEPARATE_WORDS.has(w));

  // Variants: every file is the same print once the version words are gone.
  const bases = toks.map((t) => t.filter((x) => !VARIANT_RE.test(x)).join(' '));
  const sameBase = bases.every((b) => b === bases[0]) && bases[0] !== '';
  const differ = new Set(toks.map((t) => t.filter((x) => VARIANT_RE.test(x)).join(' '))).size === n;
  if (n >= 2 && sameBase && differ) return { kind: 'variants', confidence: 'sure', why: 'versions' };

  const stem = sharedStem(stems, 0.7);
  const named = nameWords.size > 0
    && toks.filter((t) => t.some((x) => nameWords.has(x))).length >= Math.ceil(n * 0.7);
  const parted = toks.filter((t) => t.some((x) => PART_WORDS.has(x))).length >= Math.ceil(n * 0.5);
  const kit = stems.filter((s) => /^obj_\d+_/i.test(s)).length >= Math.ceil(n * 0.5);
  const whole = toks.some((t) => t.some((x) => WHOLE_WORDS.has(x)));

  if (separateWord) return { kind: 'parts', confidence: 'unsure', why: 'collection-word' };
  if (n > MANY && !stem && !named && !kit) return { kind: 'parts', confidence: 'unsure', why: 'many-unrelated' };
  if (stem) return { kind: 'parts', confidence: 'sure', why: 'shared-stem' };
  if (named) return { kind: 'parts', confidence: 'sure', why: 'folder-name' };
  if (kit) return { kind: 'parts', confidence: 'sure', why: 'kit-numbers' };
  if (whole) return { kind: 'parts', confidence: 'sure', why: 'whole-file' };
  if (parted) return { kind: 'parts', confidence: 'sure', why: 'part-words' };
  return { kind: 'parts', confidence: 'unsure', why: 'no-signal' };
}

/**
 * The plan for one import.
 * @param {{path: string, size?: number}[]} files  paths relative to the
 *   chosen folder's PARENT, "/"-separated — so the chosen folder's own name
 *   is the first segment (a zip: its unpacked folder's name).
 */
function plan(files) {
  const units = new Map();          // unit path → { dirs, models, pictures, notes, left }
  const unitFor = (dirs) => {
    const u = unitOf(dirs);
    const key = u.join('/');
    if (!units.has(key)) units.set(key, { dirs: u, models: [], pictures: [], notes: [], left: [] });
    return units.get(key);
  };
  for (const f of Array.isArray(files) ? files : []) {
    if (!f || typeof f.path !== 'string' || !f.path) continue;
    const path = f.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = path.split('/');
    const name = parts[parts.length - 1];
    if (name.startsWith('.')) continue;
    const ext = extOf(name);
    const u = unitFor(parts.slice(0, -1));
    const entry = { path, size: Number(f.size) || 0 };
    if (MODEL_EXT.has(ext)) u.models.push(entry);
    else if (IMAGE_EXT.has(ext)) u.pictures.push(path);
    else if (NOTE_EXT.has(ext) && entry.size > 0 && entry.size <= NOTE_MAX_BYTES) u.notes.push(path);
    else if (DOC_EXT.has(ext)) u.left.push(path);
  }

  // Pictures, notes and documents in a unit with no models belong to the
  // nearest unit above or below that has them (renders/ beside STLs/ fold to
  // the same unit already; a collection's own PDF stays with the collection).
  const withModels = [...units.entries()].filter(([, u]) => u.models.length);
  const modelUnitKeys = withModels.map(([k]) => k);

  const groups = [];
  const left = [];
  const collectionCount = new Map();
  for (const [key, u] of withModels) {
    const parentDirs = u.dirs.slice(0, -1);
    const parentKey = parentDirs.join('/');
    // Siblings: other model units under the same meaningful parent.
    collectionCount.set(parentKey, (collectionCount.get(parentKey) || 0) + 1);
  }

  for (const [key, u] of withModels) {
    const sorted = u.models.slice().sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    const unitName = u.dirs.length ? u.dirs[u.dirs.length - 1] : '';
    const parentDirs = u.dirs.slice(0, -1);
    const parentName = parentDirs.length ? parentDirs[parentDirs.length - 1] : '';
    const siblings = collectionCount.get(parentDirs.join('/')) || 0;

    // The collection: meaningful ancestors, when the parent holds two or more
    // prints. One print alone in a named folder takes that folder's name.
    let groupPath = null;
    let name = display(unitName || stemOf(baseName(sorted[0].path)));
    if (parentName && meaningful(parentName)) {
      if (siblings >= 2) {
        groupPath = parentDirs.filter(meaningful).map(display).join('/') || null;
      } else if (!meaningful(unitName) || /\b(stls?|files)\b/i.test(unitName)) {
        name = display(parentName);
      }
    }
    if (!meaningful(unitName) && !(parentName && meaningful(parentName))) {
      // Loose files in a folder that names nothing (Downloads): each its own.
      for (const m of sorted) {
        groups.push(single(m, u, null));
      }
      left.push(...u.left);
      continue;
    }
    if (sorted.length === 1) {
      const g = single(sorted[0], u, groupPath);
      g.name = name;
      groups.push(g);
      continue;
    }
    const c = classifyUnit(unitName || name, sorted);
    const whole = sorted.filter((m) => tokens(stemOf(baseName(m.path))).some((x) => WHOLE_WORDS.has(x))).map((m) => m.path);
    groups.push({
      key, name, unit: key, groupPath, kind: c.kind,
      files: sorted.map((m) => m.path), whole: c.kind === 'parts' ? whole : [],
      pictures: u.pictures.slice().sort(), notes: u.notes.slice().sort(), leftInFolder: u.left.slice().sort(),
      confidence: c.confidence, why: c.why,
    });
  }
  // Documents in folders that hold no model: the collection's, left in the folder.
  for (const [key, u] of units) if (!u.models.length) left.push(...u.left, ...u.notes);

  const needsReview = groups.some((g) => g.kind !== 'single' || g.groupPath || g.confidence === 'unsure');
  const result = { groups, leftInFolder: left.sort(), needsReview };
  result.modelCount = modelCount(result, {});
  return result;

  function single(m, u, groupPath) {
    return {
      key: m.path, name: display(stemOf(baseName(m.path))), unit: u.dirs.join('/'), groupPath,
      kind: 'single', files: [m.path], whole: [], pictures: [], notes: [], leftInFolder: [],
      confidence: 'sure', why: 'one-file',
    };
  }
}

/** The answer a group has: the shop's, else Combine when sure, Keep separate when not. */
function choiceOf(group, choices) {
  const c = choices && choices[group.key];
  if (c === 'combine' || c === 'separate') return c;
  return group.confidence === 'unsure' ? 'separate' : 'combine';
}

/** Models the import will make, with these choices. */
function modelCount(result, choices) {
  let n = 0;
  for (const g of (result && result.groups) || []) {
    if (g.kind === 'single') n += 1;
    else if (g.kind === 'variants') n += g.files.length;   // separate records, one stack
    else n += choiceOf(g, choices) === 'combine' ? 1 : g.files.length;
  }
  return n;
}

/** FNV-1a, 32 bit, hex: stable and the same in every runtime. */
function fnv(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
/** A remembered answer's key: the folder and the set of its file names. */
function choiceKey(root, names) {
  const list = (Array.isArray(names) ? names : []).map(String).sort();
  return fnv(String(root || '') + '\n' + list.join('\n'));
}

const api = { plan, modelCount, choiceOf, choiceKey, display, meaningful, NOTE_MAX_BYTES, MANY };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytImportGrouping = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
