'use strict';
/**
 * Linked folders on the desktop, the main-process side (parity item 7, Figma 193:151 B, Turki
 * approved Dec 15 2026). A NAS, a drive or a shared folder whose models the library indexes
 * WHERE THEY ARE: nothing here copies, moves or deletes a linked file.
 *
 * The rules of whose entry is whose, and of one NAS on two computers being one set of models,
 * are lib/linked-folders.js (held to the vectors the Mac shares). This file is what only main can
 * do: keep this computer's id, pick a folder, walk and fingerprint it, remember which of another
 * computer's entries is found here, and say whether a path is one the renderer may READ.
 *
 *   - THIS COMPUTER'S ID lives in userData (`linked-computer.json`), never in the book: a book
 *     restored onto a second PC must not make the two one computer. `pc-` + 16 hex, made once.
 *   - THE FOLDERS this computer may read are taken from main's own copy of the book
 *     (`settings()`), never from a path the renderer sends: own entries only, each absolute on
 *     this platform, and refused (by its path AND its real path) when it is inside or around the
 *     library, inside or around a system folder, or inside or around the app's own userData.
 *   - READ ONLY: `readable(p)` widens the library's read check, never its write or delete check.
 *     It is asked again on every read, real paths compared, so a symlink or junction inside a
 *     linked folder that leads outside it is refused at open time, not only when it was found.
 *   - CONFIRMED HERE: an entry in the book carrying this computer's id is not enough (the id is in
 *     the synced book, and the renderer saves the book). A folder counts only once the user picked
 *     it in this computer's own dialog (hub:linked-pick), which main records in userData
 *     (`linked-confirmed.json`, 0600). Unlinking forgets it; nothing the renderer sends adds one.
 *   - ONLY MODELS AND PICTURES are read from a linked folder: a regular file (not a symlink, not
 *     a folder or a bundle) whose name ends in a model or picture extension. Only a model is
 *     handed to the slicer or the system (`openable`), so a planted .command, .exe, .lnk or .app
 *     on a shared NAS is never run. Bytes are read from the descriptor that was checked
 *     (`readFile`), not from a path that could be swapped after the check.
 *   - ONE SET OF MODELS: a file another computer already put in the book (lib sameModel) is not
 *     added again. Which record it is, and where it is here, is kept in userData
 *     (`linked-located.json`), built by main from main's copy of the book; the renderer only ever
 *     reads it.
 *
 * Every dependency is passed in, so the tests drive it with a temp folder and a fake book.
 */
const LF = require('../linked-folders.js');

const MODEL = /\.(3mf|stl|obj|gcode|gco)$/i;
const IMAGE = /\.(png|jpe?g|webp)$/i;
/** What "Sort linked folders" lists: the Mac's `LibraryImport.kinds` and `ModelPhoto.kinds`. Names only. */
const SORT_MODEL = /\.(stl|3mf|obj|step|stp|iges|igs|sldprt|f3d|ipt|scad|fbx|ply|amf|gcode|gco|g|bgcode|ufp|nc|ctb|cbddlp|photon|pwmx|goo|lys)$/i;
const SORT_IMAGE = /\.(jpe?g|png|webp|heic|heif|gif|tiff?|bmp)$/i;
/** A folder macOS shows as one file (the Mac's walk skips inside it): the common ones. */
const PACKAGE = /\.(app|bundle|framework|plugin|photoslibrary|fcpbundle|pkg|xcodeproj)$/i;
const ID_FILE = 'linked-computer.json';
const CONFIRMED_FILE = 'linked-confirmed.json';
const LOCATED_FILE = 'linked-located.json';
const ID_RE = /^pc-[0-9a-f]{16}$/;

/** The system and private folders no link may touch: the shared rule (lib/linked-folders.js), the Mac's too. */
const systemFolders = LF.systemFolders;

/**
 * @param {{
 *   fs: typeof import('fs'), path: typeof import('path'), crypto: typeof import('crypto'),
 *   userDataDir: () => string,
 *   settings: () => object,          // settings.printLibrary, main's copy
 *   book: () => object,              // main's copy of the book (printFiles), for the one-set rule
 *   libraryRoots: () => string[],    // the library's own folders (PLL.resolveRoots(...).roots)
 *   hashFile: (p: string, o?: object) => Promise<{ok: boolean, contentHash?: string, size?: number}>,
 *   platform?: string,               // process.platform
 *   hostname?: () => string,
 *   home?: string,                   // os.homedir()
 *   env?: object,                    // process.env (Windows folder names)
 *   systemFolders?: {exact: string[], tree: string[]}, // tests only: in place of systemFolders()
 * }} deps
 */
