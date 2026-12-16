'use strict';
/**
 * A FILE HANDED TO THE SYSTEM TO OPEN IS A DOCUMENT, NEVER A PROGRAM IN DISGUISE.
 *
 * Every path the desktop hands to shell.openPath has passed an extension list and a real-path check
 * (lib/safe-file-path.js, lib/main/linked-folders.js). That is what Windows goes by: ShellExecute
 * picks the handler from the extension, so a shortcut renamed x.stl opens in the STL viewer. Not
 * every system does:
 *
 *   macOS     a Finder ALIAS is resolved by its alias flag (FinderInfo kIsAlias), whatever its name:
 *             an alias named x.stl that points at an app launches the app (#3416 review).
 *   Linux     xdg-open may decide by CONTENT when the name says nothing it knows: a .desktop entry
 *             or a program named x.stl can be taken for what it is.
 *
 * So the file's first bytes, and on macOS its alias flag, are read before it is opened, and a file
 * that is really a launcher, a shortcut or a program is not opened. Nothing a shop prints or keeps
 * starts like one: a model, a picture, a PDF and a text each have their own start.
 *
 * Shared rule: test/fixtures/launch-guard-vectors.json.
 */

/** How many leading bytes the rule reads. */
const HEAD_BYTES = 4096;

const startsWith = (buf, bytes, at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

/**
 * The first non-blank, non-comment line of a text head (a UTF-8 BOM, blank lines and `#` / `;`
 * comment lines skipped, as a .desktop or .url reader skips them), or ''.
 */
function firstLine(buf) {
  let s;
  try { s = Buffer.from(buf).toString('utf8'); } catch (_) { return ''; }
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  for (const raw of s.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    return line;
  }
  return '';
}

/**
 * What a file's first bytes say it really is, when that is something that runs or points elsewhere:
 * 'elf' | 'mach-o' | 'pe' | 'shebang' | 'desktop-entry' | 'windows-shortcut' | 'internet-shortcut' |
 * 'mac-bookmark'; null for anything else (a document).
 */
function launcherKind(head) {
  const b = head instanceof Uint8Array ? head : Buffer.from(head || []);
  if (startsWith(b, [0x7f, 0x45, 0x4c, 0x46])) return 'elf';
  // Mach-O, both byte orders, and universal ("fat") binaries, 32 and 64, both byte orders.
  for (const m of [[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe],
    [0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbf], [0xbe, 0xba, 0xfe, 0xca], [0xbf, 0xba, 0xfe, 0xca]]) {
    if (startsWith(b, m)) return 'mach-o';
  }
  // A Windows program: "MZ", and the "PE\0\0" signature where e_lfanew (offset 0x3C) points. "MZ"
  // alone is two letters a text or CSV may start with.
  if (startsWith(b, ascii('MZ')) && b.length >= 0x40) {
    const at = b[0x3c] | (b[0x3d] << 8) | (b[0x3e] << 16) | (b[0x3f] << 24);
    if (at >= 0x40 && startsWith(b, [0x50, 0x45, 0x00, 0x00], at)) return 'pe';
  }
  if (startsWith(b, ascii('#!')) || startsWith(b, [0xef, 0xbb, 0xbf, 0x23, 0x21])) return 'shebang';
  // A Windows shell link: header size 0x4C and the ShellLink CLSID.
  if (startsWith(b, [0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46])) return 'windows-shortcut';
  // A macOS bookmark (what a Finder alias holds today): "book", four zero bytes, "mark".
  if (startsWith(b, ascii('book')) && startsWith(b, [0, 0, 0, 0], 4) && startsWith(b, ascii('mark'), 8)) return 'mac-bookmark';
  const line = firstLine(b.subarray(0, HEAD_BYTES)).toLowerCase();
  if (line === '[desktop entry]') return 'desktop-entry';
  if (line === '[internetshortcut]') return 'internet-shortcut';
  return null;
}

/**
 * Is a macOS FinderInfo (32 bytes, as hex, spaces and newlines allowed) marked as an alias:
 * finderFlags is the big-endian 16 bits at offset 8, and kIsAlias is 0x8000.
 */
function finderInfoIsAlias(hex) {
  const h = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  if (h.length < 20) return false;
  return (parseInt(h.slice(16, 18), 16) & 0x80) !== 0;
}

const api = { HEAD_BYTES, launcherKind, finderInfoIsAlias };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.KhaytLaunchGuard = api;
