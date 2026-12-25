/**
 * Order lifecycle: create from build, edit, status, QC, payment, labels, split.
 */
(function (global) {

/* C2 PR 2b: the shared line icons (renderer/icons.js) in place of emoji. This file is not
 * loaded by Bed Ready, so there is no BedReadyIcons branch. `emoji` is the fallback when the
 * icon set is missing (a test window without icons.js). _ofIcoL adds the gap a label needs. */
function _ofIco(name, emoji, size) {
  const svg = (typeof window !== 'undefined' && window.KhaytIcons) ? window.KhaytIcons.icon(name, size || 15) : '';
  return svg ? `<span class="pf-ico" aria-hidden="true">${svg}</span>` : (emoji || '');
}
function _ofIcoL(name, emoji, size) { const g = _ofIco(name, emoji, size); return g && !/^<span/.test(g) ? g + ' ' : g; }

/* ============================================================
   QC / reprint / RMA — pure helpers (DOM-free, unit-tested)
   See docs/KHAYT-3.0-QC-SPEC.md. These are the correctness core;
   the modals below are thin wrappers around them.
   ============================================================ */

// Pending linkage stamped onto the NEXT order created via logPrint (set by
// createLinkedReprint, consumed + cleared in logPrint via applyReprintMeta).
let pendingReprintMeta = null;
// What a Duplicate carries that the calculator has no field for (its notes),
// held for the NEXT Save — only while a part of that copy is still in the cart,
// so a cart cleared and filled again never takes another job's notes.
let pendingCopyCarry = null;
function copyCarryFor(build) {
  const c = pendingCopyCarry;
  if (!c || !Array.isArray(build) || !build.some((p) => p && c.partIds.includes(p.id))) return {};
  return { notes: c.notes, internalNotes: c.internalNotes, invoiceNotes: c.invoiceNotes };
}
// Explicit qcStatus, derived on read when the field is absent (back-compat with
// pre-QC orders that only carry qcPassedAt/qcFailedAt).
function qcStatusOf(order) {
  // The shared rule, so this file and `lib/qc-metrics.js` cannot come to
  // disagree about what "passed" means.
  const m = (typeof globalThis !== 'undefined' && globalThis.KhaytQcMetrics)
    ? globalThis.KhaytQcMetrics
    : require('../lib/qc-metrics.js');
  return m.qcStatusOf(order);
}

// Up-to-two-letter initials for an inspector, for the compact QC badge.
function inspectorInitials(operatorId, ops) {
  const list = ops || (typeof operators !== 'undefined' ? operators : []);
  const op = (list || []).find(o => o && o.id === operatorId);
  if (!op || !op.name) return '';
  return op.name.trim().split(/\s+/).map(w => w[0] || '').slice(0, 2).join('').toUpperCase();
}

// The first order in a reprint→reprint chain (for SLA / first-pass-yield roll-up).
function reprintChainRoot(order) {
  if (!order) return null;
  return order.reprintChain || (order.reprintOf ? null : order.id) || order.id;
}

// Stamp reprint linkage onto a freshly-created order and back-reference the
// original. NEVER touches the original's materialDeducted — the failed job's
// filament is already gone (deducted at completion, booked in wasteLog); the
// reprint deducts its OWN filament when it later passes QC. shop-cost reprints
// carry no charge; billable reprints keep their calculator price.
function applyReprintMeta(newOrder, meta, log) {
  // `lib/reprint.js` holds the rule now, so the Mac's reprint is the same record.
  return ReprintRules().apply(newOrder, meta, log);
}

/** The linked-reprint rules, however this file happens to be loaded. */
function ReprintRules() {
  return (typeof globalThis !== 'undefined' && globalThis.KhaytReprint)
    ? globalThis.KhaytReprint
    : require('../lib/reprint.js');
}

// QC / warranty analytics live in `lib/qc-metrics.js` now — the Mac app cannot
// load this file, and the arithmetic is the same question in both. Re-exported
// because every caller here has always reached it through this module.
//
// One behaviour changed with the move: `passRate` and `firstPassYield` are NULL
// for a shop that has inspected nothing, where they used to be 0 — which
// rendered as "0% pass", i.e. everything failed, about a shop that had simply
// not started.
const QcMetrics = (typeof globalThis !== 'undefined' && globalThis.KhaytQcMetrics)
  ? globalThis.KhaytQcMetrics
  : require('../lib/qc-metrics.js');
function computeQcMetrics(orders) { return QcMetrics.qcMetrics(orders); }

// Auto-suggest whether a delivered order's RMA is inside its warranty window.
function computeWithinWarranty(deliveredAt, warrantyDays, nowMs) {
  // lib/reprint.js — the Mac's RMA sheet asks the same question.
  return ReprintRules().withinWarranty(deliveredAt, warrantyDays, nowMs);
}

/** The new-order rules, however this file happens to be loaded. */
function NewOrderRules() {
  if (NewOrderRules.cached) return NewOrderRules.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytOrderNew) {
    NewOrderRules.cached = globalThis.KhaytOrderNew;
    return NewOrderRules.cached;
  }
  try { NewOrderRules.cached = require('../lib/order-new.js'); }
  catch (e) { NewOrderRules.cached = null; }
  return NewOrderRules.cached;
}

/** Is the cart a linked reprint at the shop's cost? (build.js shows its price as usual.) */
function freeReprintInCart() { const m = reprintInCart(); return !!m && m.cost === 'shop'; }
/** The reprint the cart is, or null: once every part of it is gone, the next job is not one. */
function reprintInCart() {
  const m = pendingReprintMeta;
  return m && (!m.partIds.length || currentBuild.some(p => p && m.partIds.includes(p.id))) ? m : null;
}

let _loggingPrint = false;
async function logPrint(asQuote = false) {
  // ONE AT A TIME (#3178 review 5): it awaits a number before it builds the job, so a double click
  // would make two jobs. A second press while one is being made does nothing.
  if (_loggingPrint) return;
  _loggingPrint = true;
  try { return await logPrintOnce(asQuote); } finally { _loggingPrint = false; }
}
async function logPrintOnce(asQuote = false) {
  // A part still in the form is in the total the shop is looking at, so it
  // goes in the job too. Only an EMPTY cart used to take it, and a part being
  // edited (taken out of the cart while it is in the form) was dropped.
  if (currentBuild.length === 0 || formHasPendingPart() || uncostedInForm()) {
    const before = currentBuild.length;
    const fromProduct = typeof catalogPriceActive === 'function' && catalogPriceActive();
    addPart();
    if (currentBuild.length === before) return;
    // The part still in the form ended the product's price: the total on screen
    // was the old one, so the shop sees the new one before the job is made.
    if (fromProduct && !catalogPriceActive()) { toast(t('calc.price_product_ended'), 'warning', 9000); return; }
  }
  if (+String($('#priceOverride')?.value ?? '').trim() < 0) { toast(t('oe.price_negative'), 'error', 7000); return; }
  // A copied part with no cost: no job at the price of the rest, or of labour
  // alone. A typed price is the shop's own, 0 included.
  // A reprint the shop pays for has no price to get wrong: its part is saved
  // with no cost. As a quote it would be one with a price, so that one waits.
  const free = freeReprintInCart() && !asQuote;
  const noCost = free ? [] : uncostedInCart();
  if (noCost.length && String($('#priceOverride')?.value ?? '').trim() === '') {
    toast(noCostText(noCost), 'error', 9000);
    return;
  }

  // WHAT A NEW JOB IS lives in lib/order-new.js. It used to be written here,
  // inline, reading twenty form controls — which is why only this window could
  // create one, and why the native Mac app could not replace Electron for a
  // shop that still had to open Electron to take an order.
  //
  // The form is still this file's. The record is not.
  // A product part taken out by Edit and never put back (the form cleared)
  // must not leave its once-costs behind: drop every group with no part in
  // the cart (build.js syncFixedCosts; money review of #2581).
  if (typeof syncFixedCosts === 'function') syncFixedCosts();
  const bytes = (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; };
  const N = NewOrderRules();
  // Its number from main's one allocator, before the job exists (#3166 review).
  let allocated = null;
  try { allocated = typeof allocateForNewJob === 'function' ? await allocateForNewJob(asQuote) : null; } catch (e) {
    toast(t('num.alloc_failed'), 'error', 9000); console.warn('[numbers]', e && e.message); return;
  }
  const entry = N.newOrder({
    // `onceGroup` is the cart's own bookkeeping (build.js syncFixedCosts), not the job's.
    // `uncosted` is too; that part is saved with no cost, so Recalculate still names it.
    parts: currentBuild.map((p) => { if (!p || !(p.onceGroup || p.uncosted)) return p; const { onceGroup, uncosted, ...rest } = p; return rest; }),
    project: $('#clientInput').value.trim(),
    clientId: currentClientId || null,
    clientRef: ($('#calcClientRef')?.value || '').trim() || null,
    productId: currentBuildFromProductId || null,
    machineId: $('#machineAssign')?.value || null,
    currency: ($('#calcCurrency')?.value || '') || undefined,
    margin: clampPositive($('#margin').value),
    discountPct: Math.min(100, Math.max(0, num($('#discountPct').value, 0))),
    shippingCost: Math.max(0, num($('#shippingCost')?.value, 0)),
    depositAmount: Math.max(0, num($('#depositAmount')?.value, 0)),
    rushEnabled: !!$('#calcRushFee')?.checked,
    extraLines: currentExtraLines,
    labourCost: typeof currentFixedCosts !== 'undefined' ? currentFixedCosts.labourCost : 0,
    packagingCost: typeof currentFixedCosts !== 'undefined' ? currentFixedCosts.packagingCost : 0,
    priceRound: (() => {
      const step = Math.max(0, num($('#priceRoundStep')?.value, 0));
      return step > 0 ? { step, mode: $('#priceRoundMode')?.value || 'nearest' } : null;
    })(),
    priceOverride: String($('#priceOverride')?.value ?? '').trim() === '' ? null : Math.max(0, num($('#priceOverride').value, 0)),
    components: (typeof currentComponents !== 'undefined' && Array.isArray(currentComponents))
      ? currentComponents : [],
    assemblyQty: (typeof currentAssemblyQty !== 'undefined') ? currentAssemblyQty : 1,
    // The shop's fixed costs per print hour — the figure the calculator just
    // showed (renderer/build.js). 0 unless the shop turned the line on.
    overheadPerHour: (typeof shopOverheadPerHour === 'function') ? shopOverheadPerHour() : 0,
    asQuote,
    ...copyCarryFor(currentBuild),
  }, {
    settings,
    orders: printLog,
    // The client's currency is the job's when none is picked on the quote, and
    // the price is converted into it at save (lib/order-new.js jobCurrency).
    clients: (typeof clients !== 'undefined' && Array.isArray(clients)) ? clients : [],
    now: new Date(),
    tokens: { tracking: bytes(N.TOKEN_BYTES), quoteApproval: bytes(N.TOKEN_BYTES), id: bytes(4) },
    allocated,
  });
  const reprint = reprintInCart();
  pendingReprintMeta = null;
  pendingCopyCarry = null;
  recordNewJob(entry, asQuote, {
    // Linked reprint: stamp reprintOf/reason/cost/chain onto this new order and
    // back-reference the original (never re-deducts the original's material).
    afterInsert: (reprint && !asQuote) ? (job) => { applyReprintMeta(job, reprint, printLog); } : null,
  });

  currentBuild = [];
  currentBuildFromProductId = null;
  currentClientId = null;
  currentExtraLines = [];
  if (typeof currentComponents !== 'undefined') currentComponents = [];
  if (typeof currentFixedCosts !== 'undefined') currentFixedCosts = { labourCost: 0, packagingCost: 0 };
  if (typeof currentAssemblyQty !== 'undefined') currentAssemblyQty = 1;
  localStorage.removeItem(K.CURRENT_BUILD);
  renderBuild();
  renderExtraLines();
  $('#clientInput').value = '';
  if ($('#calcClientRef')) $('#calcClientRef').value = '';
  if ($('#calcCurrency')) $('#calcCurrency').value = '';
  $('#discountPct').value = '0';
  if ($('#priceRoundStep')) $('#priceRoundStep').value = '0';
  if ($('#priceOverride')) $('#priceOverride').value = '';
  if (typeof followNewJobPreset === 'function') setTimeout(followNewJobPreset, 0);   // a change held back while this job was open
  if ($('#shippingCost')) $('#shippingCost').value = '0';
  if ($('#depositAmount')) $('#depositAmount').value = '0';
  /* THE RUSH FEE IS PART OF ONE JOB, NOT A SETTING.
   *
   * Every other money field on this screen is cleared here and this one was
   * not — nothing in the app ever unchecked it. So logging a single rush job
   * left +25% on the calculator for ever: the next quote, and the one after
   * that, until somebody happened to look at the checkbox. On a 1,000 subtotal
   * that is 250 over-charged, per quote, silently. */
  const rush = $('#calcRushFee');
  if (rush) rush.checked = false;
  const tierStrip = $('#priceTiersStrip');
  if (tierStrip) tierStrip.style.display = 'none';
}

/**
 * Record a job `lib/order-new.js newOrder` has just made: into the book, the
 * activity log, every view, and out to the shop's webhooks (and, for a quote
 * the shop sends by itself, the customer's email). The ONE way the desktop
 * records a new job — the calculator's Log and the New Job sheet
 * (renderer/job-sheet.js) both end here, so neither can skip a step.
 *
 * `opts.afterInsert(job)` runs once the job is in the book, before it is
 * saved and announced (the calculator stamps a linked reprint there).
 */
function recordNewJob(entry, asQuote, opts) {
  // The counters newOrder advanced are the shop's, and an allocation nobody
  // wrote down hands the same invoice number to the next job.
  saveAll();
  printLog.unshift(entry);
  // A new job is new hours in the log the overhead rate is measured from.
  if (typeof clearOverheadCache === 'function') clearOverheadCache();
  if (opts && typeof opts.afterInsert === 'function') opts.afterInsert(entry);
  const id = entry.id;
  const project = entry.project;
  if (typeof logActivity === 'function') logActivity(asQuote ? 'quote_created' : 'order_created', `${id}${project ? ' · ' + project : ''}`, id);
  saveAll();
  toast(asQuote ? t('quote.saved') : t('calc.quote.saved'), 'success');
  renderLogs();
  renderKanban();
  renderAnalytics();
  renderDashboard();
  // Round 12 — Webhook: order_created
  fireStatusWebhook('order_created', entry);
  fireOrderWebhook('created', entry);
  if (asQuote) autoSendEmailNotification(entry, 'quote');
}

/* ============================================================
   Quote workflow — approve, reject, share
   ============================================================ */

/**
 * Tell each setup an order used how the job went.
 *
 * This is the payoff of linking a part to a model: lib/print-setups.js learns
 * which settings work without the shop logging anything by hand, because
 * finishing the order already said so.
 */
function recordSetupOutcomes(order, ok) {
  const OL = (typeof KhaytOrderFileLink !== 'undefined') ? KhaytOrderFileLink : null;
  const PS = (typeof KhaytPrintSetups !== 'undefined') ? KhaytPrintSetups : null;
  if (!OL || !PS || typeof printFiles === 'undefined') return 0;
  let touched = 0;
  for (const out of OL.outcomesForOrder(order, ok)) {
    const rec = (printFiles || []).find((f) => f && f.id === out.printFileId);
    if (!rec || !Array.isArray(rec.setups)) continue;
    const at = rec.setups.findIndex((su) => su && su.id === out.setupId);
    if (at === -1) continue;
    rec.setups[at] = PS.recordOutcome(rec.setups[at], out.ok, new Date().toISOString());
    touched += 1;
  }
  if (touched) {
    try { document.dispatchEvent(new CustomEvent('khayt:printfiles-changed')); } catch (e) { /* non-fatal */ }
  }
  return touched;
}

/* ============================================================
   Actual-vs-estimated — prompt on job completion
   ============================================================ */
function promptActuals(order, onConfirm) {
  // The model and its supports both come off the spool, so the estimate the
  // printer's figure is compared with includes them (as lib/order-deduction.js
  // now scales by).
  const estWeight = order.parts
    ? order.parts.reduce((s, p) => s + ((+p.printWeight || 0) + (+p.supportWeight || 0)) * (p.qty || 1), 0)
    : 0;
  // Ask the printer first. This dialog used to pre-fill BOTH fields from the
  // estimate, so a shop glancing at it and hitting confirm wrote the estimate
  // back under a second name — and the variance report then said "spot on" for a
  // job that ran two hours over. A measurement is offered when there is one, and
  // each field says which it is.
  // Ask for THIS job's figures, not simply the last thing that finished. The
  // cache now remembers several completions per machine, so a job that ended
  // while three more ran is still recoverable — but only if we can name it. The
  // printer knows a job by its filename, so an order that recorded one gets an
  // exact match; an order that did not falls back to the most recent, which is
  // what this always did.
  const entry = (typeof machineStatusCache === 'object' && order.machineId)
    ? machineStatusCache?.[order.machineId]
    : null;
  const wantFile = (order.parts || []).map((p) => p && p.fileRef).find(Boolean) || '';
  const PC = typeof KhaytPollCache !== 'undefined' ? KhaytPollCache : null;
  const completion = PC && PC.findCompletion
    ? PC.findCompletion(entry, { filename: wantFile })
    : (entry ? entry.lastCompleted : null);
  const pre = KhaytPrinterActuals.prefillActuals({
    estimate: { printTime: order.printTime, weightG: estWeight },
    completion,
    now: Date.now(),
  });

  const initTime   = order.actualPrintTime ?? pre.timeH ?? order.printTime;
  const initWeight = order.actualWeight    ?? (pre.weightG != null ? Math.round(pre.weightG * 10) / 10 : Math.round(estWeight));
  // Once the shop has entered these by hand, that is their answer — do not
  // relabel their typing as something the printer measured.
  const timeIsMeasured   = order.actualPrintTime == null && pre.timeMeasured;
  const weightIsMeasured = order.actualWeight    == null && pre.weightMeasured;
  // SLICED, not measured: a Bambu's grams (and, until Khayt has watched a whole
  // job, its time) are the file's own figure for the plate that ran. Offered,
  // labelled, and recorded as 'manual' below so no measured-only report counts
  // them.
  const timeIsSliced   = order.actualPrintTime == null && !!pre.timeSliced;
  const weightIsSliced = order.actualWeight    == null && !!pre.weightSliced;

  const tag = (measured, sliced) => measured
    ? `<span style="color:var(--ok,#159d68);font-weight:600;">${escapeHtml(t('act.measured'))}</span>`
    : sliced
      ? `<span style="font-weight:600;">${escapeHtml(t('act.sliced'))}</span>`
      : escapeHtml(t('act.est'));

  openFormModal({
    title:     t('act.title'),
    saveLabel: t('act.confirm'),
    sizeLg:    false,
    bodyHtml: `
      <p style="font-size:var(--fs-body, 13px);color:var(--text-dim);margin-bottom:14px;">${escapeHtml(t('act.hint'))}</p>
      ${(timeIsMeasured || weightIsMeasured)
        ? `<p style="font-size:var(--fs-meta, 12px);margin:-6px 0 14px;padding:8px 10px;border-radius:var(--radius);background:var(--bg-elev);">${escapeHtml(
            // Name the JOB, not just the adapter. "moonraker" tells the shop
            // which instrument read the figures; it does not tell them which
            // print. A completion stays offerable for 24h, and a shop running
            // five-hour jobs back to back will have started another one long
            // before that — so the numbers on screen can belong to the previous
            // print while carrying a green "Measured" label. Wrong actuals do
            // not just mis-cost one order: estimate-calibration learns from
            // them. prefillActuals has always returned this filename and
            // nothing displayed it.
            pre.filename
              ? t('act.from_printer_file', { source: pre.source || t('act.your_printer'), file: pre.filename })
              : t('act.from_printer', { source: pre.source || t('act.your_printer') }))}</p>`
        : ''}
      ${(timeIsSliced || weightIsSliced)
        ? `<p style="font-size:var(--fs-meta, 12px);margin:-6px 0 14px;padding:8px 10px;border-radius:var(--radius);background:var(--bg-elev);">${escapeHtml(
            t('act.sliced_note', { plate: pre.plate != null ? pre.plate : '1', file: pre.filename || '' }))}</p>`
        : ''}
      <div class="inline-pair">
        <div>
          <label>${escapeHtml(t('act.print_time'))} (${escapeHtml(t('common.hours'))})</label>
          <input type="number" id="actTime" value="${initTime}" min="0" step="0.1">
          <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:2px;">${tag(timeIsMeasured, timeIsSliced)} · ${escapeHtml(t('act.est'))}: ${order.printTime} ${escapeHtml(t('common.hours'))}</div>
        </div>
        <div>
          <label>${escapeHtml(t('act.weight'))} (${escapeHtml(t('common.grams'))})</label>
          <input type="number" id="actWeight" value="${initWeight}" min="0" step="1">
          <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:2px;">${tag(weightIsMeasured, weightIsSliced)} · ${escapeHtml(t('act.est'))}: ${estWeight.toFixed(0)} ${escapeHtml(t('common.grams'))}</div>
        </div>
      </div>`,
    onSave(modal) {
      const tv = num(modal.querySelector('#actTime').value,   order.printTime);
      const wv = num(modal.querySelector('#actWeight').value, 0);
      order.actualPrintTime = +tv.toFixed(2);
      order.actualWeight    = +wv.toFixed(1);
      // Remember whether these came off a printer or off a keyboard. Without it
      // a margin report cannot tell a measurement from a shop's best guess, and
      // that difference is the entire point of collecting them.
      const unchanged = (a, b) => Math.abs(a - b) < 0.005;
      order.actualsSource = {
        time:   timeIsMeasured   && unchanged(order.actualPrintTime, initTime)   ? (pre.source || 'printer') : 'manual',
        weight: weightIsMeasured && unchanged(order.actualWeight, initWeight)    ? (pre.source || 'printer') : 'manual',
        at: new Date().toISOString(),
      };
      // Close the loop: a finished job teaches the settings that ran it. One
      // outcome per distinct setup, so a four-part order using one setup does
      // not make it look four times as proven.
      recordSetupOutcomes(order, true);
      onConfirm();
      return true;
    }
  });
}

/* THE RULES OF A STATUS CHANGE LIVE IN lib/order-status.js.
 *
 * They used to live here, tangled with printLog, settings, toast() and four
 * render() calls, which is why the Mac app's board can show where the work is
 * piling up but could not let you move a card: the only place that knew what
 * moving a card means was a renderer it does not run.
 *
 * What stayed here is everything that is not a rule — asking for the actuals,
 * showing the toast, offering the undo, and performing the effects the module
 * asks for. The module decides WHAT happens; this file is still the only place
 * that knows how to do it in an Electron window.
 */

/** The module, however this file happens to be loaded.
 *
 *  The cache hangs off the function rather than a `let` beside it, so a caller
 *  defined above this line cannot reach it inside its temporal dead zone. */
function StatusRules() {
  if (StatusRules.cached) return StatusRules.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytOrderStatus) {
    StatusRules.cached = globalThis.KhaytOrderStatus;
    return StatusRules.cached;
  }
  try { StatusRules.cached = require('../lib/order-status.js'); } catch (e) { StatusRules.cached = null; }
  return StatusRules.cached;
}

/* Round 12 — fire completion webhooks + ensure a survey token exists.
   Call exactly once per completion. surveyToken generation is idempotent; the
   webhooks are NOT, so call this once per completion path only. */
function fireOrderCompletionEvents(order) {
  fireStatusWebhook('status_changed', order, 'completed');
  fireOrderWebhook('status', order);
  fireStatusWebhook('order_delivered', order);
  if (!order.surveyToken) {
    ensureSurveyToken(order);
    saveAll();
  }
}

