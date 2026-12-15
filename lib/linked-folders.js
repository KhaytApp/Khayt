'use strict';

/**
 * The book's list of linked folders, `settings.printLibrary.linked`, read and written by more
 * than one computer (parity item 7, Dec 15 2026). The desktop's side of the Mac's
 * `KhaytCore/LinkedFolderList.swift`, held to the same cases:
 * `test/fixtures/linked-folders-vectors.json`.
 *
 * A library that links a NAS or a Drive folder indexes it where it is. The list used to be plain
 * paths, all of them the Mac's. Once the desktop links folders too, one book holds several
 * computers' entries, and a path from one means nothing on another. An entry is
 *
 *     {"path": "C:\\Prints", "computer": "pc-…", "label": "Workshop PC"}
 *
 * and these rules say which entries are THIS computer's:
 *
 *   - a plain non-empty string is the MAC's: the old shape, which only the Mac ever wrote. On a
 *     PC or Linux it is always someone else's;
 *   - an object is this computer's when its `computer` is this computer's id (a random id kept
 *     OUTSIDE the book, so a restored book does not make two computers one);
 *   - everything else (another computer's entry, a shape this version does not know) is someone
 *     else's, and a write keeps it untouched, in place.
 *
 * `platform` is whose path rules apply: 'mac', 'win' or 'linux'. Pure: no fs, no path module,
 * so a renderer can load it as `KhaytLinkedFolders`.
 */
