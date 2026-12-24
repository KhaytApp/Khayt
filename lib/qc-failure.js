'use strict';

/**
 * A job that failed inspection.
 *
 * Three records, and each one is read by something different:
 *
 *   the ORDER      `qcStatus: 'fail'`, `qcFailedAt`, `qcAt`, the inspector.
 *                  `qcStatusOf` reads these, `computeQcMetrics` counts them,
 *                  and a failure that writes none of them is not counted as a
 *                  failure — it is not counted at all, so the pass rate is
 *                  computed over a shrinking subset of the shop's work.
 *   a DEFECT       what went wrong, how badly, and the note. The analytics
 *                  screen's defects-by-type table is built from these.
 *   a WASTE row    the filament the failed print consumed and what it cost.
 *                  The waste screen labels and filters by `failureType`, so
 *                  inventing a category puts a value there it cannot name.
 *
 * All three were written in two places — `renderer/order-flows.js` and
 * `renderer/bedready-queue.js` — and they had drifted. Bed Ready's defect
 * carried no `severity` and no `photoRef`, and it never set the inspector: a
 * failure recorded there answered "how bad was it" with `undefined`, for ever.
 *
 * PURE: no globals, no clock. The cost of the wasted filament is derived from
 * the spool it came off, which is why `ctx.inventory` is here — the same list
 * `lib/order-deduction.js` draws from.
 */