function ensureSurveyToken(order) {
  const bytes = new Uint8Array(StatusRules().SURVEY_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  order.surveyToken = StatusRules().makeSurveyToken(bytes);
}

/** Clear on-hold state when an order leaves on_hold, extending the due date by
 *  the days it waited.
 *
 *  The rule is the module's; what stays here is the toast and the name, which
 *  is part of this file's exported surface and is pinned by
 *  test/order-flows.test.js. */
function resumeFromHold(order, prevStatus, newStatus) {
  const notices = [];
  StatusRules().resumeFromHold(order, prevStatus, newStatus, Date.now(), notices);
  showStatusNotices(notices);
}

/** The module names its messages; this file knows the shop's language. */
function showStatusNotices(notices) {
  for (const n of notices || []) {
    if (n.code === 'due_extended') {
      toast(t('ord.due_extended', { days: n.params.days, date: n.params.date }), 'info', 4000);
    } else if (n.code === 'filament_returned') {
      // Reopening a finished job gave its filament back to the shelf.
      toast(t('ord.filament_returned', { weight: n.params.weight }) || `${n.params.weight} g of filament put back on the shelf`, 'info', 4000);
    }
  }
}

/** Say why a move was refused, or warn that it is a squeeze. */
function reportStatusGate(decision, order) {
  const w = decision.warn;
  if (w) {
    toast(t('wip.limit_reached', { col: w.params.col, n: w.params.n })
      || `WIP limit (${w.params.n}) reached for "${w.params.col}" column`, 'warning', 4000);
  }
  const b = decision.block;
  if (!b) return;
  if (b.code === 'production_paused') {
    toast(t('prod.paused_block'), 'warning');
  } else if (b.code === 'wip_blocked') {
    toast(t('wip.limit_blocked', { col: b.params.col, n: b.params.n })
      || `WIP limit reached — cannot move to "${b.params.col}"`, 'error', 4000);
  } else if (b.code === 'assembly_not_assembled') {
    toast(t('asm.gate_not_assembled')
      || 'All parts passed QC — mark the assembly as assembled to complete this order.', 'warning', 5000);
  } else if (b.code === 'price_to_set') {
    toast(priceNeededText(order, { parts: b.params.count ? [b.params.parts] : [] }), 'warning', 9000);
  } else if (b.code === 'qc_fail_not_cancel') {
    toast(t('oe.qc_no_cancel', { id: (order && order.id) || '' }), 'warning', 8000);
  } else if (b.code === 'assembly_parts') {
    toast(t('asm.gate_parts', { parts: b.params.parts })
      || `Waiting on ${b.params.count} part(s): ${b.params.parts}`, 'warning', 5000);
  }
}

/**
 * Perform the effects lib/order-status.js asked for, in the order it asked.
 *
 * `undo` is offered only where the module says the move is undoable — a
 * completion is not, because it has already deducted filament and packaging
 * that putting the row back would not return to the shelf.
 */
function runStatusEffects(order, effects, { prevTier, undo, toastText, before } = {}) {
  // The job as it was, for the customer's update: handed in where the caller
  // kept a copy, otherwise read back from the history line before the one this
  // move just wrote (lib/customer-updates.js). Every move — a column, the Job
  // menu, QC, a phone's or the LAN API's, the Shipped and Delivered buttons —
  // comes through here, so this is the one place it is sent from.
  const was = before !== undefined ? before
    : (typeof KhaytCustomerUpdates !== 'undefined' ? KhaytCustomerUpdates.beforeOf(order) : null);
  for (const e of effects) {
    switch (e.type) {
      case 'activity_log':
        if (typeof logActivity === 'function') logActivity('status', e.text, order.id);
        break;
      case 'deduct_filament': deductFilamentForOrder(order); break;
      case 'deduct_packaging': deductPackagingConsumables(order); break;
      case 'save': saveAll(); break;
      case 'tier_check': {
        const newTier = getClientTier(order.clientId);
        if (newTier && (!prevTier || prevTier.name !== newTier.name)) {
          const client = clients.find(c => c.id === order.clientId);
          const cName = client ? localName(client) : '';
          toast(`${cName ? cName + ' ' : ''}${t('cl.new_tier') || 'reached'} ${newTier.name} tier!`, 'success', 5000);
        }
        break;
      }
      case 'render':
        renderKanban(); renderLogs(); renderAnalytics();
        if (e.dashboard) renderDashboard();
        break;
      case 'toast_updated': toast(toastText || t('toast.status_updated'), 'success'); break;
      case 'toast_delivered': toast(toastText || t('toast.status_updated'), 'success'); break;
      case 'toast_shipped': toast(toastText || t('toast.status_updated'), 'success'); break;
      case 'toast_updated_undoable':
        toast(toastText || t('toast.status_updated'), 'success', 5000, undo ? { undo } : {});
        break;
      case 'export_status_page': autoExportStatusPage(order); break;
      case 'email': autoSendEmailNotification(order, e.status); break;
      case 'telegram': sendTelegramForOrder(order, e.status); break;
      case 'webhook':
        // The move's stable id (lib/lan-owed.js): the same on a board move, a
        // LAN move and both apps, so a receiver can tell a retry from a move.
        fireStatusWebhook(e.event, order, e.newStatus, typeof KhaytLanOwed !== 'undefined'
          ? { id: KhaytLanOwed.effectId(order.id, KhaytLanOwed.transitionOf(order), KhaytLanOwed.kindOf(e)) } : undefined);
        break;
      case 'order_webhook': fireOrderWebhook(e.event, order); break;
      case 'ensure_survey_token': ensureSurveyToken(order); saveAll(); break;
      case 'republish_portal':
        if (typeof republishPortalIfPublished === 'function') republishPortalIfPublished(order.id);
        break;
      default:
        console.warn('[order-status] no handler for effect', e.type);
    }
  }
  // After the write, as the Mac sends it (Shop.deliverMove): a message about
  // a job that was not saved is worse than no message.
  if (effects.some((e) => e.type === 'save') && typeof sendOwedCustomerUpdate === 'function') {
    sendOwedCustomerUpdate(order, was);
  }
}

/** The consumables list, or none on a page without it. */
const _consumables = () => ((typeof consumables !== 'undefined' && Array.isArray(consumables)) ? consumables : []);

/**
 * Put an Undo snapshot back WHERE THE JOB IS NOW. The list moves under an open
 * toast — a LAN, storefront or subscription order is unshifted onto it — so
 * the index taken at the move can name a different job five seconds later,
 * and writing the snapshot there replaced that job with a copy of this one.
 */
function restoreOrderSnapshot(snap) {
  const i = printLog.findIndex((o) => o && o.id === snap.id);
  if (i >= 0) printLog[i] = snap;
}

/**
 * "This job has no price yet." said once before it starts printing and once before it leaves the shop, with
 * the way to set one (Dev Hub, Dec 24). Never a block: a shop may print first. True when the question was
 * put, and `go` runs if the shop continues; false when there is nothing to ask. What was answered is this
 * computer's own note, not the job's. Nothing Khayt does by itself asks.
 */
const NO_PRICE_SAID = 'khayt.noPriceSaid.v1';
function saidNoPrice(order, step, go) {
  if (typeof priceIsTbd !== 'function' || !priceIsTbd(order)) return false;
  if (typeof KhaytTiers !== 'undefined' && !KhaytTiers.showsBusiness(settings.mode)) return false;
  const key = `${order.id}|${step}`;
  const said = () => { try { const v = JSON.parse(localStorage.getItem(NO_PRICE_SAID) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } };
  if (said().includes(key)) return false;
  confirmModal(order.project || jobRef(order), {
    title: t('job.no_price_yet'), okText: t('job.set_price'), cancelText: t('job.no_price_go'), dismissValue: null,
  }).then((answer) => {
    if (answer === null) return;   // closed: the job stays where it is, and it is asked again next time
    if (answer) { openToSetPrice(order.id); return; }
    try { localStorage.setItem(NO_PRICE_SAID, JSON.stringify([...said(), key].slice(-500))); } catch (_) { /* asked again */ }
    go();
  });
  return true;
}

/** The job's sheet, at its price. */
function openToSetPrice(id) {
  openJobSheet(id);
  setTimeout(() => { const el = document.querySelector('[data-js="price"]'); if (el && !el.disabled) { el.scrollIntoView({ block: 'center' }); el.focus(); } }, 60);
}

/**
 * Move several jobs at once, through the same rules as one move
 * (lib/order-status.js gate + apply): the timers, the stamps, the WIP and
 * assembly gates, the filament, the messages and webhooks. The bulk bar used
 * to set the status and history itself, so a job moved to Printing had no
 * timer, a reopened one kept its completion, and an already-completed job
 * fired its emails again.
 *
 * A job already in the column is left alone; a job the gate refuses is
 * skipped and counted. No actuals prompt (one per job would be a queue of
 * dialogs): a bulk completion is recorded from the estimates, as before.
 * Per-job toasts and renders are folded into one of each.
 * @returns {{ moved: number, skipped: number }}
 */
function moveOrdersTo(ids, newStatus) {
  let moved = 0, skipped = 0;
  const unpricedNames = [];
  const quiet = new Set(['render', 'toast_updated', 'toast_delivered', 'toast_shipped', 'toast_updated_undoable']);
  for (const id of ids) {
    const order = printLog.find((o) => o && o.id === id);
    if (!order || order.status === newStatus) continue;
    const decision = StatusRules().gate(order, newStatus, { orders: printLog, settings });
    if (!decision.ok) { skipped++; continue; }
    ensureOrderInvoiceNumber(order, newStatus);
    const prevTier = order.clientId ? getClientTier(order.clientId) : null;
    const out = StatusRules().apply(order, newStatus, {
      now: Date.now(), inventory, consumables: _consumables(), returnMaterial: true,
    });
    showStatusNotices(out.notices);
    runStatusEffects(order, out.effects.filter((e) => !quiet.has(e.type)), { prevTier });
    moved++;
    if (typeof priceIsTbd === 'function' && priceIsTbd(order)) unpricedNames.push(order.project || jobRef(order));
  }
  saveAll();
  // One line for them all: a question each would be a queue of dialogs.
  if (newStatus === 'printing' && unpricedNames.length && (typeof KhaytTiers === 'undefined' || KhaytTiers.showsBusiness(settings.mode))) {
    const list = unpricedNames.slice(0, 3).join(', ');
    toast(t('job.no_price_list', { list: unpricedNames.length > 3 ? t('sync.and_more', { list, n: unpricedNames.length - 3 }) : list }), 'warning', 9000);
  }
  return { moved, skipped };
}

function updateStatus(id, newStatus, { auto = false } = {}) {
  const order = printLog.find(o => o.id === id);
  if (!order) return;

  const decision = StatusRules().gate(order, newStatus, { orders: printLog, settings });
  reportStatusGate(decision, order);
  if (!decision.ok) return;
  if (!auto && newStatus === 'printing' && saidNoPrice(order, 'printing', () => updateStatus(id, newStatus, { auto }))) return;

  // Completing a job is the moment the shop learns what it really cost, so it
  // is also the moment worth asking for the actual time and grams.
  if (decision.needsActuals) {
    promptActuals(order, () => {
      ensureOrderInvoiceNumber(order, newStatus, { auto });
      // The OLD tier has to be read before the job is finished — afterwards
      // there is nothing to compare the new one against.
      const prevTier = order.clientId ? getClientTier(order.clientId) : null;
      const out = StatusRules().apply(order, newStatus, { now: Date.now(), inventory });
      showStatusNotices(out.notices);
      runStatusEffects(order, out.effects, { prevTier });
    });
    return;
  }

  // Before the Undo snapshot: an Undo keeps the number on the quote, so moving
  // it out again reuses it instead of leaving a gap in the sequence.
  ensureOrderInvoiceNumber(order, newStatus, { auto });
  const _undoIdx = printLog.indexOf(order);
  const _undoSnap = structuredClone(order);
  // The move may write the shelf (reopening a finished job gives its filament
  // back), so its Undo puts back the stock it changed, not just the order.
  // Without that, giving material back would not be safe (lib/stock-undo.js).
  const _stock = KhaytStockUndo.capture({ inventory, consumables: _consumables() });
  const out = StatusRules().apply(order, newStatus, {
    now: Date.now(), inventory, consumables: _consumables(), returnMaterial: true,
  });
  showStatusNotices(out.notices);
  runStatusEffects(order, out.effects, {
    before: _undoSnap,
    undo: _undoIdx >= 0 ? () => {
      _stock.restore();
      restoreOrderSnapshot(_undoSnap);
      saveAll();
      renderKanban(); renderLogs(); renderAnalytics();
      if (typeof renderDashboard === 'function') renderDashboard();
    } : null,
  });  _stock.seal();
}

/**
 * Put a job on hold, with a reason.
 *
 * This used to set the four fields itself and never call `updateStatus`, which
 * meant a hold skipped everything a status change does. Three of those mattered:
 *
 *   - the print timer kept running, so a job held for a week reported a week of
 *     machine time nobody spent on it;
 *   - `settings.telegram.notifyOnHold` never fired, from the one button in the
 *     app that puts a job on hold;
 *   - nothing was written to the team's activity log, so the one status change
 *     a shop most often has to explain later was the one with no record.
 *
 * It goes through the rules now like every other move. The reason and the
 * moment are the module's business too — see `apply()`.
 */
function holdOrder(id) {
  const order = printLog.find(o => o.id === id);
  if (!order) return;
  openFormModal({
    title: t('ord.hold_btn'),
    sizeLg: false,
    saveLabel: t('ord.hold_btn'),
    bodyHtml: `
      <label>${escapeHtml(t('ord.hold_reason'))}</label>
      <input type="text" id="holdReasonInput" placeholder="${escapeHtml(t('ord.hold_reason'))}" style="width:100%;">
    `,
    onMount(modal) { focusUnlessMoved(modal, modal.querySelector('#holdReasonInput'), 40); },
    onSave(modal) {
      const holdReason = modal.querySelector('#holdReasonInput').value.trim();
      const decision = StatusRules().gate(order, 'on_hold', { orders: printLog, settings });
      reportStatusGate(decision);
      if (!decision.ok) return true;   // the dialog closes; the job did not move

      const _undoIdx = printLog.indexOf(order);
      const _undoSnap = structuredClone(order);
      const _stock = KhaytStockUndo.capture({ inventory, consumables: _consumables() });
      const out = StatusRules().apply(order, 'on_hold', {
        now: Date.now(), inventory, consumables: _consumables(), returnMaterial: true, holdReason,
      });
      showStatusNotices(out.notices);
      runStatusEffects(order, out.effects, {
        before: _undoSnap,
        undo: _undoIdx >= 0 ? () => {
          _stock.restore();
          restoreOrderSnapshot(_undoSnap);
          saveAll();
          renderKanban(); renderLogs(); renderAnalytics();
          if (typeof renderDashboard === 'function') renderDashboard();
        } : null,
        // "On hold" says what happened; "Status updated" does not, and this is
        // the one move a shop starts from a dialog rather than a column.
        toastText: t('ord.on_hold'),
      });
      _stock.seal();
      return true;
    },
  });
}

/* ============================================================
   Feature 2 (this batch): QC pass / fail handlers
   ============================================================ */
// Inspector <select> markup (reuses operators[]), shown only when there are
// operators. Required-marker + validation are driven by settings.qc.requireInspector.
function qcInspectorFieldHtml(selectedId) {
  const qc = (settings && settings.qc) || {};
  const list = (typeof operators !== 'undefined' ? operators : []).filter(o => o && o.active !== false);
  if (!list.length) return '';
  const req = qc.requireInspector ? ' <span style="color:var(--danger,#c23b42);">*</span>' : '';
  return `
    <label style="margin-top:4px;">${escapeHtml(t('qc.inspector') || 'Inspector')}${req}</label>
    <select id="qcInspector" style="margin-bottom:10px;">
      <option value="">${escapeHtml(t('qc.inspector_none') || '—')}</option>
      ${list.map(o => `<option value="${escapeHtml(o.id)}"${selectedId === o.id ? ' selected' : ''}>${escapeHtml(o.name)}${o.role ? ' · ' + escapeHtml(o.role) : ''}</option>`).join('')}
    </select>`;
}

/**
 * Passed inspection → done.
 *
 * This used to write the completion itself — status, completedAt, history,
 * both deductions, the cost basis, the webhooks — which made it a second
 * implementation of the one in `updateStatus`, and it had drifted: a job
 * completed through QC never sent the Telegram message that a job completed
 * through the column button does, and never reached the activity log.
 *
 * It goes through the shared rules now and passes the QC record along with the
 * move. What stays here is the inspector roster (a shop thing, not a rule), the
 * QC-specific toast, and the ORDER of the actuals prompt.
 *
 * THE PROMPT COMES AFTER, AND THAT IS THE POINT. `updateStatus` asks for the
 * actuals first and completes on confirmation; here the job is already known to
 * be finished, so it is completed and deducted immediately and the figures are
 * asked for afterwards. Cancelling the dialog then cannot leave a completed
 * order with nothing deducted.
 */
function qcPassOrder(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const qcCfg = (settings && settings.qc) || {};
  openFormModal({
    title: t('ord.qc_pass'),
    sizeLg: false,
    saveLabel: t('ord.qc_pass'),
    bodyHtml: `
      ${qcInspectorFieldHtml(order.inspector)}
      <label>${escapeHtml(t('ord.qc_notes'))}</label>
      <textarea id="qcNotesInput" rows="3" style="resize:vertical;" placeholder="${escapeHtml(t('common.optional'))}"></textarea>`,
    onMount(modal) { focusUnlessMoved(modal, modal.querySelector('#qcInspector, #qcNotesInput'), 40); },
    onSave(modal) {
      const notes = modal.querySelector('#qcNotesInput').value.trim();
      const inspector = modal.querySelector('#qcInspector')?.value || null;
      if (qcCfg.enabled && qcCfg.requireInspector && !inspector) {
        toast(t('qc.inspector_required') || 'Select an inspector', 'warning');
        return false;
      }

      const decision = StatusRules().gate(order, 'completed', { orders: printLog, settings });
      reportStatusGate(decision);
      if (!decision.ok) return true;   // the dialog closes; the job did not move

      const prevTier = order.clientId ? getClientTier(order.clientId) : null;
      const out = StatusRules().apply(order, 'completed', {
        now: Date.now(), inventory,
        qc: { outcome: 'pass', notes, inspector },
      });
      showStatusNotices(out.notices);
      runStatusEffects(order, out.effects, {
        prevTier,
        toastText: t('ord.qc_passed'),
      });

      // Asked for once the QC dialog is out of the way. Everything above is
      // already saved, so a cancelled prompt costs the shop nothing.
      setTimeout(() => promptActuals(order, () => {
        deductFilamentForOrder(order);
        deductPackagingConsumables(order);
        saveAll();
        renderAnalytics(); renderDashboard();
        if (order.clientId) autoExportStatusPage(order);
      }), 0);
      return true;
    },
  });
}

// Record a QC failure on the order: waste row (unchanged accounting), qcStatus,
// a defect entry, inspector + timestamp. Pure of any post-decision routing.
/** An ISO stamp as a `datetime-local` value in the window's own time zone
 *  ("2026-11-07T13:00"), or '' when there is none. A datetime-local box is
 *  read as LOCAL time, so it must be filled in local time too. */
function isoToLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Record a QC failure on the order: waste row, qcStatus, a defect entry,
 *  inspector + timestamp. The rule is lib/qc-failure.js's, so Bed Ready's
 *  failures carry the same fields — its defects had no severity at all. */
function recordQcFailure(order, failure) {
  const out = QcFailureRules().record(order, failure, {
    now: Date.now(),
    inventory,
    wasteLog,
    wasteId: uid('WASTE'),
    defaultReason: t('ord.qc_fail'),
    // The failed print's filament comes off the shelf, so the rule needs what
    // the shelf rules need: which branch the job belongs to, and the low-stock
    // threshold to warn against.
    settings: typeof settings !== 'undefined' ? settings : {},
    machines: typeof machines !== 'undefined' ? machines : [],
    today: typeof localDateStr === 'function' ? localDateStr() : '',
  });
  // THE WHOLE COST, beside the filament: a QC failure is a print that RAN TO
  // THE END, so all of its machine time and power went into a part nobody can
  // sell (lib/failed-print-cost.js, renderer/waste.js). `cost` is untouched.
  // The caller saves; the kept meter reading, if one was used, is spent then.
  if (out && out.waste && typeof attachFailedCost === 'function') {
    const spent = attachFailedCost(out.waste, order, { inspected: true });
    if (spent && typeof spendAttempt === 'function') spendAttempt(spent);
  }
  return out;
}

/**
 * The grams the printer measured for a job that did not finish, if any.
 *
 * The reading is whatever the poller last captured for that job's machine;
 * `lib/printer-actuals.js` decides whether it is a measurement or a slicer's
 * prediction wearing its clothes, which is a distinction three of the five
 * supported printers get wrong in their own APIs.
 */
function measuredWasteFor(order) {
  try {
    const PA = (typeof globalThis !== 'undefined' && globalThis.KhaytPrinterActuals)
      || require('../lib/printer-actuals.js');
    if (!PA || !order || !order.machineId) return null;
    // The poll cache, which both entry points fill from the same IPC. Read
    // here rather than through Bed Ready's helper, because Khayt's window does
    // not load that file — and a guarded read of a global that is never there
    // is a feature that is silently absent.
    const cache = (typeof machineStatusCache === 'object' && machineStatusCache) || null;
    const completion = (cache && cache[order.machineId] && cache[order.machineId].lastCompleted) || null;
    if (!completion) return null;
    const weightG = (order.parts || []).reduce(
      (s, p) => s + (+p.printWeight || 0) * (+p.qty || 1), 0);
    return PA.measuredSoFar({
      estimate: { printTime: +order.printTime || 0, weightG },
      completion,
      now: Date.now(),
    });
  } catch (e) {
    return null;
  }
}

/** The QC-failure rules, however this file happens to be loaded. */
function QcFailureRules() {
  if (QcFailureRules.cached) return QcFailureRules.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytQcFailure) {
    QcFailureRules.cached = globalThis.KhaytQcFailure;
    return QcFailureRules.cached;
  }
  try { QcFailureRules.cached = require('../lib/qc-failure.js'); }
  catch (e) { QcFailureRules.cached = null; }
  return QcFailureRules.cached;
}

/** The sentence for a QC failure the shared gate refused. A job whose failure
 *  at this inspection is already recorded is told so, not that it left QC. */
function qcFailRefusalKey(refusal) {
  return refusal === 'already_failed' ? 'qc.fail_already_failed' : 'qc.fail_not_allowed';
}

/** A severity the shared rule knows. Nothing picked is not one: the form never
 *  files "major" for an inspector who did not choose. */
function qcSeverityPicked(value) {
  return KhaytQcFailure.SEVERITIES.includes(value);
}

function qcFailOrder(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // ONLY A JOB IN QC, NOT ALREADY SCRAPPED, FAILS QC (lib/qc-failure.js check,
  // test/fixtures/qc-fail-allowed-vectors.json; the Mac's QcFailureBook.check).
  // The board offers the button only in the QC column, but the Job page, a
  // stale card or another device's move reach here too.
  const gate = KhaytQcFailure.check(order);
  if (!gate.allowed) {
    toast(t(qcFailRefusalKey(gate.refusal)), 'warning');
    return;
  }
  const qcCfg = (settings && settings.qc) || {};
  /* WHAT THE PRINTER SAYS IT GOT THROUGH.
   *
   * A print that stopped halfway did not use what it was quoted, and the
   * printer is the only thing that knows how far it got. Pre-filled where a
   * printer measured it, and left EMPTY where none did — offering the estimate
   * as the default for a failure invites a shop to confirm a figure that is
   * certainly too big, and the grams come off the shelf now.
   */
  const measured = measuredWasteFor(order);
  openFormModal({
    title: t('ord.qc_fail'),
    sizeLg: false,
    saveLabel: t('ord.qc_fail'),
    bodyHtml: `
      ${qcInspectorFieldHtml(order.inspector)}
      <label>${escapeHtml(t('waste.failure_type') || 'Failure type')}</label>
      <!-- From the rule's own list. Typed out here, this was the fourth copy of
           the same nine strings, and the one a new failure type would be
           forgotten in: the analytics defect chart reads a key off whatever
           was saved, so a type this offered and the rule did not know would
           have reached a customer-facing report as a raw translation key. -->
      <select id="qcFailType" style="margin-bottom:10px;">
        ${KhaytQcFailure.FAILURE_TYPES.map(k =>
          `<option value="${escapeHtml(k)}"${k === 'other' ? ' selected' : ''}>${escapeHtml(t('waste.ft.' + k))}</option>`
        ).join('')}
      </select>
      <label>${escapeHtml(t('qc.severity') || 'Severity')}</label>
      <!-- Starts on nothing, the same on every app: a failure is never filed
           as major only because the form opened on it. Fail QC waits. -->
      <select id="qcFailSeverity" style="margin-bottom:10px;">
        <option value="" selected>${escapeHtml(t('qc.sev_choose') || 'Choose…')}</option>
        ${KhaytQcFailure.SEVERITIES.map(k =>
          `<option value="${escapeHtml(k)}">${escapeHtml(t('qc.sev.' + k))}</option>`
        ).join('')}
      </select>
      <label>${escapeHtml(t('waste.reason'))}</label>
      <input type="text" id="qcFailReason" placeholder="${escapeHtml(t('waste.reason_ph'))}" style="width:100%;">
      <label style="margin-top:12px;">${escapeHtml(t('waste.weight'))} (g)</label>
      <input type="number" id="qcFailWeight" min="0" step="1" value="${measured ? measured.grams : ''}" placeholder="0">
      ${measured
        ? `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:3px;">${escapeHtml(
            t('qc.weight_measured', { source: measured.source || 'printer' })
            || `Measured by ${measured.source || 'your printer'} — what it got through before it stopped.`)}</div>`
        : `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:3px;">${escapeHtml(
            t('qc.weight_typed')
            || 'Nothing measured this print, so type what it got through. The filament comes off the shelf.')}</div>`}`,
    onMount(modal) {
      focusUnlessMoved(modal, modal.querySelector('#qcFailType'), 40);
      const sev = modal.querySelector('#qcFailSeverity');
      const save = modal.querySelector('.modal-save');
      const gate = () => { if (save) save.disabled = !qcSeverityPicked(sev && sev.value); };
      if (sev) sev.addEventListener('change', gate);
      gate();
    },
    onSave(modal) {
      // Asked again on SAVE, of the book's own copy: the job may have moved,
      // been scrapped or been failed (here or on another device) while the
      // form was open. Refused, nothing is written.
      // Everything below works on THIS copy, not the one the form opened with.
      const order = printLog.find(o => o.id === orderId);
      const again = order ? KhaytQcFailure.check(order) : { allowed: false, refusal: 'gone' };
      if (!again.allowed) {
        toast(t(qcFailRefusalKey(again.refusal)), 'warning');
        return true;
      }
      const failureType = modal.querySelector('#qcFailType').value;
      const severity = modal.querySelector('#qcFailSeverity')?.value || '';
      // Enter in a field submits past the disabled button: held here too.
      if (!qcSeverityPicked(severity)) {
        modal.querySelector('#qcFailSeverity')?.focus();
        return false;
      }
      const reason = modal.querySelector('#qcFailReason').value.trim();
      const weight = Math.max(0, num(modal.querySelector('#qcFailWeight').value, 0));
      const inspector = modal.querySelector('#qcInspector')?.value || null;
      // The rule's cap for this job (the phone's route asks the same): past it, a typo.
      const maxWeight = KhaytQcFailure.maxWeightFor(order);
      if (weight > maxWeight) {
        toast(t('qc.weight_too_much', { max: maxWeight }) || `At most ${maxWeight} g for this job`, 'warning');
        return false;
      }
      if (qcCfg.enabled && qcCfg.requireInspector && !inspector) {
        toast(t('qc.inspector_required') || 'Select an inspector', 'warning');
        return false;
      }
      // QC opt-out requeues the job for a reprint, by the NORMAL status move
      // (lib/order-status.js gate + apply, as the Mac's moveJob(.pending)): the
      // WIP limit, the timers, the history, the activity log and the webhooks.
      // Gated BEFORE the failure is recorded, so a refused move writes nothing.
      if (!qcCfg.enabled) {
        const decision = StatusRules().gate(order, 'pending', { orders: printLog, settings });
        if (!decision.ok) { reportStatusGate(decision, order); return false; }
      }

      recordQcFailure(order, { failureType, severity, reason, weight, inspector });
      if (typeof fireQcWebhook === 'function') fireQcWebhook('qc_failed', order);

      if (!qcCfg.enabled) {
        // No returnMaterial: a job in QC is not finished, so nothing was deducted to give back.
        const out = StatusRules().apply(order, 'pending', { now: Date.now(), inventory, consumables: _consumables() });
        const last = order.statusHistory && order.statusHistory[order.statusHistory.length - 1];
        if (last && last.status === 'pending') last.note = 'QC failed';
        showStatusNotices(out.notices);
        // No Undo: the failure (waste row, shelf) is already written, and an
        // Undo of the move alone would put the job back in QC beside it.
        runStatusEffects(order, out.effects, { toastText: t('ord.qc_failed_requeue') });
        return true;
      }

      // QC enabled: the failed job is terminal (its filament is already booked as
      // waste). Offer Scrap (stop here) or Reprint (spin off a linked new order).
      ReprintRules().markScrapped(order, new Date().toISOString());
      saveAll();
      renderKanban(); renderLogs(); renderAnalytics();
      toast(t('qc.failed_recorded') || 'QC failure recorded', 'warning');
      setTimeout(() => promptScrapOrReprint(order), 0);
      return true;
    }
  });
}

// After an (opt-in) QC fail: keep the order as a scrapped record, or spin off a
// linked reprint. QC-fail defaults to shop-cost (internal defect); the owner can
// flip it to billable when the customer caused it.
function promptScrapOrReprint(order) {
  openFormModal({
    title: t('qc.after_fail_title') || 'Failed job',
    sizeLg: false,
    saveLabel: t('qc.reprint') || 'Reprint',
    bodyHtml: `
      <p style="font-size:var(--fs-body, 13px);color:var(--text-dim);margin-bottom:12px;">${escapeHtml(t('qc.after_fail_hint') || 'Spin off a linked reprint, or scrap this job. The wasted filament is already booked — a reprint is a fresh order.')}</p>
      <label>${escapeHtml(t('qc.reprint_cost') || 'Who pays for the reprint?')}</label>
      <select id="qcReprintCost">
        <option value="shop" selected>${escapeHtml(t('qc.cost_shop') || 'Shop (no charge — our defect)')}</option>
        <option value="billable">${escapeHtml(t('qc.cost_billable') || 'Customer (billable — spec/file change)')}</option>
      </select>`,
    onSave(modal) {
      const costMode = modal.querySelector('#qcReprintCost')?.value === 'billable' ? 'billable' : 'shop';
      createLinkedReprint(order, 'qc_fail', costMode);
      return true;
    }
  });
}

/* ============================================================
   Feature 3 (new batch): Resin post-processing handlers
   ============================================================ */
