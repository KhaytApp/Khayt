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
 *   - ONE SET OF MODELS: a file another computer already put in the book (lib sameModel) is not
 *     added again. Which record it is, and where it is here, is kept in userData
 *     (`linked-located.json`), built by main from main's copy of the book; the renderer only ever
 *     reads it.
 *
 * Every dependency is passed in, so the tests drive it with a temp folder and a fake book.
 */
const LF = require('../linked-folders.js');

const MODEL = /\.(3mf|stl|obj|gcode|gco)$/i;
const ID_FILE = 'linked-computer.json';
const LOCATED_FILE = 'linked-located.json';
const ID_RE = /^pc-[0-9a-f]{16}$/;

/**
 * Folders no link may be inside or around: the system's own and the user's private ones.
 * `exact` are refused only as themselves (everything is inside `/`).
 */
function systemFolders(platform, home, env) {
  const e = env || {};
  if (platform === 'win') {
    const drive = (typeof e.SystemDrive === 'string' && /^[A-Za-z]:$/.test(e.SystemDrive) ? e.SystemDrive : 'C:');
    const tree = [e.windir || e.SystemRoot || drive + '\\Windows', e.ProgramFiles || drive + '\\Program Files',
      e['ProgramFiles(x86)'] || drive + '\\Program Files (x86)', e.ProgramData || drive + '\\ProgramData'];
    if (home) tree.push(home + '\\AppData');
    return { exact: [drive + '\\'], tree: tree.filter((p) => typeof p === 'string' && p) };
  }
  const tree = platform === 'mac'
    ? ['/System', '/Library', '/private', '/usr', '/bin', '/sbin', '/etc', '/var', '/cores', '/dev', '/Applications']
    : ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/proc', '/sys', '/dev', '/run', '/var', '/root', '/snap'];
  if (home) tree.push(platform === 'mac' ? home + '/Library' : home + '/.config', home + '/.ssh', home + '/.local');
  return { exact: ['/'], tree };
}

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
  const inOrAround = (a, b) => LF.under(a, b, platform) || LF.under(b, a, platform);

  /**
   * Why a folder may not be linked here, or null: 'not-absolute'; 'inside' or 'around' the
   * library; 'system' — a system folder, the user's private folders or the app's own userData,
   * or a folder around one. Asked of the path and of its real path.
   */
  function refusal(folder) {
    if (typeof folder !== 'string' || !LF.absolute(folder, platform)) return 'not-absolute';
    const forms = both(folder);
    const lib = roots();
    for (const f of forms) for (const r of lib) if (LF.under(f, r, platform)) return 'inside';
    const guarded = system.tree.flatMap(both).concat(both(deps.userDataDir()));
    for (const f of forms) {
      if (system.exact.some((x) => LF.under(f, x, platform) && LF.under(x, f, platform))) return 'system';
      if (guarded.some((g) => inOrAround(f, g))) return 'system';
    }
    for (const f of forms) for (const r of lib) if (LF.under(r, f, platform)) return 'around';
    return null;
  }

  /**
   * THIS computer's linked folders, from the book: own entries that are still allowed. Objects
   * carrying this computer's id only: a plain string is the native Mac app's (lib `mine`), and
   * stays the Mac app's even when this desktop runs on a Mac beside it.
   */
  function ownFolders() {
    const objects = rows().filter((r) => r && typeof r === 'object' && !Array.isArray(r));
    return LF.own(objects, computerId(), platform).filter((p) => refusal(p) === null);
  }

  /**
   * May the renderer READ this file: inside one of this computer's own linked folders, by its
   * real path as well as the path it was asked by (a symlink out of the folder is not inside it).
   * Asked afresh on every read.
   */
  function readable(p) {
    if (typeof p !== 'string' || !p) return false;
    const folders = ownFolders();
    if (!LF.linkedHere(p, folders, platform)) return false;
    const rp = real(p);
    if (!rp) return false;
    return folders.some((f) => { const rf = real(f); return !!rf && LF.under(rp, rf, platform); });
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

  // Compared as this platform compares paths: Windows without regard to case or separator.
  function norm(p) {
    const s = String(p).trim();
    return platform === 'win' ? s.replace(/\//g, '\\').toLowerCase() : s;
  }

  return { computerId, computerLabel, refusal, ownFolders, readable, checkPick, scan, located, platform };
}

module.exports = { createLinkedFolders, systemFolders, MODEL };
