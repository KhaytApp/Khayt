/**
 * Orders log tab: filtering, table render, batch actions, CSV export.
 */
(function (global) {
  /* C2 PR 2b: the shared line icons (renderer/icons.js); `emoji` only when the icon set is
   * missing (a test window without icons.js). Bed Ready does not load this file. */
  function _lgIco(name, emoji, size) {
    const svg = (typeof window !== 'undefined' && window.KhaytIcons) ? window.KhaytIcons.icon(name, size || 15) : '';
    return svg ? `<span class="pf-ico" aria-hidden="true">${svg}</span>` : (emoji || '');
  }

// Net revenue base for margin display/sort: strip shipping and VAT so margin is
// not overstated. Kept in the order's own currency to stay consistent with the
// parts cost (baseCost). VAT is extracted with the same rate/(100+rate) formula
// used in invoicing/expenses/analytics.
/**
 * What a job cost, for its margin: its parts plus the components frozen on it
 * (`componentsCost`, written by lib/order-new.js since #1745), as the Mac's
 * ledger counts it. Not the P&L's cost of goods, which leaves components out
 * because buying them is already booked as an expense.
 */
function jobCostForMargin(o) {
  // lib/order-money.js jobCost: parts + components (+ a product's labour and
  // packaging, once), without overhead, as this column always read.
  if (typeof KhaytOrderMoney !== 'undefined' && KhaytOrderMoney.jobCost) return KhaytOrderMoney.jobCost(o, { overhead: false });
  return ((o && o.parts) || []).reduce((s, p) => s + (+p.baseCost || 0), 0) + (+(o && o.componentsCost) || 0);
}

function orderNetRevenue(o) {
  // Credit notes (refunds) reduce the sale before shipping and VAT come out,
  // otherwise a refunded order still shows its full original margin.
  const credited = (typeof orderCreditedRaw === 'function') ? orderCreditedRaw(o) : 0;
  const gross = (+o.price || 0) - (+o.shippingCost || 0) - credited;
  if (gross <= 0) return 0;
  // Net of tax, whichever way the shop prices. The old line divided the tax back
  // out unconditionally, which is only right when the price INCLUDES tax — the
  // single assumption Khayt used to be built on. For a shop pricing tax-exclusive
  // (the US and Canadian norm) `o.price` is already the net figure, and dividing
  // it again understated revenue on every screen that reads this.
  //
  // computeTax().subtotal is correct in both modes without a branch: exclusive
  // returns the amount untouched, inclusive divides the tax out.
  // In THIS job's own tax (#3123 follow-up): an issued invoice keeps the tax it was issued with
  // (lib/tax.js profileForOrder), so a rate change never re-nets the jobs before it.
  const profile = typeof KhaytTax.profileForOrder === 'function' ? KhaytTax.profileForOrder(o, settings) : KhaytTax.profileFromSettings(settings);
  return KhaytTax.computeTax(gross, profile).subtotal;
}

/**
 * The jobs Today counts, by the same rule (lib/receivables.js aged; a plan's instalments are one job):
 * `past_payment` is the rows past their payment date (Chase {n}), `owes` every row with money still
 * owed, unpaid or part paid (Who owes me, and the owed total). Null for any other filter.
 */
function agedFilterIds(pay) {
  if (pay !== 'past_payment' && pay !== 'owes') return null;
  const R = globalThis.KhaytReceivables;
  if (!R || typeof R.aged !== 'function') return new Set();
  const { rows } = R.aged(printLog, {
    settings, clients, orders: printLog, now: new Date(),
    currencies: (typeof KhaytCurrencies !== 'undefined' && KhaytCurrencies.CURRENCIES) || undefined,
    language: (typeof i18n !== 'undefined' && i18n.current) || 'en',
  });
  const keep = pay === 'past_payment' ? (r) => r.overdue : (r) => r.owed > 0;
  return new Set(rows.filter(keep).map((r) => r.id));
}

/** Open the jobs list on one payment filter alone (Today's Chase and Who owes me). */
function showJobsByPayment(pay) {
  clearLogFilters();
  logPayFilter = pay;
  const pf = $('#logPayFilter'); if (pf) pf.value = pay;
  if (typeof switchTab === 'function') switchTab('logs-tab');
  renderLogs();
}

function getFilteredLogs() {
  const owing = agedFilterIds(logPayFilter);
  const filtered = printLog.filter(log => {
    // Owed money counts an archived job that still owes, as Today does: the list and the count agree.
    if (!showArchivedOrders && log.archived && !owing) return false;
    if (logStatusFilter && log.status !== logStatusFilter) return false;
    if (owing) { if (!owing.has(log.id)) return false; }
    // "Paid after void": money in after a void, not yet refunded (lib/order-payment.js owedBackOf).
    else if (logPayFilter === 'after_void') { if (!(globalThis.KhaytOrderPayment && KhaytOrderPayment.owedBackOf(log, printLog, { settings, clients }) > 0)) return false; }
    else if (logPayFilter && payStatus(log) !== logPayFilter) return false;
    if (!inRange(log.date, logRangeFilter, 'log')) return false;
    if (logTagFilter && !(log.tags || []).includes(logTagFilter)) return false;
    if (logClientFilter && log.clientId !== logClientFilter) return false;
    if (logOperatorFilter && log.operatorId !== logOperatorFilter) return false;
    if (typeof orderMatchesActiveLocation === 'function' && !orderMatchesActiveLocation(log)) return false;
    if (logSearchTerm) {
      const cl = log.clientId ? clientById(log.clientId) : null;
      const hay = [log.project, log.client, cl?.nameEn, cl?.nameAr, log.id, log.material, ...(log.tags || [])].join(' ').toLowerCase();
      if (!hay.includes(logSearchTerm.toLowerCase())) return false;
    }
    return true;
  });
  const dir = logSortDir === 'asc' ? 1 : -1;
  return filtered.sort((a, b) => {
    if (logSortCol === 'date')     return dir * (a.date || '').localeCompare(b.date || '');
    if (logSortCol === 'project')  return dir * (a.project || '').localeCompare(b.project || '');
    if (logSortCol === 'price')    return dir * ((+a.price || 0) - (+b.price || 0));
    if (logSortCol === 'material') return dir * (a.material || '').localeCompare(b.material || '');
    if (logSortCol === 'status')   return dir * (a.status || '').localeCompare(b.status || '');
    if (logSortCol === 'margin') {
      const costA = jobCostForMargin(a);
      const costB = jobCostForMargin(b);
      const revA = orderNetRevenue(a);
      const revB = orderNetRevenue(b);
      const mA = costA > 0 && revA > 0 ? (revA - costA) / revA : -Infinity;
      const mB = costB > 0 && revB > 0 ? (revB - costB) / revB : -Infinity;
      return dir * (mA - mB);
    }
    return 0;
  });
}

function clearLogFilters() {
  logSearchTerm   = '';
  logStatusFilter = '';
  logPayFilter    = '';
  logTagFilter    = '';
  logOperatorFilter = '';
  logClientFilter = '';
  logRangeFilter  = 'all';
  const sr = $('#logSearch');         if (sr)  sr.value  = '';
  const sf = $('#logStatusFilter');   if (sf)  sf.value  = '';
  const pf = $('#logPayFilter');      if (pf)  pf.value  = '';
  const tf = $('#logTagFilter');      if (tf)  tf.value  = '';
  const of = $('#logOperatorFilter'); if (of)  of.value  = '';
  const cf = $('#logClientFilter');   if (cf)  cf.value  = '';
  const rf = $('#logRangeFilter');    if (rf)  rf.value  = 'all';
  renderLogs();
}

/**
 * Warn about deposits erased by the instalment-save defect (#500), and offer to
 * put them back.
 *
 * Before that fix, saving an order that had instalments assigned instPaid over
 * paidAmount — and the plan generator builds schedules with depositAmount:0
 * spanning the full price, so a freshly generated plan had instPaid = 0. A 500
 * deposit became 0, the order moved to 'unpaid', and receivables rose by 500
 * with nothing on screen to say so.
 *
 * The money is recoverable: createOrder writes a separate `depositAmount` the
 * defect never touched. This banner names each affected order with the figure
 * that will be restored. It does not repair silently — paidAmount drives
 * receivables, payment status and the payment webhooks, so the shop sees the
 * change before it happens.
 */
function renderDepositAuditBanner() {
  const el = $('#depositAuditBanner');
  if (!el) return;
  const A = window.KhaytDepositAudit;
  if (!A) { el.innerHTML = ''; return; }
  const hits = A.findErasedDeposits(printLog);
  if (!hits.length) { el.innerHTML = ''; return; }

  const cur = (typeof currencySymbol === 'function') ? currencySymbol() : '';
  const money = (n) => `${(typeof fmtMoney === 'function' ? fmtMoney(n) : Math.round(n))}${cur ? ' ' + cur : ''}`;
  const rows = hits.map((e) => `
    <div class="dep-audit-row">
      <span class="dep-audit-name">${escapeHtml(e.order.project || jobRef(e.order))}</span>
      <span class="dep-audit-gap">${escapeHtml(money(e.currentPaid))}</span>
      <span class="dep-audit-arrow" aria-hidden="true">→</span>
      <span class="dep-audit-fixed">${escapeHtml(money(e.recovered))}</span>
      <button type="button" class="btn small" data-act="dep-restore" data-id="${escapeHtml(e.order.id)}">${escapeHtml(t('dep.restore_btn') || 'Restore')}</button>
    </div>`).join('');

  el.innerHTML = `
    <div class="dep-audit">
      <p class="dep-audit-head">
        <strong>${escapeHtml(t('dep.head') || 'Some deposits were lost by an earlier bug.')}</strong>
        ${escapeHtml((t('dep.body') || 'Saving an order with a payment plan used to erase the deposit recorded against it, so these orders show less paid than they should and their outstanding balance is too high. The original figures were recovered from your data — nothing has been changed yet.')
          + ' ' + (t('dep.total') || 'Unaccounted so far: {n}.').replace('{n}', money(A.totalLost(hits))))}
      </p>
      ${rows}
    </div>`;
}

/**
 * Clients that appear on at least one order, for the log's client filter.
 *
 * Was `clients.filter(c => printLog.some(o => o.clientId === c.id))` — a scan of
 * every order for every client, rebuilt on each render, and renderLogs() has 64
 * call sites. That is O(clients x orders): measured at 15 ms for 2,000 clients
 * over 20k orders and 100 ms at 5,000 over 50k, against 4 ms here. The shape
 * matters more than today's numbers — it degrades quadratically, so it gets
 * worse exactly as a shop's history becomes more valuable.
 *
 * Order is preserved (it drives a dropdown a human reads), and the id set is
 * built once. test/logs-client-filter.test.js pins both the result and the
 * complexity, by counting property reads rather than timing anything.
 */
function clientsWithAnyOrder(clients, printLog) {
  const withOrders = new Set();
  for (const o of (printLog || [])) {
    if (o && o.clientId != null) withOrders.add(o.clientId);
  }
  return (clients || []).filter((c) => c && withOrders.has(c.id));
}

function renderLogs() {
  try { renderUnpricedBanner(); } catch (_) { /* advisory */ }
  renderDepositAuditBanner();
  const tbody = $('#logTable tbody');
  // Repopulate tag filter dropdown with all existing tags
  const tagSel = $('#logTagFilter');
  if (tagSel) {
    const allTags = getAllTags();
    const curTag = tagSel.value;
    tagSel.innerHTML = `<option value="">${escapeHtml(t('tag.all'))}</option>` +
      allTags.map(tg => `<option value="${escapeHtml(tg)}"${tg === curTag ? ' selected' : ''}>${escapeHtml(tg)}</option>`).join('');
  }
  // Client filter dropdown — only show clients that have orders
  const clientSel = $('#logClientFilter');
  if (clientSel) {
    const clientsWithOrders = clientsWithAnyOrder(clients, printLog);
    clientSel.innerHTML = `<option value="">${escapeHtml(t('log.all_clients') || 'All clients')}</option>` +
      clientsWithOrders.map(c => `<option value="${escapeHtml(c.id)}"${c.id === logClientFilter ? ' selected' : ''}>${escapeHtml(localName(c))}</option>`).join('');
  }
  // QW6: Operator filter dropdown
  const operatorSel = $('#logOperatorFilter');
  if (operatorSel) {
    operatorSel.innerHTML = `<option value="">${escapeHtml(t('log.all_operators') || 'All operators')}</option>` +
      operators.map(op => `<option value="${escapeHtml(op.id)}"${op.id === logOperatorFilter ? ' selected' : ''}>${escapeHtml(op.name)}</option>`).join('');
  }
  // QW1: Update sort indicators on headers
  $$('#logTable thead th[data-sort]').forEach(th => {
    const col = th.dataset.sort;
    const arrow = logSortCol === col ? (logSortDir === 'asc' ? ' ▲' : ' ▼') : '';
    th.querySelectorAll('.sort-arrow').forEach(el => el.remove());
    if (arrow) {
      const span = document.createElement('span');
      span.className = 'sort-arrow';
      span.textContent = arrow;
      span.style.cssText = 'font-size:10px;color:var(--primary);';
      th.appendChild(span);
    }
  });
  renderKitStrip();
  const filtered = getFilteredLogs();

  // Reset display limit when any filter or sort criterion changes
  const filterHash = [logSearchTerm, logStatusFilter, logPayFilter, logTagFilter,
    logClientFilter, logOperatorFilter, logRangeFilter, logSortCol, logSortDir].join('\x00');
  if (filterHash !== _lastLogFilterHash) {
    logDisplayLimit = 100;
    _lastLogFilterHash = filterHash;
  }

  if (printLog.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-state">${escapeHtml(t('log.empty'))} <button class="btn small primary" data-act="new-order" style="margin-inline-start:12px;">${escapeHtml(t('common.new_order') || 'New Order')}</button></td></tr>`;
    return;
  }
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-state">${escapeHtml(t('log.empty_search'))} <button type="button" class="btn small ghost" style="margin-inline-start:10px;" data-act="clear-log-filters">${escapeHtml(t('log.clear_filters') || 'Clear filters')}</button></td></tr>`;
    return;
  }
  const page = filtered.slice(0, logDisplayLimit);
  tbody.innerHTML = page.map(log => {
    const ps = payStatus(log);
    const isPaid = ps === 'paid';
    const photoCount = (log.printPhotos || []).length;
    const fileCount  = (log.attachedFiles || []).length;
    const isOverdue = log.dueDate && !KhaytOrderStatus.isFinished(log) && log.status !== 'cancelled' && new Date(log.dueDate + 'T00:00:00') < new Date(new Date().setHours(0,0,0,0));
    const isSel = selectedOrders.has(log.id);
    const logOperator = log.operatorId ? operators.find(o => o.id === log.operatorId) : null;
    const logSplitBadge = log.splitInto && log.splitInto.length > 0 ? `<span class="split-badge">${escapeHtml(t('ord.split_badge', { n: log.splitInto.length }))}</span>` : '';
    const logSubBadge = log.parentOrderId ? `<span class="sub-order-badge">↳ ${escapeHtml(t('ord.sub_order'))} #${escapeHtml(log.parentOrderId)}</span>` : '';
    const kitOf = log.kitId ? (settings.kits || []).find((k) => k.id === log.kitId) : null;
    // Shown even when the definition is gone, so a job never looks unfiled when
    // it is not — matching groupByKit()'s own orphan handling.
    const logKitBadge = log.kitId
      ? `<span class="split-badge" title="${escapeHtml(t('kit.badge_title') || 'Part of a kit')}">${escapeHtml(kitOf ? kitOf.name : (t('kit.orphaned') || 'kit deleted'))}</span>`
      : '';
    // A typed request filed on a customer of its own, which looks like one
    // already in the book: the shop's Link or Keep separate is still owed
    // (renderer/integrations.js openContactSuggestion).
    const suggested = log.contactSuggestion && log.contactSuggestion.clientId && log.contactSuggestion.clientId !== log.clientId
      ? clients.find((c) => c && c.id === log.contactSuggestion.clientId) : null;
    const logSuggestBadge = suggested
      ? ` <button type="button" class="split-badge" data-act="contact-suggest" data-id="${escapeHtml(log.id)}">${escapeHtml(t('intake.looks_like_badge', { name: localName(suggested) }))}</button>`
      : '';
    // Profit margin estimation
    const partsCost = jobCostForMargin(log);
    const netRevenue = orderNetRevenue(log);
    const hasMarginData = partsCost > 0 && netRevenue > 0;
    const marginPct = hasMarginData ? ((netRevenue - partsCost) / netRevenue * 100) : null;
    const marginHtml = marginPct !== null
      ? `<span class="margin-chip is-${marginToneOf(marginPct, settings.minMarginPct)}">${marginPct.toFixed(0)}%</span>`
      : `<span style="color:var(--text-muted);font-size:11px;">—</span>`;
    return `
    <tr${isOverdue ? ' class="row-overdue"' : ''}${isSel ? ' style="background:rgba(91,156,240,0.07);"' : ''}>
      <td style="width:32px;padding:8px 6px;"><input type="checkbox" class="log-sel" data-id="${log.id}" style="width:auto;" ${isSel ? 'checked' : ''}></td>
      <td style="font-family: var(--font-num); font-size: 12px; color: var(--text-dim); white-space:nowrap;">${escapeHtml(formatPrintDate(log.date))}</td>
      <td>
        ${getPriorityLevel(log) !== 'normal' ? priorityBadgeHtml(log) + ' ' : ''}<strong>${escapeHtml(log.project)}</strong>${log.dueDate && !KhaytOrderStatus.isFinished(log) && log.status !== 'cancelled' ? ' ' + formatDueDateBadge(log.dueDate) : ''}${logSplitBadge}${logSubBadge}${logKitBadge}${logSuggestBadge}
        ${logOperator ? `<span class="operator-badge">${escapeHtml(logOperator.name)}</span>` : ''}
        ${(log.tags && log.tags.length > 0) ? `<div style="margin-top:3px;">${renderTagChips(log.tags, true)}</div>` : ''}
        <div style="font-family: var(--font-num); font-size: 11.5px; color: var(--text-muted);">${escapeHtml(jobRef(log))}${photoCount ? ` · ${photoCount}${_lgIco('camera', '📷', 12)}` : ''}${fileCount ? ` · ${fileCount}${_lgIco('clip', '📎', 12)}` : ''}${log.notes ? ` · ${_lgIco('doc', '📝', 12)}` : ''}</div>
      </td>
      <td>
        <span class="badge ${escapeHtml(log.status)}">${escapeHtml(t('queue.' + log.status))}</span>${globalThis.KhaytOrderPayment && KhaytOrderPayment.owedBackOf(log, printLog, { settings, clients }) > 0 ? ` <span class="pav-pill">${escapeHtml(t('log.paid_after_void'))}</span>` : ''}${log.deliveredAt ? ` <span style="font-size:10px; color:var(--st-done-ink);">✓ ${escapeHtml(t('queue.delivered'))}</span>` : ''}
        ${KhaytOrderStatus.isFinished(log) && log.completedAt ? `<div style="font-size:10.5px; color:var(--text-muted); margin-top:2px;">✓ ${escapeHtml(t('ord.completed_at'))}: ${escapeHtml(formatPrintDate(log.completedAt))}</div>` : ''}
        ${log.qcPassedAt ? `<div style="margin-top:2px;"><span class="qc-badge">✓ ${escapeHtml(t('ord.qc_passed'))}</span>${log.qcNotes ? `<span style="font-size:11px;color:var(--text-muted);margin-inline-start:5px;">${escapeHtml(log.qcNotes)}</span>` : ''}</div>` : ''}
        ${(log.milestoneInvoices && log.milestoneInvoices.length > 0) ? `<div style="margin-top:2px;font-size:10.5px;color:var(--primary);">${log.milestoneInvoices.length} ${escapeHtml(t('ord.milestone_invoices'))}</div>` : ''}
        ${(() => {
          // Feature 2: Actual duration badge
          if (log.printingStartedAt && log.completedAt) {
            const ms = new Date(log.completedAt) - new Date(log.printingStartedAt);
            if (ms > 0) {
              const totalMins = Math.round(ms / 60000);
              const h = Math.floor(totalMins / 60), m = totalMins % 60;
              return `<div style="font-size:10.5px; color:var(--primary); margin-top:1px;">${escapeHtml(t('ord.actual_duration', { h, m }))}</div>`;
            }
          }
          return '';
        })()}
        ${(() => {
          // Feature 4: Instalment due badge
          if (!log.instalments) return '';
          const sevenDaysFromNow = todayPlusDays(7);
          const hasDue = log.instalments.some(ins => !ins.paidAt && ins.dueDate && ins.dueDate <= sevenDaysFromNow);
          return hasDue ? `<span style="font-size:10px; background:var(--primary); color:#fff; padding:1px 5px; border-radius:3px; margin-top:2px; display:inline-block;">${escapeHtml(t('ord.inst_badge'))}</span>` : '';
        })()}
      </td>
      <td>${paymentBadge(log)}</td>
      <td style="font-size: 12.5px; color: var(--text-dim);">${escapeHtml(log.material)}</td>
      <td style="color: var(--success); font-weight: 600; font-variant-numeric: tabular-nums; white-space:nowrap;">${fmtOrderPrice(log.price, log)}</td>
      <td style="text-align:center;">${marginHtml}</td>
      <td class="log-actions-td">
        <div class="row-actions-wrap">
          <!-- ── Primary actions (always visible) ── -->
          <button class="btn small primary" data-act="edit-log" data-id="${log.id}" title="${escapeHtml(t('common.edit'))}">${escapeHtml(t('common.edit'))}</button>
          <button class="btn small ${isPaid ? 'success' : 'primary'}" data-act="${isPaid ? 'unpay' : 'pay'}" data-id="${log.id}" title="${escapeHtml(isPaid ? t('pay.mark_unpaid') : t('pay.mark_paid'))}">${isPaid ? '✓' : _lgIco('receipt', '💳')}</button>
          <button class="btn small" data-act="invoice" data-id="${log.id}" title="${escapeHtml(t('inv.print'))}">${escapeHtml(t('inv.print'))}</button>
          <button class="btn small ghost" data-act="inv-pdf" data-id="${log.id}" title="${escapeHtml(t('inv.save_pdf'))}">PDF</button>
          <!-- ⋯ dropdown trigger -->
          <button class="btn small ghost row-more-btn" data-id="${log.id}" title="${escapeHtml(t('common.more') || 'More actions')}" aria-haspopup="true" aria-expanded="false" aria-label="${escapeHtml(t('common.more') || 'More actions')}"><span aria-hidden="true">⋯</span></button>
          <!-- ── Dropdown menu ── -->
          <div class="row-actions-menu" data-for="${log.id}">
            <!-- Documents -->
            <button class="menu-item" data-act="job-page" data-id="${escapeHtml(log.id)}">${escapeHtml(t('jp.open_page'))}</button>
            <div class="menu-label">${escapeHtml(t('menu.documents') || 'Documents')}</div>
            ${typeof payLinkCanSend === 'function' && payLinkCanSend(log) ? `<button class="menu-item" data-act="qpl-send" data-id="${escapeHtml(log.id)}">${escapeHtml(t('qpl.send'))}</button>` : ''}
            <button class="menu-item" data-act="inv-wa"  data-id="${log.id}">${escapeHtml(t('inv.share_whatsapp'))}</button>
            <button class="menu-item" data-act="dn-log"  data-id="${log.id}">${escapeHtml(t('dn.print'))}</button>
            <button class="menu-item pro-only" data-act="cn-log" data-id="${log.id}">↩️ ${escapeHtml(t('cn.title'))}</button>
            <button class="menu-item" data-act="wo-log"  data-id="${log.id}">${escapeHtml(t('wo.title'))}</button>
            ${(log.status === 'pending' || log.status === 'printing') && log.clientId && (+log.price || 0) > 0 ? `<button class="menu-item pro-only" data-act="gen-proforma" data-id="${log.id}">${escapeHtml(t('ord.gen_proforma'))}</button>` : ''}
            <button class="menu-item pro-only" data-act="milestone-invoices" data-id="${log.id}">${escapeHtml(t('ord.milestone_invoices'))}</button>
            ${!log.voidedAt ? `<button class="menu-item pro-only" data-act="void-invoice" data-id="${log.id}">${escapeHtml(t('inv.void_btn'))}</button>` : `<span class="menu-item" style="color:var(--danger);cursor:default;">${escapeHtml(t('inv.already_voided'))}</span>`}
            ${(() => { const cl = log.clientId ? clientById(log.clientId) : null; return cl?.email ? `<button class="menu-item" data-act="${log.status === 'quote' ? 'email-quote' : 'email-invoice'}" data-id="${log.id}">${escapeHtml(t(log.status === 'quote' ? 'ord.email_quote' : 'ord.email_invoice'))}</button>` : ''; })()}
            ${(() => {
              if (typeof zatcaPhase2Ready !== 'function' || !zatcaPhase2Ready()) return '';
              if (log.status !== 'completed' && log.status !== 'delivered') return '';
              if (log.voidedAt) return '';
              const lbl = log.zatcaSubmission?.status === 'accepted' ? (t('zatca2.resubmit') || 'Retry ZATCA') : (t('zatca2.submit') || 'Submit to ZATCA');
              return `<button class="menu-item pro-only" data-act="zatca-submit" data-id="${log.id}">🇸🇦 ${escapeHtml(lbl)}</button>`;
            })()}
            <div class="menu-sep"></div>
            <!-- Tracking & sharing -->
            <div class="menu-label">${escapeHtml(t('menu.tracking') || 'Tracking')}</div>
            <button class="menu-item" data-act="export-status-page"  data-id="${log.id}">${escapeHtml(t('ord.status_page'))}</button>
            <button class="menu-item" data-act="portal-qr"           data-id="${log.id}">${escapeHtml(t('ord.portal_qr_title') || 'Portal QR')}</button>
            <button class="menu-item" data-act="copy-tracking-url"   data-id="${log.id}">${escapeHtml(t('ord.copy_tracking_url') || 'Copy tracking URL')}</button>
            <button class="menu-item" data-act="portal-messages"     data-id="${log.id}">${escapeHtml(t('pm.menu') || 'Portal messages')}</button>
            <button class="menu-item" data-act="ai-reply"            data-id="${log.id}">${escapeHtml(t('ai.reply_menu') || 'Draft message (AI)')}</button>
            ${log.clientId ? `<button class="menu-item" data-act="open-status-page" data-id="${log.id}">${escapeHtml(t('ord.status_page_open'))}</button>` : ''}
            ${log.trackingNumber ? `<button class="menu-item" data-act="share-tracking" data-id="${log.id}">${escapeHtml(t('ship.tracking_share'))}</button>` : ''}
            <div class="menu-sep"></div>
            <!-- Operations -->
            <div class="menu-label">${escapeHtml(t('menu.operations') || 'Operations')}</div>
            <button class="menu-item" data-act="dup-log"       data-id="${log.id}">⊕ ${escapeHtml(t('oe.duplicate'))}</button>
            <button class="menu-item" data-act="log-time"      data-id="${log.id}">${escapeHtml(t('time.log_title') || 'Log time')}</button>
            <button class="menu-item" data-act="order-timeline" data-id="${log.id}">${escapeHtml(t('ord.timeline'))}</button>
            ${(log.parts || []).length > 1 && log.status !== 'split' ? `<button class="menu-item pro-only" data-act="split-order" data-id="${log.id}">${escapeHtml(t('ord.split'))}</button>` : ''}
            ${!KhaytOrderStatus.isFinished(log) && (log.parts || []).length > 1 ? `<button class="menu-item" data-act="partial-delivery" data-id="${log.id}">${escapeHtml(t('ord.partial_delivery'))}</button>` : ''}
            ${!KhaytOrderStatus.isFinished(log) && (log.parts || []).some(p => p.spoolId) ? `<button class="menu-item" data-act="log-spool-switch" data-id="${log.id}">${escapeHtml(t('ord.spool_switch'))}</button>` : ''}
            <button class="menu-item" data-act="change-order" data-simple-pro="jobPage" data-id="${log.id}">${escapeHtml(t('ord.change_order') || 'Change Order')}</button>
            ${!isPaid ? `<button class="menu-item" data-act="pay-remind" data-id="${log.id}">${escapeHtml(t('pay.remind_btn'))}</button>` : ''}
            <div class="menu-sep"></div>
            <!-- Print & labels -->
            <div class="menu-label">${escapeHtml(t('menu.print_label') || 'Print & labels')}</div>
            <button class="menu-item" data-act="reprint-log"   data-id="${log.id}">${escapeHtml(t('oe.reprint'))}</button>
            ${(log.status === 'completed' || log.status === 'delivered') ? `<button class="menu-item" data-act="ship-order" data-id="${log.id}">${escapeHtml(log.shippingStatus ? (t('ship.st.' + log.shippingStatus) || t('ship.manage_title') || 'Shipment') : (t('ship.ship') || 'Ship'))}</button>` : ''}
            ${log.status === 'delivered' ? `<button class="menu-item" data-act="rma-log" data-id="${log.id}">${escapeHtml(t('qc.rma_title') || 'Open RMA')}${log.rma ? ' ✓' : ''}</button>` : ''}
            <button class="menu-item" data-act="print-label"   data-id="${log.id}">${escapeHtml(t('ord.label_btn') || 'Print Label')}</button>
            <button class="menu-item" data-act="packing-slip"  data-id="${log.id}">${escapeHtml(t('ps.title') || 'Packing Slip')}</button>
            ${expenses.some(e => e.orderId === log.id) ? `<button class="menu-item" data-act="linked-expenses" data-id="${log.id}">${escapeHtml(t('exp.linked_expenses'))}</button>` : ''}
            <!-- Quotes (shown only for quote status) -->
            ${log.status === 'quote' ? `<div class="menu-sep"></div><div class="menu-label">${escapeHtml(t('menu.quote') || 'Quote')}</div>` : ''}
            ${log.status === 'quote' ? `<button class="menu-item" data-act="quote-approval-link" data-id="${log.id}">${escapeHtml(t('ord.quote_approval_link'))}</button>` : ''}
            ${log.status === 'quote' && log.clientId ? `<button class="menu-item" data-act="export-quote-approval" data-id="${log.id}">${escapeHtml(t('ord.quote_approval_page'))}</button>` : ''}
            ${log.status === 'quote' ? `<button class="menu-item" data-act="revise-quote" data-id="${log.id}">${escapeHtml(t('ord.revise_quote'))}</button>` : ''}
            ${log.status === 'quote' && (log.quoteRevisions || []).length > 0 ? `<button class="menu-item" data-act="quote-revisions" data-id="${log.id}">${escapeHtml(t('ord.quote_revisions'))} v${log.quoteVersion || 1}</button>` : ''}
            <!-- Engagement -->
            ${KhaytOrderStatus.isFinished(log) ? `<div class="menu-sep"></div><div class="menu-label">${escapeHtml(t('menu.engagement') || 'Engagement')}</div>` : ''}
            ${KhaytOrderStatus.isFinished(log) ? `<button class="menu-item" data-act="gen-survey" data-id="${log.id}">${escapeHtml(t('ord.gen_survey') || 'Generate survey')}</button>` : ''}
            ${KhaytOrderStatus.isFinished(log) && !log.survey?.rating ? `<button class="menu-item" data-act="record-survey" data-id="${log.id}">${escapeHtml(t('ord.record_survey') || 'Record rating')}</button>` : ''}
            ${log.survey?.rating ? `<span class="menu-item" style="cursor:default;">${escapeHtml(t('ord.survey_rating') || 'Rating')}: ${log.survey.rating}/5</span>` : ''}
            <!-- History & admin -->
            <div class="menu-sep"></div>
            <div class="menu-label">${escapeHtml(t('menu.admin') || 'Admin')}</div>
            ${(log.editHistory && log.editHistory.length > 0) ? `<button class="menu-item" data-act="view-edit-history" data-id="${log.id}">${escapeHtml(t('ord.edit_history'))}</button>` : ''}
            <button class="menu-item" data-act="${log.archived ? 'unarchive-log' : 'archive-log'}" data-id="${log.id}">${escapeHtml(log.archived ? (t('ord.unarchive') || 'Unarchive') : (t('ord.archive') || 'Archive'))}</button>
            <button class="menu-item danger" data-act="del-log" data-id="${log.id}">${escapeHtml(t('common.delete'))}</button>
          </div><!-- /.row-actions-menu -->
        </div><!-- /.row-actions-wrap -->
      </td>
    </tr>`;
  }).join('');
  if (filtered.length > logDisplayLimit) {
    tbody.innerHTML += `<tr><td colspan="9" style="text-align:center;padding:12px;">
      <button class="btn small ghost" data-act="load-more-logs">
        ${escapeHtml(t('log.load_more') || 'Load more')} (${filtered.length - logDisplayLimit} ${escapeHtml(t('log.remaining') || 'remaining')})
      </button>
    </td></tr>`;
  }
  updateNotifBadge();
}

/* ============================================================
   Batch order actions (logs tab)
   ============================================================ */
function renderBatchBar() {
  const bar = $('#batchBar');
  if (!bar) return;
  const count = selectedOrders.size;
  if (count === 0) {
    bar.style.display = 'none';
    const selAll = $('#logSelectAll');
    if (selAll) selAll.checked = false;
  } else {
    bar.style.display = 'flex';
    const countEl = $('#batchCount');
    if (countEl) countEl.textContent = t('batch.selected', { n: count });
    const machSel = $('#batchMachineSelect');
    if (machSel) {
      const prev = machSel.value;
      machSel.innerHTML = `<option value="">${escapeHtml(t('batch.assign_machine_ph') || '— Assign machine —')}</option>` +
        activeMachines().map(m => `<option value="${m.id}"${m.id === prev ? ' selected' : ''}>${escapeHtml(m.name)}</option>`).join('');
    }
    // Kits the shop already has, offered rather than retyped.
    //
    // This is the case kits are FOR: three parts filed last week, the fourth
    // printed today. Asking for the name again is asking the shop to reproduce a
    // string from memory, and a near miss does not fail — it quietly mints a
    // second kit and splits the rollup between them.
    //
    // Any kit is offered, not just an unfinished one: a shop that reprints a
    // cracked leg is adding to a kit it already called done.
    const kitSel = $('#batchKitSelect');
    if (kitSel) {
      const prev = kitSel.value;
      const defs = (settings.kits || []).slice()
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
      // Is anything selected already in a kit? Only then is "take it out" a
      // sensible thing to offer.
      const anyFiled = [...selectedOrders].some((id) => {
        const o = printLog.find((x) => x.id === id);
        return !!(o && o.kitId);
      });
      kitSel.innerHTML =
        `<option value="__new">${escapeHtml(t('kit.opt_new') || '— New kit… —')}</option>` +
        defs.map((k) => `<option value="${escapeHtml(k.id)}"${k.id === prev ? ' selected' : ''}>${escapeHtml(k.name)}</option>`).join('') +
        (anyFiled ? `<option value="__none">${escapeHtml(t('kit.opt_remove') || '— Remove from kit —')}</option>` : '');
      if (prev) kitSel.value = prev;
      if (!kitSel.value) kitSel.value = '__new';
    }
  }
}

async function batchExportPDFs() {
  const ids = [...selectedOrders];
  if (ids.length === 0) return;
  for (let i = 0; i < ids.length; i++) {
    toast(t('batch.exporting', { n: i + 1, total: ids.length }), 'info', 1600);
    await exportInvoicePDF(ids[i], { askWhere: false, openAfter: false });
    await new Promise(r => setTimeout(r, 120));
  }
  toast(t('batch.done', { n: ids.length }), 'success');
}

function batchWaSend() {
  const ids = [...selectedOrders];
  if (ids.length === 0) return;
  if (waTemplates.length === 0) { toast(t('wa.no_templates'), 'info'); return; }
  const tplOptions = waTemplates.map((tpl, i) =>
    `<option value="${i}">${escapeHtml(tpl.name)}</option>`).join('');
  const ordersHtml = ids.map(id => {
    const o = printLog.find(x => x.id === id);
    if (!o) return '';
    const client = o.clientId ? clientById(o.clientId) : null;
    const name = client ? (localName(client)) : (o.project || '');
    return `<div style="font-size:12px;color:var(--text-dim);padding:2px 0;">${escapeHtml(jobRef(o))} — ${escapeHtml(name)} — ${fmtOrderPrice(o.price, o)}</div>`;
  }).join('');
  openFormModal({
    title: `${t('batch.wa_all')} (${ids.length})`,
    saveLabel: t('wa.open_btn'),
    bodyHtml: `
      <label>${escapeHtml(t('wa.template'))}</label>
      <select id="batchWaTplSelect">${tplOptions}</select>
      <div style="margin-top:10px; padding:8px 10px; background:var(--surface-2); border-radius:var(--radius-sm); max-height:110px; overflow-y:auto;">${ordersHtml}</div>
      <p style="font-size:11.5px;color:var(--text-muted);margin:8px 0 0;">${escapeHtml(t('batch.wa_hint'))}</p>`,
    async onSave(modal) {
      const tpl = waTemplates[+modal.querySelector('#batchWaTplSelect').value];
      if (!tpl) return true;
      // ONE AT A TIME (Dec 3 review, item 17; Figma 221:151): every chat used to open at once, a
      // tab per job. Now one opens per press, with the message filled in; Khayt sends nothing.
      setTimeout(() => openWaStepper(ids, tpl), 0);
      return true;
    }
  });
}

/** Step through the chosen jobs' WhatsApp chats: Open (one chat), Skip, Stop. */
function openWaStepper(ids, tpl) {
  const jobs = ids.map((id) => printLog.find((o) => o.id === id)).filter(Boolean);
  if (!jobs.length) return;
  const state = jobs.map(() => '');   // '' | 'opened' | 'skipped'
  let at = 0;
  const ov = document.createElement('div');
  ov.className = 'modal-backdrop confirm-modal-overlay';
  ov.id = 'waStepper';
  (document.getElementById('modalMount') || document.body).appendChild(ov);
  const nameOf = (o) => { const c = o.clientId ? clientById(o.clientId) : null; return c ? localName(c) : (o.project || ''); };
  const draw = () => {
    if (at >= jobs.length) {
      const n = state.filter((s) => s === 'opened').length;
      ov.remove();
      toast(t('wa.step_done', { n }), 'success');
      return;
    }
    const o = jobs[at];
    const client = o.clientId ? clientById(o.clientId) : null;
    const msg = fillWaTemplate(tpl.body, o, client);
    const canOpen = !!(client && client.phone);
    ov.innerHTML = `<div class="modal modal-form" role="dialog" aria-modal="true" aria-labelledby="waStepTitle" style="max-width:520px;">
      <div class="modal-header"><h3 id="waStepTitle">${escapeHtml(t('wa.step_title', { i: at + 1, n: jobs.length }))}</h3></div>
      <div class="modal-body">
        <ul class="wa-step-list">${jobs.map((j, i) => `<li class="${i === at ? 'is-now' : ''}"><span aria-hidden="true">${state[i] === 'opened' ? '✓' : (i === at ? '→' : '·')}</span>
          ${escapeHtml(nameOf(j))} <small>${escapeHtml(jobRef(j))}${state[i] ? ' · ' + escapeHtml(t('wa.step_' + state[i])) : ''}</small></li>`).join('')}</ul>
        <div class="wa-step-msg">${escapeHtml(msg)}</div>
        ${canOpen ? '' : `<p class="wa-step-nophone">${escapeHtml(t('wa.step_no_phone'))}</p>`}
      </div>
      <div class="modal-footer"><span style="flex:1"></span>
        <button type="button" class="btn" data-wa="stop">${escapeHtml(t('wa.step_stop'))}</button>
        <button type="button" class="btn" data-wa="skip">${escapeHtml(t('wa.step_skip'))}</button>
        <button type="button" class="btn primary" data-wa="open"${canOpen ? '' : ' disabled'}>${escapeHtml(t('wa.step_open', { name: nameOf(o) }))}</button>
      </div></div>`;
  };
  ov.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wa]');
    if (!b || b.disabled) return;
    const act = b.getAttribute('data-wa');
    if (act === 'stop') { at = jobs.length; draw(); return; }
    if (act === 'skip') { state[at] = 'skipped'; at++; draw(); return; }
    if (act === 'open') {
      b.disabled = true;   // one press, one chat
      const o = jobs[at];
      const client = o.clientId ? clientById(o.clientId) : null;
      try { if (window.hubAPI?.shareWhatsApp) await window.hubAPI.shareWhatsApp({ phone: client?.phone || '', message: fillWaTemplate(tpl.body, o, client), pdfPath: null }); }
      catch (err) { console.warn('[wa stepper]', err); }
      state[at] = 'opened'; at++; draw();
    }
  });
  draw();
}

