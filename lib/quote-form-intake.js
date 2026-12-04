'use strict';
/**
 * A request from the shop's embedded quote form (khayt-cloud #144), taken off
 * Khayt Cloud's Order requests queue and into the book: the rules, in one
 * place for the Import button and for the automatic pass
 * (Settings › Sales channels › Quote form › "Import requests as quotes
 * automatically").
 *
 * Ported from the Mac's QuoteFormFile.swift and WebStoreOrders.swift.
 *
 * ── THE ORDER OF THE STEPS IS THE WHOLE DESIGN ────────────────────────────
 *
 * `DELETE /intake/{id}` deletes the request's kept file on the cloud too. So:
 *
 *   1. download the file;
 *   2. check it (`check`): its SHA-256 against the payload's `file.sha256`
 *      (required) and the `X-Content-SHA256` header (when sent), and its
 *      length against `file.bytes`;
 *   3. write the quote to the book, and wait until it is ON DISK;
 *   4. and ONLY THEN delete the request.
 *
 * Anything that fails before 4 leaves the request in the queue, with its file.
 * A file the cloud has let expire (404 `no-file`) is the one exception: there
 * is nothing left to lose, so the request comes in without it, with a note —
 * unless the cloud says it is gone well before its own keep-until date
 * (`goneEarly`), which is a fault on the cloud: the automatic pass leaves that
 * one for a person.
 *
 * `recorded` is what makes a second pass harmless: a quote already in the book
 * for this request (by `intakeId`, and `intakeAt` when both have one) is not
 * made again; the request is only deleted.
 *
 * Pure: no I/O, no DOM, no clock (every time is handed in).
 */
