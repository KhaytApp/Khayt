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
 * `order.bnplLinks = [{ provider, id, amount, currency, askedAmount, jobCurrency, rate, createdAt, state, remoteStatus, checkedAt }]`
 *   provider  'tabby' | 'tamara'
 *   id        Tabby's payment.id / Tamara's order_id — what every later call takes
 *   askedAmount, currency  what the customer was asked for, in the provider's currency
 *   amount, jobCurrency    the same in the JOB's currency; rate: provider units for 1 job unit. `amount` is
 *                          the job's on purpose: an older Khayt or Mac on the same synced book adds it to
 *                          the job as it is, and so still books a new link right. Links made before
 *                          Dec 2026 have no askedAmount, and asked for the job's bare number
 *   received  { amount, currency } what came in, once it is recorded or held
 *   takenByHand { amount, currency } captured at Tabby by hand while the payment is still open there
 *   refunded  true when a part of what came in had been given back before it was booked
 *   checkFailedAt  since when the provider can't be asked; gone once a check succeeds
 *   notedFor  the notice (linkNotices) the shop has taken care of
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
    const made = {
      provider, id,
      amount: money(o.amount),
      currency: String(o.currency || 'SAR').toUpperCase(),
      createdAt: o.at || new Date().toISOString(),
      state: 'open',
    };
    // What was asked in the job's own money, and the rate: a rate changed later never moves this payment.
    if (num(o.jobAmount) > 0 && o.jobCurrency && num(o.rate) > 0) {
      Object.assign(made, { amount: num(o.jobAmount), askedAmount: money(o.amount), jobCurrency: String(o.jobCurrency).toUpperCase(), rate: num(o.rate) });
    }
    return made;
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
      if (s === 'authorised' || s === 'authorized' || s === 'partially_captured' || s === 'fully_captured'
        || s === 'partially_refunded') return 'paid';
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
   * link's amount in the job's currency (`inJob`, cameIn) — recordPayment takes the TOTAL paid, and clamps it to what was billed.
   */
  function paymentFor(order, link, today, inJob) {
    const name = link.provider === 'tamara' ? 'Tamara' : 'Tabby';
    return {
      amount: money(num(order && order.paidAmount) + num(inJob !== undefined ? inJob : link.amount)),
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
  /** The job's currency code; '' when it cannot be told. */
  function jobCode(order, c) {
    const M = global.KhaytOrderMoney;
    const code = M && typeof M.orderCurrency === 'function'
      ? M.orderCurrency(order, { settings: c.settings || {}, clients: c.clients || [] })
      : (order && order.currency) || (c.settings && c.settings.currency);
    return String(code || '').trim().toUpperCase();
  }
  /** The digits a link's money is worked to: the job's currency's, for that is what is booked. */
  function unitOf(order, link, c) {
    const Cur = global.KhaytCurrencies;
    const code = jobCode(order, c);
    const d = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
    return Math.pow(10, Number.isInteger(d) && d >= 0 ? d : 2);
  }

  /** A provider's word that it took the whole amount, when it does not say how much. */
  // Never Tabby's CLOSED: a payment closed with nothing captured is CLOSED too (docs.tabby.ai).
  const inFull = (link) => link.provider === 'tamara' && String(link.remoteStatus || '').toLowerCase() === 'fully_captured';
  /** A status that says itself that not all of the money is the shop's. */
  const inPart = (link) => /^partially_/i.test(String(link.remoteStatus || ''));

  /** What the link's customer was asked for, in the currency they pay in. */
  function askedIn(link) {
    return { amount: num(link.askedAmount) > 0 ? num(link.askedAmount) : num(link.amount), currency: String(link.currency || '').trim().toUpperCase() };
  }
  /** What came in on a link, in the currency it came in (else what it asked): for the screens. */
  function paidIn(link) { return (link && link.received) || askedIn(link || {}); }

  /**
   * WHAT CAME IN, IN THE JOB'S CURRENCY: `{ amount, received, rate, old }`, or `{ held, received }` when
   * it cannot be known, and then nothing is booked. A 100 USD job paid through a 100 SAR link was booked
   * as 100 USD, paid in full (26.67 USD had come in).
   *
   *  - `c.received`: what the provider said it took. null: it did not say; the asked amount counts only
   *    when its status says all of it was taken, else held ('amount'). Left out (a host that does not
   *    pass it on): the asked amount, but held when the status says only a part was taken or kept.
   *  - The asked amount came in, whole: exactly the link's `amount`, so rounding leaves nothing owed or owed back.
   *  - Another amount: at the LINK's rate. A link from before rates were kept (`old`): at the job's saved
   *    rate, when it was asked in the shop's currency.
   *  - No readable currency, or no rate: held ('currency', 'no_rate').
   */
  function cameIn(order, link, c) {
    const said = c.received !== undefined ? c.received : link.received;
    if ((said === null || (said === undefined && (link.heldFor === 'amount' || inPart(link)))) && !inFull(link)) return { held: 'amount', received: null };
    const got = said || askedIn(link);
    const cur = String(got.currency || '').trim().toUpperCase();
    const received = { amount: num(got.amount), currency: cur };
    if (!/^[A-Z]{3}$/.test(cur)) return { held: 'currency', received };
    if (!(received.amount > 0)) return { held: 'amount', received };
    const code = jobCode(order, c) || cur;
    const unit = unitOf(order, link, c);
    const round = (v) => Math.round((v + Number.EPSILON) * unit) / unit;
    const asked = String(link.currency || '').toUpperCase();
    const kept = num(link.askedAmount) > 0 && num(link.rate) > 0 && link.jobCurrency === code && asked === cur;
    if (kept) {
      const whole = Math.abs(received.amount - num(link.askedAmount)) < 0.0005;
      return { amount: whole ? num(link.amount) : round(received.amount / num(link.rate)), received, rate: num(link.rate), old: false };
    }
    if (cur === code) return { amount: round(received.amount), received, rate: 1, old: false };
    const base = String((c.settings && c.settings.currency) || 'SAR').toUpperCase();
    const fx = num(order && order.fxRate);
    if (cur !== base || !(fx > 0)) return { held: 'no_rate', received };
    return { amount: round(received.amount / fx), received, rate: fx, old: !(num(link.askedAmount) > 0) };
  }

  /**
   * Put a link's money on its job: what the job owes now onto it, the rest of THIS link's money kept as
   * owed back under its key (keeps), or, without overpaidWrites, the money recorded as main always did.
   * Shared by recordPaid and applyUnapplied, so both follow one rule.
   */
  function applyLinkMoney(order, link, came, today, c, P, keeps) {
    const unit = unitOf(order, link, c);
    const half = 0.5 / unit;
    const round = (v) => Math.round(num(v) * unit) / unit;
    const pay = paymentFor(order, link, today, came.amount);
    const paid = num(order.paidAmount);
    const amount = round(came.amount);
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
    const came = cameIn(order, link, c);
    if (came.held) {
      // Not known in the job's currency: nothing is booked, and the person records it (heldFor says why).
      Object.assign(link, { recordedAt: today || null, recordedAmount: 0, unapplied: true, heldFor: came.held });
      if (came.received) link.received = came.received;
      return { unapplied: true, heldFor: came.held, received: came.received, overpaid: 0, effects: [{ type: 'save' }, { type: 'render' }],
        notices: [{ type: 'bnpl_held', key: 'bnpl.held', amount: came.received ? came.received.amount : num(link.amount), currency: came.received ? came.received.currency : link.currency }] };
    }
    const amount = came.amount;
    const voided = typeof P.statusOf === 'function' && P.statusOf(order, c) === 'voided';
    const keeps = c.overpaidWrites === true && !voided && typeof P.addOverpaid === 'function' && typeof P.manualCap === 'function';
    const mark = (extra) => Object.assign(link, { recordedAt: today || null, recordedAmount: amount, received: came.received, recordedRate: came.rate }, extra || {});
    if (keeps && num(P.manualCap(order, c).owedNow) < 0.5 / unit) {
      // Nothing owed: no money moves. The link stays a REVIEW ITEM until the shop applies it to the job
      // or says it was the same payment (unappliedLinks, applyUnapplied, dismissUnapplied).
      mark({ unapplied: true });
      return { unapplied: true, overpaid: 0, effects: [{ type: 'save' }, { type: 'render' }],
        notices: [{ type: 'bnpl_already_paid', key: 'bnpl.already_paid', amount }] };
    }
    const out = applyLinkMoney(order, link, came, today, c, P, keeps);
    if (out.held) {
      // Recording it would have lowered what the job holds: held for review, as an already-paid job's.
      mark({ unapplied: true });
      return { unapplied: true, overpaid: 0, effects: out.effects,
        notices: [{ type: 'bnpl_already_paid', key: 'bnpl.already_paid', amount }] };
    }
    mark();
    // A link from an older Khayt asked for the job's bare number in the provider's currency: too little.
    if (came.old && typeof P.manualCap === 'function') {
      const owed = Math.round(num(P.manualCap(order, c).owedNow) * unit) / unit;
      if (owed > 0) {
        link.askedShort = true;
        out.notices = (out.notices || []).concat([{ type: 'bnpl_asked_short', key: 'bnpl.asked_short', amount: came.received.amount, currency: came.received.currency, owed }]);
      }
    }
    return out;
  }

  /**
   * Payments an older Khayt booked at the bare number (100 SAR as 100 USD): `[{ link, got, booked, worth }]`,
   * `worth` what came in is worth in the job's currency at its saved rate, null without one. Only SAID,
   * never changed: the shop may have put it right by hand. Until `reviewBooked`.
   */
  function bookedBare(order, ctx) {
    const c = ctx || {};
    const code = jobCode(order, c);
    const out = [];
    for (const link of order && Array.isArray(order.bnplLinks) ? order.bnplLinks : []) {
      if (!link || link.state !== 'paid' || link.received || link.unapplied || link.dismissedAt || link.reviewedAt) continue;
      const cur = String(link.currency || '').toUpperCase();
      if (!code || !/^[A-Z]{3}$/.test(cur) || cur === code || num(link.askedAmount) > 0) continue;
      const came = cameIn(order, link, { settings: c.settings, clients: c.clients });
      out.push({ link, got: { amount: num(link.amount), currency: cur },
        booked: { amount: num(link.recordedAmount) || num(link.amount), currency: code }, worth: came.held ? null : came.amount });
    }
    return out;
  }
  /** Links from an older Khayt that asked too little and are booked, while the job still owes. */
  function askedShortLinks(order, ctx) {
    const P = global.KhaytOrderPayment;
    const links = (order && Array.isArray(order.bnplLinks) ? order.bnplLinks : []).filter((l) => l && l.askedShort === true && !l.unapplied);
    if (!links.length || !P || typeof P.manualCap !== 'function') return [];
    const c = ctx || {};
    const unit = unitOf(order, null, c);
    const owed = Math.round(num(P.manualCap(order, c).owedNow) * unit) / unit;
    return owed > 0 ? links.map((link) => ({ link, owed })) : [];
  }
  /**
   * What giving `amount` back on this job is in the money its pay-later payment came in, when just one
   * such payment was booked at a rate (two may have two rates, and which one is refunded isn't known).
   */
  function refundHint(order, amount) {
    const at = (order && Array.isArray(order.bnplLinks) ? order.bnplLinks : [])
      .filter((l) => l && l.recordedAt && !l.unapplied && !l.dismissedAt && l.received);
    if (at.length !== 1 || num(amount) > num(at[0].recordedAmount) + 0.0005) return null;
    return refundIn(at[0], amount);
  }
  /** "I've checked it": the link is not listed by bookedBare again. No money moves. */
  function reviewBooked(order, linkId, now) {
    const link = (order && Array.isArray(order.bnplLinks) ? order.bnplLinks : []).find((l) => l && String(l.id) === String(linkId));
    if (!link || link.reviewedAt) return { repeat: true, effects: [] };
    link.reviewedAt = now || null;
    return { ok: true, effects: [{ type: 'save' }, { type: 'render' }] };
  }

  /**
   * What giving `amount` (the job's currency) back is in the money that came in, at the rate it came in
   * at: `{ amount, currency }`, or null when that is the same currency or not known.
   */
  function refundIn(link, amount) {
    const r = link && link.received;
    const rate = num(link && link.recordedRate);
    if (!r || !(rate > 0) || rate === 1 || !(num(amount) > 0)) return null;
    // All of it back is exactly what came in.
    if (Math.abs(num(amount) - num(link.recordedAmount)) < 0.0005) return { amount: r.amount, currency: r.currency };
    return { amount: Math.min(money(num(amount) * rate), r.amount), currency: r.currency };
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
    const came = cameIn(order, link, c);
    if (came.held) return { refused: came.held, notices: [], effects: [], overpaid: 0 };   // still not known: nothing changed
    const voided = typeof P.statusOf === 'function' && P.statusOf(order, c) === 'voided';
    const keeps = c.overpaidWrites === true && !voided && typeof P.addOverpaid === 'function' && typeof P.manualCap === 'function';
    if (!keeps && !voided && typeof P.manualCap === 'function') {
      const unit = unitOf(order, link, c);
      if (came.amount > num(P.manualCap(order, c).owedNow) + 0.5 / unit) {
        return { refused: 'over_owed', notices: [{ type: 'refused', key: 'pay.over_owed' }], effects: [], overpaid: 0 };
      }
    }
    const out = applyLinkMoney(order, link, came, today, c, P, keeps);
    if (out.held) return { refused: 'would_lower', notices: [], effects: [], overpaid: 0 };   // still held, nothing changed
    delete link.unapplied;
    delete link.heldFor;
    Object.assign(link, { received: came.received, recordedAmount: came.amount, recordedRate: came.rate });
    link.appliedAt = today || null;
    return out;
  }

  /** Can `applyUnapplied` book this link now? Not while its amount or its worth in the job's currency isn't
   *  known (applyUnapplied refuses it): the hosts then offer only "I've taken care of it". */
  function canApply(order, link, ctx) {
    return !!link && link.unapplied === true && !cameIn(order, link, ctx || {}).held;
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
   * What a check says beside the state, kept on the link for `linkNotices`. `r`: the check's answer
   * (lib/bnpl-requests.js), or a failure. True when the link changed and the book must be saved.
   */
  function noteCheck(link, r, at) {
    if (!link) return false;
    const before = JSON.stringify([link.checkFailedAt, link.takenByHand, link.refunded]);
    if (!r || !r.ok) {
      if (!link.checkFailedAt) link.checkFailedAt = at || new Date().toISOString();
    } else {
      delete link.checkFailedAt;
      if (r.takenSoFar && num(r.takenSoFar.amount) > 0) link.takenByHand = { amount: num(r.takenSoFar.amount), currency: r.takenSoFar.currency };
      else delete link.takenByHand;
      if (r.refunded === true) link.refunded = true;
    }
    return JSON.stringify([link.checkFailedAt, link.takenByHand, link.refunded]) !== before;
  }

  /** The customer had approved the payment; `updated` is Tamara's word for one partly cancelled before capture. */
  const STARTED = { tamara: ['approved', 'authorised', 'authorized', 'updated'], tabby: ['authorized'] };

  /**
   * What a job's payment links leave for the shop to do at the provider (Dev Hub, Dec 24), one per link:
   * `[{ link, kind, amount, asked, currency }]`, amounts in the money the customer paid in (null when none).
   *   'by_hand'     a part was captured by hand and the payment is still open at Tabby
   *   'part'        only a part came in and was booked; Khayt doesn't pick up a later capture
   *   'refund'      the same, because the rest was given back
   *   'unfinished'  not checked any more (WATCH_DAYS) though the customer had started paying, or it isn't
   *                 known: no check ever succeeded, or the last one failed
   * None for a cancelled or voided job. 'part', 'refund' and 'unfinished' end once the job owes nothing,
   * 'unfinished' also once a newer link was paid. A notice taken care of (`notedFor`) isn't listed again.
   */
  function linkNotices(order, ctx) {
    const c = ctx || {};
    const links = order && Array.isArray(order.bnplLinks) ? order.bnplLinks.filter((l) => l && PROVIDERS.indexOf(l.provider) >= 0) : [];
    if (!links.length || order.status === 'cancelled' || order.voidedAt || order.creditedAt) return [];
    const t = c.now ? Date.parse(c.now) : Date.now();
    const P = global.KhaytOrderPayment;
    const settled = P && typeof P.manualCap === 'function'
      ? num(P.manualCap(order, c).owedNow) < 0.5 / unitOf(order, null, c) : order.paymentStatus === 'paid';
    const made = (l) => Date.parse(l.createdAt || '');
    const out = [];
    for (const link of links) {
      const asked = askedIn(link);
      let kind = null, money0 = null;
      if (link.state === 'open') {
        const age = t - made(link);
        if (!(age >= 0)) continue;
        if (age <= WATCH_DAYS * 86400000) { if (link.takenByHand) { kind = 'by_hand'; money0 = link.takenByHand; } }
        else if (!settled && !links.some((l) => l !== link && l.state === 'paid' && made(l) > made(link))) {
          const s = String(link.remoteStatus || '').toLowerCase();
          if (!s || link.checkFailedAt || STARTED[link.provider].indexOf(s) >= 0) kind = 'unfinished';
        }
      } else if (link.state === 'paid' && link.recordedAt && !link.unapplied && !link.dismissedAt && !settled && link.received
        && String(link.received.currency || '').toUpperCase() === asked.currency && num(link.received.amount) < asked.amount - 0.0005) {
        kind = link.refunded === true ? 'refund' : 'part';
        money0 = link.received;
      }
      if (kind && link.notedFor !== kind) out.push({ link, kind, amount: money0 ? num(money0.amount) : null, asked: asked.amount, currency: money0 ? money0.currency : asked.currency });
    }
    return out;
  }
  /** "I've taken care of it": that notice is not listed for the link again. No money moves. */
  function takenCare(order, linkId, kind) {
    const link = (order && Array.isArray(order.bnplLinks) ? order.bnplLinks : []).find((l) => l && String(l.id) === String(linkId));
    if (!link || !kind || link.notedFor === kind) return { repeat: true, effects: [] };
    link.notedFor = String(kind);
    return { ok: true, effects: [{ type: 'save' }, { type: 'render' }] };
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

  const api = { WATCH_DAYS, TAMARA_AUTO_CAPTURE_DAYS, linkRecord, addLink, linksToCheck, nextStep, paymentFor, cameIn, paidIn, recordPaid, canApply, bookedBare, reviewBooked, askedShortLinks, refundIn, refundHint, unappliedLinks, applyUnapplied, dismissUnapplied, noteCheck, linkNotices, takenCare, settle,
    tabbyBase, linksToCapture, captureShipping };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.KhaytBnplConfirm = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
