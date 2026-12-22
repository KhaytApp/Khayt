'use strict';
/**
 * What each folder of a linked folder IS — a collection, a print, a part of a
 * print, a format, or pictures — and so which group each model belongs in.
 *
 * The desktop's side of the Mac's `PrintSort.swift` and the parts of its
 * `ImportGrouping.swift` that it reads by (D7 step 2, Dec 2026). The Mac stays
 * Swift; the two are held to the same cases, `test/fixtures/linked-sort-vectors.json`,
 * transcribed from the Mac's own tests. Change a rule here only with the Swift.
 *
 * A model's group is its PRINT's name, plus at most one part/size level
 * (`Life Size Gambit/Large Cuts`). Collections (a Patreon tier, a month, a
 * pack) never appear in it: the outermost becomes a TAG. Formats (`STLs`,
 * `Colored 3MFs`) and pictures (`Renders`) are looked through.
 *
 * Pure: names and counts in, roles and placements out. No fs, no clock, so a
 * renderer can load it as `KhaytPrintSort`.
 *
 * ── SWIFT'S TEXT RULES, KEPT ──────────────────────────────────────────────
 * The Swift reads names by Character (a grapheme), compares strings by
 * canonical equivalence, parses numbers with `Double(String)` and sorts like
 * Finder (`localizedStandardCompare`). The helpers below reproduce each, so
 * an accented or Arabic folder name is read the same on both computers.
 */