async function batchMoveStatus() {
  const status = $('#batchStatusSelect')?.value;
  if (!status) { toast(t('batch.move_to_hint'), 'info'); return; }
  const ids = [...selectedOrders];
  if (ids.length === 0) return;
  const label = $('#batchStatusSelect')?.selectedOptions?.[0]?.textContent?.trim() || status;
  const ok = await confirmModal(
    t(ids.length === 1 ? 'batch.move_confirm_one' : 'batch.move_confirm', { n: ids.length, status: label }),
    { danger: status === 'completed' || status === 'on_hold' }
  );
  if (!ok) return;
  // Through the status rules, as a single move goes (renderer/order-flows.js).
  const { moved, skipped } = moveOrdersTo(ids, status);
  renderInventory();
  selectedOrders.clear();
  renderBatchBar();
  renderKanban();
  renderLogs();
  renderDashboard();
  toast(t('batch.moved', { n: moved }), 'success');
  if (skipped) toast(t(skipped === 1 ? 'batch.skipped_one' : 'batch.skipped', { n: skipped }), 'warning', 5000);
}

async function batchAssignMachine() {
  const machineId = $('#batchMachineSelect')?.value;
  if (!machineId) { toast(t('batch.assign_machine_ph') || 'Select a machine first', 'info'); return; }
  const machine = machines.find(m => m.id === machineId);
  const ids = [...selectedOrders];
  if (ids.length === 0) return;
  const ok = await confirmModal(
    `${t('batch.assign_confirm') || 'Assign'} ${ids.length} ${t('batch.orders') || 'order(s)'} → ${machine?.name || machineId}?`,
    { danger: false }
  );
  if (!ok) return;
  const before = [];
  for (const id of ids) {
    const o = printLog.find(x => x.id === id);
    if (!o) continue;
    before.push([o, o.machineId, o.machine]);
    o.machineId = machineId;
    o.machine   = machine?.name || machineId;
  }
  saveAll();
  renderKanban(); renderLogs(); renderDashboard();
  toast(`${ids.length} ${t('batch.orders') || 'order(s)'} ${t('batch.assigned_to') || 'assigned to'} ${machine?.name || machineId}`, 'success', 6000, {
    // Each job back on the machine it had, or on none.
    undo: () => {
      for (const [o, mid, mname] of before) {
        if (mid === undefined) delete o.machineId; else o.machineId = mid;
        if (mname === undefined) delete o.machine; else o.machine = mname;
      }
      saveAll(); renderKanban(); renderLogs(); renderDashboard();
    },
  });
}

