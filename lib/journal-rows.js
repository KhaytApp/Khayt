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
 *   Overpaid       Cash Dr · Customer Credit Cr              money received ABOVE the bill on a job
 *                                                             that is not voided (order.overpaid), on
 *                                                             each receipt's day: owed back, no revenue
 *                                                             and no VAT
 *   Refund         Customer Credit Dr · Cash Cr              each refund of it, on its day
 *   Carry (in)     Customer Credit Dr · A/R Cr               on the job carried ONTO: its full
 *                                                             amount, on the later of the carry's
 *                                                             day and the day the job first became
 *                                                             finished.
 *     reversal     A/R Dr · Customer Credit Cr               the same full amount, on the earlier
 *                                                             of the day the carry was removed
 *                                                             (`carriesRemoved`) and the day the
 *                                                             job was voided. A job holding a
 *                                                             carry cannot be deleted
 *                                                             (lib/record-delete.js).
 *   No adjustment row: a carry the job later needs less of leaves a CREDIT on its A/R.
 *   Every CARRY row comes from a fact stored when it happened. Still derived from the job as it is
 *   now, so they can change a period already exported: the invoice row (an edit) and the payment
 *   rows (one row for paidAmount on paidAt; a second payment moves it, clearing a payment removes
 *   it). Since #3108 phase 2 the payment rows are the job's payment log, each entry on its own day and a
 *   lowering on the day it was made, wherever that log is the whole story (paymentLogRows).
 * So Customer Credit plus the jobs' A/R credit balances nets to what is owed back, and each job
 * balances. Every date is the shop's own day.
 */
