'use strict';
(function () {

/**
 * Payment-plan SCHEDULE math — pure arithmetic over an order's payment plan.
 *
 * Spec: docs/KHAYT-3.0-PAYMENTS-SPEC.md. This module builds and reasons about an
 * `order.paymentPlan.schedule[]` of dated amounts and returns the numbers the
 * renderer feeds into the existing money flow. It is intentionally side-effect
 * free (inject `now`, no fs/renderer imports) so it can be unit-tested in
 * isolation and reused anywhere.
 *
 * IMPORTANT — this module is NOT a second ledger. `payStatus(order)`
 * (renderer/app-helpers.js) remains the single source of truth for
 * paid/partial/unpaid, deriving from price/paidAmount/giftCardDiscount/
 * creditNotes[]. We do NOT duplicate or replace it. We only:
 *   - build a schedule that sums EXACTLY to `total` (2-dp money), and
 *   - sum/inspect that schedule (scheduled/collected/remaining/nextDue/due).
 * The renderer maps a collected schedule onto `paidAmount`; `payStatus`/
 * `orderOwedBase` react as they already do.
 *
 * Money model: SAR, VAT-inclusive, rounded to 2 decimal places. The deposit (if
 * any) is installment 0, due immediately; the remainder is split evenly across
 * `installments`, with the LAST regular installment absorbing the rounding so the
 * schedule sums to `total` to the cent — no money is created or lost.
 */

const DAY_MS = 86400000;

/** Round a number to 2 decimal places (money), avoiding binary float drift. */
function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Round at `digits` places, half away from zero: a plan is in the JOB's currency, and a dinar has
 * three places and a yen none (#3192 review: a KWD 100.125 plan came out 33.38 × 3 = 100.14, a JPY
 * one 333.33).
 * EXACTLY lib/currencies.js toMinor's rule (#3227 review): round(|n| × 10^digits) on the IEEE double,
 * with the sign put back, then divided back. No nudge: 1.005 SAR is 1.00 here as it is in toMinor, so
 * a plan and every other money figure round the same way.
 */
function roundAt(n, digits) {
  const d = Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : 2;
  const m = Math.pow(10, d);
  const v = Number(n) || 0;
  const whole = Math.round(Math.abs(v) * m);
  return (v < 0 ? -whole : whole) / m;
}
/** Half of the job's smallest unit: the tolerance for every "is it covered / owed / nothing" (#3227 review). */
const halfUnit = (places) => 0.5 / Math.pow(10, Number.isInteger(places) && places >= 0 && places <= 4 ? places : 2);
/** Sums and comparisons with no job at hand: thousandths hold every currency's places exactly. */
const milli = (n) => roundAt(n, 3);

/** The places of a job's currency (its own, else its customer's, else the shop's): 2 when unknown. */
function digitsFor(order, ctx) {
  const M = libOf('KhaytOrderMoney', './order-money.js');
  const Cur = libOf('KhaytCurrencies', './currencies.js');
  const code = M && M.orderCurrency ? M.orderCurrency(order, Object.assign({ settings: {}, clients: [] }, ctx || {})) : (order && order.currency);
  const fallback = ctx && ctx.settings && ctx.settings.currency;
  const d = Cur && Cur.minorDigits ? Cur.minorDigits(code || fallback || '') : 2;
  return Number.isInteger(d) && d >= 0 ? d : 2;
}

/** Coerce to a finite, non-negative number (0 on garbage). */
function pos(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Normalize a date input to an ISO 'YYYY-MM-DD' day string. */
/**
 * The calendar day a Date falls on IN THE USER'S OWN TIMEZONE.
 *
 * toISOString() converts to UTC first, which shifts the day backwards for any timezone
 * ahead of UTC. Riyadh is UTC+3, so a plan built between 00:00 and 03:00 local dated its
 * deposit and first installment YESTERDAY — instantly overdue the moment it was created.
 */
function localIsoDay(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toIsoDay(input) {
  if (!input) return null;
  if (input instanceof Date) return localIsoDay(input);
  const s = String(input);
  // Already a 'YYYY-MM-DD' (or longer ISO) string — keep the day part.
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : localIsoDay(d);
}

/** Add `days` to an ISO day string, returning a new ISO day string. */
function addDays(isoDay, days) {
  const base = isoDay ? new Date(`${toIsoDay(isoDay)}T00:00:00.000Z`) : new Date();
  return new Date(base.getTime() + (Number(days) || 0) * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Build a payment-plan schedule.
 *
 * @param {object} opts
 * @param {number} opts.total            Plan total (SAR, VAT-inclusive).
 * @param {number} [opts.depositAmount]  Up-front deposit; becomes installment 0,
 *                                        due immediately, when > 0.
 * @param {number} opts.installments     How many regular installments split the
 *                                        remainder (after the deposit).
 * @param {string|Date} [opts.firstDueDate] Due date of the first regular
 *                                        installment (ISO day or Date). Defaults
 *                                        to today (the injected/system date).
 * @param {number} [opts.intervalDays]   Days between regular installments.
 * @returns {Array<{dueDate:string, amount:number, paidAt:null}>}
 *   A schedule whose amounts sum EXACTLY to `total` (to the cent). The deposit,
 *   when present, is the first entry (dueDate = today). The last regular entry
 *   absorbs any rounding remainder.
 */
function buildSchedule({ total, depositAmount = 0, installments, firstDueDate, intervalDays, digits = 2 } = {}) {
  const r = (n) => roundAt(n, digits);
  const unit = 1 / Math.pow(10, Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : 2);
  const grandTotal = r(pos(total));
  const deposit = Math.min(r(pos(depositAmount)), grandTotal);
  let count = Math.max(0, Math.trunc(Number(installments) || 0));
  const interval = Number(intervalDays) || 0;
  const today = toIsoDay(new Date());

  const schedule = [];

  // Deposit is installment 0 — due immediately — when > 0.
  if (deposit > 0) {
    schedule.push({ dueDate: today, amount: deposit, paidAt: null });
  }

  const remainder = r(grandTotal - deposit);

  if (count <= 0 || remainder <= 0) {
    return schedule;
  }

  // NO ROW OF NOTHING (#3192 review: 0.02 owed in three made a row of 0.00): never more rows than
  // there are smallest units to share.
  count = Math.min(count, Math.max(1, Math.round(remainder / unit)));
  // Split the remainder evenly; the LAST entry absorbs the rounding so the whole schedule sums to
  // `total` exactly, at the job's places. Rounded half up, the share could leave the last row with
  // nothing or less; then it is rounded down instead, and the last row takes the rest.
  let per = r(remainder / count);
  if (r(remainder - per * (count - 1)) < unit - 1e-9) per = Math.floor(remainder / count / unit + 1e-9) * unit;
  per = r(per);
  const start = toIsoDay(firstDueDate) || today;

  let scheduledSoFar = 0;
  for (let i = 0; i < count; i += 1) {
    const isLast = i === count - 1;
    const amount = isLast ? r(remainder - scheduledSoFar) : per;
    scheduledSoFar = r(scheduledSoFar + amount);
    schedule.push({
      dueDate: i === 0 ? start : addDays(start, interval * i),
      amount,
      paidAt: null,
    });
  }

  return schedule;
}

/** Sum of all scheduled amounts (== `total` for a built schedule). */
function scheduledTotal(schedule) {
  if (!Array.isArray(schedule)) return 0;
  return milli(schedule.reduce((sum, e) => sum + (Number(e && e.amount) || 0), 0));
}

/** Sum of amounts whose `paidAt` is set (i.e. collected). */
function collectedTotal(schedule) {
  if (!Array.isArray(schedule)) return 0;
  return round2(schedule.reduce(
    (sum, e) => sum + (e && e.paidAt ? (Number(e.amount) || 0) : 0),
    0,
  ));
}

/**
 * Plan balance snapshot.
 * @returns {{ scheduled:number, collected:number, remaining:number,
 *             nextDue:{dueDate:string, amount:number}|null }}
 *   `remaining` = scheduled − collected (clamped to >= 0). `nextDue` is the
 *   earliest unpaid entry (by dueDate, then schedule order), or null when none.
 */
function planBalance(schedule) {
  const scheduled = scheduledTotal(schedule);
  const collected = collectedTotal(schedule);
  const remaining = round2(Math.max(0, scheduled - collected));

  let nextDue = null;
  if (Array.isArray(schedule)) {
    const unpaid = schedule
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e && !e.paidAt);
    unpaid.sort((a, b) => {
      const da = a.e.dueDate || '';
      const db = b.e.dueDate || '';
      if (da !== db) return da < db ? -1 : 1;
      return a.i - b.i; // stable: earlier schedule position wins on a tie
    });
    if (unpaid.length) {
      nextDue = { dueDate: unpaid[0].e.dueDate, amount: unpaid[0].e.amount };
    }
  }

  return { scheduled, collected, remaining, nextDue };
}

/**
 * Mark a single installment collected. Pure — returns a NEW schedule (and new
 * entry objects), never mutating the input.
 * @param {Array} schedule
 * @param {number} index   Index of the entry to mark paid.
 * @param {string|Date} paidIso  When it was collected (ISO day; defaults today).
 * @returns {Array} a new schedule.
 */
function markInstallmentPaid(schedule, index, paidIso) {
  if (!Array.isArray(schedule)) return [];
  const paidAt = toIsoDay(paidIso) || toIsoDay(new Date());
  return schedule.map((entry, i) => {
    if (i !== index || !entry) return entry;
    return { ...entry, paidAt };
  });
}

/**
 * Unpaid entries that are due (dueDate <= now), earliest first. "Due" includes
 * overdue. Entries without a dueDate are never considered due here.
 * @param {Array} schedule
 * @param {string|Date} now  The injected current time.
 * @returns {Array} unpaid, due entries sorted by dueDate ascending.
 */
/**
 * Instalment plans that ask for more than the order still owes.
 *
 * The generator used to split the order's GROSS PRICE, ignoring anything already
 * paid — so a SAR 3,000 job with a SAR 1,000 deposit became three payments of
 * SAR 1,000, billing SAR 3,000 against SAR 2,000 outstanding. That is fixed for
 * new plans; the ones already written to disk still say what they said.
 *
 * These are NOT rewritten. A schedule is an agreement the shop may have put in
 * writing to a customer, and silently changing the amounts would be a worse
 * thing to do than saying so. The deposit migration in lib/split-order.js is
 * different in kind: there the money was already RECORDED and only needed
 * attributing to the right rows, which is arithmetic, not a renegotiation.
 *
 * Unpaid rows only. What the customer has already handed over is not something
 * to flag, and a plan the shop has been working through is exactly where a
 * surprise edit would do the most damage.
 *
 * @param {object[]} orders the print log
 * @returns {{id:string, project:string, scheduled:number, owed:number, over:number}[]}
 */
function overBilledPlans(orders, ctx) {
  if (!Array.isArray(orders)) return [];
  // With the shop's settings and customers (money fuzz p2), what is owed is owedNow's answer: tax on
  // top, a carry from a voided invoice and the job's own currency included. The book is `orders`.
  const full = ctx && ctx.settings ? Object.assign({}, ctx, { orders }) : null;
  const out = [];
  for (const o of orders) {
    if (!o || typeof o !== 'object' || !Array.isArray(o.instalments) || !o.instalments.length) continue;
    if (full && planFrozen(o)) continue;   // a voided or cancelled job's plan is not chased at all
    const paid = +o.paidAmount || 0;
    const credited = (o.creditNotes || []).reduce((s, c) => s + (+c.amount || 0), 0);
    const gift = +o.giftCardDiscount || 0;
    // Nothing was paid up front, so the plan cannot have double-counted a deposit.
    if (!full && paid <= 0 && credited <= 0 && gift <= 0) continue;
    const owed = full ? owedNow(o, full) : round2(Math.max(0, (+o.price || 0) - paid - credited - gift));
    const outstandingRows = o.instalments.filter((i) => i && !i.paid);
    const scheduled = round2(outstandingRows.reduce((s, i) => s + (+i.amount || 0), 0));
    // A cent of rounding is not an over-bill.
    if (scheduled - owed <= 0.01) continue;
    out.push({
      id: String(o.id || ''),
      project: String(o.project || o.jobNumber || o.id || ''),
      scheduled,
      owed,
      over: round2(scheduled - owed),
    });
  }
  return out;
}

function dueInstallments(schedule, now) {
  if (!Array.isArray(schedule)) return [];
  const today = toIsoDay(now) || toIsoDay(new Date());
  return schedule
    .filter(e => e && !e.paidAt && e.dueDate && toIsoDay(e.dueDate) <= today)
    .slice()
    .sort((a, b) => {
      const da = toIsoDay(a.dueDate);
      const db = toIsoDay(b.dueDate);
      if (da !== db) return da < db ? -1 : 1;
      return 0;
    });
}

/**
 * The clock, as a LOCAL Date — from a Date, a 'YYYY-MM-DD' day, or nothing.
 *
 * `new Date('2026-01-31')` is UTC midnight, which is the 30th anywhere west of
 * Greenwich and the 31st here — a plan's first payment landing a day early or
 * late depending on where the shop is. A day string is read as that day in the
 * shop's own calendar, which is the only reading that matches how it was
 * written. The macOS app passes one; the renderer passes a Date.
 */
function localDate(input) {
  if (input instanceof Date) return input;
  if (typeof input === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(input);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  return new Date();
}

/**
 * The plan a shop is offered when it asks for one: three payments, a month
 * apart, covering what the job STILL OWES.
 *
 * ── WHY THE DATE ARITHMETIC IS HERE AND NOT AT THE CALLER ─────────────────
 *
 * `new Date(2026, 1, 31)` is the 3rd of March, silently — so a plan generated
 * on the 31st skipped February altogether and asked for its first payment two
 * months out. The clamp below is the fix, and it lives in the shared rule
 * because a second host writing the same three lines would reintroduce the
 * same bug on its own schedule.
 *
 * The FIRST payment falls a month from today (calendar month, clamped to that
 * month's length); the rest follow at `intervalDays`. That difference — one
 * calendar month, then fixed intervals — is what the Electron plan generator
 * has always done, and it is deliberate: a shop says "next month, then every
 * thirty days", not "every thirty days starting in thirty".
 *
 * @param {object} opts
 * @param {number} opts.owed     What the order still owes — NOT its gross
 *                               price. A job with a deposit already taken
 *                               produced a schedule billing that deposit a
 *                               second time.
 * @param {Date|string} [opts.today] Injected clock — a Date, or a
 *                               'YYYY-MM-DD' day in the shop's own calendar.
 * @param {number} [opts.installments] How many payments (default 3).
 * @param {number} [opts.intervalDays] Days between them after the first
 *                               (default 30).
 * @returns {Array<{dueDate:string, amount:number, paidAt:null}>} a schedule,
 *   empty when nothing is owed.
 */
function monthlyPlan({ owed, today, installments = 3, intervalDays = 30, digits = 2 } = {}) {
  const total = roundAt(pos(owed), digits);
  if (total <= 0) return [];
  const now = localDate(today);
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  // Day 0 of the month AFTER the target is the target month's last day.
  const lastDay = new Date(year, month + 1, 0).getDate();
  const firstDueDate = localIsoDay(new Date(year, month, Math.min(now.getDate(), lastDay)));
  return buildSchedule({
    total, depositAmount: 0, installments, firstDueDate, intervalDays, digits,
  });
}

/**
 * What an order's cash figures become once its plan rows are marked collected.
 *
 * ── THE TWO WAYS THIS HAS DESTROYED MONEY ─────────────────────────────────
 *
 * `paidAmount` is the authoritative CASH figure: the deposit is written
 * straight into it when the order is taken, and `payStatus()`/`orderOwedBase()`
 * both read it.
 *
 *   1. Assigning the collected instalment total OVER it destroyed the deposit.
 *      A freshly generated plan has nothing collected, so a SAR 500 deposit
 *      vanished with no ledger entry the moment the order was saved.
 *
 *   2. `Math.max(paidAmount, collected)` was right only while the generator
 *      spanned the GROSS price. Against a plan covering the BALANCE it leaves
 *      the deposit uncounted forever: a customer who has paid in full is
 *      chased for the deposit they started with.
 *
 * `instalmentBase` is the cash the order held when the plan was generated,
 * written only by the generator. A plan made before it existed — or built by
 * hand, whose amounts mean whatever the shop decided — has none and keeps the
 * old rule, which is the right one for a schedule spanning the whole price.
 *
 * The `Math.max` that remains is not belt-and-braces: `paidAmount` can have
 * GROWN since the plan was made — cash taken at the counter and typed straight
 * in — and `base + collected` would then be lower than what the order already
 * holds. That is the bug money-integrity.test.js exists to catch, and it
 * caught it.
 *
 * Settled against the ORDER PRICE, not the instalment total. Instalment
 * amounts are freely editable, so a partial plan (two SAR 100 rows on a
 * SAR 2,000 order) marked paid reported the whole order as settled — and
 * `paymentStatus` is what the payment_received/paid webhooks carry.
 *
 * @param {object} opts
 * @param {number} opts.price          The order's price.
 * @param {number} opts.paidAmount     What the order already holds.
 * @param {Array} opts.instalments     Rows of `{amount, paid}`.
 * @param {number} [opts.instalmentBase] Cash held when the plan was generated.
 * @param {number} [opts.giftCardDiscount] Gift card spent on the order.
 * @param {number} [opts.credited]  Credit notes against it.
 * @param {number} [opts.due]       What the order is BILLED, when that is not
 *                                  the price — an exclusive shop's price + tax
 *                                  (`KhaytOrderMoney.orderGrossRaw`).
 * @returns {{paidAmount:number, paymentStatus:string, collected:number}}
 *
 * ── A GIFT CARD IS A TENDER, AND THE PLAN DOES NOT COVER IT ──────────────
 *
 * A plan is generated over what is OWED — price less the gift card and the
 * credit notes — so collecting every row of it brings the CASH to
 * price − gift card. Judged against the bare price, that order stayed
 * "partial" for ever: a 500 job with a 100 card and a 400 plan, fully
 * collected, was chased for the 100 the card had already paid. Settled is
 * judged the way `KhaytOrderPayment.statusOf` judges it: cash + gift card
 * against what is billed less credit notes.
 */
/**
 * WHAT A PAID ROW HOLDS (#3233 review, Dec 10). A row is the plan's figure (`amount`); when it is
 * collected short (the job owed less than the row: a carry, a credit note), `taken` stamps the money
 * the row actually holds: its own payment plus any money from outside the plan it absorbed (`part`).
 * Every sum of what the rows have received reads this, never `amount`: the plan_recorded floor, the
 * money outside the plan (allocate), the base and collectionTotals. A row with no `taken` (every row
 * recorded before this, a legacy tick) reads its amount, exactly as before.
 */
// A stamped `taken` is a finite, non-negative NUMBER, or a plain decimal string an older book may hold.
// Anything else (' ', [], true, an object, a negative) is no stamp at all, and the row reads its amount
// (#3236 review LOW: Number(' '), Number([]) and Number(true) all passed as stamps).
const TAKEN_TEXT = /^\s*\d+(?:\.\d+)?\s*$/;
function hasTaken(r) {
  if (!r) return false;
  const t = r.taken;
  if (typeof t === 'number') return Number.isFinite(t) && t >= 0;
  return typeof t === 'string' && TAKEN_TEXT.test(t);
}
/**
 * What a paid row holds: its stamp, never more than its own figure (a stamp above it is capped), or its
 * figure. The figure itself counts only as a finite amount of at least nothing (#3242 review LOW): a
 * negative figure read negative, and a text that overflows ('1e400') read Infinity.
 */
function rowFigure(r) {
  const n = Number(r && r.amount);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function rowTaken(r) {
  if (!r) return 0;
  const amount = rowFigure(r);
  return hasTaken(r) ? Math.min(Number(r.taken), amount) : amount;
}

/**
 * Does the plan have its starting point? A finite base of at least nothing (#3242 review LOW): a NaN or a
 * negative passes `typeof === 'number'`, and the dialog, applyPlan and the collect paths now read it alike.
 */
function hasBase(order) {
  const b = order && order.instalmentBase;
  return typeof b === 'number' && Number.isFinite(b) && b >= 0;
}

function collectionTotals({
  price, paidAmount, instalments, instalmentBase, giftCardDiscount, credited, due,
} = {}) {
  const held = Number(paidAmount) || 0;
  const rows = Array.isArray(instalments) ? instalments : [];
  const collected = round2(rows.reduce(
    (sum, ins) => sum + (ins && ins.paid ? rowTaken(ins) : 0), 0,
  ));
  const fromPlan = hasBase({ instalmentBase })
    ? round2(instalmentBase + collected)
    : collected;
  const paid = Math.max(held, fromPlan);
  const billed = (typeof due === 'number' && due >= 0) ? due : (Number(price) || 0);
  const owed = Math.max(0, billed - pos(credited));
  const tendered = paid + pos(giftCardDiscount);
  const paymentStatus = tendered <= 0
    ? 'unpaid'
    : (owed > 0 && tendered + 0.005 >= owed ? 'paid' : 'partial');
  return { paidAmount: paid, paymentStatus, collected };
}

// ── Saving a plan, and collecting one of its payments (Dev Hub, Nov 18) ───
//
// The editor's "Mark paid" flipped a flag on a row, and its save rewrote
// paidAmount from the flags (collectionTotals): money on the books with no
// payment recorded, and a click away from moving again. Now the plan is only
// the SCHEDULE. applyPlan saves its rows and never touches paidAmount; a row
// is paid only by recordRowPayment, which records the money through
// lib/order-payment.js recordPayment (its clamp, its status, its effects).
//
// Rows already ticked paid in a book from before keep their tick: they are
// paid and locked exactly like a recorded one, and named for what they are,
// 'legacy' (marked paid, no payment recorded). Nothing is rewritten, and the
// job's paidAmount stays as it is.

function libOf(name, file) {
  const g = typeof globalThis !== 'undefined' ? globalThis[name] : undefined;
  if (g) return g;
  if (typeof require === 'function') { try { return require(file); } catch (_) { /* not bundled here */ } }
  return null;
}
/**
 * Why a job's PLAN may not change, or null. Only a voided or cancelled job:
 * a credit note or a ZATCA report does not stop money still owed from being
 * scheduled (2,120 with 500 credited still owes 620; money review, Nov 18).
 */
function planFrozen(order) {
  const o = order || {};
  if (o.voidedAt) return 'voided';
  if (o.status === 'cancelled') return 'cancelled';
  return null;
}
/**
 * Why a PAYMENT may not be recorded on the job, or null: a voided or
 * cancelled job, a quote ('quote'), or one that can owe nothing at all
 * (lib/order-money.js owesAtAll: credited in full, not earning: 'nothing_owed').
 */
function paymentFrozen(order) {
  const o = order || {};
  const plan = planFrozen(o);
  if (plan) return plan;
  if (o.status === 'quote') return 'quote';
  const M = libOf('KhaytOrderMoney', './order-money.js');
  if (M && M.owesAtAll && !M.owesAtAll(o)) return 'nothing_owed';
  return null;
}
/** 'recorded' (paid through a recorded payment), 'legacy' (ticked paid, no payment recorded) or 'open'. */
function rowState(row) {
  if (!row || !row.paid) return 'open';
  return row.recorded === true ? 'recorded' : 'legacy';
}
/** The cash the job can still take (lib/order-payment.js cashDue less what is paid), to the cent. */
function owedNow(order, ctx) {
  const P = libOf('KhaytOrderPayment', './order-payment.js');
  // Unrounded (cashDueRaw): cashDue is at two places, and a dinar job owes to the fils (#3192 review).
  const cash = P && P.cashDueRaw ? P.cashDueRaw(order, ctx).cash : P && P.cashDue ? P.cashDue(order, ctx).cash : (Number(order && order.price) || 0);
  // The cash is rounded at the job's places FIRST, then what is paid comes off it (#3227 re-check): as
  // main always did. Rounding the difference once instead put a half-halala bill 0.01 lower once a
  // deposit came off (771.425 − 307.44 read 463.98, not 463.99), and stored plans were refused.
  const places = digitsFor(order, ctx);
  return roundAt(Math.max(0, roundAt(cash, places) - (Number(order && order.paidAmount) || 0)), places);
}
// Compared in thousandths: a dinar row's third place is part of what it is.
const keyOf = (r) => JSON.stringify([r.id, milli(Number(r.amount) || 0), r.dueDate || '', r.note || '', !!r.paid, r.paidAt || null, r.recorded === true, r.method || null,
  hasTaken(r) ? milli(Number(r.taken)) : null]);

/**
 * Save a job's plan: `rows` is the whole schedule as the dialog holds it.
 * Refused, with nothing written:
 *   'voided'/'cancelled' planFrozen: only these stop a plan;
 *   'paid_row_locked'    a paid row (recorded or legacy) was changed or removed;
 *   'paid_needs_payment' a new row arrives paid (a row is paid by a payment);
 *   'bad_amount'         an amount that is not a number 0 or more;
 *   'over_owed'          the unpaid rows ask for more than the job still owes
 *                        (`over` says by how much). Under is allowed.
 * paidAmount and paymentStatus are never touched.
 */
function applyPlan(order, rows, ctx) {
  const frozen = planFrozen(order);
  if (frozen) return { ok: false, reason: frozen };
  const places = digitsFor(order, ctx);
  const half = halfUnit(places);
  const next = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const old = Array.isArray(order.instalments) ? order.instalments.filter(Boolean) : [];
  for (const p of old.filter((r) => r.paid)) {
    const kept = next.find((r) => r.id === p.id);
    if (!kept || keyOf(kept) !== keyOf(p)) return { ok: false, reason: 'paid_row_locked' };
  }
  for (const r of next) {
    if (r.paid && !old.some((p) => p.paid && p.id === r.id)) return { ok: false, reason: 'paid_needs_payment' };
    if (r.paid) continue;  // a paid row is copied through as it was, whatever it holds
    // A payment of nothing is not a payment: recorded, it would still fire the
    // payment email, the webhook and an accounting entry (money review, Nov 18).
    // ROUNDED FIRST, at the job's places (#3227 review): 0.4 yen is a row of nothing, so it is refused
    // here rather than saved as 0 and refused on the next save.
    const n = Number(r.amount);
    if (!Number.isFinite(n) || roundAt(n, places) <= 0) return { ok: false, reason: 'bad_amount' };
  }
  // What the unpaid rows still ask for (rows not paid, and covered rows the
  // money behind them no longer pays: reopened), less the money already
  // recorded outside the plan, which pays them down: whole rows it covers AND
  // the part of the next one.
  const al = allocate(Object.assign({}, order, { instalments: next }), ctx);
  const outside = Math.max(0, al.unallocated);
  const unpaid = roundAt(next.filter((r, i) => !r.paid || al.rows[i].reopened).reduce((s, r) => s + (Number(r.amount) || 0), 0) - outside, places);
  const owed = owedNow(order, ctx);
  if (unpaid > owed + half - 1e-9) return { ok: false, reason: 'over_owed', over: roundAt(unpaid - owed, places) };
  const before = JSON.stringify([order.instalments, order.instalmentBase]);
  if (!next.length) {
    delete order.instalments;
    delete order.instalmentBase;
  } else {
    // The cash the job already held when the plan was made: for a new plan,
    // and for a plan from before the base was kept (delta review: without it
    // every payment outside the plan counted twice), what is paid less the
    // plan's paid rows. Kept as it is otherwise.
    if (!old.length || !hasBase(order)) {
      const paidRows = next.filter((r) => r.paid).reduce((sum, r) => sum + rowTaken(r), 0);
      order.instalmentBase = milli(Math.max(0, (Number(order.paidAmount) || 0) - paidRows));
    }
    order.instalments = next.map((r) => {
      // A row that has not changed is copied through BYTE FOR BYTE, as stored:
      // a paid or legacy row from an older book keeps its exact shape (no
      // dueDate or note added, '373.34' left a string), so an untouched plan
      // reports changed: false (money review, Nov 18).
      const same = old.find((p) => p.id === r.id && keyOf(p) === keyOf(r));
      if (same) return JSON.parse(JSON.stringify(same));
      const out = { id: r.id, amount: roundAt(Number(r.amount) || 0, places), dueDate: r.dueDate || '', note: r.note || '', paid: !!r.paid, paidAt: r.paidAt || null };
      if (r.recorded === true) out.recorded = true;
      if (r.method) out.method = r.method;
      if (r.paid && hasTaken(r)) out.taken = roundAt(Number(r.taken), places);
      return out;
    });
  }
  return { ok: true, changed: JSON.stringify([order.instalments, order.instalmentBase]) !== before };
}

// ── Money recorded outside the plan (Dev Hub option 1, Nov 18) ──────────
//
// A payment recorded as a TOTAL (the phone, the Mac, the desktop's own Record
// payment) moves paidAmount and ticks no row. That money is UNALLOCATED:
// paidAmount − (instalmentBase + the paid rows). It covers the oldest unpaid
// rows first, a row only when it covers all of it, and stops at the first it
// cannot cover. A covered row is never chased by a reminder, cannot be
// recorded again ('use_recorded'), and the shop can stamp it paid with no
// money moving (coverRow). One function says all of this, so the dialog,
// recordRowPayment and the reminders cannot drift.
//
// A plan with no instalmentBase (made before the base was kept) cannot tell
// its deposit from plan money, so nothing is covered on it: unallocated 0.

/**
 * Each row's state and the unallocated money: { unallocated, known, rows:
 * [{ id, state: 'recorded' | 'legacy' | 'covered' | 'open', part, reopened }] }.
 *
 * REOPENING (delta review): when the payment total is corrected DOWN after a
 * row was covered, unallocated goes below 0 and money is owed that no row
 * asks for. Rows that were only COVERED (stamped with no money of their own:
 * covered: true) reopen, newest first, until it is not; they are 'open'
 * again, and reminders chase them. A row paid by a real recorded payment
 * never reopens.
 *
 * `part`: what money recorded outside the plan already pays of the first open
 * row it cannot cover whole; recordRowPayment takes only the rest.
 */
function allocate(order, ctx) {
  const o = order || {};
  // Half the job's smallest unit (#3227 review): 0.005 called a 33.330 payment enough for a 33.333
  // dinar row, and 0.004 dinar owed covered with no money in.
  const half = halfUnit(digitsFor(o, ctx));
  const rows = (Array.isArray(o.instalments) ? o.instalments : []).filter(Boolean);
  const known = hasBase(o);
  const paidRows = milli(rows.filter((r) => r.paid).reduce((sum, r) => sum + rowTaken(r), 0));
  let unallocated = known ? milli((Number(o.paidAmount) || 0) - o.instalmentBase - paidRows) : 0;
  const due = (r) => toIsoDay(r.dueDate) || '9999-12-31';
  const reopened = new Set();
  if (unallocated < -half) {
    const onlyCovered = rows.map((r, i) => ({ r, i })).filter((x) => x.r.paid && x.r.covered === true)
      .sort((a, b) => (due(a.r) !== due(b.r) ? (due(a.r) > due(b.r) ? -1 : 1) : b.i - a.i));
    for (const { r, i } of onlyCovered) {
      if (unallocated >= -half) break;
      reopened.add(i);
      unallocated = milli(unallocated + rowTaken(r));
    }
  }
  const state = rows.map((r, i) => (reopened.has(i) ? 'open' : r.paid ? rowState(r) : 'open'));
  const part = rows.map(() => 0);
  const open = rows.map((r, i) => ({ r, i })).filter((x) => state[x.i] === 'open')
    .sort((a, b) => (due(a.r) !== due(b.r) ? (due(a.r) < due(b.r) ? -1 : 1) : a.i - b.i));
  let left = Math.max(0, unallocated);
  for (const { r, i } of open) {
    const amount = milli(Number(r.amount) || 0);
    if (amount > 0 && left + half >= amount) { state[i] = 'covered'; left = milli(left - amount); continue; }
    if (left > half && amount > 0) part[i] = milli(left);
    break;
  }
  return { unallocated, known, rows: rows.map((r, i) => ({ id: r.id, state: state[i], part: part[i], reopened: reopened.has(i) })) };
}
const allocOf = (order, rowId, ctx) => allocate(order, ctx).rows.find((x) => x.id === rowId) || { state: null, part: 0 };
const stateIn = (order, rowId, ctx) => allocOf(order, rowId, ctx).state;

/**
 * Stamp a COVERED row paid: money already recorded outside the plan pays it,
 * so nothing moves (no payment, no email, no accounting). Refused:
 * planFrozen's reason; 'missing'; 'not_covered'.
 */
function coverRow(order, rowId, ctx) {
  const frozen = planFrozen(order);
  if (frozen) return { ok: false, reason: frozen };
  const row = (Array.isArray(order.instalments) ? order.instalments : []).find((r) => r && r.id === rowId);
  if (!row) return { ok: false, reason: 'missing' };
  if (stateIn(order, rowId, ctx) !== 'covered') return { ok: false, reason: 'not_covered' };
  row.paid = true;
  row.paidAt = (ctx && ctx.today) || toIsoDay(new Date());
  row.recorded = true;
  row.covered = true;
  // Covered whole by money already recorded: it holds its full figure.
  row.taken = roundAt(Number(row.amount) || 0, digitsFor(order, ctx));
  return { ok: true, reason: null };
}

/**
 * The rows a reminder may chase: unpaid, not covered, due by `now`; oldest first.
 * Never on a voided or cancelled job (planFrozen). With `ctx` (the shop's settings, the book and the
 * customers: money fuzz p2), only as far as the job still OWES: a job settled another way (a gift card,
 * a credit note, a carry from a voided invoice) is chased for nothing once owedNow is 0, and for the
 * rows that cover what is left otherwise (the row that crosses it included). Without ctx, every open
 * due row, as before (a caller with no book cannot know).
 */
function dueRows(order, now, ctx) {
  if (planFrozen(order)) return [];
  // Paid or reserved at the store and not answered yet: nothing is chased (lib/receivables.js storeWaits).
  const Pay = typeof globalThis !== 'undefined' ? globalThis.KhaytOrderPayment : null;
  if (Pay && typeof Pay.storePaidWaits === 'function' && Pay.storePaidWaits(order)) return [];
  const rows = (Array.isArray(order && order.instalments) ? order.instalments : []).filter(Boolean);
  const states = allocate(order, ctx).rows;
  const today = toIsoDay(now) || toIsoDay(new Date());
  const due = rows.filter((r, i) => states[i].state === 'open' && r.dueDate && toIsoDay(r.dueDate) <= today)
    .sort((a, b) => (toIsoDay(a.dueDate) < toIsoDay(b.dueDate) ? -1 : toIsoDay(a.dueDate) > toIsoDay(b.dueDate) ? 1 : 0));
  if (!ctx || !ctx.settings) return due;
  const places = digitsFor(order, ctx);
  const half = halfUnit(places);
  let left = owedNow(order, ctx);
  const out = [];
  for (const r of due) {
    if (left < half) break;
    out.push(r);
    left = roundAt(left - (Number(r.amount) || 0), places);
  }
  return out;
}

/**
 * The plan's rows trimmed to what the job still owes: the excess comes off
 * the OLDEST unpaid rows first (as receivables age them), a row trimmed to
 * nothing is dropped, paid rows are untouched. What the dialog offers when a
 * plan asks for more than is owed, typically one from before the base was
 * kept, whose outside payments the base now holds (delta review LOW).
 * Returns the rows (copies); applyPlan still decides.
 */
function trimToOwed(order, rows, ctx) {
  const places = digitsFor(order, ctx);
  const round2 = (n) => roundAt(n, places);   // the job's places (#3192 review)
  const half = halfUnit(places);              // and half its smallest unit (#3227 review)
  const next = (Array.isArray(rows) ? rows : []).filter(Boolean).map((r) => Object.assign({}, r));
  const al = allocate(Object.assign({}, order, { instalments: next }), ctx);
  const unpaidIdx = next.map((r, i) => i).filter((i) => !next[i].paid || al.rows[i].reopened);
  const asked = unpaidIdx.reduce((sum, i) => sum + (Number(next[i].amount) || 0), 0) - Math.max(0, al.unallocated);
  let excess = round2(asked - owedNow(order, ctx));
  if (excess < half) return next;
  const due = (r) => toIsoDay(r.dueDate) || '9999-12-31';
  const oldest = unpaidIdx.filter((i) => !next[i].paid)
    .sort((a, b) => (due(next[a]) !== due(next[b]) ? (due(next[a]) < due(next[b]) ? -1 : 1) : a - b));
  for (const i of oldest) {
    if (excess < half) break;
    const amount = round2(Number(next[i].amount) || 0);
    const off = Math.min(amount, excess);
    next[i].amount = round2(amount - off);
    excess = round2(excess - off);
  }
  return next.filter((r) => r.paid || roundAt(Number(r.amount) || 0, places) >= 2 * half);
}

/**
 * Collect one row: the job's payment rises by the row's amount through
 * lib/order-payment.js recordPayment, and the row is stamped paid by a
 * recorded payment. `payment`: { method, paidAt }. Refused, nothing written:
 * paymentFrozen's reason ('voided', 'cancelled', 'quote', 'nothing_owed');
 * 'missing'; 'already_paid'; 'bad_amount' (0 or less); 'over_billed' (the job would
 * hold more than it can be paid: an overpayment is a credit note).
 * Returns { ok, reason, effects } (recordPayment's effects, for the host).
 */
function recordRowPayment(order, rowId, payment, ctx) {
  const places = digitsFor(order, ctx);
  const round2 = (n) => roundAt(n, places);   // the job's places (#3192 review)
  const half = halfUnit(places);
  const frozen = paymentFrozen(order);
  if (frozen) return { ok: false, reason: frozen };
  const row = (Array.isArray(order.instalments) ? order.instalments : []).find((r) => r && r.id === rowId);
  if (!row) return { ok: false, reason: 'missing' };
  const al = allocOf(order, rowId, ctx);
  // Paid, unless it was only covered and the money behind it was corrected away (reopened).
  if (row.paid && al.state !== 'open') return { ok: false, reason: 'already_paid' };
  const amount = round2(Number(row.amount) || 0);
  if (!(amount > 0)) return { ok: false, reason: 'bad_amount' };
  // A plan from before the base was kept cannot tell its deposit from plan
  // money: saving it once (applyPlan) sets the base; until then, no row.
  if (!hasBase(order)) return { ok: false, reason: 'no_base' };
  // Money already recorded pays this row: recording it again would count it twice.
  if (al.state === 'covered') return { ok: false, reason: 'use_recorded' };
  const P = libOf('KhaytOrderPayment', './order-payment.js');
  if (!P) return { ok: false, reason: 'missing' };
  // Only what is left of the row (money outside the plan may pay part of it),
  // and never more than the job can still take (delta review: a part-covered
  // last row was refused for ever, and chased for ever).
  const pay = round2(Math.min(round2(amount - (al.part || 0)), owedNow(order, ctx)));
  if (!(pay >= 2 * half)) return { ok: false, reason: 'over_billed' };   // at least one smallest unit
  const p = payment || {};
  const total = round2((Number(order.paidAmount) || 0) + pay);
  const out = P.recordPayment(order, { amount: total, method: p.method || null, paidAt: p.paidAt }, ctx);
  // Refused (below what the plan recorded; a voided or credited invoice): nothing was recorded,
  // so the row is NOT marked paid (Mac lane via Dev Hub, Dec 3: it used to be, with no money in).
  if (out && out.refused) return { ok: false, reason: out.refused, notices: out.notices || [], effects: out.effects || [] };
  row.paid = true;
  row.paidAt = order.paidAt || p.paidAt || null;
  row.recorded = true;
  delete row.covered;  // paid by its own payment now, so it never reopens
  if (p.method) row.method = p.method;
  // What the row now holds (#3233 review): its own payment plus the outside money it absorbed. Short of
  // `amount` when the job owed less than the row; the floor and every sum read this, never `amount`.
  row.taken = roundAt(pay + (al.part || 0), places);   // at the job's places, as cover and apply stamp it
  return { ok: true, reason: null, effects: out.effects, paid: pay };
}

const api = {
  applyPlan,
  recordRowPayment,
  planFrozen,
  paymentFrozen,
  allocate,
  trimToOwed,
  coverRow,
  dueRows,
  rowState,
  rowTaken,
  hasBase,
  owedNow,
  buildSchedule,
  monthlyPlan,
  collectionTotals,
  scheduledTotal,
  collectedTotal,
  planBalance,
  markInstallmentPaid,
  dueInstallments,
  overBilledPlans,
  // low-level (exposed for tests / reuse)
  round2,
  roundAt,
  digitsFor,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.KhaytPaymentPlan = api;

})();
