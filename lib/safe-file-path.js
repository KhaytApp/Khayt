'use strict';
/**
 * Is this a real file, of a kind we expect, inside one of these folders?
 *
 * Main process only. The folder checks in front of hub:open-path and
 * hub:copy-file-to-vault compared the path as the window SPELLED it. A symlink
 * spells one place and is another: `~/Downloads/model.stl` can point at
 * `~/.ssh/id_ed25519`, and `~/Downloads/report.pdf` at an app bundle. So the
 * path is resolved to where it really is (fs.realpathSync) and THAT is checked —
 * against the folders' own real paths too, because on macOS the temp folder is
 * /var/… and really /private/var/….
 *
 * The extension is the real file's, for the same reason, and must be one the
 * caller lists: opening or copying a file the app never writes or reads is not
 * something the window has any business asking for.
 *
 * Returns { ok: true, real } or { ok: false, error }.
 */
/**
 * A name's extension as the allow-lists judge it: the text after the LAST dot of the final path
 * component, lower-cased, nothing trimmed. A component that is only a leading dot and a word
 * (`.stl`) has none, and nor does one ending in a dot (`x.bat.`). Shared with the Mac through
 * test/fixtures/attachment-openable-vectors.json.
 */
function extOf(name) {
  const leaf = String(name == null ? '' : name).split(/[\\/]/).pop();
  const dot = leaf.lastIndexOf('.');
  return dot > 0 ? leaf.slice(dot + 1).toLowerCase() : '';
}

/** May a file by this name be handed to the system to open, by this allow-list. */
function openableName(name, exts) {
  const ext = extOf(name);
  return ext !== '' && exts.includes(ext);
}

function realFileWithin(filePath, { dirs = null, exts, anyKind = false, fs, path }) {
  const raw = String(filePath || '');
  if (!raw) return { ok: false, error: 'No file' };
  let real;
  try { real = fs.realpathSync(path.resolve(raw)); } catch (_) { return { ok: false, error: 'File not found' }; }
  let stat;
  try { stat = fs.statSync(real); } catch (_) { return { ok: false, error: 'File not found' }; }
  if (!stat.isFile()) return { ok: false, error: 'Not a file' };
  if (!anyKind && !openableName(real, exts)) return { ok: false, error: `Files of type .${extOf(real) || '?'} are not allowed here` };
  if (dirs) {
    const inside = dirs.some((d) => {
      let root;
      try { root = fs.realpathSync(path.resolve(String(d))); } catch (_) { return false; }
      return real.startsWith(root + path.sep);
    });
    if (!inside) return { ok: false, error: 'Source path is outside allowed directories' };
  }
  return { ok: true, real };
}

/** What the app writes and then opens for the shop: reports, invoices, exports. */
const OPENABLE_EXTS = Object.freeze(['pdf', 'csv', 'txt', 'png', 'jpg', 'jpeg', 'webp']);

/**
 * A page the APP wrote (an order's status page, an export) and opens from its own folders only
 * (userData, temp: hub:open-file). Never from Downloads, Documents or the Desktop, and never an
 * attachment: a web page found there is not the app's, and it runs what it carries.
 */
const APP_PAGE_EXTS = Object.freeze(['html', 'htm']);

/** What a job's file vault holds: print files, their archives, and QC photos. */
const VAULT_EXTS = Object.freeze(['stl', '3mf', 'obj', 'step', 'stp', 'gcode', 'gco', 'zip',
  'jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf']);

/**
 * What a shop attaches and later opens from inside the app: an order's files, a
 * product's documents, a job's vault, an expense's receipt. Documents, pictures
 * and print files — every one opens in a viewer, a slicer or an office app.
 *
 * Never anything the OS would RUN when "opened": .exe/.msi/.bat/.cmd/.ps1/.vbs/
 * .js/.hta/.scr/.lnk/.url/.jar/.sh/.command/.app/.desktop/.AppImage and kin.
 * The attach pickers offer "All Files", so such a file can sit in these folders —
 * and the name on disk comes from a book that syncs between devices. An allow
 * list is the only shape that stays safe as operating systems add launchers.
 * (`zip` is here because the vault takes archives of print files; opening one
 * shows its contents, it does not run them.)
 */
// Agreed with the native Mac app: test/fixtures/attachment-openable-vectors.json `allow`, in its order.
// Anything else is shown in its folder, never opened (scad and ipt by name: their apps run what they hold;
// the legacy doc/xls/ppt and the macro forms carry macros; svg and html run script in a browser).
const ATTACHMENT_EXTS = Object.freeze([
  // models
  'stl', '3mf', 'obj', 'step', 'stp', 'iges', 'igs', 'sldprt', 'f3d', 'fbx', 'ply', 'amf',
  // machine files
  'gcode', 'gco', 'g', 'bgcode', 'ufp', 'nc', 'ctb', 'cbddlp', 'photon', 'pwmx', 'goo', 'lys',
  // pictures
  'png', 'jpg', 'jpeg', 'gif', 'heic', 'heif', 'webp', 'tif', 'tiff', 'bmp',
  // documents
  'pdf', 'txt', 'csv', 'rtf',
  // office, without macros
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp',
  // video: a printer's time-lapse kept with its job as proof (lib/timelapse-attach.js)
  'mp4', 'mov', 'm4v',
  // archives of print files (the vault): unpacked or browsed, never run
  'zip',
]);

/** What an expense's receipt may be: the receipt pickers' own filter. */
const RECEIPT_EXTS = Object.freeze(['pdf', 'png', 'jpg', 'jpeg']);

/**
 * A print model, by its extension: what a library or linked model may be handed to the system's own
 * app as (lib/model-file-type.js's model kinds). Nothing else in the library is opened that way.
 */
const MODEL_EXTS = Object.freeze(['3mf', 'stl', 'step', 'stp', 'obj', 'gcode', 'gco', 'g', 'bgcode']);

module.exports = { realFileWithin, extOf, openableName, OPENABLE_EXTS, APP_PAGE_EXTS, VAULT_EXTS, ATTACHMENT_EXTS, RECEIPT_EXTS, MODEL_EXTS };
