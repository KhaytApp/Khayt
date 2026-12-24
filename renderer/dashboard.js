/**
 * Dashboard tab: KPI row, studio panels, filament analytics, material usage chart.
 */
(function (global) {
const { html, rawHtml } = global.KhaytHtml || require('../lib/html-tag.js');
/* C2 PR 2b: the shared line icons (renderer/icons.js), or nothing: never an emoji. Bed Ready
 * replaces renderDashboard (bedready-home.js) and calls nothing else here, so no Bed Ready branch. */
/* C2: chart text drawn in SVG reads its type role (renderer/css/design-scale.css) the way CSS
 * would, so the type-scale ratchet sees it; without the roles (tests, Bed Ready) the old size. */
const _dFs = (role, fallback) => {
  try {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--fs-${role}`));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch { return fallback; }
};
const _dIco = (name, size) => {
  const svg = (typeof window !== 'undefined' && window.KhaytIcons) ? window.KhaytIcons.iconHtml(name, size || 15) : '';
  return svg ? html`<span class="pf-ico" aria-hidden="true">${svg}</span>` : '';
};

/* ============================================================
   Khayt Studio — dashboard & queue presentation
   ============================================================ */

/** Multi-site summary for print farms (Professional mode, 2+ locations). */
function buildFarmLocationOverview() {
  // Multi-location print-farm overview is Professional-only (hidden in simple + enthusiast).
  if (!KhaytTiers.isProMode(settings.mode) || locations.length < 2) return '';
  if (typeof orderLocationId !== 'function') return '';

  const todayStr = localDateStr(new Date());
  const rows = locations.map((loc) => {
    const locMachines = machines.filter(m => m.locationId === loc.id);
    const locOrders = printLog.filter(o => orderLocationId(o) === loc.id);
    const printing = locOrders.filter(o => o.status === 'printing').length;
    const pending = locOrders.filter(o => o.status === 'pending').length;
    const activeHrs = locOrders
      .filter(o => KhaytOrderStatus.isOpen(o))
      .reduce((s, o) => s + (+o.printTime || 0), 0);
    const todayRev = locOrders
      .filter(o => KhaytOrderStatus.isFinished(o) && o.date === todayStr)
      .reduce((s, o) => s + orderNetRevenueBase(o), 0);
    return { loc, printers: locMachines.length, printing, pending, activeHrs, todayRev };
  });

  const unassigned = printLog.filter(o => !orderLocationId(o) && KhaytOrderStatus.isOpen(o));
  const unassignedHrs = unassigned.reduce((s, o) => s + (+o.printTime || 0), 0);

  const cards = rows.map((r) => html`
    <button type="button" class="farm-loc-card card" data-act="filter-location" data-id="${r.loc.id}"
      style="text-align:start;padding:12px 14px;cursor:pointer;border:1px solid var(--border);${activeLocation === r.loc.id ? 'border-color:var(--primary);box-shadow:0 0 0 1px var(--primary);' : ''}">
      <div style="font-weight:600;font-size:var(--fs-body, 13px);margin-bottom:6px;">${r.loc.name}</div>
      <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);line-height:1.5;">
        ${r.printers} ${t('farm.loc_printers') || 'printers'}
        · ${r.printing} ${t('farm.loc_printing') || 'printing'}
        · ${r.pending} ${t('farm.loc_pending') || 'pending'}
      </div>
      <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:4px;">
        ${t('board.hours', { h: r.activeHrs.toFixed(1) })} ${t('farm.loc_queue') || 'in queue'}
        · ${t('farm.loc_today') || 'today'} ${fmtMoney(r.todayRev)}
      </div>
    </button>`);

  const unassignedHtml = unassigned.length
    ? html`<p style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin:8px 0 0;">
        ${t('farm.unassigned_jobs', { n: unassigned.length, h: unassignedHrs.toFixed(1) }) || `${unassigned.length} jobs (${unassignedHrs.toFixed(1)}h) not tied to a site printer yet`}
      </p>`
    : '';

  return html`
    <div class="dash-section farm-loc-overview pro-only" style="margin-bottom:14px;">
      <div class="row between wrap gap8" style="margin-bottom:10px;">
        <h3 class="dash-section-head" style="margin:0;">${t('farm.loc_overview') || 'Sites overview'}</h3>
        ${activeLocation ? html`<button type="button" class="btn small ghost" data-act="clear-location-filter">${t('loc.show_all')}</button>` : ''}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px;">${cards}</div>
      ${unassignedHtml}
    </div>`;
}

function buildSoloDashboardQuickRow(ctx) {
  const {
    expiringQuotes, nowPrinting, todayRev, receivables, todayStr,
  } = ctx;
  const intakeCount = waitingList.filter((w) => w.status === 'active' || w.status === 'reminded').length;
  const quotesCount = printLog.filter((o) => o.status === 'quote').length;
  const printingLabel = nowPrinting.length
    ? `${nowPrinting.length} · ${nowPrinting[0].project || nowPrinting[0].id}`
    : (t('dash.solo_idle') || 'Nothing printing');

  return html`
    <div class="solo-dash-quick card" style="padding:14px 16px;margin-bottom:14px;border:1px solid var(--border);">
      <div style="font-size:var(--fs-eyebrow, 11px);font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--text-muted);margin-bottom:10px;" data-i18n="dash.solo_title">Your shop today</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;">
        <button type="button" class="btn" data-act="goto-tab" data-tab="calculator-tab" style="justify-content:flex-start;text-align:start;">
          <span style="font-size:18px;">◎</span>
          <span class="col" style="gap:2px;align-items:flex-start;">
            <strong style="font-size:var(--fs-body, 13px);" data-i18n="dash.solo_new_quote">New quote</strong>
            <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);font-weight:400;" data-i18n="dash.solo_new_quote_sub">Calculator</span>
          </span>
        </button>
        <button type="button" class="btn ghost" data-act="goto-tab" data-tab="queue-tab" style="justify-content:flex-start;text-align:start;">
          ${_dIco('download', 18)}
          <span class="col" style="gap:2px;align-items:flex-start;">
            <strong style="font-size:var(--fs-body, 13px);">${t('waiting.title') || 'Job Intake'}</strong>
            <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);font-weight:400;">${intakeCount} ${t('dash.solo_active') || 'active'}</span>
          </span>
        </button>
        <button type="button" class="btn ghost" data-act="goto-tab" data-tab="queue-tab" style="justify-content:flex-start;text-align:start;">
          ${_dIco('clipboard', 18)}
          <span class="col" style="gap:2px;align-items:flex-start;">
            <strong style="font-size:var(--fs-body, 13px);">${t('dash.solo_quotes') || 'Open quotes'}</strong>
            <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);font-weight:400;">${quotesCount}</span>
          </span>
        </button>
        <div class="btn ghost" style="cursor:default;justify-content:flex-start;text-align:start;opacity:1;">
          <span style="font-size:18px;">▤</span>
          <span class="col" style="gap:2px;align-items:flex-start;">
            <strong style="font-size:var(--fs-body, 13px);">${t('dash.now_printing') || 'Printing'}</strong>
            <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);font-weight:400;">${printingLabel}</span>
          </span>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:12px;padding-top:10px;border-top:1px solid var(--border-soft);font-size:var(--fs-meta, 12px);">
        <span><strong>${fmtMoney(todayRev)}</strong> <span style="color:var(--text-muted);" data-i18n="dash.today_rev">today</span></span>
        ${receivables > 0 ? html`<span style="color:var(--warn);"><strong>${fmtMoney(receivables)}</strong> <span data-i18n="dash.receivables">due</span></span>` : ''}
        ${settings.onlineEnabled ? html`<button type="button" class="btn small" id="btnDashCopyIntake">${t('dash.solo_copy_intake') || 'Copy customer link'}</button>` : ''}
        ${expiringQuotes.length ? html`<button type="button" class="btn small ghost" data-act="goto-tab" data-tab="queue-tab">${t('dash.expiring_quotes')} (${expiringQuotes.length})</button>` : ''}
      </div>
    </div>`;
}

// Maker-tools quick row: one-click into the personal-core maker tools (Converter, Colour Studio,
// Print files) so they're discoverable from the dashboard, not just the side nav. These tabs are
// shown in every mode; this row surfaces them in the maker-centric tiers (enthusiast + simple).
function buildMakerToolsRow() {
  const card = (tab, icon, titleKey, titleFallback, subKey, subFallback) => html`
    <button type="button" class="btn ghost" data-act="goto-tab" data-tab="${tab}" style="justify-content:flex-start;text-align:start;">
      ${_dIco(icon, 18)}
      <span class="col" style="gap:2px;align-items:flex-start;">
        <strong style="font-size:var(--fs-body, 13px);">${t(titleKey) || titleFallback}</strong>
        <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);font-weight:400;">${t(subKey) || subFallback}</span>
      </span>
    </button>`;
  return html`
    <div class="maker-tools-quick card" style="padding:14px 16px;margin-bottom:14px;border:1px solid var(--border);">
      <div style="font-size:var(--fs-eyebrow, 11px);font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--text-muted);margin-bottom:10px;">${t('dash.maker_tools') || 'Maker tools'}</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px;">
        ${card('converter-tab', 'convert', 'tab.converter', 'Converter', 'dash.maker_convert_sub', '3MF / STL → any printer')}
        ${card('colorstudio-tab', 'palette', 'tab.colorstudio', 'Colour Studio', 'dash.maker_colour_sub', 'Plan multi-colour prints')}
        ${card('printfiles-tab', 'cube', 'tab.printfiles', 'Print files', 'dash.maker_files_sub', 'Your model library')}
      </div>
    </div>`;
}


/* ── "What needs me now" ───────────────────────────────────────────
 * The interruption line. Everything else on the dashboard is context you go
 * looking for; this is the one thing that has to reach the operator whether
 * they were looking or not, so it leads and it is the only element above the
 * fleet.
 *
 * It says nothing when nothing is wrong — deliberately. Colour is spent here
 * or it is not spent at all, which is what makes a red bar mean something.
 * The selection rules (and why a reconnecting printer is not in here) live in
 * lib/attention.js.
 */
/** The jobs with a Tabby/Tamara payment held off them, the job already paid (lib/bnpl-confirm.js, #3141). */
function bnplUnappliedOf(orders) {
  const confirm = typeof KhaytBnplConfirm !== 'undefined' ? KhaytBnplConfirm : null; // Bed Ready doesn't load it
  if (!confirm || !confirm.unappliedLinks) return [];
  const out = [];
  for (const o of Array.isArray(orders) ? orders : []) {
    const add = (l, extra) => { const got = confirm.paidIn(l); out.push({ order: o, provider: l.provider, amount: +got.amount || 0, currency: got.currency || '', ...extra }); };
    for (const l of confirm.unappliedLinks(o)) add(l);
    // Booked at the bare number by an older Khayt (100 SAR as 100 USD): to be checked by the shop.
    if (confirm.bookedBare && Array.isArray(o && o.bnplLinks)) {
      for (const x of confirm.bookedBare(o, { settings, clients: typeof clients !== 'undefined' ? clients : [] })) add(x.link, { bare: true });
    }
    // Something left to do at Tabby or Tamara (linkNotices).
    if (confirm.linkNotices && Array.isArray(o && o.bnplLinks)) {
      for (const n of confirm.linkNotices(o, { settings, clients: typeof clients !== 'undefined' ? clients : [], orders: typeof printLog !== 'undefined' ? printLog : orders })) add(n.link, { note: n.kind, amount: n.amount, asked: n.asked, currency: n.currency });
    }
  }
  return out;
}

/** The jobs whose invoice went to ZATCA with another currency's amounts as riyals (lib/zatca-qr.js). */
function zatcaForeignOf(orders) {
  const Z = typeof KhaytZatcaQr !== 'undefined' ? KhaytZatcaQr : null; // Bed Ready doesn't load it
  if (!Z || !Z.reportedForeign) return [];
  const log = (settings.zatcaPhase2 || {}).submissions;
  return (Array.isArray(orders) ? orders : []).map((o) => ({ order: o, ...Z.reportedForeign(o, settings, typeof clients !== 'undefined' ? clients : [], log) }))
    .filter((x) => x.currency);
}

/** The Salla and Zid orders that may be billed with the tax twice (lib/store-order-job.js billedOver). */
function storeOverOf(orders) {
  const J = typeof KhaytStoreOrderJob !== 'undefined' ? KhaytStoreOrderJob : null;
  if (!J || !J.billedOver || !KhaytTiers.showsBusiness(settings.mode)) return [];
  const ctx = { settings, clients: typeof clients !== 'undefined' ? clients : [], orders: typeof printLog !== 'undefined' ? printLog : orders };
  return (Array.isArray(orders) ? orders : []).map((o) => ({ order: o, ...J.billedOver(o, ctx) })).filter((x) => x.platform)
    .map((x) => ({ ...x, currency: KhaytOrderMoney.orderCurrency(x.order, ctx) }));
}
/** One line for it: the job, what it is billed, what the platform reported and the difference. */
function storeOverText(a) {
  const money = (n) => (/^[A-Z]{3}$/.test(String(a.currency || '')) ? fmtMoneyMinor(n, a.currency) : fmtMoney(n));
  return t(a.invoiced ? 'dash.attn_store_over_inv' : 'dash.attn_store_over', { name: a.name || a.id, service: t('secret.area.' + a.platform),
    billed: money(a.billed), total: money(a.reported), over: money(a.over) });
}

/** One line for a pay-later payment to look at, in the currency it was paid in. */
function bnplAttentionText(a) {
  if (a.note) return bnplNoticeText({ ...a, kind: a.note }, a.name || a.id);
  return t(a.bare ? 'dash.attn_bnpl_bare' : 'dash.attn_bnpl', { name: a.name || a.id, service: a.provider === 'tamara' ? 'Tamara' : 'Tabby',
    amount: /^[A-Z]{3}$/.test(String(a.currency || '')) ? fmtMoneyMinor(a.amount, a.currency) : String(a.amount) });
}

/** The jobs with an online payment left unrecorded for a currency mismatch (lib/portal-owner.js). */
function portalMismatchesOf(orders) {
  if (typeof KhaytPortalOwner === 'undefined' || !KhaytPortalOwner.unresolvedMismatches) return [];
  const out = [];
  for (const o of Array.isArray(orders) ? orders : []) {
    const first = KhaytPortalOwner.unresolvedMismatches(o)[0];
    if (first) out.push({ order: o, paidIn: first.paidIn, currency: first.currency });
  }
  return out;
}

function buildAttentionBar(attn, machineCount) {
  if (!attn) return '';

  if (!attn.count) {
    return html`<div class="dash-attn is-clear" role="status" aria-live="polite">
      <span class="dash-attn-n" aria-hidden="true">✓</span>
      <span class="dash-attn-lbl">${t('dash.attn_all_clear')}</span>
      <span class="dash-attn-why">${t('dash.attn_clear_why', { n: String(machineCount || 0) })}</span>
    </div>`;
  }

  const reason = (a) => {
    if (a.kind === 'machine') {
      return t(a.state === 'error' ? 'dash.attn_error' : 'dash.attn_offline', { name: a.name });
    }
    // A nozzle past the threshold the shop set. Named explicitly rather than
    // falling through to "overdue", which is about an ORDER's promised date and
    // would read as a late job on a machine that is printing perfectly well.
    if (a.kind === 'nozzle') {
      return t('dash.attn_nozzle', { name: a.name }) || `${a.name}: nozzle due for replacement`;
    }
    if (a.kind === 'portal_mismatch') return t('dash.attn_mismatch', { name: a.name || a.id, paid: a.paidIn, job: a.currency || '?' });
    if (a.kind === 'bnpl_unapplied') {
      return bnplAttentionText(a);
    }
    if (a.kind === 'zatca_currency') return t('dash.attn_zatca_currency', { name: a.name || a.id, currency: a.currency });
    if (a.kind === 'store_over') return storeOverText(a);
    if (a.kind === 'approval_held') return `${a.name || a.id}: ${a.line}`;
    // `file` is the printer's own text: words here, escaped where they are shown (html`` below).
    if (a.kind === 'print_unsure') return t(`dash.attn_print_${{ print_started: 'started', print_done: 'done' }[a.event] || 'stopped'}${a.held ? '_held' : a.jobs === 1 ? '_one' : ''}`, { name: a.name || a.id, n: a.jobs, job: a.job, file: a.file, stage: t(a.event === 'print_started' ? 'queue.printing' : 'queue.on_hold') });
    if (a.kind === 'portal') return t('dash.attn_portal', { name: a.name || a.id });
    return t('dash.attn_overdue', { name: a.name });
  };

  // Three reasons is what fits on one line at the narrowest supported width;
  // past that the count carries it and the queue has the detail.
  const shown = attn.items.slice(0, 3).map(reason);
  const rest = attn.items.length - shown.length;
  const why = shown.join(' · ') + (rest > 0 ? ` · +${rest}` : '');   // plain words: the tag escapes them
  const worst = attn.items.some(a => a.severity === 'crit') ? 'is-crit' : 'is-warn';

  return html`<div class="dash-attn ${worst}" role="status" aria-live="polite">
    <span class="dash-attn-n">${attn.count}</span>
    <span class="dash-attn-lbl">${t('dash.attn_need_you')}</span>
    <span class="dash-attn-why">${why}</span>
  </div>`;
}

function renderDashboard() {
  const el = $('#dashboardContent');
  if (!el) return;
  // The payment reminders card sits above every theme's dashboard (Figma 221:151).
  if (typeof renderRemindersDue === 'function') { try { renderRemindersDue(); } catch (e) { console.error('[reminders card]', e); } }
  if (document.body.classList.contains('khayt-workbench')
    && typeof KhaytWorkbench?.renderDashboard === 'function'
    && KhaytWorkbench.renderDashboard(el)) {
    updateTabBadges?.();
    renderLocationScopeBanner?.();
    return;
  }
  if (document.body.classList.contains('khayt-command')
    && typeof KhaytCommand?.renderDashboard === 'function'
    && KhaytCommand.renderDashboard(el)) {
    updateTabBadges?.();
    renderLocationScopeBanner?.();
    return;
  }
  if (document.body.classList.contains('khayt-vivid')
    && typeof KhaytVivid?.renderDashboard === 'function'
    && KhaytVivid.renderDashboard(el)) {
    updateTabBadges?.();
    renderLocationScopeBanner?.();
    return;
  }
  if (document.body.classList.contains('khayt-meridian')
    && typeof KhaytMeridian?.renderDashboard === 'function'
    && KhaytMeridian.renderDashboard(el)) {
    updateTabBadges?.();
    renderLocationScopeBanner?.();
    return;
  }
  if (document.body.classList.contains('khayt-flow')
    && typeof KhaytFlow?.renderDashboard === 'function'
    && KhaytFlow.renderDashboard(el)) {
    updateTabBadges?.();
    renderLocationScopeBanner?.();
    return;
  }
  if (document.body.classList.contains('khayt-foreman')
    && typeof KhaytForeman?.renderDashboard === 'function'
    && KhaytForeman.renderDashboard(el)) {
    updateTabBadges?.();
    renderLocationScopeBanner?.();
    return;
  }

  const dashOrders = typeof orderMatchesActiveLocation === 'function'
    ? printLog.filter(orderMatchesActiveLocation)
    : printLog;
  const dashMachines = typeof machineMatchesActiveLocation === 'function'
    ? machines.filter(machineMatchesActiveLocation)
    : machines;

  renderLocationScopeBanner?.();

  // Location-scoped, so the bar never interrupts you about a printer in a shop
  // you aren't currently looking at.
  const attn = (typeof KhaytAttention !== 'undefined')
    ? KhaytAttention.selectAttention({
      machines: dashMachines,
      orders: dashOrders,
      statusCache: (typeof machineStatusCache !== 'undefined' ? machineStatusCache : {}),
      now: Date.now(),
      // A nozzle past the threshold the shop set belongs on the one screen they
      // leave open. Passed in rather than reached for: lib/attention.js is pure.
      nozzleWear: (m) => KhaytNozzleWear.nozzleWear(printLog, m, settings),
      // Online payments left unrecorded for a currency mismatch: said until they are recorded.
      portalMismatch: portalMismatchesOf(dashOrders),
      bnplUnapplied: bnplUnappliedOf(dashOrders),
      zatcaForeign: zatcaForeignOf(dashOrders),
      storeOver: storeOverOf(dashOrders),
      heldApprovals: typeof heldApprovalsOf === 'function' ? heldApprovalsOf(dashOrders) : [],
      // Customer pages the cloud refused (#3054 review): said where the owner looks, not only on the job.
      portalNotUpdated: (typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh.pagesNotUpdated)
        ? KhaytPortalRefresh.pagesNotUpdated(dashOrders) : [],
    })
    : null;

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayStr = localDateStr(today);

  // Monthly goal
  const thisMonthStr = localMonthStr(today);
  // `KhaytKpiRows.tradeRevenue`: the one rule both apps' goal bars read —
  // finished, not voided, not Not business, net of tax. This summed every
  // finished job's gross price, voided ones and the shop's own prints too.
  const _trade = (d) => {
    const [from, to] = KhaytKpiRows.bounds('month', d);
    return KhaytKpiRows.tradeRevenue({ orders: printLog, settings, clients, from, to,
      known: (typeof KhaytCurrencies !== 'undefined' && KhaytCurrencies.CURRENCIES) || undefined });
  };
  const monthlyRev   = _trade(today);

  // QW8: Previous month revenue for delta chip
  const prevMonthDate = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const prevMonthRev = _trade(prevMonthDate);
  const revDeltaPct = prevMonthRev > 0 ? ((monthlyRev - prevMonthRev) / prevMonthRev * 100) : null;
  const revDeltaHtml = revDeltaPct !== null
    ? html`<span class="delta-chip ${revDeltaPct >= 0 ? 'delta-up' : 'delta-down'}" style="font-size:var(--fs-eyebrow, 10px);padding:1px 6px;border-radius:var(--r-md, 10px);margin-inline-start:6px;font-weight:600;background:${revDeltaPct >= 0 ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)'};color:${revDeltaPct >= 0 ? 'var(--success)' : 'var(--danger)'};">${revDeltaPct >= 0 ? '▲' : '▼'} ${Math.abs(revDeltaPct).toFixed(0)}%</span>`
    : '';

  // Revenue forecast: project month-end based on daily rate so far
  const dayOfMonth = today.getDate();
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const forecastRev = dayOfMonth > 0 && dayOfMonth < daysInMonth
    ? Math.round((monthlyRev / dayOfMonth) * daysInMonth)
    : monthlyRev;
  const forecastHtml = dayOfMonth < daysInMonth && monthlyRev > 0
    ? html`<span style="font-size:var(--fs-eyebrow, 10px);padding:1px 7px;border-radius:var(--r-md, 10px);margin-inline-start:6px;font-weight:600;background:rgba(99,102,241,0.15);color:#818cf8;" title="${t('dash.forecast_tip')}">${t('dash.forecast')} ${fmtPrice(forecastRev)}</span>`
    : '';

  // 30-day daily revenue sparkline data
  const sparkDays = 30;
  const sparkData = [];
  for (let d = sparkDays - 1; d >= 0; d--) {
    const dd = new Date(today); dd.setDate(dd.getDate() - d);
    const ds = localDateStr(dd);
    const dayRev = printLog
      .filter(o => KhaytOrderStatus.isFinished(o) && o.date === ds)
      .reduce((s, o) => s + orderNetRevenueBase(o), 0);
    sparkData.push(dayRev);
  }
  const sparkMax = Math.max(...sparkData, 1);
  const sparkW = 200, sparkH = 40;
  const sparkPts = sparkData.map((v, i) => {
    const x = Math.round((i / (sparkDays - 1)) * sparkW);
    const y = Math.round(sparkH - (v / sparkMax) * sparkH * 0.9);
    return `${x},${y}`;
  }).join(' ');
  const sparkHtml = html`
    <div style="display:inline-flex;align-items:center;gap:8px;margin-top:8px;">
      <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('dash.sparkline_30d')}</span>
      <svg width="${sparkW}" height="${sparkH}" style="display:block;overflow:visible;">
        <polyline points="${sparkPts}" fill="none" stroke="var(--primary)" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" opacity="0.8"/>
        <circle cx="${sparkData.map((v,i)=>Math.round((i/(sparkDays-1))*sparkW)).slice(-1)[0]}" cy="${Math.round(sparkH-(sparkData[sparkData.length-1]/sparkMax)*sparkH*0.9)}" r="3" fill="var(--primary)"/>
      </svg>
    </div>`;

  // Stats
  const active   = printLog.filter(o => KhaytOrderStatus.isOpen(o));
  const todayDone = printLog.filter(o => KhaytOrderStatus.isFinished(o) && o.date === todayStr);
  const todayRev  = todayDone.reduce((s, o) => s + orderNetRevenueBase(o), 0);
  const todayNew = printLog.filter(o => o.date === todayStr && !KhaytOrderStatus.isFinished(o));
  const todayMatG = inventory.reduce((s, item) =>
    s + (item.usageHistory || [])
      .filter(h => h.date === todayStr)
      .reduce((a, h) => a + (+h.weightUsed || 0), 0), 0);
  const nowPrinting = printLog.filter(o => o.status === 'printing');
  const receivables = printLog
    .filter(o => (payStatus(o)) !== 'paid')
    .reduce((s, o) => s + orderOwedBase(o), 0);

  // Quotes expiring soon (≤ 2 days) or already expired
  const today0 = new Date(); today0.setHours(0,0,0,0);
  const expiringQuotes = printLog
    .filter(o => o.status === 'quote' && o.quoteExpiresAt)
    .filter(o => Math.round((new Date(o.quoteExpiresAt + 'T00:00:00') - today0) / 86400000) <= 2)
    .sort((a, b) => (a.quoteExpiresAt || '').localeCompare(b.quoteExpiresAt || ''));

  // Quotes due for a gentle follow-up nudge (pure selector — see lib/quote-followup.js).
  // Restricted to the active location and scoped by the configurable follow-up window/dedupe.
  const followUpQuotes = (typeof KhaytQuoteFollowUp !== 'undefined'
    ? KhaytQuoteFollowUp.selectQuotesDueForFollowUp(dashOrders, settings, Date.now())
    : []);

  // Due-date buckets (non-completed only)
  // Not a cancelled job: it keeps its due date but is nobody's work any more.
  const withDue = printLog.filter(o => o.dueDate && !KhaytOrderStatus.isFinished(o) && o.status !== 'cancelled');
  const overdue  = withDue.filter(o => new Date(o.dueDate + 'T00:00:00') < today).sort((a,b) => a.dueDate.localeCompare(b.dueDate));
  const dueSoon  = withDue.filter(o => {
    const d = new Date(o.dueDate + 'T00:00:00');
    const diff = Math.round((d - today) / 86400000);
    return diff >= 0 && diff <= 3;
  }).sort((a,b) => a.dueDate.localeCompare(b.dueDate));

  // Unpaid orders
  const unpaid = printLog.filter(o => (payStatus(o)) !== 'paid' && KhaytOrderStatus.isFinished(o))
    .slice(0, 5);

  // Receivables aging (all non-fully-paid orders)
  const unpaidOrders = printLog.filter(o => payStatus(o) !== 'paid' && !o.voidedAt);
  const agingBuckets = { c0_30: { count: 0, amount: 0 }, c31_60: { count: 0, amount: 0 }, c61_90: { count: 0, amount: 0 }, c91plus: { count: 0, amount: 0 } };
  for (const o of unpaidOrders) {
    const owed = orderOwedBase(o);
    if (owed <= 0) continue;
    const age = Math.round((today - new Date(o.date + 'T00:00:00')) / 86400000);
    if (age <= 30)      { agingBuckets.c0_30.count++;   agingBuckets.c0_30.amount   += owed; }
    else if (age <= 60) { agingBuckets.c31_60.count++;  agingBuckets.c31_60.amount  += owed; }
    else if (age <= 90) { agingBuckets.c61_90.count++;  agingBuckets.c61_90.amount  += owed; }
    else                { agingBuckets.c91plus.count++;  agingBuckets.c91plus.amount += owed; }
  }

  const orderCard = (o, badge) => {
    const isUnpaid = payStatus(o) !== 'paid' && !priceIsTbd(o);
    const client = o.clientId ? clientById(o.clientId) : null;
    const hasPhone = !!(client?.phone || '').trim();
    const reminderBtn = (isUnpaid && hasPhone)
      ? html`<button class="btn small ghost" data-act="pay-remind" data-id="${o.id}" title="${t('pay.remind_btn')}" aria-label="${t('pay.remind_btn')}">${_dIco('bell')}</button>`
      : '';
    return html`
    <div class="dash-order-row">
      <div class="dash-order-info">
        <strong>${o.project || t('inv.walk_in')}</strong>
        <span class="dash-order-id">${jobRef(o)}</span>
      </div>
      <div class="dash-order-meta">
        ${badge}
        <span class="badge ${o.status}">${t('queue.' + o.status)}</span>
        <span class="dash-price">${fmtJobPrice(o)}</span>
        ${reminderBtn}
        <button class="btn small" data-act="edit-log" data-id="${o.id}">${t('common.edit')}</button>
      </div>
    </div>`;
  };

  const noItems = (key) => html`<p class="dash-empty">${t(key)}</p>`;

  // Both branches of the ternaries these replaced were identical: shopField()
  // resolves the shop's content languages itself, so there is nothing to pick.
  const dashBizPrimary   = shopField('biz');
  // The shop's name in the OTHER language it writes, whichever two those are.
  const dashBizSecondary = settings[KhaytContentLanguages.fieldKey('biz', KhaytContentLanguages.contentLangs(settings)[1] || 'ar')] || '';
  const dashTagline      = shopField('tagline');

  // Stale order alerts
  const staleOrders = getStaleOrders().filter(o =>
    typeof orderMatchesActiveLocation !== 'function' || orderMatchesActiveLocation(o));
  const staleHtml = staleOrders.length === 0 ? '' : html`
    <div class="card" style="margin-bottom:16px; border-inline-start:3px solid var(--warning);">
      <h3 class="card-head" style="margin-bottom:10px;"><span class="swatch" style="background:var(--warning);"></span>
        ${t('dash.stale_title') || 'Orders Stalled'}
        <span class="count" style="background:var(--warning);color:#000;margin-inline-start:8px;">${staleOrders.length}</span>
      </h3>
      ${staleOrders.slice(0, 5).map(o => {
        const threshold = (settings.staleHours || {})[o.status] || 24;
        const lastAt = (o.statusHistory?.length ? o.statusHistory[o.statusHistory.length-1].at : o.printingStartedAt || o.date + 'T00:00:00Z');
        const hoursAgo = Math.round((Date.now() - new Date(lastAt).getTime()) / 3600000);
        return html`<div class="dash-order-row">
          <div class="dash-order-info">
            <strong>${o.project || t('inv.walk_in')}</strong>
            <span class="dash-order-id">${jobRef(o)}</span>
          </div>
          <div class="dash-order-meta">
            <span class="badge ${o.status}">${t('queue.' + o.status)}</span>
            <span style="font-size:var(--fs-eyebrow, 11px); color:var(--warning);">${_dIco('clock', 12)}${t('board.hours', { h: hoursAgo })} (>${t('board.hours', { h: threshold })})</span>
          </div>
        </div>`;
      })}
      ${staleOrders.length > 5 ? html`<div style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);padding:6px 0;">${t('dash.more_n', { n: staleOrders.length - 5 })}</div>` : ''}
    </div>`;


  const soloQuickRow = settings.mode === 'simple'
    ? buildSoloDashboardQuickRow({
      expiringQuotes, nowPrinting, todayRev, receivables, todayStr,
    })
    : '';

  // Maker-tools shortcuts — surfaced in the maker-centric tiers (enthusiast + simple), where
  // discovering the Converter / Colour Studio / Print-files tools matters most.
  const makerToolsRow = (settings.mode === 'enthusiast' || settings.mode === 'simple')
    ? buildMakerToolsRow()
    : '';

  // Enthusiast (hobbyist) mode has NO commerce — hide every money/orders/quotes/
  // receivables surface. Personal sections (printers, filament, queue, waste) stay.
  const biz = (typeof KhaytTiers !== 'undefined')
    ? KhaytTiers.showsBusiness(settings.mode)
    : settings.mode !== 'enthusiast';

  el.innerHTML = html`<div class="khayt-dash col gap16 fade">
    <div class="dash-hero khayt-dash-hero">
      <div class="dash-hero-brand">
        <div class="dash-hero-logo">${safeBizLogo() ? html`<img src="${safeBizLogo()}" alt="logo">` : /* vouched: invoicing.js's fixed brand mark */ rawHtml(BRAND_MARK_SVG)}</div>
        <div class="dash-hero-info">
          <div class="dash-hero-name">${dashBizPrimary || 'Khayt'}</div>
          ${dashBizSecondary ? html`<div class="dash-hero-name-sec">${dashBizSecondary}</div>` : ''}
          ${dashTagline ? html`<div class="dash-hero-tagline">${dashTagline}</div>` : ''}
        </div>
      </div>
      <div class="dash-hero-right">
        <span class="dash-greeting">${t('dash.greeting')}</span>
        <span class="dash-date">${today.toLocaleDateString(localeTag(), { weekday:'long', year:'numeric', month:'long', day:'numeric' })}</span>
        <button class="btn small" data-act="ask-ai" style="margin-top:8px;">${t('ai.assistant_btn') || 'Ask AI'}</button>
      </div>
    </div>

    <div id="locationScopeBannerDash" class="location-scope-banner" style="display:none;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:4px;padding:8px 12px;background:var(--bg-elev);border:1px solid var(--border);border-radius:var(--radius);"></div>
    ${buildAttentionBar(attn, dashMachines.length)}
    ${renderDashLivePrinters()}
    ${buildFarmLocationOverview()}
    ${soloQuickRow}
    ${makerToolsRow}

    ${(todayDone.length > 0 || todayNew.length > 0 || nowPrinting.length > 0) ? html`
    <div class="dash-section" style="margin-bottom:14px;padding:12px 16px;background:var(--bg-card);border-radius:var(--radius);border:1px solid var(--border-soft);">
      <h3 class="dash-section-head" style="margin-bottom:10px;">${t('dash.today_title')}</h3>
      <div style="display:flex;flex-wrap:wrap;gap:16px;">
        <div style="display:flex;flex-direction:column;align-items:center;min-width:72px;">
          <span style="font-size:var(--fs-figure, 22px);font-weight:700;color:${todayDone.length > 0 ? 'var(--success)' : 'var(--text-muted)'};">${todayDone.length}</span>
          <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('dash.today_done')}</span>
        </div>
        ${biz && todayDone.length > 0 ? html`<div style="display:flex;flex-direction:column;align-items:center;min-width:90px;">
          <span style="font-size:var(--fs-figure, 22px);font-weight:700;color:var(--primary);">${fmtMoney(todayRev)}</span>
          <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('dash.today_rev')}</span>
        </div>` : ''}
        ${todayNew.length > 0 ? html`<div style="display:flex;flex-direction:column;align-items:center;min-width:72px;">
          <span style="font-size:var(--fs-figure, 22px);font-weight:700;color:var(--text);">${todayNew.length}</span>
          <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('dash.today_new')}</span>
        </div>` : ''}
        ${nowPrinting.length > 0 ? html`<div style="display:flex;flex-direction:column;align-items:center;min-width:72px;">
          <span style="font-size:var(--fs-figure, 22px);font-weight:700;color:var(--warning);">${nowPrinting.length}</span>
          <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('dash.now_printing')}</span>
        </div>` : ''}
        ${todayMatG > 0 ? html`<div style="display:flex;flex-direction:column;align-items:center;min-width:90px;">
          <span style="font-size:var(--fs-figure, 22px);font-weight:700;color:var(--text);">${t('ca.grams', { n: Math.round(todayMatG) })}</span>
          <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('dash.today_mat')}</span>
        </div>` : ''}
      </div>
      ${biz && todayDone.length > 0 ? html`<div style="margin-top:10px;border-top:1px solid var(--border-soft);padding-top:8px;">${todayDone.slice(0, 5).map(o => html`<div style="display:flex;justify-content:space-between;align-items:center;padding:3px 0;font-size:var(--fs-meta, 12.5px);">
          <span style="color:var(--text);">${o.project || t('inv.walk_in')}</span>
          <span style="color:var(--success);font-weight:600;">${fmtJobPrice(o)}</span>
        </div>`)}${todayDone.length > 5 ? html`<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:4px;">${t('dash.more_n', { n: todayDone.length - 5 })}</div>` : ''}</div>` : ''}
    </div>` : ''}

    ${biz && settings.monthlyGoal > 0 ? (() => {
      const earned = (monthlyRev / settings.monthlyGoal) * 100, pct = Math.min(100, earned);
      const monthName = today.toLocaleDateString(localeTag(), { month: 'long' });
      const col = pct >= 100 ? 'var(--success)' : pct >= 60 ? 'var(--primary)' : 'var(--warning)';
      return html`
        <div class="dash-goal">
          <div class="dash-goal-top">
            <span class="dash-goal-label">${monthName} ${t('dash.goal')}</span>
            <span class="dash-goal-nums">${fmtMoney(monthlyRev)}${revDeltaHtml}${forecastHtml} / ${fmtPrice(settings.monthlyGoal)} · ${Math.round(earned)}%</span>
          </div>
          <div class="dash-goal-bar"><div class="dash-goal-fill" style="width:${pct}%; background:${col};"></div></div>
          ${sparkHtml}
        </div>`;
    })() : ''}

    ${renderDashFilament()}

    ${machines.length > 0 ? (() => {
      const activeOrds = printLog.filter(o => KhaytOrderStatus.isOpen(o));
      const WORK_HRS_PER_DAY = Math.max(1, avgDailyWorkingHours()); // use configured working hours
      // Feature 1: Per-machine clearance forecast
      const machRows = activeMachines().map(m => {
        const mJobs  = activeOrds.filter(o => o.machineId === m.id);
        const mHrs   = mJobs.reduce((s, o) => s + +o.printTime, 0);
        const estDays = mHrs > 0 ? Math.ceil(mHrs / WORK_HRS_PER_DAY) : 0;
        const clearHtml = estDays > 0
          ? html` · <span style="color:var(--text-muted);">${t('dash.est_clear', { n: estDays })}</span>`
          : '';
        return html`<div class="dash-mach-row">
          <span class="dash-mach-dot" style="background:${safeCssColor(m.color)};"></span>
          <span class="dash-mach-name">${m.name}</span>
          <span class="dash-mach-stat">${mJobs.length} ${t('dash.mach_jobs')} · ${mHrs.toFixed(1)} ${t('common.hours')}${clearHtml}</span>
        </div>`;
      });
      const unassigned = activeOrds.filter(o => !o.machineId);
      if (unassigned.length > 0) {
        const uHrs = unassigned.reduce((s, o) => s + +o.printTime, 0);
        const uDays = uHrs > 0 ? Math.ceil(uHrs / WORK_HRS_PER_DAY) : 0;
        const uClearHtml = uDays > 0
          ? html` · <span style="color:var(--text-muted);">${t('dash.est_clear', { n: uDays })}</span>`
          : '';
        machRows.push(html`<div class="dash-mach-row">
          <span class="dash-mach-dot" style="background:var(--text-muted);"></span>
          <span class="dash-mach-name">${t('dash.unassigned')}</span>
          <span class="dash-mach-stat">${unassigned.length} ${t('dash.mach_jobs')} · ${uHrs.toFixed(1)} ${t('common.hours')}${uClearHtml}</span>
        </div>`);
      }
      return html`<div class="dash-section" style="margin-bottom:14px;">
        <h3 class="dash-section-head">${t('dash.machine_load')}</h3>
        ${machRows}
      </div>`;
    })() : ''}

    ${(() => {
      const lowSpools = inventory.filter(i => i.weight <= (i.reorderPoint ?? settings.lowStockThreshold));
      if (lowSpools.length === 0) return '';
      return html`<div class="dash-low-stock">
        <span class="dash-low-stock-icon">⚠</span>
        <span class="dash-low-stock-label">${t('dash.low_stock_alert')}</span>
        <span class="dash-low-stock-items">${lowSpools.map(i =>
          html`<span class="dash-low-spool">${/* vouched: app-helpers.js colourSwatchHtml, a safeCssColor swatch */ rawHtml(colourSwatchHtml(i.color, 8))} ${[i.material, spoolColourWord(i)].filter(Boolean).join(' ')} (${t('ca.grams', { n: Math.round(i.weight) })})</span>`
        )}</span>
        <button class="btn small" data-act="reorder-suggest" style="margin-inline-start:8px;">${t('reorder.suggest_btn') || 'Reorder suggestions'}</button>
      </div>`;
    })()}

    ${(() => {
      const lowPkg = consumables.filter(c => c.isPackaging && (c.stock || 0) <= (c.minStock || 0));
      if (lowPkg.length === 0) return '';
      return html`<div class="dash-low-stock">
        <span class="dash-low-stock-icon">${_dIco('box', 16)}</span>
        <span class="dash-low-stock-label">${t('cons.packaging_badge')} — ${t('dash.low_stock_alert')}</span>
        <span class="dash-low-stock-items">${lowPkg.map(c =>
          html`<span class="dash-low-spool">${c.name}: ${c.stock || 0} ${c.unit || ''}</span>`
        )}</span>
      </div>`;
    })()}

    ${(() => {
      const maintMachines = activeMachines().filter(m => {
        const s = machineServiceStatus(m);
        return s.due || s.warning;
      });
      // Feature 4: Nozzle replace alerts
      // Wear, not raw grams, and against the threshold the model resolves — a
      // machine with no gramsThreshold set used to be excluded outright by
      // `> 0`, so the one shop most likely to have left the field alone was the
      // one that never got the warning. installedAt still gates it: a nozzle
      // nobody has ever logged has no window to measure.
      const nozzleAlerts = machines.filter(m => m.nozzle?.installedAt && KhaytNozzleWear.nozzleWear(printLog, m, settings).over);
      const totalAlerts = maintMachines.length + nozzleAlerts.length;
      if (totalAlerts === 0) return '';
      return html`<div class="dash-section dash-maint-section pro-only">
        <h3 class="dash-section-head" style="color:var(--danger);">${t('dash.maint_title')} (${totalAlerts})</h3>
        ${maintMachines.map(m => {
          const s = machineServiceStatus(m);
          const badge = s.due
            ? html`<span class="due-badge overdue">${t('mach.service_due')}</span>`
            : html`<span class="due-badge due-soon">${t('mach.service_warn')}</span>`;
          return html`<div class="dash-order-row">
            <div class="dash-order-info">
              <span class="machine-dot" style="background:${safeCssColor(m.color)};display:inline-block;width:10px;height:10px;border-radius:50%;margin-inline-end:6px;vertical-align:middle;"></span>
              <strong>${m.name}</strong>
              <span class="dash-order-id">${t('dash.svc_hours', { h: t('board.hours', { h: s.hours.toFixed(1) }), every: t('board.hours', { h: s.interval }) })}</span>
            </div>
            <div class="dash-order-meta">
              ${badge}
              <button class="btn small primary" data-act="log-service" data-id="${m.id}">${t('mach.log_service')}</button>
            </div>
          </div>`;
        })}
        ${nozzleAlerts.map(m => {
          const nz = KhaytNozzleWear.nozzleWear(printLog, m, settings);
          return html`<div class="dash-order-row">
            <div class="dash-order-info">
              <span class="machine-dot" style="background:${safeCssColor(m.color)};display:inline-block;width:10px;height:10px;border-radius:50%;margin-inline-end:6px;vertical-align:middle;"></span>
              <strong>${m.name}</strong>
              <span class="dash-order-id">${_dIco('nozzle', 12)}${t('ca.grams', { n: nz.wear.toFixed(0) })} / ${t('ca.grams', { n: nz.threshold })}${nz.abrasive && nz.worst ? ` · ${t('ca.grams', { n: nz.grams.toFixed(0) })} ${t('mach.nozzle_printed') || 'printed'}, ${nz.worst.material} ${nz.worst.mult}×` : ''}</span>
            </div>
            <div class="dash-order-meta">
              <span class="due-badge overdue">${t('mach.nozzle_replace')}</span>
              <button class="btn small ghost" data-act="log-nozzle-change" data-id="${m.id}">${t('mach.log_nozzle')}</button>
            </div>
          </div>`;
        })}
      </div>`;
    })()}

    ${(() => {
      const sevenDays = new Date(today); sevenDays.setDate(sevenDays.getDate() + 7);
      const dueClients = clients.filter(c => {
        const rec = c.recurring;
        if (!rec?.enabled || rec.paused || !rec.nextDue) return false;
        const nd = new Date(rec.nextDue + 'T00:00:00');
        return nd <= sevenDays;
      }).sort((a, b) => a.recurring.nextDue.localeCompare(b.recurring.nextDue));
      if (dueClients.length === 0) return '';
      return html`<div class="dash-section pro-only" style="border-inline-start:3px solid var(--primary); padding-inline-start:12px;">
        <h3 class="dash-section-head" style="color:var(--primary);">${t('dash.recurring_due')} (${dueClients.length})</h3>
        ${dueClients.map(c => {
          const nd = new Date(c.recurring.nextDue + 'T00:00:00');
          const daysLeft = Math.round((nd - today) / 86400000);
          const badge = daysLeft < 0
            ? html`<span class="due-badge overdue">${t('dash.recurring_overdue')}</span>`
            : daysLeft === 0
              ? html`<span class="due-badge due-today">${t('dash.recurring_today')}</span>`
              : html`<span class="due-badge due-soon">${t('dash.recurring_in', { n: daysLeft })}</span>`;
          const dn = localName(c);
          return html`<div class="dash-order-row">
            <div class="dash-order-info">
              <strong>${dn}</strong>
              <span class="dash-order-id">${t('rec.interval.' + (c.recurring.interval || 'monthly'))}</span>
            </div>
            <div class="dash-order-meta">
              ${badge}
              <button class="btn small primary" data-act="cl-quote" data-id="${c.id}">${t('dash.recurring_start')}</button>
            </div>
          </div>`;
        })}
      </div>`;
    })()}

    ${biz && overdue.length > 0 ? html`
    <div class="dash-section">
      <h3 class="dash-section-head overdue-head">${t('dash.overdue_section')} (${overdue.length})</h3>
      ${overdue.map(o => orderCard(o, /* vouched: app-helpers.js escapes the label */ rawHtml(formatDueDateBadge(o.dueDate))))}
    </div>` : ''}

    ${biz ? html`<div class="dash-section">
      <h3 class="dash-section-head">${t('dash.due_soon_section')}</h3>
      ${dueSoon.length > 0 ? dueSoon.map(o => orderCard(o, /* vouched: app-helpers.js escapes the label */ rawHtml(formatDueDateBadge(o.dueDate)))) : noItems('dash.no_due_soon')}
    </div>` : ''}

    ${staleHtml}

    ${biz ? html`<div class="dash-section">
      <h3 class="dash-section-head">${t('dash.unpaid_section')}</h3>
      ${unpaid.length > 0 ? unpaid.map(o => orderCard(o, /* vouched: order-flows.js escapes the label */ rawHtml(paymentBadge(o)))) : noItems('dash.no_unpaid')}
    </div>` : ''}

    ${biz && unpaidOrders.length > 0 ? (() => {
      const agingCell = (label, bucket, urgency) => {
        if (bucket.count === 0) return '';
        const col = urgency === 'high' ? 'var(--danger)' : urgency === 'med' ? 'var(--warning)' : 'var(--text-dim)';
        return html`<div class="aging-bucket">
          <div class="aging-label">${label}</div>
          <div class="aging-count" style="color:${col};">${bucket.count}</div>
          <div class="aging-amount">${fmtPrice(bucket.amount)}</div>
        </div>`;
      };
      return html`<div class="dash-section">
        <h3 class="dash-section-head">${t('dash.aging_title')}</h3>
        <div class="aging-grid">
          ${agingCell(t('dash.aging_0_30'), agingBuckets.c0_30, 'ok')}
          ${agingCell(t('dash.aging_31_60'), agingBuckets.c31_60, 'low')}
          ${agingCell(t('dash.aging_61_90'), agingBuckets.c61_90, 'med')}
          ${agingCell(t('dash.aging_91plus'), agingBuckets.c91plus, 'high')}
        </div>
      </div>`;
    })() : ''}

    ${biz && followUpQuotes.length > 0 ? html`
    <div class="dash-section" style="border-inline-start:3px solid var(--warning); padding-inline-start:12px;">
      <h3 class="dash-section-head" style="color:var(--warning);">${t('dash.expiring_quotes')} (${followUpQuotes.length})</h3>
      ${followUpQuotes.map(q => {
        const daysLeft = Math.round((new Date(q.quoteExpiresAt + 'T00:00:00') - today0) / 86400000);
        const badge = daysLeft < 0
          ? html`<span class="due-badge overdue">${t('quote.expired')}</span>`
          : html`<span class="due-badge due-soon">${t('quote.expires_in', { n: daysLeft })}</span>`;
        const client = q.clientId ? clientById(q.clientId) : null;
        const hasPhone = !!(client?.phone || '').trim();
        const sentCount = +q.followUpCount || 0;
        const sentChip = sentCount > 0
          ? html`<span style="font-size:var(--fs-eyebrow, 10.5px);color:var(--text-muted);" title="${t('quote.followup_count', { n: sentCount })}">✓${sentCount}</span>`
          : '';
        const followBtn = hasPhone
          ? html`<button class="btn small ghost" data-act="quote-followup" data-id="${q.id}" title="${t('quote.followup_btn')}">${t('quote.followup_btn')}</button>`
          : html`<span style="font-size:var(--fs-eyebrow, 10.5px);color:var(--text-muted);">${t('quote.followup_no_phone')}</span>`;
        return html`<div class="dash-order-row">
          <div class="dash-order-info">
            <strong>${q.project || t('inv.walk_in')}</strong>
            <span class="dash-order-id">${jobRef(q)}${client ? ' · ' + localName(client) : ''}</span>
          </div>
          <div class="dash-order-meta">
            ${badge}
            ${sentChip}
            <span class="dash-price">${fmtJobPrice(q)}</span>
            ${followBtn}
            <button class="btn small" data-act="edit-log" data-id="${q.id}">${t('common.edit')}</button>
          </div>
        </div>`;
      })}
    </div>` : ''}

    ${(() => {
      const sevenDaysFromNow = todayPlusDays(7);
      const paymentsDue = [];
      for (const o of printLog) {
        if (!o.instalments) continue;
        const client = o.clientId ? clientById(o.clientId) : null;
        o.instalments.forEach((inst, i) => {
          if (!inst.paidAt && inst.dueDate && inst.dueDate <= sevenDaysFromNow) {
            paymentsDue.push({ order: o, inst, instIndex: i, client });
          }
        });
      }
      if (paymentsDue.length === 0) return '';
      return html`<div class="dash-section pro-only" style="border-inline-start:3px solid var(--primary); padding-inline-start:12px; margin-bottom:14px;">
        <h3 class="dash-section-head" style="color:var(--primary);">${t('dash.payments_due')} (${paymentsDue.length})</h3>
        ${paymentsDue.map(({ order: o, inst, instIndex, client }) => {
          const clientName = client ? localName(client) : (o.project || jobRef(o));
          const daysUntil = Math.round((new Date(inst.dueDate + 'T00:00:00') - new Date(new Date().setHours(0,0,0,0))) / 86400000);
          const badge = daysUntil < 0
            ? html`<span class="due-badge overdue">${t('oe.due_overdue', { n: Math.abs(daysUntil) })}</span>`
            : daysUntil === 0
              ? html`<span class="due-badge due-today">${t('oe.due_today')}</span>`
              : html`<span class="due-badge due-soon">${t('oe.due_soon', { n: daysUntil })}</span>`;
          return html`<div class="dash-order-row">
            <div class="dash-order-info">
              <strong>${clientName}</strong>
              <span class="dash-order-id">${jobRef(o)} · ${inst.note || ''} · ${fmtPrice(inst.amount || 0)}</span>
            </div>
            <div class="dash-order-meta">
              ${badge}
              ${client?.phone ? html`<button class="btn small ghost" data-act="remind-instalment" data-order-id="${o.id}" data-inst-index="${instIndex}" title="${t('dash.inst_remind')}" aria-label="${t('dash.inst_remind')}">${_dIco('message')}</button>` : ''}
            </div>
          </div>`;
        })}
      </div>`;
    })()}

    <div id="capacityGaugeSection"></div>

    <div id="breakEvenSection" class="pro-only" style="margin-bottom:14px;"></div>

    ${(() => {
      const forecastItems = computeMaterialForecast();
      if (forecastItems.length === 0) return '';
      return html`<div class="dash-card forecast-card" style="margin-bottom:14px;">
        <h3 class="dash-section-head" style="color:var(--warning);">${t('dash.mat_forecast')}</h3>
        ${forecastItems.map(f => html`
          <div class="forecast-row ${f.urgent ? 'urgent' : 'warn'}" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border-radius:var(--r-sm, 5px);margin-bottom:4px;background:${f.urgent ? 'rgba(220,38,38,0.08)' : 'rgba(245,166,35,0.08)'};">
            <span class="forecast-mat" style="font-weight:500;">${f.material}</span>
            <span class="forecast-days" style="font-size:var(--fs-meta, 12px);color:${f.urgent ? 'var(--danger)' : 'var(--warning)'};">
              ${f.available < 0 ? t('dash.mat_queue_exceeds') : t('dash.mat_days_left', { n: f.daysRemaining })}
            </span>
            <span class="forecast-stock" style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('ca.grams', { n: f.available })}</span>
          </div>`)}
      </div>`;
    })()}

    <div class="dash-quick pro-only">
      <button class="btn primary" data-act="goto-tab" data-tab="calculator-tab" data-i18n="tab.calculator">Calculator</button>
      <button class="btn" data-act="goto-tab" data-tab="queue-tab" data-i18n="tab.queue">Jobs</button>
      <button class="btn" data-act="goto-tab" data-tab="logs-tab" data-i18n="tab.logs">Jobs Log</button>
    </div>
  </div>`;

  // The edit-log buttons are handled by wire-events.js's delegated listener on
  // #dashboardContent (it opens the job page). They were ALSO wired here, so
  // one click opened the editor twice (old-editor retirement step 7).
  el.querySelectorAll('[data-act="goto-tab"]').forEach(btn =>
    btn.addEventListener('click', () => switchTab(btn.dataset.tab))
  );
  el.querySelector('#btnDashCopyIntake')?.addEventListener('click', () => {
    if (typeof copyOnlineIntakeUrl === 'function') copyOnlineIntakeUrl(el.querySelector('#btnDashCopyIntake'));
  });
  // Feature 5: Render capacity gauge into its placeholder
  renderCapacityGauge();
  // Round 12: break-even card
  renderBreakEvenCard();
  updateTabBadges();
  renderLocationScopeBanner?.();
}


function studioSparkSvg(data, w, h, color) {
  if (!data || !data.length) return '';
  const max = Math.max(...data, 1);
  const pts = data.map((v, i) => {
    const x = Math.round((i / Math.max(data.length - 1, 1)) * w);
    const y = Math.round(h - (v / max) * h * 0.9);
    return `${x},${y}`;
  }).join(' ');
  return html`<svg width="${w}" height="${h}" class="khayt-spark" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" opacity="0.85"/></svg>`;
}




