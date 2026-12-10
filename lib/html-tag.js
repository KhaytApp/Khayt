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
 *   - a string, number or boolean is escaped (& < > " ' as escapeHtml does);
 *   - null, undefined and false are nothing;
 *   - another html`…` result (a SafeHtml) is inserted as it is, so templates nest;
 *   - an array is each of its items, by the same rules, joined with nothing;
 *   - rawHtml(s) marks a string the caller has made safe itself (an icon's SVG, a translation that
 *     carries <b>): the one way to say "this is markup", and the lint can count its uses.
 *
 * The result is a SafeHtml: String(result) and `${result}` give the markup, and it can be assigned to
 * innerHTML directly. Pure, no DOM: the KhaytHtml global (and `html`, `rawHtml`) in a window,
 * module.exports under Node.
 */
(function (global) {
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escape(s) { return String(s).replace(/[&<>"']/g, (c) => ESC[c]); }

  class SafeHtml {
    constructor(markup) { this.__html = String(markup); }
    toString() { return this.__html; }
    valueOf() { return this.__html; }
  }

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

  const api = { html, rawHtml, isSafeHtml, SafeHtml, escape };
  global.KhaytHtml = api;
  global.html = html;
  global.rawHtml = rawHtml;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