function resinLogWash(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (!order.resinPost) order.resinPost = {};
  openFormModal({
    title: t('resin.wash'),
    sizeLg: false,
    saveLabel: t('common.save'),
    bodyHtml: `
      <label>${escapeHtml(t('resin.wash_duration'))}</label>
      <input type="number" id="resinWashMins" value="${order.resinPost.washDurationMins || ''}" min="0" step="1" placeholder="15">
      <label style="margin-top:12px;">${escapeHtml(t('resin.wash_volume'))}</label>
      <input type="number" id="resinWashVol" value="${order.resinPost.washIpaVolumeMl || ''}" min="0" step="10" placeholder="500">`,
    onSave(modal) {
      const mins = Math.max(0, num(modal.querySelector('#resinWashMins').value, 0));
      const vol  = Math.max(0, num(modal.querySelector('#resinWashVol').value, 0));
      order.resinPost.washDurationMins = mins || null;
      order.resinPost.washIpaVolumeMl  = vol  || null;
      // Deduct IPA from consumables if tracked
      if (vol > 0) {
        const ipa = consumables.find(c => c.name && /ipa|isopropyl/i.test(c.name));
        if (ipa && (ipa.stock || 0) > 0) {
          ipa.stock = Math.max(0, (ipa.stock || 0) - vol);
        }
      }
      saveAll();
      renderKanban();
      toast(t('resin.wash') + ' ✓', 'success');
      return true;
    }
  });
}

function resinLogCure(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (!order.resinPost) order.resinPost = {};
  openFormModal({
    title: t('resin.cure'),
    sizeLg: false,
    saveLabel: t('common.save'),
    bodyHtml: `
      <label>${escapeHtml(t('resin.cure_duration'))}</label>
      <input type="number" id="resinCureMins" value="${order.resinPost.cureDurationMins || ''}" min="0" step="1" placeholder="3">
      <label style="margin-top:12px;">${escapeHtml(t('resin.cure_power'))}</label>
      <input type="number" id="resinCurePow" value="${order.resinPost.curePowerW || ''}" min="0" step="1" placeholder="60">`,
    onSave(modal) {
      order.resinPost.cureDurationMins = Math.max(0, num(modal.querySelector('#resinCureMins').value, 0)) || null;
      order.resinPost.curePowerW       = Math.max(0, num(modal.querySelector('#resinCurePow').value, 0)) || null;
      saveAll();
      renderKanban();
      toast(t('resin.cure') + ' ✓', 'success');
      return true;
    }
  });
}

function resinCompletePost(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (order.resinPost) order.resinPost.completedAt = new Date().toISOString();
  updateStatus(orderId, 'qc');
}

/**
 * Delete a job — only one that was never invoiced and never paid.
 *
 * ── AN INVOICED JOB IS CANCELLED, NOT DELETED ─────────────────────────────
 *
 * This deleted any job, including one with an invoice number and payments:
 * a hole in the invoice sequence and the only record of the money, gone in
 * two clicks. The rule is `KhaytRecordDelete.canDeleteOrder` now, the same
 * one the Mac app asks, and a refused job is offered "Cancel job" instead —
 * the status path, which keeps its number in the sequence.
 *
 * The delete takes the job and nothing else (`deleteOrders`): its expenses,
 * spool usage rows, waste, time and loyalty entries STAY, unlinked. This used
 * to remove the expenses and usage rows too — raising the P&L's net by costs
 * really paid and erasing a record of filament really used. Undo puts the job
 * back and relinks those rows (`restoreOrders`).
 */