(function (global) {

  // ── Swift text helpers ────────────────────────────────────────────────────

  const SEG = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;

  /** A string's Characters (grapheme clusters), as Swift iterates them. */
  function chars(s) {
    const str = String(s);
    if (SEG) return Array.from(SEG.segment(str), (x) => x.segment);
    return Array.from(str);
  }

  const RE_ALPHA = /^\p{Alphabetic}/u;
  const RE_NUM = /^\p{N}/u;
  const RE_UPPER1 = /^\p{Uppercase}$/u;
  const RE_LOWER1 = /^\p{Lowercase}$/u;

  /** `Character.isLetter`: the first scalar is Alphabetic. */
  const isLetter = (c) => RE_ALPHA.test(c);
  /** `Character.isNumber`: the first scalar has a numeric type. */
  const isNumberChar = (c) => RE_NUM.test(c);
  const single = (c) => Array.from(c).length === 1;
  /** `Character.isUppercase`. */
  function isUpper(c) {
    if (single(c) && RE_UPPER1.test(c)) return true;
    return c === c.toUpperCase() && c !== c.toLowerCase();
  }
  /** `Character.isLowercase`. */
  function isLower(c) {
    if (single(c) && RE_LOWER1.test(c)) return true;
    return c === c.toLowerCase() && c !== c.toUpperCase();
  }

  /** `CharacterSet.whitespaces`: Zs and tab. */
  const WS = '[\\p{Zs}\\t]';
  const RE_TRIM_WS = new RegExp(`^${WS}+|${WS}+$`, 'gu');
  const trimWs = (s) => String(s).replace(RE_TRIM_WS, '');

  /** `trimmingCharacters(in: CharacterSet(charactersIn: set))`. */
  function trimSet(s, set) {
    const a = Array.from(String(s));
    let i = 0, j = a.length;
    while (i < j && set.includes(a[i])) i++;
    while (j > i && set.includes(a[j - 1])) j--;
    return a.slice(i, j).join('');
  }

  /** `Double(String) != nil`, for the strings these rules ask about. */
  const RE_DOUBLE = /^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|0[xX](?:[0-9a-fA-F]+\.?[0-9a-fA-F]*|\.[0-9a-fA-F]+)(?:[pP][+-]?\d+)?|inf|infinity|nan)$/i;
  const isDouble = (s) => RE_DOUBLE.test(String(s));

  const nfc = (s) => String(s).normalize('NFC');

  /** Swift `String <`: by Unicode scalars of the canonical form. */
  function scalarLess(a, b) {
    const x = Array.from(nfc(a)), y = Array.from(nfc(b));
    const n = Math.min(x.length, y.length);
    for (let i = 0; i < n; i++) {
      if (x[i] !== y[i]) return x[i].codePointAt(0) < y[i].codePointAt(0);
    }
    return x.length < y.length;
  }
  const scalarCompare = (a, b) => (scalarLess(a, b) ? -1 : scalarLess(b, a) ? 1 : 0);

  const COLLATOR = typeof Intl !== 'undefined'
    ? new Intl.Collator('en', { numeric: true, sensitivity: 'accent' }) : null;
  /** `localizedStandardCompare`, as Finder sorts: case-blind, numbers by value. */
  function finderCompare(a, b) {
    const r = COLLATOR ? COLLATOR.compare(a, b) : 0;
    return r !== 0 ? r : scalarCompare(a, b);
  }

  const setOf = (arr) => new Set(arr);
  const subset = (a, b) => { for (const x of a) if (!b.has(x)) return false; return true; };
  const setEq = (a, b) => a.size === b.size && subset(a, b);
  const disjoint = (a, b) => { for (const x of a) if (b.has(x)) return false; return true; };
  const u16 = (s) => String(s).length;

  /** NSString `lastPathComponent` for the keys here (no trailing slash). */
  const lastComponent = (p) => { const s = String(p); const i = s.lastIndexOf('/'); return i < 0 ? s : s.slice(i + 1); };
  /** NSString `deletingLastPathComponent`. */
  const parentOf = (p) => { const s = String(p); const i = s.lastIndexOf('/'); return i < 0 ? '' : s.slice(0, i); };
  /** NSString `deletingPathExtension` of a file name. */
  function dropExtension(name) {
    const s = String(name);
    const i = s.lastIndexOf('.');
    return i > 0 && i < s.length - 1 ? s.slice(0, i) : s;
  }
  /** NSString `pathExtension` of a file name. */
  function extensionOf(name) {
    const s = String(name);
    const i = s.lastIndexOf('.');
    return i > 0 && i < s.length - 1 ? s.slice(i + 1) : '';
  }

  // ── ImportGrouping: the words ─────────────────────────────────────────────

  const notAName = setOf([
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

  const SEPARATOR = '/';

  const containerWords = setOf([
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

  const decorationWords = setOf([
    'patreon', 'tier', 'tiers', 'pack', 'packs', 'bundle', 'bundles',
    'release', 'releases', 'free',
  ]);

  const D = '\\p{Nd}';
  // Bracket characters escaped (\x28 ( \x29 ) \x5B [ \x5D ]) so every ( [ { in this file has its pair:
  // test/global-script-scope.test.js counts them to find the IIFE's end. Same pattern.
  const RE_BRACKETS = /[\x5B\x28][^\x5D\x29]*[\x5D\x29]/gu;
  const RE_LEAD_NUMBER = new RegExp(`^\\s*${D}+(?:\\s+|\\s*[-._\\x29]+\\s*)`, 'u');

  /** Lowercased, with leading numbering and bracketed tags removed. */
  function strip(folder) {
    let text = String(folder).toLowerCase();
    text = text.replace(RE_BRACKETS, ' ');
    text = text.replace(RE_LEAD_NUMBER, '');
    return trimSet(text, ' -_.');
  }

  /** The lowercased words of a folder name, decoration (`strip`) gone first. */
  function words(name) {
    const out = [];
    let cur = '';
    for (const c of chars(strip(name))) {
      if (isLetter(c) || isNumberChar(c)) cur += c;
      else if (cur) { out.push(nfc(cur)); cur = ''; }
    }
    if (cur) out.push(nfc(cur));
    return out;
  }

  /** Every word packaging (numbers aside), and at least one word. */
  function isContainer(name) {
    const w = words(name).filter((x) => !isDouble(x));
    return w.length > 0 && w.every((x) => containerWords.has(x) || notAName.has(x));
  }

  /** `meaningful` by the list alone (the first rule, kept for `V1`). */
  function meaningfulV1(folder) {
    const trimmed = trimWs(folder);
    if (!trimmed) return null;
    const bare = nfc(strip(trimmed));
    if (!bare || notAName.has(bare)) return null;
    if (isDouble(bare)) return null;
    return trimmed;
  }

  /** The folder name as a group, or null when it says nothing about a model. */
  function meaningful(folder) {
    const named = meaningfulV1(folder);
    return named !== null && !isContainer(named) ? named : null;
  }

  /** What a level names once its wrapping is gone. */
  function core(name) {
    return setOf(words(name).filter((w) => !containerWords.has(w) && !decorationWords.has(w)));
  }

  const RE_MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\p{Nd}{2,4}$/u;
  const WRAPPER_MARKS = setOf(['tier', 'tiers', 'pack', 'packs', 'bundle', 'bundles', 'patreon',
    'release', 'releases', 'delivery', 'files', 'file']);

  /** A pack's own folder: a tier, a pack, a Patreon drop, "… Files", a month. */
  function isWrapper(name) {
    const w = words(name);
    if (w.some((x) => WRAPPER_MARKS.has(x))) return true;
    return w.some((x) => RE_MONTH.test(x));
  }

  const RE_SLUG_TAIL = /[-_](?:model[-_])?files$|[-_]stls?$/i;
  const RE_US_CAP = /(?<=\p{L})_(?=\p{Lu})/gu;

  /** A folder name with a download site's spelling undone. */
  function display(folder) {
    let s = String(folder).split('+').join(' ');
    s = s.replace(RE_SLUG_TAIL, '');
    if (!s.includes(' ')) {
      s = s.split('_').join(' ');
      if (!s.includes(' ') && (s.match(/-/g) || []).length >= 3) s = s.split('-').join(' ');
    } else {
      s = s.replace(RE_US_CAP, ' ');
    }
    const bar = s.indexOf(' | ');
    if (bar >= 0) {
      const head = s.slice(0, bar);
      if (trimWs(head)) s = head;
    }
    s = trimWs(s.replace(/\s+/gu, ' '));
    return s ? s : trimWs(folder);
  }

  const tooLong = (levels) => u16(levels.join(SEPARATOR)) > 60;

  function fittingV1(levels) {
    const kept = levels.slice();
    while (kept.length > 2 && tooLong(kept)) kept.splice(kept.length - 2, 1);
    if (kept.length === 2 && tooLong(kept)) kept.shift();
    return kept.join(SEPARATOR);
  }

  function fitting(levels) {
    const kept = levels.slice();
    while (tooLong(kept) && kept.length > 1) {
      let i = -1;
      for (let k = kept.length - 2; k >= 0; k--) if (isWrapper(kept[k])) { i = k; break; }
      if (i < 0) break;
      kept.splice(i, 1);
    }
    return fittingV1(kept);
  }

  /** Levels repeating the one above fold into it; packaging levels are walked through. */
  function folded(raw) {
    const out = [];
    for (const folder of raw) {
      const named = meaningful(folder);
      if (named === null) continue;
      const shown = display(named);
      const mine = core(shown);
      if (mine.size === 0) continue;
      if (out.length && subset(mine, core(out[out.length - 1]))) continue;
      out.push(shown);
    }
    return out;
  }

  /**
   * The folders between the linked folder and a model, as written (relative
   * path, `/`-separated). `chosenName` is put first when given (an IMPORTED
   * folder's own name); a linked folder's groups start below it.
   */
  function rawLevels(rel, chosenName) {
    const parts = String(rel).split('/').filter(Boolean);
    const below = parts.slice(0, -1);
    return (chosenName != null ? [chosenName] : []).concat(below);
  }

  /** The counting: a folder is a project only when it holds two models or more. */
  function countPlacements(files, levelsOf, fit) {
    const lv = new Map();
    for (const f of files) if (!lv.has(f)) lv.set(f, levelsOf(f));
    const count = new Map();
    for (const levels of lv.values()) {
      for (let d = 0; d < levels.length; d++) {
        const k = levels.slice(0, d + 1).join('\u0001');
        count.set(k, (count.get(k) || 0) + 1);
      }
    }
    const out = {};
    for (const [file, levels] of lv) {
      const kept = [], collapsed = [];
      for (let d = 0; d < levels.length; d++) {
        const k = levels.slice(0, d + 1).join('\u0001');
        if ((count.get(k) || 0) >= 2) kept.push(levels[d]); else collapsed.push(levels[d]);
      }
      out[file] = { group: kept.length ? fit(kept) : null, title: collapsed.length ? collapsed.join(' – ') : null };
    }
    return out;
  }

  /**
   * The two rules a linked folder's records were filed by before PrintSort,
   * for `LinkedRegroup` to tell an app-given group from the shop's own:
   * `v1` (the linked folder's name first, the list alone, the old trim) and
   * `v2` (alpha.66: `ImportGrouping.placements` without the linked folder's name).
   */
  function oldPlacements(rels, rootName) {
    return {
      v1: countPlacements(rels, (r) => rawLevels(r, rootName).map(meaningfulV1).filter((x) => x !== null), fittingV1),
      v2: countPlacements(rels, (r) => folded(rawLevels(r, null)), fitting),
    };
  }

  // ── PrintSort: the words ──────────────────────────────────────────────────

  const ROLES = ['collection', 'print', 'part', 'format', 'assets'];

  const galleries = ['images', 'image', 'photos', 'photo', 'pictures', 'pics', 'renders', 'render', 'gallery'];
  const assetNames = setOf(galleries.concat([
    'media', 'documentation', 'docs', 'doc', 'instructions', 'instruction', 'previews', 'preview',
    'thumbnails', 'thumbs', 'textures', 'texture', 'guide', 'guides',
  ]));

  const formatWords = setOf([
    'orientation', 'oriented', 'printfiles', 'stlfiles', 'not', 'no', 'colors', 'colours',
    'multicolored', 'multicoloured', 'painted', 'unpainted', 'ams',
  ]);

  const partWords = setOf([
    'poster', 'posters', 'card', 'cards', 'mini', 'small', 'smaller', 'large', 'larger', 'big',
    'bigger', 'concert', 'size', 'sizes', 'sized', 'inch', 'inches', 'cm', 'mm', 'ft', 'feet',
    'foot', 'scale', 'scaled', 'cut', 'cuts', 'uncut', 'version', 'versions', 'variant',
    'variants', 'alternate', 'alternative', 'left', 'right', 'body', 'head', 'arm', 'arms',
    'leg', 'legs', 'base', 'clean', 'damaged', 'full', 'half', 'piece', 'pieces', 'top',
    'bottom', 'front', 'back', 'side', 'waist', 'torso', 'life', 'toy', 'standard', 'deluxe',
  ]);

  const collectionWords = setOf([
    'tier', 'tiers', 'pack', 'packs', 'bundle', 'bundles', 'rewards', 'reward', 'collection',
    'collections', 'release', 'releases', 'delivery', 'giga', 'free', 'themes',
    'drop', 'drops',
  ]);

  function isAssetName(name) {
    const w = words(name);
    return w.length > 0 && w.every((x) => assetNames.has(x) || x === 'and');
  }

  const RE_FORMAT_HEAD = /^(stls?|3mfs?)[a-z]/;

  function isFormatName(name, printCore) {
    const pc = printCore || new Set();
    if (meaningful(name) === null) return true;
    if (RE_FORMAT_HEAD.test(String(name).toLowerCase())) return true;
    const w = words(name).filter((x) => !isDouble(x) && !pc.has(x));
    if (w.length === 0) return pc.size > 0 && setEq(core(name), pc);
    return w.every((x) => containerWords.has(x) || notAName.has(x) || formatWords.has(x) || decorationWords.has(x))
      && w.some((x) => containerWords.has(x) || formatWords.has(x) || notAName.has(x));
  }

  function isCollectionName(name) {
    const w = words(name);
    if (w.some((x) => collectionWords.has(x))) return true;
    return w.some((x) => RE_MONTH.test(x));
  }

  const isDownloadSlug = (name) => RE_SLUG_TAIL.test(String(name));
  const isPurePackaging = (name) => isFormatName(name, new Set());

  const RE_PART_CODE = /^(v\p{Nd}+|\p{Nd}+(cm|mm|in|ft|x)?|x\p{Nd}+)$/u;

  function isPartName(name, printCore) {
    const pc = printCore || new Set();
    const w = words(name).filter((x) => !pc.has(x));
    if (w.some((x) => partWords.has(x))) return true;
    if (w.some((x) => RE_PART_CODE.test(x)) && w.length <= 2) return true;
    return false;
  }

  const RE_NUMBERED = /^\p{Nd}{1,3}\s*[-._\x29 ]/u;
  const isNumbered = (name) => RE_NUMBERED.test(trimWs(name));

  function sameThing(a, b) {
    const x = core(a), y = core(b);
    if (!x.size || !y.size) return false;
    return subset(x, y) || subset(y, x);
  }

  // ── The tree ──────────────────────────────────────────────────────────────

  /**
   * A linked folder as names and counts, from the RELATIVE paths of its models
   * and pictures. `nodes[key]`: { name, children, models, under, images, samples }.
   */
  function tree(models, images) {
    const nodes = { '': { name: '', children: [], models: 0, under: 0, images: [], samples: [] } };
    const add = (rel, model) => {
      const parts = String(rel).split('/').filter(Boolean);
      if (!parts.length) return;
      const file = parts[parts.length - 1];
      let key = '';
      if (model) nodes[key].under += 1;
      for (const folder of parts.slice(0, -1)) {
        const child = key ? key + '/' + folder : folder;
        if (!nodes[child]) {
          nodes[child] = { name: folder, children: [], models: 0, under: 0, images: [], samples: [] };
          nodes[key].children.push(child);
        }
        if (model) nodes[child].under += 1;
        key = child;
      }
      if (model) {
        nodes[key].models += 1;
        if (nodes[key].samples.length < 5) nodes[key].samples.push(file);
      } else {
        nodes[key].images.push(file);
      }
    };
    for (const r of models || []) add(r, true);
    for (const r of images || []) add(r, false);
    for (const k of Object.keys(nodes)) {
      nodes[k].children.sort(finderCompare);
      nodes[k].images.sort(finderCompare);
    }
    return nodes;
  }

  /** Folder keys, parents before children. */
  function folders(t) {
    return Object.keys(t).filter((k) => k !== '').sort((a, b) => {
      const x = a.split('/').length, y = b.split('/').length;
      return x !== y ? x - y : finderCompare(a, b);
    });
  }

  // ── Classifying ───────────────────────────────────────────────────────────

  function markAll(t, key, role, roles) {
    for (const child of (t[key] && t[key].children) || []) {
      roles[child] = role;
      markAll(t, child, role, roles);
    }
  }

  function isContent(t, key, pc) {
    const n = t[key];
    if (!n || n.under <= 0 || isAssetName(n.name)) return false;
    return !isFormatName(n.name, pc);
  }

  function walkPrint(t, key, pc, answers, roles) {
    const node = t[key];
    const kids = (node && node.children) || [];
    const content = kids.filter((c) => isContent(t, c, pc));
    for (const child of kids) {
      const c = t[child];
      if (!c) continue;
      let role;
      if (c.under === 0 || isAssetName(c.name)) role = 'assets';
      else if (isFormatName(c.name, pc)) role = 'format';
      else if (content.length === 1 && node.models === 0 && sameThing(node.name, c.name)
        && !isPartName(c.name, pc)) role = 'format';
      else role = 'part';
      const said = answers[child];
      if (ROLES.includes(said) && said !== 'collection' && said !== 'print' && (said !== 'assets' || c.under === 0)) role = said;
      roles[child] = role;
      walkPrint(t, child, pc, answers, roles);
    }
  }

  function hasPictures(t, key) {
    const n = t[key];
    if (!n) return false;
    if (n.images.length) return true;
    return n.children.some((c) => {
      const cn = t[c];
      if (!cn || !isAssetName(cn.name)) return false;
      return cn.images.length > 0 || cn.children.some((g) => t[g] && t[g].images.length > 0);
    });
  }

  function packedContent(t, key, pc, packed) {
    const out = [];
    for (const child of (t[key] && t[key].children) || []) {
      const c = t[child];
      if (!c || c.under <= 0 || isAssetName(c.name)) continue;
      if (isFormatName(c.name, pc)) {
        for (const x of packedContent(t, child, pc, packed || isPurePackaging(c.name))) out.push(x);
      } else {
        out.push({ key: child, packed: !!packed });
      }
    }
    return out;
  }

  const content = (t, key, pc) => packedContent(t, key, pc, false).map((x) => x.key);

  function ownModels(t, key, pc) {
    const n = t[key];
    if (!n) return 0;
    let count = n.models;
    for (const child of n.children) {
      const c = t[child];
      if (!c || c.under <= 0 || isAssetName(c.name) || !isFormatName(c.name, pc)) continue;
      count += ownModels(t, child, pc);
    }
    return count;
  }

  function hasFormats(t, key) {
    const n = t[key];
    if (!n) return false;
    const mine = core(n.name);
    return n.children.some((c) => {
      const cn = t[c];
      if (!cn || cn.under <= 0 || isAssetName(cn.name)) return false;
      return isFormatName(cn.name, mine);
    });
  }

  function topRole(t, key, memo) {
    if (Object.prototype.hasOwnProperty.call(memo, key)) return memo[key];
    const role = decideTop(t, key, memo);
    memo[key] = role;
    return role;
  }

  function decideTop(t, key, memo) {
    const node = t[key];
    if (!node) return 'assets';
    if (node.under === 0 || isAssetName(node.name)) return 'assets';
    if (isFormatName(node.name)) return 'format';
    const mine = core(node.name);
    const packed = packedContent(t, key, mine, false);
    const kids = packed.map((x) => x.key);
    const own = ownModels(t, key, mine);
    if (kids.length === 0) return 'print';
    const pictures = hasPictures(t, key);
    const wrapper = isCollectionName(node.name);
    if (isDownloadSlug(node.name) && !wrapper) return 'print';
    if (!wrapper && packed.filter((x) => x.packed).length * 2 > kids.length) return 'print';

    if (kids.length === 1 && own === 0) {
      const only = kids[0];
      const child = t[only];
      const plain = !hasPictures(t, only) && !hasFormats(t, only)
        && content(t, only, core(child.name)).length === 0;
      if (pictures && !wrapper) return 'print';
      if (plain) {
        const packaging = words(child.name).some((w) => containerWords.has(w) || notAName.has(w));
        return !wrapper && (packaging || sameThing(node.name, child.name) || isPartName(child.name, mine))
          ? 'print' : 'collection';
      }
      return topRole(t, only, memo) === 'print' && !wrapper ? 'print' : 'collection';
    }

    const kidsPictures = kids.filter((k) => hasPictures(t, k)).length;
    if (pictures && kidsPictures * 2 < kids.length && !wrapper) return 'print';
    if (kidsPictures >= 2 && kidsPictures * 3 >= kids.length) return 'collection';
    const parts = kids.filter((k) => isPartName(t[k].name, mine)).length;
    if (parts * 2 > kids.length && !wrapper) return 'print';
    if (kids.filter((k) => isNumbered(t[k].name)).length * 2 > kids.length && !wrapper) return 'print';
    const kidsFormats = kids.filter((k) => hasFormats(t, k)).length;
    if (kidsFormats >= 2 && kidsFormats * 3 >= kids.length) return 'collection';
    if (own > 0 && kidsPictures === 0 && kidsFormats === 0 && !wrapper && own * 2 >= node.under - own) return 'print';
    return 'collection';
  }

  /**
   * Every folder's role, the linked folder's own ("" — always a collection)
   * included. `answers` are roles the assistant gave, by folder key; a role
   * that cannot hold where it was given is ignored and the heuristic stands.
   */
  function classify(t, answers) {
    const said = answers || {};
    const roles = { '': 'collection' };
    const memo = {};
    const walkCollection = (key) => {
      for (const child of (t[key] && t[key].children) || []) {
        let given = ROLES.includes(said[child]) ? said[child] : null;
        if (given === 'part' || (given === 'assets' && ((t[child] && t[child].under) || 0) > 0)) given = null;
        const role = given || topRole(t, child, memo);
        roles[child] = role;
        if (role === 'collection' || role === 'format') walkCollection(child);
        else if (role === 'print') walkPrint(t, child, core((t[child] && t[child].name) || ''), said, roles);
        else markAll(t, child, 'assets', roles);
      }
    };
    walkCollection('');
    return roles;
  }

  // ── Names ─────────────────────────────────────────────────────────────────

  const TAIL_WORDS = (() => {
    const s = new Set([...containerWords, ...decorationWords]);
    for (const w of ['part', 'parts', 'single', 'and', 'for', 'only', 'multi', 'mono', 'color', 'colour']) s.delete(w);
    return s;
  })();
  const SMALL_WORDS = ['and', 'of', 'the', 'for', 'in', 'with'];

  /** A folder's name as a print's group (or, `keepWrapping`, a collection's tag). */
  function cleanName(folder, keepWrapping) {
    let s = trimWs(String(folder).replace(/\s*_?@[A-Za-z0-9_.]+/gu, ' '));
    if (!new RegExp(`^(19|20)${D}${D}[ _-]`, 'u').test(s)) {
      s = s.replace(new RegExp(`^${D}{4,}[ _-]+`, 'u'), '');
    }
    s = s.replace(new RegExp(`[ _-]+${D}{5,}$`, 'u'), '');
    s = s.replace(new RegExp(`^${D}{1,3}\\s*[-._\\x29]+\\s*(?=\\S)`, 'u'), '');
    s = display(s);
    s = s.split('_').join(' ');
    const tokens = s.split(' ').filter((x) => x !== '');
    while (!keepWrapping && tokens.length > 1) {
      const last = nfc(trimSet(tokens[tokens.length - 1].toLowerCase(), '-_.()[]'));
      if (last === '' || last === '-' || last === '–' || TAIL_WORDS.has(last)) tokens.pop(); else break;
    }
    s = trimSet(tokens.join(' '), ' -_–');
    const letters = chars(s).filter(isLetter);
    if (letters.length > 4 && letters.every(isUpper)) {
      s = s.toLowerCase().split(' ').filter((x) => x !== '').map((w) => {
        if (SMALL_WORDS.includes(w)) return w;
        const c = chars(w);
        return c.length ? c[0].toUpperCase() + c.slice(1).join('') : w;
      }).join(' ');
      const c = chars(s);
      if (c.length) s = c[0].toUpperCase() + c.slice(1).join('');
    }
    s = trimWs(s.replace(/\s+/gu, ' '));
    return s ? s : trimWs(folder);
  }

  /** At most sixty UTF-16 units, cut at a word. */
  function fit(name) {
    const str = String(name);
    if (u16(str) <= 60) return str;
    let out = '';
    for (const word of str.split(' ').filter((x) => x !== '')) {
      const next = out ? out + ' ' + word : word;
      if (u16(next) > 60) break;
      out = next;
    }
    if (out) return out;
    let cut = '';
    for (const c of chars(str)) {
      if (u16(cut) + u16(c) > 60) break;
      cut += c;
    }
    return cut;
  }

  // `CharacterSet.controlCharacters`: general categories Cc and Cf.
  const RE_CONTROL = /[\p{Cc}\p{Cf}]/gu;

  /** A name the assistant gave a print, as a group may be called — or null. */
  function assistantName(raw) {
    if (typeof raw !== 'string') return null;
    const s = trimWs(raw.replace(RE_CONTROL, ' ').split('/').join(' - ').replace(/\s+/gu, ' '));
    return chars(s).some((c) => isLetter(c) || isNumberChar(c)) ? s : null;
  }

  // ── A print's pictures ────────────────────────────────────────────────────

  const heroWords = setOf(['front', 'hero', 'cover', 'main', 'thumbnail', 'thumb', 'preview']);

  function mediaPictures(t, print, roles, name) {
    const node = t[print];
    if (!node) return { sure: [], offered: [] };
    const printCore = new Set([...core(name), ...core(node.name)]);
    if (!printCore.size) return { sure: [], offered: [] };
    const otherCores = Object.keys(roles).filter((k) => roles[k] === 'print' && k !== print && t[k])
      .map((k) => core(t[k].name));
    const sure = [], loose = [];
    let contested = false;
    let above = parentOf(print);
    let hops = 0;
    while (!sure.length && !loose.length && hops < 3) {
      for (const child of (t[above] && t[above].children) || []) {
        if (!isAssetName((t[child] && t[child].name) || '')) continue;
        const find = (key) => {
          const n = t[key];
          if (!n) return;
          const c = core(n.name);
          if (c.size) {
            const exact = setEq(c, printCore);
            const near = subset(printCore, c) && c.size <= printCore.size + 1;
            const rivals = otherCores.some((o) => o.size > 0 && (setEq(o, c) || subset(o, c) || subset(c, o)));
            for (const image of n.images) {
              if (exact && !rivals) sure.push(key + '/' + image);
              else if (exact || near) { loose.push(key + '/' + image); if (rivals) contested = true; }
            }
          }
          n.children.forEach(find);
        };
        find(child);
      }
      if (above === '') break;
      above = parentOf(above);
      hops += 1;
    }
    const one = !contested && new Set(loose.map(parentOf)).size === 1;
    return { sure, offered: sure.length ? [] : loose.map((rel) => ({ rel, ticked: one })) };
  }

  /** The pictures of one print, best first, as paths below the linked folder. */
  function pictures(t, print, roles, name) {
    const node = t[print];
    if (!node) return [];
    const printCore = new Set([...core(name), ...core(node.name)]);
    const all = [];
    const walk = (key, depth, inGallery) => {
      const n = t[key];
      if (!n) return;
      const gallery = inGallery || (depth > 0 && isAssetName(n.name));
      for (const image of n.images) all.push({ rel: key + '/' + image, gallery, loose: depth === 0 });
      for (const child of n.children) walk(child, depth + 1, gallery);
    };
    walk(print, 0, false);
    if (!all.length) {
      for (const rel of mediaPictures(t, print, roles, name).sure) all.push({ rel, gallery: true, loose: false });
    }
    const stemCore = (rel) => core(lastComponent(rel).replace(/\.[^.]+$/u, ''));
    const rank = (p) => {
      const w = stemCore(p.rel);
      const named = w.size > 0 && printCore.size > 0
        && (subset(printCore, w) || (w.size >= 2 && subset(w, printCore)));
      if (named) return 0;
      if (!disjoint(w, heroWords)) return 1;
      if (p.gallery) return 2;
      if (p.loose) return 3;
      return 4;
    };
    return all.map((p, i) => ({ p, i, r: rank(p) }))
      .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.i - b.i))
      .map((x) => x.p.rel);
  }

  /** A picture inside the print named exactly as one model, by model path. */
  function modelPictures(t, print, models) {
    const byStem = new Map();
    const walk = (key) => {
      const n = t[key];
      if (!n) return;
      for (const image of n.images) {
        const stem = nfc(dropExtension(image).toLowerCase());
        if (!byStem.has(stem)) byStem.set(stem, key + '/' + image);
      }
      n.children.forEach(walk);
    };
    walk(print);
    const out = {};
    if (!byStem.size) return out;
    for (const rel of models || []) {
      if (!String(rel).startsWith(print + '/')) continue;
      const stem = nfc(dropExtension(lastComponent(rel)).toLowerCase());
      if (byStem.has(stem)) out[rel] = byStem.get(stem);
    }
    return out;
  }

  // ── Placing models ────────────────────────────────────────────────────────

  /**
   * Where every model goes: { group, title, collection, print } by relative path.
   * `names`: clean names the assistant gave prints, by folder key. `loose`:
   * models loose at the top that LooseSort put in a print, by path → print key.
   */
  function placements(t, roles, models, names, loose) {
    const given = names || {};
    const looseOf = loose || {};
    const spots = {};
    for (const rel of models) {
      const parts = String(rel).split('/').filter(Boolean).slice(0, -1);
      let key = '', collection = null, print = null, part = null;
      for (const folder of parts) {
        key = key ? key + '/' + folder : folder;
        const role = roles[key] || 'assets';
        if (role === 'collection' && print === null) { if (collection === null) collection = key; }
        else if (role === 'print' && print === null) print = key;
        else if (role === 'part' && print !== null && part === null) part = key;
      }
      if (!parts.length && Object.prototype.hasOwnProperty.call(looseOf, rel)) print = looseOf[rel];
      spots[rel] = { print, part, collection };
    }
    const spelling = new Map();
    const displayName = (key) => {
      const fromAssistant = Object.prototype.hasOwnProperty.call(given, key) ? assistantName(given[key]) : null;
      const raw = fromAssistant !== null ? fromAssistant : cleanName((t[key] && t[key].name) || key);
      const shown = fit(raw);
      const canon = [...core(shown)].sort(scalarCompare).join(' ');
      const id = canon ? canon : nfc(shown.toLowerCase());
      if (spelling.has(id)) return spelling.get(id);
      spelling.set(id, shown);
      return shown;
    };
    const ordered = models.slice().sort(finderCompare);
    const perPrint = new Map(), perPart = new Map(), partsOf = new Map();
    for (const rel of ordered) {
      const s = spots[rel];
      if (!s || s.print === null) continue;
      perPrint.set(s.print, (perPrint.get(s.print) || 0) + 1);
      if (!partsOf.has(s.print)) partsOf.set(s.print, new Set());
      partsOf.get(s.print).add(s.part === null ? '' : s.part);
      if (s.part !== null) perPart.set(s.part, (perPart.get(s.part) || 0) + 1);
    }
    const out = {};
    for (const rel of ordered) {
      const s = spots[rel];
      if (!s) continue;
      const tag = s.collection === null ? null : cleanName((t[s.collection] && t[s.collection].name) || s.collection, true);
      if (s.print === null) { out[rel] = { group: null, title: null, collection: tag, print: null }; continue; }
      const printName = displayName(s.print);
      if (perPrint.get(s.print) === 1) { out[rel] = { group: null, title: printName, collection: tag, print: s.print }; continue; }
      let group = printName, title = null;
      if (s.part !== null && (partsOf.get(s.print) || new Set()).size >= 2) {
        const partName = cleanName((t[s.part] && t[s.part].name) || s.part);
        if (perPart.get(s.part) === 1) title = partName;
        else if (partName && u16(printName + SEPARATOR + partName) <= 60) group = printName + SEPARATOR + partName;
      }
      out[rel] = { group, title, collection: tag, print: s.print };
    }
    return out;
  }

  const api = {
    ROLES, SEPARATOR,
    // Swift text rules, shared with loose-sort.js and linked-regroup.js
    text: { chars, isLetter, isNumberChar, isUpper, isLower, trimWs, trimSet, isDouble, nfc,
      scalarCompare, finderCompare, lastComponent, parentOf, dropExtension, extensionOf, u16 },
    // ImportGrouping
    strip, words, meaningful, meaningfulV1, isContainer, core, isWrapper, display, folded,
    fitting, fittingV1, oldPlacements, notAName, containerWords, decorationWords,
    // PrintSort
    isAssetName, isFormatName, isCollectionName, isDownloadSlug, isPurePackaging, isPartName,
    isNumbered, sameThing, tree, folders, classify, cleanName, fit, assistantName,
    pictures, mediaPictures, modelPictures, placements,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPrintSort = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
