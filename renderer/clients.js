/**
 * Clients tab, autocomplete, recurring orders, portal export.
 */
/* C2 PR 2b: the shared line icons (renderer/icons.js), or nothing: never an emoji. Bed Ready
 * does not load this file. */
function _clIco(name, size) {
  const svg = (typeof window !== 'undefined' && window.KhaytIcons) ? window.KhaytIcons.iconHtml(name, size || 15) : '';
  return svg ? html`<span class="pf-ico" aria-hidden="true">${svg}</span>` : '';
}
let clientSearchTerm = '';
let clientSortCol = 'name';   // 'name' | 'orders' | 'revenue' | 'last' | 'outstanding'
let clientSortDir = 'asc';    // 'asc' | 'desc'
let clientDisplayLimit = 50;  // rows shown before "show more"
// "Owes money" (Dec 3 review, item 17; Figma 221:151): only customers with an unpaid balance, by the
// table's own Outstanding figure (orderOwedBase: credit notes off, voided and fully credited jobs 0).
let clientOwesOnly = false;
// The customers ticked for a bulk Tag…; kept across redraws, cleared by Clear.
const selectedClients = new Set();

(function (global) {
/* ============================================================
   Clients
   ============================================================ */

/**
 * Pure comparator for the clients table. Returns a sort fn for the given
 * column/direction. `rowOf(client)` supplies the precomputed display fields
 * { name, orders, revenue, outstanding, last } so it stays O(1) per compare
 * and is unit-testable without DOM/state.
 */
function clientCompare(col, dir, rowOf) {
  const mul = dir === 'desc' ? -1 : 1;
  return (a, b) => {
    const ra = rowOf(a);
    const rb = rowOf(b);
    let d;
    switch (col) {
      case 'orders':      d = (ra.orders || 0) - (rb.orders || 0); break;
      case 'revenue':     d = (ra.revenue || 0) - (rb.revenue || 0); break;
      case 'outstanding': d = (ra.outstanding || 0) - (rb.outstanding || 0); break;
      case 'last':        d = (ra.last || '').localeCompare(rb.last || ''); break;
      case 'name':
      default:            d = (ra.name || '').localeCompare(rb.name || ''); break;
    }
    if (d !== 0) return mul * d;
    // Stable, direction-independent tiebreak on name so equal primary values
    // always read alphabetically regardless of the chosen sort direction.
    return (ra.name || '').localeCompare(rb.name || '');
  };
}

function getClientStats(clientId) {
  const orders = printLog.filter(o => o.clientId === clientId);
  const completed = orders.filter(o => KhaytOrderStatus.isFinished(o));
  const sorted = [...orders].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return {
    count: orders.length,
    completedCount: completed.length,
    revenue: completed.reduce((s, o) => s + orderNetRevenueBase(o), 0),
    lastDate: sorted[0]?.date || null
  };
}

/** The Owes money chip: on or off (the list starts again from its first page). */
function toggleClientOwes(on) {
  clientOwesOnly = typeof on === 'boolean' ? on : !clientOwesOnly;
  clientDisplayLimit = 50;
  renderClients();
}

/** Tick or untick customers; `ids` null with `on` false clears every tick. */
function selectClients(ids, on) {
  if (ids == null && !on) selectedClients.clear();
  for (const id of ids || []) { if (on) selectedClients.add(id); else selectedClients.delete(id); }
  renderClientBulkBar();
}

/** "N selected · Tag… · Clear" over the table, while any customer is ticked. */
function renderClientBulkBar() {
  const bar = document.getElementById('clientBulkBar');
  if (!bar) return;
  for (const id of [...selectedClients]) if (!clients.some((c) => c.id === id)) selectedClients.delete(id);
  bar.hidden = selectedClients.size === 0;
  const n = bar.querySelector('[data-cl-bulk-count]');
  if (n) n.textContent = t('cl.selected_n', { n: selectedClients.size });
}

/**
 * Add a tag to, or take one off, every ticked customer. Tags are `client.tags`, the list campaigns
 * filter on; matched without regard to case, so "VIP" and "vip" are one tag.
 */
function applyClientTag(tag, mode) {
  const name = String(tag || '').trim();
  if (!name) return 0;
  const key = name.toLowerCase();
  let changed = 0;
  for (const c of clients) {
    if (!selectedClients.has(c.id)) continue;
    const tags = Array.isArray(c.tags) ? c.tags.slice() : [];
    const has = tags.some((x) => String(x).toLowerCase() === key);
    if (mode === 'remove') {
      if (!has) continue;
      c.tags = tags.filter((x) => String(x).toLowerCase() !== key);
    } else {
      if (has) continue;
      c.tags = tags.concat([name]);
    }
    changed++;
  }
  return changed;
}

function openClientTagDialog() {
  if (!selectedClients.size) return;
  openFormModal({
    title: t('cl.tag_title', { n: selectedClients.size }),
    saveLabel: t('common.save'),
    bodyHtml: `
      <label for="clTagName">${escapeHtml(t('cl.tag_name'))}</label>
      <input type="text" id="clTagName" maxlength="40" autocomplete="off">
      <div class="row gap8" style="margin-top:10px;">
        <label><input type="radio" name="clTagMode" value="add" checked> ${escapeHtml(t('cl.tag_add'))}</label>
        <label><input type="radio" name="clTagMode" value="remove"> ${escapeHtml(t('cl.tag_remove'))}</label>
      </div>`,
    onSave(modal) {
      const tag = modal.querySelector('#clTagName').value;
      if (!String(tag).trim()) { toast(t('cl.tag_empty'), 'warning'); return false; }
      const mode = modal.querySelector('input[name="clTagMode"]:checked')?.value || 'add';
      const n = applyClientTag(tag, mode);
      if (n) saveAll();
      renderClients();
      toast(t(mode === 'remove' ? 'cl.tag_removed' : 'cl.tag_added', { n, tag: String(tag).trim() }), 'success');
      return true;
    },
  });
}

function renderClients() {
  const tbody = $('#clientsTable tbody');
  const term = (clientSearchTerm || '').toLowerCase().trim();
  let filtered = clients;
  if (term) {
    filtered = clients.filter(c =>
      (c.id || '').toLowerCase().includes(term) ||
      (c.nameEn || '').toLowerCase().includes(term) ||
      (c.nameAr || '').toLowerCase().includes(term) ||
      (c.phone || '').toLowerCase().includes(term) ||
      (c.email || '').toLowerCase().includes(term)
    );
  }
  if (clients.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">${escapeHtml(t('cl.empty'))}</td></tr>`;
    return;
  }
  // Precompute all per-client aggregates in a single O(n) pass to avoid O(n²) scans
  const clientStatsMap = new Map();
  const clientSurveyMap = new Map();  // clientId -> { sum, count }
  const clientBalanceMap = new Map(); // clientId -> outstanding balance
  for (const o of printLog) {
    if (!o.clientId) continue;
    // Stats (count, revenue, lastDate)
    let s = clientStatsMap.get(o.clientId);
    if (!s) { s = { count: 0, completedCount: 0, revenue: 0, lastDate: null }; clientStatsMap.set(o.clientId, s); }
    s.count++;
    if (KhaytOrderStatus.isFinished(o)) { s.completedCount++; s.revenue += orderNetRevenueBase(o); }
    if (!s.lastDate || o.date > s.lastDate) s.lastDate = o.date;
    // Survey ratings
    if (o.survey?.rating) {
      let sv = clientSurveyMap.get(o.clientId);
      if (!sv) { sv = { sum: 0, count: 0 }; clientSurveyMap.set(o.clientId, sv); }
      sv.sum += o.survey.rating; sv.count++;
    }
    // Outstanding balance (unpaid non-quote orders)
    if (o.status !== 'quote' && payStatus(o) !== 'paid') {
      const outstanding = orderOwedBase(o);
      if (outstanding > 0) clientBalanceMap.set(o.clientId, (clientBalanceMap.get(o.clientId) || 0) + outstanding);
    }
  }
  // Owes money: the chip says how many, whatever the search; the filter narrows the list.
  const owingCount = clients.reduce((n, c) => n + ((clientBalanceMap.get(c.id) || 0) > 0 ? 1 : 0), 0);
  const chip = document.getElementById('clientOwesChip');
  if (chip) {
    chip.textContent = t('cl.owes_chip', { n: owingCount });
    chip.classList.toggle('is-on', clientOwesOnly);
    chip.setAttribute('aria-pressed', String(clientOwesOnly));
  }
  if (clientOwesOnly) filtered = filtered.filter((c) => (clientBalanceMap.get(c.id) || 0) > 0);
  renderClientBulkBar();
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">${escapeHtml(t(clientOwesOnly && !term ? 'cl.owes_none' : 'cl.empty_search'))}</td></tr>`;
    return;
  }
  // Precompute loyalty tiers in one pass (getClientTier itself iterates printLog)
  const clientTierMap = new Map();
  if (settings.loyaltyEnabled) {
    const tiers = (settings.loyaltyTiers || []).filter(tier => tier.name);
    if (tiers.length > 0) {
      const tierSpend  = new Map(); // clientId -> { completedCount, totalSpend }
      for (const o of printLog) {
        if (!o.clientId || !KhaytOrderStatus.isFinished(o)) continue;
        let ts = tierSpend.get(o.clientId);
        if (!ts) { ts = { completedCount: 0, totalSpend: 0 }; tierSpend.set(o.clientId, ts); }
        ts.completedCount++; ts.totalSpend += orderNetRevenueBase(o);
      }
      for (const [cid, { completedCount, totalSpend }] of tierSpend) {
        const eligible = tiers.filter(tier =>
          (!tier.minOrders || completedCount >= +tier.minOrders) &&
          (!tier.minSpend  || totalSpend     >= +tier.minSpend)
        );
        if (eligible.length > 0) {
          clientTierMap.set(cid, eligible.sort((a, b) => {
            const d = (+b.minOrders || 0) - (+a.minOrders || 0);
            return d !== 0 ? d : (+b.minSpend || 0) - (+a.minSpend || 0);
          })[0]);
        }
      }
    }
  }


  // Sortable columns — mirror the orders-log pattern. rowOf maps a client to the
  // comparable display fields using the precomputed O(n) aggregates above.
  const rowOf = (c) => {
    const s = clientStatsMap.get(c.id);
    return {
      name: localName(c) || '',
      orders: s ? s.count : 0,
      revenue: s ? s.revenue : 0,
      outstanding: clientBalanceMap.get(c.id) || 0,
      last: (s && s.lastDate) || '',
    };
  };
  filtered = [...filtered].sort(clientCompare(clientSortCol, clientSortDir, rowOf));

  // Reflect sort state in the header arrows
  const thead = document.querySelector('#clientsTable thead');
  if (thead) {
    thead.querySelectorAll('th[data-sort]').forEach(th => {
      th.querySelectorAll('.sort-arrow').forEach(el => el.remove());
      if (th.dataset.sort === clientSortCol) {
        const span = document.createElement('span');
        span.className = 'sort-arrow';
        span.textContent = clientSortDir === 'asc' ? ' ▲' : ' ▼';
        span.style.cssText = 'font-size:var(--fs-eyebrow, 10px);color:var(--primary);';
        th.appendChild(span);
      }
    });
  }

  // Display cap with a "show more" footer to keep large client lists snappy
  const totalRows = filtered.length;
  const page = filtered.slice(0, clientDisplayLimit);
  const moreRow = totalRows > clientDisplayLimit
    ? html`<tr><td colspan="8" style="text-align:center;padding:12px;">
         <button class="btn small ghost" data-act="cl-show-more">${t('cl.show_more', { n: totalRows - clientDisplayLimit })}</button>
       </td></tr>`
    : '';

  const ordersOf = clientOrdersIndex();   // once for the list, not a scan of the book per row
  tbody.innerHTML = html`${page.map(c => {
    const stats = clientStatsMap.get(c.id) || { count: 0, completedCount: 0, revenue: 0, lastDate: null };
    const displayName = localName(c);
    // The shop's other content language — see altLocalName(). The pair this
    // replaced was blank for any shop not writing English and Arabic.
    const altName     = altLocalName(c);
    const balance = clientBalanceMap.get(c.id) || 0;
    const isOverLimit = (c.creditLimit > 0) && (balance > c.creditLimit);
    // Feature 8 (new 8-pack): Loyalty tier badge
    const tier = clientTierMap.get(c.id) || null;
    const tierHtml = tier ? html`<span class="loyalty-tier-badge tier-${tier.name.toLowerCase().replace(/\s+/g,'')}">${tier.name}</span>` : '';
    const loyaltyPts = clientLoyaltyAvailable(c.id, ordersOf);
    const loyaltyHtml = loyaltyPts > 0 ? html`<span class="loyalty-tier-badge" title="${t('loyalty.points') || 'Loyalty points'}">${_clIco('star', 11)}${loyaltyPts}</span>` : '';
    // Survey rating from completed orders (pre-computed above)
    const sv = clientSurveyMap.get(c.id);
    const avgRating = sv ? sv.sum / sv.count : null;
    const clientOrdersWithSurveyCount = sv ? sv.count : 0;
    const ratingBadge = avgRating !== null
      ? html`<span style="font-size:var(--fs-eyebrow, 10px);color:#f59e0b;margin-inline-start:5px;white-space:nowrap;" title="${clientOrdersWithSurveyCount} ${t('an.survey_responses') || 'survey response(s)'}">${_clIco('star', 11)}${avgRating.toFixed(1)}</span>`
      : '';
    // Through the shared list, because an unrecognised source used to reach
    // `t('cl.source_' + c.source)` and print its own key — a customer imported
    // from the intake form carries `online`, and no locale had that key, so the
    // badge read "cl.source_online" beside their name.
    const badgeSource = KhaytClientSources.normalize(c.source);
    const sourceBadge = badgeSource !== KhaytClientSources.DEFAULT_SOURCE
      ? html`<span class="source-badge source-${badgeSource}">${t('cl.source_' + badgeSource)}</span>`
      : '';
    return html`
      <tr>
        <td class="cl-sel"><input type="checkbox" data-cl-sel="${c.id}" aria-label="${t('cl.select_one', { name: displayName || c.id })}"${selectedClients.has(c.id) ? ' checked' : ''}></td>
        <td>
          <div style="display:flex; align-items:center; gap:10px;">
            <span class="avatar">${initials(displayName)}</span>
            <div>
              <strong>${displayName || '—'}</strong>${ratingBadge}${sourceBadge}
              ${c.recurring?.enabled ? html`<span class="rec-badge">${t('rec.badge.' + (c.recurring.interval || 'monthly'))}</span>` : ''}
              ${c.currency && c.currency !== (settings.currency || 'SAR') ? html`<span class="currency-badge">${c.currency}</span>` : ''}
              ${(c.addresses && c.addresses.length > 0) ? html`<span style="font-size:var(--fs-eyebrow, 10px); color:var(--primary); margin-inline-start:4px;">📍 ${c.addresses.length}</span>` : ''}
              ${isOverLimit ? html`<span class="machine-jobs-badge" style="background:var(--danger);color:#fff;font-size:var(--fs-eyebrow, 10px);">⚠ ${t('cl.over_limit')}</span>` : ''}
              ${tierHtml}
              ${loyaltyHtml}
              ${altName ? html`<div style="font-size:var(--fs-meta, 11.5px); color:var(--text-muted);">${altName}</div>` : ''}
            </div>
          </div>
        </td>
        <td style="font-variant-numeric: tabular-nums;"><bdi dir="ltr">${c.phone || '—'}</bdi></td>
        <td style="font-variant-numeric: tabular-nums;">${stats.count}</td>
        <td style="font-variant-numeric: tabular-nums; color: var(--success);">${fmtPrice(stats.revenue)}</td>
        <td style="font-variant-numeric: tabular-nums; color: var(--text-dim);">${stats.lastDate || t('cl.never_ordered')}</td>
        <td style="font-variant-numeric:tabular-nums;text-align:end;color:${balance > 0 ? 'var(--st-unpaid-ink)' : 'var(--text-muted)'};">${balance > 0 ? fmtPrice(balance) : '—'}</td>
        <td>
          <button class="btn small" data-act="cl-history" data-id="${c.id}">${t('cl.history')}</button>
          <button class="btn small success" data-act="cl-quote" data-id="${c.id}">${t('cl.quote')}</button>
          <button class="btn small" data-act="cl-intake-form" data-id="${c.id}" title="${t('cl.intake_form')}" aria-label="${t('cl.intake_form')}">${_clIco('clipboard')}</button>
          <button class="btn small" data-act="cl-note" data-id="${c.id}" title="${t('cl.add_note')}" aria-label="${t('cl.add_note')}">${_clIco('message')}</button>
          <button class="btn small" data-act="cl-edit" data-id="${c.id}">${t('common.edit')}</button>
          <button class="btn small" data-act="cl-export-data" data-id="${c.id}" title="${t('priv.export_data') || "Export this customer's data"}" aria-label="${t('priv.export_data') || "Export this customer's data"}">${_clIco('download')}</button>
          <button class="btn danger small" data-act="cl-del" data-id="${c.id}">${t('common.delete')}</button>
        </td>
      </tr>`;
  })}${moreRow}`;
}

function quoteForClient(clientId) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return;
  currentClientId = c.id;
  const display = localName(c);
  $('#clientInput').value = display;
  switchTab('calculator-tab');
  if (typeof updateGrandTotal === 'function') updateGrandTotal();
}

