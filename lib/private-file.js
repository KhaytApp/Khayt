'use strict';
/**
 * Write a file that holds personal or business data so only this user can read it (Dev Hub, Dec 4;
 * the Mac's StoreWriter.writePrivate does the same).
 *
 * A fresh temp beside the target, created EXCLUSIVELY ('wx': it can never be an existing file or a
 * link someone left there) with mode 0600 from the first byte, written, fsync'd, then renamed over
 * the target. A crash leaves the old file whole, never a short one; a failure removes the temp.
 *
 * The mode is POSIX; on Windows it is accepted and ignored, and the file inherits the user's profile
 * folder's permissions (userData lives in the user's own AppData, not readable by other accounts).
 */
const path = require('path');
const crypto = require('crypto');

function writePrivateSync(fs, target, text) {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeSync(fd, String(text));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, target);
    // A file that already existed under the target name keeps the temp's mode after the rename;
    // this makes sure even where umask or the file system had the last word.
    try { fs.chmodSync(target, 0o600); } catch (_) { /* Windows, or a file system without modes */ }
  } catch (e) {
    if (fd != null) { try { fs.closeSync(fd); } catch (_) { /* gone */ } }
    try { fs.unlinkSync(tmp); } catch (_) { /* never made */ }
    throw e;
  }
}

module.exports = { writePrivateSync };
