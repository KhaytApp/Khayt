'use strict';
/**
 * What the customer's tracking link should say, and whether to send it.
 *
 * A published job carries a `trackingToken`, and the customer watches a page at
 * that token. Every time the job moves, the page has to be republished or it
 * goes on saying the job is printing after it has been collected.
 *
 * `buildPortalPayload` and `republishPortalIfPublished` lived in
 * `renderer/integrations.js`, so the Mac app — which refuses any move it cannot
 * carry out whole — refused every move on a published job. A shop that had
 * published anything could not run its board on the Mac.
 *
 * The third lift of the same shape, after `lib/telegram-message.js` and
 * `lib/order-email.js`, and the split is the same: the REQUEST is here and the
 * TRANSPORT is not. Electron PUTs it from its main process through
 * `lib/cloud-client.js`; the Mac PUTs the same bytes with URLSession.
 *
 * PURE: no DOM, no network, and no clock of its own — `ctx.now` is the current
 * time in milliseconds, because the trial window is judged against it.
 */
(function (global) {

  const sibling = (name) =>
    (typeof globalThis !== 'undefined' ? globalThis[name] : undefined);

  /**
   * The stage words the portal page prints.
   *
   * English only, and deliberately: they are the renderer's own constant moved
   * across unchanged. The portal page is the customer's, and translating these
   * is a job for whoever translates that page, not a thing to invent here
   * where it would silently disagree with what the page already renders.
   */
  const STATUS_LABELS = {
    quote: 'Quote', pending: 'Pending', on_hold: 'On hold',
    printing: 'Printing', post: 'Post-processing', qc: 'Final checks',
    completed: 'Completed', delivered: 'Delivered',
  };

  /** Where a status sits on the customer's five-step timeline. */
  const STAGE_BY_STATUS = {
    pending: 0, queued: 0, accepted: 0, received: 0, ordered: 0,
    printing: 1, post: 2, qc: 2, completed: 3, delivered: 4,
  };

  /**
   * Is this job's link live, and should a move refresh it?
   *
   * The renderer's guards, in the order it applied them: published at all, a
   * token to publish under, cloud switched on with a shop id, and a portal
   * trial that has not run out.
   *
   * ── THE TRIAL, AND WHY A MISSING CLOCK MEANS YES ──────────────────────────
   *
   * `republishPortalIfPublished` returns early when the trial has lapsed, so
   * nothing is sent. `order-status.outboundFor` never checked the trial at
   * all, which means the two disagreed: a move on a published job was reported
   * as reaching the customer's link when it would have reached nobody. On the
   * Mac that is a move REFUSED for a message that was never going to be sent.
   *
   * Judging the trial needs a clock, and `outboundFor` promises it has none.
   * So `ctx.now` is optional: given one this answers the true thing; without
   * one it assumes the link is live, which is exactly what `outboundFor` did
   * before. It cannot report LESS than the transport will send, which is the
   * direction that matters — over-reporting refuses a move, under-reporting
   * makes one and silently drops the message.
   *
   * While `KhaytCloudPlans.BETA_FREE` is true every shop's trial is `available`
   * anyway, so today this is the same answer either way.
   */
  function wouldRefresh(order, ctx) {
    const c = ctx || {};
    const cloud = (c.settings || {}).cloud || {};
    const o = order || {};
    if (!o.cloudPublished || !o.trackingToken) return false;
    if (!cloud.enabled || !cloud.shopId) return false;

    const trial = trialState(cloud, c.now);
    if (trial && !trial.available) return false;
    return true;
  }

  /** The trial as the renderer computes it, or null when it cannot be judged. */
  function trialState(cloud, now) {
    if (now === undefined || now === null) return null;
    const Trial = sibling('KhaytPortalTrial');
    if (!Trial) return null;
    const Plans = sibling('KhaytCloudPlans');
    return Trial.portalTrialState({
      betaFree: Plans ? Plans.isBetaFree() : true,
      subscribed: cloud.planActive === true,
      startedAt: cloud.portalTrialStartedAt || null,
      now,
    });
  }

  /**
   * The money symbol the portal prints beside a job's figures: the JOB's currency
   * (`orderCurrency`: the job's own, then its client's, then the shop's), as
   * `renderer/currency.js` picks a symbol. Every figure on the page is in the job's
   * currency, so a euro job priced 80 read "80.00 SAR" while it printed the shop's.
   * Without the money module, or for a code the table does not know, the shop's.
   */
  function symbolFor(settings, order, clients) {
    const table = (sibling('KhaytCurrencies') || {}).CURRENCIES || {};
    const Money = sibling('KhaytOrderMoney');
    const code = (order && Money && typeof Money.orderCurrency === 'function')
      ? Money.orderCurrency(order, { settings: settings || {}, clients: clients || [] }, table)
      : (settings || {}).currency;
    const cur = table[code] || table[(settings || {}).currency] || table.SAR;
    return cur ? cur.symbol : '';
  }

  /**
   * The document's number, by the rule the invoice prints it with. Both apps
   * load `invoice-document.js` (and `order-new.js`, which it asks) as globals;
   * Node requires it. Without it — a host that loads neither — the field the
   * portal always carried.
   */
  function invoiceNoFor(order, settings) {
    let Doc = sibling('KhaytInvoiceDocument');
    if (!Doc && typeof require === 'function') {
      try { Doc = require('./invoice-document.js'); } catch (e) { Doc = null; }
    }
    try {
      if (Doc && typeof Doc.documentNumber === 'function') return Doc.documentNumber(order, settings);
    } catch (e) { /* fall through */ }
    return order.invoiceNumber || order.invoiceNum || order.id;
  }

  /** Paid or not, by the one rule both apps already share. */
  function isPaid(order, settings, orders, clients) {
    const Pay = sibling('KhaytOrderPayment');
    // With the settings: a tax-added shop is paid at price + tax.
    if (Pay) return Pay.statusOf(order, { settings: settings || undefined, clients: clients || [], orders }) === 'paid';
    return (order || {}).paymentStatus === 'paid';
  }

  /** A sibling module: the global both apps load, or Node's require. */
  function moduleOf(globalName, file) {
    const m = sibling(globalName);
    if (m) return m;
    if (typeof require === 'function') {
      try { return require(file); } catch (e) { return null; }
    }
    return null;
  }

  /** What the customer's shipping card may say about a status. */
  const SHIPPING_CARD_STATUSES = ['label_created', 'in_transit', 'out_for_delivery', 'delivered', 'exception'];

  /**
   * The order's shipping card (Cloud #186), from `KhaytCarriers.projectShipping`
   * — or null when there is nothing to show (nothing shipped, no carrier module).
   *
   * The payload is public, so only what the customer's card draws: the
   * carrier's name in the customer's language (at most 60), a status from the
   * five the card knows, the tracking number (at most 100) and an https link.
   * The history stays in the book. A field the order does not have is left
   * out, never sent as null.
   */
  const TRACKING_URL_MAX = 500;

  function shippingFor(order, client, settings) {
    const Carriers = moduleOf('KhaytCarriers', './carriers.js');
    if (!Carriers || typeof Carriers.projectShipping !== 'function') return null;
    const p = Carriers.projectShipping(order);
    if (!p) return null;
    const shopLang = (settings || {}).lang;
    const Wa = moduleOf('KhaytWhatsappMessage', './whatsapp-message.js');
    const lang = (Wa && typeof Wa.customerLanguage === 'function')
      ? Wa.customerLanguage(client, shopLang)
      : (shopLang === 'en' ? 'en' : 'ar');
    const out = {};
    const label = p.carrierLabel;
    const name = (label && typeof label === 'object') ? (label[lang] || label.en || label.ar) : label;
    if (typeof name === 'string' && name.trim()) out.carrier = name.trim().slice(0, 60);
    if (SHIPPING_CARD_STATUSES.indexOf(p.shippingStatus) !== -1) out.status = p.shippingStatus;
    if (p.trackingNumber != null && String(p.trackingNumber).trim()) {
      out.trackingNumber = String(p.trackingNumber).trim().slice(0, 100);
    }
    // Cloud drops a trackingUrl over 500 characters rather than cut it into a
    // broken link, so leave it out here too — a long Arabic tracking number
    // percent-encodes to ~650. The card then shows the number without a button.
    if (typeof p.trackingUrl === 'string' && /^https:\/\//i.test(p.trackingUrl)
      && p.trackingUrl.length <= TRACKING_URL_MAX) out.trackingUrl = p.trackingUrl;
    return out;
  }

  /**
   * The payload for a job, with NO guards — what the portal page will show.
   *
   * Separate from `requestFor` because the guards belong to the REFRESH, not to
   * the payload. A first publish mints the token and sets `cloudPublished`
   * afterwards, so at the moment it builds its payload the job fails every one
   * of those conditions. One builder, two callers, and the caller that needs
   * the guards asks for them by name.
   *
   * `ctx`: `{ settings, clients, shopName, shopAddress, stages }`.
   *
   *   `shopName` / `shopAddress`  the shop in the language it reads — the
   *                              renderer's `shopField('biz')` and `('addr')`.
   *   `stages`                   the five timeline words, in the customer's
   *                              order: received, printing, finishing, done,
   *                              ready. The renderer reads them from `t()`.
   *
   * Returns `{ kind, payload, customerEmail }`, plus `due` (dueFor) when something is asked
   * for, plus `intakeId` when the job
   * came from an intake request (the quote form's or a web-store order). It
   * is a TOP-LEVEL field of the publish body, never inside `payload` (the
   * payload is public); the server emails the customer their link once.
   */
  function payloadFor(order, ctx) {
    const c = ctx || {};
    const o = order || {};
    const settings = c.settings || {};
    const isQuote = o.status === 'quote';
    const shopName = String(c.shopName || 'Khayt');

    const payload = {
      shopName,
      ref: o.id,
      status: o.status,
      statusLabel: isQuote ? 'Quote' : (STATUS_LABELS[o.status] || o.status),
      eta: o.dueDate || '',
      // Invoice/receipt fields the portal renders into a printable document.
      issueDate: o.date || '',
      // The number the paper prints (`KhaytInvoiceDocument.documentNumber`):
      // a plain job's own id, an accepted quote's invoice number. The customer
      // holds both, so they must not disagree (alpha.74 review).
      invoiceNo: invoiceNoFor(o, settings),
      seller: {
        name: shopName,
        vat: settings.vat || '',
        // Same dead key as the ZATCA builds: the field is `addr`, per language.
        address: String(c.shopAddress || ''),
      },
      paid: isPaid(o, c.settings, c.orders, c.clients),
    };
    // A quote's last day (Cloud #190): /p says "Valid until" and, once it has
    // passed, offers no Approve/Decline. `eta` stays the job's due date, which
    // is what an older server shows — so a quote sent without this simply
    // never expires there, as before. The shop's local day, as stored.
    if (isQuote && typeof o.quoteExpiresAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.quoteExpiresAt)) {
      payload.validUntil = o.quoteExpiresAt;
    }
    // Where and when to collect it (Cloud #199): the shop's address — the same
    // text the invoice prints — its pickup hours and a map link. On an ORDER
    // only, and only while no courier has it (no carrier, tracking or shipping
    // status): a parcel on its way is not collected. Each field capped as the
    // cloud caps it; a missing one left out.
    const shipped = !!(o.carrier || o.trackingNumber || o.shippingStatus);
    if (!isQuote && !shipped) {
      const pickup = {};
      const address = String(c.shopAddress || '').trim().slice(0, 300);
      if (address) pickup.address = address;
      const hours = String(settings.pickupHours || '').trim().slice(0, 120);
      if (hours) pickup.hours = hours;
      const map = String(settings.pickupMapUrl || '').trim();
      if (/^https:\/\/[^\s]+$/i.test(map) && map.length <= 500) pickup.mapUrl = map;
      // Opt-in: the address alone is on every invoice already (seller.address),
      // and a shop that only ships would grow a Pickup card on every order. It
      // shows once the shop has written its hours or a map link.
      if (pickup.hours || pickup.mapUrl) payload.pickup = pickup;
    }

    // WHAT THE CUSTOMER IS ASKED FOR, not the bare price. On a shop that adds
    // tax on top the price is the pre-tax figure: the portal read "100.00"
    // while 108.25 was owed. `orderGrossRaw` is mode-aware — an inclusive or
    // untaxed shop's price is returned as it is — and without the money module
    // the price is what it always was.
    const Money = sibling('KhaytOrderMoney');
    const billed = (Money && typeof Money.orderGrossRaw === 'function')
      ? (+Money.orderGrossRaw(o, { settings }) || 0)
      : (+o.price || 0);
    const symbol = symbolFor(settings, o, c.clients);
    const code = jobCode(o, c);
    if (+o.price) {
      payload.amount = pageMoney(billed, code);
      if (symbol) payload.currency = symbol;
    }
    // A PRICE NOBODY HAS SET: said, and nothing is asked for. Such a quote had no total on the page, and
    // still an Approve and a "Pay deposit" (Cloud lane, Dec 24). A server that doesn't know the mark
    // ignores it. A typed 0 is a price and has no mark.
    const Parts = sibling('KhaytPartFromPrintFile');
    const unpriced = !!(Parts && typeof Parts.priceNeeded === 'function' && Parts.priceNeeded(o));
    // Nor is it paid: owing nothing yet, it read as settled.
    if (unpriced) Object.assign(payload, { priceToSet: true, paid: false });
    // PAID AT THE STORE, AMOUNT UNKNOWN or partly paid, refunded or cancelled there
    // (lib/order-payment.js storePaymentAnswer): the page asks for nothing.
    const Pay = sibling('KhaytOrderPayment');
    const nothingAsked = unpriced || !!(Pay && typeof Pay.storePaymentAnswer === 'function'
      && Pay.storePaymentAnswer(o, 'auto').answer !== 'allow');
    // The deposit the page's pay-deposit button charges: quoteDepositAsked, the SAME figure `due`
    // says — what is left of the deposit after what was paid toward it, capped at the cash owed, and
    // none past the quote's last day (the cloud's deposit block does not check expiry itself).
    if (isQuote && !nothingAsked) {
      const asked = quoteDepositAsked(o, c);
      const text = asked > 0 ? pageMoney(asked, code) : '';
      if (text && +text > 0) {
        payload.depositAmount = text;
        if (!payload.currency && symbol) payload.currency = symbol;
      }
    }
    // An http(s) address only, as the balance's pay link below already was: this
    // goes onto a public page, and a `javascript:` link is not a way to pay.
    if (isQuote && !nothingAsked && /^https?:\/\//i.test(String(o.cloudPayUrl || ''))) payload.payUrl = o.cloudPayUrl;

    // An outstanding balance on an active order — let the customer pay it from
    // the portal, the way the quote deposit works.
    if (!isQuote && !nothingAsked && o.status !== 'completed' && o.status !== 'delivered') {
      // Against what is DUE: tax on top is owed too — except on an order
      // settled before it was (`orderDueRaw`), which owes nothing more.
      // The CASH still owed (cashOwedRaw): a gift card, a credit note or a carried credit that
      // settled the job is not asked for again on the page.
      const balance = cashOwedRaw(o, c);
      const balanceText = balance > 0 ? pageMoney(balance, code) : '';
      if (balanceText && +balanceText > 0) {
        payload.balanceDue = balanceText;
        if (!payload.currency && symbol) payload.currency = symbol;
        const payUrl = o.cloudPayUrl || (settings.cloud && settings.cloud.lastPayUrl) || '';
        if (/^https?:\/\//i.test(payUrl)) payload.payUrl = payUrl;
      }
    }

    if (o.status === 'on_hold' && o.holdReason) payload.note = String(o.holdReason);

    // Quotes have no timeline. `on_hold` pauses at the print stage, and the
    // note above is what explains why.
    if (!isQuote) {
      const stages = Array.isArray(c.stages) && c.stages.length === 5
        ? c.stages.map(String)
        : ['Received', 'Printing', 'Finishing', 'Done', 'Ready for pickup'];
      payload.stages = stages;
      payload.stage = o.status === 'on_hold'
        ? 1
        : (STAGE_BY_STATUS[o.status] != null ? STAGE_BY_STATUS[o.status] : 0);
    }

    // The address links the published item to a customer's portal account.
    const clients = Array.isArray(c.clients) ? c.clients : [];
    const client = o.clientId ? clients.find((x) => x && x.id === o.clientId) : null;

    // The shipping card: orders only, and only when there is something to show.
    if (!isQuote) {
      const shipping = shippingFor(o, client, settings);
      if (shipping) payload.shipping = shipping;
    }

    // Which currency the symbol stands for ("$" is several): the cloud asks for a new approval when it changes.
    if (payload.currency && code) payload.currencyCode = code;

    const built = {
      kind: isQuote ? 'quote' : 'order',
      payload,
      customerEmail: (client && client.email) ? String(client.email) : '',
    };
    if (typeof o.intakeId === 'string' && o.intakeId) built.intakeId = o.intakeId;
    // What the customer is asked to pay, for the cloud's matching: beside customerEmail, never in
    // the public payload (dueFor).
    const due = nothingAsked ? null : dueFor(o, c);
    if (due) built.due = due;
    return built;
  }

  /**
   * The CASH a job still owes, unrounded, or 0: what is due (mode-aware, `orderDueRaw`), less credit
   * notes, gift cards and credits carried in from a voided invoice (order-payment cashDueRaw), less
   * what has been paid; and 0 whenever the payment rule reads the job as PAID or VOIDED, or it is CANCELLED. The page's
   * `balanceDue` and the `due` the cloud matches against are both this, so neither asks a customer
   * for money a gift card or a credit note already settled. Without the payment module, the old
   * figure (what is due less what is paid).
   */
  function cashOwedRaw(o, ctx) {
    const c = ctx || {};
    if (o && o.status === 'cancelled') return 0;   // a cancelled job asks the customer for nothing
    const settings = c.settings || {};
    const Pay = sibling('KhaytOrderPayment');
    const Money = sibling('KhaytOrderMoney');
    const paid = Math.max(0, +o.paidAmount || 0);
    if (Pay && typeof Pay.cashDueRaw === 'function') {
      // With the customers (#3156 review): a job with no currency of its own is in its customer's, so the
      // portal asks for exactly what the payment sheet would (a carry stamped in that currency counts).
      const pctx = { settings, clients: Array.isArray(c.clients) ? c.clients : [], orders: c.orders };
      // PAID, or VOIDED: a voided invoice is not asked for (money that still arrives is recorded
      // and flagged paidAfterVoid, never requested).
      const status = typeof Pay.statusOf === 'function' ? Pay.statusOf(o, pctx) : '';
      if (status === 'paid' || status === 'voided') return 0;
      return Math.max(0, Pay.cashDueRaw(o, pctx).cash - paid);
    }
    const due = (Money && typeof Money.orderDueRaw === 'function') ? (+Money.orderDueRaw(o, { settings, clients: Array.isArray(c.clients) ? c.clients : [] }) || 0) : (+o.price || 0);
    return Math.max(0, due - paid);
  }

  /**
   * The DEPOSIT a quote asks now — what its page's pay-deposit button charges and what its `due` says,
   * one figure for both (#3049 review): the deposit LESS what has been paid toward it, capped at the
   * cash still owed (a gift card or credit note lowers it); 0 past the quote's last day (`ctx.today`),
   * or when nothing is left. A quote with no price yet owes nothing by the arithmetic, so only the
   * deposit itself caps it there.
   */
  function quoteDepositAsked(o, c) {
    const deposit = +o.cloudDeposit || 0;
    if (!(deposit > 0) || quoteExpired(o, (c || {}).today)) return 0;
    // Voided, credited or cancelled: nothing is asked, priced or not (a price-less quote would not
    // reach cashOwedRaw's own voided answer below).
    if (o.voidedAt || o.creditedAt || o.status === 'cancelled') return 0;
    const left = deposit - Math.max(0, +o.paidAmount || 0);
    const cap = +o.price > 0 ? cashOwedRaw(o, c) : Infinity;
    const asked = Math.min(left, cap);
    return asked > 0 ? asked : 0;
  }

  /**
   * Money as the page prints it: from the SAME minor units `due` counts (`KhaytCurrencies.toMinor`),
   * at the currency's own decimals — a Kuwaiti dinar's three, a yen's none — so the page and `due`
   * never disagree by a rounding (#3049 review). '' when there is nothing to print.
   */
  function pageMoney(amount, code) {
    const Cur = sibling('KhaytCurrencies');
    if (!Cur || typeof Cur.toMinor !== 'function' || typeof Cur.minorDigits !== 'function') return (+amount || 0).toFixed(2);
    const d = Cur.minorDigits(code);
    const minor = Cur.toMinor(+amount || 0, code);
    if (!Number.isSafeInteger(minor)) return '';
    return (minor / Math.pow(10, d)).toFixed(d);
  }

  /** The JOB's currency code (orderCurrency), for counting and printing its money. */
  function jobCode(o, c) {
    const Money = sibling('KhaytOrderMoney');
    const Cur = sibling('KhaytCurrencies');
    const settings = (c || {}).settings || {};
    return (Money && typeof Money.orderCurrency === 'function')
      ? Money.orderCurrency(o, { settings, clients: (c || {}).clients || [] }, Cur && Cur.CURRENCIES)
      : settings.currency;
  }

  /** Is a quote past its last day? Only when both the quote's day and today's are plain days. */
  function quoteExpired(o, today) {
    const day = /^\d{4}-\d{2}-\d{2}$/;
    return typeof o.quoteExpiresAt === 'string' && day.test(o.quoteExpiresAt)
      && typeof today === 'string' && day.test(today) && o.quoteExpiresAt < today;
  }

  /**
   * What the customer is asked to pay NOW, for the cloud to match a provider's payment against
   * (payments design rev 3, `due`): `{ kind, minor, code }`, or null when nothing is asked.
   *
   * It is published TOP-LEVEL beside `customerEmail`, NEVER inside `payload`: the payload is the
   * public page, and the cloud keeps `due` in its own column and never returns it from a public
   * read. The figures are the ones the page already shows, so a payment through the page's own
   * link matches what it was asked for:
   *
   *   a quote with a deposit (`cloudDeposit`) not yet paid, not past     deposit, the deposit
   *     its last day (`ctx.today` vs `quoteExpiresAt`)
   *   an accepted quote (`quoteAcceptedAt`) with nothing yet paid        total, the cash owed
   *   an order still owing CASH (cashOwedRaw > 0)                        balance, that cash
   *     — completed and delivered orders included: pay on delivery
   *   a quote without a deposit; an expired quote; anything the          none
   *     payment rule reads as paid; cancelled; voided or credited
   *
   * An ACCEPTED quote is an order, and the page charges an order's BALANCE (the cloud's /p shows a
   * pay-deposit button on a quote only), so its `due` is the balance or the total, whatever
   * `cloudDeposit` it kept: `due` says what the page actually charges (#3044 re-review).
   *
   * A DECLINED quote is not known to the book (a decline leaves the job a quote); the cloud,
   * which holds the customer's answer, drops it there.
   *
   * `minor` is a whole count of the currency's minor units (`KhaytCurrencies.toMinor`: SAR 2,
   * KWD 3, JPY 0); `code` is the JOB's currency (`orderCurrency`), never the shop's symbol.
   * `ctx`: `{ settings, clients, orders, today }` (`today`: the shop's local YYYY-MM-DD; without it
   * an expired quote cannot be told and its deposit is still published).
   */
  function dueFor(order, ctx) {
    const c = ctx || {};
    const o = order || {};
    const settings = c.settings || {};
    const Money = sibling('KhaytOrderMoney');
    const Cur = sibling('KhaytCurrencies');
    if (!Money || typeof Money.orderDueRaw !== 'function' || !Cur || typeof Cur.toMinor !== 'function') return null;
    if (o.status === 'cancelled') return null;   // (voided and paid: cashOwedRaw is 0 below)
    const code = typeof Money.orderCurrency === 'function'
      ? Money.orderCurrency(o, { settings, clients: c.clients || [] }, Cur.CURRENCIES)
      : settings.currency;
    if (!/^[A-Z]{3}$/.test(String(code || ''))) return null;
    const paid = Math.max(0, +o.paidAmount || 0);
    const accepted = typeof o.quoteAcceptedAt === 'string' && !!o.quoteAcceptedAt;
    let kind;
    let amount;
    if (o.status === 'quote') {
      // The figure the page's deposit button charges (quoteDepositAsked): what is left of the deposit
      // after what was paid, capped at the cash owed; none past the last day.
      amount = quoteDepositAsked(o, c);
      if (!(amount > 0)) return null;
      kind = 'deposit';
    } else {
      const owed = cashOwedRaw(o, c);
      if (!(owed > 0)) return null;   // under half a minor unit rounds to 0 below, and is none
      kind = (accepted && !(paid > 0)) ? 'total' : 'balance';
      amount = owed;
    }
    const minor = Cur.toMinor(amount, code);
    if (!(Number.isSafeInteger(minor) && minor > 0)) return null;
    return { kind, minor, code };
  }

  /** A republish that failed is tried again after this, doubling to the cap (Dev Hub, Dec 5). */
  const REPUBLISH_FIRST_WAIT_MS = 60 * 1000;
  const REPUBLISH_MAX_WAIT_MS = 60 * 60 * 1000;
  /** The cloud REFUSING the page this many times running (a 4xx) is an answer: stop and say so. */
  const REPUBLISH_GIVE_UP_AFTER = 5;

  /**
   * What a FAILED republish leaves on the job: the fields to assign (`undefined` = remove the field).
   * `status`: the HTTP status, when the cloud answered one. A 4xx other than 408 or 429 is a REFUSAL:
   * the same page would be refused again, so after REPUBLISH_GIVE_UP_AFTER of them in a row it stops
   * (`portalRepublishGaveUp`, which the job page says) instead of retrying for ever. Anything else
   * (no answer, 5xx, 408, 429) is retried, the wait doubling from 1 min to a 1 h cap. A refusal count
   * restarts after any non-refusal. Pure.
   */
  function republishFailed(order, opts) {
    const o = order || {};
    const c = opts || {};
    const now = Number(c.now) || 0;
    const status = Number(c.status);
    const refused = Number.isInteger(status) && status >= 400 && status < 500 && status !== 408 && status !== 429;
    const gaveUp = o.portalRepublishGaveUp === true;
    // GIVEN UP stays given up until a SUCCESS (#3054 review): a later refusal (a money edit on the same
    // job, say) is just refused again, nothing owed, and the job keeps saying its page was not updated.
    if (gaveUp && refused) {
      return { portalRepublishOwed: undefined, portalRepublishTries: undefined, portalRepublishNextAt: undefined,
        portalRepublishRefusals: undefined, portalRepublishGaveUp: true };
    }
    const tries = (Number.isInteger(o.portalRepublishTries) && o.portalRepublishTries > 0 ? o.portalRepublishTries : 0) + 1;
    const refusals = refused ? (Number.isInteger(o.portalRepublishRefusals) && o.portalRepublishRefusals > 0 ? o.portalRepublishRefusals : 0) + 1 : 0;
    if (refusals >= REPUBLISH_GIVE_UP_AFTER) {
      return { portalRepublishOwed: undefined, portalRepublishTries: undefined, portalRepublishNextAt: undefined,
        portalRepublishRefusals: undefined, portalRepublishGaveUp: true };
    }
    // Anything else (no answer, 5xx, 408, 429): retried with the growing wait. A job already given up
    // keeps its mark while it waits (only a success clears it).
    const wait = Math.min(REPUBLISH_FIRST_WAIT_MS * Math.pow(2, tries - 1), REPUBLISH_MAX_WAIT_MS);
    return { portalRepublishOwed: true, portalRepublishTries: tries, portalRepublishNextAt: now + wait,
      portalRepublishRefusals: refusals || undefined, portalRepublishGaveUp: gaveUp ? true : undefined };
  }

  /**
   * The jobs whose customer page the cloud has REFUSED to take (portalRepublishGaveUp): for the
   * owner's attention, not only on each job's page (#3054 review). → the jobs, in book order.
   */
  function pagesNotUpdated(orders) {
    return (Array.isArray(orders) ? orders : []).filter((o) => o && o.portalRepublishGaveUp === true);
  }

  /**
   * After the owner signs in to Khayt Cloud again: a refusal may have been an expired sign-in (401/403),
   * so every give-up is cleared and owed ONE fresh try (#3054 review). → the fields to assign.
   */
  function republishAfterSignIn(order) {
    const o = order || {};
    if (o.portalRepublishGaveUp !== true) return {};
    return { portalRepublishGaveUp: undefined, portalRepublishRefusals: undefined, portalRepublishTries: undefined,
      portalRepublishNextAt: undefined, portalRepublishOwed: true };
  }

  /** What a republish that WENT THROUGH (or has nothing left to publish) clears: every retry field. */
  function republishSettled() {
    return { portalRepublishOwed: undefined, portalRepublishTries: undefined, portalRepublishNextAt: undefined,
      portalRepublishRefusals: undefined, portalRepublishGaveUp: undefined };
  }

  /** Is a failed republish due another try at `now`? */
  function republishDue(order, now) {
    const o = order || {};
    if (o.portalRepublishOwed !== true) return false;
    const at = Number(o.portalRepublishNextAt);
    return !(Number.isFinite(at) && at > (Number(now) || 0));
  }

  /**
   * WHO PUBLISHED THE PAGE LAST: `portalPageBy: { id, at }` on the job, written at publish. The id is the
   * random one the computer made for itself, no name; it is on neither the page nor the API. It is no edit
   * of its own (lib/sync.js leaves it out of a job's content), a phone never sets it (PHONE_NEVER in
   * lib/lan-store-deltas.js), and `at` is always past the one before, whatever the clock says.
   * `print` (shopPrint): the shop's details the page was built from, so another computer can tell whether its
   * own are the same: `{ id, at, shop, pay }`.
   */
  function publishedBy(order, self, now, print) {
    if (typeof self !== 'string' || !self) return { portalPageBy: undefined };
    const was = pageBy(order), p = print || {};
    const by = { id: self, at: new Date(Math.max(Number(now) || 0, was ? was.at + 1 : 0)).toISOString() };
    if (isPrint(p.shop) && isPrint(p.pay)) { by.shop = p.shop; by.pay = p.pay; }
    return { portalPageBy: by };
  }

  /**
   * THE SHOP'S DETAILS A PAGE IS BUILT FROM, as two short fingerprints (Dev Hub, Dec 25). Settings don't sync, so
   * a computer may take another's page over only when its own are the same (samePrint).
   *   `shop`  names and addresses in every language, VAT number, pickup hours, map link, currency, and the tax
   *           the bills go by: its mode and rates, 'none' without a rate; and the language the page is written in
   *           (`lang`, this computer's own; missing is 'en'), so an English computer doesn't turn an Arabic page English
   *   `pay`   the pay link this computer remembers; it counts only for a job without a link of its own
   * Text trimmed and in Unicode's composed form (NFC); an empty field is left out, so "" and missing are one.
   * `key=value`, sorted by key, joined by U+001F; then FNV-1a (32 bits) over the UTF-16 units twice, from
   * 0x811c9dc5 and from 0x01234567, eight hex digits each.
   */
  const isPrint = (v) => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);
  function shopPrint(settings) {
    const s = settings && typeof settings === 'object' ? settings : {};
    const clean = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).normalize('NFC').split('\u001f').join(' ').trim() : '');
    const fields = { currency: clean(s.currency), hours: clean(s.pickupHours), map: clean(s.pickupMapUrl), vat: clean(s.vat), lang: clean(s.lang).toLowerCase() || 'en' };
    const Lang = sibling('KhaytContentLanguages');
    for (const base of ['addr', 'biz']) {
      const keys = Lang && typeof Lang.allKeys === 'function' ? Lang.allKeys(base) : [base + 'En', base + 'Ar'];
      for (const k of [base, ...keys]) fields[k] = clean(s[k]);
    }
    const Tax = sibling('KhaytTax');
    const prof = Tax && typeof Tax.profileFromSettings === 'function' ? Tax.profileFromSettings(s) : { rates: [] };
    fields.tax = prof.rates.length ? prof.mode + ':' + prof.rates.map((r) => String(r.percent) + (r.compound ? 'c' : '')).join('+') : 'none';
    const text = Object.keys(fields).filter((k) => fields[k]).sort().map((k) => k + '=' + fields[k]).join('\u001f');
    return { shop: print16(text), pay: print16(clean((s.cloud || {}).lastPayUrl)) };
  }
  function print16(text) {
    return [0x811c9dc5, 0x01234567].map((from) => {
      let h = from;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
      return h.toString(16).padStart(8, '0');
    }).join('');
  }
  /** Was the job's page built from the details `print` stands for? A page without fingerprints (an older version's): no. */
  function samePrint(order, print) {
    const o = order || {}, by = o.portalPageBy && typeof o.portalPageBy === 'object' ? o.portalPageBy : {}, p = print || {};
    if (!isPrint(by.shop) || by.shop !== p.shop) return false;
    return /^https?:\/\//i.test(String(o.cloudPayUrl || '')) || (isPrint(by.pay) && by.pay === p.pay);
  }
  /**
   * THE SHOP'S DETAILS CHANGED (a new address, a VAT number, opening hours): the pages this computer (`self`)
   * published still show the old ones, and nothing else touches the page of a finished job. → those jobs, open ones
   * first, else in book order. Each is owed this once: publishing stamps the new details (publishedBy).
   * Never another computer's page (settings don't sync, so two computers would undo each other's), nor one nobody is
   * known for or without fingerprints (up to 4.17.2), nor one already waiting for a retry, given up or coming down.
   * Nothing without a shop name. Another LANGUAGE alone is no change of the shop's details: whoever switches the app
   * to Arabic for a minute doesn't turn every page Arabic. Nor is the remembered pay link. Pure.
   */
  const APP_LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
  const CLOSED = ['completed', 'shipped', 'delivered', 'cancelled', 'canceled', 'voided', 'split'];
  function pagesToRenew(orders, self, settings, named) {
    if (typeof self !== 'string' || !self || named !== true) return [];
    const s = settings && typeof settings === 'object' ? settings : {};
    const now = new Set([s.lang, ...APP_LANGS].map((lang) => shopPrint({ ...s, lang }).shop));
    const due = (Array.isArray(orders) ? orders : []).filter((o) => {
      if (!o || o.cloudPublished !== true || typeof o.trackingToken !== 'string' || !o.trackingToken) return false;
      if (o.portalTakedownPending === true || o.portalRepublishOwed === true || o.portalRepublishGaveUp === true) return false;
      const by = pageBy(o);
      return !!by && by.id === self && isPrint(o.portalPageBy.shop) && !now.has(o.portalPageBy.shop);
    });
    const open = (o) => !CLOSED.includes(o.status) && o.voidedAt == null;
    return [...due.filter(open), ...due.filter((o) => !open(o))];
  }
  /**
   * DO THE PAGES GO OUT AGAIN? Only when the shop's details changed ON THIS COMPUTER (review of Dec 25, O1). `last`:
   * the print (renewPrint) it last finished for, kept beside the book and never in it. Going by the pages alone, two
   * computers with one id (a copied data folder) and different addresses would each undo the other's pages for ever.
   * `due`: how many pages pagesToRenew names now. → 'remember' (keep renewPrint as `last`, send nothing: the first
   * look ever, or no page to send), 'none' (nothing changed here), or 'begin'. The app's language is no change. Pure.
   */
  function renewPrint(settings) { return shopPrint({ ...(settings && typeof settings === 'object' ? settings : {}), lang: 'en' }).shop; }
  function renewTurn(last, settings, due) {
    if (!isPrint(last)) return 'remember';
    if (last === renewPrint(settings)) return 'none';
    return due > 0 ? 'begin' : 'remember';
  }
  /** → { id, at } (ms), or null: nobody known, or not a value publishedBy wrote. */
  function pageBy(order) {
    const v = (order || {}).portalPageBy;
    const at = v && typeof v === 'object' && typeof v.at === 'string' ? Date.parse(v.at) : NaN;
    return typeof (v || {}).id === 'string' && v.id && at <= 253402300799999 ? { id: v.id, at } : null;   // to the year 9999: a date past it is nobody's
  }

  /**
   * WHOSE TURN is an owed page? It is built from the publishing computer's settings (shop name, address,
   * tax, language), and settings don't sync, so another computer would put its own on it. This computer
   * (`self`): at once. Nobody known (`by`), as on every page up to 4.17.2: at once with a shop name (`named`), never
   * without one, which would put "Khayt" on the customer's page. Another one waits REPUBLISH_OTHERS_WAIT_MS from when it
   * first saw the page owed (`seenAt`), and never sends one without a shop name (`named`), or one built from
   * other shop details than its own (`same`: samePrint). Asked after republishDue. Pure.
   *
   * A PHONE'S CHANGE (`phone`, owedByPhone) waits REPUBLISH_PHONE_WAIT_MS (Dev Hub, Dec 25): a payment taken on
   * the phone while the publishing computer is off left the customer's page asking for money already paid. Each
   * computer adds its own fixed part of REPUBLISH_PHONE_EXTRA_MS (phoneExtraOf), so two that see the change together
   * don't both take the page over.
   */
  const REPUBLISH_OTHERS_WAIT_MS = 15 * 60 * 1000;
  const REPUBLISH_PHONE_WAIT_MS = 5 * 60 * 1000;
  const REPUBLISH_PHONE_EXTRA_MS = 3 * 60 * 1000;
  /** This computer's own part of the extra, 0 to 180000 ms: FNV-1a (32 bits) over its id's UTF-16 units. */
  function phoneExtraOf(self) {
    let h = 0x811c9dc5;
    for (const c of typeof self === 'string' ? self.split('') : []) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    return h % (REPUBLISH_PHONE_EXTRA_MS + 1);
  }
  const waited = (c, ms) => Number.isFinite(c.seenAt) && Number(c.now) - c.seenAt >= ms;
  /** Owed with no failed try behind it: marked for a phone's change (a phone publishes nothing). A failed publish counts its tries. */
  function owedByPhone(order) {
    const o = order || {};
    return o.portalRepublishOwed === true && !(Number(o.portalRepublishTries) > 0);
  }
  function republishTurn(o) {
    const c = o || {};
    if (c.by && c.by === c.self) return true;
    if (!c.by) return c.named === true;
    return c.named === true && c.same === true && waited(c, c.phone === true ? REPUBLISH_PHONE_WAIT_MS + phoneExtraOf(c.self) : REPUBLISH_OTHERS_WAIT_MS);
  }

  /** An owed page nobody here will send: another computer's or nobody's, its wait over, and no shop name, or other shop details, to send it with. Same input.
   *  A phone's change: only once every other computer has had its turn. */
  function republishLeft(o) {
    const c = o || {};
    const can = c.named === true && (!c.by || c.same === true);
    return !(c.by && c.by === c.self) && !can && waited(c, c.phone === true ? REPUBLISH_PHONE_WAIT_MS + REPUBLISH_PHONE_EXTRA_MS : REPUBLISH_OTHERS_WAIT_MS);
  }

  /**
   * The published quotes whose last day has PASSED since their page was last published, so their
   * `due` (a deposit) must come off: nothing else republishes a quote on the day after it expires
   * (#3044 re-review). `today`: the shop's local YYYY-MM-DD. A job is owed this ONCE per expiry
   * date: the caller stamps `portalExpiryPublished = quoteExpiresAt` when it republishes, so a
   * changed expiry is owed again and an unchanged one never twice. → the jobs, in book order.
   */
  function expiredQuotesToRepublish(orders, today) {
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (typeof today !== 'string' || !day.test(today)) return [];
    return (Array.isArray(orders) ? orders : []).filter((o) => o && o.status === 'quote'
      && o.cloudPublished === true && o.portalTakedownPending !== true
      && typeof o.trackingToken === 'string' && o.trackingToken
      && quoteExpired(o, today) && o.portalExpiryPublished !== o.quoteExpiresAt);
  }

  /**
   * The publish request a MOVE owes the customer's link, or null when it owes
   * none — the payload plus the token to PUT it under, behind the guards.
   */
  function requestFor(order, ctx) {
    const c = ctx || {};
    if (!wouldRefresh(order, c)) return null;
    const built = payloadFor(order, c);
    return { ...built, pubToken: String((order || {}).trackingToken) };
  }

  /**
   * The job's page as it would be published now, as text; '' when nothing is published. Compared before
   * and after a change that came from a phone: a phone publishes nothing itself, so the computer that
   * takes its change publishes the page again when this differs (renderer/integrations.js).
   */
  function pageOf(order, ctx) {
    const req = requestFor(order, ctx);
    return req ? JSON.stringify(req) : '';
  }

  /**
   * The path the request is PUT to, under the shop's cloud base URL.
   *
   * Spelled here rather than in each host because it is the one part of the
   * transport both apps have to agree on exactly. `lib/cloud-client.js` builds
   * the same path for Electron.
   */
  function pathFor(shopId, pubToken) {
    // `seg` from lib/cloud-client.js, character for character — including its
    // null handling, so a missing id becomes an empty segment rather than the
    // string "undefined" addressing somebody else's shop.
    const seg = (v) => encodeURIComponent(String(v == null ? '' : v));
    return `/v1/shops/${seg(shopId)}/published/${seg(pubToken)}`;
  }

  const api = {
    STATUS_LABELS, STAGE_BY_STATUS, SHIPPING_CARD_STATUSES,
    renewPrint, renewTurn, wouldRefresh, payloadFor, dueFor, expiredQuotesToRepublish, republishFailed, republishSettled, pagesNotUpdated, republishAfterSignIn, republishDue, republishTurn, republishLeft, shopPrint, samePrint, pagesToRenew, publishedBy, pageBy, REPUBLISH_OTHERS_WAIT_MS, REPUBLISH_PHONE_WAIT_MS, REPUBLISH_PHONE_EXTRA_MS, phoneExtraOf, owedByPhone, REPUBLISH_GIVE_UP_AFTER, requestFor, pageOf, pathFor, shippingFor,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPortalRefresh = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
