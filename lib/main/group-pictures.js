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

/* ── WRITING ONE (C2b: Set Group Picture…) ───────────────────────────────────────────────────────
 *
 * The window makes the picture upright, at most 600 px, flattened onto white (a canvas: the decoder
 * the window has applies a photo's EXIF orientation), and hands main the JPEG. Main never writes
 * those bytes as they came: it decodes them and encodes them again itself, under the Mac's limits
 * (GroupPictures.maxDim 600, quality 0.85), so what lands in the library is a picture main made.
 *
 * Where (Dev Hub for Turki, Dec 20): only into `group-pictures/` of the library's CURRENT folder,
 * made if missing and never through a link; under a NEW name every time (GroupPictures.filename),
 * never over a file that is there; written to a temporary file first and then put in place, so a
 * half-written picture is never one a group names. Nothing is ever deleted here: a replaced picture
 * stays for the Mac's own clean-up (GroupPictures.settle), since another computer's settings may
 * still name it.
 */
const MAX_SIDE = 600;
const QUALITY = 85;
/** Past any picture a shop would pick for a group, and far short of a decode that could hurt main. */
const MAX_PIXELS = 60e6;
const MAX_PATH = 600;
/** How many fresh names are tried before giving up (two pictures set in the same millisecond). */
const TRIES = 5;

const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/**
 * Main's encoder: decode, refuse what is not a picture or is far too big, scale the longest side to
 * at most 600 px, JPEG at 85. `nativeImage` is Electron's; passed in so the rest runs under test.
 * → Buffer, or null.
 */
function encodeWith(nativeImage) {
  return (buf) => {
    const img = nativeImage.createFromBuffer(buf);
    if (!img || img.isEmpty()) return null;
    const { width, height } = img.getSize();
    if (!(width > 0 && height > 0) || width * height > MAX_PIXELS) return null;
    const scaled = Math.max(width, height) > MAX_SIDE
      ? img.resize(width >= height ? { width: MAX_SIDE, quality: 'best' } : { height: MAX_SIDE, quality: 'best' })
      : img;
    const out = scaled.toJPEG(QUALITY);
    return Buffer.isBuffer(out) && out.length ? out : null;
  };
}

/** `group-pictures/` in the current folder: made when missing, refused when it is not a plain folder. */
async function pictureFolder(root) {
  const dir = path.join(root, GroupCover.FOLDER);
  try {
    const st = await fs.promises.lstat(dir);
    return st.isDirectory() ? dir : null;          // a link, or a file of that name: refused
  } catch (e) {
    if (!e || e.code !== 'ENOENT') return null;
  }
  try {
    const top = await fs.promises.stat(root);
    if (!top.isDirectory()) return null;
    await fs.promises.mkdir(dir);                   // one level: the library folder itself must be there
    const st = await fs.promises.lstat(dir);
    return st.isDirectory() ? dir : null;
  } catch (_) { return null; }
}

/** Put `tmp` in place as `final` only when nothing is there: a link where the disk allows it, else a checked rename. */
async function placeNew(tmp, final) {
  try {
    await fs.promises.link(tmp, final);             // fails with EEXIST rather than overwrite
    return true;
  } catch (e) {
    if (e && e.code === 'EEXIST') return false;
  }
  // A disk without hard links (exFAT, some network shares): look, then rename.
  try { await fs.promises.lstat(final); return false; } catch (e) { if (!e || e.code !== 'ENOENT') return false; }
  try { await fs.promises.rename(tmp, final); return true; } catch (_) { return false; }
}

/**
 * Write a group's new picture. → { ok: true, rel } | { ok: false, reason }
 *   reason: 'bad-request' | 'not-an-image' | 'no-library' | 'failed'
 *   o.path   the group's path        o.bytes  the window's JPEG
 *   o.root   the library's current folder (main's printLibRoots().primary)
 *   o.encode main's encoder (encodeWith(nativeImage))      o.now  () → ms (tests)
 */
async function writeGroupPicture(o) {
  const groupPath = o && o.path;
  const raw = o && o.bytes;
  if (typeof groupPath !== 'string' || !groupPath.trim() || groupPath.length > MAX_PATH) return { ok: false, reason: 'bad-request' };
  if (!(raw instanceof Uint8Array) || !raw.length || raw.length > MAX_BYTES) return { ok: false, reason: 'not-an-image' };
  const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  if (!isJpeg(buf)) return { ok: false, reason: 'not-an-image' };
  let jpeg = null;
  try { jpeg = typeof o.encode === 'function' ? o.encode(buf) : null; } catch (_) { jpeg = null; }
  if (!Buffer.isBuffer(jpeg) || !jpeg.length || jpeg.length > MAX_BYTES || !isJpeg(jpeg)) return { ok: false, reason: 'not-an-image' };
  const root = o.root;
  if (typeof root !== 'string' || !root || !path.isAbsolute(root)) return { ok: false, reason: 'no-library' };
  const dir = await pictureFolder(root);
  if (!dir) return { ok: false, reason: 'no-library' };
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const start = now();
  for (let i = 0; i < TRIES; i++) {
    const name = GroupCover.filename(groupPath, start + i);
    if (!GroupCover.leaf(name)) return { ok: false, reason: 'failed' };
    const final = path.join(dir, name);
    const tmp = path.join(dir, `.${name}.${process.pid}-${Math.random().toString(36).slice(2, 10)}.tmp`);
    let placed = false;
    try {
      await fs.promises.writeFile(tmp, jpeg, { flag: 'wx' });
      placed = await placeNew(tmp, final);
    } catch (_) {
      placed = false;
    } finally {
      // Only this write's own temporary file: never a picture.
      try { await fs.promises.unlink(tmp); } catch (_) { /* renamed into place, or never made */ }
    }
    if (placed) return { ok: true, rel: GroupCover.FOLDER + '/' + name };
  }
  return { ok: false, reason: 'failed' };
}

module.exports = { readGroupPictures, writeGroupPicture, encodeWith, MAX_BYTES, MAX_ASKED, MAX_SIDE, QUALITY };
