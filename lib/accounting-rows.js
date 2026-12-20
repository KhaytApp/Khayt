'use strict';
/**
 * Orders → the row shape `accounting-export.js` turns into a CSV.
 *
 * ── WHY THIS IS ITS OWN MODULE ────────────────────────────────────────────
 *
 * `buildInvoiceCsv` is a formatter: give it rows with a rate and a tax mode on
 * them and it lays out columns. **Everything that decides what those rows say
 * lived in the renderer** — which quarter's worth of orders count, that a quote
 * is not an invoice, that an order with no price is not one either, what the
 * shop's VAT rate and pricing mode are, and which customer a `clientId` belongs
 * to.
 *
 * So a second app calling the formatter directly gets a file that looks right
 * and is wrong in four ways at once. Measured, on a real order of 1,150 at 15%
 * inclusive:
 *
 *     VAT        0.00   instead of 150.00
 *     Subtotal   1150   instead of 1000
 *     Customer   empty
 *     and a quote exported as though it were an invoice
 *
 * That is a file a shop hands an accountant, and two apps disagreeing about a
 * VAT figure is a disagreement an auditor finds. The decision belongs in one
 * place, so it is here.
 *
 * PURE. The parts that need the host — how an order's currency is chosen, and
 * how it converts to the shop's base — arrive as functions in `ctx`, the same
 * way `invoice-document.js` takes its `escapeHtml` and `fmtMoney`. A host that
 * passes neither gets the shop's own currency and empty base columns, which is
 * right for a single-currency book and honest for any other: an empty column is
 * a column an accountant asks about, and a wrong one is not.
 */
