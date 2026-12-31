'use strict';

(function (global) {

  /** A material as it is shown: without the low-stock sign older versions saved with it (lib/invoice-document.js shownMaterial). */
  const shownMaterial = (m) => { const D = global.KhaytInvoiceDocument || (typeof require === 'function' ? require('./invoice-document.js') : null); return D ? D.shownMaterial(m) : m; };
/**
 * One order, flattened into the row a report is built from.
 *
 * ── WHY THIS IS NOT IN THE RENDERER ANY MORE ──────────────────────────────
 *
 * `report-builder.js` selects columns, filters and renders — it is pure, it is
 * tested, and it says of itself that the caller "flattens orders into plain
 * records (resolving client/machine names + base-currency amounts)". That
 * flattening was the renderer's, inline, twenty lines in the middle of a modal.
 *
 * So a shop's custom report existed in one app and could not exist in the other
 * without writing those twenty lines a second time — and they are not twenty
 * lines of formatting. `price` is revenue as the P&L counts it, in the shop's
 * base currency, `balance` is what is still owed after credits, `paymentStatus` is
 * the rule that decides what "paid" means. Reimplementing those is how two apps
 * come to disagree about a shop's money, which is the one thing this codebase
 * spends most of its comments preventing.
 *
 * Every figure here therefore comes from a module that already owns it:
 * `order-money.js` for the three amounts and the currency, `order-payment.js`
 * for the status. This assembles; it decides nothing.
 *
 * ── VOIDED ORDERS ARE NOT ROWS ────────────────────────────────────────────
 *
 * They are dropped before anything is counted, which is what the renderer did
 * and is worth keeping explicit: a voided order is not a sale that happened and
 * a report that lists it invites somebody to add up a column that includes it.
 */

/** `name` for a record the shop may have written in more than one language. */
function plainName(row, localName) {
  if (!row) return '';
  if (typeof localName === 'function') return localName(row) || '';
  return row.name || '';
}

/**
 * Flatten orders into report records.
 *
 * @param {Array} orders the print log
 * @param {object} deps
 *   money      lib/order-money.js
 *   payment    lib/order-payment.js
 *   clients    the shop's clients, for resolving a name
 *   machines   the shop's machines, likewise
 *   ctx        what order-money needs to convert — { settings, clients }
 *   localName  optional: picks a language out of a multi-language name
 * @returns {Array<object>} one record per order, in the shape report-builder
 *   expects — see FIELDS there, which is the list this must satisfy.
 */
/** Which stage a job is in: a global in the browser, a require in Node. */
function stageRules() {
  const g = typeof globalThis !== 'undefined' ? globalThis : {};
  if (typeof g.KhaytOrderStatus !== 'undefined') return g.KhaytOrderStatus;
  try { return require('./order-status.js'); } catch (e) { return { stageOf: (o) => o && o.status }; }
}

function reportRecords(orders, deps = {}) {
  const list = Array.isArray(orders) ? orders : [];
  const money = deps.money;
  const payment = deps.payment;
  if (!money || !payment) return [];
  const clients = Array.isArray(deps.clients) ? deps.clients : [];
  const machines = Array.isArray(deps.machines) ? deps.machines : [];
  // The book, for a carry from a voided invoice (lib/order-payment.js effectiveCarry).
  const ctx = Object.assign({}, deps.ctx || {});
  if (!Array.isArray(ctx.orders)) ctx.orders = list;
  const localName = deps.localName;

  return list
    .filter((o) => o && !o.voidedAt)
    .map((o) => {
      const client = o.clientId ? clients.find((c) => c && c.id === o.clientId) : null;
      const machine = o.machineId ? machines.find((m) => m && m.id === o.machineId) : null;
      return {
        id: o.id,
        // The DAY, not the timestamp. A report grouped by date must not put
        // two of the same day in different buckets because one carried a time.
        date: String(o.date || '').slice(0, 10),
        project: o.project || '',
        client: plainName(client, localName),
        // THE STAGE, not the raw field. A handed-over job stays
        // `status: 'completed'` and carries a `deliveredAt`; a posted one
        // carries a `shippedAt`. Reporting the raw field meant the custom
        // report's Delivered box matched nothing at all in a modern book —
        // zero rows for a shop that had delivered everything — while its
        // Completed box quietly returned those jobs too. The report now says
        // what the board says.
        status: stageRules().stageOf(o) || o.status,
        material: shownMaterial(o.material) || '',
        printTime: +o.printTime || 0,
        machine: machine ? (machine.name || '') : '',
        // Rounded to whole units, as the renderer has always shown them: a
        // report is read across a row, and two decimal places on every money
        // column is noise in a table nobody sums by hand.
        //
        // TWO BASES, EACH NAMED IN ITS HEADER. `price` is REVENUE as the P&L
        // counts it (`orderEarnedBase`): net of tax, less credit notes, and
        // nothing for a job marked not-business — headed "Revenue (excl.
        // tax)". `paidAmount` and `balance` are what the customer was asked to
        // PAY and still owes (`orderOwedBase`, the receivables rule): tax
        // included, after credit notes and gift cards — headed "Balance due
        // (incl. tax)". This column was the raw invoiced price, before credit
        // notes and, on an inclusive shop, with the tax in it, so a 115 job
        // with 23 credited read Price 115 beside Balance 92 and agreed with
        // neither the P&L (80) nor the receivables (beta.1 review).
        price: Math.round(money.orderEarnedBase(o, ctx)),
        paidAmount: Math.round(money.orderToBase(+o.paidAmount || 0, o, ctx)),
        balance: Math.round(money.orderOwedBase(o, ctx)),
        paymentStatus: payment.statusOf(o, ctx),
        dueDate: o.dueDate || '',
        tags: Array.isArray(o.tags) ? o.tags : [],
      };
    });
}

const api = { reportRecords, plainName };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytReportRecords = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
