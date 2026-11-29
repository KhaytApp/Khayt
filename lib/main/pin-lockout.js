'use strict';
/**
 * The desktop PIN pad's attempt limit: the Mac's (OperatorLock.swift
 * lockTries / lockBaseCooldown / lockMaxCooldown), the same numbers and the
 * same rule.
 *
 *   - Ten wrong in a row close the pad: for 60 s, then twice as long each time
 *     it closes again, never more than 15 minutes. A cooldown always ends.
 *   - After a cooldown, one more try, not ten: the count stays at nine until a
 *     right one, so each wrong one closes it again.
 *   - Only a right PIN or code resets it. Waiting does not.
 *   - Operator PINs, the owner's admin PIN and the recovery code count
 *     TOGETHER: they are the same lock, as on the Mac.
 *
 * Kept on this computer (userData), not in the book: it is not shop data, does
 * not sync, and a restore cannot reset it. The LAN server's PIN throttle
 * (lib/lan-auth.js) is a separate counter for a separate door; neither counts
 * the other's attempts.
 */
const TRIES = 10;
const BASE_MS = 60 * 1000;
const MAX_MS = 15 * 60 * 1000;

/**
 * @param {object} deps
 * @param {() => object|null} deps.load     the saved record, or null
 * @param {(rec: object) => void} deps.save
 * @param {() => number} [deps.now]
 */
function createPinLockout(deps = {}) {
  const now = deps.now || (() => Date.now());
  const clean = (r) => ({
    count: Number.isInteger(r && r.count) && r.count >= 0 ? Math.min(r.count, TRIES) : 0,
    until: Number.isFinite(r && r.until) && r.until > 0 ? r.until : 0,
    lockouts: Number.isInteger(r && r.lockouts) && r.lockouts >= 0 ? Math.min(r.lockouts, 30) : 0,
  });
  let rec;
  try { rec = clean(deps.load ? deps.load() : null); } catch (_) { rec = clean(null); }
  const persist = () => { try { if (deps.save) deps.save({ ...rec }); } catch (_) { /* the count is still kept in memory */ } };

  /** When the pad opens again (epoch ms), or 0 when it is open. Never later than MAX_MS from now. */
  function coolingUntil() {
    const t = now();
    if (rec.until <= t) return 0;
    // A clock moved back (or a tampered file) cannot hold the pad shut for longer than the cap.
    if (rec.until - t > MAX_MS) { rec.until = t + MAX_MS; persist(); }
    return rec.until;
  }

  /** A wrong PIN or code. Returns coolingUntil() after counting it. */
  function wrong() {
    rec.count += 1;
    if (rec.count >= TRIES) {
      const ms = Math.min(MAX_MS, BASE_MS * Math.pow(2, rec.lockouts));
      rec.until = now() + ms;
      rec.count = TRIES - 1;
      rec.lockouts += 1;
    }
    persist();
    return coolingUntil();
  }

  /** A right one: everything forgiven. */
  function right() {
    if (rec.count === 0 && rec.until === 0 && rec.lockouts === 0) return;
    rec = clean(null);
    persist();
  }

  return { coolingUntil, wrong, right, snapshot: () => ({ ...rec }) };
}

module.exports = { createPinLockout, TRIES, BASE_MS, MAX_MS };
