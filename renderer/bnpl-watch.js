'use strict';
/* ============================================================
   Buy-now-pay-later: finish the payments the shop sent links for.

   Tabby and Tamara both wait for the MERCHANT once the customer has paid —
   Tamara's authorise (within 72 hours, or the order expires), Tabby's capture
   (or no settlement for 21 days). Khayt has no public address for them to
   notify, so while it is open it asks: every open link on a job is checked
   with the provider (hub:bnpl-check), which takes the step that is due, and a
   paid link is recorded on its job exactly as the Record Payment dialog
   records one — the same rule, the same receipt email, webhooks and
   accounting push. Rules: lib/bnpl-confirm.js.
   ============================================================ */

const BNPL_WATCH_MS = 10 * 60 * 1000;
let _bnplChecking = false;

function bnplWatchEnabled() {
  const b = (typeof settings !== 'undefined' && settings && settings.bnpl) || {};
  return !!((b.tabby && b.tabby.enabled) || (b.tamara && b.tamara.enabled));
}

/** What a link's customer paid, in the currency it was paid in (else what the link asked). */
function bnplPaidText(link) {
  const got = KhaytBnplConfirm.paidIn(link);
  return /^[A-Z]{3}$/.test(String(got.currency || '')) ? fmtMoneyMinor(+got.amount || 0, got.currency) : String(+got.amount || 0);
}

/** The sentence for one of the job's link notices (lib/bnpl-confirm.js linkNotices). */
function bnplNoticeText(n, project) {
  const text = (v) => (/^[A-Z]{3}$/.test(String(n.currency || '')) ? fmtMoneyMinor(+v || 0, n.currency) : String(+v || 0));
  return t('bnpl.note_' + n.kind, { service: n.provider === 'tamara' ? 'Tamara' : 'Tabby', project, amount: text(n.amount), asked: text(n.asked) });
}

/** Why a payment was held: the provider did not say how much, or its value in the job's currency isn't known. */
function bnplHeldKey(link) { return link && link.heldFor === 'amount' ? 'bnpl.held_amount' : 'bnpl.held'; }

/** Check every open link once. Never two runs at a time; one failing link never stops the rest. */
async function checkBnplLinks() {
  if (_bnplChecking || typeof KhaytBnplConfirm === 'undefined' || !window.hubAPI?.bnplCheck) return;
  if (!bnplWatchEnabled()) return;
  _bnplChecking = true;
  try {
    const due = KhaytBnplConfirm.linksToCheck(typeof printLog !== 'undefined' ? printLog : []);
    for (const { orderId, link } of due) {
      let r;
      try { r = await window.hubAPI.bnplCheck({ provider: link.provider, id: link.id, currency: link.currency }); }
      catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      // The job may have changed while we waited on the network: work on what is there now.
      const order = printLog.find((o) => o && o.id === orderId);
      const live = order && (order.bnplLinks || []).find((l) => l && l.provider === link.provider && l.id === link.id);
      if (!order || !live || live.state !== 'open') continue;
      const noted = KhaytBnplConfirm.noteCheck(live, r);   // for the notices on the job (linkNotices)
      if (!r || !r.ok) {
        // Leave it open and try again next time; say so only for a step that FAILED,
        // which is money waiting on the shop, not a quiet network blip.
        if (r && r.remoteStatus) {
          const name = link.provider === 'tamara' ? 'Tamara' : 'Tabby';
          toast(t('bnpl.confirm_failed', { service: name, project: order.project || jobRef(order), error: r.error || '' }), 'warning', 8000);
        }
        if (noted) saveAll();
        console.warn('[bnpl] check failed', link.provider, link.id, r && r.error);
        continue;
      }
      if (r.state === 'paid') {
        KhaytBnplConfirm.settle(live, 'paid', r.remoteStatus);
        if (r.step === 'authorised') live.authorisedAt = live.checkedAt;   // Tamara's 21 days run from here
        // `received`: Tabby or Tamara has the customer's money, so it is recorded even on a voided
        // invoice and the job flagged for a refund (lib/order-payment.js).
        // What the job owes now goes onto it; anything above (a link made before a price cut) is kept
        // as owed back to the customer, never cut (#3139, lib/bnpl-confirm.js recordPaid).
        const out = KhaytBnplConfirm.recordPaid(order, live, localDateStr(),
          { settings, clients: typeof clients !== 'undefined' ? clients : [], orders: printLog, overpaidWrites: true, received: r.received });
        runPaymentEffects(order, out.effects);   // saves, renders, receipt email, webhooks, accounting
        if (out.overpaid > 0) toast(t('pay.overpaid', { amount: fmtOrderPrice(out.overpaid, order) }), 'warning', 12000);
        // The job was already paid in full: nothing was moved; the shop checks for a double payment (#3141).
        const short = (out.notices || []).find((n) => n && n.type === 'bnpl_asked_short');
        const said = (out.unapplied || short) && { service: live.provider === 'tamara' ? 'Tamara' : 'Tabby', amount: bnplPaidText(live), project: order.project || jobRef(order) };
        if (out.heldFor) toast(t(bnplHeldKey(live), said), 'warning', 15000);
        else if (out.unapplied) toast(t('bnpl.already_paid', said), 'warning', 15000);
        // A link from an older Khayt asked for too little: the rest is still owed.
        if (short) toast(t('bnpl.asked_short', { ...said, owed: fmtOrderPrice(short.owed, order) }), 'warning', 15000);
        if ((out.notices || []).some((n) => n && n.type === 'paid_after_void')) toast(t('inv.paid_after_void'), 'warning', 12000);
        // Only the right notice (#3141 review): a payment held off an already-paid job says so above, never
        // "received and recorded" as well.
        if (!out.unapplied) {
          const name = link.provider === 'tamara' ? 'Tamara' : 'Tabby';
          toast(t('bnpl.confirmed', { service: name, project: order.project || jobRef(order) }), 'success', 6000);
        }
      } else if (r.state === 'closed') {
        KhaytBnplConfirm.settle(live, 'closed', r.remoteStatus);
        saveAll();
      } else if (noted || live.remoteStatus !== r.remoteStatus) {
        KhaytBnplConfirm.settle(live, 'open', r.remoteStatus);
        saveAll();
      }
    }
    await captureShippedTamara();
  } finally {
    _bnplChecking = false;
  }
}

