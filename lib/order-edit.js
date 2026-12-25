'use strict';

/**
 * Changing a job's own details, and remembering that it changed.
 *
 * The order editor writes thirty fields; five of them are RECORDED — the due
 * date, the discount, the shipping, and the two that carry the priority. Those
 * five are the ones a customer can be told a different answer about later, so
 * `editHistory` exists to say who moved the goalposts and when.
 *
 * The rule lived inside the editor's save handler, which meant anything else
 * that changed a due date changed it silently. The Mac app is about to be one
 * of those things.
 *
 * PURE: no globals, and no clock — `ctx.now` is the current time in
 * milliseconds. `ctx.id` supplies the entry's identifier, because a random
 * source is what a pure module does not have.
 *
 * ── THE PRIORITY IS TWO FIELDS AND THEY MOVE TOGETHER ──────────────────────
 * `priorityLevel` is the answer ('normal' | 'high' | 'urgent') and `priority`
 * is the older boolean that the kanban card, the Mac app's card and every
 * older record still carry. Setting one without the other leaves a job that is
 * urgent on one screen and ordinary on another, which is exactly what
 * `getPriorityLevel` was written to paper over. They are set as a pair here.
 */
(function (global) {

  /** A job remembers its last hundred edits and no more. */
  const EDIT_HISTORY_CAP = 100;

  /** The fields whose changes are written down. */
  // `price` joined on 2026-09-16: a job's total can be adjusted after it is
  // taken — "we agreed 1,800 in the end" — and that is the change a customer
  // is most likely to be told a different answer about later.
  const TRACKED_FIELDS = ['dueDate', 'discountPct', 'shippingCost', 'priority', 'priorityLevel', 'price'];

  /** In the order a shop escalates. */
  const PRIORITY_LEVELS = ['normal', 'high', 'urgent'];

  const ctxOf = (ctx) => (ctx && typeof ctx === 'object' ? ctx : {});

  /**
   * The priority as BOTH fields.
   *
   * An unknown level is 'normal': a job whose urgency nobody can read is not
   * urgent, and guessing upward would put it at the top of every queue.
   */
  function priorityFrom(level) {
    const wanted = PRIORITY_LEVELS.indexOf(level) === -1 ? 'normal' : level;
    return { priorityLevel: wanted, priority: wanted !== 'normal' };
  }

  /** The level a job is at, however old the record is. */
  function priorityOf(order) {
    if (!order) return 'normal';
    if (PRIORITY_LEVELS.indexOf(order.priorityLevel) > 0) return order.priorityLevel;
    if (order.priorityLevel === 'normal') return 'normal';
    return order.priority ? 'high' : 'normal';
  }

  /**
   * What changed, among the fields that are written down.
   *
   * Compared as STRINGS, the way the editor always has: a due date arrives from
   * a date input and a discount from a number input, and `5` and `'5'` are the
   * same answer typed twice. Null and undefined and '' are all "not set".
   */
  function changesBetween(order, next) {
    const changes = {};
    for (const key of TRACKED_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(next, key)) continue;
      const from = order[key];
      const to = next[key];
      if (String(from == null ? '' : from) !== String(to == null ? '' : to)) {
        changes[key] = { from, to };
      }
    }
    return changes;
  }

  /**
   * Write an edit into the job's history.
   *
   * Nothing is recorded for an empty change set — an editor opened and closed
   * again is not an edit, and a history full of those hides the real ones.
   */
  function recordEdit(order, changes, ctx) {
    if (!changes || Object.keys(changes).length === 0) return false;
    const c = ctxOf(ctx);
    order.editHistory = order.editHistory || [];
    order.editHistory.push({
      id: c.id || null,
      at: new Date(typeof c.now === 'number' ? c.now : Date.now()).toISOString(),
      fields: changes,
    });
    if (order.editHistory.length > EDIT_HISTORY_CAP) {
      order.editHistory = order.editHistory.slice(-EDIT_HISTORY_CAP);
    }
    return true;
  }

  /**
   * Apply a set of tracked changes to a job, in place, and record them.
   *
   * `next` names only the fields being changed. `dueDate` set to '' or null
   * clears it — a job with no due date is a real answer, and the field has to
   * be able to say it.
   *
   * Returns `{ changes, effects }`; `effects` is empty when nothing changed, so
   * a caller that saves on a non-empty list cannot write a revision for an
   * editor somebody opened and closed.
   */
  /** null, undefined and '' are ABSENT — an empty price box is not a free job. */
  function optional(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * The places a job's price is kept at: its currency's (lib/order-payment.js minorDigitsOf, from
   * `ctx.settings` and `ctx.clients`), 0 to 3; two when the payment rules are not loaded.
   */
  function pricePlaces(order, ctx) {
    const c = ctxOf(ctx);
    const Pay = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderPayment : undefined;
    const d = Pay && typeof Pay.minorDigitsOf === 'function'
      ? Pay.minorDigitsOf(order, { settings: c.settings || {}, clients: Array.isArray(c.clients) ? c.clients : [] }) : 2;
    return Number.isInteger(d) && d >= 0 && d <= 3 ? d : 2;
  }

  function applyEdit(order, next, ctx) {
    const wanted = Object.assign({}, next || {});
    // The priority is a pair. A caller naming only the level gets both.
    if (Object.prototype.hasOwnProperty.call(wanted, 'priorityLevel')) {
      Object.assign(wanted, priorityFrom(wanted.priorityLevel));
    }
    // A price is a typed total: a number, never negative, at the job's own
    // currency's places (KWD 3, JPY 0, else 2: lib/order-payment.js minorDigitsOf,
    // the job's currency, its customer's, the shop's), as its payments are. It was
    // always two, so a KWD price edited to 1.234 was saved as 1.23 (three-decimal
    // backlog, Dec 21). Anything else is "leave the price alone", not "zero".
    if (Object.prototype.hasOwnProperty.call(wanted, 'price')) {
      const typed = optional(wanted.price);
      if (typed === null || typed < 0) delete wanted.price;
      else {
        const unit = Math.pow(10, pricePlaces(order, ctx));
        wanted.price = Math.round(typed * unit) / unit;
      }
    }
    // THE JOB'S NAME. It is what the invoice is headed with, and on the Mac it
    // could never be changed after the job was taken: a typo stayed on the
    // paper. A name is text, never blank (a blank is "leave it"), and a change
    // is written down like the others — it is exactly the kind of thing a
    // customer can be shown a different answer about later.
    let renamed = null;
    if (Object.prototype.hasOwnProperty.call(wanted, 'project')) {
      const name = String(wanted.project == null ? '' : wanted.project).trim().slice(0, 200);
      delete wanted.project;
      if (name && name !== String(order.project || '')) renamed = { from: order.project || '', to: name };
    }
    const changes = changesBetween(order, wanted);
    // A price still to be set (lib/part-from-print-file.js priceNeeded) is set by typing one: 0 on the
    // empty 0 is an answer, "free", and is written down as one.
    if (order.priceToSet === true && Object.prototype.hasOwnProperty.call(wanted, 'price')) {
      delete order.priceToSet;
      if (!changes.price) changes.price = { from: null, to: wanted.price };
    }
    if (renamed) changes.project = renamed;
    if (Object.keys(changes).length === 0) return { changes: {}, effects: [] };
    if (renamed) order.project = renamed.to;

    for (const key of TRACKED_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(wanted, key)) continue;
      const value = wanted[key];
      if (key === 'dueDate' && (value === '' || value == null)) order.dueDate = null;
      else order[key] = value;
    }
    if (changes.price) adjustPrice(order, changes.price, ctx);
    recordEdit(order, changes, ctx);

    const effects = [
      { type: 'save' },
      { type: 'render', dashboard: true },
      { type: 'toast_saved' },
    ];
    // What the job is billed moved: The customer's portal page (and the `due` the cloud matches a payment against) shows what is owed: republish it.
    if (changes.price || changes.discountPct || changes.shippingCost) effects.push({ type: 'republish_portal' });
    return { changes, effects };
  }

  /**
   * What follows a typed price.
   *
   * The record says how its price was reached (`lib/order-new.js` writes
   * `computedPrice` / `priceSource` when rounding or a typed figure did):
   * an adjustment keeps the arithmetic's figure — the one already there, or
   * the price this edit replaced when nothing had been written down — marks
   * the source as `override`, and keeps the typed figure beside it.
   *
   * And the money follows the price. What has been paid can never exceed
   * what is owed, and the payment status is the payment rule's answer, not a
   * stored word that now disagrees with the arithmetic — see
   * `lib/order-payment.js` for why that word is derived.
   */
  /**
   * `ctx.settings`, when given, makes the cap and the status tax-aware: a shop
   * that adds tax on top can hold price + tax as paid (order-money.js).
   */
  function adjustPrice(order, change, ctx) {
    if (order.priceSource !== 'override') {
      const had = optional(order.computedPrice);
      const was = optional(change.from);
      if (had !== null) order.computedPrice = had;
      else if (was !== null) order.computedPrice = was;
    }
    order.priceSource = 'override';
    order.priceOverride = order.price;
    const paid = optional(order.paidAmount) || 0;
    const settingsCtx = ctx && ctx.settings ? { settings: ctx.settings, clients: ctx.clients, orders: ctx.orders } : { clients: ctx && ctx.clients, orders: ctx && ctx.orders };
    const Money = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderMoney : undefined;
    const billed = (Money && typeof Money.orderGrossRaw === 'function')
      ? Money.orderGrossRaw(order, settingsCtx) : order.price;
    const Pay = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderPayment : undefined;
    // A RAISE NEVER LOWERS PAID (money fuzz r7, Dec 9): a job already paid above its bill (a price cut on
    // another device) and now raised, but still below what was paid, keeps every unit it was paid; the
    // excess stays in paid, above the bill (it is not made owed back here: that belongs where the cut
    // landed). Only a LOWERING is capped, and logged as one on the day of the edit (#3108 phase 2 review 1).
    const was = optional(change && change.from);
    const raised = was !== null && +order.price > was;
    if (paid > billed && !raised) {
      if (Pay && typeof Pay.lowerPaid === 'function') Pay.lowerPaid(order, billed, ctx, 'price_cut');
      else order.paidAmount = billed;
    }
    if (Pay && typeof Pay.statusOf === 'function') {
      order.paymentStatus = Pay.statusOf(order, settingsCtx);
    } else {
      const p = optional(order.paidAmount) || 0;
      order.paymentStatus = p <= 0 ? 'unpaid' : (p + 0.005 >= order.price ? 'paid' : 'partial');
    }
  }

  /* ── THE REST OF THE ORDER EDITOR ─────────────────────────────────────────
   *
   * `applyEdit` holds the six tracked fields. The editor writes more than that
   * — notes, tags, the delivery address, who is on it, and the three terms
   * that move the price (discount, shipping, extra charges). That arithmetic
   * lived inline in the desktop's save handler (renderer/order-flows.js), so
   * the Mac app could not change a discount without inventing its own sum.
   * It is here now, unchanged, and both apps run it.
   */

  /** Text fields the editor writes as `value || undefined` — empty is GONE. */
  const OPTIONAL_TEXT = ['internalNotes', 'invoiceNotes', 'courierName', 'trackingNumber',
                         'deliveryAddress', 'operatorId'];

  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const amountOf = (v) => { const n = +v; return Number.isFinite(n) ? n : 0; };

  /** `renderer/app-helpers.js parseTags`: trimmed, de-duplicated, sorted. */
  function parseTags(raw) {
    const list = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(',');
    return [...new Set(list.map((t) => String(t == null ? '' : t).trim()).filter(Boolean))].sort();
  }

  /** An extra charge as the editor keeps it: a label, an amount never below 0. */
  function cleanLine(line) {
    const l = Object.assign({}, line || {});
    l.label = String(l.label == null ? '' : l.label);
    l.amount = Math.max(0, amountOf(l.amount));
    return l;
  }

  /** Round to a price step — lib/pricing.js `roundToStep` when it is loaded. */
  function roundPrice(value, rule) {
    const P = typeof globalThis !== 'undefined' ? globalThis.KhaytPricing : undefined;
    const step = +rule.step;
    if (P && typeof P.roundToStep === 'function') return P.roundToStep(value, step, rule.mode);
    const q = value / step;
    const whole = Math.abs(q - Math.round(q)) < 1e-9;
    const raw = whole ? Math.round(q)
      : (rule.mode === 'up' ? Math.ceil(q) : rule.mode === 'down' ? Math.floor(q) : Math.round(q));
    return Math.round(raw * step * 100) / 100;
  }

  /**
   * Re-price a job for a new discount, shipping cost and/or extra charges.
   *
   * FORWARD, from what the job was priced from — never by working backwards
   * from the price and adding things to it again (that double-counted the
   * agreed part amounts and dropped the rush fee: a 150 job holding 50 agreed
   * went to 210 when 10 of shipping was added). The order of operations is
   * lib/pricing.js `quoteTotal`'s, and it is that function that does the sum:
   *
   *     subtotal = base × (1 − discount%) + agreedAmount
   *     rush     = subtotal × rush%
   *     total    = subtotal + rush + shipping + extras
   *
   * The inputs are read off the job as lib/order-new.js stored them:
   *   base         `priceBeforeDiscount` (stored when there was a discount);
   *                else recovered from the arithmetic figure — `computedPrice`
   *                on a rounded or typed job, else `price` — less shipping,
   *                extras, the rush fee and the agreed amount, grossed back
   *                up through the old discount;
   *   agreed       `agreedAmount` — added once, never discounted;
   *   rush%        `rushFeeAmount` as a share of the old subtotal (the
   *                setting may have moved since; the job's own rate has not);
   *   rounding     `priceRound` on a job whose `priceSource` is 'rounded'.
   *
   * A TYPED price (`priceSource: 'override'`, or a price that is not what its
   * own inputs give — edited by hand at some point) stays as typed: it moves
   * by exactly what the changed term moved the arithmetic, nothing else.
   * Extra lines are taken at their frozen `amount`, as the editor shows them.
   *
   * Nothing happens when none of the three moved. When they did, what was paid
   * is capped at what is now billed and the payment status is re-read.
   * `terms` names only what is changing; the rest is read off the order.
   * Returns true when the price was worked out again.
   */
  /** Extra lines with each percentage line's amount resolved at a price's
   *  bases (`after` from quoteTotal), the way newOrder stores them; null
   *  when there are none or no pricing engine to resolve them with. */
  function resolveLines(lines, after) {
    const P = typeof globalThis !== 'undefined' ? globalThis.KhaytPricing : undefined;
    const ls = Array.isArray(lines) ? lines : [];
    if (!ls.length) return [];
    if (!P || typeof P.resolveExtraLines !== 'function' || !after || after.extrasBase === undefined) {
      return ls.map((l) => Object.assign({}, l));
    }
    return P.resolveExtraLines(ls, after.extrasBase, after.feeBase)
      .map((r, n) => Object.assign({}, ls[n], { label: r.label, amount: r.amount }));
  }

  function repriceTerms(order, terms, ctx) {
    const t = terms || {};
    const prevDiscountPct = order.discountPct || 0;
    const prevShipping = +order.shippingCost || 0;
    const prevOldExtra = (order.extraLines || []).reduce((s, l) => s + (+(l && l.amount) || 0), 0);
    const discountPct = has(t, 'discountPct')
      ? Math.min(100, Math.max(0, +t.discountPct || 0)) : prevDiscountPct;
    const shippingCost = has(t, 'shippingCost') ? Math.max(0, +t.shippingCost || 0) : prevShipping;
    const lines = has(t, 'extraLines') ? (Array.isArray(t.extraLines) ? t.extraLines : []) : null;
    const newExtraTotal = lines
      ? lines.reduce((s, l) => s + Math.max(0, +(l && l.amount) || 0), 0) : prevOldExtra;
    if (discountPct === prevDiscountPct && shippingCost === prevShipping && newExtraTotal === prevOldExtra) {
      return false;
    }

    // ── What the job was priced from ──
    const price = +order.price || 0;
    const priceBefore = price;
    const agreed = Math.max(0, +order.agreedAmount || 0);
    const rushAmt = Math.max(0, +order.rushFeeAmount || +order.rushFee || 0);
    const typedSource = order.priceSource === 'override';
    const roundRule = order.priceSource === 'rounded' && order.priceRound && +order.priceRound.step > 0
      ? order.priceRound : null;
    const storedBase = +order.priceBeforeDiscount > 0 ? +order.priceBeforeDiscount : null;
    let base;
    let oldSubtotal;
    if (storedBase !== null) {
      base = storedBase;
      oldSubtotal = base * (1 - prevDiscountPct / 100) + agreed;
    } else {
      // Older jobs, and every job taken without a discount: back out of the
      // ARITHMETIC figure (not a rounded or typed one) what sits on top of
      // the subtotal, then the agreed amount, then the discount.
      const computed = (typedSource || roundRule) && Number.isFinite(+order.computedPrice) && order.computedPrice !== null
        ? +order.computedPrice : price;
      oldSubtotal = Math.max(0, computed - prevShipping - prevOldExtra - rushAmt);
      const costed = Math.max(0, oldSubtotal - agreed);
      base = prevDiscountPct < 100 ? costed / (1 - prevDiscountPct / 100) : costed; // 100%: unrecoverable, keep it
    }
    const rushPct = rushAmt > 0 && oldSubtotal > 0 ? rushAmt / oldSubtotal * 100 : 0;

    // ── The same sum that priced the job, for the old terms and the new ──
    const P = typeof globalThis !== 'undefined' ? globalThis.KhaytPricing : undefined;
    // The job's own extra lines, not one lump: a PERCENTAGE line is a share
    // of what the buyer pays, so a new discount or shipping moves it. As one
    // fixed amount, a 10% fee stayed at its old figure (beta.40 money review).
    const oldLines = Array.isArray(order.extraLines) ? order.extraLines : [];
    const newLines = lines || oldLines;
    const priceOf = (dPct, ship, extras, ls) => {
      if (P && typeof P.quoteTotal === 'function') {
        const q = P.quoteTotal({
          baseCost: base, margin: 0, qty: 1, priceTier: null, discountPct: dPct,
          agreedAmount: agreed, rushEnabled: rushPct > 0, rushPct, shippingCost: ship,
          extraLines: ls, business: true,
        });
        return { total: q.computedTotal, rush: q.rushFee, extrasBase: q.extrasBase, feeBase: q.feeBase };
      }
      const sub = base * (1 - dPct / 100) + agreed;
      const rush = sub * rushPct / 100;
      return { total: sub + rush + ship + extras, rush };
    };
    const finish = (v) => (roundRule ? roundPrice(v, roundRule) : +v.toFixed(2));
    const before = priceOf(prevDiscountPct, prevShipping, prevOldExtra, oldLines);
    const after = priceOf(discountPct, shippingCost, newExtraTotal, newLines);
    // A price its own inputs do not give was set by hand: keep it, and move
    // it by what the changed term moved. A cent of slack for stored rounding.
    const typed = typedSource || Math.abs(finish(before.total) - price) > 0.011;
    const newPrice = typed
      ? Math.max(0, +(price + after.total - before.total).toFixed(2))
      : Math.max(0, finish(after.total));

    order.price = newPrice;
    order.discountPct = discountPct;
    order.priceBeforeDiscount = discountPct > 0 ? +base.toFixed(2) : null;
    order.shippingCost = shippingCost;
    if (rushPct > 0) {
      const rush = +after.rush.toFixed(2);
      order.rushFeeAmount = rush;
      if (rush > 0) order.rushFee = rush; else delete order.rushFee;
    }
    // Each line as it now stands: a percentage line at its new amount
    // (`resolveExtraLines`, as `newOrder` stores it), a fixed one as typed.
    const resolved = resolveLines(newLines, after);
    if (resolved && resolved.length) order.extraLines = resolved;
    else if (lines) delete order.extraLines;
    if (has(order, 'computedPrice') && order.computedPrice !== null && order.computedPrice !== undefined) {
      order.computedPrice = +after.total.toFixed(2);
    }
    if (typedSource) order.priceOverride = newPrice;
    // Billed, not priced: a shop that adds tax on top can hold price + tax.
    const settingsCtx = ctx && ctx.settings ? { settings: ctx.settings, clients: ctx.clients, orders: ctx.orders } : { clients: ctx && ctx.clients, orders: ctx && ctx.orders };
    const Money = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderMoney : undefined;
    const billed = (Money && typeof Money.orderGrossRaw === 'function')
      ? Money.orderGrossRaw(order, settingsCtx) : order.price;
    const Pay = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderPayment : undefined;
    // A raise never lowers paid (money fuzz r7); only a lowering is capped.
    if ((order.paidAmount || 0) > billed && !(+order.price > priceBefore)) {
      if (Pay && typeof Pay.lowerPaid === 'function') Pay.lowerPaid(order, billed, ctx, 'price_cut');
      else order.paidAmount = billed;
    }
    if (Pay && typeof Pay.statusOf === 'function') order.paymentStatus = Pay.statusOf(order, settingsCtx);
    return true;
  }

  /**
   * Save the order editor: every field it names, in the desktop's order.
   *
   * `next` names ONLY what is changing (`hasOwnProperty`, as `applyEdit`), so
   * an editor that sends what the shop touched cannot write back a stale copy
   * of a field somebody else changed meanwhile. Understood:
   *
   *   notes, internalNotes, invoiceNotes, courierName, trackingNumber,
   *   deliveryAddress, operatorId, tags (array or comma text), dueDate,
   *   priorityLevel, discountPct, shippingCost, extraLines, price (a typed
   *   total — the last word, after the arithmetic).
   *
   * The due date, discount, shipping and priority go into `editHistory` as
   * ONE entry (`ctx.id`), compared before anything moves, exactly as the
   * desktop's save does; a typed price is its own entry (`ctx.priceId`).
   *
   * Returns `{ changes, changed }` — `changed` false when the record came out
   * as it went in, so a caller writes nothing for an editor opened and closed.
   */
  const STAMPS = ['printingStartedAt', 'completedAt'];
  /**
   * Whether `next` may correct the job's actual times, or why not: 'no_stamp'
   * (only a stamp that exists is corrected; a completion is never created
   * here), 'bad_time', 'future_time' (more than a minute ahead of ctx.now),
   * 'completed_before_start' (Dev Hub, Nov 18). null when it may.
   */
  function actualTimes(order, next, ctx) {
    const n = next || {};
    const now = +new Date(ctxOf(ctx).now || Date.now());
    const at = {};
    for (const k of STAMPS) {
      if (!has(n, k)) continue;
      if (!present(order[k])) return 'no_stamp';
      if (n[k] === null || n[k] === '') return 'bad_time';
      const t = +new Date(n[k]);
      if (!Number.isFinite(t)) return 'bad_time';
      if (t > now + 60000) return 'future_time';
      at[k] = t;
    }
    if (!Object.keys(at).length) return null;
    const start = has(at, 'printingStartedAt') ? at.printingStartedAt : +new Date(order.printingStartedAt);
    const end = has(at, 'completedAt') ? at.completedAt : +new Date(order.completedAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end < start) return 'completed_before_start';
    return null;
  }

  function applyDetails(order, next, ctx) {
    const c = ctxOf(ctx);
    const n = Object.assign({}, next || {});
    const before = JSON.stringify(order);

    // Normalised first, so what is RECORDED is what is written.
    if (has(n, 'discountPct')) n.discountPct = Math.min(100, Math.max(0, +n.discountPct || 0));
    if (has(n, 'shippingCost')) n.shippingCost = Math.max(0, +n.shippingCost || 0);
    if (has(n, 'extraLines')) n.extraLines = (Array.isArray(n.extraLines) ? n.extraLines : []).map(cleanLine);
    if (has(n, 'dueDate')) n.dueDate = n.dueDate || null;

    const tracked = {};
    for (const k of ['dueDate', 'discountPct', 'shippingCost']) if (has(n, k)) tracked[k] = n[k];
    if (has(n, 'priorityLevel')) Object.assign(tracked, priorityFrom(n.priorityLevel));
    const changes = changesBetween(order, tracked);
    recordEdit(order, changes, { now: c.now, id: c.id });

    if (has(n, 'notes')) order.notes = String(n.notes == null ? '' : n.notes);
    for (const k of OPTIONAL_TEXT) {
      if (!has(n, k)) continue;
      const v = n[k] == null ? '' : String(n[k]);
      if (v) order[k] = v; else delete order[k];
    }
    if (has(n, 'tags')) {
      const tags = parseTags(n.tags);
      if (tags.length) order.tags = tags; else delete order.tags;
    }
    if (has(n, 'dueDate')) order.dueDate = n.dueDate;
    if (has(n, 'priorityLevel')) Object.assign(order, priorityFrom(n.priorityLevel));
    // The ACTUAL times a job started printing and was completed: a stamp that
    // exists, corrected (applyJobEdit refuses by actualTimes first). Only the
    // time moves: no finish rule runs again (no filament deducted, no
    // completion effect), and nothing is created: finishing stays Finish.
    for (const k of STAMPS) {
      if (!has(n, k) || !present(order[k])) continue;
      const iso = new Date(n[k]).toISOString();
      if (iso !== new Date(order[k]).toISOString()) order[k] = iso;
    }
    // Not business (lib/business-scope.js setNonBusiness, the same flag): a
    // test, a gift, the shop's own. applyJobEdit decides whether it may move.
    if (has(n, 'nonBusiness')) { if (n.nonBusiness === true) order.nonBusiness = true; else delete order.nonBusiness; }
    // The shop's own order fields (`settings.customFields`), stored as
    // `customData: { [fieldId]: text }`. MERGED, one key at a time: a value
    // for a field this editor was not handed — one the shop has since
    // removed from Settings, or one added on another device — stays. A blank
    // value takes its key away, and no values left takes `customData` away,
    // as the desktop's editor leaves it.
    if (has(n, 'customData') && n.customData && typeof n.customData === 'object') {
      const cd = Object.assign({}, (order.customData && typeof order.customData === 'object') ? order.customData : {});
      for (const k of Object.keys(n.customData)) {
        const v = n.customData[k] == null ? '' : String(n.customData[k]).trim();
        if (v) cd[k] = v; else delete cd[k];
      }
      if (Object.keys(cd).length) order.customData = cd; else delete order.customData;
    }

    const terms = {};
    for (const k of ['discountPct', 'shippingCost', 'extraLines']) if (has(n, k)) terms[k] = n[k];
    const repriced = repriceTerms(order, terms, c);

    let priceChanges = {};
    if (has(n, 'price') && optional(n.price) !== null) { // below 0 is no price: applyEdit leaves it
      priceChanges = applyEdit(order, { price: +n.price },
        { now: c.now, id: c.priceId || c.id, settings: c.settings, clients: c.clients }).changes;
    }
    // A reprice wrote the lines resolved at the new price; otherwise as given.
    if (has(n, 'extraLines') && !repriced) {
      if (n.extraLines.length) order.extraLines = n.extraLines.map((l) => Object.assign({}, l));
      else delete order.extraLines;
    }
    return {
      changes: Object.assign({}, changes, priceChanges),
      changed: JSON.stringify(order) !== before,
    };
  }

  /* ── READING WHAT HAPPENED TO A JOB ────────────────────────────────────── */

  /**
   * The job's edits, newest first, each as a list of `{ field, from, to }` —
   * what the desktop's Edit history table shows (renderer/order-flows.js).
   */
  function editLog(order) {
    const list = Array.isArray(order && order.editHistory) ? order.editHistory : [];
    return list.slice().reverse().filter((h) => h && typeof h === 'object').map((h) => ({
      id: h.id || null,
      at: h.at || null,
      fields: Object.keys(h.fields || {}).map((k) => {
        const v = (h.fields || {})[k] || {};
        return { field: k,
                 from: v.from == null ? '' : String(v.from),
                 to: v.to == null ? '' : String(v.to) };
      }),
    }));
  }

  /**
   * The job's way through the stages, from `statusHistory`: each step with how
   * long the job sat in it — up to the next step, or to `nowMs` for the stage
   * it is in now — and the whole span from the first step to the last. The
   * desktop's Order timeline (renderer/order-flows.js openOrderTimeline).
   */
  function timeline(order, nowMs) {
    const hist = (Array.isArray(order && order.statusHistory) ? order.statusHistory : [])
      .filter((h) => h && h.at && Number.isFinite(new Date(h.at).getTime()));
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const steps = hist.map((entry, i) => {
      const start = new Date(entry.at).getTime();
      const end = i + 1 < hist.length ? new Date(hist[i + 1].at).getTime() : now;
      return { status: String(entry.status || ''), at: entry.at, ms: Math.max(0, end - start),
               current: i === hist.length - 1, note: entry.note || null };
    });
    const totalMs = hist.length
      ? Math.max(0, new Date(hist[hist.length - 1].at).getTime() - new Date(hist[0].at).getTime()) : 0;
    return { steps, totalMs };
  }

  /* ── WHOSE JOB IT IS ───────────────────────────────────────────────────── */

  /*
   * Turki's rule (Nov 10, option C): a job's customer can be changed until
   * its invoice is submitted to ZATCA, voided, credited or paid; then it is
   * locked. A job with NO customer can always be given one, locked or not —
   * a walk-in paid at the counter is still somebody's job.
   *
   * Being numbered is not a lock. Every booked job gets its invoice number at
   * booking (lib/order-new.js), so "locked once invoiced" would lock every job
   * but a quote. What locks it is what has left the shop: a submission to
   * ZATCA, a void or a credit note, or money taken against that customer.
   */

  const present = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  /** lib/record-delete.js — what "paid" means is the delete rule's. */
  function recordDelete() {
    const G = typeof globalThis !== 'undefined' ? globalThis : {};
    if (G.KhaytRecordDelete) return G.KhaytRecordDelete;
    if (typeof require === 'function') { try { return require('./record-delete.js'); } catch (_) { /* fall through */ } }
    return null;
  }

  /**
   * Why this job's customer can no longer be changed, or null if it can.
   * `zatca`, `voided`, `credited` or `paid`, in that order: the first is the
   * one the shop cannot undo, so it is the one worth saying.
   */
  function customerLocked(order) {
    if (!isObj(order)) return null;
    if (present(order.zatcaUuid) || isObj(order.zatcaSubmission)) return 'zatca';
    if (present(order.voidedAt)) return 'voided';
    if (present(order.creditedAt) || (Array.isArray(order.creditNotes) && order.creditNotes.length > 0)) return 'credited';
    const RD = recordDelete();
    if (RD && typeof RD.paid === 'function' ? RD.paid(order) : (+order.paidAmount > 0 || +order.depositAmount > 0)) return 'paid';
    return null;
  }

  /**
   * A customer's name as a record would show it, if the caller gives no way:
   * in the shop's own content languages (lib/content-languages.js), never a
   * two-language pick that is blank for a shop writing anything else.
   */
  function nameOfClient(cl, ctx) {
    if (!cl) return '';
    if (ctx && typeof ctx.nameOf === 'function') return String(ctx.nameOf(cl) || '');
    const G = typeof globalThis !== 'undefined' ? globalThis : {};
    let CL = G.KhaytContentLanguages;
    if (!CL && typeof require === 'function') { try { CL = require('./content-languages.js'); } catch (_) { CL = null; } }
    const settings = ctx && ctx.settings ? ctx.settings : null;
    const read = CL && typeof CL.read === 'function' ? CL.read(cl, 'name', null, settings) : '';
    return String(read || cl.name || '');
  }

  /**
   * May this job be given this customer (an id, or null to take the customer
   * off)? `{ ok: true, reason: null }` or `{ ok: false, reason }`, where reason
   * is `missing` (no job), `same`, `unknown` (no such customer in
   * `ctx.clients`, when given), or the lock: `zatca` | `voided` | `credited` |
   * `paid`.
   */
  function canChangeCustomer(order, clientId, ctx) {
    if (!isObj(order)) return { ok: false, reason: 'missing' };
    const from = present(order.clientId) ? String(order.clientId) : null;
    const to = present(clientId) ? String(clientId) : null;
    if (from === to) return { ok: false, reason: 'same' };
    const c = ctxOf(ctx);
    if (to !== null && Array.isArray(c.clients) && !c.clients.some((x) => x && String(x.id) === to)) {
      return { ok: false, reason: 'unknown' };
    }
    if (from === null) return { ok: true, reason: null };   // always: a job with no customer
    const locked = customerLocked(order);
    return locked ? { ok: false, reason: locked } : { ok: true, reason: null };
  }

  /**
   * Give a job another customer, in place, and write it in the edit history.
   *
   * `ctx`: `{ now, id, clients, settings, nameOf }`. Only `clientId` always
   * moves. The customer's NAME is written only on a record that carries one
   * (`order.client` — LAN and older jobs; a desktop or Mac job carries the id
   * alone and reads the name from the customer). The price and the currency
   * stay as they were agreed: a change of customer is not a new quote. When
   * the new customer bills in another currency than the job,
   * `currencyDiffers` says so, for the editor to warn; nothing is converted.
   *
   * Returns `{ ok, reason, changes, currencyDiffers }`; `ok: false` leaves the
   * job untouched.
   */
  function changeCustomer(order, clientId, ctx) {
    const verdict = canChangeCustomer(order, clientId, ctx);
    if (!verdict.ok) return { ok: false, reason: verdict.reason, changes: {}, currencyDiffers: false };
    const c = ctxOf(ctx);
    const to = present(clientId) ? String(clientId) : null;
    const cl = to !== null && Array.isArray(c.clients) ? c.clients.find((x) => x && String(x.id) === to) : null;
    const changes = { clientId: { from: present(order.clientId) ? order.clientId : null, to } };
    // What the job's money is in NOW, before it moves. A job in the shop's own
    // currency carries no `currency`, and one without it is read in its
    // customer's (`order-money.js orderCurrency`) — so moving such a job to a
    // customer who bills in EUR would turn 1,000 SAR into 1,000 EUR in every
    // report. The currency it has is written on it first.
    const shopCur = (c.settings && c.settings.currency) || 'SAR';
    const was = present(order.clientId) && Array.isArray(c.clients)
      ? c.clients.find((x) => x && String(x.id) === String(order.clientId)) : null;
    const jobCur = order.currency || (was && was.currency) || shopCur;
    const clientCur = (cl && cl.currency) || shopCur;
    if (!order.currency && Array.isArray(c.clients) && jobCur !== clientCur) order.currency = jobCur;
    order.clientId = to;
    if (Object.prototype.hasOwnProperty.call(order, 'client')) {
      const name = cl ? nameOfClient(cl, c) : '';
      if (String(order.client || '') !== name) {
        changes.client = { from: order.client == null ? '' : order.client, to: name };
        order.client = name;
      }
    }
    recordEdit(order, changes, c);
    return { ok: true, reason: null, changes, currencyDiffers: !!cl && jobCur !== clientCur };
  }

  /* ── PARTS ON A JOB THAT ALREADY EXISTS (S1, Nov 2026) ────────────────────
   *
   * A job's parts could be set once, when it was taken. After that the Mac
   * edited one part's figures without ever moving the job's price, time or
   * material (`Shop.editPart`), and the desktop's editor changed only colours.
   * The job sheet edits parts like any other field, so the rule is here:
   * when parts may change, what the price does, and what is refused.
   *
   * Turki's decisions (Nov 11): parts are free until printing; during
   * production the sheet asks about the price; they are locked once filament
   * is deducted, and fully locked after ZATCA, a void or a credit. A change
   * that would bring the bill below what was paid is refused — "refund or
   * credit note first" — never settled by quietly capping what was paid.
   */

  const FROZEN_STATUSES = ['completed', 'delivered'];

  /**
   * What may be done to this job's parts.
   *
   *   { code, edit, addRemove, nameOnly, askPrice }
   *
   * `code` is null when nothing limits it, else why:
   *   'zatca' | 'voided' | 'credited'   the invoice has left the shop: nothing.
   *   'cancelled'                        a cancelled job is not edited.
   *   'deducted'                         finished, or its filament is already
   *                                      taken (`materialDeducted`):
   *                                      a part's NAME and note only — changing
   *                                      what it is made of would disagree with
   *                                      stock and the cost the job is judged on.
   * `askPrice` is true ONCE THE CUSTOMER HAS SEEN THE PRICE: a quote that was
   * shared (`quoteSharedAt`), and every job past a quote — accepted, in
   * production, invoiced. Parts may still change, but the price must not move
   * silently under a number somebody was told: the sheet asks "keep the
   * price, or use the new one" (`ctx.keepPrice`). Only a DRAFT quote, never
   * shared, follows its parts by itself (Dev Hub, Nov 14).
   *
   * An invoiced job that is not ZATCA-submitted is ASKED, not locked: its
   * invoice number exists from the day it was taken, so locking on it would
   * lock every job; what protects the money is the refusal below (a bill
   * under what was paid) and the ZATCA / void / credit locks above.
   * A part already handed to the customer (`delivered`) is fixed whatever the
   * job's state — `applyParts` refuses a change to one or its removal.
   */
  /**
   * Whether the job has an ISSUED TAX INVOICE, leaving its not-business flag
   * aside: lib/accounting-rows.js `isInvoice` (the VAT tax point, VAT due
   * at issue) for the job as if it were business. Written out here because
   * the Mac's bundle carries this file and not that one; a parity test
   * (test/business-flag-vectors.test.js) holds the two together.
   */
  function invoiceIssued(order) {
    const o = order || {};
    if (o.status === 'quote' || o.status === 'cancelled') return false;
    if (o.status === 'on_hold' && o.hasQuote && !o.quoteAcceptedAt && !o.clientApprovedAt) return false;
    if (o.voidedAt || o.creditedAt) return false;
    if (o.status === 'split' && Array.isArray(o.splitInto) && o.splitInto.length > 0) return false;
    // A PHONE JOB STILL OWED ITS NUMBER (`KhaytOrderNew.owedTo` and `invoiceNumberOwed`, written
    // out): no invoice is issued until the computer it names numbers it, so none is issued yet,
    // as lib/accounting-rows.js isInvoice says (Dev Hub for Turki, Dec 21: the VAT return, the P&L and
    // the accountant's export counted it differently).
    if (typeof o.numberOwed === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(o.numberOwed)
      && !o.invoiceNumber && !o.invoiceNum) return false;
    return true;
  }

  /**
   * Why a job's not-business flag may not move, or null when it may. Frozen
   * (reported, voided, credited, cancelled): its partsLock code, always. An
   * issued tax invoice: 'invoice_issued', since VAT is due at issue and the
   * revenue is reported, UNLESS the invoiced total is zero (the price net of
   * credit notes is 0, so no revenue and no VAT moves): a finished job
   * charged nothing may still be marked a gift or a test (Dev Hub decision A,
   * Nov 18; the Mac's "finished jobs charged nothing" triage).
   */
  function nonBusinessLock(order, ctx) {
    const work = order || {};
    const frozen = partsLock(work, ctx || {}).code;
    if (['zatca', 'voided', 'credited', 'cancelled'].indexOf(frozen) !== -1) return frozen;
    if (!invoiceIssued(work)) return null;
    const credited = (Array.isArray(work.creditNotes) ? work.creditNotes : [])
      .reduce((s, cn) => s + (+(cn && cn.amount) || 0), 0);
    const invoiced = Math.max(0, (+work.price || 0) - credited);
    return invoiced < 0.005 ? null : 'invoice_issued';
  }

  /**
   * Price a job again FROM ITS PARTS, exactly as lib/order-new.js newOrder
   * would price it today (Turki, Nov 19: "no way to recalculate a price").
   * Runs newOrder's own previewTotal on the job as it stands: its parts, its
   * discount, rush, shipping, extra lines (a % line re-resolved), overhead,
   * rounding, components and the rate it was taken at (`fxRate`), at
   * `req.marginPct`, else the job's stored markup, else the shop's default.
   * A typed price is dropped (priceSource / priceOverride). Writes the fields
   * newOrder writes and returns { changes }; applyJobEdit holds the guards.
   *
   * ctx: settings, clients, consumables, overheadPerHour (the shop's rate
   * now; absent, the job's own: overheadCost over its overhead hours).
   */
  /**
   * The job's parts for a new price, those saved without the shop's rates costed again with today's
   * for the missing ones (lib/print-rates.js forCopy): saved bare, such a part cost its filament
   * alone, and Recalculate gave 5.20 for a job of 105.58 (Dev Hub, Dec 24). `names`: the parts it did.
   * `kept`: the parts whose filament has no known price, left at their saved cost, for the question to say so.
   *
   * A part is left as saved when nothing is missing, its price is agreed, it has neither weight nor
   * print time, the price of its filament isn't known (materialUnknown), or its saved cost is already the higher one: that
   * cost was not made without the rates. Only for a host that hands `ctx.shelf`, `{ inventory,
   * consumables }`: the filament's price, resin, extra materials and a part's own consumables are costed from it. (Not
   * `ctx.consumables`, which prices the job's COMPONENTS again instead of keeping their frozen cost.)
   */
  function refilled(order, ctx) {
    const g = typeof globalThis !== 'undefined' ? globalThis : {};
    const PR = g.KhaytPrintRates || (typeof require === 'function' ? require('./print-rates.js') : null);
    const CC = g.KhaytCalculatorCost || (typeof require === 'function' ? require('./calculator-cost.js') : null);
    const F = g.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    const out = { parts: partsOf(order), names: [], kept: [] };
    if (!PR || !CC || !F || !isObj(ctx.shelf)) return out;
    const costCtx = { settings: ctx.settings || {}, inventory: Array.isArray(ctx.shelf.inventory) ? ctx.shelf.inventory : [],
      consumables: Array.isArray(ctx.shelf.consumables) ? ctx.shelf.consumables : [] };
    // As a copy reads it (lib/record-duplicate.js jobInput): the job holds the labour once, and no part is marked.
    const unmarked = (+order.labourCost > 0 || +order.packagingCost > 0) && !out.parts.some((p) => p.orderLevelCosts === true);
    out.parts = out.parts.map((p, i) => {
      if (agreedPart(p) || !F.measured(p)) return p;
      const full = PR.forCopy(p, { settings: ctx.settings || {}, preset: ctx.rates, inventory: costCtx.inventory });
      if (F.materialUnknown(p, full)) { out.kept.push(F.nameOf(p, i)); return p; }
      if (!PR.missing(p)) return p;
      if (unmarked) full.orderLevelCosts = true;
      const cost = CC.partTotalCost(full, costCtx);
      if (!(cost > amountOf(p.baseCost) + 0.005)) return p;
      full.baseCost = +cost.toFixed(4);
      full.unitCost = +(cost / partQty(p)).toFixed(4);
      out.names.push(F.nameOf(p, i));
      return full;
    });
    // Every part marked, not only those costed again: with one marked and one not, the next copy read the
    // other as carrying labour of its own beside the job's (74.39 for 58.01, Dec 24).
    if (unmarked && out.names.length) out.parts = out.parts.map((p) => (agreedPart(p) ? p : Object.assign({}, p, { orderLevelCosts: true })));
    return out;
  }

  /**
   * An online order's own question before its price is worked out again. Its parts are the pieces to PRINT:
   * a line nothing matched isn't in them, nor a piece that came off the shelf, so a price from the parts
   * alone sold those for nothing (9.10, and the "price to be set" mark gone; Dev Hub, Dec 24).
   * null: not such an order. { refused: [names] }: lines nothing prices.
   * { price, own, atCost }: every line at its price (lib/store-order-job.js askingPrice, for a host that
   * hands `ctx.products`), beside the parts the shop added by hand. The same with pieces off the shelf or
   * without: a product's typed 40 made 80 of two when one came off it, and 33.80 when none did.
   * Also null when EVERY piece is in its parts and the lines can't say it: no `products`, a product gone
   * from the book, or a part the shop has changed since (its weight, time, number or spool): from the parts.
   */
  function storeGoods(order, margin, ctx) {
    const lines = Array.isArray(order.storeLines) ? order.storeLines.filter(isObj) : [];
    if (!lines.length) return null;
    const g = typeof globalThis !== 'undefined' ? globalThis : {};
    const F = g.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    const names = (list) => list.map((l) => String(l.name || '').trim() || '—');
    const loose = lines.filter((l) => !l.productId || l.unpriced === true);
    if (loose.length) return { refused: names(loose) };
    const bare = F.bareMarked(partsOf(order)).map((p, i) => (p.uncosted ? F.nameOf(p, i) : null)).filter(Boolean);
    if (bare.length) return { refused: bare };
    const whole = !(+order.shelfTaken > 0) || order.fromStock === true;
    const J = g.KhaytStoreOrderJob || (typeof require === 'function' ? require('./store-order-job.js') : null);
    if (!J || !Array.isArray(ctx.products)) return whole ? null : { refused: names(lines) };
    const shelf = isObj(ctx.shelf) ? ctx.shelf : {};
    const book = { products: ctx.products, settings: ctx.settings || {}, inventory: shelf.inventory || [], consumables: shelf.consumables || [], printers: ctx.rates ? [ctx.rates] : [] };
    const own = (p) => !/-L\d+-P\d+$/.test(String(p.id || ''));
    const says = (parts) => JSON.stringify(parts.map((p) => [String(p.filamentId || '')].concat(['qty', 'printWeight', 'printTime'].map((k) => +p[k] || 0))));
    if (whole && says(partsOf(order).filter((p) => !own(p))) !== says(J.build({ lines, allFromShelf: true }, book, 'ASK').parts)) return null;
    let atCost = false;
    const ask = J.askingPrice({ lines }, {}, book, (cost) => { atCost = true; return +(cost * (1 + margin / 100)).toFixed(2); });
    if (ask.price === null) return whole ? null : { refused: names(ask.unpriced.map((i) => lines[i])) };
    return { price: ask.price, own, atCost };
  }

  function repriceFromParts(order, req, ctx) {
    const c = ctxOf(ctx);
    const g = typeof globalThis !== 'undefined' ? globalThis : {};
    const N = g.KhaytOrderNew || (typeof require === 'function' ? require('./order-new.js') : null);
    const P = g.KhaytPricing;
    const F = g.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    if (!N || !N.previewTotal || !P || !F) return { ok: false, reason: 'missing', changes: {} };
    // Nothing to price it from, or not every part: refused, never a price of 0
    // or of the parts that happen to be costed (Dev Hub, Dec 23).
    const refused = F.repriceRefusal(order);
    if (refused) return Object.assign({ ok: false, changes: {} }, refused);
    const settings = c.settings || {};
    // The parts' costs are in the shop's currency, the price in the job's: with no rate between them
    // there is no price (N.jobRate).
    const said = N.jobRate(order, settings, c.clients);
    if (!(said.rate > 0)) return { ok: false, reason: 'no_rate', currency: said.code, changes: {} };
    const code = said.code || order.currency;
    const fx = said.code ? said.rate : +order.fxRate > 0 ? +order.fxRate : 1;
    // newOrder converts the shop's figures at the job's rate: give it THAT
    // rate for this job's currency, not today's.
    const st = fx !== 1 && code
      ? Object.assign({}, settings, { exchangeRates: Object.assign({}, settings.exchangeRates || {}, { [code]: fx }) })
      : settings;
    const back = (v) => +((+v || 0) * fx).toFixed(4);
    const asked = optional(req && req.marginPct);
    const stored = order.marginPct !== null && order.marginPct !== undefined && order.marginPct !== '' && Number.isFinite(+order.marginPct) ? +order.marginPct : null;
    const dm = typeof settings.defaultMargin === 'number' && Number.isFinite(settings.defaultMargin) ? settings.defaultMargin : 30;
    const margin = asked !== null ? asked : stored !== null ? stored : dm;
    if (!(margin >= 0)) return { ok: false, reason: 'bad_markup', changes: {} };
    const lines = Array.isArray(order.extraLines) ? order.extraLines : [];
    const goods = storeGoods(order, margin, c);
    if (goods && goods.refused) return { ok: false, reason: 'lines_unpriced', parts: goods.refused, changes: {} };
    const filled = refilled(order, c);
    const priced = goods ? filled.parts.filter(goods.own) : filled.parts;
    const parts = priced.map((p) => (fx !== 1 && N.isAgreed && N.isAgreed(p) ? Object.assign({}, p, { agreedPrice: back(p.agreedPrice) }) : p));
    const hours = N.overheadHours ? N.overheadHours(parts, { productId: order.productId }) : 0;
    const ownRate = hours > 0 && +order.overheadCost > 0 ? +order.overheadCost / hours : 0;
    // Components are costed from the shop's shelf. A host without it (the Mac
    // and the phone pass none) keeps the cost the job froze when it was taken,
    // as one costed line: priced at 0 they turned a 180 job into 60.
    const shelf = Array.isArray(c.consumables) && c.consumables.length > 0;
    const frozenComp = !goods && !shelf && +order.componentsCost > 0
      ? [{ kind: 'components', name: 'components', qty: 1, printTime: 0, printWeight: 0, baseCost: +order.componentsCost }] : [];
    // An agreed price stands outside the discount; the lines' price doesn't, so it is taken here.
    const off = goods ? goods.price * Math.min(100, Math.max(0, +order.discountPct || 0)) / 100 : 0;
    const input = {
      // The lines at their whole price: no margin, labour or components on top, they are in it.
      parts: goods ? [{ kind: 'lines', name: 'lines', qty: 1, agreedPrice: goods.price - off }].concat(parts) : parts.concat(frozenComp),
      currency: fx !== 1 ? code : undefined,
      margin,
      discountPct: +order.discountPct || 0,
      rushEnabled: +order.rushFeeAmount > 0 || +order.rushFee > 0 || order.rushEnabled === true,
      shippingCost: back(order.shippingCost),
      extraLines: lines.map((l) => (P.isPercentLine(l) ? Object.assign({}, l) : Object.assign({}, l, { amount: back(l.amount) }))),
      priceRound: order.priceRound || null,
      priceOverride: null,
      overheadPerHour: c.overheadPerHour !== undefined ? c.overheadPerHour : ownRate,
      components: frozenComp.length || goods ? [] : order.components,
      assemblyQty: order.assemblyQty,
      productId: order.productId,
      // A product's labour and packaging, carried once at the order level in the
      // shop's currency: priced again as newOrder priced them (costedShare), so
      // a reprice keeps them instead of dropping them from the price.
      labourCost: !goods && +order.labourCost > 0 ? +order.labourCost : 0,
      packagingCost: !goods && +order.packagingCost > 0 ? +order.packagingCost : 0,
    };
    const q = N.previewTotal(input, { settings: st, clients: c.clients, consumables: c.consumables }).quote;
    if (filled.names.length) order.parts = filled.parts;   // the price and the costs it was made of stay together
    const was = +order.price || 0;
    const total = +q.total.toFixed(2);
    order.price = total;
    // Priced at today's rate: kept with the price, as a new job keeps it.
    if (said.code && !(+order.fxRate > 0)) Object.assign(order, { currency: said.code, fxRate: said.rate });
    order.computedPrice = +q.computedTotal.toFixed(2);
    if (q.priceSource && q.priceSource !== 'base') order.priceSource = q.priceSource; else delete order.priceSource;
    delete order.priceOverride;
    order.priceBeforeDiscount = (+order.discountPct || 0) > 0 ? +(q.priceBeforeDiscount + off / fx).toFixed(2) : null;
    const rush = q.rushFee > 0 ? +q.rushFee.toFixed(2) : 0;
    order.rushFeeAmount = rush;
    if (rush > 0) order.rushFee = rush; else delete order.rushFee;
    if (lines.length) {
      // The job's own lines (fixed amounts already in its currency), each %
      // line resolved at the new price, as newOrder stores them.
      order.extraLines = P.resolveExtraLines(lines, q.extrasBase, q.feeBase)
        .map((r, n) => Object.assign({}, lines[n], { label: r.label, amount: r.amount }));
    }
    const waited = order.priceToSet === true;
    delete order.priceToSet;   // every part has a cost now, and this is the price from them
    const costed = parts.some((p) => !(N.isAgreed && N.isAgreed(p)) && +p.baseCost > 0) || (goods ? goods.atCost : +order.componentsCost > 0);
    if (costed) order.marginPct = +margin.toFixed(2); else delete order.marginPct;
    if (q.overhead > 0) order.overheadCost = +(q.overhead * fx).toFixed(2); else delete order.overheadCost;
    const changes = {};
    if (Math.abs(total - was) >= 0.005) changes.price = { from: was, to: total };
    else if (waited) changes.price = { from: null, to: total };   // the same figure, and now it is the price
    if (stored !== (costed ? +margin.toFixed(2) : null)) changes.marginPct = { from: stored, to: costed ? +margin.toFixed(2) : null };
    return Object.assign({ ok: true, reason: null, changes, marginPct: +margin.toFixed(2) },
      filled.names.length ? { ratesFilled: filled.names } : {}, filled.kept.length ? { costKept: filled.kept } : {});
  }

  /**
   * Whether a price worked out again (Recalculate, a new markup) must be
   * confirmed first: the customer has seen the price (partsLock.askPrice), or
   * the job is finished and its invoice issued. A completed job's lock is
   * 'deducted', whose askPrice is false, so Recalculate took a finished job
   * from 500 to 133.86 without a word (release money review M2).
   */
  function mustAskPrice(order, lock) {
    return !!(lock && lock.askPrice) || (!!lock && lock.code === 'deducted' && invoiceIssued(order));
  }

  function partsLock(order, ctx) {
    const none = (code) => ({ code, edit: false, addRemove: false, nameOnly: false, askPrice: false });
    if (!isObj(order)) return none('missing');
    if (present(order.zatcaUuid) || isObj(order.zatcaSubmission)) return none('zatca');
    if (present(order.voidedAt)) return none('voided');
    if (present(order.creditedAt) || (Array.isArray(order.creditNotes) && order.creditNotes.length > 0)) return none('credited');
    if (order.status === 'cancelled') return none('cancelled');
    // Finished, or its filament really has been taken. NOT `costBasis` by
    // itself: it is written when a job completes, so on an OPEN job it only
    // says the job was finished once and moved back (or, in sample data, is
    // simply there) — and such a job, with nothing deducted, is open work.
    if (FROZEN_STATUSES.indexOf(order.status) !== -1 || order.materialDeducted === true) {
      return { code: 'deducted', edit: true, addRemove: false, nameOnly: true, askPrice: false };
    }
    const draftQuote = order.status === 'quote' && quoteIsDraft(order, ctx);
    return { code: null, edit: true, addRemove: true, nameOnly: false, askPrice: !draftQuote };
  }

  /**
   * Whether a quote is POSITIVELY a draft no customer has seen, so its price
   * may follow a parts change without asking. A quote whose price may have
   * been seen never re-prices silently (Dev Hub, Nov 16).
   *
   * `quoteSharedAt` is stamped when a quote goes out, but only by builds from
   * 4.10 / Mac beta.40 on: a quote shared before that has none and is not a
   * draft for it. So a draft needs `quoteShareStamped` — written by
   * `newOrder` on every quote it makes, meaning "the app that made this
   * stamps quoteSharedAt when it is sent" — and no sign of having been sent:
   * `quoteSharedAt`, `quoteAcceptedAt`, a revision (`quoteRevisions`,
   * `quoteVersion` past 1). Anything else asks.
   *
   * A follow-up is a send too (it carries the quote's total, lib/quote-
   * followup.js markFollowUpPatch), and so is any message to the customer
   * logged against this job: an entry in its customer's `commLog` with this
   * job's `orderId` (lib/whatsapp-message.js commEntry). That one needs the
   * customer, so `ctx` may carry `client` or `clients` (iPhone lane and
   * Dev Hub, Nov 17). Shared vectors: test/fixtures/quote-draft-vectors.json.
   */
  function quoteIsDraft(order, ctx) {
    if (!order || order.quoteShareStamped !== true) return false;
    if (present(order.quoteSharedAt) || present(order.quoteAcceptedAt)) return false;
    if (Array.isArray(order.quoteRevisions) && order.quoteRevisions.length) return false;
    if (+order.quoteVersion > 1) return false;
    if (present(order.followUpSentAt) || +order.followUpCount > 0) return false;
    const c = ctxOf(ctx);
    const client = c.client && typeof c.client === 'object' ? c.client
      : (Array.isArray(c.clients) && order.clientId != null
        ? c.clients.find((x) => x && String(x.id) === String(order.clientId)) : null);
    const log = client && Array.isArray(client.commLog) ? client.commLog : [];
    if (log.some((e) => e && e.orderId != null && String(e.orderId) === String(order.id))) return false;
    return true;
  }

  // As `newOrder` counts it (`Math.max(1, qty)`), unrounded: the two
  // disagreed on 2.5 (300 here, 250 there; beta.40 money review).
  const partQty = (p) => Math.max(1, amountOf(p && p.qty) || 1);
  const agreedPart = (p) => {
    const v = p && p.agreedPrice;
    if (v === null || v === undefined || v === '') return false;
    return Number.isFinite(+v) && +v >= 0;
  };
  const partsOf = (order) => (Array.isArray(order && order.parts) ? order.parts.filter(isObj) : []);
  /** What a job's cost-plus price is built on: the parts no customer agreed a price for. */
  const costedOf = (parts) => parts.reduce((s, p) => s + (agreedPart(p) ? 0 : Math.max(0, amountOf(p.baseCost))), 0);
  const agreedOf = (parts) => parts.reduce((s, p) => s + (agreedPart(p) ? Math.max(0, +p.agreedPrice) * partQty(p) : 0), 0);
  const fixedExtras = (order) => (order.extraLines || []).reduce((s, l) => s + (+(l && l.amount) || 0), 0);
  /** The print hours a job's overhead line is charged on: newOrder's own rule
   *  (lib/order-new.js overheadHours), read from it where it is loaded. */
  const overheadHoursOf = (parts, order) => {
    const N = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderNew : undefined;
    if (N && typeof N.overheadHours === 'function') return N.overheadHours(parts, { productId: order && order.productId });
    if (order && order.productId) return 0;
    const P = typeof globalThis !== 'undefined' ? globalThis.KhaytPricing : undefined;
    let total = 0;
    for (const p of parts) {
      if (!p || agreedPart(p)) continue;
      if (P && typeof P.activePriceTier === 'function' && P.activePriceTier(p.priceTiers, p.qty)) continue;
      total += Math.max(0, amountOf(p.printTime)) * partQty(p);
    }
    return total;
  };
  /**
   * The share of a job's price that neither its parts' cost nor its agreed
   * prices explain: `pricedFrom(order).base` exactly (0 on a job priced
   * wholly from agreements, including a discounted one, which stores 0).
   * The Mac's job sheet asks it before passing the shop's default markup for
   * an all-agreed job (Mac #2537): only where nothing is unexplained.
   */
  function unexplainedShare(order) {
    return pricedFrom(order).base;
  }

  /** The fields that decide what a part costs. Anything else is a label. */
  const COST_FIELDS = ['material', 'filamentId', 'printWeight', 'supportWeight', 'printTime', 'qty',
                       'spoolCost', 'spoolWeight', 'agreedPrice', 'machineId', 'partMachineId'];
  const sameCost = (a, b) => COST_FIELDS.every((k) => String(a[k] == null ? '' : a[k]) === String(b[k] == null ? '' : b[k]));

  /**
   * How the job's price stands on its parts, read off the record as
   * `lib/order-new.js` stored it — the inputs `repriceTerms` reads, plus the
   * one it never needed: what the cost-plus part was MULTIPLIED by.
   *
   *   base     price before discount of the cost-plus part
   *   costed   what that part cost: non-agreed parts' `baseCost`, components,
   *            and the overhead line
   *   factor   base ÷ costed — the margin (and, on a job in another currency,
   *            the rate it was taken at), as ONE number the job really used.
   *            null when it cannot be read: nothing costed, or a 100% discount.
   *   typed    the price is not what its own inputs give (a typed total).
   */
  function pricedFrom(order) {
    const parts = partsOf(order);
    const price = +order.price || 0;
    const discountPct = Math.min(100, Math.max(0, +order.discountPct || 0));
    const agreed = Math.max(0, +order.agreedAmount || 0) || agreedOf(parts);
    const shipping = +order.shippingCost || 0;
    const extras = fixedExtras(order);
    const rushAmt = Math.max(0, +order.rushFeeAmount || +order.rushFee || 0);
    const typedSource = order.priceSource === 'override';
    const roundRule = order.priceSource === 'rounded' && order.priceRound && +order.priceRound.step > 0
      ? order.priceRound : null;
    const storedBase = +order.priceBeforeDiscount > 0 ? +order.priceBeforeDiscount : null;
    let base;
    let subtotal;
    if (storedBase !== null) {
      base = storedBase;
      subtotal = base * (1 - discountPct / 100) + agreed;
    } else {
      const computed = (typedSource || roundRule) && order.computedPrice !== null && order.computedPrice !== undefined
        && Number.isFinite(+order.computedPrice) ? +order.computedPrice : price;
      // The rush fee is a share of the subtotal: when it is known as an
      // amount, take it off; the subtotal is what is left.
      subtotal = Math.max(0, computed - shipping - extras - rushAmt);
      const costedPart = Math.max(0, subtotal - agreed);
      base = discountPct < 100 ? costedPart / (1 - discountPct / 100) : costedPart;
    }
    const rushPct = rushAmt > 0 && subtotal > 0 ? rushAmt / subtotal * 100 : 0;
    const Mo = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderMoney) || (typeof require === 'function' ? require('./order-money.js') : null);
    // Components, overhead, and a product's labour and packaging (order-level):
    // lib/order-money.js jobFixedCost, the one reader of those fields.
    // Components and overhead whole; a product's labour and packaging only in
    // the costed share of the parts (KhaytOrderNew.costedShare), as newOrder
    // priced them: never on top of agreed prices (money review of #2581).
    const Nw = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderNew) || (typeof require === 'function' ? require('./order-new.js') : null);
    const once = Mo && Mo.jobFixedCost ? Mo.jobFixedCost(order, { components: false, overhead: false }) : 0;
    const costed = costedOf(parts) + (Mo && Mo.jobFixedCost ? Mo.jobFixedCost(order, { labour: false, packaging: false }) : 0)
      + (once > 0 && Nw && Nw.costedShare ? once * Nw.costedShare(parts) : once);
    // At a 100% discount the base cannot be backed out of a price of 0, but
    // a STORED base still says what the markup was: without it the factor
    // was lost, and taking the discount off later priced the parts at bare
    // cost (beta.40 money review, HIGH).
    const factor = costed > 0 && base > 0 && (discountPct < 100 || storedBase !== null) ? base / costed : null;
    const finish = (v) => (roundRule ? roundPrice(v, roundRule) : +v.toFixed(2));
    // The job's own lines: a percentage line is worked again on the new base
    // (fixed ones are as typed), so a reprice moves a 10% fee with the price
    // instead of keeping its old figure (beta.40 money review, HIGH).
    const P = typeof globalThis !== 'undefined' ? globalThis.KhaytPricing : undefined;
    const lines = Array.isArray(order.extraLines) ? order.extraLines : [];
    const withPct = !!(P && typeof P.quoteTotal === 'function' && typeof P.isPercentLine === 'function'
      && lines.some((l) => P.isPercentLine(l)));
    const sum = (b, a) => {
      if (withPct) {
        const q = P.quoteTotal({
          baseCost: b, margin: 0, qty: 1, priceTier: null, discountPct, agreedAmount: a,
          rushEnabled: rushPct > 0, rushPct, shippingCost: shipping, extraLines: lines, business: true,
        });
        return { total: q.computedTotal, rush: q.rushFee, extrasBase: q.extrasBase, feeBase: q.feeBase };
      }
      const sub = b * (1 - discountPct / 100) + a;
      const rush = sub * rushPct / 100;
      return { total: sub + rush + shipping + extras, rush };
    };
    const typed = typedSource || Math.abs(finish(sum(base, agreed).total) - price) > 0.011;
    return { base, costed, factor, agreed, discountPct, rushPct, shipping, extras, lines, withPct, roundRule, typedSource, typed, finish, sum };
  }

  /**
   * A new MARKUP on an existing job: the percentage on cost, typed in the
   * job sheet. The price is worked again from what the parts cost, with
   * everything else on it (discount, agreed parts, rush, shipping, extras,
   * the rounding rule) as it was. `marginPct` is stored, so `marginOf` reads
   * back exactly what was typed.
   *
   * It follows the rules a price change already follows (Dev Hub, Nov 15):
   *   - `partsLock`: a job whose invoice has left the shop, a cancelled job,
   *     and a finished one or one whose filament is taken, are refused with
   *     the lock's own code;
   *   - a TYPED price ('price_fixed'): the markup did not make that price, so
   *     there is nothing for a new one to move. Nor when nothing is costed
   *     (every part has an agreed price);
   *   - once the customer has seen the price (`partsLock.askPrice`), the
   *     change is refused as 'ask_price' unless `ctx.priceSeenOk` says the
   *     shop was asked and agreed;
   *   - the paid guard in `applyJobEdit` stays.
   *
   * Returns `{ ok, reason, changes }`; changes `order` only when ok.
   */
  function applyMarkup(order, markup, ctx) {
    const c = ctxOf(ctx);
    const m = optional(markup);
    if (m === null || m < 0) return { ok: false, reason: 'bad_markup', changes: {} };
    const wanted = +m.toFixed(2);
    const was = marginOf(order);
    if (was !== null && Math.abs(was - wanted) < 0.005) return { ok: true, reason: null, changes: {} };
    const lock = partsLock(order, c);
    if (!lock.edit || lock.nameOnly) return { ok: false, reason: lock.code || 'locked', changes: {} };
    const from = pricedFrom(order);
    if (from.typed || !(from.costed > 0)) return { ok: false, reason: 'price_fixed', changes: {} };
    if (mustAskPrice(order, lock) && c.priceSeenOk !== true) return { ok: false, reason: 'ask_price', changes: {} };
    const No = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderNew) || (typeof require === 'function' ? require('./order-new.js') : null);
    const said = No && No.jobRate ? No.jobRate(order, c.settings, c.clients) : { code: null, rate: 1 };
    if (!(said.rate > 0)) return { ok: false, reason: 'no_rate', currency: said.code, changes: {} };
    // A job taken in another currency carries the rate it was taken at
    // (`fxRate`: shop currency per one unit of the job's, `order-new.js`
    // jobCurrency), and the parts' costs are in the shop's. So the cost is
    // DIVIDED by it into the job's currency, as `newOrder` prices it
    // (`toJob = v / fx`). It was multiplied: a USD job at 3.75 re-marked to
    // 60% came out 600 instead of 42.67 (beta.38 review, Nov 16).
    const fx = said.code ? said.rate : +order.fxRate > 0 ? +order.fxRate : 1;
    if (said.code && !(+order.fxRate > 0)) Object.assign(order, { currency: said.code, fxRate: said.rate });
    const newBase = from.costed / fx * (1 + wanted / 100);
    const after = from.sum(newBase, from.agreed);
    const wasPrice = +order.price || 0;
    order.price = Math.max(0, from.finish(after.total));
    if (has(order, 'computedPrice') && order.computedPrice !== null && order.computedPrice !== undefined) {
      order.computedPrice = +after.total.toFixed(2);
    }
    order.priceBeforeDiscount = from.discountPct > 0 ? +newBase.toFixed(2) : null;
    if (from.rushPct > 0) {
      const rush = +after.rush.toFixed(2);
      order.rushFeeAmount = rush;
      if (rush > 0) order.rushFee = rush; else delete order.rushFee;
    }
    if (from.withPct) order.extraLines = resolveLines(from.lines, after);
    order.marginPct = wanted;
    const changes = { marginPct: { from: was, to: wanted } };
    if (order.price !== wasPrice) changes.price = { from: wasPrice, to: order.price };
    // A job waiting for a price has one now, if every part is in it. One with a part nobody can cost, or a
    // store line that isn't in the parts, still waits (Fable T-M1, Dec 24).
    const F = global.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    if (order.priceToSet === true && order.price > 0 && F && !F.repriceRefusal(order) && !storeGoods(order, wanted, c)) {
      delete order.priceToSet;
      if (!changes.price) changes.price = { from: null, to: order.price };
    }
    return { ok: true, reason: null, changes };
  }

  /**
   * The margin a job was priced at, as a percentage, or null when it cannot
   * be said: a typed price, nothing costed (every part has an agreed price),
   * a zero price, a job with no parts, or a job taken in another currency
   * whose rate is not on the record. `marginPct`, when the job stores one
   * (`newOrder` does) and its price has not been typed since, is the answer —
   * it is what was typed.
   *
   * Null is shown as "—, price was typed" (Turki, Q9): a figure worked
   * backwards from a total somebody typed would be a guess with a % on it.
   */
  function marginOf(order) {
    if (!isObj(order)) return null;
    // Not once the price has been typed over it: the stored figure is what
    // the job was TAKEN at, and it no longer says how this price was reached.
    if (order.priceSource !== 'override'
        && order.marginPct !== null && order.marginPct !== undefined && order.marginPct !== ''
        && Number.isFinite(+order.marginPct)) return +(+order.marginPct).toFixed(2);
    if (!(+order.price > 0) || partsOf(order).length === 0) return null;
    const from = pricedFrom(order);
    if (from.typed || from.factor === null) return null;
    // A job in another currency folds its rate into the factor.
    if (order.fxRate !== undefined && order.fxRate !== null && +order.fxRate !== 1) return null;
    return +((from.factor - 1) * 100).toFixed(2);
  }

  const partLabel = (p) => `${String(p.name || '').trim() || '?'} ×${partQty(p)}`;
  const partsLine = (parts) => parts.map(partLabel).join('; ');

  /**
   * Replace a job's parts.
   *
   * `parts` is the whole new list. Each part arrives COSTED by the caller
   * (`unitCost`, `baseCost`), the way a new job's parts do — this rule moves
   * money, it does not measure filament. A part whose cost-deciding fields did
   * not change keeps the cost it was FROZEN at when the job was taken: only a
   * changed or new part carries today's.
   *
   * THE PRICE GOES FORWARD from what the job was priced from, as
   * `repriceTerms` does it — the cost-plus part is the new parts' cost times
   * the factor the job really used (its margin), the agreed prices are added
   * once, then the job's own discount, rush share, shipping and extras, and
   * its own rounding rule. A TYPED price stays as typed; only the arithmetic
   * figure beside it moves.
   *
   * `ctx`:
   *   settings   for the tax the bill is judged under.
   *   keepPrice  true = the parts change and the price does not (the answer
   *              to the question asked in production). The price is then a
   *              typed one, and is marked so.
   *   marginPct  the margin to use when the job's own cannot be read (no
   *              costed part before): without it such a job is priced at cost.
   *   costUncosted  true = the shop edited a part that never had a cost, to give
   *              it one: its worked-out cost is taken though nothing else of
   *              it changed, when it has a weight or a print time (a new name
   *              alone added 74.25, the labour). Without it such a part stays as it was, so a
   *              host that re-costs every part it sends moves no price.
   *   ids        ids for parts that arrive without one, in order.
   *   id, now    for the history entry.
   *
   * Returns `{ ok, reason, changes, order }`. On a refusal the job is
   * UNTOUCHED and `reason` says why:
   *   the lock's code; 'name_only' (a finished job, and more than a name
   *   moved); 'delivered_part' (a part already handed over was changed or
   *   removed); 'no_parts'; 'paid_exceeds_price' (the new bill is below what
   *   has been paid: refund or credit note first).
   * `ok` with empty `changes` when nothing moved — nothing is written then.
   */
  function applyParts(order, parts, ctx) {
    const c = ctxOf(ctx);
    const refuse = (reason) => ({ ok: false, reason, changes: {}, order });
    const lock = partsLock(order, c);
    if (!lock.edit) return refuse(lock.code);
    const before = partsOf(order);
    const incoming = (Array.isArray(parts) ? parts : []).filter(isObj);
    if (incoming.length === 0) return refuse('no_parts');
    // An agreed price below zero is not an agreement: `agreedPart` read it as
    // none and the part silently became a costed one (beta.40 money review).
    if (incoming.some((p) => { const v = p.agreedPrice; return v !== null && v !== undefined && v !== '' && !(Number.isFinite(+v) && +v >= 0); })) {
      return refuse('bad_price');
    }

    const F = global.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    const byId = new Map(before.filter((p) => present(p.id)).map((p) => [String(p.id), p]));
    const ids = Array.isArray(c.ids) ? c.ids.slice() : [];
    // WHICH STORED PART EACH INCOMING ONE IS. By id where the book has one.
    //
    // A part the book holds with NO id (older books; the apps make one up
    // for the screen on every read) cannot be matched that way, and NOT BY
    // ITS PLACE either: take the first of three away and the other two each
    // move up one, so "the part at position 0" is now a different part. It is
    // matched by WHAT IT IS — the same part apart from its id and the cost it
    // was re-costed at — in order, against the stored parts not yet claimed.
    // Only when exactly as many are left over on both sides as each other
    // (an edit in place: nothing added, nothing removed) are the leftovers
    // paired in order. Anything else unclaimed is a new part, and a stored
    // part nothing claimed was removed — which is refused below if the
    // customer already has it.
    const UNMATCHED = ['id', 'unitCost', 'baseCost'];
    const sameApartFromCost = (a, b) => {
      const keys = new Set(Object.keys(a).concat(Object.keys(b)));
      for (const k of keys) {
        if (UNMATCHED.indexOf(k) !== -1) continue;
        if (JSON.stringify(a[k] === undefined ? null : a[k]) !== JSON.stringify(b[k] === undefined ? null : b[k])) return false;
      }
      return true;
    };
    const sources = incoming.map((p) => (present(p.id) && byId.has(String(p.id)) ? byId.get(String(p.id)) : null));
    const unclaimed = before.filter((old) => !present(old.id));
    const loose = incoming.map((p, i) => i).filter((i) => sources[i] === null);
    for (const i of loose) {
      const at = unclaimed.findIndex((old) => sameApartFromCost(old, incoming[i]));
      if (at !== -1) sources[i] = unclaimed.splice(at, 1)[0];
    }
    const stillLoose = loose.filter((i) => sources[i] === null);
    if (stillLoose.length > 0 && stillLoose.length === unclaimed.length) {
      stillLoose.forEach((i, n) => { sources[i] = unclaimed[n]; });
    }
    const next = incoming.map((p, i) => {
      const old = sources[i];
      if (!old) {
        const fresh = Object.assign({ partStatus: 'pending' }, p);
        if (!present(fresh.id) && ids.length) fresh.id = ids.shift();
        return fresh;
      }
      // Unchanged in what it costs: the frozen cost stays, whatever the
      // caller re-costed it at today.
      // A part stored without an id keeps none: an id an app made up for
      // the screen is not written into the book by an edit of something else.
      const givesCost = c.costUncosted === true && !agreedPart(old) && (optional(old.baseCost) === null)
        && !!F && F.measured(p);
      const merged = sameCost(old, p) && !givesCost
        ? Object.assign({}, old, p, { unitCost: old.unitCost, baseCost: old.baseCost })
        : Object.assign({}, old, p);
      if (!present(old.id)) delete merged.id;
      return merged;
    });

    // A part the customer already has is fixed.
    for (const old of before) {
      if (old.delivered !== true) continue;
      const at = sources.indexOf(old);
      if (at === -1 || !sameCost(old, next[at])) return refuse('delivered_part');
    }
    const sameSet = before.length === next.length && before.every((old, i) => sources[i] === old);
    if (lock.nameOnly) {
      // Finished: names and notes only, on the same parts in the same order.
      if (!sameSet || !before.every((old, i) => sameCost(old, next[i])
        && +old.baseCost === +next[i].baseCost)) return refuse('name_only');
    }
    const changedParts = !sameSet || before.some((old, i) => JSON.stringify(old) !== JSON.stringify(next[i]));
    if (!changedParts) return { ok: true, reason: null, changes: {}, order };

    // ── The price, forward ──
    const trial = JSON.parse(JSON.stringify(order));
    trial.parts = next;
    const from = pricedFrom(order);
    // The overhead line is a rate × the costed parts' print hours (newOrder
    // overheadHours). It stayed at its old figure when a quantity or a print
    // time changed: 5 h at 4/h, qty 1→3 kept 20 where 60 is owed, and the job
    // came out 75 instead of 135 (beta.40 money review). Worked at the rate
    // it was taken at, and stored with the parts.
    const oldOverhead = Math.max(0, +order.overheadCost || 0);
    let newOverhead = oldOverhead;
    if (oldOverhead > 0 && !lock.nameOnly) {
      const h0 = overheadHoursOf(before, order), h1 = overheadHoursOf(next, order);
      if (h0 > 0) newOverhead = +(oldOverhead * h1 / h0).toFixed(2);
    }
    const costMoved = !lock.nameOnly && (costedOf(before) !== costedOf(next) || agreedOf(before) !== agreedOf(next)
      || newOverhead !== oldOverhead);
    const changes = { parts: { from: partsLine(before), to: partsLine(next) } };
    if (costMoved) {
      const Mo = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderMoney) || (typeof require === 'function' ? require('./order-money.js') : null);
      // A product's labour and packaging in the NEW parts' costed share.
      const Nw = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderNew) || (typeof require === 'function' ? require('./order-new.js') : null);
      const once = Mo && Mo.jobFixedCost ? Mo.jobFixedCost(order, { components: false, overhead: false }) : 0;
      const fixedCosts = (Mo && Mo.jobFixedCost ? Mo.jobFixedCost(order, { overhead: false, labour: false, packaging: false }) : 0) + newOverhead
        + (once > 0 && Nw && Nw.costedShare ? once * Nw.costedShare(next) : once);
      // No factor: the old parts cost nothing on record, so the price was not
      // built from them. With no markup given, a price that is there stays
      // (below, as a typed one): it fell to the bare cost of the new part,
      // a 200 job became 50 (pre-release review, Nov 16). A markup given is
      // on the shop-currency cost, so a job in another currency divides by
      // its rate, as applyMarkup does.
      const fx = +order.fxRate > 0 && +order.fxRate !== 1 ? +order.fxRate : 1;
      const markupGiven = optional(c.marginPct) !== null;
      // …and only where part of the price is NOT explained by what was
      // agreed (`from.base`, the share that is neither agreed nor fixed).
      // `from.factor` is null whenever nothing is cost-plus, which is also a
      // job priced wholly from agreed prices, and that price IS built from
      // its parts (base 0). Taken for unbuilt, a customer with a price
      // agreement who ordered 3 instead of 1 was billed for 1, unasked
      // (beta.40 pre-release review, Nov 17; shipped in desktop 4.10.0).
      const unbuilt = from.factor === null && !markupGiven && from.base > 0.005;
      const factor = from.factor !== null ? from.factor
        : (1 + Math.max(0, amountOf(c.marginPct)) / 100) / fx;
      const newBase = (costedOf(next) + fixedCosts) * factor;
      const newAgreed = agreedOf(next);
      const after = from.sum(newBase, newAgreed);
      const arithmetic = +after.total.toFixed(2);
      // The price the job ends at, when it is not `after`: an unbuilt job's
      // agreed share moving, the rest kept. Its percentage lines are a share
      // of THAT price (beta.40 money re-review).
      let kept = null;
      const wasPrice = +order.price || 0;
      if (c.keepPrice === true || from.typed || unbuilt) {
        // The price stays as it stands. It is no longer what its inputs
        // give, so it is a typed one from here on, with the arithmetic
        // beside it — exactly what `adjustPrice` writes for a typed total.
        //
        // One thing still moves in an unbuilt job: what was AGREED. The
        // share nothing explains stays (`from.base`), and the agreed share
        // follows its parts, so a job of an agreed part and an uncosted one
        // (300 = 100 agreed + 200) taken to two of the agreed part is 400,
        // not 300. Only when the agreed total really changed: otherwise the
        // price is left to the cent.
        let stays = wasPrice;
        if (unbuilt && c.keepPrice !== true && !from.typed && Math.abs(newAgreed - agreedOf(before)) > 0.005) {
          kept = from.sum(from.base, newAgreed);
          stays = Math.max(0, from.finish(kept.total));
          trial.price = stays;
        }
        if ((c.keepPrice === true || unbuilt) && !from.typed && Math.abs(from.finish(after.total) - stays) > 0.011) {
          trial.priceSource = 'override';
          trial.priceOverride = stays;
        }
        if (trial.priceSource === 'override' || (has(trial, 'computedPrice') && trial.computedPrice !== null)) {
          trial.computedPrice = arithmetic;
        }
      } else {
        trial.price = Math.max(0, from.finish(after.total));
        if (has(trial, 'computedPrice') && trial.computedPrice !== null && trial.computedPrice !== undefined) {
          trial.computedPrice = arithmetic;
        }
      }
      trial.priceBeforeDiscount = from.discountPct > 0 ? +newBase.toFixed(2) : null;
      if (newAgreed > 0) trial.agreedAmount = +newAgreed.toFixed(2); else delete trial.agreedAmount;
      if (newOverhead !== oldOverhead) trial.overheadCost = newOverhead;
      // A price still to be set isn't set by a part's figures: typing one, or Recalculate, does that.
      if (order.priceToSet === true && (!F || F.priceNeeded(order))) trial.price = wasPrice;
      // A percentage line follows the price it is a share of, where the price moved.
      if (from.withPct && trial.price !== wasPrice) trial.extraLines = resolveLines(from.lines, kept || after);
      if (from.rushPct > 0) {
        const rush = +after.rush.toFixed(2);
        trial.rushFeeAmount = rush;
        if (rush > 0) trial.rushFee = rush; else delete trial.rushFee;
      }
      if (trial.price !== wasPrice) changes.price = { from: wasPrice, to: trial.price };
    }
    // What the job is, by its parts — as `newOrder` writes them.
    if (!lock.nameOnly) {
      // An open job that carries a cost basis (finished once, moved back)
      // would keep the OLD parts' cost as the figure it is judged on. It is
      // the parts' cost (`order-status` fixes it as their `baseCost` summed),
      // so it follows them; a job that never had one gets none here.
      if (+order.costBasis > 0) {
        trial.costBasis = +next.reduce((s, p) => s + Math.max(0, amountOf(p.baseCost)), 0).toFixed(2);
      }
      trial.printTime = +next.reduce((s, p) => s + amountOf(p.printTime), 0).toFixed(1);
      trial.material = [...new Set(next.map((p) => p.material).filter(present))].join(', ');
    }

    // ── The money guard ──
    const settingsCtx = c.settings ? { settings: c.settings, clients: c.clients } : undefined;
    const Money = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderMoney : undefined;
    const billed = (Money && typeof Money.orderGrossRaw === 'function')
      ? Money.orderGrossRaw(trial, settingsCtx) : trial.price;
    const paid = (optional(trial.paidAmount) || 0) + (optional(trial.giftCardDiscount) || 0);
    if (changes.price && paid > billed + 0.005) return refuse('paid_exceeds_price');

    // ── Commit: the job becomes the trial, in place ──
    for (const k of Object.keys(order)) if (!has(trial, k)) delete order[k];
    Object.assign(order, trial);
    const Pay = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderPayment : undefined;
    if (changes.price && Pay && typeof Pay.statusOf === 'function') order.paymentStatus = Pay.statusOf(order, settingsCtx);
    recordEdit(order, changes, c);
    return { ok: true, reason: null, changes, order };
  }

  /** What the customer is billed for this job: the price, plus tax where the
   *  shop adds it on top (`order-money` orderGrossRaw). */
  function billedOf(order, ctx) {
    const settingsCtx = ctx && ctx.settings ? { settings: ctx.settings, clients: ctx.clients, orders: ctx.orders } : { clients: ctx && ctx.clients, orders: ctx && ctx.orders };
    const Money = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderMoney : undefined;
    return (Money && typeof Money.orderGrossRaw === 'function')
      ? Money.orderGrossRaw(order, settingsCtx) : (+order.price || 0);
  }

  /**
   * One edit of a whole job, from the job sheet: customer, then details and
   * name, then parts, then a typed price — ONE history entry per kind as each
   * rule writes it, and ALL OR NOTHING: a refusal anywhere leaves the job
   * exactly as it was.
   *
   * `next` names only what is changing:
   *   clientId            → `changeCustomer` (its refusals are returned)
   *   project             → the job's name (`applyEdit`)
   *   parts               → `applyParts` (with `ctx.keepPrice`, `ctx.marginPct`)
   *   price               → a typed total, last (`applyDetails`)
   *   Any of these that LOWERS the bill below what has been paid — a typed
   *   total, a discount, shipping or an extra line taken off — is refused
   *   with 'paid_exceeds_price' (step 'price').
   *   anything else `applyDetails` understands (notes, tags, due date,
   *   priority, discount, shipping, extra lines, courier…).
   *
   * Returns `{ ok, reason, step, changed }` — `step` names the rule that
   * refused ('customer' | 'parts' | 'markup' | 'price' | 'business'). `nonBusiness`
   * is refused once a tax invoice is issued ('invoice_issued') or the job is
   * frozen (its partsLock code), step 'business'.
   */
  /** Whether `details` would change a job's price, discount, shipping or extra lines. */
  function moneyMoves(order, details) {
    const d = details || {};
    const num0 = (v) => Math.max(0, +v || 0);
    if (has(d, 'discountPct') && Math.abs(Math.min(100, num0(d.discountPct)) - num0(order.discountPct)) > 0.0001) return true;
    if (has(d, 'shippingCost') && Math.abs(num0(d.shippingCost) - num0(order.shippingCost)) > 0.005) return true;
    if (has(d, 'price') && optional(d.price) !== null && Math.abs(num0(d.price) - num0(order.price)) > 0.005) return true;
    if (has(d, 'extraLines')) {
      const key = (ls) => JSON.stringify((Array.isArray(ls) ? ls : []).map((l) => [
        String((l && l.label) || ''), l && l.pct != null && l.pct !== '' ? +l.pct : null,
        l && (l.pct == null || l.pct === '') ? +(+l.amount || 0).toFixed(2) : null, !!(l && l.fee)]));
      if (key(d.extraLines) !== key(order.extraLines)) return true;
    }
    return false;
  }

  function applyJobEdit(order, next, ctx) {
    if (!isObj(order)) return { ok: false, reason: 'missing', step: null, changed: false };
    const n = Object.assign({}, next || {});
    const c = ctxOf(ctx);
    const work = JSON.parse(JSON.stringify(order));
    const stop = (reason, step) => ({ ok: false, reason, step, changed: false });
    let changed = false;
    let repriced = null;  // the markup a reprice used, returned to the caller
    let ratesFilled = null;  // the parts it costed with today's rates, for the preview to say so
    let costKept = null;     // and those left at their saved cost: no price for their filament

    if (has(n, 'clientId')) {
      const r = changeCustomer(work, n.clientId, c);
      if (!r.ok) return stop(r.reason, 'customer');
      if (Object.keys(r.changes || {}).length) changed = true;
    }
    if (has(n, 'project')) {
      const r = applyEdit(work, { project: n.project }, c);
      if (Object.keys(r.changes).length) changed = true;
    }
    if (has(n, 'parts')) {
      const r = applyParts(work, n.parts, c);
      if (!r.ok) return stop(r.reason, 'parts');
      if (Object.keys(r.changes).length) changed = true;
    }
    // A new markup reprices from cost, AFTER the parts so it prices the parts
    // the job will have, and BEFORE a typed total, which has the last word.
    if (has(n, 'marginPct')) {
      // Held to what has been paid, as every change that lowers the bill is.
      const paidBefore = (optional(work.paidAmount) || 0) + (optional(work.giftCardDiscount) || 0);
      const billedBefore = billedOf(work, c);
      const r = applyMarkup(work, n.marginPct, c);
      if (!r.ok) return Object.assign(stop(r.reason, 'markup'), r.currency ? { currency: r.currency } : {});
      const billedAfter = billedOf(work, c);
      if (billedAfter < billedBefore - 0.005 && paidBefore > billedAfter + 0.005) {
        return stop('paid_exceeds_price', 'markup');
      }
      if (Object.keys(r.changes).length) changed = true;
    }
    // Price again from the parts, as a new job would be (repriceFromParts),
    // under exactly the locks a typed price has (Dev Hub, Nov 19): not on a
    // job whose invoice has left the shop (reported, voided, credited,
    // cancelled); a price the customer has seen asks first (priceSeenOk);
    // held to what has been paid; the price change is logged. Booked jobs and
    // quotes alike, wherever typing a new price works.
    if (has(n, 'reprice')) {
      const frozenCode = partsLock(work, c).code;
      if (['zatca', 'voided', 'credited', 'cancelled'].indexOf(frozenCode) !== -1) return stop(frozenCode, 'reprice');
      const paidBefore = (optional(work.paidAmount) || 0) + (optional(work.giftCardDiscount) || 0);
      const wasPrice = +work.price || 0;
      const r = repriceFromParts(work, n.reprice || {}, c);
      if (!r.ok) return Object.assign(stop(r.reason, 'reprice'), r.parts ? { parts: r.parts } : {}, r.currency ? { currency: r.currency } : {});
      if (r.changes.price && mustAskPrice(order, partsLock(order, c)) && c.priceSeenOk !== true) return stop('ask_price', 'reprice');
      // An issued milestone proforma asks for more than the new price: the
      // shop is asked, never refused silently (milestonesOk once it said yes).
      const issued = (Array.isArray(work.milestoneInvoices) ? work.milestoneInvoices : [])
        .filter((m) => m && m.issuedAt).reduce((sum, m) => sum + (+m.amount || 0), 0);
      if (issued > (+work.price || 0) + 0.005 && c.milestonesOk !== true) return stop('milestones_issued', 'reprice');
      repriced = r.marginPct;
      if (r.costKept) costKept = r.costKept;
      if (r.ratesFilled) { ratesFilled = r.ratesFilled; changed = true; }
      const billedAfter = billedOf(work, c);
      if (paidBefore > billedAfter + 0.005) return stop('paid_exceeds_price', 'reprice');
      if (Object.keys(r.changes).length) {
        recordEdit(work, r.changes, { now: c.now, id: c.priceId || c.id });
        changed = true;
      } else if (+work.price !== wasPrice) changed = true;
    }
    const details = Object.assign({}, n);
    for (const k of ['clientId', 'project', 'parts', 'marginPct', 'reprice']) delete details[k];
    if (STAMPS.some((k) => has(details, k))) {
      const why = actualTimes(work, details, c);
      if (why) return stop(why, 'times');
    }
    // NOT BUSINESS MOVES REVENUE IN OR OUT OF THE BOOKS. Once a tax invoice
    // is issued, VAT is due (the tax point is issue), so the revenue is
    // reported: the flag no longer moves, either way. Nor on a job whose
    // invoice has left the shop (reported, voided, credited, cancelled).
    // Before an invoice (a quote) it is the shop's to set (Dev Hub, Nov 18).
    if (has(details, 'nonBusiness') && (details.nonBusiness === true) !== (work.nonBusiness === true)) {
      const why = nonBusinessLock(work, c);
      if (why) return stop(why, 'business');
    }
    // Below 0 is not a price, and 0 would say "free": refused, not rounded up to it.
    if (has(details, 'price') && optional(details.price) < 0) return stop('bad_price', 'price');
    if (Object.keys(details).length) {
      // WHATEVER LOWERS THE BILL is held to what has been paid — a typed
      // total, and just as much a discount raised, shipping taken off or an
      // extra line removed (found by the iPhone lane, Nov 14: only the typed
      // total was checked, and a discount went through). `applyDetails` and
      // `repriceTerms` settle such a change by CAPPING what was paid, which
      // is the money quietly disappearing from the record. So what was paid
      // is read BEFORE they run, the bill after, and a bill below it is
      // refused: refund or credit note first.
      // THE MONEY OF A JOB WHOSE INVOICE HAS LEFT THE SHOP DOES NOT MOVE. A
      // job reported to ZATCA, voided, credited or cancelled kept its parts
      // locked (partsLock) while its discount, shipping, extra lines and a
      // typed total still went through: a reported job at 20% off moved to
      // 50% and its total from 138.89 to 88.89 (beta.40 money review, HIGH).
      // Refused only when one of them really CHANGES, so a sheet that sends
      // them unchanged with a note still saves the note.
      const frozen = partsLock(work, c).code;
      if (['zatca', 'voided', 'credited', 'cancelled'].indexOf(frozen) !== -1 && moneyMoves(work, details)) {
        return stop(frozen, 'price');
      }
      const paidBefore = (optional(work.paidAmount) || 0) + (optional(work.giftCardDiscount) || 0);
      const billedBefore = billedOf(work, c);
      const r = applyDetails(work, details, c);
      const billedAfter = billedOf(work, c);
      if (billedAfter < billedBefore - 0.005 && paidBefore > billedAfter + 0.005) {
        return stop('paid_exceeds_price', 'price');
      }
      if (r.changed) changed = true;
    }
    const extra = Object.assign({}, repriced !== null ? { marginPct: repriced } : {}, ratesFilled ? { ratesFilled } : {}, costKept ? { costKept } : {});
    if (!changed) return Object.assign({ ok: true, reason: null, step: null, changed: false }, extra);
    for (const k of Object.keys(order)) if (!has(work, k)) delete order[k];
    Object.assign(order, work);
    return Object.assign({ ok: true, reason: null, step: null, changed: true }, extra);
  }

  const api = {
    EDIT_HISTORY_CAP, TRACKED_FIELDS, PRIORITY_LEVELS,
    priorityFrom, priorityOf, changesBetween, recordEdit, applyEdit, adjustPrice,
    parseTags, repriceTerms, applyDetails, editLog, timeline,
    customerLocked, canChangeCustomer, changeCustomer,
    repriceFromParts,
    partsLock, invoiceIssued, nonBusinessLock, actualTimes, quoteIsDraft, marginOf, applyMarkup, applyParts, applyJobEdit, unexplainedShare, moneyMoves,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytOrderEdit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
