'use strict';
/**
 * Carrying customer records to Khayt Cloud: what each answer from
 * `PUT` / `DELETE /v1/shops/{id}/customers` means, and the fingerprint that
 * says whether the set changed since this device last sent it.
 *
 * `lib/customer-records.js` decides WHAT is sent and WHEN (build / next). This
 * is the carrying, as the Mac's CustomerRecords.swift does it, so the desktop
 * reads every answer the same way:
 *
 *   200/204  sent
 *   401      unauthorised       403  read-only
 *   404/405  not-offered        413  too-large
 *   409      off-elsewhere — ONLY the cloud's own `{"error":"disabled"}` on a
 *            PUT (khayt-cloud #122: a person turned it off for the whole shop
 *            on another computer). A 409 from anything else must not switch a
 *            shop's sends off for it.
 *   429      limited, with Retry-After held to 1 s … 1 day (`inf` parses as a
 *            number, and would have stopped every send until a restart)
 *   else     http
 *
 * Kept apart from customer-records.js on purpose: that file is pinned in the
 * Mac's bundled JS, and the carrying is each app's own.
 *
 * Pure: no I/O, no clock.
 */
(function (global) {
  /** Seconds to wait, from a Retry-After header, or null. */
  function retryAfter(header) {
    if (header == null) return null;
    const s = String(header).trim();
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return Math.min(Math.max(n, 1), 86400);
  }

  /**
   * `{ ok: true }` or `{ ok: false, code, retryAfter?, status? }`.
   * `method` is 'PUT' or 'DELETE'.
   */
  function answer(method, status, body, retryAfterHeader) {
    if (status === 200 || status === 204) return { ok: true };
    if (status === 401) return { ok: false, code: 'unauthorised' };
    if (status === 403) return { ok: false, code: 'read-only' };
    if (status === 404 || status === 405) return { ok: false, code: 'not-offered' };
    if (status === 409 && method === 'PUT' && body && typeof body === 'object' && body.error === 'disabled') {
      return { ok: false, code: 'off-elsewhere' };
    }
    if (status === 413) return { ok: false, code: 'too-large' };
    if (status === 429) return { ok: false, code: 'limited', retryAfter: retryAfter(retryAfterHeader) };
    return { ok: false, code: 'http', status };
  }

  /**
   * The route and method for a send. A body is a PUT; null is a DELETE.
   * `byPerson`: a person pressed the switch. Only then does a PUT carry
   * `enable: true` (which lifts an off made on another computer) and a DELETE
   * add `?scope=shop` (which turns it off for every computer). The ten-minute
   * loop never sends either, so it can never undo what a person decided.
   */
  function request(body, byPerson) {
    if (body == null) return { method: 'DELETE', tail: byPerson ? '/customers?scope=shop' : '/customers', body: null };
    const out = Object.assign({}, body);
    if (byPerson) out.enable = true;
    return { method: 'PUT', tail: '/customers', body: out };
  }

  /** JSON with object keys sorted at every depth: the same set always reads the same. */
  function canonical(value) {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).filter((k) => value[k] !== undefined).sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
    }
    return JSON.stringify(value === undefined ? null : value);
  }

  /** Two asks as one, while a send is on its way: a person's intent wins over the loop's. */
  function merge(a, b) {
    if (!a) return b;
    return {
      delete: b.byPerson ? b.delete : (a.byPerson ? a.delete : (a.delete || b.delete)),
      byPerson: !!(a.byPerson || b.byPerson),
      urgent: !!(a.urgent || b.urgent),
    };
  }

  const api = { retryAfter, answer, request, canonical, merge };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytCustomerRecordsSend = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
