/**
 * Parse JSON and strip __proto__ / constructor / prototype keys (prototype pollution).
 * Throws on invalid JSON (same as JSON.parse).
 *
 * JSON.parse creates each such key as an ordinary OWN property (it never sets
 * a prototype), so removing them after the parse gives exactly what a reviver
 * returning undefined for them gave. A reviver is a function call for every
 * value in the document: on the store of a 16k-model library that was ~43 ms
 * a parse against ~13 ms for a parse and this walk, and the store is read on
 * every save (desktop hang plan B, Nov 30).
 *
 * The walk keeps its own stack (no recursion), visits each value once, and
 * holds at most the values still to visit, so a very wide or very long
 * document costs what its parse did and cannot hang. Some callers read files
 * from outside (a backup picked to restore, an import, an offsite copy), so
 * depth is CAPPED: the reviver's recursion refused documents nested past
 * ~2,500–3,650 levels with a RangeError, and a document deeper than MAX_DEPTH
 * is refused the same way, at the same depth on every machine. A real store
 * nests about ten levels.
 */
const MAX_DEPTH = 1000;

function safeJsonParse(text) {
  const root = JSON.parse(text);
  const stack = [root, 0];
  while (stack.length) {
    const depth = stack.pop();
    const v = stack.pop();
    if (!v || typeof v !== 'object') continue;
    if (depth > MAX_DEPTH) throw new RangeError('JSON nested deeper than ' + MAX_DEPTH + ' levels');
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const x = v[i];
        if (x && typeof x === 'object') stack.push(x, depth + 1);
      }
      continue;
    }
    for (const k of Object.keys(v)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') { delete v[k]; continue; }
      const x = v[k];
      if (x && typeof x === 'object') stack.push(x, depth + 1);
    }
  }
  return root;
}

module.exports = { safeJsonParse, MAX_DEPTH };
