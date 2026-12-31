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

/* ---- whose page is it (lib/portal-refresh.js publishedBy, republishTurn) ---- */
const PORTAL_WAIT_KEY = 'khayt.portalWait.v1';
let _portalSeenOwed = null;   // 'owed:<job>' or 'expired:<date>:<job>' → when this computer first saw it (ms)

/** Kept on this computer, so a restart doesn't start the wait again. */
function portalWaits() {
  if (_portalSeenOwed) return _portalSeenOwed;
  let v = null;
  try { v = JSON.parse(localStorage.getItem(PORTAL_WAIT_KEY) || '{}'); } catch (e) { /* none readable */ }
  _portalSeenOwed = new Map(Object.entries(v && typeof v === 'object' && !Array.isArray(v) ? v : {}).filter(([, at]) => Number.isFinite(at)));
  return _portalSeenOwed;
}
function savePortalWaits() {
  try { localStorage.setItem(PORTAL_WAIT_KEY, JSON.stringify(Object.fromEntries(portalWaits()))); } catch (e) { /* this window's own */ }
}

/** "Reset all data": the waits and the finished rounds belong to the book that is gone. */
function forgetPortalWaits() {
  endRenew();
  _portalSeenOwed = new Map(); _renewedHere = new Map(); _renewStopped = '';
  for (const k of [PORTAL_WAIT_KEY, PORTAL_RENEWED_KEY]) try { localStorage.removeItem(k); } catch (e) { /* this window's own */ }
}

/** May this computer send the job's page now? `why`: what is waited for. */
function shopNamed() { return !!(typeof shopField === 'function' && String(shopField('biz') || '').trim()); }
function portalPageTurn(order, now, why) {
  const by = (KhaytPortalRefresh.pageBy(order) || {}).id;
  const self = typeof knownComputer === 'function' ? knownComputer() : undefined;
  const waits = portalWaits();
  const key = (why || 'owed:') + order.id;
  // A start in the future is a clock that was put back.
  const phone = key === 'owed:' + order.id && KhaytPortalRefresh.owedByPhone(order);
  const named = shopNamed();
  if ((by ? by !== self : !named) && !(waits.get(key) <= now)) { waits.set(key, now); savePortalWaits(); }
  const same = KhaytPortalRefresh.samePrint(order, KhaytPortalRefresh.shopPrint(typeof settings !== 'undefined' ? settings : null));
  const mine = KhaytPortalRefresh.republishTurn({ by, self, named, same, seenAt: waits.get(key), now, phone });
  if (phone && named && same && !mine) lookAfterPhoneWait(waits.get(key) + KhaytPortalRefresh.REPUBLISH_PHONE_WAIT_MS + KhaytPortalRefresh.phoneExtraOf(self) - now);
  return mine;
}

/** The look that sends a phone's change once its shorter wait is over: the ordinary one comes every 15 minutes.
 *  A page seen later starts another when this one has looked. */
let _phoneLook = null;
function lookAfterPhoneWait(ms) {
  if (_phoneLook || typeof setTimeout !== 'function') return;
  _phoneLook = setTimeout(async () => {
    // After an ordinary look, never beside it; and not while the cloud has asked Khayt to wait (429).
    const hold = _portalWatchBusy ? 2000 : _portalWatchNotBefore - Date.now();
    _phoneLook = null;
    if (hold > 0) lookAfterPhoneWait(hold); else await checkPortalNow({ force: true });
  }, Math.max(0, ms) + 2000);
}

/** Before this computer takes over pages that are another's: what the others did meanwhile. Eight seconds at most;
 *  a cloud that can't be read changes nothing. */
const TAKEOVER_PULL_MS = 8000;
let _takingOver = false;
async function pullBeforeTakingOver() {
  const Sync = typeof KhaytCloudSync !== 'undefined' ? KhaytCloudSync : null;
  if (!Sync || typeof Sync.pullOnce !== 'function' || !Sync.isOn()) return;
  let over;
  await Promise.race([Promise.resolve().then(() => Sync.pullOnce()).catch(() => null), new Promise((done) => { over = setTimeout(done, TAKEOVER_PULL_MS); })]);
  clearTimeout(over);
}

/** An open window lets nothing be merged (renderer/cloud-sync.js): another computer's page waits until it is closed. */
function windowHoldsMerge() {
  const Sync = typeof KhaytCloudSync !== 'undefined' ? KhaytCloudSync : null;
  return !!Sync && typeof Sync.windowOpen === 'function' && Sync.windowOpen();
}