/**
 * Tamara: capture each authorised order whose job has gone out (shipped, or
 * handed over). Until then Tamara holds the money, and only captures by itself
 * 21 days after authorisation. Rule: KhaytBnplConfirm.linksToCapture.
 */
async function captureShippedTamara() {
  if (!window.hubAPI?.bnplCapture || !(settings.bnpl && settings.bnpl.tamara && settings.bnpl.tamara.enabled)) return;
  const due = KhaytBnplConfirm.linksToCapture(typeof printLog !== 'undefined' ? printLog : []);
  for (const { orderId, link } of due) {
    const order = printLog.find((o) => o && o.id === orderId);
    if (!order) continue;
    let r;
    try { r = await window.hubAPI.bnplCapture({ provider: 'tamara', id: link.id, shipping: KhaytBnplConfirm.captureShipping(order) }); }
    catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    const live = (order.bnplLinks || []).find((l) => l && l.provider === 'tamara' && l.id === link.id);
    if (!live) continue;
    if (r && r.ok) {
      if (r.captured) live.capturedAt = new Date().toISOString();
      else live.captureDone = true;                  // refunded, cancelled…: never ask again
      if (r.remoteStatus) live.remoteStatus = String(r.remoteStatus);
      delete live.captureError;
      saveAll();
      continue;
    }
    // Say so once per failure, not every ten minutes: the next run retries quietly.
    const err = (r && r.error) || '';
    if (r && r.remoteStatus && live.captureError !== err) {
      live.captureError = err;
      saveAll();
      toast(t('bnpl.capture_failed', { project: order.project || jobRef(order), error: err }), 'warning', 8000);
    }
    console.warn('[bnpl] capture failed', link.id, err);
  }
}

function startBnplWatch() {
  if (startBnplWatch.started) return;
  startBnplWatch.started = true;
  setTimeout(() => { checkBnplLinks(); }, 20 * 1000);   // after the window has settled
  setInterval(() => { checkBnplLinks(); }, BNPL_WATCH_MS);
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => startBnplWatch());
}
if (typeof module !== 'undefined' && module.exports) module.exports = { checkBnplLinks, bnplWatchEnabled, captureShippedTamara };
