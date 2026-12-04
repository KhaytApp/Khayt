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
 *   Credit note    Revenue Dr · VAT Payable Dr · A/R Cr      each on its own date, grossed up to
 *                                                             the DUE as orderCreditedDueRaw does
 *                                                             (a note is in price terms; on a
 *                                                             tax-on-top shop it takes its tax
 *                                                             too) and split in the invoice's
 *                                                             own revenue / tax proportion
 *   Payment        Cash Dr · A/R Cr                          (cash on the invoice; NOT money
 *                                                             received after a void)
 *   Gift card      Gift Card Liability Dr · A/R Cr
 *   VOID           Revenue Dr · VAT Payable Dr · A/R Cr      what is LEFT of each invoice line
 *                                                             after the credit notes, on the
 *                                                             void's date, so all three close to
 *                                                             0.00 exactly
 *   Owed back      A/R Dr · Customer Credit Cr               what was paid BEFORE the void, on the
 *                                                             void's day: it is owed back too
 *   After a void   Cash Dr · Customer Credit Cr              each receipt, on its day
 *   Refund         Customer Credit Dr · Cash Cr              each refund after a void
 *   Carry (in)     Customer Credit Dr · A/R Cr               on the job carried ONTO, its full
 *                                                             amount on the carry's day. Then,
 *                                                             APPENDED, never by changing it:
 *     adjustment   A/R Dr · Customer Credit Cr               what no longer counts (a price cut,
 *                                                             cash paid after, a credit note),
 *                                                             dated the LATEST stored event after
 *                                                             the carry (a price edit, a payment,
 *                                                             a credit note), else the carry's
 *                                                             own day; never "today". It is ONE
 *                                                             row: when something new happens its
 *                                                             amount follows and its date moves to
 *                                                             that event (re-import whole periods).
 *     reversal     A/R Dr · Customer Credit Cr               what still counted, on the day the
 *                                                             job was voided, or the carry was
 *                                                             removed (`carriesRemoved`, dated by
 *                                                             lib/order-payment.js removeCarry).
 *                                                             A job holding a carry cannot be
 *                                                             deleted (lib/record-delete.js).
 * So Customer Credit nets to what the voided invoice still owes back, and each job's A/R to what
 * it still owes.
 */
