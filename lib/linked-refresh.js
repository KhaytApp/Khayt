'use strict';

/**
 * Linked files stay right (Dec 23 2026).
 *
 * A model in a linked folder is indexed where it is, and its path was then "known": skipped for
 * good. So a file replaced by a newer one kept the old picture, weight and time, a file read
 * while it was still being copied kept half a file's, and a file moved or renamed lost its
 * record, and with it the jobs and products that print from it.
 *
 * Four questions, all pure: what to read again, whether a file has stopped changing, which
 * record a new file belongs to, and what a fresh reading may replace. The apps walk, stat, hash
 * and write. The Mac's twin is `KhaytCore/LinkedRefresh.swift`; both are held to
 * `test/fixtures/linked-refresh-vectors.json`.
 *
 * What each computer last saw (`remembered`: path, size, date and content hash, by record id) is
 * kept on that computer, outside the book: a date is no reason to write and sync a record.
 */
(function (global) {
  const PV = (typeof require === 'function') ? require('./print-versions') : global.KhaytPrintVersions;
  const LF = (typeof require === 'function') ? require('./linked-folders') : global.KhaytLinkedFolders;

  /** FAT and some shares keep a date to 2 seconds, so dates this near are one date. */
  const SAME_DATE_MS = 2000;

  const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null);
  const list = (v) => (Array.isArray(v) ? v : []);

  /** One path, however its accents or (on Windows) its case and separators are written. */
  function key(p, platform) {
    const s = String(p).normalize('NFC');
    return platform === 'win' ? s.replace(/\//g, '\\').toLowerCase() : s;
  }
  const leaf = (p, platform) => String(p).split(platform === 'win' ? /[\\/]/ : '/').pop();

  /**
   * What a walk of the linked folders means for the records already in the book.
   *
   * @param {object} q
   * @param {Array<{id, path, size, hash, several}>} q.records this computer's linked records
   *   (`several`: more than one file, never read again here)
   * @param {Array<{path, size, mtimeMs, online}>} q.files every model file the walk listed
   * @param {string[]} q.roots the linked folders that were there and walked
   * @param {Object<string, {path, size, mtimeMs, hash}>} q.remembered by record id
   * @param {string[]} q.unreadable folders the walk could not read
   * @param {boolean} q.stopped the walk was stopped before its end
   * @returns {{reread: string[], remember: string[], fresh: string[], missing: string[]}}
   *   ids to read again; ids whose file is as the book says, to remember; paths no record has;
   *   ids whose file is not where it was
   */
  function look({ records, files, roots, remembered, unreadable, stopped, platform } = {}) {
    const recs = list(records).filter((r) => obj(r) && text(r.path));
    const found = list(files).filter((f) => obj(f) && text(f.path));
    const at = new Map(found.map((f) => [key(f.path, platform), f]));
    const known = new Set(recs.map((r) => key(r.path, platform)));
    const seen = obj(remembered) ? remembered : {};
    const out = { reread: [], remember: [], fresh: [], missing: [] };

    // A folder that suddenly lists nothing is a drive that is away, not a shop that deleted it all.
    const alive = list(roots).filter((r) => found.some((f) => LF.under(f.path, r, platform)));
    const gone = (r) => !stopped && alive.some((d) => LF.under(r.path, d, platform))
      && !list(unreadable).some((d) => LF.under(r.path, d, platform));

    for (const r of recs) {
      const f = at.get(key(r.path, platform));
      if (!f) { if (gone(r)) out.missing.push(r.id); continue; }
      if (f.online || r.several) continue;         // reading it would download it; or not one file's
      const size = num(f.size), date = num(f.mtimeMs);
      if (size === null || date === null) continue;
      const was = Object.prototype.hasOwnProperty.call(seen, r.id) && obj(seen[r.id]) ? seen[r.id] : null;
      if (was && key(was.path, platform) === key(r.path, platform)) {
        const same = was.size === size && num(was.mtimeMs) !== null && Math.abs(was.mtimeMs - date) <= SAME_DATE_MS
          && (text(was.hash) || '') === (text(r.hash) || '');
        if (!same) out.reread.push(r.id);
        continue;
      }
      // Never seen by this computer: the size is all the book can say.
      const booked = num(r.size);
      if (booked !== null && booked > 0 && booked !== size) out.reread.push(r.id);
      else out.remember.push(r.id);
    }
    for (const f of found) if (!known.has(key(f.path, platform))) out.fresh.push(f.path);
    return out;
  }

  /** Has a file stopped changing between two looks? An empty one is a copy that has just begun. */
  function settled(first, second) {
    if (!obj(first) || !obj(second)) return false;
    const size = num(second.size), date = num(second.mtimeMs);
    return size !== null && size > 0 && date !== null && first.size === size && first.mtimeMs === date;
  }

  /**
   * Which new files are records' files, moved or renamed: the same content, one to one. With
   * several of either, only a pair that also shares its file name. The content is the same, so a
   * record is never pointed at another model.
   *
   * @param {Array<{id, path, hash}>} missing @param {Array<{path, hash}>} fresh
   * @param {string[]} taken paths other records have
   * @returns {Array<{id, path}>}
   */
  function moved(missing, fresh, taken, platform) {
    const used = new Set(list(taken).map((p) => key(p, platform)));
    const by = new Map();
    const at = (h) => { if (!by.has(h)) by.set(h, { m: [], f: [] }); return by.get(h); };
    for (const m of list(missing)) if (obj(m) && text(m.hash) && text(m.path)) at(m.hash).m.push(m);
    for (const f of list(fresh)) if (obj(f) && text(f.hash) && text(f.path) && !used.has(key(f.path, platform))) at(f.hash).f.push(f);
    const out = [];
    for (const { m, f } of by.values()) {
      if (m.length === 1 && f.length === 1) { out.push({ id: m[0].id, path: f[0].path }); continue; }
      for (const x of m) {
        const name = key(leaf(x.path, platform), platform);
        const named = (y) => key(leaf(y.path, platform), platform) === name;
        const to = f.filter(named);
        if (to.length === 1 && m.filter(named).length === 1) out.push({ id: x.id, path: to[0].path });
      }
    }
    return out;
  }

  /** The record's own file, changed, and the active version kept its mirror (print-versions). */
  function withFile(rec, change) {
    const out = Object.assign({}, rec, { sourceFile: Object.assign({}, obj(rec.sourceFile) ? rec.sourceFile : {}, change) });
    if (Array.isArray(rec.files) && rec.files.length === 1) out.files = [Object.assign({}, rec.files[0], change)];
    return out;
  }
  const mirrored = (rec) => {
    if (!Array.isArray(rec.versions) || !rec.versions.length) return rec;
    const files = Array.isArray(rec.files) && rec.files.length ? rec.files : [rec.sourceFile];
    return Object.assign({}, rec, PV.syncActive(Object.assign({}, rec, { files })));
  };
  const several = (rec) => Array.isArray(rec.files) && rec.files.length > 1;

  /** The record at its file's new path. The name the shop sees stays. */
  function relocated(rec, path, platform) {
    const out = Object.assign({}, rec, { externalPath: path });
    const name = leaf(path, platform);
    if (several(rec) || name === leaf(rec.externalPath || '', platform)) return out;
    out.originalName = name;
    return mirrored(withFile(out, { filename: name, originalName: name }));
  }

  /**
   * The record after its file was read again, or null when there is nothing to write.
   *
   * Only what came out of the file is replaced, and all of it: figures the new file does not have
   * go, rather than stand for a file they were not read from. What a person typed or chose is
   * never touched, and neither is a saved job, quote or product: they keep their own figures.
   *
   * @param {{hash, size, geometryKey, geometryReader, meshTried, parsed, colors, swapCount,
   *   swapsKnown, coloursReader, thumbFile, source, licence}} read `thumbFile` left out: the
   *   picture is the app's own affair
   */
  function refreshed(rec, read) {
    if (!obj(rec) || !obj(read) || !text(read.hash) || several(rec)) return null;
    const size = num(read.size);
    const sized = size !== null && num(obj(rec.sourceFile) ? rec.sourceFile.size : null) !== size;
    if (read.hash === rec.contentHash) return sized ? mirrored(withFile(rec, { size })) : null;

    const out = withFile(rec, size === null ? {} : { size });
    const put = (k, v) => { if (v === undefined || v === null) delete out[k]; else out[k] = v; };
    out.contentHash = read.hash;
    out.geometryKey = text(read.geometryKey);
    put('geometryReader', read.geometryReader);
    put('meshTried', out.geometryKey ? null : read.meshTried);
    out.parsed = obj(read.parsed) ? read.parsed : {};
    out.colors = list(read.colors);
    out.swapCount = num(read.swapCount) || 0;
    put('swapsKnown', read.swapsKnown);
    put('coloursReader', read.coloursReader);
    delete out.figuresStaleFor;
    delete out.indexedOnline;
    // A picture that came with the old file, or was drawn from its shape. Any other is kept.
    if (read.thumbFile !== undefined && (!text(rec.thumbSource) || rec.thumbSource === 'embedded' || rec.thumbSource === 'mesh')) {
      out.thumbFile = text(read.thumbFile);
      out.thumbSource = out.thumbFile ? 'embedded' : null;
    }
    for (const k of ['source', 'licence']) if (!text(rec[k]) && text(read[k])) out[k] = read[k];
    return mirrored(out);
  }

  const api = { SAME_DATE_MS, look, settled, moved, relocated, refreshed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLinkedRefresh = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
