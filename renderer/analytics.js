/**
 * Analytics tab: stats, charts, P&L sections, simple reports mode.
 */
/* Does this order count as trade? See lib/business-scope.js.
 *
 * Guarded the way renderer/currency.js guards the same module: when it is not
 * loaded, everything counts, which is exactly the behaviour that existed before
 * the flag. A report must not throw because an optional module is missing —
 * Bed Ready shares these screens, and the harness that renders this file in a
 * test does not load the whole app. */
const _countsForBusiness = (o) =>
  (typeof KhaytBusinessScope === 'undefined') || KhaytBusinessScope.countsForBusiness(o);

/* Who the shop's best customers are and what it is asked for most — the same
 * two rollups this file used to write out four times, now in lib/top-lists.js
 * so the Mac app shows the same lists rather than forming a second opinion.
 * Guarded like the line above, and for the same reason. */
const _topLists = () => (typeof KhaytTopLists === 'undefined' ? null : KhaytTopLists);
const _topCtx = () => ({
  settings: typeof settings !== 'undefined' ? settings : {},
  clients: typeof clients !== 'undefined' ? clients : [],
  products: typeof products !== 'undefined' ? products : [],
  currencies: (typeof KhaytCurrencies !== 'undefined' && KhaytCurrencies.CURRENCIES) || null,
  language: (typeof i18n !== 'undefined' && i18n.current) || 'en',
});

/* Chart text on the C2 type scale (css/design-scale.css). An SVG `font-size` attribute cannot read
 * var(), so a chart asks the page for the role's size; where the roles are not defined (Bed Ready,
 * a test harness) it keeps the size it drew before. */
const _anFs = (role, fallback) => {
  try {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--fs-${role}`));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch { return fallback; }
};

(function (global) {
/* ============================================================
   Simple Reports — shown instead of full Analytics in Simple mode
   ============================================================ */
/**
 * This month's trade revenue, the figure a monthly revenue goal is measured
 * against: finished, not voided, not the shop's own prints, net of tax —
 * `KhaytKpiRows.tradeRevenue`, the one rule the Mac's goal reads too. This
 * summed `orderNetRevenueBase` here, which is GROSS of tax, so the bar and
 * the Mac's disagreed by the VAT on every job.
 */
function monthTradeRevenue(now = new Date()) {
  const [from, to] = KhaytKpiRows.bounds('month', now);
  return KhaytKpiRows.tradeRevenue({
    orders: printLog, from, to,
    settings: typeof settings !== 'undefined' ? settings : {},
    clients: typeof clients !== 'undefined' ? clients : [],
    known: (typeof KhaytCurrencies !== 'undefined' && KhaytCurrencies.CURRENCIES) || undefined,
  });
}

/** Last month's, on the same rule — what the month-over-month chip compares with. */
function prevMonthTradeRevenue(now = new Date()) {
  return monthTradeRevenue(new Date(now.getFullYear(), now.getMonth() - 1, 15));
}

/**
 * The monthly revenue goal set in Settings › Business, as a progress bar with
 * a month-end forecast. Empty when no goal is set or the mode has no commerce.
 *
 * The goal was settable but shown nowhere: the only reader was the original
 * dashboard, which every built-in design replaces with its own, and the
 * redesign moved revenue to Analytics. So it lives here now, on both the
 * Simple and the Professional screen, and is always THIS month whatever range
 * the Analytics picker shows. The share, the pace and the change from last
 * month are `KhaytKpiRows.goalPace`'s, so the Mac's bar says the same.
 */
function monthGoalHtml(now = new Date()) {
  const goal = +settings.monthlyGoal || 0;
  const biz = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
  if (!(goal > 0) || !biz) return '';
  const rev = monthTradeRevenue(now);
  const pace = KhaytKpiRows.goalPace({
    revenue: rev, previous: prevMonthTradeRevenue(now), goal,
    day: now.getDate(), days: new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(),
  });
  const pct = pace.pct;
  const forecast = pace.forecast;
  const col = pct >= 100 ? 'var(--success)' : pct >= 60 ? 'var(--primary)' : 'var(--warning)';
  const month = now.toLocaleDateString(localeTag(), { month: 'long' });
  const delta = pace.deltaPct != null
    ? `<span class="${pace.deltaPct >= 0 ? 'delta-up' : 'delta-down'}" style="color:${pace.deltaPct >= 0 ? 'var(--success)' : 'var(--danger)'};"><bdi>${pace.deltaPct >= 0 ? '▲' : '▼'} ${Math.abs(pace.deltaPct).toFixed(0)}%</bdi> ${escapeHtml(t('dash.vs_prev_month'))}</span>`
    : '';
  return `
    <div class="dash-goal" id="analyticsGoal">
      <div class="dash-goal-top">
        <span class="dash-goal-label">${escapeHtml(t('dash.goal'))} · ${escapeHtml(month)}</span>
        <span class="dash-goal-nums">${[
          `<bdi>${escapeHtml(fmtPrice(rev))}</bdi> / <bdi>${escapeHtml(fmtPrice(goal))}</bdi>`,
          `<bdi>${Math.round(pace.earnedPct)}%</bdi>`,
          delta,
          forecast != null ? `<span title="${escapeHtml(t('dash.forecast_tip'))}">${escapeHtml(t('dash.forecast'))} <bdi>${escapeHtml(fmtPrice(forecast))}</bdi></span>` : '',
        ].filter(Boolean).join(' · ')}</span>
      </div>
      <div class="dash-goal-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}" aria-valuetext="${Math.round(pace.earnedPct)}%" aria-label="${escapeHtml(t('dash.goal'))}"><div class="dash-goal-fill" style="width:${pct.toFixed(1)}%;background:${col}"></div></div>
    </div>`;
}

function renderSimpleReports() {
  const wrap = $('#analyticsSimpleWrap');
  if (!wrap) return;
  // A Simple shop's Analytics tab is the one-page Money summary (SIMPLE_MAP
  // money, S4 card 5). The reports below stay for anything else that lands here.
  if (settings.mode === 'simple' && typeof renderMoneyPage === 'function') { renderMoneyPage(wrap); return; }

  const thisMonthStr = localMonthStr();
  /* The trade set. `!o.voidedAt` has always meant "this did not count";
   * countsForBusiness() adds the prints a shop marked as its own — a
   * calibration cube or a bracket for its own shelf is not turnover, and an
   * average order value diluted by a run of free test prints is worse than
   * no average at all.
   *
   * Machine HOURS deliberately keep counting them: the printer really ran,
   * and a utilisation figure that ignored half a machine's work would be the
   * same mistake as reading a printer's state from the order book. */
  const monthOrders = printLog.filter(o => KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o) && (o.date || '').startsWith(thisMonthStr));
  const monthRevenue = monthOrders.reduce((s, o) => s + orderNetRevenueBase(o), 0);
  const monthCount   = monthOrders.length;

  const outstanding = printLog
    .filter(o => payStatus(o) !== 'paid')
    .reduce((s, o) => s + orderOwedBase(o), 0);

  // By product, or the job's name when it has none — not by tag, which listed
  // a shop's own labels ("1. sample") as its products (Nov 11 review, X14).
  const topSellers = _topLists()?.topSellers(monthOrders, _topCtx(), { limit: 3 }) || [];

  wrap.innerHTML = `
    <div class="card" id="simpleReportsCard" style="margin-top:0;">
    <h3 class="card-head"><span class="swatch"></span><span>${escapeHtml(t('an.simple_reports'))}</span></h3>
    <div class="grid-4" style="margin-bottom:16px;">
      <div class="stat revenue">
        <div class="stat-label">${escapeHtml(t('an.simple_revenue'))}</div>
        <div class="stat-value"><span>${fmtMoney(monthRevenue)}</span><span class="unit">${escapeHtml(currencySymbol())}</span></div>
      </div>
      <div class="stat orders">
        <div class="stat-label">${escapeHtml(t('an.simple_orders'))}</div>
        <div class="stat-value">${monthCount}</div>
      </div>
      <div class="stat receivables full">
        <div class="stat-label">${escapeHtml(t('an.simple_outstanding'))}</div>
        <div class="stat-value"><span>${fmtMoney(outstanding)}</span><span class="unit">${escapeHtml(currencySymbol())}</span></div>
      </div>
    </div>
    ${monthGoalHtml()}
    ${topSellers.length > 0 ? `
    <h4 style="font-size:var(--fs-body, 13px);font-weight:600;margin:0 0 10px;">${escapeHtml(t('an.simple_top_products') || 'Top products this month')}</h4>
    <ul class="leaderboard" style="margin-bottom:16px;">
      ${topSellers.map((row, i) => `
        <li>
          <span class="rank">${i + 1}.</span>
          <span class="name">${escapeHtml(row.name)}</span>
          <span class="value">${fmtPrice(row.revenue)}</span>
        </li>`).join('')}
    </ul>` : ''}
    <button class="btn small" id="btnSimpleReportsCsv">${escapeHtml(t('an.simple_csv') || 'Download CSV')}</button>
    </div>`;

  wrap.querySelector('#btnSimpleReportsCsv')?.addEventListener('click', () => {
    exportOrdersCsv();
  });
}

function useHandoffAnalytics() {
  return document.body.classList.contains('bedready-ui') && settings.mode === 'professional';
}

function handoffSparkSvg(data, w, h) {
  if (!data?.length) return '';
  const max = Math.max(...data, 1);
  const pts = data.map((v, i) => {
    const x = Math.round((i / Math.max(data.length - 1, 1)) * w);
    const y = Math.round(h - (v / max) * h * 0.9);
    return `${x},${y}`;
  }).join(' ');
  return `<svg width="${w}" height="${h}" class="khayt-spark" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" opacity="0.85"/></svg>`;
}

/**
 * How many days the selected analytics range actually spans — the divisor for
 * utilisation (print hours per day vs target).
 *
 * The old ladder hardcoded 30 for anything it did not recognise, but the range selector
 * also offers "All time" (the DEFAULT) and "Custom", both of which fell through. 1000
 * print-hours over three years against a 10 h/day target rendered as 100% utilisation
 * (true value ~9%) — and Math.min(100, …) hid the overflow, so it looked plausible
 * instead of obviously broken. A 7-day custom range understated by ~4x.
 */
/**
 * The selected analytics range as `{ from, to }`, `to` cut to today — what a
 * straight-line machine's depreciation is pro-rated over. `all`, and a custom
 * range with no bounds, span the data itself (from its first date to today).
 * lib/date-range.js `bounds` works it out from the same rules as `inRange`.
 */
function analyticsRangeSpan(dates) {
  const DR = (typeof KhaytDateRange !== 'undefined') ? KhaytDateRange : null;
  // Guarded like analyticsRangeDays: a harness (or Bed Ready) that renders
  // this file without the range globals still gets an answer.
  const from = (typeof customRangeFrom !== 'undefined' && customRangeFrom.analytics) || '';
  const to = (typeof customRangeTo !== 'undefined' && customRangeTo.analytics) || '';
  const b = DR && DR.bounds ? DR.bounds(analyticsRange, { now: new Date(), from, to }) : null;
  if (b) return b;
  const first = (dates || []).map(d => String(d || '').slice(0, 10)).filter(Boolean).sort()[0];
  return first ? { from: first, to: localDateStr() } : null;
}

/** A part's cost as the P&L counts it: only what was stocked (stockShare). */
const stockedPartCost = (p) => {
  // A filament price only the stock list knows (lib/print-rates.js onShelf) counts here as in the P&L.
  const N = globalThis.KhaytReportNotes;
  const full = N ? N.filled(p, reportNoteCtx()) : null;
  const q = full && N.onShelf(p, reportNoteCtx()) ? full : p;
  return partTotalCost(q) * KhaytPnl.stockShare({ parts: [q === p ? p : { ...q, baseCost: 1 }] }, { inventory, settings });
};

function analyticsRangeDays(range, ctx, dates) {
  const now = new Date();
  if (range === 'month') return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  if (range === 'last_month') return new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  if (range === 'quarter') return 91;
  if (range === 'year') return 365;
  const spanDays = (from, to) => Math.max(1, Math.round((new Date(to) - new Date(from)) / 86400000) + 1);
  if (range === 'custom') {
    const from = (typeof customRangeFrom !== 'undefined' && ctx) ? customRangeFrom[ctx] : '';
    const to   = (typeof customRangeTo   !== 'undefined' && ctx) ? customRangeTo[ctx]   : '';
    if (from && to) return spanDays(from, to);
    if (from) return spanDays(from, localDateStr());
  }
  // 'all' (and a custom range with no bounds): span the data itself.
  const days = (dates || []).map(d => String(d || '').slice(0, 10)).filter(Boolean).sort();
  if (days.length) return spanDays(days[0], days[days.length - 1]);
  return 30;
}

function computeHandoffMachineRows() {
  const orders = printLog.filter(o => inRange(o.date, analyticsRange, 'analytics') && KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o));

  // ── THE SAME RULE THE MACHINE P&L TABLE USES ──────────────────────────
  //
  // This computed `revenue - materialCost` and called it profit. The table
  // further down the same screen computes `revenue - materialCost -
  // linkedExpenses - maintenance` through `lib/machine-pl.js`, so the two
  // disagreed about one machine — and this is the figure an owner uses to
  // decide whether to RETIRE a printer. A belt change and a courier bill were
  // simply missing from the one at the top.
  const { rows: pl } = KhaytMachinePL.machineProfit({
    machines,
    completed: orders,
    expenses: expenses.filter(e => e.orderId),
    // Net of reclaimable tax, as the P&L charges them (lib/machine-pl.js).
    settings,
    maintenance: machMaintLog.filter(e => inRange(e.date, analyticsRange, 'analytics')),
    // A job's logged labour, charged to the machine it ran on.
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : [])
      .filter(e => e && inRange(e.date, analyticsRange, 'analytics')),
    unassigned: t('dash.unassigned'),
    days: analyticsRangeDays(analyticsRange, 'analytics', orders.map(o => o.date)),
    range: analyticsRangeSpan(printLog.map(o => o.date)),
    // The whole book, so hours printed before the range count against a
    // perHour machine's life, as in the shop P&L (lib/machine-pl.js).
    orders: printLog,
    recentMonthlyHours: (typeof machineRecentHours === 'function' ? machineRecentHours() : {}),
    noteCtx: reportNoteCtx(),
  }, {
    revenueOf: orderEarnedBase,
    // Only what was stocked: wear reaches this table as depreciation, once.
    partCostOf: stockedPartCost,
  });

  // ── AND THE HOURS FROM THE SAME RULE ──────────────────────────────────
  //
  // These were counted here too, off `printTime` — the figure a job was
  // QUOTED at rather than what it took, so a shop whose prints run over read
  // as under-worked. `machine-pl` reads the measured duration where there is
  // one, and it does the target arithmetic once for every screen that asks.
  // Uncapped there, for the reason `lib/capacity.js` gives about its own
  // gauge: a caller with a bar clamps the WIDTH, never the number.
  return pl.map((row) => ({
    name: row.name,
    profit: row.net,
    hours: row.hours,
    util: row.utilisationPct === null ? null : Math.round(row.utilisationPct),
    estimated: row.estimated === true,
  })).filter(r => r.hours > 0 || r.profit !== 0);
}

function buildHandoffHeatmapCells() {
  const completed = printLog.filter(o =>
    KhaytOrderStatus.isFinished(o) && o.completedAt && inRange(o.date, analyticsRange, 'analytics'),
  );
  // The counting is lib/completion-heatmap.js's, shared with the Mac.
  const heat = KhaytCompletionHeatmap.heatmap(completed, { now: Date.now(), isFinished: (o) => KhaytOrderStatus.isFinished(o) });
  const { matrix, maxVal } = heat;
  const cells = [];
  for (let w = 0; w < 12; w++) {
    for (let d = 0; d < 7; d++) {
      cells.push(`<span style="background:hsl(var(--accent-h) var(--accent-s) var(--accent-l) / ${KhaytCompletionHeatmap.intensity(matrix[d][w], maxVal).toFixed(2)})"></span>`);
    }
  }
  return { cells: cells.join(''), maxVal, hasData: heat.hasData };
}