/**
 * Put the selected orders into a kit — several printed jobs that are one object.
 *
 * The batch bar is the right home for this: a kit is defined by selecting the
 * jobs that make it up, which is exactly what the checkboxes already do.
 *
 * Kits group ACROSS orders rather than merging them, because actuals live on the
 * order and merging would replace four measured numbers with one. See
 * lib/print-kits.js.
 */
async function batchAddToKit() {
  const ids = [...selectedOrders];
  if (ids.length === 0) return;
  if (!Array.isArray(settings.kits)) settings.kits = [];
  const K = (typeof KhaytPrintKits !== 'undefined') ? KhaytPrintKits : null;
  const picked = $('#batchKitSelect')?.value || '__new';

  // Taking jobs back OUT. Grouping after the fact means grouping the wrong
  // things sometimes, and disbanding the whole kit to correct one job was the
  // only way to do it — which is why anyone would rather leave it wrong.
  if (picked === '__none') {
    let moved = 0;
    for (const id of ids) {
      const o = printLog.find((x) => x.id === id);
      if (o && o.kitId) { delete o.kitId; moved++; }
    }
    if (!moved) return;
    // A name attached to nothing is clutter the shop reads past every time it
    // files something. The jobs are what a kit IS; with none left there is
    // nothing to keep.
    if (K) {
      const dead = new Set(K.emptyKitIds(printLog, settings.kits));
      if (dead.size) settings.kits = settings.kits.filter((k) => !dead.has(String(k.id)));
    }
    selectedOrders.clear();
    saveAll();
    renderBatchBar();
    renderLogs();
    toast(`${moved} ${t('batch.orders') || 'order(s)'} — ${t('kit.opt_remove') || 'removed from kit'}`, 'success');
    return;
  }

  let kit = picked === '__new' ? null : settings.kits.find((k) => String(k.id) === picked);

  // Naming one is only asked for when there is a new one to name. Adding to a
  // kit that already exists is a pick, not a retype — see renderBatchBar.
  if (!kit) {
    const name = prompt(t('kit.name_prompt') || 'Kit name — these jobs are one object',
      printLog.find((o) => o.id === ids[0])?.project || '');
    const clean = String(name || '').trim();
    if (!clean) return;                       // cancelled, or nothing typed

    // A name one edit away from a kit that already exists is far more often a
    // slip than a second kit, and the cost of being wrong is asymmetric: a
    // wrongly-merged job is one click to pull out again, while a silently split
    // rollup looks correct and is never noticed. Asked, never assumed — "Leg L"
    // and "Leg R" are one edit apart and genuinely different.
    const near = K ? K.similarKitNames(clean, settings.kits) : [];
    if (near.length) {
      const useExisting = confirm(
        (t('kit.near_confirm') || 'A kit called "{name}" already exists. Add these jobs to it instead of creating "{typed}"?')
          .replace('{name}', near[0].name).replace('{typed}', clean));
      if (useExisting) kit = settings.kits.find((k) => String(k.id) === near[0].id) || null;
    }
    if (!kit) {
      const resolved = K
        ? K.resolveKitName(clean, settings.kits, () => 'KIT-' + Math.random().toString(36).slice(2, 11))
        : { id: 'KIT-' + Math.random().toString(36).slice(2, 11), name: clean, created: true };
      kit = settings.kits.find((k) => String(k.id) === resolved.id);
      if (!kit) { kit = { id: resolved.id, name: resolved.name }; settings.kits.push(kit); }
    }
  }

  for (const id of ids) {
    const o = printLog.find((x) => x.id === id);
    if (o) o.kitId = kit.id;
  }
  selectedOrders.clear();
  saveAll();
  renderBatchBar();
  renderLogs();
  toast(`${ids.length} ${t('batch.orders') || 'order(s)'} → ${kit.name}`, 'success');
}

