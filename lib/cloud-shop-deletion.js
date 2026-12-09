'use strict';
/**
 * A Khayt Cloud shop that is WAITING TO BE DELETED, or has been (khayt-cloud #267/#268, the account
 * area #272). The rules every app reads the cloud's answers by, so the desktop, the Mac and the phone
 * say the same thing at the same moment (test/fixtures/cloud-shop-deletion-vectors.json).
 *
 * The cloud's side (its docs/api-contract.md; ~/Khayt-proposals/cloud-export-delete-mac.md):
 *  - POST /v1/account/delete-shop asks; the shop is deleted 14 days later (`deleteAfter`).
 *  - While it waits, every write that checks the shop answers 423 { reason: "shop-deleting",
 *    deleteAfter }. Reads stay 200.
 *  - GET /v1/account/delete-shop answers { pending:false } or { pending:true, deleteAfter, … }; its date
 *    is the one to show (it can be later than a 423's).
 *  - After the deletion runs, every call with the old credential answers 401, the same 401 as a
 *    password reset. Nothing says "deleted". So the app REMEMBERS the date it was told, and a 401 at or
 *    after it means deleted, not "sign in again".
 *
 * The memo (`{ deleteAfter, readOnly }`) is device-local and never travels in the book: it describes
 * this device's account, not the shop's records. A 401 never clears anything local, here or anywhere.
 */