async function deleteLog(id) {
  const R = (typeof KhaytRecordDelete !== 'undefined') ? KhaytRecordDelete : null;
  const order = printLog.find(o => o.id === id);
  if (!order || !R) return;   // index.html loads the rule; without it nothing is deleted
  const verdict = R.canDeleteOrder(order);
  if (!verdict.ok) {
    if (order.status === 'cancelled') {
      toast(t('oe.delete_refused_cancelled', { id }), 'info', 7000);
      return;
    }
    if (verdict.reason === 'carried') {
      // Removing the carry is dated and reversible in the books; deleting the job would not be.
      toast(t('pav.carry_remove_first'), 'warning', 7000);
      return;
    }
    // A job in QC is failed, never cancelled (lib/order-status.js gate, qc_fail_not_cancel):
    // point at the QC column's Fail QC rather than offer a Cancel the gate would refuse.
    if (order.status === 'qc') {
      toast(t('oe.qc_no_cancel', { id }), 'warning', 8000);
      return;
    }
    const cancel = await confirmModal(
      t(verdict.reason === 'paid' ? 'oe.delete_refused_paid' : 'oe.delete_refused_invoiced', { id }),
      { okText: t('oe.cancel_job') },
    );
    if (cancel) updateStatus(id, 'cancelled');
    return;
  }
  const ok = await confirmModal(`${id} — ${t('common.delete')}?`, { danger: true });
  if (!ok) return;
  const kept = await answersBeforeDelete([order]);   // an approval or payment nobody here has seen
  if (kept.size) { saidKept(kept, true); return; }
  const book = { printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger };
  const out = R.deleteOrders(book, [id]);
  if (!out.deleted.length) return;
  ({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = out.book);
  saveAll();
  takeDownDeletedPages(out.deleted.map((d) => d.order));   // a deleted quote must not be approvable
  renderKanban(); renderLogs(); renderAnalytics(); renderPortfolio();
  // Toast with Undo — the job back at the same position, and what went with it.
  toast(t('oe.deleted'), 'success', 5000, {
    undo: () => {
      const pages = unpublishRestored(out.deleted);
      const back = R.restoreOrders({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger }, out.deleted);
      ({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = back);
      saveAll();
      saidUnpublished(pages);
      renderKanban(); renderLogs(); renderAnalytics(); renderPortfolio();
    }
  });
}

/**
 * Handed over.
 *
 * Deliberately does NOT move the status: the Delivered column is built from
 * `status === 'completed' && deliveredAt`, so setting a status here would empty
 * the column this button feeds. That rule is `StatusRules().stageOf` now, and
 * this is `markDelivered` there — one definition, because the Mac app's board
 * was reading `status` alone and filing every handed-over job under Completed.
 */
function markDelivered(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (saidNoPrice(order, 'out', () => markDelivered(orderId))) return;
  const out = StatusRules().markDelivered(order, { now: Date.now() });
  if (!out.ok) return;   // not finished yet; the button is not offered there
  runStatusEffects(order, out.effects, { toastText: t('queue.delivered_toast', { id: order.id }) });
}

/**
 * Out the door, not yet arrived.
 *
 * Like `markDelivered`, this does NOT move the status, and for a bigger reason
 * than the column: a job in the post is finished work, and giving it a status
 * of its own would take it out of every "finished" set in both apps — revenue,
 * the P&L, the VAT return, a customer's lifetime spend. See
 * `lib/order-status.js`, which owns the rule.
 */
function markShipped(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (saidNoPrice(order, 'out', () => markShipped(orderId))) return;
  const out = StatusRules().markShipped(order, { now: Date.now() });
  if (!out.ok) return;   // not finished, or already arrived
  runStatusEffects(order, out.effects, { toastText: t('queue.shipped_toast', { id: order.id }) });
  // A parcel leaving is the event a shop's fulfilment automation listens for.
  // This button never sent it; the Ship dialog did. Same payload, by the bus.
  fireStatusWebhook('order_shipped', order);
}

/* ============================================================
   Assembly production tracking — per-part status, the "Assembled"
   gate, and a per-part reprint. See docs/KHAYT-3.0-BOM-SPEC.md §5.
   ============================================================ */
function openAssemblyModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const A = (typeof KhaytAssembly !== 'undefined') ? KhaytAssembly : null;
  if (!A) { toast(t('asm.unavailable') || 'Assembly tools unavailable', 'error'); return; }
  const parts = Array.isArray(order.parts) ? order.parts : [];
  const statusLabel = (s) => t('asm.st.' + s) || s;

  const rowsHtml = () => parts.map((p, i) => {
    const st = A.partStatusOf(p);
    return `
      <div class="asm-row" data-pi="${i}" style="display:flex;gap:8px;align-items:center;margin-bottom:6px;">
        <span style="flex:1;font-size:var(--fs-body, 13px);">${escapeHtml(p.name || (t('pe.part') || 'Part') + ' ' + (i + 1))}</span>
        <select class="asm-status" style="width:150px;margin:0;">
          ${A.PART_STATUSES.map(s => `<option value="${s}"${st === s ? ' selected' : ''}>${escapeHtml(statusLabel(s))}</option>`).join('')}
        </select>
        ${st === 'qc_fail' ? `<button class="btn ghost small asm-reprint" data-pi="${i}" style="margin:0;" title="${escapeHtml(t('asm.reprint_part') || 'Reprint this part')}" aria-label="${escapeHtml(t('asm.reprint_part') || 'Reprint this part')}">${_ofIco('printer', '🖨')}</button>` : '<span style="width:34px;"></span>'}
      </div>`;
  }).join('');

  const summaryHtml = () => {
    const st = A.deriveAssemblyStatus(order);
    const gate = A.canCompleteAssembly(order);
    const colour = st === 'assembled' ? 'var(--success,#159a6b)' : (st === 'printed' ? 'var(--warning,#d97706)' : 'var(--text-muted)');
    return `<div style="font-size:var(--fs-meta, 12.5px);color:${colour};margin-bottom:10px;"><b>${escapeHtml(t('asm.status') || 'Assembly')}: ${escapeHtml(t('asm.rollup.' + st) || st || '—')}</b>${
      gate.ok ? '' : ` — ${escapeHtml(gate.reason === 'not_assembled' ? (t('asm.gate_tick') || 'tick “Assembled” to finish') : (t('asm.gate_waiting') || 'parts still outstanding'))}`}</div>`;
  };

  openFormModal({
    title: t('asm.title') || 'Assembly',
    sizeLg: false,
    saveLabel: t('common.save'),
    bodyHtml: `
      <div id="asmSummary">${summaryHtml()}</div>
      <div id="asmRows">${rowsHtml()}</div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-weight:400;cursor:pointer;">
        <input type="checkbox" id="asmAssembled" style="width:auto;margin:0;" ${order.assembledAt ? 'checked' : ''}>
        <span>${escapeHtml(t('asm.assembled') || 'Assembled — all parts fitted together')}</span>
      </label>
      <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin-top:8px;">${escapeHtml(t('asm.hint') || 'An assembly can only be completed once every part passes QC and it is marked assembled.')}</p>`,
    onMount(modal) {
      const rows = modal.querySelector('#asmRows');
      const refresh = () => {
        rows.innerHTML = rowsHtml();
        modal.querySelector('#asmSummary').innerHTML = summaryHtml();
      };
      rows.addEventListener('change', (e) => {
        const row = e.target.closest('[data-pi]');
        if (!row || !e.target.classList.contains('asm-status')) return;
        const pi = +row.dataset.pi;
        if (parts[pi]) parts[pi].partStatus = e.target.value;
        refresh();
      });
      rows.addEventListener('click', (e) => {
        const btn = e.target.closest('.asm-reprint');
        if (!btn) return;
        const pi = +btn.dataset.pi;
        reprintSinglePart(order, pi);
      });
      modal.querySelector('#asmAssembled')?.addEventListener('change', (e) => {
        order.assembledAt = e.target.checked ? new Date().toISOString() : null;
        modal.querySelector('#asmSummary').innerHTML = summaryHtml();
      });
    },
    onSave() {
      saveAll();
      renderKanban(); renderLogs();
      toast(t('asm.saved') || 'Assembly updated', 'success');
      return true;
    },
  });
}

// Reprint exactly one failed part of an assembly — the siblings are untouched and the
// order does NOT revert wholesale (spec §7). Reuses the linked-reprint machinery.
function reprintSinglePart(order, partIndex) {
  const part = (order.parts || [])[partIndex];
  if (!part) return;
  const single = { ...order, parts: [{ ...part }] };
  createLinkedReprint(single, 'qc_fail', 'shop');
  toast(t('asm.reprint_queued', { name: part.name || '' }) || 'Part queued for reprint', 'success');
}

/* ============================================================
   Shipping & fulfillment — ship a completed order (manual-first).
   See docs/KHAYT-3.0-SHIPPING-SPEC.md.
   ============================================================ */
// A shipment's fields and how its status moves are `lib/shipment.js`, which the
// Mac's Ship sheet runs too. These two stay as names because other screens
// (and the export below) reach them.
function pushShippingHistory(order, status, source, note) {
  KhaytShipment.pushHistory(order, status, source, new Date().toISOString(), note);
}

// Apply a shipping-status change without regressing, stamp shipped/delivered,
// and record history.
function applyShippingStatus(order, next, source) {
  return KhaytShipment.advance(order, next, source, new Date().toISOString());
}

function openShipModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (saidNoPrice(order, 'out', () => openShipModal(orderId))) return;
  const C = (typeof KhaytCarriers !== 'undefined') ? KhaytCarriers : null;
  if (!C) { toast(t('ship.unavailable') || 'Shipping unavailable', 'error'); return; }
  const carriers = C.configuredCarriers(settings);
  const alreadyShipped = !!order.shippingStatus;
  const lang = (typeof i18n !== 'undefined' && i18n.current === 'ar') ? 'ar' : 'en';
  const carrierLabel = (c) => (c.label && c.label[lang]) || (c.label && c.label.en) || c.id;

  // Address book (reuse client saved addresses if present).
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const addresses = (client && Array.isArray(client.addresses)) ? client.addresses : [];

  const statusOpts = KhaytShipment.MANUAL_STATUSES;

  openFormModal({
    title: alreadyShipped ? (t('ship.manage_title') || 'Shipment') : (t('ship.title') || 'Ship order'),
    sizeLg: false,
    saveLabel: alreadyShipped ? (t('common.save')) : (t('ship.create') || 'Create shipment'),
    bodyHtml: `
      <label>${escapeHtml(t('ship.carrier') || 'Carrier')}</label>
      <select id="shipCarrier" style="margin-bottom:10px;" ${alreadyShipped ? 'disabled' : ''}>
        ${carriers.map(c => `<option value="${escapeHtml(c.id)}"${order.carrier === c.id ? ' selected' : ''}>${escapeHtml(carrierLabel(c))}</option>`).join('')}
      </select>
      <div id="shipServiceRow"></div>
      ${addresses.length ? `
        <label>${escapeHtml(t('ship.address') || 'Delivery address')}</label>
        <select id="shipAddress" style="margin-bottom:8px;">
          <option value="">${escapeHtml(order.deliveryAddress || t('ship.address_none') || '—')}</option>
          ${addressPickOptionsHtml(addresses.filter(a => a && typeof a === 'object'))}
        </select>` : ''}
      <label>${escapeHtml(t('ship.tracking') || 'Tracking number')}</label>
      <input type="text" id="shipTracking" value="${escapeHtml(order.trackingNumber || '')}" placeholder="${escapeHtml(t('ship.tracking_ph') || 'AWB / waybill')}" autocomplete="off">
      ${alreadyShipped ? `
        <label style="margin-top:12px;">${escapeHtml(t('ship.status') || 'Shipping status')}</label>
        <select id="shipStatus">
          ${statusOpts.map(s => `<option value="${s}"${order.shippingStatus === s ? ' selected' : ''}>${escapeHtml(t('ship.st.' + s) || s)}</option>`).join('')}
        </select>` : ''}
      <p id="shipHint" style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin-top:8px;">${escapeHtml(t('ship.hint') || 'Works offline — type a carrier + tracking number by hand, or use a configured carrier API.')}</p>`,
    onMount(modal) {
      const carrierSel = modal.querySelector('#shipCarrier');
      const serviceRow = modal.querySelector('#shipServiceRow');
      const renderServices = () => {
        const c = C.getCarrier(carrierSel.value);
        if (!c || !c.services || !c.services.length) { serviceRow.innerHTML = ''; return; }
        serviceRow.innerHTML = `<label>${escapeHtml(t('ship.service') || 'Service')}</label>
          <select id="shipService" style="margin-bottom:10px;">
            ${c.services.map(s => `<option value="${escapeHtml(s.id)}"${order.shippingService === s.id ? ' selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}
          </select>`;
      };
      renderServices();
      if (carrierSel) carrierSel.addEventListener('change', renderServices);
      const addrSel = modal.querySelector('#shipAddress');
      if (addrSel) addrSel.addEventListener('change', () => { if (addrSel.value) order.deliveryAddress = addrSel.value; });
      focusUnlessMoved(modal, modal.querySelector('#shipTracking'), 40);
    },
    async onSave(modal) {
      // Existing shipment → just apply a manual status update.
      if (alreadyShipped) {
        KhaytShipment.update(order, {
          status: modal.querySelector('#shipStatus')?.value,
          trackingNumber: modal.querySelector('#shipTracking')?.value,
        }, new Date().toISOString());
        saveAll();
        renderKanban(); renderLogs();
        if (typeof republishPortalIfPublished === 'function') republishPortalIfPublished(order.id);
        toast(t('ship.updated') || 'Shipment updated', 'success');
        return true;
      }

      const carrierId = modal.querySelector('#shipCarrier')?.value || 'manual';
      const carrier = C.getCarrier(carrierId);
      const service = modal.querySelector('#shipService')?.value || null;
      let trackingNumber = modal.querySelector('#shipTracking')?.value.trim() || '';
      let labelUrl = null, meta = null, source = 'manual';

      // API path — attempt createShipment; degrade to manual on any failure.
      if (carrierId !== 'manual') {
        const cfg = ((settings.shipping || {})[carrierId]) || {};
        try {
          const r = await carrier.createShipment(order, cfg);
          trackingNumber = r.trackingNumber || trackingNumber;
          labelUrl = r.labelUrl || null;
          meta = r.meta || null;
          source = 'api';
          if (labelUrl) toast(t('ship.label_saved') || 'Label created', 'success');
        } catch (err) {
          // Manual fallback — the modal already has a tracking-number field.
          toast(t('ship.api_fallback') || 'Carrier API unavailable — enter the tracking number manually.', 'warning', 5000);
          if (!trackingNumber) return false; // keep modal open for the user to type one
          source = 'manual';
        }
      }

      const _beforeShip = structuredClone(order);
      KhaytShipment.create(order, { carrier: carrierId, service, trackingNumber, source, labelUrl, meta },
        new Date().toISOString());

      // The payload is lib/webhook-bus.js statusPayload's, so the Mac and both
      // shipping buttons send the same bytes (KhaytShipment.create has just set
      // order.carrier and order.trackingNumber).
      fireStatusWebhook('order_shipped', order);
      saveAll();
      renderKanban(); renderLogs();
      if (typeof republishPortalIfPublished === 'function') republishPortalIfPublished(order.id);
      toast(t('ship.created') || 'Shipment created', 'success');
      // Not a status move, so runStatusEffects never sees it — the Mac's
      // `ship` sends from the same place.
      if (typeof sendOwedCustomerUpdate === 'function') sendOwedCustomerUpdate(order, _beforeShip);
      return true;
    }
  });
}

/* ============================================================
   Payment tracking
   ============================================================ */
function paymentBadge(o) {
  const s = payStatus(o);
  if (typeof KhaytOrderPayment !== 'undefined' && KhaytOrderPayment.storePaidWaits(o)) {
    return `<span class="badge pay-unpaid">${escapeHtml(t(o.storePaidReserved === true ? 'pay.store_reserved' : 'pay.store_unknown'))}</span>`;
  }
  const said = typeof KhaytOrderPayment !== 'undefined' ? KhaytOrderPayment.storeAsksFirst(o) : '';
  return `<span class="badge pay-${s}">${escapeHtml(t(said ? 'pay.store_state_' + said : 'pay.' + s))}</span>`;
}

function openPaymentModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const fullAmount = +order.price || 0;
  const draft = {
    paymentStatus: order.paymentStatus || 'paid',
    paidAmount:    order.paidAmount || fullAmount,
    paymentMethod: order.paymentMethod || 'cash',
    paidAt:        order.paidAt || (typeof KhaytOrderPayment !== 'undefined' && KhaytOrderPayment.storePaidDay
      ? KhaytOrderPayment.storePaidDay(order, { today: localDateStr() }) : localDateStr())
  };
  // In the job's own currency, at its own digits (a dinar's fils, a yen's none).
  const payCode = (typeof KhaytOrderMoney !== 'undefined' && KhaytOrderMoney.orderCurrency)
    ? KhaytOrderMoney.orderCurrency(order, { settings, clients }) : settings.currency;
  const payDigits = typeof KhaytCurrencies !== 'undefined' && KhaytCurrencies.minorDigits && payCode ? KhaytCurrencies.minorDigits(payCode) : 2;
  const payStep = payDigits > 0 ? (1 / Math.pow(10, payDigits)).toFixed(payDigits) : '1';
  const fmtPay = (v) => (typeof fmtMoneyMinor === 'function' ? fmtMoneyMinor(v, payCode) : String(v));
  // A first payment starts at what is owed now, never above it (a credit note or gift card lowers it).
  if (!(+order.paidAmount > 0) && typeof KhaytOrderPayment !== 'undefined' && KhaytOrderPayment.manualCap) {
    draft.paidAmount = Math.min(draft.paidAmount, KhaytOrderPayment.manualCap(order, { settings, clients, orders: printLog }).cap);
  }
  // The box is what the customer paid IN ALL: the job's paid plus what is kept as owed back (every
  // overpaid receipt, the portal's too), so a plain re-save keeps it and only lowering takes it back
  // (lib/order-payment.js recordPayment, the keep-excess rule).
  // Kept money STILL HELD: received above the bill, less what was refunded of it (the box never counts
  // money already handed back, or a save would read the refund as a take-back).
  const keptBack = (typeof KhaytOrderPayment !== 'undefined' && KhaytOrderPayment.overpaidIn)
    ? Math.max(0, KhaytOrderPayment.overpaidIn(order) - (KhaytOrderPayment.overpaidRefunded ? KhaytOrderPayment.overpaidRefunded(order) : 0)) : 0;
  // The part of it this sheet kept itself (`manual:`): only that is taken back by lowering the figure.
  const keptMine = (typeof KhaytOrderPayment !== 'undefined' && KhaytOrderPayment.overpaidReceipts)
    ? KhaytOrderPayment.overpaidReceipts(order).filter((r) => String(r.key || '').startsWith('manual:'))
      .reduce((sum, r) => sum + (+r.amount || 0), 0) : 0;
  // What was HELD when the sheet opened (paid + kept still held): lib reads the save by its
  // change from this (recordPayment `opening`, the delta rule), so an untouched save changes nothing.
  // Added on lib's owedNow grid (lib/order-payment.js manualCap: 10^max(3, digits+1)), never at the display
  // digits: a yen job owing 111.6 is paid in full at 111.6, not rounded up to 112 and asked about (the Mac agrees).
  const payScale = Math.pow(10, Math.max(3, payDigits + 1));
  const toMinor = (v) => Math.round((+v || 0) * payScale);
  // Kept on that grid too, NOT rounded to the display digits (#3289 review MED): paid 211.6 yen + 50 is 261.6.
  // lib rounds it to the unit itself when it reads the change (recordPayment `opening`).
  const opening = toMinor((+order.paidAmount || 0) + keptBack) / payScale;
  if (keptBack > 0) {
    // A first payment's box starts at what is owed now; kept money is added to whatever the box starts at.
    draft.paidAmount = Math.round(((+order.paidAmount > 0 ? +order.paidAmount : draft.paidAmount) + keptBack) * Math.pow(10, payDigits)) / Math.pow(10, payDigits);
  }
  // Where "Correct the total paid" opens: what the customer HAS paid (paid + kept still held), at the display
  // digits; 0 on an unpaid job. A correction starts from the money taken, never from the bill, so an untouched
  // save changes nothing (#3292 follow-up; it used to open at the bill on a first payment and save it as paid).
  // It opens on `opening` itself, on lib's grid, never rounded to the display digits (#3317 review HIGH): paid
  // 133.335 shown as 133.34 saved as a 0.005 change, lib rounded it to a cent, and a payment nobody took was
  // recorded and emailed. Untouched, the box is the opening and the save changes nothing.
  const totalStart = opening;
  // lib's own reading of a save (lib/order-payment.js paymentDelta, the delta rule on the owedNow grid): the
  // change from the opening, what it pays and what is above the bill, under half a unit no change at all. The
  // sheet's Save, its over card and its Paid in full all read a figure through it, so what the sheet allows is
  // exactly what the save writes (#3289 review HIGH; #3304 review: 400.4 yen + 718.3 in full is never "over by 1").
  const halfD = 0.5 / Math.pow(10, payDigits);
  const readSave = (total) => {
    const m = KhaytOrderPayment.manualCap(order, { settings, clients, orders: printLog });
    return KhaytOrderPayment.paymentDelta({ typed: total, opening, paidBefore: m.paidBefore, cap: m.cap, digits: payDigits });
  };
  const libDelta = (total) => readSave(total).delta;

  // THIS PAYMENT (Turki, UI review Dec 13; Figma 284:151; the same on Mac and iPhone): the box is the money
  // taken today, and it opens EMPTY. Save still sends ONE total, opening + this payment added in the
  // currency's minor units, to the same recordPayment, so its delta IS this payment and every rule below
  // (over what is owed, keep, price cut) reads it exactly as before. "Correct the total paid" switches to
  // the old box (mode 'total'), where the figure is the total held and lowering it still works.
  let payMode = 'this';
  draft.thisPayment = null;          // null = empty
  draft.paidAmount = opening;        // an empty box saves nothing new
  // What is owed now, by the rule the save refuses with (lib/order-payment.js manualCap).
  const owedNowFig = () => ((typeof KhaytOrderPayment !== 'undefined' && KhaytOrderPayment.manualCap)
    ? KhaytOrderPayment.manualCap(order, { settings, clients, orders: printLog }).owedNow
    : Math.max(0, fullAmount - (+order.paidAmount || 0) - (+order.giftCardDiscount || 0)));
  // A figure for the box: at the currency's digits when that is exact (850.00), else as it is on the grid (111.6 yen).
  const boxFigure = (v) => { const s = v.toFixed(payDigits); return +s === v ? s : String(v); };
  // NOTHING PAID, NOTHING TYPED (#3317 review MED): correcting the total on a job with nothing paid to a total
  // that is still nothing is no payment. recordPayment(0) on a job with no paidAt or method is not "the same
  // record", so it stamped today, cash and paid-gross and sent payment_received. Save stays off for it.
  const zeroOnZero = () => payMode === 'total' && toMinor(opening) === 0 && toMinor(draft.paidAmount) === 0;
  // The total a payment saves: opening + it, on the grid.
  const totalWith = (v) => (toMinor(opening) + toMinor(v)) / payScale;
  // A payment is something to record only when the save would read it as a change (libDelta, above): 0.005
  // owed in riyals rounds to no change, so Save stays off rather than saying "saved" and writing nothing.
  const validFor = (v) => +v > 0 && libDelta(totalWith(v)) >= halfD;
  const thisValid = () => draft.thisPayment != null && validFor(draft.thisPayment);
  const syncThis = () => {
    draft.paidAmount = thisValid() ? totalWith(draft.thisPayment) : opening;
  };
  // The two live lines under the box: what was paid so far, then what is owed after it (or how far above the bill).
  const liveLines = () => {
    const owed = toMinor(owedNowFig());
    const after = owed - (thisValid() ? toMinor(draft.thisPayment) : 0);
    return {
      soFar: t('pay.paid_so_far', { amount: fmtPay(opening) }),
      after: after >= 0 ? t('pay.owed_after', { amount: fmtPay(after / payScale) }) : t('pay.above_bill_by', { amount: fmtPay(-after / payScale) }),
      above: after < 0,
      owed: owed / payScale,
      canFill: validFor(owed / payScale),   // Paid in full only when filling it saves something
    };
  };

  const methodOptions = ['cash','mada','transfer','stcpay','applepay','visa','other']
    .map(m => `<option value="${m}" ${draft.paymentMethod === m ? 'selected' : ''}>${escapeHtml(t('pay.method.' + m))}</option>`)
    .join('');

  const depositNote = (order.depositAmount || 0) > 0
    ? `<p style="font-size:var(--fs-meta, 12px); color:var(--primary); margin:6px 0 0;">${escapeHtml(t('pay.deposit_on_file', { amt: fmtPrice(order.depositAmount) }))}</p>`
    : '';

  function outstandingAmount() {
    return Math.max(0, fullAmount - (+order.paidAmount || 0) - (+order.giftCardDiscount || 0));
  }

  function paySummaryHtml() {
    const giftCredit = +order.giftCardDiscount || 0;
    const owed = outstandingAmount();
    return `
      ${keptBack > 0 ? `<p class="pay-kept-back" style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:8px 0 0;">${escapeHtml(t('pay.kept_line', { kept: fmtPay(keptBack) }))}</p>` : ''}
      ${giftCredit > 0 ? `<p class="pay-gift-credit" style="font-size:var(--fs-meta, 12px);color:var(--success);margin:8px 0 0;">${escapeHtml(t('pay.gift_card_credit'))}: ${fmtPay(giftCredit)}</p>` : ''}
      ${payMode === 'total' ? `<p class="pay-outstanding" style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:${giftCredit > 0 ? '4' : '8'}px 0 0;">
        ${escapeHtml(t('pay.outstanding'))}: <strong>${fmtPay(owed)}</strong>
      </p>` : ''}`;
  }

  const live0 = liveLines();
  const curLabel = escapeHtml(payCode || currencySymbol());
  const bodyHtml = `
    <div class="inline-pair">
      <div id="_payThisBox">
        <label for="_payThis">${escapeHtml(t('pay.this_payment'))} (${curLabel})</label>
        <div style="display:flex;gap:8px;align-items:center;">
          <input type="number" id="_payThis" data-f="thisPayment" min="0" step="${payStep}" value="" placeholder="${(0).toFixed(payDigits)}" style="flex:1;">
          <button type="button" class="btn small ghost" id="_payInFull"${live0.canFill ? '' : ' disabled'}>${escapeHtml(t('pay.paid_in_full'))}</button>
        </div>
        <p class="pay-so-far" id="_paySoFar" style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:6px 0 0;">${escapeHtml(live0.soFar)}</p>
        <p class="pay-after" id="_payAfter" style="font-size:var(--fs-meta, 12px);font-weight:500;margin:2px 0 0;">${escapeHtml(live0.after)}</p>
        <button type="button" class="btn-link" id="_payCorrect" style="font-size:var(--fs-meta, 12px);margin-top:4px;padding:0;background:none;border:0;color:var(--primary);cursor:pointer;">${escapeHtml(t('pay.correct_total'))}</button>
      </div>
      <div id="_payTotalBox" hidden>
        <label>${escapeHtml(t('pay.total_paid_so_far'))} (${curLabel})</label>
        <input type="number" data-f="paidAmount" min="0" step="${payStep}" value="${opening}">
        <button type="button" class="btn-link" id="_payBackThis" style="font-size:var(--fs-meta, 12px);margin-top:4px;padding:0;background:none;border:0;color:var(--primary);cursor:pointer;">${escapeHtml(t('pay.back_to_this_payment'))}</button>
      </div>
      <div>
        <label>${escapeHtml(t('pay.payment_method'))}</label>
        <select data-f="paymentMethod">${methodOptions}</select>
      </div>
    </div>
    <label>${escapeHtml(t('pay.paid_on'))}</label>
    <input type="date" data-f="paidAt" value="${draft.paidAt}" max="${localDateStr()}">
    <div style="display:flex;gap:8px;align-items:flex-end;margin-top:14px;">
      <div style="flex:1;">
        <label>${escapeHtml(t('giftCardCode'))}</label>
        <input type="text" id="_payGiftCode" placeholder="ABC123" autocomplete="off" style="text-transform:uppercase;">
      </div>
      <button type="button" class="btn small ghost" id="_payApplyGift" style="margin-bottom:1px;">${escapeHtml(t('applyGiftCard'))}</button>
    </div>
    <div id="_payOver" class="pay-over" role="alert" hidden></div>
    <div id="_paySummary">${paySummaryHtml()}</div>
    <p style="font-size:var(--fs-meta, 11.5px); color:var(--text-muted); margin:10px 0 0;">
      ${escapeHtml(jobRef(order))} · ${escapeHtml(order.project)} · ${fmtPay(fullAmount)}
    </p>
    ${depositNote}
  `;

  // The sheet's own reading of the one cap rule (lib/order-payment.js manualCap): over it, the
  // refusal names the figure owed (the bill less credit notes, gift cards and carries) and Save is off.
  function showOver(modal) {
    const box = modal.querySelector('#_payOver');
    const save = modal.querySelector('[data-act="save"]');   // the form modal's Save (renderer/shell.js)
    const P = typeof KhaytOrderPayment !== 'undefined' ? KhaytOrderPayment : null;
    if (!box || !P || !P.manualCap) return;
    const m = P.manualCap(order, { settings, clients, orders: printLog });
    const half = 0.5 / Math.pow(10, payDigits);
    const live = !order.voidedAt && !order.creditedAt;
    // THE SAME DELTA AS THE SAVE (lib/order-payment.js recordPayment `opening`, #3187 review 1): the change
    // from what the sheet opened at, never the figure alone.
    // Read exactly as lib reads it (paymentDelta): the change on the owedNow grid, what the bill takes, the rest.
    const reading = readSave(draft.paidAmount);
    const { delta, toGrid } = reading;
    const mineHeld = Math.min(keptMine, keptBack);   // the sheet's own kept money still held
    // More than the bill takes: new money above it (the keep button) is lib's `extra`, so a bill of 1105.5 yen,
    // or 718.3 owed on an off-unit 400.4, paid in full is never over.
    const rest = reading.extra;
    const over = live && rest >= half;
    // Less than can be taken back (the sheet's own kept money and paid): refused (below_kept).
    const between = live && delta < 0 && -delta > toGrid(mineHeld + m.paidBefore) + half;
    // A take-back that reaches PAID (#3187 review 3): said, with its figure, and confirmed before Save. Typing
    // the bill when the box also holds money kept for the customer lowers what is paid, never silently.
    const lowers = live && !between && delta < 0 ? toGrid(-delta - mineHeld) : 0;
    const confirmLower = lowers >= half && draft.lowerConfirmed !== true;
    // A save that would drop money already paid (a price cut or a carry below what was paid, #3109): said
    // BEFORE Save, by the rule the save refuses with (lib/order-payment.js paidAboveBill), and Save off.
    const cut = live && P.paidAboveBill ? P.paidAboveBill(order, draft.paidAmount, { settings, clients, orders: printLog,
      refuseOverCap: true, overpaidWrites: true, keepExcessAsOwedBack: draft.keepExcess === true }) : null;
    box.hidden = !(over || between || cut || lowers >= half);
    if (cut && !cut.plan) {
      // The price is now below what was paid (item 80, Turki's decision B; Figma 257:151): ASKED, not
      // refused. Nothing changes until the shop picks. Both buttons go through the sheet's own Save.
      box.innerHTML = `<b>${escapeHtml(t('pay.price_below_paid_head', { excess: fmtPay(cut.excess) }))}</b>`
        + `<span>${escapeHtml(t('pay.price_below_paid_sub', { excess: fmtPay(cut.excess) }))}</span>`
        + `<span style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">`
        + `<button type="button" class="btn small" id="_payKeepOwed">${escapeHtml(t('pay.price_below_keep', { excess: fmtPay(cut.excess) }))}</button>`
        + `<button type="button" class="btn small primary" id="_payRefundNow">${escapeHtml(t('pay.price_below_refund', { excess: fmtPay(cut.excess) }))}</button></span>`;
      const pick = (choice) => (e) => {
        modal.querySelectorAll('#_payKeepOwed, #_payRefundNow').forEach((b) => { b.disabled = true; });
        draft.priceCutChoice = choice;
        draft.priceCutExcess = cut.excess;   // the figure asked about: a different one is asked again
        if (save) { save.disabled = false; save.click(); }
      };
      box.querySelector('#_payKeepOwed')?.addEventListener('click', pick('keep'));
      box.querySelector('#_payRefundNow')?.addEventListener('click', pick('refund'));
    } else if (cut) {
      // A payment plan's recorded rows stay a plain refusal: they are records of their own.
      box.innerHTML = `<b>${escapeHtml(t('pay.paid_above_bill_plan',
        { paid: fmtPay(cut.paid), bill: fmtPay(cut.bill), excess: fmtPay(cut.excess) }))}</b>`;
    } else if (over) {
      box.innerHTML = `<b>${escapeHtml(t('pay.over_owed_head', { cap: fmtPay(m.cap) }))}</b>`
        + `<span>${escapeHtml(t('pay.over_owed_sub', { cap: fmtPay(m.cap) }))}</span>`
        // The second way out (Dev Hub, Dec 7; Figma 229:151): record the cap and keep the rest as owed back.
        + `<button type="button" class="btn small" id="_payKeepExcess" style="margin-top:8px;align-self:flex-start;">${escapeHtml(t('pay.keep_excess', { cap: fmtPay(m.cap), rest: fmtPay(rest) }))}</button>`;
      box.querySelector('#_payKeepExcess')?.addEventListener('click', (e) => {
        // Through the sheet's own Save, which allows one save at a time.
        e.currentTarget.disabled = true;
        draft.keepExcess = true;
        if (save) { save.disabled = false; save.click(); }
      });
    } else if (lowers >= half && !between) {
      box.innerHTML = `<b>${escapeHtml(t('pay.lowers_paid', { amount: fmtPay(lowers), kept: fmtPay(toGrid(keptBack - mineHeld)) }))}</b>`
        + (draft.lowerConfirmed === true ? ''
          : `<button type="button" class="btn small" id="_payLowerOk" style="margin-top:8px;align-self:flex-start;">${escapeHtml(t('pay.lowers_paid_confirm', { amount: fmtPay(lowers) }))}</button>`);
      box.querySelector('#_payLowerOk')?.addEventListener('click', () => { draft.lowerConfirmed = true; showOver(modal); });
    } else if (between) {
      box.innerHTML = `<b>${escapeHtml(t('pay.below_kept_head', { kept: fmtPay(keptBack) }))}</b>`
        // Only the sheet's own kept money is taken back by lowering; money that came in online above the
        // bill is refunded or carried from the job page (N5).
        + `<span>${escapeHtml(keptMine > 0
          ? t('pay.below_kept_sub', { total: fmtPay(m.cap + keptBack), cap: fmtPay(m.cap) })
          : t('pay.below_kept_sub_portal', { total: fmtPay(m.cap + keptBack) }))}</span>`;
    }
    // This payment: Save waits for a payment above 0 (empty, 0 or below is nothing to record).
    if (save) save.disabled = over || between || !!cut || confirmLower || (payMode === 'this' && !thisValid());
    if (save && zeroOnZero()) save.disabled = true;   // nothing paid, nothing typed: no payment (above)
  }
  // The live lines under the box, as text (never markup).
  function refreshLive(modal) {
    const l = liveLines();
    const soFar = modal.querySelector('#_paySoFar');
    const after = modal.querySelector('#_payAfter');
    if (soFar) soFar.textContent = l.soFar;
    if (after) { after.textContent = l.after; after.style.color = l.above ? 'var(--danger)' : ''; }
    const full = modal.querySelector('#_payInFull');
    if (full) full.disabled = !l.canFill;
  }
  // ONE key for this sheet: saving it twice keeps the excess once (the lib dedupes on it).
  const sheetKey = 'manual:' + ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

  openFormModal({
    title: t('pay.modal_title'),
    saveLabel: t('pay.mark_paid'),
    sizeLg: false,
    bodyHtml,
    onMount(modal) {
      modal.querySelectorAll('[data-f]').forEach(input => {
        input.addEventListener('input', () => {
          const rawVal = input.type === 'number' ? num(input.value, 0) : input.value;
          if (input.dataset.f === 'thisPayment') {
            // Empty reads as 0: Save is off until a payment above 0 is typed.
            draft.thisPayment = rawVal;
            syncThis();
            draft.keepExcess = false;
            draft.priceCutChoice = null;
            draft.lowerConfirmed = false;
            refreshLive(modal);
            showOver(modal);
          } else if (input.dataset.f === 'paidAmount') {
            // The field is the TOTAL paid. Above what is owed it is never cut in silence (Figma 223:175):
            // the box keeps what was typed, says the figure owed, and Save waits until it is within.
            draft.paidAmount = Math.max(0, rawVal);
            draft.keepExcess = false;   // a new figure is asked about again
            draft.priceCutChoice = null;
            draft.lowerConfirmed = false;   // and a lowering confirmed again
            showOver(modal);
          } else {
            draft[input.dataset.f] = rawVal;
          }
        });
      });
      showOver(modal);
      // Paid in full: the box takes exactly what is owed now (after gift credit, credit notes and carries).
      modal.querySelector('#_payInFull')?.addEventListener('click', () => {
        const owed = toMinor(owedNowFig()) / payScale;
        const box = modal.querySelector('#_payThis');
        if (box) { box.value = boxFigure(owed); box.dispatchEvent(new Event('input')); }
      });
      // Correct the total paid: the old box, the total held, prefilled; lowering a mistaken total still works.
      const setMode = (m) => {
        payMode = m;
        const thisBox = modal.querySelector('#_payThisBox');
        const totalBox = modal.querySelector('#_payTotalBox');
        if (thisBox) thisBox.hidden = m !== 'this';
        if (totalBox) totalBox.hidden = m !== 'total';
        draft.thisPayment = null;
        draft.paidAmount = m === 'total' ? totalStart : opening;
        draft.keepExcess = false;
        draft.priceCutChoice = null;
        draft.lowerConfirmed = false;
        const thisIn = modal.querySelector('#_payThis');
        const totalIn = modal.querySelector('[data-f="paidAmount"]');
        if (thisIn) thisIn.value = '';
        if (totalIn) totalIn.value = boxFigure(totalStart);
        refreshSummary();
        refreshLive(modal);
        showOver(modal);
        (m === 'this' ? thisIn : totalIn)?.focus();
      };
      modal.querySelector('#_payCorrect')?.addEventListener('click', () => setMode('total'));
      modal.querySelector('#_payBackThis')?.addEventListener('click', () => setMode('this'));
      const refreshSummary = () => {
        const el = modal.querySelector('#_paySummary');
        if (el) el.innerHTML = paySummaryHtml();
      };
      modal.querySelector('#_payApplyGift')?.addEventListener('click', () => {
        const code = modal.querySelector('#_payGiftCode')?.value?.trim();
        if (!code) {
          toast(t('giftCardCodeRequired') || 'Enter a code', 'warning');
          return;
        }
        if (typeof applyGiftCard === 'function' && applyGiftCard(orderId, code)) {
          refreshSummary();
          if (payMode === 'this') {
            // A payment above what is now owed comes down to it, as the total box always did.
            const owedNow = toMinor(owedNowFig()) / payScale;
            if (thisValid() && draft.thisPayment > owedNow) {
              draft.thisPayment = owedNow;
              const thisIn = modal.querySelector('#_payThis');
              if (thisIn) thisIn.value = boxFigure(owedNow);
            }
            syncThis();
            refreshLive(modal);
          } else {
            const owed = outstandingAmount();
            if (draft.paidAmount > owed) draft.paidAmount = owed;
            const paidInput = modal.querySelector('[data-f="paidAmount"]');
            if (paidInput) paidInput.value = draft.paidAmount;
          }
          // A gift card lowers what is owed: the refusal and Save are read again against it.
          showOver(modal);
          const codeInput = modal.querySelector('#_payGiftCode');
          if (codeInput) codeInput.value = '';
        }
      });
    },
    async onSave(modal) {
      // The status is DERIVED, by the same rule every report reads it with.
      // This used to work it out inline from gift cards alone, so a payment on
      // an order that had been part-credited was written as partial and read
      // back as paid — by the row underneath it.
      // This payment: nothing typed is nothing to save (Save is off; this holds if it is pressed anyway).
      // A price-cut pick saves the figure as it stands, as it always did.
      if (payMode === 'this' && !thisValid() && draft.priceCutChoice !== 'keep' && draft.priceCutChoice !== 'refund') return false;
      if (zeroOnZero()) return false;   // Save is off; this holds if it is pressed anyway
      const out = PaymentRules().recordPayment(order, {
        amount: draft.paidAmount,
        method: draft.paymentMethod,
        paidAt: draft.paidAt,
        // One key per sheet AND figure: the same figure saved twice keeps once; another figure is its own.
        key: `${sheetKey}:${draft.paidAmount}`,
        opening,
        // Above what is owed it is REFUSED, not quietly cut (Dev Hub, Dec 5): the cap is price + tax,
        // less what a carry covers. The sheet's second button asks to keep the rest as owed back
        // (keepExcessAsOwedBack, Dec 7); this app keeps overpaid money (overpaidWrites).
      }, { today: localDateStr(), settings, clients, orders: printLog, refuseOverCap: true, askOverCap: true,
        keepExcessAsOwedBack: draft.keepExcess === true, overpaidWrites: true });
      if (out.refused === 'below_kept') {
        toast(t('pay.below_kept_head', { kept: fmtPay(out.kept) }), 'error', 12000);
        return false;
      }
      if (out.refused === 'over_owed' || out.refused === 'no_key' || out.refused === 'key_reused') {
        draft.keepExcess = false;
        toast(t('pay.over_owed', { cap: fmtPay(out.cap) }), 'error', 12000);
        showOver(modal);
        return false;
      }
      // The price is now below what was paid (item 80 B): asked, nothing changed. The shop's pick answers
      // it: Keep as owed back, or Refund now (the refund sheet opens with exactly the difference; cancelling
      // it leaves the money owed back).
      if (out.ask === 'paid_above_bill') {
        const choice = draft.priceCutChoice;
        if (choice !== 'keep' && choice !== 'refund') { showOver(modal); return false; }
        const res = PaymentRules().resolvePaidAboveBill(order, {
          amount: draft.paidAmount, method: draft.paymentMethod, paidAt: draft.paidAt, key: `${sheetKey}:${draft.paidAmount}`,
          excess: draft.priceCutExcess,
        }, choice, { today: localDateStr(), settings, clients, orders: printLog, overpaidWrites: true,
          keepExcessAsOwedBack: draft.keepExcess === true });
        if (res.refused) {
          draft.priceCutChoice = null;
          // Each reason in its own words (#3150 review 4); the sheet stays open, asking again where it can.
          const words = {
            paid_above_bill: t('pay.paid_above_bill_plan', { paid: fmtPay(out.paid), bill: fmtPay(out.bill), excess: fmtPay(out.excess) }),
            changed: t('pay.price_below_changed', { excess: fmtPay(res.excess) }),
            below_kept: t('pay.below_kept_head', { kept: fmtPay(res.kept) }),
            would_lose: t('pay.price_below_would_lose'),
          };
          toast(words[res.refused] || t('pay.price_below_changed', { excess: fmtPay(out.excess) }), 'error', 15000);
          showOver(modal);
          return false;
        }
        if (res.repeat) return true;
        runPaymentEffects(order, res.effects);
        toast(t('pay.kept_owed_back', { amount: fmtPay(res.kept) }), 'success', 10000);
        if (res.refund > 0 && typeof openRecordRefund === 'function') setTimeout(() => openRecordRefund(order.id, res.refund), 0);
        return true;
      }
      // Paid more than the job now bills (a price cut, #3109) on a payment plan: refused, nothing changed.
      if (out.refused === 'paid_above_bill') {
        toast(t(out.plan ? 'pay.paid_above_bill_plan' : 'pay.paid_above_bill', { paid: fmtPay(out.paid), bill: fmtPay(out.bill), excess: fmtPay(out.excess) }), 'error', 15000);
        return false;
      }
      if (out.repeat) return true;   // the same save again: nothing changed, nothing to send
      if (out.overpaid > 0) toast(t('pay.kept_owed_back', { amount: fmtPay(out.overpaid) }), 'success', 10000);
      if (out.takenBack > 0) toast(t('pay.taken_back', { amount: fmtPay(out.takenBack) }), 'success', 8000);
      runPaymentEffects(order, out.effects);
      // Refused (below what the job's payment plan recorded): nothing changed,
      // the toast says why, and the dialog stays open to correct the figure.
      return !out.refused;
    }
  });
}

async function clearPayment(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // The Orders Log's green ✓ used to wipe a payment in one click (UI review Dec 13, bug 2). It asks first and
  // says how much, in the job's own currency and digits; Cancel is the default, and declining changes nothing.
  const code = (typeof KhaytOrderMoney !== 'undefined' && KhaytOrderMoney.orderCurrency)
    ? KhaytOrderMoney.orderCurrency(order, { settings, clients }) : settings.currency;
  const paid = +order.paidAmount || 0;
  const job = typeof jobRef === 'function' ? jobRef(order) : order.id;
  const amount = typeof fmtMoneyMinor === 'function' ? fmtMoneyMinor(paid, code) : String(paid);
  const ok = await confirmModal(paid > 0 ? t('pay.clear_q', { amount, job }) : t('pay.clear_q_plain', { job }),
    { okText: t('pay.clear_ok'), danger: true, focusCancel: true, title: t('pay.mark_unpaid') });
  if (!ok) return;
  // The book, so an excess this job kept as owed back is checked against refunds and carries (lib rule).
  runPaymentEffects(order, PaymentRules().clearPayment(order, { today: localDateStr(), settings, clients, orders: printLog }).effects);
}

/** The payment rules, however this file happens to be loaded. */
function PaymentRules() {
  if (PaymentRules.cached) return PaymentRules.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytOrderPayment) {
    PaymentRules.cached = globalThis.KhaytOrderPayment;
    return PaymentRules.cached;
  }
  try { PaymentRules.cached = require('../lib/order-payment.js'); }
  catch (e) { PaymentRules.cached = null; }
  return PaymentRules.cached;
}

/** Perform what a payment asked for, in the order it asked. `auto`: Khayt recorded it itself, as every open computer does. */
function runPaymentEffects(order, effects, { auto = false } = {}) {
  const list = effects || [];
  const files = list.some((e) => e.type === 'number');
  // Filed as a job by this payment: this computer asks for its number. Any other mark is claimed, never just named.
  if (files && !auto && order.pendingNumber && !order.pendingNumberBy && typeof knownComputer === 'function' && knownComputer()) order.pendingNumberBy = knownComputer();
  // In the save that files a store order as a job: a quit before its number still sends the invoice later.
  if (list.some((e) => e.type === 'number') && list.some((e) => e.type === 'accounting') && typeof holdAccounting === 'function') holdAccounting(order);
  for (const [i, e] of list.entries()) {
    switch (e.type) {
      // A paid store order became a job: its invoice number first, then what goes out.
      case 'number':
        return Promise.resolve(typeof ensureNumberOnDisk === 'function' ? ensureNumberOnDisk(order.id, { mine: !auto }) : null)
          .then(() => runPaymentEffects(order, list.slice(i + 1), { auto }));
      case 'save': saveAll(); break;
      case 'render': renderLogs(); renderKanban(); renderAnalytics(); break;
      case 'toast_saved':
        // A part payment doesn't make a store order a job (only the whole does): said here, or it waits unseen.
        if (typeof KhaytOrderNew !== 'undefined' && KhaytOrderNew.awaitingApproval(order) && +order.paidAmount > 0) toast(t('pay.saved_still_quote'), 'info', 9000);
        else toast(t('pay.saved'), 'success');
        break;
      case 'toast_cleared': toast(t('pay.cleared'), 'success'); break;
      case 'toast_refused': toast(t(e.key), 'error'); break;
      case 'webhook':
        fireStatusWebhook(e.event, order);
        break;
      case 'order_webhook': fireOrderWebhook(e.event, order); break;
      case 'email': autoSendEmailNotification(order, e.status); break;
      case 'accounting':
        if (typeof maybePushAccounting === 'function') maybePushAccounting(order);
        break;
      // The customer's portal page shows what is owed (and the cloud matches payments against it):
      // published again, when the job is published (lib/portal-refresh.js requestFor decides).
      case 'republish_portal':
        if (typeof republishPortalIfPublished === 'function') republishPortalIfPublished(order.id);
        break;
      default:
        console.warn('[order-payment] no handler for effect', e.type);
    }
  }
}

/* Builds the extra-lines rows HTML for the order-editor modal */
function renderOeExtraLinesHtml(lines) {
  if (!lines || lines.length === 0) return '';
  return lines.map((line, i) => `
    <div class="extra-line-row" data-oeli="${i}">
      <input type="text" class="oe-el-label" value="${escapeHtml(line.label)}" placeholder="${escapeHtml(t('calc.extra_label_ph'))}" style="flex:1; min-width:0;">
      <input type="number" class="oe-el-amount" value="${line.amount || ''}" min="0" step="0.01" placeholder="0.00" style="width:90px;">
      <button class="btn danger small oe-el-rm" data-oeli="${i}" aria-label="Remove" title="Remove">×</button>
    </div>`).join('');
}

/* ============================================================
   Order editor — notes + print photos
   ============================================================ */
/**
 * Put one of a job's photos on the product it was made from, as a picture of
 * kind `print` — "the real thing", which the web store carries straight after
 * the primary. The Mac's `Shop.useAsProductPhoto`, same shape:
 *
 *   - appended, never made primary (unless the product had no picture at all):
 *     which picture leads a listing is the shop's decision;
 *   - the same photo twice is one picture (`addImage` matches the thumbnail);
 *   - the full file is copied when it is on disk, else the thumbnail is used —
 *     a small real photo beats none;
 *   - the file goes down before the record.
 *
 * Returns 'added' | 'already' | 'failed'.
 */
async function usePrintPhotoAsProductPhoto(productId, photo) {
  const P = window.KhaytProductImages;
  const product = (Array.isArray(products) ? products : []).find((p) => p && p.id === productId);
  if (!P || !product || !photo || !photo.thumb) { toast(t('pe.upload_failed') || 'Could not add the photo', 'error'); return 'failed'; }
  // On a copy: addImage normalises in place, and nothing may change on the
  // record until the file is written.
  const copy = { ...product, images: Array.isArray(product.images) ? product.images.map((i) => ({ ...i })) : product.images };
  const out = P.addImage(copy, { thumbnail: photo.thumb, path: '', kind: 'print', caption: '' });
  if (!out.added) { toast(t('oe.product_photo_already'), 'info'); return 'already'; }
  let full = null;
  if (photo.filename && window.hubAPI?.loadOrderPhoto) {
    try { full = await window.hubAPI.loadOrderPhoto(photo.filename); } catch (_) { full = null; }
  }
  if (typeof full !== 'string' || !full.startsWith('data:image/')) full = photo.thumb;
  try {
    out.image.path = await window.hubAPI.saveProductImage(productId, full, out.image.id);
  } catch (err) {
    console.error('use as product photo:', err);
    toast(t('pe.image_save_failed') || 'The picture could not be saved', 'error');
    return 'failed';
  }
  P.syncView(out.product);
  product.images = out.product.images;
  product.imagePath = out.product.imagePath;
  product.thumbnail = out.product.thumbnail;
  saveAll();
  if (typeof renderCatalog === 'function') renderCatalog();
  toast(t('oe.product_photo_added'), 'success');
  return 'added';
}

/**
 * A due date from the queue: the jobs waiting or printing, at the average
 * print time of the last twenty finished, over the shop's working hours a
 * day; at least tomorrow. The old editor's estimate, shared with the job
 * sheet (renderer/job-sheet.js) so the two suggest the same date.
 */
function suggestDueDate() {
  const queueDepth = printLog.filter(o => o.status === 'pending' || o.status === 'printing').length;
  // settings.workingHours is an object ({mon:8,…}); use the numeric helper
  // (raw object * 60 → NaN → setDate(NaN) → toISOString() RangeError).
  const workingHoursPerDay = Math.max(1, avgDailyWorkingHours());
  const recentMins = printLog.filter(o => KhaytOrderStatus.isFinished(o) && o.printTimeMins != null)
    .slice(-20).map(o => o.printTimeMins).filter(Boolean);
  const avgPrintMins = recentMins.length > 0 ? recentMins.reduce((s, v) => s + v, 0) / recentMins.length : 120;
  const daysNeeded = Math.max(1, Math.ceil((queueDepth * avgPrintMins) / (workingHoursPerDay * 60)));
  const suggested = new Date(); suggested.setDate(suggested.getDate() + daysNeeded);
  return localDateStr(suggested);
}

/**
 * The places a job's price is typed and kept at: its currency's (KWD 3, JPY 0, else 2), as the rule keeps
 * it (lib/order-edit.js pricePlaces, lib/order-payment.js minorDigitsOf). The box stepped in cents, so a
 * KWD price of 1.234 read as invalid there and was saved as 1.23.
 */
function editPricePlaces(order) {
  const Pay = typeof KhaytOrderPayment !== 'undefined' ? KhaytOrderPayment : null;
  const d = Pay && typeof Pay.minorDigitsOf === 'function'
    ? Pay.minorDigitsOf(order, { settings, clients: typeof clients !== 'undefined' ? clients : [] }) : 2;
  return Number.isInteger(d) && d >= 0 && d <= 3 ? d : 2;
}

function openOrderEditor(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // The photos the job held when the editor opened. One that arrives while it
  // is open (the printer's finish snapshot, a paired phone's) is not in the
  // draft, and Save keeps it rather than writing the draft's list over it.
  const photosAtOpen = new Set((order.printPhotos || []).map(p => p && p.filename).filter(Boolean));
  const draft = {
    notes: order.notes || '',
    internalNotes: order.internalNotes || '',
    invoiceNotes: order.invoiceNotes || '',
    tags: (order.tags || []).slice(),
    dueDate: order.dueDate || '',
    priority: !!order.priority,
    priorityLevel: order.priorityLevel || (order.priority ? 'high' : 'normal'),
    discountPct: order.discountPct || 0,
    shippingCost: order.shippingCost || 0,
    extraLines: (order.extraLines || []).map(l => ({ ...l })),
    printPhotos: (order.printPhotos || []).map(p => ({ ...p })),
    attachedFiles: (order.attachedFiles || []).map(f => ({ ...f })),
    courierName: order.courierName || '',
    trackingNumber: order.trackingNumber || '',
    deliveryAddress: order.deliveryAddress || '',
    instalments: (order.instalments || []).map(ins => ({ ...ins })),
    // Carried both ways with the schedule it describes: without this the draft
    // starts undefined and the save writes undefined back, so the additive
    // paidAmount rule would silently never apply.
    instalmentBase: order.instalmentBase,
    operatorId: order.operatorId || '',
    clientId: order.clientId || '',
  };
  const pendingFileDeletes = [];
  // newly-uploaded photos to flush to disk on save (full data URLs)
  const pendingFulls = []; // [{ idx, dataUrl }]
  const pendingDeletes = []; // filenames to delete from disk on save

  // "Use as product photo" is offered only when the job was made from a
  // product that is still in the catalogue (the Mac's canUseAsProductPhoto).
  const photoProduct = order.productId
    ? (Array.isArray(products) ? products : []).find((p) => p && p.id === order.productId) || null
    : null;
  const photosHtml = () => {
    const cells = draft.printPhotos.map((ph, i) => `
      <div class="order-photo-cell" data-pi="${i}">
        <img src="${safeImageSrc(ph.thumb)}" alt="">
        <button class="rm" data-act="rm-photo" data-pi="${i}" aria-label="Remove" title="Remove">×</button>
        ${photoProduct && ph.thumb ? `<button type="button" class="to-product" data-act="photo-to-product" data-pi="${i}" title="${escapeHtml(t('oe.use_as_product_photo'))}" aria-label="${escapeHtml(t('oe.use_as_product_photo'))}">${_ofIco('star', '★', 14)}</button>` : ''}
      </div>`).join('');
    const adder = `<button type="button" class="order-photo-cell add" data-act="add-photo">${escapeHtml(t('oe.add_photo'))}</button>`;
    return cells + adder;
  };

  const bodyHtml = `
    ${/* The quote pay link's line: ready, sent, expired, paid or mismatch
         (renderer/quote-pay-link.js). Nothing when the job has none. */
      typeof payLinkLineHtml === 'function' ? payLinkLineHtml(order) : ''}
    <div style="display:flex; align-items:center; gap:12px; margin-top:0; margin-bottom:8px;">
      <label style="margin:0; font-size:var(--fs-body, 13px); white-space:nowrap;">${escapeHtml(t('oe.priority'))}</label>
      <select data-f="priorityLevel" style="flex:1; max-width:160px;">
        <option value="normal"${draft.priorityLevel === 'normal' ? ' selected' : ''}>${escapeHtml(t('common.none') || 'Normal')}</option>
        <option value="high"${draft.priorityLevel === 'high' ? ' selected' : ''}>${escapeHtml(t('ord.priority_high'))}</option>
        <option value="urgent"${draft.priorityLevel === 'urgent' ? ' selected' : ''}>${escapeHtml(t('ord.priority_urgent'))}</option>
      </select>
    </div>
    ${operators.length > 0 ? `
    <div style="display:flex; align-items:center; gap:12px; margin-bottom:8px;">
      <label style="margin:0; font-size:var(--fs-body, 13px); white-space:nowrap;">${escapeHtml(t('op.assigned'))}</label>
      <select id="oeOperator" style="flex:1; max-width:220px;">
        <option value="">${escapeHtml(t('op.unassigned'))}</option>
        ${operators.filter(o => o.active !== false).map(o => `<option value="${escapeHtml(o.id)}"${draft.operatorId === o.id ? ' selected' : ''}>${escapeHtml(o.name)}${o.role ? ' · ' + escapeHtml(o.role) : ''}</option>`).join('')}
        ${(() => {
          // The job's own operator, when they are no longer offered. Without
          // this the select had no option for them, fell back to Unassigned,
          // and saving the job for any other reason cleared who did it.
          if (!draft.operatorId) return '';
          const cur = operators.find(o => o.id === draft.operatorId);
          if (cur && cur.active !== false) return '';
          const label = cur ? `${cur.name} · ${t('op.inactive')}` : t('op.former');
          return `<option value="${escapeHtml(draft.operatorId)}" selected>${escapeHtml(label)}</option>`;
        })()}
      </select>
    </div>` : ''}
    ${oeCustomerPickerHtml(order, draft.clientId)}
    ${(() => {
      // Feature 3: Material compatibility check
      if (!order.machineId || !order.material) return '';
      const mach = machines.find(m => m.id === order.machineId);
      if (!mach || !mach.compatMaterials || mach.compatMaterials.length === 0) return '';
      const isCompat = mach.compatMaterials.some(m => order.material.toLowerCase().includes(m.toLowerCase()));
      if (isCompat) return '';
      return `<div style="background:rgba(245,166,35,0.12);border:1px solid rgba(245,166,35,0.4);border-radius:var(--r-sm, 6px);padding:8px 12px;font-size:var(--fs-meta, 12.5px);color:var(--warning);margin-bottom:8px;">
        ⚠ ${escapeHtml(shownMaterial(order.material))} ${escapeHtml(t('mach.compat_warn'))} <em>${escapeHtml(mach.name)}</em> (supports: ${escapeHtml(mach.compatMaterials.join(', '))})
      </div>`;
    })()}
    ${/* A non-commercial model, or one whose bought licence ran out, printed
         and invoiced is the one mistake here with a designer on the other end
         of it. Said where the job is edited, as the Mac's OrderInspector does. */
      licenceAtSaleHtml((order.parts || []).map((p) => p && p.printFileId))}
    <label style="margin-top:14px;">${escapeHtml(t('oe.due_date'))}</label>
    <input type="date" data-f="dueDate" value="${escapeHtml(draft.dueDate)}" style="max-width:180px;">
    <small id="oe_due_hint" style="color:var(--text-muted);display:none;margin-top:3px;">${escapeHtml(t('ord.due_suggestion'))}</small>

    <!-- A workshop prints things that are not jobs. Marking one keeps it out of
         the money without pretending it never ran: it still wears the nozzle and
         still occupies the machine. See lib/business-scope.js. -->
    <label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-weight:normal;cursor:pointer;">
      <input type="checkbox" data-f="nonBusiness" ${draft.nonBusiness ? 'checked' : ''} style="width:auto;margin:0;">
      <span>${escapeHtml(t('oe.non_business') || 'Not business — keep out of revenue and reports')}</span>
    </label>
    <small style="color:var(--text-muted);display:block;margin-top:3px;">${escapeHtml(t('oe.non_business_hint') || 'A test, a gift, something for the shop itself. It still counts towards nozzle wear and still occupies the machine.')}</small>

    <div class="inline-pair" style="margin-top:14px;">
      <div>
        <label>${escapeHtml(t('oe.courier'))}</label>
        <input type="text" data-f="courierName" value="${escapeHtml(draft.courierName)}" placeholder="e.g. Aramex, DHL">
      </div>
      <div>
        <label>${escapeHtml(t('oe.tracking_number'))}</label>
        <input type="text" data-f="trackingNumber" value="${escapeHtml(draft.trackingNumber)}" placeholder="…">
      </div>
    </div>
    <div id="oeAddressPick">${oeAddressPickHtml(draft.clientId)}</div>
    <label style="margin-top:10px;">${escapeHtml(t('oe.delivery_address'))}</label>
    <textarea data-f="deliveryAddress" rows="2" style="resize:vertical; min-height:48px;" placeholder="…">${escapeHtml(draft.deliveryAddress)}</textarea>
    ${/* The updates this job's customer was sent, with Meta's delivery report
         on each, and a send button for one still owed (renderer/customer-updates.js). */
      typeof customerUpdatesHtml === 'function' ? customerUpdatesHtml(order) : ''}

    ${(() => {
      // Feature 8 (new 8-pack): Loyalty tier auto-discount
      if (!order.clientId || !settings.loyaltyEnabled) return '';
      const tier = getClientTier(order.clientId);
      if (!tier || !tier.discountPct) return '';
      return `<div style="padding:8px 12px;background:rgba(43,182,115,0.1);border:1px solid rgba(43,182,115,0.3);border-radius:var(--r-sm, 6px);font-size:var(--fs-meta, 12.5px);margin-top:10px;">
        <span class="loyalty-tier-badge tier-${escapeHtml(tier.name.toLowerCase().replace(/\s+/g,''))}">${escapeHtml(tier.name)}</span>
        ${escapeHtml(t('oe.tier_discount') || 'Loyalty discount applied')}: <strong>${tier.discountPct}%</strong>
        <button type="button" id="btnApplyTierDiscount" class="btn small" style="margin-inline-start:8px;">Apply ${tier.discountPct}% discount</button>
      </div>`;
    })()}
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:18px;">
      <div>
        <label style="margin-top:0;">${escapeHtml(t('oe.discount_pct'))} (%)</label>
        <input type="number" data-f="discountPct" value="${draft.discountPct}" min="0" max="100" step="1">
      </div>
      <div>
        <label style="margin-top:0;">${escapeHtml(t('oe.shipping'))} (${escapeHtml(orderCurrencySymbol(order))})</label>
        <input type="number" data-f="shippingCost" value="${draft.shippingCost}" min="0" step="0.01">
      </div>
      <div>
        <label style="margin-top:0;">${escapeHtml(t('pe.price_override'))} (${escapeHtml(orderCurrencySymbol(order))})</label>
        <input type="number" data-f="priceOverride" min="0" step="${1 / Math.pow(10, editPricePlaces(order))}" placeholder="${escapeHtml((+order.price || 0).toFixed(editPricePlaces(order)))}"
               title="${escapeHtml(t('pe.price_override_hint') || '')}">
      </div>
    </div>

    <div style="margin-top:14px;">
      <label style="margin:0; display:flex; align-items:center; justify-content:space-between;">
        <span>${escapeHtml(t('calc.extra_lines'))}</span>
        <button class="btn ghost small" id="oeAddExtraLine" type="button">${escapeHtml(t('calc.add_extra_line'))}</button>
      </label>
      <div id="oeExtraLinesList" style="margin-top:6px;">${renderOeExtraLinesHtml(draft.extraLines)}</div>
    </div>

    <label style="margin-top:18px;">${escapeHtml(t('oe.notes'))}</label>
    <textarea data-f="notes" rows="3" style="resize:vertical; min-height:60px;" placeholder="${escapeHtml(t('oe.notes_ph'))}">${escapeHtml(draft.notes)}</textarea>

    <label style="margin-top:14px;">${escapeHtml(t('oe.internal_notes'))}</label>
    <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:2px 0 5px;">${escapeHtml(t('oe.internal_notes_ph'))}</p>
    <textarea data-f="internalNotes" rows="2" style="resize:vertical; min-height:48px; border-color:var(--border-soft); background:rgba(0,0,0,0.03);" placeholder="${escapeHtml(t('oe.internal_notes_ph'))}">${escapeHtml(draft.internalNotes)}</textarea>

    <label style="margin-top:14px;">${escapeHtml(t('oe.invoice_notes'))}</label>
    <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:2px 0 5px;">${escapeHtml(t('oe.invoice_notes_hint'))}</p>
    <textarea data-f="invoiceNotes" rows="2" style="resize:vertical; min-height:48px;" placeholder="${escapeHtml(t('oe.invoice_notes_ph'))}">${escapeHtml(draft.invoiceNotes)}</textarea>

    <label style="margin-top:14px;">${escapeHtml(t('tag.label'))}</label>
    <input type="text" data-f="tags" value="${escapeHtml(draft.tags.join(', '))}" placeholder="${escapeHtml(t('tag.ph'))}" style="font-size:var(--fs-body, 13px);">
    <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:3px 0 0;">${escapeHtml(t('tag.hint'))}</p>

    <label style="margin-top:18px;">${escapeHtml(t('oe.photos'))}</label>
    <div class="order-photo-strip" id="orderPhotos">${photosHtml()}</div>
    <input type="file" id="orderPhotoInput" accept="image/jpeg,image/png,image/webp" style="display:none;">

    <div style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <label style="margin-top:0; display:flex; align-items:center; justify-content:space-between;">
        <span>${escapeHtml(t('oe.files'))}</span>
        ${window.hubAPI?.pickAndSaveOrderFile ? `<button id="btnAttachFile" class="btn small" type="button">${escapeHtml(t('oe.attach_file'))}</button>` : ''}
      </label>
      <div id="attachedFilesList">${renderAttachedFiles(draft.attachedFiles || [])}</div>
    </div>

    <div style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <label style="margin-top:0; display:flex; align-items:center; justify-content:space-between;">
        <span>${escapeHtml(t('ord.vault_files'))}</span>
        ${window.hubAPI?.pickFile ? `<button id="btnAddVaultFile" class="btn small" type="button">${_ofIcoL('folder', '📁')}${escapeHtml(t('ord.vault_add'))}</button>` : ''}
      </label>
      <div id="vaultFilesList"></div>
      <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:4px;">${escapeHtml(t('ord.status_page_path'))}: userData/status-pages/${escapeHtml(order.id)}.html</div>
    </div>

    ${(() => {
      const hist = order.statusHistory || [];
      if (hist.length === 0) return '';
      const rows = hist.map(h => {
        const d = new Date(h.at);
        const dateStr = d.toLocaleDateString(localeTag(), { day: '2-digit', month: 'short', year: 'numeric' });
        const timeStr = d.toTimeString().slice(0, 5);
        return `<div class="status-timeline-row">
          <span class="badge ${escapeHtml(h.status)}" style="font-size:var(--fs-eyebrow, 10px);">${escapeHtml(t('queue.' + h.status))}</span>
          <span class="st-date">${escapeHtml(dateStr)} ${escapeHtml(timeStr)}</span>
        </div>`;
      }).join('');
      return `<div style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border-soft);">
        <label style="margin-top:0;">${escapeHtml(t('oe.status_history'))}</label>
        <div class="status-timeline">${rows}</div>
      </div>`;
    })()}

    <details style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <summary style="cursor:pointer; font-size:var(--fs-meta, 12.5px); font-weight:600; color:var(--text-dim); user-select:none; padding:2px 0; margin-bottom:10px;">${escapeHtml(t('oe.actual_timestamps'))}</summary>
      <div class="inline-pair">
        <div>
          <label style="margin-top:0;">${escapeHtml(t('oe.printing_started_at'))}</label>
          <input type="datetime-local" id="oePrintingStartedAt" value="${escapeHtml(isoToLocalInput(order.printingStartedAt))}">
        </div>
        <div>
          <label style="margin-top:0;">${escapeHtml(t('oe.completed_at_actual'))}</label>
          <input type="datetime-local" id="oeCompletedAt" value="${escapeHtml(isoToLocalInput(order.completedAt))}">
        </div>
      </div>
    </details>

    <div data-simple-pro="paymentPlans" id="oeInstalmentsBlock" style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
        <label style="margin:0; flex:1; font-size:var(--fs-meta, 12.5px); font-weight:600;">${escapeHtml(t('inst.title'))}</label>
        ${/* The plan is edited in the job page's payment plan dialog now
             (lib/payment-plan.js applyPlan: over-owed, paid rows locked). Here
             it is shown read-only and this editor never writes it (money
             review, Nov 18). */''}
        <button class="btn ghost small" id="oeOpenPlan" type="button">${escapeHtml(t('jp.plan'))}</button>
      </div>
      <div id="oeInstalmentList"></div>
    </div>

    ${(order.parts && order.parts.length > 0) ? `
    <div style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <label style="margin-top:0; font-weight:600;">${escapeHtml(t('ord.parts_colours'))}</label>
      <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:2px 0 8px;">${escapeHtml(t('ord.parts_colours_hint'))}</p>
      <div id="oePartsColourList">
        ${order.parts.map((p, i) => `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">
          <span style="font-size:var(--fs-meta, 12.5px);color:var(--text-dim);min-width:120px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(p.name || ('Part ' + (i+1)))}</span>
          <input type="text" class="oe-part-colour" data-pi="${i}" list="oePartColourDL"
            value="${escapeHtml(p.colour || '')}"
            placeholder="${escapeHtml(t('ord.part_colour'))}"
            style="flex:1;">
        </div>`).join('')}
      </div>
      <datalist id="oePartColourDL">
        ${[...new Set(Object.values(settings.filamentColours || {}).flat())].map(c => `<option value="${escapeHtml(c)}">`).join('')}
      </datalist>
    </div>` : ''}

    ${buildProfitabilityHtml(order)}

    <div class="pro-only" data-simple-pro="proforma" style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
        <label style="margin:0; flex:1; font-size:var(--fs-meta, 12.5px); font-weight:600;">${escapeHtml(t('ord.milestone_invoices'))}${(order.milestoneInvoices && order.milestoneInvoices.length > 0) ? ` <span style="font-size:var(--fs-eyebrow, 11px);color:var(--primary);">(${order.milestoneInvoices.length})</span>` : ''}</label>
        <button class="btn ghost small" id="oeOpenMilestones" type="button" data-act="milestone-invoices" data-id="${escapeHtml(order.id)}">${escapeHtml(t('ord.milestone_manage'))}</button>
      </div>
      ${(order.milestoneInvoices || []).length > 0 ? `
      <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">
        ${order.milestoneInvoices.map(m => `<div style="padding:4px 0; border-bottom:1px solid var(--border-soft);">${escapeHtml(m.label || '')} — ${fmtPrice(m.amount || 0)}${m.paidAt ? ' ✓' : ''}</div>`).join('')}
      </div>` : `<p style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:0;">${escapeHtml(t('ord.no_milestones'))}</p>`}
    </div>

    ${(settings.customFields || []).length > 0 ? `
    <div style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <label style="margin-top:0; font-weight:600;">${escapeHtml(t('set.custom_fields_title'))}</label>
      ${(settings.customFields || []).map(f => `
        <label style="margin-top:10px;">${escapeHtml(f.label)}</label>
        <input type="text" data-cf="${escapeHtml(f.id)}" value="${escapeHtml((order.customData || {})[f.id] || '')}" placeholder="${escapeHtml(f.label)}">
      `).join('')}
    </div>` : ''}

    ${typeof pluginEditorHtml === 'function' ? pluginEditorHtml('order', order) : ''}

    <details style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <summary style="font-size:var(--fs-meta, 12.5px); font-weight:600; cursor:pointer; color:var(--primary);">
        Internal Notes${(order.comments || []).length > 0 ? ` <span style="background:var(--primary);color:#fff;border-radius:var(--r-md, 10px);padding:1px 7px;font-size:var(--fs-eyebrow, 11px);">${(order.comments || []).length}</span>` : ''}
      </summary>
      <div id="orderCommentsSection" style="margin-top:12px;"></div>
    </details>
  `;

  openFormModal({
    title: `${t('oe.title')} — ${escapeHtml(jobRef(order))}`,
    saveLabel: t('common.save'),
    sizeLg: true,
    bodyHtml,
    onMount(modal) {
      modal.querySelector('#oeOpenMilestones')?.addEventListener('click', () => openMilestoneInvoices(order.id));
      // A connector's buttons send the job as it is saved; a reply that fills
      // its fields is written to the job and shown in the open editor.
      if (typeof wirePluginEditor === 'function') wirePluginEditor(modal, 'order', () => ({
        order, customer: customerOfOrder(order),
        write: (rec) => {
          if (rec.plugins) order.plugins = rec.plugins; else delete order.plugins;
          saveAll();
          modal.querySelectorAll('.plg-editor [data-plugin-field]').forEach((inp) => {
            const [id, key] = inp.dataset.pluginField.split('|');
            const v = ((order.plugins || {})[id] || {})[key];
            if (inp.type === 'checkbox') inp.checked = v === true; else inp.value = v === undefined ? '' : String(v);
          });
        },
      }));
      const plSel = modal.querySelector('[data-f="priorityLevel"]');
      if (plSel) plSel.addEventListener('change', (e) => {
        // Both fields, from one answer: a job that is urgent on one screen and
        // ordinary on another is what happens when only one of them moves.
        Object.assign(draft, EditRules().priorityFrom(e.target.value));
      });
      // Feature 3: Auto-suggest due date when field is empty
      requestAnimationFrame(() => {
        const dueDateInput = modal.querySelector('[data-f="dueDate"]');
        if (dueDateInput && !dueDateInput.value) {
          const suggestedStr = suggestDueDate();
          dueDateInput.value = suggestedStr;
          dueDateInput.title = 'Auto-suggested based on current queue';
          draft.dueDate = suggestedStr;
          const hint = modal.querySelector('#oe_due_hint');
          if (hint) hint.style.display = 'block';
        }
      });
      /* A checkbox is `checked`, not `value` — a generic [data-f] handler reads
       * "on" when ticked and never writes anything when unticked, so the flag
       * would set and refuse to clear. */
      const nbEl = modal.querySelector('[data-f="nonBusiness"]');
      if (nbEl) nbEl.addEventListener('change', () => { draft.nonBusiness = nbEl.checked ? true : undefined; });
      modal.querySelector('[data-f="dueDate"]').addEventListener('change', (e) => {
        draft.dueDate = e.target.value;
      });
      modal.querySelector('[data-f="courierName"]').addEventListener('input', (e) => {
        draft.courierName = e.target.value;
      });
      modal.querySelector('[data-f="trackingNumber"]').addEventListener('input', (e) => {
        draft.trackingNumber = e.target.value;
      });
      modal.querySelector('[data-f="deliveryAddress"]')?.addEventListener('input', (e) => {
        draft.deliveryAddress = e.target.value;
      });
      // Feature 4: Address book select
      // Delegated: the select is rebuilt when the Customer picker changes.
      modal.addEventListener('change', (e) => {
        if (!e.target || e.target.id !== 'oeAddressSelect') return;
        const addrField = modal.querySelector('[data-f="deliveryAddress"]');
        if (addrField && e.target.value) {
          addrField.value = e.target.value;
          draft.deliveryAddress = e.target.value;
        }
      });
      // Feature 8 (new 8-pack): Apply loyalty tier discount button
      modal.querySelector('#btnApplyTierDiscount')?.addEventListener('click', () => {
        const tier = getClientTier(order.clientId);
        if (!tier) return;
        const discEl = modal.querySelector('[data-f="discountPct"]');
        if (discEl) {
          discEl.value = tier.discountPct;
          draft.discountPct = +tier.discountPct;
        }
      });

      modal.querySelector('[data-f="discountPct"]').addEventListener('input', (e) => {
        draft.discountPct = Math.min(100, Math.max(0, +e.target.value || 0));
      });
      modal.querySelector('[data-f="shippingCost"]').addEventListener('input', (e) => {
        draft.shippingCost = Math.max(0, +e.target.value || 0);
      });
      modal.querySelector('[data-f="notes"]').addEventListener('input', (e) => {
        draft.notes = e.target.value;
      });
      modal.querySelector('[data-f="internalNotes"]')?.addEventListener('input', (e) => {
        draft.internalNotes = e.target.value;
      });
      modal.querySelector('[data-f="invoiceNotes"]').addEventListener('input', (e) => {
        draft.invoiceNotes = e.target.value;
      });
      modal.querySelector('[data-f="tags"]').addEventListener('input', (e) => {
        draft.tags = parseTags(e.target.value);
      });

      // Operator select
      const opSel = modal.querySelector('#oeOperator');
      if (opSel) opSel.addEventListener('change', (e) => { draft.operatorId = e.target.value; });
      const custSel = modal.querySelector('#oeCustomer');
      if (custSel) custSel.addEventListener('change', (e) => {
        draft.clientId = e.target.value;
        const note = modal.querySelector('#oeCustomerNote');
        if (note) note.innerHTML = oeCustomerNoteHtml(order, draft.clientId);
        // The address book offered is the customer now picked, not the one the job opened with.
        const pickWrap = modal.querySelector('#oeAddressPick');
        if (pickWrap) pickWrap.innerHTML = oeAddressPickHtml(draft.clientId);
      });

      // Vault files (Feature 2)
      const vaultListEl = modal.querySelector('#vaultFilesList');
      async function refreshVaultFiles() {
        if (!vaultListEl || !window.hubAPI?.listVaultFiles) return;
        try {
          const files = await window.hubAPI.listVaultFiles(order.id);
          if (!files || files.length === 0) {
            vaultListEl.innerHTML = `<div style="color:var(--text-muted);font-size:var(--fs-meta, 12px);padding:4px 0;">${escapeHtml(t('ord.vault_empty'))}</div>`;
            return;
          }
          vaultListEl.innerHTML = files.map(f => `
            <div class="vault-file-row">
              <span class="vf-name" title="${escapeHtml(f.filename)}">${escapeHtml(f.filename)}</span>
              <span class="vf-size">${(f.size / 1024).toFixed(1)} KB</span>
              <button class="btn small" data-act-vault="open" data-path="${escapeHtml(f.fullPath)}">${escapeHtml(t('ord.vault_open'))}</button>
              <button class="btn danger small" data-act-vault="del" data-path="${escapeHtml(f.fullPath)}">${escapeHtml(t('ord.vault_delete'))}</button>
            </div>`).join('');
          vaultListEl.querySelectorAll('[data-act-vault="open"]').forEach(btn => {
            btn.addEventListener('click', () => {
              if (window.hubAPI?.openFile) window.hubAPI.openFile(btn.dataset.path);
            });
          });
          vaultListEl.querySelectorAll('[data-act-vault="del"]').forEach(btn => {
            btn.addEventListener('click', async () => {
              if (!window.hubAPI?.deleteVaultFile) return;
              try {
                // Returns false when the unlink actually failed (locked file, permissions).
                const gone = await window.hubAPI.deleteVaultFile(btn.dataset.path);
                if (gone === false) {
                  toast((t('ord.vault_delete_failed') || 'Could not delete that file — it may be open in another program'), 'error', 6000);
                  return;
                }
                refreshVaultFiles();
              } catch (e) {
                toast(t('common.error') + ': ' + (e?.message || 'delete failed'), 'error');
              }
            });
          });
        } catch (e) { console.error('vault list error', e); }
      }
      refreshVaultFiles();
      const addVaultBtn = modal.querySelector('#btnAddVaultFile');
      if (addVaultBtn && window.hubAPI?.pickFile && window.hubAPI?.copyFileToVault) {
        addVaultBtn.addEventListener('click', async () => {
          try {
            const srcPath = await window.hubAPI.pickFile({ filters: [{ name: '3D Files', extensions: ['stl','3mf','obj','step','stp','gcode','zip'] }] });
            if (!srcPath) return;
            // copyFileToVault RETURNS { ok:false, error } when the source is outside the
            // allowed directories — it does not throw. Ignoring that reported success for
            // a file that was never attached, which is routine for this audience: models
            // on a NAS, an external drive, or a customer's USB stick.
            const res = await window.hubAPI.copyFileToVault(srcPath, order.id);
            if (!res || res.ok === false) {
              toast((res && res.error ? res.error : (t('ord.vault_add_failed') || 'Could not attach that file')), 'error', 6000);
              return;
            }
            refreshVaultFiles();
            toast(t('ord.vault_files'), 'success');
          } catch (e) {
            console.error('vault add error', e);
            toast((t('ord.vault_add_failed') || 'Could not attach that file'), 'error', 6000);
          }
        });
      }

      // Extra lines
      const oeExtraListEl = modal.querySelector('#oeExtraLinesList');
      const refreshOeLines = () => {
        if (oeExtraListEl) {
          oeExtraListEl.innerHTML = renderOeExtraLinesHtml(draft.extraLines);
          wireOeLines();
        }
      };
      function wireOeLines() {
        oeExtraListEl.querySelectorAll('.oe-el-label').forEach((inp, i) => {
          inp.addEventListener('input', () => { draft.extraLines[i].label = inp.value; });
        });
        oeExtraListEl.querySelectorAll('.oe-el-amount').forEach((inp, i) => {
          inp.addEventListener('input', () => {
            const line = draft.extraLines[i];
            line.amount = Math.max(0, +inp.value || 0);
            // Typing a figure here overrides a percentage this line was logged
            // with. Keeping `pct` would leave the two disagreeing — the invoice
            // showing one number and any re-quote computing another.
            delete line.pct;
          });
        });
        oeExtraListEl.querySelectorAll('.oe-el-rm').forEach(btn => {
          btn.addEventListener('click', () => { draft.extraLines.splice(+btn.dataset.oeli, 1); refreshOeLines(); });
        });
      }
      wireOeLines();
      modal.querySelector('#oeAddExtraLine').addEventListener('click', () => {
        draft.extraLines.push({ id: uid('EL'), label: '', amount: 0 });
        refreshOeLines();
      });

      // Instalments (Feature 8)
      const instListEl = modal.querySelector('#oeInstalmentList');
      function renderInstalments() {
        if (!instListEl) return;
        if (draft.instalments.length === 0) {
          instListEl.innerHTML = `<div style="color:var(--text-muted); font-size:var(--fs-meta, 12.5px); padding:4px 0;">${escapeHtml(t('inst.unpaid'))}</div>`;
          return;
        }
        // What the paid rows hold (a row collected short holds less than its figure: rowTaken).
        const takenOf = (ins) => (typeof KhaytPaymentPlan !== 'undefined' && KhaytPaymentPlan.rowTaken ? KhaytPaymentPlan.rowTaken(ins) : (+ins.amount || 0));
        const paidTotal = draft.instalments.filter(ins => ins.paid).reduce((s, ins) => s + takenOf(ins), 0);
        const totalAmt  = draft.instalments.reduce((s, ins) => s + (+ins.amount || 0), 0);
        instListEl.innerHTML = `
          <div style="font-size:var(--fs-meta, 11.5px); color:var(--text-muted); margin-bottom:8px;">
            ${escapeHtml(t('inst.progress', { paid: fmtMoney(paidTotal), total: fmtMoney(totalAmt) }))}
          </div>
          ${draft.instalments.map((ins, i) => `
            <div class="instalment-row${ins.paid ? ' paid' : ''}">
              <span class="inst-label">
                <input type="text" class="inst-note-inp" data-ii="${i}" disabled value="${escapeHtml(ins.note || '')}" placeholder="${escapeHtml(t('inst.note'))}" style="width:120px; font-size:var(--fs-meta, 12px); border:1px solid var(--border); background:var(--surface-2); border-radius:var(--r-sm, 4px); padding:2px 6px; color:var(--text);">
                ${ins.dueDate ? `<span class="inst-due">${escapeHtml(ins.dueDate)}</span>` : ''}
              </span>
              <input type="number" class="inst-amt-inp" data-ii="${i}" disabled value="${ins.amount || ''}" min="0" step="0.01" style="width:80px; font-size:var(--fs-meta, 12px); border:1px solid var(--border); background:var(--surface-2); border-radius:var(--r-sm, 4px); padding:2px 6px; color:var(--text);">
              <input type="date" class="inst-due-inp" data-ii="${i}" disabled value="${escapeHtml(ins.dueDate || '')}" style="font-size:var(--fs-eyebrow, 11px); border:1px solid var(--border); background:var(--surface-2); border-radius:var(--r-sm, 4px); padding:2px 4px; color:var(--text);">
              ${/* No "Mark paid" here any more (Dev Hub, Nov 18): it ticked a row and the
                   save rewrote paidAmount with no payment behind it. A row is paid by
                   Record payment in the job page's payment plan (lib/payment-plan.js
                   recordRowPayment). A paid row is shown and locked, never removed. */''}
              ${ins.paid ? `<span class="inst-paid-label">${escapeHtml(ins.recorded === true ? t('inst.paid') : t('ppd.paid_legacy', { date: ins.paidAt || '' }))}</span>` : ''}
            </div>`).join('')}`;
        instListEl.querySelectorAll('.inst-note-inp').forEach(inp => { inp.addEventListener('input', () => { draft.instalments[+inp.dataset.ii].note = inp.value; }); });
        instListEl.querySelectorAll('.inst-amt-inp').forEach(inp => { inp.addEventListener('input', () => { draft.instalments[+inp.dataset.ii].amount = Math.max(0, +inp.value || 0); }); });
        instListEl.querySelectorAll('.inst-due-inp').forEach(inp => { inp.addEventListener('input', () => { draft.instalments[+inp.dataset.ii].dueDate = inp.value; }); });
        instListEl.querySelectorAll('.inst-rm-btn').forEach(btn => {
          btn.addEventListener('click', () => { draft.instalments.splice(+btn.dataset.ii, 1); renderInstalments(); });
        });
      }
      renderInstalments();
      modal.querySelector('#oeOpenPlan')?.addEventListener('click', () => openPaymentPlanDialog(order.id));
      modal.querySelector('#oeAddInstalment')?.addEventListener('click', () => {
        draft.instalments.push({ id: uid('INS'), amount: 0, note: '', dueDate: '', paid: false, paidAt: null });
        renderInstalments();
      });
      // Auto-generate an evenly-split dated plan (unpaid rows — no money moves;
      // collection stays the existing mark-paid flow). Reuses lib/payment-plan.
      modal.querySelector('#oeGenInstalments')?.addEventListener('click', async () => {
        if (typeof KhaytPaymentPlan === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
        // What is LEFT to pay, not the gross price. A job with a deposit already
        // taken produced a schedule that billed the deposit a second time —
        // SAR 3,000 across three payments on a job with SAR 2,000 outstanding —
        // and the customer was asked for money they had handed over.
        const total = orderOwedRaw(order);
        if (total <= 0) {
          toast((+order.price || 0) <= 0
            ? (t('inst.need_price') || 'Set an order price first')
            : (t('inst.nothing_owed') || 'This order is already paid in full'), 'error');
          return;
        }
        if (draft.instalments.length && !(await confirmModal(t('inst.replace_q') || 'Replace the current installments?', { danger: true }))) return;
        // Three payments a month apart, and the month-length clamp that keeps a
        // plan generated on the 31st from skipping February, both live in
        // lib/payment-plan.js — so the macOS app offers the same plan rather
        // than a second copy of this arithmetic.
        // At the job currency's places (a dinar has three, a yen none: #3192 review).
        const places = KhaytPaymentPlan.digitsFor ? KhaytPaymentPlan.digitsFor(order, { settings, clients: typeof clients !== 'undefined' ? clients : [] }) : 2;
        const schedule = KhaytPaymentPlan.monthlyPlan({ owed: total, digits: places });
        draft.instalments = schedule.map((s, i) => ({ id: uid('INS'), amount: s.amount, dueDate: s.dueDate, note: '', paid: false, paidAt: null }));
        // The cash the order ALREADY held when this plan was built. The save path
        // needs it to add instalment payments to the deposit rather than taking
        // the larger of the two — see the paidAmount rule below. Recorded here
        // because only here is it known that the schedule covers the BALANCE.
        draft.instalmentBase = +order.paidAmount || 0;
        renderInstalments();
        toast(t('inst.generated') || 'Generated a 3-payment plan — edit amounts/dates as needed', 'success', 5000);
      });

      // File attachments
      const attachBtn = modal.querySelector('#btnAttachFile');
      const filesListEl = modal.querySelector('#attachedFilesList');
      const refreshFiles = () => { if (filesListEl) filesListEl.innerHTML = renderAttachedFiles(draft.attachedFiles); };
      if (attachBtn) {
        attachBtn.addEventListener('click', async () => {
          try {
            const result = await window.hubAPI.pickAndSaveOrderFile(order.id);
            if (result) {
              draft.attachedFiles.push(result);
              refreshFiles();
            }
          } catch (e) {
            console.error('attach file error', e);
            toast(t('oe.attach_failed') || 'Could not attach file', 'error');
          }
        });
      }
      if (filesListEl) {
        filesListEl.addEventListener('click', (e) => {
          const openBtn = e.target.closest('[data-act="open-file"]');
          const rmBtn   = e.target.closest('[data-act="rm-file"]');
          if (openBtn && window.hubAPI?.openOrderFile) {
            const f = draft.attachedFiles[+openBtn.dataset.fi];
            if (f) window.hubAPI.openOrderFile(f.filename);
          }
          if (rmBtn) {
            const fi = +rmBtn.dataset.fi;
            const removed = draft.attachedFiles[fi];
            if (removed?.filename) pendingFileDeletes.push(removed.filename);
            draft.attachedFiles.splice(fi, 1);
            refreshFiles();
          }
        });
      }

      const grid = modal.querySelector('#orderPhotos');
      const fileInput = modal.querySelector('#orderPhotoInput');

      const refresh = () => { grid.innerHTML = photosHtml(); };

      grid.addEventListener('click', (e) => {
        const add = e.target.closest('[data-act="add-photo"]');
        const rm  = e.target.closest('[data-act="rm-photo"]');
        const toProduct = e.target.closest('[data-act="photo-to-product"]');
        if (toProduct) {
          const ph = draft.printPhotos[+toProduct.dataset.pi];
          if (ph && order.productId) usePrintPhotoAsProductPhoto(order.productId, ph);
          return;
        }
        if (add) fileInput.click();
        if (rm) {
          const i = +rm.dataset.pi;
          const removed = draft.printPhotos[i];
          if (removed?.filename) pendingDeletes.push(removed.filename);
          draft.printPhotos.splice(i, 1);
          // Drop any pending full for this index
          for (let p = pendingFulls.length - 1; p >= 0; p--) {
            if (pendingFulls[p].idx === i) pendingFulls.splice(p, 1);
            else if (pendingFulls[p].idx > i) pendingFulls[p].idx--;
          }
          refresh();
        }
      });

      fileInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) { toast(t('pe.image_too_big'), 'error'); return; }
        try {
          const thumb = await resizeImage(file, 240, 0.85);
          const full  = await resizeImage(file, 1600, 0.88);
          const idx = draft.printPhotos.length;
          // `source`: where the photo came from. 'shop' is added here at the
          // desk; 'printer' is the finish snapshot, 'phone' a paired phone's
          // (lib/lan-server.js). Older photos have none.
          draft.printPhotos.push({ thumb, filename: null, source: 'shop' });
          pendingFulls.push({ idx, dataUrl: full });
          refresh();
        } catch (err) {
          console.error(err);
          toast(t('pe.upload_failed') || 'Photo upload failed', 'error');
        }
      });

      // Round 12 Feature 10: Internal comment thread
      renderOrderComments(orderId);

      // Round 12 Feature 5: Auto-link carrier tracking URL
      const carrierTrackBtn = document.createElement('button');
      carrierTrackBtn.className = 'btn ghost small';
      carrierTrackBtn.type = 'button';
      carrierTrackBtn.title = 'Open tracking page';
      carrierTrackBtn.textContent = 'Track';
      carrierTrackBtn.style.cssText = 'margin-top:6px;';
      const trackRow = modal.querySelector('[data-f="trackingNumber"]')?.parentNode;
      if (trackRow) trackRow.appendChild(carrierTrackBtn);
      carrierTrackBtn.addEventListener('click', () => {
        const url = getCarrierTrackingUrl(draft.courierName, draft.trackingNumber);
        if (url) window.hubAPI?.openExternal?.(url);
        else toast(t('ship.need_courier'), 'warning');
      });
    },
    async onSave() {
      // Feature 6 (new 8-pack): Capacity check — warn if machine queue exceeds due date
      const newDueDate = (document.querySelector('[data-f="dueDate"]'))?.value || draft.dueDate;
      if (newDueDate && order.machineId) {
        const clearDate = estimateMachineQueueClearDate(order.machineId, order.id);
        const due = new Date(newDueDate);
        if (clearDate > due) {
          const clearStr = clearDate.toLocaleDateString(localeTag());
          const ok = await confirmModal(
            t('oe.capacity_warn', { date: clearStr }) ||
              `Machine queue clears on ${clearStr}, which is after the due date. Save anyway?`,
            {
              okText: t('oe.capacity_save_anyway') || 'Save anyway',
              cancelText: t('oe.capacity_change_machine') || 'Change machine',
              danger: false,
            }
          );
          if (!ok) return false;
        }
      }

      // Whose job it is: lib/order-edit.js decides, before anything is written.
      const customerTo = draft.clientId || null;
      const customerMoves = (order.clientId || null) !== customerTo;
      if (customerMoves) {
        const verdict = EditRules().canChangeCustomer(order, customerTo, { clients });
        if (!verdict.ok) {
          toast(oeCustomerReasonText(verdict.reason), 'error', 6000);
          return false;
        }
      }

      // The bill may not drop below what has been paid. A discount raised,
      // shipping or an extra line taken off, or a typed total, used to be
      // settled by CAPPING what was paid (repriceTerms / applyEdit), so the
      // money quietly left the payment record. lib/order-edit.js applyJobEdit
      // (Mac #2470) refuses such an edit; it is asked first, on a copy, and a
      // refusal stops the save with the reason in the sheet (Figma 95:596).
      {
        const typed = String(document.querySelector('[data-f="priceOverride"]')?.value ?? '').trim();
        const next = { discountPct: draft.discountPct, shippingCost: draft.shippingCost, extraLines: draft.extraLines };
        if (typed !== '') next.price = +typed || 0;
        const trial = JSON.parse(JSON.stringify(order));
        const verdict = EditRules().applyJobEdit(trial, next, { now: Date.now(), id: 'dry-run', settings, clients: typeof clients !== 'undefined' ? clients : [] });
        if (!verdict.ok && verdict.reason === 'paid_exceeds_price') {
          const code = KhaytOrderMoney.orderCurrency ? KhaytOrderMoney.orderCurrency(order, { settings, clients }) : settings.currency;
          oeShowRefusal(t('oe.paid_exceeds_price', { paid: fmtMoneyIn(+order.paidAmount || 0, code) }));
          return false;
        }
        if (!verdict.ok && verdict.reason === 'bad_price') { oeShowRefusal(t('oe.price_negative')); return false; }
        oeShowRefusal('');
      }

      // Feature 3: Spool over-commit check
      const ocWarnings = checkSpoolOvercommit(order.parts || [], order.id);
      if (ocWarnings.length > 0) {
        const msgs = ocWarnings.map(w =>
          t('inv.overcommit_confirm', { name: w.spoolName, needed: Math.round(w.needed), available: Math.round(w.available) })
        ).join('\n');
        const ok = await confirmModal(msgs, { danger: false });
        if (!ok) return false;
      }

      // What the job is billed, BEFORE this save: a change republishes the customer's portal page
      // below (it shows what is owed, and the cloud matches payments against it).
      const moneyOf = (o) => JSON.stringify([o.price, o.discountPct, o.shippingCost, o.extraLines || null, o.giftCardDiscount || 0, o.currency || null]);
      const moneyBefore = moneyOf(order);

      // Feature 8: Record edit history before overwriting
      const existingOrder = printLog.find(o => o.id === order.id);
      if (existingOrder) {
        // Which fields are worth recording, and what counts as a change, is
        // lib/order-edit.js's answer — so an edit made anywhere else leaves the
        // same trace as one made here.
        recordOrderEdit(order, EditRules().changesBetween(existingOrder, {
          dueDate: draft.dueDate || null,
          discountPct: draft.discountPct,
          shippingCost: draft.shippingCost,
          priority: draft.priority,
          priorityLevel: draft.priorityLevel,
        }));
      }

      // Persist any pending full images to disk
      for (const { idx, dataUrl } of pendingFulls) {
        if (!draft.printPhotos[idx]) continue;
        try {
          const fname = await window.hubAPI.saveOrderPhoto(order.id, idx + '-' + Date.now().toString(36), dataUrl);
          draft.printPhotos[idx].filename = fname;
        } catch (e) {
          console.error('save order photo failed', e);
          toast(t('pe.save_failed') || 'Could not save photo to disk', 'error');
        }
      }
      // Delete any queued removals
      if (pendingDeletes.length > 0 && window.hubAPI?.deleteOrderPhoto) {
        for (const f of pendingDeletes) {
          try { await window.hubAPI.deleteOrderPhoto(f); } catch (_) {}
        }
      }
      if (typeof readPluginEditor === 'function') {
        const withPlugins = readPluginEditor(document.querySelector('.plg-editor[data-plugin-attach="order"]')?.closest('.modal'), 'order', order);
        if (withPlugins.plugins) order.plugins = withPlugins.plugins; else delete order.plugins;
      }
      order.notes = draft.notes;
      order.internalNotes = draft.internalNotes || undefined;
      order.invoiceNotes = draft.invoiceNotes || undefined;
      order.tags = draft.tags.length > 0 ? draft.tags : undefined;
      order.dueDate = draft.dueDate || null;
      // `true` or gone — never `false`. Every existing order predates this, so
      // an absent key must mean one thing rather than two.
      KhaytBusinessScope.setNonBusiness(order, !!draft.nonBusiness);
      Object.assign(order, EditRules().priorityFrom(
        draft.priorityLevel || (draft.priority ? 'high' : 'normal')));
      order.operatorId = draft.operatorId || undefined;
      if (customerMoves) {
        EditRules().changeCustomer(order, customerTo, { now: Date.now(), id: uid('edit'), clients, settings, nameOf: localName });
      }
      const arrived = (order.printPhotos || []).filter(p => p && p.filename && !photosAtOpen.has(p.filename)
        && !draft.printPhotos.some(d => d && d.filename === p.filename));
      order.printPhotos = [...draft.printPhotos, ...arrived];
      order.attachedFiles = draft.attachedFiles;
      order.courierName = draft.courierName || undefined;
      order.trackingNumber = draft.trackingNumber || undefined;
      order.deliveryAddress = draft.deliveryAddress || undefined;
      // The plan (instalments, instalmentBase) is not written here: it is saved
      // by the payment plan dialog through lib/payment-plan.js applyPlan.
      // Feature 2: Persist actual timestamps
      const psaEl = document.getElementById('oePrintingStartedAt');
      const cmpEl = document.getElementById('oeCompletedAt');
      // Written back only when the shop changed the field: the box shows the
      // stamp in LOCAL time to the minute, and re-reading an untouched box
      // would drop the seconds at best. (It used to show the UTC clock and
      // read it back as local, so every save moved both stamps by the UTC
      // offset — three hours earlier per save in Riyadh.) A blank box keeps
      // what is there.
      if (psaEl && psaEl.value && psaEl.value !== isoToLocalInput(order.printingStartedAt)) {
        const d = new Date(psaEl.value);
        if (!isNaN(d)) order.printingStartedAt = d.toISOString();
      }
      if (cmpEl && cmpEl.value && cmpEl.value !== isoToLocalInput(order.completedAt)) {
        const d = new Date(cmpEl.value);
        if (!isNaN(d)) order.completedAt = d.toISOString();
      }
      // No collectionTotals here any more (money review, Nov 18): nothing in
      // the editor collects a row, so its save must not rewrite paidAmount or
      // paymentStatus. It did, from the rows' flags, on EVERY save of a job
      // with a plan: a payment corrected down came back up on a notes-only
      // save. A row is collected by lib/payment-plan.js recordRowPayment.
      // Delete removed files from disk
      if (pendingFileDeletes.length > 0 && window.hubAPI?.deleteOrderFile) {
        for (const fn of pendingFileDeletes) {
          try { await window.hubAPI.deleteOrderFile(fn); } catch (_) {}
        }
      }
      // Re-price for a new discount, shipping cost or extra charges. The
      // arithmetic — the selling base recovered from the current price, the
      // agreed part amounts the discount never touches, paid capped at what
      // is billed — is lib/order-edit.js `repriceTerms`, which the Mac's
      // order editor runs too. It reads the OLD extra lines off the order, so
      // it runs before they are replaced below.
      const repriced = EditRules().repriceTerms(order, {
        discountPct: draft.discountPct,
        shippingCost: draft.shippingCost,
        extraLines: draft.extraLines,
      }, { settings, clients, orders: printLog });
      // A typed total is the last word, after the arithmetic above. The shared
      // rule writes it, how the price was reached, and what follows for the
      // money — lib/order-edit.js.
      const typedPrice = String(document.querySelector('[data-f="priceOverride"]')?.value ?? '').trim();
      if (typedPrice !== '') {
        // Its effects are the editor's own (save, render, toast) plus a republish, which the
        // editor's save below does for any money change.
        EditRules().applyEdit(order, { price: Math.max(0, +typedPrice || 0) }, { now: Date.now(), id: uid('edit'), settings, clients: typeof clients !== 'undefined' ? clients : [] });
      }
      // Persist extra lines (after price recalculation to use correct prev
      // values). A reprice has already written them with each percentage
      // line resolved at the new price; writing the draft over that put a
      // 10% fee back at its old amount (beta.40 money review).
      if (!repriced) order.extraLines = draft.extraLines.length > 0 ? draft.extraLines.map(l => ({ ...l })) : undefined;
      // Persist custom metadata fields
      const customFields = settings.customFields || [];
      if (customFields.length > 0) {
        const customData = {};
        customFields.forEach(f => {
          const el = document.querySelector(`[data-cf="${f.id}"]`);
          if (el) customData[f.id] = el.value.trim();
        });
        order.customData = Object.keys(customData).some(k => customData[k]) ? customData : undefined;
      }
      // Feature 1: Save part colours from the inline editors
      const colourInputs = document.querySelectorAll('.oe-part-colour');
      colourInputs.forEach(inp => {
        const pi = parseInt(inp.dataset.pi, 10);
        if (order.parts && order.parts[pi] !== undefined) {
          order.parts[pi].colour = inp.value.trim() || undefined;
        }
      });
      saveAll();
      if (moneyOf(order) !== moneyBefore && typeof republishPortalIfPublished === 'function') republishPortalIfPublished(order.id);
      renderLogs(); renderPortfolio(); renderDashboard(); renderAnalytics();
      toast(t('common.save'), 'success');
      return true;
    }
  });
}

/* ── Batch Print Planner ────────────────────────────────── */
function openBatchPlannerModal() {
  const candidates = printLog.filter(o => KhaytOrderStatus.isOpen(o) && !o.voidedAt);
  if (candidates.length === 0) {
    toast(t('batch.no_orders') || 'No pending orders to plan', 'info');
    return;
  }

  const rowsHtml = candidates.map(o => {
    const totalWeight = (o.parts || []).reduce((s, p) => s + (+p.printWeight || 0) * (+p.qty || 1), 0);
    const machine = o.machineId ? (machines || []).find(m => m.id === o.machineId) : null;
    const matNames = [...new Set((o.parts || []).map(p => shownMaterial(p.material)).filter(Boolean))].join(', ');
    return `<label style="display:flex;align-items:flex-start;gap:10px;padding:8px 10px;border-radius:var(--radius-sm);cursor:pointer;border:1px solid transparent;transition:background .1s;" class="batch-row">
      <input type="checkbox" class="batch-cb" data-id="${o.id}" data-time="${+o.printTime || 0}" data-weight="${totalWeight.toFixed(1)}" data-mat="${escapeHtml(matNames)}" style="margin-top:2px;width:auto;flex-shrink:0;">
      <div style="flex:1;">
        <div style="font-weight:600;font-size:var(--fs-body, 13px);">${escapeHtml(o.project || jobRef(o))}</div>
        <div style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);">${escapeHtml(jobRef(o))} · ${o.printTime}h · ${Math.round(totalWeight)}g${matNames ? ' · ' + escapeHtml(matNames) : ''}${machine ? ' · <span style="color:' + safeCssColor(machine.color) + ';">' + escapeHtml(machine.name) + '</span>' : ''}</div>
      </div>
      <span style="font-weight:600;color:var(--success);white-space:nowrap;">${fmtJobPrice(o)}</span>
    </label>`;
  }).join('');

  const bodyHtml = `
    <div style="margin-bottom:10px;display:flex;align-items:center;gap:10px;">
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:var(--fs-body, 13px);">
        <input type="checkbox" id="batchSelectAll" style="width:auto;">
        <span>${escapeHtml(t('batch.select_all') || 'Select all')}</span>
      </label>
    </div>
    <div style="max-height:300px;overflow-y:auto;border:1px solid var(--border);border-radius:var(--radius);padding:4px 0;margin-bottom:14px;">
      ${rowsHtml}
    </div>
    <div id="batchSummary" style="background:var(--bg-elev);border-radius:var(--radius);padding:12px 16px;font-size:var(--fs-body, 13px);min-height:64px;">
      <span style="color:var(--text-muted);">${escapeHtml(t('batch.select_hint') || 'Select orders to see totals')}</span>
    </div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px;">
      <button type="button" id="batchSuggest" class="btn small primary">${escapeHtml(t('batch.suggest') || 'Suggest plates')}</button>
      <label style="font-size:var(--fs-meta, 12px);color:var(--text-muted);display:flex;align-items:center;gap:4px;">${escapeHtml(t('batch.max_hours') || 'Max h/plate')} <input type="number" id="batchMaxHours" min="1" step="1" value="24" style="width:60px;"></label>
      <label style="font-size:var(--fs-meta, 12px);color:var(--text-muted);display:flex;align-items:center;gap:4px;">${escapeHtml(t('batch.max_grams') || 'Max g/plate')} <input type="number" id="batchMaxGrams" min="1" step="50" value="1000" style="width:74px;"></label>
    </div>
    <div id="batchPlates" style="margin-top:12px;"></div>`;

  openFormModal({
    title: t('batch.title') || 'Batch Print Planner',
    saveLabel: t('common.close') || 'Close',
    sizeLg: true,
    bodyHtml,
    onSave() { return true; }
  });

  requestAnimationFrame(() => {
    const allCbs = document.querySelectorAll('.batch-cb');
    const selectAll = document.getElementById('batchSelectAll');
    const summary = document.getElementById('batchSummary');

    function updateSummary() {
      const checked = [...document.querySelectorAll('.batch-cb:checked')];
      if (checked.length === 0) {
        summary.innerHTML = `<span style="color:var(--text-muted);">${escapeHtml(t('batch.select_hint') || 'Select orders to see totals')}</span>`;
        return;
      }
      const totalTime = checked.reduce((s, cb) => s + +cb.dataset.time, 0);
      const totalWeight = checked.reduce((s, cb) => s + +cb.dataset.weight, 0);
      const totalRev = checked.reduce((s, cb) => {
        const o = printLog.find(x => x.id === cb.dataset.id);
        return s + (+o?.price || 0);
      }, 0);
      const matMap = {};
      checked.forEach(cb => {
        if (cb.dataset.mat) cb.dataset.mat.split(',').forEach(m => {
          const name = m.trim();
          if (name) matMap[name] = (matMap[name] || 0) + 1;
        });
      });
      const matHtml = Object.entries(matMap).map(([name, cnt]) => `<span style="background:var(--bg-card);padding:2px 8px;border-radius:var(--r-md, 10px);font-size:var(--fs-eyebrow, 11px);">${escapeHtml(name)} ×${cnt}</span>`).join(' ');
      summary.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:20px;margin-bottom:8px;">
          <div><div style="font-size:var(--fs-figure, 18px);font-weight:700;">${checked.length}</div><div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('batch.orders') || 'Orders')}</div></div>
          <div><div style="font-size:var(--fs-figure, 18px);font-weight:700;">${totalTime.toFixed(1)}h</div><div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('batch.print_time') || 'Print time')}</div></div>
          <div><div style="font-size:var(--fs-figure, 18px);font-weight:700;">${Math.round(totalWeight)}g</div><div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('batch.total_weight') || 'Total weight')}</div></div>
          <div><div style="font-size:var(--fs-figure, 18px);font-weight:700;color:var(--success);">${fmtMoney(totalRev)}</div><div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('batch.revenue') || 'Revenue')}</div></div>
        </div>
        ${matHtml ? `<div style="display:flex;flex-wrap:wrap;gap:4px;">${matHtml}</div>` : ''}`;
    }

    allCbs.forEach(cb => cb.addEventListener('change', updateSummary));
    selectAll?.addEventListener('change', () => {
      allCbs.forEach(cb => { cb.checked = selectAll.checked; });
      updateSummary();
    });

    document.querySelectorAll('.batch-row').forEach(row => {
      row.addEventListener('mouseenter', () => row.style.background = 'var(--bg-elev)');
      row.addEventListener('mouseleave', () => row.style.background = '');
    });

    // Auto-suggest plates: pack the selected orders (or all if none selected)
    // into build batches by material + capacity (lib/plate-nesting.js).
    document.getElementById('batchSuggest')?.addEventListener('click', () => {
      const out = document.getElementById('batchPlates');
      if (typeof KhaytPlateNesting === 'undefined' || !out) return;
      const checked = [...document.querySelectorAll('.batch-cb:checked')];
      const ids = checked.length ? new Set(checked.map(cb => cb.dataset.id)) : null;
      const jobs = candidates.filter(o => !ids || ids.has(o.id)).map(o => ({
        id: o.id, project: o.project || jobRef(o), hours: +o.printTime || 0,
        grams: (o.parts || []).reduce((s, p) => s + (+p.printWeight || 0) * (+p.qty || 1), 0),
        material: [...new Set((o.parts || []).map(p => shownMaterial(p.material)).filter(Boolean))][0] || o.material || '',
      }));
      const maxHours = Math.max(1, num(document.getElementById('batchMaxHours')?.value, 24));
      const maxGrams = Math.max(1, num(document.getElementById('batchMaxGrams')?.value, 1000));
      const { plates } = KhaytPlateNesting.planPlates(jobs, { maxHours, maxGrams });
      if (!plates.length) { out.innerHTML = `<span style="color:var(--text-muted);font-size:var(--fs-meta, 12.5px);">${escapeHtml(t('batch.select_hint') || 'Select orders first')}</span>`; return; }
      out.innerHTML = `<div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-bottom:6px;">${escapeHtml((t('batch.plates_n', { n: plates.length }) || `${plates.length} suggested plate(s)`))}</div>`
        + plates.map((p, i) => `
        <div style="border:1px solid var(--border);border-radius:var(--radius);padding:8px 12px;margin-bottom:8px;${p.oversize ? 'border-color:var(--warning,#d97706);' : ''}">
          <div style="font-size:var(--fs-meta, 12.5px);font-weight:600;margin-bottom:4px;">${escapeHtml(t('batch.plate') || 'Plate')} ${i + 1}${p.material ? ' · ' + escapeHtml(shownMaterial(p.material)) : ''} <span style="color:var(--text-muted);font-weight:400;">· ${p.hours}h · ${p.grams}g${p.oversize ? ' · ⚠ ' + escapeHtml(t('batch.oversize') || 'oversize') : ''}</span></div>
          <div style="font-size:var(--fs-meta, 12px);color:var(--text-soft,#c8ccd2);">${p.jobs.map(j => escapeHtml(j.project)).join(' · ')}</div>
        </div>`).join('');
    });
  });
}