function renderHandoffAnalyticsOverview(ctx) {
  const wrap = $('#analyticsHandoffWrap');
  if (!wrap) return;
  if (!useHandoffAnalytics()) {
    wrap.innerHTML = '';
    return;
  }

  const { revenue, completed, receivables, convRate, revSpark } = ctx;
  const cur = currencySymbol();
  // Net, meaning net: revenue less what the work cost AND less what the shop
  // spent. This used to be `revenue - partTotalCost` — a gross margin printed
  // under the words "Net profit", larger than the net profit in the P&L
  // section on the same screen by exactly the expenses it ignored.
  const inputs = pnlInputsForRange();
  const netProfit = KhaytPnl.computePnl(inputs).netProfit;
  const avgOrder = completed.length ? revenue / completed.length : 0;
  const repeatClients = (() => {
    const counts = {};
    completed.forEach(o => { if (o.clientId) counts[o.clientId] = (counts[o.clientId] || 0) + 1; });
    const ids = Object.keys(counts);
    if (!ids.length) return null;
    return Math.round((ids.filter(id => counts[id] > 1).length / ids.length) * 100);
  })();

  const kpis = [
    { l: t('an.revenue') || 'Revenue', v: fmtCount(Math.round(revenue)), u: cur, spark: revSpark },
    { l: t('an.net_profit') || 'Net profit', v: fmtCount(Math.round(netProfit)), u: cur, approx: inputs.notes.estimated > 0 },
    { l: t('an.avg_order') || 'Avg. order value', v: fmtCount(Math.round(avgOrder)), u: cur },
    { l: t('an.repeat_rate') || 'Repeat rate', v: repeatClients != null ? String(repeatClients) : '—', u: repeatClients != null ? '%' : '' },
  ];

  const machines = computeHandoffMachineRows();
  const maxP = Math.max(...machines.map(m => m.profit), 1);
  const heat = buildHandoffHeatmapCells();
  const dayLabels = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  // Eight here, five on the simple screen — the whole of the difference
  // between the two copies this used to be.
  const topClients = (_topLists()?.topClients(completed, _topCtx(), { limit: 8 }) || [])
    .map(row => {
      const c = clients.find(x => x.id === row.id);
      const tier = typeof getClientTier === 'function' ? getClientTier(row.id) : null;
      return { ...row, color: c?.color || 'var(--accent)', tier: tier?.name || '—' };
    });
  const maxLtv = Math.max(...topClients.map(c => c.revenue), 1);

  wrap.innerHTML = `
    <div class="khayt-grid khayt-an-kpis" style="grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--gap)">
      ${kpis.map(k => `
        <div class="card khayt-an-kpi">
          <span class="eyebrow">${escapeHtml(k.l)}</span>
          <span class="row" style="align-items:baseline;gap:4px">
            <span class="metric" style="font-size:var(--fs-figure, 26px)">${approxHtml(k.v, k.approx)}</span>
            ${k.u ? `<span class="mono" style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted)">${escapeHtml(k.u)}</span>` : ''}
          </span>
          ${k.spark ? `<div style="margin-top:8px">${handoffSparkSvg(k.spark, 200, 32)}</div>` : ''}
        </div>`).join('')}
    </div>
    ${reportNotesHtml(inputs.notes, true)}
    <div class="khayt-grid khayt-an-grid-2" style="grid-template-columns:1fr 1fr;gap:var(--gap)">
      <div class="card">
        <span class="sec-title">${escapeHtml(t('an.machine_pl') || 'Machine P&L')}</span>
        <div class="col gap12" style="margin-top:14px">
          ${machines.length ? machines.map(m => `
            <div class="col gap6">
              <div class="row between">
                <span style="font-size:var(--fs-meta, 12.5px)">${escapeHtml(m.name)}</span>
                <span class="metric" style="font-size:var(--fs-meta, 12.5px)">${approxHtml(fmtMoney(m.profit), m.estimated)}</span>
              </div>
              <div class="row gap10" style="align-items:center">
                <div class="meter grow"><i style="width:${Math.max(4, (m.profit / maxP) * 100)}%"></i></div>
                <span class="mono" style="font-size:var(--fs-eyebrow, 10.5px);color:var(--text-muted);width:78px;text-align:end">${m.hours.toFixed(1)}h${m.util != null ? ` · ${m.util}%` : ''}</span>
              </div>
            </div>`).join('') : `<p class="dash-empty">${escapeHtml(t('an.no_data'))}</p>`}
        </div>
      </div>
      <div class="card">
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('an.production_heatmap') || 'Production heatmap')}</span>
          <span style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted)">${escapeHtml(t('an.last_12_weeks') || 'last 12 weeks')}</span>
        </div>
        ${heat.hasData ? `
        <div class="row gap10" style="margin-top:16px;align-items:flex-start">
          <div class="col" style="gap:4px;padding-top:1px">
            ${dayLabels.map((d2, i) => `<span class="mono" style="font-size:var(--fs-eyebrow, 9px);color:var(--text-faint);height:16px;line-height:16px">${d2}</span>`).join('')}
          </div>
          <div class="heatmap-mini grow">${heat.cells}</div>
        </div>` : `<p class="dash-empty" style="margin-top:14px">${escapeHtml(t('an.heatmap_no_data'))}</p>`}
      </div>
    </div>
    <div class="card flush">
      <div class="row between" style="padding:14px 18px">
        <span class="sec-title">${escapeHtml(t('an.top_clients_revenue') || 'Top clients · revenue')}</span>
      </div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>${escapeHtml(t('log.client'))}</th>
            <th>${escapeHtml(t('an.orders'))}</th>
            <th>${escapeHtml(t('cl.revenue'))}</th>
            <th>${escapeHtml(t('an.share'))}</th>
            <th>${escapeHtml(t('cl.tier'))}</th>
          </tr></thead>
          <tbody>
            ${topClients.length ? topClients.map(c => `
              <tr>
                <td><div class="row gap8" style="align-items:center"><span class="dot" style="background:${safeCssColor(c.color, 'var(--accent)')};width:8px;height:8px"></span><strong style="font-size:var(--fs-body, 13px)">${escapeHtml(c.name)}</strong></div></td>
                <td><span class="metric" style="font-size:var(--fs-body, 13px)">${c.count}</span></td>
                <td><span class="metric" style="font-size:var(--fs-body, 13px)">${escapeHtml(fmtMoney(c.revenue))}</span></td>
                <td style="width:160px"><div class="meter"><i style="width:${(c.revenue / maxLtv * 100).toFixed(1)}%;background:${safeCssColor(c.color, 'var(--accent)')}"></i></div></td>
                <td><span class="pill" style="padding:2px 9px">${escapeHtml(c.tier)}</span></td>
              </tr>`).join('') : `<tr><td colspan="5">${escapeHtml(t('an.no_top_clients'))}</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderAnalytics() {
  const orders = printLog.filter(o => inRange(o.date, analyticsRange, 'analytics'));
  const completed = orders.filter(o => KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o));
  const revenue = completed.reduce((s, o) => s + orderNetRevenueBase(o), 0);
  const hours   = orders.reduce((s, o) => s + (+o.printTime || 0), 0);
  const inProgress = orders.filter(o => !KhaytOrderStatus.isFinished(o) && o.status !== 'pending').length;
  // Receivables — outstanding amount across all unpaid/partial orders, regardless of status
  const receivables = printLog
    .filter(o => (payStatus(o)) !== 'paid')
    .reduce((s, o) => s + orderOwedBase(o), 0);

  const revSpark = (() => {
    const months = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const mRev = printLog.filter(o => KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o) && (o.date || '').startsWith(key))
        .reduce((s, o) => s + orderNetRevenueBase(o), 0);
      months.push(mRev);
    }
    return months;
  })();

  $('#stat-revenue').textContent = fmtMoney(revenue);
  $('#stat-orders').textContent  = completed.length;
  $('#stat-hours').textContent   = hours.toFixed(1);
  $('#stat-pending').textContent = inProgress;
  const recEl = $('#stat-receivables');
  if (recEl) recEl.textContent = fmtMoney(receivables);

  // Quote conversion rate
  const quotesCreated   = printLog.filter(o => o.quoteSentAt   && inRange(o.quoteSentAt,   analyticsRange, 'analytics'));
  // Conversion is measured within the created cohort (quotes sent in range that
  // were later accepted) — otherwise a quote accepted in-range but sent earlier
  // inflates the rate above 100%.
  const quotesConverted = quotesCreated.filter(o => o.quoteAcceptedAt);
  const convRate = quotesCreated.length > 0 ? Math.round(quotesConverted.length / quotesCreated.length * 100) : null;
  const qcEl = $('#stat-quotes-created');
  if (qcEl) qcEl.textContent = quotesCreated.length;
  const crEl = $('#stat-conv-rate');
  if (crEl) crEl.textContent = convRate !== null ? `${convRate}%` : '—';

  renderHandoffAnalyticsOverview({ revenue, completed, receivables, convRate, revSpark });
  const goalWrap = $('#analyticsGoalWrap');
  if (goalWrap) goalWrap.innerHTML = monthGoalHtml();

  // Top products
  const topProducts = _topLists()?.topProducts(orders, _topCtx(), { limit: 5 }) || [];

  const tpList = $('#topProductsList');
  if (topProducts.length === 0) {
    tpList.innerHTML = `<li><span class="rank">—</span><span class="name" style="color: var(--text-muted);">${escapeHtml(t('an.no_top_products'))}</span></li>`;
  } else {
    tpList.innerHTML = topProducts.map((p, i) => `
      <li>
        <span class="rank">${i + 1}.</span>
        <span class="name">${escapeHtml(p.name)}</span>
        <span class="value">${p.count}× · ${fmtPrice(p.revenue)}</span>
      </li>`).join('');
  }

  // Top clients
  const topClients = _topLists()?.topClients(completed, _topCtx(), { limit: 5 }) || [];

  const tcList = $('#topClientsList');
  if (topClients.length === 0) {
    tcList.innerHTML = `<li><span class="rank">—</span><span class="name" style="color: var(--text-muted);">${escapeHtml(t('an.no_top_clients'))}</span></li>`;
  } else {
    tcList.innerHTML = topClients.map((c, i) => `
      <li>
        <span class="rank">${i + 1}.</span>
        <span class="name">${escapeHtml(c.name)}</span>
        <span class="value">${fmtPrice(c.revenue)} · ${c.count}×</span>
      </li>`).join('');
  }

  // Recent activity
  const ul = $('#activityList');
  if (orders.length === 0) {
    ul.innerHTML = `<li>${escapeHtml(t('an.no_activity'))}</li>`;
  } else {
    ul.innerHTML = orders.slice(0, 8).map(log => `
      <li>
        <span class="date">${escapeHtml(log.date)}</span>
        <span><strong>${escapeHtml(log.project)}</strong> · <span class="badge ${escapeHtml(log.status)}">${escapeHtml(t('queue.' + log.status))}</span></span>
      </li>`).join('');
  }

  /* Per-model variance — what a MODEL costs against what it is quoted at.
   *
   * The accuracy panel below answers "how good are my estimates". This answers
   * "which model should I re-price", which is the one a shop can act on: an
   * order happened once, at a price already charged, but a model gets quoted
   * again tomorrow.
   *
   * Measured readings only, and only from single-part jobs — a divided figure is
   * a fair way to split a bill and not a measurement of any one part. See
   * lib/estimate-variance.js.
   */
  const varianceEl = $('#modelVarianceSection');
  if (varianceEl && typeof KhaytEstimateVariance !== 'undefined'
      && typeof KhaytOrderFileLink !== 'undefined' && typeof KhaytPrinterActuals !== 'undefined') {
    const rows = KhaytEstimateVariance.varianceByModel(completed, {
      allocate: (o) => KhaytOrderFileLink.allocateActuals(o),
      compare: KhaytPrinterActuals.compareToEstimate,
    });
    if (!rows.length) {
      varianceEl.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.mv_none'))}</p>`;
    } else {
      const pct = (v) => (v === null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%');
      const col = (v) => (v === null ? 'var(--text-muted)'
        : v >= 15 ? 'var(--danger)' : v >= 8 ? 'var(--warning)' : 'var(--success)');
      const conf = { good: t('an.mv_conf_good'), fair: t('an.mv_conf_fair'), thin: t('an.mv_conf_thin') };
      const advised = rows.map((r) => [r, KhaytEstimateVariance.advice(r)]).filter(([, a]) => a);
      varianceEl.innerHTML = `
        ${advised.length ? `<div class="mv-advice">${advised.slice(0, 3).map(([r, a]) => `
          <p>${escapeHtml(t('an.mv_underquoted', {
            name: r.name || r.printFileId, pct: a.pct,
            axis: a.axis === 'time' ? t('an.mv_axis_time') : t('an.mv_axis_filament'),
            n: a.sampled,
          }))}</p>`).join('')}</div>` : ''}
        <div class="table-wrap">
          <table>
            <thead><tr>
              <th>${escapeHtml(t('an.mv_model'))}</th>
              <th>${escapeHtml(t('an.mv_prints'))}</th>
              <th>${escapeHtml(t('an.mv_filament'))}</th>
              <th>${escapeHtml(t('an.mv_time'))}</th>
            </tr></thead>
            <tbody>
              ${rows.slice(0, 25).map((r) => `<tr>
                <td>${escapeHtml(r.name || r.printFileId)}</td>
                <td>${r.sampled} <span style="color:var(--text-muted);font-size:var(--fs-eyebrow, 11px);">${escapeHtml(conf[r.confidence] || '')}</span></td>
                <td style="color:${col(r.gramsDeltaPct)}">${escapeHtml(pct(r.gramsDeltaPct))}</td>
                <td style="color:${col(r.hoursDeltaPct)}">${escapeHtml(pct(r.hoursDeltaPct))}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    }
  }

  // Accuracy section
  const accuracyEl = $('#accuracySection');
  if (accuracyEl) {
    const withActuals = completed.filter(o => o.actualPrintTime != null);
    if (withActuals.length === 0) {
      accuracyEl.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.accuracy_none'))}</p>`;
    } else {
      const sign = v => (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
      const col  = v => Math.abs(v) <= 10 ? 'var(--success)' : Math.abs(v) <= 25 ? 'var(--warning)' : 'var(--danger)';
      const avgTimeVar = withActuals.reduce((s, o) =>
        s + (o.printTime > 0 ? (o.actualPrintTime - o.printTime) / o.printTime * 100 : 0), 0) / withActuals.length;
      const withWeight = withActuals.filter(o => o.actualWeight != null);
      const estW = o => (o.parts || []).reduce((s, p) => s + (+p.printWeight || 0) * (p.qty || 1), 0);
      const avgWeightVar = withWeight.length > 0
        ? withWeight.reduce((s, o) => {
            const e = estW(o);
            return s + (e > 0 ? (o.actualWeight - e) / e * 100 : 0);
          }, 0) / withWeight.length
        : null;

      accuracyEl.innerHTML = `
        <div class="accuracy-stats">
          <div class="accuracy-stat">
            <div class="v" style="color:${col(avgTimeVar)}">${sign(avgTimeVar)}</div>
            <div class="l">${escapeHtml(t('an.time_accuracy'))}</div>
            <div class="hint">${escapeHtml(t('an.accuracy_based_on', { n: withActuals.length }))}</div>
          </div>
          ${avgWeightVar !== null ? `
          <div class="accuracy-stat">
            <div class="v" style="color:${col(avgWeightVar)}">${sign(avgWeightVar)}</div>
            <div class="l">${escapeHtml(t('an.weight_accuracy'))}</div>
            <div class="hint">${escapeHtml(t('an.accuracy_based_on', { n: withWeight.length }))}</div>
          </div>` : ''}
        </div>
        <div class="table-wrap" style="margin-top:12px;">
          <table>
            <thead><tr>
              <th>${escapeHtml(t('log.client'))}</th>
              <th>${escapeHtml(t('an.est_time'))}</th>
              <th>${escapeHtml(t('an.act_time'))}</th>
              <th>${escapeHtml(t('an.variance'))}</th>
            </tr></thead>
            <tbody>
              ${withActuals.slice(0, 8).map(o => {
                const diff = o.printTime > 0 ? (o.actualPrintTime - o.printTime) / o.printTime * 100 : 0;
                return `<tr>
                  <td>${escapeHtml(o.project || jobRef(o))}</td>
                  <td style="color:var(--text-dim);">${o.printTime} ${escapeHtml(t('common.hours'))}</td>
                  <td style="color:var(--text-dim);">${o.actualPrintTime} ${escapeHtml(t('common.hours'))}</td>
                  <td style="font-weight:600; color:${col(diff)};">${sign(diff)}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }
  }

  // The second headline that used to stand here is gone.
  //
  // `renderTimestampAccuracy` answered the same question as #accuracySection
  // above — how far the shop's prints run from their estimates — and answered it
  // from `completedAt - printingStartedAt`. That field is written in one place,
  // `order-status.js`, when a job is dragged into the printing stage BY HAND, so
  // a shop whose jobs are logged from the printer's own history never had it and
  // the panel rendered an empty string every time. Two answers to one question,
  // one of them structurally blank, is not something to fix twice over.

  renderRevenueChart();
  renderMaterialUsageChart();
  renderFilamentAnalytics();
  renderPrinterUtilizationChart();
  renderPnLSection();
  renderProductProfitability();
  renderBestUseOfPrinter();
  renderMachineReliability();
  renderSLASection();
  renderQcSection();
  renderMachinePL();
  renderLocationPL();
  renderSupplierPriceHistory();
  renderThroughputHeatmap();
  renderClientRetention();
  renderCostTrends();
  renderOperatorAnalytics();
  // Round 12 additions
  renderAgedReceivables();
  renderSurveyAnalytics();
  renderNewVsReturning();
  renderQuoteFunnelChart();
  renderMonthlyTrendChart();
  renderRevenueForecast();
  renderMachineRevenueChart();
  renderProfitMarginChart();
  renderMachineAccuracy();
  renderClientSourceChart();
  // Round 13 additions
  renderWasteTrendChart();
  renderCycleTimeChart();
  renderCashFlowChart();
  renderExpenseCategoryChart();
  renderLeadTimeChart();
  renderNpsTrendChart();
  renderClientLtvTable();
  renderMachineDowntimeChart();
  renderMaintenanceCostChart();
  // Feature K: Time tracking analytics
  renderTimeAnalytics();
  // The VAT return card's picker and filed returns (operations-extras.js).
  if (typeof renderVatFiling === 'function') renderVatFiling();
}

function renderClientSourceChart() {
  const el = $('#clientSourceChart');
  if (!el) return;

  // The list is `lib/client-sources.js`'s, not six spelled out here. The six
  // that were spelled out here left out `online` — the source the intake
  // import stamps — so every customer who arrived through the shop's own
  // intake form, and their revenue, was drawn nowhere. The revenue also now
  // takes the same finished/unvoided/business filters as every other figure
  // on this screen; it used to count voided orders and personal jobs.
  const report = KhaytClientSources.byClient(
    { clients: clients || [], orders: printLog || [] },
    {
      revenueOf: orderEarnedBase,
      isFinished: (o) => KhaytOrderStatus.isFinished(o),
      countsForBusiness: _countsForBusiness,
    },
  );

  if (!report.rows.length) {
    el.innerHTML = `<p class="dash-empty">${escapeHtml(t('an.source_empty'))}</p>`;
    return;
  }

  const sourceColors = {
    instagram:  '#e1306c',
    referral:   '#22c55e',
    walk_in:    '#3b82f6',
    website:    '#f59e0b',
    online:     '#06b6d4',
    exhibition: '#a855f7',
    other:      '#6b7280',
  };

  const maxCount = Math.max(...report.rows.map(r => r.count), 1);

  const rows = report.rows.map(r => {
    const pct = Math.round((r.count / maxCount) * 100);
    return `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
          <div style="min-width:90px;font-size:var(--fs-meta, 12px);color:var(--text);text-align:end;">${escapeHtml(t('cl.source_' + r.source))}</div>
          <div style="flex:1;background:var(--border);border-radius:var(--r-sm, 4px);height:14px;overflow:hidden;">
            <div style="width:${pct}%;height:100%;background:${sourceColors[r.source] || 'var(--text-muted)'};border-radius:var(--r-sm, 4px);transition:width .4s;"></div>
          </div>
          <div style="min-width:60px;font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${r.count} · ${fmtPrice(r.revenue)}</div>
        </div>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.source_title'))}</h3>
      <div style="padding:8px 0;">${rows}</div>
    </div>`;
}

function renderQuoteFunnelChart() {
  const el = $('#quoteFunnelChart');
  if (!el) return;

  // `lib/quote-funnel.js`, not the filters that used to be here. The last step
  // counted `status === 'completed'` ONLY — and `delivered` is past completed
  // in Khayt's pipeline, so every job that reached a customer fell out of the
  // funnel's final step and the rate printed below was too low for every shop
  // that marks work delivered. A CANCELLED order also counted as converted,
  // and the business scope was ignored.
  const funnel = KhaytQuoteFunnel.quoteFunnel(
    { orders: printLog || [], now: Date.now() },
    { priceOf: orderNetRevenueBase, countsForBusiness: _countsForBusiness });
  const colours = {
    created: '#6366f1', sent: '#3b82f6', accepted: '#22c55e',
    converted: '#f59e0b', finished: '#10b981',
  };
  const labels = {
    created: 'an.funnel_created', sent: 'an.funnel_sent', accepted: 'an.funnel_accepted',
    converted: 'an.funnel_converted', finished: 'an.funnel_completed',
  };
  const steps = funnel.steps.map((s) => ({
    key: labels[s.key], count: s.count, color: colours[s.key],
  }));
  const allQuoteOrders = { length: funnel.steps[0].count };

  if (allQuoteOrders.length === 0) {
    el.innerHTML = '';
    return;
  }

  const maxCount = Math.max(allQuoteOrders.length, 1);

  const rows = steps.map((step, i) => {
    const pct = maxCount > 0 ? Math.round((step.count / maxCount) * 100) : 0;
    const convFromPrev = i > 0 && steps[i - 1].count > 0
      ? Math.round((step.count / steps[i - 1].count) * 100)
      : null;
    const convColor = convFromPrev !== null
      ? (convFromPrev >= 80 ? 'var(--success)' : convFromPrev >= 50 ? 'var(--warning)' : 'var(--danger)')
      : '';
    return `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;">
        <div style="min-width:130px;font-size:var(--fs-meta, 12px);color:var(--text);text-align:end;">${escapeHtml(t(step.key))}</div>
        <div style="flex:1;background:var(--border);border-radius:var(--r-sm, 4px);height:18px;overflow:hidden;">
          <div style="width:${pct}%;height:100%;background:${step.color};border-radius:var(--r-sm, 4px);transition:width .4s;display:flex;align-items:center;justify-content:flex-end;padding-inline-end:6px;">
            ${step.count > 0 ? `<span style="font-size:var(--fs-eyebrow, 10px);font-weight:700;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.5);">${step.count}</span>` : ''}
          </div>
        </div>
        <div style="min-width:56px;font-size:var(--fs-meta, 12px);color:var(--text-muted);display:flex;flex-direction:column;align-items:flex-start;line-height:1.3;">
          <span>${step.count}</span>
          ${convFromPrev !== null ? `<span style="font-size:var(--fs-eyebrow, 10px);color:${convColor};">${convFromPrev}%</span>` : ''}
        </div>
      </div>`;
  }).join('');

  const overallRate = funnel.totals.winRateByCount == null
    ? 0 : Math.round(funnel.totals.winRateByCount * 100);

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;">
        <span class="swatch"></span>${escapeHtml(t('an.funnel_title'))}
        <span style="margin-inline-start:10px;font-size:var(--fs-eyebrow, 11px);font-weight:600;padding:2px 8px;border-radius:var(--r-md, 10px);background:rgba(99,102,241,0.15);color:#818cf8;">
          ${escapeHtml(t('an.funnel_overall'))}: ${overallRate}%
        </span>
      </h3>
      ${rows}
    </div>`;
}

/** The notes of the months a chart shows (lib/pnl-report.js rows asked with `noteCtx`). */
function monthNotes(rows, months) {
  return KhaytReportNotes.joined(rows.filter((r) => months.includes(r.period)).map((r) => r.notes));
}

/* ── Monthly Revenue vs Expense Trend ───────────────────── */
function renderMonthlyTrendChart() {
  const el = $('#monthlyTrendChart');
  if (!el) return;
  if (typeof KhaytPnl === 'undefined') { el.innerHTML = ''; return; }

  // Build last 6 months (YYYY-MM strings, oldest first)
  const today = new Date();
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  // The P&L rule by month — lib/pnl-report.js, the one the Mac draws from too.
  // This used to sum `completed` only (a legacy delivered job vanished), skip
  // the trade check, and book the customer's VAT as revenue; the rule does
  // none of those. Expenses here are what the shop paid, net of the tax it
  // reclaims, without the fixed overhead — the bar is spending, not the P&L.
  const rows = KhaytPnl.pnlByPeriod(printLog, expenses, {
    settings, clients, currencies: (typeof CURRENCIES !== 'undefined') ? CURRENCIES : undefined,
    now: today, granularity: 'month', wasteLog: (typeof wasteLog !== 'undefined' ? wasteLog : []),
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : []),
    inventory: (typeof inventory !== 'undefined' ? inventory : []),
    machines: (typeof machines !== 'undefined' ? machines : []),
    recentMonthlyHours: (typeof machineRecentHours === 'function' ? machineRecentHours() : {}),
    noteCtx: reportNoteCtx(),
  });
  // No cost of a job is in this chart, so nothing in it is estimated; the other two lines still hold.
  const notes = { ...monthNotes(rows, months), estimated: 0 };
  // Which lines make the expense bar is lib/pnl-trend.js's, shared with the Mac.
  const revByMonth = {};
  const expByMonth = {};
  KhaytPnlTrend.monthlyTrend(rows, months).forEach(r => { revByMonth[r.month] = r.revenue; expByMonth[r.month] = r.expenses; });

  const maxVal = Math.max(...months.map(m => Math.max(revByMonth[m], expByMonth[m])), 1);

  // SVG dimensions
  const svgW = 560, svgH = 160;
  const padL = 50, padR = 12, padT = 24, padB = 36;
  const chartW = svgW - padL - padR;
  const chartH = svgH - padT - padB;
  const groupW = chartW / months.length;
  const barW = Math.min(22, groupW * 0.35);
  const gap = 4;
  // Arabic reads time right to left: the oldest month sits at the right edge, the value axis
  // with it, and each pair keeps revenue on the reading-start side. The plot keeps its width.
  const rtl = typeof document !== 'undefined' && document.documentElement.getAttribute('dir') === 'rtl';
  const plotL = rtl ? padR : padL;
  const axisX = rtl ? plotL + chartW : plotL;
  // An amount is a left-to-right run inside Arabic text: without this "-800.00" shows as
  // "800.00-". SVG text takes direction="ltr"; plain text (the hover title) takes an isolate.
  const NUM = 'direction="ltr" unicode-bidi="isolate"';
  const ltrRun = (s) => `\u2066${s}\u2069`;

  // Y-axis labels (3 lines: 0, 50%, 100%)
  const yLabels = [0, 0.5, 1].map(f => {
    const yVal = Math.round(maxVal * f);
    const y = padT + chartH - f * chartH;
    return `<text class="an-y" x="${rtl ? axisX + 6 : axisX - 6}" y="${y + 4}" text-anchor="${rtl ? 'start' : 'end'}" ${NUM} font-size="${_anFs('eyebrow', 9)}" fill="var(--text-muted)">${fmtMoney(yVal)}</text>
            <line x1="${plotL}" y1="${y}" x2="${plotL + chartW}" y2="${y}" stroke="var(--border)" stroke-dasharray="3,3" stroke-width="0.5"/>`;
  }).join('');

  const bars = months.map((m, i) => {
    const rev = revByMonth[m];
    const exp = expByMonth[m];
    const col = rtl ? months.length - 1 - i : i;
    const cx = plotL + col * groupW + groupW / 2;
    // Revenue first in reading order: on the left in English, on the right in Arabic.
    const revX = rtl ? cx + gap / 2 : cx - barW - gap / 2;
    const expX = rtl ? cx - barW - gap / 2 : cx + gap / 2;
    const revH = rev > 0 ? Math.max(2, (rev / maxVal) * chartH) : 0;
    const expH = exp > 0 ? Math.max(2, (exp / maxVal) * chartH) : 0;
    const revY = padT + chartH - revH;
    const expY = padT + chartH - expH;
    // 'YYYY-MM-01' alone parses as UTC midnight: west of UTC that is the month before. Build it local.
    const label = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleDateString(localeTag(), { month: 'short' });
    const profit = rev - exp;
    // C2 (Figma 298:151, panel D): the theme's accent and its neutral ink, not a red/green pair that
    // colour-blind owners cannot tell apart. Colour stays for the one condition: a month at a loss.
    const profitColor = profit >= 0 ? 'var(--text)' : 'var(--danger)';
    const revTip = escapeHtml(`${t('an.monthly_rev')} · ${label}: ${ltrRun(fmtMoney(rev))}`);
    const expTip = escapeHtml(`${t('an.monthly_exp')} · ${label}: ${ltrRun(fmtMoney(exp))}`);

    return `
      <rect class="an-bar an-bar-rev" x="${revX}" y="${revY}" width="${barW}" height="${revH}" fill="var(--accent)" rx="2"><title>${revTip}</title></rect>
      <rect class="an-bar an-bar-exp" x="${expX}" y="${expY}" width="${barW}" height="${expH}" fill="var(--text-muted)" opacity="0.55" rx="2"><title>${expTip}</title></rect>
      ${(rev > 0 || exp > 0) ? `<text x="${cx}" y="${Math.min(revY, expY) - 4}" text-anchor="middle" ${NUM} class="an-profit" font-size="${_anFs('eyebrow', 9)}" fill="${profitColor}" font-weight="600">${fmtMoney(profit)}</text>` : ''}
      <text class="an-month" x="${cx}" y="${padT + chartH + 16}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${label}</text>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.monthly_trend_title'))}</h3>
      <div style="display:flex;gap:16px;margin-bottom:8px;font-size:var(--fs-eyebrow, 11px);">
        <span><span style="display:inline-block;width:10px;height:10px;background:var(--accent);border-radius:2px;margin-inline-end:4px;"></span>${escapeHtml(t('an.monthly_rev'))}</span>
        <span><span style="display:inline-block;width:10px;height:10px;background:var(--text-muted);opacity:.55;border-radius:2px;margin-inline-end:4px;"></span>${escapeHtml(t('an.monthly_exp'))}</span>
        <span style="color:var(--text-muted);">${escapeHtml(t('an.monthly_profit_above'))}</span>
      </div>
      <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;max-width:${svgW}px;overflow:visible;">
        ${yLabels}
        ${bars}
        <line class="an-axis" x1="${axisX}" y1="${padT}" x2="${axisX}" y2="${padT + chartH}" stroke="var(--border)" stroke-width="1"/>
        <line x1="${plotL}" y1="${padT + chartH}" x2="${plotL + chartW}" y2="${padT + chartH}" stroke="var(--border)" stroke-width="1"/>
      </svg>
      ${reportNotesHtml(notes)}
    </div>`;
}

/** A line icon from renderer/icons.js (its own SVG, never caller text), or '' where the set is not loaded. */
function _anIco(name, size) {
  const svg = (typeof window !== 'undefined' && window.KhaytIcons) ? window.KhaytIcons.icon(name, size || 15) : '';
  return svg ? `<span class="pf-ico" aria-hidden="true">${svg}</span>` : '';
}

/* ── Revenue forecast (regression over recent months → next 3) ──────────── */
function renderRevenueForecast() {
  const el = $('#revenueForecastChart');
  if (!el) return;
  if (typeof KhaytForecast === 'undefined') { el.innerHTML = ''; return; }
  const f = KhaytForecast.forecast(printLog, { now: Date.now(), months: 6, periods: 3, revenueOf: orderEarnedBase });
  if (f.method === 'none') { el.innerHTML = ''; return; } // nothing to forecast yet

  const monShort = (label) => { try { return new Date(+label.slice(0, 4), +label.slice(5, 7) - 1, 1).toLocaleDateString(localeTag(), { month: 'short' }); } catch { return label; } };
  const series = [
    ...f.history.map((h) => ({ label: monShort(h.label), val: h.revenue, projected: false })),
    ...f.projection.map((p) => ({ label: monShort(p.label), val: p.projected, projected: true })),
  ];
  const maxVal = Math.max(...series.map((s) => s.val), 1);
  const svgW = 560, svgH = 160, padL = 50, padR = 12, padT = 24, padB = 36;
  const chartW = svgW - padL - padR, chartH = svgH - padT - padB;
  const at = chartX(svgW);   // the whole drawing: the months, and the value axis with them
  const rtl = at(0) !== 0;
  const groupW = chartW / series.length, barW = Math.min(26, groupW * 0.55);
  const yLabels = [0, 0.5, 1].map((fr) => {
    const y = padT + chartH - fr * chartH;
    return `<text x="${at(padL - 6)}" y="${y + 4}" text-anchor="${rtl ? 'start' : 'end'}" direction="ltr" unicode-bidi="isolate" font-size="${_anFs('eyebrow', 9)}" fill="var(--text-muted)">${fmtMoney(Math.round(maxVal * fr))}</text>
            <line x1="${at(padL)}" y1="${y}" x2="${at(padL + chartW)}" y2="${y}" stroke="var(--border)" stroke-dasharray="3,3" stroke-width="0.5"/>`;
  }).join('');
  const bars = series.map((s, i) => {
    const cx = at(padL + i * groupW + groupW / 2);
    const h = s.val > 0 ? Math.max(2, (s.val / maxVal) * chartH) : 0;
    const y = padT + chartH - h;
    const fill = s.projected ? 'var(--primary, #6366f1)' : '#22c55e';
    const op = s.projected ? '0.45' : '0.85';
    const dash = s.projected ? ' stroke="var(--primary,#6366f1)" stroke-width="1" stroke-dasharray="3,2"' : '';
    return `<rect x="${cx - barW / 2}" y="${y}" width="${barW}" height="${h}" fill="${fill}" opacity="${op}" rx="2"${dash}/>
      <text x="${cx}" y="${padT + chartH + 16}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(s.label)}</text>`;
  }).join('');
  const trend = f.trendPct == null ? ''
    : `<span style="color:${f.trendPct >= 0 ? '#22c55e' : '#ef4444'};font-weight:600;">${f.trendPct >= 0 ? '▲' : '▼'} ${Math.abs(f.trendPct)}%</span>`;
  const note = f.method === 'average' ? ` · <span style="color:var(--text-muted);">${escapeHtml(t('an.forecast_avg') || 'based on average (limited history)')}</span>` : '';

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.forecast_title') || 'Revenue forecast')}</h3>
      <div style="font-size:var(--fs-body, 13px);margin-bottom:8px;">
        ${escapeHtml(t('an.forecast_next') || 'Projected next month')}: <strong>${fmtPrice(f.nextMonth)}</strong> ${trend}${note}
      </div>
      <div style="display:flex;gap:16px;margin-bottom:8px;font-size:var(--fs-eyebrow, 11px);">
        <span><span style="display:inline-block;width:10px;height:10px;background:#22c55e;border-radius:2px;margin-inline-end:4px;"></span>${escapeHtml(t('an.forecast_actual') || 'Actual')}</span>
        <span><span style="display:inline-block;width:10px;height:10px;background:var(--primary,#6366f1);opacity:.5;border-radius:2px;margin-inline-end:4px;"></span>${escapeHtml(t('an.forecast_projected') || 'Projected')}</span>
      </div>
      <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;max-width:${svgW}px;overflow:visible;">
        ${yLabels}
        ${bars}
        <line x1="${at(padL)}" y1="${padT}" x2="${at(padL)}" y2="${padT + chartH}" stroke="var(--border)" stroke-width="1"/>
        <line x1="${at(padL)}" y1="${padT + chartH}" x2="${at(padL + chartW)}" y2="${padT + chartH}" stroke="var(--border)" stroke-width="1"/>
      </svg>
    </div>`;
}

/* ── Revenue by machine chart ───────────────────────────── */
function renderMachineRevenueChart() {
  const el = $('#machineRevenueChart');
  if (!el) return;

  // Both spellings of finished — see `KhaytOrderStatus.isFinished`. This read
  // `completed` alone, so every job a shop had marked delivered was missing
  // from what its printers had earned.
  const completed = printLog.filter(o => KhaytOrderStatus.isFinished(o) && o.machineId);
  if (completed.length === 0) { el.innerHTML = ''; return; }

  const machMap = {};
  for (const m of machines) {
    machMap[m.id] = { name: m.name || m.model || m.id, color: m.color || '#6b7280', revenue: 0, count: 0 };
  }
  // Also capture orders with machineId that no longer maps to a known machine
  for (const o of completed) {
    if (!machMap[o.machineId]) {
      machMap[o.machineId] = { name: o.machine || o.machineId, color: '#6b7280', revenue: 0, count: 0 };
    }
    machMap[o.machineId].revenue += orderEarnedBase(o);
    machMap[o.machineId].count++;
  }

  const rows = Object.values(machMap)
    .filter(m => m.count > 0)
    .sort((a, b) => b.revenue - a.revenue);

  if (rows.length === 0) { el.innerHTML = ''; return; }

  const maxRev = rows[0].revenue;

  const bars = rows.map(m => {
    const pct = maxRev > 0 ? Math.round((m.revenue / maxRev) * 100) : 0;
    return `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:9px;">
        <div style="display:flex;align-items:center;gap:6px;min-width:130px;overflow:hidden;">
          <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${safeCssColor(m.color)};flex-shrink:0;"></span>
          <span style="font-size:var(--fs-meta, 12px);font-weight:500;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.name)}</span>
        </div>
        <div style="flex:1;background:var(--border);border-radius:var(--r-sm, 4px);height:14px;overflow:hidden;">
          <div style="width:${pct}%;height:100%;background:${safeCssColor(m.color)};border-radius:var(--r-sm, 4px);transition:width .4s;opacity:0.85;"></div>
        </div>
        <div style="min-width:100px;font-size:var(--fs-meta, 12px);text-align:end;">
          <span style="color:var(--success);font-weight:600;">${fmtPrice(m.revenue)}</span>
          <span style="color:var(--text-muted);font-size:var(--fs-eyebrow, 11px);margin-inline-start:4px;">${m.count} ${escapeHtml(t('an.jobs') || 'jobs')}</span>
        </div>
      </div>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.machine_rev_title'))}</h3>
      <div style="padding:4px 0;">${bars}</div>
    </div>`;
}

function renderProfitMarginChart() {
  const el = $('#profitMarginChart');
  if (!el) return;
  if (typeof KhaytPnl === 'undefined') { el.innerHTML = ''; return; }

  const today = new Date();
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  // Blended, from the P&L rule by month (lib/pnl-report.js): money accumulated
  // and divided once, never the mean of per-job percentages. The margin is on
  // revenue NET OF TAX now, in the shop's currency, and a legacy `delivered`
  // job counts — three things this function used to do differently.
  const rows = KhaytPnl.pnlByPeriod(printLog, expenses, {
    settings, clients, currencies: (typeof CURRENCIES !== 'undefined') ? CURRENCIES : undefined,
    now: today, granularity: 'month', wasteLog: (typeof wasteLog !== 'undefined' ? wasteLog : []),
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : []),
    inventory: (typeof inventory !== 'undefined' ? inventory : []),
    machines: (typeof machines !== 'undefined' ? machines : []),
    recentMonthlyHours: (typeof machineRecentHours === 'function' ? machineRecentHours() : {}),
    noteCtx: reportNoteCtx(),
  });
  const estimated = new Set(rows.filter((r) => r.notes && r.notes.estimated > 0).map((r) => r.period));
  const vals = KhaytPnlTrend.marginTrend(rows, months).map(r => r.marginPct);

  const hasData = vals.some(v => v !== null);
  if (!hasData) { el.innerHTML = ''; return; }

  const maxVal = Math.max(...vals.filter(v => v !== null), 1);
  const H = 120, BAR_W = 40, GAP = 28;
  const rtl = document.documentElement.getAttribute('dir') === 'rtl';
  const total = months.length;
  const chartW = total * (BAR_W + GAP);

  const bars = months.map((m, i) => {
    const v = vals[i];
    if (v === null) return '';
    // 42: the month below the bar and the figure above it; at 30 the tallest bar's own figure was cut off.
    const bh = Math.max(4, Math.round((v / maxVal) * (H - 42)));
    const x = rtl ? chartW - BAR_W - i * (BAR_W + GAP) : i * (BAR_W + GAP);   // Arabic: the oldest month on the right
    const y = H - 22 - bh;
    const col = v >= 40 ? '#22c55e' : v >= 20 ? '#f59e0b' : '#ef4444';
    const label = m.slice(5);
    return `<rect x="${x}" y="${y}" width="${BAR_W}" height="${bh}" rx="3" fill="${col}" opacity="0.85"/>
      <text x="${x + BAR_W / 2}" y="${y - 4}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="${col}">${escapeHtml(approxText(`${v.toFixed(0)}%`, estimated.has(m)))}</text>
      <text x="${x + BAR_W / 2}" y="${H - 6}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(label)}</text>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;">
        <span class="swatch"></span>${escapeHtml(t('an.profit_margin_title') || 'Avg profit margin by month')}
      </h3>
      <div style="overflow-x:auto;">
        <svg width="${chartW}" height="${H}" style="display:block;min-width:200px;">
          ${bars}
        </svg>
      </div>
      ${reportNotesHtml(monthNotes(rows, months), true)}
    </div>`;
}

// ── Analytics Round 13: 9 new charts ──────────────────────────────────────────

function renderWasteTrendChart() {
  const el = $('#wasteTrendChart');
  if (!el) return;
  if (typeof KhaytWasteTrend === 'undefined') { el.innerHTML = ''; return; }
  // The arithmetic is lib/waste-trend.js — the same rule the Mac app draws.
  // The three named types come from the DATA now: this function named
  // `adhesion` by hand while the log says `bed_adhesion`, so every failed
  // first layer landed in "other".
  const trend = KhaytWasteTrend.wasteTrend(wasteLog, { now: Date.now(), months: 6, named: 3 });
  const months = trend.months.map((m) => ({ key: m.key, label: `${m.key.slice(5, 7)}/${m.key.slice(2, 4)}` }));
  const allTypes = trend.types;
  const palette = ['#f59e0b', '#ef4444', '#f97316'];
  const typeColors = {};
  allTypes.forEach((ft, i) => { typeColors[ft] = ft === 'other' ? '#6b7280' : palette[i % palette.length]; });
  const data = {};
  trend.months.forEach((m) => { data[m.key] = {}; allTypes.forEach((ft) => { data[m.key][ft] = m.byType[ft] || 0; }); });
  if (trend.total <= 0) {
    el.innerHTML = '';
    return;
  }

  const maxVal = Math.max(...months.map(m => allTypes.reduce((s, ft) => s + data[m.key][ft], 0)), 1);
  const H = 140, BAR_W = 14, GAP = 30;
  const groupW = allTypes.length * BAR_W + 4;
  const chartW = months.length * (groupW + GAP);
  const at = chartX(chartW);

  const bars = months.map((m, mi) => {
    const gx = mi * (groupW + GAP);
    const bars2 = allTypes.map((ft, fi) => {
      const v = data[m.key][ft];
      if (!v) return '';
      const bh = Math.max(3, Math.round((v / maxVal) * (H - 32)));
      const x = at(gx + fi * BAR_W, BAR_W - 2);
      const y = H - 22 - bh;
      return `<rect x="${x}" y="${y}" width="${BAR_W - 2}" height="${bh}" rx="2" fill="${typeColors[ft]}" opacity="0.85"/>`;
    }).join('');
    return `${bars2}<text x="${at(gx + groupW / 2)}" y="${H - 6}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(m.label)}</text>`;
  }).join('');

  const legend = allTypes.map(ft => `<span style="display:inline-flex;align-items:center;gap:4px;margin-inline-end:10px;font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${typeColors[ft]};"></span>${escapeHtml(ft)}</span>`).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:8px;"><span class="swatch"></span>${escapeHtml(t('an.waste_trend') || 'Waste by failure type')}</h3>
      <div style="margin-bottom:6px;">${legend}</div>
      <div style="overflow-x:auto;">
        <svg width="${chartW}" height="${H}" style="display:block;min-width:200px;">${bars}</svg>
      </div>
    </div>`;
}

/** Where a thing `w` wide at `x` stands in a drawing `width` wide: mirrored in Arabic, so the first is on the right. */
function chartX(width) {
  const rtl = typeof document !== 'undefined' && document.documentElement.getAttribute('dir') === 'rtl';
  return (x, w = 0) => (rtl ? width - x - w : x);
}

function renderCycleTimeChart() {
  const el = $('#cycleTimeChart');
  if (!el) return;
  if (typeof KhaytCycleTime === 'undefined') { el.innerHTML = ''; return; }
  // The arithmetic is lib/cycle-time.js — the same rule the Mac app draws —
  // and it counts a DELIVERED job, which this function used to leave out.
  const cycle = KhaytCycleTime.cycleTime(printLog, {
    now: Date.now(), months: 6, countsForBusiness: (o) => _countsForBusiness(o),
  });
  const months = cycle.months.map((m) => ({ key: m.key, label: `${m.key.slice(5, 7)}/${m.key.slice(2, 4)}` }));
  const vals = cycle.months.map((m) => m.avgDays);

  const hasData = vals.some(v => v !== null);
  if (!hasData) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.cycle_time') || 'Avg cycle time (days)')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  const maxVal = Math.max(...vals.filter(v => v !== null), 1);
  const H = 130, BAR_W = 40, GAP = 28;
  const chartW = months.length * (BAR_W + GAP);
  const at = chartX(chartW);

  const bars = months.map((m, i) => {
    const v = vals[i];
    if (v === null) return `<text x="${at(i * (BAR_W + GAP) + BAR_W / 2)}" y="${H - 6}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(m.label)}</text>`;
    const bh = Math.max(4, Math.round((v / maxVal) * (H - 36)));
    const x = at(i * (BAR_W + GAP), BAR_W);
    const y = H - 22 - bh;
    const label = v.toFixed(1);
    return `<rect x="${x}" y="${y}" width="${BAR_W}" height="${bh}" rx="3" fill="var(--primary)" opacity="0.8"/>
      <text x="${x + BAR_W / 2}" y="${y - 4}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--primary)">${escapeHtml(label)}</text>
      <text x="${x + BAR_W / 2}" y="${H - 6}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(m.label)}</text>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;"><span class="swatch"></span>${escapeHtml(t('an.cycle_time') || 'Avg cycle time (days)')}</h3>
      <div style="overflow-x:auto;">
        <svg width="${chartW}" height="${H}" style="display:block;min-width:200px;">${bars}</svg>
      </div>
    </div>`;
}

