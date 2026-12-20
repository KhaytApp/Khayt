'use strict';
/**
 * WHEN THIS COMPUTER FIRST SAW EACH PHONE JOB WAITING ON ANOTHER COMPUTER (adopt; Fable on #3497).
 *
 * `{ [job id]: ms }`, kept in this computer's own folder, never in the synced book: a book is the
 * same on every computer, first sight is not. lib/order-new.js markSeen decides what goes in it, and
 * adoptable / adopt offer a job only a day after it. A missing or unreadable file is an empty record:
 * every waiting job is then first seen now, so nothing becomes adoptable sooner by losing it.
 */
const FILE = 'owed-first-seen.json';

function createOwedSeen({ userDataDir, fs, path }) {
  const file = () => path.join(userDataDir(), FILE);
  function read() {
    try {
      const v = JSON.parse(fs.readFileSync(file(), 'utf8'));
      if (!v || typeof v !== 'object' || Array.isArray(v) || !v.seen || typeof v.seen !== 'object' || Array.isArray(v.seen)) return {};
      const out = {};
      for (const [k, t] of Object.entries(v.seen)) if (typeof t === 'number' && Number.isFinite(t)) out[k] = t;
      return out;
    } catch (_) {
      return {};
    }
  }
  /** Written whole, through a temporary file, so a crash leaves the old record or the new one. */
  function write(seen) {
    const f = file();
    const tmp = `${f}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ seen }) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, f);
      return true;
    } catch (_) {
      try { fs.unlinkSync(tmp); } catch (_e) { /* nothing left behind */ }
      return false;
    }
  }
  return { read, write, FILE };
}

module.exports = { createOwedSeen, FILE };