/* ── Order Status Timeline ──────────────────────────────── */
function openOrderTimeline(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;

  const hist = order.statusHistory || [];
  if (hist.length === 0) {
    alert(t('ord.timeline_empty'));
    return;
  }

  const statusColors = {
    quote:     '#6366f1',
    pending:   '#6b7280',
    on_hold:   '#ef4444',
    printing:  '#22c55e',
    post:      '#f59e0b',
    qc:        '#3b82f6',
    completed: '#10b981',
  };

  const now = Date.now();
  const steps = hist.map((entry, i) => {
    const startMs = new Date(entry.at).getTime();
    const endMs   = i + 1 < hist.length ? new Date(hist[i + 1].at).getTime() : now;
    const durMs   = endMs - startMs;
    const durH    = durMs / 3600000;

    let durStr = '';
    if (durH < 1) {
      const mins = Math.round(durMs / 60000);
      durStr = `${mins}m`;
    } else if (durH < 24) {
      durStr = `${durH.toFixed(1)}h`;
    } else {
      const days = Math.floor(durH / 24);
      const remH = Math.round(durH % 24);
      durStr = remH > 0 ? `${days}d ${remH}h` : `${days}d`;
    }

    const isLast = i === hist.length - 1;
    const color = statusColors[entry.status] || '#6b7280';
    const localAt = new Date(entry.at).toLocaleString();
    const statusLabel = t('queue.' + entry.status) || entry.status;

    return { entry, startMs, durStr, color, isLast, localAt, statusLabel };
  });

  const totalMs  = new Date(hist[hist.length - 1].at).getTime() - new Date(hist[0].at).getTime();
  const totalH   = totalMs / 3600000;
  let totalStr   = '';
  if (totalH < 1)       totalStr = `${Math.round(totalMs / 60000)}m`;
  else if (totalH < 24) totalStr = `${totalH.toFixed(1)}h`;
  else { const d = Math.floor(totalH / 24); const h = Math.round(totalH % 24); totalStr = h > 0 ? `${d}d ${h}h` : `${d}d`; }

  const stepsHtml = steps.map((s, i) => `
    <div class="timeline-step${s.isLast ? ' timeline-last' : ''}">
      <div class="timeline-node" style="background:${s.color};box-shadow:0 0 0 3px ${s.color}33;"></div>
      ${i < steps.length - 1 ? '<div class="timeline-line"></div>' : ''}
      <div class="timeline-content">
        <span class="timeline-status" style="color:${s.color};">${escapeHtml(s.statusLabel)}</span>
        <span class="timeline-time">${escapeHtml(s.localAt)}</span>
        ${!s.isLast ? `<span class="timeline-dur">${_ofIcoL('clock', '⏱', 12)}${escapeHtml(s.durStr)}</span>` : '<span class="timeline-dur" style="color:var(--text-muted);font-style:italic;">(current)</span>'}
      </div>
    </div>`).join('');

  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const clientName = (client ? localName(client) : '') || (order.client || '');

  const overlay = appendStackedModal(`
    <div class="modal modal-form" style="max-width:480px;width:100%;">
      <div class="modal-header">
        <h3 id="modalTitle" style="margin:0;font-size:var(--fs-head, 15px);">${escapeHtml(t('ord.timeline_title'))} — ${escapeHtml(order.project || jobRef(order))}</h3>
        <button class="btn ghost small" data-act="cancel" aria-label="Close" title="Close">×</button>
      </div>
      <div class="modal-body" style="max-height:70vh;overflow-y:auto;">
        <div style="margin-bottom:12px;font-size:var(--fs-meta, 12.5px);color:var(--text-muted);">
          ${clientName ? `${_ofIcoL('user', '👤', 12)}${escapeHtml(clientName)} · ` : ''}
          ${escapeHtml(jobRef(order))} · ${escapeHtml(t('ord.timeline_total'))}: <strong>${escapeHtml(totalStr)}</strong>
        </div>
        <div class="timeline-wrap">${stepsHtml}</div>
      </div>
      <div class="modal-footer">
        <button class="btn ghost" data-act="cancel">${escapeHtml(t('common.close') || 'Close')}</button>
      </div>
    </div>`, { zIndex: 10040 });
  if (!overlay) return;
  const closeTimeline = () => {
    document.removeEventListener('keydown', tlEscHandler);
    const idx = _escHandlerStack.indexOf(tlEscHandler);
    if (idx !== -1) _escHandlerStack.splice(idx, 1);
    overlay.remove();
  };
  const tlEscHandler = (e) => { if (e.key === 'Escape') closeTimeline(); };
  _escHandlerStack.push(tlEscHandler);
  document.addEventListener('keydown', tlEscHandler);
  overlay.querySelectorAll('[data-act="cancel"]').forEach(b => b.addEventListener('click', closeTimeline));
  overlay.addEventListener('click', e => { if (e.target === overlay) closeTimeline(); });
}