function renderCashFlowChart() {
  const el = $('#cashFlowChart');
  if (!el) return;

  const today = new Date();
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}`
    });
  }

  // `lib/cash-flow.js`, not the arithmetic that used to be here — which had
  // three faults, and the first is the one that matters:
  //
  //   `paidAt` is set on ANY payment, a deposit included, and this counted the
  //   job's WHOLE revenue on that day. A 10% deposit on a 20,000 job drew
  //   20,000 of cash in, on the one chart whose entire subject is money the
  //   shop actually has.
  //
  // It also counted voided orders, and ignored the business scope that every
  // neighbouring figure applies.
  const flow = KhaytCashFlow.cashFlow({
    orders: printLog || [],
    expenses: expenses || [],
    endMonth: localMonthStr(today),
    months: months.length,
    settings,   // a tax-added shop collected the tax too
    // A job in its customer's currency is converted at that currency (money fuzz r5, the Mac's #3188).
    clients: typeof clients !== 'undefined' ? clients : [],
  }, { revenueOf: orderNetRevenueBase, countsForBusiness: _countsForBusiness });
  const revByMonth = {};
  const expByMonth = {};
  for (const r of flow.rows) { revByMonth[r.month] = r.collected; expByMonth[r.month] = r.paidOut; }

  const hasData = flow.totals.anyMovement;
  if (!hasData) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.cash_flow') || 'Cash flow')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  const maxVal = Math.max(...months.flatMap(m => [revByMonth[m.key], expByMonth[m.key]]), 1);
  const H = 140, BAR_W = 22, GAP = 28;
  const groupW = BAR_W * 2 + 4;
  const chartW = months.length * (groupW + GAP);
  const at = chartX(chartW);

  const bars = months.map((m, i) => {
    const rv = revByMonth[m.key];
    const ev = expByMonth[m.key];
    const gx = i * (groupW + GAP);
    const rbh = Math.max(rv > 0 ? 3 : 0, Math.round((rv / maxVal) * (H - 32)));
    const ebh = Math.max(ev > 0 ? 3 : 0, Math.round((ev / maxVal) * (H - 32)));
    return `${rbh > 0 ? `<rect x="${at(gx, BAR_W)}" y="${H - 22 - rbh}" width="${BAR_W}" height="${rbh}" rx="2" fill="var(--success)" opacity="0.85"/>` : ''}
      ${ebh > 0 ? `<rect x="${at(gx + BAR_W + 4, BAR_W)}" y="${H - 22 - ebh}" width="${BAR_W}" height="${ebh}" rx="2" fill="var(--danger)" opacity="0.75"/>` : ''}
      <text x="${at(gx + groupW / 2)}" y="${H - 6}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(m.label)}</text>`;
  }).join('');

  const legend = `<span style="display:inline-flex;align-items:center;gap:4px;margin-inline-end:10px;font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:var(--success);"></span>${escapeHtml(t('an.collected') || 'Collected')}</span><span style="display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:var(--danger);"></span>${escapeHtml(t('an.expenses_paid') || 'Expenses')}</span>`;

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:8px;"><span class="swatch"></span>${escapeHtml(t('an.cash_flow') || 'Cash flow')}</h3>
      <div style="margin-bottom:6px;">${legend}</div>
      <div style="overflow-x:auto;">
        <svg width="${chartW}" height="${H}" style="display:block;min-width:200px;">${bars}</svg>
      </div>
      ${flow.totals.undated > 0 ? `<p style="color:var(--text-muted);font-size:var(--fs-meta, 12px);margin:6px 0 0;">${escapeHtml(t('an.cf_undated', { amount: fmtPrice(flow.totals.undated) }))}</p>` : ''}
      ${flow.totals.undatedOut > 0 ? `<p style="color:var(--text-muted);font-size:var(--fs-meta, 12px);margin:4px 0 0;">${escapeHtml(t('an.cf_undated_out', { amount: fmtPrice(flow.totals.undatedOut) }))}</p>` : ''}
    </div>`;
}

function renderExpenseCategoryChart() {
  const el = $('#expenseCategoryChart');
  if (!el) return;

  const filtered = (expenses || []).filter(e => inRange(e.date, analyticsRange, 'analytics'));
  if (!filtered.length) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.exp_by_cat') || 'Expenses by category')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  // THE TAX ON A PURCHASE IS NOT A COST for a registered shop — it is
  // reclaimed. The P&L has always charged `paid - claimable`; this summed the
  // gross, so the two disagreed by the whole of it. One rule now, in
  // `lib/expense-categories.js`, and the same reclaim test the P&L uses.
  const taxProfile = KhaytTax.profileFromSettings(settings || {});
  const reclaimsTax = !!(taxProfile && (taxProfile.rates || []).length);
  const grouped = KhaytExpenseCategories.byCategory(filtered, { reclaimsTax });
  const maxV = grouped.biggest || 1;
  const BAR_MAX_W = 200;

  const rows = grouped.rows.map(({ category: cat, amount: v, share }) => {
    const pct = Math.round(share * 100);
    const bw = Math.round((v / maxV) * BAR_MAX_W);
    return `<tr>
      <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);white-space:nowrap;">${escapeHtml(expCatLabel(cat))}</td>
      <td style="padding:6px 8px;">
        <div style="background:var(--primary);opacity:0.7;height:14px;border-radius:3px;width:${bw}px;min-width:4px;"></div>
      </td>
      <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;white-space:nowrap;">${escapeHtml(fmtPrice(v))}</td>
      <td style="padding:6px 8px;font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);text-align:end;">${pct}%</td>
    </tr>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;"><span class="swatch"></span>${escapeHtml(t('an.exp_by_cat') || 'Expenses by category')}</h3>
      <div style="overflow-x:auto;">
        <table style="border-collapse:collapse;width:100%;"><tbody>${rows}</tbody></table>
      </div>
    </div>`;
}

function renderLeadTimeChart() {
  const el = $('#leadTimeTable');
  if (!el) return;
  if (typeof KhaytCycleTime === 'undefined') { el.innerHTML = ''; return; }
  // lib/cycle-time.js: a delivered job counts, and a job taken from the
  // catalogue joins its PRODUCT rather than a row of its own spelling.
  const lead = KhaytCycleTime.leadTimeByProduct(printLog, {
    top: 10, countsForBusiness: (o) => _countsForBusiness(o),
  });
  if (lead.jobs < 3) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.lead_time') || 'Lead time by product')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }
  const rows = lead.rows.map((r) => ({ name: r.name, avg: r.avgDays, fastest: r.fastest, slowest: r.slowest, count: r.jobs }));

  const daysLabel = escapeHtml(t('an.days') || 'days');
  const tableRows = rows.map(r => `<tr>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);">${escapeHtml(r.name)}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;">${r.avg.toFixed(1)} ${daysLabel}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;">${r.fastest.toFixed(1)}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;">${r.slowest.toFixed(1)}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;">${r.count}</td>
  </tr>`).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;"><span class="swatch"></span>${escapeHtml(t('an.lead_time') || 'Lead time by product')}</h3>
      <div style="overflow-x:auto;">
        <table style="border-collapse:collapse;width:100%;font-size:var(--fs-meta, 12px);">
          <thead><tr style="border-bottom:1px solid var(--border);">
            <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('ord.project') || 'Product')}</th>
            <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.lead_time_avg') || 'Avg Days')}</th>
            <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.lead_time_fastest') || 'Fastest')}</th>
            <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.lead_time_slowest') || 'Slowest')}</th>
            <th style="padding:6px 8px;text-align:end;">#</th>
          </tr></thead>
          <tbody>${tableRows}</tbody>
        </table>
      </div>
    </div>`;
}

function renderNpsTrendChart() {
  const el = $('#npsTrendChart');
  if (!el) return;

  const today = new Date();
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}`
    });
  }

  // Count, average and line all describe the SAME six months now. The caption
  // used to be computed over every rating the shop had ever collected, which
  // could contradict every dot above it.
  const report = KhaytRatingTrend.trend(printLog || [], months.map(m => m.key));
  if (!report.enough) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.nps_trend') || 'Customer rating trend')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  const H = 120, W_PER = 60;
  const chartW = months.length * W_PER;
  const at = chartX(chartW);
  const MIN_R = KhaytRatingTrend.MIN_RATING, MAX_R = KhaytRatingTrend.MAX_RATING;

  const points = report.points.map((pt, i) => {
    if (pt.average === null) return null;
    const x = at(i * W_PER + W_PER / 2);
    const y = Math.round(H - 24 - ((pt.average - MIN_R) / (MAX_R - MIN_R)) * (H - 40));
    return { x, y, v: pt.average };
  }).filter(Boolean);

  const polyline = points.length >= 2
    ? `<polyline points="${points.map(p => `${p.x},${p.y}`).join(' ')}" fill="none" stroke="var(--primary)" stroke-width="2" stroke-linejoin="round"/>`
    : '';

  const dots = points.map(p => `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--primary)"/>
    <text x="${p.x}" y="${p.y - 8}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--primary)">${p.v.toFixed(1)}</text>`).join('');

  const labels = months.map((m, i) => `<text x="${at(i * W_PER + W_PER / 2)}" y="${H - 6}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(m.label)}</text>`).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;"><span class="swatch"></span>${escapeHtml(t('an.nps_trend') || 'Customer rating trend')}</h3>
      <div style="overflow-x:auto;">
        <svg width="${chartW}" height="${H}" style="display:block;min-width:200px;">${polyline}${dots}${labels}</svg>
      </div>
      <p style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-top:6px;">${escapeHtml(String(report.responses))} ${escapeHtml(t('an.nps_responses') || 'responses · Avg')} ${report.average.toFixed(1)} / ${MAX_R}</p>
    </div>`;
}

function renderClientLtvTable() {
  const el = $('#clientLtvTable');
  if (!el) return;

  if (!(clients || []).length) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.client_ltv') || 'Customer lifetime value')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  // `lib/client-value.js`, not the arithmetic that used to be here — which
  // counted EVERY order carrying the client's id, with no status check at all.
  // So a customer who asked for ten quotes and bought nothing sat at the top of
  // "lifetime value", which is the one place on this screen that must not
  // reward asking. Voided orders and work outside the shop's trade counted too.
  const report = KhaytClientValue.clientValue({
    clients: clients || [], orders: printLog || [], now: Date.now(), limit: 10,
  }, {
    revenueOf: orderEarnedBase,
    countsForBusiness: _countsForBusiness,
  });
  const ltvData = report.rows.map((r) => ({
    name: r.name || '—', ltv: r.value, count: r.jobs, avgVal: r.averageJob,
    lastOrder: r.lastSeen == null ? null : new Date(r.lastSeen), churnRisk: r.quiet,
  }));

  if (!ltvData.some(d => d.ltv > 0)) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.client_ltv') || 'Customer lifetime value')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  const tableRows = ltvData.map((d, i) => `<tr>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);">${i + 1}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);">${escapeHtml(d.name)}${d.churnRisk ? ` <span class="an-risk" role="img" style="color:var(--warning)" title="${escapeHtml(t('an.churn_risk') || 'Churn risk')}" aria-label="${escapeHtml(t('an.churn_risk') || 'Churn risk')}">${_anIco('alert', 12)}</span>` : ''}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;font-weight:600;">${escapeHtml(fmtPrice(d.ltv))}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;">${d.count}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;">${escapeHtml(fmtPrice(d.avgVal))}</td>
    <td style="padding:6px 8px;font-size:var(--fs-meta, 12px);text-align:end;color:var(--text-muted);">${d.lastOrder ? escapeHtml(localDateStr(d.lastOrder)) : '—'}</td>
  </tr>`).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;"><span class="swatch"></span>${escapeHtml(t('an.client_ltv') || 'Customer lifetime value')}</h3>
      <div style="overflow-x:auto;">
        <table style="border-collapse:collapse;width:100%;font-size:var(--fs-meta, 12px);">
          <thead><tr style="border-bottom:1px solid var(--border);">
            <th style="padding:6px 8px;text-align:start;">#</th>
            <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('cl.name') || 'Client')}</th>
            <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.ltv') || 'LTV')}</th>
            <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.op_jobs') || '# Orders')}</th>
            <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.avg_order') || 'Avg')}</th>
            <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('ord.date') || 'Last Order')}</th>
          </tr></thead>
          <tbody>${tableRows}</tbody>
        </table>
      </div>
    </div>`;
}

