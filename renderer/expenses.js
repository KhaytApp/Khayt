/**
 * Expense tracker, recurring expenses, profitability, tax CSV export.
 */
let expRangeFilter = 'all';
// Drawn a page at a time (Dec 3 review, item 9: every expense was a table row at once); the
// totals below the table still count every expense in the range.
const EXP_PAGE = 100;
let expDisplayLimit = EXP_PAGE;
/** "Show N more": the next page. A range change starts again from the first (resetExpensePages). */
function showMoreExpenses() { expDisplayLimit += EXP_PAGE; renderExpenses(); }
function resetExpensePages() { expDisplayLimit = EXP_PAGE; }
let _expReceiptPath = null;
const EXP_CATEGORIES = ['filament','electricity','maintenance','tools','equipment','shipping','other'];

(function (global) {
/** The rule, however this file happens to be loaded — a script tag in the
 *  window, or `require` in a test. */
const ExpenseBook = (typeof globalThis !== 'undefined' && globalThis.KhaytExpenseBook)
  || (() => { try { return require('../lib/expense-book.js'); } catch (e) { return null; } })();

/** The rule is lib/expense-book.js; this is the name the rest of this file calls. */
function calcNextDueDate(fromDate, recurring) {
  return ExpenseBook.nextDueDate(fromDate, recurring);
}

/**
 * A recurring expense that has come round is a question the shop answers —
 * Add (a dated copy) or Skip — and it stays asked until it is answered. It
 * was an eight-second toast with "Skip" in English: missed while making
 * coffee, it was simply gone until the next launch. Now it is a strip at the
 * top of Expenses, as on the Mac (Spending.swift), and the launch notice only
 * says how many are waiting and where.
 */
function checkRecurringExpenses() {
  const due = ExpenseBook.due(expenses, localDateStr());
  renderRecurringStrip();
  if (!due.length) return;
  toast(`${t('exp.recurring_due')}: ${due.length}`, 'info', 6000);
}

function renderRecurringStrip() {
  const el = document.getElementById('recurringStrip');
  if (!el) return;
  const todayStr = localDateStr();
  const due = ExpenseBook.due(expenses, todayStr);
  if (!due.length) { el.innerHTML = ''; return; }
  const exp = due[0];
  const label = `${expCatLabel(exp.category)} ${fmtPrice(exp.amount)}`;
  const more = due.length - 1;
  el.innerHTML = html`<div class="card" role="status" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 12px;margin-bottom:12px;">
    <span style="flex:1;min-width:200px;"><strong>${t('exp.recurring_due')}:</strong> ${label}${exp.note ? ' · ' + String(exp.note).slice(0, 80) : ''}
      ${more ? html`<span style="color:var(--text-muted);font-size:var(--fs-meta, 12px);margin-inline-start:6px;">${t(more === 1 ? 'exp.recurring_more_one' : 'exp.recurring_more', { n: more })}</span>` : ''}</span>
    <button class="btn small primary" data-recur="add">${t('common.add') || 'Add'}</button>
    <button class="btn small ghost" data-recur="skip">${t('exp.recurring_skip')}</button>
  </div>`;
  // `comeRound` is the rule the Mac answers the same prompt with: the copy
  // keeps the original's reclaimable tax and location, and the schedule moves
  // on from where it stood. Spliced in place — other screens hold this array.
  const answer = (add) => {
    // Adding the copy is an add dated today: not into a filed VAT return. Skipping adds nothing.
    if (add && expenseAddRefused(todayStr)) return;
    const next = ExpenseBook.comeRound(expenses, exp.id, { add, id: uid('EXP'), today: todayStr });
    if (next) expenses.splice(0, expenses.length, ...next);
    saveAll();
    if (add) toast(t('exp.recurring_added'), 'success');
    renderExpenses();
  };
  el.querySelector('[data-recur="add"]').onclick = () => answer(true);
  el.querySelector('[data-recur="skip"]').onclick = () => answer(false);
}

/* ============================================================
   Expense tracker
   ============================================================ */
// expRangeFilter, _expReceiptPath and EXP_CATEGORIES are the top-level ones
// above. A second `let` of each used to stand here, inside this function, and
// shadowed them: wire-events.js set the window's copy and this file read its
// own, so the range filter never narrowed the page and an attached receipt
// was never saved with its expense.

/** What an expense's category means (lib/expense-book.js `categoryOf`): a
 *  row the phone saved as `power` reads as electricity, in every list, total
 *  and budget on this page. */
function expCategory(e) {
  return ExpenseBook ? ExpenseBook.categoryOf(e) : (e && e.category);
}

function expCatLabel(cat) {
  const c = ExpenseBook ? ExpenseBook.normaliseCategory(cat) : cat;
  return t('exp.cat.' + c) || c;
}

/** The receipt file the next expense is filed with, and its name beside the button. */
function setExpenseReceipt(filePath) {
  _expReceiptPath = filePath || null;
  const nameEl = $('#expReceiptName');
  if (nameEl) nameEl.textContent = filePath ? String(filePath).split(/[\\/]/).pop() : '';
}

// The receipt the form was filled from (lib/zatca-qr.js `receiptRef`), so the
// same receipt read twice is caught instead of filed twice.
let _expReceiptRef = null;

/**
 * May an expense dated `day` be ADDED here? Not inside a VAT return already FILED (lib/expense-book.js
 * addRefusal, Dev Hub, Dec 5): every desktop add path asks this first, as the LAN capture does, and
 * when refused it says why and nothing is written. `wordsKey` names a path's own message for a
 * filed period (purchase-order receive); the rest say exp.add_filed. → true when REFUSED.
 */
function expenseAddRefused(day, wordsKey) {
  const held = ExpenseBook.addRefusal(day, { settings });
  if (!held) return false;
  const words = held.period ? t(wordsKey || 'exp.add_filed', { period: held.period })
    : held.refused === 'bad_date' ? t('exp.bad_date')
    : t(held.refused === 'settings_lost' ? 'exp.settings_lost' : 'exp.no_settings');
  toast(words, 'error', 9000);
  return true;
}

function addExpense() {
  // The record is lib/expense-book.js's, so the Mac writes the same one. It
  // was built here from seven controls, which is why only this window could.
  const made = ExpenseBook.newExpense({
    amount:      $('#expAmount').value,
    vatAmount:   $('#expVatAmount')?.value,
    date:        $('#expDate').value,
    category:    $('#expCategory').value,
    note:        $('#expNote').value,
    orderId:     $('#expOrderRef')?.value,
    recurring:   $('#expRecurring')?.value,
    receiptPath: _expReceiptPath,
    receiptRef:  _expReceiptRef,
    locationId:  $('#exp_locationId')?.value,
  }, { id: uid('EXP'), today: localDateStr() });
  if (made.refused) { toast(t('exp.amount_required'), 'error'); return; }
  if (expenseAddRefused(made.expense.date)) return;
  if (made.expense.receiptRef && expenses.some((e) => e && e.receiptRef === made.expense.receiptRef)) {
    toast(t('exp.receipt_duplicate'), 'error');
    return;
  }
  expenses.unshift(made.expense);
  saveAll();
  // Budget overspend check, AFTER the expense is in, against the shop's own
  // calendar month — see overBudget for why not UTC's.
  const expCat = made.expense.category;
  const over = ExpenseBook.overBudget(expenses, expCat, localMonthStr(), settings.expBudgets);
  if (over) {
    toast(t('exp.budget_exceeded', { cat: expCatLabel(expCat), spent: fmtMoney(over.spent), budget: fmtMoney(over.budget) }), 'warning', 5000);
  }
  $('#expAmount').value = '';
  if ($('#expVatAmount')) $('#expVatAmount').value = '';
  $('#expNote').value   = '';
  if ($('#expOrderRef')) $('#expOrderRef').value = '';
  if ($('#expRecurring')) $('#expRecurring').value = '';
  setExpenseReceipt(null);
  _expReceiptRef = null;
  renderExpenses();
  toast(t('exp.added'), 'success');
}

/* ── Add from receipt ─────────────────────────────────────────────────────
 * The QR on a Saudi tax invoice names the seller, their VAT number, the
 * moment, the total and the VAT (lib/zatca-qr.js). Reading it FILLS THE FORM;
 * it files nothing. The receipt does not say what the money was for, so the
 * category stays the person's to choose, and Add Expense is still theirs to
 * press. The Mac's "Add from receipt" and the iPhone's "Scan the receipt's
 * QR" read the same code through the same module.
 */
const RECEIPT_REASON_KEY = {
  not_base64: 'exp.receipt_not_invoice',
  bad_vat_number: 'exp.receipt_bad_vat_number',
};

function receiptReclaimsTax() {
  const profile = (typeof KhaytTax !== 'undefined' && settings) ? KhaytTax.profileFromSettings(settings) : null;
  return !!(profile && profile.rates && profile.rates.length);
}

/** What one code proposes, or the sentence that says why it cannot. */
function readReceiptCode(text) {
  const Qr = globalThis.KhaytZatcaQr;
  const read = Qr.decodeTLV(text);
  if (!read.ok) {
    return { ok: false, problem: t(read.reason === 'empty' ? 'exp.receipt_none_found'
      : (RECEIPT_REASON_KEY[read.reason] || 'exp.receipt_damaged')) };
  }
  const proposed = Qr.receiptToExpenseDraft(read.receipt, {
    suppliers: typeof suppliers !== 'undefined' ? suppliers : [],
    expenses, reclaimsTax: receiptReclaimsTax(),
  });
  return { ok: true, read: proposed };
}

/** Put a read receipt into the Add Expense form. */
function fillExpenseFromReceipt(read, filePath) {
  const d = read.draft;
  const today = localDateStr();
  $('#expAmount').value = d.amount.toFixed(2);
  if ($('#expVatAmount')) $('#expVatAmount').value = d.vatAmount ? d.vatAmount.toFixed(2) : '';
  // A receipt dated ahead of the shop's clock is filed today; the form refuses a future day.
  if (d.date) $('#expDate').value = d.date > today ? today : d.date;
  $('#expNote').value = t('exp.receipt_note', { seller: read.supplier ? read.supplier.name : read.sellerName, vat: read.vatNumber });
  _expReceiptRef = d.receiptRef;
  if (filePath) setExpenseReceipt(filePath);
  toast(t('exp.receipt_from'), 'info', 5000);
  $('#expCategory')?.focus();
}

function openReceiptQr() {
  let current = null;   // { draft, path }
  openFormModal({
    title: t('exp.receipt_title'),
    sizeLg: false,
    saveLabel: t('exp.receipt_use'),
    bodyHtml: `
      <p style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin:0 0 10px;">${escapeHtml(t('exp.receipt_hint'))}</p>
      <button type="button" class="btn small" id="rqOpen">${escapeHtml(t('exp.receipt_open'))}</button>
      <label style="margin-top:12px;" for="rqText">${escapeHtml(t('exp.receipt_paste'))}</label>
      <div style="display:flex;gap:6px;">
        <input type="text" id="rqText" dir="ltr" spellcheck="false" autocomplete="off" style="font-family:var(--mono, monospace);flex:1;">
        <button type="button" class="btn small" id="rqRead">${escapeHtml(t('exp.receipt_read'))}</button>
      </div>
      <p id="rqProblem" role="alert" style="font-size:var(--fs-meta, 12.5px);color:var(--danger);margin:10px 0 0;" hidden></p>
      <div id="rqCard" style="margin-top:12px;" hidden></div>`,
    onMount(modal) {
      const save = modal.querySelector('[data-act="save"]');
      const problem = modal.querySelector('#rqProblem');
      const card = modal.querySelector('#rqCard');
      const show = (said) => {
        problem.hidden = !said;
        problem.textContent = said || '';
      };
      const draw = () => {
        const r = current && current.read;
        if (save) save.disabled = !r || !!r.duplicateOf;
        card.hidden = !r;
        if (!r) { card.innerHTML = ''; return; }
        const who = r.supplier ? r.supplier.name : r.sellerName;
        const cur = (settings && settings.currency) || 'SAR';
        card.innerHTML = html`
          <div class="card" style="padding:10px 12px;margin:0;">
            <div style="font-weight:600;">${who}</div>
            <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);" dir="auto">${t('exp.receipt_vat_number', { vat: r.vatNumber })}</div>
            <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-top:2px;">${r.supplier ? t('exp.receipt_supplier') : t('exp.receipt_new_supplier')}
              ${r.supplier ? '' : html`<button type="button" class="btn small ghost" id="rqAddSupplier" style="margin-inline-start:6px;">${t('exp.receipt_add_supplier')}</button>`}</div>
            <div style="display:flex;gap:16px;margin-top:8px;font-variant-numeric:tabular-nums;">
              <span>${t('common.date')}: ${r.draft.date || '—'}</span>
              <span>${t('exp.amount')}: ${r.draft.amount.toFixed(2)}</span>
              ${r.draft.vatAmount ? html`<span>${t('exp.vat_paid')}: ${r.draft.vatAmount.toFixed(2)}</span>` : ''}
            </div>
            ${cur !== 'SAR' ? html`<p style="font-size:var(--fs-meta, 12px);color:var(--warning, var(--text-muted));margin:8px 0 0;">${t('exp.receipt_sar', { currency: cur })}</p>` : ''}
            ${r.duplicateOf ? html`<p style="font-size:var(--fs-meta, 12px);color:var(--danger);margin:8px 0 0;">${t('exp.receipt_duplicate')}</p>` : ''}
          </div>`;
        card.querySelector('#rqAddSupplier')?.addEventListener('click', () => {
          // Stored with its number as `vat`, the field the Mac writes, so the
          // next receipt from this seller matches by number.
          suppliers.push({ id: uid('sup'), purchases: [], name: r.newSupplier.name, vat: r.newSupplier.vatNumber,
            category: 'other', phone: '', leadDays: null, website: '', notes: '', priceList: [] });
          saveAll();
          if (typeof renderSuppliers === 'function') renderSuppliers();
          toast(t('sup.saved'), 'success');
          read(current.text, current.path);
        });
      };
      const read = (text, path) => {
        const got = readReceiptCode(text);
        if (!got.ok) { current = null; show(got.problem); draw(); return; }
        current = { text, path: path || null, read: got.read };
        show('');
        draw();
      };
      if (save) save.disabled = true;
      modal.querySelector('#rqRead').addEventListener('click', () => read(modal.querySelector('#rqText').value, null));
      modal.querySelector('#rqText').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); read(e.target.value, null); }
      });
      modal.querySelector('#rqOpen').addEventListener('click', async () => {
        if (!window.hubAPI?.readReceiptQr) return;
        const btn = modal.querySelector('#rqOpen');
        btn.disabled = true;
        try {
          const r = await window.hubAPI.readReceiptQr();
          if (!r) return;
          if (!r.ok) { current = null; draw(); show(t('exp.receipt_none_found')); return; }
          read(r.code, r.path);
        } finally { btn.disabled = false; }
      });
    },
    onSave() {
      const r = current && current.read;
      if (!r || r.duplicateOf) return false;
      fillExpenseFromReceipt(r, current.path);
      return true;
    },
  });
}