(function (global) {
  const REASON_DELETING = 'shop-deleting';
  /** While paused, how often to ask GET whether the deletion was cancelled elsewhere (30 minutes); and how
   *  long a 423 that came after its own date holds pushes. */
  const RECHECK_MS = 30 * 60 * 1000;

  function timeOf(iso) {
    const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : null;
  }
  function nowOf(now) {
    if (typeof now === 'number' && Number.isFinite(now)) return now;
    const t = timeOf(now);
    return t === null ? Date.now() : t;
  }
  function blank() { return { deleteAfter: null, readOnly: false }; }
  function clean(memo) {
    const m = memo && typeof memo === 'object' ? memo : {};
    const out = { deleteAfter: timeOf(m.deleteAfter) === null ? null : String(m.deleteAfter), readOnly: m.readOnly === true };
    // A 423 that came at or after its own date (#276's buyer hold keeps the shop longer): pushes are held
    // RECHECK_MS from then, not tried on every edit (#3193 re-check, minor).
    if (timeOf(m.heldUntil) !== null) out.heldUntil = String(m.heldUntil);
    return out;
  }
  /** The later of two dates (a re-request after a cancel only ever moves the date later). */
  function later(a, b) {
    const ta = timeOf(a); const tb = timeOf(b);
    if (ta === null) return tb === null ? null : b;
    if (tb === null) return a;
    return tb > ta ? b : a;
  }

  /**
   * What the app knows after GET /v1/account/delete-shop answered `body`. pending:false clears
   * everything (cancelled, or never asked): pushes resume. pending:true takes the GET's date, which is
   * the one to show, and does NOT make the device read-only by itself: only a refused write does that,
   * so a member's device that has nothing to send is not told it cannot send.
   */
  function fromStatus(memo, body) {
    const m = clean(memo);
    if (!body || typeof body !== 'object') return m;
    if (body.pending === false) return blank();
    if (body.pending === true && timeOf(body.deleteAfter) !== null) {
      const out = { deleteAfter: String(body.deleteAfter), readOnly: m.readOnly };
      if (m.heldUntil) out.heldUntil = m.heldUntil;
      return out;
    }
    return m;
  }

  /**
   * What a cloud answer means. `res`: { status, body } (body.reason, body.deleteAfter as the cloud sent
   * them). `ctx.route`: 'delete-shop' for the POST that asks for the deletion, whose 401 "password" is
   * the wrong password and never "sign in again". → { kind, memo }:
   *   'deleting'        423 shop-deleting: read-only until memo.deleteAfter (the memo now says so);
   *   'check'           a 401 at or after a remembered date: maybe deleted, maybe only a sign-in that
   *                     ended (an expired token, a password change, #256's rotation) on a shop whose
   *                     deletion was cancelled by the emailed link. Ask GET /v1/account/delete-shop once
   *                     and read its answer with afterCheck: never "deleted" on a date alone (#3193 review);
   *   'wrong-password'  the delete POST's 401 reason "password";
   *   'sign-in'         any other 401: sign in again (#91), as before;
   *   null              none of these: the caller's own handling, unchanged.
   */
  function classify(memo, res, ctx) {
    const m = clean(memo);
    const status = res && Number(res.status);
    const body = res && res.body && typeof res.body === 'object' ? res.body : {};
    const c = ctx || {};
    if (status === 423 && body.reason === REASON_DELETING) {
      const memo2 = { deleteAfter: later(m.deleteAfter, timeOf(body.deleteAfter) === null ? null : String(body.deleteAfter)), readOnly: true };
      // Refused at or after every date it knows (a hold past the date, or no date): pushes are held for
      // RECHECK_MS, and the caller asks GET for the date the shop is held to.
      const when = timeOf(memo2.deleteAfter);
      const t = nowOf(c.now);
      if (when === null || t >= when) memo2.heldUntil = new Date(t + RECHECK_MS).toISOString();
      return { kind: 'deleting', memo: memo2 };
    }
    if (status === 401) {
      if (c.route === 'delete-shop' && body.reason === 'password') return { kind: 'wrong-password', memo: m };
      const when = timeOf(m.deleteAfter);
      if (when !== null && nowOf(c.now) >= when) return { kind: 'check', memo: m };
      return { kind: 'sign-in', memo: m };
    }
    return { kind: null, memo: m };
  }

  /**
   * The answer to the GET asked after a 'check'. DELETED only when that GET is refused (401) too AND the
   * remembered date has passed: then every door is shut. pending:false (cancelled, the emailed link) or
   * pending:true (still waiting) means the shop is there and this device's sign-in ended: sign in again,
   * with the memo as the GET says. No answer at all (offline, a 5xx) is not proof: sign in again.
   * → { kind: 'deleted' | 'sign-in', memo }.
   */
  function afterCheck(memo, res, ctx) {
    const m = clean(memo);
    const status = res && Number(res.status);
    const body = res && res.body && typeof res.body === 'object' ? res.body : null;
    const when = timeOf(m.deleteAfter);
    // The GET used the same token as the refused call, so a token that died on its own (a password
    // change, #256's rotation, a revoked device) looks the same as a deleted shop: the screen SAYS so and
    // offers signing in again first (offerSignIn; Website's words, #3193 re-check).
    if (status === 401 && when !== null && nowOf(ctx && ctx.now) >= when) return { kind: 'deleted', offerSignIn: true, memo: m };
    if (status === 200 && body) return { kind: 'sign-in', memo: fromStatus(m, body) };
    return { kind: 'sign-in', memo: m };
  }

  /**
   * A write or a read the cloud ACCEPTED (2xx): the shop is there and this device may use it, so nothing
   * remembered about a deletion stands (cancelled, maybe from the emailed link). A date that outlived a
   * cancel would turn the next ordinary 401 into "deleted" (#3193 review 1).
   */
  function accepted() { return blank(); }

  /**
   * Are this device's cloud pushes paused? Only after a refused write (readOnly) and only until the
   * date: then one push is tried, and its answer says what happened (a 401: deleted; a 200: cancelled
   * after all). A date that cannot be read pauses nothing.
   */
  function pausedUntil(m) {
    const a = timeOf(m.deleteAfter); const b = timeOf(m.heldUntil);
    if (a === null) return b;
    if (b === null) return a;
    return Math.max(a, b);
  }
  function pushesPaused(memo, now) {
    const m = clean(memo);
    const until = pausedUntil(m);
    return m.readOnly && until !== null && nowOf(now) < until;
  }

  /** Milliseconds until the paused pushes may be tried again (0 when they are not paused). */
  function resumeInMs(memo, now) {
    if (!pushesPaused(memo, now)) return 0;
    return pausedUntil(clean(memo)) - nowOf(now);
  }

  /**
   * The word for a refused POST /v1/account/delete-shop, as a key under `cloud.del.err.` (the account
   * area's words, Website-approved): 400 → name, 401 password → password, 403 → owner, 409 by its
   * reason, 429 → rate. Anything else → failed. The 409 reasons the cloud names are account-required,
   * already-pending, payment-open; DELETE's deleting-now is a 409 too.
   */
  const CONFLICTS = ['account-required', 'already-pending', 'payment-open', 'deleting-now'];
  function refusalKey(res) {
    const status = res && Number(res.status);
    const body = res && res.body && typeof res.body === 'object' ? res.body : {};
    const reason = typeof body.reason === 'string' ? body.reason : (typeof body.error === 'string' ? body.error : '');
    if (status === 400) return 'name';
    if (status === 401 && reason === 'password') return 'password';
    if (status === 403) return 'owner';
    if (status === 409 && CONFLICTS.includes(reason)) return reason;
    if (status === 429) return 'rate';
    return 'failed';
  }

  const api = { REASON_DELETING, RECHECK_MS, blank, fromStatus, classify, afterCheck, accepted, pushesPaused, resumeInMs, refusalKey };
  Object.assign(global, { KhaytCloudShopDeletion: api });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
