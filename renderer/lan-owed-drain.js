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
      // The three customer messages hand back what their send answered (outcomeOfSend reads it).
      case 'email': return typeof autoSendEmailNotification === 'function' ? autoSendEmailNotification(order, e.status) : undefined;
      case 'telegram': return typeof sendTelegramForOrder === 'function' ? sendTelegramForOrder(order, e.status) : undefined;
      case 'export_status_page': if (typeof autoExportStatusPage === 'function') await autoExportStatusPage(order); break;
      case 'republish_portal': if (typeof republishPortalIfPublished === 'function') await republishPortalIfPublished(order.id); break;
      case 'webhook': if (typeof fireStatusWebhook === 'function') await fireStatusWebhook(e.event, order, e.newStatus, { id: e.id }); break;
      case 'order_webhook': if (typeof fireOrderWebhook === 'function') await fireOrderWebhook(e.event, order); break;
      case 'ensure_survey_token': if (typeof ensureSurveyToken === 'function') ensureSurveyToken(order); break;
      case 'customer_update': return typeof sendOwedCustomerUpdate === 'function' ? sendOwedCustomerUpdate(order, before) : undefined;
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
    return undefined;
  }

  // The customer messages a failed send keeps owed and retries (lib/lan-owed.js recordFailure).
  // Webhooks are retried by their own delivery queue; the portal and the status page publish the
  // job as it is now, so they are run once and done.
  const RETRIED = new Set(['email', 'telegram', 'customer_update']);

  /**
   * What a customer message's send answered, as the shared outcome, or null when it went (or
   * there was nothing to send: no address, no account, a mailto hand-off, already in flight).
   *   main's { ok:false, error:'outbound.blocked' }      the switch refused it → blocked
   *   { ok:false, status }                               the provider's answer → status
   *   WhatsApp { ok:false, res:{ retryable } }           false → permanent (400), true → network
   *   { ok:false, error:'Missing …'|'Invalid …'|'Host is blocked' }   the shop's settings → permanent
   *   any other failure                                  → network
   */
  function outcomeOfSend(res) {
    if (res == null || typeof res !== 'object') return null;
    if (res.ok || res.fallback || res.inFlight) return null;
    const r = res.res && typeof res.res === 'object' ? res.res : res;
    if (r.error === 'outbound.blocked' || res.error === 'outbound.blocked') return { kind: 'blocked' };
    if (typeof r.status === 'number' && r.status > 0) return { kind: 'status', status: r.status };
    if (r.retryable === false) return { kind: 'status', status: 400 };
    if (typeof r.error === 'string' && /^(Missing|Invalid|Host is blocked)/.test(r.error)) return { kind: 'status', status: 400 };
    return { kind: 'network' };
  }

  let timer = null;
  /** Drain again when the earliest retry comes due (at most 6 h ahead: a long sleep re-checks). */
  function armRetry(nextDueAt) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (typeof nextDueAt !== 'number' || !isFinite(nextDueAt) || typeof setTimeout !== 'function') return;
    const wait = Math.min(Math.max(nextDueAt - Date.now(), 1000), 6 * 3600000);
    timer = setTimeout(() => { timer = null; drainLanOwed(); }, wait);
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
      let nextDue = r && typeof r.nextDueAt === 'number' ? r.nextDueAt : null;
      for (const entry of list) {
        const effects = Array.isArray(entry.effects) ? entry.effects : [];
        const order = (typeof printLog !== 'undefined' ? printLog : []).find((o) => o && o.id === entry.orderId);
        // A job that is gone (deleted, or a restore without it) owes nothing.
        if (!order) { await api.lanOwedDone(effects.map((e) => e.id)); continue; }
        const before = (typeof KhaytCustomerUpdates !== 'undefined' && KhaytCustomerUpdates.beforeOf) ? KhaytCustomerUpdates.beforeOf(order) : null;
        const first = effects.filter((e) => L.markBeforeSend(e));
        if (first.length) await api.lanOwedDone(first.map((e) => e.id));
        const after = [];
        const failed = [];
        const now = Date.now();
        for (const e of effects) {
          const drop = typeof L.dropAsSuperseded === 'function' && L.dropAsSuperseded(e, entry, order);
          if (drop) { after.push(e.id); continue; }            // superseded: done, even one given up
          if (typeof L.isDue === 'function' && !L.isDue(e, now)) continue;   // waiting, or given up: stays owed
          let outcome = null;
          try {
            const res = await runOwedEffect(order, e, before);
            if (RETRIED.has(e.type)) outcome = outcomeOfSend(res);
          } catch (err) {
            console.warn('[lan-owed]', e.type, err && err.message);
            if (RETRIED.has(e.type)) outcome = { kind: 'network' };
          }
          if (outcome && api.lanOwedFailed) failed.push([e.id, outcome]);
          else if (!L.markBeforeSend(e)) after.push(e.id);
        }
        if (typeof saveAll === 'function') saveAll();
        if (typeof flushSave === 'function') await flushSave();
        if (after.length) await api.lanOwedDone(after);
        for (const [id, outcome] of failed) {
          const fr = await api.lanOwedFailed(id, outcome);
          // main answers with the earliest retry now owed, this failure's included
          if (fr && typeof fr.nextDueAt === 'number' && (nextDue == null || fr.nextDueAt < nextDue)) nextDue = fr.nextDueAt;
        }
      }
      armRetry(nextDue);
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
  global.KhaytLanOwedDrain = { drainLanOwed, runOwedEffect, outcomeOfSend };
})(typeof globalThis !== 'undefined' ? globalThis : this);
