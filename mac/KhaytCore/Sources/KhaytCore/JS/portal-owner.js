'use strict';
/**
 * The shop's side of the customer portal (KhaytPortalOwner): publishing a
 * job's link, taking it down, reading what the customer did with it, and the
 * conversation behind it.
 *
 * `lib/portal-refresh.js` already decides WHAT a link says and whether a move
 * owes it a republish. This is the rest of what `renderer/integrations.js`
 * decided inline around it — lifted so the Mac, which cannot run that file,
 * asks the same questions and gets the same answers:
 *
 *   portalUrl     the link a customer is sent
 *   paths         the owner routes (khayt-cloud docs/api-contract.md)
 *   trialGate     may this shop publish now, and does publishing start a clock
 *   depositForm   a quote's optional deposit and pay link, as typed
 *   responseFor   what the customer did with a quote: approve, decline, pay
 *   errorFor      a refusal from the cloud, in words a shop can act on
 *   linkNote      the 200 that published but did not link the customer
 *
 * ── THREE THINGS THE INLINE VERSION GOT WRONG ─────────────────────────────
 *
 * 1. THE LINK WAS CONCATENATED. `c.url.replace(/\/$/, '') + '/p/' + token`:
 *    one trailing slash removed, the token pasted raw. A server address typed
 *    with two slashes produced `//p/…`, and a token is opaque, so it is
 *    encoded here like every other path segment the cloud client builds.
 * 2. A DEPOSIT WAS WHATEVER WAS TYPED. `dep ? +dep : null` stored NaN for
 *    "abc" and a negative for "-50", and the portal then asked the customer
 *    for "NaN" or a refund. Now a finite amount above zero, or none.
 * 3. A PAY LINK WAS ANY TEXT. The quote's pay link went onto a public page
 *    unchecked — `javascript:` included. Only an http(s) address is kept,
 *    which is the test `portal-refresh.js` already applied to the balance's
 *    pay link and not to the quote's.
 *
 * Pure: no DOM, no network, no clock but the one passed in. Shared by the
 * desktop and, bundled, the Mac.
 */
