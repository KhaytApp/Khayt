/**
 * The picture a library group wears: the Mac's rule, for the desktop (D7 step 2, C2).
 *
 * WHERE IT IS KEPT. Beside the group's kind, `settings.libraryGroups[path].cover`, written by the
 * Mac (LibraryGroupKind.swift GroupCover):
 *
 *     "Kings":      { "kind": "collection", "cover": { "image": "group-pictures/Kings-mf3k2.jpg" } }
 *     "Card set":   { "cover": { "model": "PF-mf3k2abc" } }
 *
 * An `image` is a small JPEG in the library folder's `group-pictures/`, named by its path inside
 * the folder; a `model` borrows that model's own picture. Settings sync, so a value from another
 * machine could say anything: only a plain file name the Mac could have written is taken (`leaf`,
 * GroupPictures.leaf), never a path.
 *
 * WHAT A GROUP SHOWS (Shop.groupThumbnail): the chosen picture when it can be shown HERE, else the
 * picture it borrows (the first of its models with a picture), else none. A chosen file that is not
 * on this computer, or a chosen model that has left the group, falls back rather than drawing a
 * blank, and nothing is ever downloaded for it (Dev Hub, Dec 20). The choice itself is kept.
 *
 * Held to test/fixtures/group-cover-vectors.json, whose `leaf` and `covers` answers are the Mac's
 * own (a Swift harness running its functions).
 */
