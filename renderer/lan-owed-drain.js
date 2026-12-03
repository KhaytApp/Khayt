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
      // A payment's push to the shop's accounting app (#2941): the payment dialog's own call, AWAITED
      // (#2946 read): its answer is recorded on the job before the next effect runs, so a second
      // entry in the same pass finds it pushed and pushes nothing; a failure is retried on the ladder.
      case 'accounting': return typeof maybePushAccounting === 'function' ? maybePushAccounting(order) : undefined;
      case 'republish_portal': if (typeof republishPortalIfPublished === 'function') await republishPortalIfPublished(order.id); break;
      case 'webhook': if (typeof fireStatusWebhook === 'function') await fireStatusWebhook(e.event, order, e.newStatus, { id: e.id }); break;
      // awaited, and with the stable id like fireStatusWebhook (a crash resends the SAME id)
      case 'order_webhook': if (typeof fireOrderWebhook === 'function') await fireOrderWebhook(e.event, order, { id: e.id }); break;
      case 'ensure_survey_token': if (typeof ensureSurveyToken === 'function') ensureSurveyToken(order); break;
      case 'customer_update': return typeof sendOwedCustomerUpdate === 'function' ? sendOwedCustomerUpdate(order, before) : undefined;
      case 'quote_approved':
        // The invoice number the approval gives, then its webhook.
        if (!order.invoiceNum && typeof nextInvoiceNumber === 'function') {
          order.invoiceNum = nextInvoiceNumber();
          order.invoiceNumber = order.invoiceNum;
          if (typeof stampIssuedInvoice === 'function') stampIssuedInvoice(order);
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
  const RETRIED = new Set(['email', 'telegram', 'customer_update', 'accounting']);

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

  /**
   * Is the shop's "make no internet calls" switch on, by the window's own copy of the book (the
   * rule of lib/outbound.js shopOffline)? A message waiting on the gate is not even tried while
   * it is: no send, no IPC, no save. ("Also on this computer only" lives in main; with only that
   * on, the try is refused at once and changes nothing: see `quiet` below.)
   */
  function gateShut() {
    const net = typeof settings !== 'undefined' && settings ? settings.network : undefined;
    if (net === undefined) return false;
    if (!net || typeof net !== 'object') return true;
    return net.offline === true;
  }

  /** While anything waits on the gate: look again every minute, from memory only (no IPC, no save). */
  let gateTimer = null;
  function armGateCheck() {
    if (gateTimer || typeof setTimeout !== 'function') return;
    gateTimer = setTimeout(() => {
      gateTimer = null;
      if (gateShut()) armGateCheck();
      else drainLanOwed();
    }, 60000);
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
      let nextDue = r && typeof r.nextDueAt === 'number' ? r.nextDueAt : null;
      let gateWaiting = false;
      // Anything this pass did to the book or the outbox: only then are the screens redrawn
      // (#2913 read, Dec 3: a 5 s in-flight re-check that changed nothing redrew them every time).
      let touched = false;
      // A save that failed holds every retry back a minute; nothing in this pass may bring the
      // next look sooner (#2913 read: the in-flight 5 s overrode it, so unmarked deductions re-ran
      // and saveAll fired every 5 s).
      let holdUntil = 0;
      for (const entry of list) {
        if (entry && entry.id) handled.add(entry.id);
        const effects = Array.isArray(entry.effects) ? entry.effects : [];
        const order = (typeof printLog !== 'undefined' ? printLog : []).find((o) => o && o.id === entry.orderId);
        // Main's view of the job (`current`: its transition in main's book, null when gone there).
        const hasCurrent = Object.prototype.hasOwnProperty.call(entry, 'current');
        const current = hasCurrent ? entry.current : undefined;
        // A job that is gone (deleted, or a restore without it) owes nothing: gone from BOTH.
        if (!order && (!hasCurrent || current == null)) { await api.lanOwedDone(effects.map((e) => e.id)); touched = true; continue; }
        // The window's copy LAGS main's (a move main has written, not reached here yet): this
        // entry waits for the next drain rather than send with the stale job, or judge it
        // superseded by it (correctness review, Dec 1: that dropped the NEWER move's message).
        if (!order || (typeof current === 'string' && current && L.transitionOf(order) !== current)) {
          const soon = Date.now() + 5000;
          if (nextDue == null || soon < nextDue) nextDue = soon;
          continue;
        }
        const before = (typeof KhaytCustomerUpdates !== 'undefined' && KhaytCustomerUpdates.beforeOf) ? KhaytCustomerUpdates.beforeOf(order) : null;
        const first = effects.filter((e) => L.markBeforeSend(e));
        if (first.length) { await api.lanOwedDone(first.map((e) => e.id)); touched = true; }
        const after = [];
        const failed = [];
        const now = Date.now();
        let ranAny = false;
        for (const e of effects) {
          const drop = typeof L.dropAsSuperseded === 'function' && L.dropAsSuperseded(e, entry, order, current);
          if (drop) { after.push(e.id); continue; }            // superseded: done, even one given up
          // Held by the switch, and the switch still on: not tried at all (review of #2895).
          const waiting = typeof L.isWaitingOnGate === 'function' && L.isWaitingOnGate(e);
          if (waiting && gateShut()) { gateWaiting = true; continue; }
          if (!waiting && typeof L.isDue === 'function' && !L.isDue(e, now)) continue;   // waiting on a clock, or given up
          let outcome = null;
          let inFlight = false;
          try {
            const res = await runOwedEffect(order, e, before);
            inFlight = !!(res && typeof res === 'object' && res.inFlight);
            if (RETRIED.has(e.type)) outcome = outcomeOfSend(res);
          } catch (err) {
            console.warn('[lan-owed]', e.type, err && err.message);
            if (RETRIED.has(e.type)) outcome = { kind: 'network' };
          }
          // The same message is being sent right now by someone else (a manual send at the same
          // moment): this one did NOT send, and that one may yet fail. It stays owed, unchanged (no
          // failure counted, no write), and is looked at again in a few seconds, when the other
          // send has answered and the customer's log says whether it went (review of #2895).
          if (inFlight) {
            const soon = Date.now() + 5000;
            if (nextDue == null || soon < nextDue) nextDue = soon;
            continue;
          }
          // Refused again by a gate it was already waiting on: nothing changed, nothing to tell
          // main (no write), nothing to save; looked at again when the switch turns off.
          if (outcome && outcome.kind === 'blocked' && waiting) { gateWaiting = true; continue; }
          if (outcome && outcome.kind === 'blocked') gateWaiting = true;
          ranAny = true;
          if (outcome && api.lanOwedFailed) failed.push([e.id, outcome]);
          else if (!L.markBeforeSend(e)) after.push(e.id);
        }
        // Nothing ran (all waiting on a clock or the gate): no save, no IPC.
        if (!ranAny && !after.length) continue;
        touched = true;
        if (typeof saveAll === 'function') saveAll();
        // Only a DEDUCTION needs the book on disk before it is marked done: it and its flag go
        // together, so a save that failed leaves it owed and the next drain runs it again, the
        // flag saying what already happened (correctness review, Dec 1). A SEND is different:
        // it has gone, whatever this window's save does, so it is marked done (or its failure
        // recorded) in main's outbox all the same. Held back with the save, a customer was
        // sent the same message every minute for as long as saves failed (review of #2895).
        const saved = typeof flushSave === 'function' ? await flushSave() : true;
        const markNow = saved === false
          ? after.filter((id) => { const e = effects.find((x) => x && x.id === id); return !e || (typeof L.isSendEffect === 'function' ? L.isSendEffect(e) : RETRIED.has(e.type)); })
          : after;
        if (markNow.length) await api.lanOwedDone(markNow);
        for (const [id, outcome] of failed) {
          const fr = await api.lanOwedFailed(id, outcome);
          // main answers with the earliest retry now owed, this failure's included
          if (fr && typeof fr.nextDueAt === 'number' && (nextDue == null || fr.nextDueAt < nextDue)) nextDue = fr.nextDueAt;
        }
        if (saved === false) {
          holdUntil = Date.now() + 60000;
          break;
        }
      }
      if (holdUntil && (nextDue == null || nextDue < holdUntil)) nextDue = holdUntil;
      armRetry(nextDue);
      if (gateWaiting) armGateCheck();
      if (touched) {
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
  global.KhaytLanOwedDrain = { drainLanOwed, runOwedEffect, outcomeOfSend, settleOwedFromEvent };
})(typeof globalThis !== 'undefined' ? globalThis : this);