function showLinkedExpenses(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const linked = expenses.filter(e => e.orderId === orderId);
  const total = linked.reduce((s, e) => s + (+e.amount || 0), 0);
  const tableHtml = linked.length === 0
    ? `<p style="color:var(--text-muted); font-size:var(--fs-body, 13px); text-align:center; padding:16px 0;">${escapeHtml(t('exp.no_linked'))}</p>`
    : `<div class="table-wrap"><table style="width:100%;">
        <thead><tr>
          <th>${escapeHtml(t('common.date'))}</th>
          <th>${escapeHtml(t('exp.category'))}</th>
          <th>${escapeHtml(t('exp.amount'))}</th>
          <th>${escapeHtml(t('exp.note'))}</th>
        </tr></thead>
        <tbody>${linked.map(e => `<tr>
          <td style="font-size:var(--fs-meta, 12px); color:var(--text-dim);">${escapeHtml(e.date || '')}</td>
          <td><span class="exp-cat-badge cat-${escapeHtml(expCategory(e))}">${escapeHtml(expCatLabel(e.category))}</span></td>
          <td style="color:var(--danger); font-variant-numeric:tabular-nums;">${fmtPrice(e.amount)}</td>
          <td style="color:var(--text-muted); font-size:var(--fs-meta, 12.5px);">${escapeHtml(e.note || '')}</td>
        </tr>`).join('')}</tbody>
      </table></div>
      <div style="text-align:end; font-size:var(--fs-body, 13px); font-weight:600; margin-top:10px; color:var(--danger);">
        ${escapeHtml(t('exp.sum.expenses'))}: ${fmtPrice(total)}
      </div>`;
  openFormModal({
    title: `${t('exp.linked_expenses')} — ${escapeHtml(jobRef(order))}`,
    noSave: true,
    sizeLg: true,
    bodyHtml: tableHtml,
  });
}

