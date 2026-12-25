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

  // ── What no computer may link, or open from a link (#3394, moved here for the Mac) ────────
  //
  // The book syncs and is restored from backups, so a linked folder named there was chosen by
  // whoever wrote that book. These rules say which folders are never linked and which files are
  // ever handed to a slicer or the system. Pure: each app resolves real paths itself and passes
  // both forms in. Held to `test/fixtures/linked-folders-vectors.json` (`linkRefusal`,
  // `systemFolders`, `openableName`) by node and by the Mac's `LinkedFolderGuard.swift`.

  /** A model a linked folder may hand to a slicer or the system: by name. Pictures are read, never opened. */
  const MODEL_NAME = /\.(3mf|stl|obj|gcode|gco)$/i;
  function openableName(p) {
    return typeof p === 'string' && MODEL_NAME.test(p);
  }

  /**
   * Folders no link may be inside or around: the system's own and the user's private ones.
   * `exact` are refused only as themselves (everything is inside `/`); `around` only when a
   * folder holds them (Documents itself may be linked, the home that holds it not).
   */
  function systemFolders(platform, home, env) {
    const e = env || {};
    if (platform === 'win') {
      const drive = (typeof e.SystemDrive === 'string' && /^[A-Za-z]:$/.test(e.SystemDrive) ? e.SystemDrive : 'C:');
      const tree = [e.windir || e.SystemRoot || drive + '\\Windows', e.ProgramFiles || drive + '\\Program Files',
        e['ProgramFiles(x86)'] || drive + '\\Program Files (x86)', e.ProgramData || drive + '\\ProgramData'];
      if (home) tree.push(...['AppData', '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config'].map((d) => home + '\\' + d));
      const around = home ? ['Documents', 'Desktop'].map((d) => home + '\\' + d) : [];
      return { exact: [drive + '\\'], tree: tree.filter((p) => typeof p === 'string' && p), around };
    }
    const tree = platform === 'mac'
      ? ['/System', '/Library', '/private', '/usr', '/bin', '/sbin', '/etc', '/var', '/tmp', '/cores', '/dev', '/Applications']
      : ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/proc', '/sys', '/dev', '/run', '/var', '/root', '/snap'];
    if (home) {
      if (platform === 'mac') tree.push(home + '/Library');
      tree.push(...['.config', '.ssh', '.local', '.aws', '.gnupg', '.kube', '.docker', '.azure'].map((d) => home + '/' + d));
    }
    // Linkable themselves (shops keep models there), never a folder around them.
    const around = home ? ['Documents', 'Desktop'].map((d) => home + '/' + d) : [];
    return { exact: ['/'], tree, around };
  }

  /**
   * Why a folder may not be linked, or null: 'inside' the library; 'system' (a system folder,
   * the user's private folders, the app's own data folder, or a folder around one); 'around'
   * the library. Asked in that order: a home folder holds both the library and the private
   * folders, and is refused as 'system'.
   *
   * `forms`: the folder and its real path (the caller resolves it). Every list in `guard` is
   * given with its real paths already added: `library` (its roots), `tree` (refused in or around;
   * the app's data folder is one of these), `around` (refused only strictly around: Documents
   * itself passes) — except `exact`, refused only as itself, as written.
   */
  function linkRefusal(forms, guard, platform) {
    const fms = (Array.isArray(forms) ? forms : []).filter((f) => typeof f === 'string' && f !== '');
    const list = (k) => (Array.isArray(guard && guard[k]) ? guard[k] : []).filter((p) => typeof p === 'string' && p !== '');
    const lib = list('library'), exact = list('exact'), tree = list('tree'), around = list('around');
    for (const f of fms) for (const r of lib) if (under(f, r, platform)) return 'inside';
    for (const f of fms) {
      if (exact.some((x) => under(f, x, platform) && under(x, f, platform))) return 'system';
      if (tree.some((g) => under(f, g, platform) || under(g, f, platform))) return 'system';
      if (around.some((g) => under(g, f, platform) && !under(f, g, platform))) return 'system';
    }
    for (const f of fms) for (const r of lib) if (under(r, f, platform)) return 'around';
    return null;
  }

  /**
   * What an unlink of `folder` does to its models. `records`: { id, path }, and `found: true` for another computer's
   * record that a scan found in it. Where the shop doesn't sync, this computer's own ones `leave` the book, as ever.
   * In a shop that syncs NONE leaves it. Another computer may link the same path, both then share one record, and
   * nothing in the book says so: settings never sync. Taking it out would take the model off the other computer's
   * jobs too. They are only hidden on this computer (`hide`, below), except those `still`, folders linked here, hold.
   * `cloud` is the book's `settings.cloud`; it keeps its shopId after signing out. `hidden`: the ids hidden already.
   */
  function unlinked(records, folder, platform, cloud, hidden, still) {
    const rows = Array.isArray(records) ? records : [];
    if (!syncs(cloud)) return { leave: recordsIn(rows.filter((r) => r && r.found !== true), folder, platform), hide: [] };
    const gone = new Set(ids(hidden)), kept = new Set((Array.isArray(still) ? still : []).flatMap((f) => recordsIn(rows, f, platform)));
    return { leave: [], hide: sorted(new Set(recordsIn(rows, folder, platform).filter((id) => !gone.has(String(id)) && !kept.has(id)))) };
  }
  /** The book goes to other computers, also while signed out: what is written now is sent later. */
  const syncs = (cloud) => !!cloud && typeof cloud === 'object' && typeof cloud.shopId === 'string' && cloud.shopId.trim() !== '';
  const recordsIn = (records, folder, platform) => (Array.isArray(records) ? records : [])
    .filter((r) => r && r.id != null && typeof r.path === 'string' && under(r.path, folder, platform)).map((r) => r.id);
  const ids = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : []);
  const sorted = (set) => Array.from(set).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  /**
   * Linked models this computer no longer shows, in a shop that syncs; the book keeps them for the others. The list is
   * `settings.printLibrary.forgottenHere`: [{ computer, ids }], one row per computer, so a backup restored on another
   * computer hides nothing there. `computer` is this one's id. Other computers' rows stay as they are.
   */
  const isRow = (r) => !!r && typeof r === 'object' && !Array.isArray(r) && typeof r.computer === 'string' && r.computer !== '';
  const rowsOf = (list) => (Array.isArray(list) ? list.filter(isRow) : []);
  const hiddenHere = (list, computer) => sorted(new Set(rowsOf(list).filter((r) => r.computer === computer).flatMap((r) => ids(r.ids))));
  function rewritten(list, computer, next) {
    const others = rowsOf(list).filter((r) => r.computer !== computer);
    return computer && next.length ? others.concat([{ computer, ids: sorted(new Set(next)) }]) : others;
  }
  const hide = (list, more, computer) => rewritten(list, computer, hiddenHere(list, computer).concat(ids(more)));
  /** The list after `folder` is linked here (again): the models in it show again. */
  function showAgain(list, records, folder, platform, computer) {
    const back = new Set(recordsIn(records, folder, platform).map(String));
    return rewritten(list, computer, hiddenHere(list, computer).filter((id) => !back.has(id)));
  }
  /** "Show again" at the end of the library: everything hidden on this computer, or only `some`. */
  function showAll(list, computer, some) {
    const back = Array.isArray(some) ? new Set(ids(some)) : null;
    return rewritten(list, computer, back ? hiddenHere(list, computer).filter((id) => !back.has(id)) : []);
  }

  const api = { PLATFORMS, platformOf, mine, own, written, under, absolute, linkedHere, refusedAsVault, vaultRefusal, rootOf, relativeIn, sameModel,
    openableName, systemFolders, linkRefusal, unlinked, syncs, hiddenHere, hide, showAgain, showAll };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLinkedFolders = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
