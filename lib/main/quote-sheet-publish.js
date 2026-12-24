'use strict';
/**
 * Publishing the shop's quote sheet to Khayt Cloud, from the desktop: the
 * Mac's QuoteSheetPublisher (Shop+Printers.swift publishQuoteSheet), beside
 * the delivery promise on the same six-hour timer.
 *
 * The sheet is lib/quote-sheet.js `build`: the shop's pricing inputs, so its
 * storefront can quote an uploaded model with Khayt's own calculator. NOT
 * public: Khayt Cloud serves it only to a holder of the shop's token. `null`
 * WITHDRAWS it (public pricing switched off); a shop that never published is
 * not sent a withdrawal every six hours for ever.
 *
 * The estimator is the one the shop's own LAN quote uses (lan-server
 * publicEstimatorOpts: the settings, calibrated by the book's measured
 * prints), so the web and the LAN price one part alike, as on the Mac.
 *
 * What it last did is kept for the window's status line (hub:quote-sheet-status):
 *   { said: 'published' | 'withdrawn' | 'not_offered' | 'held' | 'failed', at, detail?, status? }
 *   held: "Make no internet calls" stopped it (not a fault).
 *   detail on a failure: 'unauthorised' | 'read_only' | 'http' (with the HTTP status) | an error message
 *   said null: nothing to say (no cloud, or never on). The words are the Mac's
 *   (mac.qs_*), in the window's locale.
 */
require('../print-rates.js');   // the preset for new jobs, when the form has none of its own
const QuoteSheet = require('../quote-sheet.js');
const ColourName = require('../colour-name.js');

/** A week: the storefront stops quoting from a sheet older than this (QuoteSheetPublisher.staleAfterHours). */
const STALE_AFTER_HOURS = 168;

function createQuoteSheetPublisher({ getStore, resolveToken, client, estimatorOpts, now, memory }) {
  const clock = typeof now === 'function' ? now : () => new Date();
  let published;          // undefined: never sent; null: withdrawn; object: the last sheet sent
  // Whether a sheet is OUT THERE for this shop, kept across restarts (`memory`: main's small file on
  // this computer). Kept only in memory, switching off in a later session sent nothing, and the
  // last sheet stayed until it went stale (feature review, Dec 2; the Mac had the same gap).
  const remembered = (shopId) => {
    try { const m = memory && memory.read ? memory.read() : null; return !!(m && m.live === true && m.shopId === shopId); }
    catch (_) { return false; }
  };
  const remember = (shopId, live) => { try { if (memory && memory.write) memory.write({ shopId, live: !!live }); } catch (_) { /* best effort */ } };
  let status = { said: null, at: null };

  const set = (said, detail, code) => {
    status = { said, at: clock().toISOString(), ...(detail ? { detail } : {}), ...(code ? { status: code } : {}) };
    return status;
  };

  async function publish() {
    const store = (getStore && getStore()) || {};
    const settings = store.settings || {};
    const cloud = settings.cloud || {};
    let sheet;
    try {
      // This desktop's import saves every file of a several-file request (khayt-cloud #237), so its
      // sheet says level 4; and a spool's colour without a name of its own is named in the shop's
      // language for the form's chips (lib/colour-name.js), never shown as a hex.
      const lang = String(settings.lang || 'en');
      sheet = QuoteSheet.build(store, {
        now: clock(), staleAfterHours: STALE_AFTER_HOURS, estimatorOpts: estimatorOpts ? estimatorOpts(store) : {},
        intakeFileLevel: QuoteSheet.INTAKE_FILE_LEVEL,
        colourName: (hex) => ColourName.colourName(hex, lang),
      });
    } catch (e) { return set('failed', String(e && e.message || e)); }
    if (!cloud.url || !cloud.shopId) { status = { said: null, at: null }; return status; }   // no cloud: not a fault
    if (sheet == null && published === undefined && !remembered(cloud.shopId)) return status;   // never on, nothing to withdraw
    const token = resolveToken ? resolveToken() : null;
    if (!token) return set('failed', 'unauthorised');
    let r;
    try { r = await client.putQuoteSheet(cloud.url, cloud.shopId, token, sheet); }
    catch (e) {
      // "Make no internet calls" is on: not a fault, and not the error's own English (it showed
      // raw, in red). It goes at the next try after the switch is off.
      if (e && e.code === 'outbound.blocked') return set('held');
      return set('failed', String(e && e.message || e));
    }
    if (r && r.ok) {
      published = sheet;
      remember(cloud.shopId, sheet != null);
      return set(sheet == null ? 'withdrawn' : 'published');
    }
    if (r && r.reason === 'not_offered') return set('not_offered');   // Khayt Cloud has not shipped it: not a fault
    return set('failed', (r && r.reason) || 'http', r && r.status);
  }

  return { publish, status: () => status };
}

module.exports = { createQuoteSheetPublisher, STALE_AFTER_HOURS };