(function (global) {

  const PLATFORMS = ['mac', 'win', 'linux'];

  /** The platform of a Node `process.platform`. */
  function platformOf(nodePlatform) {
    if (nodePlatform === 'win32') return 'win';
    if (nodePlatform === 'darwin') return 'mac';
    return 'linux';
  }

  const plat = (p) => (PLATFORMS.includes(p) ? p : 'mac');

  /** The path of an entry that is this computer's, or null. */
  function mine(row, computer, platform) {
    if (typeof row === 'string') return row !== '' && plat(platform) === 'mac' ? row : null;
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const p = row.path, c = row.computer;
    if (typeof p !== 'string' || p === '' || typeof c !== 'string' || c === '' || c !== computer) return null;
    return p;
  }

  /** The paths among `rows` that are this computer's, in the book's order. */
  function own(rows, computer, platform) {
    if (!Array.isArray(rows)) return [];
    const out = [];
    for (const row of rows) {
      const p = mine(row, computer, platform);
      if (p !== null) out.push(p);
    }
    return out;
  }

  /**
   * The list after this computer's paths become `paths` (a link adds one, an unlink drops one).
   * Every entry that is not this computer's stays exactly as it was, where it was. This computer's
   * entries that are kept stay as they were too, an old plain string included; the ones dropped
   * go; a new path is added at the end with this computer's id and label.
   */
  function written(rows, computer, label, paths, platform) {
    const want = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
    const out = [];
    const kept = new Set();
    for (const row of Array.isArray(rows) ? rows : []) {
      const p = mine(row, computer, platform);
      if (p === null) { out.push(row); continue; }
      if (want.includes(p) && !kept.has(p)) { out.push(row); kept.add(p); }
    }
    for (const p of want) {
      if (p === '' || kept.has(p)) continue;
      const entry = { path: p, computer };
      if (typeof label === 'string' && label !== '') entry.label = label;
      out.push(entry);
      kept.add(p);
    }
    return out;
  }

  // `/a/./b/../c/` → `/a/c`, the way the Mac's URL.standardizedFileURL reads an absolute path.
  function posixStandard(t) {
    const abs = t.startsWith('/');
    const parts = [];
    for (const seg of t.split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { if (parts.length && parts[parts.length - 1] !== '..') parts.pop(); else if (!abs) parts.push('..'); continue; }
      parts.push(seg);
    }
    const body = parts.join('/');
    return abs ? '/' + body : (body || '.');
  }

  function norm(p, platform) {
    if (typeof p !== 'string') return '';
    const t = p.trim();
    if (t === '') return '';
    if (plat(platform) !== 'win') return posixStandard(t);
    let w = t.replace(/\//g, '\\').toLowerCase();
    // A trailing separator goes, but not a drive's own (`c:\`).
    while (Array.from(w).length > 3 && w.endsWith('\\')) w = w.slice(0, -1);
    return w;
  }

  /**
   * The folder itself, or inside it, matched on whole path parts (`/a/bc` is not under `/a/b`).
   * Paths are standardised first: surrounding spaces and a trailing separator go, and on the Mac
   * and Linux `..` is resolved. Windows matches without regard to case, with `\` and `/` both
   * separators, so `\\nas\s\x` is under `\\NAS\s`.
   */
  function under(child, dir, platform) {
    const sep = plat(platform) === 'win' ? '\\' : '/';
    const c = norm(child, platform), d = norm(dir, platform);
    if (c === '' || d === '') return false;
    return c === d || c.startsWith(d.endsWith(sep) ? d : d + sep);
  }

  /** An absolute path on that platform: `/…` on the Mac and Linux; `C:\…` or `\\NAS\…` on Windows. */
  function absolute(p, platform) {
    if (typeof p !== 'string') return false;
    if (plat(platform) !== 'win') return p.startsWith('/');
    return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('//');
  }

  /**
   * Is a linked record's path this computer's: an absolute path on this platform inside one of
   * this computer's linked folders. A PC's `C:\…` is never the Mac's, and a Mac's `/Users/…` never
   * a PC's.
   */
  function linkedHere(p, linked, platform) {
    if (typeof p !== 'string' || p === '' || !absolute(p, platform)) return false;
    return (Array.isArray(linked) ? linked : []).some((d) => typeof d === 'string' && d !== '' && under(p, d, platform));
  }

  /**
   * A folder that may not be linked: inside the library's own folders or around them. Those are
   * the vault, and linking them would index every model twice.
   */
  function refusedAsVault(folder, roots, platform) {
    return (Array.isArray(roots) ? roots : []).some((r) => typeof r === 'string' && r !== ''
      && (under(folder, r, platform) || under(r, folder, platform)));
  }

  /**
   * WHY a folder is refused, for the sentence the shop reads (Turki, Dec 15): 'inside' for the
   * library's own folder or one in it ("it is indexed already"), 'holds' for a folder around the
   * library's ("link a folder inside it instead"), null when it may be linked. Refused exactly
   * when `refusedAsVault` is; inside wins when both hold (the same folder).
   */
  function vaultRefusal(folder, roots, platform) {
    const list = (Array.isArray(roots) ? roots : []).filter((r) => typeof r === 'string' && r !== '');
    if (list.some((r) => under(folder, r, platform))) return 'inside';
    if (list.some((r) => under(r, folder, platform))) return 'holds';
    return null;
  }

  /** The folder a linked entry names: a plain string (the Mac's) or an object's `path`. */
  function rootOf(link) {
    if (typeof link === 'string') return link !== '' ? link : null;
    if (link && typeof link === 'object' && !Array.isArray(link) && typeof link.path === 'string' && link.path !== '') return link.path;
    return null;
  }

  /**
   * A file's path under the linked folder it was found in, with `/` between the parts, or null
   * when it is not inside that folder (or is the folder itself). Case is kept: whether it counts
   * is sameModel's question.
   */
  function relativeIn(p, root, platform) {
    if (typeof p !== 'string' || typeof root !== 'string') return null;
    if (!absolute(p.trim(), platform) || !absolute(root.trim(), platform) || !under(p, root, platform)) return null;
    let rel;
    if (plat(platform) === 'win') {
      const strip = (s) => { let w = s.trim().replace(/\//g, '\\'); while (Array.from(w).length > 3 && w.endsWith('\\')) w = w.slice(0, -1); return w; };
      const f = strip(p), r = strip(root);
      rel = f.slice((r.endsWith('\\') ? r : r + '\\').length).replace(/\\/g, '/');
    } else {
      const f = posixStandard(p.trim()), r = posixStandard(root.trim());
      rel = f.slice((r.endsWith('/') ? r : r + '/').length);
    }
    return rel !== '' ? rel : null;
  }

  /**
   * Turki's rule (b), Dec 15: a NAS or shared folder linked on two computers is ONE set of models.
   * Two library entries are the same model when both
   *   1. their paths under the folder each was linked from are equal (separators made `/`; case
   *      folded when either side is Windows or a Mac, whose disks ignore case by default; as-is
   *      only Linux to Linux), and
   *   2. the file's content hash is equal.
   * A missing hash, a path outside its link, or a link that names no folder is never the same:
   * the library shows both rather than hide one.
   *
   * A side is `{ platform, link, path, hash }`, `link` being the linked entry it was found under:
   * a plain string (the Mac's) or `{path, computer, label}`.
   */
  function sameModel(a, b) {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const ha = typeof a.hash === 'string' ? a.hash.trim() : '';
    const hb = typeof b.hash === 'string' ? b.hash.trim() : '';
    if (ha === '' || ha !== hb) return false;
    const ra = relativeIn(a.path, rootOf(a.link), a.platform);
    const rb = relativeIn(b.path, rootOf(b.link), b.platform);
    if (ra === null || rb === null) return false;
    const fold = plat(a.platform) !== 'linux' || plat(b.platform) !== 'linux';
    // NFC: a Mac spells é as e + an accent, a PC as one letter; the Mac's String == already counts them equal.
    const ca = ra.normalize('NFC'), cb = rb.normalize('NFC');
    return fold ? ca.toLowerCase() === cb.toLowerCase() : ca === cb;
  }

  const api = { PLATFORMS, platformOf, mine, own, written, under, absolute, linkedHere, refusedAsVault, vaultRefusal, rootOf, relativeIn, sameModel };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLinkedFolders = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
