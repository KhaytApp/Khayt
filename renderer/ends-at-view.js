/**
 * "Ends 2:04 PM" beside a printer's time left (lib/ends-at.js is the rule; the Mac's
 * EndsAt leads it). Figma: the desktop frame in 7Iqw0GcrLLRW7CLDEhTa1P.
 *
 *   endsAtFor(entry)   the phrase for one machineStatusCache entry, or '' when there is
 *                      none to show (paused, no figure, nothing left).
 *
 * The figure is the one the card shows: the printer's timeRemaining as of its last
 * reading, so the finish is worked out from that reading's time, not from whenever the
 * card happens to be drawn again. A reading older than two polls is an estimate: "~".
 *
 * The clock follows the SYSTEM's 12/24-hour setting, which only the main process can
 * read (hub:system-hour-cycle). Until it answers, the language's own default is used,
 * and the first answer redraws the live lines once.
 */
(function (global) {
  'use strict';

  /** The desktop polls printers every 30 s (main.js printerPollInterval). */
  const POLL_MS = 30000;

  let cycle = null;
  let asked = false;

  function rule() {
    return global.KhaytEndsAt || (typeof require === 'function' ? require('../lib/ends-at.js') : null);
  }

  function tag() {
    if (global.KhaytFormat && typeof global.KhaytFormat.localeTag === 'function') return global.KhaytFormat.localeTag();
    return typeof localeTag === 'function' ? localeTag() : 'en-US';
  }

  function hourCycle() {
    if (!asked) {
      asked = true;
      const api = global.hubAPI;
      if (api && typeof api.systemHourCycle === 'function') {
        Promise.resolve(api.systemHourCycle()).then((c) => {
          if (c !== 'h12' && c !== 'h23') return;
          const changed = c !== cycle;
          cycle = c;
          if (changed) redraw();
        }).catch(() => {});
      }
    }
    if (cycle) return cycle;
    try {
      const hc = new Intl.DateTimeFormat(tag(), { hour: 'numeric' }).resolvedOptions().hourCycle;
      return hc === 'h11' || hc === 'h12' ? 'h12' : 'h23';
    } catch (_) { return 'h23'; }
  }

  function redraw() {
    if (typeof global.updateKanbanLiveStatus === 'function') global.updateKanbanLiveStatus();
    if (typeof global.updateDashLivePrinters === 'function') global.updateDashLivePrinters();
  }

  function word(key, fallback) {
    const tr = typeof global.t === 'function' ? global.t : null;
    const s = tr ? tr(key) : '';
    return s && s !== key ? s : fallback;
  }

  /** The phrase for one cache entry, or ''. `now` is for tests. */
  function endsAtFor(entry, now) {
    const R = rule();
    if (!R || !entry || entry.error) return '';
    const nowMs = Number.isFinite(now) ? now : Date.now();
    const readAt = Number(entry.lastUpdated);
    const from = Number.isFinite(readAt) && readAt > 0 && readAt <= nowMs ? readAt : nowMs;
    const r = R.endsAt({
      nowMs: from,
      timeRemaining: entry.timeRemaining,
      paused: /paus/i.test(String(entry.state || '')),
      approx: R.isApprox({ ageMs: nowMs - from, pollMs: POLL_MS }),
      localeTag: tag(),
      hourCycle: hourCycle(),
      words: { endsAt: word('mach.ends_at', 'Ends {when}'), endsTomorrow: word('mach.ends_tomorrow', 'tomorrow {time}') },
    });
    return r ? r.text : '';
  }

  /** For tests: forget the system's answer. */
  function _reset(c) { cycle = c || null; asked = !!c; }

  const api = { endsAtFor, POLL_MS, _reset };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytEndsAtView = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
