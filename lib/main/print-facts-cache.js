'use strict';
/**
 * "How it prints" for a library 3MF, read once per version of the file (feature review, Dec 2).
 *
 * Every open of the Edit print file dialog read the file again (up to 200 MB) and built its whole
 * mesh in the shared 3MF worker, where the converter and the thumbnails queue too; nothing could
 * stop it. Now the answer is kept by the file's path, size and modified time: opening the same file
 * again reads nothing, and a file that changed is read afresh. Two opens while the first read is
 * still running share it (one read, not two). At most MAX entries, the oldest forgotten first.
 * A failed read is not kept, so the next open tries again.
 *
 *   createPrintFactsCache({ run, max }) → { get(path, stat), size() }
 *     run(path) → Promise of what to answer (main.js: the worker's printFacts)
 *     stat: { size, mtimeMs } of the file now
 */
const MAX = 64;

function createPrintFactsCache({ run, max = MAX } = {}) {
  const done = new Map();       // key → answer, oldest first
  const running = new Map();    // key → Promise
  const keyOf = (p, st) => `${p}\u0000${Number(st && st.size) || 0}\u0000${Number(st && st.mtimeMs) || 0}`;

  async function get(p, st) {
    const key = keyOf(p, st);
    if (done.has(key)) {
      const v = done.get(key);
      done.delete(key); done.set(key, v);     // most recently used
      return v;
    }
    if (running.has(key)) return running.get(key);
    const job = (async () => {
      try {
        const v = await run(p);
        if (v && v.ok !== false) {
          // A newer version of the same path replaces the old one.
          for (const k of done.keys()) if (k.startsWith(p + '\u0000')) done.delete(k);
          done.set(key, v);
          while (done.size > max) done.delete(done.keys().next().value);
        }
        return v;
      } finally { running.delete(key); }
    })();
    running.set(key, job);
    return job;
  }

  return { get, size: () => done.size };
}

module.exports = { createPrintFactsCache, MAX };