function renderMachineDowntimeChart() {
  const el = $('#machineDowntimeChart');
  if (!el) return;

  const today = new Date();
  const months = [];
  for (let i = 2; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}`,
      start: new Date(d.getFullYear(), d.getMonth(), 1),
      end:   new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999)
    });
  }

  // `lib/downtime.js`, which merges overlapping windows before it counts them.
  // Adding each window's length separately double-counted every overlap — two
  // maintenance windows a shop had recorded over the same days could report
  // more downtime in a month than the month has hours in it.
  const periods = months.map(m => ({ from: m.start.getTime(), to: m.end.getTime() }));
  const machineData = (machines || []).map(mach => {
    const hoursByMonth = KhaytDowntime.hoursByPeriod(mach, periods);
    return { name: mach.name || mach.id, hoursByMonth, total: hoursByMonth.reduce((s, h) => s + h, 0) };
  }).filter(d => d.total > 0);

  if (!machineData.length) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.downtime') || 'Machine downtime (hrs/month)')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  const stackColors = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6'];
  const maxMonthTotal = Math.max(...months.map((_, mi) => machineData.reduce((s, md) => s + md.hoursByMonth[mi], 0)), 1);
  const H = 140, BAR_W = 40, GAP = 24;
  const chartW = months.length * (BAR_W + GAP);
  const at = chartX(chartW);

  const bars = months.map((m, mi) => {
    const x = at(mi * (BAR_W + GAP), BAR_W);
    let yOffset = H - 22;
    const segments = machineData.map((md, ki) => {
      const v = md.hoursByMonth[mi];
      if (!v) return '';
      const bh = Math.max(2, Math.round((v / maxMonthTotal) * (H - 36)));
      yOffset -= bh;
      return `<rect x="${x}" y="${yOffset}" width="${BAR_W}" height="${bh}" rx="0" fill="${stackColors[ki % stackColors.length]}" opacity="0.85"/>`;
    }).join('');
    return `${segments}<text x="${x + BAR_W / 2}" y="${H - 6}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="var(--text-muted)">${escapeHtml(m.label)}</text>`;
  }).join('');

  const legend = machineData.map((md, ki) => `<span style="display:inline-flex;align-items:center;gap:4px;margin-inline-end:10px;font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${stackColors[ki % stackColors.length]};"></span>${escapeHtml(md.name)}</span>`).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:8px;"><span class="swatch"></span>${escapeHtml(t('an.downtime') || 'Machine downtime (hrs/month)')}</h3>
      <div style="margin-bottom:6px;">${legend}</div>
      <div style="overflow-x:auto;">
        <svg width="${chartW}" height="${H}" style="display:block;min-width:120px;">${bars}</svg>
      </div>
    </div>`;
}

function renderMaintenanceCostChart() {
  const el = $('#maintenanceCostChart');
  if (!el) return;

  // From the book's own `machMaintLog`, which is where the machine screen
  // writes a service. This read `machine.machMaintLog` — a property nothing
  // has ever written — so the chart was empty for every shop.
  const machData = KhaytMaintenanceCost.byMachine(machines, machMaintLog, {
    year: new Date().getFullYear(),
  });

  if (!machData.length) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.maint_cost') || 'Maintenance cost by machine')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data') || 'No data yet')}</p></div>`;
    return;
  }

  const maxVal = machData[0].total || 1;
  const H = 130, BAR_W = 44, GAP = 20;
  const chartW = machData.length * (BAR_W + GAP);
  const at = chartX(chartW);

  const bars = machData.map((d, i) => {
    const bh = Math.max(4, Math.round((d.total / maxVal) * (H - 48)));
    const x = at(i * (BAR_W + GAP), BAR_W);
    const y = H - 40 - bh;
    return `<rect x="${x}" y="${y}" width="${BAR_W}" height="${bh}" rx="3" fill="var(--warning)" opacity="0.85"/>
      <text x="${x + BAR_W / 2}" y="${y - 4}" text-anchor="middle" font-size="${_anFs('eyebrow', 9)}" fill="var(--warning)">${escapeHtml(fmtPrice(d.total))}</text>
      <text x="${x + BAR_W / 2}" y="${H - 22}" text-anchor="middle" font-size="${_anFs('eyebrow', 9)}" fill="var(--text-muted)" style="overflow:hidden;">${escapeHtml(d.name.slice(0, 10))}</text>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-head" style="margin-bottom:12px;"><span class="swatch"></span>${escapeHtml(t('an.maint_cost') || 'Maintenance cost by machine')}</h3>
      <div style="overflow-x:auto;">
        <svg width="${chartW}" height="${H}" style="display:block;min-width:120px;">${bars}</svg>
      </div>
    </div>`;
}

function renderMachineAccuracy() {
  const el = $('#machineAccuracySection');
  if (!el) return;
  if (typeof KhaytMachineAccuracy === 'undefined'
      || typeof KhaytPrinterActuals === 'undefined'
      || typeof KhaytEstimateVariance === 'undefined') { el.innerHTML = ''; return; }

  // The rule, not a fourth copy of the arithmetic. It reads the duration the
  // PRINTER reported and refuses a typed one — see lib/machine-accuracy.js for
  // why the wall clock cannot answer this and why the median is taken rather
  // than the ratio of totals.
  const deps = {
    compare: KhaytPrinterActuals.compareToEstimate,
    median: KhaytEstimateVariance.median,
    confidence: KhaytEstimateVariance.confidenceFor,
  };
  const rows = KhaytMachineAccuracy.accuracyByMachine(printLog, deps);
  const all  = KhaytMachineAccuracy.accuracyOverall(printLog, deps);

  if (!rows.length) {
    // Said, not left blank. A shop with a rack of finished prints and an empty
    // panel deserves to know the figures are waiting on a MEASURED time.
    el.innerHTML = `<div style="margin-top:12px;"><p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.accuracy_none'))}</p>${machinePowerHtml()}</div>`;
    return;
  }

  const pct = (v) => (v === null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%');
  // Over is what costs a shop money; under is worth knowing and is not a fault.
  const col = (v) => (v === null ? 'var(--text-muted)'
    : v >= 25 ? 'var(--danger)' : v >= 10 ? 'var(--warning)' : 'var(--success)');

  el.innerHTML = `
    <div style="margin-top:12px;">
      <div style="font-size:var(--fs-meta, 12px); font-weight:600; color:var(--text-muted); margin-bottom:8px;">${escapeHtml(t('an.machine_accuracy'))}</div>
      ${all ? `<div style="font-size:var(--fs-meta, 12px); color:var(--text-muted); margin-bottom:8px;">
        ${escapeHtml(t('an.actual_vs_est', {
          actual: all.actHours === null ? '—' : all.actHours.toFixed(1),
          est: all.estHours === null ? '—' : all.estHours.toFixed(1),
          diff: all.hoursDeltaPct === null ? '—' : pct(all.hoursDeltaPct).replace('%', ''),
        }))} · ${escapeHtml(t('an.accuracy_measured', { n: all.sampled }))}
      </div>` : ''}
      <div style="display:flex; flex-direction:column; gap:5px;">
        ${rows.map((r) => {
          const machine = machines.find((m) => m.id === r.machineId);
          const name = machine ? machine.name : t('dash.unassigned');
          const colour = machine?.color || '#888';
          return `
          <div style="display:flex; align-items:center; gap:10px; font-size:var(--fs-meta, 12.5px);">
            <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${safeCssColor(colour)}; flex-shrink:0;"></span>
            <span style="flex:1; font-weight:500;">${escapeHtml(name)}</span>
            <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">${escapeHtml(t('an.accuracy_measured', { n: r.sampled }))}</span>
            <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">${r.estHours === null ? '—' : r.estHours.toFixed(1)}h est</span>
            <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">&rarr;</span>
            <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">${r.actHours === null ? '—' : r.actHours.toFixed(1)}h actual</span>
            <span style="font-weight:700; min-width:52px; text-align:end; color:${col(r.hoursDeltaPct)};">${escapeHtml(pct(r.hoursDeltaPct))}</span>
          </div>`;
        }).join('')}
      </div>
      ${machinePowerHtml()}
    </div>`;
}

/**
 * "Best use of the printer": the catalogue ranked by profit per machine hour —
 * lib/profit-per-hour.js, the Mac's BestUseOfPrinterCard. The whole catalogue,
 * made or not, so it is not narrowed by the date range: a product's planned
 * rate is a property of its record. The actual rate beside it comes from the
 * finished jobs that carry its id.
 */
const PPH_SHOWN = 8;
function renderBestUseOfPrinter() {
  const el = $('#bestUseOfPrinterSection');
  if (!el) return;
  if (typeof KhaytProfitPerHour === 'undefined') { el.innerHTML = ''; return; }
  const report = KhaytProfitPerHour.productRates({
    products: products || [], orders: printLog || [], expenses: expenses || [],
    inventory: inventory || [], consumables: (typeof consumables !== 'undefined' ? consumables : []) || [],
    settings, noteCtx: reportNoteCtx(),
  }, {
    revenueOf: orderEarnedBase, partCostOf: partTotalCost,
    nameOf: localName, countsForBusiness: _countsForBusiness,
  });
  const intro = `<p style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin:0 0 8px;text-align:start;">${escapeHtml(t('an.pph_intro'))}</p>`;
  if (!report.totals.ranked) {
    el.innerHTML = `${intro}<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.pph_empty'))}</p>`;
    return;
  }
  const rate = (v) => (v == null ? '—' : t('an.pph_rate', { amount: fmtMoney(v) }));
  const ranked = report.rows.filter((r) => r.perHour != null);
  const widest = Math.max(1, ...ranked.map((r) => Math.abs(r.perHour)));
  // The sentence is escaped first, then the figure goes in with its mark.
  const withFigure = (text, v, on) => escapeHtml(text).split('\u0001').join(approxHtml(fmtMoney(v), on));
  const detail = (r) => {
    const parts = [];
    if (r.hours != null) parts.push(escapeHtml(t('an.pph_hours', { n: (Math.round(r.hours * 10) / 10).toString() })));
    if (r.price != null) parts.push(escapeHtml(fmtMoney(r.price)));
    if (r.actual && r.actual.perHour != null) {
      parts.push(withFigure(t(r.actual.jobs === 1 ? 'an.pph_actual_jobs_one' : 'an.pph_actual_jobs',
        { amount: '\u0001', n: r.actual.jobs }), r.actual.perHour, r.actual.estimated));
      const drift = r.actual.hoursDriftPct;
      if (drift != null && Math.abs(drift) >= 5) {
        parts.push(escapeHtml(t(drift > 0 ? 'an.pph_longer' : 'an.pph_shorter', { pct: Math.round(Math.abs(drift)) })));
      }
    }
    return parts.join(' · ');
  };
  const unranked = report.totals.noHours + report.totals.noPrice;
  el.innerHTML = `
    ${intro}
    ${report.totals.averagePerHour != null ? `<div style="font-size:var(--fs-body, 13px);margin-bottom:4px;text-align:start;">${escapeHtml(t('an.pph_average', { amount: fmtMoney(report.totals.averagePerHour) }))}</div>` : ''}
    ${report.totals.actualPerHour != null ? `<div style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin-bottom:8px;text-align:start;">${withFigure(t('an.pph_actual_average', { amount: '\u0001' }), report.totals.actualPerHour, report.totals.actualEstimated)}</div>` : ''}
    <div class="pph-rows" style="display:flex;flex-direction:column;">
      ${ranked.slice(0, PPH_SHOWN).map((r) => {
        const neg = r.perHour < 0;
        const w = Math.max(4, Math.round((Math.abs(r.perHour) / widest) * 90));
        return `
        <div class="pph-row" style="display:flex;align-items:baseline;gap:10px;padding:6px 0;border-bottom:1px solid var(--border);">
          <div style="flex:1;min-width:0;text-align:start;">
            <div style="font-size:var(--fs-body, 13px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.name || t('an.untagged'))}</div>
            <div style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);">${detail(r)}</div>
            ${r.underpriced && r.suggestedPrice != null ? `<div style="font-size:var(--fs-meta, 11.5px);color:var(--warning);">↑ ${escapeHtml(t('an.pph_under', { amount: fmtMoney(r.suggestedPrice) }))}</div>` : ''}
          </div>
          <div style="text-align:end;">
            <div style="font-size:var(--fs-body, 13px);font-weight:600;font-variant-numeric:tabular-nums;color:${neg ? 'var(--danger)' : 'inherit'};">${escapeHtml(rate(r.perHour))}</div>
            <div style="height:3px;width:${w}px;border-radius:2px;background:${neg ? 'var(--danger)' : 'var(--primary)'};opacity:.55;margin-inline-start:auto;"></div>
          </div>
        </div>`;
      }).join('')}
    </div>
    ${unranked > 0 ? `<div style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin-top:6px;text-align:start;">${escapeHtml(t('an.pph_unranked', { n: unranked }))}</div>` : ''}
    ${reportNotesHtml(report.notes)}`;
}

/** What lib/print-rates.js KhaytReportNotes needs: today's rates, and the currencies the shop can convert. */
function reportNoteCtx() {
  return {
    settings, clients: clients || [], inventory: inventory || [],
    preset: (typeof KhaytPrintRates !== 'undefined' && typeof printers !== 'undefined') ? KhaytPrintRates.newJobPreset(printers) : null,
    currencies: CURRENCIES,
  };
}

/** "≈" before a figure that uses today's rates (Figma 426:151). The figure comes as text and is escaped here. */
function approxHtml(figure, on) {
  const html = escapeHtml(figure);
  return on ? `<bdi dir="ltr"><span role="img" aria-label="${escapeHtml(t('rn.estimated'))}">≈</span> <bdi>${html}</bdi></bdi>` : html;
}

/**
 * What a report says about its own figures, as sentences: what is estimated, what wasn't converted, what was
 * left out. `ofMaterial`: the report counts only the stocked material of a job (the P&L and what agrees with
 * it), so a part without its rates is not costed with today's there.
 */
function reportNoteLines(notes, ofMaterial) {
  if (!notes) return [];
  const lang = (typeof i18n !== 'undefined' && i18n.current) || 'en';
  const sep = lang === 'ar' ? '، ' : (lang === 'zh' || lang === 'ja') ? '、' : ', ';
  const named = (key, jobs, tone) => {
    if (!jobs.length) return [];
    const names = jobs.slice(0, 3).map((j) => `\u2068${j.name}${j.currency ? ` (${j.currency})` : ''}\u2069`).join(sep);
    const list = jobs.length > 3 ? t('sync.and_more', { n: jobs.length - 3 }).split('{list}').join(names) : names;
    return [{ text: countPhrase(key, jobs.length).split('{list}').join(list), tone }];
  };
  return (notes.estimated > 0 ? [{ text: countPhrase(ofMaterial ? 'rn.material' : 'rn.rates', notes.estimated), tone: 'muted' }] : [])
    .concat(named('rn.unconverted', notes.unconverted, 'warning'), named('rn.unpriced', notes.unpriced, 'muted'));
}

/** Those sentences under a report on screen. */
function reportNotesHtml(notes, ofMaterial) {
  return reportNoteLines(notes, ofMaterial).map((l) => `<div class="report-note" style="font-size:var(--fs-meta, 11.5px);color:${
    l.tone === 'warning' ? 'var(--warning)' : 'var(--text-muted)'};margin-top:6px;text-align:start;">${escapeHtml(l.text)}</div>`).join('');
}

/** "≈ " in a figure that is plain text; the isolate keeps the sign in front in Arabic. */
const approxText = (figure, on) => (on ? `\u2066≈ ${figure}\u2069` : String(figure));

/**
 * "What gets scrapped": which machine scraps the most of what it prints, and
 * what it keeps doing wrong — lib/machine-reliability.js, the Mac's
 * MachineReliabilityCard. The whole book, no window, as the Mac: a scrap rate
 * over one month of a small shop is two or three failures, not a rate. Ranked
 * by RATE, not grams — grams always name the busiest machine.
 */
function renderMachineReliability() {
  const el = $('#machineReliabilitySection');
  if (!el) return;
  if (typeof KhaytMachineReliability === 'undefined') { el.innerHTML = ''; return; }
  const report = KhaytMachineReliability.machineReliability({
    machines: machines || [], orders: printLog || [], waste: wasteLog || [],
    from: '', to: '', unassigned: t('dash.unassigned'),
  });
  if (!report.rows.length) {
    el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data'))}</p>`;
    return;
  }
  const faultName = (type) => {
    const key = 'waste.ft.' + type;
    const said = t(key);
    return said && said !== key ? said : String(type).replace(/_/g, ' ');
  };
  const pct = (v) => (Math.round(v * 1000) / 10).toString();
  const g = t('common.grams');
  const worst = report.totals.worst;
  el.innerHTML = `
    ${report.totals.scrapRate != null ? `<div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-bottom:6px;text-align:start;">${escapeHtml(t('an.mr_rate', { pct: pct(report.totals.scrapRate) }))}</div>` : ''}
    ${worst && worst.worstFault ? `<div style="font-size:var(--fs-body, 13px);margin-bottom:8px;text-align:start;color:${(worst.scrapRate || 0) >= 0.05 ? 'var(--warning)' : 'var(--text-muted)'};">${escapeHtml(t('an.mr_worst', { name: worst.name, fault: faultName(worst.worstFault.type) }))}</div>` : ''}
    <div class="mr-rows" style="display:flex;flex-direction:column;">
      ${report.rows.map((r) => {
        const tint = r.scrapRate != null && r.scrapRate >= 0.05 ? 'var(--warning)' : '';
        let under = t('an.mr_clean');
        if (r.scraps > 0) {
          under = t('an.mr_of', { scrap: String(Math.round(r.scrapGrams)), out: `${Math.round(r.grams + r.scrapGrams)} ${g}` });
          if (r.worstFault) under += ' · ' + faultName(r.worstFault.type);
        }
        const w = Math.max(2, Math.round(Math.min(1, (r.scrapRate || 0) / 0.2) * 70));
        return `
        <div class="mr-row" style="display:flex;align-items:baseline;gap:10px;padding:6px 0;border-bottom:1px solid var(--border);">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${safeCssColor(r.color || '#888')};flex-shrink:0;"></span>
          <div style="flex:1;min-width:0;text-align:start;">
            <div style="font-size:var(--fs-body, 13px);">${escapeHtml(r.name)}</div>
            <div style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);">${escapeHtml(under)}</div>
          </div>
          <div style="text-align:end;">
            <div style="font-size:var(--fs-body, 13px);font-weight:600;font-variant-numeric:tabular-nums;${tint ? `color:${tint};` : ''}">${r.scrapRate == null ? '—' : pct(r.scrapRate) + '%'}</div>
            <div style="height:3px;width:${w}px;border-radius:2px;background:${tint || 'var(--primary)'};opacity:.55;margin-inline-start:auto;"></div>
          </div>
        </div>`;
      }).join('')}
    </div>`;
}

/**
 * Electricity quoted against electricity metered, per machine — the Mac's
 * PowerActuals. Only prints a smart plug metered (lib/print-energy.js); the
 * shop's real bill stays in its expenses. Empty when nothing was metered.
 */
function machinePowerHtml() {
  const PE = (typeof KhaytPrintEnergy !== 'undefined') ? KhaytPrintEnergy : null;
  const PR = (typeof KhaytPrintRates !== 'undefined') ? KhaytPrintRates : null;
  if (!PE || !PR) return '';
  const byId = {};
  for (const m of machines) if (m && m.id) byId[m.id] = m;
  const rows = PE.powerByMachine(printLog, (id) => PR.ratesFor({ machine: byId[id] || null, settings }));
  if (!rows.length) return '';
  const money = (v) => fmtMoney(v) + ' ' + currencySymbol();
  const pct = (v) => (v === null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + '%');
  const col = (v) => (v === null ? 'var(--text-muted)'
    : v >= 25 ? 'var(--danger)' : v >= 10 ? 'var(--warning)' : 'var(--success)');
  return `
      <div id="machinePowerSection" style="margin-top:14px;">
        <div style="font-size:var(--fs-meta, 12px); font-weight:600; color:var(--text-muted); margin-bottom:8px;">${escapeHtml(t('an.power_title'))}</div>
        <div style="display:flex; flex-direction:column; gap:5px;">
          ${rows.map((r) => {
            const machine = byId[r.machineId];
            return `
            <div class="power-row" data-machine="${escapeHtml(r.machineId)}" style="display:flex; align-items:center; gap:10px; font-size:var(--fs-meta, 12.5px);">
              <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${safeCssColor(machine?.color || '#888')}; flex-shrink:0;"></span>
              <span style="flex:1; font-weight:500;">${escapeHtml(machine ? machine.name : r.machineId)}</span>
              <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">${escapeHtml(t('an.accuracy_measured', { n: r.sampled }))}</span>
              <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">${escapeHtml((r.wh / 1000).toFixed(2))} kWh</span>
              <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">${escapeHtml(money(r.estCost))}</span>
              <span style="color:var(--text-muted); font-size:var(--fs-eyebrow, 11px);">&rarr;</span>
              <span style="font-size:var(--fs-eyebrow, 11px);">${escapeHtml(money(r.actCost))}</span>
              <span style="font-weight:700; min-width:52px; text-align:end; color:${col(r.deltaPct)};">${escapeHtml(pct(r.deltaPct))}</span>
            </div>`;
          }).join('')}
        </div>
        <div style="font-size:var(--fs-eyebrow, 11px); color:var(--text-muted); margin-top:6px;">${escapeHtml(t('an.power_note'))}</div>
      </div>`;
}

/* ============================================================
   Tab badge counts
   ============================================================ */

/* ============================================================
   New vs returning client revenue split
   ============================================================ */
function renderNewVsReturning() {
  const el = $('#newVsReturningSection');
  if (!el) return;
  // `lib/customer-mix.js`, not the arithmetic that used to be here. It decided
  // who was new by comparing DATES — `firstOrderDate[id] === o.date` — so a
  // customer whose first two jobs landed on the same day counted as new twice,
  // and a shop taking two jobs from one new customer recorded two
  // new-customer sales. Identity is the ORDER, not the day.
  //
  // It also counted voided orders, ignored the business scope, and counted
  // `completed` only — so work that reached the customer was in neither half.
  //
  // The window is applied by the module; history is handed over whole, because
  // who is NEW cannot be decided from a slice of it.
  const mix = KhaytCustomerMix.customerMix({ orders: printLog || [] }, {
    revenueOf: orderEarnedBase,
    countsForBusiness: _countsForBusiness,
    // The range picker's own predicate. It offers named periods — "this
    // quarter" — and `lib/date-range.js` already answers what they mean, so
    // the module takes the question rather than a pair of dates re-derived
    // here, which would be a second answer.
    inWindow: (o) => inRange(o.date, analyticsRange, 'analytics'),
  });
  // No jobs in the window: no card at all, not an empty box (Nov 11 review, X15).
  const card = document.getElementById('newVsReturningCard');
  if (card) card.style.display = mix.totals.jobs === 0 ? 'none' : '';
  if (mix.totals.jobs === 0) { el.innerHTML = ''; return; }

  const newRev = mix.fresh.revenue, retRev = mix.returning.revenue;
  const newCount = mix.fresh.jobs, retCount = mix.returning.jobs;
  const total = mix.totals.revenue;
  const newPct  = total > 0 ? Math.round(newRev / total * 100) : 0;
  const retPct  = 100 - newPct;

  el.innerHTML = `
    <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:10px;">
      <div style="flex:1;min-width:120px;text-align:center;padding:10px;background:var(--surface-2);border-radius:var(--radius);">
        <div style="font-size:var(--fs-figure, 20px);font-weight:700;color:var(--primary);">${fmtMoney(newRev)}</div>
        <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('an.new_clients'))} (${newCount} ${escapeHtml(t('an.orders_count'))})</div>
      </div>
      <div style="flex:1;min-width:120px;text-align:center;padding:10px;background:var(--surface-2);border-radius:var(--radius);">
        <div style="font-size:var(--fs-figure, 20px);font-weight:700;color:var(--success);">${fmtMoney(retRev)}</div>
        <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('an.returning_clients'))} (${retCount} ${escapeHtml(t('an.orders_count'))})</div>
      </div>
    </div>
    ${total > 0 ? `
    <div style="height:12px;border-radius:var(--r-sm, 6px);overflow:hidden;display:flex;">
      <div style="width:${newPct}%;background:var(--primary);transition:width .3s;" title="${escapeHtml(t('an.new_clients'))}: ${newPct}%"></div>
      <div style="flex:1;background:var(--success);transition:width .3s;" title="${escapeHtml(t('an.returning_clients'))}: ${retPct}%"></div>
    </div>
    <div style="display:flex;gap:16px;margin-top:5px;font-size:var(--fs-meta, 11.5px);color:var(--text-muted);">
      <span>● ${escapeHtml(t('an.new_clients'))}: ${newPct}%</span>
      <span>● ${escapeHtml(t('an.returning_clients'))}: ${retPct}%</span>
    </div>` : ''}`;
}

/* ============================================================
   Printer utilization chart — hours per machine
   ============================================================ */
function renderPrinterUtilizationChart() {
  const el = $('#printerUtilSection');
  if (!el || machines.length === 0) { if (el) el.innerHTML = ''; return; }

  // ── THREE FIGURES, ONE RULE ───────────────────────────────────────────
  //
  // This counted its own hours, its own costs and its own utilisation, and
  // was wrong about all three:
  //
  //   * The margin was `(revenue - materialCost) / revenue`, while the
  //     machine P&L table on this same screen subtracts the linked expenses
  //     and the machine's maintenance too. One machine, two margins, one
  //     screen — and this is the figure an owner retires a printer on.
  //   * The hours came off `printTime`, the estimate a job was QUOTED at,
  //     even where the printer had measured what it really took. A shop
  //     whose prints run over read as under-worked from its own book.
  //   * Utilisation was `Math.min(100, …)`, so a printer running half as much
  //     again as it is meant to and one hitting its target exactly drew
  //     identically — hiding the machine worth buying a second of.
  //
  // All three come from `lib/machine-pl.js` now, the same rule the table
  // below and the overview above already use.
  const orders = printLog.filter(o => inRange(o.date, analyticsRange, 'analytics') && KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o));
  const { rows: pl } = KhaytMachinePL.machineProfit({
    machines,
    completed: orders,
    expenses: expenses.filter(e => e.orderId),
    // Net of reclaimable tax, as the P&L charges them (lib/machine-pl.js).
    settings,
    maintenance: machMaintLog.filter(e => inRange(e.date, analyticsRange, 'analytics')),
    // A job's logged labour, charged to the machine it ran on.
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : [])
      .filter(e => e && inRange(e.date, analyticsRange, 'analytics')),
    unassigned: t('dash.unassigned'),
    days: analyticsRangeDays(analyticsRange, 'analytics', orders.map(o => o.date)),
    range: analyticsRangeSpan(printLog.map(o => o.date)),
    // The whole book, so hours printed before the range count against a
    // perHour machine's life, as in the shop P&L (lib/machine-pl.js).
    orders: printLog,
    recentMonthlyHours: (typeof machineRecentHours === 'function' ? machineRecentHours() : {}),
    noteCtx: reportNoteCtx(),
  }, {
    revenueOf: orderEarnedBase,
    // Only what was stocked: wear reaches this table as depreciation, once.
    partCostOf: stockedPartCost,
  });

  const notes = KhaytReportNotes.notesOf(orders, reportNoteCtx());
  const colorOf = {};
  for (const m of machines) colorOf[m.id] = m.color;
  const rows = pl.filter(r => r.hours > 0)
    .map(r => ({
      name: r.name,
      color: colorOf[r.machineId] || '#5b9cf0',
      hours: r.hours,
      count: r.jobs,
      revenue: r.revenue,
      margin: r.marginPct,
      estimated: r.estimated === true,
      utilPct: r.utilisationPct,
    }))
    .sort((a, b) => b.revenue - a.revenue);
  if (rows.length === 0) { el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_utilization'))}</p>`; return; }

  const maxRev = Math.max(...rows.map(r => r.revenue), 1);
  el.innerHTML = rows.map(r => {
    const pct = (r.revenue / maxRev) * 100;
    const marginStr = r.margin !== null ? approxHtml(`${r.margin.toFixed(1)}%`, r.estimated) : '—';
    const marginCol = r.margin !== null ? (r.margin >= 30 ? 'var(--success)' : r.margin >= 10 ? 'var(--warning)' : 'var(--danger)') : 'var(--text-muted)';
    let utilStr = '';
    if (r.utilPct !== null) {
      // Over target is its own reading, and it was unreachable before because
      // the figure could not exceed 100.
      const utilCol = r.utilPct > 105 ? 'var(--warning)' : r.utilPct >= 80 ? 'var(--success)' : r.utilPct >= 50 ? 'var(--warning)' : 'var(--danger)';
      utilStr = ` · <span style="color:${utilCol};font-weight:600;">${escapeHtml(t('an.utilization_pct'))}: ${r.utilPct.toFixed(0)}%</span>`;
    }
    return `<div style="margin-bottom:14px;">
      <div style="display:flex; justify-content:space-between; font-size:var(--fs-meta, 12px); margin-bottom:3px; flex-wrap:wrap; gap:4px;">
        <span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${safeCssColor(r.color||'#5b9cf0')};margin-inline-end:5px;vertical-align:middle;"></span><strong>${escapeHtml(r.name)}</strong></span>
        <span style="color:var(--text-muted);">${r.hours.toFixed(1)}h · ${r.count} ${escapeHtml(t('an.orders'))} · ${fmtPrice(r.revenue)} · <span style="color:${marginCol};font-weight:600;">${escapeHtml(t('an.margin_col'))}: ${marginStr}</span>${utilStr}</span>
      </div>
      <div style="background:rgba(255,255,255,0.08);border-radius:var(--r-sm, 4px);height:10px;">
        <div style="background:${safeCssColor(r.color||'#5b9cf0')};width:${pct.toFixed(1)}%;height:100%;border-radius:var(--r-sm, 4px);opacity:0.8;transition:width 0.4s;"></div>
      </div>
    </div>`;
  }).join('') + reportNotesHtml(notes, true);

  // PNG export button
  const existingUtilBtn = el.parentElement?.querySelector('.chart-dl-btn');
  if (existingUtilBtn) existingUtilBtn.remove();
  const dlUtilBtn = document.createElement('button');
  dlUtilBtn.className = 'btn small ghost chart-dl-btn';
  dlUtilBtn.style.cssText = 'position:absolute;top:6px;inset-inline-end:6px;font-size:var(--fs-eyebrow, 11px);padding:3px 8px;opacity:0.7;';
  dlUtilBtn.textContent = '⬇ ' + t('an.download_png');
  dlUtilBtn.title = 'Download chart as PNG';
  if (el.parentElement) el.parentElement.style.position = 'relative';
  el.parentElement?.appendChild(dlUtilBtn);
  dlUtilBtn.addEventListener('click', () => {
    const svg = el.querySelector('svg');
    if (!svg) return;
    const svgData = new XMLSerializer().serializeToString(svg);
    const canvas = document.createElement('canvas');
    const vb = svg.viewBox.baseVal;
    canvas.width  = vb.width  || 600;
    canvas.height = vb.height || 210;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const img = new Image();
    const blob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
    const url  = URL.createObjectURL(blob);
    img.onload = () => {
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      const link = document.createElement('a');
      link.download = 'khayt-utilization-chart.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    img.src = url;
  });
}

/**
 * Where a quarter's money went, as a waterfall: revenue down through each cost
 * to the net — the Mac's Reports "QuarterDrawn". Built from the SAME row the
 * P&L table shows (lib/pnl-report.js pnlByPeriod), so the two cannot disagree,
 * and a step is drawn only where it is not zero (a 0.00 bar is a table row
 * that wandered onto the chart).
 */
/** A bar's whole name under it, on up to three lines; a word wider than its place is drawn narrower. */
function barLabelSvg(label, x, y, width) {
  const size = 9.5, wide = (w) => [...w].reduce((s, c) => s + (c > '\u2e7f' ? size : size * 0.56), 0);
  const lines = [''];
  for (const w of String(label).split(/(?<=\s)|(?<=[\u2e80-\u9fff])/u)) {
    const at = lines.length - 1;
    if (lines[at] && lines.length < 3 && wide(lines[at] + w.trimEnd()) > width) lines.push(w); else lines[at] += w;
  }
  return lines.map((l, i) => `<text x="${x.toFixed(1)}" y="${y + i * 11}" text-anchor="middle" font-size="${_anFs('eyebrow', size)}" fill="var(--text)"${
    wide(l.trim()) > width ? ` textLength="${width.toFixed(1)}" lengthAdjust="spacingAndGlyphs"` : ''}>${escapeHtml(l.trim())}</text>`).join('');
}

function pnlWaterfallHtml(row) {
  if (!row) return '';
  const steps = [{ label: t('an.revenue'), amount: +row.revenue || 0, anchored: true }];
  const add = (label, v) => { if (+v) steps.push({ label, amount: -(+v) }); };
  const approx = !!(row.notes && row.notes.estimated > 0);
  add(t('pnl.cogs'), row.cogs);
  if (steps[1]) steps[1].approx = approx;
  add(t('pnlw.waste'), row.waste);
  add(t('pnlw.depreciation'), row.depreciation);
  add(t('pnlw.labour'), row.labour);
  add(t('an.pnl_expenses'), row.expenses);
  add(t('pnlw.fixed'), row.fixed);
  steps.push({ label: t('an.pnl_net'), amount: +row.net || 0, anchored: true, approx });
  // Running totals: each step floats from where the last one ended.
  let run = 0;
  const bars = steps.map((st) => {
    let from, to;
    if (st.anchored) { from = 0; to = st.amount; run = st.amount; }
    else { from = run; to = run + st.amount; run = to; }
    return { ...st, lo: Math.min(from, to), hi: Math.max(from, to) };
  });
  const top = Math.max(1, ...bars.map((b) => b.hi));
  const bottom = Math.min(0, ...bars.map((b) => b.lo));
  const W = 560, H = 200, padT = 16, padB = 46, padL = 8;
  const span = top - bottom || 1;
  const y = (v) => padT + (top - v) / span * (H - padT - padB);
  const slot = (W - padL * 2) / bars.length;
  const bw = Math.min(46, slot * 0.6);
  const rects = bars.map((b, i) => {
    const x = padL + i * slot + (slot - bw) / 2;
    const color = b.anchored ? (b.amount >= 0 ? 'var(--primary)' : 'var(--danger,#c23b42)') : 'var(--danger,#c23b42)';
    const h = Math.max(1, y(b.lo) - y(b.hi));
    return `<rect x="${x.toFixed(1)}" y="${y(b.hi).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${color}" opacity="${b.anchored ? 0.9 : 0.55}"><title>${escapeHtml(b.label)}: ${b.approx ? '≈ ' : ''}${escapeHtml(fmtMoney(b.amount))}</title></rect>
      <text x="${(x + bw / 2).toFixed(1)}" y="${(y(b.hi) - 4).toFixed(1)}" text-anchor="middle" font-size="${_anFs('eyebrow', 9)}" fill="var(--text-muted)">${b.approx ? '≈ ' : ''}${escapeHtml(fmtMoney(b.anchored ? b.amount : Math.abs(b.amount)))}</text>
      ${barLabelSvg(b.label, x + bw / 2, H - padB + 14, slot - 4)}`;
  }).join('');
  const zero = bottom < 0 ? `<line x1="${padL}" x2="${W - padL}" y1="${y(0)}" y2="${y(0)}" stroke="var(--border)"/>` : '';
  return `<div style="margin-bottom:14px;">
    <div style="font-size:var(--fs-eyebrow, 11px);font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px;">${escapeHtml(t('pnlw.title', { q: row.period }))} · ${escapeHtml(t('an.pnl_orders'))} ${row.orders}</div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${escapeHtml(t('pnlw.title', { q: row.period }))}" style="max-width:${W}px;direction:ltr;">${zero}${rects}</svg>
  </div>`;
}

/* ============================================================
   P&L (Profit & Loss) quarterly/annual view
   ============================================================ */