async function emailOrderToClient(orderId, isQuote = false) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  if (!client?.email) { toast(t('ord.no_email'), 'error'); return; }
  const clientName = localName(client) || order.project || '';
  // `shopName` is a global function (app-helpers.js). A const of the same
  // name in this scope shadows it, so the initialiser reads the const
  // before it exists — a TDZ ReferenceError thrown before anything is
  // sent, on every call since #822. The local is renamed, not the global.
  const shop = shopName() || 'Khayt';
  const subjectText = isQuote
    ? `Quote #${order.id} — ${order.project}`
    : `Invoice for order #${order.id} — ${order.project}`;

  // Use configured SMTP if available, fall back to mailto
  const cfg = settings.emailConfig;
  const smtpReady = cfg && cfg.provider !== 'none' && cfg.provider !== 'mailto' && (
    (cfg.provider === 'custom' && cfg.smtpHost && (cfg.fromEmail || cfg.smtpUser)) ||
    (cfg.provider !== 'custom' && cfg.apiKey)
  );
  if (smtpReady && window.hubAPI?.sendEmail) {
    const htmlBody = `<div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:20px;">
      <h2 style="color:${safeCssColor(settings.invAccentColor, '#5E2E14')};">${escapeHtml(shop)}</h2>
      <p>Dear ${escapeHtml(clientName)},</p>
      <p>${isQuote
        ? `Please find below your quote <strong>${escapeHtml(jobRef(order))}</strong> for <strong>${fmtOrderPrice(order.price, order)}</strong>.`
        : `Please find below your invoice <strong>${escapeHtml(jobRef(order))}</strong> for <strong>${fmtOrderPrice(order.price, order)}</strong>.`
      }</p>
      <p>Project: ${escapeHtml(order.project || '')}</p>
      <p>Date: ${escapeHtml(order.date || '')}</p>
      ${!isQuote && settings.paymentInstructions ? `<p>${escapeHtml(settings.paymentInstructions)}</p>` : ''}
      <p>Thank you for your business!</p>
      <p style="font-size:var(--fs-meta, 12px);color:#888;">— ${escapeHtml(shop)}</p>
    </div>`;
    try {
      const result = await window.hubAPI.sendEmail({ to: client.email, subject: subjectText, body: htmlBody, smtpConfig: cfg });
      if (result?.ok) {
        toast('📧 ' + t('ord.email_sent'), 'success');
        return;
      }
      // Say WHY the configured sender failed before quietly falling back. An expired
      // SendGrid key or failed SMTP auth used to be dropped on the floor and reported as
      // a success, and the mailto fallback carries no PDF — so the customer received a
      // bare text email instead of the invoice, and the shop never knew.
      if (result?.error) {
        toast('⚠ ' + (t('ord.email_send_failed') || 'Could not send from your mail account') + ': ' + result.error, 'error', 7000);
      }
    } catch(e) {
      console.error('sendEmail failed:', e);
      toast('⚠ ' + (t('ord.email_send_failed') || 'Could not send from your mail account'), 'error', 7000);
    }
  }

  // Fallback: open OS mail client
  const bodyLines = [
    `Dear ${clientName},`, '',
    isQuote
      ? `Please find attached your quote #${order.id} for ${fmtOrderPrice(order.price, order)}.`
      : `Please find attached your invoice #${order.id} for ${fmtOrderPrice(order.price, order)}.`,
    `Order: ${order.project}`, `Date: ${order.date}`,
  ];
  if (!isQuote && settings.paymentInstructions) bodyLines.push('', settings.paymentInstructions);
  bodyLines.push('', 'Thank you for your business!', shop);
  const mailtoUrl = `mailto:${encodeURIComponent(client.email)}?subject=${encodeURIComponent(subjectText)}&body=${encodeURIComponent(bodyLines.join('\n'))}`;
  window.open(mailtoUrl);
  // 'opened', not 'sent' — nothing has been delivered yet and there is no attachment.
  toast(t('ord.email_opened'), 'info');
}

function populateExpOrderDatalist() {
  const dl = $('#expOrderList');
  if (!dl) return;
  dl.innerHTML = html`${printLog.slice(0, 50).map(o =>
    html`<option value="${o.id}">${jobRef(o)} — ${o.project || ''}</option>`
  )}`;
}

/**
 * Edit an expense (Dec 3 review; Figma 215:151, signed off by Dev Hub): the Add form's own fields,
 * filled in. The rule is lib/expense-book.js editExpense, so the Mac edits alike: the amount must be
 * more than 0, a receipt filed on another expense is refused, a changed repeat moves the next date,
 * and inside a FILED VAT period only the note, receipt, linked job, repeat and location may change.
 */
