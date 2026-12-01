/**
 * How deep a JSON text nests, without parsing it (security review of #2793).
 *
 * lib/safe-json.js refuses a document nested past MAX_DEPTH, so a book written
 * deeper than that could never be read back: one ~1,000-deep field, from the
 * window or a LAN body, would make the whole book unreadable. The book is
 * refused at WRITE time instead, with a margin below the read cap, in
 * lib/store-io.js atomicWriteStore (every write of the book goes through it).
 *
 * A scan of the text, one pass, no allocation: brackets inside strings are
 * skipped (with their escapes), so a name like "[[[" is not depth.
 */
const { MAX_DEPTH } = require('./safe-json');

/** The most a WRITTEN book may nest: the read cap less a margin. */
const WRITE_MAX_DEPTH = (Number.isInteger(MAX_DEPTH) ? MAX_DEPTH : 1000) - 50;

/** True when `text` opens more than `limit` objects/arrays inside each other. */
function deeperThan(text, limit) {
  const s = String(text || '');
  let depth = 0;
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;            // \ escapes the next character
      else if (c === 34) inString = false;
      continue;
    }
    if (c === 34) inString = true;
    else if (c === 123 || c === 91) { if (++depth > limit) return true; }
    else if (c === 125 || c === 93) depth--;
  }
  return false;
}

module.exports = { deeperThan, WRITE_MAX_DEPTH };
