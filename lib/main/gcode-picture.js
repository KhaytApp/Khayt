'use strict';
/**
 * The picture a headless slice leaves out (P0, Nov 29; the Mac's
 * SlicerPicture.swift).
 *
 * Snapmaker Orca's command line draws no thumbnails (it renders them with
 * OpenGL, which a headless run has none of), so the Big U1 job reached the
 * printer with no picture on its screen, in Moonraker or in Fluidd. The
 * slice's own preset still asks for them (`; thumbnails = 48x48/PNG,
 * 300x300/PNG`), and the project 3MF carries its plate picture. That picture
 * is scaled to each size asked for and written after the header, as the
 * slicer's own GUI writes it (lib/gcode-thumbnail.js, shared with the Mac).
 * An STL's project has no picture, so its G-code is left as it is.
 */
const nodeFs = require('fs');
const nodePath = require('path');
const ZipRead = require('../zip-read.js');
const Thumb = require('../gcode-thumbnail.js');

const PICTURES = ['Metadata/plate_1.png', 'Auxiliaries/.thumbnails/thumbnail_middle.png', 'Metadata/thumbnail.png'];
const MAX_PICTURE = 8 * 1024 * 1024;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 512 * 1024;

/** The plate picture inside a project 3MF, or null (the Mac's platePicture). */
function platePicture(projectPath, fs = nodeFs) {
  if (!/\.3mf$/i.test(String(projectPath || ''))) return null;
  let buf;
  try { buf = fs.readFileSync(projectPath); } catch (_) { return null; }
  let entries;
  try { entries = ZipRead.listEntries(buf); } catch (_) { return null; }
  for (const want of PICTURES) {
    const e = entries.find((x) => x && typeof x.name === 'string' && x.name.toLowerCase() === want.toLowerCase());
    if (!e || !(e.size >= 0) || e.size > MAX_PICTURE) continue;
    let png = null;
    try { png = ZipRead.readEntry(buf, e); } catch (_) { png = null; }
    if (png && png.length) return png;
  }
  return null;
}

/** `bytes` read from `file` at `pos`, as a Buffer of what was really read. */
function readAt(fs, fd, length, pos) {
  const b = Buffer.alloc(length);
  const n = fs.readSync(fd, b, 0, length, pos);
  return b.subarray(0, n);
}

/** `insert` written into `file` at byte `at`, through a sibling that replaces it; copied in 1 MB pieces. */
function splice(file, at, insert, fs = nodeFs) {
  const tmp = nodePath.join(nodePath.dirname(file), `.${nodePath.basename(file)}.picture`);
  let inFd = null, outFd = null;
  try {
    inFd = fs.openSync(file, 'r');
    outFd = fs.openSync(tmp, 'w');
    const chunk = Buffer.alloc(1024 * 1024);
    let pos = 0;
    const copyUntil = (end) => {
      while (end === Infinity || pos < end) {
        const want = end === Infinity ? chunk.length : Math.min(chunk.length, end - pos);
        const n = fs.readSync(inFd, chunk, 0, want, pos);
        if (n <= 0) break;
        fs.writeSync(outFd, chunk, 0, n);
        pos += n;
      }
    };
    copyUntil(at);
    if (pos !== at) throw new Error('short read');
    fs.writeSync(outFd, insert, 0, insert.length);
    copyUntil(Infinity);
    fs.closeSync(inFd); inFd = null;
    fs.closeSync(outFd); outFd = null;
    fs.renameSync(tmp, file);
    return true;
  } catch (_) {
    try { if (inFd !== null) fs.closeSync(inFd); } catch (__) { /* closing */ }
    try { if (outFd !== null) fs.closeSync(outFd); } catch (__) { /* closing */ }
    try { fs.unlinkSync(tmp); } catch (__) { /* never made */ }
    return false;
  }
}

/**
 * Write the project's picture into `gcodePath`, in place, when it has none and
 * asks for some. Returns whether it did.
 * @param {string} gcodePath
 * @param {string} projectPath   the 3MF the slicer was given
 * @param {{ scale: (png:Buffer, w:number, h:number) => Buffer|null, fs?: object }} deps
 */
function addPicture(gcodePath, projectPath, deps = {}) {
  const fs = deps.fs || nodeFs;
  const scale = deps.scale;
  if (typeof scale !== 'function') return false;
  const png = platePicture(projectPath, fs);
  if (!png) return false;
  let fd = null, head, text;
  try {
    const size = fs.statSync(gcodePath).size;
    fd = fs.openSync(gcodePath, 'r');
    const headBuf = readAt(fs, fd, Math.min(HEAD_BYTES, size), 0);
    const tailBuf = size > HEAD_BYTES ? readAt(fs, fd, Math.min(TAIL_BYTES, size), Math.max(0, size - TAIL_BYTES)) : Buffer.alloc(0);
    head = headBuf.toString('utf8');
    text = head + '\n' + tailBuf.toString('utf8');
    if (Thumb.has(head)) return false;
    const sizes = Thumb.sizes(Thumb.setting(text));
    if (!sizes.length) return false;
    const images = sizes.map((s) => {
      const out = scale(png, s.w, s.h);
      return out && out.length ? { w: s.w, h: s.h, base64: Buffer.from(out).toString('base64') } : null;
    }).filter(Boolean);
    const block = Thumb.block(images);
    if (!block) return false;
    const at = Thumb.insertAt(head);
    if (at > headBuf.length) return false;
    fs.closeSync(fd); fd = null;
    return splice(gcodePath, at, Buffer.from(block, 'utf8'), fs);
  } catch (_) {
    return false;
  } finally {
    try { if (fd !== null) fs.closeSync(fd); } catch (_) { /* closing */ }
  }
}

module.exports = { addPicture, platePicture, splice, PICTURES };
