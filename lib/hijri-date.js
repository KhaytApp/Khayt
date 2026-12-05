'use strict';

/**
 * A date in the Saudi Hijri calendar (Umm al-Qura), for a document's second
 * rendering of its issue date.
 *
 * This lived in renderer/app-helpers.js, so only the desktop could print one.
 * The Mac invoice engine was handed `hijriDate: function () { return ''; }`
 * instead, and the "Show Hijri date" switch — on by default — printed nothing
 * on any Mac invoice (Dec 3 feature review). One formatter now, read by the
 * desktop's helper and by the Mac's invoice script alike.
 *
 * `Intl` with the `islamic-umalqura` calendar is available in Electron's V8
 * and in the JavaScriptCore the Mac runs, so the same call answers both.
 *
 *   short  "1448/01/16"            year/month/day, Latin digits
 *   long   "١٦ محرم ١٤٤٨ هـ"-style    Arabic month name, Latin digits
 *
 * An empty, missing or unreadable date is '' — the document then leaves the
 * row out rather than printing "Invalid Date".
 */
(function (global) {
  /*
   * A DAY IS A DAY IN EVERY TIME ZONE. `new Date('2026-07-02')` is UTC
   * midnight; formatted in local time it is 1 July anywhere west of UTC, so a
   * Los Angeles machine printed 16 Muharram for an invoice dated 17 Muharram
   * (main went red on the America/Los_Angeles unit run, Dec 5). A date-only
   * 'YYYY-MM-DD' is a calendar day: it is built at UTC midnight and formatted
   * in UTC, so every computer prints the same day. A full timestamp is a
   * moment, and keeps reading as the local day it falls on.
   */
  const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

  function format(isoDate, style) {
    if (!isoDate) return '';
    try {
      const day = DAY_ONLY.exec(String(isoDate).trim());
      const d = day ? new Date(Date.UTC(+day[1], +day[2] - 1, +day[3])) : new Date(isoDate);
      if (isNaN(d.getTime())) return '';
      const zone = day ? { timeZone: 'UTC' } : {};
      if (style === 'long') {
        return d.toLocaleDateString('ar-SA-u-ca-islamic-umalqura-nu-latn', {
          day: 'numeric', month: 'long', year: 'numeric', ...zone,
        });
      }
      const parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
        day: '2-digit', month: '2-digit', year: 'numeric', ...zone,
      }).formatToParts(d);
      const pick = (type) => (parts.find((p) => p.type === type) || {}).value || '';
      const y = pick('year'), m = pick('month'), dd = pick('day');
      return (y && m && dd) ? `${y}/${m}/${dd}` : '';
    } catch (e) { return ''; }
  }

  const api = { format };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytHijriDate = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
