'use strict';
/**
 * The accounting journal's rows for ONE job (renderer/integrations.js exportAccountingCSV), as a
 * pure function so every job can be checked to balance (#2981 read, Dev Hub, Dec 4).
 *
 * Row: [date, docNumber, type, description, account, debit, credit, vat, currency]. Every entry
 * below is a balanced pair (or trio); amounts are the job's own currency.
 *
 *   Invoice        A/R Dr bill · Revenue Cr net · VAT Payable Cr tax   (bill = net + tax: on a
 *                                                             tax-on-top shop the A/R row debited
 *                                                             the price alone, 15 short of its
 *                                                             own credits, and the 115 paid then
 *                                                             over-cleared it)
 *   Credit note    Revenue Dr · A/R Cr                       (each on its own date)
 *   Payment        Cash Dr · A/R Cr                          (cash on the invoice; NOT money
 *                                                             received after a void)
 *   Gift card      Gift Card Liability Dr · A/R Cr
 *   VOID           Revenue Dr · VAT Payable Dr · A/R Cr      the share still invoiced, on the
 *                                                             void's date: a voided invoice used
 *                                                             to stay revenue and A/R for ever
 *   Owed back      A/R Dr · Customer Credit Cr               what was paid BEFORE the void, on the
 *                                                             void's day: it is owed back too
 *   After a void   Cash Dr · Customer Credit Cr              each receipt, on its day
 *   Refund         Customer Credit Dr · Cash Cr              each refund after a void
 *   Carry (in)     Customer Credit Dr · A/R Cr               on the job carried ONTO, its full
 *                                                             amount on the carry's day; and when
 *                                                             it later counts for less (a price
 *                                                             cut, cash paid after), an ADJUSTMENT
 *                                                             reverses the difference, dated the
 *                                                             job's last change: a ledger already
 *                                                             imported is never silently rewritten.
 * So Customer Credit nets to what the voided invoice still owes back, and each job's A/R to what
 * it still owes.
 */
