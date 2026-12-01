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
 *   givenUp(firstFailedAtMs, nowMs)  48 h have passed since the first failed try
 *   MAX_TRIES                      the tries the ladder makes inside 48 h when every try is on
 *                                  time: the give-up for a caller that kept no first-try time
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

  function givenUp(firstFailedAtMs, nowMs) {
    var f = Number(firstFailedAtMs), n = Number(nowMs);
    return isFinite(f) && isFinite(n) && n - f >= GIVE_UP_MS;
  }

  // Failed tries at 0, then after each wait, while still inside 48 h; the next one gives up.
  var MAX_TRIES = (function () {
    var t = 0, k = 1;
    while (t + retryDelayMs(k) < GIVE_UP_MS) { t += retryDelayMs(k); k++; }
    return k + 1;
  })();

  var api = {
    RETRY_DELAYS_MS: RETRY_DELAYS_MS, RETRY_EVERY_MS: RETRY_EVERY_MS, GIVE_UP_MS: GIVE_UP_MS, MAX_TRIES: MAX_TRIES,
    retryDelayMs: retryDelayMs, isPermanentStatus: isPermanentStatus, givenUp: givenUp,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSendRetry = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
