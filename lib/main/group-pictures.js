'use strict';
/**
 * Group pictures off this computer's disk, for the library's group chips and header (D7 step 2, C2).
 *
 * The Mac writes a group's chosen picture as a small JPEG in `group-pictures/` inside the library
 * folder (GroupPicture.swift), and names it in settings, which sync. So the name that arrives here may
 * have come from another machine: only a plain name the Mac could have written is read
 * (lib/group-cover.js leaf), only from `group-pictures/` directly inside one of the library's folders,
 * only a regular file (never a link), and only up to MAX_BYTES. A picture not on this computer is
 * simply absent from the answer: the window falls back to the borrowed picture, and nothing is ever
 * downloaded for it (Dev Hub, Dec 20).
 *
 * The roots are searched in the order given, the current folder first and then the ones the library
 * used to be in, as the Mac finds them (GroupPictures.url).
 */
const fs = require('fs');
const path = require('path');
const GroupCover = require('../group-cover.js');

/** The Mac writes at most 600 px at quality 0.85, tens of kilobytes; anything far bigger is not one of its. */
const MAX_BYTES = 2 * 1024 * 1024;
/** One call for the whole bar: more than a shop has groups on screen. */
const MAX_ASKED = 200;

/**
 * rels: the cover paths the window asks for ('group-pictures/<leaf>'); roots: the library folders.
 * → { [rel]: 'data:image/jpeg;base64,…' } for each one found here.
 */
async function readGroupPictures(rels, roots) {
  const out = {};
  if (!Array.isArray(rels) || !Array.isArray(roots)) return out;
  const folders = roots.filter((r) => typeof r === 'string' && r !== '' && path.isAbsolute(r));
  for (const rel of rels.slice(0, MAX_ASKED)) {
    const leaf = GroupCover.leaf(rel);
    if (!leaf || Object.prototype.hasOwnProperty.call(out, GroupCover.FOLDER + '/' + leaf)) continue;
    const key = GroupCover.FOLDER + '/' + leaf;
    for (const root of folders) {
      const full = path.join(root, GroupCover.FOLDER, leaf);
      try {
        const st = await fs.promises.lstat(full);
        if (!st.isFile() || st.size > MAX_BYTES) continue;
        // The folder itself must not be a link out of the library either.
        const dir = await fs.promises.lstat(path.join(root, GroupCover.FOLDER));
        if (!dir.isDirectory()) continue;
        const buf = await fs.promises.readFile(full);
        if (buf.length > MAX_BYTES) continue;
        out[key] = 'data:image/jpeg;base64,' + buf.toString('base64');
        break;
      } catch (_) { /* not in this folder: the next one, or absent */ }
    }
  }
  return out;
}

module.exports = { readGroupPictures, MAX_BYTES, MAX_ASKED };