/** The job page's line: this page wasn't updated, and only publishing it here will (lib/portal-refresh.js republishLeft). */
function portalPageLeft(order, now) {
  const o = order || {};
  if (o.cloudPublished !== true || o.portalRepublishGaveUp === true) return false;
  const waits = portalWaits();
  const owedAt = o.portalRepublishOwed === true ? waits.get('owed:' + o.id) : undefined;
  const seen = [owedAt,
    o.status === 'quote' && o.portalExpiryPublished !== o.quoteExpiresAt ? waits.get('expired:' + o.quoteExpiresAt + ':' + o.id) : undefined];
  const by = (KhaytPortalRefresh.pageBy(o) || {}).id, self = typeof knownComputer === 'function' ? knownComputer() : undefined;
  const named = shopNamed();
  const same = KhaytPortalRefresh.samePrint(o, KhaytPortalRefresh.shopPrint(typeof settings !== 'undefined' ? settings : null));
  return seen.some((seenAt) => KhaytPortalRefresh.republishLeft({ by, self, named, same, seenAt, now: now || Date.now(), phone: seenAt === owedAt && KhaytPortalRefresh.owedByPhone(o) }));
}

/** Pages no longer owed (their own computer sent them): the next time one is, its wait starts anew. */
function endPortalWaits() {
  const waits = portalWaits();
  const owed = new Set();
  for (const o of waits.size && typeof printLog !== 'undefined' ? printLog : []) {
    if (o && o.portalRepublishOwed === true) owed.add('owed:' + o.id);
    if (o && o.status === 'quote' && o.portalExpiryPublished !== o.quoteExpiresAt) owed.add('expired:' + o.quoteExpiresAt + ':' + o.id);
  }
  const over = [...waits.keys()].filter((k) => !owed.has(k));
  for (const k of over) waits.delete(k);
  if (over.length) savePortalWaits();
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
  if (due.length && typeof adoptSelf === 'function') await adoptSelf();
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
  if (_takingOver) return 0;   // the merge of the pull below asks again; the pages are read anew after it
  const at = typeof now === 'number' ? now : Date.now();
  const due = (o) => (typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh.republishDue)
    ? KhaytPortalRefresh.republishDue(o, at) : o.portalRepublishOwed === true;
  // Only those whose wait is over (lib/portal-refresh.js republishDue): a refusing cloud is not asked
  // on every look.
  const theirs = () => (typeof printLog !== 'undefined' ? printLog : []).filter((o) => o && due(o));
  let owed = theirs();
  endPortalWaits();
  if (owed.length && typeof adoptSelf === 'function') await adoptSelf();   // this computer's id
  // Another computer's page: its own turn first.
  owed = owed.filter((o) => portalPageTurn(o, at));
  const self = typeof knownComputer === 'function' ? knownComputer() : undefined;
  const others = (o) => { const by = KhaytPortalRefresh.pageBy(o); return !!by && by.id !== self; };
  if (windowHoldsMerge()) owed = owed.filter((o) => !others(o));
  if (owed.some(others)) {
    _takingOver = true;
    try { await pullBeforeTakingOver(); } finally { _takingOver = false; }
    endPortalWaits();
    owed = theirs().filter((o) => portalPageTurn(o, at));   // as the book is now: one sent elsewhere is owed no more
  }
  let done = 0;
  for (const o of owed) {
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

/* ---- the shop's details changed: this computer's own pages, once (lib/portal-refresh.js pagesToRenew, renewTurn) ----
   Begun by a look, once the details have stood still for five minutes, so nobody's half-typed address goes out.
   One page every fifteen seconds: 240 an hour, of the 1,200 updates Khayt Cloud takes from a shop. The first failure
   ends the round; that page is owed a retry like any other, and the next look begins again with the rest. A refusal,
   or a round in which nothing could be published, stops it until Khayt is started again or the settings change. */
const RENEW_QUIET_MS = 5 * 60 * 1000;
const RENEW_EVERY_MS = 15 * 1000;
const PORTAL_RENEWED_KEY = 'khayt.portalRenewed.v1';   // shop id → the details this computer last finished for
let _renew = null;       // { print, tried: Set, sent, pulled, timer }
let _renewStopped = '';  // renewSetup() at the refusal
let _renewedHere = null;
const renewShopId = () => String((settings.cloud || {}).shopId);
function renewedFor() {
  if (_renewedHere) return _renewedHere;
  let v = null;
  try { v = JSON.parse(localStorage.getItem(PORTAL_RENEWED_KEY) || '{}'); } catch (e) { /* none readable */ }
  _renewedHere = new Map(Object.entries(v && typeof v === 'object' && !Array.isArray(v) ? v : {}));
  return _renewedHere;
}
function rememberRenewed(print) {
  renewedFor().set(renewShopId(), print);
  try { localStorage.setItem(PORTAL_RENEWED_KEY, JSON.stringify(Object.fromEntries(renewedFor()))); } catch (e) { /* this window's own */ }
}
function pagesToRenewNow() {
  return KhaytPortalRefresh.pagesToRenew(typeof printLog !== 'undefined' ? printLog : [], typeof knownComputer === 'function' ? knownComputer() : undefined, settings, shopNamed());
}
/** May anything be said about this computer's pages at all: cloud on, a shop name, this computer known. */
function renewReady() {
  return typeof KhaytPortalRefresh !== 'undefined' && !!KhaytPortalRefresh.renewTurn && portalWatchConfigured() && shopNamed()
    && typeof knownComputer === 'function' && !!knownComputer();
}
/** What a refusal can change with: the details, the shop, its plan and the sign-in. Not all of settings.cloud: every sync writes there. */
const renewSetup = () => {
  const c = settings.cloud || {};
  return JSON.stringify([KhaytPortalRefresh.renewPrint(settings), c.url, c.shopId, c.enabled === true, c.planActive === true, c.token]);
};
function endRenew() { if (_renew) clearTimeout(_renew.timer); _renew = null; }
async function renewOwnPages() {
  if (typeof adoptSelf === 'function') await adoptSelf();
  if (!renewReady()) { endRenew(); return; }
  const print = KhaytPortalRefresh.renewPrint(settings);
  const turn = KhaytPortalRefresh.renewTurn(renewedFor().get(renewShopId()), settings, pagesToRenewNow().length);
  if (turn !== 'begin') { endRenew(); if (turn === 'remember') rememberRenewed(print); return; }
  if (_renewStopped === renewSetup()) return;
  if (_renew && _renew.print === print) return;   // already waiting, or under way
  endRenew();
  _renew = { print, tried: new Set(), sent: 0, pulled: false, timer: setTimeout(renewNext, RENEW_QUIET_MS) };
}
async function renewNext() {
  const round = _renew;
  if (!round) return;
  // A look is under way (it may publish too), or the cloud asked Khayt to wait: later.
  const hold = _portalWatchBusy || (!round.pulled && windowHoldsMerge()) ? 2000 : _portalWatchNotBefore - Date.now();
  if (hold > 0) { round.timer = setTimeout(renewNext, hold); return; }
  if (!renewReady()) { endRenew(); return; }
  if (KhaytPortalRefresh.renewPrint(settings) !== round.print) { endRenew(); await renewOwnPages(); return; }   // changed again: another five minutes
  // A job another computer deleted or took offline: known before its page is put back up.
  if (!round.pulled) { round.pulled = true; await pullBeforeTakingOver(); if (_renew === round) await renewNext(); return; }
  const next = pagesToRenewNow().find((o) => !round.tried.has(o.id));
  if (!next || typeof republishPortalIfPublished !== 'function') {
    endRenew();
    // Nothing could be published (the trial is over): not done, and not asked again and again.
    if (round.tried.size && !round.sent) _renewStopped = renewSetup(); else rememberRenewed(round.print);
    return;
  }
  round.tried.add(next.id);
  let said = 'failed';
  try { said = await republishPortalIfPublished(next.id); } catch (e) { /* as a failure */ }
  const refused = said === 'failed' && (next.portalRepublishRefusals > 0 || next.portalRepublishGaveUp === true);
  if (refused) _renewStopped = renewSetup();
  if (_renew !== round) return;
  if (said === 'failed') { endRenew(); return; }
  if (said === 'published') round.sent++;
  round.timer = setTimeout(renewNext, RENEW_EVERY_MS);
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
    await renewOwnPages();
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
  module.exports = { portalJobsToWatch, checkPortalNow, portalWatchConfigured, republishExpiredQuotes, retryOwedRepublishes, renewOwnPages, endPortalWaits, portalPageTurn, portalPageLeft, PORTAL_WATCH_EVERY_MS };
}