(function (global) {

  /**
   * The VAT rate and whether prices include it: for one job (`o`), the tax its invoice was issued
   * with (lib/tax.js profileForOrder, #3120); without a job, or a stamp, the shop's.
   */
  function taxOf(settings, KhaytTax, o) {
    if (!KhaytTax || typeof KhaytTax.profileFromSettings !== 'function') {
      return { rate: 0, mode: 'inclusive' };
    }
    const p = o && typeof KhaytTax.profileForOrder === 'function'
      ? KhaytTax.profileForOrder(o, settings || {})
      : KhaytTax.profileFromSettings(settings || {});
    return {
      rate: (p.rates || []).reduce((sum, r) => sum + (+r.percent || 0), 0),
      mode: p.mode,
    };
  }

  /**
   * Is this record an invoice the accountant should see?
   *
   * Not a QUOTE (never agreed) — nor one on hold awaiting its answer — not a CANCELLED job, not a VOIDED invoice, not
   * one CREDITED IN FULL, not a print marked NOT BUSINESS, and not a SPLIT
   * PARENT — its sub-orders carry its price between them, so exporting it as
   * well invoiced the job twice; nor a PHONE JOB STILL OWED ITS NUMBER. The split test is `KhaytBusinessScope
   * .isSuperseded`'s, written out so this module stands alone (the Mac's
   * `AccountingRows.swift` mirrors it line for line).
   */
  function isInvoice(o) {
    if (!o || typeof o !== 'object') return false;
    if (o.status === 'quote' || o.status === 'cancelled') return false;
    // A quote parked ON HOLD, its yes not yet recorded, is still a quote
    // (`KhaytOrderNew.awaitingApproval`, written out): it has no invoice
    // number until the customer accepts (`invoiceNumberOwed`), so no invoice.
    if (o.status === 'on_hold' && o.hasQuote && !o.quoteAcceptedAt && !o.clientApprovedAt) return false;
    if (o.voidedAt || o.creditedAt) return false;
    if (o.nonBusiness === true) return false;
    if (o.status === 'split' && Array.isArray(o.splitInto) && o.splitInto.length > 0) return false;
    // A PHONE JOB STILL OWED ITS NUMBER (`KhaytOrderNew.owedTo` and `invoiceNumberOwed`, written
    // out): no invoice is issued until the computer it names numbers it, so the accountant sees
    // it then, under that number, and never first under the phone's id (Fable, #3493).
    if (typeof o.numberOwed === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(o.numberOwed)
      && !o.invoiceNumber && !o.invoiceNum) return false;
    return true;
  }

  /** The price less every credit note, never below zero, to the cent. */
  function netPrice(o) {
    const price = +o.price || 0;
    const credited = (Array.isArray(o.creditNotes) ? o.creditNotes : [])
      .reduce((s, cn) => s + (+((cn && cn.amount)) || 0), 0);
    if (!(credited > 0)) return price;
    return Math.max(0, Math.round((price - credited) * 100) / 100);
  }

  /**
   * The number the invoice itself PRINTS — `KhaytInvoiceDocument.documentNumber`.
   *
   * The export wrote `o.id`, so a quote the customer accepted reached the
   * accountant as `QUO-…` while the invoice in the customer's hands said
   * `INV-…`: two numbers for one sale. The webhook push already sent the
   * document's number (renderer/expenses.js `orderToInvoiceRow`); the CSV now
   * does too. Without the document module loaded, the id, as before.
   */
  function documentNumberOf(o, settings) {
    const D = global.KhaytInvoiceDocument;
    if (D && typeof D.documentNumber === 'function') {
      try { return D.documentNumber(o, settings); } catch (e) { /* the id, below */ }
    }
    return o.id;
  }

  /**
   * The day the invoice was ISSUED — `KhaytPaymentTerms.invoiceDate`, the one
   * rule the VAT summary (`lib/pnl-report.js taxPointDate`) and the printed
   * paper read too. The row said `o.date`, which for an accepted quote is the
   * QUOTE's day: a quote of 28 Sep accepted 2 Oct reached the accountant in
   * Q3 while the shop's own VAT summary had it in Q4. When that rule has no
   * day to give (or is not loaded), the stored `date` as before.
   */
  function invoiceDateOf(o) {
    const PT = global.KhaytPaymentTerms
      || (typeof require === 'function' ? (() => { try { return require('./payment-terms.js'); } catch (e) { return null; } })() : null);
    const day = PT && typeof PT.invoiceDate === 'function' ? PT.invoiceDate(o) : '';
    return day || o.date || '';
  }

  /**
   * `orders` is the whole print log; the rows that come back are the ones that
   * are invoices (`isInvoice`), at their price net of credit notes.
   *
   * A QUOTE IS NOT AN INVOICE and an order with no price is not one either.
   * The exclusions are here rather than at the call site because they are
   * facts about accounting, not about a screen.
   */
  function ordersToInvoiceRows(orders, ctx) {
    ctx = ctx || {};
    const settings = ctx.settings || {};
    const clients = Array.isArray(ctx.clients) ? ctx.clients : [];
    const shopTax = ctx.tax || null;
    const T = ctx.KhaytTax || global.KhaytTax;
    const baseCurrency = settings.currency || 'SAR';
    const currencyOf = typeof ctx.currencyOf === 'function'
      ? ctx.currencyOf : (o) => (o && o.currency) || baseCurrency;
    // No converter means no base columns, rather than a base figure that is
    // silently the foreign one.
    const toBase = typeof ctx.toBase === 'function' ? ctx.toBase : null;
    const nameOf = typeof ctx.localName === 'function'
      ? ctx.localName : (c) => (c && c.name) || '';

    const out = [];
    for (const o of Array.isArray(orders) ? orders : []) {
      if (!isInvoice(o)) continue;
      // NET OF CREDIT NOTES. A credit note reduces the sale (it is taken
      // against the price, in the price's own terms), so the row carries what
      // the shop actually invoiced and kept; one credited in full is skipped.
      const price = netPrice(o);
      if (!(price > 0)) continue;
      const cur = currencyOf(o);
      const client = o.clientId ? clients.find((c) => c && c.id === o.clientId) : null;
      // A caller's fixed `tax` wins (as before); otherwise this job's own.
      const tax = shopTax || taxOf(settings, T, o);
      out.push({
        // A row with no id at all keeps none, as it always has.
        id: o.id === undefined ? undefined : documentNumberOf(o, settings),
        date: invoiceDateOf(o),
        clientName: (client && nameOf(client)) || o.clientName || o.client || '',
        price,
        currency: cur,
        vatRate: tax.rate,
        taxMode: tax.mode,
        baseCurrency: toBase ? baseCurrency : '',
        // The order itself too, so a converter can use the rate it was saved at
        // (lib/order-money.js orderToBase).
        baseAmount: toBase ? toBase(price, cur, o) : undefined,
        status: o.status,
      });
    }
    return out;
  }

  const api = { ordersToInvoiceRows, taxOf, isInvoice, netPrice, documentNumberOf, invoiceDateOf };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof globalThis !== 'undefined') globalThis.KhaytAccountingRows = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