/* ============================================================
   Duplicate an order — clone into the build cart
   ============================================================ */
function duplicateOrder(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // WHAT A COPY IS lives in lib/record-duplicate.js jobInput — the one a
  // paired phone's "Duplicate job" is saved by (POST /api/orders/:id/duplicate)
  // and the Mac's ⌘D: back in the shop's currency, parts costed again as LINE
  // totals each by its own once-cost mark (a hand part keeps its labour,
  // #2599), the order's once-costs carried, and a customer the book no longer
  // has dropped — the cart pointed at a deleted customer and looked linked.
  const input = KhaytRecordDuplicate.jobInput(order, { settings, inventory, consumables, clients, rates: newJobPresetRow() });
  // A copy is priced again. With no parts there is nothing to price: the cart
  // is left as it was. Parts with no cost of their own come into the cart
  // MARKED (`uncosted`): the cart names them and gives no price until they have
  // a weight or a print time, or a price is typed (build.js uncostedInCart).
  // A finished job cannot be edited, so its copy is the only place for them.
  const refused = KhaytRecordDuplicate.refusal(order, input);
  if (refused && refused.reason === 'no_rate') { toast(t('calc.copy_no_rate', { currency: refused.currency }), 'error', 9000); return; }
  if (refused && !refused.parts) { toast(t('oe.dup_nothing'), 'error', 9000); return; }
  if (refused) {
    // With the shop's rates where the part names none, for the form to cost it by.
    input.parts = KhaytRecordDuplicate.markUncosted(order, input)
      .map((p) => (p.uncosted ? KhaytPrintRates.withRates(p, { settings, preset: newJobPresetRow() }) : p));
  }
  const editBtn = $('#btnAddPart');
  if (editBtn && editBtn.dataset) delete editBtn.dataset.editingUncosted; // a part of the job copied before
  const once = { labourCost: +input.labourCost || 0, packagingCost: +input.packagingCost || 0 };
  if (typeof currentFixedCosts !== 'undefined') currentFixedCosts = (once.labourCost > 0 || once.packagingCost > 0)
    ? { ...once, groups: { JOB: { ...once } } }
    : { labourCost: 0, packagingCost: 0 };
  // The cart's own part ids; `onceGroup: 'JOB'` ties a part to the once-costs
  // (build.js syncFixedCosts), and is stripped again at Save.
  currentBuild = input.parts.map(p => ({ ...p, id: uid('PRT') }));
  currentBuildFromProductId = input.productId || null;
  currentClientId = input.clientId || null;
  currentExtraLines = (input.extraLines || []).map(l => ({ ...l }));
  // Everything the copy is priced by, so Save prices what the phone's copy is
  // priced at (Fable on #3373, M1: the cart's stale components priced a copy
  // at 4.86 that the route made 15.66). A reprint leaves, as does any figure
  // typed for the original: a copy is priced by the shop's rules.
  currentComponents = (input.components || []).map(c => ({ ...c }));
  currentAssemblyQty = input.assemblyQty > 0 ? input.assemblyQty : 1;
  pendingReprintMeta = null;
  pendingCopyCarry = { partIds: currentBuild.map(p => p.id), notes: input.notes || '', internalNotes: input.internalNotes || '', invoiceNotes: input.invoiceNotes || '' };
  if ($('#margin'))         $('#margin').value         = String(input.margin);
  if ($('#priceOverride'))  $('#priceOverride').value  = '';
  if ($('#priceRoundStep')) $('#priceRoundStep').value = '0';
  if ($('#depositAmount'))  $('#depositAmount').value  = '0';
  if ($('#calcRushFee'))    $('#calcRushFee').checked  = false;
  if ($('#discountPct'))   $('#discountPct').value   = String(input.discountPct   || 0);
  if ($('#shippingCost'))  $('#shippingCost').value  = String(input.shippingCost  || 0);
  if ($('#calcClientRef')) $('#calcClientRef').value = order.clientRef || '';
  // Pre-fill client field with the order's client display name
  $('#clientInput').value = order.project || '';
  switchTab('calculator-tab');
  renderBuild();
  renderExtraLines();
  updateGrandTotal(); // populates #calcCurrency options
  if ($('#calcCurrency')) $('#calcCurrency').value = order.currency || '';
  if (refused) toast(t('calc.no_part_cost', { parts: refused.parts.join(', ') }), 'warning', 9000);
  else if (saidLabourOnly()) return;
  else toast(t('oe.duplicated'), 'success');
}

