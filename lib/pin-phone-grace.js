'use strict';
/**
 * Seven days' grace for phones that send the PIN on every request (item 67;
 * ~/Khayt-proposals/pin-phone-grace.md, the Mac lane's rule). Pure: no clock, no I/O.
 * The shared cases are test/fixtures/pin-phone-grace-vectors.json, which the Mac reads too.
 *
 * A PIN-ONLY PHONE REQUEST carries x-khayt-pin, no x-khayt-device, and a User-Agent that starts
 * with "KhaytCompanion/" (case-sensitive). The User-Agent only ever makes a request REFUSED, never
 * accepted: copying it can only get your own request refused, and the PIN stays the only gate.
 */
(function (global) {
  const UA_PREFIX = 'KhaytCompanion/';
  const GRACE_MS = 7 * 24 * 60 * 60 * 1000;

  /** Header lookup over a plain object, case-insensitively (Node lowercases; fixtures may not). */
  function header(headers, name) {
    if (!headers || typeof headers !== 'object') return undefined;
    if (headers[name] !== undefined) return headers[name];
    const k = Object.keys(headers).find((x) => x.toLowerCase() === name);
    return k === undefined ? undefined : headers[k];
  }

  function isPinOnlyPhone(headers) {
    const ua = header(headers, 'user-agent');
    return header(headers, 'x-khayt-pin') !== undefined
      && header(headers, 'x-khayt-device') === undefined
      && typeof ua === 'string' && ua.startsWith(UA_PREFIX);
  }

  const valid = (iso) => typeof iso === 'string' && Number.isFinite(Date.parse(iso));
  const isoOf = (ms) => new Date(ms).toISOString();

  /**
   * The date the book and this computer's own copy should both hold, or null for nothing.
   * Written once, never moved later: the book's date if there is one, else this computer's copy,
   * else now + 7 days; when both exist and differ, the EARLIER. Nothing with pairing by code off.
   * `{ book, local, now, codeOn }` (ISO strings).
   */
  function stamp(o) {
    const x = o || {};
    if (x.codeOn !== true) return null;
    const have = [x.book, x.local].filter(valid);
    if (have.length) return isoOf(Math.min(...have.map((d) => Date.parse(d))));
    if (!valid(x.now)) return null;
    return isoOf(Date.parse(x.now) + GRACE_MS);
  }

  /** The 401 body after the date. */
  function afterBody(until) {
    return { reason: 'pair-by-number-required', pairBy: until, error: 'Pair this phone again by number.' };
  }

  /**
   * What to do with a request: `{ answer: 'asToday' | 401, pairBy: <iso> | null }`. `pairBy` is the
   * x-khayt-pair-by header to add (every answer to a PIN-only phone request while a date is set);
   * 401 from the date on, answered before the PIN is read or counted.
   */
  function decide(o) {
    const x = o || {};
    if (!valid(x.until) || !isPinOnlyPhone(x.headers)) return { answer: 'asToday', pairBy: null };
    const late = valid(x.now) && Date.parse(x.now) >= Date.parse(x.until);
    return { answer: late ? 401 : 'asToday', pairBy: x.until };
  }

  /** The app build a phone's User-Agent names ("KhaytCompanion/<build> …"), or null. */
  function buildOf(ua) {
    const m = typeof ua === 'string' ? /^KhaytCompanion\/(\S+)/.exec(ua) : null;
    return m ? m[1].slice(0, 40) : null;
  }

  // The owner's list as kept between runs (the Mac's same): at most 50 rows, each
  // {address, build|null, lastSeen ISO}, none older than seven days, newest last; anything
  // malformed is dropped, and a repeated address keeps its newest last-seen (with a known build when
  // the newer row names none).
  const MAX_ROWS = 50;
  function keepRows(rows, nowMs) {
    const byAddress = new Map();
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || typeof r.address !== 'string' || !r.address || typeof r.lastSeen !== 'string') continue;
      const t = Date.parse(r.lastSeen);
      if (!Number.isFinite(t) || t > nowMs + 60000 || nowMs - t > GRACE_MS) continue;
      const row = { address: r.address, build: typeof r.build === 'string' ? r.build : null, lastSeen: new Date(t).toISOString() };
      const had = byAddress.get(row.address);
      if (!had) { byAddress.set(row.address, row); continue; }
      // One row per address: the newest last-seen, and a known build kept when the newer row has none.
      const newer = Date.parse(had.lastSeen) <= t ? row : had;
      const older = newer === row ? had : row;
      byAddress.set(row.address, { ...newer, build: newer.build || older.build });
    }
    return [...byAddress.values()].sort((a, b) => Date.parse(a.lastSeen) - Date.parse(b.lastSeen)).slice(-MAX_ROWS);
  }

  const api = { UA_PREFIX, GRACE_MS, MAX_ROWS, isPinOnlyPhone, stamp, afterBody, decide, buildOf, keepRows };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPinPhoneGrace = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