function renderPnLSection() {
  const el = $('#pnlSection');
  if (!el) return;

  // The table is lib/pnl-report.js's `pnlByPeriod` — which orders count, which
  // are voided, how VAT is worked out, and how a quarter in progress is charged
  // its share of the overhead. It was all inline here, so the Mac app had no
  // P&L and no way to have one without a second opinion about the shop's money.
  const Pnl = (typeof globalThis !== 'undefined' && globalThis.KhaytPnl)
    || require('../lib/pnl-report.js');
  const rows = Pnl.pnlByPeriod(printLog, expenses, {
    settings, clients, currencies: CURRENCIES, now: new Date(),
    wasteLog: (typeof wasteLog !== 'undefined' ? wasteLog : []),
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : []),
    inventory: (typeof inventory !== 'undefined' ? inventory : []),
    machines: (typeof machines !== 'undefined' ? machines : []),
    recentMonthlyHours: (typeof machineRecentHours === 'function' ? machineRecentHours() : {}),
    noteCtx: reportNoteCtx(),
  });
  // One line for all the periods in the table: how many jobs, and which.
  const notes = KhaytReportNotes.joined(rows.map((r) => r.notes));
  if (rows.length === 0) { el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.pnl_empty'))}</p>`; return; }
  const hasFixed = rows.some((r) => r.fixed > 0);
  // Filament lost to failed prints: its own column, where there is any.
  const hasWaste = rows.some((r) => (r.waste || 0) > 0);
  // Machines losing value (lib/depreciation.js): a column where there is any.
  const hasDep = rows.some((r) => (r.depreciation || 0) > 0);
  // The hours the shop's people logged, at their rate: a column where there is any.
  const hasLabour = rows.some((r) => (r.labour || 0) > 0);

  const cur = currencySymbol();
  const latest = rows.slice().sort((a, b) => String(b.period).localeCompare(String(a.period)))[0];
  el.innerHTML = `
    ${pnlWaterfallHtml(latest)}
    ${hasFixed ? `<div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-bottom:8px;">${escapeHtml(t('an.pnl_fixed_note', { amount: fmtMoney(rows.find((r) => r.fixed > 0).fixed) }))}</div>` : ''}
    <div style="overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse; font-size:var(--fs-body, 13px);">
        <thead>
          <tr style="color:var(--text-muted); text-align:end;">
            <th style="text-align:start; padding:4px 8px;">${escapeHtml(t('an.pnl_period'))}</th>
            <th style="padding:4px 8px;">${escapeHtml(t('an.pnl_orders'))}</th>
            <th style="padding:4px 8px;">${escapeHtml(t('an.revenue'))} (${cur})</th>
            <th style="padding:4px 8px;">${escapeHtml(t('pnl.cogs'))} (${cur})</th>
            <th style="padding:4px 8px;">${escapeHtml(t('an.pnl_expenses'))} (${cur})</th>
            ${hasWaste ? `<th style="padding:4px 8px;">${escapeHtml(t('pnl.waste'))} (${cur})</th>` : ''}
            ${hasDep ? `<th style="padding:4px 8px;">${escapeHtml(t('pnl.depreciation'))} (${cur})</th>` : ''}
            ${hasLabour ? `<th style="padding:4px 8px;">${escapeHtml(t('pnl.labour'))} (${cur})</th>` : ''}
            <th style="padding:4px 8px;">${escapeHtml(t('an.pnl_vat'))} (${cur})</th>
            <th style="padding:4px 8px; font-weight:700;">${escapeHtml(t('an.pnl_net'))} (${cur})</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => {
            const netCol = r.net >= 0 ? 'var(--success)' : 'var(--danger)';
            const est = !!(r.notes && r.notes.estimated > 0);
            return `<tr style="border-top:1px solid rgba(255,255,255,0.06);">
              <td style="padding:6px 8px; font-weight:600;">${escapeHtml(r.period)}</td>
              <td style="padding:6px 8px; text-align:end;">${r.orders}</td>
              <td style="padding:6px 8px; text-align:end; font-variant-numeric:tabular-nums;">${fmtMoney(r.revenue)}</td>
              <td style="padding:6px 8px; text-align:end; color:var(--danger); font-variant-numeric:tabular-nums;">${approxHtml(`−${fmtMoney(r.cogs || 0)}`, est)}</td>
              <td style="padding:6px 8px; text-align:end; color:var(--danger); font-variant-numeric:tabular-nums;">−${fmtMoney(r.expenses + r.fixed)}</td>
              ${hasWaste ? `<td style="padding:6px 8px; text-align:end; color:var(--danger); font-variant-numeric:tabular-nums;">${r.waste > 0 ? '−' + fmtMoney(r.waste) : '—'}</td>` : ''}
              ${hasDep ? `<td style="padding:6px 8px; text-align:end; color:var(--danger); font-variant-numeric:tabular-nums;">${r.depreciation > 0 ? '−' + fmtMoney(r.depreciation) : '—'}</td>` : ''}
              ${hasLabour ? `<td style="padding:6px 8px; text-align:end; color:var(--danger); font-variant-numeric:tabular-nums;">${r.labour > 0 ? '−' + fmtMoney(r.labour) : '—'}</td>` : ''}
              <td style="padding:6px 8px; text-align:end; color:var(--text-muted); font-variant-numeric:tabular-nums;">${fmtMoney(r.vatCollected)}</td>
              <td style="padding:6px 8px; text-align:end; font-weight:700; color:${netCol}; font-variant-numeric:tabular-nums;">${approxHtml(fmtMoney(r.net), est)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
      ${(() => {
        // Filament bought is stock, counted as cost of goods when a job uses
        // it, so it is not in these expenses. Said here, or it looks missing.
        const bought = rows.reduce((s, r) => s + (r.inventory || 0), 0);
        return bought > 0
          ? `<div style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin-top:6px;">${escapeHtml(t('pnl.inventory_note', { amount: fmtMoney(bought) }))}</div>`
          : '';
      })()}
      ${(() => {
        // A machine bought that depreciation already spreads out is not in
        // these expenses either (lib/pnl-report.js, A MACHINE IS PAID FOR
        // ONCE). Said here, or the purchase looks missing.
        const kit = rows.reduce((s, r) => s + (r.capital || 0), 0);
        return kit > 0
          ? `<div style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin-top:6px;">${escapeHtml(t('pnl.capital_note', { amount: fmtMoney(kit) }))}</div>`
          : '';
      })()}
      ${rows.some((r) => r.labourOverlap)
        // Logged labour beside pay booked as an expense or a fixed cost: the
        // rule cannot know whether they are the same money, so it says so.
        ? `<div style="font-size:var(--fs-meta, 11.5px);color:var(--warning, var(--text-muted));margin-top:6px;">${escapeHtml(t('pnl.labour_overlap'))}</div>`
        : ''}
      ${reportNotesHtml(notes, true)}
    </div>`;
}

/* ============================================================
   Profitability by product — shows revenue / cost / margin
   per product type for completed orders in selected range
   ============================================================ */
function renderProductProfitability() {
  const el = $('#productProfitSection');
  if (!el) return;

  // `lib/product-profit.js`, not the rollup that used to be here. Two changes
  // a reader will notice:
  //
  //   IT COUNTS `delivered`. This filtered on `completed` alone, so every
  //   product that actually reached a customer dropped out of its own
  //   profitability row.
  //
  //   IT RANKS BY PROFIT, not by revenue. The row a shop opens this table to
  //   find is the big seller that earns nothing, and ranking by revenue put
  //   that row at the top looking like the best thing in the shop.
  const report = KhaytProductProfit.productProfit({
    orders: (printLog || []).filter(o => inRange(o.date, analyticsRange, 'analytics')),
    products: products || [], expenses: expenses || [], untagged: t('an.untagged'),
    settings,   // linked expenses net of reclaimable tax, as the P&L
    noteCtx: reportNoteCtx(),
  }, {
    revenueOf: orderEarnedBase, partCostOf: partTotalCost,
    nameOf: localName, countsForBusiness: _countsForBusiness,
  });
  if (report.rows.length === 0) {
    el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data'))}</p>${reportNotesHtml(report.notes)}`;
    return;
  }
  const rows = report.rows.map(r => ({
    name: r.name, revenue: r.revenue, cost: r.cost, count: r.jobs, estimated: !!r.estimated,
  }));
  const maxRev = Math.max(...rows.map(r => r.revenue), 1);

  el.innerHTML = `
    <div class="table-wrap">
      <table style="width:100%; border-collapse:collapse; font-size:var(--fs-body, 13px);">
        <thead>
          <tr style="border-bottom:1px solid rgba(255,255,255,0.1); text-align:start;">
            <th style="padding:6px 8px;" data-i18n="an.product_col">${escapeHtml(t('an.product_col'))}</th>
            <th style="padding:6px 8px; text-align:center;" data-i18n="an.orders">${escapeHtml(t('an.orders'))}</th>
            <th style="padding:6px 8px; text-align:end;" data-i18n="an.revenue">${escapeHtml(t('an.revenue'))}</th>
            <th style="padding:6px 8px; text-align:end;" data-i18n="an.cost_col">${escapeHtml(t('an.cost_col'))}</th>
            <th style="padding:6px 8px; text-align:end;" data-i18n="an.margin_col">${escapeHtml(t('an.margin_col'))}</th>
            <th style="padding:6px 8px; width:120px;" data-i18n="an.revenue_bar">${escapeHtml(t('an.revenue_bar'))}</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => {
            const margin = (r.cost > 0 && r.revenue > 0) ? ((r.revenue - r.cost) / r.revenue * 100) : null;
            const marginStr = margin !== null ? `${margin.toFixed(1)}%` : '—';
            const marginCol = margin !== null ? (margin >= 30 ? 'var(--success)' : margin >= 10 ? 'var(--warning)' : 'var(--danger)') : 'var(--text-muted)';
            const barPct = (r.revenue / maxRev * 100).toFixed(1);
            return `<tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
              <td style="padding:7px 8px; font-weight:500;">${escapeHtml(r.name)}</td>
              <td style="padding:7px 8px; text-align:center;">${r.count}</td>
              <td style="padding:7px 8px; text-align:end; font-variant-numeric:tabular-nums;">${fmtPrice(r.revenue)}</td>
              <td style="padding:7px 8px; text-align:end; color:var(--danger); font-variant-numeric:tabular-nums;">${r.cost > 0 ? approxHtml(fmtPrice(r.cost), r.estimated) : '—'}</td>
              <td style="padding:7px 8px; text-align:end; font-weight:600; color:${marginCol};">${margin !== null ? approxHtml(marginStr, r.estimated) : marginStr}</td>
              <td style="padding:7px 8px;">
                <div style="background:rgba(255,255,255,0.08);border-radius:3px;height:8px;">
                  <div style="background:var(--primary);width:${barPct}%;height:100%;border-radius:3px;transition:width 0.4s;"></div>
                </div>
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
    ${reportNotesHtml(report.notes)}`;
}

/* ============================================================
   SLA — On-Time Delivery Rate
   ============================================================ */
function renderSLASection() {
  const el = $('#slaSection');
  if (!el) return;
  if (typeof KhaytOnTime === 'undefined') { el.innerHTML = ''; return; }
  // The arithmetic is lib/on-time.js — the same rule the Mac app draws — and
  // it counts a DELIVERED job, which this section used to leave out of the
  // shop's delivery record. Which jobs are promises (finished, unvoided, in
  // trade, with a due date) and which day counts as finished are its answer.
  const report = KhaytOnTime.onTime(printLog.filter(o => inRange(o.date, analyticsRange, 'analytics')), {
    countsForBusiness: (o) => _countsForBusiness(o),
  });
  const completed = { length: report.promised };
  if (completed.length === 0) {
    el.innerHTML = `<div class="card" style="margin-bottom:16px;"><h3 class="card-head"><span class="swatch"></span>${escapeHtml(t('an.sla_title') || 'On-time delivery rate')}</h3><p style="color:var(--text-muted);padding:12px 0;font-size:var(--fs-body, 13px);">${escapeHtml(t('an.sla_no_data') || 'No completed orders with due dates in this period.')}</p></div>`;
    return;
  }
  const onTime = { length: report.onTime };
  const late = { length: report.late };
  const rate = Math.round(report.rate);
  const avgDelay = report.avgDelayDays == null ? 0 : Math.round(report.avgDelayDays);

  const rateColor = rate >= 90 ? 'var(--success)' : rate >= 70 ? 'var(--warning)' : 'var(--danger)';

  el.innerHTML = `
    <div style="display:flex; gap:24px; flex-wrap:wrap; margin-bottom:16px;">
      <div class="cl-hist-stat">
        <div class="v" style="color:${rateColor};">${rate}%</div>
        <div class="l">${escapeHtml(t('an.sla_rate'))}</div>
      </div>
      <div class="cl-hist-stat">
        <div class="v">${completed.length}</div>
        <div class="l">${escapeHtml(t('an.sla_with_due'))}</div>
      </div>
      <div class="cl-hist-stat">
        <div class="v">${onTime.length}</div>
        <div class="l" style="color:var(--success);">${escapeHtml(t('an.sla_on_time'))}</div>
      </div>
      <div class="cl-hist-stat">
        <div class="v">${late.length}</div>
        <div class="l" style="color:var(--danger);">${escapeHtml(t('an.sla_late'))}</div>
      </div>
      ${late.length > 0 ? `<div class="cl-hist-stat">
        <div class="v">${avgDelay}</div>
        <div class="l">${escapeHtml(t('an.sla_avg_delay'))}</div>
      </div>` : ''}
    </div>
    <div style="background:rgba(255,255,255,0.08);border-radius:var(--r-sm, 6px);height:12px;overflow:hidden;">
      <div style="background:${rateColor};width:${rate}%;height:100%;border-radius:var(--r-sm, 6px);transition:width 0.5s;"></div>
    </div>`;
}

/* ============================================================
   QC / reprint / RMA — quality metrics
   ============================================================ */
function renderQcSection() {
  const el = $('#qcSection');
  if (!el) return;
  if (typeof computeQcMetrics !== 'function') { el.innerHTML = ''; return; }

  const orders = printLog.filter(o =>
    o.status !== 'quote' && inRange(o.date, analyticsRange, 'analytics'));
  const m = computeQcMetrics(orders);

  if (m.qcd === 0 && m.rmaCount === 0) {
    el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('qc.analytics_none') || t('an.no_data'))}</p>`;
    return;
  }

  const passRate = Math.round(m.passRate * 100);
  const fpy = Math.round(m.firstPassYield * 100);
  const passColor = passRate >= 90 ? 'var(--success)' : passRate >= 70 ? 'var(--warning)' : 'var(--danger)';
  const fpyColor = fpy >= 90 ? 'var(--success)' : fpy >= 70 ? 'var(--warning)' : 'var(--danger)';

  const defectRows = Object.entries(m.defectsByType).sort((a, b) => b[1] - a[1]);
  const maxDefect = defectRows.length ? defectRows[0][1] : 0;
  const defectsHtml = defectRows.length ? `
    <div style="margin-top:14px;">
      <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-bottom:8px;">${escapeHtml(t('qc.defect_categories') || 'Defect categories')}</div>
      ${defectRows.map(([type, n]) => `
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px;">
          <span style="flex:0 0 130px;font-size:var(--fs-meta, 12px);">${escapeHtml(t('waste.ft.' + type) || type)}</span>
          <div style="flex:1;background:rgba(255,255,255,0.08);border-radius:var(--r-sm, 4px);height:9px;overflow:hidden;">
            <div style="background:var(--danger);width:${maxDefect ? Math.round(n / maxDefect * 100) : 0}%;height:100%;"></div>
          </div>
          <span style="flex:0 0 28px;text-align:end;font-size:var(--fs-meta, 12px);">${n}</span>
        </div>`).join('')}
    </div>` : '';

  el.innerHTML = `
    <div style="display:flex; gap:24px; flex-wrap:wrap; margin-bottom:8px;">
      <div class="cl-hist-stat">
        <div class="v" style="color:${passColor};">${passRate}%</div>
        <div class="l">${escapeHtml(t('qc.pass_rate') || 'QC pass rate')}</div>
      </div>
      <div class="cl-hist-stat">
        <div class="v" style="color:${fpyColor};">${fpy}%</div>
        <div class="l">${escapeHtml(t('qc.first_pass_yield') || 'First-pass yield')}</div>
      </div>
      <div class="cl-hist-stat">
        <div class="v">${m.qcd}</div>
        <div class="l">${escapeHtml(t('qc.inspected') || 'Inspected')}</div>
      </div>
      <div class="cl-hist-stat">
        <div class="v" style="color:var(--danger);">${m.failed}</div>
        <div class="l">${escapeHtml(t('qc.failed') || 'QC failed')}</div>
      </div>
      <div class="cl-hist-stat">
        <div class="v">${m.rmaCount}</div>
        <div class="l">${escapeHtml(t('qc.rma_count') || 'RMAs')}</div>
      </div>
      ${m.rmaCost > 0 ? `<div class="cl-hist-stat">
        <div class="v">${fmtPrice(m.rmaCost)}</div>
        <div class="l">${escapeHtml(t('qc.rma_cost') || 'Warranty cost')}</div>
      </div>` : ''}
    </div>
    ${defectsHtml}`;
}

/* ============================================================
   Feature 7: Per-machine P&L
   ============================================================ */
function renderMachinePL() {
  const el = $('#machinePLSection');
  if (!el) return;
  if (machines.length === 0) { el.innerHTML = ''; return; }

  // Both spellings of finished; this fed the shared rule a subset.
  const completed = printLog.filter(o => KhaytOrderStatus.isFinished(o) && inRange(o.date, analyticsRange, 'analytics'));
  if (completed.length === 0) {
    el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data'))}</p>`;
    return;
  }

  // ── THE RULE IS `lib/machine-pl.js`, NOT THIS FUNCTION ────────────────
  //
  // This computed it inline, which was fine until a second app wanted the same
  // answer. Then there are two implementations of "what did this machine earn"
  // and the one a shop happens to be looking at decides — and this is the
  // number an owner uses to decide whether to RETIRE a machine.
  //
  // MAINTENANCE RESPECTS THE SELECTED RANGE, like revenue and material above.
  // It used to be filtered by calendar year, so choosing "This month" charged
  // January's nozzle-and-belt overhaul against July's revenue and a profitable
  // printer read as loss-making. The module does not know what a range is —
  // all four collections are filtered here, the same way, before they go in.
  const { rows } = KhaytMachinePL.machineProfit({
    machines,
    completed,
    expenses: expenses.filter(e => e.orderId),
    // Net of reclaimable tax, as the P&L charges them (lib/machine-pl.js).
    settings,
    maintenance: machMaintLog.filter(e => inRange(e.date, analyticsRange, 'analytics')),
    // A job's logged labour, charged to the machine it ran on.
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : [])
      .filter(e => e && inRange(e.date, analyticsRange, 'analytics')),
    unassigned: t('dash.unassigned'),
    range: analyticsRangeSpan(printLog.map(o => o.date)),
    // The whole book, so hours printed before the range count against a
    // perHour machine's life, as in the shop P&L (lib/machine-pl.js).
    orders: printLog,
    recentMonthlyHours: (typeof machineRecentHours === 'function' ? machineRecentHours() : {}),
    noteCtx: reportNoteCtx(),
  }, {
    revenueOf: orderEarnedBase,
    // Only what was stocked: wear reaches this table as depreciation, once.
    partCostOf: stockedPartCost,
  });
  if (rows.length === 0) {
    el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.no_data'))}</p>`;
    return;
  }

  // CAME OUT RIGHT (Figma 136:208, N2): one result per print run, in the
  // range, by lib/printer-success.js (the Mac's rule). Cancelled runs are
  // counted but left out of the rate; under five decided runs, no rate.
  // The run's LOCAL day, as every other date in this table: the lib reads each
  // run's UTC `at` through localDayOf, over the range's own span
  // (lib/date-range.js bounds, written from the same definitions as inRange,
  // except that a period still running ends today: a run dated after today,
  // from a computer whose clock is ahead, waits until its day comes).
  const successSpan = (() => {
    const DR = globalThis.KhaytDateRange;
    if (!analyticsRange || analyticsRange === 'all' || !DR) return {};
    if (analyticsRange === 'custom') return { from: customRangeFrom.analytics || '', to: customRangeTo.analytics || '' };
    return DR.bounds(analyticsRange, { now: new Date() }) || {};
  })();
  const success = (typeof KhaytPrinterSuccess !== 'undefined')
    ? new Map(KhaytPrinterSuccess.successRates({
      orders: printLog, machines, from: successSpan.from, to: successSpan.to, dayOf: KhaytPrinterSuccess.localDayOf,
    }).map((x) => [x.machineId, x]))
    : new Map();
  const printsCell = (s) => {
    if (!s) return '—';
    const total = s.finished + s.failed + s.cancelled + s.unknown;
    if (!total) return '—';
    const bits = [String(total)];
    if (s.failed) bits.push(t('an.runs_failed', { n: String(s.failed) }));
    if (s.cancelled) bits.push(t('an.runs_cancelled', { n: String(s.cancelled) }));
    if (!(s.finished + s.failed) && s.unknown) bits.push(t('an.runs_unmarked'));
    return bits.join(' · ');
  };
  const rateCell = (s) => {
    if (!s || s.rate === null) return '<span style="color:var(--text-muted);">—</span>';
    if (!s.enough) return `<span style="color:var(--text-muted);">${escapeHtml(t('an.too_few_prints'))}</span>`;
    // Never 100% with a failure, never 0% with a success (lib/printer-success.js, every app).
    const pct = KhaytPrinterSuccess.successPercent(s.rate);
    if (pct === null) return '<span style="color:var(--text-muted);">—</span>';
    const col = pct >= 90 ? 'var(--success)' : pct >= 75 ? 'var(--warning)' : 'var(--danger)';
    return `<span style="color:${col};">${pct}%</span>`;
  };

  const cur = currencySymbol();
  // A machine with a purchase price set loses value as it prints — the one
  // place its wear is counted. A column only where there is any.
  const hasDep = rows.some((r) => (r.depreciation || 0) > 0);
  // Logged labour on the machine's jobs — a column only where there is any.
  const hasLabour = rows.some((r) => (r.labour || 0) > 0);
  el.innerHTML = `
    <div class="table-wrap">
      <table class="machine-pl-table" style="width:100%; border-collapse:collapse; font-size:var(--fs-body, 13px);">
        <thead>
          <tr style="color:var(--text-muted);">
            <th style="text-align:start; padding:6px 8px;">${escapeHtml(t('doc.machine'))}</th>
            <th style="text-align:end; padding:6px 8px;">${escapeHtml(t('an.pnl_orders'))}</th>
            <th style="text-align:start; padding:6px 8px;">${escapeHtml(t('an.prints_col'))}</th>
            <th style="text-align:end; padding:6px 8px;">${escapeHtml(t('an.came_out_right_col'))}</th>
            <th style="text-align:end; padding:6px 8px;">${escapeHtml(t('an.revenue'))} (${cur})</th>
            <th style="text-align:end; padding:6px 8px;">${escapeHtml(t('an.mat_cost_col'))} (${cur})</th>
            <th style="text-align:end; padding:6px 8px;">${escapeHtml(t('an.linked_exp_col'))} (${cur})</th>
            <th style="text-align:end; padding:6px 8px;">${escapeHtml(t('an.maint_cost_col'))} (${cur})</th>
            ${hasDep ? `<th style="text-align:end; padding:6px 8px;">${escapeHtml(t('pnl.depreciation'))} (${cur})</th>` : ''}
            ${hasLabour ? `<th style="text-align:end; padding:6px 8px;">${escapeHtml(t('pnl.labour'))} (${cur})</th>` : ''}
            <th style="text-align:end; padding:6px 8px; font-weight:700;">${escapeHtml(t('an.net_col'))} (${cur})</th>
            <th style="text-align:end; padding:6px 8px;">${escapeHtml(t('an.margin_col'))}</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => {
            // Both figures come from the rule now. `marginPct` is NULL for a
            // machine that earned nothing — which is not the same claim as 0%,
            // and is why this reads it rather than recomputing.
            const net = r.net;
            const margin = r.marginPct;
            const marginCol = margin === null ? 'var(--text-muted)'
              : margin >= 30 ? 'var(--success)' : margin >= 10 ? 'var(--warning)' : 'var(--danger)';
            return `<tr style="border-top:1px solid rgba(255,255,255,0.06);">
              <td style="padding:6px 8px;">
                <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${safeCssColor(r.color)};margin-inline-end:6px;vertical-align:middle;"></span>
                <strong>${escapeHtml(r.name)}</strong>
              </td>
              <td style="text-align:end; padding:6px 8px;">${r.jobs}</td>
              <td class="mpl-prints" style="text-align:start; padding:6px 8px; white-space:nowrap;">${escapeHtml(printsCell(success.get(r.machineId)))}</td>
              <td class="mpl-right" style="text-align:end; padding:6px 8px; font-weight:600;">${rateCell(success.get(r.machineId))}</td>
              <td style="text-align:end; padding:6px 8px; font-variant-numeric:tabular-nums;">${fmtMoney(r.revenue)}</td>
              <td style="text-align:end; padding:6px 8px; color:var(--danger); font-variant-numeric:tabular-nums;">${approxHtml('−' + fmtMoney(r.materialCost), r.estimated)}</td>
              <td style="text-align:end; padding:6px 8px; color:var(--danger); font-variant-numeric:tabular-nums;">−${fmtMoney(r.linkedExpenses)}</td>
              <td style="text-align:end; padding:6px 8px; color:var(--danger); font-variant-numeric:tabular-nums;">−${fmtMoney(r.maintenance)}</td>
              ${hasDep ? `<td style="text-align:end; padding:6px 8px; color:var(--danger); font-variant-numeric:tabular-nums;">${r.depreciation > 0 ? '−' + fmtMoney(r.depreciation) : '—'}</td>` : ''}
              ${hasLabour ? `<td style="text-align:end; padding:6px 8px; color:var(--danger); font-variant-numeric:tabular-nums;">${r.labour > 0 ? '−' + fmtMoney(r.labour) : '—'}</td>` : ''}
              <td style="text-align:end; padding:6px 8px; font-weight:700; color:${net >= 0 ? 'var(--success)' : 'var(--danger)'}; font-variant-numeric:tabular-nums;">${approxHtml(fmtMoney(net), r.estimated)}</td>
              <td style="text-align:end; padding:6px 8px; font-weight:600; color:${marginCol};">${margin === null ? '—' : approxHtml(margin.toFixed(1) + '%', r.estimated)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>${reportNotesHtml(KhaytReportNotes.notesOf(completed.filter((o) => _countsForBusiness(o)), reportNoteCtx()), true)}`;
}

/* ============================================================
   Per-Location P&L
   ============================================================ */
function renderLocationPL() {
  const container = document.getElementById('locationPlChart');
  if (!container) return;

  if (!locations.length) {
    container.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);padding:12px 0;">${t('an.no_locations')}</p>`;
    return;
  }

  // The money is lib/location-pl.js's: the shop's own P&L (lib/pnl-report.js)
  // run once per location, so the branches add up to the shop. This did its
  // own sums — pricing cost re-priced at today's spool prices, expenses with
  // their reclaimable VAT, the job's own location ignored — and disagreed
  // with the P&L about the same jobs. Fixed overhead stays with the shop.
  if (typeof KhaytLocationPl === 'undefined') { container.innerHTML = ''; return; }
  const report = KhaytLocationPl.locationPl({
    orders: printLog, expenses, wasteLog: (typeof wasteLog !== 'undefined' ? wasteLog : []),
    timeEntries: (typeof timeEntries !== 'undefined' ? timeEntries : []),
    machines, locations, settings, clients,
    currencies: (typeof CURRENCIES !== 'undefined') ? CURRENCIES : undefined,
    inventory: (typeof inventory !== 'undefined' ? inventory : []),
    now: new Date(),
    recentMonthlyHours: (typeof machineRecentHours === 'function' ? machineRecentHours() : {}),
    inRange: (d) => inRange(d, analyticsRange, 'analytics'),
    // What each machine's depreciation is charged over: the machine P&L's
    // range, so the two cards agree about one printer.
    range: analyticsRangeSpan(printLog.map(o => o.date)),
    noteCtx: reportNoteCtx(),
  });

  const nameMap = {};
  locations.forEach(l => { nameMap[l.id] = l.name; });
  const rows = report.rows.map(r => ({
    lid: r.locationId,
    name: r.locationId ? (nameMap[r.locationId] || r.locationId) : t('an.unassigned_location'),
    orders: r.orders, revenue: r.revenue, costs: r.costs, net: r.net, marginPct: r.marginPct, estimated: r.estimated === true,
  }));

  if (!rows.length) {
    container.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);padding:12px 0;">${t('an.no_data')}</p>${reportNotesHtml(report.notes, true)}`;
    return;
  }

  const cur = currencySymbol();
  const maxRev = Math.max(...rows.map(r => r.revenue), 1);

  // SVG grouped bar chart (revenue / net per location)
  const BAR_W = 28, GAP = 18, GRP = 2 * BAR_W + 6, H = 120, PAD = 36;
  const rtl = document.documentElement.getAttribute('dir') === 'rtl';
  const svgW = rows.length * (GRP + GAP) + PAD * 2;
  const scale = v => H - Math.max(0, Math.min(H, (v / maxRev) * H));

  const bars = rows.map((r, i) => {
    // Arabic: the first place on the right, and revenue first in reading order, as the table below.
    const x = rtl ? svgW - PAD - GRP - i * (GRP + GAP) : PAD + i * (GRP + GAP);
    const revX = rtl ? x + BAR_W + 6 : x, netX = rtl ? x : x + BAR_W + 6;
    const revH = Math.max(1, (r.revenue / maxRev) * H);
    const netH = Math.max(1, (Math.max(0, r.net) / maxRev) * H);
    const netColor = r.net >= 0 ? '#22c55e' : '#ef4444';
    return `
      <rect x="${revX}" y="${H - revH}" width="${BAR_W}" height="${revH}" fill="#6366f1" opacity="0.85" rx="2">
        <title>${escapeHtml(r.name)}: ${t('an.location_revenue')} ${cur}${fmtMoney(r.revenue)}</title>
      </rect>
      <rect x="${netX}" y="${H - netH}" width="${BAR_W}" height="${netH}" fill="${netColor}" opacity="0.85" rx="2">
        <title>${escapeHtml(r.name)}: ${t('an.location_profit')} ${approxText(cur + fmtMoney(r.net), r.estimated)}</title>
      </rect>
      <text x="${x + BAR_W + 3}" y="${H + 14}" text-anchor="middle" font-size="${_anFs('eyebrow', 9)}" fill="var(--text-muted)">${escapeHtml(r.name.slice(0,8))}</text>`;
  }).join('');

  // Beside the drawing, not in it: SVG text starts at its right edge in Arabic and lay over the squares.
  const key = (color, word) => `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:10px;height:10px;border-radius:2px;background:${color};"></span>${escapeHtml(word)}</span>`;
  const legend = `<div class="an-loc-legend" style="display:flex;flex-wrap:wrap;gap:14px;margin-top:6px;font-size:var(--fs-meta, 12px);color:var(--text-muted);">${key('#6366f1', t('an.location_revenue'))}${key('#22c55e', t('an.location_profit'))}</div>`;

  const chart = `<svg viewBox="0 0 ${svgW} ${H + 20}" style="width:100%;max-width:${svgW}px;overflow:visible;">${bars}</svg>${legend}`;

  // Summary table
  const tableRows = rows.map(r => {
    const margin = r.marginPct != null ? approxHtml(r.marginPct.toFixed(1) + '%', r.estimated) : '—';
    const netCol = `<span style="color:var(--${r.net >= 0 ? 'success' : 'danger'})">${approxHtml(cur + fmtMoney(r.net), r.estimated)}</span>`;
    return `<tr>
      <td><strong>${escapeHtml(r.name)}</strong></td>
      <td style="text-align:end;">${r.orders}</td>
      <td style="text-align:end;">${cur}${fmtMoney(r.revenue)}</td>
      <td style="text-align:end;">${approxHtml(cur + fmtMoney(r.costs), r.estimated)}</td>
      <td style="text-align:end;">${netCol}</td>
      <td style="text-align:end;">${margin}</td>
    </tr>`;
  }).join('');

  container.innerHTML = `
    <div style="overflow-x:auto;margin-bottom:12px;">${chart}</div>
    <div style="overflow-x:auto;">
      <table style="width:100%;font-size:var(--fs-meta, 12px);border-collapse:collapse;">
        <thead><tr style="color:var(--text-muted);font-size:var(--fs-eyebrow, 11px);">
          <th style="text-align:start;padding:4px 8px;">${t('an.location')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('an.orders')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('an.location_revenue')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('an.location_expenses')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('an.location_profit')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('an.margin')}</th>
        </tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>${reportNotesHtml(report.notes, true)}`;
}

