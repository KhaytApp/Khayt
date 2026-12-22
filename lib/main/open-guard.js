'use strict';
/**
 * Before main hands a file to the system to open (shell.openPath): is it really a launcher, a
 * shortcut or a program (lib/launch-guard.js)? Its first bytes are read, and on macOS what the
 * system itself would follow whatever the file is named (#3416, #3417 reviews):
 *
 *   com.apple.FinderInfo                  its alias flag (a Finder alias opens its target)
 *   com.apple.LaunchServices.OpenWith     a per-file app (it can bind part.stl to Terminal)
 *
 * The file's extended attributes are LISTED first (one call), and only one that is there is read.
 * Every step FAILS CLOSED: a list or read that errs, stalls past the timeout (a slow network
 * share) or answers what this does not understand refuses the file as 'unreadable', never "no
 * alias". The system would struggle to open such a file anyway.
 *
 * `deps`: { fs, platform, execFileSync } (tests). → the reason it is refused, or null to open it.
 */
const Guard = require('../launch-guard.js');

const XATTR = '/usr/bin/xattr';
const FINDER_INFO = 'com.apple.FinderInfo';
const OPEN_WITH = 'com.apple.LaunchServices.OpenWith';
const TIMEOUT_MS = 3000;

function createOpenGuard(deps) {
  const fs = deps.fs;
  const platform = deps.platform || process.platform;
  const execFileSync = deps.execFileSync || require('node:child_process').execFileSync;
  const run = (args) => execFileSync(XATTR, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS });

  function head(p) {
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(Guard.HEAD_BYTES);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n);
    } finally { fs.closeSync(fd); }
  }

  /** macOS only: → 'mac-alias' | 'mac-open-with' | 'unreadable' | null. */
  function macRefusal(p) {
    if (platform !== 'darwin') return null;
    let names;
    try { names = String(run([p])).split(/\r?\n/).map((s) => s.trim()).filter(Boolean); }
    catch (_) { return 'unreadable'; }   // any failure, a timeout included: not "no attributes"
    if (names.includes(OPEN_WITH)) return 'mac-open-with';
    if (!names.includes(FINDER_INFO)) return null;
    let hex;
    try { hex = String(run(['-px', FINDER_INFO, p])); } catch (_) { return 'unreadable'; }
    // Nothing but hex and spaces, and at least the ten bytes the flags sit in; anything else is not understood.
    if (!/^[\s0-9a-fA-F]+$/.test(hex) || hex.replace(/\s/g, '').length < 20) return 'unreadable';
    return Guard.finderInfoIsAlias(hex) ? 'mac-alias' : null;
  }

  /** → 'mac-alias' | 'mac-open-with' | a launcherKind | 'unreadable' | null */
  function refusal(p) {
    let b;
    try { b = head(p); } catch (_) { return 'unreadable'; }
    const mac = macRefusal(p);
    if (mac) return mac;
    return Guard.launcherKind(b);
  }

  return { refusal };
}

module.exports = { createOpenGuard };