(function (global) {
  const num = (v) => (Number.isFinite(+v) ? +v : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  // The SHOP's day (#3003 Fable read): a void, removal or credit note saved with a time is an ISO
  // moment in UTC, and its first ten characters are UTC's day: 01:30 in Riyadh on 1 Dec read as
  // 30 Nov, and a credit note at 01:00 on 1 Jan landed its VAT in the quarter before. A plain
  // YYYY-MM-DD is already a local day and is kept, as lib/shop-documents.js dayOf does.
  const day = (v) => {
    if (v == null || v === '') return '';
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    if (isNaN(d.getTime())) return s.slice(0, 10);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const fx = (n) => r2(n).toFixed(2);

  /** The day the job first became finished (statusHistory), when it entered the export; '' if unknown. */
  function firstFinishedDay(o) {
    const days = (Array.isArray(o.statusHistory) ? o.statusHistory : [])
      .filter((h) => h && (h.status === 'completed' || h.status === 'delivered'))
      .map((h) => day(h.at)).filter(Boolean).sort();
    return days[0] || '';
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
    // At the currency's OWN digits (a Kuwaiti dinar's 0.006 is not 0.01; a yen has none): every amount
    // this job's rows compute and print. Two for a code the currency list does not know.
    const CurM = global.KhaytCurrencies;
    const dg = CurM && typeof CurM.minorDigits === 'function' && /^[A-Za-z]{3}$/.test(cur) ? CurM.minorDigits(cur) : 2;
    const r2 = (n) => Math.round(num(n) * Math.pow(10, dg)) / Math.pow(10, dg);
    const fx = (n) => r2(n).toFixed(dg);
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
    const Rev = global.KhaytInvoiceReversal || (typeof require === 'function' ? require('./invoice-reversal.js') : null);
    for (const cn of (Array.isArray(o.creditNotes) ? o.creditNotes : [])) {
      const amt = r2(cn && cn.amount);
      if (!(amt > 0)) continue;
      // A note stamped with what it reverses (#3119: lib/invoice-reversal.js creditNote `vat`) is
      // booked at the figures its paper prints, to the fils. An older note: its share of the bill.
      // An older note: its share of the bill by lib/invoice-reversal.js shareOfBill, the one rule the
      // next note's remainder and what is owed use too (#3132 re-check B).
      const kept = Rev && typeof Rev.stampedFigures === 'function' ? Rev.stampedFigures(cn && cn.vat, cn && cn.amount) : null;
      const share = kept || Rev.shareOfBill(amt, price, bill, vat, dg);
      const g = r2(share.total);
      const gVat = r2(share.vat);
      arCredited = r2(arCredited + g);
      vatCredited = r2(vatCredited + gVat);
      const d = day((cn && (cn.issuedAt || cn.date || cn.at)) || o.date);
      // The number the note PRINTS (lib/invoice-reversal.js creditNoteNumber): its own, or for an older
      // note CN-<job id>, as its paper says, never its internal id (#3075 review).
      const doc = Rev.creditNoteNumber(o, cn);
      const desc = esc((cn && cn.reason) || 'Credit note');
      push(d, doc, 'Credit Note', desc, 'Revenue', r2(g - gVat), 0);
      // A VAT figure below nothing is never stamped (stampedFigures), but the entry balances anyway.
      if (gVat > 0) push(d, doc, 'Credit Note', desc, 'VAT Payable', gVat, 0);
      else if (gVat < 0) push(d, doc, 'Credit Note', desc, 'VAT Payable', 0, -gVat);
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
    // PAYMENTS AS DATED FACTS (#3108 phase 2, #54): each entry of the job's payment log on its own day,
    // a lowering (cleared, taken back, cut with the price) as its own reversal on the day it was made,
    // so no later change re-dates a row in a period already exported. Used only where the log is the
    // whole story: it adds up to what the job holds (paymentLogFor) and to this cash, to the job's
    // digits (on a voided job, to what was paid before the void: a void never re-dates a payment).
    // Anywhere else, the rule before: one row for the cash on paidAt.
    const log = paymentLogRows(o, cash, r2);
    if (log) {
      for (const e of log) {
        const d = day(e.at) || date;
        if (e.amount > 0) {
          push(d, o.id, 'Payment', `Payment for ${esc(ref(o))}`, 'Cash / Bank', e.amount, 0);
          push(d, o.id, 'Payment', `Payment for ${esc(ref(o))}`, 'Accounts Receivable', 0, e.amount);
        } else {
          const back = -e.amount;
          const words = e.why === 'cleared' ? `Payment cleared: ${esc(ref(o))}`
            : e.why === 'price_cut' ? `Payment lowered with the price: ${esc(ref(o))}`
            : e.why === 'credit_note' ? `Payment lowered with a credit note: ${esc(ref(o))}`
              : `Payment lowered: ${esc(ref(o))}`;
          push(d, o.id, 'Payment', words, 'Accounts Receivable', back, 0);
          push(d, o.id, 'Payment', words, 'Cash / Bank', 0, back);
        }
      }
    } else if (cash > 0) {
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
    // The gift-card money a voided (or fully credited) job gave back to its cards (money fuzz r6,
    // lib/gift-card.js restoreOnReversal), on the day it was given back: the redemption's mirror, so the
    // job's receivable closes and the cards owe the customer again.
    // Each restore on its own day (a later repair never re-dates an earlier one); an older record with
    // only the total is one restore on giftCardRestoredAt.
    const backs = Array.isArray(o.giftCardRestores) && o.giftCardRestores.length ? o.giftCardRestores
      : (o.giftCardRestoredAt ? [{ at: o.giftCardRestoredAt, amount: o.giftCardRestored }] : []);
    for (const gb of backs) {
      const giftBack = r2(gb && gb.amount);
      if (!(giftBack > 0)) continue;
      const d = day(gb.at) || day(o.voidedAt || o.creditedAt) || date;
      push(d, o.id, 'Gift card back', `Gift card restored, ${esc(ref(o))} voided`, 'Accounts Receivable', giftBack, 0);
      push(d, o.id, 'Gift card back', `Gift card restored, ${esc(ref(o))} voided`, 'Gift Card Liability', 0, giftBack);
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
        // A refund with no day recorded is booked on the void's day (not the invoice's), as the
        // undated rest below is, with the same words, so the row never moves when it is written down.
        const dated = day(rf && rf.at);
        const d = dated || day(o.voidedAt || o.creditedAt) || date;
        const words = dated ? `Refund after void: ${esc(ref(o))}` : `Refund after void (no date recorded): ${esc(ref(o))}`;
        push(d, o.id, 'Refund', words, 'Customer Credit', amt, 0);
        push(d, o.id, 'Refund', words, 'Cash / Bank', 0, amt);
      }
      // A record that says `refunded` beyond its listed refunds (an older shape): the rest is one
      // refund on the void's day, as cash flow counts it apart (undated). The next refund recorded
      // turns it into an undated first ENTRY of the same amount (lib/order-payment.js
      // recordRefundAfterVoid), which the loop above books on the same day, with the same words, so
      // this row never moves and never doubles.
      const listed = r2((Array.isArray(pav.refunds) ? pav.refunds : []).reduce((x, rf) => x + ((rf && rf.kind !== 'carried') ? (+rf.amount || 0) : 0), 0));
      const undated = r2(num(pav.refunded) - listed);
      if (undated > 0.005) {
        const d = day(o.voidedAt || o.creditedAt) || date;
        push(d, o.id, 'Refund', `Refund after void (no date recorded): ${esc(ref(o))}`, 'Customer Credit', undated, 0);
        push(d, o.id, 'Refund', `Refund after void (no date recorded): ${esc(ref(o))}`, 'Cash / Bank', 0, undated);
      }
    }
    // Money received ABOVE the bill (order.overpaid, lib/order-payment.js): a customer credit, owed
    // back, on each receipt's own day (one per key, overpaidReceipts), and each refund of it on its
    // own day. No revenue and no VAT: it was never earned. Every row is a dated fact, so an exported
    // period never moves when a later receipt or refund is written.
    // Each receipt at what it first RECEIVED (`gross`), on its own day, and each later correction of it
    // as a reversal on the day it was made (#3108): a receipt's day is never restated.
    const OPv = global.KhaytOrderPayment;
    const over = OPv && typeof OPv.overpaidReceiptsGross === 'function' ? OPv.overpaidReceiptsGross(o)
      : (OPv && typeof OPv.overpaidReceipts === 'function' ? OPv.overpaidReceipts(o) : []);
    for (const rc of over) {
      const amt = r2(rc && rc.amount);
      if (!(amt > 0)) continue;
      const d = day(rc && rc.at) || date;
      push(d, o.id, 'Overpaid', `Received above the bill, owed back: ${esc(ref(o))}`, 'Cash / Bank', amt, 0);
      push(d, o.id, 'Overpaid', `Received above the bill, owed back: ${esc(ref(o))}`, 'Customer Credit', 0, amt);
    }
    const firstOver = over.length ? (day(over[0].at) || date) : date;
    // A REVERSAL of kept money (#3108), on the day of the correction. 'cleared' and 'taken_back': money
    // never received, the receipt's mirror (Dr Customer Credit, Cr Cash). 'shrunk': the kept money now
    // pays the raised price, which the job's payment row above already books as cash on Accounts
    // Receivable, so this takes that cash back off the credit (Dr Customer Credit, Cr Cash): with the
    // payment row, Customer Credit to Accounts Receivable, and no cash moves.
    const revs = OPv && typeof OPv.overpaidReversals === 'function' ? OPv.overpaidReversals(o) : [];
    for (const rv of revs) {
      const amt = r2(rv && rv.amount);
      if (!(amt > 0)) continue;
      const d = day(rv && rv.at) || firstOver;
      const words = rv.why === 'shrunk'
        ? `Money kept above the bill applied to the raised price: ${esc(ref(o))}`
        : `Money above the bill not received after all (${rv.why === 'cleared' ? 'payment cleared' : 'payment lowered'}): ${esc(ref(o))}`;
      push(d, o.id, 'Overpaid', words, 'Customer Credit', amt, 0);
      push(d, o.id, 'Overpaid', words, 'Cash / Bank', 0, amt);
    }
    for (const rf of (o.overpaid && Array.isArray(o.overpaid.refunds) ? o.overpaid.refunds : [])) {
      const amt = r2(rf && rf.amount);
      if (!(amt > 0)) continue;
      const dated = day(rf && rf.at);
      const words = dated ? `Refund of money paid above the bill: ${esc(ref(o))}` : `Refund of money paid above the bill (no date recorded): ${esc(ref(o))}`;
      push(dated || firstOver, o.id, 'Refund', words, 'Customer Credit', amt, 0);
      push(dated || firstOver, o.id, 'Refund', words, 'Cash / Bank', 0, amt);
    }
    // Carries onto this job: the one it holds now and every one removed from it. EVERY ROW COMES
    // FROM A FACT STORED WHEN IT HAPPENED, never from the job's state now (#3003 Fable read), so an
    // export of a period is the same however often it is made again:
    //   Transfer   the carry's full amount, on the later of its day and the day this job first
    //              became finished (it never lands in a period before the job enters the export);
    //   reversal   the SAME full amount, on the earlier of the day it was removed (carriesRemoved)
    //              and the day this job was voided or credited in full, never before the transfer.
    // No adjustment: if the job later needs less of the carry (a price cut, cash paid after), the
    // difference stays as a CREDIT on this job's A/R, the customer's overpayment on it. So:
    // Customer Credit + the jobs' A/R credit balances = what is owed back (lib/order-payment.js).
    const OP = global.KhaytOrderPayment;
    const carries = [];
    for (const r of (Array.isArray(o.carriesRemoved) ? o.carriesRemoved : [])) {
      if (r && typeof r === 'object') carries.push({ c: r, removedAt: day(r.removedAt) });
    }
    if (o.carriedFrom && typeof o.carriedFrom === 'object') carries.push({ c: o.carriedFrom, removedAt: '' });
    if (carries.length && OP && typeof OP.carryProblemOf === 'function') {
      const book = Array.isArray(c.orders) ? c.orders : [];
      const ended = day(o.voidedAt || o.creditedAt);
      const finished = firstFinishedDay(o);
      for (const { c: cf, removedAt } of carries) {
        // Whether the carry stood when made: its source in the book, voided, all one currency.
        // None of these can change afterwards; how much it COUNTS now does not enter (no 'capped').
        const asMade = Object.assign({}, o, { carriedFrom: cf });
        delete asMade.voidedAt;
        delete asMade.creditedAt;
        delete asMade.carriesRemoved;
        const problem = OP.carryProblemOf(asMade, book, c);
        const booked = !problem || problem.reason === 'capped' ? r2(cf.amount) : 0;
        if (!(booked > 0)) continue;
        const from = book.find((x) => x && x.id === cf.jobId);
        const desc = `Carried from ${esc(from ? ref(from) : String(cf.jobId || ''))} to ${esc(ref(o))}`;
        const at = [day(cf.at) || date, finished].filter(Boolean).sort().pop();
        push(at, o.id, 'Transfer', desc, 'Customer Credit', booked, 0);
        push(at, o.id, 'Transfer', desc, 'Accounts Receivable', 0, booked);
        const ends = [removedAt, ended].filter(Boolean).sort();
        if (ends.length) {
          const rd = [ends[0], at].sort().pop();
          const why = ends[0] === removedAt && removedAt ? 'Carry removed' : 'Job voided';
          push(rd, o.id, 'Transfer reversal', `${why}: ${desc}`, 'Accounts Receivable', booked, 0);
          push(rd, o.id, 'Transfer reversal', `${why}: ${desc}`, 'Customer Credit', 0, booked);
        }
      }
    }
    return rows;
  }

  /**
   * The job's payment log as the journal books it: [{ at, amount, why, noDate }] at the row currency's
   * digits (an entry of 0 there left out), or null when the log is not the whole story
   * (lib/order-payment.js paymentLogFor refuses it, or it does not net to `cash` at these digits).
   */
  function paymentLogRows(o, cash, round) {
    const OP = global.KhaytOrderPayment || (typeof require === 'function' ? require('./order-payment.js') : null);
    const log = OP && typeof OP.paymentLogFor === 'function' ? OP.paymentLogFor(o) : null;
    if (!log) return null;
    const rows = log.map((e) => ({ at: e.at, amount: round(e.amount), why: e.why || null, noDate: e.noDate === true }))
      .filter((e) => e.amount !== 0);
    const sum = round(rows.reduce((s, e) => s + e.amount, 0));
    if (sum !== round(cash)) return null;
    return rows;
  }

  const api = { journalRowsFor, paymentLogRows };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytJournalRows = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
