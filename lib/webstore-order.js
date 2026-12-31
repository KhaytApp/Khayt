'use strict';
/**
 * A web-store order, both ways: in as a job, and back out as where it has got to.
 *
 * ── THE LOOP THIS CLOSES ──────────────────────────────────────────────────
 *
 * The shop sells on a storefront (athartuwaiq3d.com, a Medusa store). Each
 * placed order is POSTed to khayt-cloud's `/import/{platform}` and filed in the
 * shop's intake queue. Until this, a person had to open Online orders and press
 * a button for every one — and nothing ever went back: the customer who paid
 * online was told nothing by the store about printing, the parcel or the
 * tracking number, because the store never heard.
 *
 * This module is the RULE for both halves. The Mac (and any other host) owns
 * the network and the write chain; what is decided here is:
 *
 *   - `decide`       — may this queue item become a job without anyone asking?
 *   - `paidState`    — has the customer paid?
 *   - `customerFor`  — which customer in the book is this, or who to create.
 *   - `statusFor`    — what the store should be told about a job, if anything.
 *   - `pending`      — which of those have not been told yet.
 *   - `linePrices`   — what each line of the order sells for, and the total.
 *   - `paidTotal`    — what the platform says the customer paid, if it said.
 *
 * Pure: no clock, no randomness, no I/O. The caller hands in the book and the
 * memory of what it already sent.
 */
