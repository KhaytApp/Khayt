'use strict';
/**
 * Linked folders on the desktop, the main-process side (parity item 7, Figma 193:151 B, Turki
 * approved Dec 15 2026). A NAS, a drive or a shared folder whose models the library indexes
 * WHERE THEY ARE: nothing here copies, moves or deletes a linked file.
 *
 * The rules of whose entry is whose, and of one NAS on two computers being one set of models,
 * are lib/linked-folders.js (held to the vectors the Mac shares). This file is what only main can
 * do: keep this computer's id, pick a folder, walk and fingerprint it, and say whether a path is
 * one the renderer may READ.
 *
 *   - THIS COMPUTER'S ID lives in userData (`linked-computer.json`), never in the book: a book
 *     restored onto a second PC must not make the two one computer. `pc-` + 16 hex, made once.
 *   - THE FOLDERS this computer may read are taken from main's own copy of the book
 *     (`settings()`), never from a path the renderer sends: own entries only (lib `own`), each
 *     absolute on this platform and not the library's own folder or around it.
 *   - READ ONLY: `readable(p)` widens the library's read check, never its write or delete check.
 *     A symlink inside a linked folder that points outside it is refused (real paths compared).
 *
 * Every dependency is passed in, so the tests drive it with a temp folder and a fake book.
 */
const LF = require('../linked-folders.js');

const MODEL = /\.(3mf|stl|obj|gcode|gco)$/i;
const ID_FILE = 'linked-computer.json';
const ID_RE = /^pc-[0-9a-f]{16}$/;

/**
 * @param {{
 *   fs: typeof import('fs'), path: typeof import('path'), crypto: typeof import('crypto'),
 *   userDataDir: () => string,
 *   settings: () => object,          // settings.printLibrary, main's copy
 *   libraryRoots: () => string[],    // the library's own folders (PLL.resolveRoots(...).roots)
 *   hashFile: (p: string, o?: object) => Promise<{ok: boolean, contentHash?: string, size?: number}>,
 *   platform?: string,               // process.platform
 *   hostname?: () => string,
 * }} deps
 */
function createLinkedFolders(deps) {
  const { fs, path, crypto } = deps;
  const platform = LF.platformOf(deps.platform || process.platform);
  const hostname = deps.hostname || (() => '');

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
  const roots = () => (deps.libraryRoots() || []).filter((r) => typeof r === 'string' && r);

  /** Why a folder may not be linked here, or null: 'not-absolute', 'inside' or 'around' the library. */
  function refusal(folder) {
    if (typeof folder !== 'string' || !LF.absolute(folder, platform)) return 'not-absolute';
    for (const r of roots()) if (LF.under(folder, r, platform)) return 'inside';
    for (const r of roots()) if (LF.under(r, folder, platform)) return 'around';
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

  const real = (p) => { try { return fs.realpathSync.native(p); } catch (_) { return null; } };

  /**
   * May the renderer READ this file: inside one of this computer's own linked folders, by its
   * real path as well as the path it was asked by (a symlink out of the folder is not inside it).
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

  // ── Looking through them ────────────────────────────────────────────────
  /**
   * Walk this computer's linked folders (or `only` of them) for models not yet in the library,
   * fingerprinting each one. Metadata first, then the hashes, a file at a time, looking at
   * `stop()` between files: what was found before Stop is returned.
   *
   * @param {{ only?: string[], known?: string[], stop?: () => boolean,
   *           progress?: (p: {phase: 'walk'|'hash', done: number, total: number, name: string}) => void }} o
   * @returns {Promise<{ stopped: boolean, folders: string[], found: Array<{folder, path, rel, name, size, mtimeMs, contentHash}> }>}
   */
  async function scan(o = {}) {
    const stop = typeof o.stop === 'function' ? o.stop : () => false;
    const progress = typeof o.progress === 'function' ? o.progress : () => {};
    const mine = ownFolders();
    const folders = Array.isArray(o.only) ? mine.filter((f) => o.only.includes(f)) : mine;
    const known = new Set((o.known || []).filter((p) => typeof p === 'string').map((p) => norm(p)));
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
          if (e.isDirectory()) { stack.push(full); continue; }
          if (!e.isFile() || !MODEL.test(e.name)) continue;          // regular files only: no symlinks
          if (known.has(norm(full))) continue;
          let st;
          try { st = await fs.promises.stat(full); } catch (_) { continue; }
          found.push({ folder, path: full, rel: LF.relativeIn(full, folder, platform), name: e.name, size: st.size, mtimeMs: st.mtimeMs, contentHash: null });
          if (found.length % 50 === 0) progress({ phase: 'walk', done: found.length, total: 0, name: e.name });
        }
      }
      if (stopped) break;
    }

    for (let i = 0; i < found.length && !stopped; i++) {
      if (stop()) { stopped = true; break; }
      const f = found[i];
      const h = await deps.hashFile(f.path);
      if (h && h.ok) f.contentHash = h.contentHash;
      progress({ phase: 'hash', done: i + 1, total: found.length, name: f.name });
    }
    // Stopped part-way through the fingerprints: what has one is kept, the rest wait for the next look.
    return { stopped, folders, found: stopped ? found.filter((f) => f.contentHash) : found };
  }

  // Compared as this platform compares paths: Windows without regard to case or separator.
  function norm(p) {
    const s = String(p).trim();
    return platform === 'win' ? s.replace(/\//g, '\\').toLowerCase() : s;
  }

  return { computerId, computerLabel, refusal, ownFolders, readable, checkPick, scan, platform };
}

module.exports = { createLinkedFolders, MODEL };
