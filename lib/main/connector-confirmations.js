'use strict';
/**
 * THIS COMPUTER'S yes to a connector, before its own first send (connectors v1.1, gap 3; Figma
 * page 35, B-desktop / E-desktop). The shop's consent is the book's and syncs; this one never
 * does: a confirmation made on one computer must not let another computer send. So it lives in
 * the app's own folder (userData), written by main alone, and the window reaches it only through
 * IPC, never the path.
 *
 * The same model as the Mac (#3020, Shop+ConnectorConfirm.swift):
 *  - one yes per SHOP × connector. The shop is lib/plugin-manifest.js connectorShopKey: the
 *    Khayt Cloud shop when signed in, else the book's own id (settings.bookId). Never the file's
 *    path, so another shop's book saved at the same place starts unconfirmed;
 *  - the yes keeps the GRANT it said yes to, and holds while the connector's grant asks for no
 *    more than that one (lib/plugin-manifest.js grantWithin: an update that narrows keeps it, one
 *    that widens asks again);
 *  - this book's yeses for connectors no longer installed go; then the newest KEPT of all books
 *    are kept.
 *
 * The file: { v: 2, yeses: { "<shopKey>|<connectorId>": { grant, at } } }, written to a temp file
 * and renamed over the old one (mode 600), so a crash mid-write leaves the old file whole. An
 * unreadable file means nothing is confirmed, which is the safe answer.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const M = require('../plugin-manifest.js');

const KEPT = 200;   // as the Mac's connectorConfirmedKept: the most yeses kept across every book

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function createConfirmations({ file, now = () => Date.now() }) {
  if (typeof file !== 'string' || !file) throw new Error('connector-confirmations: no file');

  function read() {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && j.v === 2 && isObj(j.yeses)) return j;
    } catch (_) { /* missing or unreadable */ }
    return { v: 2, yeses: {} };
  }

  function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      // Windows: a reader or an antivirus holding the file makes rename fail with EPERM/EBUSY/
      // EACCES for a moment. Once more after a short wait; then give up, leaving no .tmp behind.
      if (!e || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } catch (_) { /* no wait available */ }
      try { fs.renameSync(tmp, file); } catch (e2) { try { fs.unlinkSync(tmp); } catch (_) {} throw e2; }
    }
  }

  const keyOf = (book, id) => book + '|' + id;
  const usable = (book, id, grant) => !!book && typeof id === 'string' && !!id && M.grantCanonical(grant) !== '';

  /** Whether this computer, for this book, said yes to a grant that covers `grant`. */
  function isConfirmed(book, id, grant) {
    if (!usable(book, id, grant)) return false;
    const yes = read().yeses[keyOf(book, id)];
    return !!(isObj(yes) && isObj(yes.grant) && M.grantWithin(grant, yes.grant));
  }

  /** Keep this book's yeses for live connectors only; then the newest KEPT of all. */
  function pruned(yeses, book, live) {
    const out = {};
    for (const [k, v] of Object.entries(yeses)) {
      if (k.startsWith(book + '|') && !live.has(k.slice(book.length + 1))) continue;
      out[k] = v;
    }
    const keys = Object.keys(out);
    if (keys.length <= KEPT) return out;
    const at = (k) => (isObj(out[k]) && Number.isFinite(out[k].at) ? out[k].at : 0);
    const keep = new Set(keys.sort((a, b) => at(b) - at(a)).slice(0, KEPT));
    for (const k of keys) if (!keep.has(k)) delete out[k];
    return out;
  }

  /** This computer says yes, for this book, to `grant`. `liveIds`: the connectors this book has. */
  function confirm(book, id, grant, liveIds) {
    if (!usable(book, id, grant)) return false;
    const data = read();
    data.yeses[keyOf(book, id)] = { grant: JSON.parse(JSON.stringify(grant)), at: now() };
    const live = new Set((Array.isArray(liveIds) ? liveIds : []).filter((x) => typeof x === 'string'));
    live.add(id);
    data.yeses = pruned(data.yeses, book, live);
    write(data);
    return true;
  }

  /** Forget this book's yeses for connectors it no longer has. Writes only when something goes. */
  function prune(book, liveIds) {
    if (!book) return 0;
    const data = read();
    const before = Object.keys(data.yeses).length;
    const live = new Set((Array.isArray(liveIds) ? liveIds : []).filter((x) => typeof x === 'string'));
    const next = {};
    for (const [k, v] of Object.entries(data.yeses)) {
      if (k.startsWith(book + '|') && !live.has(k.slice(book.length + 1))) continue;
      next[k] = v;
    }
    const gone = before - Object.keys(next).length;
    if (gone) { data.yeses = next; write(data); }
    return gone;
  }

  return { isConfirmed, confirm, prune, read };
}

module.exports = { createConfirmations, KEPT };