/* ============================================================
   Filament performance analytics
   ============================================================ */
function renderFilamentAnalytics() {
  const el = $('#filamentPerfSection');
  if (!el) return;

  // lib/filament-report.js, the rule the Mac's Reports draws from too. Revenue
  // is what each order EARNED — net of tax, in the shop's currency — like every
  // other money screen; this used to split the gross `price` instead.
  const rows = KhaytFilamentReport.profitByFilament(printLog, inventory, {
    isFinished: (o) => KhaytOrderStatus.isFinished(o),
    revenueOf: orderEarnedBase,
  });
  if (rows.length === 0) {
    el.innerHTML = html`<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${t('an.filament_no_data')}</p>`;
    return;
  }

  el.innerHTML = html`
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>${t('inv.material')}</th>
          <th>${t('an.filament_orders')}</th>
          <th>${t('an.revenue')}</th>
          <th>${t('an.filament_margin')}</th>
          <th>${t('an.filament_time_pg')}</th>
        </tr></thead>
        <tbody>
          ${rows.map(r => {
            const margin = r.marginPct;
            const avgTPG = r.avgTimePerGram;
            const mCol = margin >= 60 ? 'var(--success)' : margin >= 30 ? 'var(--primary)' : 'var(--warning)';
            return html`<tr>
              <td style="display:flex;align-items:center;gap:8px;">
                <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${safeCssColor(r.color)};flex-shrink:0;border:1px solid rgba(255,255,255,0.15);"></span>
                <strong>${r.label}</strong>
              </td>
              <td style="font-variant-numeric:tabular-nums;">${r.orders}</td>
              <td style="font-variant-numeric:tabular-nums;color:var(--success);">${fmtPrice(r.revenue)}</td>
              <td style="font-weight:600;color:${mCol};">${margin.toFixed(0)}%</td>
              <td style="color:var(--text-dim);">${avgTPG != null ? (avgTPG * 100).toFixed(2) + ' ' + t('common.hours') : '—'}</td>
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`;
}

/* ============================================================
   Monthly material consumption trend chart
   ============================================================ */
function renderMaterialUsageChart() {
  const el = $('#materialUsageChart');
  if (!el) return;

  // Build last 6 months as keys
  const now = new Date();
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      key:   `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: d.toLocaleDateString(localeTag(), { month: 'short', year: '2-digit' }),
    });
  }

  // Usage per material per month — lib/filament-report.js, which the Mac's
  // Reports draws from too. At most six materials, for readability.
  const usage = KhaytFilamentReport.materialUsage(inventory, months.map(m => m.key), { limit: 6 });
  const materialData = usage.grams;   // { materialName: { monthKey: grams } }
  const materials = usage.materials;

  if (materials.length === 0) {
    el.innerHTML = html`<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);padding:8px 0;">${t('an.mat_usage_empty') || 'No usage data yet. Spool weights update as orders complete.'}</p>`;
    return;
  }

  const matColors = usage.colors;

  // SVG stacked bar chart
  const W = 560, H = 180;
  const padL = 48, padR = 12, padT = 16, padB = 34;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;
  const barW   = chartW / months.length;
  const gap    = Math.max(3, barW * 0.2);

  // Max total grams in any month
  const maxG = usage.maxGrams;
  const TICKS = 4;

  // The chart's pieces in order: an array the tag joins (+= would make it a string and escape it).
  const s = [html`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`];

  // Grid + y-labels
  for (let i = 0; i <= TICKS; i++) {
    const y = padT + chartH - (i / TICKS) * chartH;
    const val = (maxG / TICKS) * i;
    const lbl = val >= 1000 ? t('workbench.status.kg', { n: (val / 1000).toFixed(1) }) : t('ca.grams', { n: val.toFixed(0) });
    s.push(html`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#ffffff10" stroke-width="1"/>`);
    s.push(html`<text x="${(padL - 5).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="${_dFs('eyebrow', 9.5)}" fill="#6b7793">${lbl}</text>`);
  }

  // Stacked bars
  months.forEach((m, i) => {
    const x = padL + i * barW + gap / 2;
    const bw = barW - gap;
    let yOff = padT + chartH;
    for (const mat of materials) {
      const grams = materialData[mat][m.key] || 0;
      if (grams <= 0) continue;
      const bh = Math.max(2, (grams / maxG) * chartH);
      yOff -= bh;
      s.push(html`<rect x="${x.toFixed(1)}" y="${yOff.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${matColors[mat]}" rx="2" opacity="0.82"/>`);
    }
    // Month label
    const cx = (x + bw / 2).toFixed(1);
    s.push(html`<text x="${cx}" y="${(padT + chartH + 18).toFixed(1)}" text-anchor="middle" font-size="${_dFs('eyebrow', 9.5)}" fill="#6b7793">${m.label}</text>`);
  });

  s.push(html`</svg>`);

  // Legend
  const legendHtml = materials.map(mat =>
    html`<span style="display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-meta, 11.5px);color:var(--text-dim);">
      <span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${safeCssColor(matColors[mat])};"></span>
      ${mat}
    </span>`
  );

  el.innerHTML = html`
    <div style="overflow-x:auto;">${s}</div>
    <div style="display:flex;flex-wrap:wrap;gap:12px;margin-top:6px;padding:0 4px;">${legendHtml}</div>`;
}

  /* ── Live printer monitoring (dashboard panel) ──────────────────
   * At-a-glance state/progress/temps/ETA for every API-connected machine,
   * fed by the existing main-process poller (machineStatusCache). Updates in
   * place on each `printer-status-update` via updateDashLivePrinters(). */
  function dashLivePrinterTiles() {
    const apiMachines = (typeof machines !== 'undefined' ? machines : [])
      .filter(m => m.printerApi && m.printerApi.type && m.printerApi.type !== 'none');
    if (!apiMachines.length) return '';
    const cache = (typeof machineStatusCache !== 'undefined' && machineStatusCache) || {};
    return apiMachines.map(m => {
      const dot = safeCssColor(m.color);
      const s = cache[m.id];
      let body;
      // Freshness. main.js stamps lastUpdated on every poll, but nothing read it — so if
      // polling stopped (machine sleep/resume, stop-printer-polling, a wedged interval)
      // the last sample persisted and a tile kept reading "Printing · 47%" in green
      // forever. An owner glancing at the dashboard to see whether a bed is free got a
      // confident, wrong answer. Three missed polls ≈ 90s.
      const STALE_MS = 90_000;
      const age = (s && s.lastUpdated) ? Date.now() - s.lastUpdated : null;
      const isStale = age !== null && age > STALE_MS;
      if (!s || s.error) {
        // `connect ETIMEDOUT 192.168.68.77:7125` is true and useless — it states
        // the symptom in the vocabulary of a socket. When the poller has worked
        // out that the printer simply moved, say THAT instead: it is the same
        // fact in the vocabulary of the person who has to fix it.
        const hint = (typeof KhaytPrinterRelocate !== 'undefined')
          ? KhaytPrinterRelocate.relocationHint(s) : null;
        const msg = hint
          ? t('mach.moved_found', { host: hint.to })
          : (s && s.error ? s.error : t('dash.printer_offline'));
        body = html`<div role="status" aria-live="polite" class="dash-printer-state" style="color:${hint ? 'var(--warning)' : 'var(--text-muted)'};">⚠ ${msg}</div>`;
      } else if (isStale) {
        const mins = Math.round(age / 60000);
        body = html`<div role="status" aria-live="polite" class="dash-printer-state dash-printer-stale" style="color:var(--text-muted);">⚠ ${t('dash.printer_stale', { mins: String(mins) }) || `No update for ${mins} min`}</div>`;
      } else {
        const st = String(s.state || '');
        const lc = st.toLowerCase();
        const printing = lc.includes('print');
        const errState = lc.includes('error');
        const col = errState ? 'var(--danger)' : printing ? 'var(--success)' : 'var(--text-muted)';
        const pct = Math.min(100, Math.max(0, Math.round(+s.progress || 0)));
        const label = st || t('dash.no_job');
        const eta = s.timeRemaining ? (() => {
          const mins = Math.round(s.timeRemaining / 60);
          return mins > 60 ? t('board.hours_minutes', { h: Math.floor(mins / 60), m: mins % 60 }) : t('board.minutes', { m: mins });
        })() : '';
        const temps = (s.tempNozzle || s.tempBed)
          ? `${s.tempNozzle ? Math.round(s.tempNozzle) + '°' : '?'}/${s.tempBed ? Math.round(s.tempBed) + '°' : '?'}`
          : '';
        // "· Ends 2:04 PM" after the time left, from the same figure (lib/ends-at.js); one
        // piece that moves to its own line when the tile is tight.
        const ends = eta && typeof KhaytEndsAtView !== 'undefined' ? KhaytEndsAtView.endsAtFor(s) : '';
        const metaParts = [
          temps ? html`${_dIco('thermo', 12)}${temps}` : '',
          eta ? html`${_dIco('clock', 12)}${t('mach.api_eta')} ${eta}` : '',
        ].filter(Boolean);
        const metaText = metaParts.flatMap((m, i) => (i ? [' · ', m] : [m]));
        const meta = metaParts.length || ends ? html`${metaText}${ends ? html` <span class="dash-ends">· ${ends}</span>` : ''}` : '';
        body = html`
          <div role="status" aria-live="polite" class="dash-printer-state" style="color:${col};font-weight:600;">${label}${printing ? ` · ${pct}%` : ''}</div>
          ${printing ? html`<div class="dash-printer-bar"><div style="width:${pct}%;background:${col};"></div></div>` : ''}
          ${s.filename ? html`<div class="dash-printer-job" title="${s.filename}">${s.filename}</div>` : ''}
          ${meta ? html`<div class="dash-printer-meta">${meta}</div>` : ''}`;
      }
      return html`<div class="dash-printer-tile">
        <div class="dash-printer-head"><span class="dash-mach-dot" style="background:${dot};"></span><span class="dash-printer-name">${m.name}</span></div>
        ${body}
      </div>`;
    });
  }

  /* ── Filament status (dashboard panel) ──────────────────────────
   * Surfaces spools that are low or projected to deplete soon, reusing the
   * existing reorder engine (lib/reorder.js) + isLowStock — no new inventory
   * logic. Read-only; reflects current state on each dashboard render. */
  function renderDashFilament() {
    const inv = (typeof inventory !== 'undefined' ? inventory : []);
    if (!inv.length || typeof KhaytReorder === 'undefined' || typeof isLowStock !== 'function') return '';
    let sug = [];
    try {
      sug = KhaytReorder.reorderSuggestions(inv, (typeof printLog !== 'undefined' ? printLog : []), {
        now: Date.now(), windowDays: 30, partGrams: (typeof partGramsConsumed === 'function' ? partGramsConsumed : undefined),
        isLow: isLowStock, leadDays: 14, targetDays: 45,
      }) || [];
    } catch (e) { return ''; }
    if (!sug.length) return '';
    const tiles = sug.slice(0, 8).map((s) => {
      const it = s.item || {};
      const name = it.name || [it.brand, it.material, it.colorName].filter(Boolean).join(' ') || it.material || 'Spool';
      const total = +it.weightTotal || 0;
      const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((+it.weight || 0) / total * 100))) : null;
      const col = s.low ? 'var(--danger)' : 'var(--warning)';
      const days = (s.daysLeft != null && isFinite(s.daysLeft)) ? t('dash.spool_days', { n: Math.max(0, Math.round(s.daysLeft)) }) : '';
      const meta = [`${Math.round(+it.weight || 0)}g${pct != null ? ` · ${pct}%` : ''}`, s.low ? t('dash.spool_low') : days].filter(Boolean).join('  ·  ');
      const dot = it.hex && /^#?[0-9a-fA-F]{3,8}$/.test(it.hex) ? (it.hex[0] === '#' ? it.hex : '#' + it.hex) : col;
      return html`<div class="dash-printer-tile">
        <div class="dash-printer-head"><span class="dash-mach-dot" style="background:${safeCssColor(dot)};"></span><span class="dash-printer-name">${name}</span></div>
        ${pct != null ? html`<div class="dash-printer-bar"><div style="width:${pct}%;background:${col};"></div></div>` : ''}
        <div class="dash-printer-meta" style="color:${col};">${meta}</div>
      </div>`;
    });
    return html`<div class="card khayt-panel">
      <h3 class="dash-section-head" style="margin-bottom:10px;">${t('dash.filament_title')}</h3>
      <div class="dash-printer-grid">${tiles}</div>
    </div>`;
  }

  function renderDashLivePrinters() {
    const tiles = dashLivePrinterTiles();
    if (!tiles) return '';
    return html`<div class="card khayt-panel" id="dashLivePrinters">
      <h3 class="dash-section-head" style="margin-bottom:10px;">${t('dash.printers_live')}</h3>
      <div class="dash-printer-grid">${tiles}</div>
    </div>`;
  }

  // Refresh the panel in place (called from the printer-status-update handler).
  function updateDashLivePrinters() {
    const grid = document.querySelector('#dashLivePrinters .dash-printer-grid');
    if (grid) grid.innerHTML = html`${dashLivePrinterTiles()}`;

    // Today (themes/workbench/screens.js) reads the same poll for its Machines
    // card and its Needs attention list, so it is drawn again with it. Not
    // while focus is inside it: a keyboard user would lose their place on
    // every poll.
    const host = document.getElementById('dashboardContent');
    if (host && host.querySelector('.td-today') && !host.contains(document.activeElement)
      && typeof global.KhaytWorkbench?.renderDashboard === 'function') {
      global.KhaytWorkbench.renderDashboard(host);
    }

    // The attention bar is derived from the same telemetry, so it has to move
    // with it. Without this a printer could go offline and the tile would say so
    // while the bar above it still read "All clear" until the next full render —
    // the two disagreeing is the exact failure this bar exists to prevent.
    const bar = document.querySelector('#dashboardContent .dash-attn');
    if (bar && typeof KhaytAttention !== 'undefined') {
      const scopedMachines = typeof machineMatchesActiveLocation === 'function'
        ? machines.filter(machineMatchesActiveLocation)
        : machines;
      const scopedOrders = typeof orderMatchesActiveLocation === 'function'
        ? printLog.filter(orderMatchesActiveLocation)
        : printLog;
      const next = KhaytAttention.selectAttention({
        machines: scopedMachines,
        orders: scopedOrders,
        statusCache: (typeof machineStatusCache !== 'undefined' ? machineStatusCache : {}),
        now: Date.now(),
        nozzleWear: (m) => KhaytNozzleWear.nozzleWear(scopedOrders, m, settings),
        portalMismatch: portalMismatchesOf(scopedOrders),
        bnplUnapplied: bnplUnappliedOf(scopedOrders),
        zatcaForeign: zatcaForeignOf(scopedOrders),
        storeOver: storeOverOf(scopedOrders),
        heldApprovals: typeof heldApprovalsOf === 'function' ? heldApprovalsOf(scopedOrders) : [],
        // As the full render passes it: without it a telemetry refresh dropped the item (#3054 re-check).
        portalNotUpdated: (typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh.pagesNotUpdated)
          ? KhaytPortalRefresh.pagesNotUpdated(scopedOrders) : [],
      });
      bar.outerHTML = buildAttentionBar(next, scopedMachines.length);
    }
  }

  const api = {
    buildAttentionBar,
    // Today's Needs attention (themes/workbench/screens.js) lists these too.
    portalMismatchesOf,
    bnplUnappliedOf,
    bnplAttentionText,
    zatcaForeignOf,
    storeOverOf,
    storeOverText,
    renderDashboard,
    studioSparkSvg,
    renderFilamentAnalytics,
    renderMaterialUsageChart,
    renderDashLivePrinters,
    renderDashFilament,
    updateDashLivePrinters,
  };

  Object.assign(global, api);
  global.KhaytDashboard = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