/* Feature 6: Client job intake form (PDF/HTML export) */
async function generateIntakeForm(clientId) {
  const client = clientId ? clients.find(c => c.id === clientId) : null;
  const shopName  = shopField('biz') || 'Khayt';
  const shopPhone = settings.phone || '';
  const shopEmail = settings.email || '';
  const clientName = client ? localName(client) : '';
  const dateStr = new Date().toLocaleDateString(localeTag(), { year: 'numeric', month: 'long', day: 'numeric' });
  const accentColor = safeCssColor(settings.invAccentColor, '#5E2E14');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(shopName)} — ${escapeHtml(t('cl.intake_title'))}</title>
<style>
  body { font-family: Arial, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 24px; color: #222; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid ${accentColor}; padding-bottom: 16px; margin-bottom: 24px; }
  .shop-name { font-size: 22px; font-weight: 700; color: ${accentColor}; }
  .shop-contact { font-size: 12px; color: #555; text-align: end; }
  h1 { font-size: 20px; color: ${accentColor}; margin-bottom: 20px; }
  .field { margin-bottom: 18px; }
  label { display: block; font-weight: 600; font-size: 13px; margin-bottom: 6px; color: #333; }
  .field-line { border-bottom: 1px solid #999; height: 28px; }
  .checkbox-row { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
  .checkbox-row input { width: 16px; height: 16px; }
  .signature-area { display: flex; gap: 40px; margin-top: 32px; border-top: 1px solid #ccc; padding-top: 20px; }
  .sig-block { flex: 1; }
  .sig-block .sig-line { border-bottom: 1px solid #555; height: 40px; margin-bottom: 6px; }
  .sig-block label { font-size: 12px; color: #666; }
  .footer { margin-top: 32px; font-size: 11px; color: #888; text-align: center; border-top: 1px solid #eee; padding-top: 12px; }
  @media print { body { margin: 20px; } }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="shop-name">${escapeHtml(shopName)}</div>
      ${shopPhone ? `<div style="font-size:12px; color:#555;">${escapeHtml(shopPhone)}</div>` : ''}
    </div>
    <div class="shop-contact">
      ${shopEmail ? `<div>${escapeHtml(shopEmail)}</div>` : ''}
      <div>${dateStr}</div>
    </div>
  </div>

  <h1>${escapeHtml(t('cl.intake_title'))}</h1>

  <div class="field">
    <label>${escapeHtml(t('cl.name'))}</label>
    <div class="field-line">${escapeHtml(clientName)}</div>
  </div>
  <div class="field">
    <label>${escapeHtml(t('cl.phone'))} / ${escapeHtml(t('cl.email'))}</label>
    <div class="field-line"></div>
  </div>
  <div class="field">
    <label>${escapeHtml(t('cl.intake_project'))}</label>
    <div class="field-line"></div>
    <div class="field-line" style="margin-top:8px;"></div>
  </div>
  <div class="field">
    <label>${escapeHtml(t('cl.intake_qty'))}</label>
    <div class="field-line"></div>
  </div>
  <div class="field">
    <label>Material preference</label>
    <div class="field-line"></div>
  </div>
  <div class="field">
    <label>Color preference</label>
    <div class="field-line"></div>
  </div>
  <div class="field">
    <label>${escapeHtml(t('cl.intake_deadline'))}</label>
    <div class="field-line"></div>
  </div>
  <div class="field">
    <label>${escapeHtml(t('cl.intake_requirements'))}</label>
    <div class="field-line"></div>
    <div class="field-line" style="margin-top:8px;"></div>
  </div>
  <div class="field">
    <label>File delivery method</label>
    <div class="checkbox-row"><input type="checkbox"> Email</div>
    <div class="checkbox-row"><input type="checkbox"> WeTransfer</div>
    <div class="checkbox-row"><input type="checkbox"> USB</div>
  </div>
  <div class="checkbox-row" style="margin-top:12px;">
    <input type="checkbox">
    <label style="font-weight:400; font-size:13px;">I approve minor design adjustments if needed</label>
  </div>

  <div class="signature-area">
    <div class="sig-block">
      <div class="sig-line"></div>
      <label>Client Signature &amp; Date</label>
    </div>
    <div class="sig-block">
      <div class="sig-line"></div>
      <label>Studio Representative</label>
    </div>
  </div>

  <div class="footer">${escapeHtml(shopName)} · ${escapeHtml(shopField('addr') || '')}</div>
</body>
</html>`;

  if (window.hubAPI?.saveHtml) {
    await window.hubAPI.saveHtml(html, 'intake-form.html');
    toast(t('cl.intake_saved'), 'success');
  }
}

function openClientHistory(clientId) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return;
  const displayName = localName(c);
  const orders = printLog.filter(o => o.clientId === clientId)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const { revenue: totalRev, count: completedCount } = getClientStats(clientId);
  const totalOrders = orders.length;
  const avgOrder = completedCount > 0 ? totalRev / completedCount : 0;

  const statusCls = { pending:'pending', printing:'printing', post:'post', completed:'completed' };

  const rowsHtml = orders.length === 0
    ? `<p style="color:var(--text-muted); font-size:var(--fs-body, 13px); margin:12px 0 0;">${escapeHtml(t('cl.history_empty'))}</p>`
    : `<div class="table-wrap" style="margin-top:14px;">
        <table>
          <thead><tr>
            <th data-i18n="common.date">${escapeHtml(t('common.date'))}</th>
            <th>${escapeHtml(t('log.client'))}</th>
            <th>${escapeHtml(t('common.status'))}</th>
            <th>${escapeHtml(t('log.price'))}</th>
            <th>${escapeHtml(t('log.pay_status'))}</th>
          </tr></thead>
          <tbody>
            ${orders.map(o => `
              <tr>
                <td style="font-size:var(--fs-meta, 12px); color:var(--text-dim); white-space:nowrap;">${escapeHtml(o.date)}</td>
                <td><strong>${escapeHtml(o.project || jobRef(o))}</strong><div style="font-size:var(--fs-eyebrow, 11px); color:var(--text-muted);">${escapeHtml(jobRef(o))}</div></td>
                <td><span class="badge ${escapeHtml(o.status)}">${escapeHtml(t('queue.' + o.status))}</span></td>
                <td style="font-weight:600; color:var(--success); font-variant-numeric:tabular-nums; white-space:nowrap;">${fmtJobPrice(o)}</td>
                <td>${paymentBadge(o)}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;

  openFormModal({
    title:     `${displayName} — ${t('cl.history')}`,
    saveLabel: t('cl.quote'),
    sizeLg:    true,
    bodyHtml:  `
      <div class="cl-hist-stats">
        <div class="cl-hist-stat">
          <div class="v">${totalOrders}</div>
          <div class="l">${escapeHtml(t('cl.hist_orders'))}</div>
        </div>
        <div class="cl-hist-stat">
          <div class="v">${fmtMoney(totalRev)}</div>
          <div class="l">${escapeHtml(t('cl.hist_revenue'))} ${escapeHtml(currencySymbol())}</div>
        </div>
        <div class="cl-hist-stat">
          <div class="v">${isFinite(avgOrder) && avgOrder > 0 ? fmtMoney(avgOrder) : '—'}</div>
          <div class="l">${escapeHtml(t('cl.hist_avg'))} ${escapeHtml(currencySymbol())}</div>
        </div>
      </div>
      ${rowsHtml}
      <div style="margin-top:16px; padding-top:14px; border-top:1px solid var(--border-soft); display:flex; gap:8px; flex-wrap:wrap;">
        <button class="btn small primary" id="btnPrintStatement">${escapeHtml(t('cl.print_statement'))}</button>
        <button class="btn small ghost" id="btnExportClientInvoices">${escapeHtml(t('cl.export_all_invoices'))}</button>
        <button class="btn small ghost" id="btnExportClientPortal">${escapeHtml(t('cl.portal_export'))}</button>
      </div>`,
    onMount(modal) {
      modal.querySelector('#btnPrintStatement')?.addEventListener('click', () => {
        generateClientStatement(clientId);
      });
      modal.querySelector('#btnExportClientInvoices')?.addEventListener('click', () => {
        exportClientInvoices(clientId);
      });
      modal.querySelector('#btnExportClientPortal')?.addEventListener('click', () => {
        exportClientPortal(clientId);
      });
    },
    onSave() { quoteForClient(clientId); return true; }
  });
}


/* ============================================================
   PDPL / data-subject rights — export (access & portability) and
   erasure with an explicit order-handling choice.
   See docs/KHAYT-3.0-PRIVACY-COMPLIANCE-SPEC.md.
   ============================================================ */

/** Right of access / portability: everything Khayt holds about one customer, as JSON. */
async function exportClientData(clientId) {
  const P = (typeof KhaytPrivacy !== 'undefined') ? KhaytPrivacy : null;
  if (!P) { toast(t('priv.unavailable') || 'Privacy tools unavailable', 'error'); return; }
  const client = clients.find(c => c.id === clientId);
  if (!client) return;
  const payload = P.buildClientDataExport(clientId, { clients, printLog, waitingList, waitingListHistory, giftCards, loyaltyLedger });
  const name = (localName(client) || client.id).replace(/[^\w؀-ۿ -]/g, '').trim() || client.id;
  const fname = `khayt-customer-data-${name}-${localDateStr()}.json`;
  const json = JSON.stringify(payload, null, 2);
  try {
    if (window.hubAPI?.saveTextFile) {
      const r = await window.hubAPI.saveTextFile({
        content: json,
        defaultName: fname,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (r && r.canceled) return;
      if (r && r.ok === false) throw new Error(r.error || 'save failed');
    } else {
      const blob = new Blob([json], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = fname; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    toast(t('priv.exported', { n: payload.counts.orders }) || `Exported customer data (${payload.counts.orders} orders)`, 'success');
  } catch (e) {
    toast(String(e.message || e), 'error');
  }
}

async function deleteClient(clientId) {
  const P = (typeof KhaytPrivacy !== 'undefined') ? KhaytPrivacy : null;
  const client = clients.find(c => c.id === clientId);
  // Show what erasure will touch, and let the owner choose whether order records survive.
  const plan = P ? P.planClientErasure(clientId, { clients, printLog, waitingList, waitingListHistory, giftCards, loyaltyLedger }, 'full') : null;
  let fullErase = false;
  // What a FULL erase would take down from Khayt Cloud, said before it is chosen.
  const fullTakedowns = printLog.filter(o => o && o.clientId === clientId && o.cloudPublished && o.trackingToken).length;
  // Gift cards and loyalty rows count too: a customer with only those still
  // has something a full erase would take, and must be offered it.
  const hasCards = giftCards.some(g => g && g.issuedTo === clientId);
  const hasLedger = loyaltyLedger.some(r => r && r.clientId === clientId);
  if (P && plan && (plan.counts.orders || plan.counts.intake || plan.counts.communications || hasCards || hasLedger)) {
    const choice = await new Promise((resolve) => {
      openFormModal({
        title: t('priv.erase_title') || 'Delete customer',
        sizeLg: false,
        saveLabel: t('common.delete'),
        bodyHtml: `
          <p style="font-size:var(--fs-body, 13px);color:var(--text-dim);margin-bottom:12px;">${escapeHtml(
            t('priv.erase_summary', { orders: plan.counts.orders, intake: plan.counts.intake, comms: plan.counts.communications })
            || `This customer has ${plan.counts.orders} order(s), ${plan.counts.intake} intake submission(s) and ${plan.counts.communications} logged communication(s).`)}</p>
          ${plan.counts.keptNames ? `<p style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin:-4px 0 12px;">${escapeHtml(t('priv.erase_keeps_invoiced', { n: plan.counts.keptNames }))}</p>` : ''}
          ${fullTakedowns ? `<p style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin:-4px 0 12px;">${escapeHtml(t('priv.erase_takes_down', { n: fullTakedowns }))}</p>` : ''}
          ${plan.counts.keptCards ? `<p style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin:-4px 0 12px;">${escapeHtml(t(plan.counts.keptCards === 1 ? 'priv.erase_keeps_cards_one' : 'priv.erase_keeps_cards', { n: plan.counts.keptCards }))}</p>` : ''}
          <label style="display:flex;align-items:flex-start;gap:8px;font-weight:400;cursor:pointer;margin-bottom:8px;">
            <input type="radio" name="eraseMode" value="unlink" checked style="width:auto;margin-top:3px;">
            <span><b>${escapeHtml(t('priv.mode_unlink') || 'Unlink (recommended)')}</b><br>
            <span style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('priv.mode_unlink_hint') || 'Delete the customer record but keep the orders for your financial / ZATCA records.')}</span></span>
          </label>
          <label style="display:flex;align-items:flex-start;gap:8px;font-weight:400;cursor:pointer;">
            <input type="radio" name="eraseMode" value="full" style="width:auto;margin-top:3px;">
            <span><b>${escapeHtml(t('priv.mode_full') || 'Full erase')}</b><br>
            <span style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('priv.mode_full_hint') || 'Also blank the customer name on their unbilled orders and purge their intake submissions and communication log. Orders with an invoice or a payment keep the name.')}</span></span>
          </label>`,
        onSave(modal) {
          resolve(modal.querySelector('input[name="eraseMode"]:checked')?.value === 'full');
          return true;
        },
      });
      // Cancel/close resolves as "no erase" via the modal teardown.
      setTimeout(() => {
        const mount = document.getElementById('modalMount');
        const obs = new MutationObserver(() => { if (!mount.querySelector('.modal')) { obs.disconnect(); resolve(null); } });
        obs.observe(mount, { childList: true, subtree: true });
      }, 0);
    });
    if (choice === null) return;   // cancelled
    fullErase = choice === true;
  } else {
    const ok = await confirmModal(t('ce.delete_q'), { danger: true });
    if (!ok) return;
  }

  const idx = clients.findIndex(c => c.id === clientId);
  const removed = idx >= 0 ? clients[idx] : null;
  // Their jobs that say no currency are read in THEIRS: gone, a 100 USD job read as 100 of the shop's.
  // Written on each first, while the customer is still here to ask.
  if (removed && typeof KhaytOrderMoney !== 'undefined' && clientCurrency(clientId) !== (settings.currency || 'SAR')) {
    KhaytOrderMoney.pinCurrenciesOf(printLog, clientId, { clients, settings });
  }
  clients = clients.filter(c => c.id !== clientId);
  // Null-out orders that reference the deleted client (tracked so undo can relink)
  const unlinked = [];
  const priorNames = new Map();
  // Only the jobs the plan says may lose the name: an invoiced or paid job keeps
  // its buyer (lib/privacy.js mustKeepBuyer). No plan, no blanking.
  const blank = new Set(fullErase && plan ? plan.blankNameOrderIds || [] : []);
  // Marked, so a job that keeps the name is never matched BY that name to
  // another customer who happens to share it (the Mac's Customer.swift).
  const erasedAt = new Date().toISOString();
  let takedowns = 0;
  const priorCodes = new Map();
  for (const o of printLog) {
    if (o.clientId === clientId) {
      unlinked.push(o);
      o.clientId = null;
      o.clientErasedAt = erasedAt;
      if (blank.has(o.id)) { priorNames.set(o.id, o.client); o.client = ''; }
      // A full erase takes the customer's tracking pages down from Khayt Cloud,
      // invoiced and paid jobs included (/privacy §10). Marked in THIS write, so
      // the job is never republished; the mark comes off only once the cloud
      // has said yes (runPortalTakedowns). The Mac's applyCustomerErase.
      if (fullErase && o.cloudPublished && o.trackingToken) {
        o.cloudPublished = false;
        o.portalTakedownPending = true;
        takedowns += 1;
      }
      // The link they had opens nothing again, and another computer's copy never brings it back
      // (lib/sync.js keepCode). One whose page is still coming down gets its new code after that.
      else if (fullErase && !o.portalTakedownPending && typeof replaceTrackingToken === 'function') {
        priorCodes.set(o, o.trackingToken);
        replaceTrackingToken(o);
      }
    }
  }
  // Full erase: the holder comes off a SPENT gift card, and the link off the
  // customer's loyalty-ledger rows. A card with a balance keeps its name — it is
  // money the shop owes (lib/privacy.js planClientErasure).
  // An open "looks like" that names this customer goes with it (its madeAs
  // holds the requester's contact): lib/privacy.js clearSuggestionOrderIds.
  const priorSuggestions = [];
  const clearIds = new Set((plan && plan.clearSuggestionOrderIds) || []);
  for (const o of printLog) {
    if (o && clearIds.has(o.id) && o.contactSuggestion) { priorSuggestions.push([o, o.contactSuggestion]); delete o.contactSuggestion; }
  }
  const priorCards = [], priorLedger = [];
  if (fullErase && plan) {
    const spent = new Set(plan.unlinkGiftCardIds || []);
    for (const g of giftCards) {
      if (!g || !spent.has(g.id)) continue;
      priorCards.push([g, g.issuedTo, g.issuedToName]);
      g.issuedTo = null; g.issuedToName = '';
    }
    if (plan.unlinkLoyaltyLedger) {
      for (const r of loyaltyLedger) {
        if (r && r.clientId === clientId) { priorLedger.push(r); r.clientId = ''; }
      }
    }
  }
  // Full erase additionally purges the subject's self-submitted intake rows.
  let removedIntake = [], removedHistory = [];
  if (fullErase && P) {
    const plan2 = P.planClientErasure(clientId, { clients: removed ? [removed] : [], printLog, waitingList, waitingListHistory }, 'full');
    const ids = new Set(plan2.purgeIntakeIds), hids = new Set(plan2.purgeIntakeHistoryIds);
    removedIntake = waitingList.filter(r => ids.has(r.id));
    removedHistory = waitingListHistory.filter(r => hids.has(r.id));
    waitingList = waitingList.filter(r => !ids.has(r.id));
    waitingListHistory = waitingListHistory.filter(r => !hids.has(r.id));
  }
  saveAll();   // cloud-on: this re-push propagates the erasure to the server copy
  renderClients();
  // The storefront's customer copy (renderer/customer-records.js) follows now, not in ten minutes.
  if (typeof customersChangedOnCloud === 'function') customersChangedOnCloud();
  if (fullErase) forgetNameOnTakedowns(clientId);
  if (takedowns) runPortalTakedowns();
  toast(fullErase ? (t('priv.erased_full') || 'Customer fully erased') : t('ce.deleted'), 'success', 5000, removed ? {
    undo: () => {
      clients.splice(Math.min(Math.max(idx, 0), clients.length), 0, removed);
      for (const o of unlinked) {
        o.clientId = clientId;
        delete o.clientErasedAt;
        if (priorCodes.get(o)) { replaceTrackingToken(o); o.trackingToken = priorCodes.get(o); }   // the customer's own link again, dated now
        if (priorNames.has(o.id)) o.client = priorNames.get(o.id);
      }
      for (const [g, to, name] of priorCards) { g.issuedTo = to; g.issuedToName = name; }
      for (const r of priorLedger) r.clientId = clientId;
      for (const [o, sug] of priorSuggestions) o.contactSuggestion = sug;
      // Tracking pages are NOT put back: a page may already be gone, and one
      // still pending is finished off. The owner can publish again once it is.
      if (removedIntake.length) waitingList = waitingList.concat(removedIntake);
      if (removedHistory.length) waitingListHistory = waitingListHistory.concat(removedHistory);
      saveAll();
      renderClients();
      if (typeof customersChangedOnCloud === 'function') customersChangedOnCloud();
    },
  } : {});
}

/**
 * Take down the tracking pages a full erase marked (portalTakedownPending).
 *
 * Best effort and one at a time: a failure leaves that job marked, and it is
 * tried again at launch and every ten minutes (app-boot.js). The mark comes
 * off only after the cloud answers yes. It is read back off the job as it is
 * NOW, because a sync can replace printLog while a request is out.
 */
let _portalTakedownsRunning = false;
let _portalTakedownsAgain = false;
const _takenNow = new Set();   // pages of jobs deleted since this start
/** The cloud took nothing down: the page belongs to another account (a branch begun as a copy, a shop moved to a new one). */
const pageOfAnotherShop = (r) => !!(r && r.ok && r.removed === false && r.reason === 'other-shop');
/** Said with the page's own address: the customer may be erased, and only this names the page. */
function sayPageElsewhere(token, name) {
  const text = t('cloud.portal_other_shop', { page: '\u2068' + KhaytPortalOwner.portalUrl((settings.cloud || {}).url, token) + '\u2069' });
  toast(text, 'warning', 0, { sticky: true });
  if (typeof logActivity === 'function') logActivity('portal', text, name || '');
}
/** It stays marked and is not asked for again while this computer is signed in to this shop: only the other account can
 *  take it down. → true when a job was marked. */
function keptOnline(shop, d) {
  if (d.gone) {
    const e = takedownList(shop).find((x) => x.token === d.token);
    if (!e) return false;
    // Not asked for as this shop again; `tried` holds the other shops it was asked for as (askAsThisShop).
    setTakedowns(shop, takedownList(shop).map((x) => (x.token === d.token ? { ...x, elsewhere: true, tried: undefined } : x)));
    sayPageElsewhere(d.token, e.id);
    return typeof logActivity === 'function';
  }
  const cur = printLog.find((o) => o && o.id === d.id);
  if (!cur || cur.trackingToken !== d.token || !cur.portalTakedownPending) return false;
  cur.portalTakedownElsewhere = shop;
  // Under the other account this book, and the job with it, may not be here: the list is.
  setTakedowns(shop, takedownList(shop).filter((x) => x.token !== d.token).concat({ token: d.token, elsewhere: true }));
  sayPageElsewhere(d.token, cur.id);
  return true;
}
/** Is this job's page one the cloud has already said that about, for the account signed in here? */
const pageKnownElsewhere = (o) => !!(o && o.portalTakedownElsewhere && o.portalTakedownElsewhere === takedownShop(settings.cloud));
/**
 * PAGES ANOTHER SHOP'S LIST COULD NOT TAKE DOWN, asked for as the shop signed in to now: it may be the one they belong to.
 * Once per shop, after its book was seen, and never a page a job of this book still shows its customer. What isn't this
 * shop's changes nothing and says nothing.
 */
async function askAsThisShop(c, shop) {
  const at = String(c.url) + '|';
  for (const other of Object.keys(takedownsAll())) {
    if (other === shop || !other.startsWith(at)) continue;
    for (const e of takedownList(other)) {
      const tried = Array.isArray(e.tried) ? e.tried : [];
      if (e.elsewhere !== true || tried.includes(shop) || printLog.some((o) => o && o.trackingToken === e.token && o.cloudPublished === true)) continue;
      const r = await window.hubAPI.cloudUnpublish({ url: c.url, shopId: c.shopId, token: c.token, pubToken: e.token }).catch(() => null);
      if (!r || !r.ok || typeof r.removed !== 'boolean') continue;
      const now = (to) => setTakedowns(other, takedownList(other).map((x) => (x.token === e.token ? to(x) : x)));
      if (pageOfAnotherShop(r)) { now((x) => ({ ...x, tried: tried.concat(shop) })); continue; }
      heldAsItWentDown(e.token, r.held, e);
      // Down. Its own shop hears that at its next sign-in, and a job there may be published again.
      now((x) => ({ token: x.token }));
    }
  }
}
async function runPortalTakedowns() {
  if (_portalTakedownsRunning) { _portalTakedownsAgain = true; return; }
  const c = settings.cloud || {};
  if (!(c.enabled && c.shopId && c.url) || !window.hubAPI?.cloudUnpublish) return;
  const shop = takedownShop(c);
  // The job is in the book again with its page (a restored backup): that page is wanted.
  for (const { token } of takedownList(shop)) if (printLog.some((o) => o && o.trackingToken === token && o.cloudPublished === true)) forgetTakedown(shop, token);
  /* LEFT FROM AN EARLIER START: ONLY ONCE THE CLOUD'S BOOK HAS BEEN SEEN. The delete may have been undone on
   * another computer since, and the page published again. Until then this book cannot know, and the page of a
   * job deleted here while signed out is still the page of a job every other device has. */
  const seen = typeof KhaytCloudSync !== 'undefined' && KhaytCloudSync.hasPulled();
  const listed = takedownList(shop).filter((e) => e.elsewhere !== true && (seen || _takenNow.has(e.token))).map((e) => e.token);
  const jobs = printLog.filter(o => o && o.portalTakedownPending && o.trackingToken && (o.portalTakedownElsewhere !== shop || listed.includes(o.trackingToken)))
    .map(o => ({ id: o.id, token: o.trackingToken }));
  const due = listed.filter((token) => !jobs.some((j) => j.token === token)).map((token) => ({ gone: true, token })).concat(jobs);
  const others = seen && Object.keys(takedownsAll()).some((k) => k !== shop);
  if (!due.length && !others) return;
  _portalTakedownsRunning = true;
  _portalTakedownsAgain = false;
  let cleared = 0;
  try {
    for (const d of due) {
      const r = await window.hubAPI.cloudUnpublish({ url: c.url, shopId: c.shopId, token: c.token, pubToken: d.token }).catch(() => null);
      if (!r || !r.ok) continue;
      if (pageOfAnotherShop(r)) { if (keptOnline(shop, d)) cleared += 1; continue; }
      // The entry as it is now: an erase may have taken the name off it while the request was out.
      heldAsItWentDown(d.token, r.held, d.gone ? takedownList(shop).find((e) => e.token === d.token) : null);
      if (d.gone) { forgetTakedown(shop, d.token); continue; }
      const cur = printLog.find(o => o && o.id === d.id);
      if (cur && cur.trackingToken === d.token && cur.portalTakedownPending) {
        delete cur.portalTakedownPending;
        delete cur.portalTakedownElsewhere;
        if (cur.clientErasedAt) replaceTrackingToken(cur);
        forgetTakedown(shop, d.token);
        cleared += 1;
      }
    }
    if (others) await askAsThisShop(c, shop);
    if (cleared) saveAll();
  } finally {
    _portalTakedownsRunning = false;
  }
  if (_portalTakedownsAgain) await runPortalTakedowns();   // one deleted, or undone, while these were out
}

/* ── THE PAGE OF A JOB THAT WAS DELETED ────────────────────────────────────
 *
 * A delete took the job and left the customer's page up: they could still open the quote and approve
 * it, and nothing here knew it any more. The Mac takes the page down; so does this now, on the computer
 * the job was deleted on. The job is gone, so what is still to come down is kept as a list on this
 * computer, per cloud shop, and runPortalTakedowns goes on trying until the cloud says yes. An entry is
 * { token, id, name, quote, clientId, seen } so that an answer found as the page goes can name the job;
 * `seen` holds the keys of the payments the job had. `elsewhere: true`: the cloud said the page is another shop's;
 * `tried`: the shops it was then asked for as.
 */
const TAKEDOWN_KEY = 'khayt.portalTakedown.v1';
const takedownShop = (c) => String((c && c.url) || '') + '|' + String((c && c.shopId) || '');
/** All shops' lists. Unreadable or unwritable storage: this window's own copy. */
let _takedowns = null;
function takedownsAll() {
  if (_takedowns) return _takedowns;
  let v = null;
  try { v = JSON.parse(localStorage.getItem(TAKEDOWN_KEY) || 'null'); } catch { /* none kept */ }
  _takedowns = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return _takedowns;
}
const takedownList = (shop) => {
  const all = takedownsAll();
  return Object.prototype.hasOwnProperty.call(all, shop) && Array.isArray(all[shop])
    ? all[shop].map((x) => (typeof x === 'string' ? { token: x } : x)).filter((x) => x && typeof x.token === 'string' && x.token) : [];   // a bare token: no released version wrote one
};
function setTakedowns(shop, entries) {
  const all = takedownsAll();
  if (entries.length) all[shop] = entries; else delete all[shop];
  try { localStorage.setItem(TAKEDOWN_KEY, JSON.stringify(all)); } catch { /* kept in this window only */ }
}
const forgetTakedown = (shop, token) => setTakedowns(shop, takedownList(shop).filter((x) => x.token !== token));

/** Has this job a page a customer can open? */
const hasPortalPage = (o) => !!(o && o.trackingToken && (o.cloudPublished === true || o.portalTakedownPending === true));

/** Jobs that were just deleted: their pages come down, now or when the cloud can be reached. */
function takeDownDeletedPages(orders, moved) {
  const pages = (orders || []).filter(hasPortalPage).map((o) => ({
    token: String(o.trackingToken), id: String(o.id), name: String(o.project || ''), quote: o.status === 'quote',
    clientId: o.clientId ? String(o.clientId) : '',
    ...(moved ? { moved: true } : {}),
    seen: (Array.isArray(o.portalPayments) ? o.portalPayments : []).map((p) => p && p.key).filter((k) => typeof k === 'string'),
  }));
  if (!pages.length) return 0;
  const shop = takedownShop(settings.cloud);
  const now = new Map(takedownList(shop).concat(pages).map((e) => [e.token, e]));
  setTakedowns(shop, [...now.values()]);
  for (const p of pages) _takenNow.add(p.token);
  runPortalTakedowns();
  return pages.length;
}

/**
 * A pull just brought deletions made on another computer. That computer took the page down, but this one may
 * have sent it again before it heard of the delete. `before`: the jobs as they were here. Only a page THIS
 * computer sent last, of a job the book says was deleted; a job whose page another job carries on (an undone
 * delete, back under a new id) is that job's own.
 */
function takeDownSyncedDeletes(before) {
  const self = typeof knownComputer === 'function' ? knownComputer() : undefined;
  if (!self || typeof KhaytPortalRefresh === 'undefined') return 0;
  const ids = new Set(), tokens = new Set();
  for (const o of printLog) if (o) { ids.add(String(o.id)); if (o.trackingToken) tokens.add(String(o.trackingToken)); }
  const deleted = new Set(tombstones.filter((x) => x && x.collection === 'printLog').map((x) => String(x.id)));
  return takeDownDeletedPages((before || []).filter((o) => hasPortalPage(o) && !ids.has(String(o.id)) && deleted.has(String(o.id))
    && !tokens.has(String(o.trackingToken)) && (KhaytPortalRefresh.pageBy(o) || {}).id === self));
}

/**
 * ONE JOB HAD TWO CODES, and a pull settled it (lib/sync.js keepCode, `codes`): the page under the code that went
 * is nobody's now. The computer that published it takes it down; what the customer did there is the job's still.
 */
function takeDownLostCodes(codes) {
  const self = typeof knownComputer === 'function' ? knownComputer() : undefined;
  if (!self || typeof KhaytPortalRefresh === 'undefined') return 0;
  return takeDownDeletedPages((codes || []).map((x) => x && x.lost).filter((o) => hasPortalPage(o)
    && !printLog.some((j) => j && j.trackingToken === o.trackingToken) && (KhaytPortalRefresh.pageBy(o) || {}).id === self), true);
}

/** A customer fully erased: their name leaves the entries, their pages still come down. */
function forgetNameOnTakedowns(clientId) {
  for (const shop of Object.keys(takedownsAll())) {
    const list = takedownList(shop);
    if (list.some((e) => e.clientId === clientId && e.name)) setTakedowns(shop, list.map((e) => (e.clientId === clientId ? { ...e, name: '' } : e)));
  }
}

/** "Reset all data": what is left is the page's own token, without a name or a job. It still comes down if this computer
 *  signs in to that shop again; nobody else knows it has to. */
function forgetNamesOnTakedowns() {
  for (const shop of Object.keys(takedownsAll())) setTakedowns(shop, takedownList(shop).map((e) => ({ token: e.token, elsewhere: e.elsewhere, tried: e.tried })));
  // A delete the reset took with it may never have reached the shop: its page waits for the shop's book, like one from an
  // earlier start. A job that is still there keeps its page.
  _takenNow.clear();
}

/**
 * WHAT THE CUSTOMER HAD DONE ON A PAGE THAT CAME DOWN (`held`, lib/cloud-client.js unpublishPortal): the cloud
 * tells it once and forgets it. A job still in the book takes it in as any answer; one whose customer was erased
 * takes the payment alone. For a job that is gone, a payment or an approval nobody here had seen is said, and
 * written in the activity log, where it stays. `entry`: the job as it was deleted.
 */
function heldAsItWentDown(token, held, entry) {
  if (!held || typeof held !== 'object' || typeof KhaytPortalOwner === 'undefined') return;
  // `moved`: the job is here under another code (takeDownLostCodes).
  const job = printLog.find((o) => o && (o.trackingToken === token || (!!entry && entry.moved === true && String(o.id) === entry.id)));
  if (job) {
    const erased = !!job.clientErasedAt;
    const item = erased ? { token, payment: held.payment || null } : { ...held, token };
    applyPortalResponse(job, [item], token, { quiet: true, mayMove: !erased && (typeof operatorCan !== 'function' || operatorCan('orders', 'edit')) });
    return;
  }
  const e = entry || {};
  const pay = held.payment || {}, act = held.action || {};
  let key = '';
  if (pay.status === 'paid' && !(Array.isArray(e.seen) ? e.seen : []).includes(KhaytPortalOwner.paymentKey(token, pay))) key = 'oe.deleted_was_paid';
  // The look before the delete may have told about this approval already (answersBeforeDelete).
  else if (e.quote === true && act.type === 'approve' && !(typeof _answersSaid !== 'undefined' && _answersSaid.has(`${token}|${act.at || ''}`))) key = 'oe.deleted_was_approved';
  if (!key) return;
  // The customer may have left the book since, by an erase here or on another computer.
  const named = e.name && (!e.clientId || clients.some((c) => c && c.id === e.clientId));
  const text = t(key, { name: '\u2068' + (named ? e.name : (e.id || '—')) + '\u2069' });
  if (typeof logActivity === 'function') { logActivity('portal', text, e.id); saveAll(); }
  toast(text, 'warning', 0, { sticky: true });
}

/** A publish the cloud has just taken, for a job deleted while it was out: that put the page back up. */
function takeDownIfDeleted(order) {
  if (!order || printLog.some((o) => o && o.id === order.id)) return false;
  return takeDownDeletedPages([Object.assign({}, order, { cloudPublished: true })]) > 0;
}

/**
 * Undo of a delete (lib/record-delete.js `deleted`): the jobs as they come back, UNPUBLISHED, as the Mac's
 * `unpublished`. A page still coming down is marked on the job itself, which keeps it from being published
 * again until it has. → how many had a page.
 */
function unpublishRestored(deleted) {
  const shop = takedownShop(settings.cloud);
  let n = 0;
  for (const d of deleted || []) {
    const o = d && d.order;
    if (!hasPortalPage(o)) continue;
    n += 1;
    o.cloudPublished = false;
    const token = String(o.trackingToken);
    const e = takedownList(shop).find((x) => x.token === token);
    if (e) { o.portalTakedownPending = true; if (e.elsewhere === true) o.portalTakedownElsewhere = shop; forgetTakedown(shop, token); }
  }
  return n;
}
/** After the undone delete is saved: what is still to come down goes on, and the shop is told in one line. */
function saidUnpublished(n) {
  if (!n) return;
  runPortalTakedowns();
  toast(t('oe.restored_unpublished'), 'info', 7000);
}

/**
 * A price-list or address row worth keeping: an object with any non-empty
 * value besides its id (a price above 0 counts). Tolerant of missing keys and
 * of fields a newer app added, so a row is never dropped or a save thrown
 * because of its shape.
 */
function clientRowHasText(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  return Object.keys(row).some((k) => {
    if (k === 'id') return false;
    const v = row[k];
    if (typeof v === 'string') return v.trim() !== '';
    if (typeof v === 'number') return v > 0;
    return false;
  });
}

function openClientEditor(clientId = null) {
  const existing = clientId ? clients.find(c => c.id === clientId) : null;
  // A deep copy: the address book, price list and recurring schedule are
  // edited in place while the editor is open, and a shallow copy shared them
  // with the book — Cancel after deleting an address still lost it, and the
  // next save anywhere wrote that to disk.
  const draft = existing
    ? structuredClone(existing)
    : { id: uid('CLI'), nameEn: '', nameAr: '', phone: '', email: '', cr: '', vat: '', notes: '', defaultDiscount: 0, createdAt: localDateStr() };
  if (!draft.priceList) draft.priceList = [];
  // Simple (SIMPLE_MAP customers, S4 card 6): the five fields a small shop
  // fills. Everything else on the record is kept as it is.
  if (settings.mode === 'simple' && window.KhaytSimpleForms) {
    openClientEditorSimple(existing, draft);
    return;
  }
  const rec = draft.recurring || { enabled: false, interval: 'monthly', nextDue: '' };

  const intervalOptions = ['weekly','biweekly','monthly','quarterly']
    .map(v => `<option value="${v}" ${rec.interval === v ? 'selected' : ''}>${escapeHtml(t('rec.interval.' + v))}</option>`)
    .join('');

  const bodyHtml = `
    <div class="inline-pair">
      <div>
        <label>${escapeHtml(t('ce.name_en'))}</label>
        <input type="text" data-f="nameEn" placeholder="${escapeHtml(t('ce.name_en_ph'))}" value="${escapeHtml(draft.nameEn || '')}">
      </div>
      <div>
        <label>${escapeHtml(t('ce.name_ar'))}</label>
        <input type="text" data-f="nameAr" dir="rtl" placeholder="${escapeHtml(t('ce.name_ar_ph'))}" value="${escapeHtml(draft.nameAr || '')}">
      </div>
    </div>
    <div class="inline-pair">
      <div>
        <label>${escapeHtml(t('ce.phone'))}</label>
        <input type="tel" data-f="phone" placeholder="+966 5x xxx xxxx" value="${escapeHtml(draft.phone || '')}">
      </div>
      <div>
        <label>${escapeHtml(t('ce.email'))}</label>
        <input type="email" data-f="email" value="${escapeHtml(draft.email || '')}">
      </div>
    </div>
    <div class="inline-pair">
      <div>
        <label>${escapeHtml(t('ce.cr'))}</label>
        <input type="text" data-f="cr" value="${escapeHtml(draft.cr || '')}">
      </div>
      <div>
        <label>${escapeHtml(t('ce.vat'))}</label>
        <input type="text" data-f="vat" maxlength="15" value="${escapeHtml(draft.vat || '')}">
      </div>
    </div>
    <label>${escapeHtml(t('ce.notes'))}</label>
    <input type="text" data-f="notes" placeholder="${escapeHtml(t('ce.notes_ph'))}" value="${escapeHtml(draft.notes || '')}">

    <label style="margin-top:10px;">${escapeHtml(t('cl.source'))}</label>
    <select data-f="source">
      ${(() => {
        // `online` is stamped by the intake import and is not a thing a shop
        // picks, so it is not offered — EXCEPT to a customer who already has
        // it. A select with no matching option shows its first one, so hiding
        // it outright would quietly re-label an intake customer as Instagram
        // the next time anyone opened their card and pressed save.
        const current = KhaytClientSources.normalize(draft.source);
        const choices = KhaytClientSources.SOURCES
          .filter(s => s !== 'online' || current === 'online');
        return choices.map(s =>
          `<option value="${s}" ${current === s ? 'selected' : ''}>${escapeHtml(t('cl.source_' + s))}</option>`
        ).join('');
      })()}
    </select>

    <div style="margin-top:14px; display:flex; align-items:center; gap:12px;">
      <div style="flex:1;">
        <label style="margin-top:0;">${escapeHtml(t('ce.default_discount'))} (%)</label>
        <input type="number" data-f="defaultDiscount" min="0" max="100" step="1" value="${draft.defaultDiscount || 0}" placeholder="0">
      </div>
      <div style="flex:2; padding-top:20px; font-size:var(--fs-meta, 12px); color:var(--text-muted);">${escapeHtml(t('ce.default_discount_hint'))}</div>
    </div>

    <div style="margin-top:14px; display:flex; align-items:center; gap:12px;">
      <div style="flex:1;">
        <label style="margin-top:0;" for="cePaymentTerms">${escapeHtml(t('ce.payment_terms_days'))}</label>
        <input type="number" id="cePaymentTerms" min="0" max="365" step="1" list="cePaymentTermsPresets" value="${KhaytPaymentTerms.termsDays(draft)}" placeholder="0">
        <datalist id="cePaymentTermsPresets">${KhaytPaymentTerms.PRESETS.map(n => `<option value="${n}"></option>`).join('')}</datalist>
      </div>
      <div style="flex:2; padding-top:20px; font-size:var(--fs-meta, 12px); color:var(--text-muted);">${escapeHtml(t('ce.payment_terms_hint'))}</div>
    </div>

    <div style="margin-top:14px;">
      <label style="margin-top:0;">${escapeHtml(t('ce.currency'))}</label>
      <select id="ceCurrency">
        <option value="">${escapeHtml(t('common.default') !== 'common.default' ? t('common.default') : 'Default')} (${escapeHtml(settings.currency || 'SAR')})</option>
        ${Object.entries(CURRENCIES).map(([code, c]) => `<option value="${code}"${draft.currency === code ? ' selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
      </select>
      <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:3px 0 0;">${escapeHtml(t('ce.currency_hint'))}</p>
    </div>

    <div style="margin-top:14px; display:flex; align-items:center; gap:12px;">
      <div style="flex:1;">
        <label style="margin-top:0;">${escapeHtml(t('ce.credit_limit'))} (${currencySymbol()})</label>
        <input type="number" id="ceCreditLimit" min="0" step="1" value="${draft.creditLimit || 0}" placeholder="0">
      </div>
      <div style="flex:2; padding-top:20px; font-size:var(--fs-meta, 12px); color:var(--text-muted);">${escapeHtml(t('ce.credit_limit_hint'))}</div>
    </div>

    <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-soft);">
      <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
        <label style="margin:0; flex:1; font-size:var(--fs-meta, 12.5px); font-weight:600;">${escapeHtml(t('ce.price_list'))}</label>
        <button class="btn ghost small" id="cePlAdd" type="button">${escapeHtml(t('ce.pl_add'))}</button>
      </div>
      <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:0 0 8px;">${escapeHtml(t('ce.price_list_hint'))}</p>
      <div id="cePriceListWrap"></div>
    </div>

    <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-soft);">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:0;">
        <input type="checkbox" id="recEnabled" style="width:auto;margin:0;" ${rec.enabled ? 'checked' : ''}>
        <span>${escapeHtml(t('rec.enable'))}</span>
      </label>
      <div id="recFields" style="${rec.enabled ? '' : 'display:none;'} margin-top:10px;">
        <div class="inline-pair">
          <div>
            <label>${escapeHtml(t('rec.interval'))}</label>
            <select id="recInterval">${intervalOptions}</select>
          </div>
          <div>
            <label>${escapeHtml(t('rec.next_due'))}</label>
            <input type="date" id="recNextDue" value="${escapeHtml(rec.nextDue || '')}">
          </div>
        </div>
        <div class="inline-pair" style="margin-top:8px;">
          <div>
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="recPaused" style="width:auto;margin:0;" ${rec.paused ? 'checked' : ''}>
              <span>${escapeHtml(t('rec.paused') || 'Paused')}</span>
            </label>
          </div>
          <div>
            <label>${escapeHtml(t('rec.end_date') || 'Stop after (optional)')}</label>
            <input type="date" id="recEndDate" value="${escapeHtml(rec.endDate || '')}">
          </div>
        </div>
        <button type="button" id="recSkip" class="btn ghost small" style="margin-top:8px;">${escapeHtml(t('rec.skip_next') || 'Skip next cycle')}</button>
        <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:6px 0 0;">${escapeHtml(t('rec.hint'))}</p>
      </div>
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:12px;">
        <input type="checkbox" id="ceMarketingOptOut" style="width:auto;margin:0;" ${draft.marketingOptOut ? 'checked' : ''}>
        <span>${escapeHtml(t('camp.opt_out') || 'Exclude from marketing campaigns')}</span>
      </label>
      ${(() => {
        // Consent to ORDER UPDATES on WhatsApp (whatsappOptIn, lib/whatsapp-
        // message.js optedIn): the shop's WhatsApp Business account sends a
        // job's received/ready/shipped/delivered template only to a customer
        // ticked here. The Mac's CustomerSheet writes the same { at, how }; the
        // date it was first given stays when only "how" changes.
        const o = KhaytWhatsappMessage.optedIn(draft) ? draft.whatsappOptIn : null;
        const how = (o && o.how) || 'asked';
        const HOW = KhaytWhatsappMessage.OPT_IN_HOW;
        const hows = HOW.includes(how) ? HOW : [...HOW, how];
        return `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;">
            <input type="checkbox" id="ceWabUpdates" style="width:auto;margin:0;" ${o ? 'checked' : ''}>
            <span>${escapeHtml(t('cu.opt_in'))}</span>
          </label>
          <select id="ceWabUpdatesHow" style="width:auto;font-size:var(--fs-meta, 12px);${o ? '' : 'display:none;'}">
            ${hows.map((h) => `<option value="${escapeHtml(h)}" ${h === how ? 'selected' : ''}>${escapeHtml(HOW.includes(h) ? t('ce.wab_how_' + h) : h)}</option>`).join('')}
          </select>
          ${o ? `<span style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);">${escapeHtml(t('ce.wab_since', { day: localDateStr(new Date(o.at)) }))}</span>` : ''}
        </div>`;
      })()}
      ${(() => {
        // Consent to OFFERS on WhatsApp, kept apart from consent to order
        // updates (whatsappOptIn): the shop's WhatsApp Business account sends a
        // campaign only to a customer ticked here. The date it was first given
        // stays when only "how" changes.
        const o = KhaytCampaigns.whatsappOffersOptedIn(draft) ? draft.whatsappMarketingOptIn : null;
        const how = (o && o.how) || 'asked';
        const hows = KhaytCampaigns.OFFERS_HOW.includes(how) ? KhaytCampaigns.OFFERS_HOW : [...KhaytCampaigns.OFFERS_HOW, how];
        return `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;">
            <input type="checkbox" id="ceWabOffers" style="width:auto;margin:0;" ${o ? 'checked' : ''}>
            <span>${escapeHtml(t('ce.wab_offers'))}</span>
          </label>
          <select id="ceWabOffersHow" style="width:auto;font-size:var(--fs-meta, 12px);${o ? '' : 'display:none;'}">
            ${hows.map((h) => `<option value="${escapeHtml(h)}" ${h === how ? 'selected' : ''}>${escapeHtml(KhaytCampaigns.OFFERS_HOW.includes(h) ? t('ce.wab_how_' + h) : h)}</option>`).join('')}
          </select>
          ${o ? `<span style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);">${escapeHtml(t('ce.wab_since', { day: localDateStr(new Date(o.at)) }))}</span>` : ''}
        </div>`;
      })()}
    </div>

    <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-soft);">
      <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
        <label style="margin:0; flex:1; font-size:var(--fs-meta, 12.5px); font-weight:600;">${escapeHtml(t('ce.address_book'))}</label>
        <button class="btn ghost small" id="ceAddrAdd" type="button">${escapeHtml(t('ce.addr_add'))}</button>
      </div>
      <div id="ceAddressBookWrap"></div>
    </div>

    <div id="clientHistorySection" style="margin-top:16px; padding-top:14px; border-top:1px solid var(--border-soft);">
    </div>

    <div style="margin-top:16px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <div style="display:flex; align-items:center; gap:8px; margin-bottom:8px;">
        <label style="margin:0; flex:1; font-size:var(--fs-meta, 12.5px); font-weight:600;">${escapeHtml(t('ce.comm_log'))}</label>
      </div>
      <div style="display:flex; gap:6px; margin-bottom:8px;">
        <select id="ceCommType" style="min-width:90px; font-size:var(--fs-meta, 12px);">
          <option value="call">${escapeHtml(t('ce.comm_call'))}</option>
          <option value="email">${escapeHtml(t('ce.comm_email'))}</option>
          <option value="whatsapp">${escapeHtml(t('ce.comm_wa'))}</option>
          <option value="meeting">${escapeHtml(t('ce.comm_meeting'))}</option>
          <option value="note">${escapeHtml(t('ce.comm_note'))}</option>
        </select>
        <input type="text" id="ceCommNote" placeholder="${escapeHtml(t('ce.comm_note_ph'))}" style="flex:1; font-size:var(--fs-meta, 12px);">
        <button type="button" id="ceCommAdd" class="btn small primary">${escapeHtml(t('common.add'))}</button>
      </div>
      <div id="ceCommLogList" style="max-height:160px; overflow-y:auto;"></div>
    </div>
    ${existing && settings.loyaltyEnabled && clientLoyaltyAvailable(existing.id) > 0 ? `
    <div style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border-soft); display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
      <span style="font-weight:600; font-size:var(--fs-meta, 12.5px);">${escapeHtml(t('loyalty.points') || 'Loyalty points')}: ${clientLoyaltyAvailable(existing.id)}</span>
      <button type="button" id="btnRedeemLoyalty" class="btn small">${escapeHtml(t('loyalty.redeem_btn') || 'Redeem for store credit')}</button>
    </div>` : ''}
    ${typeof pluginEditorHtml === 'function' ? pluginEditorHtml('customer', draft) : ''}
  `;

  openFormModal({
    title: existing ? t('ce.edit_title') : t('ce.new_title'),
    saveLabel: t('ce.save'),
    sizeLg: false,
    bodyHtml,
    onMount(modal) {
      // A customer button sends the customer as saved, so an unsaved new one
      // has nothing for it to send yet.
      if (typeof wirePluginEditor === 'function') wirePluginEditor(modal, 'customer', () => ({
        customer: existing ? clients.find(c => c.id === draft.id) || draft : draft,
        write: (rec) => {
          const saved = clients.find(c => c.id === draft.id);
          for (const target of [draft, saved].filter(Boolean)) {
            if (rec.plugins) target.plugins = rec.plugins; else delete target.plugins;
          }
          if (saved) saveAll();
          modal.querySelectorAll('.plg-editor [data-plugin-field]').forEach((inp) => {
            const [id, key] = inp.dataset.pluginField.split('|');
            const v = ((draft.plugins || {})[id] || {})[key];
            if (inp.type === 'checkbox') inp.checked = v === true; else inp.value = v === undefined ? '' : String(v);
          });
        },
      }));
      modal.querySelector('#ceWabOffers')?.addEventListener('change', (e) => {
        const how = modal.querySelector('#ceWabOffersHow');
        if (how) how.style.display = e.target.checked ? '' : 'none';
      });
      modal.querySelector('#ceWabUpdates')?.addEventListener('change', (e) => {
        const how = modal.querySelector('#ceWabUpdatesHow');
        if (how) how.style.display = e.target.checked ? '' : 'none';
      });
      modal.querySelectorAll('[data-f]').forEach(input => {
        input.addEventListener('input', () => { draft[input.dataset.f] = input.value; });
      });
      modal.querySelector('#btnRedeemLoyalty')?.addEventListener('click', (e) => {
        redeemLoyaltyPoints(existing.id);
        e.target.disabled = true;
        e.target.textContent = t('loyalty.redeemed_short') || 'Redeemed ✓';
      });
      const recCb  = modal.querySelector('#recEnabled');
      const recDiv = modal.querySelector('#recFields');
      recCb.addEventListener('change', () => { recDiv.style.display = recCb.checked ? '' : 'none'; });
      modal.querySelector('#recInterval').addEventListener('change', e => { rec.interval = e.target.value; });
      modal.querySelector('#recNextDue').addEventListener('change', e => { rec.nextDue = e.target.value; });
      modal.querySelector('#recSkip')?.addEventListener('click', () => {
        const ndEl = modal.querySelector('#recNextDue');
        const from = ndEl.value || localDateStr();
        const iv = modal.querySelector('#recInterval').value;
        const next = (typeof KhaytSubscriptions !== 'undefined') ? KhaytSubscriptions.nextRunDate(from, iv) : from;
        ndEl.value = next; rec.nextDue = next;
        toast(t('rec.skipped') || 'Skipped to ' + next, 'info');
      });
      // Currency (Feature 1)
      const ceCurrEl = modal.querySelector('#ceCurrency');
      if (ceCurrEl) ceCurrEl.addEventListener('change', e => { draft.currency = e.target.value || null; });

      // Price list (Feature 4)
      const plWrap = modal.querySelector('#cePriceListWrap');
      function renderPriceList() {
        if (!plWrap) return;
        if (!draft.priceList || draft.priceList.length === 0) {
          plWrap.innerHTML = html`<div style="color:var(--text-muted);font-size:var(--fs-meta, 12.5px);padding:4px 0;">${t('ce.price_list_empty')}</div>`;
          return;
        }
        plWrap.innerHTML = html`<div class="table-wrap"><table class="price-list-table">
          <thead><tr>
            <th>${t('ce.pl_product')}</th>
            <th>${t('ce.pl_price')}</th>
            <th>${t('ce.pl_note')}</th>
            <th></th>
          </tr></thead>
          <tbody>
          ${draft.priceList.map((pl, i) => html`<tr>
            <td><input type="text" class="pl-prod" data-pli="${i}" value="${pl.product || ''}" placeholder="${t('ce.pl_product')}" style="width:100%;font-size:var(--fs-meta, 12px);"></td>
            <td><input type="number" class="pl-price" data-pli="${i}" value="${pl.price || ''}" min="0" step="0.01" style="width:90px;font-size:var(--fs-meta, 12px);"></td>
            <td><input type="text" class="pl-note" data-pli="${i}" value="${pl.note || ''}" placeholder="${t('ce.pl_note')}" style="width:100%;font-size:var(--fs-meta, 12px);"></td>
            <td><button class="btn danger small pl-rm" data-pli="${i}" aria-label="${t('common.delete')}" title="${t('common.delete')}">×</button></td>
          </tr>`)}
          </tbody></table></div>`;
        plWrap.querySelectorAll('.pl-prod').forEach(inp => { inp.addEventListener('input', () => { draft.priceList[+inp.dataset.pli].product = inp.value; }); });
        plWrap.querySelectorAll('.pl-price').forEach(inp => { inp.addEventListener('input', () => { draft.priceList[+inp.dataset.pli].price = Math.max(0, +inp.value || 0); }); });
        plWrap.querySelectorAll('.pl-note').forEach(inp => { inp.addEventListener('input', () => { draft.priceList[+inp.dataset.pli].note = inp.value; }); });
        plWrap.querySelectorAll('.pl-rm').forEach(btn => { btn.addEventListener('click', () => { draft.priceList.splice(+btn.dataset.pli, 1); renderPriceList(); }); });
      }
      renderPriceList();
      const cePlBtn = modal.querySelector('#cePlAdd');
      if (cePlBtn) cePlBtn.addEventListener('click', () => { draft.priceList.push({ product: '', price: 0, note: '' }); renderPriceList(); });

      // Address book: each row in fields (lib/customer-address.js), edited in
      // its own editor over this one (renderer/address-editor.js). The rows
      // live on the draft until this editor saves, so Cancel still undoes.
      if (!Array.isArray(draft.addresses)) draft.addresses = [];
      const AddrLib = KhaytCustomerAddress;
      const AddrEd = KhaytAddressEditor;
      const addrShopCountry = AddrLib.shopCountry(settings);
      const addrLang = (typeof i18n !== 'undefined' && i18n.current) || 'en';
      const addrFmt = { shopCountry: addrShopCountry, countryName: (c) => AddrEd.countryName(c, addrLang) };
      const addrWrap = modal.querySelector('#ceAddressBookWrap');
      function renderAddressBook() {
        if (!addrWrap) return;
        const rows = draft.addresses;
        if (!rows.length) {
          addrWrap.innerHTML = html`<div style="color:var(--text-muted);font-size:var(--fs-meta, 12.5px);padding:4px 0;">${t('addr.none')}</div>`;
          return;
        }
        const def = AddrLib.defaultRow(draft, 'shipping');
        addrWrap.innerHTML = html`${rows.map((a, i) => {
          if (!a || typeof a !== 'object') return '';
          const hint = AddrEd.rowHint(a);
          const isDef = def && def.id && def.id === a.id;
          return html`<div class="addr-row" data-ai="${i}" data-addr-state="${AddrLib.stateOf(a)}">
            <div class="addr-row-head">
              <span class="addr-row-label">${a.label || t('addr.title')}</span>
              ${isDef ? html`<span class="addr-badge default">${t('addr.default_shipping')}</span>` : ''}
              ${hint.badge === 'check' ? html`<span class="addr-badge check">${t('addr.check_fields')}</span>` : ''}
              <button type="button" class="btn ghost small addr-edit" data-ai="${i}">${t('addr.edit')}</button>
            </div>
            <div class="addr-row-text">${AddrEd.oneLine(a, addrFmt)}</div>
            ${hint.note ? html`<small class="addr-row-note${hint.tone === 'warn' ? ' warn' : ''}">${t(hint.note)}</small>` : ''}
          </div>`;
        })}`;
        addrWrap.querySelectorAll('.addr-edit').forEach((btn) => btn.addEventListener('click', () => openAddrRow(+btn.dataset.ai)));
      }
      function setShippingDefault(id, on) {
        if (on && id) draft.defaultShippingId = id;
        else if (!on && draft.defaultShippingId === id) delete draft.defaultShippingId;
      }
      function openAddrRow(i) {
        const row = i == null ? null : draft.addresses[i];
        const def = AddrLib.defaultRow(draft, 'shipping');
        AddrEd.openAddressEditor({
          row,
          newId: uid('ADDR'),
          shopCountry: addrShopCountry,
          // A new customer's first address is its default.
          isDefault: row ? !!(def && def.id === row.id) : draft.addresses.length === 0,
          onSave(saved, { isDefault }) {
            if (!saved.id) saved.id = uid('ADDR'); // a row an older app wrote without one
            if (i == null) draft.addresses.push(saved); else draft.addresses[i] = saved;
            setShippingDefault(saved.id, isDefault);
            renderAddressBook();
          },
          onRemove() {
            const gone = draft.addresses.splice(i, 1)[0];
            if (gone && draft.defaultShippingId === gone.id) delete draft.defaultShippingId;
            if (gone && draft.defaultBillingId === gone.id) delete draft.defaultBillingId;
            renderAddressBook();
          },
        });
      }
      renderAddressBook();
      const ceAddrAddBtn = modal.querySelector('#ceAddrAdd');
      if (ceAddrAddBtn) ceAddrAddBtn.addEventListener('click', () => openAddrRow(null));

      // Communication log
      if (!draft.commLog) draft.commLog = [];
      const commListEl = modal.querySelector('#ceCommLogList');
      const COMM_ICONS = { call: '📞', email: '📧', whatsapp: '💬', meeting: '🤝', note: '📝' };
      function renderCommLog() {
        if (!commListEl) return;
        if (draft.commLog.length === 0) {
          commListEl.innerHTML = html`<p style="color:var(--text-muted);font-size:var(--fs-meta, 12px);margin:4px 0;">${t('ce.comm_empty')}</p>`;
          return;
        }
        const sorted = [...draft.commLog].sort((a, b) => (b.at || '').localeCompare(a.at || ''));
        commListEl.innerHTML = html`${sorted.map((e, idx) => html`
          <div style="display:flex;align-items:flex-start;gap:6px;padding:5px 0;border-bottom:1px solid var(--border-soft);font-size:var(--fs-meta, 12px);">
            <span>${COMM_ICONS[e.type] || '📝'}</span>
            <div style="flex:1;">
              <span style="font-weight:600;">${t('ce.comm_' + (e.type || 'note'))}</span>
              <span style="color:var(--text-dim);font-size:var(--fs-eyebrow, 11px);margin-inline-start:6px;">${(e.at || '').slice(0, 10)}</span>
              <div style="color:var(--text-muted);">${e.note || ''}</div>
            </div>
            <button class="btn danger small comm-del" data-ci="${idx}" style="flex-shrink:0;" aria-label="${t('common.delete')}" title="${t('common.delete')}">×</button>
          </div>`)}`;
        commListEl.querySelectorAll('.comm-del').forEach(btn => {
          btn.addEventListener('click', () => {
            // find by reverse index since we sorted
            const sorted2 = [...draft.commLog].sort((a, b) => (b.at || '').localeCompare(a.at || ''));
            const toRemove = sorted2[+btn.dataset.ci];
            const idx2 = draft.commLog.indexOf(toRemove);
            if (idx2 >= 0) draft.commLog.splice(idx2, 1);
            renderCommLog();
          });
        });
      }
      renderCommLog();
      const commAddBtn = modal.querySelector('#ceCommAdd');
      if (commAddBtn) {
        commAddBtn.addEventListener('click', () => {
          const noteInput = modal.querySelector('#ceCommNote');
          const typeInput = modal.querySelector('#ceCommType');
          const noteVal = (noteInput?.value || '').trim();
          if (!noteVal) return;
          const newEntry = { id: uid('CMM'), type: typeInput?.value || 'note', note: noteVal, at: new Date().toISOString() };
          draft.commLog.push(newEntry);
          if (draft.commLog.length > 200) draft.commLog.length = 200;
          // Immediately persist to the real client record so it isn't lost if modal is closed via ×
          const liveClient = clients.find(c => c.id === draft.id);
          if (liveClient) {
            if (!liveClient.commLog) liveClient.commLog = [];
            liveClient.commLog.push(newEntry);
            if (liveClient.commLog.length > 200) liveClient.commLog.length = 200;
            saveAll();
          }
          if (noteInput) noteInput.value = '';
          renderCommLog();
        });
      }

      // Order history
      const histEl = modal.querySelector('#clientHistorySection');
      if (clientId && histEl) {
        const clientOrders = printLog
          .filter(o => o.clientId === clientId)
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        if (clientOrders.length === 0) {
          histEl.innerHTML = html`<p style="font-size:var(--fs-meta, 12.5px); color:var(--text-muted);">${t('ce.no_history')}</p>`;
        } else {
          histEl.innerHTML = html`
            <h4 style="font-size:var(--fs-meta, 11.5px); font-weight:600; color:var(--text-dim); text-transform:uppercase; letter-spacing:0.07em; margin:0 0 10px;">${t('ce.history_title')} (${clientOrders.length})</h4>
            <div class="client-history">
              ${clientOrders.slice(0, 30).map(o => html`
                <div class="ch-row">
                  <span class="ch-date">${o.date}</span>
                  <span class="ch-name">${o.project}</span>
                  <span class="badge ${o.status}">${t('queue.' + o.status)}</span>
                  <span class="ch-price">${fmtJobPrice(o)}</span>
                </div>`)}
            </div>
            ${clientOrders.length > 30 ? html`<p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:6px 0 0;">+${clientOrders.length - 30} more — see Orders log</p>` : ''}`;
        }
      }
    },
    async onSave(modal) {
      if (!draft.nameEn.trim() && !draft.nameAr.trim()) {
        toast(t('ce.need_name'), 'error');
        return false;
      }
      // Under ZATCA a customer's VAT number prints on their invoices only when it is a Saudi one
      // (15 digits, the first and the last a 3: lib/invoice-document.js isValidSaudiVat). Any other
      // (a UAE TRN, a GCC number, an old typo) is KEPT on the record and the customer saved, with a
      // warning that it will not print: refusing it blocked every edit to that customer (#2930 read).
      const vatTyped = String(draft.vat || '').trim();
      draft.vat = vatTyped;
      if (settings.enableZatca && vatTyped && typeof KhaytInvoiceDocument !== 'undefined'
          && KhaytInvoiceDocument.isValidSaudiVat && !KhaytInvoiceDocument.isValidSaudiVat(vatTyped)) {
        toast(t('ce.vat_not_saudi'), 'warning', 7000);
      }
      draft.defaultDiscount = Math.min(100, Math.max(0, num(draft.defaultDiscount, 0)));
      draft.recurring = {
        enabled:  modal.querySelector('#recEnabled').checked,
        interval: modal.querySelector('#recInterval').value,
        nextDue:  modal.querySelector('#recNextDue').value || null,
        paused:   modal.querySelector('#recPaused')?.checked || false,
        endDate:  modal.querySelector('#recEndDate')?.value || null,
      };
      draft.marketingOptOut = modal.querySelector('#ceMarketingOptOut')?.checked || false;
      if (modal.querySelector('#ceWabOffers')?.checked) {
        const was = KhaytCampaigns.whatsappOffersOptedIn(draft) ? draft.whatsappMarketingOptIn : null;
        draft.whatsappMarketingOptIn = { ...(was || {}), at: was ? was.at : new Date().toISOString(),
          how: modal.querySelector('#ceWabOffersHow')?.value || 'asked' };
      } else delete draft.whatsappMarketingOptIn;
      const upd = modal.querySelector('#ceWabUpdates');
      if (upd && upd.checked) {
        const was = KhaytWhatsappMessage.optedIn(draft) ? draft.whatsappOptIn : null;
        draft.whatsappOptIn = { ...(was || {}), at: was ? was.at : new Date().toISOString(),
          how: modal.querySelector('#ceWabUpdatesHow')?.value || 'asked' };
      } else if (upd) delete draft.whatsappOptIn;
      draft.currency = modal.querySelector('#ceCurrency')?.value || null;
      draft.creditLimit = Math.max(0, num(modal.querySelector('#ceCreditLimit')?.value, 0)) || 0;
      // Payment terms (lib/payment-terms.js): whole days, 0 = due on receipt.
      // Always written, so taking terms back to 0 sticks.
      draft.paymentTermsDays = KhaytPaymentTerms.termsDays(
        { paymentTermsDays: modal.querySelector('#cePaymentTerms')?.value || 0 });
      draft.source = modal.querySelector('[data-f="source"]')?.value || 'other';
      // Rows with anything in them are kept, and a row another app wrote
      // without `label` (or with fields this build does not know) never throws.
      draft.priceList = (Array.isArray(draft.priceList) ? draft.priceList : []).filter(clientRowHasText);
      // Every row as every build can read it (label and address strings; the
      // old desktop's save threw on anything else), then the empty ones out.
      draft.addresses = KhaytCustomerAddress.rowsForOldBuilds(draft.addresses).filter(clientRowHasText);
      if (typeof readPluginEditor === 'function') {
        const withPlugins = readPluginEditor(modal, 'customer', draft);
        if (withPlugins.plugins) draft.plugins = withPlugins.plugins; else delete draft.plugins;
      }
      const idx = clients.findIndex(c => c.id === draft.id);
      // A job in the shop's currency carries none and is read in its
      // customer's, so a new currency here would revalue every old job (a paid
      // 1,000 SAR becoming 1,000 EUR). Each is given the currency it is in
      // now, read with the clients AS THEY ARE, before the change.
      if (idx >= 0 && clientCurrency(draft.id) !== (draft.currency || settings.currency || 'SAR')) {
        KhaytOrderMoney.pinCurrenciesOf(printLog, draft.id, { clients, settings });
      }
      if (idx >= 0) clients[idx] = draft;
      else clients.push(draft);
      saveAll();
      renderClients();
      toast(t('ce.saved'), 'success');
      return true;
    }
  });
}

/**
 * The customer editor in Simple — Figma 7Iqw0GcrLLRW7CLDEhTa1P, S4 card 6
 * (80:231): Name, Phone + Email, Address, Notes, then a line saying the
 * business details are in Professional.
 *
 * `draft` is the deep copy openClientEditor made, so the CR, VAT number,
 * payment terms, credit limit, price list, consents, the second name and every
 * further address ride through the save untouched (S4 rule 3).
 *
 * The one Address field is the address book's first row
 * (KhaytSimpleForms.addressOf). A structured row from the address editor
 * (#2416) is shown read-only, never flattened into one line.
 */
function openClientEditorSimple(existing, draft) {
  const S = window.KhaytSimpleForms;
  const nameKey = S.nameKey(draft, settings.lang);
  const addr = S.addressOf(draft);
  const bodyHtml = `
    <div class="sm-cust-form">
      <label for="smCustName">${escapeHtml(t('common.name'))}</label>
      <input type="text" id="smCustName" autocomplete="off" ${nameKey === 'nameAr' ? 'dir="auto"' : ''} value="${escapeHtml(draft[nameKey] || '')}" required>
      <div class="inline-pair">
        <div>
          <label for="smCustPhone">${escapeHtml(t('ce.phone'))}</label>
          <input type="tel" id="smCustPhone" dir="ltr" autocomplete="off" placeholder="+966 5x xxx xxxx" value="${escapeHtml(draft.phone || '')}">
        </div>
        <div>
          <label for="smCustEmail">${escapeHtml(t('ce.email'))}</label>
          <input type="email" id="smCustEmail" dir="ltr" autocomplete="off" spellcheck="false" autocapitalize="none" value="${escapeHtml(draft.email || '')}">
        </div>
      </div>
      <label for="smCustAddress">${escapeHtml(t('ce.addr_address'))}</label>
      <input type="text" id="smCustAddress" autocomplete="off" value="${escapeHtml(addr.text)}"${addr.editable ? '' : ' readonly aria-describedby="smCustAddrNote"'}>
      ${addr.editable ? '' : `<p class="settings-hint" id="smCustAddrNote" style="margin:4px 0 0;">${escapeHtml(t('sm.cust_addr_structured'))}</p>`}
      <label for="smCustNotes">${escapeHtml(t('ce.notes'))}</label>
      <input type="text" id="smCustNotes" placeholder="${escapeHtml(t('ce.notes_ph'))}" value="${escapeHtml(draft.notes || '')}">
      <p class="sm-cust-pro">› ${escapeHtml(t('sm.cust_business'))}</p>
    </div>`;
  openFormModal({
    title: existing ? t('ce.edit_title') : t('ce.new_title'),
    saveLabel: t('ce.save'),
    sizeLg: false,
    bodyHtml,
    onSave(modal) {
      const v = (id) => (modal.querySelector(id)?.value || '');
      draft[nameKey] = v('#smCustName').trim();
      if (!String(draft.nameEn || '').trim() && !String(draft.nameAr || '').trim()) {
        toast(t('ce.need_name'), 'error');
        return false;
      }
      draft.phone = v('#smCustPhone').trim();
      draft.email = v('#smCustEmail').trim();
      draft.notes = v('#smCustNotes');
      S.applyAddress(draft, v('#smCustAddress'), () => uid('ADDR'));
      draft.addresses = (Array.isArray(draft.addresses) ? draft.addresses : []).filter(clientRowHasText);
      const idx = clients.findIndex(c => c.id === draft.id);
      if (idx >= 0) clients[idx] = draft;
      else clients.push(draft);
      saveAll();
      renderClients();
      toast(t('ce.saved'), 'success');
      return true;
    },
  });
}

/* ============================================================
   Recurring orders — the rule is lib/recurring-orders.js; this is its host
   ============================================================ */
/**
 * Create every standing order that is due and move its schedule on.
 *
 * Runs at boot and every six hours (`wire-events.js`). This used to be two
 * functions — one for the due day, one that knew about lead days — each
 * guarding against the other and each making a slightly different job. The
 * rule is one now and the same in both apps; it is idempotent (a cycle that
 * already has its job asks for nothing), so running it twice creates nothing
 * twice. It mutates `printLog`, the client's schedule and `settings` (the
 * invoice counter) in place, which is why the one saveAll() here is enough
 * and also why it is required.
 */
let _checkingRecurring = false;
async function checkRecurringOrders() {
  if (typeof KhaytRecurringOrders === 'undefined' || _checkingRecurring) return;
  _checkingRecurring = true;
  try {
  // A tracking token per job it could make — at most one per customer — so
  // each repeat order gets its own rather than the template's.
  const bytes = () => { const b = new Uint8Array(16); crypto.getRandomValues(b); return b; };
  const tokens = clients.map(() => ({ tracking: bytes() }));
  // Their invoice numbers from main's one allocator, all in one write, before any job is made (#3178
  // review 1). `run` makes only as many as it was given; the rest stay due for the next check.
  const now = new Date();
  let allocated;
  if (typeof hasMainNumbers === 'function' && hasMainNumbers() && typeof KhaytRecurringOrders.dueCount === 'function') {
    const n = KhaytRecurringOrders.dueCount(clients, printLog, { now });
    if (!n) return;
    try { allocated = (await numbersFromMain({ op: 'invoices', count: n })).numbers; } catch (e) {
      console.warn('[numbers] recurring orders:', e && e.message); return;
    }
  }
  const { created } = KhaytRecurringOrders.run(clients, printLog, { settings, now, tokens, uid, allocated });
  if (created.length > 0) {
    saveAll();
    renderKanban(); renderLogs(); renderDashboard();
    toast(t('rec.created', { n: created.length }), 'success', 4500);
  }
  } finally { _checkingRecurring = false; }
}

/* ============================================================
   Subscriptions / retainers — recurring revenue (distinct from
   recurring orders: this bills a flat fee per cycle, not a reprint)
   ============================================================ */

/** Materialize due subscription billings into invoices. Runs on boot; creates
 *  one invoice per due cycle (deduped by subscriptionId+cycle), advances the
 *  schedule. Safe + idempotent. */
let _billingSubscriptions = false;
async function checkSubscriptionBilling() {
  if (typeof KhaytSubscriptions === 'undefined' || _billingSubscriptions) return;
  _billingSubscriptions = true;
  try {
  const now = Date.now();
  let created = 0;
  for (const sub of subscriptions) {
    if (!sub || sub.status !== 'active') continue;
    // Catch up across every cycle boundary crossed while the app was closed.
    let guard = 0;
    while (KhaytSubscriptions.isDueForCycle(sub, now) && guard < 240) {
      guard++;
      const cycle = sub.nextRunAt;
      const already = printLog.some(o => o.subscriptionId === sub.id && o.recurringCycle === cycle);
      if (!already) {
        const nowD = new Date();
        // The number and the id as lib/order-new.js makes them for every job:
        // the counter reads the book, and the id carries a random tag so two
        // computers on one book can never give two jobs the same key.
        const ON = window.KhaytOrderNew;
        // From main's one allocator (#3178 review 1), one billing at a time: a failure stops here, the
        // cycle not billed and its schedule not moved, so the next check bills it. Nothing half made.
        let invoice;
        if (typeof hasMainNumbers === 'function' && hasMainNumbers()) {
          try { const r = (await numbersFromMain({ op: 'invoices', count: 1 })).numbers[0]; invoice = { number: r.number, seq4: r.seq4 }; } catch (e) {
            console.warn('[numbers] subscription billing:', e && e.message); break;
          }
        } else {
          invoice = ON.allocateInvoice(settings, nowD.getFullYear(), printLog);
          saveAll();
        }
        const invoiceNum = invoice.number;
        const jobNumber = `${settings.invPrefix || 'INV'}-${nowD.getFullYear()}-${invoice.seq4}`;
        const subJob = stampJobCurrency({
          id: ON.mintOrderId(jobNumber, crypto.getRandomValues(new Uint8Array(4))),
          jobNumber,
          invoiceNum, invoiceNumber: invoiceNum,
          date: cycle, timestamp: nowD.toISOString(),
          project: sub.planName || (t('subs.plan') || 'Subscription'),
          clientId: sub.clientId || null,
          price: Math.max(0, +sub.amount || 0),
          status: 'pending', statusHistory: [{ status: 'pending', at: nowD.toISOString() }],
          paymentStatus: 'unpaid', paidAmount: 0,
          parts: [], tags: ['subscription'], notes: '',
          internalNotes: `↳ ${sub.planName || (t('subs.plan') || 'Subscription')}`,
          subscriptionId: sub.id, recurringCycle: cycle,
          trackingToken: randomCode(),
          // The amount was typed in the shop's currency (the plan's own, if
          // it has one), not the customer's.
        }, sub.currency);
        // Issued here (its number given): the buyer, the kind, and the tax and seller it was issued
        // with (lib/order-new.js stampIssued, #3120 review): the buyer only from a customer FOUND, so a
        // plan whose customer was deleted or is not synced yet is not stamped an empty buyer for good
        // (#3251 review); the kind, the tax and the seller either way.
        ON.stampIssued(subJob, settings, clients, { newlyIssued: true });
        printLog.unshift(subJob);
        created++;
      }
      // Advance one cycle (calendar-safe).
      const patch = KhaytSubscriptions.markCyclePatch(sub, now);
      sub.lastRunAt = patch.lastRunAt; sub.nextRunAt = patch.nextRunAt;
      if (sub.endAt && sub.nextRunAt > sub.endAt) { sub.status = 'ended'; break; }
    }
  }
  if (created > 0) {
    saveAll();
    if (typeof renderKanban === 'function') renderKanban();
    if (typeof renderLogs === 'function') renderLogs();
    if (typeof renderDashboard === 'function') renderDashboard();
    toast((t('subs.billed', { n: created }) || `Billed ${created} subscription invoice(s)`), 'success', 4500);
  }
  } finally { _billingSubscriptions = false; }
}

/** Manage subscriptions/retainers: list, add, pause/resume, end. Shows MRR. */
function openSubscriptionsModal() {
  if (typeof KhaytSubscriptions === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  const cur = (typeof currencySymbol === 'function') ? currencySymbol() : '';
  const intervals = KhaytSubscriptions.INTERVALS;
  const render = (modal) => {
    const mrr = KhaytSubscriptions.monthlyRecurringRevenue(subscriptions);
    const rows = subscriptions.length ? subscriptions.map(s => {
      const client = clients.find(c => c.id === s.clientId);
      const cname = client ? localName(client) : (t('subs.no_client') || '—');
      const statusColor = s.status === 'active' ? 'var(--success)' : (s.status === 'paused' ? 'var(--warning,#d97706)' : 'var(--text-muted)');
      return html`<tr style="border-top:1px solid var(--border-soft);">
        <td style="padding:6px 8px;">${s.planName || ''}<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${cname}</div></td>
        <td style="padding:6px 8px;text-align:end;">${fmtMoney(+s.amount || 0)} ${cur}<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('rec.badge.' + s.interval) || s.interval}</div></td>
        <td style="padding:6px 8px;text-align:end;font-size:var(--fs-meta, 12px);">${s.nextRunAt || '—'}</td>
        <td style="padding:6px 8px;text-align:center;color:${statusColor};font-size:var(--fs-meta, 12px);">${t('subs.status_' + s.status) || s.status}</td>
        <td style="padding:6px 8px;text-align:end;white-space:nowrap;">
          ${s.status !== 'ended' ? html`<button class="btn ghost small subToggle" data-id="${s.id}">${s.status === 'active' ? (t('subs.pause') || 'Pause') : (t('subs.resume') || 'Resume')}</button>
          <button class="btn ghost small subEnd" data-id="${s.id}" style="color:var(--danger);">${t('subs.end') || 'End'}</button>` : ''}
        </td>
      </tr>`;
    }) : html`<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:18px 0;">${t('subs.empty') || 'No subscriptions yet.'}</td></tr>`;

    const clientOpts = clients.slice().sort((a, b) => localName(a).localeCompare(localName(b)))
      .map(c => html`<option value="${c.id}">${localName(c)}</option>`);
    const intervalOpts = intervals.map(iv => html`<option value="${iv}"${iv === 'monthly' ? ' selected' : ''}>${t('rec.badge.' + iv) || iv}</option>`);

    modal.querySelector('#subsBody').innerHTML = html`
      <div style="font-size:var(--fs-body, 13px);margin-bottom:10px;">${t('subs.mrr') || 'Monthly recurring revenue'}: <strong style="color:var(--success);">${fmtMoney(mrr)} ${cur}</strong></div>
      <table style="width:100%;border-collapse:collapse;font-size:var(--fs-body, 13px);"><thead><tr style="color:var(--text-muted);text-align:start;">
        <th style="padding:6px 8px;text-align:start;">${t('subs.plan') || 'Plan'}</th>
        <th style="padding:6px 8px;text-align:end;">${t('subs.amount') || 'Amount'}</th>
        <th style="padding:6px 8px;text-align:end;">${t('subs.next') || 'Next bill'}</th>
        <th style="padding:6px 8px;text-align:center;">${t('subs.status') || 'Status'}</th>
        <th></th>
      </tr></thead><tbody>${rows}</tbody></table>
      <div style="margin-top:14px;border-top:1px solid var(--border-soft);padding-top:12px;">
        <div style="font-weight:600;font-size:var(--fs-body, 13px);margin-bottom:8px;">${t('subs.add') || 'New subscription'}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <input id="subPlan" type="text" maxlength="80" placeholder="${t('subs.plan_ph') || 'e.g. Monthly maintenance'}">
          <select id="subClient">${clientOpts}</select>
          <input id="subAmount" type="number" min="0" step="0.01" placeholder="${t('subs.amount') || 'Amount'} (${cur})">
          <select id="subInterval">${intervalOpts}</select>
          <input id="subStart" type="date" value="${localDateStr()}" title="${t('subs.next') || 'Next bill'}">
          <button class="btn primary small" id="subAdd">+ ${t('subs.add') || 'Add'}</button>
        </div>
      </div>`;

    modal.querySelectorAll('.subToggle').forEach(b => b.addEventListener('click', () => {
      const s = subscriptions.find(x => x.id === b.dataset.id); if (!s) return;
      s.status = s.status === 'active' ? 'paused' : 'active'; saveAll(); render(modal);
    }));
    // No invoice is stamped here: this window issues none. A bill is stamped where it is issued
    // (checkSubscriptionBilling), not the newest job on every redraw (#2930's misplaced line).
    modal.querySelectorAll('.subEnd').forEach(b => b.addEventListener('click', async () => {
      if (!(await confirmModal(t('subs.end_q') || 'End this subscription? It will stop billing.', { danger: true }))) return;
      const s = subscriptions.find(x => x.id === b.dataset.id); if (!s) return;
      s.status = 'ended'; saveAll(); render(modal);
    }));
    modal.querySelector('#subAdd')?.addEventListener('click', () => {
      const plan = modal.querySelector('#subPlan').value.trim();
      const clientId = modal.querySelector('#subClient').value;
      const amount = Math.max(0, num(modal.querySelector('#subAmount').value, 0));
      const interval = modal.querySelector('#subInterval').value;
      const start = modal.querySelector('#subStart').value || localDateStr();
      if (!plan || !amount) { toast(t('subs.need_fields') || 'Add a plan name and amount', 'error'); return; }
      subscriptions.unshift({ id: uid('SUB'), planName: plan, clientId: clientId || null, amount, interval, nextRunAt: start, status: 'active', createdAt: new Date().toISOString() });
      saveAll(); render(modal);
      toast(t('subs.added') || 'Subscription added', 'success');
    });
  };
  openFormModal({
    title: `${t('subs.title') || 'Subscriptions & retainers'}`,
    noSave: true,
    bodyHtml: `<div id="subsBody"></div>`,
    onMount(modal) { render(modal); },
  });
}

/* ----- Client autocomplete on the calculator ----- */
function renderClientSuggestions() {
  const input = $('#clientInput');
  const list  = $('#clientSuggestions');
  const term  = input.value.toLowerCase().trim();
  let matches = clients;
  if (term) {
    matches = clients.filter(c =>
      (c.nameEn || '').toLowerCase().includes(term) ||
      (c.nameAr || '').toLowerCase().includes(term) ||
      (c.phone || '').toLowerCase().includes(term)
    );
  }
  matches = matches.slice(0, 6);

  const items = matches.map(c => {
    const dn = localName(c);
    const stats = getClientStats(c.id);
    return html`<div class="suggest-item" data-cid="${c.id}">
      <span class="avatar">${initials(dn)}</span>
      <span>${dn}</span>
      ${stats.count > 0 ? html`<span class="meta">${stats.count} · ${fmtPrice(stats.revenue)}</span>` : ''}
    </div>`;
  });

  // Matching on English-or-Arabic only meant a shop writing German compared the
  // typed name against an empty string and offered to create a duplicate of a
  // client it already had. Every language the record carries is checked.
  const nameMatches = (c) => KhaytContentLanguages.allKeys('name')
    .some((k) => String(c[k] || '').trim().toLowerCase() === term);
  const newRow = (term && !clients.some(nameMatches))
    ? html`<div class="suggest-item new" data-act="cl-new" data-name="${input.value}">+ ${t('calc.quote.client_save_new')}: “${input.value}”</div>`
    : '';

  if (!matches.length && !newRow) { list.style.display = 'none'; return; }
  list.innerHTML = html`${items}${newRow}`;
  list.style.display = 'block';
}

function hideClientSuggestions() {
  setTimeout(() => { $('#clientSuggestions').style.display = 'none'; }, 150);
}

/**
 * Loyalty points a client has earned — `lib/loyalty.js`'s `earnedBy`.
 *
 * The sum, and every exclusion in it, moved into the shared rule so the macOS
 * app can show a customer's points at all: this window was the only place they
 * existed, while the programme was accruing them for both.
 */
/**
 * Each customer's own jobs, from one pass over the book (board speed, Dec 3 review): → Map(clientId
 * → jobs). The loyalty rules read only a customer's own jobs, so handing them this list gives the
 * same answer as the whole book, without scanning every job once per row.
 */
function clientOrdersIndex() {
  const out = new Map();
  for (const o of (typeof printLog !== 'undefined' && Array.isArray(printLog) ? printLog : [])) {
    if (!o || !o.clientId) continue;
    if (!out.has(o.clientId)) out.set(o.clientId, []);
    out.get(o.clientId).push(o);
  }
  return out;
}

function clientLoyaltyPoints(clientId, index) {
  if (typeof KhaytLoyalty === 'undefined') return 0;
  const tier = getClientTier(clientId, index);
  return KhaytLoyalty.earnedBy({
    orders: index instanceof Map ? (index.get(clientId) || []) : printLog,
    clientId,
    settings,
    // Guarded: the money rule reads it only for a customer's own currency, and
    // this file is loaded in tests that have no client list at all.
    clients: (typeof clients !== 'undefined' && Array.isArray(clients)) ? clients : [],
    tierMultiplier: (tier && +tier.pointsMultiplier) || 1,
  });
}

/** Points a client has already redeemed (sum of loyaltyLedger redeem entries). */
function clientLoyaltyRedeemed(clientId) {
  if (typeof KhaytLoyalty === 'undefined') return 0;
  return KhaytLoyalty.redeemedBy(loyaltyLedger, clientId);
}

/**
 * Clients who have redeemed more points than they now appear to have earned.
 * Report-only — see the rule's own note on why the balance is not re-inflated.
 */
function clientsOverRedeemed() {
  if (typeof KhaytLoyalty === 'undefined') return [];
  return KhaytLoyalty.overRedeemed({
    orders: printLog,
    ledger: loyaltyLedger,
    clients: (typeof clients !== 'undefined' && Array.isArray(clients)) ? clients : [],
    settings,
    tierOf: (id) => { const t = getClientTier(id); return (t && +t.pointsMultiplier) || 1; },
  });
}

/** Spendable points = earned − already-redeemed (never negative). */
function clientLoyaltyAvailable(clientId, index) {
  return Math.max(0, clientLoyaltyPoints(clientId, index) - clientLoyaltyRedeemed(clientId));
}

/**
 * Redeem a client's available points into STORE CREDIT.
 *
 * The card and the ledger row are the shared rule's — `redemption` returns
 * both and this writes both, because a card written without its ledger row is
 * a customer spending the same points again next month. Redemption still goes
 * through the gift-card rail rather than writing `giftCardDiscount` directly.
 */
function redeemLoyaltyPoints(clientId) {
  const avail = clientLoyaltyAvailable(clientId);
  const cl = clients.find(c => c.id === clientId);
  const made = KhaytLoyalty.redemption({
    clientId,
    clientName: cl ? localName(cl) : '',
    points: avail,
    rate: +settings.loyaltyRedeemRate || 0.01, // credit per point (100 pts = 1)
    code: uid('LOY'),
    cardId: uid('GC'),
    entryId: uid('LOY'),
    ts: new Date().toISOString(),
  });
  if (!made.ok) { toast(t('loyalty.none_to_redeem') || 'No points to redeem', 'info'); return; }
  giftCards.push(made.card);
  loyaltyLedger.push(made.entry);
  saveAll();
  if (typeof renderClients === 'function') renderClients();
  toast(t('loyalty.redeemed', { pts: made.entry.points, amt: fmtMoney(made.entry.credit), code: made.card.code })
        || `Redeemed ${made.entry.points} pts \u2192 ${fmtMoney(made.entry.credit)} store credit (${made.card.code})`,
        'success', 7000);
}

/**
 * The highest tier a client qualifies for — `lib/loyalty.js`'s `tierFor`.
 *
 * Lifted with the points sum it feeds: the multiplier is an input to what a
 * customer has earned, so an app that could not work out the tier would
 * under-count every balance rather than fail.
 */
function getClientTier(clientId, index) {
  if (typeof KhaytLoyalty === 'undefined') return null;
  return KhaytLoyalty.tierFor({
    orders: index instanceof Map ? (index.get(clientId) || []) : printLog,
    clientId,
    settings,
    clients: (typeof clients !== 'undefined' && Array.isArray(clients)) ? clients : [],
  });
}

function exportClientsCsv() {
  // Build stats map (same as renderClients uses)
  const clientStatsMap = new Map();
  // Outstanding, in the same pass and by clientOutstandingBalance's own rule (unpaid, not a quote):
  // it used to be asked once per customer, a scan of the whole book each (Dec 3 review, item 9).
  const owedMap = new Map();
  for (const o of printLog) {
    if (!o.clientId) continue;
    let s = clientStatsMap.get(o.clientId);
    if (!s) { s = { count: 0, revenue: 0, lastDate: null }; clientStatsMap.set(o.clientId, s); }
    s.count++;
    if (KhaytOrderStatus.isFinished(o)) s.revenue += orderNetRevenueBase(o);
    if (!s.lastDate || o.date > s.lastDate) s.lastDate = o.date;
    if (o.status !== 'quote' && payStatus(o) !== 'paid') owedMap.set(o.clientId, (owedMap.get(o.clientId) || 0) + orderOwedBase(o));
  }

  const headers = [
    'ID', 'Name (EN)', 'Name (AR)', 'Phone', 'Email',
    'Source', 'Total Orders', `Revenue (${currencySymbol()})`,
    `Outstanding (${currencySymbol()})`, 'Last Order'
  ];

  const lines = [
    headers.map(csvEsc).join(','),
    ...clients.map(c => {
      const stats = clientStatsMap.get(c.id) || { count: 0, revenue: 0, lastDate: null };
      const outstanding = owedMap.get(c.id) || 0;
      return [
        c.id,
        c.nameEn || '',
        c.nameAr || '',
        c.phone  || '',
        c.email  || '',
        c.source || '',
        stats.count,
        stats.revenue.toFixed(2),
        outstanding.toFixed(2),
        stats.lastDate || ''
      ].map(csvEsc).join(',');
    })
  ];

  downloadBlob(
    new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' }),
    `clients-${localDateStr()}.csv`
  );
}

function exportClientPortal(clientId) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return;
  const displayName = localName(c);
  const orders = printLog.filter(o => o.clientId === clientId)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  // Both spellings, both ways round: a delivered order is finished, so it is
  // not still active and it does belong in the finished count.
  const activeOrders = orders.filter(o => KhaytOrderStatus.isOpen(o));
  const completedOrders = orders.filter(o => KhaytOrderStatus.isFinished(o));
  const outstanding = orders
    .filter(o => payStatus(o) !== 'paid')
    .reduce((s, o) => s + orderOwedBase(o), 0);

  const statusColors = {
    pending: '#f59e0b', printing: '#3b82f6', post: '#8b5cf6',
    qc: '#a78bfa', completed: '#22c55e', on_hold: '#f97316', quote: '#94a3b8'
  };
  const statusSteps = ['pending','printing','post','qc','completed'];

  const stepperHtml = (order) => {
    const si = statusSteps.indexOf(order.status);
    return `<div style="display:flex;gap:4px;align-items:center;margin-top:6px;font-size:var(--fs-eyebrow, 10px);">
      ${statusSteps.map((st, i) => {
        const done = i < si;
        const cur  = i === si;
        const col  = cur ? (statusColors[st] || '#94a3b8') : (done ? '#22c55e' : '#374151');
        return `<span style="background:${col};color:#fff;padding:2px 7px;border-radius:var(--r-sm, 4px);opacity:${cur?1:done?0.7:0.35};">${escapeHtml(st)}</span>${i < statusSteps.length-1 ? `<span style="color:#555;font-size:var(--fs-eyebrow, 9px);">›</span>` : ''}`;
      }).join('')}
    </div>`;
  };

  const bizName = (shopField('biz') || 'Khayt');
  const portalIsAr = i18n.current === 'ar';
  const portalLang = portalIsAr ? 'ar' : 'en';
  const PL = {
    activeOrders:      portalIsAr ? 'طلبات نشطة'   : 'Active orders',
    completed:         portalIsAr ? 'مكتملة'        : 'Completed',
    outstandingBal:    portalIsAr ? 'الرصيد المستحق': 'Outstanding balance',
    date:              portalIsAr ? 'التاريخ'       : 'Date',
    project:           portalIsAr ? 'المشروع'       : 'Project',
    status:            portalIsAr ? 'الحالة'        : 'Status',
    amount:            portalIsAr ? 'المبلغ'        : 'Amount',
    payment:           portalIsAr ? 'الدفع'         : 'Payment',
    paid:              portalIsAr ? '✓ مدفوع'      : '✓ Paid',
    outstanding:       portalIsAr ? 'مستحق'         : 'Outstanding',
    paymentInfo:       portalIsAr ? 'معلومات الدفع' : 'Payment Information',
    orderPortal:       portalIsAr ? 'بوابة الطلبات' : 'Order portal for',
    generatedBy:       portalIsAr ? 'أُنشئ بواسطة Khayt' : 'Generated by Khayt',
  };
  const rowsHtml = orders.map(o => {
    const isPaid = payStatus(o) === 'paid';
    return `<tr style="border-bottom:1px solid #2a2a2a;">
      <td style="padding:8px;font-size:var(--fs-meta, 12px);white-space:nowrap;color:#888;">${escapeHtml(o.date || '')}</td>
      <td style="padding:8px;font-size:var(--fs-meta, 12px);"><strong style="color:#e2e8f0;">${escapeHtml(o.project || jobRef(o))}</strong><div style="font-size:var(--fs-eyebrow, 10px);color:#666;">${escapeHtml(jobRef(o))}</div>
        ${KhaytOrderStatus.isOpen(o) ? stepperHtml(o) : ''}
      </td>
      <td style="padding:8px;"><span style="background:${statusColors[o.status]||'#555'};color:#fff;padding:2px 8px;border-radius:var(--r-md, 10px);font-size:var(--fs-eyebrow, 11px);">${escapeHtml(o.status)}</span></td>
      <td style="padding:8px;text-align:end;font-weight:600;color:#4ade80;">${fmtJobPrice(o)}</td>
      <td style="padding:8px;text-align:center;font-size:var(--fs-eyebrow, 11px);color:${isPaid?'#4ade80':'#f87171'};">${priceIsTbd(o) ? '' : isPaid ? PL.paid : PL.outstanding}</td>
    </tr>`;
  }).join('');

  const paymentBlock = settings.paymentInstructions
    ? `<div style="margin-top:24px;padding:16px;background:#1a1a2e;border-radius:var(--r-sm, 8px);border:1px solid #2a2a3e;">
        <h3 style="margin:0 0 8px;color:#94a3b8;font-size:var(--fs-body, 13px);">${escapeHtml(PL.paymentInfo)}</h3>
        <p style="margin:0;color:#cbd5e1;font-size:var(--fs-body, 13px);white-space:pre-line;">${escapeHtml(settings.paymentInstructions)}</p>
      </div>` : '';

  const html = `<!DOCTYPE html>
<html lang="${portalLang}" dir="${portalIsAr ? 'rtl' : 'ltr'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(displayName)} — Client Portal — ${escapeHtml(bizName)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:#0f0f0f; color:#e2e8f0; margin:0; padding:20px; }
    .header { background:linear-gradient(135deg,#1e1e3f,#2d2d5a); padding:24px 28px; border-radius:12px; margin-bottom:20px; }
    h1 { margin:0 0 4px; font-size:1.4rem; color:#a78bfa; }
    .subtitle { color:#94a3b8; font-size:13px; }
    .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:12px; margin-bottom:20px; }
    .stat-card { background:#1a1a2e; border:1px solid #2a2a3e; border-radius:8px; padding:14px 16px; }
    .stat-val { font-size:1.5rem; font-weight:700; color:#a78bfa; }
    .stat-lbl { font-size:11px; color:#64748b; margin-top:2px; }
    table { width:100%; border-collapse:collapse; background:#111; border-radius:8px; overflow:hidden; }
    th { padding:10px 8px; text-align:start; font-size:11px; color:#64748b; border-bottom:1px solid #2a2a2a; }
    @media(max-width:600px){ td,th { padding:6px 4px; font-size:11px; } }
  </style>
</head>
<body>
  <div class="header">
    <h1>${escapeHtml(bizName)}</h1>
    <div class="subtitle">${escapeHtml(PL.orderPortal)} ${escapeHtml(displayName)}</div>
  </div>
  <div class="stats">
    <div class="stat-card"><div class="stat-val">${activeOrders.length}</div><div class="stat-lbl">${escapeHtml(PL.activeOrders)}</div></div>
    <div class="stat-card"><div class="stat-val">${completedOrders.length}</div><div class="stat-lbl">${escapeHtml(PL.completed)}</div></div>
    <div class="stat-card"><div class="stat-val">${fmtPrice(outstanding)}</div><div class="stat-lbl">${escapeHtml(PL.outstandingBal)}</div></div>
  </div>
  <table>
    <thead><tr>
      <th>${escapeHtml(PL.date)}</th><th>${escapeHtml(PL.project)}</th><th>${escapeHtml(PL.status)}</th><th style="text-align:end;">${escapeHtml(PL.amount)}</th><th style="text-align:center;">${escapeHtml(PL.payment)}</th>
    </tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  ${paymentBlock}
  <p style="text-align:center;color:#374151;font-size:11px;margin-top:24px;">${escapeHtml(PL.generatedBy)} · ${localDateStr()}</p>
</body>
</html>`;

  if (window.hubAPI?.saveHtml) {
    window.hubAPI.saveHtml(html, `client-portal-${c.id}.html`).then(() => {
      toast(t('cl.portal_saved'), 'success');
    }).catch(() => {
      toast(t('cl.portal_save_failed'), 'error');
    });
  } else {
    const blob = new Blob([html], { type: 'text/html' });
    downloadBlob(blob, `client-portal-${c.id}.html`);
    toast(t('cl.portal_saved'), 'info');
  }
}

/* ============================================================
   Marketing campaigns — segment + broadcast over email / SMS
   ============================================================ */
function openCampaignModal() {
  if (typeof KhaytCampaigns === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  const tierOf = (id) => (getClientTier(id) || {}).name || '';
  const tierNames = (settings.loyaltyEnabled ? (settings.loyaltyTiers || []) : []).map((x) => x.name).filter(Boolean);
  const allTags = [...new Set(clients.flatMap((c) => Array.isArray(c.tags) ? c.tags : []))].filter(Boolean);
  const fmtMoney = (n) => (typeof fmtPrice === 'function' ? fmtPrice(n) : String(n));
  const emailReady = (settings.emailConfig?.provider || 'none') !== 'none';
  const smsReady = (settings.smsConfig?.provider || 'none') !== 'none';
  // The shop's own WhatsApp Business account sends approved templates only —
  // free text is refused for anyone who has not written in the last 24 hours —
  // so it is its own channel, with a template in place of a message.
  const wabReady = settings.smsConfig?.provider === 'whatsapp_cloud';
  const wabTpl = settings.campaignWaTemplate || {};

  const criteriaFrom = (modal) => {
    const c = {};
    const minS = num(modal.querySelector('#campMinSpend').value, NaN);
    if (!Number.isNaN(minS) && modal.querySelector('#campMinSpend').value !== '') c.minSpend = minS;
    const noOrd = parseInt(modal.querySelector('#campNoOrder').value, 10);
    if (Number.isFinite(noOrd) && modal.querySelector('#campNoOrder').value !== '') c.noOrderDays = noOrd;
    const tag = modal.querySelector('#campTag').value.trim();
    if (tag) c.tag = tag;
    const tier = modal.querySelector('#campTier')?.value || '';
    if (tier) c.tier = tier;
    return c;
  };
  const channelOf = (modal) => modal.querySelector('#campChannel').value;
  const recipientsOf = (modal) => KhaytCampaigns.segmentRecipients(clients, printLog, criteriaFrom(modal), channelOf(modal), Date.now(), { tierOf });

  openFormModal({
    title: `${t('camp.title') || 'Marketing campaign'}`,
    sizeLg: true,
    saveLabel: t('camp.send') || 'Send',
    bodyHtml: `
      <div class="inline-pair">
        <div><label style="margin-top:0;">${escapeHtml(t('camp.channel') || 'Channel')}</label>
          <select id="campChannel">
            ${emailReady ? `<option value="email">${escapeHtml(t('camp.ch_email') || 'Email')}</option>` : ''}
            ${wabReady ? `<option value="whatsapp_business">${escapeHtml(t('camp.ch_wab'))}</option>`
              : smsReady ? `<option value="whatsapp">WhatsApp</option><option value="sms">SMS</option>` : ''}
            ${!emailReady && !smsReady ? `<option value="">${escapeHtml(t('camp.no_channel') || 'Configure email or SMS in Settings first')}</option>` : ''}
          </select>
        </div>
        <div><label style="margin-top:0;">${escapeHtml(t('camp.tag') || 'Tag (optional)')}</label>
          <input id="campTag" list="campTagList" placeholder="${escapeHtml(t('camp.any') || 'any')}">
          <datalist id="campTagList">${allTags.map((tg) => `<option value="${escapeHtml(tg)}">`).join('')}</datalist>
        </div>
      </div>
      <div class="inline-pair" style="margin-top:8px;">
        <div><label style="margin-top:0;">${escapeHtml(t('camp.min_spend') || 'Min lifetime spend')}</label>
          <input id="campMinSpend" type="number" min="0" step="1" placeholder="${escapeHtml(t('camp.any') || 'any')}"></div>
        <div><label style="margin-top:0;">${escapeHtml(t('camp.no_order_days') || 'No order in (days)')}</label>
          <input id="campNoOrder" type="number" min="0" step="1" placeholder="${escapeHtml(t('camp.any') || 'any')}"></div>
      </div>
      ${tierNames.length ? `<label style="margin-top:8px;">${escapeHtml(t('camp.tier') || 'Loyalty tier')}</label>
        <select id="campTier"><option value="">${escapeHtml(t('camp.any') || 'any')}</option>${tierNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('')}</select>` : ''}
      <label style="margin-top:10px;" id="campSubjLabel">${escapeHtml(t('camp.subject') || 'Subject (email)')}</label>
      <input id="campSubject" maxlength="160" placeholder="${escapeHtml(t('camp.subject_ph') || 'A note from {{name}}…')}">
      <div class="inline-pair" id="campWabFields" style="margin-top:8px;display:none;">
        <div><label style="margin-top:0;">${escapeHtml(t('camp.wab_template'))}</label>
          <input id="campWabName" maxlength="512" placeholder="spring_offer" value="${escapeHtml(wabTpl.name || '')}" dir="ltr"></div>
        <div><label style="margin-top:0;">${escapeHtml(t('camp.wab_language'))}</label>
          <input id="campWabLang" maxlength="6" placeholder="ar, en, en_US" value="${escapeHtml(wabTpl.language || (settings.lang === 'ar' ? 'ar' : 'en'))}" dir="ltr"></div>
      </div>
      <label style="margin-top:8px;" id="campBodyLabel">${escapeHtml(t('camp.message') || 'Message')}</label>
      <textarea id="campBody" rows="4" placeholder="${escapeHtml(t('camp.body_ph') || 'Hi {{name}}, …')}"></textarea>
      <p style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin:4px 0 0;" id="campMergeHint">${escapeHtml(t('camp.merge_hint') || 'Merge fields: {{name}} {{orders}} {{spend}} {{last_order}} · opted-out customers are skipped.')}</p>
      <p style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin:4px 0 0;display:none;" id="campWabHint">${escapeHtml(t('camp.wab_hint'))}</p>
      <div style="margin-top:8px;font-size:var(--fs-meta, 12.5px);"><strong id="campCount">0</strong> ${escapeHtml(t('camp.recipients') || 'recipients')}</div>
      <div id="campPreview" style="margin-top:6px;font-size:var(--fs-meta, 12px);color:var(--text-muted);white-space:pre-wrap;"></div>
      <span id="campResult" style="font-size:var(--fs-meta, 12px);display:block;margin-top:6px;"></span>`,
    onMount(modal) {
      const refresh = () => {
        const ch = channelOf(modal);
        modal.querySelector('#campSubjLabel').style.display = ch === 'email' ? '' : 'none';
        modal.querySelector('#campSubject').style.display = ch === 'email' ? '' : 'none';
        const wab = ch === 'whatsapp_business';
        modal.querySelector('#campWabFields').style.display = wab ? '' : 'none';
        modal.querySelector('#campWabHint').style.display = wab ? '' : 'none';
        modal.querySelector('#campMergeHint').style.display = wab ? 'none' : '';
        modal.querySelector('#campBodyLabel').textContent = wab ? t('camp.wab_values') : (t('camp.message') || 'Message');
        const recips = ch ? recipientsOf(modal) : [];
        modal.querySelector('#campCount').textContent = recips.length;
        const sample = recips[0];
        const body = modal.querySelector('#campBody').value;
        modal.querySelector('#campPreview').textContent = sample
          ? (t('camp.preview') || 'Preview') + ' → ' + sample.contact + ':\n' + (wab
            ? KhaytCampaigns.templateValues(body, sample, fmtMoney, settings).map((v, i) => `{{${i + 1}}} ${v}`).join('\n')
            : KhaytCampaigns.fillTemplate(body, sample, fmtMoney, settings))
          : '';
      };
      // Debounce: segmentation is O(clients × orders), so don't recompute per keystroke.
      let _refreshTimer = null;
      const refreshDebounced = () => { clearTimeout(_refreshTimer); _refreshTimer = setTimeout(refresh, 180); };
      modal.querySelectorAll('#campChannel,#campTag,#campMinSpend,#campNoOrder,#campTier,#campBody').forEach((el) => {
        el.addEventListener('input', refreshDebounced); el.addEventListener('change', refreshDebounced);
      });
      refresh();
    },
    async onSave(modal) {
      const ch = channelOf(modal);
      const res = modal.querySelector('#campResult');
      if (!ch) { res.textContent = '✗ ' + (t('camp.no_channel') || 'Configure email or SMS first'); res.style.color = 'var(--danger)'; return false; }
      const body = modal.querySelector('#campBody').value.trim();
      if (!body) { res.textContent = '✗ ' + (t('camp.need_body') || 'Write a message first'); res.style.color = 'var(--danger)'; return false; }
      const subject = modal.querySelector('#campSubject').value.trim();
      const wab = ch === 'whatsapp_business';
      const template = wab ? { name: modal.querySelector('#campWabName').value.trim(), language: modal.querySelector('#campWabLang').value.trim() } : null;
      if (wab && !(/^[a-z0-9_]{1,512}$/.test(template.name) && /^[a-z]{2,3}(_[A-Z]{2})?$/.test(template.language))) {
        res.textContent = '✗ ' + t('camp.wab_need_template'); res.style.color = 'var(--danger)'; return false;
      }
      const recips = recipientsOf(modal);
      if (!recips.length) { res.textContent = '✗ ' + (t('camp.none') || 'No recipients match'); res.style.color = 'var(--danger)'; return false; }
      if (!(await confirmModal((t('camp.confirm', { n: recips.length }) || `Send to ${recips.length} customers?`)))) return false;
      let sent = 0, failed = 0;
      const reasons = {};
      if (wab) settings.campaignWaTemplate = template;
      const btn = modal.querySelector('.modal-save'); if (btn) btn.disabled = true;
      for (let i = 0; i < recips.length; i++) {
        const r = recips[i];
        res.textContent = `${t('camp.sending') || 'Sending'} ${i + 1}/${recips.length}…`; res.style.color = 'var(--text-muted)';
        const msg = KhaytCampaigns.fillTemplate(body, r, fmtMoney, settings);
        try {
          let ok;
          if (ch === 'email') {
            // The body is HTML: a customer's name (or any merged value) is
            // escaped so "<b>Ali</b>" arrives as text, not markup. The shop's
            // own wording is its own; the subject is a plain-text header.
            const html = KhaytCampaigns.fillTemplate(body, r, fmtMoney, settings, { html: true });
            ok = await window.hubAPI.sendEmail({ to: r.contact, subject: KhaytCampaigns.fillTemplate(subject || 'Khayt', r, fmtMoney, settings), body: html.replace(/\n/g, '<br>'), smtpConfig: settings.emailConfig });
          }
          else if (wab) {
            ok = await window.hubAPI.sendWhatsappTemplate({ to: r.contact, template,
              params: KhaytCampaigns.templateValues(body, r, fmtMoney, settings), smsConfig: settings.smsConfig });
            if (ok && !ok.ok) reasons[ok.reason || 'failed'] = (reasons[ok.reason || 'failed'] || 0) + 1;
          }
          else ok = await window.hubAPI.sendSms({ to: r.contact, message: msg, channel: ch, smsConfig: settings.smsConfig });
          (ok && ok.ok) ? sent++ : failed++;
        } catch (e) { failed++; }
        await new Promise((rs) => setTimeout(rs, 350)); // throttle: be gentle on the provider
      }
      // Record the campaign for history.
      settings.campaignLog = (settings.campaignLog || []).slice(-49);
      settings.campaignLog.push({ at: new Date().toISOString(), channel: ch, recipients: recips.length, sent, failed });
      saveAll();
      // Meta's commonest refusal, in words the shop can act on: a template
      // name typed wrong fails every customer for the same reason.
      const known = ['bad_token', 'bad_phone_number_id', 'template_missing', 'template_paused', 'not_on_whatsapp', 'rate_limited'];
      let top = Object.keys(reasons).sort((a, b) => reasons[b] - reasons[a])[0];
      if (top === 'template_disabled') top = 'template_paused';
      const why = top ? ` (${t(known.includes(top) ? 'wab.reason.' + top : 'wab.reason.other')})` : '';
      res.textContent = `✓ ${t('camp.done') || 'Sent'}: ${sent}${failed ? ` · ${failed} ${t('camp.failed') || 'failed'}${why}` : ''}`;
      res.style.color = failed ? 'var(--warning)' : 'var(--success)';
      if (btn) btn.disabled = false;
      return false; // keep open to show the result
    },
  });
}

  const api = {
    renderClientBulkBar,
    toggleClientOwes,
    selectClients,
    applyClientTag,
    openClientTagDialog,
    getClientStats,
    renderClients,
    quoteForClient,
    generateIntakeForm,
    openClientHistory,
    openClientEditor,
    deleteClient,
    runPortalTakedowns,
    takeDownSyncedDeletes,
    takeDownLostCodes,
    forgetNamesOnTakedowns, pageOfAnotherShop, sayPageElsewhere, pageKnownElsewhere,
    takeDownDeletedPages,
    takeDownIfDeleted, heldAsItWentDown,
    unpublishRestored,
    saidUnpublished,
    exportClientData,
    checkRecurringOrders,
    checkSubscriptionBilling,
    openSubscriptionsModal,
    renderClientSuggestions,
    hideClientSuggestions,
    getClientTier,
    clientLoyaltyPoints,
    clientLoyaltyRedeemed,
    clientsOverRedeemed,
    clientLoyaltyAvailable,
    clientOrdersIndex,
    redeemLoyaltyPoints,
    exportClientsCsv,
    exportClientPortal,
    clientCompare,
    openCampaignModal,
  };
  if (typeof global.importClientsCsv === 'function') api.importClientsCsv = global.importClientsCsv;
  Object.assign(global, api);
  global.KhaytClients = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
