'use strict';
/**
 * Finishing a buy-now-pay-later payment the shop sent a link for (KhaytBnplConfirm).
 *
 * ── WHY ───────────────────────────────────────────────────────────────────
 *
 * Khayt made Tabby and Tamara checkout links and stopped there. Both providers
 * need the MERCHANT to act once the customer has paid, and nothing in Khayt did:
 *
 *   - Tamara: an order the customer approved has to be AUTHORISED by the
 *     merchant (POST /orders/{id}/authorise). "Order was not authorised within
 *     72 hours" → expired: the customer paid their first instalment and the
 *     shop has no sale. (docs.tamara.co, Online Order Status Flow.) Capture is
 *     a later step, at shipment; Tamara captures by itself 21 days after
 *     authorisation.
 *   - Tabby: an AUTHORIZED payment has to be CAPTURED
 *     (POST /api/v2/payments/{id}/captures). "Only captured payments are settled
 *     to you"; Tabby captures by itself only after 21 days.
 *
 * Tamara was told to notify https://khaytapp.com/notify — a static website that
 * cannot receive a POST — and Khayt has no public server of its own. So instead
 * of waiting to be told, the app ASKS: while it is open it checks each link it
 * made, takes the step the provider is waiting for, and records the payment on
 * the job the way the Record Payment dialog does.
 *
 * Pure: no network, no store. The host fetches the provider's status, asks
 * `nextStep` what to do, performs it, and records the result with `settle`.
 *
 * ── THE LINK ON THE JOB ───────────────────────────────────────────────────
 *
 * `order.bnplLinks = [{ provider, id, amount, currency, createdAt, state, remoteStatus, checkedAt }]`
 *   provider  'tabby' | 'tamara'
 *   id        Tabby's payment.id / Tamara's order_id — what every later call takes
 *   state     'open' (still being watched) | 'paid' (recorded on the job) | 'closed' (expired, declined…)
 */
