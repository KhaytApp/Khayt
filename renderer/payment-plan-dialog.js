/**
 * The payment plan dialog (S1, old-editor retirement step 6; Figma 108:1593,
 * 108:1688, rules 108:1783). Opened from the job page's Money card.
 *
 * MONEY. The plan is the schedule; this file does no arithmetic of its own:
 *   - saving is lib/payment-plan.js applyPlan, which never touches paidAmount,
 *     refuses a plan over what is owed, and locks paid rows;
 *   - "Three monthly payments" is monthlyPlan over what is OWED (owedNow);
 *   - Record payment and Covered run collectRow: on the STORED plan when the
 *     draft is unchanged and has its base (no re-save that a carry could refuse),
 *     otherwise the edited plan is saved first;
 *   - a row is paid only by Record payment: recordRowPayment, which records
 *     the money through lib/order-payment.js recordPayment (its clamp, its
 *     status) and hands back recordPayment's effects, run as the payment
 *     dialog runs them (runPaymentEffects).
 * A row ticked paid in an older book is shown as what it is, "marked paid (no
 * payment recorded)", and stays paid and locked (Dev Hub, Nov 18).
 */
(function (global) {
  'use strict';

  const PP = () => global.KhaytPaymentPlan;
  const METHODS = ['cash', 'mada', 'transfer', 'stcpay', 'applepay', 'visa', 'other'];
  const byId = (id) => (typeof printLog !== 'undefined' ? printLog.find((o) => o && o.id === id) : null) || null;
  // The book and the customers too (money fuzz p1): what the job still owes counts a carry from a
  // voided invoice (it needs the book) and the customer's currency (it needs the customers). Without
  // them a row was collected in cash for money the carry had already paid.
  const ctxOf = () => ({ settings, today: localDateStr(), orders: typeof printLog !== 'undefined' ? printLog : [],
    clients: typeof clients !== 'undefined' ? clients : [] });
  const REASONS = ['over_owed', 'paid_row_locked', 'paid_needs_payment', 'bad_amount', 'over_billed', 'already_paid', 'quote', 'nothing_owed', 'voided', 'cancelled', 'use_recorded', 'not_covered', 'no_base', 'plan_recorded'];
  // t() answers the KEY for a missing one, so `t(k) || x` never falls back: name the known reasons.
  const reasonText = (r) => t(REASONS.includes(r.reason) ? 'ppd.refused.' + r.reason : 'js.refused_other', { over: fmt(r.over || 0) });
  let fmt = (n) => String(n);

  /**
   * Is the dialog's draft the plan as it is stored? Row for row, field for field (the draft starts as
   * a copy of the stored rows; an edit, an added or a removed row makes it differ), and the plan has
   * its starting point (instalmentBase).
   */
  function draftIsStored(order, rows) {
    // A base that is not a finite, non-negative number is no base (lib hasBase, as applyPlan reads it).
    if (!PP().hasBase(order)) return false;
    const stored = (order.instalments || []).filter(Boolean);
    if (stored.length !== rows.length) return false;
    return stored.every((r, i) => JSON.stringify(r) === JSON.stringify(rows[i]));
  }

  /**
   * The starting point a plan with none is about to get, shown to the shop before saving: what is paid
   * less what each paid row holds (rowTaken), as applyPlan sets it, so the figure asked is the one saved
   * (#3236 review LOW: it read the row amounts, and a row collected short holds less). At applyPlan's
   * own precision, a thousandth (#3242 review LOW: at the job's places, 700.005 less 400 asked 300.01 and
   * saved 300.005); the question shows it formatted as every amount is.
   */
  function noBaseFigure(order, rows) {
    const paidRows = (rows || []).filter((x) => x && x.paid).reduce((s, x) => s + PP().rowTaken(x), 0);
    return PP().roundAt(Math.max(0, (+(order && order.paidAmount) || 0) - paidRows), 3);
  }

  /**
   * Record or cover one row: the core of the dialog's Record payment and Covered buttons.
   * When the draft IS the stored plan (and the base is set), the row is collected on the STORED plan
   * without saving it again. Re-saving could be refused (over_owed: a carry or a credit note came in
   * after the plan was made) and leave the shop unable to collect what IS still owed; the lib's
   * recordRowPayment already takes only what is owed and refuses the rest (over_billed). A changed
   * draft, or a plan with no base, is saved first (applyPlan), as before. The Mac and the phone use
   * the same rule (Dev Hub, Dec 10).
   * kind: 'record' (payment { method, paidAt }) or 'cover'. Returns the lib's answer.
   */
  function collectRow(order, rows, rowId, kind, payment, ctx) {
    const PPx = PP();
    if (!draftIsStored(order, rows)) {
      const saved = PPx.applyPlan(order, rows, ctx);
      if (!saved.ok) return saved;
    }
    return kind === 'cover' ? PPx.coverRow(order, rowId, ctx) : PPx.recordRowPayment(order, rowId, payment, ctx);
  }

  function openPaymentPlanDialog(orderId) {
    const order = byId(orderId);
    if (!order || !PP() || typeof openFormModal !== 'function') return;
    // At the JOB's currency and its own places (#3227 review): a dinar plan shown at 2 places is a
    // figure the rule then refuses.
    const places = PP().digitsFor(order, ctxOf());
    const M = global.KhaytOrderMoney;
    const code = M && M.orderCurrency ? M.orderCurrency(order, ctxOf()) : (order.currency || (settings && settings.currency) || '');
    fmt = (n) => (typeof fmtMoneyMinor === 'function' ? fmtMoneyMinor(n, code) : (typeof fmtOrderPrice === 'function' ? fmtOrderPrice(n, order) : fmtMoney(n)));
    const step = places === 0 ? '1' : '0.' + '0'.repeat(places - 1) + '1';
    const half = 0.5 / Math.pow(10, places);
    // The rows as the dialog holds them; written only by Save (applyPlan).
    let rows = (order.instalments || []).filter(Boolean).map((r) => Object.assign({}, r));
    let modal = null;

    const stateLine = (r) => {
      const st = PP().rowState(r);
      if (st === 'recorded') return t('ppd.paid_recorded', { date: r.paidAt || '', method: r.method ? t('pay.method.' + r.method) : '' });
      if (st === 'legacy') return t('ppd.paid_legacy', { date: r.paidAt || '' });
      return t('ppd.not_paid');
    };

    /** Each row's state as the plan stands in the dialog (lib/payment-plan.js allocate: the one rule). */
    const alloc = () => PP().allocate(Object.assign({}, order, { instalments: rows }), ctxOf());

    function trial() {
      const copy = JSON.parse(JSON.stringify(order));
      return PP().applyPlan(copy, rows, ctxOf());
    }

    function draw() {
      const list = modal.querySelector('[data-pp="rows"]');
      const states = alloc().rows;
      list.innerHTML = rows.length ? rows.map((r, i) => {
        // A covered row whose money was corrected away is owed again (reopened):
        // it takes a payment like an open one, though it is stored paid.
        const reopened = !!(states[i] && states[i].reopened);
        const locked = !!r.paid && !reopened;
        const covered = states[i] && states[i].state === 'covered';
        return `<div class="js-part pp-row${locked ? ' is-paid' : ''}" data-i="${i}">
          <div class="pp-fields">
            <div class="js-part-name">${i + 1} · ${locked ? escapeHtml(t('ppd.due', { date: r.dueDate || '—' })) : ''}</div>
            ${locked || reopened ? '' : `<div class="js-row">
              <label class="js-field"><span>${escapeHtml(t('ppd.amount'))}</span><input type="number" min="0" step="${step}" data-pp-amt="${i}" value="${escapeHtml(String(r.amount || 0))}"></label>
              <label class="js-field"><span>${escapeHtml(t('ppd.due_date'))}</span><input type="date" data-pp-due="${i}" value="${escapeHtml(r.dueDate || '')}"></label>
              <label class="js-field"><span>${escapeHtml(t('inst.note'))}</span><input type="text" data-pp-note="${i}" value="${escapeHtml(r.note || '')}"></label>
            </div>`}
            <div class="js-hint">${escapeHtml(covered ? t('ppd.covered') : reopened ? t('ppd.reopened') : stateLine(r))}</div>
          </div>
          <div class="js-part-acts">
            ${locked ? `<span class="js-amt">${escapeHtml(fmt(+r.amount || 0))}</span>` : `
              ${covered
                ? `<button type="button" class="linkish" data-pp="cover" data-i="${i}">${escapeHtml(t('ppd.cover'))}</button>`
                : `<button type="button" class="linkish" data-pp="record" data-i="${i}">${escapeHtml(t('ppd.record'))}</button>`}
              ${reopened ? '' : `<button type="button" class="linkish" data-pp="remove" data-i="${i}">${escapeHtml(t('jpc.remove'))}</button>`}`}
          </div></div>`;
      }).join('') : `<p class="js-hint">${escapeHtml(t('ppd.empty'))}</p>`;
      summary();
    }

    function summary() {
      const r = trial();
      const al = alloc();
      const open = PP().roundAt(rows.filter((x, i) => !x.paid || (al.rows[i] && al.rows[i].reopened)).reduce((s, x) => s + (+x.amount || 0), 0), places);
      const line = modal.querySelector('[data-pp="summary"]');
      line.textContent = r.ok ? t('ppd.adds_up', { open: fmt(open), owed: fmt(PP().owedNow(order, ctxOf())) }) : reasonText(r);
      line.classList.toggle('is-refused', !r.ok);
      // Over what is owed: offer the plan trimmed to it (lib/payment-plan.js
      // trimToOwed, oldest rows first) rather than only refusing.
      const trim = modal.querySelector('[data-pp="trim"]');
      trim.hidden = !(!r.ok && r.reason === 'over_owed');
      modal.querySelector('[data-act="save"]').disabled = !r.ok;
      // Money recorded outside the plan pays the oldest payments first (allocate).
      const outside = al.unallocated;
      const out = modal.querySelector('[data-pp="outside"]');
      out.textContent = outside >= half ? t('ppd.outside', { amount: fmt(outside) }) : '';
      out.hidden = !(outside >= half);
      modal.querySelector('[data-pp="left"]').textContent = fmt(Math.max(0, PP().roundAt(open - Math.max(0, outside), places)));
    }

    /**
     * A plan from before Khayt kept its starting point (instalmentBase) cannot
     * tell its deposit from plan money. Saving it sets that point to what is
     * paid less its paid rows (applyPlan); the shop is told first. Resolves
     * true to go on.
     */
    async function baseReady() {
      if (PP().hasBase(order)) return true;
      const base = noBaseFigure(order, rows);
      return confirmModal(t('ppd.no_base_q', { amount: fmt(base) }), { okText: t('ppd.no_base_ok') });
    }

    /** A row paid for by money already recorded: stamped paid, no money moves (coverRow). */
    async function cover(i) {
      if (!(await baseReady())) return;
      const row = rows[i];
      if (!row) return;
      const r = collectRow(order, rows, row.id, 'cover', null, ctxOf());
      if (!r.ok) { toast(reasonText(r), 'error', 6000); return; }
      saveAll();
      rows = (order.instalments || []).map((x) => Object.assign({}, x));
      draw();
    }

    /** Collect one row (collectRow): on the stored plan, or the edited plan saved first. */
    async function record(i) {
      const row = rows[i];
      if (!row) return;
      if (!(await baseReady())) return;
      const method = await askMethod(row);
      if (!method) return;
      const r = collectRow(order, rows, row.id, 'record', { method: method.method, paidAt: method.paidAt }, ctxOf());
      if (!r.ok) { toast(reasonText(r), 'error', 6000); return; }
      if (typeof runPaymentEffects === 'function') runPaymentEffects(order, r.effects); else saveAll();
      rows = (order.instalments || []).map((x) => Object.assign({}, x));
      draw();
    }

    /** How and when this row was paid. Resolves { method, paidAt } or null. */
    function askMethod(row) {
      return new Promise((resolve) => {
        const overlay = appendStackedModal(`<div class="modal js-ask" role="dialog" aria-modal="true" aria-labelledby="ppRecTitle">
          <h3 id="ppRecTitle">${escapeHtml(t('ppd.record_title', { amount: fmt(+row.amount || 0) }))}</h3>
          <p class="js-hint">${escapeHtml(t('ppd.record_hint'))}</p>
          <div class="js-row">
            <label class="js-field"><span>${escapeHtml(t('ppd.method'))}</span><select data-pp="method">${METHODS.map((m) => `<option value="${m}">${escapeHtml(t('pay.method.' + m))}</option>`).join('')}</select></label>
            <label class="js-field"><span>${escapeHtml(t('ppd.date'))}</span><input type="date" data-pp="paidAt" value="${escapeHtml(localDateStr())}"></label>
          </div>
          <div class="btn-row"><button type="button" class="btn ghost" data-ask="cancel">${escapeHtml(t('common.cancel'))}</button>
            <button type="button" class="btn primary" data-ask="ok">${escapeHtml(t('ppd.record'))}</button></div>
        </div>`, { zIndex: 10060 });
        const done = (v) => { document.removeEventListener('keydown', esc, true); overlay.remove(); resolve(v); };
        const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
        document.addEventListener('keydown', esc, true);
        overlay.querySelector('[data-ask="cancel"]').addEventListener('click', () => done(null));
        overlay.querySelector('[data-ask="ok"]').addEventListener('click', () => done({
          method: overlay.querySelector('[data-pp="method"]').value,
          paidAt: overlay.querySelector('[data-pp="paidAt"]').value || localDateStr(),
        }));
      });
    }

    openFormModal({
      title: t('ppd.title'),
      sizeLg: false,
      bodyHtml: `<div class="job-sheet pp-dialog">
        <div class="js-sub">${escapeHtml(typeof jobRef === 'function' ? jobRef(order) : order.id)}${order.project ? ' · ' + escapeHtml(order.project) : ''}</div>
        <div class="js-parts" data-pp="rows"></div>
        <p class="js-hint" data-pp="outside" hidden></p>
        <p class="js-hint pp-summary" data-pp="summary" role="status"></p>
        <div class="jp-actions">
          <button type="button" class="btn" data-pp="monthly">${escapeHtml(t('ppd.monthly'))}</button>
          <button type="button" class="btn" data-pp="add">${escapeHtml(t('ppd.add'))}</button>
          <button type="button" class="btn primary" data-pp="trim" hidden>${escapeHtml(t('ppd.trim'))}</button>
        </div></div>`,
      onMount(m) {
        modal = m;
        modal.querySelector('.modal-footer').insertAdjacentHTML('afterbegin',
          `<div class="js-totalbox"><div class="js-hint">${escapeHtml(t('ppd.left'))}</div><div class="js-total" data-pp="left"></div></div>`);
        draw();
        modal.addEventListener('input', (e) => {
          const el = e.target;
          if (el.dataset.ppAmt !== undefined) rows[+el.dataset.ppAmt].amount = el.value === '' ? 0 : Number(el.value);
          else if (el.dataset.ppDue !== undefined) rows[+el.dataset.ppDue].dueDate = el.value;
          else if (el.dataset.ppNote !== undefined) rows[+el.dataset.ppNote].note = el.value;
          else return;
          summary();
        });
        modal.addEventListener('click', async (e) => {
          const b = e.target.closest('[data-pp]');
          if (!b || b.tagName !== 'BUTTON') return;
          const i = +b.dataset.i;
          if (b.dataset.pp === 'add') { rows.push({ id: uid('INS'), amount: 0, dueDate: '', note: '', paid: false, paidAt: null }); draw(); return; }
          if (b.dataset.pp === 'remove') { rows.splice(i, 1); draw(); return; }
          if (b.dataset.pp === 'record') { record(i); return; }
          if (b.dataset.pp === 'cover') { cover(i); return; }
          if (b.dataset.pp === 'trim') { rows = PP().trimToOwed(order, rows, ctxOf()); draw(); return; }
          if (b.dataset.pp === 'monthly') {
            const owed = PP().owedNow(order, ctxOf());
            if (owed <= 0) { toast(t((+order.price || 0) <= 0 ? 'inst.need_price' : 'inst.nothing_owed'), 'error'); return; }
            // Paid rows stay; the unpaid ones are replaced, after asking.
            if (rows.some((x) => !x.paid) && !(await confirmModal(t('inst.replace_q'), { danger: true }))) return;
            const plan = PP().monthlyPlan({ owed, digits: PP().digitsFor(order, ctxOf()) });
            rows = rows.filter((x) => x.paid).concat(plan.map((s) => ({ id: uid('INS'), amount: s.amount, dueDate: s.dueDate, note: '', paid: false, paidAt: null })));
            draw();
          }
        });
      },
      onSave() {
        const r = PP().applyPlan(order, rows, ctxOf());
        if (!r.ok) { summary(); return false; }
        if (r.changed) saveAll();
        return true;
      },
    });
  }

  global.openPaymentPlanDialog = openPaymentPlanDialog;
  // For the tests: the rule the two buttons run (test/payment-plan-dialog-collect.test.js).
  global.KhaytPaymentPlanDialog = Object.freeze({ draftIsStored, collectRow, noBaseFigure });
})(typeof window !== 'undefined' ? window : globalThis);
