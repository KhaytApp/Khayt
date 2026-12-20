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

  /** ProductPhotos.safe: each UTF-16 unit an ASCII letter, digit, `_` or `-` stays; any other is `_`. */
  function safe(raw) {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
      out += ok ? raw[i] : '_';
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

  const api = { FOLDER, KEY, safe, leaf, coverOf, covers, kindOf, isUnder, pick };
  Object.assign(global, { KhaytGroupCover: api });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
