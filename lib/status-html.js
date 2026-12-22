'use strict';

/**
 * Strip scripts/iframes and inline handlers before writing or serving HTML.
 *
 * SECURITY: this is a regex scrubber and therefore DEFENSE-IN-DEPTH ONLY — it is
 * bypassable in the general case (malformed tags, exotic encodings) and MUST NOT
 * be treated as the primary XSS control. Every value interpolated into exported/
 * served HTML must already be escaped at the embed site (escapeHtml / lanEscapeHtml
 * / scriptSafeJson). Do not start relying on this function to make untrusted input
 * safe.
 */
/*
 * A URL attribute's value as a browser reads it: character references decoded (&#106; &#x6A;
 * &colon; &Tab; &NewLine;) and whitespace and control characters dropped, so an encoded or split
 * scheme is seen for what it is.
 */
function urlAsRead(v) {
  return String(v || '')
    .replace(/&#x0*([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16) || 0))
    .replace(/&#0*([0-9]+);?/g, (_, d) => String.fromCharCode(parseInt(d, 10) || 0))
    .replace(/&colon;/gi, ':').replace(/&tab;/gi, '').replace(/&newline;/gi, '')
    .replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
}
const SCRIPT_URL = /^(?:javascript|vbscript|livescript):|^data:(?!image\/(?:png|jpeg|webp|gif);)/i;
/** A URL-bearing attribute whose value runs code is given a dead value. */
function neutraliseUrlAttrs(html) {
  const attr = /(\s(?:href|src|action|formaction|xlink:href|data|poster|background)\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)/gi;
  return html.replace(attr, (m, lead, val) => {
    const raw = /^["']/.test(val) ? val.slice(1, -1) : val;
    return SCRIPT_URL.test(urlAsRead(raw)) ? lead + '"blocked:"' : m;
  });
}
/** Elements an exported page never needs and that can act on their own: refresh, forms, plugins, base. */
function dropActiveElements(html) {
  return html
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi, '')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object\s*>/gi, '')
    .replace(/<(?:object|embed|base|applet)\b[^>]*>/gi, '')
    .replace(/<\/?form\b[^>]*>/gi, '');
}

function sanitizeHtmlForFile(html) {
  return neutraliseUrlAttrs(dropActiveElements(String(html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/<iframe\b[^>]*/gi, '')
    .replace(/\bon\w+\s*=/gi, 'data-removed=')));
}

/*
 * EVERY EXPORTED DOCUMENT CARRIES ITS OWN CONTENT SECURITY POLICY (a <meta> in <head>): the browser
 * then refuses whatever the escaping and the scrubber above missed. A plain document: no script, no
 * network, images only as data: URLs, inline styles. An interactive one (the customer survey) may run
 * its own inline script and reach the shop's LAN address, and nothing else. Any CSP or refresh meta the
 * page brought is removed first, so the page cannot set its own.
 */
const EXPORT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";
const EXPORT_CSP_INTERACTIVE = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'unsafe-inline'; connect-src http: https:; base-uri 'none'; form-action 'none'";
function withExportCsp(html, opts) {
  const policy = opts && opts.interactive ? EXPORT_CSP_INTERACTIVE : EXPORT_CSP;
  const meta = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  const body = String(html || '').replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*(?:content-security-policy|refresh)[^>]*>/gi, '');
  if (/<head\b[^>]*>/i.test(body)) return body.replace(/<head\b[^>]*>/i, (h) => h + meta);
  if (/<html\b[^>]*>/i.test(body)) return body.replace(/<html\b[^>]*>/i, (h) => h + '<head>' + meta + '</head>');
  return '<head>' + meta + '</head>' + body;
}

/** Remove legacy client-name row from exported status pages (privacy). */
function redactStatusHtmlClientRow(html) {
  return String(html || '').replace(
    /<div class="info-row">\s*<span class="info-label">Client<\/span>[\s\S]*?<\/div>/gi,
    '',
  );
}

function prepareStatusHtmlForServe(html) {
  return sanitizeHtmlForFile(redactStatusHtmlClientRow(html));
}

/**
 * Exported interactive pages (surveys): their own inline script stays; a URL attribute that runs code
 * and the elements no page needs are removed, and the interactive CSP is added.
 */
function prepareInteractiveHtmlForFile(html) {
  return withExportCsp(neutraliseUrlAttrs(dropActiveElements(String(html || ''))), { interactive: true });
}

module.exports = {
  sanitizeHtmlForFile,
  neutraliseUrlAttrs,
  dropActiveElements,
  withExportCsp,
  EXPORT_CSP,
  EXPORT_CSP_INTERACTIVE,
  redactStatusHtmlClientRow,
  prepareStatusHtmlForServe,
  prepareInteractiveHtmlForFile,
};
