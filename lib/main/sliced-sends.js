'use strict';
/**
 * A sliced G-code kept between "slice" and "send", by a ONE-USE token (P0,
 * Nov 29; ~/Khayt-proposals/desktop-send-checks-wiring.md).
 *
 * A model used to be sliced AND uploaded in one call, so nothing checked the
 * G-code that actually went (Turki's U1: one filament on an empty T0, paused
 * at 0.1%). Now main slices, the window shows the send checks on what was
 * sliced, and only then is it sent: by this token, never by a path the
 * window names.
 *
 *   - A token names only a G-code that main itself wrote: one inside the
 *     `khayt-slice-…` folder runSlice made in the system temp folder.
 *   - It is good once: `take` removes it, whatever happens to the send.
 *   - It is good for one machine: the one it was sliced for.
 *   - It expires (TTL_MS); an expired or discarded token's folder is deleted.
 */
const crypto = require('crypto');
const nodePath = require('path');
const nodeOs = require('os');

const TTL_MS = 15 * 60 * 1000;
const TOKEN_RE = /^[0-9a-f]{48}$/;

/**
 * @param {object} [deps]
 * @param {() => number} [deps.now]
 * @param {(dir:string) => void} [deps.rmDir]
 * @param {string} [deps.tmpDir]   the system temp folder (os.tmpdir())
 * @param {(p:string) => string} [deps.realpath]
 */
function createSlicedSends(deps = {}) {
  const now = deps.now || (() => Date.now());
  const rmDir = deps.rmDir || (() => {});
  const realpath = deps.realpath || ((p) => p);
  const tmp = deps.tmpDir || nodeOs.tmpdir();
  const kept = new Map();   // token → { gcodePath, outDir, machineId, at }

  /** Is this a G-code runSlice wrote: a .gcode directly inside a khayt-slice- folder in the temp folder? */
  function ours(gcodePath, outDir) {
    let dir, file, base;
    try { dir = realpath(String(outDir)); file = realpath(String(gcodePath)); base = realpath(tmp); } catch (_) { return false; }
    if (nodePath.dirname(dir) !== base || !/^khayt-slice-/.test(nodePath.basename(dir))) return false;
    return nodePath.dirname(file) === dir && /\.gcode$/i.test(file);
  }

  function sweep() {
    const t = now();
    for (const [token, k] of kept) if (t - k.at > TTL_MS) { kept.delete(token); rmDir(k.outDir); }
  }

  /** Keep a sliced G-code for one send. Returns the token, or null for a file main did not write. */
  function keep({ gcodePath, outDir, machineId } = {}) {
    sweep();
    if (!machineId || !ours(gcodePath, outDir)) return null;
    const token = crypto.randomBytes(24).toString('hex');
    kept.set(token, { gcodePath: String(gcodePath), outDir: String(outDir), machineId: String(machineId), at: now() });
    return token;
  }

  /**
   * Take the G-code for its one send. Null when the token is unknown, used,
   * expired, or for another machine. The caller sends it, then rmDir(outDir).
   */
  function take(token, machineId) {
    sweep();
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    const k = kept.get(token);
    if (!k) return null;
    kept.delete(token);   // one use, whatever happens next
    if (String(machineId || '') !== k.machineId || !ours(k.gcodePath, k.outDir)) { rmDir(k.outDir); return null; }
    return { gcodePath: k.gcodePath, outDir: k.outDir };
  }

  /** The window closed the checks without sending: the slice is deleted. */
  function discard(token) {
    const k = typeof token === 'string' ? kept.get(token) : null;
    if (!k) return false;
    kept.delete(token);
    rmDir(k.outDir);
    return true;
  }

  return { keep, take, discard, sweep, size: () => kept.size };
}

module.exports = { createSlicedSends, TTL_MS };
