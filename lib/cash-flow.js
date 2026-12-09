'use strict';
(function (global) {
/**
 * What actually came in, and what actually went out, month by month.
 *
 * NOT the same question as the P&L. A quarter's net says what the shop EARNED;
 * this says what reached and left the bank. A shop can be profitable and unable
 * to pay the rent, and that gap is the whole reason this exists — so it is
 * counted on the day money moved, never on the day a job finished.
 *
 * ── THREE THINGS THE VERSION THIS REPLACES GOT WRONG ──────────────────────
 *
 * 1. IT COUNTED A JOB'S WHOLE REVENUE ON THE DAY OF ITS FIRST PAYMENT.
 *    `paidAt` is set by `recordPayment` on ANY payment, a deposit included. So
 *    a 10% deposit in June on a 20,000 job put 20,000 of "cash in" in June —
 *    money the shop had not received, on the one chart whose entire subject is
 *    money it has. Collected revenue is scaled by the share actually paid.
 *
 * 2. IT COUNTED VOIDED ORDERS. No `voidedAt` check at all, on a screen where
 *    every neighbouring figure excludes them.
 *
 * 3. IT IGNORED THE BUSINESS SCOPE, so a job marked as not the shop's trade
 *    still moved the line — again unlike every other money figure in the app.
 *
 * Pure: no DOM, no fs, no Electron.
 */

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** The `YYYY-MM` a stored date falls in. */
function monthOf(v) {
  const s = String(v == null ? '' : v);
  return s.length >= 7 ? s.slice(0, 7) : '';
}

/** The `count` months ending at `endMonth`, oldest first. */
function monthsEnding(endMonth, count) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(endMonth || ''));
  if (!m) return [];
  let year = Number(m[1]);
  let month = Number(m[2]);
  const out = [];
  for (let i = 0; i < Math.max(0, count); i++) {
    out.unshift(`${year}-${String(month).padStart(2, '0')}`);
    month -= 1;
    if (month === 0) { month = 12; year -= 1; }
  }
  return out;
}

/**
 * @param {object} input
 *   orders     every order; this filters them itself, because the rule about
 *              WHICH orders are cash is part of the answer
 *   expenses   [{ date, amount }] already in the base currency
 *   endMonth   `YYYY-MM` — the last month on the chart, usually this one
 *   months     how many to draw, ending at `endMonth`
 *   settings   optional, the shop's settings: with them a shop that adds tax
 *              on top is counted as collecting the tax it was paid
 *              (KhaytOrderMoney.orderGrossRaw), not cut off at the pre-tax price
 * @param {object} deps
 *   revenueOf         (order) => net revenue in base currency, for the WHOLE order
 *   countsForBusiness (order) => is this the shop's trade?
 * @returns {{rows: Array<{month, collected, paidOut, net}>, totals: object}}
 */
/** What the order was billed: price + on-top tax with settings, else the price. */
function billedOf(order, settings, price, clients) {
  const M = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderMoney)
    || (typeof require === 'function' ? (() => { try { return require('./order-money.js'); } catch (e) { return null; } })() : null);
  if (!settings || !M || typeof M.orderGrossRaw !== 'function') return price;
  const g = num(M.orderGrossRaw(order, { settings, clients: Array.isArray(clients) ? clients : [] }));
  return g > 0 ? g : price;
}