/* ============================================================
   Supplier Price History
   ============================================================ */
function renderSupplierPriceHistory() {
  const container = document.getElementById('supplierPriceHistoryChart');
  if (!container) return;

  // One group per material AND unit family: prices in different units are not
  // comparable, so they are never plotted or ranked against each other.
  const groups = KhaytSupplierPrices.groups(suppliers, { untagged: t('sup.untagged') });
  if (!groups.length) {
    container.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);padding:12px 0;">${t('sup.no_price_data')}</p>`;
    return;
  }

  const cur = currencySymbol();
  const label = g => `${escapeHtml(g.material)} <span style="font-weight:400;color:var(--text-muted);">/${escapeHtml(g.unit)}</span>`;

  // Price trend sparklines
  const sparks = groups.map(g => {
    const entries = g.entries;
    if (!entries.length) return '';
    const prices = entries.map(e => e.price);
    const minP = Math.min(...prices), maxP = Math.max(...prices), rangeP = maxP - minP || 1;
    const W = 120, H = 36;
    const place = chartX(W);
    const at = i => place(entries.length > 1 ? (i / (entries.length - 1)) * W : W / 2);
    const pts = entries.map((e, i) => `${at(i).toFixed(1)},${(H - ((e.price - minP) / rangeP) * H).toFixed(1)}`).join(' ');
    const last = g.latest;
    const pctChange = g.pctChange;
    const badge = Math.abs(pctChange) >= 5
      ? `<span style="font-size:var(--fs-eyebrow, 10px);padding:1px 5px;border-radius:var(--r-md, 10px);background:${pctChange > 0 ? '#fee2e2' : '#dcfce7'};color:${pctChange > 0 ? '#ef4444' : '#16a34a'};">${pctChange > 0 ? '▲' : '▼'}${Math.abs(pctChange).toFixed(1)}%</span>`
      : '';
    return `<div style="padding:10px 12px;background:var(--bg-elev);border-radius:var(--radius);min-width:180px;">
      <div style="font-weight:600;font-size:var(--fs-meta, 12px);margin-bottom:4px;display:flex;justify-content:space-between;align-items:center;gap:6px;">
        <span>${label(g)}</span>${badge}
      </div>
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:36px;overflow:visible;">
        <polyline points="${pts}" fill="none" stroke="#6366f1" stroke-width="1.5" stroke-linejoin="round"/>
        ${entries.map((e,i) => `<circle cx="${at(i).toFixed(1)}" cy="${(H - ((e.price - minP) / rangeP) * H).toFixed(1)}" r="2.5" fill="#6366f1"><title>${escapeHtml(e.supplier)}: ${cur}${e.price.toFixed(2)}/${escapeHtml(e.unit)} (${e.date})</title></circle>`).join('')}
      </svg>
      <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:4px;">
        ${t('sup.latest')}: <strong>${cur}${last.price.toFixed(2)}/${escapeHtml(last.unit)}</strong> · ${escapeHtml(last.supplier)}
      </div>
    </div>`;
  }).join('');

  // Best-price comparison table (one row per material and unit)
  const tableRows = groups.map(g => `<tr>
      <td>${label(g)}</td>
      <td style="color:var(--success);text-align:end;">${cur}${g.best.price.toFixed(2)} <span style="font-size:var(--fs-eyebrow, 10px);color:var(--text-muted);">${escapeHtml(g.best.supplier)}</span></td>
      <td style="color:var(--danger);text-align:end;">${cur}${g.worst.price.toFixed(2)} <span style="font-size:var(--fs-eyebrow, 10px);color:var(--text-muted);">${escapeHtml(g.worst.supplier)}</span></td>
      <td style="text-align:end;">${g.count}</td>
    </tr>`).join('');

  container.innerHTML = `
    <h4 style="font-size:var(--fs-body, 13px);margin-bottom:10px;">${t('sup.price_trend')}</h4>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;margin-bottom:16px;">${sparks}</div>
    <h4 style="font-size:var(--fs-body, 13px);margin-bottom:8px;">${t('sup.best_price')}</h4>
    <div style="overflow-x:auto;">
      <table style="width:100%;font-size:var(--fs-meta, 12px);border-collapse:collapse;">
        <thead><tr style="color:var(--text-muted);font-size:var(--fs-eyebrow, 11px);">
          <th style="text-align:start;padding:4px 8px;">${t('sup.material_type')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('sup.best_price')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('sup.highest_price')}</th>
          <th style="text-align:end;padding:4px 8px;">${t('sup.purchase_count')}</th>
        </tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>`;
}

/* ============================================================
   Revenue chart — SVG bar chart, last 12 months
   ============================================================ */
