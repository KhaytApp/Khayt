'use strict';
/**
 * "Ends 2:04 PM": the clock time a running print finishes, beside the time left.
 *
 * The Mac leads this (EndsAt, with test/fixtures/ends-at-vectors.json); this file
 * is the desktop's copy of the same rule, and both read the same vectors.
 *
 *   at = now + timeRemaining, worked out ONCE from the figure the card shows.
 *   Nothing when the print is paused, or the figure is missing, not finite or ≤ 0.
 *
 * The day is the shop's (`timeZone`):
 *   today      "Ends 2:04 PM"
 *   tomorrow   "Ends tomorrow 2:04 PM"         (ends_tomorrow)
 *   2–6 days   "Ends Fri 2:04 PM"              (Intl weekday, abbreviated)
 *   7+ days    "Ends Dec 18 2:04 PM"           (Intl day and abbreviated month)
 * An estimate (counted down between readings, or a reading older than two polls
 * or 20 s) is prefixed "~".
 *
 * The clock is in the app's language and digits but on the SYSTEM's 12/24-hour
 * cycle (`hourCycle`: 'h12' or 'h23'), not the language's default: a shop that set
 * its computer to 24-hour time reads 14:04 in English too.
 *
 * The space before the day period is written out, not left to ICU: Apple's ICU
 * puts U+202F before "PM" and U+00A0 before "م", while Electron's (Chromium's) puts
 * a plain space, and the two apps must print the same string.
 *
 * PURE: no clock, no globals. The words come in as `words` (already translated):
 *   words.endsAt        "Ends {when}"
 *   words.endsTomorrow  "tomorrow {time}"
 */
(function (global) {

  const NNBSP = ' ';
  const NBSP = ' ';
  const DAY_MS = 86400000;
  /** A reading older than this is an estimate, whatever the poll rate (the Mac's: two 10 s polls). */
  const FRESH_MS = 20000;

  /** The calendar day of `ms` in `timeZone`, as a count of days (for differences only). */
  function dayNumber(ms, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date(ms));
    const get = (type) => Number(parts.find((p) => p.type === type).value);
    return Math.round(Date.UTC(get('year'), get('month') - 1, get('day')) / DAY_MS);
  }

  /** The end as the zone's wall clock, "YYYY-MM-DDTHH:mm" (the vectors' `local`). */
  function localStamp(ms, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms));
    const get = (type) => parts.find((p) => p.type === type).value;
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  }

  /** Which day `atMs` falls on, seen from `nowMs`: 'today' | 'tomorrow' | 'weekday' | 'date'. */
  function dayKind(nowMs, atMs, timeZone) {
    const d = dayNumber(atMs, timeZone) - dayNumber(nowMs, timeZone);
    if (d <= 0) return 'today';
    if (d === 1) return 'tomorrow';
    if (d <= 6) return 'weekday';
    return 'date';
  }

  /** The locale tag with its digits: the language's tag, `nu-arab` or `nu-latn` as asked. */
  function withDigits(tag, digits) {
    const base = String(tag || 'en-US').replace(/-nu-[a-z]+/i, '');
    if (digits !== 'arab' && digits !== 'latn') return String(tag || 'en-US');
    return base + (/-u-/.test(base) ? '' : '-u') + '-nu-' + digits;
  }

  /** "2:04 PM" / "14:04" / "2:04 م", on the given cycle, with the separator written out. */
  function clockText(atMs, opts) {
    const tag = withDigits(opts.localeTag, opts.digits);
    const hourCycle = opts.hourCycle === 'h12' ? 'h12' : 'h23';
    const parts = new Intl.DateTimeFormat(tag, { hour: 'numeric', minute: '2-digit', hourCycle, timeZone: opts.timeZone })
      .formatToParts(new Date(atMs));
    const arabic = /^ar\b/i.test(tag);
    let out = '';
    parts.forEach((p, i) => {
      const next = parts[i + 1], prev = parts[i - 1];
      const besidePeriod = p.type === 'literal' && /^\s+$/.test(p.value)
        && ((next && next.type === 'dayPeriod') || (prev && prev.type === 'dayPeriod'));
      out += besidePeriod ? (arabic ? NBSP : NNBSP) : p.value;
    });
    return out;
  }

  function fill(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  }

  /**
   * Is the figure an estimate? Counted down between readings, or a reading older
   * than two polls (and never fresher than 20 s).
   */
  function isApprox(input) {
    if (input && input.countedDown) return true;
    const age = Number(input && input.ageMs);
    if (!Number.isFinite(age)) return false;
    const poll = Number(input.pollMs);
    const limit = Math.max(FRESH_MS, Number.isFinite(poll) && poll > 0 ? 2 * poll : 0);
    return age > limit;
  }

  /**
   * The finish, or null when there is none to show.
   *
   * @param input {
   *   nowMs, timeRemaining (seconds, the figure the card shows), paused, approx,
   *   timeZone, localeTag, digits ('latn' | 'arab' | undefined), hourCycle ('h12' | 'h23'),
   *   words: { endsAt, endsTomorrow }
   * }
   * @returns { atMs, local, day, approx, time, when, text } | null
   */
  function endsAt(input) {
    if (!input || input.paused) return null;
    const left = input.timeRemaining;
    if (left == null || typeof left === 'boolean' || left === '') return null;
    const secs = Number(left);
    if (!Number.isFinite(secs) || secs <= 0) return null;
    const nowMs = Number(input.nowMs);
    if (!Number.isFinite(nowMs)) return null;
    const atMs = nowMs + secs * 1000;
    const opts = { localeTag: input.localeTag, digits: input.digits, hourCycle: input.hourCycle, timeZone: input.timeZone || undefined };
    const day = dayKind(nowMs, atMs, opts.timeZone);
    const time = clockText(atMs, opts);
    const tag = withDigits(opts.localeTag, opts.digits);
    const words = input.words || {};
    let dayPart;
    if (day === 'today') dayPart = time;
    else if (day === 'tomorrow') dayPart = fill(words.endsTomorrow || 'tomorrow {time}', { time });
    else if (day === 'weekday') dayPart = new Intl.DateTimeFormat(tag, { weekday: 'short', timeZone: opts.timeZone }).format(new Date(atMs)) + ' ' + time;
    else dayPart = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: opts.timeZone }).format(new Date(atMs)) + ' ' + time;
    const approx = !!input.approx;
    const when = (approx ? '~' : '') + dayPart;
    return { atMs, local: localStamp(atMs, opts.timeZone), day, approx, time, when, text: fill(words.endsAt || 'Ends {when}', { when }) };
  }

  /**
   * The system's 12/24-hour cycle, from what the main process can read: macOS's
   * "24-hour time" switch (AppleICUForce24HourTime / AppleICUForce12HourTime),
   * else the system locale's own default. Never the app language's default.
   */
  function hourCycleFrom(sys) {
    const s = sys || {};
    if (s.force24 === true) return 'h23';
    if (s.force12 === true) return 'h12';
    try {
      const hc = new Intl.DateTimeFormat(s.systemLocale || undefined, { hour: 'numeric' }).resolvedOptions().hourCycle;
      return hc === 'h11' || hc === 'h12' ? 'h12' : 'h23';
    } catch (_) {
      return 'h23';
    }
  }

  const api = { endsAt, isApprox, dayKind, clockText, localStamp, hourCycleFrom, FRESH_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytEndsAt = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