(function (global) {
  /** The automatic pass: first look this long after Khayt opens, then every … (the Mac's figures). */
  const PASS_FIRST_MS = 20 * 1000;
  const PASS_EVERY_MS = 120 * 1000;

  /** The cloud's `expiresAt` can be this far in the future and a 404 `no-file` still be an expiry. */
  const EARLY_MS = 3600 * 1000;

  /** Meshes and CAD a shop slices itself. Anything else a visitor sent is a machine file, or unknown. */
  const MODEL_KINDS = Object.freeze(['stl', '3mf', 'obj', 'step', 'stp', 'iges', 'igs', 'amf', 'ply']);

  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

  /** A request from the quote form, not a store order or a typed request. */
  function isQuoteForm(item) {
    const p = obj(item && item.payload);
    return !!(p && p.source === 'quote-form');
  }

  /**
   * `payload.file`, read as the Mac reads it, or null when there is no file
   * object. A file object with no name is still a file — gating on the name
   * would import the request without it and then delete it with the request.
   */
  function fileMeta(payload) {
    const p = obj(payload);
    const f = p && obj(p.file);
    if (!f) return null;
    const n = typeof f.bytes === 'number' && Number.isFinite(f.bytes) && f.bytes >= 0 && f.bytes < 1e15 ? Math.trunc(f.bytes) : -1;
    return {
      name: typeof f.name === 'string' && f.name ? f.name : 'model',
      bytes: n,
      sha256: typeof f.sha256 === 'string' ? f.sha256.trim().toLowerCase() : '',
      type: typeof f.type === 'string' ? f.type : '',
      expiresAt: typeof f.expiresAt === 'string' ? f.expiresAt : '',
    };
  }

  /**
   * EVERY file a quote-form request kept (khayt-cloud #237): `payload.files[]` in the order the
   * customer added them, each with the `id` the cloud serves it by (`GET …/file?id=`), else the one
   * `payload.file` of a request from before (no id: the cloud serves its first). [] when none.
   * A file entry with no name is still a file (see fileMeta).
   */
  function fileMetas(payload) {
    const p = obj(payload);
    const list = p && Array.isArray(p.files) ? p.files.map(obj).filter(Boolean) : [];
    if (list.length) {
      return list.map((f) => Object.assign(fileMeta({ file: f }), { id: typeof f.id === 'string' ? f.id.slice(0, 120) : '' }));
    }
    const one = fileMeta(p);
    return one ? [Object.assign(one, { id: '' })] : [];
  }

  /**
   * What the customer chose on the form (khayt-cloud #237 `choice`), read defensively:
   * `{ material: name or '', other: bool, otherMaterial, color, colorOther }`. A request from
   * before has none: all empty.
   */
  function choiceOf(payload) {
    const p = obj(payload);
    const c = p && obj(p.choice);
    const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    const m = c && obj(c.material);
    return {
      material: m ? str(m.name, 60) : '',
      other: !!(c && c.other === true),
      otherMaterial: c ? str(c.otherMaterial, 60) : '',
      color: c ? str(c.color, 40) : '',
      colorOther: !!(c && c.colorOther === true),
    };
  }

  /**
   * The visitor's file name made safe to put on disk: the last path component
   * only, no control characters or ':', no leading dots, at most 200 UTF-8
   * bytes (an extension of up to 12 kept). A stranger's name is never a path.
   */
  function safeName(name) {
    let leaf = String(name == null ? '' : name).replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
    // eslint-disable-next-line no-control-regex
    leaf = leaf.replace(/[\u0000-\u001f\u007f-\u009f:]/g, '').trim().replace(/^\.+/, '');
    const bytes = (s) => new TextEncoder().encode(s).length;
    if (bytes(leaf) > 200) {
      const dot = leaf.lastIndexOf('.');
      const ext = dot > 0 ? leaf.slice(dot + 1).slice(0, 12) : '';
      let stem = dot > 0 ? leaf.slice(0, dot) : leaf;
      const chars = Array.from(stem);
      while (bytes(chars.join('')) > 180) chars.pop();
      stem = chars.join('');
      leaf = ext ? stem + '.' + ext : stem;
    }
    return leaf || 'model';
  }

  function kindOf(name) {
    const leaf = safeName(name).toLowerCase();
    const dot = leaf.lastIndexOf('.');
    return dot > 0 ? leaf.slice(dot + 1) : '';
  }

  /**
   * A file a job could send to a printer as it is: G-code and the rest, and a
   * sliced plate in 3MF clothing (`*.gcode.3mf`). From an anonymous visitor
   * these are kept, never offered to Slice & print.
   */
  function isMachineFile(name) {
    const leaf = safeName(name).toLowerCase();
    if (leaf.endsWith('.gcode.3mf')) return true;
    return MODEL_KINDS.indexOf(kindOf(leaf)) === -1;
  }

  /**
   * Whether Slice & print may send an attached file. A file a quote-form
   * visitor sent (`fromVisitor`) is offered only when it is a mesh or CAD the
   * shop slices itself — judged by its name every time, so a record that
   * predates the mark or was edited elsewhere is not trusted to say.
   */
  function offeredToPrinter(file) {
    if (!file || !file.fromVisitor) return true;
    return !isMachineFile(file.originalName || file.filename || '') && !isMachineFile(file.filename || '');
  }

  /**
   * The bytes, checked: null when they are what the cloud said they are, else
   * `{ code: 'no-checksum' }`, `{ code: 'size', expected, got }` or
   * `{ code: 'checksum' }`.
   *
   * The payload's hash is required — it is what the visitor's upload hashed to
   * when the cloud filed it. The header is checked whenever it is there, but
   * its absence alone is not a refusal: a proxy that strips an unknown header
   * would otherwise strand every quote-form request in the queue for good.
   *
   * `got` = { length, sha256 } of the bytes as they arrived.
   */
  function check(meta, got, header) {
    const expected = String((meta && meta.sha256) || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expected)) return { code: 'no-checksum' };
    if (meta.bytes >= 0 && got.length !== meta.bytes) return { code: 'size', expected: meta.bytes, got: got.length };
    const sent = String(header == null ? '' : header).trim().toLowerCase();
    const actual = String(got.sha256 || '').toLowerCase();
    if (actual !== expected || (sent && sent !== expected)) return { code: 'checksum' };
    return null;
  }

  /** The cloud says the file is gone well before the date it gave for it: a storage fault, not an expiry. */
  function goneEarly(meta, nowMs) {
    const at = meta && meta.expiresAt ? Date.parse(meta.expiresAt) : NaN;
    return Number.isFinite(at) && at > nowMs + EARLY_MS;
  }

  /** When the cloud filed the request, as the book stamps it (`intakeAt`), or ''. */
  function filedAt(item) {
    const ms = item && item.createdAt ? Date.parse(item.createdAt) : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
  }

  /**
   * The job already in the book for this request, or null. Same `intakeId`;
   * and when both carry a filing time, the same one — a queue that hands an
   * old id out again (a store restarted without its counter) is a new request.
   */
  function recorded(printLog, item) {
    if (!Array.isArray(printLog) || !item || !item.id) return null;
    const at = filedAt(item);
    return printLog.find((o) => {
      if (!o || o.intakeId !== item.id) return false;
      if (at && typeof o.intakeAt === 'string' && o.intakeAt && Date.parse(o.intakeAt) !== Date.parse(at)) return false;
      return true;
    }) || null;
  }

  /**
   * What the automatic pass takes from a list: quote-form requests only (a
   * store order is never imported by itself), not one that already failed this
   * session (`gaveUp`), not one being imported right now (`inFlight`).
   */
  function candidates(items, gaveUp, inFlight) {
    const no = (s, id) => !!(s && typeof s.has === 'function' && s.has(id));
    return (Array.isArray(items) ? items : []).filter((it) =>
      it && typeof it.id === 'string' && it.id && isQuoteForm(it) && !no(gaveUp, it.id) && !no(inFlight, it.id));
  }

  const api = {
    PASS_FIRST_MS, PASS_EVERY_MS, EARLY_MS, MODEL_KINDS,
    isQuoteForm, fileMeta, fileMetas, choiceOf, safeName, isMachineFile, offeredToPrinter, check, goneEarly, filedAt, recorded, candidates,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytQuoteFormIntake = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
