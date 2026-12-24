'use strict';

/**
 * Linked files stay right (Dec 23 2026).
 *
 * A model in a linked folder is indexed where it is, and its path was then "known": skipped for
 * good. So a file replaced by a newer one kept the old picture, weight and time, a file read
 * while it was still being copied kept half a file's, and a file moved or renamed lost its
 * record, and with it the jobs and products that print from it.
 *
 * Six questions, all pure: what to read again, whether a file has stopped changing, whether
 * another computer read what the book says, whether the
 * copy here is the one that is behind, which record a new file belongs to, and what a fresh
 * reading may replace. The apps walk, stat, hash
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
  const sameDate = (a, b) => num(a) !== null && num(b) !== null && Math.abs(a - b) <= SAME_DATE_MS;
  const leaf = (p, platform) => String(p).split(platform === 'win' ? /[\\/]/ : '/').pop();

  /**
   * Did ANOTHER computer read what the book says of this file? Only then can the copy here be the
   * one that is behind; on a shop's only computer a file that differs from the book is simply read.
   *
   * The record says who read it (`contentBy`, an id of the machine itself, `reader`): records sync
   * through Khayt Cloud, the list of linked folders does not. A record from before that was kept
   * goes by the list: another computer's entry over the same path. An entry with this computer's
   * own name is this computer's from before its id was made anew; a new name on its own id is still it.
   *
   * @param {{path, by}} record @param {Array} links `settings.printLibrary.linked`
   * @param {{id, reader, label}} computer this one: its id on the folder list, which a copied
   *   computer shares with the one it was copied from, and its own as a reader, which it does not
   */
  function elsewhere(record, links, computer, platform) {
    const by = text(record.by);
    if (by) return by !== computer.reader;
    return list(links).some((row) => obj(row) && text(row.path) && text(row.computer) && row.computer !== computer.id
      && !(text(row.label) && row.label === computer.label) && LF.under(record.path, row.path, platform));
  }

  /**
   * What a walk of the linked folders means for the records already in the book.
   *
   * @param {object} q
   * @param {Array<{id, path, size, hash, date, other, several}>} q.records this computer's linked records
   *   (`date`: the record's `contentDate`; `other`: `elsewhere`; `several`: more than one file,
   *   never read again here)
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
        // The file is as this computer last saw it, and the book says another content: read by
        // another computer, this copy is behind (`behind`) and there is nothing to read. Otherwise
        // the book went back (a restored backup), and the file is read again.
        const same = was.size === size && sameDate(was.mtimeMs, date)
          && !(text(was.hash) && was.hash !== text(r.hash) && (!text(r.hash) || !r.other));
        if (!same) out.reread.push(r.id);
        continue;
      }
      // Never seen by this computer: its size, and its date when the book has one.
      const booked = num(r.size), read = num(r.date);
      if ((booked !== null && booked > 0 && booked !== size) || (read !== null && !sameDate(read, date))) out.reread.push(r.id);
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
   * Is the copy on THIS computer the one that is behind? Two computers can have one path (a cloud
   * folder, a share), and the one whose copy was old wrote the old file's figures over the new
   * one's. Asked once the file's content is known; true means write nothing, and wait for the
   * file here to change.
   *
   * A computer that remembers the file goes by what happened HERE: changed since it last looked,
   * read it, whatever its date (an older version copied back keeps its old date); not changed,
   * wait. So two computers cannot answer each other in turns: each write needs a change of its
   * own. Only a computer that has never seen the file goes by the date, and with no date in the
   * book it waits.
   *
   * @param {{path, hash, date, other}} record as the book has it (`date`: `contentDate`;
   *   `other`: `elsewhere`, and without it nothing is behind)
   * @param {{path, size, mtimeMs, hash}} [was] what this computer last saw
   * @param {{size, mtimeMs, hash}} now
   */
  function behind(record, was, now, platform) {
    const book = text(record.hash);
    if (!book || now.hash === book || !record.other) return false;
    const seen = obj(was) && text(was.path) && key(was.path, platform) === key(record.path, platform) ? was : null;
    const own = seen && text(seen.hash);
    const changed = !!seen && (own ? own !== now.hash : !(seen.size === now.size && sameDate(seen.mtimeMs, now.mtimeMs)));
    if (seen) return !changed;
    const read = num(record.date), date = num(now.mtimeMs);
    return read === null || date === null || date - read <= SAME_DATE_MS;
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
   *   swapsKnown, coloursReader, thumbFile, source, licence, mtimeMs, by}} read `thumbFile` left out:
   *   the picture is the app's own affair
   *
   * The designer and licence the OLD file named go with it when another model took its name; what
   * a person typed stays. `fromFile` is what the file said. A record from before it was kept
   * cannot tell the two apart: they stay, and `provenanceUnsure` names them, to be checked.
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
    put('contentDate', num(read.mtimeMs));
    put('contentBy', num(read.mtimeMs) === null ? null : text(read.by));
    const sameModel = !!text(rec.geometryKey) && rec.geometryKey === out.geometryKey;
    const said = obj(rec.fromFile) ? rec.fromFile : null;
    const from = {}, unsure = [];
    for (const k of ['source', 'licence']) {
      const has = text(rec[k]), next = text(read[k]);
      const files = has !== null && said !== null && has === text(said[k]);
      if (next ? (has === null || files) : (files && !sameModel)) out[k] = next || '';
      else if (has !== null && !said && !sameModel && has !== next) unsure.push(k);
      from[k] = next || (files && sameModel ? has : '');
    }
    out.fromFile = from;
    const still = list(rec.provenanceUnsure).filter((k) => text(rec[k]) && out[k] === rec[k]);
    put('provenanceUnsure', still.length || unsure.length ? Array.from(new Set(still.concat(unsure))) : null);
    return mirrored(out);
  }

  const api = { SAME_DATE_MS, elsewhere, look, settled, behind, moved, relocated, refreshed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLinkedRefresh = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
