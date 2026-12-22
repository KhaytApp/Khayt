'use strict';

/**
 * "Report a problem or idea…" — the beta thank-you report, sent from inside the
 * app to Khayt Cloud (`POST /v1/beta-thanks/report`; `GET /v1/beta-thanks/me`).
 * The top helpers of the beta get Khayt Cloud Creator for life, so a report
 * counts only when it is tied to a Khayt Cloud account; anyone else is sent to
 * the web form (`https://khaytapp.com/beta-thanks/`), which takes the same report.
 *
 * Two rules, shared by the desktop, the Mac and the iPhone, and held to
 * test/fixtures/beta-thanks-vectors.json:
 *
 *   check(form, ctx)          what the sheet may send, decided before anything
 *                             goes out: the first problem, on its field.
 *   outcome(status, body, ra) what the sheet does with Cloud's answer: sent,
 *                             a field to fix, the web form, verify the email,
 *                             wait (429), or a plain failure.
 *
 * The limits are Cloud's own (the contract of Dec 17): text 10–4000, a name on
 * the helpers list 2–24 (letters of any script, digits, space, _ - .), needed on
 * the first report and ignored after, a GitHub login, one JPEG or PNG up to 2 MiB.
 *
 * PURE: no globals, no clock, no network.
 */
(function (global) {
  const KINDS = Object.freeze(['bug', 'idea', 'wording']);
  const APPS = Object.freeze(['desktop', 'mac', 'iphone', 'bedready', 'other']);
  const TEXT_MIN = 10;
  const TEXT_MAX = 4000;
  const HANDLE_MIN = 2;
  const HANDLE_MAX = 24;
  const SHOT_MAX = 2 * 1024 * 1024;
  const SHOT_TYPES = Object.freeze(['image/png', 'image/jpeg']);
  const WEB_FORM = 'https://khaytapp.com/beta-thanks/';
  /** The apps the web form knows by name; any other is sent as the desktop. */
  const WEB_APPS = Object.freeze(['desktop', 'mac', 'iphone']);

  // Counted in characters a person sees as one (code points), not UTF-16 units:
  // an Arabic or emoji name is not cut short by the way JavaScript stores it.
  const len = (s) => Array.from(s).length;
  const HANDLE_RE = /^[\p{L}\p{M}\p{N} _.\-]+$/u;
  const GITHUB_RE = /^[A-Za-z0-9-]{1,39}$/;
  const VERSION_MAX = 32;

  const str = (v) => (typeof v === 'string' ? v : '');

  /**
   * What the sheet may send. `form`: `{ kind, text, handle, github, showGithub,
   * shot: { type, size } | null }`. `ctx.needHandle`: true while this account has
   * no name on the helpers list yet (`GET /me` said `handle: null`).
   * → `{ ok: false, field, code }`, the first problem, in the sheet's order, or
   * `{ ok: true, fields }`, the fields to send (trimmed; the name only when it is
   * needed, the GitHub login only when given).
   */
  function check(form, ctx) {
    const f = form && typeof form === 'object' ? form : {};
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const no = (field, code) => ({ ok: false, field, code });
    if (KINDS.indexOf(f.kind) === -1) return no('kind', 'bad_kind');
    const text = str(f.text).trim();
    if (len(text) < TEXT_MIN) return no('text', 'text_short');
    if (len(text) > TEXT_MAX) return no('text', 'text_long');
    const handle = str(f.handle).trim();
    if (c.needHandle) {
      if (!handle) return no('handle', 'handle_required');
      if (len(handle) < HANDLE_MIN || len(handle) > HANDLE_MAX || !HANDLE_RE.test(handle)) return no('handle', 'handle_bad');
    }
    // An empty GitHub field means "unchanged" to Cloud (Fable on khayt-cloud #293): it is never
    // sent, as JSON or as an empty multipart field. Only a login that was typed goes.
    const github = str(f.github).trim().replace(/^@/, '');
    if (github && !GITHUB_RE.test(github)) return no('github', 'github_bad');
    const shot = f.shot && typeof f.shot === 'object' ? f.shot : null;
    if (shot) {
      if (SHOT_TYPES.indexOf(shot.type) === -1) return no('screenshot', 'shot_type');
      if (!(+shot.size > 0) || +shot.size > SHOT_MAX) return no('screenshot', 'shot_too_large');
    }
    const fields = { kind: f.kind, text };
    if (c.needHandle) fields.handle = handle;
    if (github) { fields.github = github; fields.showGithub = f.showGithub === true; }
    return { ok: true, fields };
  }

  /**
   * The version as Cloud takes it: printable ASCII only, at most 32 characters
   * (anything else dropped, then cut, as the Mac does). '' when nothing is left.
   */
  function cleanVersion(version) {
    return str(version).replace(/[^\x20-\x7e]/g, '').slice(0, VERSION_MAX);
  }

  /**
   * The web form for this app and build. Only the app and the version go in
   * the address — never what was typed: an address is kept in browser history
   * and server logs.
   */
  function webUrl(app, version) {
    const a = WEB_APPS.indexOf(app) === -1 ? 'desktop' : app;
    const v = cleanVersion(version);
    return WEB_FORM + '?app=' + encodeURIComponent(a) + (v ? '&version=' + encodeURIComponent(v) : '');
  }

  /**
   * What the sheet does with Cloud's answer. `status` 0 is no answer at all
   * (offline, timed out). `retryAfter`: the Retry-After header, in seconds.
   * → `{ do }`, one of:
   *   'sent'        201: `{ handle, closesAt }` for the thank-you
   *   'field'       a field to fix, the sheet stays open: `{ field, code }`
   *   'web'         the web form takes it: `{ why }`. The typed text is copied
   *                 first, so it can be pasted there.
   *   'unverified'  403 unverified: verify the email, or the web form
   *   'wait'        429: `{ minutes }`
   *   'error'       anything else: said in the sheet, nothing typed is lost
   */
  function outcome(status, body, retryAfter) {
    const b = body && typeof body === 'object' ? body : {};
    const reason = str(b.reason);
    const s = +status || 0;
    if (s === 201 || s === 200) {
      return { do: 'sent', handle: typeof b.handle === 'string' ? b.handle : null, closesAt: typeof b.closesAt === 'string' ? b.closesAt : null };
    }
    if (s === 400) {
      if (reason === 'handle-required') return { do: 'field', field: 'handle', code: 'handle_required' };
      const field = ['kind', 'text', 'handle', 'github', 'screenshot'].indexOf(b.field) === -1 ? 'text' : b.field;
      return { do: 'field', field, code: 'invalid' };
    }
    if (s === 401) return { do: 'web', why: 'signed_out' };
    if (s === 403) return reason === 'unverified' ? { do: 'unverified' } : { do: 'web', why: 'no_account' };
    if (s === 404) return { do: 'web', why: 'not_yet' };
    if (s === 503) return { do: 'web', why: 'closed' };
    if (s === 409) {
      // PATCH /me answers 409 handle-required before the first report; the Mac reads both the same.
      if (reason === 'handle-required') return { do: 'field', field: 'handle', code: 'handle_required' };
      if (reason === 'handle-taken') return { do: 'field', field: 'handle', code: 'handle_taken' };
      if (reason === 'github-taken') return { do: 'field', field: 'github', code: 'github_taken' };
      return { do: 'error' };
    }
    if (s === 413) return { do: 'field', field: 'screenshot', code: 'shot_too_large' };
    if (s === 422) return { do: 'field', field: 'screenshot', code: 'shot_type' };
    if (s === 429) {
      const secs = Number.parseInt(str(retryAfter === undefined || retryAfter === null ? '' : String(retryAfter)), 10);
      return { do: 'wait', minutes: Number.isFinite(secs) && secs > 0 ? Math.ceil(secs / 60) : 60 };
    }
    return { do: 'error' };
  }

  const api = {
    KINDS, APPS, TEXT_MIN, TEXT_MAX, HANDLE_MIN, HANDLE_MAX, SHOT_MAX, SHOT_TYPES, WEB_FORM,
    check, webUrl, outcome, cleanVersion,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytBetaThanks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