function renderRevenueChart() {
  const wrap = $('#revenueChartWrap');
  if (!wrap) return;

  const now = new Date();
  const months = [];

  // Build month buckets based on analyticsRange
  if (analyticsRange === 'month') {
    // Daily view for current month
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      months.push({ key, label: String(d), revenue: 0, orders: 0, isDay: true });
    }
  } else if (analyticsRange === 'last_month') {
    const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const daysInMonth = new Date(lm.getFullYear(), lm.getMonth() + 1, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${lm.getFullYear()}-${String(lm.getMonth() + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      months.push({ key, label: String(d), revenue: 0, orders: 0, isDay: true });
    }
  } else if (analyticsRange === 'quarter') {
    // Show 3 months for current quarter
    const qStart = Math.floor(now.getMonth() / 3) * 3;
    for (let i = 0; i < 3; i++) {
      const d = new Date(now.getFullYear(), qStart + i, 1);
      months.push({
        key:   `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
        label: d.toLocaleDateString(localeTag(), { month: 'short' }),
        revenue: 0, orders: 0
      });
    }
  } else {
    // Default (all / year / custom): last 12 months
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({
        key:   `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
        label: d.toLocaleDateString(localeTag(), { month: 'short' }),
        revenue: 0, orders: 0
      });
    }
  }

  const isDay = months[0]?.isDay;
  for (const o of printLog) {
    if (!KhaytOrderStatus.isFinished(o) || o.voidedAt) continue;
    if (!inRange(o.date, analyticsRange, 'analytics')) continue;
    const key = isDay ? (o.date || '').slice(0, 10) : (o.date || '').slice(0, 7);
    const m = months.find(x => x.key === key);
    if (m) { m.revenue += orderNetRevenueBase(o); m.orders++; }
  }

  const maxRev = Math.max(...months.map(m => m.revenue), 1);
  const W = 600, H = 210;
  const at = chartX(W), rtl = at(0) !== 0;   // Arabic: the axis and the first month on the right
  const padL = 48, padR = 12, padT = 18, padB = 34;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;
  const barW   = chartW / months.length;
  const gap    = Math.max(2, barW * 0.18);
  const TICKS  = 4;

  let s = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;

  // Grid lines + y-labels
  for (let i = 0; i <= TICKS; i++) {
    const y   = padT + chartH - (i / TICKS) * chartH;
    const val = (maxRev / TICKS) * i;
    const lbl = val >= 1000 ? (val / 1000).toFixed(val >= 10000 ? 0 : 1) + 'k' : val.toFixed(0);
    s += `<line x1="${at(padL)}" y1="${y.toFixed(1)}" x2="${at(W - padR)}" y2="${y.toFixed(1)}" stroke="#ffffff10" stroke-width="1"/>`;
    s += `<text x="${at(padL - 6).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="${rtl ? 'start' : 'end'}" direction="ltr" unicode-bidi="isolate" font-size="${_anFs('eyebrow', 10)}" fill="#6b7793">${escapeHtml(lbl)}</text>`;
  }

  // Bars
  months.forEach((m, i) => {
    const bw  = barW - gap;
    const x   = at(padL + i * barW + gap / 2, bw);
    const bh  = m.revenue > 0 ? Math.max(3, (m.revenue / maxRev) * chartH) : 3;
    const y   = padT + chartH - bh;
    const cx  = (x + bw / 2).toFixed(1);
    const op  = m.revenue > 0 ? '0.85' : '0.12';

    s += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="#5b9cf0" rx="3" opacity="${op}"/>`;

    // Value above bar
    if (m.revenue > 0) {
      const vl = m.revenue >= 1000 ? (m.revenue / 1000).toFixed(1) + 'k' : m.revenue.toFixed(0);
      s += `<text x="${cx}" y="${(y - 4).toFixed(1)}" text-anchor="middle" font-size="${_anFs('eyebrow', 9.5)}" fill="#9aa6c0">${escapeHtml(vl)}</text>`;
    }
    // Order count dot + label
    if (m.orders > 0) {
      s += `<text x="${cx}" y="${(padT + chartH + 14).toFixed(1)}" text-anchor="middle" font-size="${_anFs('eyebrow', 9)}" fill="#5b9cf0" font-weight="600">${m.orders}</text>`;
    }
    // Month label
    s += `<text x="${cx}" y="${(padT + chartH + 26).toFixed(1)}" text-anchor="middle" font-size="${_anFs('eyebrow', 10)}" fill="#6b7793">${escapeHtml(m.label)}</text>`;
  });

  s += `</svg>`;
  wrap.innerHTML = s;

  // PNG export button
  const existingBtn = wrap.parentElement?.querySelector('.chart-dl-btn');
  if (existingBtn) existingBtn.remove();
  const dlBtn = document.createElement('button');
  dlBtn.className = 'btn small ghost chart-dl-btn';
  dlBtn.style.cssText = 'position:absolute;top:6px;inset-inline-end:6px;font-size:var(--fs-eyebrow, 11px);padding:3px 8px;opacity:0.7;';
  dlBtn.textContent = '⬇ ' + t('an.download_png');
  dlBtn.title = 'Download chart as PNG';
  if (wrap.parentElement) wrap.parentElement.style.position = 'relative';
  wrap.parentElement?.appendChild(dlBtn);
  dlBtn.addEventListener('click', () => {
    const svg = wrap.querySelector('svg');
    if (!svg) return;
    const svgData = new XMLSerializer().serializeToString(svg);
    const canvas = document.createElement('canvas');
    const vb = svg.viewBox.baseVal;
    canvas.width  = vb.width  || 600;
    canvas.height = vb.height || 210;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const img = new Image();
    const blob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
    const url  = URL.createObjectURL(blob);
    img.onload = () => {
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      const link = document.createElement('a');
      link.download = 'khayt-revenue-chart.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    img.src = url;
  });
}

function renderClientRetention() {
  const el = $('#clientRetentionSection');
  if (!el) return;
  // `lib/client-retention.js`, not the arithmetic that used to be here. It
  // counted voided and not-business orders, read two orders on a customer's
  // first day as a return "in 0 days", and put every customer in every
  // window's denominator — so a customer who first ordered last week counted
  // as lost at 90 days, and a growing shop read as one losing its customers.
  // Whole book, not the period: whether people come back is a fact about them.
  const r = KhaytClientRetention.retention(
    { orders: printLog || [], today: localDateStr() },
    { isFinished: KhaytOrderStatus.isFinished, countsForBusiness: _countsForBusiness });
  if (!r.enough) {
    el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.retention_no_data'))}</p>`;
    return;
  }
  const label = { 30: 'an.retention_30', 60: 'an.retention_60', 90: 'an.retention_90' };
  const stat = (w) => `
      <div class="retention-stat accuracy-stat">
        <div class="v" style="color:var(--primary);">${w.rate == null ? '—' : (w.rate * 100).toFixed(1) + '%'}</div>
        <div class="l">${escapeHtml(t(label[w.days]))}</div>
        <div class="l" style="font-size:var(--fs-eyebrow, 11px);">${escapeHtml(w.rate == null
          ? t('an.retention_too_soon')
          : t('an.retention_of_n', { returned: w.returned, eligible: w.eligible }))}</div>
      </div>`;
  const avgDays = r.avgDaysToReturn == null ? '—' : r.avgDaysToReturn.toFixed(1);

  el.innerHTML = `
    <div class="accuracy-stats" style="margin-bottom:16px;">
      ${r.windows.map(stat).join('')}
      <div class="retention-stat accuracy-stat">
        <div class="v">${escapeHtml(String(avgDays))}</div>
        <div class="l">${escapeHtml(t('an.retention_avg_days'))}</div>
      </div>
    </div>
    ${r.top.length > 0 ? `
    <div style="font-size:var(--fs-meta, 12px);font-weight:600;color:var(--text-dim);margin-bottom:8px;">${escapeHtml(t('an.top_returning'))}</div>
    <ul class="leaderboard">
      ${r.top.map((c, i) => {
        const cl = clients.find(x => x.id === c.clientId);
        const name = cl ? localName(cl) : c.clientId;
        return `<li><span class="rank">${i+1}.</span><span class="name">${escapeHtml(name)}</span><span class="value">${escapeHtml(t('an.retention_orders_n', { n: c.orders }))}</span></li>`;
      }).join('')}
    </ul>` : ''}`;
}

function renderCostTrends() {
  const el = $('#costTrendsSection');
  if (!el) return;
  if (typeof KhaytCostTrends === 'undefined') { el.innerHTML = ''; return; }
  // The arithmetic is lib/cost-trends.js — the same rule the Mac app draws —
  // and it fixed two things this function used to get wrong: a DELIVERED job
  // now counts (it is past completed, not outside it), and a gram costs what
  // the spool cost over what it weighed NEW, by the month the spool was
  // opened, rather than today's shelf divided by what is left of it, twelve
  // times over.
  const trends = KhaytCostTrends.costTrends(printLog, inventory, {
    now: Date.now(), months: 12,
    revenueOf: orderEarnedBase,
    countsForBusiness: (o) => _countsForBusiness(o),
  });
  const months = trends.months.map((m) => {
    const d = new Date(+m.key.slice(0, 4), +m.key.slice(5, 7) - 1, 1);
    return { label: d.toLocaleString('en', { month: 'short' }) + ' ' + d.getFullYear().toString().slice(2), key: m.key };
  });
  const revPerHour = trends.months.map((m) => m.perHour ?? 0);
  const avgCostPerGram = trends.months.map((m) => m.costPerGram ?? 0);

  const maxRev = Math.max(...revPerHour, 1);
  const maxCost = Math.max(...avgCostPerGram, 0.001);

  const cur = currencySymbol();
  const revBars = revPerHour.map((v, i) => {
    const pct = Math.round((v / maxRev) * 100);
    return `<div style="display:flex;flex-direction:column;align-items:center;gap:3px;flex:1;">
      <div style="font-size:var(--fs-eyebrow, 9.5px);color:var(--text-muted);font-variant-numeric:tabular-nums;">${v > 0 ? fmtMoney(v) : '—'}</div>
      <div style="background:rgba(255,255,255,0.08);width:100%;height:80px;display:flex;align-items:flex-end;border-radius:3px 3px 0 0;">
        <div style="background:var(--primary);width:100%;height:${pct}%;border-radius:3px 3px 0 0;transition:height 0.4s;opacity:0.8;"></div>
      </div>
      <div style="font-size:var(--fs-eyebrow, 9px);color:var(--text-muted);writing-mode:vertical-rl;transform:rotate(180deg);max-height:40px;overflow:hidden;">${escapeHtml(months[i].label)}</div>
    </div>`;
  }).join('');

  const costBars = avgCostPerGram.map((v, i) => {
    const pct = maxCost > 0 ? Math.round((v / maxCost) * 100) : 0;
    return `<div style="display:flex;flex-direction:column;align-items:center;gap:3px;flex:1;">
      <div style="font-size:var(--fs-eyebrow, 9.5px);color:var(--text-muted);font-variant-numeric:tabular-nums;">${v > 0 ? fmtMoney(v) : '—'}</div>
      <div style="background:rgba(255,255,255,0.08);width:100%;height:80px;display:flex;align-items:flex-end;border-radius:3px 3px 0 0;">
        <div style="background:var(--warning);width:100%;height:${pct}%;border-radius:3px 3px 0 0;transition:height 0.4s;opacity:0.8;"></div>
      </div>
      <div style="font-size:var(--fs-eyebrow, 9px);color:var(--text-muted);writing-mode:vertical-rl;transform:rotate(180deg);max-height:40px;overflow:hidden;">${escapeHtml(months[i].label)}</div>
    </div>`;
  }).join('');

  el.innerHTML = `
    <h3 class="card-head"><span class="swatch"></span><span>${escapeHtml(t('an.cost_trends'))}</span></h3>
    <div style="margin-bottom:16px;">
      <div style="font-size:var(--fs-meta, 12.5px);font-weight:600;color:var(--text-dim);margin-bottom:8px;">
        ${escapeHtml(t('an.rev_per_hour'))} (${cur}/hr)
      </div>
      <div style="display:flex;gap:4px;align-items:flex-end;">${revBars}</div>
    </div>
    <div>
      <div style="font-size:var(--fs-meta, 12.5px);font-weight:600;color:var(--text-dim);margin-bottom:8px;">
        ${escapeHtml(t('an.cost_per_gram'))} (${cur}/g)
      </div>
      <div style="display:flex;gap:4px;align-items:flex-end;">${costBars}</div>
    </div>`;
}

/* ============================================================
   New 8-pack Feature 1: Per-operator analytics
   ============================================================ */

function renderOperatorAnalytics() {
  const el = $('#operatorAnalyticsSection');
  if (!el) return;
  // `lib/operators.js`, not the arithmetic that used to be here. Its accuracy
  // went negative past a 2× overrun (one bad job cancelled two perfect ones),
  // it scored times somebody typed, it counted waste as entries and only on
  // jobs that finished, it counted voided and not-business jobs, and a deleted
  // operator's work vanished from the table.
  const perf = KhaytOperators.performance({ operators, orders: printLog, wasteLog }, {
    isFinished: (o) => KhaytOrderStatus.isFinished(o),
    countsForBusiness: _countsForBusiness,
    timeWasMeasured: (o) => (typeof KhaytMachineAccuracy !== 'undefined'
      ? KhaytMachineAccuracy.timeWasMeasured(o)
      : !!(o && o.actualsSource && o.actualsSource.time && o.actualsSource.time !== 'manual')),
  });
  if (!perf.hasOperators) { el.innerHTML = ''; return; }
  const rows = perf.rows;
  if (rows.length === 0) {
    el.innerHTML = `<h3 class="card-head"><span class="swatch"></span><span>${escapeHtml(t('an.operator_title'))}</span></h3><p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.accuracy_none'))}</p>`;
    return;
  }

  el.innerHTML = `
    <h3 class="card-head"><span class="swatch"></span><span>${escapeHtml(t('an.operator_title'))}</span></h3>
    <div class="table-wrap">
      <table style="width:100%;border-collapse:collapse;font-size:var(--fs-body, 13px);">
        <thead><tr style="border-bottom:1px solid var(--border-soft);color:var(--text-muted);">
          <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('op.name'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.op_jobs'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.op_waste_amount'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('an.op_accuracy'))}</th>
        </tr></thead>
        <tbody>
          ${rows.map(r => `<tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
            <td style="padding:7px 8px;font-weight:500;">${escapeHtml(r.known ? r.name : t('an.op_removed'))}${r.role ? `<span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-inline-start:5px;">${escapeHtml(r.role)}</span>` : ''}</td>
            <td style="padding:7px 8px;text-align:end;">${r.jobs}</td>
            <td style="padding:7px 8px;text-align:end;color:${r.wasteEntries > 0 ? 'var(--danger)' : 'var(--text-muted)'};">${r.wasteEntries > 0 ? `${Math.round(r.wasteGrams)} g · ${fmtPrice(r.wasteCost)}` : '0'}</td>
            <td style="padding:7px 8px;text-align:end;color:var(--primary);">${r.accuracyPct == null ? '—' : `${r.accuracyPct.toFixed(1)}% <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('an.op_scored', { n: r.scored }))}</span>`}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderTimeAnalytics() {
  const el = $('#timeAnalyticsSection');
  if (!el) return;
  // `lib/operators.js`. The inline version credited every operator on a job
  // with ALL of its revenue (so the rows added up to more than the shop
  // took), read revenue as the typed price from any order — quotes, open and
  // voided ones too — divided revenue by hours that had earned nothing yet,
  // put time logged against no job into hours per job, labelled a renamed
  // operator by their old name, and was English on every screen.
  const tt = KhaytOperators.timeTracking({ timeEntries, orders: printLog, operators }, {
    revenueOf: orderEarnedBase,
    isFinished: (o) => KhaytOrderStatus.isFinished(o),
    countsForBusiness: _countsForBusiness,
  });
  if (tt.entries === 0) {
    el.innerHTML = `<h3 class="card-head"><span class="swatch"></span><span>${escapeHtml(t('time.analytics_title'))}</span></h3><p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('time.no_entries'))}</p>`;
    return;
  }
  const hrs = (h) => `${(+h).toFixed(2)}h`;
  const opRows = tt.operators;
  const top3 = tt.topOrders;

  el.innerHTML = `
    <h3 class="card-head"><span class="swatch"></span><span>${escapeHtml(t('time.analytics_title'))}</span></h3>
    <div style="display:flex;gap:20px;flex-wrap:wrap;margin-bottom:16px;">
      <div style="flex:1;min-width:100px;text-align:center;">
        <div style="font-size:var(--fs-figure, 20px);font-weight:700;">${hrs(tt.totals.hours)}</div>
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('time.total_hours'))}</div>
      </div>
      <div style="flex:1;min-width:100px;text-align:center;">
        <div style="font-size:var(--fs-figure, 20px);font-weight:700;color:#22c55e;">${fmtPrice(tt.totals.cost)}</div>
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('time.total_cost'))}</div>
      </div>
      <div style="flex:1;min-width:100px;text-align:center;">
        <div style="font-size:var(--fs-figure, 20px);font-weight:700;">${tt.totals.avgHoursPerOrder == null ? '—' : hrs(tt.totals.avgHoursPerOrder)}</div>
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('time.avg_per_order'))}</div>
      </div>
    </div>
    ${opRows.length > 0 ? `
    <div style="font-weight:600;font-size:var(--fs-body, 13px);margin-bottom:8px;">${escapeHtml(t('time.by_operator'))}</div>
    <div class="table-wrap">
      <table style="width:100%;border-collapse:collapse;font-size:var(--fs-meta, 12.5px);">
        <thead><tr style="border-bottom:1px solid var(--border-soft);color:var(--text-muted);">
          <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('time.operator'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('time.hours'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('time.cost'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('time.orders'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('time.avg_per_order'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('time.rev_per_hour'))}</th>
        </tr></thead>
        <tbody>
          ${opRows.map(r => `<tr style="border-bottom:1px solid rgba(255,255,255,.05);">
            <td style="padding:7px 8px;font-weight:500;">${escapeHtml(r.name || t('an.op_removed'))}</td>
            <td style="padding:7px 8px;text-align:end;">${hrs(r.hours)}</td>
            <td style="padding:7px 8px;text-align:end;">${fmtPrice(r.cost)}</td>
            <td style="padding:7px 8px;text-align:end;">${r.orders}</td>
            <td style="padding:7px 8px;text-align:end;">${r.avgHoursPerOrder == null ? '—' : hrs(r.avgHoursPerOrder)}</td>
            <td style="padding:7px 8px;text-align:end;color:var(--primary);">${r.revenuePerHour == null ? '—' : fmtPrice(r.revenuePerHour)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : ''}
    ${top3.length > 0 ? `
    <div style="font-weight:600;font-size:var(--fs-body, 13px);margin-top:16px;margin-bottom:8px;">${escapeHtml(t('time.top_orders'))}</div>
    <div class="table-wrap">
      <table style="width:100%;border-collapse:collapse;font-size:var(--fs-meta, 12.5px);">
        <thead><tr style="border-bottom:1px solid var(--border-soft);color:var(--text-muted);">
          <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('time.project'))}</th>
          <th style="padding:6px 8px;text-align:end;">${escapeHtml(t('time.hours'))}</th>
          <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('time.operators'))}</th>
        </tr></thead>
        <tbody>
          ${top3.map(r => `<tr style="border-bottom:1px solid rgba(255,255,255,.05);">
            <td style="padding:7px 8px;">${escapeHtml(r.project || r.orderId)}</td>
            <td style="padding:7px 8px;text-align:end;font-weight:600;">${hrs(r.hours)}</td>
            <td style="padding:7px 8px;font-size:var(--fs-meta, 11.5px);color:var(--text-muted);">${escapeHtml(r.operators.join(', '))}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : ''}`;
}

/** Executive summary: at-a-glance KPIs (revenue, margin, on-time, cash) + top
 *  clients/products, scoped to a quick date range. Self-contained modal. */
function openExecutiveSummary() {
  if (typeof KhaytKpi === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  const cur = (typeof currencySymbol === 'function') ? currencySymbol() : '';
  let range = 'month';
  let locId = settings.activeLocationId || ''; // '' = all locations
  const locList = (typeof locations !== 'undefined' && Array.isArray(locations)) ? locations : [];

  /* The scoping and the completed/on-time rules moved to lib/kpi-rows.js so the
   * Mac app can use the same ones — it had reached for computeKpis directly,
   * with raw orders, and been handed a screen of zeros. Money stays here: base
   * currency needs the rates in settings and the client's own currency, which
   * is renderer/currency.js's business, so it is passed in per order. */
  const viewOf = (r) => {
    const [from, to] = KhaytKpiRows.bounds(r);
    return {
      orders: printLog || [],
      from, to,
      // So the rows come back with revenue NET OF TAX — the module resolves the
      // profile and decides, rather than each host netting it its own way.
      settings: (typeof settings !== 'undefined' ? settings : null),
      locationId: locId,
      locationOf: (typeof orderLocationId === 'function') ? orderLocationId : null,
      money: (o) => ({
        revenue: orderNetRevenueBase(o),
        // Cost of goods by the shared rule (lib/kpi-rows.js orderCost): only
        // what was stocked (stockShare), as the Mac and the P&L cost it.
        // Shipping is not a cost of goods — it is charged in the price, and
        // what the courier was paid is an expense.
        // Only inventory and settings: since beta.2 shipping is not a cost of
        // goods, so the clients and currency table it was converted with are
        // no longer read.
        cost: KhaytKpiRows.orderCost(o, { inventory, settings, noteCtx: reportNoteCtx() }),
        outstanding: (typeof orderOwedBase === 'function') ? orderOwedBase(o) : 0,
      }),
      clientName: (o) => {
        const client = o.clientId ? clients.find((c) => c.id === o.clientId) : null;
        if (!client) return '';
        return (typeof localName === 'function') ? localName(client) : client.name;
      },
      unassigned: t('dash.unassigned') || '—',
      noteCtx: reportNoteCtx(),
    };
  };

  const card = (label, value, sub) => `<div style="flex:1;min-width:120px;background:var(--bg-elev,#1a1d24);border:1px solid var(--border-soft);border-radius:var(--r-md, 12px);padding:12px 14px;">
    <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(label)}</div>
    <div style="font-size:var(--fs-figure, 21px);font-weight:700;margin-top:3px;">${escapeHtml(value)}</div>
    ${sub ? `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:2px;">${escapeHtml(sub)}</div>` : ''}
  </div>`;
  const topList = (title, items) => `<div style="flex:1;min-width:200px;">
    <div style="font-size:var(--fs-meta, 12px);font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px;">${escapeHtml(title)}</div>
    ${items.length ? items.map((x) => `<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:var(--fs-body, 13px);border-bottom:1px solid var(--border-soft);"><span>${escapeHtml(x.name)}</span><span style="font-variant-numeric:tabular-nums;">${escapeHtml(fmtMoney(x.revenue))} · ${x.count}</span></div>`).join('') : `<div style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);">${escapeHtml(t('exec.none') || '—')}</div>`}
  </div>`;

  const renderBody = (modal) => {
    const view = viewOf(range);
    const k = KhaytKpi.computeKpis(KhaytKpiRows.kpiRows(view));
    const notes = KhaytKpiRows.kpiNotes(view);
    const est = notes.estimated > 0;
    const ranges = [['month', t('an.range.month')], ['last_month', t('an.range.last_month')], ['quarter', t('an.range.quarter')], ['year', t('an.range.year')], ['all', t('an.range.all')]];
    const locSelect = locList.length ? `<select id="execLoc" style="font-size:var(--fs-meta, 12px);margin-bottom:12px;margin-inline-start:8px;width:auto;">
        <option value=""${locId === '' ? ' selected' : ''}>${escapeHtml(t('loc.all') || 'All locations')}</option>
        ${locList.map((l) => `<option value="${escapeHtml(l.id)}"${l.id === locId ? ' selected' : ''}>${escapeHtml(l.name || l.id)}</option>`).join('')}
      </select>` : '';
    modal.querySelector('#execBody').innerHTML = `
      <div class="seg" style="display:inline-flex;flex-wrap:wrap;gap:4px;margin-bottom:12px;">
        ${ranges.map(([v, lbl]) => `<button type="button" class="execRange${v === range ? ' on' : ''}" data-r="${v}" style="font-size:var(--fs-meta, 12px);padding:5px 10px;">${escapeHtml(lbl || v)}</button>`).join('')}
      </div>${locSelect}
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${card(t('an.revenue') || 'Revenue', fmtMoney(k.revenue) + ' ' + cur, k.completedCount + ' ' + (t('exec.completed') || 'completed'))}
        ${card(t('pnl.gross') || 'Gross profit', approxText(fmtMoney(k.grossProfit) + ' ' + cur, est), (t('pnl.gross_margin') || 'Margin') + ' ' + approxText(k.grossMargin + '%', est))}
        ${card(t('exec.aov') || 'Avg order', fmtMoney(k.avgOrderValue) + ' ' + cur, '')}
        ${card(t('exec.on_time') || 'On-time', k.onTimePct == null ? '—' : k.onTimePct + '%', k.onTimeTotal + ' ' + (t('exec.with_due') || 'with due date'))}
        ${card(t('exec.outstanding') || 'Outstanding', fmtMoney(k.outstanding) + ' ' + cur, '')}
      </div>
      ${reportNotesHtml(notes, true)}
      <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:16px;">
        ${topList(t('exec.top_clients') || 'Top clients', k.topClients)}
        ${topList(t('exec.top_products') || 'Top jobs', k.topProducts)}
      </div>`;
    modal.querySelectorAll('.execRange').forEach((b) => b.addEventListener('click', () => { range = b.dataset.r; renderBody(modal); }));
    modal.querySelector('#execLoc')?.addEventListener('change', (e) => { locId = e.target.value; renderBody(modal); });
  };

  openFormModal({
    title: t('exec.title') || 'Executive summary',
    noSave: true,
    bodyHtml: `<div id="execBody"></div>`,
    onMount(modal) { renderBody(modal); },
  });
}

/** Custom report builder: choose fields/filters/range over orders → preview +
 *  CSV, and save report definitions for re-use. */
function openReportBuilder() {
  if (typeof KhaytReportBuilder === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  // STAGES, in the order work moves through them — `lib/report-records.js`
  // reports the stage, so these are what the boxes actually match. Shipped and
  // delivered are stages rather than statuses; see lib/order-status.js.
  const STATUSES = ['quote', 'pending', 'on_hold', 'printing', 'post', 'qc', 'completed', 'shipped', 'delivered'];
  // The shape `report-builder.js` asks its caller for, built by
  // `lib/report-records.js` rather than here. It was twenty lines inline, and
  // they are not twenty lines of formatting: `price` is revenue in the shop's
  // base currency, `balance` is what is owed after credits, `paymentStatus` is
  // the rule that decides what "paid" means. The Mac app needs the same rows,
  // and a second copy of those three is how two apps come to disagree about a
  // shop's money.
  const flatten = () => KhaytReportRecords.reportRecords(printLog, {
    money: KhaytOrderMoney, payment: KhaytOrderPayment,
    clients, machines, localName,
    // order-money reads the base currency and the rates off the settings it is
    // handed; the renderer's own helpers close over the same object.
    ctx: { settings, clients },
  });
  const fieldLabel = (k) => t('rb.f_' + k) || (KhaytReportBuilder.FIELDS.find((f) => f.key === k) || {}).label || k;
  // `queue.`, not `status.` — there has never been a `status.*` key in any
  // locale, and `t()` returns the KEY for one it does not have, so every one
  // of these chips has read the literal "status.quote" in all nine languages
  // since the report builder shipped. The `|| s` could not save it: a returned
  // key is truthy. See the same trap in `lib/` — a fallback after `t()` is
  // dead code by construction.
  const statusLabel = (s) => t('queue.' + s);
  let sel = { fields: KhaytReportBuilder.DEFAULT_FIELDS.slice(), statusIn: [], from: '', to: '' };

  const render = (modal) => {
    const labels = {}; KhaytReportBuilder.FIELD_KEYS.forEach((k) => { labels[k] = fieldLabel(k); });
    const rep = KhaytReportBuilder.buildReport(flatten(), { ...sel, labels });
    const fieldBoxes = KhaytReportBuilder.FIELDS.map((f) => `<label style="display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-meta, 12.5px);margin:0 10px 6px 0;"><input type="checkbox" class="rbField" value="${f.key}" ${sel.fields.includes(f.key) ? 'checked' : ''} style="width:auto;margin:0;">${escapeHtml(fieldLabel(f.key))}</label>`).join('');
    const statusBoxes = STATUSES.map((s) => `<label style="display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-meta, 12px);margin:0 8px 6px 0;"><input type="checkbox" class="rbStatus" value="${s}" ${sel.statusIn.includes(s) ? 'checked' : ''} style="width:auto;margin:0;">${escapeHtml(statusLabel(s))}</label>`).join('');
    const saved = KhaytSavedReports.savedReports(settings);
    const preview = rep.rows.slice(0, 8);
    modal.querySelector('#rbBody').innerHTML = `
      ${saved.length ? `<div style="margin-bottom:10px;"><label style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('rb.saved') || 'Saved reports')}</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">${saved.map((r) => `<span style="display:inline-flex;align-items:center;"><button type="button" class="btn ghost small rbLoad" data-id="${escapeHtml(r.id)}">${escapeHtml(r.name)}</button><button type="button" class="btn ghost small rbDrop" data-id="${escapeHtml(r.id)}" title="${escapeHtml(t('rb.remove'))}" aria-label="${escapeHtml(t('rb.remove'))}">\u00d7</button></span>`).join('')}</div></div>` : ''}
      <label style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('rb.fields') || 'Columns')}</label>
      <div style="margin:4px 0 10px;">${fieldBoxes}</div>
      <label style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('rb.statuses') || 'Statuses (none = all)')}</label>
      <div style="margin:4px 0 10px;">${statusBoxes}</div>
      <div class="inline-pair" style="margin-bottom:10px;">
        <div><label style="margin-top:0;">${escapeHtml(t('rb.from') || 'From')}</label><input type="date" id="rbFrom" value="${escapeHtml(sel.from)}"></div>
        <div><label style="margin-top:0;">${escapeHtml(t('rb.to') || 'To')}</label><input type="date" id="rbTo" value="${escapeHtml(sel.to)}"></div>
      </div>
      <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-bottom:6px;">${escapeHtml((t('rb.matches', { n: rep.count }) || `${rep.count} rows`))}</div>
      <div style="overflow-x:auto;border:1px solid var(--border-soft);border-radius:var(--r-sm, 8px);max-height:240px;">
        <table style="width:100%;border-collapse:collapse;font-size:var(--fs-meta, 12px);"><thead><tr>${rep.headers.map((h) => `<th style="text-align:start;padding:5px 8px;color:var(--text-muted);border-bottom:1px solid var(--border-soft);white-space:nowrap;">${escapeHtml(h)}</th>`).join('')}</tr></thead>
        <tbody>${preview.map((row) => `<tr>${row.map((c) => `<td style="padding:4px 8px;border-bottom:1px solid var(--border-soft);white-space:nowrap;">${escapeHtml(String(c))}</td>`).join('')}</tr>`).join('') || `<tr><td style="padding:10px;color:var(--text-muted);">${escapeHtml(t('rb.empty') || 'No matching rows')}</td></tr>`}</tbody></table>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
        <button type="button" id="rbExport" class="btn small primary">${escapeHtml(t('rb.export') || 'Export CSV')}</button>
        <button type="button" id="rbSave" class="btn small ghost">${escapeHtml(t('rb.save') || 'Save report')}</button>
      </div>`;

    const sync = () => {
      sel.fields = [...modal.querySelectorAll('.rbField:checked')].map((c) => c.value);
      sel.statusIn = [...modal.querySelectorAll('.rbStatus:checked')].map((c) => c.value);
      sel.from = modal.querySelector('#rbFrom').value; sel.to = modal.querySelector('#rbTo').value;
    };
    modal.querySelectorAll('.rbField, .rbStatus').forEach((c) => c.addEventListener('change', () => { sync(); render(modal); }));
    modal.querySelector('#rbFrom').addEventListener('change', () => { sync(); render(modal); });
    modal.querySelector('#rbTo').addEventListener('change', () => { sync(); render(modal); });
    modal.querySelector('#rbExport').addEventListener('click', () => {
      sync();
      const out = KhaytReportBuilder.buildReport(flatten(), { ...sel, labels });
      downloadBlob(new Blob([KhaytReportBuilder.reportToCsv(out)], { type: 'text/csv;charset=utf-8;' }), `report-${localDateStr()}.csv`);
      toast(t('rb.exported') || 'Report exported', 'success');
    });
    modal.querySelector('#rbSave').addEventListener('click', () => {
      sync();
      const name = (prompt(t('rb.name_prompt') || 'Report name:') || '').trim();
      if (!name) return;
      // `addReport`, not a push: saving twice under one name used to append
      // twice, so a shop correcting a report it had just run ended up with six
      // entries of the same name and no way to remove any of them.
      settings.savedReports = KhaytSavedReports.addReport(
        settings.savedReports, { name, fields: sel.fields, statusIn: sel.statusIn, from: sel.from, to: sel.to },
        uid('RPT'));
      saveAll(); render(modal);
      toast(t('rb.saved_ok') || 'Report saved', 'success');
    });
    modal.querySelectorAll('.rbLoad').forEach((b) => b.addEventListener('click', () => {
      const r = KhaytSavedReports.findReport(settings.savedReports, b.dataset.id);
      if (r) { sel = { fields: r.fields.slice(), statusIn: r.statusIn.slice(), from: r.from, to: r.to }; render(modal); }
    }));
    modal.querySelectorAll('.rbDrop').forEach((b) => b.addEventListener('click', () => {
      settings.savedReports = KhaytSavedReports.removeReport(settings.savedReports, b.dataset.id);
      saveAll(); render(modal);
    }));
  };

  openFormModal({
    title: t('rb.title') || 'Report builder',
    noSave: true,
    bodyHtml: `<div id="rbBody"></div>`,
    onMount(modal) { render(modal); },
  });
}

/** Export a P&L summary CSV scoped to the selected analytics date range. */
/**
 * The selected range's orders and expenses, in the shape `KhaytPnl` reads.
 *
 * Extracted because there were two answers to "what did the shop make". The
 * P&L export built this properly; the analytics KPI row computed its own
 * `revenue - partTotalCost` and printed it under the words "Net profit". That
 * figure left out every expense the shop had recorded AND the shipping it had
 * paid, so it was a gross margin wearing the name of a net one, and it was
 * bigger than the net profit in the P&L section directly below it.
 *
 * One builder, so the two cannot disagree again.
 */
function pnlInputsForRange() {
  const taxProfile = KhaytTax.profileFromSettings(settings);
  // As the P&L table asks for it: jobs nobody has priced are named, not counted; an estimated cost is marked.
  const N = KhaytReportNotes, noteCtx = reportNoteCtx();
  const inView = (printLog || [])
    .filter(o => KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o) && inRange(o.date, analyticsRange, 'analytics'));
  const orders = inView
    .filter((o) => !N.unpriced(o))
    .map(o => {
      const revenue = orderNetRevenueBase(o);
      // Only what was STOCKED (lib/pnl-report.js stockShare): power, wear and
      // labour reach the P&L as the bills and fixed costs the shop records.
      // Not shipping: it is charged inside the price, and the courier is an
      // expense — as pnlByPeriod and the dashboard (kpi-rows orderCost) read it.
      const cogs = (+o.costBasis > 0 && N.estimated(o, noteCtx)
        ? KhaytPnl.stockedCost(o, { inventory, settings, noteCtx })
        : (o.parts || []).reduce((s, p) => s + partTotalCost(p), 0)
          * KhaytPnl.stockShare(o, { inventory, settings }))
          // + a product's packaging carried once on the order (inventoried; its
          // labour is not, 2026-09-28), as pnlByPeriod and kpi-rows count it.
          + KhaytOrderMoney.jobFixedCost(o, { components: false, overhead: false, labour: false });
      // `revenue` here is gross — see lib/tax.js. Its VAT counts when the
      // INVOICE's day is in range (KhaytPnl.taxPointDate: an accepted quote's
      // acceptance), which for a plain job is the same day as its revenue.
      const vat = inRange(KhaytPnl.taxPointDate(o), analyticsRange, 'analytics')
        ? KhaytTax.computeTax(revenue, taxProfile).taxTotal : 0;
      return { revenue, cogs, vat };
    })
    // Issued invoices whose tax point is in range but whose revenue is not
    // here — the job is not finished, or (an accepted quote) its own date is
    // outside the range: their VAT is owed now (the invoice is the tax point,
    // lib/pnl-report.js isTaxPoint), their revenue and cost when and where
    // the work is. `taxOnly` tells computePnl so.
    .concat((printLog || [])
      .filter(o => KhaytPnl.isTaxPoint(o) && inRange(KhaytPnl.taxPointDate(o), analyticsRange, 'analytics')
        && !(KhaytOrderStatus.isFinished(o) && inRange(o.date, analyticsRange, 'analytics')))
      .map(o => ({ taxOnly: true, revenue: 0, cogs: 0,
                   vat: KhaytTax.computeTax(orderNetRevenueBase(o), taxProfile).taxTotal }))
      .filter(r => r.vat > 0))
    // A FILED RETURN IS NOT REWRITTEN (lib/vat-periods.js): the P&L's own
    // corrections for invoices from filed periods undone after filing — the
    // filed period keeps its VAT, the reversal counts where it landed.
    .concat((typeof KhaytPnl.vatCorrections === 'function'
      ? KhaytPnl.vatCorrections(printLog || [], { settings, clients: (typeof clients !== 'undefined' ? clients : []),
          currencies: (typeof CURRENCIES !== 'undefined') ? CURRENCIES : undefined })
      : [])
      .filter(c => inRange(c.day, analyticsRange, 'analytics'))
      .map(c => ({ taxOnly: true, revenue: 0, cogs: 0, vat: c.vat })));
  const expenseRows = (expenses || [])
    .filter(e => inRange(e.date, analyticsRange, 'analytics'))
    // Date and receipt tax travel too: lib/pnl-report.js recognises a machine
    // bought that depreciation already carries by its day and price.
    .map(e => ({ amount: +e.amount || 0, category: e.category || '', date: e.date || '',
                 vatAmount: +e.vatAmount || 0 }));
  // Filament lost to failed prints — its own P&L line (lib/pnl-report.js).
  const wasteRows = (typeof wasteLog !== 'undefined' ? wasteLog : [])
    .filter(w => w && inRange(w.date, analyticsRange, 'analytics'))
    .map(w => ({ cost: +w.cost || 0 }));
  // Machines losing value over the range — the one place wear enters the P&L.
  const span = analyticsRangeSpan((printLog || []).map(o => o.date));
  // Once, for the depreciation line and for the rule that recognises a
  // machine's purchase among the expenses (lib/pnl-report.js).
  const recentMonthlyHours = (typeof machineRecentHours === 'function' ? machineRecentHours() : {});
  const dep = (typeof KhaytDepreciation !== 'undefined' && span)
    ? KhaytDepreciation.periodCharges(machines || [], printLog || [], [{ key: 'range', from: span.from, to: span.to }],
        { recentMonthlyHours })
    : {};
  const depreciation = (dep.range && dep.range.total) || 0;
  // Logged labour in the range, with its job's scope (lib/pnl-report.js
  // LABOUR): hours on a voided or not-business job are out, as the job is.
  const byId = new Map((printLog || []).filter(o => o && o.id).map(o => [String(o.id), o]));
  const labourRows = (typeof timeEntries !== 'undefined' ? timeEntries : [])
    .filter(e => e && inRange(e.date, analyticsRange, 'analytics') && KhaytPnl.labourCounts(e, byId));
  return { orders, expenses: expenseRows, waste: wasteRows, depreciation,
           labour: labourRows, fixedCosts: (settings && settings.fixedCosts) || [],
           machines: machines || [], recentMonthlyHours, notes: N.notesOf(inView, noteCtx) };
}

function exportPnlCsv() {
  const sel = $('#analyticsRange');
  let label = sel?.selectedOptions?.[0]?.textContent?.trim() || t('an.range.all') || 'All time';
  if (analyticsRange === 'custom') {
    const f = customRangeFrom.analytics || '', tt = customRangeTo.analytics || '';
    if (f || tt) label = `${f || '…'} → ${tt || '…'}`;
  }
  const { orders, expenses: exps, waste, depreciation, labour, fixedCosts, machines: kit, recentMonthlyHours, notes } = pnlInputsForRange();

  if (!orders.length && !exps.length) { toast(t('an.pnl_empty') || 'No data for this period', 'error'); return; }

  const summary = KhaytPnl.computePnl({ orders, expenses: exps, waste, depreciation, labour, fixedCosts, label,
    machines: kit, recentMonthlyHours });
  const labels = {
    title: t('pnl.title'), item: t('pnl.item'), amount: t('pnl.amount'), orders: t('an.pnl_orders'),
    revenue: t('an.revenue'), cogs: t('pnl.cogs'), gross: t('pnl.gross'), gross_margin: t('pnl.gross_margin'),
    opex: t('pnl.opex'), vat: t('an.pnl_vat'), net: t('an.pnl_net'),
    inventory: t('pnl.inventory'), waste: t('pnl.waste'), depreciation: t('pnl.depreciation'),
    labour: t('pnl.labour'), capital: t('pnl.capital'),
    estimated: t('rn.col_estimated'), yes: t('rn.yes'), no: t('rn.no'),
  };
  const csv = KhaytPnl.pnlToCsv(summary, { currency: currencySymbol(), labels, notes,
    noteLines: reportNoteLines(notes, true).map((l) => l.text.replace(/[\u2068\u2069]/g, '')) });
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
    `pnl-${localDateStr()}.csv`);
  toast(t('pnl.exported') || 'P&L exported', 'success');
}

async function exportAnalyticsReport() {
  // 1. Make sure analytics is freshly rendered
  renderAnalytics();

  // 2. Collect chart/table SVGs from DOM (already rendered)
  const chartIds = [
    'revenueChartWrap',
    'topProductsList',
    'topClientsList',
    'activityList',
    'accuracySection',
    'quoteFunnelChart',
    'monthlyTrendChart',
    'machineRevenueChart',
    'profitMarginChart',
    'wasteTrendChart',
    'cycleTimeChart',
    'cashFlowChart',
    'expenseCategoryChart',
    'leadTimeTable',
    'npsTrendChart',
    'clientLtvTable',
    'machineDowntimeChart',
    'maintenanceCostChart',
    'materialUsageChart',
    'filamentPerfSection',
    'printerUtilSection',
    'pnlSection',
    'productProfitSection',
    'slaSection',
    'machinePLSection',
    'throughputHeatmapSection',
    'clientRetentionSection',
    'costTrendsSection',
    'operatorAnalyticsSection',
    'agedReceivablesSection',
    'surveyAnalyticsSection',
    'newVsReturningSection',
  ];

  const sections = chartIds.map(id => {
    const el = document.getElementById(id);
    let inner = el?.innerHTML?.trim();
    if (!inner) return '';
    // Strip <script> blocks to prevent XSS when content is written via document.write()
    inner = inner.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<script[^>]*/gi, '');
    return `<div class="report-section">${inner}</div>`;
  }).filter(Boolean).join('\n');

  // 3. KPI summary
  const pl = printLog || [];
  const finished = pl.filter(o => KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o));
  const N = KhaytReportNotes, noteCtx = reportNoteCtx();
  const reportNotes = N.notesOf(finished, noteCtx);
  const completedOrders = finished.filter((o) => !N.unpriced(o));
  // The line below already knew both spellings and the one above did not, so
  // one report disagreed with itself about how many jobs made its own revenue.
  // The jobs that make the revenue are the ones counted above — "Not
  // business" jobs included here made the total disagree with the count.
  const totalRev = completedOrders.reduce((s, o) => s + orderNetRevenueBase(o), 0);
  const totalOrders = pl.length;
  // BLENDED across jobs, as the P&L rule does (lib/pnl-report.js): each job's
  // price net of credit notes and its `costBasis` — both in the JOB's currency
  // — converted to the shop's at the job's own rate, then summed. A mean of
  // per-job percentages let one tiny job swing the figure.
  const avgMargin = (() => {
    const withMargin = completedOrders.filter(o => o.costBasis > 0 && +o.price > 0);
    if (!withMargin.length) return null;
    const toBase = (v, o) => (typeof orderToBase === 'function' ? orderToBase(v, o) : v);
    let rev = 0, cost = 0;
    for (const o of withMargin) {
      const net = Math.max(0, (+o.price || 0) - orderCreditedRaw(o));
      if (net <= 0) continue;
      // The price converts at the job's rate; costBasis is the SHOP's figure
      // already (the parts' baseCost), so it does not (money review, Nov 19).
      rev += toBase(net, o); cost += N.estimated(o, noteCtx) ? o.parts.reduce((sum, p) => sum + partTotalCost(N.costed(p, noteCtx)), 0) : +o.costBasis;
      // + a product's labour and packaging carried once (0 on every older job),
      // the shop's figures too, so unconverted like costBasis.
      cost += KhaytOrderMoney.jobFixedCost(o, { components: false, overhead: false });
    }
    return rev > 0 ? (rev - cost) / rev * 100 : null;
  })();
  const matCount = {};
  pl.forEach(o => { if (o.material) { const m = shownMaterial(o.material); matCount[m] = (matCount[m] || 0) + 1; } });
  const topMat = Object.entries(matCount).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';

  const s = settings || {};
  const shopName = escapeHtml(s.bizName || s.bizEn || s.shopName || 'Khayt');
  const accentColor = safeCssColor(s.invoiceAccentColor || s.invAccentColor, '#5b9cf0');
  const rangeLabel = escapeHtml(t('an.range.' + analyticsRange) || analyticsRange);
  const reportDate = new Date().toLocaleDateString(localeTag());

  const safeLogo = typeof safeBizLogo === 'function' ? safeBizLogo() : '';

  // 4. Build HTML
  const html = `<!DOCTYPE html>
<html dir="${document.documentElement.dir || 'ltr'}" lang="${document.documentElement.lang || 'en'}">
<head>
<meta charset="UTF-8">
<title>${shopName} — ${escapeHtml(t('an.report_title') || 'Analytics Report')}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:-apple-system,'Segoe UI',sans-serif; font-size:11pt; color:#111; background:#fff; padding:15mm 20mm; }
  .report-header { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:10mm; border-bottom:2.5px solid ${accentColor}; padding-bottom:6mm; }
  .shop-name { font-size:20pt; font-weight:800; color:${accentColor}; }
  .report-meta { text-align:end; font-size:9.5pt; color:#666; line-height:1.7; }
  .report-title { font-size:14pt; font-weight:700; color:#111; margin-bottom:1mm; }
  .kpi-row { display:grid; grid-template-columns:repeat(4,1fr); gap:8px; margin-bottom:10mm; }
  .kpi-card { background:#f8fafc; border:1px solid #e5e7eb; border-radius:var(--r-sm, 8px); padding:10px 14px; }
  .kpi-label { font-size:8.5pt; color:#888; text-transform:uppercase; letter-spacing:.4pt; }
  .kpi-value { font-size:16pt; font-weight:700; color:${accentColor}; margin-top:2px; }
  .report-section { margin-bottom:8mm; page-break-inside:avoid; }
  h4 { font-size:11pt; font-weight:700; color:#444; margin:6mm 0 3mm; }
  table { width:100%; border-collapse:collapse; font-size:9.5pt; }
  th { background:${accentColor}; color:#fff; padding:5px 8px; text-align:start; font-size:8.5pt; }
  td { padding:5px 8px; border-bottom:0.3mm solid #e5e7eb; }
  tr:nth-child(even) td { background:#f9fafb; }
  svg text { font-family:-apple-system,'Segoe UI',sans-serif !important; }
  ul { list-style:none; padding:0; }
  li { padding:4px 0; border-bottom:0.3mm solid #f0f0f0; font-size:10pt; }
  @media print {
    body { padding:10mm 15mm; }
    .report-section { page-break-inside:avoid; }
  }
  .logo-img { max-height:50px; max-width:120px; object-fit:contain; }
</style>
</head>
<body>
  <div class="report-header">
    <div>
      ${safeLogo ? `<img src="${safeLogo}" class="logo-img" alt="logo" style="margin-bottom:4px;display:block;">` : ''}
      <div class="shop-name">${shopName}</div>
    </div>
    <div class="report-meta">
      <div class="report-title">${escapeHtml(t('an.report_title') || 'Analytics Report')}</div>
      <div>${escapeHtml(t('an.period') || 'Period')}: <strong>${rangeLabel}</strong></div>
      <div>${escapeHtml(t('an.generated') || 'Generated')}: ${reportDate}</div>
    </div>
  </div>

  <div class="kpi-row">
    <div class="kpi-card">
      <div class="kpi-label">${escapeHtml(t('an.total_revenue') || 'Total Revenue')}</div>
      <div class="kpi-value">${escapeHtml(fmtPrice(totalRev))}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">${escapeHtml(t('an.total_orders') || 'Total Orders')}</div>
      <div class="kpi-value">${totalOrders}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">${escapeHtml(t('an.avg_margin') || 'Avg Margin')}</div>
      <div class="kpi-value">${avgMargin !== null ? approxHtml(avgMargin.toFixed(1) + '%', reportNotes.estimated > 0) : '—'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">${escapeHtml(t('an.top_material') || 'Top Material')}</div>
      <div class="kpi-value" style="font-size:13pt;">${escapeHtml(topMat)}</div>
    </div>
  </div>
  ${reportNotesHtml(reportNotes)}

  ${sections}

  <div style="margin-top:12mm;padding-top:4mm;border-top:0.5px solid #ddd;font-size:8pt;color:#aaa;text-align:center;">
    ${shopName} · ${escapeHtml(t('an.report_footer') || 'Generated by Khayt')} · ${reportDate}
  </div>
</body>
</html>`;

  // 5. Open and print
  const win = window.open('', '_blank', 'width=1000,height=760,toolbar=0,menubar=0,scrollbars=1');
  if (win) {
    win.document.open();
    win.document.write(sanitizePrintHtml(html));
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 600);
  } else if (window.hubAPI?.saveHtml) {
    const fname = `analytics-report-${localDateStr()}.html`;
    const saved = await window.hubAPI.saveHtml(html, fname);
    if (saved?.path) { window.hubAPI?.openPath?.(saved.path); return; }
    if (typeof saved === 'string') { window.hubAPI?.openPath?.(saved); return; }
  }
}

function renderThroughputHeatmap() {
  const el = $('#throughputHeatmapSection');
  if (!el) return;

  // `lib/throughput.js`. It filtered on `completed` alone, so work that had
  // reached a customer was not in the picture of when the shop is busy.
  const wh = KhaytWorkingWeek.workingHours(settings);
  const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const flow = KhaytThroughput.throughput({
    orders: printLog || [],
    openDays: DAY_KEYS.map((k) => (wh[k] || 0) > 0),
  }, { inWindow: (o) => inRange(o.date, analyticsRange, 'analytics') });

  if (!flow.totals.enough) {
    el.innerHTML = `<p style="color:var(--text-muted); font-size:var(--fs-body, 13px);">${escapeHtml(t('an.heatmap_no_data'))}</p>`;
    return;
  }

  const matrix = flow.matrix;
  const maxVal = Math.max(1, flow.totals.peak);
  // 2023-01-01 was a Sunday, so index 0 lines up with getDay() === 0.
  const dayFmt = new Intl.DateTimeFormat(localeTag(), { weekday: 'short' });
  const DAY_NAMES = Array.from({ length: 7 }, (_, i) => dayFmt.format(new Date(Date.UTC(2023, 0, i + 1))));
  const SHOWN_HOURS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22];

  const headerRow = `<tr>
    <th style="padding:2px 6px;">${escapeHtml(t('an.heatmap_day'))}</th>
    ${Array.from({ length: 24 }, (_, h) => `<th class="heatmap-cell" style="background:none; border:none; width:28px; height:28px;">${SHOWN_HOURS.includes(h) ? h : ''}</th>`).join('')}
  </tr>`;

  const bodyRows = matrix.map((row, dow) => {
    const cells = row.map((count, h) => {
      const intensity = count / maxVal;
      return `<td class="heatmap-cell" style="--hm-intensity:${intensity.toFixed(2)};" title="${DAY_NAMES[dow]} ${h}:00 — ${count} order(s)">${count > 0 ? count : ''}</td>`;
    }).join('');
    return `<tr><th style="font-size:var(--fs-eyebrow, 11px); padding:2px 6px; text-align:start;">${escapeHtml(DAY_NAMES[dow])}</th>${cells}</tr>`;
  }).join('');

  el.innerHTML = `
    <div style="overflow-x:auto;">
      <table class="heatmap-table">
        <thead>${headerRow}</thead>
        <tbody>${bodyRows}</tbody>
      </table>
    </div>
    <div class="heatmap-legend">
      <span>0</span>
      <div class="heatmap-legend-bar"></div>
      <span>${maxVal}</span>
    </div>`;
}

function computeCapacityForecast() {
  // `lib/capacity.js`, not the arithmetic that used to be here.
  //
  // The clamp is gone, and that is the point: `pct` was `Math.min(100, …)`, so
  // a machine booked three weeks over read as exactly full — identical to one
  // with nothing left and nothing waiting. "Full" means take no more today;
  // "300%" means the shop is three weeks behind. It also counted voided orders
  // and dropped every machine with no target, so a queue could grow behind a
  // panel reading 40%.
  const report = KhaytCapacity.capacity({
    machines: machines || [], orders: printLog || [], days: 7,
    unassigned: t('dash.unassigned'),
  });
  const rows = report.rows
    .filter((r) => r.hoursPerDay > 0)
    .map((r) => ({
      machineName: r.name, color: r.color,
      bookedHours: r.bookedHours, availableHours: r.availableHours,
      // Rounded but NOT capped — a caller drawing a bar must clamp the WIDTH,
      // never the number it prints beside it.
      pct: Math.round(r.loadPct),
      overbooked: r.overbooked, daysToClear: r.daysToClear,
    }));
  return {
    rows,
    totalBooked: report.totals.bookedHours,
    totalAvail: report.totals.availableHours,
    totalPct: report.totals.loadPct == null ? 0 : Math.round(report.totals.loadPct),
    untargeted: report.totals.untargeted,
  };
}

function renderCapacityGauge() {
  const el = $('#capacityGaugeSection');
  if (!el) return;
  const { rows, totalPct } = computeCapacityForecast();
  if (rows.length === 0) {
    el.innerHTML = `<div class="dash-section" style="margin-bottom:14px;">
      <h3 class="dash-section-head">${escapeHtml(t('dash.capacity_title'))}</h3>
      <p style="color:var(--text-muted); font-size:var(--fs-meta, 12.5px);">${escapeHtml(t('dash.capacity_no_targets'))}</p>
    </div>`;
    return;
  }
  const gaugeRows = rows.map(r => {
    const col = r.pct >= 90 ? 'var(--danger)' : r.pct >= 70 ? 'var(--warning)' : 'var(--success)';
    return `<div style="margin-bottom:8px;">
      <div style="display:flex; justify-content:space-between; font-size:var(--fs-meta, 12px); margin-bottom:3px;">
        <span style="display:flex; align-items:center; gap:6px;">
          <span style="width:8px;height:8px;border-radius:50%;background:${safeCssColor(r.color)};display:inline-block;"></span>
          ${escapeHtml(r.machineName)}
        </span>
        <span style="color:var(--text-muted);">${r.bookedHours.toFixed(1)}h / ${r.availableHours.toFixed(1)}h (${r.pct}%)</span>
      </div>
      <div style="background:var(--surface-2); border-radius:3px; height:6px; overflow:hidden;">
        <div style="width:${Math.min(100, r.pct)}%; height:100%; background:${col}; transition:width 0.3s;"></div>
      </div>
    </div>`;
  }).join('');
  el.innerHTML = `<div class="dash-section" style="margin-bottom:14px;">
    <h3 class="dash-section-head">${escapeHtml(t('dash.capacity_title'))} <span style="font-size:var(--fs-eyebrow, 11px);font-weight:400;color:var(--text-muted);">${escapeHtml(t('dash.capacity_booked', { pct: totalPct }))}</span></h3>
    ${gaugeRows}
  </div>`;
}

function renderAgedReceivables() {
  const el = $('#agedReceivablesSection');
  if (!el) return;

  // The ageing is lib/receivables.js's — which orders count, how an instalment
  // plan is aged by each payment's own due date, and what is owed in the shop's
  // own currency. It was all inline here, so the Mac app could show what a shop
  // was owed in total and not who, or since when, which is the half it acts on.
  const Rec = (typeof globalThis !== 'undefined' && globalThis.KhaytReceivables)
    || require('../lib/receivables.js');
  const aged = Rec.aged(printLog, { settings, clients, currencies: CURRENCIES, now: new Date() });
  // Owed BACK: money paid after a void, not yet refunded (lib/order-payment.js owedBackOf; Figma 220:151).
  const OP = globalThis.KhaytOrderPayment;
  const backRows = OP && OP.owedBackOf ? printLog.filter((o) => o && (OP.owedBackOf(o, printLog, { settings, clients }) > 0 || OP.carryExcessOf(o, printLog, { settings, clients }) > 0)) : [];
  const backHtml = backRows.length ? `<div class="aged-owed-back" style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;font-size:var(--fs-body, 13px);color:var(--danger);font-weight:600;">
        <span>${escapeHtml(t('an.owed_back'))}</span>
        <span>${fmtPrice(backRows.reduce((s, o) => s + KhaytOrderMoney.orderToBase(OP.owedBackOf(o, printLog, { settings, clients }), o, { settings, clients }), 0))}</span></div>
      ${backRows.map((o) => `<div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-top:3px;">${escapeHtml(jobRef(o))} · ${escapeHtml(o.project || '—')} · ${escapeHtml(fmtMoneyIn ? fmtMoneyIn(OP.owedBackOf(o, printLog, { settings, clients }), o.currency || settings.currency) : String(OP.owedBackOf(o, printLog, { settings, clients })))} · ${escapeHtml(String((o.paidAfterVoid && o.paidAfterVoid.at) || ''))}</div>`).join('')}
    </div>` : '';
  if (aged.rows.length === 0) {
    el.innerHTML = `${backHtml}<p style="color:var(--success);margin:0;">${escapeHtml(t('an.aged_none'))}</p>`;
    return;
  }
  // The screen's own labels keep their en dash; the module's are ASCII because
  // they cross a JSON bridge into the Mac app.
  const LABEL = { '0-30': '0–30', '31-60': '31–60', '61-90': '61–90', '90+': '90+' };
  const buckets = {};
  for (const b of aged.buckets) buckets[LABEL[b.label]] = aged.rows.filter(r => r.bucket === b.label);
  const totalOwed = aged.total;
  /* Payment terms (lib/payment-terms.js): a row ages from its DUE date, so a
   * customer on net 30 invoiced last week is owed but not late. The module
   * says which with `overdue` and `due`; this screen used to show such a row
   * as "0 days" in the 0–30 bucket, which reads as just-overdue. It now says
   * "Not yet due", and the total is split into what is late and what is not. */
  // Paid or reserved at the store and not answered yet (`waits`): never overdue, said in the store's words.
  const notYetDue = aged.rows.filter(r => r.overdue === false && !r.waits).reduce((s, r) => s + r.owed, 0);
  const atStore = ['pay.store_unknown', 'pay.store_reserved'].map(k => [k, aged.rows.filter(r => r.waits === k).reduce((s, r) => s + r.owed, 0)]).filter(([, n]) => n > 0);
  const overdueOwed = aged.rows.filter(r => r.overdue !== false).reduce((s, r) => s + r.owed, 0);

  // Ageing in the shared status palette: young debt is waiting (steel), a
  // month or two is a warning (amber), past 60 days is late (red). Green was
  // never right here — nothing owed is "done".
  const bucketTone = { '0–30': 'wait', '31–60': 'move', '61–90': 'late', '90+': 'late' };

  let html = `${backHtml}
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
      ${Object.entries(buckets).map(([label, items]) => {
        const total = items.reduce((s, i) => s + i.owed, 0);
        return `<div style="flex:1;min-width:120px;padding:12px 16px;background:var(--bg-elev);border-radius:var(--radius);border-inline-start:3px solid var(--st-${bucketTone[label]}-dot);">
          <div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);">${escapeHtml(t('an.aged_bucket_days', { label }))}</div>
          <div style="font-size:var(--fs-head, 16px);font-weight:700;margin-top:4px;">${fmtPrice(total)}</div>
          <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-dim);">${escapeHtml(t('an.aged_orders_n', { n: items.length }))}</div>
        </div>`;
      }).join('')}
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <div>
        <strong style="font-size:var(--fs-body, 14px);">${escapeHtml(t('an.aged_total_outstanding'))} <span class="aged-total">${fmtPrice(totalOwed)}</span></strong>
        ${notYetDue > 0 || atStore.length ? `<div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-top:2px;">${escapeHtml(t('an.aged_overdue'))} <span class="aged-overdue${overdueOwed > 0 ? ' is-late' : ''}">${fmtPrice(overdueOwed)}</span>${notYetDue > 0 ? ` · ${escapeHtml(t('an.aged_not_yet_due'))} ${fmtPrice(notYetDue)}` : ''}${atStore.map(([k, n]) => ` · ${escapeHtml(t(k))}: ${fmtPrice(n)}`).join('')}</div>` : ''}
      </div>
      <button class="btn small ghost" id="btnExportAgedCsv">⬇ ${escapeHtml(t('exp.export_csv'))}</button>
    </div>`;

  Object.entries(buckets).forEach(([label, items]) => {
    if (items.length === 0) return;
    html += `<div style="margin-bottom:12px;">
      <div style="font-size:var(--fs-meta, 12px);font-weight:600;color:var(--st-${bucketTone[label]}-ink);margin-bottom:6px;padding:4px 8px;background:var(--st-${bucketTone[label]}-bg);border-radius:var(--r-sm, 4px);">${escapeHtml(t('an.aged_bucket_days', { label }))} — ${escapeHtml(t('an.aged_orders_n', { n: items.length }))}</div>
      <table style="width:100%;border-collapse:collapse;font-size:var(--fs-meta, 12.5px);">
        <thead><tr style="color:var(--text-dim);">
          <th style="text-align:start;padding:4px 6px;">${escapeHtml(t('an.aged_col_order'))}</th>
          <th style="text-align:start;padding:4px 6px;">${escapeHtml(t('an.aged_col_project'))}</th>
          <th style="text-align:start;padding:4px 6px;">${escapeHtml(t('an.aged_col_client'))}</th>
          <th style="text-align:end;padding:4px 6px;">${escapeHtml(t('an.aged_col_owed'))}</th>
          <th style="text-align:end;padding:4px 6px;">${escapeHtml(t('an.aged_col_due'))}</th>
          <th style="text-align:end;padding:4px 6px;">${escapeHtml(t('an.aged_col_days'))}</th>
        </tr></thead>
        <tbody>${items.map(i => `<tr style="border-top:1px solid var(--border);">
          <td style="padding:5px 6px;color:var(--text-muted);font-family:var(--font-num);">${escapeHtml(jobRef(i.id))}</td>
          <td style="padding:5px 6px;">${escapeHtml(i.project||'—')}</td>
          <td style="padding:5px 6px;">${escapeHtml(i.client||'—')}</td>
          <td style="padding:5px 6px;text-align:end;font-weight:600;">${fmtPrice(i.owed)}</td>
          <td style="padding:5px 6px;text-align:end;color:var(--text-muted);font-family:var(--font-num);">${escapeHtml(i.due || '—')}</td>
          <td class="aged-days ${i.overdue === false || !(i.days > 0) ? 'is-wait' : 'is-late'}" style="padding:5px 6px;text-align:end;">${i.waits ? escapeHtml(t(i.waits) + (i.since ? ' · ' + t('ce.wab_since', { day: localDateStr(new Date(i.since)) }) : '')) : i.overdue === false ? escapeHtml(t('an.aged_not_yet_due')) : i.days}</td>
        </tr>`).join('')}</tbody>
      </table></div>`;
  });
  el.innerHTML = html;

  el.querySelector('#btnExportAgedCsv')?.addEventListener('click', () => {
    const rows = [['Order ID','Project','Client','Owed','Due Date','Days Overdue','Overdue','Bucket']];
    Object.entries(buckets).forEach(([label, items]) => {
      items.forEach(i => rows.push([i.id, i.project||'', i.client||'', i.owed.toFixed(2), i.due || '', i.days,
        i.overdue === false ? 'no' : 'yes', label]));
    });
    downloadBlob(new Blob([rows.map(r => r.map(csvEsc).join(',')).join('\n')], { type: 'text/csv' }), 'aged-receivables.csv');
  });
}

function renderSurveyAnalytics() {
  const el = $('#surveyAnalyticsSection');
  if (!el) return;
  // `lib/rating-trend.js summary` — the Mac draws the same card from it.
  const S = KhaytRatingTrend.summary(printLog);
  if (S.responses === 0) {
    el.innerHTML = `<p style="color:var(--text-muted);">${escapeHtml(t('an.no_survey_yet'))}</p>`;
    return;
  }
  const avg = S.average;
  const nps = S.nps;

  el.innerHTML = `
    <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:16px;">
      <div style="text-align:center;padding:12px 20px;background:var(--bg-elev);border-radius:var(--radius);">
        <div style="font-size:var(--fs-title, 28px);font-weight:700;color:var(--primary);">${avg.toFixed(1)}</div>
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">Avg Rating</div>
      </div>
      <div style="text-align:center;padding:12px 20px;background:var(--bg-elev);border-radius:var(--radius);">
        <div style="font-size:var(--fs-title, 28px);font-weight:700;color:${nps >= 50 ? 'var(--success)' : nps >= 0 ? 'var(--warning)' : 'var(--danger)'};">${nps >= 0 ? '+' : ''}${nps}</div>
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">NPS Score</div>
      </div>
      <div style="text-align:center;padding:12px 20px;background:var(--bg-elev);border-radius:var(--radius);">
        <div style="font-size:var(--fs-title, 28px);font-weight:700;">${S.responses}</div>
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">Responses</div>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:4px;">
      ${S.spread.map(({ stars: r, count: n, pct }) => {
        return `<div style="display:flex;align-items:center;gap:8px;font-size:var(--fs-meta, 12.5px);">
          <span style="width:30px;text-align:end;white-space:nowrap;" aria-label="${r}">${r} ${_anIco('star', 12)}</span>
          <div style="flex:1;background:var(--bg);border-radius:var(--r-sm, 4px);height:14px;overflow:hidden;">
            <div style="height:100%;width:${pct}%;background:var(--primary);border-radius:var(--r-sm, 4px);transition:width .4s;"></div>
          </div>
          <span style="width:36px;color:var(--text-muted);">${pct}%</span>
          <span style="color:var(--text-dim);">(${n})</span>
        </div>`;
      }).join('')}
    </div>`;
}

/* ============================================================
   Round 12 — Feature 4: Break-Even & Overhead Allocation
   ============================================================ */
function computeBreakEven() {
  // `lib/break-even.js`, not the arithmetic that used to be here.
  //
  // THE FIGURE MOVES, UPWARD, AND THAT IS THE POINT. This costed a job by
  // looking up each part's spool and pricing its grams, and SKIPPED any part
  // with no `filamentId` — so an unlinked part cost nothing, the margin came
  // out too high, and the break-even target came out too LOW. A shop was told
  // it needed to bill less than it does, on a figure whose whole job is to be
  // a floor.
  //
  // `partTotalCost` is what the quote and the machine P&L already use: resin,
  // blended multicolour, per-unit cost and quantity, one opinion.
  // BEFORE the book is touched, as this has always done. `null` is this
  // function's way of saying "no fixed costs are set", every caller reads it
  // that way, and reaching past it to filter the whole print log first would
  // be work done to produce an answer that is thrown away.
  const fixed = settings.fixedCosts || [];
  if (fixed.reduce((s, c) => s + (+(c && c.amount) || 0), 0) === 0) return null;

  const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 90);
  const r = KhaytBreakEven.breakEven({
    fixedCosts: fixed,
    completed: printLog.filter(o => KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o)),
    since: localDateStr(cutoff),
    month: localMonthStr(new Date()),
    noteCtx: reportNoteCtx(),
  }, { revenueOf: orderEarnedBase, partCostOf: partTotalCost });
  // The callers below have always read `null` as "no fixed costs at all".
  return r.totalFixed === 0 ? null : {
    totalFixed: r.totalFixed,
    breakEvenRevenue: r.breakEvenRevenue,
    avgMarginPct: r.marginPct,
    avgRevPerOrder: r.avgRevenuePerJob,
    notes: r.notes,
  };
}

function renderBreakEvenCard() {
  const el = $('#breakEvenSection');
  if (!el) return;
  const fixedCosts = settings.fixedCosts || [];
  const be = computeBreakEven();

  const today = new Date();
  const thisMonthStr = localMonthStr(today);
  const monthRev = printLog
    .filter(o => KhaytOrderStatus.isFinished(o) && !o.voidedAt && _countsForBusiness(o) && (o.date || '').startsWith(thisMonthStr))
    .reduce((s, o) => s + orderNetRevenueBase(o), 0);

  if (fixedCosts.length === 0) {
    el.innerHTML = `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('an.be_none'))} <a href="#" id="goToBreakEvenSettings" style="color:var(--primary);">${escapeHtml(t('nav.settings'))}</a></p>`;
    el.querySelector('#goToBreakEvenSettings')?.addEventListener('click', e => {
      e.preventDefault();
      document.querySelector('[data-tab="settings-tab"]')?.click();
    });
    return;
  }

  const progress = be?.breakEvenRevenue ? Math.min(100, (monthRev / be.breakEvenRevenue) * 100) : 0;
  const surplus  = be?.breakEvenRevenue ? monthRev - be.breakEvenRevenue : null;
  const est = !!(be?.notes && be.notes.estimated > 0);

  el.innerHTML = `
    <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:16px;">
      <div style="flex:1;min-width:140px;padding:12px 16px;background:var(--bg-elev);border-radius:var(--radius);">
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('an.be_fixed'))}</div>
        <div style="font-size:var(--fs-figure, 18px);font-weight:700;color:var(--danger);">${fmtPrice(be?.totalFixed || 0)}</div>
      </div>
      ${be?.breakEvenRevenue ? `
      <div style="flex:1;min-width:140px;padding:12px 16px;background:var(--bg-elev);border-radius:var(--radius);">
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('an.be_target'))}</div>
        <div style="font-size:var(--fs-figure, 18px);font-weight:700;color:var(--warning);">${approxHtml(fmtPrice(be.breakEvenRevenue), est)}</div>
      </div>
      <div style="flex:1;min-width:140px;padding:12px 16px;background:var(--bg-elev);border-radius:var(--radius);border-inline-start:3px solid ${surplus >= 0 ? 'var(--success)' : 'var(--danger)'};">
        <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t(surplus >= 0 ? 'an.be_above' : 'an.be_below'))}</div>
        <div style="font-size:var(--fs-figure, 18px);font-weight:700;color:${surplus >= 0 ? 'var(--success)' : 'var(--danger)'};">${approxHtml(fmtPrice(Math.abs(surplus || 0)), est)}</div>
      </div>` : ''}
    </div>
    ${be?.breakEvenRevenue ? `
    <div style="margin-bottom:16px;">
      <div style="display:flex;justify-content:space-between;font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-bottom:4px;">
        <span>${escapeHtml(t('an.be_billed'))}: ${fmtPrice(monthRev)}</span>
        <span>${escapeHtml(t('an.be_target'))}: ${approxHtml(fmtPrice(be.breakEvenRevenue), est)}</span>
      </div>
      <div style="background:var(--bg);border-radius:var(--r-sm, 6px);height:10px;overflow:hidden;">
        <div style="height:100%;width:${progress}%;background:${progress >= 100 ? 'var(--success)' : 'var(--primary)'};border-radius:var(--r-sm, 6px);transition:width .5s;"></div>
      </div>
    </div>` : '<p style="color:var(--text-muted);font-size:var(--fs-meta, 12.5px);margin-bottom:12px;">' + escapeHtml(t('an.be_no_history')) + '</p>'}
    ${be?.notes ? reportNotesHtml(be.notes) + '<div style="height:10px;"></div>' : ''}
    <table style="width:100%;border-collapse:collapse;font-size:var(--fs-meta, 12.5px);">
      <thead><tr style="color:var(--text-dim);">
        <th style="text-align:start;padding:4px 6px;">${escapeHtml(t('an.be_fixed'))}</th>
        <th style="text-align:end;padding:4px 6px;">${escapeHtml(t('common.amount'))}</th>
        <th style="padding:4px 6px;"></th>
      </tr></thead>
      <tbody>
        ${fixedCosts.map((c, i) => `<tr style="border-top:1px solid var(--border);">
          <td style="padding:6px;">${escapeHtml(c.name)}</td>
          <td style="padding:6px;text-align:end;color:var(--danger);">${fmtPrice(c.amount)}</td>
          <td style="padding:6px;"><button class="btn danger small" data-del-cost="${i}" aria-label="${escapeHtml(t('common.delete'))}" title="${escapeHtml(t('common.delete'))}">✕</button></td>
        </tr>`).join('')}
      </tbody>
    </table>`;

  el.querySelectorAll('[data-del-cost]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const ok = await confirmModal(t('common.delete') + '?', { danger: true });
      if (!ok) return;
      settings.fixedCosts.splice(parseInt(btn.dataset.delCost), 1);
      saveAll();
      renderBreakEvenCard();
    });
  });
}
  const api = {
    renderSimpleReports,
    renderAnalytics,
    exportAnalyticsReport,
    exportPnlCsv,
    openExecutiveSummary,
    openReportBuilder,
    renderClientRetention,
    renderCostTrends,
    renderOperatorAnalytics,
    renderTimeAnalytics,
    renderThroughputHeatmap,
    computeCapacityForecast,
    // Exported so a test can hold it to the P&L table it must agree with.
    computeHandoffMachineRows,
    renderCapacityGauge,
    renderAgedReceivables,
    renderSurveyAnalytics,
    computeBreakEven,
    renderBreakEvenCard,
    renderClientSourceChart,
    renderQuoteFunnelChart,
    renderMonthlyTrendChart,
    renderMachineRevenueChart,
    renderProfitMarginChart,
    renderWasteTrendChart,
    renderCycleTimeChart,
    renderCashFlowChart,
    renderExpenseCategoryChart,
    renderLeadTimeChart,
    renderNpsTrendChart,
    renderClientLtvTable,
    renderMachineDowntimeChart,
    renderMaintenanceCostChart,
    renderMachineAccuracy,
    renderNewVsReturning,
    renderPrinterUtilizationChart,
    renderPnLSection,
    renderProductProfitability,
    renderBestUseOfPrinter,
    renderMachineReliability,
    renderSLASection,
    renderMachinePL,
    renderLocationPL,
    renderSupplierPriceHistory,
    renderRevenueChart,
  };

  Object.assign(global, api);
  global.KhaytAnalytics = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
