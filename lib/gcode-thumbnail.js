/**
 * A picture inside a sliced G-code, where a printer and Moonraker look for it.
 *
 * P0, Nov 29 2026: Snapmaker Orca's command line writes no thumbnail (it draws
 * them with OpenGL, which a headless run does not have), so a U1 job sent from
 * Khayt showed no picture on the printer's screen, in Moonraker, or on the job.
 * Its preset still asks for them (`; thumbnails = 48x48/PNG, 300x300/PNG`), and
 * a project 3MF carries its own plate picture (`Metadata/plate_1.png`). The
 * app scales that picture to each size asked for (natively: ImageIO on the Mac,
 * nativeImage on the desktop) and this module writes the block, in the form
 * the GUI writes it: right after `; HEADER_BLOCK_END`.
 *
 * Pure. Only the HEAD of a G-code is ever passed in: a sliced plate is tens of
 * megabytes, and the caller streams the rest after the block.
 */
(function (global) {
  'use strict';

  /**
   * The sizes a slice asks for, from its `thumbnails` setting ("48x48/PNG,
   * 300x300/PNG"; older forks write "48x48, 300x300"). PNG only: QOI and JPG
   * are written differently and no printer we send to asks for them.
   */
  /**
   * At most this many pictures, and this many pixels between them (security review, Dec 2): the
   * setting comes from the G-code, which a 3MF project can set, and every size was a resize and a
   * base64 on the main process, then a splice into the G-code: 60,000 sizes from 426 KB of setting
   * were measured. Slicers write 1 to 3; two 1024 x 1024 pictures still fit.
   */
  const MAX_SIZES = 4;
  const MAX_TOTAL_PIXELS = 2 * 1024 * 1024;

  function sizes(setting) {
    const s = Array.isArray(setting) ? setting.join(',') : String(setting || '');
    const out = [];
    let area = 0;
    const re = /(\d{1,4})\s*x\s*(\d{1,4})(?:\s*\/\s*([A-Za-z]+))?/g;
    let m;
    while (out.length < MAX_SIZES && (m = re.exec(s)) !== null) {
      const format = (m[3] || 'PNG').toUpperCase();
      const w = Number(m[1]), h = Number(m[2]);
      if (format !== 'PNG' || !w || !h || w > 1024 || h > 1024) continue;
      if (out.some((x) => x.w === w && x.h === h)) continue;
      if (area + w * h > MAX_TOTAL_PIXELS) continue;
      area += w * h;
      out.push({ w, h });
    }
    return out;
  }

  /** The `thumbnails` setting as the G-code's own config block states it. */
  function setting(gcodeText) {
    const m = /^;\s*thumbnails\s*=\s*(.+)$/m.exec(String(gcodeText || ''));
    return m ? m[1].trim() : '';
  }

  /** Does this G-code already carry a picture? Then it is left as it is. */
  function has(headText) {
    return /^;\s*thumbnail(?:_[A-Z]+)?\s+begin\s+\d+x\d+/m.test(String(headText || ''));
  }

  /**
   * The block for these pictures: `images` are `{w, h, base64}` (base64 of a
   * PNG, no data: prefix). Lines of 78 characters, as the slicers write them.
   */
  function block(images) {
    const list = (Array.isArray(images) ? images : []).filter((i) => i && i.w && i.h && i.base64);
    if (!list.length) return '';
    const lines = [';', '; THUMBNAIL_BLOCK_START'];
    for (const img of list) {
      const b64 = String(img.base64).replace(/\s+/g, '');
      lines.push(`; thumbnail begin ${img.w}x${img.h} ${b64.length}`);
      for (let i = 0; i < b64.length; i += 78) lines.push('; ' + b64.slice(i, i + 78));
      lines.push('; thumbnail end', ';');
    }
    lines.push('; THUMBNAIL_BLOCK_END', '');
    return lines.join('\n') + '\n';
  }

  /**
   * Where the block goes in `headText`, as a UTF-8 BYTE offset (the caller
   * splices bytes): just after the `; HEADER_BLOCK_END` line, else at the start.
   */
  function insertAt(headText) {
    const text = String(headText || '');
    const m = /^; HEADER_BLOCK_END[^\n]*\n/m.exec(text);
    if (!m) return 0;
    return utf8Length(text.slice(0, m.index + m[0].length));
  }

  // By hand: the Mac runs this in JavaScriptCore, which has no Buffer.
  function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; }
      else n += 3;
    }
    return n;
  }

  const api = { sizes, setting, has, block, insertAt, MAX_SIZES, MAX_TOTAL_PIXELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytGcodeThumbnail = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
