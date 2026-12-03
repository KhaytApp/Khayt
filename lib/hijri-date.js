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
  function format(isoDate, style) {
    if (!isoDate) return '';
    try {
      const d = new Date(isoDate);
      if (isNaN(d.getTime())) return '';
      if (style === 'long') {
        return d.toLocaleDateString('ar-SA-u-ca-islamic-umalqura-nu-latn', {
          day: 'numeric', month: 'long', year: 'numeric',
        });
      }
      const parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
        day: '2-digit', month: '2-digit', year: 'numeric',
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