function openExpenseEditor(id) {
  const expense = expenses.find((e) => e && e.id === id);
  if (!expense) return;
  let receiptPath = expense.receiptPath || null;
  let receiptRef = expense.receiptRef || null;
  const opts = (sel, value) => {
    const src = document.querySelector(sel);
    if (!src) return '';
    const list = Array.from(src.options).map((o) => ({ value: o.value, label: o.textContent }));
    // A value the form does not list (an old or imported category, `marketing`) is offered as
    // itself and selected, so a note-only edit does not refile it (#2951 read).
    if (value && !list.some((o) => o.value === value)) list.push({ value, label: (typeof expCatLabel === 'function' && expCatLabel(value)) || value });
    return list.map((o) => `<option value="${escapeHtml(o.value)}"${o.value === (value || '') ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  };
  const reclaims = receiptReclaimsTax();
  const filedMark = KhaytVatPeriods.coveringMark(settings, expense.date);
  const filed = filedMark ? filedMark.period : null;
  // In the shop's chosen language (format.js localeTag), never the computer's.
  const fmtDay = (iso) => { try { return iso ? new Date(iso).toLocaleDateString(localeTag()) : ''; } catch (_) { return ''; } };
  const receiptHtml = () => receiptPath
    ? html`📎 ${t('exp.receipt_named', { name: String(receiptPath).split(/[\\/]/).pop() })}
       <button type="button" class="btn small" data-exp-edit="replace">${t('exp.receipt_replace')}</button>
       <button type="button" class="btn small ghost" data-exp-edit="remove">${t('exp.receipt_remove')}</button>`
    : html`<button type="button" class="btn small ghost" data-exp-edit="replace">📎 ${t('exp.attach_receipt')}</button>`;
  openFormModal({
    title: t('exp.edit_title'),
    saveLabel: t('exp.edit_save'),
    sizeLg: false,
    bodyHtml: `
      ${filed ? `<p class="exp-edit-filed" role="note">${escapeHtml(t('exp.edit_filed', { period: filed }))}</p>` : ''}
      ${expense.recurring ? `<p class="exp-edit-recurring" role="note">${escapeHtml(t('exp.edit_recurring', { next: expense.nextDue || '' }))}</p>` : ''}
      <div class="exp-edit-grid">
        <label>${escapeHtml(t('exp.date'))}<input type="date" id="eeDate" value="${escapeHtml(expense.date || '')}"${filed ? ' disabled' : ''}></label>
        <label>${escapeHtml(t('exp.category'))}<select id="eeCategory"${filed ? ' disabled' : ''}>${opts('#expCategory', expense.category && !ExpenseBook.CATEGORIES.includes(ExpenseBook.categoryOf(expense)) ? expense.category : ExpenseBook.categoryOf(expense))}</select></label>
        <label>${escapeHtml(t('exp.amount'))}<input type="number" id="eeAmount" min="0" step="0.01" value="${escapeHtml(String(expense.amount ?? ''))}"${filed ? ' disabled' : ''}></label>
        ${reclaims ? `<label>${escapeHtml(t('exp.vat_paid'))}<input type="number" id="eeVat" min="0" step="0.01" value="${escapeHtml(String(expense.vatAmount ?? ''))}"${filed ? ' disabled' : ''}></label>` : ''}
      </div>
      <label>${escapeHtml(t('exp.note'))}<input type="text" id="eeNote" value="${escapeHtml(expense.note || '')}"></label>
      <div class="exp-edit-grid">
        <label>${escapeHtml(t('exp.order_ref'))}<input type="text" id="eeOrder" list="expOrderList" value="${escapeHtml(expense.orderId || '')}"></label>
        <label>${escapeHtml(t('exp.recurring'))}<select id="eeRecurring">${opts('#expRecurring', expense.recurring || '')}</select></label>
        ${document.querySelector('#exp_locationId') ? `<label>${escapeHtml(t('mach.location'))}<select id="eeLocation">${opts('#exp_locationId', expense.locationId || '')}</select></label>` : ''}
      </div>
      <div class="exp-edit-receipt" id="eeReceipt">${receiptHtml()}</div>
      <p class="exp-edit-stamp">${escapeHtml([expense.createdAt ? t('exp.added_on', { date: fmtDay(expense.createdAt) }) : '', expense.editedAt ? t('exp.edited_on', { date: fmtDay(expense.editedAt) }) : ''].filter(Boolean).join(' · '))}</p>`,
    onMount(modal) {
      modal.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-exp-edit]');
        if (!b) return;
        if (b.dataset.expEdit === 'remove') { receiptPath = null; receiptRef = null; }
        if (b.dataset.expEdit === 'replace') {
          if (!window.hubAPI?.pickReceipt) return;
          const r = await window.hubAPI.pickReceipt();
          if (!r) return;
          if (!r.ok) { toast(t('oe.attach_failed'), 'error'); return; }
          receiptPath = r.path; receiptRef = null;
        }
        modal.querySelector('#eeReceipt').innerHTML = html`${receiptHtml()}`;
      });
    },
    onSave(modal) {
      const v = (s) => (modal.querySelector(s) ? modal.querySelector(s).value : undefined);
      const out = ExpenseBook.editExpense(expense, {
        amount: v('#eeAmount'), vatAmount: reclaims ? v('#eeVat') : expense.vatAmount, date: v('#eeDate'),
        category: v('#eeCategory'), note: v('#eeNote'), orderId: v('#eeOrder'), recurring: v('#eeRecurring'),
        receiptPath, receiptRef, locationId: v('#eeLocation') !== undefined ? v('#eeLocation') : expense.locationId,
      }, { now: new Date().toISOString(), today: localDateStr(), expenses, settings });
      if (out.refused === 'amount_required') { toast(t('exp.amount_required'), 'error'); return false; }
      if (out.refused === 'receipt_duplicate') { toast(t('exp.receipt_duplicate'), 'error'); return false; }
      if (out.refused === 'filed_period') { toast(t('exp.edit_filed', { period: out.period }), 'error', 7000); return false; }
      if (out.refused === 'no_settings') { toast(t('exp.no_settings'), 'error'); return false; }
      if (out.refused === 'settings_lost') { toast(t('exp.settings_lost'), 'error', 9000); return false; }
      if (out.refused === 'bad_date') { toast(t('exp.bad_date'), 'error', 9000); return false; }
      if (out.refused) return false;
      const at = expenses.findIndex((e) => e && e.id === id);
      if (at < 0) return true;   // deleted meanwhile (a sync): nothing to save over
      expenses[at] = out.expense;
      saveAll();
      renderExpenses();
      toast(t('exp.edited'), 'success');
      return true;
    },
  });
}

async function deleteExpense(id) {
  const expense = expenses.find(e => e.id === id);
  const label = expense ? (expense.note || expCatLabel(expense.category) || expense.category) : '';
  const msg = expense
    ? `${t('common.delete')} "${escapeHtml(label)}" — ${fmtPrice(expense.amount)}?`
    : t('common.delete') + '?';
  // A filed VAT return's expense stays: deleting and re-adding it would get round the edit guard.
  const held = expense ? ExpenseBook.deleteRefusal(expense, { settings }) : null;
  if (held) {
    const words = held.period ? t('exp.delete_filed', { period: held.period })
      : t(held.refused === 'settings_lost' ? 'exp.settings_lost' : held.refused === 'bad_date' ? 'exp.bad_date' : 'exp.no_settings');
    toast(words, 'error', 9000);
    return;
  }
  const ok = await confirmModal(msg, { danger: true });
  if (!ok) return;
  expenses = expenses.filter(e => e.id !== id);
  saveAll();
  renderExpenses();
}

function renderExpenses() {
  try { renderRecurringStrip(); } catch (_) { /* advisory */ }
  const filtered = expenses.filter(e => inRange(e.date, expRangeFilter, 'expenses'));
  const tbody = $('#expenseTable tbody');

  // A shop that is not registered reclaims nothing, so it is not asked. Read
  // through the tax rule rather than from `enableVat`, so a shop configured
  // through the country presets is answered the same way its invoices are.
  const vatRow = $('#expVatRow');
  if (vatRow) {
    const profile = (typeof KhaytTax !== 'undefined' && settings)
      ? KhaytTax.profileFromSettings(settings) : null;
    vatRow.hidden = !(profile && profile.rates && profile.rates.length);
  }

  if (expenses.length === 0) {
    tbody.innerHTML = html`<tr><td colspan="5" class="empty-state">${t('exp.empty')}</td></tr>`;
  } else if (filtered.length === 0) {
    tbody.innerHTML = html`<tr><td colspan="5" class="empty-state">${t('exp.empty_filter')}</td></tr>`;
  } else {
    const page = filtered.slice(0, expDisplayLimit);
    const more = filtered.length - page.length;
    tbody.innerHTML = html`${page.map(e => html`
      <tr data-expense-id="${e.id}">
        <td style="font-family:var(--font-num); font-size:var(--fs-meta, 12px); color:var(--text-dim); white-space:nowrap;">${e.date}</td>
        <td><span class="exp-cat-badge cat-${expCategory(e)}">${expCatLabel(e.category)}</span></td>
        <td style="font-weight:600; font-variant-numeric:tabular-nums; color:var(--danger);">${fmtPrice(e.amount)}</td>
        <td style="color:var(--text-muted); font-size:var(--fs-meta, 12.5px);">
          ${e.note}
          ${e.recurring ? html`<span class="rec-badge" style="font-size:var(--fs-eyebrow, 10px);">🔁 ${t('exp.recurring_' + e.recurring)}${e.nextDue ? ' · ' + e.nextDue : ''}</span>` : ''}
          ${e.editedAt ? html`<span class="exp-edited">${t('exp.edited_short', { date: String(e.editedAt).slice(0, 10) })}</span>` : ''}
        </td>
        <td style="white-space:nowrap;">
          ${e.receiptPath ? html`<button class="btn small ghost" data-act="open-receipt" data-path="${e.receiptPath}" title="${t('exp.open_receipt')}" aria-label="${t('exp.open_receipt')}"><span aria-hidden="true">📎</span></button>` : ''}
          <button class="btn small" data-act="edit-exp" data-id="${e.id}">${t('common.edit')}</button>
          <button class="btn danger small" data-act="del-exp" data-id="${e.id}">${t('common.delete')}</button>
        </td>
      </tr>`)}${more > 0 ? html`<tr><td colspan="5" style="text-align:center;padding:12px;">
        <button class="btn small ghost" data-act="exp-show-more">${t('cl.show_more', { n: more })}</button></td></tr>` : ''}`;
  }

  // Summary
  const totalExpenses = filtered.reduce((s, e) => s + e.amount, 0);
  const revenue = printLog
    .filter(o => KhaytOrderStatus.isFinished(o) && inRange(o.date, expRangeFilter, 'expenses'))
    .reduce((s, o) => s + orderNetRevenueBase(o), 0);
  const profit = revenue - totalExpenses;

  const byCategory = {};
  EXP_CATEGORIES.forEach(c => { byCategory[c] = 0; });
  filtered.forEach(e => { const c = expCategory(e); byCategory[c] = (byCategory[c] || 0) + e.amount; });

  const summaryEl = $('#expenseSummary');
  if (summaryEl) {
    summaryEl.innerHTML = html`
      <div class="exp-summary-row">
        <span>${t('exp.sum.revenue')}</span>
        <strong style="color:var(--success);">${fmtPrice(revenue)}</strong>
      </div>
      <div class="exp-summary-row">
        <span>${t('exp.sum.expenses')}</span>
        <strong style="color:var(--danger);">${fmtPrice(totalExpenses)}</strong>
      </div>
      <div class="exp-summary-row exp-profit">
        <span>${t('exp.sum.profit')}</span>
        <strong style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'};">${fmtPrice(profit)}</strong>
      </div>
      <hr style="border:none; border-top:1px solid var(--border); margin:14px 0 10px;">
      ${EXP_CATEGORIES.filter(c => byCategory[c] > 0).map(c => {
        const budget = (settings.expBudgets || {})[c] || 0;
        const pct = budget > 0 ? Math.min(100, (byCategory[c] / budget) * 100) : 0;
        const over = budget > 0 && byCategory[c] > budget;
        return html`
        <div class="exp-summary-row" style="font-size:var(--fs-meta, 12.5px); flex-direction:column; align-items:stretch; gap:3px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="exp-cat-badge cat-${c}">${expCatLabel(c)}</span>
            <span style="color:${over ? 'var(--danger)' : 'var(--text-dim)'};">${fmtPrice(byCategory[c])}${budget > 0 ? ` / ${fmtPrice(budget)}` : ''}</span>
          </div>
          ${budget > 0 ? html`<div class="exp-budget-bar"><div class="exp-budget-fill${over ? ' over' : ''}" style="width:${pct.toFixed(1)}%;"></div></div>` : ''}
        </div>`;
      })}
    `;
  }
  renderExpenseBudgets();
  // Simple's short list (SIMPLE_MAP expenses) beside the tracker.
  if (typeof renderSimpleExpenses === 'function') renderSimpleExpenses();
}

function renderExpenseBudgets() {
  const el = $('#expenseBudgetSection');
  if (!el) return;
  const budgets = settings.expBudgets || {};
  const hasBudgets = EXP_CATEGORIES.some(c => (budgets[c] || 0) > 0);
  if (!hasBudgets) {
    el.innerHTML = html`<p style="color:var(--text-muted); font-size:var(--fs-body, 13px);">${t('exp.no_budgets')}</p>`;
    return;
  }
  // Budgets are monthly — use the active month if a month filter is selected, otherwise current month
  const budgetFilter = (expRangeFilter === 'month' || expRangeFilter === 'last_month') ? expRangeFilter : 'month';
  const filteredExpenses = expenses.filter(e => inRange(e.date, budgetFilter, 'expenses'));
  const byCategory = {};
  EXP_CATEGORIES.forEach(c => { byCategory[c] = 0; });
  filteredExpenses.forEach(e => { const c = expCategory(e); byCategory[c] = (byCategory[c] || 0) + e.amount; });

  const rows = EXP_CATEGORIES.filter(c => (budgets[c] || 0) > 0).map(c => {
    const budget = budgets[c];
    const spent = byCategory[c] || 0;
    const remaining = budget - spent;
    const pct = Math.min(100, (spent / budget) * 100);
    const barColor = pct >= 100 ? 'var(--danger)' : pct >= 70 ? 'var(--warning)' : 'var(--success)';
    return html`<tr>
      <td><span class="exp-cat-badge cat-${c}">${expCatLabel(c)}</span></td>
      <td style="font-variant-numeric:tabular-nums; text-align:end;">${fmtPrice(budget)}</td>
      <td style="font-variant-numeric:tabular-nums; text-align:end; color:${pct >= 100 ? 'var(--danger)' : 'inherit'};">${fmtPrice(spent)}</td>
      <td style="font-variant-numeric:tabular-nums; text-align:end; color:${remaining >= 0 ? 'var(--success)' : 'var(--danger)'};">${remaining >= 0 ? fmtPrice(remaining) : '−' + fmtPrice(-remaining)}</td>
      <td style="min-width:120px; padding-inline-start:12px;">
        <div style="background:rgba(255,255,255,0.08); border-radius:var(--r-sm, 4px); height:8px; overflow:hidden;">
          <div style="background:${barColor}; width:${pct.toFixed(1)}%; height:100%; border-radius:var(--r-sm, 4px); transition:width 0.3s;"></div>
        </div>
        ${pct >= 100 ? html`<div style="font-size:var(--fs-eyebrow, 10px); color:var(--danger); margin-top:2px;">${t('exp.over_budget')}</div>` : ''}
      </td>
    </tr>`;
  });

  el.innerHTML = html`<div class="table-wrap"><table style="width:100%;">
    <thead><tr>
      <th>${t('exp.category')}</th>
      <th style="text-align:end;">${t('exp.budget_col')}</th>
      <th style="text-align:end;">${t('exp.actual_col')}</th>
      <th style="text-align:end;">${t('exp.remaining_col')}</th>
      <th style="padding-inline-start:12px;">Progress</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function exportExpensesCsv() {
  const filtered = expenses.filter(e => inRange(e.date, expRangeFilter, 'expenses'));
  const lines = [
    [`Date`,`Category`,`Amount (${currencySymbol()})`,`Note`,`Order ID`].map(csvEsc).join(','),
    ...filtered.map(e => [e.date, expCatLabel(e.category), e.amount, e.note, e.orderId || ''].map(csvEsc).join(','))
  ];
  downloadBlob(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' }),
    `expenses-${localDateStr()}.csv`);
}

/* ============================================================
   Order file attachments helpers
   ============================================================ */
function renderAttachedFiles(files) {
  if (!files || files.length === 0) {
    return `<p style="font-size:var(--fs-meta, 12px); color:var(--text-muted); margin:6px 0 0;">${escapeHtml(t('oe.no_files'))}</p>`;
  }
  return files.map((f, i) => {
    const fmtSize = f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB'
      : f.size > 1024 ? (f.size / 1024).toFixed(0) + ' KB' : (f.size || 0) + ' B';
    return `<div class="attached-file-row" data-fi="${i}">
      <span class="attached-file-icon">📎</span>
      <span class="attached-file-name">${escapeHtml(f.originalName || f.filename)}</span>
      <span class="attached-file-size">${fmtSize}</span>
      <button class="btn small ghost" data-act="open-file" data-fi="${i}" title="${escapeHtml(t('oe.open_file'))}">${escapeHtml(t('oe.open_file'))}</button>
      <button class="btn danger small" data-act="rm-file" data-fi="${i}" title="${escapeHtml(t('common.delete'))}" aria-label="${escapeHtml(t('common.delete'))}"><span aria-hidden="true">×</span></button>
    </div>`;
  }).join('');
}

function buildProfitabilityHtml(order) {
  if (!order.parts || order.parts.length === 0) return '';
  // No price yet: its whole cost would read as a loss.
  if (typeof priceIsTbd === 'function' && priceIsTbd(order)) return '';
  // + a product's labour and packaging carried once on the order (0 otherwise).
  const estCost = order.parts.reduce((s, p) => s + partTotalCost(p), 0)
    + (typeof KhaytOrderMoney !== 'undefined' ? KhaytOrderMoney.jobFixedCost(order, { components: false, overhead: false }) : 0);
  if (estCost <= 0) return '';
  // The cost above is in the SHOP's currency; the price is in the JOB's. A job
  // taken in another currency carries `fxRate` (shop currency per one unit of
  // the job's), so its price is converted before the cost comes off it — the
  // same rule as renderer/job-page.js moneyHtml (a missing, non-positive or 1
  // rate means the job is already in shop currency). It subtracted SAR cost
  // from a USD price (4.11.0 release review, L2).
  const fx = +order.fxRate > 0 && +order.fxRate !== 1 ? +order.fxRate : 1;
  const revenue = (+order.price || 0) * fx;

  // --- Estimated row ---
  const estProfit = revenue - estCost;
  const estMargin = revenue > 0 ? (estProfit / revenue) * 100 : 0;
  const estCol = estProfit >= 0 ? 'var(--success)' : 'var(--danger)';

  const statCell = (label, value, color = '') => `
    <div style="background:var(--surface-2,rgba(255,255,255,.04)); padding:8px; border-radius:var(--r-sm, 6px); text-align:center;">
      <div style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">${label}</div>
      <div style="font-weight:600;${color ? ` color:${color};` : ''}">${value}</div>
    </div>`;

  let actualRowHtml = '';
  const hasActual = (order.actualWeight != null && order.actualWeight > 0) ||
                    (order.actualPrintTime != null && order.actualPrintTime > 0);
  if (hasActual) {
    // Compute actual cost by scaling each part's material & machine components
    // The finished weight is for every piece with its supports. So is a time the printer measured; one typed at
    // the finish answers the plan shown there, which is for one piece (order.printTime).
    const pieces = (p) => Math.max(1, +p.qty || 1);
    const measured = !!order.actualsSource?.time && order.actualsSource.time !== 'manual';
    const totalEstWeight    = order.parts.reduce((s, p) => s + ((+p.printWeight || 0) + (+p.supportWeight || 0)) * pieces(p), 0);
    const totalEstTime      = order.parts.reduce((s, p) => s + (+p.printTime   || 0) * (measured ? pieces(p) : 1), 0);
    const weightRatio = (totalEstWeight > 0 && order.actualWeight   > 0) ? order.actualWeight   / totalEstWeight : 1;
    const timeRatio   = (totalEstTime   > 0 && order.actualPrintTime > 0) ? order.actualPrintTime / totalEstTime  : 1;
    const actualCost = order.parts.reduce((s, p) => {
      const bd = computePartBreakdown(p);
      return s + ((bd.material * weightRatio) + (bd.machine * timeRatio) + bd.labor + bd.buffer) * pieces(p);
    }, 0);
    const actualProfit = revenue - actualCost;
    const actualMargin = revenue > 0 ? (actualProfit / revenue) * 100 : 0;
    const actualCol    = actualProfit >= 0 ? 'var(--success)' : 'var(--danger)';
    actualRowHtml = `
      <div style="font-size:var(--fs-eyebrow, 11px); color:var(--text-muted); margin:8px 0 4px; padding-inline-start:2px;">${escapeHtml(t('oe.actual_row'))}</div>
      <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:8px; font-size:var(--fs-body, 13px);">
        ${statCell(escapeHtml(t('oe.revenue')), fmtPrice(revenue))}
        ${statCell(escapeHtml(t('oe.actual_cost')), fmtPrice(actualCost))}
        ${statCell(escapeHtml(t('oe.profit')), `${fmtPrice(actualProfit)} <span style="font-size:var(--fs-eyebrow, 11px);">(${actualMargin.toFixed(0)}%)</span>`, actualCol)}
      </div>`;
  }

  return `
    <div style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <label style="margin-top:0;">${escapeHtml(t('oe.profitability'))}</label>
      <div style="font-size:var(--fs-eyebrow, 11px); color:var(--text-muted); margin:6px 0 4px; padding-inline-start:2px;">${escapeHtml(t('oe.est_row'))}</div>
      <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:8px; font-size:var(--fs-body, 13px);">
        ${statCell(escapeHtml(t('oe.revenue')), fmtPrice(revenue))}
        ${statCell(escapeHtml(t('oe.est_cost')), fmtPrice(estCost))}
        ${statCell(escapeHtml(t('oe.profit')), `${fmtPrice(estProfit)} <span style="font-size:var(--fs-eyebrow, 11px);">(${estMargin.toFixed(0)}%)</span>`, estCol)}
      </div>
      ${actualRowHtml}
    </div>`;
}

/* ============================================================
   Monthly Tax Summary Export
   ============================================================ */
/** Map orders → the accounting-export invoice row shape (VAT-inclusive price).
 *
 * The decisions — a quote is not an invoice, an order with no price is not
 * one, the shop's rate and pricing mode, which customer a clientId belongs to —
 * moved to lib/accounting-rows.js so that the Mac app produces the same file.
 * Two apps disagreeing about a VAT figure is a disagreement an auditor finds.
 * This is now only the renderer's globals, handed over. */
function ordersToInvoiceRows() {
  return KhaytAccountingRows.ordersToInvoiceRows(printLog, {
    settings,
    clients,
    KhaytTax,
    currencyOf: (o) => ((typeof clientCurrency === 'function')
      ? orderCurrency(o) : (settings.currency || 'SAR')),
    toBase: (typeof convertToBase === 'function')
      ? ((amt, cur, o) => (o && typeof orderToBase === 'function' ? orderToBase(amt, o) : convertToBase(amt, cur))) : ((amt) => amt),
  });
}

/** Map ONE order to the invoice row shape (same rules as ordersToInvoiceRows). */
function orderToInvoiceRow(o) {
  const _tp = KhaytTax.profileFromSettings(settings);
  const rate = _tp.rates.reduce((sum, r) => sum + r.percent, 0);
  const baseCurrency = settings.currency || 'SAR';
  const cur = (typeof clientCurrency === 'function') ? orderCurrency(o) : baseCurrency;
  const client = clients.find(c => c.id === o.clientId);
  return {
    // The number the invoice itself prints (lib/invoice-document.js).
    id: KhaytInvoiceDocument.documentNumber(o, settings),
    date: o.paidAt || o.date || '',
    clientName: (client && client.name) || o.clientName || o.client || '',
    price: +o.price || 0,
    currency: cur,
    vatRate: rate,
    taxMode: _tp.mode,
    baseCurrency,
    baseAmount: (typeof orderToBase === 'function') ? orderToBase(+o.price || 0, o) : (+o.price || 0),
  };
}

/** Push a paid order to the accounting webhook once (idempotent via accountingPushedAt).
 *
 * WHEN and WHAT are `lib/accounting-push.js`, shared with the Mac app: the
 * switch, "push when paid", paid-and-not-pushed, an address; the payload; and
 * what the order records afterwards. This is the renderer's transport only. */
/**
 * Push a paid order's invoice to the shop's accounting app, when it is set up and not pushed yet.
 * Resolves what happened, for a caller that waits (the owed drain, #2946 read): undefined when there
 * was nothing to push, { ok: true } when pushed, { ok: false, error } when it failed (recorded on the
 * order, and told). The payment dialog does not wait, as before.
 */
function maybePushAccounting(order, how) {
  const P = (typeof KhaytAccountingPush !== 'undefined') ? KhaytAccountingPush : null;
  if (!P || !P.wouldPush(order, settings).push) return Promise.resolve(undefined);
  if (_accountsSending.has(order.id)) return _accountsSending.get(order.id);
  // NEVER UNDER A QUOTE'S NUMBER (lib/accounting-push.js waitsForNumber): one still owed its invoice number gets
  // it first; one that can't have it yet waits, marked on the job, and goes by itself once it has one. The shop
  // is told when the payment is recorded (`how` empty), not by the looks after it ('again').
  const waits = typeof hasMainNumbers === 'function' && hasMainNumbers() ? P.waitsForNumber(order, settings) : '';
  if (waits) {
    if (waits === 'number' && !how && typeof ensureNumberOnDisk === 'function') return ensureNumberOnDisk(order.id).then(() => maybePushAccounting(order, 'asked'));
    if (holdAccounting(order)) saveAll();
    if (how !== 'again') toast(t(waits === 'quote' ? 'acct.waits_quote' : 'acct.waits_number'), 'info', 9000);
    return Promise.resolve(undefined);
  }
  if (typeof KhaytAccountingExport === 'undefined' || !window.hubAPI?.accountingPush) return Promise.resolve(undefined);
  const cfg = settings.accountingSync;
  const payload = P.payloadFor(orderToInvoiceRow(order), order, settings);
  const record = (ok, error) => {
    const out = P.outcome(ok, new Date().toISOString(), error);
    Object.assign(order, out.set);
    for (const k of out.clear) delete order[k];
    saveAll();
  };
  const sending = window.hubAPI.accountingPush({ url: cfg.webhookUrl, secret: cfg.secret, payload })
    .then((r) => {
      if (r && r.ok) { record(true); return { ok: true }; }
      // This fires on exactly one event — the unpaid→paid transition — so a failure here
      // is never retried: the order is already paid and the transition cannot recur. The
      // invoice silently never reaches the books. Record the failure so the boot-time
      // sweep below can retry it, and tell the owner.
      record(false, String((r && r.error) || 'unknown error'));
      toast('⚠ ' + (t('acct.push_failed') || 'Could not send this invoice to your accounting system') +
        ' — ' + order.accountingPushError, 'error', 7000);
      return { ok: false, error: String((r && r.error) || 'unknown error'), ...(r && typeof r.status === 'number' ? { status: r.status } : {}) };
    })
    .catch((e) => {
      console.error('accounting push:', e);
      record(false, String(e && e.message || e));
      toast('⚠ ' + (t('acct.push_failed') || 'Could not send this invoice to your accounting system'), 'error', 7000);
      return { ok: false, error: String(e && e.message || e) };
    })
    .finally(() => _accountsSending.delete(order.id));
  _accountsSending.set(order.id, sending);
  return sending;
}
/** One send of a job at a time: its number arriving and the payment's own effects both ask. */
const _accountsSending = new Map();

/** Mark a paid job whose invoice waits for its number. True when the mark is new; the caller saves. */
function holdAccounting(order) {
  const P = (typeof KhaytAccountingPush !== 'undefined') ? KhaytAccountingPush : null;
  if (!P || !P.wouldPush(order, settings).push || !P.waitsForNumber(order, settings)) return false;
  const mark = P.hold(order, new Date().toISOString());
  if (mark) Object.assign(order, mark);
  return !!mark;
}
/** `order` has its number now: send it, if its invoice was held for that. */
function pushReleased(order) {
  if (typeof KhaytAccountingPush !== 'undefined' && KhaytAccountingPush.released([order], settings).length) maybePushAccounting(order, 'again');
}
/**
 * EVERY FEW MINUTES: held invoices whose number came another way (accepted on the phone, on the customer's
 * page or on another computer). Sent on the second look only, so the computer that gave the number, which sends
 * at once, has synced that it did.
 */
let _releasedSeen = new Set();
function pushReleasedAccounting() {
  if (typeof KhaytAccountingPush === 'undefined') return;
  const due = KhaytAccountingPush.released(printLog || [], settings);
  for (const o of due) if (_releasedSeen.has(o.id)) maybePushAccounting(o, 'again');
  _releasedSeen = new Set(due.map((o) => o.id));
}

/**
 * Retry invoices whose accounting push failed. Called at boot: without this a transient
 * outage at the moment an order was marked paid meant the invoice never reached the
 * books, with nothing to trigger another attempt.
 */
function retryFailedAccountingPushes() {
  if (typeof KhaytAccountingPush === 'undefined') return;
  for (const order of KhaytAccountingPush.retryable(printLog || [], settings)) maybePushAccounting(order, 'again');
}

/** Export invoices/expenses as accountant-ready CSV (QuickBooks/Xero/Zoho/generic). */
function exportAccounting() {
  if (typeof KhaytAccountingExport === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  openFormModal({
    title: t('an.accounting_export') || 'Accounting CSV',
    sizeLg: false,
    saveLabel: t('set.export') || 'Export',
    bodyHtml: `
      <label>${escapeHtml(t('acct.dataset') || 'Data')}</label>
      <select id="acctDataset" style="margin-bottom:10px;">
        <option value="invoices">${escapeHtml(t('acct.invoices') || 'Invoices')}</option>
        <option value="expenses">${escapeHtml(t('acct.expenses') || 'Expenses')}</option>
      </select>
      <label>${escapeHtml(t('acct.format') || 'Format')}</label>
      <select id="acctFormat">
        <option value="generic">${escapeHtml(t('acct.generic') || 'Generic CSV')}</option>
        <option value="quickbooks">QuickBooks</option>
        <option value="xero">Xero</option>
        <option value="zoho">Zoho Books</option>
        <option value="wafeq">Wafeq</option>
        <option value="daftra">Daftra</option>
      </select>
      <div id="acctMapping" style="margin-top:10px;">
        <div class="inline-pair">
          <div>
            <label style="margin-top:0;">${escapeHtml(t('acct.sales_account') || 'Sales account code')}</label>
            <input id="acctSalesAccount" type="text" maxlength="40" placeholder="${escapeHtml(t('acct.sales_account_ph') || 'e.g. 200')}" value="${escapeHtml((settings.accountingSync && settings.accountingSync.salesAccount) || '')}">
          </div>
          <div>
            <label style="margin-top:0;">${escapeHtml(t('acct.tax_code') || 'Tax code')}</label>
            <input id="acctTaxCode" type="text" maxlength="40" placeholder="${escapeHtml(t('acct.tax_code_ph') || 'e.g. OUTPUT15')}" value="${escapeHtml((settings.accountingSync && settings.accountingSync.taxCode) || '')}">
          </div>
        </div>
        <p style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin:4px 0 0;">${escapeHtml(t('acct.mapping_hint') || 'Xero/Zoho require an account code and a tax code on imported invoices.')}</p>
        <p id="acctFormatNote" style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin:4px 0 0;" hidden></p>
      </div>`,
    onMount(modal) {
      // Wafeq and Daftra both ask the person to match columns and names on
      // their import screen; say what has to match before the file is made.
      const sel = modal.querySelector('#acctFormat');
      const note = modal.querySelector('#acctFormatNote');
      const show = () => {
        const key = sel.value === 'wafeq' ? 'acct.wafeq_note' : sel.value === 'daftra' ? 'acct.daftra_note' : '';
        note.hidden = !key;
        note.textContent = key ? t(key) : '';
      };
      sel.addEventListener('change', show);
      show();
    },
    onSave(modal) {
      const dataset = modal.querySelector('#acctDataset').value;
      const format = modal.querySelector('#acctFormat').value;
      const salesAccount = (modal.querySelector('#acctSalesAccount')?.value || '').trim();
      const taxCode = (modal.querySelector('#acctTaxCode')?.value || '').trim();
      // Remember the mapping for next time + the webhook push.
      settings.accountingSync = Object.assign({}, settings.accountingSync, { salesAccount, taxCode });
      saveAll();
      const stamp = localDateStr();
      let csv, name;
      if (dataset === 'expenses') {
        // Expenses carry no currency of their own; Wafeq refuses a row without one.
        // `settings`: an expense's VAT goes to Daftra as reclaimable only for a
        // shop that reclaims (the P&L's rule).
        csv = KhaytAccountingExport.buildExpenseCsv(expenses, { format, currency: settings.currency || 'SAR', settings });
        name = `expenses-${format}-${stamp}.csv`;
      } else {
        csv = KhaytAccountingExport.buildInvoiceCsv(ordersToInvoiceRows(), { format, salesAccount, taxCode, currency: settings.currency || 'SAR' });
        name = `invoices-${format}-${stamp}.csv`;
      }
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), name);
      toast(t('maint.saved') || 'Exported', 'success');
      // NUMBERS VOIDED AS DUPLICATES (Fable M6 on #3520) are in no row: the accountant is told which,
      // so a gap in the sequence is explained. The file's columns are the accounting system's.
      const NV = window.KhaytOrderNew;
      const voided = dataset !== 'expenses' && NV && typeof NV.voidedNumbersIn === 'function' ? NV.voidedNumbersIn(printLog) : [];
      if (voided.length) {
        toast(t('inv.twice_export', { list: voided.map((v) => `${v.number} → ${v.kept}${v.ok ? '' : ' (' + t('inv.twice_gap_waiting_short') + ')'}`).join(', ') }), 'warning', 15000);
      }
      return true;
    },
  });
}

function exportTaxSummary() {
  // New Feature 4: Show period selector modal before exporting
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth(); // 0-based
  const curQ = Math.floor(curM / 3); // 0-based quarter

  openFormModal({
    title: t('tax.period'),
    sizeLg: false,
    saveLabel: t('set.export'),
    bodyHtml: `
      <label>${escapeHtml(t('tax.period'))}</label>
      <select id="taxPeriodSel" style="margin-bottom:10px;">
        <option value="month">${escapeHtml(t('an.this_month') || 'This month')}</option>
        <option value="last_month">${escapeHtml(t('an.last_month') || 'Last month')}</option>
        <option value="quarter">${escapeHtml(t('tax.this_quarter'))}</option>
        <option value="last_quarter">${escapeHtml(t('tax.last_quarter'))}</option>
        <option value="year">${escapeHtml(t('tax.this_year'))}</option>
        <option value="all" selected>${escapeHtml(t('common.all'))}</option>
        <option value="custom">${escapeHtml(t('tax.custom_range'))}</option>
      </select>
      <div id="taxCustomRange" style="display:none;">
        <div class="inline-pair">
          <div>
            <label style="margin-top:0;">${escapeHtml(t('common.date'))} (from)</label>
            <input type="date" id="taxFromDate">
          </div>
          <div>
            <label style="margin-top:0;">${escapeHtml(t('common.date'))} (to)</label>
            <input type="date" id="taxToDate">
          </div>
        </div>
      </div>`,
    onMount(modal) {
      const sel = modal.querySelector('#taxPeriodSel');
      const customDiv = modal.querySelector('#taxCustomRange');
      sel.addEventListener('change', () => {
        customDiv.style.display = sel.value === 'custom' ? '' : 'none';
      });
    },
    onSave(modal) {
      const period = modal.querySelector('#taxPeriodSel').value;
      const fromInput = modal.querySelector('#taxFromDate')?.value || '';
      const toInput   = modal.querySelector('#taxToDate')?.value || '';

      // Helper: last calendar day of a given year/month (1-based month)
      const lastDay = (y, m) => new Date(y, m, 0).getDate();
      const pad = n => String(n).padStart(2, '0');

      // Compute date range
      let fromDate = '', toDate = '';
      if (period === 'month') {
        fromDate = `${curY}-${pad(curM + 1)}-01`;
        toDate   = `${curY}-${pad(curM + 1)}-${lastDay(curY, curM + 1)}`;
      } else if (period === 'last_month') {
        const lm = new Date(curY, curM - 1, 1);
        const ly = lm.getFullYear(), lmm = lm.getMonth() + 1;
        fromDate = `${ly}-${pad(lmm)}-01`;
        toDate   = `${ly}-${pad(lmm)}-${lastDay(ly, lmm)}`;
      } else if (period === 'quarter') {
        const qFrom = curQ * 3 + 1, qTo = curQ * 3 + 3;
        fromDate = `${curY}-${pad(qFrom)}-01`;
        toDate   = `${curY}-${pad(qTo)}-${lastDay(curY, qTo)}`;
      } else if (period === 'last_quarter') {
        const lq = curQ === 0 ? { y: curY - 1, q: 3 } : { y: curY, q: curQ - 1 };
        const lqFrom = lq.q * 3 + 1, lqTo = lq.q * 3 + 3;
        fromDate = `${lq.y}-${pad(lqFrom)}-01`;
        toDate   = `${lq.y}-${pad(lqTo)}-${lastDay(lq.y, lqTo)}`;
      } else if (period === 'year') {
        fromDate = `${curY}-01-01`;
        toDate   = `${curY}-12-31`;
      } else if (period === 'custom') {
        fromDate = fromInput;
        toDate   = toInput;
      }
      // 'all' — no filter

      _doExportTaxSummary(period, fromDate, toDate);
      return true;
    }
  });
}

function _doExportTaxSummary(periodLabel, fromDate, toDate) {
  const inPeriod = (dateStr) => {
    if (!fromDate && !toDate) return true;
    if (!dateStr) return false;
    if (fromDate && dateStr < fromDate) return false;
    if (toDate   && dateStr > toDate)   return false;
    return true;
  };

  // Group completed orders by YYYY-MM
  const monthMap = {};
  for (const o of printLog) {
    if (!KhaytOrderStatus.isFinished(o)) continue;
    const ds = (o.date || '').slice(0, 10);
    if (!inPeriod(ds)) continue;
    const month = ds.slice(0, 7);
    if (!month) continue;
    // A job nobody has priced is no sale yet, and the P&L beside this list names it as not counted.
    const unpriced = KhaytReportNotes.unpriced(o);
    if (unpriced && !(+o.shippingCost > 0)) continue;
    if (!monthMap[month]) monthMap[month] = { orders: 0, revenue: 0, vatCollected: 0, taxableSales: 0, shipping: 0 };
    if (!unpriced) monthMap[month].orders++;
    monthMap[month].revenue += orderNetRevenueBase(o);
    monthMap[month].shipping += orderToBase(+o.shippingCost || 0, o);
  }
  // VAT FOLLOWS THE INVOICE, NOT THE FINISHED JOB. The tax point is the issued
  // invoice, so a job still printing owes its VAT in the month it is dated —
  // the rule the P&L, the Mac's VAT summary and the accountant's invoice
  // export all use (lib/pnl-report.js, VAT IS DUE WHEN THE INVOICE IS
  // ISSUED). This file summed finished jobs only and disagreed with all
  // three. Read off pnlByPeriod's own month rows rather than worked out a
  // fourth time; a month holding only an open invoice gets a line for its tax,
  // and the sales it was charged on beside it (`taxableSales`) so the VAT has
  // its base on the same line rather than sitting against a revenue of 0.
  const vatRows = KhaytPnl.pnlByPeriod(printLog, [], {
    settings, clients, currencies: (typeof CURRENCIES !== 'undefined') ? CURRENCIES : undefined,
    now: new Date(), granularity: 'month', range: { from: fromDate || '', to: toDate || '' },
    // Only the VAT is read here, but every caller hands over the time log
    // (test/pnl-labour.test.js) so a net read off these rows is never short.
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : []),
  });
  for (const r of vatRows) {
    // A month holding only the reversal of a FILED period's invoice
    // (lib/vat-periods.js) has negative VAT, and is a line all the same.
    if (!r.vatCollected && !r.taxableSales) continue;
    if (!monthMap[r.period]) monthMap[r.period] = { orders: 0, revenue: 0, vatCollected: 0, taxableSales: 0, shipping: 0 };
    monthMap[r.period].vatCollected = r.vatCollected;
    monthMap[r.period].taxableSales = r.taxableSales || 0;
  }
  // Group expenses by YYYY-MM
  const expMap = {};
  for (const e of expenses) {
    const ds = (e.date || '').slice(0, 10);
    if (!inPeriod(ds)) continue;
    const month = ds.slice(0, 7);
    if (!month) continue;
    expMap[month] = (expMap[month] || 0) + (+e.amount || 0);
  }

  const allMonths = [...new Set([...Object.keys(monthMap), ...Object.keys(expMap)])].sort();

  if (allMonths.length === 0) {
    toast(t('an.tax_empty'), 'error');
    return;
  }

  // Build period label for filename/header
  const labelMap = {
    month: 'this-month', last_month: 'last-month',
    quarter: 'this-quarter', last_quarter: 'last-quarter',
    year: 'this-year', all: 'all'
  };
  const fileLabel = labelMap[periodLabel] || periodLabel;

  const cur = currencySymbol();
  const headers = [
    `Period: ${fileLabel} ${fromDate ? fromDate + ' to ' + toDate : ''}`,
    `Month`, `Orders`, `Revenue (${cur})`, `Shipping (${cur})`,
    `Taxable Sales (${cur})`, `VAT Collected (${cur})`, `Expenses (${cur})`, `Net Income (${cur})`
  ];
  const headerRow = headers.slice(1).map(csvEsc).join(',');
  const periodRow = [csvEsc(headers[0]), ...new Array(headers.length - 2).fill(csvEsc(''))].join(',');

  const rows = allMonths.map(m => {
    const rev  = monthMap[m]?.revenue  || 0;
    const ship = monthMap[m]?.shipping || 0;
    const vat  = monthMap[m]?.vatCollected || 0;
    const taxable = monthMap[m]?.taxableSales || 0;
    const exp  = expMap[m] || 0;
    const net  = rev - exp;
    return [
      m,
      monthMap[m]?.orders || 0,
      rev.toFixed(2),
      ship.toFixed(2),
      taxable.toFixed(2),
      vat.toFixed(2),
      exp.toFixed(2),
      net.toFixed(2)
    ].map(csvEsc).join(',');
  });

  downloadBlob(
    new Blob(['﻿' + [periodRow, headerRow, ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8;' }),
    `tax-summary-${fileLabel}-${localDateStr()}.csv`
  );
  toast(t('an.tax_exported'), 'success');
}
  const api = {
    holdAccounting, pushReleased, pushReleasedAccounting,
    openExpenseEditor,
    showMoreExpenses,
    resetExpensePages,
    retryFailedAccountingPushes,
    calcNextDueDate,
    checkRecurringExpenses,
    renderRecurringStrip,
    expCatLabel,
    addExpense,
    expenseAddRefused,
    setExpenseReceipt,
    openReceiptQr,
    readReceiptCode,
    fillExpenseFromReceipt,
    showLinkedExpenses,
    emailOrderToClient,
    populateExpOrderDatalist,
    deleteExpense,
    renderExpenses,
    renderExpenseBudgets,
    exportExpensesCsv,
    renderAttachedFiles,
    buildProfitabilityHtml,
    exportTaxSummary,
    exportAccounting,
    ordersToInvoiceRows,
    orderToInvoiceRow,
    maybePushAccounting,
  };
  Object.assign(global, api);
  global.KhaytExpenses = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
