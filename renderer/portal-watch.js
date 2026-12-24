'use strict';
/* ============================================================
   "Check response", on its own: what customers did with the portal links
   this shop published, read when the window comes to the front and every
   fifteen minutes — the Mac's Shop+PortalWatch.swift.

   WHY: a customer's approval and their deposit reached the book only when
   somebody opened the job's link sheet and pressed "Check response". A quote
   approved on Sunday sat as a quote until Tuesday.

   COST: one `hub:cloud-published-list` per look, whatever the number of jobs —
   the list carries every link's answer and payment, and each job is matched in
   it (`KhaytPortalOwner.responseFor`). Coming to the front looks at most once a
   minute; nothing is asked when no published job is waiting on anything, or
   when Khayt Cloud is not connected; a "too many requests" answer holds the
   watcher off for an hour. Two looks never overlap.

   WHAT IT DOES WITH THE ANSWER: exactly what the button does
   (`applyPortalResponse` in integrations.js) — a payment is recorded once
   (`recordPortalPayment` keys it on the provider's reference), and an approval
   moves a quote to Pending through `updateStatus`, only when the person at
   this computer may edit jobs.
   ============================================================ */

const PORTAL_WATCH_EVERY_MS = 15 * 60 * 1000;
const PORTAL_WATCH_MIN_GAP_MS = 60 * 1000;
const PORTAL_WATCH_BACKOFF_MS = 60 * 60 * 1000;

let _portalWatchBusy = false;
let _portalWatchedAt = 0;
let _portalWatchNotBefore = 0;

/**
 * The published jobs worth asking about: a quote (waiting on an answer), or a
 * job that asked for a deposit the portal has not yet paid onto it. A void, or
 * a page coming down, is not asked about. Same rule as the Mac's
 * `portalJobsToWatch`.
 */
function portalJobsToWatch(jobs) {
  const out = [];
  for (const o of Array.isArray(jobs) ? jobs : []) {
    if (!o || o.cloudPublished !== true || o.portalTakedownPending === true) continue;
    if (o.voidedAt != null) continue;
    if (!o.id || typeof o.trackingToken !== 'string' || !o.trackingToken) continue;
    const depositAsked = typeof o.cloudDeposit === 'number' && o.cloudDeposit > 0;
    // A payment left unrecorded for a CURRENCY MISMATCH is not "in": the job keeps being watched until
    // it is recorded (#3055 re-review), so the owner's fix is picked up.
    const notes = Array.isArray(o.portalPayments) ? o.portalPayments : [];
    const depositIn = notes.some((p) => p && p.outcome !== 'currency_mismatch');
    // ...and after one is dismissed, until the job is paid or closed (watchAfterMismatch).
    const PO = typeof KhaytPortalOwner !== 'undefined' ? KhaytPortalOwner : null;
    const mismatched = PO && PO.unresolvedMismatches
      ? PO.unresolvedMismatches(o).length > 0 || (!!PO.watchAfterMismatch && PO.watchAfterMismatch(o, { settings: typeof settings !== 'undefined' ? settings : {}, orders: typeof printLog !== 'undefined' ? printLog : [] })) : false;
    if (o.status === 'quote' || (depositAsked && !depositIn) || mismatched) out.push({ id: o.id, token: o.trackingToken });
  }
  return out;
}

function portalWatchConfigured() {
  const c = (typeof settings !== 'undefined' && settings && settings.cloud) || {};
  return !!(c.enabled && c.shopId);
}

/* ---- whose page is it (lib/portal-refresh.js republishTurn) ---- */
const PORTAL_MINE_KEY = 'khayt.portalPages.v1';
const PORTAL_MINE_MAX = 5000;
const _portalSeenOwed = new Map();   // 'owed:' or 'expired:' and the job id → when this window first saw its page owed

