'use strict';
/**
 * Before main hands a file to the system to open (shell.openPath): is it really a launcher, a
 * shortcut or a program (lib/launch-guard.js)? Its first bytes are read, and on macOS its Finder
 * alias flag, which the system follows whatever the file is named (#3416 review).
 *
 * `deps`: { fs, platform, execFileSync } (tests). → the reason it is refused, or null to open it.
 * A file that cannot be read is refused ('unreadable'): the system would fail to open it anyway.
 */
const Guard = require('../launch-guard.js');

function createOpenGuard(deps) {
  const fs = deps.fs;
  const platform = deps.platform || process.platform;
  const execFileSync = deps.execFileSync || require('node:child_process').execFileSync;

  function head(p) {
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(Guard.HEAD_BYTES);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n);
    } finally { fs.closeSync(fd); }
  }

  /** macOS only: the FinderInfo alias flag, read with the system's own xattr tool. */
  function isAlias(p) {
    if (platform !== 'darwin') return false;
    let out = '';
    try {
      out = execFileSync('/usr/bin/xattr', ['-px', 'com.apple.FinderInfo', p], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    } catch (_) { return false; }   // no FinderInfo at all: not an alias
    return Guard.finderInfoIsAlias(out);
  }

  /** → 'mac-alias' | a launcherKind | 'unreadable' | null */
  function refusal(p) {
    let b;
    try { b = head(p); } catch (_) { return 'unreadable'; }
    if (isAlias(p)) return 'mac-alias';
    return Guard.launcherKind(b);
  }

  return { refusal };
}

module.exports = { createOpenGuard };
