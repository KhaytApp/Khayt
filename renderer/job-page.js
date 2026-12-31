/**
 * The job page (S1 · desktop M4): one place to see a job, with the next step
 * pinned. Figma 7Iqw0GcrLLRW7CLDEhTa1P: page 74:387, money on a quote 95:422.
 *
 * This is the READ side. What the next step is, its pill, its stage track and
 * why a step is refused all come from the shared rule `lib/order-next-step.js`
 * (KhaytOrderNextStep.nextSteps), the same one the Mac and the iPhone word;
 * the margin from `lib/order-edit.js marginOf`. This file only draws them.
 *
 * Moves along the queue go through the desktop's own `updateStatus` (which
 * runs the status gate and asks for actuals when it must). A step that needs
 * a question the page does not ask yet — hold, a failed check, shipping —
 * opens the existing job editor, which stays until the page covers all it does.
 *
 * Opened from a job's ⋯ menu ("Open page"); Back returns to where you were.
 */
(function (global) {
  'use strict';

  // The html`` tag escapes every value (lib/html-tag.js loads first in both windows; required under Node).
  // rawHtml marks the two pieces other screens build and escape themselves, until they move to the tag:
  // the pay-link line (renderer/quote-pay-link.js) and profitability (renderer/expenses.js).
  const { html, rawHtml } = global.KhaytHtml || require('../lib/html-tag.js');
  const NS = () => global.KhaytOrderNextStep;
  const ED = () => global.KhaytOrderEdit;
  let openId = null;
  // Plan questions folded with "Not now" (job id + question key), until the page is opened again.
  const planLater = new Set();
  // The actual time being corrected in Activity ('printingStartedAt' | 'completedAt'), or null.
  let editingTime = null;

  const byId = (id) => (typeof printLog !== 'undefined' ? printLog.find((o) => o.id === id) : null);
  const clientName = (o) => {
    const c = o && o.clientId && typeof clients !== 'undefined' ? clients.find((x) => x.id === o.clientId) : null;
    return c && typeof localName === 'function' ? localName(c) : '';
  };
  const day = (iso) => {
    if (!iso) return '';
    const ms = Date.parse(String(iso).length === 10 ? iso + 'T00:00:00' : iso);
    return Number.isFinite(ms) ? new Date(ms).toLocaleDateString(localeTag(), { day: 'numeric', month: 'short' }) : '';
  };
  // In the job's own currency at its own digits (a dinar's 10.125 is not 10.13: the rules compare
  // to the fils, and a figure shown otherwise would be refused when typed back, #3069 review).
  const money = (o, n) => {
    const Money = global.KhaytOrderMoney;
    const code = Money && Money.orderCurrency ? Money.orderCurrency(o, { settings: global.settings, clients: global.clients }) : o.currency;
    if (typeof fmtMoneyMinor === 'function' && code) return fmtMoneyMinor(n, code);
    return typeof fmtMoneyIn === 'function' && o.currency ? fmtMoneyIn(n, o.currency) : fmtMoney(n);
  };
  const OWN_WORDS = { paid: 'jp.stage_paid', cancelled: 'jp.stage_cancelled', split: 'jp.stage_split' };
  const stageWord = (stage) => t(OWN_WORDS[stage] || ('queue.' + stage));

  function partsHtml(o) {
    const parts = Array.isArray(o.parts) ? o.parts : [];
    if (!parts.length) return html`<p class="jp-empty">${t('jp.no_parts')}</p>`;
    return parts.map((p) => {
      const qty = Math.max(1, +p.qty || 1);
      const what = [`×${qty}`, [shownMaterial(p.material), p.color].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
      const g = +p.printWeight || +p.weight || 0;
      const h = +p.printTime || 0;
      const mins = Math.round(h * 60);
      const size = [g ? t('ca.grams', { n: Math.round(g) }) : '', h ? t('board.hours_minutes', { h: Math.floor(mins / 60), m: mins % 60 }) : ''].filter(Boolean).join(' · ');
      return html`<div class="jp-part"><div><div class="jp-part-name">${p.name || '—'}</div>
        <div class="jp-sub">${what}</div></div><div class="jp-num">${size}</div></div>`;
    });
  }

  /**
   * What came in after the void, said truly (#2960 final read): one receipt with its day; several
   * as the total, how many, and the LAST day ("SAR 400 received after void (2 payments, last 2 Dec)").
   */
  function pavLine(o) {
    // Money paid BEFORE the void is owed back too (Turki, Dec 4), said first; then what came after.
    const OP = global.KhaytOrderPayment;
    const before = OP && OP.paidBeforeVoidOf ? OP.paidBeforeVoidOf(o) : 0;
    const lines = before > 0 ? [t('jp.pav_before_line', { amount: money(o, before) })] : [];
    const pav = o.paidAfterVoid || {};
    if (+pav.amount > 0) {
      const rc = Array.isArray(pav.receipts) && pav.receipts.length ? pav.receipts : [{ at: pav.at, amount: pav.amount }];
      const total = money(o, +pav.amount || 0);
      if (rc.length < 2) lines.push(t('jp.pav_line', { amount: total, date: day(rc[0] && rc[0].at) || '' }));
      else lines.push(t('jp.pav_line_many', { amount: total, n: rc.length, date: day(rc.map((r) => r && r.at).filter(Boolean).sort().pop()) || '' }));
    }
    return lines.join(' · ');
  }

  /**
   * Money that came in ABOVE the bill (order.overpaid, lib/order-payment.js), as Figma 223:154 says
   * it: "SAR 50.00 came in above the bill (3 Nov 2026, online payment)." Empty when none.
   */
  function overpaidLine(o) {
    const OP = global.KhaytOrderPayment;
    const rc = OP && OP.overpaidReceipts ? OP.overpaidReceipts(o) : [];
    if (!rc.length) return '';
    const total = money(o, OP.overpaidIn(o));
    if (rc.length > 1) {
      return t('jp.overpaid_line_many', { amount: total, n: rc.length, date: day(rc.map((r) => r && r.at).filter(Boolean).sort().pop()) || '' });
    }
    const how = rc[0].method && rc[0].method !== 'portal' ? t('pay.method.' + rc[0].method) : t('jp.overpaid_online');
    return t('jp.overpaid_line', { amount: total, date: day(rc[0].at) || '', how });
  }

  /** The amount box's step at the job currency's own digits (0.001 for a dinar, 1 for a yen). */
  function amountStep(o) {
    const Money = global.KhaytOrderMoney;
    const Cur = global.KhaytCurrencies;
    const code = Money && Money.orderCurrency ? Money.orderCurrency(o, { settings: global.settings, clients: global.clients }) : o.currency;
    const d = Cur && Cur.minorDigits && code ? Cur.minorDigits(code) : 2;
    return d > 0 ? (1 / Math.pow(10, d)).toFixed(d) : '1';
  }

  function moneyHtml(o, steps) {
    const quote = steps.stage === 'quote';
    const paid = +o.paidAmount || 0;
    const parts = Array.isArray(o.parts) ? o.parts : [];
    // A part's `baseCost` is its whole line (quantity included, as
    // lib/order-edit.js costedOf sums it) and is in the SHOP's currency, so a
    // job taken in another one shows it divided by the rate it was taken at,
    // as its price is. It was multiplied by the quantity again and shown in
    // the job's currency unconverted (pre-release review, Nov 16).
    const fx = +o.fxRate > 0 && +o.fxRate !== 1 ? +o.fxRate : 1;
    // The job's cost (lib/order-money.js jobCost): parts, components, overhead,
    // and a product's labour and packaging carried once at the order level.
    const cost = KhaytOrderMoney.jobCost(o) / fx;
    const once = KhaytOrderMoney.jobFixedCost(o, { components: false, overhead: false });
    const margin = ED() && ED().marginOf ? ED().marginOf(o) : null;
    const row = (label, value, cls) => html`<div class="jp-row ${cls || ''}"><span>${label}</span><span class="jp-num">${value}</span></div>`;
    // Paid after the invoice was voided or credited (lib/order-payment.js; Figma 220:151): said at
    // the top of the card until the refund is recorded.
    const OP = global.KhaytOrderPayment;
    const book = global.printLog || [];
    // What is still owed back NETS the carries live jobs point at (#2981: owedBackOf needs the book).
    const owedBack = OP && OP.owedBackOf ? OP.owedBackOf(o, book, { settings: global.settings, clients: global.clients }) : 0;
    const excess = OP && OP.carryExcessOf ? OP.carryExcessOf(o, book, { settings: global.settings, clients: global.clients }) : 0;
    // ONE card for everything owed back (Figma 223:151): after a void or credit note its line; money
    // that came in ABOVE the bill (overpaid) its own line, on a live job (frame A) or beside the void's.
    const reversed = !!(o.voidedAt || o.creditedAt);
    const lines = [reversed ? pavLine(o) : '', overpaidLine(o)].filter(Boolean);
    // A PRICE CUT FROM ANOTHER DEVICE left this job paid above its bill (#120, Figma 263:151 A2): the excess
    // is already kept as owed back; the shop is asked once what to do with it. Shown INSTEAD of the
    // owed-back card until answered (then the card is as any other: frame A3).
    // A payment plan holding the money (#3213 review 1): nothing was kept, so there is nothing to refund
    // here; the shop is told the plan's rows are what to correct, and can only dismiss it.
    // Said while the job is still above its bill (a stale mark, the rows since corrected, is not), with no
    // dismiss: the question stays until the money is put right (#3246 review; item 105 is its way out).
    const OPa = global.KhaytOrderPayment;
    const stillAbove = !OPa || !OPa.aboveBillNow || OPa.aboveBillNow(o, { settings: global.settings, clients: global.clients }) > 0;
    const planHeld = !reversed && o.aboveBillAsk && o.aboveBillAsk.planHeld === true && +o.aboveBillAsk.amount > 0 && stillAbove;
    // A REPEATED question (the conflict's key kept by an earlier merge, the job above its bill again) is asked
    // even with nothing owed back: answering first keeps what is above the bill now (keepRepeatedAsk,
    // #3213 follow-up b), so its whole amount is what Refund and Keep act on.
    const marked = !!(o.aboveBillAsk && o.aboveBillAsk.planHeld === true);   // the plan's, said above or not at all
    const again = !reversed && !marked && o.aboveBillAsk && o.aboveBillAsk.repeated === true;
    const ask = !reversed && !marked && o.aboveBillAsk && +o.aboveBillAsk.amount > 0 && (owedBack > 0 || again) ? o.aboveBillAsk : null;
    const askAmount = ask ? money(o, again ? +ask.amount : Math.min(+ask.amount, owedBack)) : '';
    // Item 105 (a), Figma 274:151 A4-1: Keep the difference as owed back (the plan's newest recorded rows
    // collected short, lib/order-payment.js keepFromPlan). "Not now" only folds the buttons away until the
    // page is opened again: the question itself stays until the difference is kept.
    const planAmount = planHeld ? money(o, +o.aboveBillAsk.amount) : '';
    const planLaterNow = planHeld && planLater.has(o.id + '\u0001' + o.aboveBillAsk.key);
    const planHtml = planHeld ? html`<div class="jp-ask" role="status"><span>${t('jp.above_plan_held', { amount: planAmount, date: day(o.aboveBillAsk.at) || '' })}</span>
        ${mayEditInvoicing() && !planLaterNow ? html`<div class="jp-actions"><button type="button" class="btn primary small" data-jp="above-keep">${t('jp.above_plan_keep', { amount: planAmount })}</button>
        <button type="button" class="btn small" data-jp="above-later">${t('jp.above_plan_not_now')}</button></div>` : ''}</div>` : '';
    const askHtml = planHtml || (ask ? html`<div class="jp-ask" role="status"><span>${t(again ? 'jp.above_ask_again' : 'jp.above_ask', { amount: askAmount, date: day(ask.at) || '' })}</span>
        ${mayEditInvoicing() ? html`<div class="jp-actions"><button type="button" class="btn primary small" data-jp="above-refund">${t('jp.above_refund', { amount: askAmount })}</button>
        <button type="button" class="btn small" data-jp="above-keep">${t('jp.above_keep')}</button></div>` : ''}</div>` : '');
    const pavCard = (owedBack > 0 || excess > 0) && lines.length ? html`<div class="jp-pav" role="alert">
        ${lines.map((l) => html`<b>${l}</b>`)}
        ${owedBack > 0 ? html`<span>${t(reversed ? 'jp.pav_sub' : 'jp.overpaid_sub')}</span>` : ''}
        ${excess > 0 ? html`<span class="jp-pav-excess">${t('pav.carry_excess', { amount: money(o, excess) })}</span>` : ''}
        <div class="jp-actions">
          ${owedBack > 0 ? html`<button type="button" class="btn small" data-jp="pav-refund">${t('jp.pav_refund')}</button>
          <button type="button" class="btn small" data-jp="pav-carry">${t('pav.carry_btn')}</button>
          ${reversed ? html`<button type="button" class="btn small" data-jp="pav-reinvoice">${t('jp.pav_new_invoice')}</button>` : ''}` : ''}
          ${excess > 0 ? html`<button type="button" class="btn small" data-jp="pav-fix">${t('pav.carry_fix')}</button>` : ''}</div>
      </div>` : '';
    const pav = askHtml || pavCard;
    // On the job money was carried ONTO: what COUNTS (lib/order-payment.js effectiveCarry), with its
    // way back; and when it counts for less than its amount, or nothing, why (#2981 second read).
    const cf = o.carriedFrom && !o.voidedAt && !o.creditedAt && o.status !== 'quote' && o.status !== 'cancelled' ? o.carriedFrom : null;
    const counts = cf && OP && OP.effectiveCarry ? OP.effectiveCarry(o, book, { settings: global.settings, clients: global.clients }) : 0;
    const problem = cf && OP && OP.carryProblemOf ? OP.carryProblemOf(o, book, { settings: global.settings, clients: global.clients }) : null;
    const fromJob = cf ? book.find((x) => x && x.id === cf.jobId) : null;
    const carryRow = cf ? html`<div class="jp-row is-muted"><span>${t('pav.carried_from', { ref: fromJob ? jobRef(fromJob) : String(cf.jobId || '') })}</span>
        <span class="jp-num">${money(o, counts)} <button type="button" class="btn ghost small" data-jp="pav-uncarry">${t('pav.carry_remove')}</button></span></div>${
      problem ? html`<p class="jp-note jp-pav-excess">${t('pav.carry_cant_' + problem.reason, { amount: money(o, +cf.amount || 0), counts: money(o, problem.counts || 0) })}</p>` : ''}` : '';
    // Online payments left UNRECORDED for a currency mismatch (lib/portal-owner.js), each with its
    // "Dismiss: I'll handle it in Moyasar" (Figma 223:151, frame B's variant). Said until recorded or dismissed.
    const PO = global.KhaytPortalOwner;
    const mm = PO && PO.unresolvedMismatches ? PO.unresolvedMismatches(o) : [];
    const mismatch = mm.map((m, i) => html`<div class="jp-pav" role="alert">
        <b>${t('jp.mismatch_line', { amount: String(m.amount), paid: m.paidIn, job: m.currency || '?' })}</b>
        <div class="jp-actions"><button type="button" class="btn small" data-jp="mm-dismiss" data-i="${i}">${t('jp.mismatch_dismiss')}</button></div>
      </div>`);
    // Tabby/Tamara payments confirmed on a job that was already paid in full: NO money moved, so each
    // stays here until the shop applies it to the job or says it was the same payment (#3141,
    // lib/bnpl-confirm.js unappliedLinks).
    const BC = global.KhaytBnplConfirm;
    const paidText = (l) => {
      const got = global.KhaytBnplConfirm.paidIn(l);
      return /^[A-Z]{3}$/.test(String(got.currency || '')) ? fmtMoneyMinor(+got.amount || 0, got.currency) : String(+got.amount || 0);
    };
    const svcOf = (l) => (l.provider === 'tamara' ? 'Tamara' : 'Tabby');
    const bcCtx = { settings: global.settings, clients: global.clients, orders: global.printLog || [] };
    const project = o.project || (typeof jobRef === 'function' ? jobRef(o) : o.id);
    // Booked at the bare number by an older Khayt (100 SAR as 100 USD), and links that asked too little.
    const bnplOld = (BC && BC.bookedBare ? BC.bookedBare(o, bcCtx) : []).map((x) => html`<div class="jp-pav" role="alert">
        <b>${t('bnpl.bare_line', { service: svcOf(x.link), amount: paidText(x.link), booked: money(o, x.booked.amount) })}</b>
        ${x.worth == null ? '' : html`<span>${t('bnpl.bare_worth', { amount: money(o, x.worth) })}</span>`}
        <div class="jp-actions"><button type="button" class="btn small" data-jp="bnpl-checked" data-link="${String(x.link.id)}">${t('bnpl.checked')}</button></div>
      </div>`).concat((BC && BC.askedShortLinks ? BC.askedShortLinks(o, bcCtx) : []).map((x) => html`<div class="jp-pav" role="alert">
        <b>${t('bnpl.asked_short', { service: svcOf(x.link), amount: paidText(x.link), owed: money(o, x.owed), project })}</b>
      </div>`));
    // Its invoice went to ZATCA with another currency's amounts as riyals (lib/zatca-qr.js reportedForeign).
    const zf = global.KhaytZatcaQr && global.KhaytZatcaQr.reportedForeign
      ? global.KhaytZatcaQr.reportedForeign(o, global.settings, global.clients, ((global.settings || {}).zatcaPhase2 || {}).submissions) : null;
    const zatcaOld = !zf ? '' : html`<div class="jp-pav" role="alert">
        <b>${t(zf.sure ? 'zatca2.foreign_line' : 'zatca2.foreign_maybe', { currency: zf.currency })}</b>
        <span>${t('zatca2.foreign_ask')}</span>
        <div class="jp-actions"><button type="button" class="btn small" data-jp="zatca-checked">${t('bnpl.checked')}</button></div>
      </div>`;
    // A Salla or Zid order that may be billed with the tax twice (lib/store-order-job.js billedOver).
    const so = global.KhaytStoreOrderJob && global.KhaytStoreOrderJob.billedOver
      ? global.KhaytStoreOrderJob.billedOver(o, { settings: global.settings, clients: global.clients, orders: global.printLog || [] }) : null;
    const service = so ? t('secret.area.' + so.platform) : '';
    const storeOver = !so ? '' : html`<div class="jp-pav" role="alert">
        <b>${t('store.over_line', { service, billed: money(o, so.billed), total: money(o, so.reported), over: money(o, so.over) })}</b>
        <span>${t(so.invoiced ? 'store.over_invoiced' : 'store.over_check', { service })}</span>
        ${typeof global.operatorCan === 'function' && !global.operatorCan('invoicing', 'edit') ? ''
      : html`<div class="jp-actions"><button type="button" class="btn small" data-jp="store-over-checked">${t('bnpl.checked')}</button></div>`}
      </div>`;
    // Paid at the store, amount unknown (lib/order-payment.js storePaidWaits): the shop answers it.
    const payCtx = { settings: global.settings, clients: global.clients, orders: global.printLog || [] };
    const storeOffer = OP && OP.storePaidWaits && OP.storePaidWaits(o) ? { amount: OP.storePaidOffer(o, payCtx) } : null;
    const storePaid = !storeOffer ? '' : html`<div class="jp-pav" role="alert">
        <b>${t(o.storePaidReserved === true ? 'pay.store_reserved' : 'pay.store_unknown')}</b>
        <span>${t(o.storePaidReserved === true ? 'store.reserved_hint' : 'store.paid_hint')}</span>
        ${storeOffer.amount === null ? html`<span>${t('store.paid_set_price')}</span>` : ''}
        ${typeof global.operatorCan === 'function' && !global.operatorCan('invoicing', 'edit') ? ''
      : html`<div class="jp-actions">${storeOffer.amount === null ? '' : html`<button type="button" class="btn small" data-jp="store-paid-record">${t('store.paid_record', { amount: money(o, storeOffer.amount) })}</button>`}
          ${ownerHere() ? html`<button type="button" class="btn small" data-jp="store-paid-not">${t('store.paid_not')}</button>` : ''}</div>`}
      </div>`;
    // Partly paid, refunded, cancelled at the store (storeAsksFirst): the payment that really came
    // (Record payment is in the money block above), or "it wasn't paid".
    const storeState = OP && OP.storeAsksFirst && !storeOffer ? OP.storeAsksFirst(o) : '';
    const storeHint = { partly_paid: 'store.check_record', partly_refunded: 'store.check_kept' }[storeState] || 'store.check_first';
    const storeSaid = !storeState ? '' : html`<div class="jp-pav" role="alert">
        <b>${t('pay.store_state_' + storeState)}</b>
        <span>${t(storeHint)}</span>
        ${!ownerHere() || (typeof global.operatorCan === 'function' && !global.operatorCan('invoicing', 'edit')) ? ''
      : html`<div class="jp-actions"><button type="button" class="btn small" data-jp="store-paid-not">${t('store.paid_not')}</button></div>`}
      </div>`;
    // Something left to do at Tabby or Tamara: a part captured by hand, only a part booked, never finished.
    const bnplNotes = (BC && BC.linkNotices && global.bnplNoticeText ? BC.linkNotices(o, bcCtx) : []).map((n) => html`<div class="jp-pav" role="alert">
        <b>${global.bnplNoticeText({ ...n, provider: n.link.provider }, project)}</b>
        <div class="jp-actions"><button type="button" class="btn small" data-jp="bnpl-noted" data-link="${String(n.link.id)}" data-kind="${n.kind}">${t('bnpl.handled')}</button></div>
      </div>`);
    const bnplHeld = (BC && BC.unappliedLinks ? BC.unappliedLinks(o) : []).map((l) => html`<div class="jp-pav" role="alert">
        <b>${l.heldFor ? t(l.heldFor === 'amount' ? 'bnpl.held_amount' : 'bnpl.held', { service: svcOf(l), amount: paidText(l), project }) : t('bnpl.unapplied_line', { service: svcOf(l), amount: paidText(l) })}</b>
        <div class="jp-actions">${BC.canApply(o, l, bcCtx) ? html`<button type="button" class="btn small" data-jp="bnpl-apply" data-link="${String(l.id)}">${t('bnpl.apply')}</button>` : ''}
          <button type="button" class="btn small" data-jp="bnpl-same" data-link="${String(l.id)}">${t(l.heldFor ? 'bnpl.handled' : 'bnpl.same_payment')}</button></div>
      </div>`);
    // THE CREDIT NOTES ISSUED ON THIS JOB (#3174, Figma 259:351; the Mac's InvoiceBlock): its number,
    // its day, −amount, and Print again / Send, the note AS ISSUED. A carried note (a split's share)
    // has no number until its first print or send, which gives it one.
    const R = global.KhaytInvoiceReversal;
    const notes = (Array.isArray(o.creditNotes) ? o.creditNotes : []).filter((n) => n && n.id != null);
    // Taken back (lib/order-new.js keepUndone): its number stays used, so it stays listed.
    const undone = (Array.isArray(o.creditNotesUndone) ? o.creditNotesUndone : []).filter((n) => n && n.number);
    const cnRows = !(notes.length || undone.length) || !R ? '' : html`<div class="jp-cn-list">${notes.map((n, i) => {
      const carried = n.carried === true && !(typeof n.number === 'string' && n.number);
      const own = carried ? '' : R.creditNoteNumber(o, n);
      // A note from before notes were numbered prints its job's number, so #n tells several apart.
      const unnumbered = !(typeof n.number === 'string' && n.number);
      const label = carried ? t('jp.cn_carried') : (unnumbered && notes.length > 1 ? `${own} #${i + 1}` : own);
      const line = [label, carried ? '' : day(n.issuedAt || n.date) || '', '\u2212 ' + money(o, +n.amount || 0), carried ? t('jp.cn_no_number') : '']
        .filter(Boolean).join(' · ');
      return html`<div class="jp-cn-row"><span class="jp-cn-line">${line}</span>
        <span class="jp-cn-acts"><button type="button" class="btn ghost small" data-jp="cn-print" data-note="${String(n.id)}">${t('jp.cn_print_again')}</button>
        <button type="button" class="btn ghost small" data-jp="cn-send" data-note="${String(n.id)}">${t('jp.cn_send')}</button></span></div>`;
    })}${undone.map((n) => html`<div class="jp-cn-row"><span class="jp-cn-line">${[n.number, day(n.at) || '', '\u2212 ' + money(o, +n.amount || 0), t('jp.cn_cancelled')].filter(Boolean).join(' · ')}</span></div>`)}</div>`;
    // THE MONEY BLOCK (C1, Figma 294:151, at the C2 type scale): what is owed is the headline, beside
    // the button that changes it; a bar says how far along the money is; the rows say where the
    // figures come from. Display only: every figure is a lib/ rule's (order-money, order-payment,
    // receivables), as before.
    const b = moneyFigures(o, steps);
    const hero = html`<div class="jp-money-hero">
        <div class="jp-money-figure${b.late ? ' is-late' : ''}${b.state === 'settled' ? ' is-settled' : ''}">
          <span class="jp-money-label">${b.label}</span>
          ${b.tbd ? html`<span class="jp-money-amount is-tbd">${global.priceTbdText()}</span>` : html`<span class="jp-money-amount">${money(o, b.headline)}</span>`}
          ${b.late ? html`<span class="jp-money-late">${b.late}</span>` : ''}
        </div>
        ${b.tbd ? html`<div class="jp-money-acts"><button type="button" class="btn primary" data-jp="set-price">${t('job.set_price')}</button></div>` : ''}
        ${b.state === 'owed' && mayEditInvoicing() ? html`<div class="jp-money-acts">
          ${b.late && typeof global.sendPaymentReminder === 'function' ? html`<button type="button" class="btn" data-jp="money-remind">${t('dash.reminder_send')}</button>` : ''}
          <button type="button" class="btn primary" data-jp="money-pay">${t('jp.step.record_payment')}</button></div>` : ''}
      </div>`;
    const bar = b.bar ? html`<div class="jp-money-bar${b.late ? ' is-late' : ''}" role="presentation">
        ${b.bar.map((s) => html`<span class="jp-money-seg is-${s.kind}" style="inline-size:${s.pct.toFixed(2)}%"></span>`)}</div>` : '';
    const caption = b.caption ? html`<p class="jp-money-caption">${b.caption}</p>` : '';
    // On a quote the headline IS the total (Figma D), so its rows are only the split.
    const taxRows = b.tbd ? [] : b.tax ? [quote ? '' : row(t('jp.total_incl', { tax: b.tax.name }), money(o, b.total)),
      row(t('jp.before_tax', { tax: b.tax.name }), money(o, b.tax.net)),
      ...b.tax.lines.map((l) => row(`${l.label} ${l.percent}%`, money(o, l.amount)))]
      : [quote ? '' : row(t('common.total'), money(o, b.total))];
    const rows = [...taxRows,
      b.credited > 0 ? row(t('doc.credit_notes'), '− ' + money(o, b.credited)) : '',
      // A store order is paid before it is a job, so its quote says what came in.
      quote && !(paid > 0) ? '' : row(t('jp.paid'), money(o, paid)),
      paid > 0 && o.storePaidFrom === 'lines' ? html`<p class="jp-note">${t('store.paid_lines')}</p>` : '',
      carryRow,
      owedBack > 0 ? row(t('jp.owed_back'), money(o, owedBack), 'is-strong is-late') : ''];
    return html`${[hero, bar, caption,
      quote ? html`<p class="jp-note">${t('jp.quote_money_note')}</p>` : '',
      quote && typeof heldApprovalLine === 'function' && heldApprovalLine(o) ? html`<p class="jp-note jp-pav-excess" role="status">${heldApprovalLine(o)}</p>` : '',
      storePaid, storeSaid, zatcaOld, storeOver, mismatch, bnplOld, bnplNotes, bnplHeld, pav,
      html`<div class="jp-money-rows">${rows}</div>`,
      cnRows,
      // The cloud refused this job's portal page five times running: the customer may be seeing old
      // figures (lib/portal-refresh.js republishFailed). Publishing again from the portal sheet clears it.
      o.portalRepublishGaveUp === true ? html`<p class="jp-note jp-pav-excess">${t('jp.portal_not_updated')}</p>` : '',
      // Another computer published it last, and without a shop name this one never sends it by itself.
      typeof portalPageLeft === 'function' && portalPageLeft(o) ? html`<p class="jp-note jp-pav-excess">${t(KhaytPortalRefresh.pageBy(o) || shopNamed() ? 'jp.portal_other_computer' : 'jp.portal_no_name')}</p>` : '',
      // The shop's own numbers, not the customer's: muted, under a rule.
      html`<div class="jp-money-rows is-shop">${[row(t('jp.cost'), cost > 0 ? money(o, cost) : '—', 'is-muted'),
      // A product's labour and packaging, charged once at the order level.
      once > 0 ? row(t('jp.labour_once'), money(o, once / fx), 'is-muted') : '',
      row(t('jp.margin'), b.tbd ? '—' : margin === null ? t('jp.margin_typed') : `${margin} %`, 'is-muted')]}</div>`]}`;
  }

  /** "{n} days late", with the language's own plural form when it has one (Arabic: one, two, few). */
  function daysLate(n) {
    let form = 'other';
    try { form = new Intl.PluralRules(localeTag()).select(n); } catch (_) { /* other */ }
    const key = form === 'other' ? 'jp.days_late' : 'jp.days_late_' + form;
    const s = t(key, { n });
    return s === key ? t('jp.days_late', { n }) : s;
  }

  /**
   * The money block's figures, from the rules that already own them:
   * - total: lib/order-money.js orderGrossRaw (what the customer is billed, tax on top included),
   *   split by lib/tax.js computeTax under the job's issued tax (or the shop's);
   * - credited: orderCreditedRaw; owed: the next-step rule's figure (`steps.owed`), as before;
   * - late: lib/receivables.js pastPaymentDate, the one definition of past payment date, with the
   *   day it fell due and how long ago from `aged` (its oldest row for this job);
   * - above the bill: lib/order-payment.js overpaidIn.
   * `state` is 'quote', 'owed', 'settled' (paid, nothing owed) or 'closed' (voided, credited in full,
   * or nothing billed), which decides the label and whether a bar is drawn.
   */
  function moneyFigures(o, steps) {
    const M = global.KhaytOrderMoney;
    const T = global.KhaytTax;
    const OP = global.KhaytOrderPayment;
    const R = global.KhaytReceivables;
    const book = global.printLog || [];
    const ctx = { settings: global.settings, clients: global.clients, orders: book };
    const price = +o.price || 0;
    const total = M && M.orderGrossRaw ? M.orderGrossRaw(o, ctx) : price;
    const credited = M && M.orderCreditedRaw ? M.orderCreditedRaw(o) : 0;
    const paid = +o.paidAmount || 0;
    const owed = Math.max(0, +steps.owed || 0);
    const above = OP && OP.overpaidIn ? OP.overpaidIn(o) : 0;
    const profile = T && T.profileForOrder ? T.profileForOrder(o, global.settings) : null;
    const split = profile && (profile.rates || []).length && T.computeTax ? T.computeTax(price, profile) : null;
    // The default name is translated, as the VAT summary does (vatr.tax_default); a name the shop
    // typed itself is shown as typed.
    const named = (s) => (s === 'VAT' ? t('vatr.tax_default') : s);
    const tax = split && split.taxTotal > 0 && split.taxes.length
      ? { name: named(split.taxes.length === 1 ? split.taxes[0].label : (profile.name || split.taxes[0].label)), net: split.subtotal,
          lines: split.taxes.map((l) => Object.assign({}, l, { label: named(l.label) })) }
      : null;

    let state = 'closed';
    // Nobody has set its price (lib/part-from-print-file.js): the 0 on it is not a total.
    const tbd = typeof global.priceIsTbd === 'function' && global.priceIsTbd(o)
      && !o.voidedAt && !o.creditedAt && o.status !== 'cancelled';
    if (steps.stage === 'quote') state = 'quote';
    else if (o.voidedAt || o.creditedAt || o.status === 'cancelled') state = 'closed';
    else if (owed > 0.005) state = 'owed';
    else if (paid > 0 || (total > 0 && credited < total)) state = 'settled';

    let late = '';
    if (state === 'owed' && R && R.pastPaymentDate) {
      const client = o.clientId && Array.isArray(global.clients) ? global.clients.find((c) => c && c.id === o.clientId) : null;
      const now = new Date();
      const ownOwed = M && M.orderOwedRaw ? M.orderOwedRaw(o, ctx) : owed;
      if (R.pastPaymentDate(o, ownOwed, client, now, ctx)) {
        const rowsOf = R.aged ? R.aged([o], { settings: global.settings, clients: global.clients, now }).rows.filter((r) => r.overdue) : [];
        const oldest = rowsOf.sort((a, b2) => b2.days - a.days)[0];
        late = oldest ? `${t('jp.due_on', { date: day(oldest.due) })} · ${daysLate(oldest.days)}` : ' ';
      }
    }

    const label = { quote: t('jp.quote_total'), owed: t('pay.outstanding'), settled: t('pay.paid_in_full'), closed: t('common.total') }[state];
    const headline = state === 'owed' ? owed : total;

    // The bar: paid (green, amber when late), credited (grey), the rest empty; money above the bill runs
    // past the end in red. Drawn for a job that bills something and is not a quote or closed.
    let bar = null;
    if ((state === 'owed' || state === 'settled') && total > 0) {
      // The bill is the bar; money above it (recorded as overpaid) runs past it.
      const whole = total + Math.max(0, above);
      const pct = (v) => Math.max(0, Math.min(100, (v / whole) * 100));
      const paidIn = state === 'settled' ? Math.max(0, total - credited) : Math.min(paid, total - credited);
      bar = [{ kind: 'paid', pct: pct(paidIn) }];
      if (credited > 0) bar.push({ kind: 'credited', pct: pct(credited) });
      if (above > 0) bar.push({ kind: 'above', pct: pct(above) });
      bar = bar.filter((s) => s.pct > 0);
      if (!bar.length) bar = [{ kind: 'paid', pct: 0 }];
    }

    let caption = '';
    if (state === 'owed') {
      caption = t('jp.paid_of', { paid: money(o, paid), total: money(o, total) });
      if (credited > 0) caption += ' · ' + t('jp.credited_tail', { amount: money(o, credited) });
    } else if (state === 'settled') {
      if (above > 0) caption = t('jp.paid_above', { paid: money(o, paid), amount: money(o, above) });
      else if (o.paidAt) caption = t('jp.last_payment', { date: day(o.paidAt) });
      if (credited > 0) caption = [caption, t('jp.credited_tail', { amount: money(o, credited) })].filter(Boolean).join(' · ');
    }

    return { state, label, headline, total, credited, late: late.trim(), bar, caption, tax, ...(tbd ? { tbd: true } : {}) };
  }

  const PR = () => global.KhaytPaymentReminder;

  /** The last recorded change of price: { at, from, to }, or null. */
  function lastRepricing(o) {
    const h = Array.isArray(o.editHistory) ? o.editHistory : [];
    for (let i = h.length - 1; i >= 0; i--) {
      const p = h[i] && h[i].fields && h[i].fields.price;
      if (p && p.from !== undefined && p.to !== undefined) return { at: h[i].at, from: +p.from, to: +p.to };
    }
    return null;
  }

  /**
   * The job's milestones, and, when a re-price left them no longer adding up,
   * what to do about it (Turki, Nov 17; Figma 96:1067). A proforma already
   * SENT stays exactly as sent: it shows what it is now short, and "Send
   * updated proforma" issues a new one for that (lib/payment-reminder.js
   * differenceProforma). One not sent yet shows old → new, and "Update the
   * unsent milestones" moves it, only when pressed (refreshedMilestones, which
   * never touches a sent one). Empty when the job has no milestones.
   */
  function milestonesHtml(o) {
    const rows = Array.isArray(o.milestoneInvoices) ? o.milestoneInvoices.filter((m) => m && m.id) : [];
    const R = PR();
    if (!rows.length || !R || typeof R.milestoneGap !== 'function') return '';
    const g = R.milestoneGap(o);
    const off = new Map(g.rows.map((r) => [r.id, r]));
    const rp = g.stale ? lastRepricing(o) : null;
    const banner = g.stale ? html`<div class="jp-banner is-warn" role="status">
        <strong>${t('jp.ms.banner')}</strong>
        <span>${rp ? t('jp.ms.repriced', { date: day(rp.at), from: money(o, rp.from), to: money(o, rp.to) })
          : t('jp.ms.price_now', { price: money(o, g.price) })} ${t('jp.ms.sent_stays')}</span>
      </div>` : '';
    const lines = rows.map((m) => {
      const r = off.get(String(m.id));
      const pct = +m.percentage > 0 ? ` · ${+m.percentage}%` : '';
      const state = m.kind === 'difference' ? t('jp.ms.difference')
        : m.issuedAt ? t('jp.ms.sent', { date: day(m.issuedAt) }) : t('jp.ms.unsent');
      const value = r && !r.issued ? `${money(o, r.amount)} → ${money(o, r.expected)}` : money(o, +m.amount || 0);
      let sub = '';
      if (r && r.issued && r.diff > 0) sub = t('jp.ms.short', { share: money(o, r.expected), amount: money(o, r.diff) });
      else if (r && r.issued && r.diff < 0) sub = t('jp.ms.over', { amount: money(o, -r.diff) });
      else if (r && !r.issued) sub = t('jp.ms.can_follow');
      return html`<div class="jp-row"><span>${String(m.label || '') + pct} · ${state}</span>
          <span class="jp-num">${value}</span></div>${sub ? html`<p class="jp-note">${sub}</p>` : ''}`;
    });
    const sum = rows.reduce((a, m) => a + (+m.amount || 0), 0);
    const total = g.stale ? html`<div class="jp-row is-strong is-warn"><span>${t('jp.ms.adds_up')}</span>
        <span class="jp-num">${t('jp.ms.of', { sum: money(o, sum), price: money(o, g.price) })}</span></div>` : '';
    const sendBtns = g.rows.filter((r) => r.issued && r.diff > 0).map((r) =>
      html`<button type="button" class="btn primary" data-jp="ms-diff" data-ms="${r.id}">${t('jp.ms.send_diff', { amount: money(o, r.diff) })}</button>`);
    const unsent = g.rows.filter((r) => !r.issued).length;
    const refreshBtn = Math.abs(g.unissuedDiff) >= 0.01
      ? html`<button type="button" class="btn" data-jp="ms-refresh">${t(unsent > 1 ? 'jp.ms.update_many' : 'jp.ms.update_one')}</button>` : '';
    return html`<section class="card jp-card jp-milestones"><h3 class="jp-card-head">${t('jp.milestones')} · ${rows.length}</h3>
        ${banner}${lines}${total}${refreshBtn || sendBtns.length ? html`<div class="jp-actions">${refreshBtn}${sendBtns}</div>` : ''}</section>`;
  }

  function activityHtml(o) {
    const items = (Array.isArray(o.statusHistory) ? o.statusHistory : [])
      .map((h) => ({ at: h.at, text: t('jp.moved', { stage: stageWord(h.status) }) }));
    if (o.paidAt && +o.paidAmount > 0) items.push({ at: o.paidAt, text: t('jp.paid_event', { amount: money(o, +o.paidAmount) }) });
    if (o.quoteSharedAt) items.push({ at: o.quoteSharedAt, text: t('jp.quote_shared') });
    // The ACTUAL times, correctable in place (Figma 105:1571): only a stamp
    // that exists, and only the time moves (lib/order-edit.js actualTimes).
    if (o.printingStartedAt) items.push({ at: o.printingStartedAt, text: t('jp.actual_start'), k: 'printingStartedAt' });
    if (o.completedAt) items.push({ at: o.completedAt, text: t('jp.actual_done'), k: 'completedAt' });
    items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    if (!items.length) return html`<p class="jp-empty">${t('jp.no_activity')}</p>`;
    const when = (iso) => { const d = new Date(iso); return isNaN(d) ? day(iso) : d.toLocaleString(localeTag(), { dateStyle: 'medium', timeStyle: 'short' }); };
    return items.slice(0, 20).map((i) => {
      if (i.k && editingTime === i.k) {
        return html`<div class="jp-event is-editing"><div>${i.text}</div>
          <div class="jp-time-edit"><input type="datetime-local" data-jp-time="${i.k}" value="${isoToLocalInput(o[i.k])}" aria-label="${i.text}">
          <button type="button" class="btn small primary" data-jp="time-save">${t('common.save')}</button>
          <button type="button" class="btn small ghost" data-jp="time-cancel">${t('common.cancel')}</button></div></div>`;
      }
      return html`<div class="jp-event"><div>${i.text}</div><div class="jp-sub">${i.k ? when(i.at) : day(i.at)}${i.k ? html` · <button type="button" class="linkish" data-jp="time-edit" data-k="${i.k}">✎ ${t('jp.edit_time')}</button>` : ''}</div></div>`;
    });
  }

  const stepBtn = (s, primary) => {
    const blocked = s.blocked ? html` disabled aria-describedby="jpBlocked"` : '';
    return html`<button type="button" class="btn ${primary ? 'primary' : ''}" data-jp-step="${s.code}"${blocked}>${t('jp.step.' + s.code)}</button>`;
  };

  /** Who is working the job (row 17): the active operators, and a past one still named. */
  function operatorHtml(o) {
    const ops = typeof operators !== 'undefined' && Array.isArray(operators) ? operators : [];
    if (!ops.length && !o.operatorId) return '';
    const live = ops.filter((op) => op && op.active !== false);
    const cur = o.operatorId && !live.some((op) => op.id === o.operatorId) ? ops.find((op) => op.id === o.operatorId) : null;
    const opts = [html`<option value="">${t('jp.no_operator')}</option>`]
      .concat(live.map((op) => html`<option value="${op.id}"${op.id === o.operatorId ? ' selected' : ''}>${op.name || op.id}</option>`))
      .concat(o.operatorId && !live.some((op) => op.id === o.operatorId) ? [html`<option value="${o.operatorId}" selected>${(cur && cur.name) || t('op.former')}</option>`] : []);
    return html`<label class="jp-op">${t('jp.operator')} <select data-jp-op>${opts}</select></label>`;
  }

  /** Save one detail through the shared rule; say why when it refuses. */
  function saveDetail(o, next) {
    const r = ED().applyJobEdit(o, next, { now: Date.now(), id: uid('edit'), settings, clients: typeof clients !== 'undefined' ? clients : [] });
    // t() answers the KEY for a missing one, so `t(k) || x` never falls back: name the known reasons.
    const known = ['no_stamp', 'bad_time', 'future_time', 'completed_before_start'];
    if (!r.ok) { toast(t(known.includes(r.reason) ? 'jp.refused.' + r.reason : 'js.refused_other'), 'error', 6000); return false; }
    if (r.changed) saveAll();
    return true;
  }

  /**
   * "No invoice number yet", beside the job's own number, while syncing has been down for over an
   * hour (lib/order-new.js numbersStuck). The status bar says it too, but not every look has one.
   */
  function numberWaitsHtml(o) {
    const say = (key) => (typeof numbersStuckText === 'function' ? numbersStuckText(key, o) : '');
    const line = say('workbench.status.no_number');
    return html`<div id="jpNumberWaits" class="jp-number-waits"${line ? '' : html` hidden`} title="${line ? say('cloud.numbers_wait') : ''}">${line}</div>`;
  }

  /** Syncing came back or stopped while the page is open: only that line is drawn again. */
  function paintJobNumberWaits() {
    const el = document.getElementById('jpNumberWaits');
    const o = el && byId(openId);
    if (o) el.outerHTML = html`${numberWaitsHtml(o)}`;
  }

  function pageHtml(o) {
    const steps = NS().nextSteps(o, { settings, clients, orders: printLog, today: localDateStr(), canWrite: true });
    const ref = typeof jobRef === 'function' ? jobRef(o) : o.id;
    const sub = [clientName(o), o.dueDate ? t('jp.due', { date: day(o.dueDate) }) : '', shownMaterial(o.material) || ''].filter(Boolean).join(' · ');
    const who = operatorHtml(o);
    const blocked = [steps.primary, ...(steps.secondary || [])].find((s) => s && s.blocked);
    const track = (steps.track || []).map((tk) => html`<li class="jp-track-step is-${tk.state}"><span class="jp-dot"></span>
        <span class="jp-track-name">${stageWord(tk.stage)}</span><span class="jp-sub">${day(tk.at)}</span></li>`);
    return html`<div class="jp-top">
        <button type="button" class="btn ghost small" data-jp="back">‹ ${t('jp.back')}</button>
      </div>
      <header class="jp-head">
        <div class="jp-head-text">
          <div class="jp-eyebrow">${t('jp.eyebrow', { ref })}</div>
          ${numberWaitsHtml(o)}
          <h2 class="jp-title">${o.project || ref}
            <span class="badge ${steps.pill.stage === 'paid' ? 'pay-paid' : steps.pill.stage}">${stageWord(steps.pill.stage)}</span>
            ${steps.late ? html`<span class="badge overdue">${t('jp.late')}</span>` : ''}</h2>
          <div class="jp-sub">${sub}${sub && who ? ' · ' : ''}${who}</div>
        </div>
        <div class="jp-steps" role="group" aria-label="${t('jp.next_steps')}">
          ${(steps.secondary || []).map((s) => stepBtn(s, false))}
          <button type="button" class="btn" data-jp="edit">${t('jp.edit')}</button>
          <details class="jp-more"><summary class="btn">${t('jp.more')}</summary>
            <div class="jp-menu" role="menu">
              <button type="button" role="menuitem" data-jp="status-save">${t('jp.status_save')}</button>
              <button type="button" role="menuitem" data-jp="status-open">${t('jp.status_open')}</button>
              ${global.KhaytPrintedOutside && global.KhaytPrintedOutside.mayOffer(o, typeof machines !== 'undefined' ? machines : []) && typeof global.openPrintedOutside === 'function'
                ? html`<button type="button" role="menuitem" data-jp="outside">${t('pout.menu')}</button>` : ''}
            </div></details>
          ${steps.primary ? stepBtn(steps.primary, true) : ''}
        </div>
      </header>
      ${blocked ? html`<p class="jp-blocked" id="jpBlocked">${t('jp.blocked.' + blocked.blocked.code)}</p>` : ''}
      ${track.length ? html`<ol class="card jp-track">${track}</ol>` : ''}
      <div class="jp-grid">
        <section class="card jp-card"><h3 class="jp-card-head">${t('jp.parts')} · ${(o.parts || []).length}</h3>${partsHtml(o)}</section>
        <section class="card jp-card"><h3 class="jp-card-head">${t('jp.money')}</h3>${moneyHtml(o, steps)}
          ${/* vouched: built and escaped by renderer/quote-pay-link.js payLinkLineHtml */ typeof global.payLinkLineHtml === 'function' ? rawHtml(global.payLinkLineHtml(o)) : ''}
          ${typeof global.openPaymentPlanDialog === 'function' && !o.voidedAt ? html`<div class="jp-actions" data-simple-pro="paymentPlans"><button type="button" class="btn" data-jp="plan">${t('jp.plan')}${(o.instalments || []).length ? html` · ${(o.instalments || []).length}` : ''}</button></div>` : ''}
          ${typeof global.buildProfitabilityHtml === 'function' ? html`<div class="jp-profit" data-simple-pro>${/* vouched: built and escaped by renderer/expenses.js buildProfitabilityHtml */ rawHtml(global.buildProfitabilityHtml(o))}</div>` : ''}</section>
      </div>
      ${milestonesHtml(o)}
      <section class="card jp-card"><h3 class="jp-card-head">${t('jp.activity')}</h3>${activityHtml(o)}</section>
      ${global.KhaytJobPageCards ? global.KhaytJobPageCards.html(o) : ''}`;
  }

  function host() {
    let el = document.getElementById('jobPage');
    if (!el) {
      el = document.createElement('section');
      el.id = 'jobPage';
      el.className = 'job-page';
      el.setAttribute('aria-label', t('jp.aria'));
      el.hidden = true;
      (document.getElementById('mainContent') || document.body).appendChild(el);
    }
    return el;
  }

  function render() {
    const o = byId(openId);
    const el = host();
    if (!o || !NS()) { closeJobPage(); return; }
    el.innerHTML = html`${pageHtml(o)}`;
    // Photos, files, comments, updates, connected apps (renderer/job-page-cards.js).
    if (global.KhaytJobPageCards) global.KhaytJobPageCards.after(el, o);
  }

  function openJobPage(id) {
    if (!byId(id) || !NS()) return;
    openId = id;
    planLater.clear();
    // The ⋯ menu it was opened from closes, as a click on one of its items does elsewhere.
    document.querySelectorAll('.row-actions-menu.open').forEach((m) => {
      m.classList.remove('open');
      m.previousElementSibling?.setAttribute('aria-expanded', 'false');
    });
    const el = host();
    render();
    el.hidden = false;
    el.scrollTop = 0;
    el.querySelector('[data-jp="back"]')?.focus();
  }

  function closeJobPage() {
    openId = null;
    editingTime = null;
    const el = document.getElementById('jobPage');
    if (el) { el.hidden = true; el.innerHTML = ''; }
  }

  function runStep(code) {
    const o = byId(openId);
    if (!o) return;
    const steps = NS().nextSteps(o, { settings, clients, orders: printLog, today: localDateStr(), canWrite: true });
    const s = [steps.primary, ...(steps.secondary || [])].find((x) => x && x.code === code);
    if (!s || s.blocked) return;
    if (code === 'record_payment') { openPaymentModal(o.id); return; }
    if (code === 'send_quote') { openQuoteApprovalLinkModal(o.id); return; }
    if (code === 'hand_over') { markDelivered(o.id); render(); return; }
    // The steps that ask a question open the desktop's own dialog for it, the
    // one the board and the queue use (renderer/order-flows.js): on hold asks
    // why, a failed check what failed, shipping the carrier and tracking. Each
    // saves through saveAll, which redraws this page. They opened the old job
    // editor (S1, Nov 18).
    const dialog = { hold: global.holdOrder, fail_check: global.qcFailOrder, ship: global.openShipModal }[code];
    if (typeof dialog === 'function') { dialog(o.id); return; }
    // Every step that asks has its own dialog above; one that does not move the
    // job anywhere and has none is not offered (old-editor retirement step 7).
    if (!s.to) return;
    updateStatus(o.id, s.to);
    render();
  }

  /**
   * A Tabby/Tamara payment held off the job (#3141): Apply records it now, by recordPaid's rule (what the
   * job owes onto it, the rest owed back); "It was the same payment" marks it and moves no money.
   */
  function settleUnapplied(id, linkId, apply) {
    const o = byId(id);
    const BC = global.KhaytBnplConfirm;
    if (!o || !BC || !mayEditInvoicing()) return;
    // The shop's own day, never UTC's (as openRefundAfterVoid).
    const now = new Date();
    const today = typeof global.localDateStr === 'function' ? global.localDateStr()
      : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (apply) {
      const out = BC.applyUnapplied(o, linkId, today, { settings: global.settings, clients: global.clients, orders: global.printLog || [], overpaidWrites: true });
      if (out.repeat) return;
      if (out.refused) {
        // Still not known in the job's currency: said, and nothing changed.
        const l = (o.bnplLinks || []).find((x) => x && String(x.id) === String(linkId)) || {};
        const got = global.KhaytBnplConfirm.paidIn(l);
        global.toast(t(l.heldFor === 'amount' ? 'bnpl.held_amount' : 'bnpl.held', { service: l.provider === 'tamara' ? 'Tamara' : 'Tabby', project: o.project || jobRef(o),
          amount: /^[A-Z]{3}$/.test(String(got.currency || '')) ? fmtMoneyMinor(+got.amount || 0, got.currency) : String(+got.amount || 0) }), 'warning', 12000);
        return;
      }
      if (typeof global.runPaymentEffects === 'function') global.runPaymentEffects(o, out.effects);
      else if (typeof global.saveAll === 'function') global.saveAll();
      if (out.overpaid > 0) global.toast(t('pay.overpaid', { amount: money(o, out.overpaid) }), 'warning', 12000);
      else global.toast(t('bnpl.applied'), 'success');
    } else {
      const held = !!((o.bnplLinks || []).find((x) => x && String(x.id) === String(linkId)) || {}).heldFor;
      const out = BC.dismissUnapplied(o, linkId, new Date().toISOString());
      if (!out.ok) return;
      if (typeof global.saveAll === 'function') global.saveAll();
      // A held payment was taken care of by hand, not "the same payment": the line simply goes.
      if (!held) global.toast(t('bnpl.dismissed'), 'success');
    }
    render();
  }

  /** Paid through a pay-later link in another currency: what to send back, at that payment's own rate. */
  function paidBackText(o, amount) {
    const back = global.KhaytBnplConfirm && global.KhaytBnplConfirm.refundHint(o, +amount || 0);
    return back ? t('bnpl.refund_in', { amount: fmtMoneyMinor(back.amount, back.currency) }) : '';
  }

  /**
   * "Record a refund you made…" (Figma 220:151, Dev Hub): RECORDS a refund the shop has already
   * made of money paid after a void. It never moves money or calls a payment provider; the rule is
   * lib/order-payment.js recordRefundAfterVoid, and the voided invoice is not touched.
   */
  function openRefundAfterVoid(id, amount, afterRecorded) {
    const o = (global.printLog || []).find((x) => x && x.id === id);
    const OP = global.KhaytOrderPayment;
    if (!o || !OP || typeof global.openFormModal !== 'function') return;
    if (!mayEditInvoicing()) return;
    const owed = OP.owedBackOf(o, global.printLog || [], { settings: global.settings, clients: global.clients });
    if (!(owed > 0)) return;
    // Opened from the payment sheet's "Refund now" (item 80 B) with exactly the difference; else all owed back.
    const prefill = typeof amount === 'number' && amount > 0 ? Math.min(amount, owed) : owed;
    // The shop's own day, never UTC's (toISOString is yesterday before 3 am in Riyadh).
    const now = new Date();
    const today = typeof global.localDateStr === 'function' ? global.localDateStr()
      : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const methods = ['transfer', 'cash', 'mada', 'stcpay', 'visa', 'other'];
    global.openFormModal({
      title: t('pav.refund_title'),
      saveLabel: t('pav.refund_save'),
      bodyHtml: `<p class="jp-note">${escapeHtml(t('pav.refund_note'))}</p>
        <label>${escapeHtml(t('pav.refund_amount'))}<input type="number" id="pavAmount" min="0" step="${amountStep(o)}" value="${escapeHtml(String(prefill))}"></label>
        <p class="jp-note" id="pavPaidIn">${escapeHtml(paidBackText(o, prefill))}</p>
        <label>${escapeHtml(t('pav.refund_date'))}<input type="date" id="pavDate" value="${escapeHtml(today)}"></label>
        <label>${escapeHtml(t('pav.refund_method'))}<select id="pavMethod">${methods.map((m) => `<option value="${m}">${escapeHtml(t('pay.method.' + m))}</option>`).join('')}</select></label>`,
      onSave(modal) {
        const v = (s) => modal.querySelector(s) && modal.querySelector(s).value;
        // recordRefund: a voided job's refund where it always went (paidAfterVoid), a live job's off its overpaid money.
        const out = OP.recordRefund(o, { amount: v('#pavAmount'), at: v('#pavDate'), method: v('#pavMethod') }, global.printLog || [], { settings: global.settings, clients: global.clients, orders: global.printLog || [] });
        if (out.refused) { global.toast(t(out.refused === 'bad_amount' ? 'pav.bad_amount' : 'pav.nothing_owed', { amount: money(o, owed) }), 'error'); return false; }
        if (typeof afterRecorded === 'function') afterRecorded(o);
        if (typeof global.saveAll === 'function') global.saveAll();
        global.toast(t('pav.refund_saved'), 'success');
        render();
        return true;
      },
    });
    const typed = document.getElementById('pavAmount');
    const hint = document.getElementById('pavPaidIn');
    if (typed && hint) typed.addEventListener('input', () => { hint.textContent = paidBackText(o, typed.value); });
  }

  /** The shop's answer to "paid at the store, amount unknown": all that is owed was paid, or nothing was. */
  async function answerStorePaid(id, wasPaid) {
    const P = global.KhaytOrderPayment;
    if (!byId(id) || !P || !mayEditInvoicing()) return;
    if (!wasPaid && !ownerHere()) { global.toast(t('store.not_paid_owner'), 'error', 7000); return; }
    // Asked once: "it wasn't paid" can't be taken back.
    const asked = wasPaid ? [] : P.storeNotPaidWords(byId(id));
    if (!wasPaid && (!asked.length || !(await global.confirmModal(asked.map((k) => t(k)).join(' '), { title: t('store.paid_not_q'), okText: t('store.paid_not'), focusCancel: true })))) { render(); return; }
    // Read AFTER the question: a merge may have replaced the job, or another device answered it. Then
    // nothing is written, and the page shows the job as it is now.
    const o = byId(id);
    if (!o || !mayEditInvoicing()) return;
    // Another answer than the one asked about, by now: shown again, nothing written.
    if (wasPaid ? !P.storePaidWaits(o) : (!ownerHere() || P.storeNotPaidWords(o).join() !== asked.join())) { render(); return; }
    const today = global.localDateStr();
    const ctx = { settings: global.settings, clients: global.clients, orders: global.printLog || [], today, computer: typeof global.knownComputer === 'function' ? global.knownComputer() : undefined };
    const amount = wasPaid ? P.storePaidOffer(o, ctx) : null;
    if (wasPaid && amount === null) return;
    const r = wasPaid ? P.recordPayment(o, { amount, method: 'other', paidAt: P.storePaidDay(o, ctx) }, ctx) : P.storeNotPaid(o);
    if (!r || r.refused || r.ask || r.ok === false) return;
    // Settled, so it is a job now (lib/order-payment.js filedAsJob). The store sent the buyer its own receipt.
    await global.runPaymentEffects(o, r.effects.filter((e) => e.type !== 'email'));
    render();
  }

  /** Is the owner at this computer? Without people or a lock, whoever is here is. */
  function ownerHere() {
    return typeof global.currentOperatorRoleKey !== 'function' || global.currentOperatorRoleKey() === 'owner';
  }

  /** Money moves only for a profile that may edit invoicing (as a payment is gated). */
  function mayEditInvoicing() {
    if (typeof global.operatorCan === 'function' && !global.operatorCan('invoicing', 'edit')) {
      global.toast(t('pav.no_permission'), 'error');
      return false;
    }
    return true;
  }

  /**
   * "New invoice" (Figma 220:151): a fresh job and invoice for the same customer and parts; the
   * voided one is untouched. Moving the money onto it is its own step, "Carry to a job…", once the
   * new job is in the book (#2981 redesign: never guessed from the customer and a time window).
   */
  function openReinvoiceAfterVoid(id) {
    if (typeof global.duplicateOrder !== 'function') return;
    global.duplicateOrder(id);
    global.toast(t('pav.reinvoice_then_carry'), 'info', 7000);
  }

  /**
   * "Carry to a job…" (#2981 redesign): the shop PICKS the job. Offered: jobs in the same currency
   * that are open (not voided, credited, a quote or cancelled) and carry nothing yet; this
   * customer's first. One fact is written, on the picked job (lib/order-payment.js carryAfterVoid).
   */
  function openCarryPicker(id) {
    const book = global.printLog || [];
    const o = book.find((x) => x && x.id === id);
    const OP = global.KhaytOrderPayment;
    if (!o || !OP || typeof global.openFormModal !== 'function') return;
    if (!mayEditInvoicing()) return;
    const owed = OP.owedBackOf(o, book, { settings: global.settings, clients: global.clients });
    if (!(owed > 0)) return;
    const cur = (j) => (global.KhaytOrderMoney && global.KhaytOrderMoney.orderCurrency ? global.KhaytOrderMoney.orderCurrency(j, { settings: global.settings, clients: global.clients }) : j.currency) || '';
    const mine = cur(o);
    const open = book.filter((j) => j && j.id !== o.id && !j.voidedAt && !j.creditedAt && j.status !== 'quote' && j.status !== 'cancelled'
      && !j.carriedFrom && cur(j) === mine)
      .sort((a, b) => ((b.clientId === o.clientId) - (a.clientId === o.clientId)) || String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 200);
    if (!open.length) { global.toast(t('pav.carry_none'), 'info', 6000); return; }
    const label = (j) => `${jobRef(j)} · ${j.project || ''} · ${money(j, +j.price || 0)}`;
    global.openFormModal({
      title: t('pav.carry_title'),
      saveLabel: t('pav.carry_btn'),
      sizeLg: false,
      bodyHtml: `<p class="jp-note">${escapeHtml(t('pav.carry_note', { amount: money(o, owed) }))}</p>
        <label>${escapeHtml(t('pav.carry_to'))}<select id="pavCarryTo">${open.map((j) => `<option value="${escapeHtml(j.id)}">${escapeHtml(label(j))}</option>`).join('')}</select></label>
        <label>${escapeHtml(t('pav.refund_amount'))}<input type="number" id="pavCarryAmount" min="0" step="${amountStep(o)}" value="${escapeHtml(String(owed))}"></label>`,
      onSave(modal) {
        const to = book.find((j) => j && j.id === modal.querySelector('#pavCarryTo').value);
        const tag = Array.from(global.crypto.getRandomValues(new Uint8Array(6)), (x) => x.toString(16).padStart(2, '0')).join('');
        const out = OP.carryOwedBack(o, to, { id: 'carry-' + tag, amount: modal.querySelector('#pavCarryAmount').value, at: global.localDateStr() },
          { orders: book, settings: global.settings, clients: global.clients });
        if (out.refused) {
          global.toast(t(out.notices && out.notices[0] ? out.notices[0].key : 'pav.carry_bad', { amount: money(o, owed), from: out.from || '', to: out.to || '' }), 'error');
          return false;
        }
        if (typeof global.runPaymentEffects === 'function') global.runPaymentEffects(to, out.effects);
        else if (typeof global.saveAll === 'function') global.saveAll();
        global.toast(t('pav.carried', { amount: money(o, out.carried || 0) }), 'success', 6000);
        render();
        return true;
      },
    });
  }

  /** Take a carry off the job it was carried onto: the money is owed back again. With an undo. */
  function uncarry(job, msgKey) {
    const OP = global.KhaytOrderPayment;
    const out = OP.removeCarry(job, { settings: global.settings, clients: global.clients, orders: global.printLog, now: new Date().toISOString() });
    if (!out.removed) return;
    // Its effects (save, render, and republish: the job owes more again, and its portal page must say so).
    if (typeof global.runPaymentEffects === 'function') global.runPaymentEffects(job, out.effects);
    else if (typeof global.saveAll === 'function') global.saveAll();
    const removed = out.removed;
    global.toast(t(msgKey || 'pav.carry_removed'), 'success', 8000, {
      // Undone at once, so it never happened: the dated removal it wrote goes too.
      undo: () => { const log = job.carriesRemoved; if (Array.isArray(log) && log.length && log[log.length - 1].id === removed.id) { log.pop(); if (!log.length) delete job.carriesRemoved; } job.carriedFrom = removed; job.paymentStatus = OP.statusOf(job, { settings: global.settings, clients: global.clients, orders: global.printLog }); if (typeof global.saveAll === 'function') global.saveAll(); if (typeof global.republishPortalIfPublished === 'function') global.republishPortalIfPublished(job.id); render(); },
    });
    render();
  }

  /**
   * "Dismiss: I'll handle it in Moyasar": the mismatch stops being SAID (the card and the attention bar
   * let go). The watcher keeps checking the page while the job still owes money (watchAfterMismatch),
   * so a later correct payment still arrives.
   */
  function dismissMismatch(id, i) {
    const o = byId(id);
    const PO = global.KhaytPortalOwner;
    if (!o || !PO || !PO.dismissMismatch || !mayEditInvoicing()) return;
    const m = PO.unresolvedMismatches(o)[i];
    if (!m || !PO.dismissMismatch(o, m, { now: new Date().toISOString() }).ok) return;
    if (typeof global.saveAll === 'function') global.saveAll();
    global.toast(t('jp.mismatch_dismissed'), 'success');
    render();
  }

  /** Fix a job carried beyond what it owed back: the NEWEST carries come off until within. */
  function fixCarryExcess(id) {
    const book = global.printLog || [];
    const o = book.find((x) => x && x.id === id);
    const OP = global.KhaytOrderPayment;
    if (!o || !OP || !mayEditInvoicing()) return;
    for (const job of OP.carriesToUndo(o, book, { settings: global.settings, clients: global.clients })) uncarry(job, 'pav.carry_fixed');
  }

  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-act="job-page"]');
    if (open) { openJobPage(open.dataset.id); return; }
    if (!openId) return;
    const b = e.target.closest('#jobPage [data-jp], #jobPage [data-jp-step]');
    if (!b) return;
    if (b.dataset.jp === 'back') { closeJobPage(); return; }
    if (b.dataset.jp === 'edit') { openJobSheet(openId); return; }
    if (b.dataset.jp === 'set-price') { global.openToSetPrice(openId); return; }
    if (b.dataset.jp === 'ms-refresh') { refreshMilestones(); return; }
    if (b.dataset.jp === 'plan') { openPaymentPlanDialog(openId); return; }
    if (b.dataset.jp === 'money-pay') { if (mayEditInvoicing()) openPaymentModal(openId); return; }
    if (b.dataset.jp === 'money-remind') { if (mayEditInvoicing() && typeof global.sendPaymentReminder === 'function') global.sendPaymentReminder(openId); return; }
    if (b.dataset.jp === 'pav-refund') { openRefundAfterVoid(openId); return; }
    // The question after a price cut on another device (#120): Refund opens the refund sheet with its
    // amount, and a recorded refund answers it; Keep answers it with nothing else changed.
    if (b.dataset.jp === 'above-later') {
      const j = byId(openId);
      if (j && j.aboveBillAsk) { planLater.add(j.id + '\u0001' + j.aboveBillAsk.key); render(); }
      return;
    }
    if (b.dataset.jp === 'above-refund' || b.dataset.jp === 'above-keep') {
      const j = byId(openId);
      if (!j || !j.aboveBillAsk || !mayEditInvoicing()) return;
      const OP = global.KhaytOrderPayment;
      const ctx = { settings: global.settings, clients: global.clients, orders: global.printLog || [] };
      if (b.dataset.jp === 'above-refund') {
        // A repeated question keeps what is above the bill before the refund sheet opens (saved, so
        // a closed sheet leaves it owed back, asked as an ordinary question); a plan's floor holding it
        // turns the question into the plan's.
        if (j.aboveBillAsk.repeated === true && OP && OP.keepRepeatedAsk) {
          const r = OP.keepRepeatedAsk(j, ctx);
          if (r.kept > 0 || r.refused) {
            if (typeof global.saveAll === 'function') global.saveAll();
            render();   // the question now reads as an ordinary one (or the plan's), whatever the sheet does
          }
          if (r.refused) return;
          // Nothing above the bill any more (the question was stale): it is cleared, nothing to refund.
          if (!(r.kept > 0)) {
            if (OP.answerAboveBill) OP.answerAboveBill(j, 'keep', ctx);
            if (typeof global.saveAll === 'function') global.saveAll();
            render();
            return;
          }
        }
        // A recorded refund answers the question; then this one job is settled, so a job still above its bill
        // (the question was stale: money kept earlier, paid above again since) is asked about what is above now.
        openRefundAfterVoid(openId, +j.aboveBillAsk.amount, (x) => {
          delete x.aboveBillAsk;
          if (OP && OP.settleAboveBill) OP.settleAboveBill(x, ctx);
        });
        return;
      }
      const out = OP && OP.answerAboveBill ? OP.answerAboveBill(j, 'keep', ctx) : null;
      // Refused (#3246 review LOW 2): the question stays, and the shop is told why.
      // 'changed': the question is about money already kept and the job is above its bill again. The answer
      // wrote nothing; settling this ONE job (a separate step, never the whole book) asks about what is above
      // now, so the shop sees the new question rather than a Keep that is refused every time. Whether or not
      // there is a toast to say so.
      if (out && out.refused === 'changed' && OP && OP.settleAboveBill) OP.settleAboveBill(j, ctx);
      if (out && out.refused && typeof global.toast === 'function') {
        if (out.refused === 'changed') global.toast(t('pay.price_below_changed', { excess: money(j, out.above) }), 'error', 15000);
        else global.toast(t(out.refused === 'plan_recorded' ? 'pay.plan_recorded' : out.refused === 'base_above_bill' ? 'jp.above_plan_base' : 'jp.above_not_kept'), 'error', 8000);
      }
      if (typeof global.saveAll === 'function') global.saveAll();
      render();
      return;
    }
    if (b.dataset.jp === 'cn-print') { reprintCreditNote(openId, b.dataset.note).then(() => refreshJobPage()); return; }
    if (b.dataset.jp === 'cn-send') { sendCreditNote(openId, b.dataset.note).then(() => refreshJobPage()); return; }
    // A fresh job and invoice for the same customer and parts; the voided one is not touched.
    if (b.dataset.jp === 'pav-reinvoice') { openReinvoiceAfterVoid(openId); return; }
    if (b.dataset.jp === 'pav-carry') { openCarryPicker(openId); return; }
    if (b.dataset.jp === 'pav-fix') { fixCarryExcess(openId); return; }
    if (b.dataset.jp === 'mm-dismiss') { dismissMismatch(openId, +b.dataset.i); return; }
    if (b.dataset.jp === 'bnpl-checked') {
      const o = byId(openId);
      if (o && mayEditInvoicing() && global.KhaytBnplConfirm.reviewBooked(o, b.dataset.link, new Date().toISOString()).ok) { global.saveAll(); render(); }
      return;
    }
    if (b.dataset.jp === 'zatca-checked') {
      const o = byId(openId);
      if (o && mayEditInvoicing() && global.KhaytZatcaQr.reviewReported(o, new Date().toISOString()).ok) { global.saveAll(); render(); }
      return;
    }
    if (b.dataset.jp === 'store-over-checked') {
      const o = byId(openId);
      if (o && mayEditInvoicing() && global.KhaytStoreOrderJob.overChecked(o, new Date().toISOString()).ok) { global.saveAll(); render(); }
      return;
    }
    if (b.dataset.jp === 'store-paid-record' || b.dataset.jp === 'store-paid-not') { answerStorePaid(openId, b.dataset.jp === 'store-paid-record'); return; }
    if (b.dataset.jp === 'bnpl-noted') {
      const o = byId(openId);
      if (o && mayEditInvoicing() && global.KhaytBnplConfirm.takenCare(o, b.dataset.link, b.dataset.kind).ok) { global.saveAll(); render(); }
      return;
    }
    if (b.dataset.jp === 'bnpl-apply' || b.dataset.jp === 'bnpl-same') { settleUnapplied(openId, b.dataset.link, b.dataset.jp === 'bnpl-apply'); return; }
    if (b.dataset.jp === 'pav-uncarry') { const j = byId(openId); if (j && mayEditInvoicing()) uncarry(j); return; }
    // Printed outside Khayt (page 29, frame 6): renderer/printed-outside-dialog.js.
    if (b.dataset.jp === 'outside') { b.closest('details')?.removeAttribute('open'); global.openPrintedOutside(openId); return; }
    if (b.dataset.jp === 'status-save' || b.dataset.jp === 'status-open') {
      b.closest('details')?.removeAttribute('open');
      if (b.dataset.jp === 'status-save') exportOrderStatusPage(openId); else openSavedStatusPage(openId);
      return;
    }
    if (b.dataset.jp === 'time-edit') { editingTime = b.dataset.k; render(); document.querySelector('#jobPage [data-jp-time]')?.focus(); return; }
    if (b.dataset.jp === 'time-cancel') { editingTime = null; render(); return; }
    if (b.dataset.jp === 'time-save') {
      const inp = document.querySelector('#jobPage [data-jp-time]');
      const o = byId(openId);
      if (!inp || !o) return;
      const k = inp.dataset.jpTime;
      // Written back only when changed: the box shows LOCAL time to the
      // minute, so an untouched box would drop the seconds (the editor's rule).
      if (inp.value === isoToLocalInput(o[k])) { editingTime = null; render(); return; }
      const d = new Date(inp.value);
      if (saveDetail(o, { [k]: isNaN(d) ? '' : d.toISOString() })) { editingTime = null; render(); }
      return;
    }
    if (b.dataset.jp === 'ms-diff') { sendDifference(b.dataset.ms); return; }
    if (b.dataset.jpStep) runStep(b.dataset.jpStep);
  });
  document.addEventListener('change', (e) => {
    const sel = e.target.closest && e.target.closest('#jobPage [data-jp-op]');
    const o = sel && byId(openId);
    if (o) saveDetail(o, { operatorId: sel.value });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openId && !document.querySelector('.modal-backdrop, .modal-overlay')) closeJobPage();
  });

  /** The unsent milestones at their share of the price now; a sent one is never touched. */
  function refreshMilestones() {
    const o = byId(openId);
    if (!o || !PR()) return;
    o.milestoneInvoices = PR().refreshedMilestones(o);
    saveAll();
    render();
  }

  /** A new proforma for what a sent milestone is now short, issued at once. */
  async function sendDifference(milestoneId) {
    const o = byId(openId);
    if (!o || !PR()) return;
    const m = (o.milestoneInvoices || []).find((x) => x && String(x.id) === String(milestoneId));
    const row = PR().differenceProforma(o, milestoneId, { id: uid('MS'), label: t('jp.ms.diff_label', { label: (m && m.label) || '' }) });
    if (!row) return;
    o.milestoneInvoices.push(row);
    saveAll();
    if (typeof generateMilestoneInvoice === 'function') await generateMilestoneInvoice(o.id, row);
    render();
  }

  /** Redraw after the job changes elsewhere (a payment, the editor). */
  function refreshJobPage() { if (openId) render(); }

  // Every change to the book is saved through `saveAll`, so the page redraws
  // after each save while it is open: a payment or the editor's Save shows here.
  if (typeof global.saveAll === 'function' && !global.saveAll.__jobPage) {
    const save = global.saveAll;
    const wrapped = function (...args) {
      const out = save.apply(this, args);
      try { refreshJobPage(); } catch (_) { /* the page is a view; a redraw never blocks a save */ }
      return out;
    };
    wrapped.__jobPage = true;
    global.saveAll = wrapped;
  }

  Object.assign(global, { openJobPage, closeJobPage, refreshJobPage, paintJobNumberWaits, openRecordRefund: openRefundAfterVoid });
})(typeof window !== 'undefined' ? window : globalThis);
