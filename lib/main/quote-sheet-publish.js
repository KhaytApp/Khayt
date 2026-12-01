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
 *   { said: 'published' | 'withdrawn' | 'not_offered' | 'failed', at, detail?, status? }
 *   detail on a failure: 'unauthorised' | 'read_only' | 'http' (with the HTTP status) | an error message
 *   said null: nothing to say (no cloud, or never on). The words are the Mac's
 *   (mac.qs_*), in the window's locale.
 */
const QuoteSheet = require('../quote-sheet.js');

/** A week: the storefront stops quoting from a sheet older than this (QuoteSheetPublisher.staleAfterHours). */
const STALE_AFTER_HOURS = 168;

function createQuoteSheetPublisher({ getStore, resolveToken, client, estimatorOpts, now }) {
  const clock = typeof now === 'function' ? now : () => new Date();
  let published;          // undefined: never sent; null: withdrawn; object: the last sheet sent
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
      sheet = QuoteSheet.build(store, { now: clock(), staleAfterHours: STALE_AFTER_HOURS, estimatorOpts: estimatorOpts ? estimatorOpts(store) : {} });
    } catch (e) { return set('failed', String(e && e.message || e)); }
    if (!cloud.url || !cloud.shopId) { status = { said: null, at: null }; return status; }   // no cloud: not a fault
    if (sheet == null && published === undefined) return status;   // never on, nothing to withdraw
    const token = resolveToken ? resolveToken() : null;
    if (!token) return set('failed', 'unauthorised');
    let r;
    try { r = await client.putQuoteSheet(cloud.url, cloud.shopId, token, sheet); }
    catch (e) { return set('failed', String(e && e.message || e)); }
    if (r && r.ok) {
      published = sheet;
      return set(sheet == null ? 'withdrawn' : 'published');
    }
    if (r && r.reason === 'not_offered') return set('not_offered');   // Khayt Cloud has not shipped it: not a fault
    return set('failed', (r && r.reason) || 'http', r && r.status);
  }

  return { publish, status: () => status };
}

module.exports = { createQuoteSheetPublisher, STALE_AFTER_HOURS };
