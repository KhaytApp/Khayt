'use strict';
/**
 * Who owes the shop money, and how long they have owed it.
 *
 * Lifted out of renderer/analytics.js's `renderAgedReceivables`, which
 * computed the whole thing inline — so the Mac app could show what a shop was
 * owed in total and not who, or since when, which is the half a shop acts on.
 *
 * PURE: no DOM, no clock beyond the `now` it is handed. `KhaytOrderMoney` and
 * `KhaytOrderPayment` are consulted through the globals they assign
 * themselves to, present in both apps.
 *
 * WHAT THE RULE IS, and every line of it was a decision in the original:
 *
 * * A VOIDED order is not a receivable. It is a cancelled invoice, and dunning
 *   a customer for one is the worst thing this screen could cause.
 * * An order on an INSTALMENT PLAN is aged by each unpaid instalment's OWN due
 *   date, not by the order's. A plan agreed in January with a payment due in
 *   June is not six months overdue in July; it is one month overdue.
 * * Everything else ages from its DUE DATE: the invoice date plus the
 *   customer's payment terms (`lib/payment-terms.js`). A customer with no
 *   terms is due on receipt, so the due date is the order's date and the age
 *   is what it always was; a company on net-30 is not overdue until day 31.
 *   `days` is days PAST due, never negative — a row not yet due is 0 and
 *   carries `overdue: false` — and `due` is the day it falls due.
 * * The amount owed is `orderOwedBase` — the price less credit notes, less
 *   what has been paid, in the shop's own currency — so a foreign order is
 *   comparable with the rest.
 */