/**
 * The kit rollup strip above the log table.
 *
 * Every total is shown with the count of jobs behind it. A build total that
 * silently omits an unmeasured job is the one bug lib/print-kits.js exists to
 * prevent, and hiding the count here would reintroduce it at the last step.
 */
function renderKitStrip() {
  const el = $('#kitStrip');
  if (!el || typeof KhaytPrintKits === 'undefined') return;
  const { kits } = KhaytPrintKits.groupByKit(printLog, settings.kits || []);
  if (!kits.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.style.display = '';
  el.innerHTML = kits.map((k) => {
    const r = k.rollup;
    const acc = k.accuracy;
    // "3 of 4 measured" only when it is not all of them — noise otherwise.
    const partial = r.measuredTime < r.jobs
      ? ` <span style="color:var(--warning);">(${r.measuredTime}/${r.jobs} ${escapeHtml(t('kit.measured') || 'measured')})</span>`
      : '';
    const money = r.mixedCurrency
      ? `<span style="color:var(--warning);">${escapeHtml(t('kit.mixed_currency') || 'mixed currencies')}</span>`
      : `${fmtMoney(r.cost)}`;
    const delta = acc && acc.time !== null
      ? `<span style="color:var(--text-muted);">· ${acc.time > 0 ? '+' : ''}${acc.time}% ${escapeHtml(t('kit.vs_estimate') || 'vs estimate')}</span>`
      : '';
    return `<div class="card" style="padding:8px 11px;margin-bottom:6px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
      <strong>${escapeHtml(k.name)}</strong>
      ${k.orphaned ? `<span style="font-size:11px;color:var(--warning);">${escapeHtml(t('kit.orphaned') || 'kit deleted')}</span>` : ''}
      <span style="font-size:12px;color:var(--text-dim);">${r.jobs} ${escapeHtml(t('kit.jobs') || 'jobs')}${partial}</span>
      <span style="font-size:12px;font-family:var(--font-num);">${r.actualHours} ${escapeHtml(t('common.hours'))} · ${r.actualGrams} g · ${money}</span>
      ${delta}
      <span style="flex:1;"></span>
      <button class="btn ghost small" data-kit-rename="${escapeHtml(k.id)}">${escapeHtml(t('kit.rename') || 'Rename')}</button>
      <button class="btn ghost small" data-kit-clear="${escapeHtml(k.id)}">${escapeHtml(t('kit.disband') || 'Disband')}</button>
    </div>`;
  }).join('');
}

/**
 * Rename a kit.
 *
 * Also ADOPTS an orphan. A kit whose definition was deleted still groups its
 * jobs (groupByKit keeps orphans on purpose), but there was previously no way
 * back — the jobs were stuck in something unnameable. Naming one writes the
 * definition again.
 *
 * Refuses a name another kit already holds rather than merging into it. Merging
 * would move somebody else's jobs on the strength of a typo, and "reuse the kit
 * with this name" is a rule that belongs to ADDING, where the shop has just
 * chosen which jobs are involved.
 */
async function renameKit(kitId) {
  const kits = Array.isArray(settings.kits) ? settings.kits : [];
  const cur = kits.find((k) => k.id === kitId);
  const name = prompt(t('kit.rename_prompt') || 'Kit name', cur ? cur.name : '');
  const clean = String(name || '').trim();
  if (!clean || (cur && clean === cur.name)) return;
  const clash = kits.find((k) => k.id !== kitId
    && String(k.name).trim().toLowerCase() === clean.toLowerCase());
  if (clash) {
    toast((t('kit.name_taken') || 'Another kit is already called {name}').replace('{name}', clash.name), 'error');
    return;
  }
  if (cur) cur.name = clean;
  else settings.kits = kits.concat([{ id: kitId, name: clean }]);   // adopt the orphan
  saveAll();
  renderLogs();
  toast(t('kit.renamed') || 'Kit renamed', 'success');
}

/** Take every job out of a kit and forget the kit. The jobs are untouched. */
async function disbandKit(kitId) {
  const kit = (settings.kits || []).find((k) => k.id === kitId);
  const ok = await confirmModal(
    (t('kit.disband_confirm') || 'Take these jobs out of {name}? The prints themselves are not touched.')
      .replace('{name}', kit?.name || kitId),
    { danger: false },
  );
  if (!ok) return;
  for (const o of printLog) if (o.kitId === kitId) delete o.kitId;
  settings.kits = (settings.kits || []).filter((k) => k.id !== kitId);
  saveAll();
  renderLogs();
  toast(t('kit.disbanded') || 'Kit disbanded', 'success');
}

/**
 * Not business, for many jobs at once — the Mac's markNotBusiness. A job that
 * is a test, a gift or something for the shop itself is left out of revenue
 * and reports (lib/business-scope.js). If every selected job already is, the
 * press takes them back in.
 *
 * Each job moves by lib/order-edit.js applyNonBusiness, as in the job sheet:
 * invoiced jobs coming back in are asked about once for the lot, and the jobs
 * the rule refuses are named with why. One undo, where the rule would take
 * every change back (an invoiced job just counted as business it would not).
 */
async function setNonBusinessFor(ids, on) {
  const E = KhaytOrderEdit;
  const ctx = (businessOk) => ({ settings, clients, businessOk });
  const todo = [], refused = [], periods = [];
  for (const id of ids) {
    const o = printLog.find(x => x.id === id);
    if (!o || (o.nonBusiness === true) === on) continue;
    const why = E.nonBusinessMove(o, ctx(false));
    if (why && why.reason !== 'ask_business') { refused.push([o, why]); continue; }
    if (why) periods.push(why.period);
    todo.push(id);
  }
  if (periods.length && !(await askBackInBusiness(periods, periods.length))) return false;
  // By id, not the records read above: a sync can put new ones in the book while the question is open.
  const move = (list, to, agreed) => list.filter((id) => {
    const o = printLog.find(x => x.id === id);
    return !!o && E.applyNonBusiness(o, to, ctx(agreed)).changed;
  });
  const moved = move(todo, on, true);
  if (moved.length) {
    saveAll();
    renderLogs();
    renderUnpricedBanner();
    const back = moved.every((id) => !E.nonBusinessMove(printLog.find(x => x.id === id), ctx(false)));
    toast(t(on ? 'unpriced.done' : 'js.nb_back_done', { n: moved.length }), 'success', 6000, back ? {
      undo: () => {
        move(moved, !on, false);
        saveAll(); renderLogs(); renderUnpricedBanner();
      },
    } : {});
  }
  if (refused.length) {
    const lines = refused.map(([o, why]) => `${jobRef(o)}${o.project ? ' · ' + o.project : ''}: ${nonBusinessReasonText(why)}`);
    await confirmModal(lines.join('\n\n'), { title: t('js.nb_refused', { n: refused.length }), okText: t('common.close') });
  }
  return true;
}

async function batchNonBusiness() {
  const ids = [...selectedOrders];
  if (!ids.length) return;
  const all = ids.every((id) => (printLog.find(x => x.id === id) || {}).nonBusiness === true);
  if (!(await setNonBusinessFor(ids, !all))) return;
  selectedOrders.clear();
  renderBatchBar();
}

/** "19 finished jobs were charged nothing": finished at price 0 and still
 *  counted as trade, so the P&L carries their cost with no revenue. The shop
 *  decides: priced by mistake (open them) or Not business (one press). */
function renderUnpricedBanner() {
  const el = document.getElementById('unpricedBanner');
  if (!el) return;
  const A = (typeof KhaytAttention !== 'undefined') ? KhaytAttention : null;
  if (!A || typeof A.selectUnpricedFinished !== 'function' || settings.mode === 'enthusiast') { el.innerHTML = ''; return; }
  const { count, ids } = A.selectUnpricedFinished(printLog.filter(o => !o.archived));
  if (!count) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="banner-warn" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 12px;margin-bottom:10px;border:1px solid var(--border);border-radius:var(--radius);background:var(--bg-elev);">
    <span style="flex:1;min-width:200px;">${escapeHtml(t(count === 1 ? 'unpriced.count_one' : 'unpriced.count', { n: count }))}</span>
    <button class="btn small" data-unpriced="show">${escapeHtml(t('unpriced.show'))}</button>
    <button class="btn small ghost" data-unpriced="mark">${escapeHtml(t('unpriced.mark'))}</button>
  </div>`;
  el.querySelector('[data-unpriced="show"]').onclick = () => {
    selectedOrders.clear(); ids.forEach((id) => selectedOrders.add(id));
    renderBatchBar(); renderLogs();
  };
  el.querySelector('[data-unpriced="mark"]').onclick = () => setNonBusinessFor(ids, true);
}

async function batchArchiveOrders() {
  const ids = [...selectedOrders];
  if (ids.length === 0) return;
  const ok = await confirmModal(`Archive ${ids.length} order(s)?`, { danger: false });
  if (!ok) return;
  for (const id of ids) {
    const o = printLog.find(x => x.id === id);
    if (o) o.archived = true;
  }
  selectedOrders.clear();
  saveAll();
  renderBatchBar();
  renderLogs();
  toast(`${ids.length} order(s) archived`, 'success');
}

function exportOrdersCsv() {
  const rows = getFilteredLogs();

  const headers = ['ID', 'Date', 'Client', 'Material', 'Print Time (hrs)', `Price (${currencySymbol()})`, 'Status', 'Payment', 'Paid Amount', 'Due Date', 'Machine', 'Tags', 'Notes'];
  const lines = [
    headers.map(csvEsc).join(','),
    ...rows.map(o => [
      o.id,
      o.date,
      o.project || '',
      o.material || '',
      o.printTime,
      o.price,
      o.status,
      payStatus(o),
      o.paidAmount || 0,
      o.dueDate || '',
      machines.find(m => m.id === o.machineId)?.name || '',
      (o.tags || []).join(', '),
      (o.notes || '').replace(/\n/g, ' ')
    ].map(csvEsc).join(','))
  ];

  downloadBlob(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' }),
    `orders-${localDateStr()}.csv`);
}
  const api = {
    clientsWithAnyOrder,
    // wire-events.js calls this bare when the shop clicks Restore on a deposit
    // the audit no longer finds — the "the banner is stale, redraw it" path.
    // Private to this IIFE, that was a ReferenceError that killed the click
    // handler instead, leaving the stale row on screen. Same class as the cloud
    // login freeze; test/cross-file-wiring.test.js now covers bare calls.
    renderDepositAuditBanner,
    getFilteredLogs,
    clearLogFilters,
    renderLogs,
    renderBatchBar,
    batchExportPDFs,
    batchWaSend,
    openWaStepper,
    batchMoveStatus,
    batchAssignMachine,
    batchArchiveOrders,
    batchNonBusiness,
    renderUnpricedBanner,
    batchAddToKit,
    renderKitStrip,
    disbandKit,
    renameKit,
    exportOrdersCsv,
  };

  Object.assign(global, api);
  global.KhaytLogs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
