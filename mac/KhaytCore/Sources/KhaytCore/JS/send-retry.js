/**
 * HOW LONG A FAILED SEND IS TRIED AGAIN: one rule, for every send both apps retry (Turki, Dec 1).
 *
 * A send that fails (a provider down, no network) is tried again after 1 min, 5 min, 30 min,
 * 2 h, then every 6 h, and given up 48 h after its first failed try. A permanent answer (a 4xx
 * other than 408 Request Timeout, 425 Too Early or 429 Too Many Requests: a bad number, a
 * revoked token, a 410 Gone) stops at once. Used by:
 *   - lib/webhook-bus.js: every webhook delivery (both apps' webhook queues);
 *   - lib/lan-owed.js: a customer message a LAN move owes.
 * One definition, so the two cannot drift.
 *
 *   RETRY_DELAYS_MS / RETRY_EVERY_MS / GIVE_UP_MS
 *   retryDelayMs(tries)            the wait after the n-th failed try (n from 1)
 *   isPermanentStatus(status)      a 4xx but 408/425/429
 *   nextTryAtMs(firstFailedAtMs, nowMs, tries)  when the next try is due, or null: given up.
 *                                  NO try is ever made past 48 h from the first failed one: after
 *                                  the n-th failed try at `nowMs`, the next is due after
 *                                  retryDelayMs(n), unless that lands past firstFailedAt + 48 h
 *                                  (correctness review, Dec 1: the old rule made a 13th try at
 *                                  50.6 h, judging the try that had just failed, not the next).
 *   givenUp(firstFailedAtMs, nowMs, tries)  nextTryAtMs is null
 *   MAX_TRIES                      the tries the ladder makes inside 48 h when every try is on
 *                                  time (12: the last at 44 h 36 min): the give-up for a caller
 *                                  that kept no first-try time
 *
 * Pure, no require(): loaded as is in the Mac's JavaScriptCore context (global.KhaytSendRetry).
 */
(function (global) {
  'use strict';

  var RETRY_DELAYS_MS = [60000, 5 * 60000, 30 * 60000, 2 * 3600000];   // after tries 1..4
  var RETRY_EVERY_MS = 6 * 3600000;                                       // after that
  var GIVE_UP_MS = 48 * 3600000;                                          // from the first failed try

  function retryDelayMs(tries) {
    var n = Math.max(1, Math.floor(Number(tries) || 1));
    return n <= RETRY_DELAYS_MS.length ? RETRY_DELAYS_MS[n - 1] : RETRY_EVERY_MS;
  }

  function isPermanentStatus(status) {
    var s = Number(status);
    return s >= 400 && s < 500 && s !== 408 && s !== 425 && s !== 429;
  }

  function nextTryAtMs(firstFailedAtMs, nowMs, tries) {
    var f = Number(firstFailedAtMs), n = Number(nowMs);
    if (!isFinite(f) || !isFinite(n)) return null;
    var next = n + retryDelayMs(tries);
    return next - f > GIVE_UP_MS ? null : next;
  }

  function givenUp(firstFailedAtMs, nowMs, tries) {
    return nextTryAtMs(firstFailedAtMs, nowMs, tries) == null;
  }

  // Tries on time: at 0, then after each wait, while the try still lands inside 48 h.
  var MAX_TRIES = (function () {
    var t = 0, k = 1;
    while (t + retryDelayMs(k) <= GIVE_UP_MS) { t += retryDelayMs(k); k++; }
    return k;
  })();

  var api = {
    RETRY_DELAYS_MS: RETRY_DELAYS_MS, RETRY_EVERY_MS: RETRY_EVERY_MS, GIVE_UP_MS: GIVE_UP_MS, MAX_TRIES: MAX_TRIES,
    retryDelayMs: retryDelayMs, isPermanentStatus: isPermanentStatus, givenUp: givenUp, nextTryAtMs: nextTryAtMs,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSendRetry = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
