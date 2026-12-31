'use strict';
(function (global) {

/**
 * Reporting a Saudi tax invoice to ZATCA, Phase 2.
 *
 * Wrapped like `lib/zatca-qr.js` beside it, and for the same reason that file
 * gives: these rules lived in `renderer/invoicing.js`, so the only thing that
 * could decide whether an invoice had been accepted was the Electron window.
 * The module existed and had a test suite; `renderer/invoicing.js` kept its own
 * copy of four of these functions and it was the copy that ran. They agreed —
 * checked line by line before this was written — but that was luck holding,
 * not a guarantee, and the tests were on the half nobody executed.
 *
 * What these decide is not cosmetic. `nextZatcaIcv` numbers an invoice in a
 * sequence a tax authority requires to be unbroken, and `zatcaSubmitAccepted`
 * decides whether a document handed to a customer counts as reported.
 */

/**
 * Base64-encode UTF-8 XML for the ZATCA API payload.
 *
 * `Buffer` in the main process, `btoa` in a window — and neither exists in the
 * other. The caller may pass its own encoder; the fallbacks cover both hosts so
 * that most callers do not have to care. `zatca-qr.js` solves the same split by
 * taking `base64` as an option, and this keeps that shape.
 */
function xmlToBase64(xml, opts) {
  const text = String(xml || '');
  if (opts && typeof opts.base64 === 'function') return opts.base64(text);
  if (typeof Buffer !== 'undefined') return Buffer.from(text, 'utf8').toString('base64');
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/**
 * KHAYT SENDS NOTHING TO ZATCA (Dec 2026). What it built lacks what Phase 2 requires (the stamp and the
 * QR in the XML, the seller's ID, the full address: BR-KSA-60, -27, -08, -09), and registering a
 * computer never sent the test documents ZATCA asks for. Nothing leaves the app for ZATCA, live or test:
 * the main process refuses (lib/zatca-crypto.js), and no screen offers it. The settings, certificates,
 * counter and results stay in the book. True again only with the whole Phase 2 document.
 */
const ZATCA_SENDING = false;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** Whether Phase 2 submission prerequisites are met. */
function zatcaPhase2Ready(settings) {
  const z2 = settings?.zatcaPhase2;
  return !!(settings?.enableZatca && z2?.enabled && (z2.pcsid || z2.csid));
}

/** Next invoice counter value for a new submission (reuse pending ICV on retry). */
function nextZatcaIcv(z2, order) {
  if (order?.zatcaSubmission?.icv) return order.zatcaSubmission.icv;
  return (z2?.invoiceCounter || 0) + 1;
}

/**
 * True when order is eligible for ZATCA reporting: finished, not voided, and its paper is a ZATCA one, by the rule
 * the paper itself goes by (lib/invoice-document.js zatcaPaper): a plain "Invoice" is never reported.
 */
function orderEligibleForZatcaSubmit(order, settings) {
  // Without them every order would quietly never be reported.
  if (!isObj(settings)) throw new TypeError('orderEligibleForZatcaSubmit needs the settings');
  if (!order || order.voidedAt) return false;
  const D = globalThis.KhaytInvoiceDocument || (typeof require === 'function' ? require('./invoice-document.js') : null);
  if (!D || !D.zatcaPaper(order, settings)) return false;
  return order.status === 'completed' || order.status === 'delivered';
}

/** Interpret Fatoorah HTTP response as accepted/rejected. */
function zatcaSubmitAccepted(httpOk, body) {
  if (!httpOk) return false;
  const status = body?.validationResults?.status || body?.reportingStatus || body?.clearanceStatus;
  if (status && String(status).toUpperCase() === 'REJECTED') return false;
  return true;
}

/** Build submission log entry (trimmed for store). */
function buildZatcaLogEntry({ order, payload, result, manual, status, message }) {
  return {
    orderId: order.id,
    invoiceNumber: payload.invoiceNumber,
    uuid: payload.uuid,
    icv: payload.invoiceCounter,
    at: new Date().toISOString(),
    status,
    httpStatus: result?.status ?? null,
    message: message || '',
    manual: !!manual,
  };
}

function appendZatcaSubmissionLog(z2, entry) {
  const log = Array.isArray(z2.submissions) ? [...z2.submissions] : [];
  log.unshift(entry);
  z2.submissions = log.slice(0, 100);
}

/**
 * Whether Phase 2 is in use: the one answer for every app, whatever the book's old switch says. A
 * certificate masked for a phone still counts as one. `sending` is the build's own answer (vectors pass it).
 */
function zatcaPhase2InUse(settings, sending) {
  return (sending === undefined ? ZATCA_SENDING : sending === true) && zatcaPhase2Ready(settings);
}

/** The jobs with a recorded result, newest first: what a shop looks up now that sending is off. */
function zatcaResults(orders) {
  return (Array.isArray(orders) ? orders : [])
    .filter((o) => isObj(o) && isObj(o.zatcaSubmission) && text(o.zatcaSubmission.status))
    .map((o) => ({ id: o.id, at: text(o.zatcaSubmission.at), status: o.zatcaSubmission.status, invoiceNumber: text(o.zatcaSubmission.invoiceNumber) }))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** Whether to tell the shop that sending is off: it had it ticked, and nobody has closed the notice. */
function zatcaOffNoticeDue(settings) {
  const z2 = isObj(settings) && isObj(settings.zatcaPhase2) ? settings.zatcaPhase2 : {};
  return !ZATCA_SENDING && (z2.enabled === true || z2.wasEnabled === true) && !z2.offNoticeAt;
}

const api = {
  ZATCA_SENDING,
  zatcaPhase2InUse,
  zatcaResults,
  zatcaOffNoticeDue,
  xmlToBase64,
  zatcaPhase2Ready,
  nextZatcaIcv,
  orderEligibleForZatcaSubmit,
  zatcaSubmitAccepted,
  buildZatcaLogEntry,
  appendZatcaSubmissionLog,
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytZatcaSubmit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