(function (global) {

  /** A material as it is shown: without the low-stock sign older versions saved with it (lib/invoice-document.js shownMaterial). */
  const shownMaterial = (m) => { const D = global.KhaytInvoiceDocument || (typeof require === 'function' ? require('./invoice-document.js') : null); return D ? D.shownMaterial(m) : m; };

  /**
   * The failure categories, from `renderer/waste.js`'s own labels.
   *
   * A category this list does not contain reaches the waste screen as a value
   * it cannot name, so the list IS the contract rather than a suggestion.
   */
  const FAILURE_TYPES = [
    'bed_adhesion', 'nozzle_jam', 'warping', 'stringing', 'operator_error',
    'design_issue', 'power_failure', 'material_quality', 'layer_shift', 'other',
  ];

  /** How badly. `major` is the default, because an unclassified failure that
   *  reads as minor is one nobody goes back to look at. */
  const SEVERITIES = ['major', 'minor'];

  const ctxOf = (ctx) => (ctx && typeof ctx === 'object' ? ctx : {});
  const arrayOf = (v) => (Array.isArray(v) ? v : []);
  const numberOf = (v) => {
    const n = +v;
    return Number.isFinite(n) ? n : 0;
  };

  /**
   * What the wasted filament cost, from the spool it came off.
   *
   * Nothing when no weight was recorded and nothing when the material is not on
   * the shelf: a cost invented from a spool that does not exist is worse than
   * an honest zero, which at least reads as "not measured".
   *
   * ── ONE RULE, NOT TWO ─────────────────────────────────────────────────────
   *
   * This used to divide the roll's price by `spool.weight` — what is LEFT, not
   * what was bought — so the plastic grew dearer every time somebody used some.
   * `lib/waste-entry.js` had exactly the same line and exactly the same defect,
   * and fixing one would have left the other: a QC failure and a waste entry
   * for the same 180 g off the same roll would then have cost different
   * amounts. It delegates now, so there is one answer.
   */
  function wasteCost(materialName, grams, inventory, reclaims) {
    const W = (typeof global !== 'undefined' && global.KhaytWasteEntry) || null;
    if (W && typeof W.costOf === 'function') {
      return W.costOf(materialName, grams, inventory, reclaims);
    }
    // Standalone fallback, kept correct rather than kept as it was.
    const g = Math.max(0, numberOf(grams));
    if (!materialName || g <= 0) return 0;
    const spool = arrayOf(inventory).find(i => i && i.material === materialName);
    if (!spool || numberOf(spool.cost) <= 0) return 0;
    const bought = numberOf(spool.spoolWeight) > 0
      ? numberOf(spool.spoolWeight) : numberOf(spool.weight);
    if (bought <= 0) return 0;
    return (numberOf(spool.cost) / bought) * g;
  }

  /**
   * Record a QC failure against a job.
   *
   * `failure`: `{ failureType, severity, reason, weight, inspector, photoRef }`.
   * `ctx`: `{ now, inventory, wasteLog, wasteId, defaultReason, settings,
   *           machines, today }`.
   *
   * The waste row is unshifted onto `ctx.wasteLog` when one is supplied — newest
   * first, the way the waste screen reads it. The order is mutated in place.
   *
   * A FAILED PRINT TAKES ITS FILAMENT OFF THE SHELF.
   *
   * It did not use to. The waste row recorded the grams and their cost and the
   * inventory was left alone — "unchanged accounting" — while the reprint later
   * deducted only its own. So the filament a failed attempt really burned
   * through never left the shelf, and a shop's stock read high by the grams of
   * every failure it had ever had.
   *
   * The grams come off the SAME spools a completion would have used, in the
   * same proportions, because that is what the printer was printing from. The
   * job is NOT marked `materialDeducted` — it is not done, and the reprint must
   * still deduct its own.
   *
   * `deducted` in the result says what actually came off, and `spools` which
   * ones, so a host that lets a shop undo the failure can put it back.
   */
  function record(order, failure, ctx) {
    const f = failure || {};
    const c = ctxOf(ctx);
    const nowIso = new Date(typeof c.now === 'number' ? c.now : Date.now()).toISOString();
    const failureType = canonicalFailureType(f.failureType);
    const severity = SEVERITIES.indexOf(f.severity) === -1 ? 'major' : f.severity;
    const reason = f.reason || '';
    const weight = Math.max(0, numberOf(f.weight));

    const waste = {
      id: c.wasteId || null,
      // The shop's LOCAL day, which every host passes as `today`. The UTC
      // day of the instant put a Riyadh failure before 03:00 on yesterday —
      // in the waste report, the month's P&L and the spool's usage history.
      date: (typeof c.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.today))
        ? c.today : nowIso.split('T')[0],
      material: shownMaterial(order.material) || '',
      machineId: order.machineId || null,
      weight: weight || 0,
      cost: wasteCost(shownMaterial(order.material), weight, c.inventory, c.reclaimsTax),
      reason: reason || c.defaultReason || '',
      orderId: order.id,
      failureType,
    };
    const log = c.wasteLog;
    if (Array.isArray(log)) log.unshift(waste);

    // The grams the failed attempt burned through, off the spools it was
    // printing from. `weight` is what the printer measured where a printer
    // measured it, and what the shop typed where it did not.
    const D = deduction();
    const taken = (D && weight > 0)
      ? D.deductActual(order, weight, {
          settings: c.settings, inventory: c.inventory, machines: c.machines,
          today: waste.date,
          // Each history line carries the entry's id, so deleting the failure
          // takes back its lines and not the job's own completion line.
          wasteId: waste.id,
        })
      : { deducted: 0, spools: [], drawn: [], nowLow: [] };
    // WHAT CAME OFF EACH SPOOL, so a host that undoes the failure can put the
    // right grams back on each. `spoolId` is kept alongside for the single-spool
    // case, which is what the waste screen's own delete has always read.
    if (taken.drawn.length) waste.drawn = taken.drawn.slice();
    if (taken.spools.length === 1) waste.spoolId = taken.spools[0];

    order.qcStatus = 'fail';
    order.qcFailedAt = nowIso;
    order.qcAt = nowIso;
    // The inspector who found it, or the one already on the job. Never blanked
    // by a caller that does not keep a roster.
    order.inspector = f.inspector || order.inspector || null;

    if (!Array.isArray(order.defects)) order.defects = [];
    order.defects.push({
      type: failureType,
      severity,
      note: reason,
      photoRef: f.photoRef || null,
      at: nowIso,
    });

    return {
      waste,
      deducted: taken.deducted,
      spools: taken.spools,
      nowLow: taken.nowLow,
      effects: [
        { type: 'save' },
        { type: 'render_waste' },
        { type: 'render_inventory' },
      ],
    };
  }

  /** The shelf rules, however this file happens to be loaded. */
  function deduction() {
    if (typeof global.KhaytOrderDeduction !== 'undefined') return global.KhaytOrderDeduction;
    try { return require('./order-deduction.js'); } catch (e) { return null; }
  }

  /**
   * The phone's older words for a failure (ios LogWasteSheet, before Dec 3), kept so the rows it
   * already wrote count under the right type everywhere (feature review, Dec 3). New phones write
   * the canonical keys. `layer_shift` is canonical itself.
   */
  const FAILURE_ALIASES = Object.freeze({ adhesion: 'bed_adhesion', clog: 'nozzle_jam', power: 'power_failure' });

  /** A stored failure type as the one canonical key: an alias mapped, anything unknown 'other'. */
  function canonicalFailureType(t) {
    const k = typeof t === 'string' ? t.trim() : '';
    if (Object.prototype.hasOwnProperty.call(FAILURE_ALIASES, k)) return FAILURE_ALIASES[k];
    return FAILURE_TYPES.indexOf(k) === -1 ? 'other' : k;
  }

  /**
   * MAY THIS JOB FAIL QC NOW? Only a job AT the QC stage that has not already
   * been scrapped. A job in QC is only ever failed, never cancelled (Turki,
   * Dec 16), and a job that is not in QC cannot fail an inspection it is not
   * having: a failure recorded on a printing or delivered job would count
   * against the pass rate for an inspection that never happened.
   * And not a job whose failure at THIS inspection is already recorded
   * (`failedThisRound`): a second one is a second waste row and the filament
   * off the shelf twice. Builds that wrote the failure and the move back to
   * Pending as two writes could leave such a job in QC (Fable on #3427); it
   * leaves QC by a plain move, with no new failure.
   * → { allowed: true } | { allowed: false, refusal: 'not_in_qc' | 'scrapped' | 'already_failed' }.
   * KhaytCore QcFailureBook.check is the Mac's twin; both are held to
   * test/fixtures/qc-fail-allowed-vectors.json.
   */
  function check(order) {
    const o = order && typeof order === 'object' ? order : {};
    if (o.status !== 'qc') return { allowed: false, refusal: 'not_in_qc' };
    if (o.scrapped === true) return { allowed: false, refusal: 'scrapped' };
    if (failedThisRound(o)) return { allowed: false, refusal: 'already_failed' };
    return { allowed: true };
  }

  /**
   * HAS THIS JOB ALREADY FAILED THE INSPECTION IT IS IN NOW? Its failure
   * (`qcStatus` 'fail', `qcFailedAt`) is at or after the last time it entered
   * QC (`statusHistory`'s last 'qc' entry). Nothing clears `qcStatus` when a
   * job comes back to QC, so a failure from an EARLIER round (sent back,
   * printed again, inspected again) is older than that entry and does not
   * count. A job with no 'qc' entry in its history cannot be placed in a
   * round, and is NOT counted as failed: refusing it would stop a real
   * failure ever being recorded on it, and the vectors pin that answer.
   * KhaytCore QcFailureBook.failedThisRound is the Mac's twin.
   */
  function failedThisRound(order) {
    const o = order && typeof order === 'object' ? order : {};
    if (o.qcStatus !== 'fail' || typeof o.qcFailedAt !== 'string') return false;
    const failed = Date.parse(o.qcFailedAt);
    if (failed !== failed) return false;   // NaN: not a time
    const h = Array.isArray(o.statusHistory) ? o.statusHistory : [];
    for (let k = h.length - 1; k >= 0; k--) {
      const e = h[k];
      if (!e || e.status !== 'qc') continue;
      const entered = typeof e.at === 'string' ? Date.parse(e.at) : NaN;
      return entered === entered && failed >= entered;
    }
    return false;
  }

  /**
   * HOW A QC FAILURE ENDS, and the only two ways it may: the shop's own QC
   * setting decides, as the desktop's Fail QC does. QC switched on: the job is
   * kept as a scrapped record in QC (lib/reprint.js markScrapped). QC switched
   * off: back to Pending, for a reprint, by the normal status move. A reprint
   * as a NEW job is priced, so it stays at the computer. Cancelled is never an
   * ending: a job in QC is failed, never cancelled (Turki, Dec 16).
   */
  const OUTCOMES = Object.freeze(['scrap', 'requeue']);
  /** The heaviest failure a request may name, in grams (100 kg): past it, a typo. */
  const MAX_GRAMS = 100000;
  const MAX_REASON = 500;
  const MAX_INSPECTOR = 120;

  /**
   * The heaviest failure THIS job can have, in grams: twice what the whole job
   * was estimated to use (a failed print gets through less than the job, and
   * twice leaves room for an estimate that ran short), never past MAX_GRAMS.
   * A job with no estimate is held to MAX_GRAMS alone. The desk form and the
   * route both ask this, so a typo that would empty the shelf is refused on
   * either. Whole grams, rounded up.
   */
  function maxWeightFor(order) {
    const D = deduction();
    const est = D && typeof D.estimatedGrams === 'function' ? +D.estimatedGrams(order) : 0;
    if (!Number.isFinite(est) || est <= 0) return MAX_GRAMS;
    return Math.min(MAX_GRAMS, Math.ceil(est * 2));
  }

  /**
   * A QC FAILURE ASKED FOR FROM ANOTHER DEVICE (`POST /api/orders/:id/qc-fail`,
   * lib/lan-rest.js orderQcFail; the Mac's LanServer mirrors it): what it may
   * do, decided before anything is written, in this order, the first refusal
   * answering:
   *
   *   400  bad_body               not one plain object
   *   400  cancel_not_an_outcome  `outcome` cancel / cancelled
   *   400  bad_outcome            any other `outcome` but scrap / requeue
   *   400  bad_weight             not a number of grams, 0 or more; or past
   *                               `maxWeightFor(order)`, with params { max }
   *   400  severity_required      no `severity` (missing, null or empty): the phone
   *                               asks for one, and a failure is never filed as major
   *                               on the phone's silence (Dev Hub, Dec 20)
   *   400  bad_severity           not one of SEVERITIES
   *   409  <check refusal>        not_in_qc, scrapped, … (`check`, the desktop's own)
   *   409  outcome_changed        the phone asked for the other ending: the
   *                               shop changed its QC setting since it read it
   *   409  inspector_required     QC on, an inspector required, none named
   *   400  unknown_inspector      an inspector named who is not on the shop's
   *                               roster (`ctx.roster`, its active operator ids)
   *   409  <gate code>            QC off: the move back to Pending is refused
   *                               (`ctx.gate(order, 'pending')`, lib/order-status.js)
   *
   * `body`: `{ failureType, severity, reason, weight, inspector, outcome }`,
   * every field optional; `outcome` is what the phone showed, checked, never
   * obeyed. `ctx`: `{ settings, gate, roster }`; with no `roster`, any name is taken.
   * → `{ ok: false, status, code, params? }` | `{ ok: true, ending, failure }`,
   * `failure` being what `record` takes. Pure. test/fixtures/qc-fail-route-vectors.json.
   */
  function plan(order, body, ctx) {
    const c = ctxOf(ctx);
    const no = (status, code, params) => (params ? { ok: false, status, code, params } : { ok: false, status, code });
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    if (!b) return no(400, 'bad_body');
    const asked = b.outcome === undefined || b.outcome === null || b.outcome === '' ? null : b.outcome;
    if (asked !== null) {
      if (asked === 'cancel' || asked === 'cancelled') return no(400, 'cancel_not_an_outcome');
      if (OUTCOMES.indexOf(asked) === -1) return no(400, 'bad_outcome');
    }
    let weight = 0;
    if (b.weight !== undefined && b.weight !== null && b.weight !== '') {
      const n = typeof b.weight === 'number' ? b.weight
        : (typeof b.weight === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(b.weight) ? +b.weight : NaN);
      if (!Number.isFinite(n) || n < 0) return no(400, 'bad_weight');
      const max = maxWeightFor(order);
      if (n > max) return no(400, 'bad_weight', { max });
      weight = n;
    }
    if (b.severity === undefined || b.severity === null || b.severity === '') return no(400, 'severity_required');
    if (SEVERITIES.indexOf(b.severity) === -1) return no(400, 'bad_severity');
    const severity = b.severity;
    const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const inspector = text(b.inspector, MAX_INSPECTOR) || null;
    const allowed = check(order);
    if (!allowed.allowed) return no(409, allowed.refusal);
    const qc = (c.settings && typeof c.settings.qc === 'object' && c.settings.qc) || {};
    const ending = qc.enabled ? 'scrap' : 'requeue';
    if (asked !== null && asked !== ending) return no(409, 'outcome_changed', { ending });
    if (qc.enabled && qc.requireInspector && !inspector) return no(409, 'inspector_required');
    // The inspector is someone on the shop's roster, as the desk's and the phone's pickers offer
    // (the book's active operators): a free name would put a person nobody employs on the job
    // and on its waste row (Fable on #3432, L3).
    if (inspector && Array.isArray(c.roster) && c.roster.indexOf(inspector) === -1) return no(400, 'unknown_inspector');
    if (ending === 'requeue' && typeof c.gate === 'function') {
      const g = c.gate(order, 'pending') || {};
      if (!g.ok) {
        const block = g.block || {};
        return no(409, block.code || 'move_refused', block.params && typeof block.params === 'object' ? block.params : {});
      }
    }
    return {
      ok: true,
      ending,
      failure: {
        failureType: canonicalFailureType(b.failureType),
        severity,
        reason: text(b.reason, MAX_REASON),
        weight,
        inspector,
      },
    };
  }

  const api = { FAILURE_TYPES, FAILURE_ALIASES, SEVERITIES, OUTCOMES, MAX_GRAMS, maxWeightFor, wasteCost, record, canonicalFailureType, check, failedThisRound, plan };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytQcFailure = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