(function (global) {

  const DAY_MS = 86400000;
  /** The buckets a shop reads, oldest last. */
  const BUCKETS = ['0-30', '31-60', '61-90', '90+'];

  const money = () => (typeof global.KhaytOrderMoney !== 'undefined') ? global.KhaytOrderMoney : null;
  const payment = () => (typeof global.KhaytOrderPayment !== 'undefined') ? global.KhaytOrderPayment : null;
  /** The payment-terms rule, however this file happens to be loaded. */
  function terms() {
    if (typeof global.KhaytPaymentTerms !== 'undefined') return global.KhaytPaymentTerms;
    try { return require('./payment-terms.js'); } catch (e) { return null; }
  }
  /** The content-language rules, however this file happens to be loaded. */
  function languages() {
    if (typeof global.KhaytContentLanguages !== 'undefined') return global.KhaytContentLanguages;
    try { return require('./content-languages.js'); } catch (e) { return null; }
  }

  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

  /**
   * Is this job's payment at the store still a question (lib/order-payment.js storePaidWaits: paid there,
   * amount unknown, or reserved on the card)? It is owed, and NEVER overdue, until the shop answers:
   * the words to show for it, else ''.
   */
  function storeWaits(order) {
    let P = payment();
    if (!P && typeof require === 'function') { try { P = require('./order-payment.js'); } catch (e) { /* not bundled */ } }
    if (!P || typeof P.storePaidWaits !== 'function' || !P.storePaidWaits(order)) return '';
    return order.storePaidReserved === true ? 'pay.store_reserved' : 'pay.store_unknown';
  }

  /** Which bucket a number of days outstanding falls in. */
  function bucketFor(days) {
    if (days <= 30) return BUCKETS[0];
    if (days <= 60) return BUCKETS[1];
    if (days <= 90) return BUCKETS[2];
    return BUCKETS[3];
  }

  /** Whole days between a `YYYY-MM-DD` and the day `now` falls on, never negative. */
  function daysSince(dateStr, now) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const from = new Date(String(dateStr || '').slice(0, 10) + 'T00:00:00');
    if (isNaN(from.getTime())) return 0;
    return Math.max(0, Math.floor((today - from) / DAY_MS));
  }

  /**
   * What the shop is owed, aged.
   *
   * `ctx`: `{ settings, clients, currencies, now, language }`.
   * Returns `{ rows, buckets, total }` — every unpaid amount with its age and
   * bucket, the totals per bucket, and what it all comes to.
   */
  function aged(orders, ctx) {
    const c = ctx || {};
    const now = c.now instanceof Date ? c.now : new Date();
    const M = money();
    const P = payment();
    const T = terms();
    const moneyCtx = { settings: c.settings || {}, clients: c.clients || [], orders: Array.isArray(c.orders) ? c.orders : orders };
    const known = c.currencies || null;
    const clients = Array.isArray(c.clients) ? c.clients : [];

    const statusOf = (o) => (P ? P.statusOf(o, moneyCtx) : (o.paymentStatus || 'unpaid'));
    const owedOf = (o) => (M ? M.orderOwedBase(o, moneyCtx, known) : Math.max(0, num(o.price) - num(o.paidAmount)));
    const owedOwnOf = (o) => (M ? M.orderOwedRaw(o, moneyCtx) : Math.max(0, num(o.price) - num(o.paidAmount)));
    const toBase = (amount, o) => (M ? M.orderToBase(amount, o, moneyCtx, known) : amount);

    const rows = [];
    let total = 0;
    for (const o of (orders || [])) {
      if (!o || o.voidedAt) continue;
      // Nor is a quote, a cancelled job or one credited in full — the payment
      // status alone said "unpaid" for all three. Same rule as `orderOwedBase`
      // and `payment-reminder`'s eligibility.
      if (o.status === 'quote' || o.status === 'cancelled' || o.creditedAt) continue;
      const status = statusOf(o);
      if (status !== 'unpaid' && status !== 'partial') continue;

      const client = o.clientId ? clients.find((x) => x && x.id === o.clientId) : null;
      // The customer's name in the language the SHOP writes, by the shared
      // fallback. `nameEn || nameAr` is blank for a shop that writes Turkish,
      // and the name is the only thing on this row a person can act on.
      const name = (client && named(client, c)) || o.client || '';
      // The store's payment is unanswered: owed, but not late, so it ages from no date (storeWaits).
      const waits = storeWaits(o);
      const waiting = waits ? { waits, ...(o.storePaidAt ? { since: o.storePaidAt } : {}) } : {};

      if (Array.isArray(o.instalments) && o.instalments.length > 0) {
        for (const { ins, amount } of capInstalments(o, owedOwnOf(o), moneyCtx)) {
          const owed = toBase(amount, o);
          if (owed <= 0) continue;
          // A plan's own dates are the agreement; the customer's terms are
          // not added on top of them.
          const due = String(ins.dueDate || o.date || '').slice(0, 10);
          const days = waits ? 0 : daysSince(due, now);
          rows.push({ id: o.id, project: o.project || '', client: name, owed, days,
                      bucket: bucketFor(days), payStatus: status, instalment: true,
                      due, termsDays: 0, overdue: days > 0, ...waiting });
          total += owed;
        }
        continue;
      }
      const owed = owedOf(o);
      if (owed <= 0) continue;
      const termsDays = T ? T.termsDays(client) : 0;
      const due = T ? T.dueDate(o, client) : String(o.date || o.timestamp || '').slice(0, 10);
      const days = waits ? 0 : daysSince(due || o.date || o.timestamp, now);
      rows.push({ id: o.id, project: o.project || '', client: name, owed, days,
                  bucket: bucketFor(days), payStatus: status, instalment: false,
                  due, termsDays, overdue: days > 0, ...waiting });
      total += owed;
    }

    const buckets = BUCKETS.map((label) => {
      const items = rows.filter((r) => r.bucket === label);
      return { label, count: items.length, total: items.reduce((s, r) => s + r.owed, 0) };
    });
    // Oldest first: what a shop chases is the top of this list.
    rows.sort((a, b) => b.days - a.days || b.owed - a.owed);
    return { rows, buckets, total };
  }

  /**
   * The unpaid rows of a plan, capped at what the order still owes.
   *
   * A row is only flipped `paid` when it is collected through the plan; cash
   * taken any other way (the payment sheet, a gift card, a credit note) lowers
   * what is owed and leaves every row unpaid — so the screen listed the whole
   * plan as owed on an order with nothing left to pay. The rows now add up to
   * no more than `owed` (the order's OWN currency), and money paid outside
   * the plan settles the OLDEST rows first, the way a payment is applied to
   * the debt that has been owed longest.
   *
   * Returns `[{ ins, amount }]`, in plan order, without the rows that come to
   * nothing.
   */
  function capInstalments(o, owed, moneyCtx) {
    const rows = [];
    // Which rows are still OPEN, and how much of each, is lib/payment-plan.js
    // allocate (delta review, Nov 18): a row covered by money recorded outside
    // the plan is not owed, a covered row whose money was corrected away is
    // owed again (reopened), and a row part-paid from outside owes only the
    // rest. The same rule the plan dialog and the reminders read.
    const PP = planRules();
    const al = PP && PP.allocate ? PP.allocate(o, moneyCtx).rows : null;   // the job's places, its customer's currency included (#3227 re-check)
    ((o && o.instalments) || []).filter(Boolean).forEach((ins, i) => {
      if (al ? al[i].state !== 'open' : ins.paid) return;
      const amount = Math.max(0, num(ins.amount) - (al ? num(al[i].part) : 0));
      if (amount > 0) rows.push({ ins, amount, i, due: String(ins.dueDate || o.date || '').slice(0, 10) });
    });
    const listed = rows.reduce((s, r) => s + r.amount, 0);
    let excess = Math.round((listed - Math.max(0, num(owed))) * 100) / 100;
    if (excess > 0) {
      const oldest = rows.slice().sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.i - b.i));
      for (const r of oldest) {
        if (excess <= 0) break;
        const off = Math.min(r.amount, excess);
        r.amount = Math.round((r.amount - off) * 100) / 100;
        excess = Math.round((excess - off) * 100) / 100;
      }
    }
    return rows.filter((r) => r.amount > 0).map(({ ins, amount }) => ({ ins, amount }));
  }

  /**
   * A customer's name, as the shop's own content languages decide it.
   *
   * Nothing when the rule is not there to ask — the caller falls back to the
   * name denormalised onto the order, which is a real name somebody typed. A
   * hand-rolled `nameEn || nameAr` here would be blank for a shop that writes
   * Turkish, and the name is the only thing on this row a person can act on.
   */
  function named(client, c) {
    const L = languages();
    if (!L) return '';
    return L.read(client, 'name', c.language || 'en', c.settings || {}) || '';
  }

  /** lib/payment-plan.js, where it is loaded (the page, the Mac's bundle, node). */
  function planRules() {
    const g = typeof globalThis !== 'undefined' ? globalThis.KhaytPaymentPlan : undefined;
    if (g) return g;
    if (typeof require === 'function') { try { return require('./payment-plan.js'); } catch (_) { /* not bundled */ } }
    return null;
  }

  /**
   * Is this job PAST ITS PAYMENT DATE? The one answer to "unpaid and past due" that every count of
   * overdue money reads: the Mac's Today card ("{n} past payment date"), and in time the desktop's and
   * the phone's. It is the row `aged` marks `overdue: true`, asked of one job:
   *
   * * Work that cannot owe (a quote, a cancelled, voided or credited job) is never past.
   * * Paid or reserved at the store and not answered yet (`storeWaits`) is never past.
   * * Nothing still owed (`owedOwn`, the job's OWN currency, the caller's figure: the money rule stays
   *   with the caller, as in `payment-reminder`) is never past.
   * * A job on an instalment plan is past when an open row, after money paid outside the plan settles
   *   the oldest rows first (`capInstalments`), is past ITS own date (else the job's date). The plan is
   *   the agreement: the customer's terms are not added on top.
   * * Anything else is past once today is after its invoice date plus the customer's terms
   *   (`lib/payment-terms.js dueDate`). Due today is not past.
   *
   * NOT the payment-reminder queue: grace days, the cooldown, the reminder count and the reminders
   * switch decide who gets a message, not whether money is late. NOT the attention engine's "late",
   * which is unfinished work past its DELIVERY date. Held app-neutral by
   * test/fixtures/overdue-invoices-vectors.json (Swift: `KhaytCore.PastPaymentDate`).
   *
   * `moneyCtx` is `{ settings, clients, orders }`, for the plan's places.
   */
  function pastPaymentDate(order, owedOwn, client, now, moneyCtx) {
    const o = order;
    if (!o || typeof o !== 'object') return false;
    if (o.voidedAt || o.creditedAt || o.status === 'quote' || o.status === 'cancelled') return false;
    if (storeWaits(o)) return false;
    const owed = Math.max(0, num(owedOwn));
    if (owed <= 0.005) return false;
    const at = now instanceof Date ? now : new Date(now);
    if (Array.isArray(o.instalments) && o.instalments.length > 0) {
      for (const { ins, amount } of capInstalments(o, owed, moneyCtx || {})) {
        if (!(amount > 0)) continue;
        if (daysSince(String(ins.dueDate || o.date || '').slice(0, 10), at) > 0) return true;
      }
      return false;
    }
    const T = terms();
    const due = T ? T.dueDate(o, client) : String(o.date || o.timestamp || '').slice(0, 10);
    return daysSince(due || o.date || o.timestamp, at) > 0;
  }

  const api = { BUCKETS, bucketFor, daysSince, aged, capInstalments, pastPaymentDate, storeWaits };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytReceivables = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
