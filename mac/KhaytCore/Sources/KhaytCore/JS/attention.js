'use strict';
(function () {

/**
 * "What needs me now" — pure selector behind the dashboard attention bar.
 *
 * The dashboard's problem was never taste, it was ranking: a printer that had
 * gone offline and a "Feedback & Bug Reports" button competed on even terms.
 * This module decides the one thing the operator has to be told before anything
 * else, so the top of the screen can carry a count and a reason instead of a
 * wall of KPIs.
 *
 * Two rules govern what gets in, and both exist to keep the bar trustworthy:
 *
 *   1. A missed poll is not a fault. `machineState` returns 'reconnecting'
 *      until a printer has genuinely stopped answering (see printer-poll-cache),
 *      and 'reconnecting' is deliberately NOT an attention item. Prusa's
 *      most-reported Connect complaint is false "Attention needed" alerts — a
 *      panel that cries wolf gets muted, and then the real fault is missed.
 *
 *   2. Only conditions the operator must ACT on. Bambu's Farm Manager collapses
 *      paused, offline and abnormally-stopped into one "Attention Needed"
 *      bucket, grouped by what the operator must do rather than by what
 *      technically went wrong. Same grouping here.
 *
 * Side-effect free and clock-injected so it can be unit-tested in isolation and
 * reused by the dashboard, the themes, and any future notification surface.
 */

/**
 * How many consecutive missed polls before a printer is called offline rather
 * than reconnecting. A CORE One takes 20-30s to answer after a power cycle and
 * the poll interval is 30s, so anything below 3 fires on healthy hardware.
 * Display and alerting are free to pass their own tolerance.
 */
const OFFLINE_AFTER_MISSED_POLLS = 3;

const DAY_MS = 86400000;

/** Local midnight for a Date/timestamp — Khayt stores due dates as 'YYYY-MM-DD' day strings. */
function startOfDay(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Parse a 'YYYY-MM-DD' day string at local midnight. Returns null if unparseable. */
function parseDay(s) {
  if (!s || typeof s !== 'string') return null;
  const ms = new Date(s + 'T00:00:00').getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Resolve what a machine is actually doing, from the manual offline flag plus
 * whatever the poller last saw.
 *
 * This is the single definition of machine state. It was previously re-derived
 * in six places (the default dashboard and each of the five themes), which is
 * how the display and the alerting layer came to disagree about "offline".
 *
 * @param {object} machine      machine record; `isOffline` is the manual flag
 * @param {object} [entry]      machineStatusCache[machine.id], if any
 * @param {object} [opts]
 * @param {number} [opts.offlineAfter=3]  consecutive misses before 'offline'
 * @returns {'offline'|'error'|'reconnecting'|'printing'|'idle'|'unknown'}
 */
function machineState(machine, entry, opts) {
  // The closed sets and the per-protocol words live in lib/printer-activity.js
  // (C2, Nov 19); this is their projection onto the six values every screen,
  // the idle panel and lead-time-publish read. A word no table knows reads by
  // the old substring rule, exactly as before.
  const MS = (typeof globalThis !== 'undefined' && globalThis.KhaytPrinterActivity)
    || (typeof require === 'function' ? require('./printer-activity.js') : null);
  if (!MS) throw new Error('KhaytPrinterActivity is not loaded (lib/printer-activity.js before lib/attention.js)');
  return MS.legacy(MS.machineStatus(machine, entry, opts), entry, opts);
}

/**
 * Is this order still live work? Completed, quoted, cancelled and voided
 * orders can't be overdue. A cancelled job keeps its due date, and leaving it
 * out of this list put a job the shop had called off on the dashboard as
 * overdue (Turki, Nov 11: INV-2026-0003, cancelled the day before it was due).
 * One L only: no writer stores "canceled" as a job status.
 */
function isOpenOrder(o) {
  return !!o
    && o.status !== 'completed'
    // A legacy `delivered` row is finished too; it cannot be overdue.
    && o.status !== 'delivered'
    && o.status !== 'quote'
    && o.status !== 'cancelled'
    && !o.voidedAt;
}

/**
 * Everything demanding the operator's attention, most severe first.
 *
 * @param {object} input
 * @param {object[]} [input.machines]     machine records (already location-scoped)
 * @param {object[]} [input.orders]       order records (already location-scoped)
 * @param {object}   [input.statusCache]  machineStatusCache, keyed by machine id
 * @param {number}   [input.now]          injected clock; defaults to Date.now()
 * @param {number}   [input.offlineAfter] consecutive misses before 'offline'
 * @returns {{count:number, items:Array<object>}}
 *   items carry { severity:'crit'|'warn', kind, id, name, state?, dueDate?, daysLate? }
 */
function selectAttention(input) {
  const inp = input || {};
  const machines = Array.isArray(inp.machines) ? inp.machines : [];
  const orders = Array.isArray(inp.orders) ? inp.orders : [];
  const cache = inp.statusCache || {};
  const now = Number.isFinite(inp.now) ? inp.now : Date.now();
  const today = startOfDay(now);

  const items = [];

  // ── Machines that have stopped working ──────────────────────────────
  // 'reconnecting' is excluded by design: see rule 1 in the module header.
  for (const m of machines) {
    if (!m) continue;
    // Taken out of service BY THE SHOP (the manual flag, or status 'offline'):
    // that is the shop's own decision, already said on the machine, and not
    // something that "needs you". Listing it as "not answering" put a machine
    // marked Under service on Today twice, once in each word (beta.19).
    if (m.isOffline === true || String(m.status || '') === 'offline') continue;
    const state = machineState(m, cache[m.id], { offlineAfter: inp.offlineAfter });
    if (state !== 'offline' && state !== 'error') continue;
    items.push({
      severity: 'crit',
      kind: 'machine',
      id: m.id,
      name: m.name || '',
      state,
    });
  }

  /* ── A nozzle past the point the shop set ────────────────────────────
   *
   * `warn`, not `crit`: an overdue nozzle does not stop the printer, it makes
   * the parts wrong — which is worse to discover late and still not a reason to
   * outrank a machine that has actually gone down.
   *
   * This lives here because the dashboard's own maintenance section is markup
   * that no shipped theme renders: every theme replaces renderDashboard with
   * its own, and none of them draws `.dash-section`. So the nozzle warning
   * existed on the machine card and NOWHERE on any dashboard, which is the one
   * screen a shop leaves open. The attention bar is what the themes do render.
   *
   * Gated on `nozzleWear` being passed in: this module is pure and must not
   * reach for a global. A caller that does not supply it gets today's behaviour.
   */
  if (typeof inp.nozzleWear === 'function') {
    for (const m of machines) {
      if (!m || !(m.nozzle && m.nozzle.installedAt)) continue;
      let r = null;
      try { r = inp.nozzleWear(m); } catch (e) { r = null; }
      if (!r || !r.over) continue;
      items.push({
        severity: 'warn',
        kind: 'nozzle',
        id: m.id,
        name: m.name || '',
        grams: Math.round(r.wear),
        threshold: r.threshold,
      });
    }
  }

  /* ── Filament about to run out ───────────────────────────────────────
   *
   * `warn`, like the nozzle and for the same reason: a low spool does not stop
   * a printer that is already running, it stops the NEXT job — which is worse
   * to discover at the moment you want to start one, and still not a reason to
   * outrank a machine that has actually gone down.
   *
   * This was the last thing on the shop floor with a rule, a screen and no
   * place on the dashboard. `isLowStock` has decided what "low" means since the
   * banner, the row badge and the reorder list stopped disagreeing about it;
   * the one screen a shop leaves open was still not asking.
   *
   * Gated on `inventory` being passed in, and on `lowStock` being handed over,
   * exactly as `nozzleWear` is: this module is pure and must not reach for a
   * global, and a caller that supplies neither gets today's behaviour rather
   * than an error.
   */
  if (Array.isArray(inp.inventory) && typeof inp.lowStock === 'function') {
    const low = [];
    for (const item of inp.inventory) {
      if (!item) continue;
      let isLow = false;
      try { isLow = !!inp.lowStock(item); } catch (e) { isLow = false; }
      if (!isLow) continue;
      low.push({
        severity: 'warn',
        kind: 'stock',
        id: String(item.id || ''),
        name: item.material || '',
        variant: item.colourVariant || '',
        /* The quantity and THE UNIT IT IS IN. Without the unit the dashboard
         * wrote the gram after every figure, so a rack with two sheets of
         * acrylic on it reported "2 g" — the shelf had learned to count in
         * sheets and the one screen a shop leaves open had not. */
        grams: Math.max(0, +item.weight || 0),
        unit: (typeof inp.unitOf === 'function') ? inp.unitOf(item) : 'g',
      });
    }
    // Emptiest first: the spool closest to stopping a job leads.
    low.sort((a, b) => (a.grams - b.grams) || String(a.id).localeCompare(String(b.id)));
    items.push(...low);
  }

  // ── Online payments left unrecorded for a currency mismatch (desktop only: the caller opts in) ──
  // `inp.portalMismatch`: [{ order, paidIn, currency }] (lib/portal-owner.js unresolvedMismatches).
  for (const m of Array.isArray(inp.portalMismatch) ? inp.portalMismatch : []) {
    const o = m && m.order;
    if (!o || !o.id) continue;
    items.push({ severity: 'warn', kind: 'portal_mismatch', id: o.id, name: o.project || '', paidIn: m.paidIn || '', currency: m.currency || '' });
  }

  // ── Tabby/Tamara payments held off a job that was already paid (#3141; the caller opts in) ──
  // `inp.bnplUnapplied`: [{ order, provider, amount, currency?, bare? }] (lib/bnpl-confirm.js unappliedLinks;
  // `bare`: bookedBare, one an older Khayt booked at the bare number;
  // `note`, `asked`: linkNotices, something left to do at the provider).
  for (const m of Array.isArray(inp.bnplUnapplied) ? inp.bnplUnapplied : []) {
    const o = m && m.order;
    if (!o || !o.id) continue;
    items.push({ severity: 'warn', kind: 'bnpl_unapplied', id: o.id, name: o.project || '', provider: m.provider || 'tabby', amount: m.amount,
      ...(m.currency ? { currency: m.currency } : {}), ...(m.bare ? { bare: true } : {}), ...(m.note ? { note: m.note, asked: m.asked } : {}) });
  }

  // ── Invoices sent to ZATCA with another currency's amounts as riyals (the caller opts in) ──
  // `inp.zatcaForeign`: [{ order, currency }] (lib/zatca-qr.js reportedForeign).
  for (const m of Array.isArray(inp.zatcaForeign) ? inp.zatcaForeign : []) {
    const o = m && m.order;
    if (!o || !o.id) continue;
    items.push({ severity: 'warn', kind: 'zatca_currency', id: o.id, name: o.project || '', currency: m.currency || '' });
  }

  // ── Salla and Zid orders that may be billed with the tax twice (the caller opts in) ──
  // `inp.storeOver`: [{ order, platform, billed, reported, invoiced, currency }] (lib/store-order-job.js billedOver).
  for (const m of Array.isArray(inp.storeOver) ? inp.storeOver : []) {
    const o = m && m.order;
    if (!o || !o.id) continue;
    items.push({ severity: 'warn', kind: 'store_over', id: o.id, name: o.project || '', platform: m.platform, billed: m.billed,
      reported: m.reported, over: m.over, invoiced: m.invoiced === true, currency: m.currency || '' });
  }

  // ── Quotes a customer approved that wait on the shop (the caller opts in) ──
  // `inp.heldApprovals`: [{ order, line }] (lib/portal-owner.js responseFor `held`), the line already worded.
  for (const m of Array.isArray(inp.heldApprovals) ? inp.heldApprovals : []) {
    const o = m && m.order;
    if (!o || !o.id || !m.line) continue;
    items.push({ severity: 'warn', kind: 'approval_held', id: o.id, name: o.project || '', line: m.line });
  }

  // ── Customer pages the cloud refused to take (desktop only: the caller opts in) ──
  // `inp.portalNotUpdated`: the jobs whose portal page was given up on (lib/portal-refresh.js
  // pagesNotUpdated). A host that does not pass it lists nothing here, as before.
  for (const o of Array.isArray(inp.portalNotUpdated) ? inp.portalNotUpdated : []) {
    if (!o || !o.id) continue;
    items.push({ severity: 'warn', kind: 'portal', id: o.id, name: o.project || '' });
  }

  // ── A print the printer reported and Khayt couldn't put on a job (lib/lan-rest.js printerEventJob) ──
  // `printUnsure` on the machine: { event, at, jobs, file?, held? }. Until somebody moves one of those jobs, a day at most.
  for (const m of machines) {
    const u = m && m.printUnsure;
    const at = u ? Date.parse(u.at) : NaN;
    if (!u || !Array.isArray(u.jobs) || !u.jobs.length || !(now - at < DAY_MS)) continue;
    const stood = u.held ? ['on_hold'] : u.event === 'print_started' ? ['pending', 'queued'] : ['printing'];
    if (!u.jobs.every((id) => orders.some((o) => o && String(o.id) === id && stood.includes(o.status || 'pending') && (!o.machineId || o.machineId === m.id)))) continue;
    items.push({ severity: 'warn', kind: 'print_unsure', id: m.id, name: m.name || '', event: u.event, jobs: u.jobs.length, job: String((orders.find((o) => o && String(o.id) === u.jobs[0]) || {}).project || u.jobs[0]), file: typeof u.file === 'string' ? u.file : '', held: !!u.held });
  }

  // ── Work that has missed its promised date ──────────────────────────
  const overdue = [];
  for (const o of orders) {
    if (!isOpenOrder(o)) continue;
    const due = parseDay(o.dueDate);
    if (due === null || due >= today) continue;
    overdue.push({
      severity: 'warn',
      kind: 'order',
      id: o.id,
      name: o.project || '',
      dueDate: o.dueDate,
      daysLate: Math.round((today - due) / DAY_MS),
    });
  }
  // Latest-promised-first: the order that has been waiting longest leads.
  overdue.sort((a, b) => (b.daysLate - a.daysLate) || String(a.id).localeCompare(String(b.id)));
  items.push(...overdue);

  return { count: items.length, items };
}

/**
 * Finished work that was charged nothing and is still counted as trade.
 *
 * The shop's real book, Sep 2026: nineteen test prints finished at price 0,
 * each still counted as business, so the P&L read -495.8% while the dashboard
 * said "0 things need you". Either the jobs are a test, a gift or something for
 * the shop itself (so they are Not business), or somebody forgot to price
 * them. The shop has to decide which, so the dashboard asks.
 *
 * Kept OUT of `selectAttention` on purpose. Six desktop themes render that
 * list line by line and would print each of these as an overdue job. This is
 * one question about many jobs, and it is answered in one go.
 *
 * Counted: `completed` or legacy `delivered`, price 0 or missing, not voided,
 * not already `nonBusiness`. A quote or a split parent is never finished work.
 *
 * @param {object[]} orders
 * @returns {{count:number, ids:string[]}}
 */
function selectUnpricedFinished(orders) {
  const ids = [];
  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o || o.id == null) continue;
    if (o.status !== 'completed' && o.status !== 'delivered') continue;
    if (o.voidedAt) continue;
    if (o.nonBusiness === true) continue;
    const price = Number(o.price);
    if (Number.isFinite(price) && price > 0) continue;
    ids.push(String(o.id));
  }
  return { count: ids.length, ids };
}

const api = {
  OFFLINE_AFTER_MISSED_POLLS,
  machineState,
  selectAttention,
  selectUnpricedFinished,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.KhaytAttention = api;

})();