(function (global) {
  const num = (v) => (Number.isFinite(+v) ? +v : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const day = (v) => String(v || '').slice(0, 10);
  const fx = (n) => r2(n).toFixed(2);

  /**
   * The day of the latest STORED event on the job, on or after `since`, that can change how much of
   * a carry counts: a price edit (editHistory), a payment (paidAt), a credit note. '' if none.
   * Never the clock: an export run twice gives the same date.
   */
  function latestEventAfter(o, since) {
    const days = [];
    for (const e of (Array.isArray(o.editHistory) ? o.editHistory : [])) {
      if (e && e.fields && typeof e.fields === 'object' && Object.keys(e.fields).some((k) => /price|discount|tax/i.test(k))) days.push(day(e.at));
    }
    days.push(day(o.paidAt));
    for (const cn of (Array.isArray(o.creditNotes) ? o.creditNotes : [])) days.push(day(cn && (cn.issuedAt || cn.date || cn.at)));
    return days.filter((d) => d && d >= since).sort().pop() || '';
  }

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
    // A credit note is in PRICE terms (lib/invoice-reversal.js creditRoom). On a tax-on-top shop
    // the bill is more than the price, and the note takes its share of the tax with it.
    const gross = price > 0 && bill > price ? bill / price : 1;
    const date = day(o.date || o.timestamp);
    const what = esc(o.project || o.client || 'Order');
    const push = (d, doc, type, desc, account, dr, cr, v) => rows.push([d, doc, type, desc, account, dr ? fx(dr) : '', cr ? fx(cr) : '', v == null ? '' : v, cur]);

    // Invoice
    push(date, o.id, 'Invoice', what, 'Accounts Receivable', bill, 0, fx(vat));
    push(date, o.id, 'Invoice', what, 'Revenue', 0, sub);
    if (vat > 0) push(date, o.id, 'Invoice', 'VAT Payable', 'VAT Payable', 0, vat);
    // Credit notes
    let arCredited = 0, vatCredited = 0;
    for (const cn of (Array.isArray(o.creditNotes) ? o.creditNotes : [])) {
      const amt = r2(cn && cn.amount);
      if (!(amt > 0)) continue;
      const g = r2(amt * gross);
      const gVat = bill > 0 ? r2(g * vat / bill) : 0;
      arCredited = r2(arCredited + g);
      vatCredited = r2(vatCredited + gVat);
      const d = day((cn && (cn.issuedAt || cn.date || cn.at)) || o.date);
      const doc = (cn && cn.id) || o.id;
      const desc = esc((cn && cn.reason) || 'Credit note');
      push(d, doc, 'Credit Note', desc, 'Revenue', r2(g - gVat), 0);
      if (gVat > 0) push(d, doc, 'Credit Note', desc, 'VAT Payable', gVat, 0);
      push(d, doc, 'Credit Note', desc, 'Accounts Receivable', 0, g);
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
    // The void: what is left of each invoice line after the credit notes comes off, so revenue,
    // tax and A/R all close to 0.00 exactly. Voiding writes no credit note, so without this a
    // voided invoice stayed revenue for good.
    if (o.voidedAt && price > 0) {
      const arLeft = r2(Math.max(0, bill - arCredited));
      const vatLeft = r2(Math.max(0, Math.min(arLeft, vat - vatCredited)));
      if (arLeft > 0.005) {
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
    // Carries onto this job: the one it holds now and every one removed from it (dated). Each is
    // booked in full on its day, then only ever APPENDED to: an adjustment, then a reversal.
    const OP = global.KhaytOrderPayment;
    const carries = [];
    for (const r of (Array.isArray(o.carriesRemoved) ? o.carriesRemoved : [])) {
      if (r && typeof r === 'object') carries.push({ c: r, removedAt: day(r.removedAt) });
    }
    if (o.carriedFrom && typeof o.carriedFrom === 'object') carries.push({ c: o.carriedFrom, removedAt: '' });
    if (carries.length && OP && typeof OP.effectiveCarry === 'function' && typeof OP.carryProblemOf === 'function') {
      const book = Array.isArray(c.orders) ? c.orders : [];
      for (const { c: cf, removedAt } of carries) {
        // The carry as it stood on its own job, before that job was voided or it was removed.
        const asMade = Object.assign({}, o, { carriedFrom: cf });
        delete asMade.voidedAt;
        delete asMade.creditedAt;
        delete asMade.carriesRemoved;
        const problem = OP.carryProblemOf(asMade, book, c);
        // A carry that never stood (no source, another currency) moved nothing: nothing is booked.
        const booked = !problem || problem.reason === 'capped' ? r2(cf.amount) : 0;
        if (!(booked > 0)) continue;
        const from = book.find((x) => x && x.id === cf.jobId);
        const desc = `Carried from ${esc(from ? ref(from) : String(cf.jobId || ''))} to ${esc(ref(o))}`;
        const at = day(cf.at) || date;
        push(at, o.id, 'Transfer', desc, 'Customer Credit', booked, 0);
        push(at, o.id, 'Transfer', desc, 'Accounts Receivable', 0, booked);
        if (removedAt) {
          push(removedAt, o.id, 'Transfer reversal', `Carry removed: ${desc}`, 'Accounts Receivable', booked, 0);
          push(removedAt, o.id, 'Transfer reversal', `Carry removed: ${desc}`, 'Customer Credit', 0, booked);
          continue;
        }
        const counts = r2(OP.effectiveCarry(asMade, book, c));
        const back = r2(booked - counts);
        if (back > 0.005) {
          const ad = latestEventAfter(o, at) || at;
          push(ad, o.id, 'Transfer adjustment', `Carry no longer counted in full: ${desc}`, 'Accounts Receivable', back, 0);
          push(ad, o.id, 'Transfer adjustment', `Carry no longer counted in full: ${desc}`, 'Customer Credit', 0, back);
        }
        if (o.voidedAt && counts > 0.005) {
          const vd = day(o.voidedAt) || at;
          push(vd, o.id, 'Transfer reversal', `Job voided: ${desc}`, 'Accounts Receivable', counts, 0);
          push(vd, o.id, 'Transfer reversal', `Job voided: ${desc}`, 'Customer Credit', 0, counts);
        }
      }
    }
    return rows;
  }

  const api = { journalRowsFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytJournalRows = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
