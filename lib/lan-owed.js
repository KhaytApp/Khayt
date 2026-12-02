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

  /** Whether an effect of this type is owed to the world (the rest are the window's own: redraws, toasts). */
  function isOwed(type) {
    return !!(MESSAGE[type] || WEBHOOK[type] || DEDUCT[type] || OTHER[type]);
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
  function record(settings, order, effects) {
    var out = copySettings(settings);
    var list = Array.isArray(out.lanOwed) ? out.lanOwed.slice() : [];
    if (!order || order.id == null) return out;
    var t = transitionOf(order);
    var owed = [];
    var seen = {};
    var effs = Array.isArray(effects) ? effects : [];
    for (var i = 0; i < effs.length; i++) {
      var e = effs[i];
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
    list.push({ id: entryId, orderId: String(order.id), transition: t, effects: owed, at: new Date().toISOString() });
    if (list.length > CAP) list = list.slice(list.length - CAP);
    out.lanOwed = list;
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
  function isSuperseded(entry, order) {
    if (!entry || typeof entry.transition !== 'string' || !entry.transition || !order) return false;
    return transitionOf(order) !== entry.transition;
  }

  /** A customer message owed by a move the job has since moved on from: marked done, never sent. */
  function dropAsSuperseded(effect, entry, order) {
    return !!(effect && MESSAGE[effect.type]) && isSuperseded(entry, order);
  }

  var api = {
    MESSAGES_AT_LEAST_ONCE: MESSAGES_AT_LEAST_ONCE, CAP: CAP,
    isOwed: isOwed, transitionOf: transitionOf, kindOf: kindOf, effectId: effectId,
    record: record, markDone: markDone, pending: pending, markBeforeSend: markBeforeSend,
    isSuperseded: isSuperseded, dropAsSuperseded: dropAsSuperseded,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLanOwed = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
