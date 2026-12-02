/**
 * WHAT LAN MOVES STILL OWE, done (lib/lan-owed.js).
 *
 * Main writes what a LAN move owes in the same write as the move
 * (settings.lanOwed). This runs it: when main tells the window of the move
 * (app-boot.js onLanOrderUpdated) and at every launch (a window opened is a
 * launch), so a move made with the window closed, or a quit before it ran,
 * still sends its message, its webhooks and deducts its filament.
 *
 * Per entry, in this order:
 *   1. anything KhaytLanOwed.markBeforeSend names is marked done first (nothing
 *      now: customer messages are at least once, MESSAGES_AT_LEAST_ONCE);
 *   2. every owed effect runs, except a customer message of a move the job
 *      has since moved on from (KhaytLanOwed.dropAsSuperseded): never sent,
 *      so no "printing" arrives after "ready";
 *   3. the book is saved and FLUSHED, so a deduction and its flag
 *      (materialDeducted / packagingDeducted) are on disk together;
 *   4. the rest are marked done. A crash before 4 runs them again: the
 *      deduction finds its flag (exactly once), a webhook goes again with the
 *      SAME body id, a customer message is sent again (at least once: a
 *      duplicate beats a miss).
 */
(function (global) {
  'use strict';

  let busy = false;
  let again = false;

  async function runOwedEffect(order, e, before) {
    switch (e.type) {
      case 'deduct_filament': if (typeof deductFilamentForOrder === 'function') deductFilamentForOrder(order, { skipRender: true }); break;
      case 'deduct_packaging': if (typeof deductPackagingConsumables === 'function') deductPackagingConsumables(order); break;
      case 'email': if (typeof autoSendEmailNotification === 'function') await autoSendEmailNotification(order, e.status); break;
      case 'telegram': if (typeof sendTelegramForOrder === 'function') await sendTelegramForOrder(order, e.status); break;
      case 'export_status_page': if (typeof autoExportStatusPage === 'function') await autoExportStatusPage(order); break;
      case 'republish_portal': if (typeof republishPortalIfPublished === 'function') await republishPortalIfPublished(order.id); break;
      case 'webhook': if (typeof fireStatusWebhook === 'function') await fireStatusWebhook(e.event, order, e.newStatus, { id: e.id }); break;
      case 'order_webhook': if (typeof fireOrderWebhook === 'function') await fireOrderWebhook(e.event, order); break;
      case 'ensure_survey_token': if (typeof ensureSurveyToken === 'function') ensureSurveyToken(order); break;
      case 'customer_update': if (typeof sendOwedCustomerUpdate === 'function') await sendOwedCustomerUpdate(order, before); break;
      case 'quote_approved':
        // The invoice number the approval gives, then its webhook.
        if (!order.invoiceNum && typeof nextInvoiceNumber === 'function') {
          order.invoiceNum = nextInvoiceNumber();
          order.invoiceNumber = order.invoiceNum;
        }
        if (typeof fireWebhook === 'function') {
          await fireWebhook('quote_approved', { orderId: order.id, project: order.project, client: order.client }, { id: e.id });
        }
        break;
      default:
        console.warn('[lan-owed] no handler for', e.type);
    }
  }

  /** Entry ids this window has drained (or is draining): never run again from a payload. */
  const handled = new Set();

  /**
   * A phone's move just arrived with `owedId` (release review Dec 2, desktop MED-1, the belt).
   * Its entry should be in main's outbox, and is drained. If it is NOT there and this window
   * has not drained it, a write lost it: the owed effects run here from the move's own
   * payload, as 4.12 did, so the message, webhooks and deduction are not silently dropped.
   * (Main's write now keeps the outbox at write time, so this is the backstop, not the path.)
   * Resolves 'drained', 'ran-from-payload', 'settled' (main says another window settled it), or
   * 'skipped' (no API, or the list could not be read).
   */
  async function settleOwedFromEvent(owedId, order, owedEffects, runEffects) {
    const api = global.window && global.window.hubAPI;
    if (!owedId || !api || !api.lanOwedList) return 'skipped';
    let r = null;
    try { r = await api.lanOwedList(); } catch (_) { r = null; }
    // Unreadable: the drain (now, and at the next launch) is the only safe path.
    if (!r || !Array.isArray(r.pending)) { drainLanOwed(); return 'skipped'; }
    if (r.pending.some((e) => e && e.id === owedId) || handled.has(owedId)) { drainLanOwed(); return 'drained'; }
    // Main decides, once for every window (#2893 follow-up): an entry another window drained, or
    // ran from its payload, is 'settled' and runs nothing here. An answer that cannot be read
    // runs nothing either: the move's entry may yet be in the outbox, and the drain sends it.
    if (api.lanOwedClaim) {
      let c = null;
      try { c = await api.lanOwedClaim(owedId); } catch (_) { c = null; }
      if (!c || c.state !== 'claimed') { handled.add(owedId); drainLanOwed(); return c && c.state === 'settled' ? 'settled' : 'drained'; }
    }
    handled.add(owedId);
    if (typeof runEffects === 'function' && Array.isArray(owedEffects) && owedEffects.length) {
      try { await runEffects(order, owedEffects); } catch (e) { console.warn('[lan-owed] from payload:', e && e.message); }
    }
    return 'ran-from-payload';
  }

  async function drainLanOwed() {
    const L = global.KhaytLanOwed;
    const api = global.window && global.window.hubAPI;
    if (!L || !api || !api.lanOwedList || !api.lanOwedDone) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const r = await api.lanOwedList();
      const list = (r && Array.isArray(r.pending)) ? r.pending : [];
      for (const entry of list) {
        if (entry && entry.id) handled.add(entry.id);
        const effects = Array.isArray(entry.effects) ? entry.effects : [];
        const order = (typeof printLog !== 'undefined' ? printLog : []).find((o) => o && o.id === entry.orderId);
        // A job that is gone (deleted, or a restore without it) owes nothing.
        if (!order) { await api.lanOwedDone(effects.map((e) => e.id)); continue; }
        const before = (typeof KhaytCustomerUpdates !== 'undefined' && KhaytCustomerUpdates.beforeOf) ? KhaytCustomerUpdates.beforeOf(order) : null;
        const first = effects.filter((e) => L.markBeforeSend(e));
        if (first.length) await api.lanOwedDone(first.map((e) => e.id));
        const after = [];
        for (const e of effects) {
          const drop = typeof L.dropAsSuperseded === 'function' && L.dropAsSuperseded(e, entry, order);
          if (!drop) {
            try { await runOwedEffect(order, e, before); }
            catch (err) { console.warn('[lan-owed]', e.type, err && err.message); }
          }
          if (!L.markBeforeSend(e)) after.push(e.id);
        }
        if (typeof saveAll === 'function') saveAll();
        if (typeof flushSave === 'function') await flushSave();
        if (after.length) await api.lanOwedDone(after);
      }
      if (list.length) {
        if (typeof renderLogs === 'function') renderLogs();
        if (typeof renderKanban === 'function') renderKanban();
        if (typeof renderInventory === 'function') renderInventory();
      }
    } catch (e) {
      console.error('[lan-owed] drain:', e && e.message);
    } finally {
      busy = false;
      if (again) { again = false; drainLanOwed(); }
    }
  }

  global.drainLanOwed = drainLanOwed;
  global.settleOwedFromEvent = settleOwedFromEvent;
  global.KhaytLanOwedDrain = { drainLanOwed, runOwedEffect, settleOwedFromEvent };
})(typeof globalThis !== 'undefined' ? globalThis : this);
