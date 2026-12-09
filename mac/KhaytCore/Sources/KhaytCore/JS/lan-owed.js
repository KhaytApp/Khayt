/**
 * WHAT A MOVE OWES THE WORLD, written with the move (both apps).
 *
 * A status move from a phone (PATCH /api/orders/:id, the customer's quote
 * approval) is written by main; what the move then owes (the customer's
 * message, the webhooks, the filament and packaging deduction, the portal)
 * was run by the WINDOW when main told it. No window (the app running with
 * its window closed), or a quit between the write and the window, and the
 * move was saved with none of it ever happening, and nothing to retry it.
 *
 * Now main writes the owed effects in the SAME disk write as the move, in
 * `settings.lanOwed` (settings never sync: what this computer owes stays
 * here), each with a stable id. The window drains them: when told of the
 * move, and at every launch (a window opened is a launch). Done is marked by
 * id, through main.
 *
 *   transitionOf(order)            "<status>@<the move's statusHistory time>", read AFTER the move
 *   effectId(orderId, t, kind)     the effect's stable id; a webhook's is its delivery body id
 *   kindOf(effect)                 'webhook:<event>' for a webhook, else its type
 *   record(settings, order, effects)  settings with the move's owed effects added (pure)
 *   markDone(settings, ids)        settings with those effects gone (pure)
 *   pending(settings)              the entries still owed
 *   markBeforeSend(effect)         true: mark done BEFORE running (at-most-once); false for every kind now
 *   isSuperseded(entry, order)     the job has moved on since this entry's move
 *   dropAsSuperseded(effect, entry, order)  a customer message of a superseded move: done, never sent
 *
 * How often each kind may happen:
 *   - deduction: EXACTLY once. The deduction writes its own flag
 *     (order.materialDeducted / packagingDeducted) with the inventory, in one
 *     save; a second drain finds the flag and deducts nothing.
 *   - webhooks: AT LEAST once, keyed by the delivery body id = effectId, so a
 *     receiver dedupes. Done only once the first attempt has resolved
 *     (delivered, or queued in settings.webhooks.pending for its retries).
 *   - customer messages: AT LEAST once (Turki, Nov 30: "a duplicate beats a
 *     miss"; MESSAGES_AT_LEAST_ONCE true). Marked done only after the send and
 *     the save, so a crash between the send and its mark sends it again; it is
 *     never lost.
 *   - a SUPERSEDED message is dropped: when the job has moved on since the
 *     move that owes it (the job's transition is no longer the entry's), its
 *     customer messages are marked done unsent. A shop that marked a job
 *     ready never has "printing" arrive after "ready". The newer move owes its
 *     own message (or the window sent it). Its webhooks still go: they are
 *     history, deduped by id. Its deduction still runs, exactly once by its flag.
 *
 * A SEND THAT FAILS IS RETRIED, NOT MARKED DONE (Turki, Dec 1). The app that
 * ran it reports the outcome; the rule here decides, the same on both apps:
 *
 *   outcome  {kind:'status', status:<HTTP code>}  the provider answered
 *            {kind:'network'}                      no answer (offline, timeout, DNS)
 *            {kind:'blocked'}                      the outbound gate ("make no internet calls") refused it
 *   outcomeClass(outcome)   'blocked' | 'permanent' | 'retry'
 *     - blocked: WAITS ON THE GATE. No try used, no clock started, and NO due time
 *       (retry.waitingOnGate; an earlier nextAt is dropped): nextDueAt skips it, so no
 *       timer is armed for it, and the app runs it again only once its gate is open
 *       (review of #2895, Dec 2: an old nextAt in the past made a 1 s loop of tries,
 *       saves and writes while the switch was on).
 *     - permanent: a 4xx other than 408/425/429 (a bad number, a revoked
 *       token). Given up at once, no retry, surfaced.
 *     - retry: network, 408/425/429, 5xx, anything else.
 *   recordFailure(settings, effectId, outcome, nowMs) -> settings (pure)
 *     a retry: tries+1, next try after 1 min, 5 min, 30 min, 2 h, then every
 *     6 h; given up 48 h after the first failed try.
 *   isDue(effect, nowMs)    not given up, and its next try has come
 *   nextDueAt(settings)     the earliest next try (ms) among those waiting, or null
 *   failedList(settings)    what was given up, for "couldn't send" and the attention list
 *   sendAgain(settings, effectId) -> settings   the shop's "Send again": a fresh start, due now
 *
 * STORED ON THE EFFECT (settings.lanOwed[].effects[], one shape for both apps):
 *   retry:  { tries, firstAt, nextAt, last }   while it is being retried
 *           (firstAt and nextAt ISO strings; last = { kind, status?, at })
 *   failed: { at, reason, last }               GAVE UP: reason 'permanent' | 'expired'.
 *           THIS is the field that means "couldn't send". A failed effect stays
 *           owed until the shop sends it again (sendAgain) or its move is
 *           superseded (then it is dropped and marked done like any other).
 * A deduction is never retried by this: it runs once, guarded by its flag.
 *
 * Pure, no require(): loaded as is in the Mac's JavaScriptCore context
 * (global.KhaytLanOwed).
 */
