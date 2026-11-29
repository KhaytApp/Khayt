/**
 * Parse JSON and strip __proto__ / constructor / prototype keys (prototype pollution).
 * Throws on invalid JSON (same as JSON.parse).
 *
 * JSON.parse creates each such key as an ordinary OWN property (it never sets
 * a prototype), so removing them after the parse gives exactly what a reviver
 * returning undefined for them gave. A reviver is a function call for every
 * value in the document: on the store of a 16k-model library that was ~43 ms
 * a parse against ~13 ms for a parse and this walk, and the store is read on
 * every save (desktop hang plan B, Nov 30). The walk keeps its own stack, so
 * a deeply nested document cannot overflow the call stack here.
 */
function safeJsonParse(text) {
  const root = JSON.parse(text);
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const x = v[i];
        if (x && typeof x === 'object') stack.push(x);
      }
      continue;
    }
    for (const k of Object.keys(v)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') { delete v[k]; continue; }
      const x = v[k];
      if (x && typeof x === 'object') stack.push(x);
    }
  }
  return root;
}

module.exports = { safeJsonParse };