/** A copy at the cost of labour alone, as its original was sold: priced the same way, and said (Dev Hub, Dec 24). */
function saidLabourOnly() {
  const parts = KhaytPartFromPrintFile.labourOnlyParts({ parts: currentBuild });
  if (parts.length) toast(t('js.labour_only', { parts: parts.join(', ') }), 'warning', 9000);
  return parts.length > 0;
}

// Load an order's parts into the calculator as a NEW order, remembering the
// linkage (reprintOf/reason/cost/chain) so logPrint stamps it on save. The
// reprint is a fresh order — it deducts its own filament when it passes QC; the
// original's material accounting is never touched.
function createLinkedReprint(original, reason, costMode) {
  if (!original) return;
  // A job billed in another currency carries its figures in that currency;
  // the calculator reads the shop's (lib/order-new.js inShopCurrency).
  const inShop = NewOrderRules() ? NewOrderRules().inShopCurrency(original, settings)
    : { shippingCost: original.shippingCost, extraLines: original.extraLines || [], parts: original.parts || [] };
  // Its shipping, lines or agreed price are in a currency nobody has a rate for (lib/reprint.js refusal).
  if (inShop.noRate && costMode !== 'shop') { toast(t('calc.copy_no_rate', { currency: inShop.noRate }), 'error', 9000); return; }
  const shop = inShop.noRate ? KhaytReprint.withoutUnrated(inShop) : inShop;
  // A once-labour job (labourCost / packagingCost at the order level) keeps
  // them there: its parts are costed without labour and packaging, which would
  // otherwise come back in every part.
  const srcJob = original;
  const onceJob = +srcJob.labourCost > 0 || +srcJob.packagingCost > 0;
  if (typeof currentFixedCosts !== 'undefined') currentFixedCosts = onceJob
    ? { labourCost: +srcJob.labourCost || 0, packagingCost: +srcJob.packagingCost || 0, groups: { JOB: { labourCost: +srcJob.labourCost || 0, packagingCost: +srcJob.packagingCost || 0 } } }
    : { labourCost: 0, packagingCost: 0 };
  const costed = (shop.parts || []).filter(p => p && typeof p === 'object' && !Array.isArray(p)).map(p => {
    const copy = { ...KhaytPrintRates.forCopy(p, { settings, inventory, preset: newJobPresetRow() }), id: uid('PRT') };   // as lib/reprint.js input
    // baseCost is a LINE total (unit cost x qty), matching what the calculator stores
    // when the part is first added. Using the per-unit cost here re-quoted a duplicated
    // or reprinted order at 1/qty of its real cost while still printing every unit.
    copy.baseCost = onceJob ? partTotalCost(copy, undefined, { labour: false, packaging: false }) : partTotalCost(copy);
    // The source job's once-costs leave with its parts (build.js syncFixedCosts).
    if (onceJob) { copy.orderLevelCosts = true; copy.onceGroup = 'JOB'; }
    return copy;
  });
  // A part with nothing to cost it from is named and marked, as Duplicate does
  // (lib/reprint.js input has the same rule for a reprint made without this
  // window). A billable one has no price until it has its figures, or a price
  // is typed; one the shop pays for is saved as it is (logPrintOnce).
  const refused = KhaytPartFromPrintFile.copyRefusal(original, costed);
  const uncosted = (refused && refused.parts) || [];
  currentBuild = KhaytPartFromPrintFile.copyMarked(original, costed)
    .map(p => (p.uncosted ? KhaytPrintRates.withRates(p, { settings, preset: newJobPresetRow() }) : p));
  const editBtn = $('#btnAddPart');
  if (editBtn && editBtn.dataset) delete editBtn.dataset.editingUncosted; // a part of the job copied before
  currentBuildFromProductId = original.productId || null;
  currentClientId = original.clientId || null;
  currentExtraLines = (shop.extraLines || []).map(l => ({ ...l }));
  if ($('#priceOverride')) $('#priceOverride').value = ''; // typed for the job before
  pendingReprintMeta = {
    of: original.id,
    reason: reason || 'manual',
    cost: costMode || 'billable',
    chain: original.reprintChain || original.id,
    partIds: currentBuild.map(p => p.id),
  };
  switchTab('calculator-tab');
  if ($('#clientInput')) $('#clientInput').value = original.project || '';
  if ($('#discountPct')) $('#discountPct').value = String(original.discountPct || 0);
  if ($('#shippingCost')) $('#shippingCost').value = String(shop.shippingCost || 0);
  renderBuild();
  renderExtraLines();
  updateGrandTotal(); // populates #calcCurrency options
  if ($('#calcCurrency')) $('#calcCurrency').value = original.currency || '';
  const msg = reason === 'rma' ? (t('qc.rma_reprint_toast') || 'RMA reprint loaded — review and save')
    : (t('oe.reprint_toast') || 'Reprint loaded — review and save');
  if (uncosted.length && pendingReprintMeta.cost !== 'shop') toast(t('calc.no_part_cost', { parts: uncosted.join(', ') }), 'warning', 9000);
  else if (pendingReprintMeta.cost === 'shop' || !saidLabourOnly()) toast(msg, 'success');
}

function reprintOrder(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // Manual reprint: billable by default (owner adjusts the price in the calculator).
  createLinkedReprint(order, 'manual', 'billable');
}

/* ============================================================
   RMA / warranty — customer-reported defect on a delivered order
   ============================================================ */
function openRmaModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const qcCfg = (settings && settings.qc) || {};
  const within = computeWithinWarranty(order.deliveredAt, qcCfg.warrantyDays, Date.now());
  const warnStyle = within ? 'color:var(--success,#159a6b);' : 'color:var(--danger,#c23b42);';
  const warnTxt = within ? (t('qc.within_warranty') || 'Within warranty') : (t('qc.out_of_warranty') || 'Outside warranty');
  openFormModal({
    title: t('qc.rma_title') || 'Open RMA',
    sizeLg: false,
    saveLabel: t('common.save'),
    bodyHtml: `
      <p style="font-size:var(--fs-meta, 12.5px);margin-bottom:10px;${warnStyle}"><strong>${escapeHtml(warnTxt)}</strong>${order.deliveredAt ? ' · ' + escapeHtml(t('ord.delivered') || 'Delivered') + ' ' + escapeHtml(new Date(order.deliveredAt).toLocaleDateString(localeTag())) : ''}</p>
      <label>${escapeHtml(t('qc.rma_reason') || 'Reported problem')}</label>
      <input type="text" id="rmaReason" style="width:100%;margin-bottom:10px;" placeholder="${escapeHtml(t('qc.rma_reason_ph') || 'e.g. layer split after a week')}">
      <label>${escapeHtml(t('qc.rma_resolution') || 'Resolution')}</label>
      <select id="rmaResolution" style="margin-bottom:10px;">
        <option value="reprint" selected>${escapeHtml(t('qc.res_reprint') || 'Reprint (replacement)')}</option>
        <option value="refund">${escapeHtml(t('qc.res_refund') || 'Refund')}</option>
        <option value="declined">${escapeHtml(t('qc.res_declined') || 'Declined')}</option>
      </select>
      <label style="display:flex;align-items:center;gap:8px;font-weight:normal;">
        <input type="checkbox" id="rmaWithin" ${within ? 'checked' : ''} style="width:auto;"> ${escapeHtml(t('qc.within_warranty') || 'Within warranty')}
      </label>`,
    onMount(modal) { focusUnlessMoved(modal, modal.querySelector('#rmaReason'), 40); },
    onSave(modal) {
      const reason = modal.querySelector('#rmaReason').value.trim();
      const resolution = modal.querySelector('#rmaResolution').value;
      const withinWarranty = !!modal.querySelector('#rmaWithin')?.checked;
      // The record is lib/reprint.js `openRma`, which the Mac writes with too.
      ReprintRules().openRma(order, {
        reason, resolution, withinWarranty,
        reportedBy: (settings && settings.activeOperatorId) || null,
        now: new Date().toISOString(),
      });
      saveAll();
      renderKanban(); renderLogs();
      if (typeof fireQcWebhook === 'function') fireQcWebhook('rma_opened', order);
      toast(t('qc.rma_opened') || 'RMA opened', 'info');
      if (resolution === 'reprint') {
        // Within warranty → shop eats it (no charge); outside → billable by default.
        setTimeout(() => createLinkedReprint(order, 'rma', withinWarranty ? 'shop' : 'billable'), 0);
      }
      // A refund is money going back, and the document for that is a credit
      // note: the Mac opens one right after (lib/invoice-reversal.js), and so
      // does this — its modal says so when there is nothing left to credit.
      if (resolution === 'refund' && typeof openCreditNoteModal === 'function') {
        setTimeout(() => openCreditNoteModal(order.id), 0);
      }
      return true;
    }
  });
}

/* ============================================================
   Order Print Label
   ============================================================ */
async function generateOrderLabel(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;

  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const clientName = client ? localName(client) : (order.client || '');
  const machine = order.machineId ? machines.find(m => m.id === order.machineId) : null;
  const shopName = shopField('biz') || 'Khayt';
  const accentColor = safeCssColor(settings.invAccentColor, '#5E2E14');

  // QR code — encode the order ID
  let qrSvg = '';
  if (window.hubAPI?.generateQR) {
    try { qrSvg = await window.hubAPI.generateQR(order.id, { width: 80, margin: 0 }); }
    catch(e) { /* graceful fallback — no QR */ }
  }

  const totalParts = (order.parts || []).length;
  const totalWeight = (order.parts || []).reduce((s, p) => s + (+p.printWeight || 0), 0);
  const weightStr = totalWeight > 0 ? `${Math.round(totalWeight)}g` : '';
  const materialStr = shownMaterial(order.material || (order.parts?.[0]?.material)) || '';
  // The label can go on a parcel: a person's notes, without the lines Khayt wrote about the payment or the print.
  const ownNotes = window.KhaytRecordDuplicate.withoutStoreNotes(order.internalNotes);

  // Printed output must follow the shop's own language, not default to LTR English.
  const docLang = (typeof i18n !== 'undefined' && i18n.current === 'ar') ? 'ar' : 'en';
  const docDir = docLang === 'ar' ? 'rtl' : 'ltr';
  const html = `<!DOCTYPE html>
<html lang="${docLang}" dir="${docDir}">
<head>
<meta charset="UTF-8">
<title>Label — ${escapeHtml(jobRef(order))}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: -apple-system, 'Segoe UI', sans-serif; background:#fff; color:#111; }
  .label {
    width: 85mm; min-height: 54mm;
    border: 1px solid #ccc; border-radius: 3mm;
    padding: 4mm 5mm; display: flex; flex-direction: column; gap: 2mm;
    page-break-after: always;
  }
  .label-header {
    display: flex; justify-content: space-between; align-items: flex-start;
    border-bottom: 0.5mm solid ${accentColor}; padding-bottom: 2mm; margin-bottom: 1mm;
  }
  .shop { font-size: 7pt; color: #888; font-weight: 600; text-transform: uppercase; letter-spacing: .4pt; }
  .order-id { font-size: 11pt; font-weight: 800; color: ${accentColor}; font-family: monospace; }
  .qr { width: 20mm; height: 20mm; flex-shrink: 0; }
  .qr svg { width: 100%; height: 100%; }
  .body { flex: 1; display: flex; gap: 3mm; }
  .info { flex: 1; display: flex; flex-direction: column; gap: 1.5mm; }
  .project { font-size: 9.5pt; font-weight: 700; line-height: 1.2; }
  .client  { font-size: 8pt; color: #555; }
  .meta    { font-size: 7.5pt; color: #666; display: flex; flex-wrap: wrap; gap: 2mm; margin-top: 1mm; }
  .meta span { background: #f3f4f6; border-radius: 2mm; padding: 0.5mm 1.5mm; }
  .footer { font-size: 6.5pt; color: #aaa; text-align: center; border-top: 0.3mm solid #eee; padding-top: 1.5mm; margin-top: 1mm; }
  @media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .label { border: 0.5mm solid #ccc; }
  }
</style>
</head>
<body>
<div class="label">
  <div class="label-header">
    <div>
      <div class="shop">${escapeHtml(shopName)}</div>
      <div class="order-id">${escapeHtml(jobRef(order))}</div>
    </div>
    ${qrSvg ? `<div class="qr">${qrSvg}</div>` : ''}
  </div>
  <div class="body">
    <div class="info">
      <div class="project">${escapeHtml(order.project || '—')}</div>
      ${clientName ? `<div class="client">👤 ${escapeHtml(clientName)}</div>` : ''}
      <div class="meta">
        ${materialStr ? `<span>🧵 ${escapeHtml(materialStr)}</span>` : ''}
        ${weightStr   ? `<span>⚖ ${escapeHtml(weightStr)}</span>` : ''}
        ${totalParts > 1 ? `<span>🔧 ${totalParts} parts</span>` : ''}
        ${machine     ? `<span>🖨 ${escapeHtml(machine.name)}</span>` : ''}
        ${order.dueDate ? `<span>📅 ${escapeHtml(order.dueDate)}</span>` : ''}
        ${order.priorityLevel && order.priorityLevel !== 'normal' ? `<span style="background:#fee2e2;color:#dc2626;">⚡ ${escapeHtml(order.priorityLevel)}</span>` : ''}
      </div>
    </div>
  </div>
  ${ownNotes ? `<div style="font-size:7pt;color:#444;border-top:0.3mm solid #eee;padding-top:1.5mm;">📝 ${escapeHtml(ownNotes.slice(0, 120))}</div>` : ''}
  <div class="footer">${escapeHtml(new Date().toLocaleDateString(localeTag()))} · Khayt</div>
</div>
<script>window.onload = () => { setTimeout(() => window.print(), 250); };<\/script>
</body></html>`;

  // Open in new window for printing
  const win = window.open('', '_blank', 'width=400,height=320,toolbar=0,menubar=0,scrollbars=0');
  if (win) {
    win.document.open();
    win.document.write(sanitizePrintHtml(html));
    win.document.close();
  } else {
    // Fallback: save to disk and open
    if (window.hubAPI?.saveHtml) {
      const saved = await window.hubAPI.saveHtml(html, `label-${order.id}.html`);
      if (saved?.path) window.hubAPI?.openPath?.(saved.path);
    }
    toast((t('ord.label_generated') || 'Label generated'), 'success');
  }
}

