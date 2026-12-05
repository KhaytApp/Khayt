'use strict';
/**
 * THIS COMPUTER'S yes to a connector, before its own first send (connectors v1.1, gap 3; Figma
 * page 35, B-desktop / E-desktop). The shop's consent is the book's and syncs; this one never
 * does: a confirmation made on one computer must not let another computer send. So it lives in
 * the app's own folder (userData), written by main alone, and the window reaches it only through
 * IPC, never the path.
 *
 * Kept per BOOK and per connector, as the grant's canonical form (lib/plugin-manifest.js
 * grantCanonical): a different shop's book opened on this computer starts unconfirmed, and a
 * grant that asks for more reads differently, so this computer asks again. A book is named by a
 * hash of where its file is on this computer (the confirmation never leaves this computer, so a
 * local name is enough; a book moved to another folder asks once more, which is the safe way).
 *
 * The file: { v: 1, books: { [bookKey]: { [connectorId]: canonical } } }, written to a temp file
 * and renamed over the old one, so a crash mid-write leaves the old file whole.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BOOKS = 50;   // a computer that has opened many books keeps the newest 50

function bookKeyOf(storePath) {
  if (typeof storePath !== 'string' || !storePath) return '';
  return crypto.createHash('sha256').update(path.resolve(storePath)).digest('hex').slice(0, 32);
}

function createConfirmations({ file }) {
  if (typeof file !== 'string' || !file) throw new Error('connector-confirmations: no file');

  function read() {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && j.v === 1 && j.books && typeof j.books === 'object' && !Array.isArray(j.books)) return j;
    } catch (_) { /* missing or unreadable: nothing confirmed, which is the safe answer */ }
    return { v: 1, books: {} };
  }

  function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  /** Whether this computer confirmed exactly this grant for this connector in this book. */
  function isConfirmed(bookKey, id, canonical) {
    if (!bookKey || typeof id !== 'string' || !id || typeof canonical !== 'string' || !canonical) return false;
    const book = read().books[bookKey];
    return !!(book && typeof book === 'object' && book[id] === canonical);
  }

  /** This computer says yes to what the connector sends now. */
  function confirm(bookKey, id, canonical) {
    if (!bookKey || typeof id !== 'string' || !id || typeof canonical !== 'string' || !canonical) return false;
    const data = read();
    const book = Object.assign({}, data.books[bookKey] || {});
    book[id] = canonical;
    // Newest book last, so the cap drops the books not opened for longest.
    delete data.books[bookKey];
    data.books[bookKey] = book;
    const keys = Object.keys(data.books);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_BOOKS))) delete data.books[k];
    write(data);
    return true;
  }

  /** Forget connectors no longer installed in this book. Writes only when something goes. */
  function prune(bookKey, installedIds) {
    if (!bookKey) return 0;
    const data = read();
    const book = data.books[bookKey];
    if (!book || typeof book !== 'object') return 0;
    const keep = new Set((Array.isArray(installedIds) ? installedIds : []).filter((x) => typeof x === 'string'));
    let gone = 0;
    for (const id of Object.keys(book)) if (!keep.has(id)) { delete book[id]; gone++; }
    if (gone) {
      if (!Object.keys(book).length) delete data.books[bookKey];
      write(data);
    }
    return gone;
  }

  return { isConfirmed, confirm, prune, read };
}

module.exports = { createConfirmations, bookKeyOf, MAX_BOOKS };