(function (global) {
  'use strict';

  /** Customer messages: true = at least once (marked done after the send and the save). */
  var MESSAGES_AT_LEAST_ONCE = true;

  var CAP = 500;   // entries kept; the oldest go first (a shop that never opens its window)

  var MESSAGE = { email: 1, telegram: 1, customer_update: 1, republish_portal: 1, export_status_page: 1 };
  var WEBHOOK = { webhook: 1, order_webhook: 1 };
  var DEDUCT = { deduct_filament: 1, deduct_packaging: 1 };
  var OTHER = { quote_approved: 1, ensure_survey_token: 1 };
  // `accounting`: the push to the shop's accounting app a payment owes (#2941). A SEND (its failure
  // goes on the retry ladder, and it is marked done whatever the window's save does), but not a
  // customer message, so it is never dropped as superseded (#2946 read).
  var SEND_OTHER = { accounting: 1 };
  /** Another app's name for an owed effect, and the name this rule keeps it under. */
  var ALIASES = { portal_republish: 'republish_portal' };

  /** Whether an effect of this type is owed to the world (the rest are the window's own: redraws, toasts). */
  function isOwed(type) {
    return !!(MESSAGE[type] || WEBHOOK[type] || DEDUCT[type] || OTHER[type] || SEND_OTHER[type]);
  }

  function clean(s) { return String(s == null ? '' : s).replace(/[^A-Za-z0-9._@>-]/g, '-'); }

  /**
   * "<status>@<the move's own time>", read from the job AFTER the move: the
   * `at` of the line the move appended to `statusHistory` (the shared status
   * rule, lib/order-status.js, which both apps run). Unique per move, the
   * same on both apps (read from the book), and untouched by the history's
   * 200-line cap, where a COUNT stops growing and every later completion
   * would repeat an id a receiver dedupes away. A line with no time (an old
   * book) falls back to the count.
   */
  function transitionOf(order) {
    var o = order || {};
    var h = Array.isArray(o.statusHistory) ? o.statusHistory : [];
    var last = h.length ? h[h.length - 1] : null;
    var when = last && typeof last.at === 'string' && last.at ? last.at : ('n' + h.length);
    return clean(o.status) + '@' + clean(when);
  }

  function kindOf(e) {
    if (!e) return '';
    if (e.type === 'webhook' || e.type === 'order_webhook') return e.type + ':' + clean(e.event);
    return clean(e.type);
  }

  /** FNV-1a (32 bit) of a string, as 8 hex digits: a key's own mark, whatever clean() makes of it. */
  function fnv(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  /**
   * What a keyed entry's ids are built from, in place of the transition (#2946 read): "k-", the key
   * made readable (at most 40 characters), and a hash of the RAW key. Two keys that clean() would make
   * alike (pay:a, pay-a), or that share their first 40, still differ; and none can equal a
   * transition, which is "<status>@<time>".
   */
  function keyPart(key) { return 'k-' + clean(key).slice(0, 40) + '-' + fnv(String(key)); }

  /** The id of the entry `record` makes for this order (with `opts.key`, keyed), so a host can name it. */
  function entryIdOf(order, opts) {
    var key = opts && typeof opts.key === 'string' && opts.key ? opts.key : '';
    return clean(order && order.id) + ':' + (key ? keyPart(key) : transitionOf(order));
  }

  /**
   * Record what a write owes and say which entry holds it: `{ settings, entryId }`, entryId null when
   * nothing was owed. The host names that entry to the window (lib/lan-server.js withOwed), which
   * settles it by that id; built here so a keyed entry is named as it is stored (#2946 read: the host
   * built "id:transition" and the window ran a keyed payment's effects twice).
   */
  function recordOwed(settings, order, effects, opts) {
    var out = record(settings, order, effects, opts);
    var id = entryIdOf(order, opts);
    var has = false;
    var list = Array.isArray(out.lanOwed) ? out.lanOwed : [];
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) has = true;
    return { settings: out, entryId: has ? id : null };
  }

  /** The effect's stable id: the same move, the same id, on either app. */
  function effectId(orderId, transition, kind) {
    return 'owed_' + clean(orderId) + '_' + clean(transition) + '_' + clean(kind);
  }

  function copySettings(settings) {
    var s = settings && typeof settings === 'object' ? settings : {};
    var out = {};
    for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k)) out[k] = s[k];
    return out;
  }

  /**
   * `settings` with what this move owes added, as a new object (the input is
   * not touched). `effects` are the rule's effects for the move; only the owed
   * ones are kept, each with its id. A rule that asked to save also owes the
   * customer's update (it is sent after the save, as runStatusEffects does).
   * The same move recorded twice is recorded once.
   */
  /**
   * `opts.key` (#2941; Dev Hub, Dec 3): what is owed by a write that is NOT a status move — a
   * payment (`pay:<paymentId>`), the first parcel out (`shipped:<jobId>`). The key takes the
   * transition's place in the entry's and the effects' ids, so two payments while the job stays in
   * one status are two entries (by the transition they were one, and the second was dropped as
   * already owed), and the entry is never superseded by a later status move (a payment's receipt is
   * not a status message). The gate, the retry ladder and the 48 h expiry apply as to any entry.
   */
  function record(settings, order, effects, opts) {
    var out = copySettings(settings);
    var list = Array.isArray(out.lanOwed) ? out.lanOwed.slice() : [];
    if (!order || order.id == null) return out;
    var rawKey = opts && typeof opts.key === 'string' && opts.key ? opts.key : '';
    var key = rawKey.slice(0, 200);   // kept on the entry; the ids hash the WHOLE key
    var t = rawKey ? keyPart(rawKey) : transitionOf(order);
    var owed = [];
    var seen = {};
    var effs = Array.isArray(effects) ? effects : [];
    for (var i = 0; i < effs.length; i++) {
      var e = effs[i];
      if (e && ALIASES[e.type]) { var a = {}; for (var ak in e) if (Object.prototype.hasOwnProperty.call(e, ak)) a[ak] = e[ak]; a.type = ALIASES[e.type]; e = a; }
      if (!e || !isOwed(e.type)) continue;
      var kind = kindOf(e);
      if (seen[kind]) continue;
      seen[kind] = true;
      var copy = {};
      for (var k in e) if (Object.prototype.hasOwnProperty.call(e, k)) copy[k] = e[k];
      copy.id = effectId(order.id, t, kind);
      owed.push(copy);
    }
    var saves = false;
    for (var j = 0; j < effs.length; j++) if (effs[j] && effs[j].type === 'save') saves = true;
    if (saves && !seen.customer_update) owed.push({ type: 'customer_update', id: effectId(order.id, t, 'customer_update') });
    if (!owed.length) return out;
    var entryId = clean(order.id) + ':' + t;
    for (var m = 0; m < list.length; m++) if (list[m] && list[m].id === entryId) return out;   // already owed
    var entry = { id: entryId, orderId: String(order.id), transition: key ? transitionOf(order) : t, effects: owed, at: new Date().toISOString() };
    if (key) entry.key = key;
    list.push(entry);
    if (list.length > CAP) list = capKeepingDeductions(list, CAP);
    out.lanOwed = list;
    return out;
  }

  /**
   * The list cut to `cap` entries, the OLDEST going first, but never one that owes a deduction
   * (correctness review, Dec 1): evicting it took the filament or packaging out of the book
   * never, with nothing to say so. Messages and webhooks of a shop that never opens its window
   * are what make room; if deductions alone are over the cap, they are all kept.
   */
  function capKeepingDeductions(list, cap) {
    var owesDeduction = function (en) {
      if (!en || !Array.isArray(en.effects)) return false;
      for (var i = 0; i < en.effects.length; i++) if (en.effects[i] && DEDUCT[en.effects[i].type]) return true;
      return false;
    };
    var over = list.length - cap;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (over > 0 && !owesDeduction(list[i])) { over--; continue; }
      out.push(list[i]);
    }
    return out;
  }

  /** `settings` without the effects `ids`; an entry with nothing left goes. */
  function markDone(settings, ids) {
    var out = copySettings(settings);
    var gone = {};
    var arr = Array.isArray(ids) ? ids : [];
    for (var i = 0; i < arr.length; i++) gone[arr[i]] = true;
    var list = Array.isArray(out.lanOwed) ? out.lanOwed : [];
    var next = [];
    for (var j = 0; j < list.length; j++) {
      var en = list[j];
      if (!en || !Array.isArray(en.effects)) continue;
      var left = [];
      for (var k = 0; k < en.effects.length; k++) if (en.effects[k] && !gone[en.effects[k].id]) left.push(en.effects[k]);
      if (!left.length) continue;
      var copy = {};
      for (var p in en) if (Object.prototype.hasOwnProperty.call(en, p)) copy[p] = en[p];
      copy.effects = left;
      next.push(copy);
    }
    out.lanOwed = next;
    return out;
  }

  function pending(settings) {
    var list = settings && Array.isArray(settings.lanOwed) ? settings.lanOwed : [];
    var out = [];
    for (var i = 0; i < list.length; i++) if (list[i] && Array.isArray(list[i].effects) && list[i].effects.length) out.push(list[i]);
    return out;
  }

  /** Mark this effect done BEFORE running it (at most once)? Customer messages, unless the switch says otherwise. */
  function markBeforeSend(effect) {
    return !!(effect && MESSAGE[effect.type]) && !MESSAGES_AT_LEAST_ONCE;
  }

  /**
   * Has the job moved on since this entry's move? Its transition now (read
   * from the book, as record read it) is no longer the entry's. A job with no
   * transition to compare is not superseded: a message is never dropped on a guess.
   */
  function isSuperseded(entry, order, current) {
    if (!entry || typeof entry.transition !== 'string' || !entry.transition) return false;
    // Owed by a payment or a parcel (record's `key`), not by a move: no later move supersedes it.
    if (typeof entry.key === 'string' && entry.key) return false;
    // `current`: the job's transition as MAIN's book has it now (hub:lan-owed-list sends it).
    // It decides when given: the window's copy can lag a move main has already written, and
    // judged by it, the NEWER move's own message was dropped (correctness review, Dec 1).
    if (typeof current === 'string' && current) return current !== entry.transition;
    if (!order) return false;
    return transitionOf(order) !== entry.transition;
  }

  /** A customer message owed by a move the job has since moved on from: marked done, never sent. */
  function dropAsSuperseded(effect, entry, order, current) {
    return !!(effect && MESSAGE[effect.type]) && isSuperseded(entry, order, current);
  }

  // ── retrying a send that failed ─────────────────────────────────────────
  // ONE ladder for every send the shop makes (lib/send-retry.js, the webhooks' since #2832):
  // 1 min, 5 min, 30 min, 2 h, then every 6 h, none past 48 h; a 4xx but 408/425/429 is
  // permanent. Loaded before this file everywhere (index.html, bedready.html, KhaytEngine).
  // The same lookup as lib/webhook-bus.js (which the Mac's bundle already runs).
  var SendRetry = (typeof require === 'function') ? require('./send-retry.js') : globalThis.KhaytSendRetry;
  var RETRY_DELAYS_MS = SendRetry.RETRY_DELAYS_MS;
  var RETRY_EVERY_MS = SendRetry.RETRY_EVERY_MS;
  var GIVE_UP_MS = SendRetry.GIVE_UP_MS;

  function isSend(type) { return !!(MESSAGE[type] || WEBHOOK[type] || SEND_OTHER[type]); }

  function outcomeClass(outcome) {
    var o = outcome || {};
    if (o.kind === 'blocked') return 'blocked';
    if (o.kind === 'config') return 'config';
    if (o.kind === 'status' && SendRetry.isPermanentStatus(Number(o.status))) return 'permanent';
    return 'retry';
  }

  /** The wait after the n-th failed try (n from 1). */
  function retryDelayMs(tries) {
    return SendRetry.retryDelayMs(Math.max(1, Math.floor(Number(tries) || 1)));
  }

  function iso(ms) { return new Date(ms).toISOString(); }
  function msOf(s) { var t = typeof s === 'string' ? Date.parse(s) : NaN; return isFinite(t) ? t : null; }

  function lastOf(outcome, nowMs) {
    var o = outcome || {};
    var last = { kind: o.kind === 'status' || o.kind === 'network' || o.kind === 'blocked' || o.kind === 'config' ? o.kind : 'network', at: iso(nowMs) };
    if (last.kind === 'status' && isFinite(Number(o.status))) last.status = Number(o.status);
    // The server's own short line (an email server's "550 5.1.1 no such user"), so the shop is shown
    // why it was not sent (#2937 read). At most 200 characters; never a secret (a reply line).
    if (typeof o.error === 'string' && o.error.trim()) last.error = o.error.trim().slice(0, 200);
    return last;
  }

  function copyObj(o) { var out = {}; for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k]; return out; }

  /** `settings` with the effect `id` changed by `fn(effect) -> effect` (pure). */
  function mapEffect(settings, id, fn) {
    var out = copySettings(settings);
    var list = Array.isArray(out.lanOwed) ? out.lanOwed : [];
    out.lanOwed = list.map(function (en) {
      if (!en || !Array.isArray(en.effects)) return en;
      var hit = false;
      var effects = en.effects.map(function (e) {
        if (!e || e.id !== id) return e;
        hit = true;
        return fn(copyObj(e));
      });
      if (!hit) return en;
      var c = copyObj(en); c.effects = effects; return c;
    });
    return out;
  }

  /** Record a failed send of effect `id` (see the header). Not a send, or unknown: unchanged. */
  function recordFailure(settings, id, outcome, nowMs) {
    var now = isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    return mapEffect(settings, id, function (e) {
      if (!isSend(e.type) || e.failed) return e;
      var last = lastOf(outcome, now);
      var cls = outcomeClass(outcome);
      var r = e.retry && typeof e.retry === 'object' ? copyObj(e.retry) : { tries: 0 };
      if (cls === 'blocked') {
        // Waits on the gate: no try used, no clock started, no due time.
        r.last = last;
        r.waitingOnGate = true;
        delete r.waitingOnConfig;
        delete r.nextAt;
        e.retry = r;
        return e;
      }
      if (cls === 'config') {
        // Refused for the shop's settings (an email server's 5xx at its greeting, EHLO, STARTTLS,
        // AUTH or MAIL FROM: a password that expired): every message alike, until they are fixed.
        // Waits as the gate does: no try used, no clock started, no due time; the window tries
        // again when the settings change, and once at launch (#2937 read).
        r.last = last;
        r.waitingOnConfig = true;
        delete r.waitingOnGate;
        delete r.nextAt;
        e.retry = r;
        return e;
      }
      delete r.waitingOnGate;
      delete r.waitingOnConfig;
      if (cls === 'permanent') {
        e.failed = { at: iso(now), reason: 'permanent', last: last };
        delete e.retry;
        return e;
      }
      r.tries = (Number(r.tries) || 0) + 1;
      if (!r.firstAt) r.firstAt = iso(now);
      r.last = last;
      if (now - msOf(r.firstAt) >= GIVE_UP_MS) {
        e.failed = { at: iso(now), reason: 'expired', last: last };
        delete e.retry;
        return e;
      }
      r.nextAt = iso(now + retryDelayMs(r.tries));
      e.retry = r;
      return e;
    });
  }

  /** Held by "make no internet calls": run again only once the gate is open. */
  function isWaitingOnGate(effect) {
    return !!(effect && !effect.failed && effect.retry && effect.retry.waitingOnGate);
  }

  /** Held for the shop's settings (see recordFailure): tried again when they change. */
  function isWaitingOnConfig(effect) {
    return !!(effect && !effect.failed && effect.retry && effect.retry.waitingOnConfig);
  }

  /** A send (a customer message or a webhook): what must never be sent twice. */
  function isSendEffect(effect) {
    return !!(effect && isSend(effect.type));
  }

  /** Not given up, and its next try (if any) has come. */
  function isDue(effect, nowMs) {
    if (!effect || effect.failed) return false;
    var next = effect.retry && msOf(effect.retry.nextAt);
    if (next == null) return true;
    return (isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()) >= next;
  }

  /** The earliest next try (ms) among effects waiting on one, or null. */
  function nextDueAt(settings) {
    var best = null;
    pending(settings).forEach(function (en) {
      en.effects.forEach(function (e) {
        if (!e || e.failed || !e.retry || e.retry.waitingOnGate || e.retry.waitingOnConfig) return;   // the gate or the settings, not a clock
        var t = msOf(e.retry.nextAt);
        if (t != null && (best == null || t < best)) best = t;
      });
    });
    return best;
  }

  /** What was given up: [{ entryId, orderId, transition, effect }]. */
  function failedList(settings) {
    var out = [];
    pending(settings).forEach(function (en) {
      en.effects.forEach(function (e) {
        if (e && e.failed) out.push({ entryId: en.id, orderId: en.orderId, transition: en.transition, effect: e });
      });
    });
    return out;
  }

  /**
   * What the shop is shown of the outbox (#2937 read; Settings › Internet use): the messages held for
   * the email settings (one count, with the server's last line), and every send given up, newest
   * first: [{ id, orderId, transition, type, status, reason, at, error, httpStatus }].
   */
  function owedReport(settingsOrPending) {
    var list = Array.isArray(settingsOrPending) ? settingsOrPending
      : pending(settingsOrPending);
    var held = { count: 0, error: '' };
    var failed = [];
    list.forEach(function (en) {
      if (!en || !Array.isArray(en.effects)) return;
      en.effects.forEach(function (e) {
        if (!e || !isSend(e.type)) return;
        if (isWaitingOnConfig(e)) {
          held.count++;
          var le = e.retry && e.retry.last && e.retry.last.error;
          if (le && !held.error) held.error = String(le);
          return;
        }
        if (!e.failed) return;
        var last = e.failed.last || {};
        failed.push({
          id: e.id, orderId: en.orderId, transition: en.transition, type: e.type, status: e.status || null,
          reason: e.failed.reason || 'permanent', at: e.failed.at || null,
          error: last.error ? String(last.error) : '', httpStatus: last.kind === 'status' && isFinite(Number(last.status)) ? Number(last.status) : null,
        });
      });
    });
    failed.sort(function (a, b) { return String(b.at || '').localeCompare(String(a.at || '')); });
    return { configHeld: held, failed: failed };
  }

  /** The shop's "Send again": the failure and the retry state cleared, so it is due now. */
  function sendAgain(settings, id) {
    return mapEffect(settings, id, function (e) { delete e.failed; delete e.retry; return e; });
  }

  var api = {
    RETRY_DELAYS_MS: RETRY_DELAYS_MS, RETRY_EVERY_MS: RETRY_EVERY_MS, GIVE_UP_MS: GIVE_UP_MS,
    outcomeClass: outcomeClass, retryDelayMs: retryDelayMs, recordFailure: recordFailure,
    isDue: isDue, nextDueAt: nextDueAt, failedList: failedList, sendAgain: sendAgain,
    isWaitingOnGate: isWaitingOnGate, isWaitingOnConfig: isWaitingOnConfig, isSendEffect: isSendEffect, owedReport: owedReport,
    entryIdOf: entryIdOf, recordOwed: recordOwed,
    MESSAGES_AT_LEAST_ONCE: MESSAGES_AT_LEAST_ONCE, CAP: CAP,
    isOwed: isOwed, transitionOf: transitionOf, kindOf: kindOf, effectId: effectId,
    record: record, markDone: markDone, pending: pending, markBeforeSend: markBeforeSend,
    isSuperseded: isSuperseded, dropAsSuperseded: dropAsSuperseded,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLanOwed = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