(function (global) {
  const PROVIDERS = ['tabby', 'tamara'];
  // Tamara: a checkout not completed within 30 minutes expires, an approved order not
  // authorised within 72 hours expires. Tabby captures by itself after 21 days. Past
  // 30 days there is nothing left for Khayt to do, so a link stops being checked.
  const WATCH_DAYS = 30;

  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const money = (v) => Math.round(num(v) * 100) / 100;

  /** The record a new link leaves on its job, or null when the provider gave no id to follow. */
  function linkRecord(provider, created, opts) {
    const o = opts || {};
    if (PROVIDERS.indexOf(provider) < 0 || !created) return null;
    const id = provider === 'tamara' ? created.orderId : created.paymentId;
    if (!id || typeof id !== 'string') return null;
    return {
      provider, id,
      amount: money(o.amount),
      currency: String(o.currency || 'SAR').toUpperCase(),
      createdAt: o.at || new Date().toISOString(),
      state: 'open',
    };
  }

  /** Add (or refresh) a link on an order; the same provider id is never listed twice. */
  function addLink(order, link) {
    if (!order || !link) return order;
    const list = Array.isArray(order.bnplLinks) ? order.bnplLinks.filter((l) => l && !(l.provider === link.provider && l.id === link.id)) : [];
    list.push(link);
    order.bnplLinks = list;
    return order;
  }

  /** Links still worth asking about: open, and younger than the watch window. */
  function linksToCheck(orders, now) {
    const t = now ? Date.parse(now) : Date.now();
    const out = [];
    for (const order of Array.isArray(orders) ? orders : []) {
      if (!order || !Array.isArray(order.bnplLinks)) continue;
      for (const link of order.bnplLinks) {
        if (!link || link.state !== 'open' || PROVIDERS.indexOf(link.provider) < 0) continue;
        const age = t - Date.parse(link.createdAt || '');
        if (!(age >= 0) || age > WATCH_DAYS * 86400000) continue;
        out.push({ orderId: order.id, link });
      }
    }
    return out;
  }

  /**
   * What to do about a link, from the provider's own status.
   *   'wait'      the customer has not finished (or the provider is mid-way)
   *   'authorise' Tamara approved: the merchant must authorise (within 72 h)
   *   'capture'   Tabby authorised: the merchant must capture to be settled
   *   'paid'      nothing left to do; record the payment
   *   'closed'    it will never be paid (expired, declined, rejected, cancelled)
   *
   * Statuses compared case-blind: Tabby's API answers "AUTHORIZED", its webhooks "authorized".
   */
  function nextStep(provider, status) {
    const s = String(status || '').toLowerCase();
    if (provider === 'tamara') {
      if (s === 'approved') return 'authorise';
      if (s === 'authorised' || s === 'authorized' || s === 'partially_captured' || s === 'fully_captured') return 'paid';
      if (s === 'expired' || s === 'declined' || s === 'canceled' || s === 'cancelled'
        || s === 'fully_refunded' || s === 'refunded') return 'closed';
      return 'wait';                                        // new, or anything Tamara adds later
    }
    if (provider === 'tabby') {
      if (s === 'authorized') return 'capture';
      if (s === 'closed') return 'paid';
      if (s === 'rejected' || s === 'expired') return 'closed';
      return 'wait';                                        // created
    }
    return 'wait';
  }

  /**
   * The payment to record when a link is paid: what was already paid on the job plus the
   * link's amount — recordPayment takes the TOTAL paid, and clamps it to what was billed.
   */
  function paymentFor(order, link, today) {
    const name = link.provider === 'tamara' ? 'Tamara' : 'Tabby';
    return {
      amount: money(num(order && order.paidAmount) + num(link.amount)),
      method: name,
      paidAt: today || null,
    };
  }

  /**
   * RECORD a confirmed Tabby/Tamara payment on its job (#3139). The provider has the customer's money, so
   * it is never refused (`received`). What goes onto the job is what it OWES NOW (lib/order-payment.js
   * manualCap: the bill less credit notes, gift cards and carries, less what is paid); the rest of THIS
   * link's money is received above the bill, OWED BACK to the customer (`order.overpaid`, the #2981 rule,
   * under the link's key), as the customer's portal does (lib/portal-owner.js recordPortalPayment).
   * Before this the excess was cut by the cap and lost: a link made for 1150 on a job then cut to 1000.
   *
   * ONCE PER LINK (#3141 review): the link is marked `recordedAt` / `recordedAmount` when it is recorded,
   * and a link already marked changes nothing (`repeat`), so a second check, or the same link confirmed
   * on two computers and synced, never adds money or invents owed-back money.
   *
   * A JOB ALREADY PAID IN FULL (by hand, before the link was confirmed): NO money is moved (#3141 review:
   * the decision). The link is marked recorded with `unapplied: true` and the shop is told
   * (`bnpl.already_paid`: the provider says it was paid, and the job is already paid; check for a double
   * payment), to refund or settle it themselves.
   *
   * A voided job takes it all, as before (paidAfterVoid). `ctx`: `{ settings, orders, overpaidWrites }`.
   * Without `overpaidWrites` (an app that does not keep overpaid money yet) the money is recorded exactly
   * as before. At the currency's own digits (a Kuwaiti dinar's 0.345 is kept as 0.345). Returns
   * recordPayment's answer with `overpaid` (kept as owed back, 0 when none), and `repeat` / `unapplied`.
   */
  /** The digits a link's money is worked to: its own currency's, else the job's, else the shop's (#3141). */
  function unitOf(order, link, c) {
    const Cur = global.KhaytCurrencies;
    const M = global.KhaytOrderMoney;
    const code = (link && link.currency)
      || (M && typeof M.orderCurrency === 'function' ? M.orderCurrency(order, { settings: c.settings || {}, clients: c.clients || [] }) : '')
      || (c.settings && c.settings.currency) || '';
    const d = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
    return Math.pow(10, Number.isInteger(d) && d >= 0 ? d : 2);
  }

  /**
   * Put a link's money on its job: what the job owes now onto it, the rest of THIS link's money kept as
   * owed back under its key (keeps), or, without overpaidWrites, the money recorded as main always did.
   * Shared by recordPaid and applyUnapplied, so both follow one rule.
   */
  function applyLinkMoney(order, link, today, c, P, keeps) {
    const unit = unitOf(order, link, c);
    const half = 0.5 / unit;
    const round = (v) => Math.round(num(v) * unit) / unit;
    const pay = paymentFor(order, link, today);
    const paid = num(order.paidAmount);
    const amount = round(link.amount);
    const owedNow = keeps ? num(P.manualCap(order, c).owedNow) : amount;
    const toJob = keeps ? Math.min(amount, round(owedNow)) : amount;
    // NOTHING goes onto the job (it owes nothing now): the payment is NOT recorded on it at all (#3141
    // re-check). recordPayment at the job's own paid figure would cap it at the bill and cut money the job
    // already held (paid 1000, price then cut to 900: 100 gone), and rewrite its method and date. Only the
    // link's own money is kept, owed back.
    let r = { notices: [], effects: [{ type: 'save' }, { type: 'render' }] };
    if (toJob >= half) {
      // The whole job, deeply: recordPayment pushes onto arrays in place (the payment log), so a shallow
      // copy would keep the row it wrote (#3141 approval note).
      const snapshot = JSON.parse(JSON.stringify(order));
      r = P.recordPayment(order, Object.assign({}, pay, { amount: round(paid + toJob) }),
        { today: today || null, settings: c.settings, clients: c.clients, orders: c.orders, received: true }) || {};
      // A GUARD: a confirmed payment never LOWERS what the job holds (on an app without overpaidWrites a
      // job already paid above its bill would be capped). If the cap would, the job is put back EXACTLY as
      // it was and the link is HELD for the shop to review (`held`), its money moved nowhere.
      if (num(order.paidAmount) < paid - half) {
        for (const k of Object.keys(order)) delete order[k];
        Object.assign(order, snapshot);
        return { held: true, overpaid: 0, notices: [], effects: [{ type: 'save' }, { type: 'render' }] };
      }
    }
    // Only what THIS link brought: what it added to the job, and the rest of its own money above the
    // bill (never an excess the job held before it, #3141 review).
    const added = Math.max(0, num(order.paidAmount) - paid);
    const excessRaw = Math.min(amount, amount - added);
    const excess = round(excessRaw);
    let overpaid = 0;
    if (keeps && excessRaw > half && excess > 0
      && P.addOverpaid(order, { key: `bnpl:${link.provider}:${link.id}`, at: today || null, amount: excess, method: pay.method })) overpaid = excess;
    const notices = (r.notices || []).concat(overpaid > 0 ? [{ type: 'overpaid', key: 'pay.overpaid', amount: overpaid }] : []);
    return Object.assign({}, r, { overpaid, notices });
  }

  function recordPaid(order, link, today, ctx) {
    const c = ctx || {};
    const P = global.KhaytOrderPayment;
    if (!order || !link || !P || typeof P.recordPayment !== 'function') return { refused: 'unavailable', notices: [], effects: [], overpaid: 0 };
    if (link.recordedAt) return { repeat: true, notices: [], effects: [], overpaid: 0 };
    const unit = unitOf(order, link, c);
    const amount = Math.round(num(link.amount) * unit) / unit;
    const voided = typeof P.statusOf === 'function' && P.statusOf(order, c) === 'voided';
    const keeps = c.overpaidWrites === true && !voided && typeof P.addOverpaid === 'function' && typeof P.manualCap === 'function';
    const mark = (extra) => Object.assign(link, { recordedAt: today || null, recordedAmount: amount }, extra || {});
    if (keeps && num(P.manualCap(order, c).owedNow) < 0.5 / unit) {
      // Nothing owed: no money moves. The link stays a REVIEW ITEM until the shop applies it to the job
      // or says it was the same payment (unappliedLinks, applyUnapplied, dismissUnapplied).
      mark({ unapplied: true });
      return { unapplied: true, overpaid: 0, effects: [{ type: 'save' }, { type: 'render' }],
        notices: [{ type: 'bnpl_already_paid', key: 'bnpl.already_paid', amount }] };
    }
    const out = applyLinkMoney(order, link, today, c, P, keeps);
    if (out.held) {
      // Recording it would have lowered what the job holds: held for review, as an already-paid job's.
      mark({ unapplied: true });
      return { unapplied: true, overpaid: 0, effects: out.effects,
        notices: [{ type: 'bnpl_already_paid', key: 'bnpl.already_paid', amount }] };
    }
    mark();
    return out;
  }

  /**
   * The job's links recorded with NO money moved (the job was already paid) that the shop has not yet
   * applied or dismissed: a lasting review item on the job's money panel and in the attention list (#3141
   * review), never a link left off the book in silence.
   */
  function unappliedLinks(order) {
    const list = order && Array.isArray(order.bnplLinks) ? order.bnplLinks : [];
    return list.filter((l) => l && l.unapplied === true && !l.dismissedAt && !l.appliedAt);
  }

  /**
   * APPLY an unapplied link to its job now, by the same rule as recordPaid: what the job owes now onto it,
   * the rest of the link's money owed back to the customer (so a real double payment ends up owed back,
   * to refund). Clears `unapplied` and marks `appliedAt`. Once: a link already applied or dismissed changes
   * nothing (`repeat`). Without overpaidWrites a link above what is owed is refused (`over_owed`), never cut.
   */
  function applyUnapplied(order, linkId, today, ctx) {
    const c = ctx || {};
    const P = global.KhaytOrderPayment;
    const link = unappliedLinks(order).find((l) => String(l.id) === String(linkId));
    if (!link) return { repeat: true, notices: [], effects: [], overpaid: 0 };
    if (!P || typeof P.recordPayment !== 'function') return { refused: 'unavailable', notices: [], effects: [], overpaid: 0 };
    const voided = typeof P.statusOf === 'function' && P.statusOf(order, c) === 'voided';
    const keeps = c.overpaidWrites === true && !voided && typeof P.addOverpaid === 'function' && typeof P.manualCap === 'function';
    if (!keeps && !voided && typeof P.manualCap === 'function') {
      const unit = unitOf(order, link, c);
      if (num(link.amount) > num(P.manualCap(order, c).owedNow) + 0.5 / unit) {
        return { refused: 'over_owed', notices: [{ type: 'refused', key: 'pay.over_owed' }], effects: [], overpaid: 0 };
      }
    }
    const out = applyLinkMoney(order, link, today, c, P, keeps);
    if (out.held) return { refused: 'would_lower', notices: [], effects: [], overpaid: 0 };   // still held, nothing changed
    delete link.unapplied;
    link.appliedAt = today || null;
    return out;
  }

  /** "It was the same payment": the link is marked `dismissedAt` and NO money moves. Once. */
  function dismissUnapplied(order, linkId, now) {
    const link = unappliedLinks(order).find((l) => String(l.id) === String(linkId));
    if (!link) return { repeat: true, effects: [] };
    link.dismissedAt = now || null;
    return { ok: true, effects: [{ type: 'save' }, { type: 'render' }] };
  }

  /** Mark a link after a check. Returns the link (mutated) for convenience. */
  function settle(link, state, remoteStatus, at) {
    if (!link) return link;
    if (state === 'paid' || state === 'closed') link.state = state;
    if (remoteStatus != null) link.remoteStatus = String(remoteStatus);
    link.checkedAt = at || new Date().toISOString();
    return link;
  }

  /**
   * Tabby's API host for a link. Tabby runs one per region and a merchant must
   * call its own: "Use the base URL that matches the merchant's region for
   * every call"; a KSA key on api.tabby.ai can fail with 404/403
   * (docs.tabby.ai, API overview). A link in riyals is a Saudi merchant's.
   */
  function tabbyBase(currency) {
    return String(currency || '').toUpperCase() === 'SAR'
      ? 'https://api.tabby.sa/api/v2'
      : 'https://api.tabby.ai/api/v2';
  }

  // Tamara captures an authorised order by itself 21 days after authorisation
  // (docs.tamara.co, Capture Order); past that, there is nothing to capture.
  const TAMARA_AUTO_CAPTURE_DAYS = 21;

  /** When the job left the shop: shipped, or handed over (a pickup is never "shipped"). */
  const fulfilledAt = (order) => (order && (order.shippedAt || order.deliveredAt)) || null;

  /**
   * Tamara links Khayt authorised whose job has now gone out. Capture is what
   * tells Tamara the order was fulfilled; it is the merchant's step, at
   * shipment, and settles the shop sooner than Tamara's own capture at 21 days.
   */
  function linksToCapture(orders, now) {
    const t = now ? Date.parse(now) : Date.now();
    const out = [];
    for (const order of Array.isArray(orders) ? orders : []) {
      if (!order || !Array.isArray(order.bnplLinks) || !fulfilledAt(order)) continue;
      for (const link of order.bnplLinks) {
        if (!link || link.provider !== 'tamara' || link.state !== 'paid') continue;
        if (link.capturedAt || link.captureDone) continue;
        const s = String(link.remoteStatus || '').toLowerCase();
        if (s !== 'authorised' && s !== 'authorized') continue;
        const since = Date.parse(link.authorisedAt || link.checkedAt || link.createdAt || '');
        const age = t - since;
        if (!(age >= 0) || age > TAMARA_AUTO_CAPTURE_DAYS * 86400000) continue;
        out.push({ orderId: order.id, link });
      }
    }
    return out;
  }

  /** The shipping_info Tamara's capture requires, from what the job knows. */
  function captureShipping(order) {
    const at = Date.parse(fulfilledAt(order) || '');
    const clip = (v, n) => String(v || '').trim().slice(0, n);
    const out = {
      shipped_at: new Date(Number.isFinite(at) ? at : Date.now()).toISOString(),
      shipping_company: clip(order && (order.courierName || order.carrier), 100) || 'Own delivery',
    };
    const num = clip(order && order.trackingNumber, 100);
    if (num) out.tracking_number = num;
    const url = clip(order && order.trackingUrl, 1024);
    if (/^https:\/\//i.test(url)) out.tracking_url = url;
    return out;
  }

  const api = { WATCH_DAYS, TAMARA_AUTO_CAPTURE_DAYS, linkRecord, addLink, linksToCheck, nextStep, paymentFor, recordPaid, unappliedLinks, applyUnapplied, dismissUnapplied, settle,
    tabbyBase, linksToCapture, captureShipping };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.KhaytBnplConfirm = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
