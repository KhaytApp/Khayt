/**
 * The status line under "Let customers price their own model": what this
 * computer last sent to Khayt Cloud for the storefront (the quote sheet,
 * lib/main/quote-sheet-publish.js). The Mac's line (OnlinePane.swift), in the
 * window's words (lan.qs_*). Figma 167:495.
 *
 *   lineFor(status, { on, cloud }) → null (say nothing) | {
 *     needsCloud: true                       the switch is on and there is no cloud
 *   } | {
 *     key,             'lan.qs_published' | 'lan.qs_withdrawn' | 'lan.qs_not_offered' | 'lan.qs_held' | 'lan.qs_failed'
 *     reasonKey?,      on a failure: 'lan.qs_why_401' | 'lan.qs_why_403' | 'lan.qs_why_http'
 *     code?,           the HTTP status, for lan.qs_why_http's {code}
 *     reasonText?,     a failure nobody named (the error as it came)
 *     problem,         red: only when it was not sent
 *     at               when (ISO), shown as a local time
 *   }
 *
 * Shown while the switch is OFF too, so a withdrawal is seen. Pure.
 */
(function (global) {
  'use strict';

  // Named in full, so the locale check can see every key is used.
  const SAID = { published: 'lan.qs_published', withdrawn: 'lan.qs_withdrawn', not_offered: 'lan.qs_not_offered', held: 'lan.qs_held', failed: 'lan.qs_failed' };
  const WHY = { unauthorised: 'lan.qs_why_401', read_only: 'lan.qs_why_403', http: 'lan.qs_why_http' };

  function lineFor(status, opts) {
    const o = opts || {};
    const s = status || {};
    if (o.on && !o.cloud) return { needsCloud: true };
    if (!s.said) return null;
    if (!Object.prototype.hasOwnProperty.call(SAID, s.said)) return null;
    const out = { key: SAID[s.said], problem: s.said === 'failed', at: s.at || null };
    if (s.said === 'failed') {
      if (Object.prototype.hasOwnProperty.call(WHY, s.detail)) out.reasonKey = WHY[s.detail];
      else if (s.detail) out.reasonText = String(s.detail).slice(0, 200);
      if (s.detail === 'http') out.code = s.status || 0;
    }
    return out;
  }

  const api = { lineFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytQuoteSheetLine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
