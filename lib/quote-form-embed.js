'use strict';
/**
 * Settings › Sales channels › "Quote form for your store": the rules for
 * khayt-cloud's embeddable quote form (khayt-cloud #144, docs/api-contract.md
 * "Quote form"), in one place for every app that shows the section.
 *
 * Ported from the Mac's QuoteFormEmbed.swift, which had them alone. The
 * desktop uses this module; the Mac keeps its Swift for now, and
 * test/fixtures/quote-form-embed-cases.json is read by BOTH
 * test/quote-form-embed.test.js and KhaytAppTests/QuoteFormEmbedParityTests,
 * so the two cannot drift apart without a red test.
 *
 * ── DARK UNTIL IT IS NOT ──────────────────────────────────────────────────
 * The cloud keeps the form off (QUOTE_EMBED_ENABLED) until the privacy policy
 * covers it. While it is, every embed route answers 404 `reason:"no-route"`:
 * that, and only that, is "not available yet". A 200 with `enabled:false` is
 * a shop that has the form off.
 *
 * Pure: no I/O, no DOM, no clock.
 */
(function (global) {
  /** At most this many web addresses may frame the form (the cloud's own cap). */
  const MAX_ORIGINS = 10;

  /** Hosts every store on a platform shares. Allowing one lets ANY store there frame the form. */
  const SHARED_PLATFORM_HOSTS = Object.freeze([
    'salla.sa', 'www.salla.sa', 'salla.com', 'www.salla.com', 's.salla.sa',
    'zid.sa', 'www.zid.sa', 'zid.store', 'www.zid.store',
  ]);

  const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
  const ORIGIN = new RegExp('^https://' + LABEL + '(?:\\.' + LABEL + ')*(?::([0-9]{1,5}))?$');

  /** Blank lines out, whitespace trimmed. Takes the text area's text or a list. */
  function tidy(origins) {
    const list = Array.isArray(origins) ? origins : String(origins == null ? '' : origins).split(/\r\n|\r|\n/);
    return list.map((o) => String(o == null ? '' : o).trim()).filter((o) => o.length > 0);
  }

  /** Exactly `https://host[:port]`: no path (not even "/"), no query, no wildcard, no user, https only. */
  function isOrigin(text) {
    const s = String(text == null ? '' : text);
    const m = ORIGIN.exec(s);
    if (!m) return false;
    if (m[1] !== undefined) {
      const port = Number(m[1]);
      if (!(port >= 1 && port <= 65535)) return false;
    }
    return s.length <= 253 + 8 + 6;
  }

  /** The first thing wrong with a (tidied) list, or null. `{ code: 'too-many' }` or `{ code: 'bad-origin', value }`. */
  function problem(origins) {
    if (origins.length > MAX_ORIGINS) return { code: 'too-many' };
    const bad = origins.find((o) => !isOrigin(o));
    return bad === undefined ? null : { code: 'bad-origin', value: bad };
  }

  function hostOf(origin) {
    const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/i.exec(String(origin || ''));
    return m && m[1] ? m[1].toLowerCase() : '';
  }

  /** The listed origins that are a platform's shared address (Salla, Zid). */
  function sharedPlatformOrigins(origins) {
    return origins.filter((o) => SHARED_PLATFORM_HOSTS.indexOf(hostOf(o)) !== -1);
  }

  /** A link from the cloud, only if it is https with a host: it is shown, opened and pasted into a shop's site as given. */
  function safeLink(s) {
    if (typeof s !== 'string') return undefined;
    return /^https:\/\/[^/?#\s]+/i.test(s) && hostOf(s) ? s : undefined;
  }

  const bool = (v) => (typeof v === 'boolean' ? v : undefined);
  const int = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : undefined);
  const strOr = (v) => (typeof v === 'string' ? v : undefined);
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

  /**
   * What GET/PUT /embed answers, read the way the Mac reads it: every field but
   * `enabled` and `origins` may be missing, and a missing one stays missing
   * (never a false the cloud did not say). Null for a body that is not an object.
   */
  function readState(body) {
    const b = obj(body);
    if (!b) return null;
    const state = {
      enabled: b.enabled === true,
      origins: Array.isArray(b.origins) ? b.origins.filter((o) => typeof o === 'string') : [],
    };
    if (strOr(b.updatedAt) !== undefined) state.updatedAt = b.updatedAt;
    if (bool(b.priceAvailable) !== undefined) state.priceAvailable = b.priceAvailable;
    if (bool(b.keepsFiles) !== undefined) state.keepsFiles = b.keepsFiles;
    const f = obj(b.files);
    if (f) state.files = { count: int(f.count), bytes: int(f.bytes), maxCount: int(f.maxCount), maxBytes: int(f.maxBytes), maxFileBytes: int(f.maxFileBytes) };
    const mo = obj(b.month);
    if (mo) state.month = { month: strOr(mo.month), quotes: int(mo.quotes), requests: int(mo.requests) };
    const l = obj(b.links);
    if (l) state.links = { page: safeLink(l.page), frame: safeLink(l.frame), script: safeLink(l.script) };
    const ft = obj(b.footer);
    if (ft) {
      const hide = ft.hide === true;
      state.footer = { hide, canHide: ft.canHide === true, shown: typeof ft.shown === 'boolean' ? ft.shown : !hide };
    }
    return state;
  }

  /** The "Quotes by Khayt" switch is drawn for a plan that may hide it, and for a shop that hid it once. */
  function footerOffered(state) {
    const f = state && state.footer;
    return !!(f && (f.canHide || f.hide));
  }

  /**
   * An answer from GET/PUT /embed, or from PUT /embed/footer (`footer: true`),
   * as `{ state }` or `{ failure: { code, value?, status? } }`. Codes:
   * not-available, not-allowed, unauthorised, bad-origin, plan-required,
   * bad-footer, malformed, http.
   */
  function answer(status, body, opts) {
    const footer = !!(opts && opts.footer);
    const b = obj(body) || {};
    const reason = typeof b.reason === 'string' ? b.reason : '';
    if (status === 200) {
      const state = readState(body);
      return state ? { state } : { failure: { code: 'malformed' } };
    }
    if (status === 402 && (footer || reason === 'plan-required')) return { failure: { code: 'plan-required' } };
    if (status === 400 && footer) return { failure: { code: 'bad-footer' } };
    if (status === 404 && footer) return { failure: { code: 'not-available' } };
    if (status === 400 && reason === 'bad-embed') return { failure: { code: 'bad-origin', value: typeof b.value === 'string' ? b.value : '' } };
    if (status === 401) return { failure: { code: 'unauthorised' } };
    if (status === 403) return { failure: { code: 'not-allowed' } };
    if (status === 404 && reason === 'no-route') return { failure: { code: 'not-available' } };
    return { failure: { code: 'http', status, error: typeof b.error === 'string' ? b.error : '' } };
  }

  // ── The snippets. Every address is the cloud's (`links`); nothing here builds one.

  /** `link` with the shop's language and theme as its last two query items, replacing any already there. */
  function page(link, lang, theme) {
    const s = String(link);
    const hashAt = s.indexOf('#');
    const beforeHash = hashAt === -1 ? s : s.slice(0, hashAt);
    const hash = hashAt === -1 ? '' : s.slice(hashAt);
    const q = beforeHash.indexOf('?');
    const base = q === -1 ? beforeHash : beforeHash.slice(0, q);
    const kept = q === -1 ? [] : beforeHash.slice(q + 1).split('&').filter((p) => {
      if (p === '') return false;
      const name = p.split('=')[0];
      return name !== 'lang' && name !== 'theme';
    });
    kept.push('lang=' + encodeURIComponent(lang), 'theme=' + encodeURIComponent(theme));
    return base + '?' + kept.join('&') + hash;
  }

  function attribute(text) {
    return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** `links.frame` comes with no query; the frame reads `lang` and `theme` as the page does. */
  function frame(link, title, lang, theme) {
    return '<iframe src="' + attribute(page(link, lang, theme)) + '" title="' + attribute(title) + '" '
      + 'style="width:100%;min-height:640px;border:0" loading="lazy"></iframe>';
  }

  function script(link, shopId, lang, theme) {
    return '<script src="' + attribute(link) + '" data-shop="' + attribute(shopId) + '" '
      + 'data-lang="' + attribute(lang) + '" data-theme="' + attribute(theme) + '" async></' + 'script>';
  }

  const api = {
    MAX_ORIGINS, SHARED_PLATFORM_HOSTS,
    tidy, isOrigin, problem, sharedPlatformOrigins, readState, footerOffered, answer, page, frame, script,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytQuoteFormEmbed = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