/* ============================================================
   Packing Slip
   ============================================================ */
async function generatePackingSlip(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // The page is lib/shop-documents.js, which the Mac app prints as well.
  const html = KhaytShopDocuments.packingSlipHtml(order, shopDocumentContext(order));

  const win = window.open('', '_blank', 'width=900,height=700,toolbar=0,menubar=0,scrollbars=1');
  if (win) {
    win.document.open();
    win.document.write(sanitizePrintHtml(html));
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  } else {
    if (window.hubAPI?.saveHtml) {
      const saved = await window.hubAPI.saveHtml(html, `packing-slip-${order.id}.html`);
      if (saved?.path) window.hubAPI?.openPath?.(saved.path);
    }
    toast(t('ps.title') || 'Packing Slip', 'success');
  }
}

/* ============================================================
   Analytics Export Report
   ============================================================ */

function openPartialDeliveryModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order || !order.parts || order.parts.length === 0) return;
  const delivered = order.parts.filter(p => p.delivered).length;
  const total = order.parts.length;

  const bodyHtml = `
    <div style="margin-bottom:12px; font-size:var(--fs-body, 13px); color:var(--primary); font-weight:600;">
      ${escapeHtml(t('ord.parts_delivered', { done: delivered, total }))}
    </div>
    <div id="partialDeliveryList">
      ${order.parts.map((p, i) => `
        <label style="display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid var(--border-soft); cursor:pointer;">
          <input type="checkbox" class="pd-part-cb" data-pi="${i}" style="width:auto; margin:0;" ${p.delivered ? 'checked' : ''}>
          <span style="flex:1;">
            <strong>${escapeHtml(p.name || 'Part ' + (i + 1))}</strong>
            ${p.material ? `<span style="font-size:var(--fs-eyebrow, 11px); color:var(--text-muted); margin-inline-start:6px;">${escapeHtml(shownMaterial(p.material))}</span>` : ''}
          </span>
          ${p.delivered ? `<span style="font-size:var(--fs-eyebrow, 10px); color:var(--success);">✓ delivered</span>` : ''}
        </label>`).join('')}
    </div>`;

  openFormModal({
    title: `${t('ord.partial_delivery')} — ${escapeHtml(order.project || jobRef(order))}`,
    saveLabel: t('ord.mark_delivered_parts'),
    sizeLg: false,
    bodyHtml,
    onSave(modal) {
      const checkboxes = modal.querySelectorAll('.pd-part-cb');
      checkboxes.forEach(cb => {
        const idx = parseInt(cb.dataset.pi, 10);
        if (order.parts[idx]) order.parts[idx].delivered = cb.checked;
      });
      const newDelivered = order.parts.filter(p => p.delivered).length;
      saveAll();
      renderLogs();
      renderKanban();
      toast(t('ord.parts_delivered', { done: newDelivered, total: order.parts.length }), 'success');
      return true;
    }
  });
}

function openSpoolSwitchModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const parts = order.parts || [];

  const inventoryOptions = inventory.map(item =>
    `<option value="${item.id}">${escapeHtml(item.material)} (${Math.round(item.weight)}g)</option>`
  ).join('');

  const partsHtml = parts.length > 0
    ? parts.map((p, i) => `
        <div style="padding:10px 0; border-bottom:1px solid var(--border-soft);">
          <strong>${escapeHtml(p.name || 'Part ' + (i + 1))}</strong>
          ${p.material ? `<span style="font-size:var(--fs-meta, 11.5px); color:var(--text-muted); margin-inline-start:6px;">${escapeHtml(shownMaterial(p.material))}</span>` : ''}
          ${(p.additionalSpools || []).length > 0 ? `
            <div style="font-size:var(--fs-meta, 11.5px); color:var(--primary); margin-top:4px;">
              ${p.additionalSpools.map(s => {
                const it = inventory.find(x => x.id === s.spoolId);
                return `+ ${escapeHtml(it ? it.material : s.spoolId)}: ${s.weight}g`;
              }).join(' | ')}
            </div>` : ''}
          <div style="display:flex; gap:8px; margin-top:6px; align-items:center;">
            <select class="ss-spool-sel" data-pi="${i}" style="flex:2; font-size:var(--fs-meta, 12.5px);">
              <option value="">${escapeHtml(t('oe.select_spool'))}</option>
              ${inventoryOptions}
            </select>
            <input type="number" class="ss-weight-inp" data-pi="${i}" min="0" step="1" placeholder="${escapeHtml(t('common.grams'))}" style="width:80px; font-size:var(--fs-meta, 12.5px);">
            <button class="btn small primary ss-add-btn" data-pi="${i}">${escapeHtml(t('ord.add_spool'))}</button>
          </div>
        </div>`)
    .join('')
    : `<p style="color:var(--text-muted);">${escapeHtml(t('queue.parts_count', { n: 0 }))}</p>`;

  openFormModal({
    title: `${t('ord.spool_switch')} — ${escapeHtml(order.project || jobRef(order))}`,
    noSave: true,
    bodyHtml: `<div id="spoolSwitchBody">${partsHtml}</div>`,
    onMount(modal) {
      modal.querySelectorAll('.ss-add-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.pi, 10);
          const spoolId = modal.querySelector(`.ss-spool-sel[data-pi="${idx}"]`)?.value;
          const weight = Math.max(0, parseFloat(modal.querySelector(`.ss-weight-inp[data-pi="${idx}"]`)?.value) || 0);
          if (!spoolId || weight <= 0) {
            toast(t('ord.add_spool') + ' — select spool and enter weight', 'error');
            return;
          }
          const part = order.parts[idx];
          if (!part) return;
          if (!part.additionalSpools) part.additionalSpools = [];
          part.additionalSpools.push({ spoolId, weight });
          // Deduct from inventory
          const invItem = inventory.find(i => i.id === spoolId);
          if (invItem) {
            invItem.weight = Math.max(0, invItem.weight - weight);
            if (!invItem.usageHistory) invItem.usageHistory = [];
            // Same stamp as lib/order-deduction.js's draws: the lot at draw time.
            invItem.usageHistory.unshift(Object.assign({ orderId: order.id, project: order.project || '', weightUsed: weight, date: localDateStr() },
              KhaytOrderDeduction.lotStamp(invItem)));
            if (invItem.usageHistory.length > 200) invItem.usageHistory.length = 200;
          }
          saveAll();
          renderInventory();
          toast(t('ord.spool_switch_saved'), 'success');
          // Reset inputs
          const selEl = modal.querySelector(`.ss-spool-sel[data-pi="${idx}"]`);
          const wgtEl = modal.querySelector(`.ss-weight-inp[data-pi="${idx}"]`);
          if (selEl) selEl.value = '';
          if (wgtEl) wgtEl.value = '';
        });
      });
    }
  });
}

/**
 * The Edit Order customer picker. Turki's rule (Nov 10, option C), which is
 * lib/order-edit.js's: changeable until the invoice is submitted to ZATCA,
 * voided, credited or paid; a job with no customer can always get one. Same
 * shape as the Mac's OrderDetailsSheet customer row.
 */
function oeCustomerPickerHtml(order, selected) {
  const lock = order.clientId ? EditRules().customerLocked(order) : null;
  const choices = clients.filter(c => c && c.id)
    .map(c => ({ id: String(c.id), name: localName(c) || String(c.id) }))
    .sort((a, b) => a.name.localeCompare(b.name, localeTag()));
  // The job's own customer stays offered even if it is no longer in the
  // book, so saving for another reason cannot drop it.
  if (selected && !choices.some(c => c.id === String(selected))) choices.unshift({ id: String(selected), name: String(selected) });
  return `
    <div style="display:flex; align-items:flex-start; gap:12px; margin-bottom:8px;">
      <label for="oeCustomer" style="margin:6px 0 0; font-size:var(--fs-body, 13px); white-space:nowrap;">${escapeHtml(t('oe.customer'))}</label>
      <div style="flex:1; max-width:320px;">
        <select id="oeCustomer" style="width:100%;"${lock ? ' disabled' : ''}>
          <option value="">${escapeHtml(t('oe.customer_none'))}</option>
          ${choices.map(c => `<option value="${escapeHtml(c.id)}"${String(selected) === c.id ? ' selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
        </select>
        <small id="oeCustomerNote" style="display:block; margin-top:3px;">${lock ? `<span style="color:var(--text-muted);">${escapeHtml(oeCustomerReasonText(lock))}</span>` : oeCustomerNoteHtml(order, selected)}</small>
      </div>
    </div>`;
}

/** The customer's address book, to copy one into the delivery address; '' when it has none. */
function oeAddressPickHtml(clientId) {
  const cl = clientId ? clients.find(c => c && c.id === clientId) : null;
  const rows = cl && Array.isArray(cl.addresses) ? cl.addresses.filter(a => a && typeof a === 'object') : [];
  if (!rows.length) return '';
  return `<label style="margin-top:10px;">${escapeHtml(t('oe.select_address'))}</label>
        <select id="oeAddressSelect" style="margin-bottom:6px;">
          <option value="">— ${escapeHtml(t('oe.select_address'))} —</option>
          ${addressPickOptionsHtml(rows)}
        </select>`;
}

/**
 * One <option> per address book row: the label and the address on one line
 * as the screen shows it, the value the plain text that is copied onto the
 * job (lib/customer-address.js textOf — never the display marks).
 */
function addressPickOptionsHtml(rows) {
  const A = KhaytCustomerAddress;
  const lang = (typeof i18n !== 'undefined' && i18n.current) || 'en';
  const fmt = { shopCountry: A.shopCountry(settings), countryName: (c) => KhaytAddressEditor.countryName(c, lang) };
  return rows.map((a) => {
    const line = KhaytAddressEditor.oneLine(a, fmt);
    const label = String(a.label || '').trim();
    const shown = label && line ? label + ' — ' + line : (label || line);
    return `<option value="${escapeHtml(A.textOf(a, fmt))}">${escapeHtml(shown)}</option>`;
  }).join('');
}

/** The warning under the picker when the new customer bills in another currency. Nothing is converted. */
function oeCustomerNoteHtml(order, clientId) {
  if (!clientId || String(clientId) === String(order.clientId || '')) return '';
  const cl = clients.find(c => c && String(c.id) === String(clientId));
  if (!cl) return '';
  const shopCur = settings.currency || 'SAR';
  if ((order.currency || shopCur) === (cl.currency || shopCur)) return '';
  return `<span style="color:var(--warning);">${escapeHtml(t('oe.customer_currency'))}</span>`;
}

function oeCustomerReasonText(reason) {
  if (['zatca', 'voided', 'credited', 'paid'].includes(reason)) return t('oe.customer_locked_' + reason);
  return t('oe.customer_unknown');
}

/** Write an edit into the job's history. The rule is lib/order-edit.js's. */
function recordOrderEdit(order, changedFields) {
  EditRules().recordEdit(order, changedFields, { now: Date.now(), id: uid('edit') });
}

/** The order-edit rules, however this file happens to be loaded. */
/** The job editor's refusal line, above Cancel and Save (Figma 95:596). '' clears it. */
function oeShowRefusal(text) {
  const footer = document.querySelector('#modalMount .modal-form .modal-footer');
  if (!footer) return;
  let line = footer.parentElement.querySelector('.oe-refused');
  if (!text) { line?.remove(); return; }
  if (!line) {
    line = document.createElement('p');
    line.className = 'oe-refused';
    line.setAttribute('role', 'alert');
    footer.parentElement.insertBefore(line, footer);
  }
  line.textContent = text;
}

function EditRules() {
  if (EditRules.cached) return EditRules.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytOrderEdit) {
    EditRules.cached = globalThis.KhaytOrderEdit;
    return EditRules.cached;
  }
  try { EditRules.cached = require('../lib/order-edit.js'); }
  catch (e) { EditRules.cached = null; }
  return EditRules.cached;
}

function openEditHistoryModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const history = order.editHistory || [];
  const bodyHtml = history.length === 0
    ? `<p style="color:var(--text-muted); text-align:center; padding:20px;">${escapeHtml(t('ord.edit_history_empty'))}</p>`
    : `<div class="table-wrap"><table style="width:100%; font-size:var(--fs-meta, 12.5px);">
        <thead><tr>
          <th>${escapeHtml(t('ord.edit_at'))}</th>
          <th>${escapeHtml(t('ord.edit_fields'))}</th>
        </tr></thead>
        <tbody>${[...history].reverse().map(h => {
          const d = new Date(h.at);
          const dateStr = d.toLocaleDateString(localeTag(), { day:'2-digit', month:'short', year:'numeric' }) + ' ' + d.toTimeString().slice(0,5);
          const fieldRows = Object.entries(h.fields).map(([k, v]) => k === 'ratesFilled'
            ? `<div style="margin-bottom:2px;">${escapeHtml(t('js.reprice_rates', { parts: String(v.to ?? '') }))}</div>`
            : `<div style="margin-bottom:2px;"><strong>${escapeHtml(k)}:</strong> <span style="color:var(--danger);">${escapeHtml(String(v.from ?? ''))}</span> → <span style="color:var(--success);">${escapeHtml(String(v.to ?? ''))}</span></div>`
          ).join('');
          return `<tr>
            <td style="white-space:nowrap; color:var(--text-dim); vertical-align:top;">${escapeHtml(dateStr)}</td>
            <td>${fieldRows}</td>
          </tr>`;
        }).join('')}
        </tbody>
      </table></div>`;
  openFormModal({
    title: `${t('ord.edit_history')} — ${escapeHtml(orderId)}`,
    noSave: true,
    sizeLg: true,
    bodyHtml,
  });
}

async function splitOrderAcrossMachines(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order || !order.parts || order.parts.length < 2) return;
  // Each part gets an invoice number and a share of the price: there must be one.
  if (typeof refuseWithoutPrice === 'function' && refuseWithoutPrice(order)) return;

  const machineOptions = `<option value="">${escapeHtml(t('mach.unassigned'))}</option>` +
    activeMachines().map(m => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');

  const partsHtml = order.parts.map((p, i) => `
    <div style="display:grid; grid-template-columns:1fr auto; gap:8px; align-items:center; padding:6px 0; border-bottom:1px solid var(--border-soft);">
      <div style="font-size:var(--fs-body, 13px);">
        <strong>${escapeHtml(p.name || 'Part ' + (i + 1))}</strong>
        <span style="color:var(--text-muted); font-size:var(--fs-meta, 11.5px); margin-inline-start:6px;">${p.printTime || 0}h · ${p.printWeight || 0}g</span>
      </div>
      <select class="split-mach-sel" data-pi="${i}" style="font-size:var(--fs-meta, 12px); min-width:140px;">
        ${machineOptions}
      </select>
    </div>`).join('');

  const assignments = {}; // { partIndex: machineId }

  const confirmed = await new Promise(resolve => {
    openFormModal({
      title: t('ord.split_assign'),
      saveLabel: t('common.confirm'),
      bodyHtml: `
        <p style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin:0 0 10px;">${escapeHtml(t('ord.split_confirm', { n: order.parts.length }))}</p>
        ${partsHtml}`,
      onMount(modal) {
        modal.querySelectorAll('.split-mach-sel').forEach(sel => {
          sel.addEventListener('change', () => {
            assignments[+sel.dataset.pi] = sel.value;
          });
        });
      },
      async onSave(modal) {
        modal.querySelectorAll('.split-mach-sel').forEach(sel => {
          assignments[+sel.dataset.pi] = sel.value;
        });
        resolve(true);
        return true;
      }
    });
    const obs = new MutationObserver(() => {
      if (!document.querySelector('#modalMount .modal')) { obs.disconnect(); resolve(false); }
    });
    obs.observe($('#modalMount'), { childList: true });
  });
  if (!confirmed) return;

  // Group parts by machine
  const machineGroups = {};
  for (let i = 0; i < order.parts.length; i++) {
    const mid = assignments[i] || '';
    if (!machineGroups[mid]) machineGroups[mid] = [];
    machineGroups[mid].push(i);
  }

  // Money already taken has to travel with the price it was taken against.
  // Every sub-order was created `paidAmount: 0, paymentStatus: 'unpaid'`, so a
  // job with a deposit on it came out the other side owing its FULL value again
  // and the customer was invoiced for money they had already paid. The parent
  // kept the record, but a superseded parent is excluded from what is owed —
  // correctly, since its children carry the debt — so the deposit was simply
  // gone. lib/split-order.js divides price, deposit and credit notes together,
  // giving the last group every remainder so the shares add back up exactly.
  const groupEntries = Object.entries(machineGroups);
  const shares = KhaytSplitOrder.splitMoney({
    price: +order.price || 0,
    paid: +order.paidAmount || 0,
    credited: (order.creditNotes || []).reduce((s, cn) => s + (+cn.amount || 0), 0),
    costs: groupEntries.map(([, idxs]) => idxs.reduce((s, i) => s + (+order.parts[i].baseCost || 0), 0)),
  });
  const subOrderIds = [];
  // EVERY PART'S NUMBER FIRST, in one write (#3178 review 3): a failure leaves the job unsplit, never
  // half its parts made with the parent still whole.
  let subNumbers;
  try { subNumbers = await nextInvoiceNumbers(groupEntries.length); } catch (e) {
    toast(t('num.alloc_failed'), 'error', 9000); return;
  }
  for (let gi = 0; gi < groupEntries.length; gi++) {
    const [mid, partIndices] = groupEntries[gi];
    const parts = partIndices.map(i => ({ ...order.parts[i] }));
    const { price: subPrice, paidAmount: subPaid, credited: subCredit } = shares[gi];
    const subId = uid('SUB');
    const subInvoiceNum = subNumbers[gi];
    const subOrder = {
      id: subId,
      parentOrderId: order.id,
      trackingToken: randomCode(),
      project: `${order.project} — Parts ${partIndices.map(i => i + 1).join(',')}`,
      clientId: order.clientId,
      machineId: mid || null,
      parts,
      printTime: parts.reduce((s, p) => s + (+p.printTime || 0), 0),
      material: order.material || '',
      date: order.date || localDateStr(),
      status: 'pending',
      price: subPrice,
      // The parent's shares are in the parent's currency, so each part is too.
      // Without this a EUR job split into SAR-read parts (the job's absent
      // currency falls back to the customer's, then the shop's).
      ...(order.currency ? { currency: order.currency } : {}),
      ...(order.fxRate != null ? { fxRate: order.fxRate } : {}),
      paidAmount: subPaid,
      // Paid at the store, amount unknown: each part still waits for that answer.
      ...(order.storePaidUnknown === true && !(+order.paidAmount > 0) ? { storePaidUnknown: true, ...(order.storePaidReserved === true ? { storePaidReserved: true } : {}) } : {}),
      // And what the store said of the order is said of each part.
      ...(KhaytOrderPayment.storeAsksFirst(order) ? { storePaymentState: order.storePaymentState } : {}),
      paymentStatus: KhaytSplitOrder.paymentStatusFor(subPrice, subPaid),
      // CARRIED, not issued: numbered from the tax sequence only when it is first printed or sent
      // (lib/invoice-reversal.js ensureCreditNoteNumber), so no gap is left for a paper never issued.
      creditNotes: subCredit > 0
        ? [{ id: uid('CN'), amount: subCredit, at: new Date().toISOString(), reason: `Carried from ${jobRef(order)}`, carried: true }]
        : [],
      materialDeducted: false,
      statusHistory: [{ status: 'pending', at: new Date().toISOString() }],
      invoiceNum: subInvoiceNum,
      invoiceNumber: subInvoiceNum,
    };
    // ISSUED AS THE PARENT WAS (#3120 review): each part is the same sale, so it keeps the tax, the
    // seller, the buyer and the kind its parent was invoiced with; only what the parent lacked (a job
    // from before the stamp) is stamped now (lib/invoice-document.js stampInvoiceParty, once).
    // Only a parent that WAS issued (numbered) has a stamp to keep: one on an unnumbered parent (a quote
    // split before approval) is not what was issued, so each part is stamped as issued now (#3251 review).
    // Issued includes a job from before the number fields (lib/order-new.js wasIssued, #3255 review).
    if (NewOrderRules() ? NewOrderRules().wasIssued(order, settings) : (order.invoiceNumber || order.invoiceNum)) {
      for (const k of ['invoiceTax', 'invoiceBuyer']) {
        if (order[k] && typeof order[k] === 'object') subOrder[k] = JSON.parse(JSON.stringify(order[k]));
      }
      if (order.invoiceType) subOrder.invoiceType = order.invoiceType;
    }
    if (typeof stampIssuedInvoice === 'function') stampIssuedInvoice(subOrder);
    printLog.push(subOrder);
    subOrderIds.push(subId);
  }

  order.status = 'split';
  order.splitInto = subOrderIds;
  saveAll();
  renderKanban();
  renderLogs();
  toast(t('ord.split_done', { n: subOrderIds.length }), 'success');
}

function openChangeOrderModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  openFormModal({
    title: 'Change Order — ' + escapeHtml(order.project || jobRef(order)),
    sizeLg: false,
    saveLabel: 'Save Change Order',
    bodyHtml: `
      <div style="background:var(--surface-2);border-radius:var(--r-sm, 6px);padding:10px;font-size:var(--fs-meta, 12px);margin-bottom:12px;color:var(--text-muted);">
        <strong>Order:</strong> ${escapeHtml(jobRef(order))}<br>
        <strong>Project:</strong> ${escapeHtml(order.project || '—')}<br>
        <strong>Current Price:</strong> ${fmtJobPrice(order)}<br>
        <strong>Current Due Date:</strong> ${escapeHtml(order.dueDate || '—')}
      </div>
      <label>What changed?</label>
      <textarea id="coDescription" rows="3" placeholder="Describe the change…"></textarea>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;">
        <div>
          <label>New Price (optional)</label>
          <input type="number" id="coNewPrice" min="0" step="0.01" placeholder="${(typeof fmtMoneyPlain === 'function' ? fmtMoneyPlain : fmtMoney)(order.price)}">
        </div>
        <div>
          <label>New Due Date (optional)</label>
          <input type="date" id="coNewDueDate" value="${escapeHtml(order.dueDate || '')}">
        </div>
      </div>`,
    onSave(modal) {
      const description = modal.querySelector('#coDescription').value.trim();
      if (!description) { toast(t('co.describe_required'), 'error'); return false; }
      const newPrice    = modal.querySelector('#coNewPrice').value;
      const newDueDate  = modal.querySelector('#coNewDueDate').value;
      const entry = {
        at: new Date().toISOString(),
        description,
        oldPrice:    +order.price || 0,
        newPrice:    newPrice ? num(newPrice, +order.price) : null,
        oldDueDate:  order.dueDate || null,
        newDueDate:  newDueDate || null,
      };
      if (!order.changeLog) order.changeLog = [];
      order.changeLog.push(entry);
      if (newPrice)   order.price   = num(newPrice, order.price);
      if (newDueDate) order.dueDate = newDueDate;
      saveAll();
      renderLogs();
      renderKanban();
      toast(t('co.saved'), 'success');
    },
  });
}

async function captureFailurePhoto(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;

  let filePath = null;
  if (window.hubAPI?.pickFile) {
    filePath = await window.hubAPI.pickFile({ filters: [{ name: 'Images', extensions: ['jpg','jpeg','png','webp'] }] })
      .catch(() => null);
  }

  if (!filePath) {
    // Fallback: hidden file input
    filePath = await new Promise(resolve => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/jpeg,image/png,image/webp';
      inp.style.display = 'none';
      document.body.appendChild(inp);
      inp.onchange = () => { const f = inp.files[0]; inp.remove(); resolve(f || null); };
      inp.oncancel = () => { inp.remove(); resolve(null); };
      inp.click();
    });
  }

  if (!filePath) return;

  // Looked up when it is written: a sync may have put another copy of the job in its place meanwhile.
  const jobNow = () => printLog.find((o) => o.id === orderId) || order;
  // If hubAPI.copyFileToVault exists, use it; otherwise read as dataURL
  if (window.hubAPI?.copyFileToVault && typeof filePath === 'string') {
    try {
      const filename = await window.hubAPI.copyFileToVault(filePath, orderId);
      jobNow().failurePhotoPath = filename;
      saveAll();
      toast(t('qc.photo_saved'), 'success');
      renderKanban();
    } catch(e) {
      toast(t('qc.photo_save_failed') + ': ' + e.message, 'error');
    }
    return;
  }

  // filePath is a File object (from the hidden input fallback)
  if (filePath instanceof File) {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result;
      const filename = `failure-${orderId}-${Date.now()}.jpg`;
      if (window.hubAPI?.saveOrderPhoto) {
        try {
          await window.hubAPI.saveOrderPhoto(orderId, 0, dataUrl);
          jobNow().failurePhotoPath = filename;
        } catch (e) {
          // The catch used to set the SAME field as success, so a failed save left the
          // order permanently pointing at a photo that does not exist.
          console.error('saveOrderPhoto failed:', e);
          toast((t('ord.photo_save_failed') || 'Could not save that photo'), 'error', 6000);
          return;
        }
      } else {
        jobNow().failurePhotoPath = filename;
      }
      saveAll();
      toast(t('qc.photo_captured'), 'success');
      renderKanban();
    };
    reader.readAsDataURL(filePath);
  }
}
  const api = {
    // The LAN outbox's drain (renderer/lan-owed-drain.js).
    ensureSurveyToken,
    logPrint,
    usePrintPhotoAsProductPhoto,
    promptActuals,
    // Public because it is a real operation on an order — "tell the settings
    // this used how it went" — that any completion path should be able to call,
    // and because it writes to another module's records, which is worth being
    // able to drive end to end.
    recordSetupOutcomes,
    updateStatus,
    // A move made elsewhere (PATCH /api/orders/:id, lib/lan-rest.js) hands the
    // window the rule's effects to perform: app-boot.js onLanOrderUpdated.
    runStatusEffects,
    resumeFromHold,
    holdOrder,
    qcPassOrder,
    qcFailOrder,
    recordQcFailure,
    isoToLocalInput,
    moveOrdersTo,
    restoreOrderSnapshot,
    measuredWasteFor,
    promptScrapOrReprint,
    createLinkedReprint,
    freeReprintInCart,
    openRmaModal,
    // QC pure helpers (unit-tested; also used by kanban/analytics at runtime)
    qcStatusOf,
    inspectorInitials,
    reprintChainRoot,
    applyReprintMeta,
    computeWithinWarranty,
    computeQcMetrics,
    resinLogWash,
    resinLogCure,
    resinCompletePost,
    deleteLog,
    markDelivered,
    markShipped,
    openShipModal,
    applyShippingStatus,
    openAssemblyModal,
    reprintSinglePart,
    openPaymentModal,
    clearPayment,
    // The payment rule and its effects, for a payment recorded outside the dialog
    // (renderer/bnpl-watch.js: a Tabby/Tamara link the customer paid).
    PaymentRules,
    runPaymentEffects,
    renderOeExtraLinesHtml,
    openOrderEditor,
    suggestDueDate,
    oeCustomerReasonText,
    recordNewJob,
    openBatchPlannerModal,
    openOrderTimeline,
    duplicateOrder,
    reprintOrder,
    generateOrderLabel,
    generatePackingSlip,
    openPartialDeliveryModal,
    openSpoolSwitchModal,
    recordOrderEdit,
    openEditHistoryModal,
    splitOrderAcrossMachines,
    openChangeOrderModal,
    captureFailurePhoto,
    paymentBadge,
    openToSetPrice,
  };

  Object.assign(global, api);
  global.KhaytOrderFlows = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
