'use strict';

/**
 * What a shop has been paid, and what that makes an order.
 *
 * "Is this paid" is the most consequential sentence in the book: it decides
 * what appears in receivables, who gets chased, and what a period earned. It
 * was answered in THREE places, and they did not agree.
 *
 *   `payStatus`            renderer/app-helpers.js — the full rule. Voided,
 *                          credit notes, gift cards, and the price-zero case.
 *   inline in the modal    renderer/order-flows.js — gift cards, no credit
 *                          notes. So recording a payment on an order that had
 *                          been part-credited WROTE a status that the very next
 *                          read disagreed with.
 *   `paymentStatusFor`     lib/split-order.js — price and paid only, for a
 *                          sub-order that has neither.
 *
 * The full rule lives here now and the other two defer to it, except
 * `paymentStatusFor`, which stays where it is because it answers a narrower
 * question about a record that cannot carry the wider one.
 *
 * PURE: no globals, no clock. `ctx.today` is the local `YYYY-MM-DD` a payment
 * is dated with when the caller does not supply one.
 *
 * ── THE RULES, AND WHY EACH ONE IS HERE ────────────────────────────────────
 * A VOIDED order is not unpaid — it is not an order. So is one credited in
 * full: `generateCreditNote` stamps `creditedAt` at full credit, and an order
 * whose whole price has been credited back must stop appearing as money owed.
 *
 * A costless order keeps whatever status it was given, because the arithmetic
 * cannot say: nothing owed and nothing paid is either "free, and settled" or
 * "not priced yet", and only the shop knows which.
 *
 * CREDIT NOTES REDUCE WHAT IS DUE. GIFT CARDS PAY IT DOWN. They land on
 * opposite sides of the division for a reason — a gift card is a tender, and
 * netting it off the price would make it revenue nowhere at all. This is the
 * same split `lib/order-money.js` makes, and the two must not drift.
 */