function cashFlow(input, deps) {
  const i = input || {};
  const d = deps || {};
  const revenueOf = typeof d.revenueOf === 'function' ? d.revenueOf : () => 0;
  const countsForBusiness = typeof d.countsForBusiness === 'function'
    ? d.countsForBusiness : () => true;

  const wanted = monthsEnding(i.endMonth, i.months == null ? 6 : i.months);
  const byMonth = new Map(wanted.map((m) => [m, { month: m, collected: 0, paidOut: 0, net: 0 }]));

  // MONEY THAT WAS PAID ON A DAY NOBODY RECORDED.
  //
  // `paidAt` was added after Khayt had been in use, so a shop's older orders
  // carry a `paidAmount` and no date — and a timeline cannot place them. The
  // honest options are to invent a date or to leave them out, and leaving them
  // out SILENTLY is the one thing that must not happen: a shop that has been
  // paid thirty times would read "collected nothing" and believe it.
  //
  // So they are counted, separately, and the caller is expected to say so.
  let undated = 0;
  // Refunds of money paid after a void recorded with no date (counted apart, as `undated` is).
  let undatedOut = 0;

  // Money RECEIVED after an invoice was voided or credited (lib/order-payment.js `paidAfterVoid`,
  // #2960 read): real cash in, though owed back. The loop below skips a voided job and nets a
  // credited one to nothing, so it is counted here, in the month it came in, in the shop's
  // currency (`deps.toBase`, else KhaytOrderMoney.orderToBase).
  const M = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderMoney)
    || (typeof require === 'function' ? (() => { try { return require('./order-money.js'); } catch (e) { return null; } })() : null);
  // WITH THE CUSTOMERS (money fuzz r5, Dec 9): a job with no `currency` of its own is in its
  // customer's, which only the client record says. Without them 500 dinars paid before a void read as
  // 500 riyals here while the journal booked 6,100 (revenue had them since #3164; the Mac's #3188).
  const clients = Array.isArray(i.clients) ? i.clients : [];
  // NOT HANDED THE CUSTOMERS (#3195 review): a job with no currency of its own but a customer is in
  // that customer's currency, which cannot be known here, so it would read 1:1 in silence. Each such
  // job is counted (totals.missingRates) and said once on the console, with a count and no names.
  const noClients = !Array.isArray(i.clients);
  const missing = new Set();
  const needsCustomerRate = (order) => noClients && order && !order.currency && order.clientId != null && order.clientId !== '';
  const toBase = typeof d.toBase === 'function' ? d.toBase
    : (amount, order) => {
      if (needsCustomerRate(order)) missing.add(String(order.id != null ? order.id : missing.size));
      return M && typeof M.orderToBase === 'function' ? num(M.orderToBase(amount, order, { settings: i.settings || {}, clients })) : amount;
    };
  const OP = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderPayment)
    || (typeof require === 'function' ? (() => { try { return require('./order-payment.js'); } catch (e) { return null; } })() : null);
  for (const order of (Array.isArray(i.orders) ? i.orders : [])) {
    if (!order || !countsForBusiness(order)) continue;
    // Money paid BEFORE the void (Turki, Dec 4: owed back too) really was collected: cash in on the
    // day it came in (paidAtVoidAt, kept by the void; on an older record paidAt, unless a receipt
    // after the void has moved it). The main loop skips a voided job and nets a credited one to
    // nothing, so without this a refund of it read as cash out of money that never came in.
    if ((order.voidedAt || order.creditedAt) && OP && typeof OP.paidBeforeVoidOf === 'function') {
      const beforeOwn = num(OP.paidBeforeVoidOf(order));
      const before = toBase(beforeOwn, order);
      // Each payment in its own month where the log is the whole story (as the journal books it).
      const JRv = (typeof globalThis !== 'undefined' && globalThis.KhaytJournalRows)
        || (typeof require === 'function' ? (() => { try { return require('./journal-rows.js'); } catch (e) { return null; } })() : null);
      // Whenever the log is the whole story, a cleared one (netting to 0) included (review 2): a void
      // never takes a past month's payment or clearing away.
      const vlog = JRv && typeof JRv.paymentLogRows === 'function'
        ? JRv.paymentLogRows(order, beforeOwn, (n) => Math.round(num(n) * 1000) / 1000) : null;
      if (vlog) {
        for (const e of vlog) {
          const part = toBase(Math.abs(e.amount), order);
          if (e.noDate || !e.at) { undated += e.amount > 0 ? part : -part; continue; }
          const row = byMonth.get(monthOf(e.at));
          if (!row) continue;
          if (e.amount > 0) row.collected += part; else row.paidOut += part;
        }
      } else if (before > 0) {
        const p0 = order.paidAfterVoid && typeof order.paidAfterVoid === 'object' ? order.paidAfterVoid : null;
        const movedByReceipt = !!(p0 && num(p0.amount) > 0);
        const at = order.paidAtVoidAt || (movedByReceipt ? null : order.paidAt);
        if (!at) undated += before;
        else { const row = byMonth.get(monthOf(at)); if (row) row.collected += before; }
      }
    }
    // Money received ABOVE the bill (order.overpaid): real cash in, owed back, on each receipt's day
    // (one per key); each refund of it is money out on its day. Not in paidAmount, so the main loop
    // below never counts it.
    if (OP && typeof OP.overpaidReceipts === 'function') {
      // Each receipt at what it first received, in its own month; each correction of it in the month it
      // was made (#3108): 'cleared' / 'taken_back' were never received, money out; 'shrunk' now pays the
      // raised price, which paidAmount below already counts as collected, so it is taken off collected.
      const gross = typeof OP.overpaidReceiptsGross === 'function' ? OP.overpaidReceiptsGross(order) : OP.overpaidReceipts(order);
      for (const rv of (typeof OP.overpaidReversals === 'function' ? OP.overpaidReversals(order) : [])) {
        const base = toBase(num(rv.amount), order);
        if (!(base > 0)) continue;
        if (rv.why === 'shrunk') {
          if (!rv.at) { undated -= base; continue; }
          const row = byMonth.get(monthOf(rv.at));
          if (row) row.collected -= base;
        } else {
          if (!rv.at) { undatedOut += base; continue; }
          const out = byMonth.get(monthOf(rv.at));
          if (out) out.paidOut += base;
        }
      }
      for (const rc of gross) {
        const base = toBase(num(rc.amount), order);
        if (!(base > 0)) continue;
        if (!rc.at) { undated += base; continue; }
        const row = byMonth.get(monthOf(rc.at));
        if (row) row.collected += base;
      }
      for (const rf of (order.overpaid && Array.isArray(order.overpaid.refunds) ? order.overpaid.refunds : [])) {
        const base = toBase(num(rf && rf.amount), order);
        if (!(base > 0)) continue;
        if (!rf.at) { undatedOut += base; continue; }
        const out = byMonth.get(monthOf(rf.at));
        if (out) out.paidOut += base;
      }
    }
    const pav = order.paidAfterVoid;
    if (!pav || typeof pav !== 'object') continue;
    // EACH RECEIPT in its own month (#2960 second read); a record from before receipts is its one.
    const receipts = Array.isArray(pav.receipts) ? pav.receipts
      : (num(pav.amount) > 0 ? [{ at: pav.at, amount: pav.amount }] : []);
    for (const rc of receipts) {
      const base = toBase(num(rc && rc.amount), order);
      if (!(base > 0)) continue;
      if (!rc.at) { undated += base; continue; }
      const row = byMonth.get(monthOf(rc.at));
      if (row) row.collected += base;
    }
    // Each refund the shop recorded of it is money out, in its own month; an undated one is
    // counted apart, as undated money in is (#2960 second read, LOW).
    for (const rf of Array.isArray(pav.refunds) ? pav.refunds : []) {
      // An entry of the first carry design (kind 'carried', never shipped) is not money out; the
      // Mac's CashFlow port skips it too. A carry today lives on the new job (carriedFrom).
      if (!rf || rf.kind === 'carried') continue;
      const base = toBase(num(rf.amount), order);
      if (!(base > 0)) continue;
      if (!rf.at) { undatedOut += base; continue; }
      const out = byMonth.get(monthOf(rf.at));
      if (out) out.paidOut += base;
    }
  }


  for (const order of (Array.isArray(i.orders) ? i.orders : [])) {
    if (!order || order.voidedAt) continue;
    if (!countsForBusiness(order)) continue;

    // THE SHARE ACTUALLY PAID, not the whole job. `revenueOf` owns the tax and
    // the currency — scaling its answer keeps both rules in the module that has
    // them rather than re-deriving either here.
    //
    // Capped at what the order was BILLED. For a shop that adds tax on top
    // that is price + tax: $108.25 received on a $100 job is $108.25 of cash,
    // and capping at the price threw the tax away. Inclusive and untaxed
    // shops bill the price, so they are unchanged.
    const price = num(order.price);
    const billed = billedOf(order, i.settings, price, clients);
    // Money CARRIED onto a job from a voided invoice (#2981: order.carriedFrom) is never in
    // paidAmount: it was counted as cash in when it reached the voided invoice, and here it is a
    // transfer, neither in nor out. Only paidAmount is cash.
    const paid = Math.min(Math.max(0, num(order.paidAmount)), billed);
    // EACH PAYMENT IN ITS OWN MONTH (#3108 phase 2, #54), where the job's payment log is the whole story
    // (lib/journal-rows.js paymentLogRows, the journal's own rule): a lowering is money out in the month
    // it was made, so clearing a November payment in December leaves November as it was. Anywhere else,
    // the rule before: the share paid, in paidAt's month.
    const JR = (typeof globalThis !== 'undefined' && globalThis.KhaytJournalRows)
      || (typeof require === 'function' ? (() => { try { return require('./journal-rows.js'); } catch (e) { return null; } })() : null);
    const milli = (n) => Math.round(num(n) * 1000) / 1000;
    const log = JR && typeof JR.paymentLogRows === 'function' ? JR.paymentLogRows(order, paid, milli) : null;
    // revenueOf is what the job EARNED: its price less its credit notes (lib/order-money.js
    // orderEarnedBase). A unit paid is a unit of that, so it is read against the price after the notes,
    // never the price before them (money fuzz r2: 500 paid on 1000 less a 300 note read as 350).
    // Credited in FULL: its money is counted above, by the void path (paidBeforeVoidOf, as the journal
    // does); the share here would divide by what is left of the price, which is nothing, or a float's
    // 2e-13 of it (#3191 review 1: 1742.49 read for 1390.65 paid).
    if (order.creditedAt) continue;
    // In thousandths, never as a float difference: 1390.65 − (1038.81 + 351.84) is not 0 (#3191 review 1).
    const credited = (Array.isArray(order.creditNotes) ? order.creditNotes : []).reduce((s, cn) => s + num(cn && cn.amount), 0);
    const earnedOn = Math.max(0, Math.round((price - credited) * 1000) / 1000);
    if (log) {
      const per = earnedOn > 0 ? num(revenueOf(order)) / earnedOn : 0;
      for (const e of log) {
        const part = per * e.amount;
        if (e.noDate || !e.at) { undated += part; continue; }
        const row = byMonth.get(monthOf(e.at));
        if (!row) continue;
        if (part >= 0) row.collected += part; else row.paidOut -= part;
      }
      continue;
    }
    if (paid <= 0) continue;
    const share = earnedOn > 0 ? paid / earnedOn : 0;
    const collected = num(revenueOf(order)) * share;

    if (!order.paidAt) { undated += collected; continue; }
    const row = byMonth.get(monthOf(order.paidAt));
    if (!row) continue;
    row.collected += collected;
  }

  for (const expense of (Array.isArray(i.expenses) ? i.expenses : [])) {
    if (!expense) continue;
    const row = byMonth.get(monthOf(expense.date));
    if (row) row.paidOut += num(expense.amount);
  }

  const rows = wanted.map((m) => {
    const row = byMonth.get(m);
    row.net = row.collected - row.paidOut;
    return row;
  });

  return {
    rows,
    totals: {
      collected: rows.reduce((s, r) => s + r.collected, 0),
      paidOut: rows.reduce((s, r) => s + r.paidOut, 0),
      net: rows.reduce((s, r) => s + r.net, 0),
      // Whether there is anything to draw at all. A chart of six empty months
      // is not a chart, and a caller needs to be able to tell that apart from
      // six months that genuinely netted nothing.
      anyMovement: rows.some((r) => r.collected !== 0 || r.paidOut !== 0),
      /// Collected money that carries no payment date, so no month can hold it.
      /// Not part of `collected` or `net` — those are what the timeline shows,
      /// and adding an unplaceable figure to them would make the columns
      /// disagree with the total printed under them.
      undated,
      undatedOut,
      // Jobs converted 1:1 because no customers were handed in (see `noClients` above): 0 when none.
      missingRates: noteMissingRates(missing.size),
    },
  };
}

let missingRatesSaid = false;
/** Says once per process that jobs were read without their customer's rate; returns the count. */
function noteMissingRates(n) {
  if (n > 0 && !missingRatesSaid && typeof console !== 'undefined' && console.warn) {
    missingRatesSaid = true;
    console.warn(`[cash-flow] ${n} job(s) in a customer's currency read 1:1: cashFlow was not handed input.clients`);
  }
  return n;
}

const api = { cashFlow, monthsEnding };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytCashFlow = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
