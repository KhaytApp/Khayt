'use strict';
/**
 * html`…`: MARKUP WHOSE VALUES ARE ESCAPED UNLESS SAID OTHERWISE (markup hardening PR B, Dec 10).
 *
 * The renderer builds most of its screens as template literals assigned to innerHTML, and each value
 * inside has to remember escapeHtml(). The Dec 9 sweep found every reachable one escaped, but nothing
 * keeps the next one honest. With this tag the default flips: every ${value} is escaped, and only what
 * is itself markup gets through as markup:
 *
 *   el.innerHTML = html`<li title="${name}">${name} ${badge}</li>`;
 *
 *   - a string, number or boolean is escaped (& < > " ' as escapeHtml does, and the backtick);
 *   - null, undefined and false are nothing;
 *   - another html`…` result (a SafeHtml) is inserted as it is, so templates nest;
 *   - an array is each of its items, by the same rules, joined with nothing;
 *   - rawHtml(s) marks a string the caller has made safe itself (an icon's SVG, a translation that
 *     carries <b>): the one way to say "this is markup", and the lint can count its uses.
 *
 * The result is a SafeHtml: String(result) and `${result}` give the markup, and it can be assigned to
 * innerHTML directly. It is frozen, and its class is not exported: rawHtml is the only way to vouch.
 *
 * WHAT IT COVERS, AND WHAT IT DOES NOT (#3228 review): escaping makes a value safe as TEXT and inside a
 * QUOTED attribute ("…" or '…'). It does not make a value safe:
 *   - in an UNQUOTED attribute (<a title=${x}>): always quote;
 *   - as a URL (href, src): a javascript: or data: URL is plain text to an escaper; check the scheme
 *     (safeHttpUrl, safeImageSrc) before it goes in;
 *   - inside <script>, <style> or an on* handler attribute: those are code, never put values there.
 *
 * Pure, no DOM: the KhaytHtml global (and `html`, `rawHtml`) in a window, module.exports under Node.
 */
(function (global) {
  // The backtick too: some old engines read it as an attribute quote, and it closes a template literal
  // if markup is ever pasted into script.
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  function escape(s) { return String(s).replace(/[&<>"'`]/g, (c) => ESC[c]); }

  class SafeHtml {
    constructor(markup) { this.__html = String(markup); Object.freeze(this); }
    toString() { return this.__html; }
    valueOf() { return this.__html; }
  }
  Object.freeze(SafeHtml.prototype);

  function part(v) {
    if (v === null || v === undefined || v === false) return '';
    if (v instanceof SafeHtml) return v.__html;
    if (Array.isArray(v)) return v.map(part).join('');
    return escape(v);
  }

  function html(strings, ...values) {
    let out = strings[0];
    for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
    return new SafeHtml(out);
  }

  /** A string the caller vouches for as markup. Use sparingly: it is what the lint counts. */
  function rawHtml(s) { return new SafeHtml(s == null ? '' : s); }

  function isSafeHtml(v) { return v instanceof SafeHtml; }

  const api = Object.freeze({ html, rawHtml, isSafeHtml, escape });
  global.KhaytHtml = api;
  global.html = html;
  global.rawHtml = rawHtml;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