(function (global) {

  const numberOf = (v) => (+v || 0);

  // What a paid plan row holds: the same rule as lib/payment-plan.js rowTaken (held equal by
  // test/plan-taken-clamp.test.js; kept here so this file does not load the plan code).
  const TAKEN_TEXT = /^\s*\d+(?:\.\d+)?\s*$/;
  function rowTakenOf(r) {
    if (!r) return 0;
    const n = Number(r.amount);
    const amount = Number.isFinite(n) && n > 0 ? n : 0;
    const t = r.taken;
    const has = typeof t === 'number' ? Number.isFinite(t) && t >= 0 : typeof t === 'string' && TAKEN_TEXT.test(t);
    return has ? Math.min(Number(t), amount) : amount;
  }
  // A plan's starting point: the same reading as lib/payment-plan.js hasBase (a finite number of at
  // least nothing, #3245 review). Anything else counts as nothing, and the rows' floor still stands.
  function baseOf(order) {
    const b = order && order.instalmentBase;
    return typeof b === 'number' && Number.isFinite(b) && b >= 0 ? b : 0;
  }

  /**
   * What the customer is asked for, in the order's own currency.
   *
   * `KhaytOrderMoney.orderGrossRaw` when it is loaded — mode-aware, so an
   * exclusive shop's bill is price + tax — and the bare price when it is not.
   */
  function grossOf(order, ctx) {
    const M = (typeof globalThis !== 'undefined') ? globalThis.KhaytOrderMoney : undefined;
    if (M && typeof M.orderGrossRaw === 'function') return numberOf(M.orderGrossRaw(order, ctx));
    return numberOf(order && order.price);
  }

  /**
   * What the customer has to cover for the order to be settled: the gross,
   * except an order settled before tax on top was owed, which was settled at
   * its price (`KhaytOrderMoney.orderDueRaw`). What status, owed and cash-due
   * are judged against; a NEW payment is still clamped to the gross.
   */
  function dueOf(order, ctx) {
    const M = (typeof globalThis !== 'undefined') ? globalThis.KhaytOrderMoney : undefined;
    if (M && typeof M.orderDueRaw === 'function') return numberOf(M.orderDueRaw(order, ctx));
    return grossOf(order, ctx);
  }

  /**
   * The credit notes, in the same terms as what is due.
   *
   * `KhaytOrderMoney.orderCreditedDueRaw` when it is loaded: a credit note is
   * taken against the pre-tax PRICE, so on an exclusive shop it is grossed up
   * by the tax before it comes off price + tax — 100 at 10% with 50 credited
   * is 55 still due, not 60. The plain sum when it is not.
   */
  function creditedOf(order, ctx) {
    const M = (typeof globalThis !== 'undefined') ? globalThis.KhaytOrderMoney : undefined;
    if (M && typeof M.orderCreditedDueRaw === 'function') return numberOf(M.orderCreditedDueRaw(order, ctx));
    return ((order && order.creditNotes) || []).reduce((s, cn) => s + numberOf(cn && cn.amount), 0);
  }

  /**
   * What an order is billed, what has already taken it down without cash, and
   * so the most CASH it can still take.
   *
   * `cash` is the ceiling on a payment and the figure a payment sheet previews
   * "owed" from. It was `price − amount typed`, which ignored a gift card and a
   * credit note — and, on an exclusive shop, the tax — so the sheet told a shop
   * a customer owed money they had already settled another way.
   *
   * `ctx`: `{ settings }`, for the tax mode. Optional.
   */
  function cashDue(order, ctx) {
    // ONE formula: cashDueRaw's, rounded here for a sheet and a ceiling (#3044 re-review).
    const raw = cashDueRaw(order, ctx);
    const { gross, credited, giftCard, carried } = raw;
    const round = (n) => Math.round(n * 100) / 100;
    const out = {
      gross: round(gross), credited: round(credited), giftCard: round(giftCard),
      cash: round(raw.cash),
    };
    if (carried > 0) out.carried = round(carried);   // said only when there is one: the shape stays
    return out;
  }

  /**
   * cashDue's figures UNROUNDED: `{ gross, credited, giftCard, carried, cash }`. For a figure that
   * leaves the app in a currency's own minor units (the portal's `due`, counted in fils for a
   * Kuwaiti dinar), where rounding to two places first would be wrong. cashDue is this, rounded.
   */
  function cashDueRaw(order, ctx) {
    const gross = dueOf(order, ctx);
    const credited = creditedOf(order, ctx);
    const giftCard = numberOf(order && order.giftCardDiscount);
    // A carry from a voided invoice (#2981) is tendered like a gift card: never cash taken here.
    const carried = order ? carriedInOf(order, ctx) : 0;
    return { gross, credited, giftCard, carried, cash: Math.max(0, gross - credited - giftCard - carried) };
  }

  /**
   * What this order's payment status IS, whatever it says it is.
   *
   * The stored `paymentStatus` field is an answer that was true when it was
   * written. This is the answer now.
   *
   * `ctx` is optional and carries `{ settings }`: an exclusive shop's order is
   * settled at price + tax, not at the pre-tax price. Without it the price is
   * what is due, as it always was.
   */
  function statusOf(order, ctx) {
    if (!order) return 'unpaid';
    if (order.voidedAt) return 'voided';
    if (order.creditedAt) return 'voided';

    // Its price is still to be set (lib/part-from-print-file.js priceNeeded): the 0 on it is no price, so it
    // is never paid, whatever was stored (test/fixtures/price-to-set-status-vectors.json).
    if (priceStillToSet(order)) return numberOf(order.paidAmount) > 0 ? 'partial' : 'unpaid';

    const price = numberOf(order.price);
    if (price === 0) return order.paymentStatus || 'paid';

    const credited = creditedOf(order, ctx);
    const due = Math.max(0, dueOf(order, ctx) - credited);
    const paid = numberOf(order.paidAmount) + numberOf(order.giftCardDiscount) + carriedInOf(order, ctx);

    if (due <= 0) return 'paid';
    if (paid <= 0) return 'unpaid';
    // Within half a minor unit of the job's currency is paid (#3142 review): the sums above are floats, so
    // SAR 453 + 15% less a 23 credit note, paid 494.5 in full, came out 6e-14 short and read "partial".
    // LESS than half a unit, never more: a real cent (or fils) still owed is still partial, and so is
    // exactly half (2150.5 yen due shows as 2151, so 2150 paid is short).
    // The ONE test shared with manualCap and what is owed (lib/order-money.js underHalfUnit, #3156 review).
    return underHalf(due - paid, minorDigitsOf(order, ctx)) ? 'paid' : 'partial';
  }

  /** Has nobody set this job's price yet? */
  function priceStillToSet(order) {
    if (!order || order.priceToSet !== true) return false;
    const F = global.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    return !!(F && F.priceNeeded(order));
  }

  /** True when there is still money to collect on this order: none can be named while its price is to be set. */
  function isOutstanding(order, ctx) {
    if (priceStillToSet(order)) return false;
    const s = statusOf(order, ctx);
    return s === 'unpaid' || s === 'partial';
  }

  /**
   * Record what a customer has paid.
   *
   * `payment`: `{ amount, method, paidAt }`. The amount is clamped to what the
   * order is BILLED — a shop cannot be paid more for a job than it charged, and
   * an overpayment is a credit note, not a bigger `paidAmount`. Billed, not
   * priced: an exclusive shop charges price + tax, and clamping to the price
   * recorded a $108.25 payment as $100.
   *
   * `ctx`: `{ today, settings }`. `settings` is what says the tax mode.
   *
   * Returns `{ notices, effects }` in the shape the status rules use, so a host
   * that already performs those effects performs these without learning
   * anything new.
   */
  function paymentRule(order, payment, ctx) {
    let p = payment || {};
    let excess = 0;        // kept as owed back (keepExcessAsOwedBack), written after every refusal has passed
    let excessKey = '';
    let excessTotal = 0;   // the box's figure it was kept from (a repeat is the same key AND the same total)
    let appliedFromKept = false;
    const c = ctx || {};
    const billed = grossOf(order, c);

    // ── NOT ON A VOIDED OR CREDITED INVOICE (Mac lane via Dev Hub, Dec 3) ─────
    //
    // statusOf already reads one as 'voided'; a payment typed against it was
    // still recorded, so a reversed invoice could read as paid again. Refused,
    // with nothing changed — EXCEPT money already RECEIVED (`ctx.received`: a
    // portal or BNPL payment the customer has made). That is never dropped: it
    // is recorded, and the job is flagged `paidAfterVoid` with a notice
    // (`inv.paid_after_void`) so the shop refunds or re-invoices it.
    const voided = !!order && statusOf(order, c) === 'voided';
    if (voided && c.received !== true) {
      return {
        refused: 'voided',
        notices: [{ type: 'refused', key: 'inv.already_voided' }],
        effects: [{ type: 'toast_refused', key: 'inv.already_voided' }],
      };
    }
    const paidBefore = numberOf(order && order.paidAmount);
    const paidAtBefore = order ? order.paidAt : null;   // the day the money ALREADY held was paid

    // ── NOT BELOW WHAT A PAYMENT PLAN RECORDED ─────────────────────────────
    //
    // A plan's rows paid by their own recorded payment (recorded, not merely
    // covered) are money received, on top of the cash the job held when the
    // plan was made (instalmentBase). A total below the two would leave money
    // owed that no row asks for, the row still saying "paid" (money review,
    // Nov 18). Refused, as clearPayment refuses: nothing is changed; the
    // payment is corrected where the plan's rows are.
    const rows = Array.isArray(order && order.instalments) ? order.instalments : [];
    // The plan's floor, kept for the take-back below (null when the job has no plan).
    let planFloor = null;
    const planRefusal = (floor) => ({
      refused: 'plan_recorded',
      floor,
      notices: [{ type: 'refused', key: 'pay.plan_recorded' }],
      effects: [{ type: 'toast_refused', key: 'pay.plan_recorded' }],
    });
    if (order && typeof order.instalmentBase === 'number' && rows.length) {
      // At the job's currency's digits (#3138 review: a fils plan's floor was cut to the cent).
      const fUnit = Math.pow(10, minorDigitsOf(order, c));
      const floor = Math.round((baseOf(order) + rows
        .filter((r) => r && r.paid && r.recorded === true && r.covered !== true)
        // What each row actually took (#3233 review: a row collected short holds `taken`, not its
        // figure); a row from before `taken` reads its amount, as it always did.
        .reduce((sum, r) => sum + rowTakenOf(r), 0)) * fUnit) / fUnit;
      planFloor = { floor, half: 0.5 / fUnit };
      if (numberOf(p.amount) < floor - planFloor.half) return planRefusal(floor);
    }

    // MONEY ALREADY PAID IS NEVER DROPPED IN SILENCE (#3109): the hand-typed sheet's save that the cap
    // would cut below what it means to record is REFUSED, nothing changed (paidAboveBill, the one rule
    // the sheet also warns with before Save). Checked before anything below can change the job.
    if (c.refuseOverCap === true) {
      const cut = paidAboveBill(order, p.amount, c);
      // ASKED, not refused (item 80, Turki's decision B, Dec 8), when the host has the sheet for it
      // (`ctx.askOverCap`): "Refund now" or "Keep as owed back", answered by resolvePaidAboveBill. Nothing
      // changes here. A host without that sheet (the Mac and the iPhone until theirs ship) keeps getting
      // the refusal below. A payment plan's recorded rows stay a plain refusal: they are records of their own.
      if (cut && c.askOverCap === true && !cut.plan) {
        // A figure between what is owed and the kept total is refused below_kept whatever the answer
        // (resolvePaidAboveBill's own rule): refused HERE, before the question, so the shop is never asked
        // something its answer cannot settle (#3150 follow-up). Nothing changed.
        if (c.overpaidWrites === true && c.keepExcessAsOwedBack !== true) {
          const halfK = 0.5 / Math.pow(10, minorDigitsOf(order, c));
          const keptK = milli(overpaidReceipts(order).reduce((sum, x) => sum + numberOf(x && x.amount), 0));
          const capK = manualCap(order, c).cap;
          const TK = Math.max(0, numberOf(p.amount));
          if (TK > capK + halfK && TK < capK + keptK - halfK) {
            return { refused: 'below_kept', cap: capK, kept: keptK,
              notices: [{ type: 'refused', key: 'pay.below_kept_head', cap: capK, kept: keptK }], effects: [] };
          }
        }
        return Object.assign({ ask: 'paid_above_bill' }, cut, {
          notices: [Object.assign({ type: 'ask', key: 'pay.price_below_paid' }, cut)],
          effects: [],
        });
      }
      if (cut) {
        return Object.assign({ refused: 'paid_above_bill' }, cut, {
          notices: [Object.assign({ type: 'refused', key: cut.plan ? 'pay.paid_above_bill_plan' : 'pay.paid_above_bill' }, cut)],
          effects: [],
        });
      }
    }

    // TYPED BY HAND above what is owed (`ctx.refuseOverCap`, the Record payment sheet): REFUSED, not
    // clamped (Dev Hub, Dec 5). The cap dropped the rest silently; a figure typed above the bill is
    // usually a slip, and money really paid above it is recorded as the bill and then refunded or
    // carried. Money RECEIVED (a portal or BNPL payment) is never refused: its excess is OVERPAID.
    if (c.refuseOverCap === true && !voided && c.received !== true) {
      // OWED NOW, the one figure the portal's room uses too (#3055 review): the bill less credit notes,
      // gift cards and carries (cashDueRaw), never the bill alone, or a gift card's share is recorded as cash.
      // Only an INCREASE beyond what is owed now is refused (#3055 re-review): a job paid 1150 and then
      // credit-noted 100 can still re-save its own sheet (or lower it); typing 1200 is refused.
      const { owedNow, cap } = manualCap(order, c);
      if (c.overpaidWrites !== true) {
        // Without overpaid money (the Mac until its port): exactly the rule before keep-excess.
        if (numberOf(p.amount) - paidBefore > owedNow + 0.0005) {
          return { refused: 'over_owed', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
        }
      } else {
        // ── THE BOX IS WHAT THE CUSTOMER PAID IN ALL (keep-excess, Dev Hub Dec 7 + its money review) ──
        //
        // `kept` is every overpaid receipt on the job (the sheet's `manual:` ones and a portal's), deduped:
        // the sheet opens at paid + kept. Against the typed total T, to the currency's minor unit:
        //   T above cap + kept    → the NEW excess: kept as owed back with ctx.keepExcessAsOwedBack (under
        //                            a `manual:` key), refused without it (over_owed);
        //   T equal to cap + kept → nothing new above the bill: the cap is recorded if it moved (a price
        //                            raised since), and nothing at all happens if it did not;
        //   T between the two     → refused (below_kept): the kept money is taken back only by lowering to
        //                            the cap or below, never halfway;
        //   T at the cap or below → the sheet's OWN kept money (`manual:`) is taken back with it, unless
        //                            part of it was refunded or carried (owed_back_moved; without the book it
        //                            cannot tell, so it refuses). A portal's receipts are the portal's.
        const digits = minorDigitsOf(order, c);
        const unit = Math.pow(10, digits);
        const half = 0.5 / unit;
        const toUnit = (v) => Math.round(v * unit) / unit;
        const T = numberOf(p.amount);
        const receipts = overpaidReceipts(order);
        const kept = milli(receipts.reduce((sum, r) => sum + numberOf(r.amount), 0));
        const mine = receipts.filter((r) => String(r.key || '').startsWith('manual:'));
        const keptMine = milli(mine.reduce((sum, r) => sum + numberOf(r.amount), 0));
        const portalKept = milli(kept - keptMine);
        // The SAME payment record: date and method unchanged (#3097 re-review N1: a same-total save that
        // corrects the date or method is recorded, never swallowed as a repeat).
        const sameRecord = () => (p.paidAt || c.today || null) === (order.paidAt || null)
          && (p.method || null) === (order.paymentMethod || null);
        // Only the owed-back money changed: no payment webhook or email, paidAt and method untouched.
        const quiet = (notices, extra) => Object.assign({ notices,
          effects: [{ type: 'save' }, { type: 'render' }, { type: 'accounting' }, { type: 'republish_portal' }] }, extra || {});
        const owedNow2 = () => (bookHas(order, c) ? owedBackOf(order, c.orders, c) : -1);
        const moved = () => ({ refused: 'owed_back_moved', notices: [{ type: 'refused', key: 'pay.clear_owed_back_moved' }],
          effects: [{ type: 'toast_refused', key: 'pay.clear_owed_back_moved' }] });
        // ── THE DELTA RULE (money fuzz r1, Dev Hub Dec 9) ─────────────────────────────────────────────
        //
        // A sheet that says what it OPENED at (`payment.opening`: what is HELD, paid + kept less what was
        // refunded of it) is read by its CHANGE, never by the figure alone. Reading the figure counted kept money
        // twice after a price raise, and lowered paid when the box mixed paid with a portal's money.
        //   no change   nothing, unless the date or method changed (an untouched save is a no-op);
        //   more (d)    a new payment of d: paid up to the cap, the rest kept as owed back under the
        //               sheet's own key (keepExcessAsOwedBack), refused without it (over_owed);
        //   less (d)    a take-back: the sheet's own kept money first, then paid; never below the kept
        //               money that is not the sheet's own (below_kept).
        // Without `opening` (the Mac's sheet, the LAN, older callers) the figure rule below, unchanged.
        let handled = false;
        // An opening that is not a number is a caller's mistake: refused, never read as the figure rule
        // (#3187 review 2).
        if (p.opening !== undefined && p.opening !== null && !(typeof p.opening === 'number' && Number.isFinite(p.opening))) {
          return { refused: 'bad_opening', notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
        }
        if (typeof p.opening === 'number' && Number.isFinite(p.opening)) {
          handled = true;
          // The change, what it pays and what is above the bill: `paymentDelta`, the one reading the
          // desktop sheet and the Mac's preflight make of a figure before Save (#3304 review, Dec 13).
          const reading = paymentDelta({ typed: T, opening: p.opening, paidBefore, cap, digits });
          const { delta, toGrid } = reading;
          if (Math.abs(delta) < half) {
            if (sameRecord()) return { notices: [], effects: [], overpaid: 0, repeat: true };
            p = Object.assign({}, p, { amount: paidBefore });   // only the date or method
          } else if (delta > 0) {
            const { toPaid, extra } = reading;
            if (extra >= half) {
              if (c.keepExcessAsOwedBack !== true) {
                return { refused: 'over_owed', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
              }
              const key = p.key == null ? '' : String(p.key);
              if (!key.startsWith('manual:')) return { refused: 'no_key', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
              const same = receipts.find((r) => String(r.key) === key);
              if (same) {
                if (typeof same.total === 'number' && Math.abs(same.total - T) < half) return { notices: [], effects: [], overpaid: 0, repeat: true };
                return { refused: 'key_reused', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
              }
              if (keyHeld(order, key)) return { refused: 'key_reused', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
              excess = extra; excessKey = key; excessTotal = T;
              if (toPaid < half) {
                addOverpaid(order, { key: excessKey, at: p.paidAt || c.today || null, amount: excess, method: p.method || null, total: excessTotal });
                return quiet([{ type: 'kept_owed_back', key: 'pay.kept_owed_back', amount: excess }], { overpaid: excess });
              }
            }
            p = Object.assign({}, p, { amount: toGrid(paidBefore + toPaid) });
          } else {
            const take = -delta;
            // Only kept money STILL HELD can be taken back: a refunded receipt is already the customer's.
            const keptMineHeld = Math.min(keptMine, Math.max(0, milli(kept - overpaidRefunded(order))));
            if (take > toGrid(keptMineHeld + paidBefore) + half) {
              return { refused: 'below_kept', cap, kept, keptMine,
                notices: [{ type: 'refused', key: 'pay.below_kept_head', cap, kept }], effects: [] };
            }
            const fromMine = Math.min(take, keptMineHeld);
            const fromPaid = Math.min(paidBefore, toGrid(take - fromMine));
            // The plan's floor against the PAID this leaves, not the typed box (paid + kept): the take-back
            // lowers paid, and a row still saying "paid" for money the job no longer holds is what the floor
            // exists to stop (money fuzz p3, Dec 9; a regression from #3187). Refused before anything changes.
            if (planFloor && toGrid(paidBefore - fromPaid) < planFloor.floor - planFloor.half) return planRefusal(planFloor.floor);
            if (fromMine >= half) {
              if (owedNow2() + half < fromMine) return moved();
              shrinkManual(order, milli(keptMine - fromMine), correctionDay(c), 'taken_back');
              if (fromPaid < half && sameRecord()) return quiet([{ type: 'taken_back', key: 'pay.taken_back', amount: fromMine }], { takenBack: fromMine });
            }
            p = Object.assign({}, p, { amount: toGrid(paidBefore - fromPaid) });
          }
        }
        if (!handled && T > cap + half) {
          const more = toUnit(T - cap - kept);
          if (more <= -half) {
            // Below the kept total. After a RAISE (paid is short of a cap that moved up, N4) the kept money
            // SHRINKS to what is now above the bill: 50 kept, price 1150 → 1300, 1320 typed → 20 kept.
            // Otherwise refused, never halfway (below_kept). A portal's receipts never shrink here.
            const newMine = toUnit(T - cap - portalKept);
            if (paidBefore < cap - half && newMine > -half && keptMine > 0) {
              const give = milli(keptMine - Math.max(0, newMine));
              if (owedNow2() + half < give) return moved();
              shrinkManual(order, Math.max(0, newMine), correctionDay(c));
              // The rise paid from kept money is booked the day it is made, beside the shrink's reversal,
              // so the two net to "no cash moved" on one day (#3108 phase 2).
              appliedFromKept = true;
              p = Object.assign({}, p, { amount: cap });
            } else {
              return { refused: 'below_kept', cap, kept, keptMine,
                notices: [{ type: 'refused', key: 'pay.below_kept_head', cap, kept }], effects: [] };
            }
          } else if (more < half) {
            // The same total. Nothing new is kept; a cap that moved since (a price raised) is recorded,
            // and so is a corrected date or method.
            if (Math.abs(paidBefore - cap) < half && sameRecord()) return { notices: [], effects: [], overpaid: 0, repeat: true };
            p = Object.assign({}, p, { amount: cap });
          } else {
            if (c.keepExcessAsOwedBack !== true) {
              return { refused: 'over_owed', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
            }
            const key = p.key == null ? '' : String(p.key);
            if (!key.startsWith('manual:')) return { refused: 'no_key', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
            const same = receipts.find((r) => String(r.key) === key);
            // A key whose receipt was fully reversed (Clear payment, a take-back) still holds that receipt,
            // its day and `gross` (#3108): a new receipt cannot be written under it, so the WHOLE save is
            // refused, never saved without the money it means to keep (#3171 review 2).
            if (!same && keyHeld(order, key)) {
              return { refused: 'key_reused', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
            }
            if (same) {
              if (typeof same.total === 'number' && Math.abs(same.total - T) < half) {
                return { notices: [], effects: [], overpaid: 0, repeat: true };   // the same save again
              }
              // The same key for ANOTHER figure (N2): refused, nothing changed, nothing sent. The sheet keys
              // each figure on its own, so only a caller reusing a key reaches this.
              return { refused: 'key_reused', cap, notices: [{ type: 'refused', key: 'pay.over_owed', cap }], effects: [] };
            }
            excess = more; excessKey = key; excessTotal = T;
            p = Object.assign({}, p, { amount: cap });
            // Paid already stood at the cap: only the owed-back money is new.
            if (Math.abs(paidBefore - cap) < half) {
              addOverpaid(order, { key: excessKey, at: p.paidAt || c.today || null, amount: excess, method: p.method || null, total: excessTotal });
              return quiet([{ type: 'kept_owed_back', key: 'pay.kept_owed_back', amount: excess }], { overpaid: excess });
            }
          }
        } else if (!handled) {
          // At the cap or below: recorded to the currency's unit and never above the cap (N3: 800.004 on
          // a cap of 800 is 800). The sheet's own kept money goes with it.
          const amt = Math.min(toUnit(T), cap);
          if (keptMine > 0) {
            if (owedNow2() + half < keptMine) return moved();
            takeBackManual(order, 'taken_back', correctionDay(c));
            // Kept money moving onto paid is booked the day it moves, never on the old paidAt (r1 review).
            if (amt > paidBefore + half) appliedFromKept = true;
            // Paid does not move (lowered exactly to it) and the record is the same: only the owed-back
            // money changed (N6).
            if (Math.abs(amt - paidBefore) < half && sameRecord()) return quiet([{ type: 'taken_back', key: 'pay.taken_back', amount: keptMine }], { takenBack: keptMine });
          }
          p = Object.assign({}, p, { amount: amt });
        }
      }
    }

    // Money RECEIVED on a voided or credited invoice is never capped at the bill (#2960 read,
    // HIGH 2): 400 of 500 paid, then 300 online, is 700 in, and all 300 is owed back.
    // Capped at the bill less what a carry already covers (#2981 second read): 500 billed with 200
    // carried takes 300 in cash at most, so recording "500" cannot squeeze the carry out.
    const carriedHere = voided ? 0 : carriedInOf(order, c);
    order.paidAmount = (voided && c.received === true)
      ? Math.max(0, numberOf(p.amount))
      : Math.min(Math.max(0, numberOf(p.amount)), Math.max(0, billed - carriedHere));
    // JUDGED AGAINST THE GROSS, and said so on the record. An order settled
    // before this rule had its payment capped at the price, and is
    // grandfathered as settled (`KhaytOrderMoney.settledBeforeTaxOnTop`); one
    // recorded from now on carries this stamp and never is.
    order.paidGross = true;
    order.paymentMethod = p.method || null;
    order.paidAt = p.paidAt || c.today || null;
    if (!voided) {
      logPaymentChange(order, paidBefore, order.paidAmount, order.paidAt, order.paymentMethod, paidAtBefore,
        { correctionAt: correctionDay(c), at: appliedFromKept ? correctionDay(c) : null, why: order.paidAmount < paidBefore ? 'lowered' : null });
    }
    // The excess, after the payment itself is recorded. `false` from addOverpaid is the same save again.
    const overpaidAdded = excess > 0
      ? (addOverpaid(order, { key: excessKey, at: order.paidAt, amount: excess, method: order.paymentMethod, total: excessTotal }) ? excess : 0)
      : 0;
    // Derived, never taken from the caller: a stored status that disagrees with
    // the arithmetic is how an order sits in receivables after it was settled.
    order.paymentStatus = statusOf(order, c);

    const effects = [
      { type: 'save' },
      { type: 'render' },
      { type: 'toast_saved' },
      { type: 'webhook', event: 'payment_received' },
    ];
    if (order.paymentStatus === 'paid') effects.push({ type: 'order_webhook', event: 'paid' });
    if (order.paidAmount > 0) effects.push({ type: 'email', status: 'payment_received' });
    effects.push({ type: 'accounting' });
    // The customer's portal page (and the `due` the cloud matches a payment against) shows what is owed: republish it.
    effects.push({ type: 'republish_portal' });

    const notices = [];
    if (voided) {
      // Received after the invoice was voided or credited: kept, and said.
      // ONE DATED ENTRY PER RECEIPT, everything else kept (#2960 second read, HIGH): rebuilding
      // the record dropped the refunds recorded against it and moved its date, so 300 in, 300
      // refunded, then 100 more read as 400 owed back. `amount` is the receipts' sum; `at` stays
      // the first receipt's day; a record from before receipts is read as its one receipt.
      const added = Math.round((numberOf(order.paidAmount) - paidBefore) * 100) / 100;
      const prev = order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? order.paidAfterVoid : {};
      const had = Array.isArray(prev.receipts) ? prev.receipts
        : (numberOf(prev.amount) > 0 ? [{ at: prev.at || null, amount: numberOf(prev.amount) }] : []);
      const receipts = had.concat([{ at: order.paidAt || null, amount: added }]);
      order.paidAfterVoid = Object.assign({}, prev, {
        receipts,
        amount: Math.round(receipts.reduce((s, r) => s + numberOf(r && r.amount), 0) * 100) / 100,
        at: prev.at || order.paidAt || null,
      });
      notices.push({ type: 'paid_after_void', key: 'inv.paid_after_void' });
    }
    if (overpaidAdded > 0) notices.push({ type: 'kept_owed_back', key: 'pay.kept_owed_back', amount: overpaidAdded });
    return excess > 0 ? { notices, effects, overpaid: overpaidAdded } : { notices, effects };
  }

  function recordPayment(order, payment, ctx) {
    const before = order ? numberOf(order.paidAmount) : 0;
    const waited = !!order && order.status === 'quote' && (storePaidWaits(order) || storeAsksFirst(order) === 'partly_paid');
    const r = paymentRule(order, payment, ctx);
    if (!order || !r || r.refused || r.ask) return r;
    // Money on the job answers "paid at the store, amount unknown", and a figure somebody typed is no
    // longer the one worked out from the store's lines.
    if (numberOf(order.paidAmount) > 0) { for (const k of STORE_MARKS) delete order[k]; }
    if (numberOf(order.paidAmount) !== before) delete order.storePaidFrom;
    return waited && order.paymentStatus === 'paid' ? filedAsJob(order, r, ctx || {}) : r;
  }
  const STORE_MARKS = ['storePaidUnknown', 'storePaidReserved', 'storePaymentState', 'storePaidAt'];

  /**
   * A STORE ORDER THAT WAITED FOR ITS PAYMENT IS SETTLED (Dev Hub Dec 24): bought, so the quote is a job, on
   * every road that records a payment. Only one that waited (paid or reserved at the store, or partly paid
   * there), and only paid in full; money on an ordinary quote is a deposit, never a yes. `filed: true`, and a
   * `number` effect before anything goes out: the host gives the invoice number first.
   */
  function filedAsJob(order, r, c) {
    const J = global.KhaytStoreOrderJob || (typeof require === 'function' ? require('./store-order-job.js') : null);
    const at = new Date(c.now == null ? Date.now() : c.now);
    if (!J || !J.fileAsJob(order, at.toISOString(), c.today || localDay(at), c.computer)) return r;
    const effects = (r.effects || []).slice();
    const i = effects.findIndex((e) => !['save', 'render'].includes(e.type) && !/^toast/.test(e.type));
    effects.splice(i < 0 ? effects.length : i, 0, { type: 'number' });
    return Object.assign(r, { effects, filed: true });
  }
  const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  /** The day to record for what was paid at the store: the store's own, else the day the order came in. */
  function storePaidDay(order, ctx) {
    const W = global.KhaytWebstoreOrder || (typeof require === 'function' ? require('./webstore-order.js') : null);
    const today = (ctx || {}).today || null;
    // Reserved money is collected later, and a part payment's rest too: neither on the day of the order.
    if (!W || !storePaidWaits(order) || order.storePaidReserved === true) return today;
    return W.dayPaid(order.storePaidAt, order.intakeAt, ctx);
  }

  // ── PAID AT THE STORE, AMOUNT UNKNOWN (`storePaidUnknown`, Dev Hub Dec 24) ───
  //
  // A store order said "paid" and not how much, or that the money is held on the card and not collected
  // (`storePaidReserved` beside it): KhaytWebstoreOrder.storePayment. Until a payment is
  // recorded or the shop says it wasn't paid, no payment link and no reminder ask for the money.

  const STORE_STATES = Object.freeze(['partly_paid', 'partly_refunded', 'refunded', 'cancelled', 'unknown']);

  /**
   * What a store order says of its payment, written on the job made from it: recorded, flagged, or left
   * alone (KhaytWebstoreOrder.storePayment decides). For a new import only, once the job has its price.
   * Answers { action, effects }; the host saves, then runs the effects.
   */
  function applyStorePayment(order, payload, ctx) {
    const W = global.KhaytWebstoreOrder || (typeof require === 'function' ? require('./webstore-order.js') : null);
    const c = ctx || {};
    const said = W && order ? W.storePayment(payload, order, c) : { action: 'none' };
    if (said.action === 'record') {
      const r = recordPayment(order, { amount: said.amount, method: 'other', paidAt: W.dayPaid(W.paidAtOf(payload), order.intakeAt, c) }, c);
      if (r && !r.refused && !r.ask && numberOf(order.paidAmount) > 0) {
        if (said.from === 'lines') order.storePaidFrom = 'lines';
        return { action: 'record', effects: r.effects || [] };
      }
      // Paid, and it can't be written: asked, never dropped.
      order.storePaidUnknown = true;
      if (W.paidAtOf(payload)) order.storePaidAt = W.paidAtOf(payload);
      return { action: 'flag', effects: [] };
    }
    if (said.action === 'flag') {
      order.storePaidUnknown = true;
      if (said.reason === 'reserved') order.storePaidReserved = true;
      else if (W.paidAtOf(payload)) order.storePaidAt = W.paidAtOf(payload);
    }
    // Partly paid, refunded, cancelled, or a state we don't know: what is still owed only the store knows.
    const state = W && order && W.platformOf(payload) ? W.storeState(payload) : '';
    if (state) order.storePaymentState = state;
    return { action: said.action, effects: [] };
  }

  /**
   * THE STATE THE STORE GAVE (`storePaymentState`, Dev Hub Dec 24), while it still matters, else ''. It ends
   * once a payment is recorded on the job (recordPayment). A state this Khayt doesn't know is 'unknown'.
   */
  function storeAsksFirst(order) {
    if (!order || !order.storePaymentState || numberOf(order.paidAmount) > 0
      || order.voidedAt || order.creditedAt || ['cancelled', 'split'].includes(order.status)) return '';
    return STORE_STATES.includes(order.storePaymentState) ? order.storePaymentState : 'unknown';
  }

  /**
   * MAY THIS ASK THE CUSTOMER FOR MONEY? One answer for every app:
   *
   *   { answer: 'allow' | 'ask' | 'refuse', key, state }
   *
   * `state`: 'paid' (at the store, amount unknown), 'reserved', or a storeAsksFirst state; '' when allowed.
   * `key`: the sentence to show; '' when allowed. An 'ask' sentence takes {amount}, what the paper, link or
   * message asks for, and goes on with `store.ask_go`.
   *
   * `act`:
   *   'pay_link' 'reminder' 'webhook'   made by hand (a webhook only when it carries an amount)
   *   'invoice'                          an invoice, proforma or quote given out: printed, PDF, shared
   *   'auto'                             whatever goes out by itself: a reminder, the customer's page
   *   'follow_up' 'auto_follow_up'       "your quote is waiting", by hand and by itself
   *   'statement'                        'refuse' = the job stands there with `key` as words, no amounts
   *
   * test/fixtures/store-payment-vectors.json (`asks`).
   */
  function storePaymentAnswer(order, act) {
    const waits = storePaidWaits(order);
    const state = waits ? (order.storePaidReserved === true ? 'reserved' : 'paid') : storeAsksFirst(order);
    const say = (answer, key) => ({ answer, key, state });
    if (!state) {
      // A quote the store recorded as paid is not waiting for the customer.
      const paid = ['follow_up', 'auto_follow_up'].includes(act) && order && order.paymentStatus === 'paid' && numberOf(order.paidAmount) > 0;
      return paid ? say('refuse', 'store.follow_up_paid') : say('allow', '');
    }
    const words = waits ? (state === 'reserved' ? 'pay.store_reserved' : 'pay.store_unknown') : 'pay.store_state_' + state;
    if (['auto', 'auto_follow_up', 'statement'].includes(act)) return say('refuse', words);
    if (act === 'invoice' && state === 'paid') return say('refuse', 'store.invoice_first');
    if (act === 'follow_up' && ['partly_refunded', 'refunded', 'cancelled'].includes(state)) return say('refuse', 'store.follow_up_gone');
    if (waits && act !== 'invoice') return say('refuse', state === 'reserved' ? 'store.reserved_hint' : 'store.paid_hint');
    return say('ask', 'store.ask_' + state);
  }

  /** Is this job still waiting for that answer? */
  function storePaidWaits(order) {
    return !!order && order.storePaidUnknown === true && !(numberOf(order.paidAmount) > 0)
      && !order.voidedAt && !order.creditedAt && !['cancelled', 'split'].includes(order.status);
  }

  /**
   * What the app offers to record as paid: all that is owed, once the job has a price; else null. Never
   * recorded by itself. The host records it with recordPayment (method "other", today).
   */
  function storePaidOffer(order, ctx) {
    if (!storePaidWaits(order)) return null;
    const F = global.KhaytPartFromPrintFile || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    if (F && F.priceNeeded(order)) return null;
    const { cap } = manualCap(order, ctx || {});
    return cap > 0 ? cap : null;
  }

  /**
   * The shop says the order wasn't paid at the store: the job is an ordinary unpaid one. For every state the
   * store gave, refunded and cancelled too (Dev Hub Dec 24), or such a job could never be settled here. The
   * host lets only the owner say it, never says it by itself, and asks first with storeNotPaidWords.
   */
  function storeNotPaid(order) {
    if (!storePaidWaits(order) && !storeAsksFirst(order)) return { ok: false, effects: [] };
    for (const k of STORE_MARKS) delete order[k];
    return { ok: true, effects: [{ type: 'save' }, { type: 'render' }, { type: 'republish_portal' }] };
  }

  /** The question before it, as keys: what the store said, then what follows from "it wasn't paid". */
  function storeNotPaidWords(order) {
    if (storePaidWaits(order)) return ['store.paid_not_body'];
    const state = storeAsksFirst(order);
    return state ? ['store.not_paid_' + state, 'store.not_paid_again'] : [];
  }

  /**
   * Undo a payment: the money was never received, or was recorded against the
   * wrong job.
   *
   * `unpaid` outright rather than derived, because a gift card or a credit note
   * still on the order would otherwise make "clear the payment" leave it
   * reading as paid — and somebody clearing a payment means the order is owed.
   */
  function clearPayment(order, ctx) {
    // ── NOT ON A VOIDED OR CREDITED INVOICE (Dev Hub, Dec 4) ───────────────
    //
    // Money it received is owed back to the customer (owedBackOf). It leaves only through a
    // refund the shop records: clearing it would make owed back depend on which record the job
    // has (paidAtVoid, or an older paidAmount-based one), and would hide money that came in.
    if (order && (order.voidedAt || order.creditedAt)) {
      return {
        refused: 'voided',
        notices: [{ type: 'refused', key: 'pay.clear_voided' }],
        effects: [{ type: 'toast_refused', key: 'pay.clear_voided' }],
      };
    }
    // ── NOT WHILE A PAYMENT PLAN SAYS MONEY WAS COLLECTED ──────────────────
    //
    // A plan's collected rows are records of money received, each with its own
    // date, and `KhaytPaymentPlan.collectionTotals` rebuilds `paidAmount` from
    // them (`instalmentBase + collected`) on the next collection. Zeroing the
    // figure under them did not clear anything: the cleared money came back
    // the next time a row was ticked. Unticking the rows here instead would
    // erase that history from a button that says nothing about it, so the
    // move is refused and the shop clears the plan's rows itself, where it can
    // see which of them were really collected. Nothing is changed.
    const rows = Array.isArray(order && order.instalments) ? order.instalments : [];
    if (rows.some((r) => r && (r.paid || r.paidAt))) {
      return {
        refused: 'plan_collected',
        notices: [{ type: 'refused', key: 'pay.clear_plan_first' }],
        effects: [{ type: 'toast_refused', key: 'pay.clear_plan_first' }],
      };
    }
    // ── THE EXCESS THE SHEET KEPT AS OWED BACK GOES WITH IT (Dec 7) ─────────
    //
    // "Never received" includes what was kept above the bill (`manual:` overpaid receipts). Already
    // refunded or CARRIED, it cannot simply vanish: refused, nothing changed, the refund or carry is
    // undone first (the portal undo's rule). It takes the book to see a carry, so without the book it
    // refuses (money review: a Mac clear without ctx deleted a carried excess, money created on the job
    // it was carried to). Portal receipts are not this payment and stay.
    const mine = overpaidReceipts(order).filter((r) => String(r.key || '').startsWith('manual:'));
    if (mine.length) {
      const c = ctx || {};
      const keptMine = milli(mine.reduce((sum, r) => sum + numberOf(r.amount), 0));
      const half = 0.5 / Math.pow(10, minorDigitsOf(order, c));
      const owed = bookHas(order, c) ? owedBackOf(order, c.orders, c) : -1;
      if (owed + half < keptMine) {
        return {
          refused: 'owed_back_moved',
          notices: [{ type: 'refused', key: 'pay.clear_owed_back_moved' }],
          effects: [{ type: 'toast_refused', key: 'pay.clear_owed_back_moved' }],
        };
      }
      takeBackManual(order, 'cleared', correctionDay(ctx));
    }
    // "Never received, or on the wrong job": a DATED REVERSAL (#3108 phase 2), on the day it is cleared.
    // The log was emptied, so the payment's row left a period that may have been exported already;
    // now the payment keeps its day and the clearing is its own entry.
    const clearedFrom = numberOf(order.paidAmount);
    if (clearedFrom > 0) {
      logPaymentChange(order, clearedFrom, 0, correctionDay(ctx), null, order.paidAt, { correctionAt: correctionDay(ctx), why: 'cleared' });
    }
    order.paidAmount = 0;
    order.paidGross = true;
    order.paymentMethod = null;
    order.paidAt = null;
    order.paymentStatus = 'unpaid';
    delete order.storePaidFrom;
    // The plan's base is the cash the order held when the plan was made. That
    // is the cash being cleared, so it is cleared too — or the next collection
    // adds it back (`instalmentBase + collected`).
    if (order.instalmentBase != null) order.instalmentBase = 0;
    return {
      notices: [],
      // The customer's portal page (and the `due` the cloud matches a payment against) shows what is owed: republish it.
      effects: [{ type: 'save' }, { type: 'render' }, { type: 'toast_cleared' }, { type: 'republish_portal' }],
    };
  }

  /**
   * What this move would reach outside the shop's own book.
   *
   * The same promise `lib/order-status.js` makes for a status change, for the
   * events a payment fires. The conditions are the renderer's own — see the
   * table in `outboundFor` there; a guard that changes in integrations.js and
   * not here turns this from a promise into a guess.
   */
  function outboundFor(order, ctx) {
    const c = ctx || {};
    const settings = c.settings || {};
    const clients = Array.isArray(c.clients) ? c.clients : [];
    const out = [];

    if ((settings.webhooks || {}).enabled) out.push({ channel: 'webhooks', why: 'enabled' });

    const events = settings.eventWebhooks || {};
    if (events.enabled && /^https:\/\//i.test(events.url || '') &&
        !(events.events && events.events.paid === false)) {
      out.push({ channel: 'event_webhook', why: 'enabled' });
    }

    const email = settings.emailConfig || {};
    const triggers = Array.isArray(email.triggers) ? email.triggers : [];
    if (email.provider && email.provider !== 'none' &&
        triggers.indexOf('payment_received') !== -1 && order && order.clientId) {
      const client = clients.find(x => x && x.id === order.clientId);
      // WITH THE PROVIDER. `order-status.js` has always carried `via` on its
      // email reach, and this did not — so a host that can carry SOME email
      // providers and not others had no way to ask which one this is. The Mac
      // posts to SendGrid and Mailgun and has no SMTP client, so without this
      // it had to treat every email reach as one it could not carry, and
      // refused to record a payment it could in fact have announced.
      if (client && client.email) {
        out.push({ channel: 'email', why: 'payment_received', via: email.provider });
      }
    }

    return out;
  }

  // ── MONEY AFTER A VOID: OWED BACK, REFUNDED, CARRIED (#2981 redesign, Dev Hub, Dec 4) ──────
  //
  // A CARRY is ONE fact on ONE job: the NEW job's `carriedFrom = { jobId, amount, currency, id, at }`.
  // The voided job is never written by it. What the voided job still owes back is DERIVED:
  //   receipts after the void − refunds recorded − the carries LIVE jobs point at it.
  // A carry is live while its job is in the book, is not voided, credited, a quote or cancelled,
  // and is in the voided job's currency. So voiding or deleting the new job gives the money back
  // to "owed back" by itself, and a sync that keeps whole jobs can never leave half a transfer.
  //
  // Two computers carrying the same money (or a carry here and a refund there) can point more at a
  // job than it had owed back. That is never hidden: carryExcessOf says how much, every screen that
  // shows the voided job says "Carried more than was owed back", and carriesToUndo names the newest
  // carries (by at, then id) whose removal brings it back within the limit.

  const moneyOf = () => global.KhaytOrderMoney;
  /** lib/order-money.js underHalfUnit (the one test), the same rule when that module is not loaded. */
  const underHalf = (amount, digits) => {
    const M = moneyOf();
    if (M && typeof M.underHalfUnit === 'function') return M.underHalfUnit(amount, digits);
    const d = Number.isInteger(digits) && digits >= 0 ? digits : 2;
    const grid = Math.pow(10, Math.max(3, d + 1));
    return Math.round((+amount || 0) * grid) < 0.5 * grid / Math.pow(10, d);
  };
  const currencyOf = (o, ctx) => {
    const M = moneyOf();
    return M && typeof M.orderCurrency === 'function' ? M.orderCurrency(o, ctx) : (o && o.currency) || null;
  };
  const cents = (n) => Math.round(numberOf(n) * 100) / 100;
  /** Money to the fils: three decimals hold every currency's minor unit (KWD 3, SAR 2, JPY 0). */
  const milli = (n) => Math.round((+n || 0) * 1000) / 1000;
  const needBook = (orders) => {
    if (!Array.isArray(orders)) throw new TypeError('owed back needs the book: pass every job (orders)');
  };

  // ── THE PAYMENT LOG (Dev Hub, Dec 3: statements for a date range) ───────
  //
  // `paidAmount` is one running total and `paidAt` only the LATEST day, so a job paid 100 in
  // January and 100 in March could not say January's. `order.paymentLog` keeps each change:
  // `{ at, amount, method }`, an amount below 0 when a total was corrected down. On a job that
  // already held money from before the log (or from a path that does not log), that money is
  // written first as ONE entry, `combined: true`, on the last day known for it.
  //
  // It is a RECORD, never the money: many paths still set `paidAmount` directly (a split, an
  // edit that lowers the bill, a portal payment taken back, the deposit check). So a reader uses
  // the log only while it ADDS UP to `paidAmount` (`paymentLogFor`); otherwise it reads the job
  // as one combined payment, as before. A wrong date is never printed; at worst a combined one.

  // The shop's own day: a value with a time is converted, not cut at UTC's (#2980 read).
  const dayOnly = (v) => {
    if (v == null || v === '') return null;
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    if (isNaN(d.getTime())) return s.slice(0, 10);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  // PAYMENTS AS DATED FACTS (#3108 phase 2, #54): the journal and the cash flow book each entry on its
  // own day, so an entry is never re-dated. A LOWERING (a payment cleared, taken back, cut with the
  // price) is dated the day it is MADE (`opts.correctionAt`), never the payment's own day: lowering a
  // November payment in December writes December, so an exported November is never restated. Every
  // amount to the fils (three decimals hold every currency's minor unit).
  function logPaymentChange(order, before, after, at, method, beforeAt, opts) {
    if (!order || typeof order !== 'object') return;
    const o = opts || {};
    const delta = milli(numberOf(after) - numberOf(before));
    if (Math.abs(delta) < 0.0005) return;
    if (!Array.isArray(order.paymentLog)) {
      const was = beforeAt !== undefined ? beforeAt : order.paidAt;
      const first = { at: dayOnly(was) || dayOnly(order.date), amount: milli(numberOf(before)), method: null, combined: true };
      // Money held with no day recorded stays undated in the cash flow (the journal books it on the
      // job's day, as it always did).
      if (!dayOnly(was)) first.noDate = true;
      order.paymentLog = numberOf(before) > 0.0005 ? [first] : [];
    }
    const when = (delta < 0 && o.correctionAt) || o.at || at;
    const entry = { at: dayOnly(when), amount: delta, method: method || null };
    if (o.why) entry.why = String(o.why);
    // A lowering keyed like the receipt it pairs with (settleAboveBill): two devices that settle the same
    // conflict write the same row.
    if (o.key) entry.key = String(o.key);
    order.paymentLog.push(entry);
  }

  /**
   * The job's payments as dated entries, or null when there is no log or it does not add up to
   * what the job holds (`paidAmount`, less money received after a void). Never a guess.
   */
  /**
   * Lower what a job holds to `to` (never raise it), LOGGED as a lowering on the day it is made (#3108
   * phase 2 review 1): the writers that cut paidAmount directly (a price edit's clamp, a portal payment
   * taken back) used to leave the log, so the job fell back to the paidAt rule and restated past days.
   * `why`: 'price_cut' | 'lowered'. MUTATES; returns whether it lowered.
   */
  function lowerPaid(order, to, ctx, why, key) {
    if (!order || typeof order !== 'object') return false;
    const before = numberOf(order.paidAmount);
    const after = Math.max(0, numberOf(to));
    if (!(after < before)) return false;
    order.paidAmount = after;
    if (!(order.voidedAt || order.creditedAt)) {
      const day = correctionDay(ctx);
      logPaymentChange(order, before, after, day, order.paymentMethod, order.paidAt, Object.assign({ correctionAt: day, why: why || 'lowered' }, key ? { key } : {}));
    }
    return true;
  }

  /**
   * Money PAID above what the job is now billed (a credit note, or a cut, took the bill below it) is kept
   * as owed back under `key`: paid is lowered to the bill on the correction day and the difference is an
   * overpaid receipt of that day (lib/invoice-reversal.js creditNote, money fuzz r2). Nothing is lost and
   * no cash moves: the journal books A/R → Customer Credit; the cash flow nets the two in one month.
   * MUTATES; returns the amount kept (0 when paid is within the bill).
   */
  /**
   * A payment plan's floor: the cash the job held when the plan was made (instalmentBase) plus every row
   * paid by its own recorded payment. Paid is never lowered below it (#3213 review 1): a row would still
   * say "paid" for money the job no longer holds. null when the job has no plan.
   */
  function planFloorOf(order, c) {
    const rows = Array.isArray(order && order.instalments) ? order.instalments : [];
    if (!order || typeof order.instalmentBase !== 'number' || !rows.length) return null;
    const unit = Math.pow(10, minorDigitsOf(order, c));
    return Math.round((baseOf(order) + rows
      .filter((r) => r && r.paid && r.recorded === true && r.covered !== true)
      .reduce((sum, r) => sum + rowTakenOf(r), 0)) * unit) / unit;
  }

  // The shop's own settings: more than the numbering counters, and not seen LOST (lib/invoice-reversal.js
  // settingsAreTheShops, #3191). Without them a tax-on-top job's bill reads as its price, and money paid
  // for the tax would read as paid above the bill (#3213 review 2).
  const SETTINGS_COUNTERS = ['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear', 'cnNumNext', 'cnNumYear'];
  function settingsAreTheShops(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
    if (s.settingsLostAt) return false;
    return Object.keys(s).some((k) => !SETTINGS_COUNTERS.includes(k));
  }

  function keepAboveBill(order, ctx, key, why) {
    if (!order || typeof order !== 'object' || order.voidedAt || order.creditedAt) return 0;
    const c = ctx || {};
    // A key already kept is never kept again, and NOTHING is lowered for it: lowering paid and then finding
    // the receipt already there would lose the difference (addOverpaid refuses a repeated key).
    const k = String(key || 'credit');
    // Held by ANY receipt, a fully reversed one (amount 0) included: addOverpaid refuses every held key, so
    // a key read as free here lowered paid and then wrote nothing (the difference left the books).
    if (keyHeld(order, k)) {
      // …and the job is never left above its bill with no question (as settleAboveBill's fallback, for a
      // credit note too): the question is a repeated one, so Keep and Refund use a fresh key.
      const unit0 = Math.pow(10, minorDigitsOf(order, c));
      const above = aboveBillNow(order, c);
      if (!order.aboveBillAsk && above >= 0.5 / unit0) order.aboveBillAsk = { key: k, amount: above, at: correctionDay(c), repeated: true };
      return 0;
    }
    // A carry-in is tendered FIRST, at what was carried (#3191 review 2): the cash is what is kept above
    // the bill. Read at its effective value the carry would shrink to fit the cash, hand the difference
    // back to the voided job, and leave the journal (which books the whole carry) with this job's A/R in
    // credit. With paid lowered here, the effective carry is the whole carry again: one answer everywhere.
    const due0 = cashDueRaw(order, c);
    const carriedIn = carryStands(order) ? milli(numberOf(order.carriedFrom.amount)) : 0;
    const due = Math.max(0, numberOf(due0.gross) - numberOf(due0.credited) - numberOf(due0.giftCard) - carriedIn);
    const paid = numberOf(order.paidAmount);
    const unit = Math.pow(10, minorDigitsOf(order, c));
    // The LOWERING is in whole units of the job's places (half away from zero), and paid less it is what
    // stays paid, so the two add to exactly what came in and the payment log's row is one the journal
    // takes (#3191 review 3: JPY 7705.5 + 3300.5 read as 11007 of 11006; re-review: a paid that already
    // holds a fraction, 11005.5, gave a −3299.5 row that journal-rows rounds and then refuses).
    const gap = paid - due;
    const excess = Math.sign(gap) * Math.round(Math.abs(gap) * unit + 1e-9) / unit;
    if (!(excess >= 0.5 / unit)) return 0;
    const day = correctionDay(c);
    // A PAYMENT PLAN'S FLOOR HOLDS (#3213 review 1, for a credit note too): when its recorded rows are more
    // than the new bill, paid is NOT lowered, and the job is marked so the shop is told why (the plan's
    // rows are corrected where the plan is). Nothing is kept owed back until then.
    const floor = planFloorOf(order, c);
    if (floor != null && milli(paid - excess) < floor - 0.5 / unit) {
      if (!order.aboveBillAsk) order.aboveBillAsk = { key: k, amount: excess, at: day, planHeld: true };
      return 0;
    }
    lowerPaid(order, milli(paid - excess), c, why || 'price_cut', c.logKey ? k : null);
    addOverpaid(order, { key: k, at: day, amount: excess, method: order.paymentMethod || null });
    order.paymentStatus = statusOf(order, c);
    return excess;
  }

  /**
   * A PRICE CUT THAT ARRIVED FROM ANOTHER DEVICE (a cloud pull, a phone's LAN write) and left paid above
   * the bill (#120, Turki's decision B; Dev Hub Dec 9). Paid above the bill is not legal anywhere (the
   * journal's A/R in credit, the cash flow capped, the statement short), so the excess is KEPT for the
   * customer at once, owed back, on the merge day (keepAboveBill: carry first, the job's places, a whole-
   * unit lowering, no cash moved), and the job is MARKED so the shop is asked the same question as a cut
   * made here: Refund now, or Keep as owed back (answerAboveBill).
   *
   * The key is the CONFLICT's, not a device's: `synced:<price>:<paid before>` at the job's places, so two
   * devices that settle the same merge write the identical receipt and log row (a record merges whole,
   * by rev, so only one survives anyway; the key makes the two the same). A key already kept is a no-op.
   * Never on a quote, a cancelled job, a voided or fully credited one. The receipt is not `manual:`, so the
   * payment sheet's delta (#3187) cannot take it back. MUTATES; returns the amount kept (0: nothing).
   */
  function settleAboveBill(order, ctx) {
    if (!order || typeof order !== 'object') return 0;
    if (order.status === 'quote' || order.status === 'cancelled' || order.voidedAt || order.creditedAt) return 0;
    const c = ctx || {};
    // Only on the shop's own settings (#3213 review 2): with none, or the counters alone, a tax-on-top
    // job paid 1150 on 1000 + 15% would read as 150 paid above its bill.
    if (!settingsAreTheShops(c.settings)) return 0;
    const unit = Math.pow(10, minorDigitsOf(order, c));
    // A plan's mark the job is no longer above its bill for (its rows and paid corrected since) is dropped,
    // so it cannot hold a later question (#3246 review LOW 1).
    const held = order.aboveBillAsk;
    if (held && typeof held === 'object' && held.planHeld && !(aboveBillNow(order, c) >= 0.5 / unit)) delete order.aboveBillAsk;
    const key = syncedKeyOf(order, unit);
    const kept = keepAboveBill(order, Object.assign({}, c, { logKey: true }), key, 'price_cut');
    if (kept > 0) {
      order.aboveBillAsk = { key, amount: kept, at: correctionDay(c) };
      return kept;
    }
    // A plan's question held from an earlier cut, and a second cut arrives (#3270 review MED): the question
    // says what is above the bill NOW, so Keep keeps what its button says, under the key this merge
    // computes (the one a device seeing the record fresh would write). A credit note's key stays: Keep
    // keeps it as the credit note would (keepFromPlan). A key already kept stays, and so does the day asked.
    const plan = order.aboveBillAsk;
    if (plan && typeof plan === 'object' && plan.planHeld === true) {
      const now = aboveBillNow(order, c);
      if (now >= 0.5 / unit) {
        plan.amount = now;
        if (/^synced:/.test(String(plan.key)) && !keyHeld(order, key)) plan.key = key;
      }
    }
    // Nothing kept, and still above the bill (the key already kept for an earlier merge of the same
    // conflict, #3213 review): the job is never left above its bill with no question.
    // An ORDINARY question still standing is about money already kept; the job above its bill again is a
    // new difference, so the question becomes a repeated one at what is above now (Fable, #3281 re-check).
    // Left as it was, its Keep was refused 'changed' (answerAboveBill) and nothing ever asked again.
    const stale = order.aboveBillAsk && typeof order.aboveBillAsk === 'object'
      && !order.aboveBillAsk.planHeld && order.aboveBillAsk.repeated !== true;
    if (!order.aboveBillAsk || stale) {
      const above = aboveBillNow(order, c);
      if (above >= 0.5 / unit) order.aboveBillAsk = { key, amount: above, at: correctionDay(c), repeated: true };
    }
    return 0;
  }

  /** The key a merge writes for the conflict the job is in now: its price and paid, at its places. */
  function syncedKeyOf(order, unit) {
    const at = (n) => (Math.round(numberOf(n) * unit + 1e-9) / unit).toFixed(Math.max(0, Math.round(Math.log10(unit))));
    return 'synced:' + at(order.price) + ':' + at(order.paidAmount);
  }

  /** What the job is paid above its cash due now (the bill less credits, gift cards and a standing carry-in), at its places. */
  function aboveBillNow(order, c) {
    const unit = Math.pow(10, minorDigitsOf(order, c));
    const due0 = cashDueRaw(order, c);
    const carriedIn = carryStands(order) ? milli(numberOf(order.carriedFrom.amount)) : 0;
    const due = Math.max(0, numberOf(due0.gross) - numberOf(due0.credited) - numberOf(due0.giftCard) - carriedIn);
    return Math.round((numberOf(order.paidAmount) - due) * unit + 1e-9) / unit;
  }

  /**
   * A REPEATED question (#3213 follow-up b): the conflict's key was kept by an earlier merge, yet the job is
   * paid above its bill again. Before it is answered, what is above the bill now is kept under a fresh key,
   * `<key>:again:<day>` (keepAboveBill: paid lowered to the bill, the difference owed back), so the answer
   * has money to act on and the job is never left above its bill once answered. The key is the first of
   * `<key>:again:<day>`, then `…:2`, `…:3`, not yet kept on the job (#3246 review: a second repeat the
   * same day found the day's key kept and kept nothing): read from the record, so two devices answering
   * the same record write the same receipt and log row. What was owed back from before stays owed back,
   * in the owed-back card; the question becomes an ordinary one for what was just kept. Only when a
   * payment plan's floor is what stops it (paid less the excess below the floor) is the question marked
   * planHeld. Called by answerAboveBill and before the job page's refund sheet opens. Not a repeated
   * question: nothing done.
   * → { kept } | { kept: 0, refused: 'plan_recorded' }. MUTATES.
   */
  function keepRepeatedAsk(order, ctx) {
    const c = ctx || {};
    const ask = order && order.aboveBillAsk;
    // A repeated question, or the plan's (planHeld): the plan's is looked at again every time, so a floor
    // that no longer blocks (the rows corrected since) never holds the question (#3246 review LOW 1).
    if (!ask || typeof ask !== 'object' || (ask.repeated !== true && !ask.planHeld)) return { kept: 0 };
    const unit = Math.pow(10, minorDigitsOf(order, c));
    const day = correctionDay(c);
    // Every key a receipt holds, a reversed one's too (keyHeld): the key chosen here must be one addOverpaid writes.
    const op = order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : {};
    const taken = new Set((Array.isArray(op.receipts) ? op.receipts : []).filter((x) => x && x.key != null).map((x) => String(x.key)));
    // The plan's own question was never kept: its key first. A repeated one, or that key kept: the again keys.
    const again = String(ask.key) + ':again:' + day;
    let key = ask.repeated !== true && !taken.has(String(ask.key)) ? String(ask.key) : again;
    for (let n = 2; taken.has(key); n++) key = again + ':' + n;
    const kept = keepAboveBill(order, Object.assign({}, c, { logKey: true }), key, 'price_cut');
    if (kept > 0) {
      order.aboveBillAsk = { key, amount: kept, at: day };
      return { kept };
    }
    // Nothing kept: only a plan's floor below which paid cannot go makes it the plan's question.
    const above = aboveBillNow(order, c);
    const floor = planFloorOf(order, c);
    if (above >= 0.5 / unit && floor != null && milli(numberOf(order.paidAmount) - above) < floor - 0.5 / unit) {
      ask.planHeld = true;
      return { kept: 0, refused: 'plan_recorded' };
    }
    return { kept: 0 };
  }

  /**
   * KEEP WHAT A PAYMENT PLAN HOLDS ABOVE THE BILL AS OWED BACK (item 105 (a), Turki Dec 11; Figma 274:151
   * A4). The plan's recorded rows hold more than the bill, so paid cannot come down to it (the floor). To
   * let it, the NEWEST recorded rows are collected short: each one's `taken` is lowered, newest first
   * (by paidAt, then the later row), by just what takes the floor down to the bill, never below nothing.
   * Every row stays paid and nothing reopens: paid then equals the plan's base plus what its rows hold.
   * Then what is above the bill is kept owed back as any cut's is (keepRepeatedAsk → keepAboveBill: paid
   * lowered to the bill on the day, the excess an overpaid receipt, Refund or Carry from the owed-back card).
   * Refused, with NOTHING changed: 'base_above_bill' (the plan's base alone, the cash held before it, is
   * above the bill: no row can make the room) and 'not_kept' (the keep kept nothing).
   * → { kept, short: [{ id, taken }] } | { refused }. MUTATES on success only.
   */
  function keepFromPlan(order, c) {
    const unit = Math.pow(10, minorDigitsOf(order, c));
    const half = 0.5 / unit;
    const at = (n) => Math.round(n * unit + 1e-9) / unit;
    const above = aboveBillNow(order, c);
    const floor = planFloorOf(order, c);
    if (!(above >= half) || floor == null) return { refused: 'not_kept' };
    // How far the floor stands above the paid the keep leaves.
    // Newest first by the DAY paid (#3270 review LOW: "2026-11-05T09:00…" and "2026-11-05" are one day),
    // then the later row in the list.
    const rows = (Array.isArray(order.instalments) ? order.instalments : [])
      .map((r, i) => ({ r, i }))
      .filter((x) => x.r && x.r.paid && x.r.recorded === true && x.r.covered !== true)
      .sort((a, b) => {
        const da = String(a.r.paidAt || '').slice(0, 10), db = String(b.r.paidAt || '').slice(0, 10);
        return da !== db ? (da > db ? -1 : 1) : b.i - a.i;
      });
    // What the keep leaves paid at. The plan's RAW sum (the base and each row as held, before the floor rounds
    // it) is brought down to exactly that (#3270 review LOW, #3271 review LOW): the remainder is carried
    // unrounded from row to row, so a fractional row (JPY 12.5) never rounds what is left up and cuts a unit
    // too many, and a sub-unit remainder left once every row is spent is the floor's to round, not a refusal.
    // Never below nothing: paid is never lowered under 0 (lowerPaid), so a JPY 197.5 kept as 198 leaves 0.
    const target = Math.max(0, numberOf(order.paidAmount) - above);
    let need = milli(baseOf(order) + rows.reduce((sum, { r }) => sum + rowTakenOf(r), 0) - target);
    const cutOf = new Map();
    for (const { r } of rows) {
      if (!(need >= half)) break;
      const has = rowTakenOf(r);
      const cut = Math.min(has, need);
      if (!(cut > 0)) continue;
      // Stamped at the job's places (#3271 review nit: never JPY 53.068); the floor is read again below.
      cutOf.set(r, at(has - cut));
      need = milli(need - cut);
    }
    const touched = rows.map(({ r }) => r);
    const before = touched.map((r) => (Object.prototype.hasOwnProperty.call(r, 'taken') ? { has: true, v: r.taken } : { has: false }));
    const undo = () => touched.forEach((r, n) => { if (before[n].has) r.taken = before[n].v; else delete r.taken; });
    for (const [r, taken] of cutOf) r.taken = taken;
    // The floor read again: should it still stand above what the keep leaves (a stamp rounded to the fils),
    // one more unit comes off the newest row that holds one.
    for (let guard = 0; guard < touched.length && planFloorOf(order, c) - target >= half; guard++) {
      const r = touched.find((x) => rowTakenOf(x) >= 1 / unit);
      if (!r) break;
      cutOf.set(r, milli(rowTakenOf(r) - 1 / unit));
      r.taken = cutOf.get(r);
    }
    if (planFloorOf(order, c) - target >= half) { undo(); return { refused: 'base_above_bill' }; }
    const cuts = rows.filter(({ r }) => cutOf.has(r)).map(({ r }) => ({ r, taken: cutOf.get(r) }));
    // A credit note's question (key credit:<note>, lib/invoice-reversal.js) is kept as the credit note
    // itself keeps when no plan holds it: its own key, logged 'credit_note' with no key on the log row, so
    // the payment log reads the same with a plan or without. Any other question: as a cut's (keepRepeatedAsk).
    const ask = order.aboveBillAsk;
    const noteKey = ask && /^credit:/.test(String(ask.key)) && !keyHeld(order, String(ask.key)) ? String(ask.key) : null;
    const again = noteKey ? { kept: keepAboveBill(order, c, noteKey, 'credit_note') } : keepRepeatedAsk(order, c);
    if (!(again.kept > 0)) {
      // Never half done: the rows go back exactly as they were.
      undo();
      return { refused: 'not_kept' };
    }
    return { kept: again.kept, short: cuts.map(({ r, taken }) => ({ id: r.id, taken })) };
  }

  /**
   * The shop's answer to a synced cut's question (order.aboveBillAsk): 'keep' leaves the receipt owed
   * back and clears the question; 'refund' records the refund of what is still owed back of it, on the
   * day, then clears it. A question a payment plan holds (planHeld) is answered 'keep' by keepFromPlan
   * (item 105): its newest rows collected short, the excess kept owed back; 'refund' on it stays refused
   * (plan_recorded): keep first, then refund from the owed-back card.
   * → { ok, refunded?, kept?, short? } | { ok:false, refused }. MUTATES on ok.
   */
  function answerAboveBill(order, answer, ctx) {
    const c = ctx || {};
    const ask = order && order.aboveBillAsk;
    if (!ask || typeof ask !== 'object') return { ok: false, refused: 'no_question' };
    if (answer !== 'keep' && answer !== 'refund') return { ok: false, refused: 'bad_answer' };
    // Voided or credited since it was asked: the money is the reversal's to settle (paid after void), so the
    // question is cleared (#3246 review).
    if (order.voidedAt || order.creditedAt) { delete order.aboveBillAsk; return { ok: true }; }
    // A repeated question first keeps what is above the bill now (keepRepeatedAsk); a plan's floor
    // holding it makes it a planHeld question, answered as one below.
    const again = keepRepeatedAsk(order, c);
    const q = order.aboveBillAsk;
    // NEVER CLEARED WHILE THE JOB IS STILL ABOVE ITS BILL WITH NOTHING KEPT (#3246 review): a plan holding
    // the money (planHeld) keeps its question until the plan's rows are corrected (item 105), and a repeated
    // question that kept nothing stays asked. Once the job is at its bill, either answer clears it.
    const unit = Math.pow(10, minorDigitsOf(order, c));
    const stillAbove = aboveBillNow(order, c) >= 0.5 / unit;
    // What is above the bill NOW is read only on the shop's own settings, as settle reads it (#3213 review 2):
    // with none, or the counters alone, a tax-on-top job paid 1150 on 1000 + 15% reads as 150 above, and a
    // stale question judged on that refuses Keep for ever and asks for the tax back (#3285 review HIGH).
    const theShops = settingsAreTheShops(c.settings);
    // Asked again after a refund, as settle would ask it: a repeated question at what is above now, under the
    // key a merge writes now, the question only (paid is not touched).
    const askAgain = () => {
      if (!theShops) return;
      const now = aboveBillNow(order, c);
      if (now >= 0.5 / unit) order.aboveBillAsk = { key: syncedKeyOf(order, unit), amount: now, at: correctionDay(c), repeated: true };
    };
    if (q.planHeld && stillAbove && answer === 'keep') {
      const r = keepFromPlan(order, c);
      if (r.refused) return { ok: false, refused: r.refused };
      delete order.aboveBillAsk;
      return { ok: true, kept: r.kept, short: r.short };
    }
    if ((q.planHeld || q.repeated === true) && stillAbove) return { ok: false, refused: q.planHeld ? 'plan_recorded' : 'not_kept' };
    if (q.planHeld) { delete order.aboveBillAsk; return { ok: true }; }
    // AN ORDINARY QUESTION WHILE THE JOB IS ABOVE ITS BILL AGAIN (Fable, #3281 re-check): it is about money
    // already kept, not what is above now, so Keep would clear it with nothing kept. Refused 'changed', the
    // contract the iPhone and the Mac share: NOTHING is written. Settle refreshes the question (a repeated
    // one, at what is above now) on the next merge or pull.
    // `again.kept > 0`: keepRepeatedAsk has just kept money and made the question an ordinary one; a refusal
    // then would come after a write, and 'changed' writes nothing.
    if (answer === 'keep' && theShops && stillAbove && q.repeated !== true && !(again.kept > 0)) {
      return { ok: false, refused: 'changed', above: aboveBillNow(order, c) };
    }
    if (answer === 'keep') { delete order.aboveBillAsk; return again.kept > 0 ? { ok: true, kept: again.kept } : { ok: true }; }
    const orders = Array.isArray(c.orders) ? c.orders : [order];
    const owed = owedBackOf(order, orders, c);
    const amount = milli(Math.min(numberOf(q.amount), owed));
    // Nothing owed back to refund (refunded since): cleared, and asked again if the job is still above its
    // bill (#3285 review MED), never left paid above it with no question.
    if (!(amount > 0)) { delete order.aboveBillAsk; askAgain(); return { ok: true, refunded: 0 }; }
    const r = recordRefund(order, { amount, at: c.today || correctionDay(c), method: c.method || order.paymentMethod || null }, orders, c);
    if (r && r.refused) return { ok: false, refused: r.refused };
    delete order.aboveBillAsk;
    // A stale question refunded (the money really owed) while the job is above its bill again: never left
    // above its bill with no question. The question only (paid is not touched): a repeated one at what is
    // above now, as settle would ask it (Fable, #3281 re-check).
    askAgain();
    return { ok: true, refunded: amount };
  }

  function paymentLogFor(order) {
    const log = order && Array.isArray(order.paymentLog) ? order.paymentLog : null;
    if (!log || !log.length) return null;
    const afterVoid = order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? numberOf(order.paidAfterVoid.amount) : 0;
    const held = Math.max(0, numberOf(order.paidAmount) - afterVoid);
    const sum = log.reduce((s, e) => s + numberOf(e && e.amount), 0);
    // To the fils; or, for a log written before amounts were kept to the fils (rounded to cents, review 3:
    // a dinar's 20 + 20.13 against 40.127 held), within half a cent.
    const exact = Math.abs(milli(sum) - milli(held)) < 0.0005;
    const legacy = !exact && log.every((e) => Math.abs(numberOf(e && e.amount) * 100 - Math.round(numberOf(e && e.amount) * 100)) < 1e-6)
      && Math.abs(sum - held) < 0.005 + 1e-9;
    if (!exact && !legacy) return null;
    return log.map((e) => {
      const out = { at: dayOnly(e.at), amount: numberOf(e.amount), combined: e.combined === true };
      if (e && e.why) out.why = String(e.why);
      if (e && e.noDate === true) out.noDate = true;
      return out;
    });
  }

  /**
   * What the customer had paid when the invoice was voided or credited in full: OWED BACK to them
   * too (Turki, Dec 4). `paidAtVoid`, kept by lib/invoice-reversal.js at the void; a job voided
   * before that field existed reads it as what was paid less the receipts after the void (those
   * are in paidAmount as well), so each sum is counted ONCE. 0 on a job that is not voided.
   */
  function paidBeforeVoidOf(order) {
    if (!order || typeof order !== 'object' || !(order.voidedAt || order.creditedAt)) return 0;
    if (order.paidAtVoid != null) return Math.max(0, milli(order.paidAtVoid));   // to the fils, as it is kept
    const pav = order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? order.paidAfterVoid : null;
    return Math.max(0, milli(numberOf(order.paidAmount) - (pav ? numberOf(pav.amount) : 0)));
  }

  /**
   * Everything received on a voided job, before the void and after it, less the refunds recorded:
   * what was owed back BEFORE any carry. A credit note does not reduce it: only a refund the shop
   * RECORDED does (a credit note that was refunded is in `refunds`, so it is never taken twice).
   */
  function owedBackBeforeCarries(order) {
    const pav = order && order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? order.paidAfterVoid : null;
    const received = paidBeforeVoidOf(order) + (pav ? numberOf(pav.amount) : 0) + overpaidIn(order);
    // To the fils (milli), not the halala: a Kuwaiti dinar's overpaid 0.155 is owed back whole.
    return Math.max(0, milli(received - (pav ? numberOf(pav.refunded) : 0) - overpaidRefunded(order)));
  }

  // ── OVERPAID: money received and not earned, on a job that is NOT voided (#2981 rule; design
  // ~/Khayt-proposals/overpaid-owed-back.md, Dev Hub Dec 5) ─────────────────────────────────────
  //
  // `order.overpaid = { receipts: [{ key, at, amount, method }], refunds: [{ amount, at, method }] }`.
  // NEVER in paidAmount: the job is paid, and what came in above that is a customer credit, owed back
  // (owedBackBeforeCarries), refunded or carried as money received after a void is. Written by the
  // portal (lib/portal-owner.js recordPortalPayment: a confirmed ANOTHER payment on a settled job,
  // and the excess over the bill), one receipt per key: deduped on write (addOverpaid) and on read.


  /** Is `key` held by any overpaid receipt, a fully reversed one (amount 0) included? */
  function keyHeld(order, key) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    return !!(key && op && Array.isArray(op.receipts) && op.receipts.some((r) => r && String(r.key) === String(key)));
  }

  /** The overpaid receipts that count: one per key, in the order written. */
  function overpaidReceipts(order) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    const out = [];
    const seen = new Set();
    for (const r of (op && Array.isArray(op.receipts) ? op.receipts : [])) {
      if (!r || typeof r !== 'object' || !(numberOf(r.amount) > 0)) continue;
      const k = r.key == null ? '' : String(r.key);
      if (k && seen.has(k)) continue;   // a receipt written twice (two devices, one payment) counts once
      if (k) seen.add(k);
      out.push(r);
    }
    return out;
  }

  /** Overpaid money in (receipts, one per key) and refunded out of it, in the job's currency. */
  function overpaidIn(order) {
    return milli(overpaidReceipts(order).reduce((s, r) => s + numberOf(r.amount), 0));
  }
  function overpaidRefunded(order) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    return milli((op && Array.isArray(op.refunds) ? op.refunds : [])
      .reduce((s, r) => s + (r && numberOf(r.amount) > 0 ? numberOf(r.amount) : 0), 0));
  }

  /** The order currency's minor digits (SAR 2, KWD 3, JPY 0); 2 when it cannot be told. */
  function minorDigitsOf(order, ctx) {
    const Cur = global.KhaytCurrencies;
    const code = currencyOf(order, ctx || {});
    const d = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
    return Number.isInteger(d) && d >= 0 ? d : 2;
  }

  /**
   * Is `ctx.orders` a book that holds THIS job (#3097 re-review N7)? An empty array, or a book without
   * the job, cannot show a carry out of it, so it counts as no book (the callers then refuse).
   */
  function bookHas(order, ctx) {
    const list = ctx && Array.isArray(ctx.orders) ? ctx.orders : null;
    if (!list || !order) return false;
    return list.some((o) => o === order || (o && order.id != null && o.id === order.id));
  }

  /**
   * A CORRECTION TO KEPT MONEY IS A DATED FACT (#3108, phase 1). The three corrections of the sheet's own
   * kept money (Clear payment: 'cleared'; lowering the sheet to what is owed or below: 'taken_back'; the
   * shrink after a price raise: 'shrunk') used to remove or cut the receipt, so a journal export that
   * already covered the receipt's day changed after the fact. Now:
   *  - the receipt STAYS, its `amount` lowered to what is still kept (so every reader of what is kept,
   *    here and in the released Mac and iPhone apps, reads exactly what it read before: a receipt at 0 is
   *    skipped by every one of them), with `gross`, what it first received, written once;
   *  - `order.overpaid.reversals` gains `{ key, at, amount, of, why }` on the day of the correction, which
   *    the journal (lib/journal-rows.js) and cash flow (lib/cash-flow.js) book on that day: the receipt
   *    stays on its own day, so an exported period is never restated.
   * A book whose receipts were removed before this (spliced away) stays as it is: they cannot be rebuilt.
   * `key` is `rev:<why>:<receipt key>:<day>:<amount>`, so a reversal written twice (two devices, one
   * correction) counts once.
   */
  function reverseReceipt(receipts, reversals, i, cut, why, at) {
    const r = receipts[i];
    const amount = milli(cut);
    if (!r || !(amount > 0)) return;
    const left = milli(numberOf(r.amount) - amount);
    receipts[i] = Object.assign({}, r, { amount: left > 0.0005 ? left : 0 },
      typeof r.gross === 'number' && Number.isFinite(r.gross) ? {} : { gross: milli(numberOf(r.amount)) });
    // Unique per correction, the same on every device: the receipt's amount BEFORE this cut is in it, so
    // two equal cuts on one day (a price raised +20 twice: 150 → 130 → 110) are two reversals, never one
    // (#3171 review 1), while the same correction written by two devices is still one.
    const key = 'rev:' + why + ':' + String(r.key == null ? '' : r.key) + ':' + (at || '') + ':' + milli(numberOf(r.amount)) + ':' + amount;
    if (reversals.some((x) => x && String(x.key) === key)) return;
    reversals.push({ key, at: at || null, amount, of: r.key == null ? null : r.key, why });
  }
  /**
   * Take back what an owed-back receipt still keeps, under `key`, as a DATED REVERSAL on `at` (#3108
   * phase 2 review): a portal payment undone. The receipt was deleted, so its row left a period already
   * exported. `why` 'shrunk': the bill is up again, so the money pays it (a credit note taken back). MUTATES; returns the amount reversed.
   */
  function reverseKeptReceipt(order, key, at, why) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    if (!op || !Array.isArray(op.receipts)) return 0;
    const receipts = op.receipts.slice();
    const reversals = Array.isArray(op.reversals) ? op.reversals.slice() : [];
    let taken = 0;
    for (let i = 0; i < receipts.length; i++) {
      const r = receipts[i];
      if (!r || String(r.key) !== String(key) || !(numberOf(r.amount) > 0)) continue;
      const amt = milli(numberOf(r.amount));
      reverseReceipt(receipts, reversals, i, amt, why || 'taken_back', at);
      taken = milli(taken + amt);
    }
    if (taken > 0) withReversals(order, op, receipts, reversals);
    return taken;
  }
  function withReversals(order, op, receipts, reversals) {
    const refunds = Array.isArray(op.refunds) ? op.refunds : [];
    order.overpaid = Object.assign({}, op, { receipts, refunds }, reversals.length ? { reversals } : {});
  }
  /**
   * A JOB CREDITED IN FULL IS LIVE AGAIN (its credit note was taken back; lib/order-new.js takeBackCredit), and
   * money moved while it was credited: what came in after the credit and what was refunded is in `paidAfterVoid`,
   * a record live jobs don't have. It becomes a live job's own records, each on its own day:
   *   - a receipt after the credit → an `overpaid` receipt, a refund → an `overpaid` refund (both stay recorded);
   *   - `paidAmount` is what the shop still holds of it all, at most the bill (`room`: price less notes, less the
   *     gift card and the carry), and never raised above what was paid before the credit when that was more (tax
   *     on top is not in `room`); the rest is owed back. So a refunded invoice OWES that amount again, and no
   *     invoice reads paid without the money.
   * Paid lowered: on the day of the credit, paired with a receipt `refund:<ref>` of the same day. Paid raised (it
   * came in after the credit): on the day of the undo, out of the kept receipts, `credits` first.
   * `o`: { room, creditDay, day, ref, credits: [receipt keys] }. Only what is on the job goes into it, so two
   * computers write the same rows. MUTATES; false when there is no such record.
   */
  function liveAgain(order, o) {
    const pav = order && order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? order.paidAfterVoid : null;
    if (!pav || order.voidedAt || order.creditedAt) return false;
    const listOf = (v) => (Array.isArray(v) ? v : []).filter((r) => r && typeof r === 'object' && numberOf(r.amount) > 0);
    const after = milli(numberOf(pav.amount));
    const before = Math.max(0, milli(numberOf(order.paidAmount) - after));
    if (order.paidAtVoidAt) order.paidAt = order.paidAtVoidAt;   // a receipt after the credit had moved it
    order.paidAmount = before;
    const came = Array.isArray(pav.receipts) && pav.receipts.length ? listOf(pav.receipts) : (after > 0 ? [{ at: pav.at || null, amount: after }] : []);
    came.forEach((r, i) => addOverpaid(order, { key: `after:${o.ref}:${i}`, at: r.at || o.creditDay, amount: r.amount, method: r.method }));
    const back = listOf(pav.refunds).filter((r) => r.kind !== 'carried');   // the first carry design, never shipped
    const undated = milli(numberOf(pav.refunded) - back.reduce((s, r) => s + numberOf(r.amount), 0));
    if (undated > 0.005) back.unshift({ amount: undated, at: null, method: null, undated: true });
    if (back.length) {
      const op = order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : {};
      order.overpaid = Object.assign({ receipts: [] }, op, { refunds: (Array.isArray(op.refunds) ? op.refunds : []).concat(back) });
    }
    delete order.paidAfterVoid; delete order.paidAtVoid; delete order.paidAtVoidAt;
    const held = Math.max(0, milli(before + overpaidIn(order) - overpaidRefunded(order)));
    const paid = Math.min(held, Math.max(milli(o.room), before));
    const log = (to, at, why, key) => {
      if (Array.isArray(order.paymentLog)) order.paymentLog = order.paymentLog.slice();
      const was = order.paidAmount;
      order.paidAmount = to;
      logPaymentChange(order, was, to, at, order.paymentMethod, order.paidAt, { why, key });
    };
    if (paid < before) {
      const key = 'refund:' + o.ref;
      addOverpaid(order, { key, at: o.creditDay, amount: milli(before - paid), method: order.paymentMethod });
      log(paid, o.creditDay, 'credit_note', key);
    } else if (paid > before) {
      const op = order.overpaid, receipts = op.receipts.slice(), reversals = Array.isArray(op.reversals) ? op.reversals.slice() : [];
      const turn = (r) => (o.credits.includes(String(r && r.key)) ? 0 : String((r && r.key) || '').startsWith(`after:${o.ref}:`) ? 1 : 2);
      let left = milli(paid - before);
      receipts.map((r, i) => i).sort((x, y) => turn(receipts[x]) - turn(receipts[y]) || x - y).forEach((i) => {
        const cut = Math.min(left, numberOf(receipts[i] && receipts[i].amount));
        if (!(cut > 0)) return;
        left = milli(left - cut);
        reverseReceipt(receipts, reversals, i, cut, 'shrunk', o.day);
      });
      withReversals(order, op, receipts, reversals);
      log(paid, o.day, 'credit_undone', 'undone:' + o.ref);
    }
    // Tax on top is not known here: a job that gave money back is never stored as paid.
    order.paymentStatus = paid < before && paid > 0 ? 'partial' : liveStatus(order, o.room);
    return true;
  }
  /** The stored status of a job live again, from the job alone (no book, no settings): readers ask statusOf.
   *  `room` as in liveAgain, so a gift card or a carry that covers a part makes it partial. */
  function liveStatus(order, room) {
    const paid = numberOf(order.paidAmount);
    if (paid >= numberOf(room) - 0.0005) return 'paid';
    return paid > 0 || numberOf(order.giftCardDiscount) > 0 || numberOf(order.carriedFrom && order.carriedFrom.amount) > 0 ? 'partial' : 'unpaid';
  }
  /** The day a correction is made: the ctx's `today`, else this computer's day. */
  function correctionDay(c) {
    if (c && typeof c.today === 'string' && c.today) return dayOnly(c.today);
    // A pure caller's clock (lib/order-edit.js ctx.now: milliseconds; lib/portal-owner.js: an ISO moment).
    if (c && c.now != null && c.now !== '') {
      const d = typeof c.now === 'number' ? new Date(c.now) : new Date(String(c.now));
      if (!isNaN(d.getTime())) return dayOnly(d.toISOString());
    }
    const d = new Date();
    const pad = (n) => (n < 10 ? '0' : '') + n;
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /** Shrink the sheet's kept money (`manual:` receipts) to `to`, the newest first. MUTATES. */
  function shrinkManual(order, to, at, why) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    if (!op || !Array.isArray(op.receipts)) return;
    let over = milli(op.receipts.filter((r) => r && String(r.key || '').startsWith('manual:'))
      .reduce((sum, r) => sum + Math.max(0, numberOf(r.amount)), 0) - to);
    const receipts = op.receipts.slice();
    const reversals = Array.isArray(op.reversals) ? op.reversals.slice() : [];
    for (let i = receipts.length - 1; i >= 0 && over > 0.0005; i--) {
      const r = receipts[i];
      if (!r || !String(r.key || '').startsWith('manual:') || !(numberOf(r.amount) > 0)) continue;
      const cut = Math.min(over, numberOf(r.amount));
      over = milli(over - cut);
      reverseReceipt(receipts, reversals, i, cut, why || 'shrunk', at);
    }
    withReversals(order, op, receipts, reversals);
  }

  /** Take the Record payment sheet's own kept money (`manual:` overpaid receipts) off the job. MUTATES. */
  function takeBackManual(order, why, at) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    if (!op) return;
    const receipts = (Array.isArray(op.receipts) ? op.receipts : []).slice();
    const reversals = Array.isArray(op.reversals) ? op.reversals.slice() : [];
    for (let i = 0; i < receipts.length; i++) {
      const r = receipts[i];
      if (!r || !String(r.key || '').startsWith('manual:') || !(numberOf(r.amount) > 0)) continue;
      reverseReceipt(receipts, reversals, i, numberOf(r.amount), why || 'taken_back', at);
    }
    withReversals(order, op, receipts, reversals);
  }

  /**
   * What the journal and cash flow book (#3108): every receipt at what it first RECEIVED (`gross`, else
   * its amount), one per key, on its own day, and every reversal of it on the day it was made.
   */
  function overpaidReceiptsGross(order) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    const out = [];
    const seen = new Set();
    for (const r of (op && Array.isArray(op.receipts) ? op.receipts : [])) {
      if (!r || typeof r !== 'object') continue;
      const gross = typeof r.gross === 'number' && Number.isFinite(r.gross) ? r.gross : numberOf(r.amount);
      if (!(gross > 0)) continue;
      const k = r.key == null ? '' : String(r.key);
      if (k && seen.has(k)) continue;
      if (k) seen.add(k);
      out.push(Object.assign({}, r, { amount: milli(gross) }));
    }
    return out;
  }
  function overpaidReversals(order) {
    const op = order && order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : null;
    const out = [];
    const seen = new Set();
    for (const r of (op && Array.isArray(op.reversals) ? op.reversals : [])) {
      if (!r || typeof r !== 'object' || !(numberOf(r.amount) > 0)) continue;
      if (r.why !== 'cleared' && r.why !== 'taken_back' && r.why !== 'shrunk') continue;
      const k = r.key == null ? '' : String(r.key);
      if (k && seen.has(k)) continue;
      if (k) seen.add(k);
      out.push(r);
    }
    return out;
  }

  /**
   * Write one overpaid receipt. Deduped on write: a receipt under a key already there is not written
   * again (→ false). MUTATES `order`. `r`: `{ key, at, amount, method }`.
   */
  function addOverpaid(order, r) {
    const x = r || {};
    const amount = milli(x.amount);
    if (!order || !(amount > 0)) return false;
    const key = x.key == null ? '' : String(x.key);
    const op = order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : {};
    const receipts = Array.isArray(op.receipts) ? op.receipts : [];
    if (key && receipts.some((y) => y && String(y.key) === key)) return false;
    order.overpaid = Object.assign({}, op, {
      receipts: receipts.concat([Object.assign({ key: key || null, at: x.at || null, amount, method: x.method || null },
        typeof x.total === 'number' && Number.isFinite(x.total) ? { total: x.total } : {})]),
      refunds: Array.isArray(op.refunds) ? op.refunds : [],
    });
    return true;
  }

  /**
   * RECORD a refund of money owed back (it only records; it never moves money). A voided or credited
   * job keeps its refunds where they always were (paidAfterVoid, recordRefundAfterVoid); a job that is
   * not voided refunds its OVERPAID money. Refused above what is owed back. → as recordRefundAfterVoid.
   */
  /**
   * The most the Record payment sheet may save as the job's TOTAL paid (`cap`), and what is owed now
   * beyond what is already paid (`owedNow`): the one rule recordPayment's refuseOverCap applies, for
   * the sheet to disable Save and name the figure while the box is over it (Figma 223:175).
   */
  /**
   * WOULD THIS SAVE DROP MONEY ALREADY PAID? (#3109, and its review.) The figure `typed` on the hand-typed
   * Record payment sheet records `min(typed, cap)` as paid — every branch above the cap (keeping or taking
   * back owed-back money, the same total re-saved) writes the cap (manualCap: what was paid, or what is
   * owed if more) — and the write is then held to the bill less any carry onto the job. When that would
   * cut what the save means to record, money the customer paid is lost with no record. Returns
   * `{ paid, bill, excess, plan }` (`bill` the most the job can take in cash now, `excess` what would be
   * lost, `plan` when a payment plan's recorded rows set a floor), or null. A carry onto the job never
   * makes this so: it counts only up to what the job still owes after its cash (effectiveCarry), so it
   * shrinks instead (the rest returns to owed back on the job it came from). A figure the over_owed rule refuses first (above the cap, and above what is kept
   * unless kept-as-owed-back was asked for) is that rule's. Money received (`ctx.received`) and a voided
   * job are not this rule's.
   */
  function paidAboveBill(order, typed, ctx) {
    const c = ctx || {};
    if (!order || typeof order !== 'object' || c.received === true) return null;
    if (statusOf(order, c) === 'voided') return null;
    const unit = Math.pow(10, minorDigitsOf(order, c));
    const half = 0.5 / unit;
    const r = (v) => Math.round(v * unit) / unit;
    const T = Math.max(0, numberOf(typed));
    const paidBefore = numberOf(order.paidAmount);
    const { cap } = manualCap(order, c);
    if (c.overpaidWrites === true) {
      const kept = milli(overpaidReceipts(order).reduce((sum, x) => sum + numberOf(x && x.amount), 0));
      if (T > cap + kept + half && c.keepExcessAsOwedBack !== true) return null;
    } else if (T > cap + half) {
      return null;
    }
    const intended = Math.min(T, cap);
    const carried = carriedInOf(order, c);
    const limit = Math.max(0, grossOf(order, c) - carried);
    if (!(intended > limit + half)) return null;
    // Only when the plan's FLOOR (its base plus the rows paid by their own recorded payment, the
    // plan_recorded rule above) is above what the job can take: then lowering to the bill is refused too,
    // and the message names the plan. A plan with nothing recorded above the bill is not the way out's
    // obstacle (#3138 review: "has recorded more" said of a plan with no paid rows).
    const rows = Array.isArray(order.instalments) ? order.instalments : [];
    const floor = typeof order.instalmentBase === 'number' && rows.length
      ? baseOf(order) + rows.filter((x) => x && x.paid && x.recorded === true && x.covered !== true)
        .reduce((sum, x) => sum + rowTakenOf(x), 0)
      : -Infinity;
    const plan = floor > limit + half;
    return { paid: r(paidBefore), bill: r(limit), excess: r(intended - limit), plan };
  }

  /**
   * THE SHOP'S ANSWER to recordPayment's `ask: 'paid_above_bill'` (item 80, decision B): the job's price is
   * now below what the customer paid, and the sheet asked what happens to the difference.
   *
   *   choice 'keep'   : the payment is recorded at the bill (net of any carry onto the job), with the
   *                     sheet's date and method, and the difference is kept as OWED BACK to the customer
   *                     (order.overpaid, under `pricecut:<the sheet's key>`), to refund or carry from the
   *                     job page. Once per key: the same answer again changes nothing (`repeat`).
   *   choice 'refund' : the same keep, and the result names the refund to record (`refund`: exactly the
   *                     difference, at the job's digits) for the host to open its Record refund sheet with.
   *                     A refund sheet the shop cancels leaves the money owed back: never lost.
   *
   * `payment` is the sheet's `{ amount, method, paidAt, key }`. Refused, nothing changed: when there is
   * no question (`no_question`: the save is not one paidAboveBill would cut), on a payment plan's floor
   * (`paid_above_bill_plan`), or an unknown choice.
   */
  function resolvePaidAboveBill(order, payment, choice, ctx) {
    // The sheet's own ctx, as asked (keepExcessAsOwedBack included: #3150 review 2), but never asking again.
    const c = Object.assign({}, ctx || {}, { askOverCap: false });
    const p = payment || {};
    const no = (refused, extra) => Object.assign({ refused, notices: [{ type: 'refused', key: 'pay.price_below_' + refused }], effects: [] }, extra || {});
    if (choice !== 'keep' && choice !== 'refund') return no('bad_choice');
    if (!order || typeof order !== 'object') return no('no_question');
    const unit = Math.pow(10, minorDigitsOf(order, c));
    const half = 0.5 / unit;
    const r = (v) => Math.round(v * unit) / unit;
    const key = 'pricecut:' + String(p.key == null ? '' : p.key);
    const receipts = overpaidReceipts(order);
    const already = receipts.find((x) => x && String(x.key) === key);
    if (already) return { repeat: true, kept: r(numberOf(already.amount)), notices: [], effects: [] };
    const cut = paidAboveBill(order, p.amount, Object.assign({}, c, { refuseOverCap: true }));
    if (!cut) return no('no_question');
    if (cut.plan) {
      return Object.assign({ refused: 'paid_above_bill' }, cut, {
        notices: [Object.assign({ type: 'refused', key: 'pay.paid_above_bill_plan' }, cut)], effects: [] });
    }
    // THE FIGURE THE SHOP WAS ASKED ABOUT (#3150 review 3): if the difference is not what the sheet showed
    // (the price moved again since), nothing is written and the sheet asks again with the new one.
    // Required (#3150 follow-up): an answer that does not say which difference it answers is treated as a
    // different one, so the sheet asks again with the figure; nothing is written on a guess.
    if (typeof p.excess !== 'number' || !Number.isFinite(p.excess) || Math.abs(r(cut.excess) - r(p.excess)) >= half) {
      return no('changed', { excess: r(cut.excess) });
    }

    const T = Math.max(0, numberOf(p.amount));
    const paidBefore = numberOf(order.paidAmount);
    const paidAtBefore = order.paidAt;
    const statusBefore = statusOf(order, c);
    const keptBefore = milli(receipts.reduce((sum, x) => sum + numberOf(x && x.amount), 0));
    const { cap } = manualCap(order, c);
    // Between what is owed and the kept total: the kept money is taken back only by lowering to what is
    // owed or below, never halfway (the sheet's own rule, below_kept).
    if (c.overpaidWrites === true && T > cap + half && T < cap + keptBefore - half && c.keepExcessAsOwedBack !== true) {
      return no('below_kept', { kept: keptBefore });
    }
    // NEW money typed above the bill and the kept total, with the sheet's "keep the rest" (keep-excess):
    // kept as owed back too, under the sheet's own key, as recordPayment would.
    const extra = c.overpaidWrites === true && c.keepExcessAsOwedBack === true ? r(T - cap - keptBefore) : 0;
    // The same rule as recordPayment (#3171 review 2): the new excess cannot be kept under a key a
    // reversed receipt holds, so the answer is refused whole, nothing written.
    if (extra >= half && p.key != null && String(p.key).startsWith('manual:') && keyHeld(order, String(p.key))) return no('key_reused');
    const snapshot = JSON.parse(JSON.stringify(order));

    // WRITTEN AT THE BILL DIRECTLY (#3150 review 1): recordPayment at the bill would take back the sheet's
    // own owed-back money (its at-or-below-cap branch), so 150 kept on the sheet was lost. Nothing already
    // kept is touched; only the new difference is added. The bill at the job's digits (review 5: a yen job
    // with tax on top is not left paying a fraction of a yen).
    const bill = r(cut.bill);
    order.paidAmount = bill;
    order.paidGross = true;
    order.paymentMethod = p.method || null;
    order.paidAt = p.paidAt || c.today || null;
    logPaymentChange(order, paidBefore, bill, order.paidAt, order.paymentMethod, paidAtBefore,
      { correctionAt: correctionDay(c), why: bill < paidBefore ? 'price_cut' : null });
    const excess = r(cut.excess);
    // On the day the price was cut (#3108 phase 2), beside the payment's lowering: the money moves from
    // the invoice to what is owed back that day, and the month the customer paid in is never restated.
    addOverpaid(order, { key, amount: excess, at: correctionDay(c), method: order.paymentMethod });
    if (extra >= half && p.key != null && String(p.key).startsWith('manual:')) {
      addOverpaid(order, { key: String(p.key), amount: extra, at: order.paidAt, method: order.paymentMethod, total: T });
    }
    order.paymentStatus = statusOf(order, c);

    // A GUARD: what the customer paid plus what is kept for them never drops below what it was, except to
    // the figure the shop typed lower on purpose. If it ever would, the job is put back exactly.
    const keptAfter = milli(overpaidReceipts(order).reduce((sum, x) => sum + numberOf(x && x.amount), 0));
    if (numberOf(order.paidAmount) + keptAfter < Math.min(paidBefore + keptBefore, T) - half) {
      for (const k of Object.keys(order)) delete order[k];
      Object.assign(order, snapshot);
      return no('would_lose');
    }
    const effects = [{ type: 'save' }, { type: 'render' }, { type: 'accounting' }, { type: 'republish_portal' }];
    // Only when it BECAME paid (#3150 follow-up): a job already paid whose price was cut is not paid again,
    // and a second 'paid' webhook would tell the shop's other systems it was.
    if (order.paymentStatus === 'paid' && statusBefore !== 'paid') effects.push({ type: 'order_webhook', event: 'paid' });
    return Object.assign({ notices: [{ type: 'kept_owed_back', key: 'pay.kept_owed_back', amount: excess }], effects,
      kept: excess }, extra >= half ? { keptExtra: extra } : {}, choice === 'refund' ? { refund: excess } : {});
  }

  /**
   * HOW A SAVE READS A FIGURE (the delta rule, #3187; on the owedNow grid since #3304 review, Dec 13).
   * `{ typed, opening, paidBefore, cap, digits }` -> `{ delta, room, toPaid, extra, half, toGrid }`:
   *   delta   the change from what the sheet opened at, on the owedNow grid (thousandths, or 0.0001 for
   *           a three-digit currency: manualCap's grid, the one Paid in full fills). Under half a unit is
   *           no change at all.
   *   room    what the bill still takes (cap - paidBefore), on that grid
   *   toPaid  what this payment pays: the room EXACTLY when the change is within half a unit of it or
   *           above it (Paid in full settles the job: 400.4 + 718.3 yen = 1118.7, never "over by 1"),
   *           otherwise the change to the unit, as money is handed over (10 + 1.005 SAR pays 1.01)
   *   extra   above the room, to the unit (one yen over in full keeps 1, not 0.7); else 0
   * paid + toPaid is stored on the grid, so an off-unit paid (the iPhone's figure rule writes one) stays
   * exact: 211.6 + 50 = 261.6. Rounded to the unit, as it was, Paid in full on that yen job recorded 1118
   * paid, 0.7 still owed and a yen owed back that was never received. Pure; the desktop's sheet reads its
   * Save, over card and Paid in full through it, and the Mac's PaymentSheetPreflight mirrors it, both held
   * to test/fixtures/kept-money-once-vectors.json.
   */
  function paymentDelta({ typed, opening, paidBefore, cap, digits }) {
    const d = Number.isInteger(digits) && digits >= 0 ? digits : 2;
    const unit = Math.pow(10, d);
    const half = 0.5 / unit;
    const grid = Math.pow(10, Math.max(3, d + 1));
    const toGrid = (v) => Math.round((+v || 0) * grid) / grid;
    // To the unit FROM the grid's integer, so 1.005 is 1.01 (1.005 x 100 is 100.4999... as a float).
    const gridToUnit = (v) => Math.round(Math.round((+v || 0) * grid) / (grid / unit)) / unit;
    const delta = toGrid((+typed || 0) - toGrid(opening));
    const room = Math.max(0, toGrid((+cap || 0) - (+paidBefore || 0)));
    // Settles when the change is within (-half, +half] of the room: whole yen handed over for a bill of
    // 1105.5 (1106) settles it, as on main; 1105 stays short by 0.5 (#3305 review). The 1e-9 is float noise.
    const gap = delta - room;
    const settles = gap > -half && gap <= half + 1e-9;
    const toPaid = delta < half ? 0 : (settles || delta > room ? room : gridToUnit(delta));
    const extra = delta >= half && !settles && delta > room ? gridToUnit(delta - room) : 0;
    return { delta, room, toPaid, extra, half, toGrid };
  }

  function manualCap(order, ctx) {
    const paidBefore = numberOf(order && order.paidAmount);
    // Under half a minor unit is nothing owed (#3145), tested on the RAW figure by the one shared test
    // (#3156 review), before it is rounded to the fils, so it agrees with statusOf and what is owed.
    // Kept on the same grid as the test (thousandths, or 0.0001 for a three-digit currency), so a KWD job
    // half a fils short owes 0.0005 now, never a fils rounded away to 0.
    const rawOwed = cashDueRaw(order, ctx || {}).cash - paidBefore;
    const digits = minorDigitsOf(order, ctx || {});
    const grid = Math.pow(10, Math.max(3, digits + 1));
    const owedNow = underHalf(rawOwed, digits) ? 0 : Math.max(0, Math.round(rawOwed * grid) / grid);
    return { owedNow, cap: milli(paidBefore + owedNow), paidBefore };
  }

  function recordRefund(order, refund, orders, ctx) {
    if (order && (order.voidedAt || order.creditedAt)) return recordRefundAfterVoid(order, refund, orders, ctx);
    const r = refund || {};
    const owed = owedBackOf(order, orders, ctx);
    const amount = milli(r.amount);
    if (!(owed > 0)) return { refused: 'nothing_owed_back', notices: [{ type: 'refused', key: 'pav.nothing_owed' }], effects: [] };
    if (!(amount > 0) || amount > owed + 0.0005) {
      return { refused: 'bad_amount', owed, notices: [{ type: 'refused', key: 'pav.bad_amount' }], effects: [] };
    }
    const op = order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : { receipts: [] };
    order.overpaid = Object.assign({}, op, {
      refunds: (Array.isArray(op.refunds) ? op.refunds : []).concat([{ amount, at: r.at || null, method: r.method || null }]),
    });
    return { notices: [], effects: [{ type: 'save' }, { type: 'render' }] };
  }

  // ── ONE RULE FOR BOTH SIDES: effectiveCarry (#2981 second read, Dev Hub, Dec 4) ─────────────
  //
  // How much of a job's carry COUNTS, read the same way by the job it was carried onto (what it
  // has paid) and by the voided job (what it still owes back), so the two can never disagree:
  //   0 unless the carrying job still stands (not voided, credited, a quote or cancelled), the job
  //     it came from is in the book and is voided or credited, and the old job, the carry and the
  //     new job are in the SAME, non-empty currency (a carry whose currency is missing, or that
  //     came by sync onto a job in another currency, counts on neither side);
  //   then no more than the new job still has to cover WITHOUT it (its bill less credit notes,
  //     cash paid and gift cards, never below 0): a price cut, or cash paid after, shrinks it, and
  //     what it no longer covers is owed back again. Nothing is lost.
  // Without the book (`orders`) it is 0: the new job shows the money as still owed. That can
  // over-ask, never under-ask; every screen that has the book passes it (ctx.orders).

  /** The carry's own status checks: its job still stands and the carry has an amount. */
  function carryStands(job) {
    if (!job || typeof job !== 'object') return false;
    const c = job.carriedFrom;
    if (!c || typeof c !== 'object' || !(numberOf(c.amount) > 0)) return false;
    if (job.voidedAt || job.creditedAt) return false;
    if (job.status === 'quote' || job.status === 'cancelled') return false;
    return true;
  }

  /** What the job still has to cover WITHOUT its carry, in its own currency (never below 0). */
  function roomForCarry(job, ctx) {
    const due = Math.max(0, dueOf(job, ctx) - creditedOf(job, ctx));
    return Math.max(0, milli(due - numberOf(job.paidAmount) - numberOf(job.giftCardDiscount)));
  }

  /**
   * Why a job's carry counts for less than its amount, or null when it counts in full:
   * 'no_book' | 'old_missing' | 'old_not_voided' | 'currency' | 'capped' (with `counts`).
   */
  function carryProblemOf(job, orders, ctx) {
    if (!carryStands(job)) return null;
    const c = job.carriedFrom;
    if (!Array.isArray(orders)) return { reason: 'no_book', counts: 0 };
    const old = orders.find((o) => o && o.id === c.jobId);
    if (!old) return { reason: 'old_missing', counts: 0 };
    // Its source is voided or credited, or holds OVERPAID money (owed back the same way).
    // A carry made from OVERPAID money says so (sourceKind, stamped when it was made); one made from
    // a void says nothing and its source must be voided or credited, as before. Read from the carry,
    // never from the source's overpaid figure today, so an exported row never vanishes after an undo.
    if (!(old.voidedAt || old.creditedAt) && c.sourceKind !== 'overpaid') return { reason: 'old_not_voided', counts: 0 };
    const oc = currencyOf(old, ctx), nc = currencyOf(job, ctx);
    if (!c.currency || !oc || !nc || oc !== c.currency || nc !== c.currency) return { reason: 'currency', counts: 0 };
    const counts = Math.min(milli(c.amount), roomForCarry(job, ctx));
    return counts + 0.0005 < milli(c.amount) ? { reason: 'capped', counts: milli(counts) } : null;
  }

  // The book comes ONLY from ctx.orders, passed explicitly by every caller (Dev Hub, Dec 4): never
  // a global, which on a device serving several books (the phone's paired, sample and cloud shops)
  // would go stale after a switch, and would leak between tests. Without it a carry counts 0
  // (over-asks, never creates money); a dev or test run says so once.
  let warnedNoBook = false;
  function noteNoBook(job) {
    if (warnedNoBook || !job || !job.carriedFrom) return;
    // Read through globalThis: the Mac bundles this file into JavaScriptCore, which has no process.
    const proc = typeof globalThis !== 'undefined' ? globalThis['process'] : undefined;
    const env = (proc && proc['env']) || {};
    if (env.NODE_ENV === 'test' || env.NODE_ENV === 'development' || env.KHAYT_DEV) {
      warnedNoBook = true;
      console.warn('[order-payment] a job with carriedFrom was read without ctx.orders: its carry counts 0');
    }
  }

  /** How much of this job's carry counts (see above). `orders` is the book; without it, 0. */
  function effectiveCarry(job, orders, ctx) {
    if (!carryStands(job)) return 0;
    const p = carryProblemOf(job, orders, ctx);
    return p ? p.counts : milli(job.carriedFrom.amount);
  }

  /** The carries out of job `jobId` that count, oldest first (at, then id): `{ job, amount, at, id }`. */
  function carriedOutOf(jobId, orders, ctx) {
    needBook(orders);
    return orders
      .filter((o) => carryStands(o) && o.carriedFrom.jobId === jobId)
      .map((o) => ({ job: o, amount: effectiveCarry(o, orders, ctx), at: String(o.carriedFrom.at || ''), id: String(o.carriedFrom.id || '') }))
      .filter((x) => x.amount > 0)
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  }

  /** What is still owed back to the customer: never below 0. `orders` is REQUIRED. */
  function owedBackOf(order, orders, ctx) {
    needBook(orders);
    const before = owedBackBeforeCarries(order);
    if (!order || !order.id) return before;
    const carried = carriedOutOf(order.id, orders, ctx).reduce((s, c) => s + c.amount, 0);
    return Math.max(0, milli(before - carried));
  }

  /** How much MORE was carried out of this job than it had owed back (0 when within). */
  function carryExcessOf(order, orders, ctx) {
    needBook(orders);
    if (!order || !order.id) return 0;
    const carried = carriedOutOf(order.id, orders, ctx).reduce((s, c) => s + c.amount, 0);
    return Math.max(0, milli(carried - owedBackBeforeCarries(order)));
  }

  /** The newest carries whose removal brings the job back within what it owed back. */
  function carriesToUndo(order, orders, ctx) {
    let over = carryExcessOf(order, orders, ctx);
    const out = [];
    for (const c of carriedOutOf(order.id, orders, ctx).reverse()) {
      if (over < 0.005) break;
      out.push(c.job);
      over = cents(over - c.amount);
    }
    return out;
  }

  /** The carry a job counts towards what is paid, in its OWN currency: effectiveCarry with the
   *  book from ctx.orders (0 without it). */
  function carriedInOf(job, ctx) {
    const book = ctx && Array.isArray(ctx.orders) ? ctx.orders : null;
    if (!book) noteNoBook(job);
    return effectiveCarry(job, book, ctx);
  }

  /**
   * RECORD a refund the shop has ALREADY made of money paid after a void (it only records; it never
   * moves money or calls a payment provider). `refund`: `{ amount, at, method }`; `orders`: the book,
   * REQUIRED (what is owed back nets the live carries). Refused, nothing changed, when nothing is
   * owed back or the amount is not a positive figure no larger than what is.
   */
  function recordRefundAfterVoid(order, refund, orders, ctx) {
    const r = refund || {};
    const owed = owedBackOf(order, orders, ctx);
    const amount = milli(r.amount);   // to the fils: a dinar job's 0.125 refund is not 0.13
    if (!(owed > 0)) return { refused: 'nothing_owed_back', notices: [{ type: 'refused', key: 'pav.nothing_owed' }], effects: [] };
    if (!(amount > 0) || amount > owed + 0.0005) {
      return { refused: 'bad_amount', owed, notices: [{ type: 'refused', key: 'pav.bad_amount' }], effects: [] };
    }
    // A job paid only BEFORE its void has no paidAfterVoid record yet: the refund starts one.
    const pav = order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? order.paidAfterVoid : { amount: 0 };
    // An older record can say `refunded` beyond its dated refunds (#3003 Fable read): that money
    // WAS refunded, on a day nobody recorded. It becomes an undated first entry before the new one,
    // so `refunded` never falls (it used to reset to the dated sum, and owed back ROSE: 100 could be
    // refunded twice) and the journal's "no date recorded" row stays exactly as it was.
    const had = Array.isArray(pav.refunds) ? pav.refunds : [];
    const datedSum = milli(had.reduce((s, x) => s + numberOf(x && x.amount), 0));
    const undated = milli(numberOf(pav.refunded) - datedSum);
    const before = undated > 0.005 ? [{ amount: undated, at: null, method: null, undated: true }].concat(had) : had;
    const refunds = before.concat([{ amount, at: r.at || null, method: r.method || null }]);
    order.paidAfterVoid = Object.assign({}, pav, {
      refunds,
      refunded: milli(refunds.reduce((s, x) => s + numberOf(x && x.amount), 0)),
    });
    return { notices: [], effects: [{ type: 'save' }, { type: 'render' }] };
  }

  /**
   * CARRY money received after a void onto ANOTHER job the shop picked (never guessed). Writes ONLY
   * `toOrder.carriedFrom`; the voided job is not touched. `opts`: `{ id, amount, at }`; `ctx`:
   * `{ orders (REQUIRED), settings }`. Refused, nothing changed: the same job, a job that is voided,
   * credited, a quote or cancelled, one that already carries, a different currency, nothing owed
   * back, or more than is owed back right now.
   */
  function carryAfterVoid(fromOrder, toOrder, opts, ctx) {
    const o = opts || {};
    const c = ctx || {};
    needBook(c.orders);
    const no = (refused, key, extra) => Object.assign({ refused, notices: [{ type: 'refused', key }], effects: [] }, extra || {});
    if (!fromOrder || !toOrder || !o.id) return no('bad_carry', 'pav.carry_bad');
    if (fromOrder.id === toOrder.id) return no('same_job', 'pav.carry_bad');
    if (toOrder.carriedFrom && toOrder.carriedFrom.id === o.id) return { already: true, notices: [], effects: [] };
    if (toOrder.carriedFrom) return no('already_carries', 'pav.carry_already');
    if (toOrder.voidedAt || toOrder.creditedAt || toOrder.status === 'quote' || toOrder.status === 'cancelled') return no('not_open', 'pav.carry_not_open');
    const fromCur = currencyOf(fromOrder, c), toCur = currencyOf(toOrder, c);
    if (!fromCur || !toCur || fromCur !== toCur) return no('currency', 'pav.carry_currency', { from: fromCur || '?', to: toCur || '?' });
    const owed = owedBackOf(fromOrder, c.orders, c);
    const amount = milli(o.amount);   // to the fils: a Kuwaiti dinar's 0.125 carries as 0.125
    if (!(owed > 0)) return no('nothing_owed_back', 'pav.nothing_owed');
    if (!(amount > 0) || amount > owed + 0.0005) return no('bad_amount', 'pav.bad_amount', { owed });
    // No more than the picked job still has to cover: carrying 300 onto a job billed 100 would
    // count 100 there and leave 200 owed back, so it is refused as typed (#2981 second read).
    const room = roomForCarry(toOrder, c);
    if (amount > room + 0.0005) return no('over_due', 'pav.carry_over_due', { room });
    toOrder.carriedFrom = { jobId: fromOrder.id, amount, currency: fromCur || null, id: String(o.id), at: o.at || null };
    // Where it came from, as it stands NOW: a live job's money above the bill (overpaid) or a void.
    if (!(fromOrder.voidedAt || fromOrder.creditedAt) && overpaidIn(fromOrder) > 0) toOrder.carriedFrom.sourceKind = 'overpaid';
    toOrder.paymentStatus = statusOf(toOrder, c);
    // The normal effects a job that became paid owes (the paid webhook); never an email "payment
    // received": no money was received today, it moved.
    const effects = [{ type: 'save' }, { type: 'render' }];
    if (toOrder.paymentStatus === 'paid') effects.push({ type: 'order_webhook', event: 'paid' });
    effects.push({ type: 'accounting' });
    effects.push({ type: 'republish_portal' });   // the job now owes less cash
    return { carried: amount, notices: [], effects };
  }

  /** Take a carry off a job (Fix, or the shop's own undo). The money returns to "owed back". */
  // A removed carry is REMEMBERED, dated: `carriesRemoved` [{ ...carriedFrom, removedAt }], newest
  // last, never trimmed. The accounting export reverses it on that day instead of the transfer vanishing
  // from periods a shop has already imported (Dev Hub, Dec 4). `ctx.now` (ISO) is REQUIRED: this
  // file has no clock, and an undated removal is one the journal cannot place, so none is made.
  function removeCarry(job, ctx) {
    if (!job || !job.carriedFrom) return { removed: null, effects: [] };
    const now = ctx && typeof ctx.now === 'string' && ctx.now.trim() ? ctx.now : null;
    if (!now) return { removed: null, error: 'no_time', effects: [] };
    const removed = job.carriedFrom;
    const log = Array.isArray(job.carriesRemoved) ? job.carriesRemoved : [];
    log.push(Object.assign({}, removed, { removedAt: now }));
    // Never capped (#3003 Fable read): dropping the oldest entry would erase a reversal from a
    // period already exported.
    job.carriesRemoved = log;
    delete job.carriedFrom;
    job.paymentStatus = statusOf(job, ctx);
    return { removed, effects: [{ type: 'save' }, { type: 'render' }, { type: 'republish_portal' }] };   // owes more again
  }

  const api = { statusOf, isOutstanding, cashDue, cashDueRaw, recordPayment, applyStorePayment, storeAsksFirst, storePaymentAnswer, storePaidWaits, storeNotPaidWords, storePaidOffer, storePaidDay, storeNotPaid, paymentDelta, paidAboveBill, clearPayment, outboundFor, owedBackOf, owedBackBeforeCarries, paidBeforeVoidOf,
    overpaidReceipts, overpaidReceiptsGross, overpaidReversals, overpaidIn, overpaidRefunded, addOverpaid, recordRefund, manualCap, carryOwedBack: carryAfterVoid,
    carriedOutOf, carryExcessOf, carriesToUndo, carriedInOf, effectiveCarry, carryProblemOf, recordRefundAfterVoid, carryAfterVoid, removeCarry,
    logPaymentChange, paymentLogFor, lowerPaid, keepAboveBill, settleAboveBill, keepRepeatedAsk, answerAboveBill, aboveBillNow, planFloorOf, settingsAreTheShops, liveAgain, liveStatus, reverseKeptReceipt, correctionDay, resolvePaidAboveBill, minorDigitsOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytOrderPayment = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