(function (global) {
  const num = (v) => (Number.isFinite(+v) ? +v : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const day = (v) => String(v || '').slice(0, 10);
  const fx = (n) => r2(n).toFixed(2);

  /**
   * `ctx`: { orders (the book), settings, clients, currency (the row currency), docText (escape for
   * descriptions; default identity), net (price → { subtotal, taxTotal }), jobRef (default id) }.
   */
  function journalRowsFor(o, ctx) {
    const c = ctx || {};
    const rows = [];
    if (!o) return rows;
    const esc = typeof c.docText === 'function' ? c.docText : (s) => String(s == null ? '' : s);
    const ref = typeof c.jobRef === 'function' ? c.jobRef : (x) => String((x && (x.jobNumber || x.id)) || '');
    const cur = c.currency || '';
    const price = num(o.price);
    const t = typeof c.net === 'function' ? c.net(price) : { subtotal: price, taxTotal: 0 };
    const vat = r2(t.taxTotal);
    const sub = r2(t.subtotal);
    const bill = r2(sub + vat);
    const date = day(o.date || o.timestamp);
    const what = esc(o.project || o.client || 'Order');
    const push = (d, doc, type, desc, account, dr, cr, v) => rows.push([d, doc, type, desc, account, dr ? fx(dr) : '', cr ? fx(cr) : '', v == null ? '' : v, cur]);

    // Invoice
    push(date, o.id, 'Invoice', what, 'Accounts Receivable', bill, 0, fx(vat));
    push(date, o.id, 'Invoice', what, 'Revenue', 0, sub);
    if (vat > 0) push(date, o.id, 'Invoice', 'VAT Payable', 'VAT Payable', 0, vat);
    // Credit notes
    let credited = 0;
    for (const cn of (Array.isArray(o.creditNotes) ? o.creditNotes : [])) {
      const amt = r2(cn && cn.amount);
      if (!(amt > 0)) continue;
      credited = r2(credited + amt);
      const d = day((cn && (cn.issuedAt || cn.date || cn.at)) || o.date);
      push(d, (cn && cn.id) || o.id, 'Credit Note', esc((cn && cn.reason) || 'Credit note'), 'Revenue', amt, 0);
      push(d, (cn && cn.id) || o.id, 'Credit Note', esc((cn && cn.reason) || 'Credit note'), 'Accounts Receivable', 0, amt);
    }
    // Cash on the invoice: what was paid, less money received AFTER a void (booked apart below)
    const pav = o.paidAfterVoid && typeof o.paidAfterVoid === 'object' ? o.paidAfterVoid : null;
    const afterVoid = pav ? r2(pav.amount) : 0;
    // On a voided job it is what was paid when it was voided (paidAtVoid: a later "clear payment"
    // does not erase money that came in).
    const OPm = global.KhaytOrderPayment;
    const paidBefore = OPm && typeof OPm.paidBeforeVoidOf === 'function' ? r2(OPm.paidBeforeVoidOf(o)) : 0;
    const cash = (o.voidedAt || o.creditedAt) && OPm && typeof OPm.paidBeforeVoidOf === 'function'
      ? paidBefore : r2(Math.max(0, num(o.paidAmount) - afterVoid));
    if (cash > 0) {
      // Pre-void cash on the day it came in: a receipt after the void moves paidAt (cash flow
      // reads the same day, lib/cash-flow.js).
      const d = ((o.voidedAt || o.creditedAt) ? day(o.paidAtVoidAt) : '') || day(o.paidAt) || date;
      push(d, o.id, 'Payment', `Payment for ${esc(ref(o))}`, 'Cash / Bank', cash, 0);
      push(d, o.id, 'Payment', `Payment for ${esc(ref(o))}`, 'Accounts Receivable', 0, cash);
    }
    const gift = r2(o.giftCardDiscount);
    if (gift > 0) {
      const d = day(o.paidAt) || date;
      push(d, o.id, 'Payment', `Gift card redeemed for ${esc(ref(o))}`, 'Gift Card Liability', gift, 0);
      push(d, o.id, 'Payment', `Gift card redeemed for ${esc(ref(o))}`, 'Accounts Receivable', 0, gift);
    }
    // The void: the share of the price not yet credited (credit notes are in price terms,
    // lib/invoice-reversal.js creditRoom) comes off every invoice line in the same proportion.
    // Voiding writes no credit note, so without this a voided invoice stayed revenue for good.
    if (o.voidedAt && price > 0) {
      const share = Math.max(0, price - credited) / price;
      if (share > 0) {
        const arLeft = r2(bill * share);
        const vatLeft = r2(vat * share);
        const d = day(o.voidedAt) || date;
        push(d, o.id, 'Void', `Invoice voided: ${esc(ref(o))}`, 'Revenue', r2(arLeft - vatLeft), 0);
        if (vatLeft > 0) push(d, o.id, 'Void', `Invoice voided: ${esc(ref(o))}`, 'VAT Payable', vatLeft, 0);
        push(d, o.id, 'Void', `Invoice voided: ${esc(ref(o))}`, 'Accounts Receivable', 0, arLeft);
      }
    }
    // Money paid BEFORE the void is owed back too (Turki, Dec 4): on the day of the void it moves
    // from the invoice (A/R) to what the shop owes the customer, so the voided job's A/R closes.
    if ((o.voidedAt || o.creditedAt) && paidBefore > 0) {
      const d = day(o.voidedAt || o.creditedAt) || date;
      push(d, o.id, 'Owed back', `Paid before the void, owed back: ${esc(ref(o))}`, 'Accounts Receivable', paidBefore, 0);
      push(d, o.id, 'Owed back', `Paid before the void, owed back: ${esc(ref(o))}`, 'Customer Credit', 0, paidBefore);
    }
    // Money received after the void, and refunds of it: the customer's credit, not A/R
    if (pav) {
      const receipts = Array.isArray(pav.receipts) && pav.receipts.length ? pav.receipts : (afterVoid > 0 ? [{ at: pav.at, amount: afterVoid }] : []);
      for (const rc of receipts) {
        const amt = r2(rc && rc.amount);
        if (!(amt > 0)) continue;
        const d = day(rc && rc.at) || day(o.voidedAt) || date;
        push(d, o.id, 'Receipt after void', `Received after void: ${esc(ref(o))}`, 'Cash / Bank', amt, 0);
        push(d, o.id, 'Receipt after void', `Received after void: ${esc(ref(o))}`, 'Customer Credit', 0, amt);
      }
      for (const rf of (Array.isArray(pav.refunds) ? pav.refunds : [])) {
        const amt = r2(rf && rf.amount);
        if (!(amt > 0) || (rf && rf.kind === 'carried')) continue;
        const d = day(rf && rf.at) || date;
        push(d, o.id, 'Refund', `Refund after void: ${esc(ref(o))}`, 'Customer Credit', amt, 0);
        push(d, o.id, 'Refund', `Refund after void: ${esc(ref(o))}`, 'Cash / Bank', 0, amt);
      }
    }
    // A carry onto this job: the full amount on its day, then an adjustment for what no longer counts
    const OP = global.KhaytOrderPayment;
    const cf = o.carriedFrom && typeof o.carriedFrom === 'object' ? o.carriedFrom : null;
    if (cf && OP && typeof OP.effectiveCarry === 'function' && !o.voidedAt && !o.creditedAt) {
      const book = Array.isArray(c.orders) ? c.orders : [];
      const from = book.find((x) => x && x.id === cf.jobId);
      const desc = `Carried from ${esc(from ? ref(from) : String(cf.jobId || ''))} to ${esc(ref(o))}`;
      const problem = typeof OP.carryProblemOf === 'function' ? OP.carryProblemOf(o, book, c) : null;
      // A carry that never stood (no source, another currency) is not booked at all.
      const booked = !problem || problem.reason === 'capped' ? r2(cf.amount) : 0;
      if (booked > 0) {
        const d = day(cf.at) || date;
        push(d, o.id, 'Transfer', desc, 'Customer Credit', booked, 0);
        push(d, o.id, 'Transfer', desc, 'Accounts Receivable', 0, booked);
        const counts = r2(OP.effectiveCarry(o, book, c));
        const back = r2(booked - counts);
        if (back > 0.005) {
          const ad = day(o.updatedAt) || day(c.today) || d;
          push(ad, o.id, 'Transfer adjustment', `Carry no longer counted in full: ${desc}`, 'Accounts Receivable', back, 0);
          push(ad, o.id, 'Transfer adjustment', `Carry no longer counted in full: ${desc}`, 'Customer Credit', 0, back);
        }
      }
    }
    return rows;
  }

  const api = { journalRowsFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytJournalRows = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