function createLinkedFolders(deps) {
  const { fs, path, crypto } = deps;
  const platform = LF.platformOf(deps.platform || process.platform);
  const hostname = deps.hostname || (() => '');
  const system = deps.systemFolders || systemFolders(platform, deps.home || '', deps.env || {});

  // ── This computer ───────────────────────────────────────────────────────
  let cachedId = null;
  function computerId() {
    if (cachedId) return cachedId;
    const file = path.join(deps.userDataDir(), ID_FILE);
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && typeof j.id === 'string' && ID_RE.test(j.id)) { cachedId = j.id; return cachedId; }
    } catch (_) { /* none yet, or unreadable: a fresh one replaces it */ }
    const id = 'pc-' + crypto.randomBytes(8).toString('hex');
    try { fs.writeFileSync(file, JSON.stringify({ id }) + '\n', { mode: 0o600 }); } catch (_) { /* kept for this run */ }
    cachedId = id;
    return id;
  }
  /** What the other computers call this one: its name, never longer than a label is. */
  function computerLabel() {
    const n = String(hostname() || '').replace(/\.local$/i, '').trim();
    return n.slice(0, 60) || 'PC';
  }

  // ── Whose folders ───────────────────────────────────────────────────────
  const rows = () => {
    const s = deps.settings() || {};
    return Array.isArray(s.linked) ? s.linked : [];
  };
  const real = (p) => { try { return fs.realpathSync.native(p); } catch (_) { return null; } };
  /** A path and its real path (when it exists and differs): both must pass every test. */
  const both = (p) => { const r = real(p); return r && r !== p ? [p, r] : [p]; };
  const roots = () => (deps.libraryRoots() || []).filter((r) => typeof r === 'string' && r).flatMap(both);

  /**
   * A Windows path that is THIS computer's own disk by another name, which no drive-letter test
   * would see: a device path (\\\\?\\…, \\\\.\\…), a share on this computer
   * (localhost, 127.x, ::1, its own name) or an admin share anywhere (C$, ADMIN$, IPC$).
   */
  function localUnc(p) {
    const w = String(p).trim().replace(/\//g, '\\');
    if (!w.startsWith('\\\\')) return false;
    if (/^\\\\[?.]\\/.test(w)) return true;
    const [host = '', share = ''] = w.slice(2).split('\\');
    const h = host.toLowerCase().replace(/^\[|\]$/g, '');
    const me = String(hostname() || '').toLowerCase().replace(/\.local$/, '');
    if (h === '' || h === 'localhost' || h === '::1' || /^127\./.test(h) || h === '0.0.0.0' || /^0--1\.ipv6-literal\.net$/.test(h)) return true;
    if (me && (h === me || h.split('.')[0] === me.split('.')[0])) return true;
    return /^([a-z]\$|admin\$|ipc\$|print\$)$/i.test(share);
  }

  /**
   * Why a folder may not be linked here, or null: 'not-absolute'; 'inside' or 'around' the
   * library; 'system' — a system folder, the user's private folders or the app's own userData,
   * or a folder around one. Asked of the path and of its real path.
   */
  function refusal(folder) {
    if (typeof folder !== 'string' || !LF.absolute(folder, platform)) return 'not-absolute';
    if (platform === 'win' && localUnc(folder)) return 'system';
    // The rule is shared with the Mac (lib/linked-folders.js linkRefusal); the real paths are found here.
    return LF.linkRefusal(both(folder), {
      library: roots(),
      exact: system.exact,
      tree: system.tree.flatMap(both).concat(both(deps.userDataDir())),
      around: (system.around || []).flatMap(both),
    }, platform);
  }

  // ── Confirmed on this computer ─────────────────────────────────────────
  const confirmedFile = () => path.join(deps.userDataDir(), CONFIRMED_FILE);
  /** The folders the user picked in this computer's own dialog. Main's file, never the book. */
  function confirmed() {
    try {
      const j = JSON.parse(fs.readFileSync(confirmedFile(), 'utf8'));
      return Array.isArray(j && j.folders) ? j.folders.filter((p) => typeof p === 'string' && p) : [];
    } catch (_) { return []; }
  }
  function saveConfirmed(list) {
    const f = confirmedFile();
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, folders: list }) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, f);
  }
  const same = (a, b) => LF.under(a, b, platform) && LF.under(b, a, platform);
  /** Main only, after the user picked this folder in hub:linked-pick and it passed checkPick. */
  function confirm(folder) {
    if (refusal(folder) !== null) return false;
    const list = confirmed();
    if (!list.some((p) => same(p, folder))) { list.push(folder); saveConfirmed(list); }
    return true;
  }
  /** Unlinked: no longer readable, even if an entry for it comes back in the book. Removes only. */
  function forget(folder) {
    if (typeof folder !== 'string' || !folder) return false;
    const list = confirmed();
    const kept = list.filter((p) => !same(p, folder));
    if (kept.length !== list.length) saveConfirmed(kept);
    // Another computer's records found in it aren't "here" any more, unless a folder still linked holds them.
    const was = located(), now = {};
    for (const [id, p] of Object.entries(was)) if (!LF.under(p, folder, platform) || kept.some((k) => LF.under(p, k, platform))) now[id] = p;
    if (Object.keys(now).length !== Object.keys(was).length) { try { saveLocated(now); } catch (_) { /* a scan writes it anew */ } }
    return true;
  }

  /** "Reset all data": none of them is this book's any more. The files themselves are never touched. */
  function forgetAll() {
    saveConfirmed([]);
    try { saveLocated({}); } catch (_) { /* a scan writes it anew */ }
    return true;
  }

  /**
   * THIS computer's linked folders: own entries in the book that the user also confirmed here,
   * and that are still allowed. Objects carrying this computer's id only: a plain string is the
   * native Mac app's (lib `mine`), and stays the Mac app's even when this desktop runs on a Mac.
   */
  function ownFolders() {
    const objects = rows().filter((r) => r && typeof r === 'object' && !Array.isArray(r));
    const ok = confirmed();
    return LF.own(objects, computerId(), platform)
      .filter((p) => ok.some((c) => same(c, p)))
      .filter((p) => refusal(p) === null);
  }

  /**
   * May the renderer READ this file: inside one of this computer's own linked folders, by its
   * real path as well as the path it was asked by (a symlink out of the folder is not inside it).
   * Asked afresh on every read.
   */
  function readable(p) {
    if (typeof p !== 'string' || !p) return false;
    if (!(MODEL.test(p) || IMAGE.test(p))) return false;            // models and pictures only
    const folders = ownFolders();
    if (!LF.linkedHere(p, folders, platform)) return false;
    let st;
    try { st = fs.lstatSync(p); } catch (_) { return false; }
    if (!st.isFile()) return false;                                 // not a symlink, folder or bundle
    const rp = real(p);
    if (!rp) return false;
    return folders.some((f) => { const rf = real(f); return !!rf && LF.under(rp, rf, platform); });
  }

  /** May this linked file be handed to a slicer or the system to open: a readable MODEL only. */
  function openable(p) {
    return readable(p) && MODEL.test(p) && MODEL.test(real(p) || '');
  }

  /**
   * A linked file's bytes, read from the descriptor that was checked: opened first (not following
   * a final symlink where the system can say so), then the open file is proved to be the real file
   * readable() allowed (same device and inode), then read. No window between check and read.
   * @returns {Promise<{ok: true, buf: Buffer} | {ok: false, reason: 'unavailable'|'too-large'}>}
   */
  async function readFile(p, opts = {}) {
    const max = Number.isFinite(opts.maxBytes) ? opts.maxBytes : Infinity;
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    let fh;
    try { fh = await fs.promises.open(p, flags); } catch (_) { return { ok: false, reason: 'unavailable' }; }
    try {
      const fst = await fh.stat();
      if (!fst.isFile() || !readable(p)) return { ok: false, reason: 'unavailable' };
      const rst = await fs.promises.stat(real(p) || '');
      if (rst.dev !== fst.dev || rst.ino !== fst.ino) return { ok: false, reason: 'unavailable' };
      if (fst.size > max) return { ok: false, reason: 'too-large' };
      return { ok: true, buf: await fh.readFile() };
    } catch (_) {
      return { ok: false, reason: 'unavailable' };
    } finally { await fh.close().catch(() => {}); }
  }

  /** A folder picked to link: the path and computer to write, or why not. */
  function checkPick(folder) {
    const why = refusal(folder);
    if (why) return { ok: false, reason: why };
    let st;
    try { st = fs.statSync(folder); } catch (_) { return { ok: false, reason: 'unreadable' }; }
    if (!st.isDirectory()) return { ok: false, reason: 'unreadable' };
    const already = ownFolders().some((f) => LF.under(folder, f, platform) && LF.under(f, folder, platform));
    if (already) return { ok: false, reason: 'already' };
    return { ok: true, path: folder, computer: computerId(), label: computerLabel() };
  }

  // ── Another computer's entries, found here ──────────────────────────────
  const locatedFile = () => path.join(deps.userDataDir(), LOCATED_FILE);
  /** recordId → this computer's path, for records another computer indexed. Main's own file. */
  function located() {
    try {
      const j = JSON.parse(fs.readFileSync(locatedFile(), 'utf8'));
      const m = j && j.located && typeof j.located === 'object' ? j.located : {};
      const out = {};
      for (const [id, p] of Object.entries(m)) if (typeof p === 'string' && p) out[id] = p;
      return out;
    } catch (_) { return {}; }
  }
  function saveLocated(m) {
    const f = locatedFile();
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, located: m }) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  /** The platform an entry was linked on: a plain string is the Mac app's; an object says by its path. */
  const linkPlatform = (row) => (typeof row === 'string' ? 'mac'
    : /^([A-Za-z]:[\\/]|\\\\)/.test(LF.rootOf(row) || '') ? 'win' : 'mac');

  /**
   * The record another computer already put in the book for this file, or null (lib sameModel:
   * the same path under each link and the same content).
   */
  function sameRecordAs(file, records, others) {
    if (!file.contentHash) return null;
    const here = { platform, link: file.folder, path: file.path, hash: file.contentHash };
    for (const r of records) {
      if (!r || r.contentHash !== file.contentHash || typeof r.externalPath !== 'string') continue;
      for (const link of others) {
        const lp = linkPlatform(link);
        if (LF.sameModel(here, { platform: lp, link, path: r.externalPath, hash: r.contentHash })) return r;
      }
    }
    return null;
  }

  // ── Looking through them ────────────────────────────────────────────────
  /**
   * Walk this computer's linked folders (or `only` of them) for models not yet in the library,
   * fingerprinting each one. Metadata first, then the hashes, a file at a time, looking at
   * `stop()` between files. A file another computer already indexed is remembered as found here
   * (`located`) and not returned as new. What was found before Stop is returned.
   *
   * What is already in the library is read from main's copy of the book: this computer's own
   * records (their `externalPath`) and the ones already located here.
   *
   * @param {{ only?: string[], stop?: () => boolean,
   *           progress?: (p: {phase: 'walk'|'hash', done: number, total: number, name: string}) => void }} o
   * @returns {Promise<{ stopped: boolean, folders: string[],
   *   found: Array<{folder, path, rel, name, size, mtimeMs, contentHash}>, same: number }>}
   */
  async function scan(o = {}) {
    const stop = typeof o.stop === 'function' ? o.stop : () => false;
    const progress = typeof o.progress === 'function' ? o.progress : () => {};
    const mine = ownFolders();
    const folders = Array.isArray(o.only) ? mine.filter((f) => o.only.includes(f)) : mine;
    const records = ((deps.book && deps.book()) || {}).printFiles;
    const recs = Array.isArray(records) ? records.filter((r) => r && typeof r === 'object') : [];
    const ids = new Set(recs.map((r) => r.id));
    const was = located();
    const loc = {};
    for (const [id, p] of Object.entries(was)) if (ids.has(id)) loc[id] = p;   // a record gone, forgotten
    const known = new Set(recs.map((r) => r.externalPath).filter((p) => typeof p === 'string' && LF.linkedHere(p, mine, platform))
      .concat(Object.values(loc)).map(norm));
    const others = rows().filter((row) => !(row && typeof row === 'object' && row.computer === computerId()));
    const vaults = roots();
    const found = [];
    let stopped = false;

    for (const folder of folders) {
      const stack = [folder];
      while (stack.length) {
        if (stop()) { stopped = true; break; }
        const dir = stack.pop();
        let ents;
        try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
        for (const e of ents) {
          if (e.name.startsWith('.')) continue;                      // hidden, as the Mac's walk
          const full = path.join(dir, e.name);
          if (vaults.some((v) => LF.under(full, v, platform))) continue; // the library's own
          if (e.isDirectory()) { stack.push(full); continue; }       // a symlink or junction is neither
          if (!e.isFile() || !MODEL.test(e.name)) continue;          // regular files only
          if (known.has(norm(full))) continue;
          let st;
          try { st = await fs.promises.stat(full); } catch (_) { continue; }
          found.push({ folder, path: full, rel: LF.relativeIn(full, folder, platform), name: e.name, size: st.size, mtimeMs: st.mtimeMs, contentHash: null });
          if (found.length % 50 === 0) progress({ phase: 'walk', done: found.length, total: 0, name: e.name });
        }
      }
      if (stopped) break;
    }

    let same = 0;
    for (let i = 0; i < found.length && !stopped; i++) {
      if (stop()) { stopped = true; break; }
      const f = found[i];
      if (readable(f.path)) {                                         // still inside, by real path, now
        const h = await deps.hashFile(f.path);
        if (h && h.ok) f.contentHash = h.contentHash;
      }
      const twin = sameRecordAs(f, recs, others);
      if (twin) { loc[twin.id] = f.path; f.sameAs = twin.id; same++; }
      progress({ phase: 'hash', done: i + 1, total: found.length, name: f.name });
    }
    if (JSON.stringify(loc) !== JSON.stringify(was)) { try { saveLocated(loc); } catch (_) { /* found again next look */ } }
    // New ones only, with a fingerprint: stopped part-way, the rest wait for the next look.
    const fresh = found.filter((f) => f.contentHash && !f.sameAs);
    return { stopped, folders, found: fresh, same };
  }

  // ── Listing them for "Sort linked folders" ──────────────────────────────
  /**
   * Every model and picture in this computer's linked folders, as the Mac's `linkedWalk` lists
   * them for `PrintSort.plan`: the Mac's kinds (not only the ones the desktop indexes, or one
   * NAS would be sorted two ways), regular files only, hidden ones skipped, nothing inside the
   * library, and a linked folder inside another left to the inner one. Paths come back RELATIVE
   * to their linked folder, `/`-separated; `births` (seconds) for the files at its top, the
   * order a copy job dropped them in. Names only: no file is opened.
   *
   * @param {{ stop?: () => boolean, progress?: (p: {phase: 'list', done: number}) => void }} o
   * @returns {Promise<{ stopped: boolean, folders: Array<{ root: string, models: string[], images: string[], births: Object<string, number> }> }>}
   */
  async function sortWalk(o = {}) {
    const stop = typeof o.stop === 'function' ? o.stop : () => false;
    const progress = typeof o.progress === 'function' ? o.progress : () => {};
    const mine = ownFolders();
    const vaults = roots();
    const out = [];
    let seen = 0, found = 0, stopped = false;
    for (const folder of mine) {
      if (vaults.some((v) => LF.under(folder, v, platform))) continue;
      const inner = mine.filter((f) => !same(f, folder) && LF.under(f, folder, platform));
      const models = [], images = [], births = {}, sizes = {};
      const stack = [folder];
      while (stack.length && !stopped) {
        const dir = stack.pop();
        let ents;
        try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
        for (const e of ents) {
          if (++seen % 256 === 0) { if (stop()) { stopped = true; break; } progress({ phase: 'list', done: found }); }
          if (e.name.startsWith('.')) continue;                         // hidden, as the Mac's walk
          const full = path.join(dir, e.name);
          if (vaults.some((v) => LF.under(full, v, platform))) continue;
          if (inner.some((f) => LF.under(full, f, platform))) continue;  // the inner linked folder's
          if (e.isDirectory()) { if (!(platform === 'mac' && PACKAGE.test(e.name))) stack.push(full); continue; }
          if (!e.isFile()) continue;                                     // not a symlink or junction
          const isModel = SORT_MODEL.test(e.name);
          if (!isModel && !SORT_IMAGE.test(e.name)) continue;
          const rel = LF.relativeIn(full, folder, platform);
          if (rel === null) continue;
          (isModel ? models : images).push(rel);
          // A picture's size on disk, so the prints' pictures pass can pass over one too big without
          // reading it (PrintPhotos.pick: the Mac's listed size). A stat reads no file's contents.
          if (!isModel) { try { const st = await fs.promises.lstat(full); if (st.isFile()) sizes[rel] = st.size; } catch (_) { /* size unknown: not fetched */ } }
          if (isModel) found++;
          if (!rel.includes('/')) {
            try { const st = await fs.promises.stat(full); if (st.birthtimeMs > 0) births[rel] = st.birthtimeMs / 1000; } catch (_) { /* no birth time: ordered by name */ }
          }
        }
      }
      if (stopped) break;
      out.push({ root: folder, models, images, births, sizes });
    }
    return { stopped, folders: out };
  }

  // Compared as this platform compares paths: Windows without regard to case or separator.
  function norm(p) {
    const s = String(p).trim();
    return platform === 'win' ? s.replace(/\//g, '\\').toLowerCase() : s;
  }

  return { computerId, computerLabel, refusal, ownFolders, readable, openable, readFile, checkPick, confirm, forget, forgetAll, confirmed, scan, sortWalk, located, platform };
}

module.exports = { createLinkedFolders, systemFolders, MODEL, IMAGE, SORT_MODEL, SORT_IMAGE };