(function (global) {
  const sibling = (name) => (typeof globalThis !== 'undefined' ? globalThis[name] : undefined);
  const seg = (v) => encodeURIComponent(String(v == null ? '' : v));

  /** The page a customer is sent: `<cloud>/p/<token>`. */
  function portalUrl(baseUrl, pubToken) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    const tok = String(pubToken || '');
    if (!base || !tok) return '';
    return base + '/p/' + seg(tok);
  }

  /** The owner routes, each one segment-encoded. */
  const paths = {
    list: (shopId) => `/v1/shops/${seg(shopId)}/published`,
    item: (shopId, tok) => `/v1/shops/${seg(shopId)}/published/${seg(tok)}`,
    // The OWNER's thread route, never the customer's `/v1/p/{t}/messages`:
    // that one is gated on the customer's own session (PORTAL_READ_GATE), and
    // `lib/cloud-client.js portalMessages` explains why there is no fallback.
    messages: (shopId, tok) => `/v1/shops/${seg(shopId)}/published/${seg(tok)}/messages`,
    reply: (shopId, tok) => `/v1/shops/${seg(shopId)}/published/${seg(tok)}/message`,
  };

  /**
   * May this shop publish now, and should publishing start the trial clock?
   *
   * `integrations.js portalTrialAllows`, without the toast and the save: the
   * decision to WRITE `portalTrialStartedAt` is the caller's, made explicit
   * by `startAt` being non-null. A missing trial module means no trial to
   * enforce — the direction that can only leave the portal working.
   */
  function trialGate(cloud, now) {
    const Trial = sibling('KhaytPortalTrial');
    if (!Trial) return { allowed: true, startAt: null, state: null };
    const Plans = sibling('KhaytCloudPlans');
    const c = cloud || {};
    const input = {
      betaFree: Plans ? Plans.isBetaFree() : true,
      subscribed: c.planActive === true,
      startedAt: c.portalTrialStartedAt || null,
      now,
    };
    const s = Trial.portalTrialState(input);
    if (!s.available) return { allowed: false, startAt: null, state: s };
    return { allowed: true, startAt: Trial.trialStartOnPublish(input), state: s };
  }

  /** An http(s) address, or ''. */
  function httpUrl(v) {
    const s = String(v == null ? '' : v).trim();
    return /^https?:\/\/[^\s]+$/i.test(s) ? s : '';
  }

  /**
   * A quote's deposit and pay link, as typed into the publish dialog.
   *
   * { ok, cloudDeposit, cloudPayUrl, lastPayUrl } — `cloudDeposit` null for
   * none, `lastPayUrl` set only when a link was given (the dialog remembers
   * the last one for next time). `ok:false` with `error` for a deposit that is
   * not a positive number or a link that is not an http(s) address.
   */
  function depositForm(depositText, payUrlText) {
    const depRaw = String(depositText == null ? '' : depositText).trim();
    const payRaw = String(payUrlText == null ? '' : payUrlText).trim();
    let cloudDeposit = null;
    if (depRaw) {
      // A plain decimal, or one with proper thousands grouping — and nothing
      // else. Every comma was stripped, so "12,50" (a decimal comma) became
      // 1250 and "1,5" became 15; `Number` also took "0x10" as 16. A comma
      // that is not a thousands separator is refused, not guessed at.
      const plain = /^\d+(\.\d+)?$/.test(depRaw);
      const grouped = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(depRaw);
      if (!plain && !grouped) return { ok: false, error: 'deposit' };
      const n = Number(depRaw.replace(/,/g, ''));
      if (!Number.isFinite(n) || n < 0) return { ok: false, error: 'deposit' };
      const cents = Math.round(n * 100) / 100;
      // Under a cent rounds to nothing: say so rather than store no deposit.
      if (n > 0 && cents === 0) return { ok: false, error: 'deposit' };
      cloudDeposit = cents > 0 ? cents : null;
    }
    const cloudPayUrl = payRaw ? httpUrl(payRaw) : '';
    if (payRaw && !cloudPayUrl) return { ok: false, error: 'pay_url' };
    return { ok: true, cloudDeposit, cloudPayUrl: cloudPayUrl || null, lastPayUrl: cloudPayUrl || null };
  }

  /** Has nobody set this job's price yet (lib/part-from-print-file.js priceNeeded)? */
  function priceToSet(order) {
    const F = (typeof globalThis !== 'undefined' && globalThis.KhaytPartFromPrintFile) || (typeof require === 'function' ? require('./part-from-print-file.js') : null);
    return !!(F && F.priceNeeded(order));
  }

  /** Does the job ask for more than the customer saw when they approved, or in another currency? */
  function askedAbove(order, seen, ctx) {
    const P = sibling('KhaytPortalRefresh');
    if (!ctx || !seen || typeof seen !== 'object' || !P || typeof P.payloadFor !== 'function') return false;
    // Plain digits, or thousands written with commas. Anything else ("1,50") is not known, and held.
    const said = String(seen.amount == null ? '' : seen.amount).trim();
    const saw = /^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(said) ? Number(said.replace(/,/g, '')) : NaN;
    const page = P.payloadFor(order, ctx).payload;
    if (!(+page.amount > 0)) return false;   // nothing is asked for
    const same = (a, b) => !a || !b || String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    if (seen.code && page.currencyCode ? !same(seen.code, page.currencyCode) : !same(seen.currency, page.currency)) return true;
    return !Number.isFinite(saw) || +page.amount > saw + 0.0005;
  }

  /**
   * What the customer did with this link: the "Check response" answer.
   *
   * `items` is `GET /published`'s list. `response` is 'none' | 'approved' |
   * 'declined'; `paid` is the payment provider's word. `advance` is true when
   * an approval should move the job on — only for a job still a quote, as the
   * desktop moved it, through the shop's own status rule.
   *
   * THE CLOUD CALLS A DECLINE `reject`. This read only `decline`, the word the
   * retired PHP backend used, so against the live cloud a customer who
   * declined a quote was reported as "no response yet" on the Mac and the
   * desktop alike (found Nov 12 2026 while adding `stale`). Both words are a
   * decline.
   *
   * `stale` is true when the decline answered an EARLIER version of the quote:
   * the shop has since re-published the same link with a different amount,
   * currency, items or validity, and the customer has not answered the new
   * one. The cloud works that out (`actionStale` on the item, Khayt Cloud
   * #209); nothing here computes a signature. `response` stays 'declined', so
   * every count and filter that asks for a decline is unchanged, and only the
   * wording looks at `stale`.
   *
   * AN APPROVAL BELONGS TO THE PRICE THE CUSTOMER SAW (Dev Hub, Dec 24). The
   * cloud says `actionStale` for an approval too, when the quote came back at a
   * higher price or in another currency. `response` stays 'approved', and the
   * job is NOT moved on: the customer is being asked again. A newer cloud
   * hands such an approval out as `lapsedAction` with `action: null`, so that
   * an app from before this rule reads "no response yet"; both shapes are read.
   *
   * `held` says why an approval doesn't move the job on by itself:
   *   'unpriced'  the job's price is still to be set (priceNeeded); said for a
   *               lapsed one too, as there is no new price to answer yet;
   *   'gave_up'   the cloud refused the page's update and Khayt no longer tries
   *               (`portalRepublishGaveUp`): the shop has to send the quote again;
   *   'behind'    the page still owes a republish (`portalRepublishOwed`), or the job asks for
   *               more than the customer saw (`priceSeen` on the approval), or in another
   *               currency: they may have approved a price the job no longer has, and the
   *               cloud can't tell until its page is up to date. The marks alone miss a
   *               republish still on its way, and a price that came from another device.
   * `ctx` ({ settings, clients, orders }) is what the job's own page figure is worked out
   * from (lib/portal-refresh.js payloadFor); without it, or without `priceSeen` (a cloud
   * from before it), only the marks are read.
   * `declinedNew`: they approved an earlier price and declined this one.
   * test/fixtures/portal-response-vectors.json.
   */
  function responseFor(items, pubToken, order, ctx) {
    const list = Array.isArray(items) ? items : [];
    const item = list.find((x) => x && String(x.token) === String(pubToken || '')) || null;
    if (!item) return { found: false, response: 'none', paid: false, advance: false, stale: false };
    const is = (a) => a && typeof a === 'object' && !!a.type;
    const lapsed = !is(item.action) && is(item.lapsedAction);
    const act = is(item.action) ? item.action : (lapsed ? item.lapsedAction : null);
    const paid = !!(item.payment && item.payment.status === 'paid');
    const type = act && act.type ? String(act.type) : '';
    const declined = type === 'reject' || type === 'decline';
    const response = type === 'approve' ? 'approved' : (declined ? 'declined' : 'none');
    const stale = response !== 'none' && (lapsed || item.actionStale === true);
    const quote = response === 'approved' && !!order && order.status === 'quote';
    const held = !quote ? '' : priceToSet(order) ? 'unpriced'
      : stale ? '' : order.portalRepublishGaveUp === true ? 'gave_up'
        : order.portalRepublishOwed === true || askedAbove(order, act.priceSeen, ctx) ? 'behind' : '';
    const before = declined && Array.isArray(act.previous) ? act.previous[0] : null;
    const declinedNew = !!(declined && !stale && before && before.type === 'approve');
    return { found: true, response, paid, advance: quote && !stale && !held, stale, held, declinedNew, note: act && act.note ? String(act.note) : '' };
  }

  /**
   * The "Check response" line, as words to look up and a tone, so every app
   * words the same answer the same way. `said` is `responseFor`'s answer,
   * optionally with `advanced` (the job was moved on just now).
   *
   * { key, tone, mark, paidNote }: `key` is a locale key, `tone` is 'live' |
   * 'late' | 'wait' | 'muted', `mark` is '✓' | '✗' | '', and `paidNote` is true
   * when "deposit paid" should follow the line. An answer to an EARLIER
   * version (`stale`) is not an answer to this quote: it is waiting, in steel.
   */
  function responseLine(said) {
    const s = said || {};
    const paid = !!s.paid;
    if (s.response === 'approved') {
      if (s.held === 'unpriced') return { key: 'cloud.portal_approved_unpriced', tone: 'wait', mark: '', paidNote: paid };
      if (s.stale) return { key: 'cloud.portal_approved_earlier', tone: 'wait', mark: '', paidNote: paid };
      if (s.held === 'gave_up') return { key: 'cloud.portal_approved_gave_up', tone: 'wait', mark: '', paidNote: paid };
      if (s.held === 'behind') return { key: 'cloud.portal_approved_behind', tone: 'wait', mark: '', paidNote: paid };
      return s.advanced
        ? { key: 'cloud.portal_approved_advanced', tone: 'live', mark: '✓', paidNote: paid }
        : { key: 'cloud.portal_approved', tone: 'live', mark: '✓', paidNote: paid };
    }
    if (s.response === 'declined') {
      return s.stale
        ? { key: 'cloud.portal_declined_earlier', tone: 'wait', mark: '', paidNote: paid }
        : { key: s.declinedNew ? 'cloud.portal_declined_new' : 'cloud.portal_declined', tone: 'late', mark: '✗', paidNote: paid };
    }
    return paid
      ? { key: 'cloud.portal_deposit_paid', tone: 'live', mark: '✓', paidNote: false }
      : { key: 'cloud.portal_no_response', tone: 'muted', mark: '', paidNote: false };
  }

  /**
   * A refusal from the cloud, as a key the caller words and a fallback.
   *
   * { code, text }: `code` is one of 'viewer' | 'other_shop' | 'too_large' |
   * 'not_this_shop' | 'rate' | 'bad_request' | 'server', and `text` is the
   * server's own reason when it gave one.
   */
  function errorFor(status, body) {
    const said = body && typeof body === 'object' && typeof body.error === 'string' ? body.error : '';
    const code = status === 403 ? 'viewer'
      : status === 409 ? 'other_shop'
      : status === 413 ? 'too_large'
      : status === 404 ? 'not_this_shop'
      : status === 429 ? 'rate'
      : status === 400 ? 'bad_request'
      : 'server';
    return { code, text: said || `HTTP ${status}` };
  }

  /**
   * Published, but the customer's email was not linked — the shop's daily
   * allowance of new customer addresses is spent. The link still works; the
   * customer just cannot sign in to it today. Null when there is nothing to say.
   */
  function linkNote(body) {
    if (!body || typeof body !== 'object') return null;
    if (body.customerEmailLinked === false) return String(body.note || 'link_cap');
    return null;
  }

  /** The thread, newest last, each message a { from, text, at } the screen can trust. */
  function threadFrom(body) {
    const list = body && Array.isArray(body.messages) ? body.messages : [];
    return list
      .filter((m) => m && typeof m.text === 'string' && m.text.trim())
      .map((m) => ({ from: m.from === 'shop' ? 'shop' : 'customer', text: String(m.text), at: Number(m.at) || 0 }))
      .sort((a, b) => a.at - b.at);
  }

  // ── A PORTAL PAYMENT, RECORDED ON THE JOB ONCE ────────────────────────────
  //
  // `responseFor(...).paid` was only ever SAID: "deposit paid" on the sheet,
  // and the shop then typed the same money in by hand. This writes it, through
  // the shop's own payment rule (`KhaytOrderPayment.recordPayment`), so the
  // status, the cap at what was billed and every effect a payment owes are the
  // ones a payment typed in gets.
  //
  // EXACTLY ONCE. Each payment is keyed — the provider's reference when it
  // gave one, else the moment the cloud took it — and the key goes on the job
  // (`portalPayments`) in the same write as the money. A second "Check
  // response", the Mac's own timer, or the other app reading the same item
  // after a sync all find the key and change nothing.
  //
  // NOT TWICE WHEN THE SHOP GOT THERE FIRST. A deposit already typed in by
  // hand — same amount, dated within `MATCH_DAYS` of the portal's — is noted
  // against the key and not added again. The job's paid figure is a running
  // total, not a list of payments, so the amount and the date are what can be
  // matched.
  //
  // THE JOB'S OWN CURRENCY. The portal asks for the job's own figures
  // (`portal-refresh.js` builds `depositAmount` from `cloudDeposit` and
  // `amount` from the job's gross), so the payment is in them too and goes
  // onto `paidAmount` as it is. The stored `fxRate` is copied onto the note so
  // the base-currency figure is the one the job was saved at. Revenue is never
  // touched here: it is read net of tax from the job by the reports, as for
  // any payment.

  /** Two payments this many days apart, of one amount, are the same one. */
  const MATCH_DAYS = 3;
  /** How many portal payments a job remembers. */
  const KEEP_PAYMENTS = 50;

  const cents = (n) => Math.round((+n || 0) * 100) / 100;

  /** `YYYY-MM-DD`, local, of a time in milliseconds; '' for none. */
  function localDay(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const p = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /** Whole days between two `YYYY-MM-DD` days, or null. */
  function daysApart(a, b) {
    const da = Date.parse(String(a || '').slice(0, 10) + 'T00:00:00');
    const db = Date.parse(String(b || '').slice(0, 10) + 'T00:00:00');
    if (!Number.isFinite(da) || !Number.isFinite(db)) return null;
    return Math.abs(Math.round((da - db) / 86400000));
  }

  /**
   * The key one portal payment is recorded under: the provider's reference,
   * else the moment the cloud took it, else the link itself.
   */
  function paymentKey(pubToken, payment) {
    const p = payment || {};
    const ref = String(p.ref == null ? '' : p.ref).trim();
    if (ref) return 'ref:' + ref;
    if (Number(p.at) > 0) return 'at:' + String(pubToken || '') + ':' + Number(p.at);
    return 'tok:' + String(pubToken || '');
  }

  /**
   * The amount a portal payment was for: the provider's figure when it gave
   * one, else the deposit the link asked for. 0 when neither says.
   */
  function paymentAmount(payment, order, digits) {
    // At the job currency's own minor digits (`digits`; 2 when not said): a Kuwaiti dinar keeps its fils.
    const d = Number.isInteger(digits) && digits >= 0 && digits <= 3 ? digits : 2;
    const round = (v) => Math.round(v * Math.pow(10, d)) / Math.pow(10, d);
    const said = String(payment && payment.amount != null ? payment.amount : '').trim().replace(/,/g, '');
    const n = /^\d+(\.\d+)?$/.test(said) ? Number(said) : NaN;
    if (Number.isFinite(n) && n > 0) return round(n);
    const asked = +(order && order.cloudDeposit);
    return Number.isFinite(asked) && asked > 0 ? round(asked) : 0;
  }

  /**
   * The 3-day same-amount rule, read without changing anything: is `amount` a figure the shop
   * already typed in by hand (the job's paid amount or its deposit, within one halala) within
   * MATCH_DAYS of `day`? recordPortalPayment answers `matched` (noted, not added) when it is.
   * Compared in WHOLE halalas, never as floats: |250.10 - 250.11| is a hair over 0.01 in binary
   * while |300 - 300.01| is not, and a native port could not reproduce which side a pair lands on.
   */
  function sameAsTypedByHand(order, amount, day) {
    const paid = +order.paidAmount || 0;
    const halalas = Math.round(amount * 100);
    const byHand = [+order.paidAmount, +order.depositAmount]
      .some((v) => Number.isFinite(v) && v > 0 && Math.abs(Math.round(v * 100) - halalas) <= 1);
    const apart = daysApart(order.paidAt, day);
    return paid > 0 && byHand && apart != null && apart <= MATCH_DAYS;
  }

  /**
   * BEFORE recording a payment a person confirms (payments design rev 3, R1: a provider's payment
   * shown as "likely received, confirm"): would recordPortalPayment answer `matched`, i.e. skip it
   * as the same payment the shop already typed in? Then the app asks "<amount> was already
   * recorded on <day>. Same payment, or another one?" and, for Another, records with
   * `{ another: true }`. Pure: reads, never changes the job.
   *
   * → `{ ask: true, amount, day, recordedOn }` when the question applies (`recordedOn`: the job's
   * `paidAt`), else `{ ask: false, outcome }` with what recordPortalPayment would do instead, so
   * the app can say `already` without asking (`outcome` is one of none, already, no_amount, or
   * 'record', meaning it would be recorded, settled or not, without the question).
   */
  function portalPaymentQuestion(items, pubToken, order, ctx) {
    const c = ctx || {};
    if (!order || typeof order !== 'object') return { ask: false, outcome: 'none' };
    const list = Array.isArray(items) ? items : [];
    const item = list.find((x) => x && String(x.token) === String(pubToken || '')) || null;
    const payment = item && item.payment && typeof item.payment === 'object' ? item.payment : null;
    if (!payment || payment.status !== 'paid') return { ask: false, outcome: 'none' };
    const key = paymentKey(pubToken, payment);
    const seen = Array.isArray(order.portalPayments) ? order.portalPayments : [];
    if (seen.some((p) => p && p.key === key)) return { ask: false, outcome: 'already' };
    const amount = paymentAmount(payment, order);
    if (!(amount > 0)) return { ask: false, outcome: 'no_amount' };
    const day = localDay(payment.at) || c.today || '';
    if (sameAsTypedByHand(order, amount, day)) {
      return { ask: true, amount, day, recordedOn: order.paidAt == null ? null : String(order.paidAt) };
    }
    return { ask: false, outcome: 'record' };
  }

  /**
   * Record a payment the customer made through the portal, once.
   *
   * `items`/`pubToken` as for `responseFor`. `ctx`: `{ today, settings, another }` —
   * `today` the local `YYYY-MM-DD` for a payment with no time of its own. `another: true` (payments
   * design rev 3, R1): a person said this is ANOTHER payment, not the one already typed in, so the
   * 3-day same-amount skip (`matched`) does not apply and it is recorded additively; it is still
   * exactly once per key (`already`), still `settled` when nothing is owed, and the note of a
   * payment it RECORDED says `another: true`. Ask portalPaymentQuestion first.
   *
   * MUTATES `order` (as `recordPayment` does) for every outcome but `none`
   * and `already`. Returns `{ outcome, amount, key, effects, notices }`:
   *
   *   none       nothing paid on this link
   *   already    this payment is on the job; nothing changed
   *   recorded   the payment was added; `effects` are recordPayment's
   *   matched    the shop had typed it in by hand; noted, not added
   *   settled    the job owed nothing more; noted, not added
   *   no_amount  paid, but neither the provider nor the link says how much;
   *              noted, so it is said once and not on every look
   *
   * `amount` is in the job's own currency. `effects` is empty except for
   * `recorded`, where the caller performs them as for any payment; for the
   * other noted outcomes the caller saves.
   */
  function recordPortalPayment(items, pubToken, order, ctx) {
    const c = ctx || {};
    const none = { outcome: 'none', amount: 0, key: '', effects: [], notices: [] };
    if (!order || typeof order !== 'object') return none;
    const list = Array.isArray(items) ? items : [];
    const item = list.find((x) => x && String(x.token) === String(pubToken || '')) || null;
    const payment = item && item.payment && typeof item.payment === 'object' ? item.payment : null;
    if (!payment || payment.status !== 'paid') return none;

    const key = paymentKey(pubToken, payment);
    const seen = Array.isArray(order.portalPayments) ? order.portalPayments : [];
    // A key under a CURRENCY MISMATCH is not consumed: nothing was recorded, and once the job's currency
    // agrees (or the owner fixes it) the same payment is recorded then.
    // (Notes of a mismatch only exist where overpaidWrites is on: without it this is main's check.)
    if (seen.some((p) => p && p.key === key && p.outcome !== 'currency_mismatch')) {
      return { outcome: 'already', amount: 0, key, effects: [], notices: [] };
    }

    const Money = sibling('KhaytOrderMoney');
    const code = Money && typeof Money.orderCurrency === 'function'
      ? Money.orderCurrency(order, { settings: c.settings || {}, clients: c.clients || [] })
      : order.currency;
    const Cur = sibling('KhaytCurrencies');
    const digits = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
    const roundIn = (v) => Math.round((+v || 0) * Math.pow(10, digits)) / Math.pow(10, digits);
    const halfUnit = 0.5 / Math.pow(10, digits);
    const amount = paymentAmount(payment, order, digits);
    const day = localDay(payment.at) || c.today || '';
    // A payment that says it is in ANOTHER currency than the job's (#3055 review): nothing is recorded
    // (not the part the bill could take, not a customer credit) and the key is not consumed. The owner
    // is told; a later look that sees the same mismatch says nothing new (`repeat`).
    const said = typeof payment.currency === 'string' ? payment.currency.trim().toUpperCase() : '';
    // OVERPAID money (and this mismatch rule with it) is the business of a host that keeps it
    // (`ctx.overpaidWrites`, the desktop until the Mac's Swift readers land, #3055 review): without
    // it, today's behaviour exactly.
    const keepsOverpaid = c.overpaidWrites === true;
    if (keepsOverpaid && said && (!code || said !== String(code).toUpperCase())) {
      // A repeat is the SAME payment seen again: same key, amount and currency. A `tok:` key (no
      // reference, no time) is shared by every payment on the link, so a second, different mismatched
      // payment is never mistaken for a repeat.
      const repeat = seen.some((p) => p && p.key === key && p.outcome === 'currency_mismatch'
        && p.amount === amount && p.paidIn === said);
      if (!repeat) {
        const entry = { key, outcome: 'currency_mismatch', amount, recorded: 0, day, paidIn: said };
        if (code) entry.currency = String(code);
        if (payment.ref) entry.ref = String(payment.ref).slice(0, 120);
        order.portalPayments = seen.concat([entry]).slice(-KEEP_PAYMENTS);
      }
      return { outcome: 'currency_mismatch', amount, key, paidIn: said, currency: code || null, repeat,
        effects: [], notices: [{ type: 'currency_mismatch', key: 'pay.currency_mismatch', paidIn: said }] };
    }
    const note = (outcome, recorded, overpaid, added) => {
      const entry = { key, outcome, amount, recorded: roundIn(recorded), day };
      if (keepsOverpaid && said) entry.paidIn = said;
      // EXACTLY what this payment added to paidAmount, unrounded: the undo takes back this and nothing
      // else (a bill at 10.125 undoes to 9, never 8.995).
      if (added !== undefined && keepsOverpaid) entry.added = added;
      if (overpaid > 0) entry.overpaid = roundIn(overpaid);
      if (code) entry.currency = String(code);
      if (order.fxRate != null && Number.isFinite(+order.fxRate)) entry.fxRate = +order.fxRate;
      if (payment.ref) entry.ref = String(payment.ref).slice(0, 120);
      if (c.another === true && (outcome === 'recorded' || outcome === 'overpaid')) entry.another = true;   // only what it ADDED
      order.portalPayments = seen.concat([entry]).slice(-KEEP_PAYMENTS);
    };

    if (!(amount > 0)) {
      note('no_amount', 0);
      return { outcome: 'no_amount', amount: 0, key, effects: [], notices: [] };
    }

    const Pay = sibling('KhaytOrderPayment');
    const paid = +order.paidAmount || 0;
    const another = c.another === true;
    if (!another && sameAsTypedByHand(order, amount, day)) {
      note('matched', 0);
      return { outcome: 'matched', amount, key, effects: [], notices: [] };
    }

    // A VOIDED OR CREDITED invoice: the customer has paid all the same, so the money is recorded,
    // never dropped as 'settled', and recordPayment flags the job `paidAfterVoid` for the shop to
    // refund or re-invoice (Mac lane via Dev Hub, Dec 3).
    const voided = !!(Pay && typeof Pay.statusOf === 'function' && Pay.statusOf(order, c) === 'voided');
    // `cashDue(...).cash` is the most the job's paid figure can reach (billed,
    // less credit notes and gift cards); what is left is that, less what is in.
    const room = Pay && typeof Pay.cashDue === 'function' ? Pay.cashDue(order, c).cash - paid : Infinity;
    if (!Pay || (!voided && !(room > halfUnit))) {
      // A person said it is ANOTHER payment and the job owes nothing: real money, not earned, so it is
      // OWED BACK (overpaid), never dropped. Unconfirmed, it stays 'settled' (it may be the money the
      // shop typed in by hand).
      if (another && keepsOverpaid && Pay && typeof Pay.addOverpaid === 'function'
        && Pay.addOverpaid(order, { key, at: day || null, amount, method: 'other' })) {
        note('overpaid', 0, amount);
        return { outcome: 'overpaid', amount, overpaid: amount, key,
          effects: [{ type: 'save' }, { type: 'render' }, { type: 'accounting' }], notices: [{ type: 'overpaid', key: 'pay.overpaid', amount }] };
      }
      note('settled', 0);
      return { outcome: 'settled', amount, key, effects: [], notices: [] };
    }

    // What goes onto the job is what it OWES NOW (`room`: the bill less credit notes, gift cards and
    // carries, cashDue), never more; the rest is money received above it, OWED BACK (overpaid). One
    // figure for both (#3055 review): bill 1150, gift card 200, 900 paid, then 300 → 50 recorded, 250
    // owed back. A voided job takes it all (paidAfterVoid), as before.
    const toJob = keepsOverpaid && !voided ? Math.min(amount, roundIn(room)) : amount;
    const r = Pay.recordPayment(order, { amount: roundIn(paid + toJob), method: 'other', paidAt: day || null },
      { today: c.today, settings: c.settings, orders: c.orders, received: true });
    const added = (+order.paidAmount || 0) - paid;
    const recorded = roundIn(added);
    // Judged UNROUNDED against half a minor unit, then rounded: a bill at 10.125 taking 1.13 leaves a
    // 0.005 gap that is rounding, not money paid above the bill.
    const excessRaw = amount - added;
    const excess = roundIn(excessRaw);
    let overpaid = 0;
    if (keepsOverpaid && !voided && excessRaw > halfUnit && excess > 0 && typeof Pay.addOverpaid === 'function'
      && Pay.addOverpaid(order, { key, at: day || null, amount: excess, method: 'other' })) overpaid = excess;
    note('recorded', recorded, overpaid, added);
    const notices = (r.notices || []).concat(overpaid > 0 ? [{ type: 'overpaid', key: 'pay.overpaid', amount: overpaid }] : []);
    return { outcome: 'recorded', amount: recorded, overpaid, key, effects: r.effects, notices };
  }

  /**
   * The owner says this portal payment IS money already on the job ("Same payment"), even where the
   * live rule would now record it (the job's paid figure moved since the question was asked). Writes
   * its note as `matched` and adds NO money; once per key. Refused when the key is already noted
   * (a currency mismatch's note does not consume it), when the payment is not paid, and when it has
   * no amount. Undo with undoPortalPayment, which takes a `matched` note off so the payment is asked
   * about again.
   *
   * `key`: the payment's key as portalPaymentQuestion / paymentKey gave it. `payment`: what the cloud
   * reported; `key` must be paymentKey(page token, payment), the token being `ctx.pubToken` or else the
   * job's trackingToken. `ctx`: { settings, clients, today, now, pubToken? }.
   * → { ok: true, outcome: 'matched', amount, key, effects } | { ok: false, refused: 'already'|'not_paid'|'no_amount'|'bad_key' }
   */
  function notePortalPaymentSame(order, key, payment, ctx) {
    const c = ctx || {};
    if (!order || typeof order !== 'object' || typeof key !== 'string' || !key) return { ok: false, refused: 'bad_key' };
    const pay = payment && typeof payment === 'object' ? payment : null;
    if (!pay || pay.status !== 'paid') return { ok: false, refused: 'not_paid' };
    // The key must be THIS payment's, worked out as the record path works it out (paymentKey, with the
    // job's page token): a note under another payment's key would make that payment answer `already`
    // when it arrives, and it would be dropped (#3068 review).
    const token = typeof c.pubToken === 'string' && c.pubToken ? c.pubToken : order.trackingToken;
    if (key !== paymentKey(token, pay)) return { ok: false, refused: 'bad_key' };
    const seen = Array.isArray(order.portalPayments) ? order.portalPayments : [];
    if (seen.some((p) => p && p.key === key && p.outcome !== 'currency_mismatch')) return { ok: false, refused: 'already' };
    const Money = sibling('KhaytOrderMoney');
    const code = Money && typeof Money.orderCurrency === 'function'
      ? Money.orderCurrency(order, { settings: c.settings || {}, clients: c.clients || [] }) : order.currency;
    const Cur = sibling('KhaytCurrencies');
    const digits = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
    const amount = paymentAmount(pay, order, digits);
    if (!(amount > 0)) return { ok: false, refused: 'no_amount' };
    const entry = { key, outcome: 'matched', amount, recorded: 0, day: localDay(pay.at) || c.today || '', byOwner: true };
    if (pay.ref) entry.ref = String(pay.ref).slice(0, 120);
    if (c.now) entry.at = String(c.now);
    order.portalPayments = seen.concat([entry]).slice(-KEEP_PAYMENTS);
    return { ok: true, outcome: 'matched', amount, key, effects: [{ type: 'save' }] };
  }

  /**
   * The portal payments on this job left UNRECORDED for a currency mismatch and not resolved since
   * (no later note under the same key records it). → [{ key, amount, paidIn, currency, day }].
   */
  function unresolvedMismatches(order) {
    if (!order || order.voidedAt || order.creditedAt || order.status === 'cancelled') return [];
    const seen = Array.isArray(order.portalPayments) ? order.portalPayments : [];
    // Settled by a LATER note that records the same payment. A key that names one payment (a reference
    // or a time) is settled by any later record under it, whatever currency it came in (Moyasar fixed
    // it to the job's currency: the alert must not hang around). A `tok:` key is shared by every payment
    // on the link, so there only the same amount AND currency settles it (#3055 re-review).
    const settles = (m, at) => seen.some((p, i) => i > at && p && p.outcome !== 'currency_mismatch' && p.key === m.key
      && (!String(m.key).startsWith('tok:') || (p.amount === m.amount && (!p.paidIn || p.paidIn === m.paidIn))));
    return seen.filter((p, i) => p && p.outcome === 'currency_mismatch' && !p.dismissedAt && !settles(p, i))
      .map((p) => ({ key: p.key, amount: p.amount, paidIn: p.paidIn || '', currency: p.currency || '', day: p.day || '' }));
  }

  /**
   * Watch this job's page for payments even with nothing unresolved: it had a currency mismatch (the
   * owner may have dismissed it) and still owes money and can take it. A correct payment made later
   * then arrives without anyone looking (Dev Hub, #3055 round 4).
   */
  function watchAfterMismatch(order, ctx) {
    if (!order || order.voidedAt || order.creditedAt || order.status === 'cancelled') return false;
    // What is DUE, worked out (manualCap's owed-now), never the stored paymentStatus: a never-paid job
    // with nothing due (no bill) would otherwise be watched forever (#3069 review).
    const Pay = sibling('KhaytOrderPayment');
    if (Pay && typeof Pay.manualCap === 'function') {
      if (!(Pay.manualCap(order, ctx || {}).owedNow > 0)) return false;
    } else if (order.paymentStatus === 'paid') return false;
    const seen = Array.isArray(order.portalPayments) ? order.portalPayments : [];
    return seen.some((p) => p && p.outcome === 'currency_mismatch');
  }

  /**
   * "Dismiss: I'll handle it in Moyasar": the owner takes this mismatched payment out of Khayt's hands.
   * Stamps `dismissedAt` on its note; nothing is recorded and the key stays unconsumed.
   * `m`: { key, amount, paidIn } as unresolvedMismatches returned it. → { ok }.
   */
  function dismissMismatch(order, m, ctx) {
    const seen = order && Array.isArray(order.portalPayments) ? order.portalPayments : [];
    const note = m && seen.find((p) => p && p.outcome === 'currency_mismatch' && !p.dismissedAt
      && p.key === m.key && p.amount === m.amount && (p.paidIn || '') === (m.paidIn || ''));
    if (!note) return { ok: false };
    note.dismissedAt = String((ctx && ctx.now) || new Date().toISOString());
    return { ok: true };
  }

  /**
   * Take back a portal payment that was recorded — the shop had typed the same
   * deposit in by hand, further apart than `MATCH_DAYS`, so it was counted
   * twice.
   *
   * What was ADDED comes off the job's paid figure and the status is derived
   * again. The note STAYS, with `outcome: 'undone'`: its key is what tells a
   * later check (this app's timer, the other app) that this payment has been
   * seen, so removing it would have the next look record it all over again.
   * No webhook or email: nothing new was received.
   *
   * MUTATES `order`. `{ ok, amount }` — `ok:false` when there is no recorded
   * payment under `key` (already undone, or never recorded).
   */
  function undoPortalPayment(order, key, ctx) {
    const c = ctx || {};
    const seen = order && Array.isArray(order.portalPayments) ? order.portalPayments : [];
    // A `matched` note added no money: undoing it takes the note off, so the payment is asked about
    // (or recorded) again on the next look. Nothing on the job changes.
    const same = seen.find((p) => p && p.key === key && p.outcome === 'matched');
    if (same) {
      order.portalPayments = seen.filter((p) => p !== same);
      return { ok: true, amount: 0, unmatched: true };
    }
    const entry = seen.find((p) => p && p.key === key && (p.outcome === 'recorded' || p.outcome === 'overpaid'));
    if (!entry) return { ok: false, amount: 0 };
    // To the fils (three decimals hold every currency), not the halala.
    const milli = (v) => Math.round((+v || 0) * 1000) / 1000;
    // A note with `added` (written only where overpaidWrites is on) takes back exactly that, and the
    // RESULT is rounded to the job currency's digits (no float noise: 241.79 stays 241.79). A note
    // without it (the Mac, older notes) takes main's own computation, unchanged.
    const exact = typeof entry.added === 'number' && Number.isFinite(entry.added);
    const back = exact ? entry.added : cents(entry.recorded);
    const Pay0 = sibling('KhaytOrderPayment');
    const over = milli(entry.overpaid);
    if (over > 0 && Pay0 && typeof Pay0.owedBackOf === 'function') {
      // Its OVERPAID part comes back off what is owed back. Already refunded or carried, it cannot:
      // the refund or carry is undone first (refused, nothing changed).
      const owed = Pay0.owedBackOf(order, Array.isArray(c.orders) ? c.orders : [order], c);
      if (owed + 0.0005 < over) return { ok: false, amount: 0, refused: 'already_refunded' };
      // A DATED REVERSAL on the day it is undone (#3108 phase 2 review), never a deletion: the receipt
      // keeps its day in any period already exported.
      if (typeof Pay0.reverseKeptReceipt === 'function') {
        Pay0.reverseKeptReceipt(order, key, typeof Pay0.correctionDay === 'function' ? Pay0.correctionDay(c) : null);
      } else {
        const op = order.overpaid && typeof order.overpaid === 'object' ? order.overpaid : {};
        const receipts = (Array.isArray(op.receipts) ? op.receipts : []).filter((x) => !(x && String(x.key) === String(key)));
        const refunds = Array.isArray(op.refunds) ? op.refunds : [];
        if (receipts.length || refunds.length) order.overpaid = Object.assign({}, op, { receipts, refunds });
        else delete order.overpaid;
      }
    }
    let paid;
    if (exact) {
      const Money = sibling('KhaytOrderMoney');
      const code = Money && typeof Money.orderCurrency === 'function'
        ? Money.orderCurrency(order, { settings: c.settings || {}, clients: c.clients || [] }) : order.currency;
      const Cur = sibling('KhaytCurrencies');
      const digits = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
      const f = Math.pow(10, digits);
      paid = Math.max(0, Math.round(((+order.paidAmount || 0) - back) * f) / f);
    } else {
      paid = Math.max(0, cents((+order.paidAmount || 0) - back));
    }
    const Pay = sibling('KhaytOrderPayment');
    // Logged as a lowering on the day it is taken back (#3108 phase 2 review 1).
    if (Pay && typeof Pay.lowerPaid === 'function' && paid < (+order.paidAmount || 0)) Pay.lowerPaid(order, paid, c, 'lowered');
    else order.paidAmount = paid;
    if (!(paid > 0)) { order.paidAt = null; order.paymentMethod = null; }
    if (Pay && typeof Pay.statusOf === 'function') order.paymentStatus = Pay.statusOf(order, c);
    entry.outcome = 'undone';
    if (c.now) entry.undoneAt = String(c.now);
    return { ok: true, amount: exact ? milli(back) : back };
  }

  const api = { portalUrl, paths, trialGate, depositForm, responseFor, responseLine, errorFor, linkNote, threadFrom, httpUrl, portalPaymentQuestion,
    recordPortalPayment, undoPortalPayment, unresolvedMismatches, dismissMismatch, watchAfterMismatch, notePortalPaymentSame, paymentKey, paymentAmount, MATCH_DAYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPortalOwner = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
