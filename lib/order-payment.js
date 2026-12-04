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
    const gross = dueOf(order, ctx);
    const credited = creditedOf(order, ctx);
    const giftCard = numberOf(order && order.giftCardDiscount);
    const round = (n) => Math.round(n * 100) / 100;
    return {
      gross: round(gross), credited: round(credited), giftCard: round(giftCard),
      cash: round(Math.max(0, gross - credited - giftCard)),
    };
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

    const price = numberOf(order.price);
    if (price === 0) return order.paymentStatus || 'paid';

    const credited = creditedOf(order, ctx);
    const due = Math.max(0, dueOf(order, ctx) - credited);
    const paid = numberOf(order.paidAmount) + numberOf(order.giftCardDiscount);

    if (due <= 0) return 'paid';
    if (paid <= 0) return 'unpaid';
    return paid >= due ? 'paid' : 'partial';
  }

  /** True when there is still money to collect on this order. */
  function isOutstanding(order, ctx) {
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
  function recordPayment(order, payment, ctx) {
    const p = payment || {};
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
    if (order && typeof order.instalmentBase === 'number' && rows.length) {
      const floor = Math.round((order.instalmentBase + rows
        .filter((r) => r && r.paid && r.recorded === true && r.covered !== true)
        .reduce((sum, r) => sum + numberOf(r.amount), 0)) * 100) / 100;
      if (numberOf(p.amount) < floor - 0.005) {
        return {
          refused: 'plan_recorded',
          floor,
          notices: [{ type: 'refused', key: 'pay.plan_recorded' }],
          effects: [{ type: 'toast_refused', key: 'pay.plan_recorded' }],
        };
      }
    }

    // Money RECEIVED on a voided or credited invoice is never capped at the bill (#2960 read,
    // HIGH 2): 400 of 500 paid, then 300 online, is 700 in, and all 300 is owed back.
    order.paidAmount = (voided && c.received === true)
      ? Math.max(0, numberOf(p.amount))
      : Math.min(Math.max(0, numberOf(p.amount)), billed);
    // JUDGED AGAINST THE GROSS, and said so on the record. An order settled
    // before this rule had its payment capped at the price, and is
    // grandfathered as settled (`KhaytOrderMoney.settledBeforeTaxOnTop`); one
    // recorded from now on carries this stamp and never is.
    order.paidGross = true;
    order.paymentMethod = p.method || null;
    order.paidAt = p.paidAt || c.today || null;
    if (!voided) logPaymentChange(order, paidBefore, order.paidAmount, order.paidAt, order.paymentMethod, paidAtBefore);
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
    return { notices, effects };
  }

  /**
   * Undo a payment: the money was never received, or was recorded against the
   * wrong job.
   *
   * `unpaid` outright rather than derived, because a gift card or a credit note
   * still on the order would otherwise make "clear the payment" leave it
   * reading as paid — and somebody clearing a payment means the order is owed.
   */
  function clearPayment(order) {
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
    order.paidAmount = 0;
    order.paidGross = true;
    order.paymentMethod = null;
    order.paidAt = null;
    order.paymentStatus = 'unpaid';
    // "Never received, or on the wrong job": nothing to date on a statement either.
    if (Array.isArray(order.paymentLog)) order.paymentLog = [];
    // The plan's base is the cash the order held when the plan was made. That
    // is the cash being cleared, so it is cleared too — or the next collection
    // adds it back (`instalmentBase + collected`).
    if (order.instalmentBase != null) order.instalmentBase = 0;
    return {
      notices: [],
      effects: [{ type: 'save' }, { type: 'render' }, { type: 'toast_cleared' }],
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

  function logPaymentChange(order, before, after, at, method, beforeAt) {
    if (!order || typeof order !== 'object') return;
    const delta = Math.round((numberOf(after) - numberOf(before)) * 100) / 100;
    if (Math.abs(delta) < 0.005) return;
    if (!Array.isArray(order.paymentLog)) {
      order.paymentLog = numberOf(before) > 0.005
        ? [{ at: dayOnly(beforeAt !== undefined ? beforeAt : order.paidAt) || dayOnly(order.date), amount: Math.round(numberOf(before) * 100) / 100, method: null, combined: true }]
        : [];
    }
    order.paymentLog.push({ at: dayOnly(at), amount: delta, method: method || null });
  }

  /**
   * The job's payments as dated entries, or null when there is no log or it does not add up to
   * what the job holds (`paidAmount`, less money received after a void). Never a guess.
   */
  function paymentLogFor(order) {
    const log = order && Array.isArray(order.paymentLog) ? order.paymentLog : null;
    if (!log || !log.length) return null;
    const afterVoid = order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? numberOf(order.paidAfterVoid.amount) : 0;
    const held = Math.max(0, numberOf(order.paidAmount) - afterVoid);
    const sum = log.reduce((s, e) => s + numberOf(e && e.amount), 0);
    if (Math.abs(sum - held) >= 0.005) return null;
    return log.map((e) => ({ at: dayOnly(e.at), amount: numberOf(e.amount), combined: e.combined === true }));
  }

  /**
   * What is owed back to the customer for money received after a void (`paidAfterVoid`), less the
   * refunds the shop has recorded. 0 when nothing is (#2960, Figma 220:151).
   */
  function owedBackOf(order) {
    const pav = order && order.paidAfterVoid;
    if (!pav || typeof pav !== 'object') return 0;
    return Math.max(0, Math.round((numberOf(pav.amount) - numberOf(pav.refunded)) * 100) / 100);
  }

  /**
   * RECORD a refund the shop has ALREADY made of money paid after a void (Dev Hub, Dec 3: it only
   * records; it never moves money or calls a payment provider). `refund`: `{ amount, at, method }`.
   * Refused (nothing changed) when nothing is owed back, or the amount is not a positive figure
   * no larger than what is. The voided invoice itself is never touched.
   */
  function recordRefundAfterVoid(order, refund) {
    const r = refund || {};
    const owed = owedBackOf(order);
    const amount = Math.round(numberOf(r.amount) * 100) / 100;
    if (!(owed > 0)) return { refused: 'nothing_owed_back', notices: [{ type: 'refused', key: 'pav.nothing_owed' }], effects: [] };
    if (!(amount > 0) || amount > owed + 0.005) {
      return { refused: 'bad_amount', owed, notices: [{ type: 'refused', key: 'pav.bad_amount' }], effects: [] };
    }
    const pav = order.paidAfterVoid;
    const refunds = (Array.isArray(pav.refunds) ? pav.refunds : []).concat([{ amount, at: r.at || null, method: r.method || null }]);
    order.paidAfterVoid = Object.assign({}, pav, {
      refunds,
      refunded: Math.round(refunds.reduce((s, x) => s + numberOf(x && x.amount), 0) * 100) / 100,
    });
    return { notices: [], effects: [{ type: 'save' }, { type: 'render' }] };
  }

  const api = { statusOf, isOutstanding, cashDue, recordPayment, clearPayment, outboundFor, owedBackOf, recordRefundAfterVoid,
    logPaymentChange, paymentLogFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytOrderPayment = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