(function (global) {
  'use strict';

  const FOLDER = 'group-pictures';
  const SEPARATOR = '/';
  const KEY = 'libraryGroups';

  const nfc = (s) => (typeof s === 'string' && typeof s.normalize === 'function' ? s.normalize('NFC') : s);

  /** ProductPhotos.safe: the last path part, each UTF-16 unit an ASCII letter, digit, `_` or `-` kept; any other `_`. */
  function safe(raw) {
    const base = lastPart(String(raw));
    let out = '';
    for (let i = 0; i < base.length; i++) {
      const c = base.charCodeAt(i);
      const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
      out += ok ? base[i] : '_';
    }
    return out;
  }

  /** NSString.lastPathComponent, for the names this reads: trailing slashes dropped, then the last part. */
  function lastPart(s) {
    let t = s;
    while (t.length > 1 && t.endsWith('/')) t = t.slice(0, -1);
    if (t === '/') return '/';
    const at = t.lastIndexOf('/');
    return at < 0 ? t : t.slice(at + 1);
  }

  /** NSString.pathExtension / deletingPathExtension, for a last part with no slash. */
  function splitExt(leaf) {
    const at = leaf.lastIndexOf('.');
    if (at <= 0 || at === leaf.length - 1) return { base: leaf, ext: '' };
    return { base: leaf.slice(0, at), ext: leaf.slice(at + 1) };
  }

  /**
   * GroupPictures.leaf: the file name inside `group-pictures/` from whatever a record said, or null.
   * Only a plain JPEG name the Mac could have written: no hidden file, no `.`/`..`, every character of
   * its name safe, and the extension `jpg` (any case).
   */
  function leaf(rel) {
    if (typeof rel !== 'string') return null;
    const name = lastPart(rel);
    if (!name || name === '.' || name === '..' || name.startsWith('.')) return null;
    const { base, ext } = splitExt(name);
    if (name !== safe(base) + '.' + ext) return null;
    if (ext.toLowerCase() !== 'jpg') return null;
    return name;
  }

  /** GroupCover(json): { image: 'group-pictures/<leaf>' } | { model: id } | null. An image is read first. */
  function coverOf(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const c = entry.cover;
    if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
    if (typeof c.image === 'string') {
      const l = leaf(c.image);
      if (l) return { image: FOLDER + '/' + l };
    }
    if (typeof c.model === 'string' && c.model !== '') return { model: c.model };
    return null;
  }

  /** GroupKinds.covers: the pictures the shop chose, by group path. A malformed entry is skipped. */
  function covers(settings) {
    const out = {};
    const map = settings && typeof settings === 'object' ? settings[KEY] : null;
    if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
    for (const path of Object.keys(map)) {
      const c = coverOf(map[path]);
      if (c) out[nfc(path)] = c;
    }
    return out;
  }

  /** GroupKinds.read + GroupKind.assumed: 'collection' only where the entry says so; any other group is 'parts'. */
  function kindOf(settings, path) {
    const map = settings && typeof settings === 'object' ? settings[KEY] : null;
    if (!map || typeof map !== 'object' || Array.isArray(map) || typeof path !== 'string') return 'parts';
    const want = nfc(path);
    for (const k of Object.keys(map)) {
      if (nfc(k) !== want) continue;
      const e = map[k];
      if (e && typeof e === 'object' && !Array.isArray(e) && (e.kind === 'parts' || e.kind === 'collection')) return e.kind;
    }
    return 'parts';
  }

  /** Shop.groupLeaf: a group path's last non-empty level, else the path itself. */
  function groupLeaf(path) {
    const parts = String(path).split(SEPARATOR).filter((x) => x !== '');
    return parts.length ? parts[parts.length - 1] : String(path);
  }

  /**
   * GroupPictures.filename: a NEW name each time a picture is set (the group's last level made safe,
   * at most 40 characters, then the moment in base 36), so a replaced picture is a different file.
   */
  function filename(path, atMs) {
    const base = safe(groupLeaf(path)).slice(0, 40);
    return (base === '' ? 'group' : base) + '-' + Math.trunc(atMs).toString(36) + '.jpg';
  }

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const normalise = (raw) => (raw == null ? '' : String(raw).replace(/\s+/g, ' ').trim().slice(0, 60).trim());
  /** LibraryFile.groupName: the folder field when it is a string, else the group (as lib/linked-regroup.js). */
  function groupNameOf(o) {
    const n = normalise(typeof o.folder === 'string' ? o.folder : (typeof o.group === 'string' ? o.group : null));
    return n ? n : null;
  }

  /** JSONValue ==: deep, object keys compared canonically and in any order. */
  function same(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) || Array.isArray(b)) {
      return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
    }
    if (typeof a === 'string' && typeof b === 'string') return nfc(a) === nfc(b);
    if (!isObj(a) || !isObj(b)) return false;
    const ka = new Map(Object.keys(a).map((k) => [nfc(k), k]));
    const kb = new Map(Object.keys(b).map((k) => [nfc(k), k]));
    if (ka.size !== kb.size) return false;
    for (const [n, k] of ka) { if (!kb.has(n) || !same(a[k], b[kb.get(n)])) return false; }
    return true;
  }

  /**
   * GroupKinds.setCover: set (or, with null, take off) one group's picture in a book's settings.
   * The entry keeps its `kind` and anything else beside it; an entry left with nothing goes; and, as
   * on every write of the map on the Mac, entries for groups no model sits under any more are pruned
   * (GroupKinds.prune, only when the book has a printFiles list). Nothing is written when nothing
   * changed, not even an empty map where the book had none.
   *   book   { settings, printFiles } (not changed)
   *   cover  { image: 'group-pictures/<leaf>' } | { model: id } | null
   * → { changed, settings (a new object when changed, else the book's own), had (the cover before) }
   */
  function setCover(book, path, cover) {
    const settings = book && isObj(book.settings) ? book.settings : {};
    if (typeof path !== 'string' || path === '') return { changed: false, settings, had: null };
    const stored = settings[KEY];
    const map = isObj(stored) ? Object.assign({}, stored) : {};
    const key = Object.keys(map).find((k) => nfc(k) === nfc(path));
    const at = key === undefined ? path : key;
    const entry = isObj(map[at]) ? Object.assign({}, map[at]) : {};
    const had = coverOf(entry);
    const next = cover ? coverOf({ cover }) : null;
    if (next) entry.cover = next; else delete entry.cover;
    if (Object.keys(entry).length) map[at] = entry; else delete map[at];
    let kept = map;
    if (book && Array.isArray(book.printFiles)) {
      const live = groupPaths(book.printFiles);
      kept = {};
      for (const k of Object.keys(map)) if (live.some((g) => isUnder(g, k))) kept[k] = map[k];
    }
    if (isObj(stored) && same(stored, kept)) return { changed: false, settings, had };
    if (stored === undefined && !Object.keys(kept).length) return { changed: false, settings, had };
    return { changed: true, settings: Object.assign({}, settings, { [KEY]: kept }), had };
  }

  /** GroupKinds.groupPaths: the group every record sits in (none for one in no group). */
  function groupPaths(rows) {
    const live = [];
    for (const o of Array.isArray(rows) ? rows : []) { if (isObj(o)) { const g = groupNameOf(o); if (g !== null) live.push(g); } }
    return live;
  }

  /** The group's models that can lend it their picture, by title, at most `limit` (Shop.groupPictureCandidates). */
  function candidates(path, models, limit) {
    const PS = typeof require === 'function' ? require('./print-sort.js') : global.KhaytPrintSort;
    const cmp = PS && PS.text && PS.text.finderCompare;
    const title = (m) => String(m.title == null ? '' : m.title);
    const list = (Array.isArray(models) ? models : []).filter((m) => m && m.picture === true && isUnder(m.group, path));
    list.sort((a, b) => (cmp ? cmp(title(a), title(b)) : title(a).localeCompare(title(b))));
    return list.slice(0, limit == null ? 20 : limit);
  }

  /** Shop.isUnder: a model whose group is `folder`, or any level below it. */
  function isUnder(group, folder) {
    if (typeof group !== 'string' || typeof folder !== 'string') return false;
    const g = nfc(group), f = nfc(folder);
    return g === f || g.startsWith(f + SEPARATOR);
  }

  /**
   * What a group's chip and header draw (Shop.groupThumbnail).
   *   path     the group's path
   *   cover    covers(settings)[path], or null
   *   members  the group's models IN THE ORDER THE LIBRARY SHOWS THEM: [{ id, group, picture }],
   *            `picture` true when the model has a picture on this computer
   *   imageHere  (rel) → true when the chosen picture file is on this computer
   * → { kind: 'image', rel } | { kind: 'model', id } | { kind: 'borrowed', id } | { kind: 'none' }
   */
  function pick(path, cover, members, imageHere) {
    const list = Array.isArray(members) ? members.filter((m) => m && typeof m === 'object' && m.id != null) : [];
    if (cover && typeof cover.image === 'string' && leaf(cover.image)) {
      const rel = FOLDER + '/' + leaf(cover.image);
      if (typeof imageHere === 'function' && imageHere(rel)) return { kind: 'image', rel };
    } else if (cover && typeof cover.model === 'string' && cover.model !== '') {
      const m = list.find((x) => String(x.id) === cover.model);
      if (m && m.picture === true && isUnder(m.group, path)) return { kind: 'model', id: m.id };
    }
    const b = list.find((x) => x.picture === true && isUnder(x.group, path));
    return b ? { kind: 'borrowed', id: b.id } : { kind: 'none' };
  }

  const api = { FOLDER, KEY, safe, leaf, coverOf, covers, kindOf, isUnder, pick, groupLeaf, filename, setCover, candidates, groupPaths };
  global.KhaytGroupCover = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