/** The pages this computer published last (link tokens, oldest first), or null when no note can be kept. */
function portalPagesMine() {
  try { const v = JSON.parse(localStorage.getItem(PORTAL_MINE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return null; }
}

/** This computer published the page (or tried to), or another one did: noted here, never in the book. */
function notePortalPage(token, mine) {
  const held = portalPagesMine();
  if (!held || !token || (mine ? held[held.length - 1] === token : !held.includes(token))) return;
  const next = held.filter((x) => x !== token);
  if (mine) next.push(token);
  try { localStorage.setItem(PORTAL_MINE_KEY, JSON.stringify(next.slice(-PORTAL_MINE_MAX))); } catch (e) { /* no note: as before */ }
}

/** May this computer send the job's page now? Where no note can be kept, yes, as before. */
function portalPageTurn(order, now, why) {
  const held = portalPagesMine();
  const mine = !held || held.includes(order.trackingToken);
  const key = (why || 'owed:') + order.id;
  if (!mine && !_portalSeenOwed.has(key)) _portalSeenOwed.set(key, now);
  return KhaytPortalRefresh.republishTurn({ mine, named: !!(typeof shopField === 'function' && String(shopField('biz') || '').trim()),
    seenAt: _portalSeenOwed.get(key), now });
}

/**
 * Jobs a merge brought in: each copy came from another device. One that only a phone marked leaves the
 * page this computer's; any other was made by a computer that publishes the page itself.
 */
function notePortalMerge(orders) {
  for (const o of orders) {
    if (o && o.cloudPublished === true && !(o.portalRepublishOwed === true && !o.portalRepublishTries)) notePortalPage(o.trackingToken, false);
  }
}

/**
 * A published quote past its last day is republished ONCE (lib/portal-refresh.js
 * expiredQuotesToRepublish): its page and the `due` the cloud matches payments against must stop
 * asking for the deposit, and nothing else republishes a quote the day after it expires.
 */
async function republishExpiredQuotes(today) {
  if (typeof KhaytPortalRefresh === 'undefined' || !KhaytPortalRefresh.expiredQuotesToRepublish) return 0;
  if (typeof republishPortalIfPublished !== 'function') return 0;
  const due = KhaytPortalRefresh.expiredQuotesToRepublish(typeof printLog !== 'undefined' ? printLog : [],
    today || (typeof localDateStr === 'function' ? localDateStr() : ''));
  const now = Date.now();
  let done = 0;
  for (const o of due) {
    // Through the SAME backoff as any republish (#3054 review): a quote already owed a retry waits for
    // its turn in retryOwedRepublishes, and one the cloud refused (given up) is not asked again here.
    if (o.portalRepublishOwed === true || o.portalRepublishGaveUp === true) continue;
    if (!portalPageTurn(o, now, 'expired:' + o.quoteExpiresAt + ':')) continue;
    // Stamped ONLY when the cloud took it (#3049 review): a failed or skipped publish is tried again
    // on the next look, never marked done.
    if ((await republishPortalIfPublished(o.id)) !== 'published') continue;
    o.portalExpiryPublished = o.quoteExpiresAt;
    done++;
  }
  if (done && typeof saveAll === 'function') saveAll();
  return done;
}

/**
 * A republish that FAILED (`portalRepublishOwed`, set by republishPortalIfPublished) is tried again on
 * each portal look until it goes through or there is nothing left to publish.
 */
async function retryOwedRepublishes(now) {
  if (typeof republishPortalIfPublished !== 'function') return 0;
  const at = typeof now === 'number' ? now : Date.now();
  const due = (o) => (typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh.republishDue)
    ? KhaytPortalRefresh.republishDue(o, at) : o.portalRepublishOwed === true;
  // Only those whose wait is over (lib/portal-refresh.js republishDue): a refusing cloud is not asked
  // on every look.
  const owed = (typeof printLog !== 'undefined' ? printLog : []).filter((o) => o && due(o));
  // No longer owed (another computer sent it): the next time it is owed, the wait starts anew.
  const still = new Set((typeof printLog !== 'undefined' ? printLog : []).filter((o) => o && o.portalRepublishOwed === true).map((o) => 'owed:' + o.id));
  for (const k of [..._portalSeenOwed.keys()]) if (k.startsWith('owed:') && !still.has(k)) _portalSeenOwed.delete(k);
  let done = 0;
  for (const o of owed) {
    if (!portalPageTurn(o, at)) continue;   // another computer's page: its own turn first
    if ((await republishPortalIfPublished(o.id)) !== 'published') continue;
    done++;
    // A quote past its last day that went through here is its expiry republish too.
    if (typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh.expiredQuotesToRepublish
      && KhaytPortalRefresh.expiredQuotesToRepublish([o], typeof localDateStr === 'function' ? localDateStr() : '').length) {
      o.portalExpiryPublished = o.quoteExpiresAt;
      if (typeof saveAll === 'function') saveAll();
    }
  }
  return done;
}

/** One look at the portal for every job waiting on it. `opts.force` skips the minute gap. */
async function checkPortalNow(opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  if (_portalWatchBusy || typeof KhaytPortalOwner === 'undefined') return;
  if (!window.hubAPI || !window.hubAPI.cloudPublishedList || !portalWatchConfigured()) return;
  if (now < _portalWatchNotBefore) return;
  if (!o.force && _portalWatchedAt && now - _portalWatchedAt < PORTAL_WATCH_MIN_GAP_MS) return;
  _portalWatchBusy = true;
  _portalWatchedAt = now;
  try {
    // Inside the minute gap and the busy flag, like the look itself: a cloud that is down is not
    // asked again on every window focus. Failed republishes first, then quotes that just expired.
    await retryOwedRepublishes(now);
    await republishExpiredQuotes();
    const waiting = portalJobsToWatch(typeof printLog !== 'undefined' ? printLog : []);
    if (!waiting.length) return;
    const c = settings.cloud || {};
    let lst;
    try { lst = await window.hubAPI.cloudPublishedList({ url: c.url, shopId: c.shopId, token: c.token }); }
    catch (e) { lst = { ok: false, error: String((e && e.message) || e) }; }
    if (!lst || !lst.ok) {
      // Quietly: the next look tries again, and the sheet's button says why.
      if (/429|too many|rate/i.test(String((lst && lst.error) || ''))) _portalWatchNotBefore = now + PORTAL_WATCH_BACKOFF_MS;
      return;
    }
    const mayMove = typeof operatorCan !== 'function' || operatorCan('orders', 'edit');
    for (const job of waiting) {
      // The job may have changed while we waited on the network: work on what is there now.
      const order = printLog.find((x) => x && x.id === job.id);
      if (!order || order.trackingToken !== job.token) continue;
      applyPortalResponse(order, lst.items, job.token, { quiet: true, mayMove });
    }
  } finally {
    _portalWatchBusy = false;
  }
}

function startPortalWatch() {
  if (startPortalWatch.started) return;
  startPortalWatch.started = true;
  // Not in the first seconds of a launch, which has enough to read.
  setTimeout(() => { checkPortalNow(); }, 20 * 1000);
  setInterval(() => { checkPortalNow({ force: true }); }, PORTAL_WATCH_EVERY_MS);
  window.addEventListener('focus', () => { checkPortalNow(); });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => startPortalWatch());
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { portalJobsToWatch, checkPortalNow, portalWatchConfigured, republishExpiredQuotes, retryOwedRepublishes, notePortalPage, notePortalMerge, portalPagesMine, PORTAL_WATCH_EVERY_MS };
}