(function (global) {
  const Carriers = global.KhaytCarriers
    || (typeof require === 'function' ? require('./carriers.js') : null);

  const str = (v) => String(v == null ? '' : v).trim();
  const lower = (v) => str(v).toLowerCase();

  /**
   * The storefronts khayt-cloud's `mapPlatformOrder` has a branch for — the
   * `source` it files an import under. `generic` is left out on purpose: a
   * generic POST can be anybody's form, and a form is a request, not a sale.
   */
  const PLATFORMS = ['shopify', 'woocommerce', 'etsy', 'salla', 'zid', 'medusa',
    'shopware', 'prestashop', 'base'];

  /**
   * Platforms whose order only EXISTS once the customer has paid.
   *
   * Medusa emits `order.placed` when a cart is completed, and a cart completes
   * only after its payment session is authorised — the subscriber Khayt hands a
   * shop (`lib/medusa-subscriber.js`) listens to exactly that event. The Athar
   * Tuwaiq store takes cards through Tap and nothing else, so an order that
   * reaches the queue from it has been paid for.
   *
   * Salla and Zid are NOT here: both take cash on delivery, and their order
   * webhook fires for an order nobody has paid for yet.
   */
  const PAID_WHEN_PLACED = ['medusa'];

  /** Payment words, as the platforms spell them, that mean the money is in. */
  const PAID = new Set(['paid', 'captured', 'completed', 'succeeded', 'success']);
  /** …and the ones that mean it is not, or has gone back. */
  const UNPAID = new Set(['unpaid', 'not_paid', 'awaiting', 'pending', 'requires_action', 'failed']);
  /**
   * THE STORE'S STATUS THAT WINS OVER `paid: true`. A store keeps the day an order was paid after it is
   * refunded (WooCommerce's date_paid), and a card can be charged for part of it (Medusa's
   * partially_captured): both arrive as `paid: true`, and neither is an order paid in full.
   */
  const NOT_IN_FULL = {
    partially_paid: 'partly_paid', partly_paid: 'partly_paid', partial: 'partly_paid',
    partially_captured: 'partly_paid', partially_authorized: 'partly_paid', partially_authorised: 'partly_paid',
    refunded: 'refunded', partially_refunded: 'refunded', partly_refunded: 'refunded', refund: 'refunded',
    restored: 'refunded', restoring: 'refunded',   // Salla's words for a returned order
    canceled: 'cancelled', cancelled: 'cancelled', voided: 'cancelled', void: 'cancelled',
    authorized: 'authorized', authorised: 'authorized',   // held on the card, not collected
  };

  /**
   * WHAT THE STORE SAYS OF THE MONEY, from Khayt Cloud: `storePayment: { state, received, currency }`, only
   * on an import with the shop's key. Its state wins over every older word below.
   */
  const STATES = { paid: 'paid', authorized: 'authorized', partly_paid: 'partly_paid', partly_refunded: 'refunded',
    refunded: 'refunded', cancelled: 'cancelled', unpaid: 'unpaid' };
  const sp = (payload) => { const v = (payload || {}).storePayment; return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  /**
   * The state a store's order is marked with when what is still owed only the store knows: 'partly_paid',
   * 'partly_refunded', 'refunded', 'cancelled', or 'unknown' for a state Khayt Cloud sent and this Khayt
   * doesn't know. Else ''. (KhaytOrderPayment.storePaymentAnswer.)
   */
  function storeState(payload) {
    const p = payload || {};
    const sent = str(sp(p).state);
    if (sent && !own(STATES, sent)) return 'unknown';
    if (sent === 'partly_refunded') return sent;
    const state = paidState(p);
    if (!sent && state === 'refunded' && /^part(ial)?ly_/.test(wordOf(p))) return 'partly_refunded';
    return ['partly_paid', 'refunded', 'cancelled'].includes(state) ? state : '';
  }
  /** The platform's own status word, spelled one way. */
  const wordOf = (p) => lower(p.paymentStatus || p.payment_status).replace(/[\s-]+/g, '_');

  /** Which storefront a queue item came from, or ''. */
  function platformOf(payload) {
    const p = payload || {};
    const source = lower(p.source);
    if (PLATFORMS.includes(source)) return source;
    // The cloud scopes a reference by platform (`medusa:#1042`), so an item
    // whose `source` was lost still says where it came from.
    const scoped = /^([a-z]+):/.exec(str(p.ref));
    return scoped && PLATFORMS.includes(scoped[1]) ? scoped[1] : '';
  }

  /**
   * Has the customer paid? `'paid'`, `'unpaid'` or `'unknown'`; or `'partly_paid'`, `'refunded'` or
   * `'cancelled'`, which the store's status says and which win over `paid: true` (NOT_IN_FULL); or
   * `'authorized'`, held on the card and not collected.
   *
   * Otherwise an explicit answer in the payload wins: `paid` as a boolean, or the
   * platform's own `paymentStatus`. Only when the payload says nothing does
   * the platform decide — and only a platform that cannot place an unpaid
   * order (see PAID_WHEN_PLACED) turns "nothing said" into "paid".
   */
  function paidState(payload) {
    const p = payload || {};
    const said = wordOf(p);
    const state = str(sp(p).state);
    // A state we don't know never falls back to the older words: a new one is no reason to record money.
    if (state) return own(STATES, state) ? STATES[state] : 'unknown';
    if (own(NOT_IN_FULL, said)) return NOT_IN_FULL[said];
    if (typeof p.paid === 'boolean') return p.paid ? 'paid' : 'unpaid';
    if (PAID.has(said)) return 'paid';
    if (UNPAID.has(said)) return 'unpaid';
    return PAID_WHEN_PLACED.includes(platformOf(p)) ? 'paid' : 'unknown';
  }

  /**
   * May this queue item become a job with nobody pressing a button?
   *
   * Returns `{ auto, platform, paid, reason }`:
   *
   *   - `hand_request`    — not from a storefront: a customer's typed request is
   *                         a quote to price, never a job made on its own.
   *   - `no_reference`    — a storefront order with no id of its own. Without
   *                         one nothing can tell a retry from a second order,
   *                         so it waits for a person.
   *   - `unpaid`          — the store says it has not been paid.
   *   - `partly_paid`     — part of it has been paid.
   *   - `refunded`        — the money, or some of it, has gone back.
   *   - `cancelled`       — cancelled or voided at the store.
   *   - `payment_unknown` — the store did not say, and the platform can place
   *                         an unpaid order.
   *   - `ok`              — a paid web-store order: make the job. An order whose money is held on the card
   *                         (`authorized`) too, as before; what is recorded is storePayment's to say.
   */
  function decide(payload) {
    const p = payload || {};
    const platform = platformOf(p);
    const paid = paidState(p);
    const out = (reason) => ({ auto: reason === 'ok', platform, paid: paid === 'paid' || paid === 'authorized', reason });
    if (!platform) return out('hand_request');
    if (!str(p.ref)) return out('no_reference');
    if (paid === 'unpaid') return out('unpaid');
    if (paid === 'unknown') return out('payment_unknown');
    if (paid !== 'paid' && paid !== 'authorized') return out(paid);
    return out('ok');
  }

  /** Arabic letters in a name decide which of the two name fields it goes in. */
  const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿ]/;

  /** An email and a phone out of whatever the queue item carries. */
  function contactOf(payload) {
    const p = payload || {};
    let email = str(p.email);
    let phone = str(p.phone);
    const contact = str(p.contact);
    if (contact) {
      if (contact.includes('@')) { if (!email) email = contact; }
      else if (!phone) phone = contact;
    }
    return { email: email.toLowerCase(), phone };
  }

  /** `lib/whatsapp-message.js`, however this file was loaded. */
  function waApi() {
    if (global.KhaytWhatsappMessage) return global.KhaytWhatsappMessage;
    try { return require('./whatsapp-message.js'); } catch (e) { return null; }
  }

  /**
   * A phone number as something to compare: the international number, digits
   * only, as `lib/whatsapp-message.js normalizePhone` writes it.
   *
   * The COUNTRY IS KEPT. `+966 50 123 4567`, `0501234567` and `966501234567`
   * are one Saudi mobile written three ways (a local `05…` is read as Saudi),
   * but `+971 50 123 4567` is somebody else in another country. Comparing the
   * last nine digits whatever the country made those two one customer.
   *
   * A number normalizePhone refuses (too short, or a local number that is not
   * Saudi-shaped, so its country cannot be known) is not one anybody can be
   * found by: ''.
   */
  function phoneKey(v) {
    const Wa = waApi();
    const n = Wa && typeof Wa.normalizePhone === 'function' ? Wa.normalizePhone(str(v)) : null;
    return n && n.ok ? n.digits : '';
  }

  /**
   * Which customer this order belongs to.
   *
   * The desktop's Order requests screen has always done this
   * (`clientFromIntake`): the same email, or the same phone, is the same
   * customer; anyone else is a new one, filed with `source: 'online'`. The
   * phone is compared by `phoneKey` rather than as typed, so a returning
   * customer who wrote `05…` the second time is not made twice.
   *
   * A NAME ALONE NEVER MATCHES. Two customers called Mohammed are two
   * customers, and putting one's order on the other's account is a worse
   * mistake than a duplicate a shop can merge.
   *
   * Returns `{ clientId, name, matched, create }`:
   *   - an existing customer: `clientId` set, `matched` 'email' or 'phone',
   *     `create` null;
   *   - a new one: `clientId` null, `create` the record to add (the caller
   *     gives it an id and a date);
   *   - nothing to go on at all: null.
   */
  function customerFor(payload, clients) {
    const p = payload || {};
    const { email, phone } = contactOf(p);
    const name = str(p.name).slice(0, 200);
    const rows = Array.isArray(clients) ? clients : [];
    const nameOf = (c) => str(c.nameEn) || str(c.nameAr) || str(c.name) || name;

    if (email) {
      const hit = rows.find((c) => c && c.id && lower(c.email) === email);
      if (hit) return { clientId: str(hit.id), name: nameOf(hit), matched: 'email', create: null };
    }
    const key = phoneKey(phone);
    if (key) {
      const hit = rows.find((c) => c && c.id && phoneKey(c.phone) === key);
      if (hit) return { clientId: str(hit.id), name: nameOf(hit), matched: 'phone', create: null };
    }
    if (!name && !email && !phone) return null;

    // Somebody has to be called something — Khayt's own rule is that a
    // customer has a name — and the address they wrote is what the shop
    // would recognise them by.
    const called = name || email || phone;
    const arabic = ARABIC.test(called);
    return {
      clientId: null,
      name: called,
      matched: null,
      create: {
        nameEn: arabic ? '' : called,
        nameAr: arabic ? called : '',
        email,
        phone,
        source: 'online',
      },
    };
  }

  /**
   * Who a typed request LOOKS LIKE, never who it is.
   *
   * Anybody can type anybody's email or phone into a quote form or the order
   * form. A request that gives Sara's email is not Sara's request until a
   * person says so: filed on her, its quote would be emailed to her, under her
   * name, beside her orders. So a request that is not a store order is filed
   * on a customer of its own, holding the contact it gave (`customerFor` with
   * an empty book), and this says which customer it looks like, for the shop
   * to Link or Keep separate.
   *
   * Store orders (`platformOf`) are not asked about: the platform took the
   * order and the payment, and `customerFor` files them as it always has.
   *
   * Returns null when the request looks like nobody in the book, else
   * `{ clientId, name, matched, preselect }`:
   *   - `matched` 'both' (the same customer's email AND phone), 'email' or
   *     'phone';
   *   - `preselect` true only for 'both': the shop's Link may be offered
   *     first, but is still the shop's to press. A shared family phone, or an
   *     email alone, is never pre-selected.
   * A NAME ALONE NEVER MATCHES.
   */
  function contactSuggestionOf(payload, clients) {
    const p = payload || {};
    if (platformOf(p)) return null;
    const { email, phone } = contactOf(p);
    const key = phoneKey(phone);
    const rows = Array.isArray(clients) ? clients : [];
    const byEmail = email ? rows.find((c) => c && c.id && lower(c.email) === email) : null;
    const byPhone = key ? rows.find((c) => c && c.id && phoneKey(c.phone) === key) : null;
    // Email first when they name two customers: an address is one person's,
    // a phone is often a household's.
    const hit = byEmail || byPhone;
    if (!hit) return null;
    const both = !!(byEmail && byPhone && byEmail.id === byPhone.id);
    return {
      clientId: str(hit.id),
      name: str(hit.nameEn) || str(hit.nameAr) || str(hit.name),
      matched: both ? 'both' : (byEmail ? 'email' : 'phone'),
      preselect: both,
    };
  }

  /**
   * Whether the customer an import made for a typed request is still exactly
   * as the import made it: the same fields with the same values as `madeAs`
   * (`contactSuggestion.madeAs`), the id and the save's own `rev`/`updatedAt`
   * aside. A note, an address or a tag the shop added since is the shop's
   * work: Link keeps a customer that is not untouched. One rule for the
   * desktop and the Mac.
   */
  function madeCustomerUntouched(made, madeAs) {
    if (!made || typeof made !== 'object' || !madeAs || typeof madeAs !== 'object') return false;
    const own = { id: 1, rev: 1, updatedAt: 1 };
    const keys = Object.keys(made).filter((k) => !own[k]);
    for (const k of Object.keys(madeAs)) if (keys.indexOf(k) === -1) keys.push(k);
    const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
    return keys.every((k) => same(made[k], madeAs[k]));
  }

  /** `lib/quote-followup.js`, however this file was loaded. */
  function followUpApi() {
    if (global.KhaytQuoteFollowUp) return global.KhaytQuoteFollowUp;
    try { return require('./quote-followup.js'); } catch (e) { return null; }
  }

  /**
   * Whether a request's contact is the same requester as a made customer:
   * EVERY contact the request gives matches (the email any case, the phone as
   * `phoneKey` reads it), and the emails never differ. A phone alone is the
   * same requester only when neither side has an email: Ali and Bader on one
   * family phone, with two addresses, are two people.
   */
  function sameRequester(email, key, made) {
    const madeEmail = lower(made && made.email);
    const madeKey = phoneKey(made && made.phone);
    if (!email && !key) return false;
    if (email && email !== madeEmail) return false;
    if (!email && madeEmail) return false;
    if (key && key !== madeKey) return false;
    return true;
  }

  /**
   * The customer an earlier import made for the SAME requester, while that
   * request's "looks like" is still unanswered: a repeat request reuses it
   * instead of making one more duplicate. One rule for the desktop and the Mac.
   *
   * `store` is `{ clients, printLog }`. Only a customer a job is still on
   * (`job.clientId === contactSuggestion.madeClientId`) whose suggestion is
   * pending (lib/quote-followup.js contactSuggestionPending), and only the
   * SAME requester (`sameRequester`): a household shares a phone, and a
   * brother's request filed on his sister's made customer would send her his
   * quote. A name alone never matches.
   *
   * Returns `{ clientId, madeAs }` (madeAs copied from that job's suggestion,
   * for madeCustomerUntouched later), or null.
   */
  function madeForPending(payload, store) {
    const st = store || {};
    const { email, phone } = contactOf(payload);
    const key = phoneKey(phone);
    if (!email && !key) return null;
    const clients = Array.isArray(st.clients) ? st.clients : [];
    const F = followUpApi();
    for (const o of Array.isArray(st.printLog) ? st.printLog : []) {
      const s = o && o.contactSuggestion;
      if (!s || !str(s.madeClientId) || str(o.clientId) !== str(s.madeClientId)) continue;
      if (!F || !F.contactSuggestionPending(o, clients)) continue;
      const made = clients.find((c) => c && str(c.id) === str(s.madeClientId));
      if (!made) continue;
      if (sameRequester(email, key, made)) {
        return { clientId: str(made.id), madeAs: s.madeAs && typeof s.madeAs === 'object' ? { ...s.madeAs } : null };
      }
    }
    return null;
  }

  /** `lib/privacy.js`, however this file was loaded. */
  function privacyApi() {
    if (global.KhaytPrivacy) return global.KhaytPrivacy;
    try { return require('./privacy.js'); } catch (e) { return null; }
  }

  /**
   * Whether Link may delete the customer the import made for this job, and
   * why not. ONE decision for the desktop and the Mac, so they cannot drift on
   * what counts.
   *
   * `store` is the book's collections: `{ clients, printLog, waitingList,
   * waitingListHistory, giftCards, loyaltyLedger }`. `job` is the job being
   * linked, before or after its `clientId` moves (the job itself never counts
   * as a use).
   *
   * Returns `{ ok, reason }`:
   *   - `{ ok: true, reason: '' }`: untouched and unused, so delete it;
   *   - `reason: 'none'`: the job has no made customer to talk about;
   *   - `'gone'`: that customer is no longer in the book;
   *   - `'used'`: something else points at it, as a customer erase counts it
   *     (lib/privacy.js planClientErasure: other jobs, the waiting list and
   *     its history, logged messages, gift cards, loyalty);
   *   - `'edited'`: changed since the import (`madeCustomerUntouched`
   *     against `contactSuggestion.madeAs`);
   *   - `'unknown'`: the erase plan could not be read, so it is kept.
   * Never deletes anything itself.
   */
  function madeClientRemovable(store, job) {
    const st = store || {};
    const sug = job && job.contactSuggestion;
    const madeId = sug && str(sug.madeClientId);
    if (!madeId) return { ok: false, reason: 'none' };
    const made = (Array.isArray(st.clients) ? st.clients : []).find((c) => c && str(c.id) === madeId);
    if (!made) return { ok: false, reason: 'gone' };
    const P = privacyApi();
    if (!P || typeof P.planClientErasure !== 'function') return { ok: false, reason: 'unknown' };
    const others = (Array.isArray(st.printLog) ? st.printLog : []).filter((o) => o && o !== job && !(job.id && o.id === job.id));
    let plan;
    try {
      plan = P.planClientErasure(madeId, {
        clients: st.clients, printLog: others,
        waitingList: st.waitingList || [], waitingListHistory: st.waitingListHistory || [],
        giftCards: st.giftCards || [], loyaltyLedger: st.loyaltyLedger || [],
      }, 'full');
    } catch (e) { return { ok: false, reason: 'unknown' }; }
    const n = (plan && plan.counts) || {};
    const cards = ((plan && plan.unlinkGiftCardIds) || []).length + ((plan && plan.keepGiftCardIds) || []).length;
    if (n.orders || n.intake || n.communications || n.loyaltyLedger || cards) return { ok: false, reason: 'used' };
    if (!madeCustomerUntouched(made, sug.madeAs)) return { ok: false, reason: 'edited' };
    return { ok: true, reason: '' };
  }

  // ── Back out: where the job has got to ─────────────────────────────────

  /**
   * The status a customer's store understands, from a job's status and stamps.
   *
   * Six words, not Khayt's ten. A storefront has no use for `qc` or `post` —
   * to the customer the piece is still being made — and a word it does not
   * know is a word it shows raw. Shipped and delivered are STAMPS on a job
   * that stays `completed` (see `KhaytOrderStatus.stageOf`), so they are read
   * from `shippedAt` and `deliveredAt`, never from the status.
   */
  function storeStatusOf(order) {
    const status = str(order && order.status);
    if (status === 'cancelled') return 'cancelled';
    if (status === 'completed' || status === 'delivered') {
      if (status === 'delivered' || order.deliveredAt) return 'delivered';
      if (order.shippedAt) return 'shipped';
      return 'ready';
    }
    if (['printing', 'post', 'qc', 'paused'].includes(status)) return 'printing';
    return 'received';
  }

  /** The platform-scoped reference the cloud filed the order under. */
  function scopedRef(platform, ref) {
    const r = str(ref);
    if (!r) return '';
    return r.startsWith(platform + ':') ? r : `${platform}:${r}`;
  }

  /** The latest ISO moment the job records, so the store can order two updates. */
  function lastMoment(order) {
    const at = [];
    for (const h of Array.isArray(order.statusHistory) ? order.statusHistory : []) {
      if (h && h.at) at.push(str(h.at));
    }
    for (const h of Array.isArray(order.shippingHistory) ? order.shippingHistory : []) {
      if (h && h.at) at.push(str(h.at));
    }
    for (const k of ['deliveredAt', 'shippedAt', 'completedAt', 'timestamp']) {
      if (order[k]) at.push(str(order[k]));
    }
    // ISO strings compare as text; a bare day sorts before any moment in it.
    return at.filter(Boolean).sort().pop() || '';
  }

  /**
   * What the store should be told about this job, or null when it is not a
   * web-store order.
   *
   * `{ ref, platform, jobId, status, trackingNumber, carrier, carrierName,
   * trackingUrl, shippedAt, deliveredAt, updatedAt }` — the body
   * docs/handoffs/webstore-order-status.md specifies. A STATE, not an event:
   * sending it twice says the same thing twice, which is what makes a resend
   * after a lost answer harmless.
   *
   * Nothing a customer should not see: no price, no cost, no notes, no
   * customer details. The store already has those; what it lacks is progress.
   */
  function statusFor(order) {
    if (!order || typeof order !== 'object') return null;
    const platform = platformOf({ source: order.source, ref: order.sourceOrderId });
    if (!platform || !str(order.sourceOrderId)) return null;
    const shipping = Carriers && Carriers.projectShipping ? Carriers.projectShipping(order) : null;
    const status = storeStatusOf(order);
    const shipped = status === 'shipped' || status === 'delivered';
    const label = shipping && shipping.carrierLabel;
    return {
      ref: scopedRef(platform, order.sourceOrderId),
      platform,
      jobId: str(order.id),
      status,
      trackingNumber: shipped ? (str(order.trackingNumber) || null) : null,
      carrier: shipped ? (str(order.carrier) || null) : null,
      carrierName: shipped ? (str(label && (label.en || label.ar)) || str(order.courierName) || null) : null,
      trackingUrl: shipped ? ((shipping && shipping.trackingUrl) || null) : null,
      shippedAt: str(order.shippedAt) || null,
      deliveredAt: str(order.deliveredAt) || null,
      updatedAt: lastMoment(order) || null,
    };
  }

  /** What makes two updates the same update. The moment is not part of it. */
  function fingerprint(update) {
    if (!update) return '';
    return [update.status, update.trackingNumber || '', update.carrier || ''].join('|');
  }

  /**
   * The updates the store has not been told, oldest change first.
   *
   * `sent` is `{ ref: fingerprint }` — what this host last delivered. A job
   * whose update matches is skipped; everything else is owed.
   *
   * `opts.notBefore` (ISO) leaves out FINISHED business older than it: a job
   * delivered last year is not news, and a host that lost its memory would
   * otherwise resend the shop's whole history. Unfinished work is always
   * owed, however old. `opts.max` caps one batch (default 100).
   */
  function pending(printLog, sent, opts) {
    const o = opts || {};
    const memory = sent && typeof sent === 'object' ? sent : {};
    const notBefore = str(o.notBefore);
    const max = Number.isFinite(o.max) && o.max > 0 ? Math.floor(o.max) : 100;
    const out = [];
    for (const order of Array.isArray(printLog) ? printLog : []) {
      const update = statusFor(order);
      if (!update) continue;
      if (memory[update.ref] === fingerprint(update)) continue;
      const finished = ['delivered', 'cancelled'].includes(update.status);
      if (finished && notBefore && (update.updatedAt || '') < notBefore) continue;
      out.push(update);
    }
    out.sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || ''));
    return out.slice(0, max);
  }

  // ── WHAT THE ORDER COMES TO ─────────────────────────────────────────────

  /** A money figure: a number, or plain decimal text, from 0 to under 1e9. Else null, never 0 for "not said". */
  const moneyOf = (v) => {
    const n = typeof v === 'number' ? v
      : typeof v === 'string' && /^\s*(\d+\.?\d*|\.\d+)\s*$/.test(v) ? Number(v) : NaN;
    return Number.isFinite(n) && n >= 0 && n < 1e9 ? n : null;
  };
  const round2 = (n) => Math.round(n * 100) / 100;

  /** `lib/storefront-catalog.js`, however this file was loaded. */
  function catalogApi() {
    if (global.KhaytStorefrontCatalog) return global.KhaytStorefrontCatalog;
    try { return require('./storefront-catalog.js'); } catch (e) { return null; }
  }

  /**
   * Each line of an online order at the price the shop SELLS it for, and the
   * job's total as their sum.
   *
   * ── WHY PER LINE ─────────────────────────────────────────────────────────
   *
   * The Mac priced a web-store order by handing the whole basket to the job
   * calculator with ONE product's rule: the parts were multiplied by the
   * quantity, but a product with a typed price brought that price in as the
   * job's total — so three of a 50 product became a job of 50, recorded as
   * paid 50. And a basket of two products lost both typed prices and was
   * priced at the first product's margin. Neither is what the storefront
   * charged.
   *
   * A line is priced, in order:
   *
   *   line       the line's own `unitPrice` — what the platform says this
   *              customer was charged for one. The money that moved.
   *   listed     `ctx.listed[productId]` — the price the STORE LISTS it at, as
   *              last read back from Khayt Cloud. A re-price the store is
   *              HOLDING for review (#1705) is in the book and not on the
   *              website: the customer bought at the old figure, and a job
   *              priced from the book disagreed with the money that moved.
   *   published  what the catalogue PUBLISHED for it — the storefront's own
   *              price, else the product's price, else its base price
   *              (`KhaytStorefrontCatalog.publishedPrice`, the rule `build`
   *              publishes with). This is the figure the customer was shown.
   *   typed      the product's own `priceOverride`, for a product the
   *              catalogue has no price for.
   *   computed   `ctx.computed[productId]` — what the host's own price rule
   *              makes it (the Mac's catalogue row `final`), for a product
   *              priced by its parts and margin and never published.
   *   none       a line naming nothing this shop sells, or a product nothing
   *              can price. It is 0 because it genuinely is not priced yet.
   *
   * × the line's quantity, every time.
   *
   * `lines`: `[{ productId?, qty, unitPrice? }]` — the shelf reading's lines
   * will do. `ctx`: `{ products, settings, computed, listed }`.
   * Returns `{ lines: [{ productId, qty, unit, total, source }], total, priced }`
   * — `priced` is false when no line found a price at all.
   */
  function linePrices(lines, ctx) {
    const c = ctx || {};
    const products = Array.isArray(c.products) ? c.products : [];
    const settings = c.settings || {};
    const computed = (c.computed && typeof c.computed === 'object') ? c.computed : {};
    const listed = (c.listed && typeof c.listed === 'object') ? c.listed : {};
    const Cat = catalogApi();
    const out = [];
    let total = 0;
    let priced = false;
    for (const line of Array.isArray(lines) ? lines : []) {
      if (!line) continue;
      const qty = Math.max(1, Math.round(Number(line.qty) || 1));
      const productId = str(line.productId) || null;
      const product = productId ? products.find((p) => p && str(p.id) === productId) : null;
      let unit = null;
      let source = 'none';
      const paid = moneyOf(line.unitPrice);
      const shown = productId && Object.prototype.hasOwnProperty.call(listed, productId)
        ? moneyOf(listed[productId]) : null;
      if (paid !== null) { unit = paid; source = 'line'; }
      else if (product && shown !== null) { unit = shown; source = 'listed'; }
      else if (product) {
        const published = Cat && typeof Cat.publishedPrice === 'function'
          ? moneyOf(Cat.publishedPrice(product, settings)) : null;
        const typed = moneyOf(product.priceOverride);
        const made = moneyOf(computed[productId]);
        if (published !== null) { unit = published; source = 'published'; }
        else if (typed !== null) { unit = typed; source = 'typed'; }
        else if (made !== null) { unit = made; source = 'computed'; }
      }
      const lineTotal = unit === null ? 0 : round2(unit * qty);
      if (unit !== null) priced = true;
      total += lineTotal;
      out.push({ productId, qty, unit, total: lineTotal, source });
    }
    return { lines: out, total: round2(total), priced };
  }

  /**
   * What the platform says the customer paid, or null when it did not say.
   *
   * khayt-cloud carries a line's `unitPrice` from a KEYED import only
   * (docs/api-contract.md, "Intake fields") — an open form cannot name a price.
   * The total is the sum of `unitPrice × qty`, and only when EVERY line carries
   * one: a basket half of whose lines are unpriced has not told us its total,
   * and a partial sum recorded as "paid" would leave a balance that is not owed.
   * A payload `paidTotal`, should the cloud ever send one, wins.
   *
   * `ctx` is optional and carries the shop's `settings`. A line's `unitPrice`
   * is the catalogue's price, and on a shop that ADDS TAX ON TOP that is the
   * pre-tax figure: the customer paid it plus the tax. Summed bare, a paid
   * order was recorded short by exactly the tax and could never settle. Given
   * the settings, the line total is grossed up the way `orderGrossRaw` grosses
   * up a job's price; an inclusive or untaxed shop is unchanged, and so is an
   * explicit `paidTotal`, which is already the money that moved.
   */
  function paidTotal(payload, ctx) {
    const p = payload || {};
    const said = moneyOf(p.paidTotal);
    if (said !== null) return said;
    const lines = Array.isArray(p.lines) ? p.lines.filter((l) => l && typeof l === 'object') : [];
    if (!lines.length) return null;
    let sum = 0;
    for (const l of lines) {
      const unit = moneyOf(l.unitPrice);
      if (unit === null) return null;
      const q = Math.round(Number(l.qty != null ? l.qty : l.quantity));
      sum += unit * (Number.isFinite(q) && q > 0 ? q : 1);
    }
    sum = round2(sum);
    const Money = global.KhaytOrderMoney
      || (typeof require === 'function' ? require('./order-money.js') : null);
    if (ctx && ctx.settings && Money && typeof Money.orderGrossRaw === 'function') {
      return round2(Money.orderGrossRaw({ price: sum }, { settings: ctx.settings }));
    }
    return sum;
  }

  /** The currency code a job is kept in: `order`'s own, its customer's, or the shop's. */
  function jobCode(order, ctx) {
    const c = ctx || {}, settings = c.settings || {};
    const Money = global.KhaytOrderMoney || (typeof require === 'function' ? require('./order-money.js') : null);
    return str(Money ? Money.orderCurrency(order || {}, { settings, clients: c.clients || [] }) : settings.currency).toUpperCase() || 'SAR';
  }

  /** `n` at the currency's own decimals: 12.345 stays so in dinars, and is 12.35 in riyals. */
  function atMinor(n, code) {
    const Cur = global.KhaytCurrencies || (typeof require === 'function' ? require('./currencies.js') : null);
    const unit = Math.pow(10, Cur ? Cur.minorDigits(code) : 2);
    return Math.round((n + Number.EPSILON) * unit) / unit;
  }

  /** Was the store paid in another currency than `code`? Only when it says which. */
  const paidInAnother = (payload, code) => {
    const cur = str(sp(payload).currency).toUpperCase();
    return !!cur && cur !== code;
  };

  /**
   * What the shop received for an order PAID IN FULL (`storePayment.received`: tax and shipping in it,
   * discounts off), in the currency `code` and at its decimals; else null. It is the job's price too (lib/store-order-job.js
   * askingPrice): lines of 100 and 80 paid after a store discount is a job of 80, with nothing owed.
   */
  function receivedInFull(payload, code) {
    const r = sp(payload);
    if (paidState(payload) !== 'paid' || r.state !== 'paid' || !str(r.currency) || paidInAnother(payload, code)) return null;
    const got = moneyOf(r.received);
    return got === null ? null : atMinor(got, code);
  }

  function taxOnTop(settings) {
    const T = global.KhaytTax || (typeof require === 'function' ? require('./tax.js') : null);
    const profile = T ? T.profileFromSettings(settings) : null;
    return !!profile && profile.mode === 'exclusive' && profile.rates.length > 0;
  }

  /**
   * What a store order says was paid, as the job is made from it. One of:
   *
   *   { action: 'none' }                  a request typed into a form, or an order not paid in full: nothing
   *                                       is recorded. Also when the shop received 0.
   *   { action: 'record', amount, from }  record `amount` through the shared payment rule
   *                                       (KhaytOrderPayment.recordPayment: method "other", today).
   *                                       `from`: 'store', what the store says it received; or 'lines',
   *                                       added up because the store sent no total, which the host keeps
   *                                       on the job (`storePaidFrom: 'lines'`). Not in a shop that adds
   *                                       tax on top: nothing says whether the store's prices have it.
   *   { action: 'flag', reason }          `storePaidUnknown: true` on the job (lib/order-payment.js
   *                                       storePaidWaits). `reason`: 'no_amount'; 'currency', the store's is
   *                                       another one; or 'reserved', held on the card and not collected yet,
   *                                       for which the host also sets `storePaidReserved: true`.
   *
   * NEVER THE JOB'S OWN BILL: a price out of the catalogue is not what the customer paid (Dev Hub, Dec 24).
   * `order` is the job, for its currency; `ctx` = { settings, clients }.
   * test/fixtures/store-payment-vectors.json.
   */
  function storePayment(payload, order, ctx) {
    const p = payload || {}, settings = (ctx || {}).settings || {};
    const state = platformOf(p) ? paidState(p) : '';
    if (state === 'authorized') return { action: 'flag', reason: 'reserved' };
    if (state !== 'paid') return { action: 'none' };
    const code = jobCode(order, ctx);
    if (paidInAnother(p, code)) return { action: 'flag', reason: 'currency' };
    const got = receivedInFull(p, code);
    if (got !== null) return got > 0 ? { action: 'record', amount: got, from: 'store' } : { action: 'none' };
    if (moneyOf(p.paidTotal) === null && taxOnTop(settings)) return { action: 'flag', reason: 'no_amount' };
    // Lines at 0 are not a payment of 0: the store said paid, and nothing says how much.
    const lines = paidTotal(p, { settings });
    return lines > 0 ? { action: 'record', amount: lines, from: 'lines' } : { action: 'flag', reason: 'no_amount' };
  }

  /**
   * Does this order come in as a JOB, not a quote? A store order paid in full, with an amount to record (or
   * received as 0: free). One whose amount or price nobody knows yet waits as a quote until the shop answers.
   */
  function comesInAsJob(payload, order, ctx) {
    return !!platformOf(payload) && paidState(payload) === 'paid' && storePayment(payload, order, ctx).action !== 'flag';
  }

  const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;
  /** A moment with its time zone, since 2000, in ms; else null. */
  function momentOf(v) {
    const ms = typeof v === 'string' && MOMENT.test(v) ? Date.parse(v) : NaN;
    return Number.isFinite(ms) && ms >= Date.UTC(2000, 0, 1) ? ms : null;
  }
  /** `storePayment.paidAt`, when it says a moment, else ''. */
  const paidAtOf = (payload) => { const v = sp(payload || {}).paidAt; return momentOf(v) === null ? '' : v; };

  /**
   * THE DAY A STORE ORDER WAS PAID, for the payment record (Dev Hub Dec 24). The invoice and the tax still go by
   * the day the order became a job (lib/payment-terms.js); the earliest of the two is January's work. The day of `paidAt` when the store gave one, else of `filedAt`, when the order reached
   * Khayt Cloud; in the shop's time zone and never after `today`, which is the answer when neither can be read.
   * `timeZone`: this computer's when not given.
   */
  function dayPaid(paidAt, filedAt, ctx) {
    const { today, timeZone } = ctx || {};
    for (const v of [paidAt, filedAt]) {
      const ms = momentOf(v);
      if (ms === null) continue;
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(ms).map((x) => [x.type, x.value]));
      const day = `${p.year}-${p.month}-${p.day}`;
      if (!today || day <= today) return day;
    }
    return today || null;
  }

  const api = {
    paidAtOf, dayPaid,
    PLATFORMS, PAID_WHEN_PLACED,
    platformOf, paidState, storeState, decide, contactOf, phoneKey, customerFor, contactSuggestionOf, madeCustomerUntouched, madeClientRemovable, madeForPending,
    storeStatusOf, scopedRef, statusFor, fingerprint, pending,
    linePrices, paidTotal, storePayment, comesInAsJob, receivedInFull, paidInAnother,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytWebstoreOrder = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
