/**
 * Workbench theme — custom screen renderers wired to REAL app data.
 *
 * Mirrors the theme screen-hook pattern (window.KhaytWorkbench.renderDashboard):
 * the shared `render*` functions delegate here when the Workbench theme is active,
 * and this module emits the `design/proto-a-workbench.html` markup populated from
 * the same globals the legacy dashboard reads (printLog, machines,
 * machineStatusCache, inventory, settings, quote-followup selector, etc.).
 *
 * Visual contract: markup/classes mirror the prototype's Dashboard screen. The
 * matching CSS lives in `renderer/themes/workbench/screens.css`. All colors come
 * from the `--wb-*` / `--ink-*` / `--line` / `--accent` tokens in tokens.css so
 * light-default + dark + accent swaps all work without changes here.
 */
(function (global) {
  /**
   * How many polls in a row a printer must miss before the fleet panel calls it
   * offline. The poller runs every 30s, so 2 gives a machine up to a minute to
   * come back — comfortably longer than a CORE One's 20-30s reconnect — before
   * it turns red. Below this it shows the last known reading as "reconnecting".
   */
  const OFFLINE_AFTER_MISSED_POLLS = 2;

  function isOn() {
    return typeof document !== 'undefined'
      && document.body.classList.contains('khayt-workbench');
  }

  // Translate with graceful English fallback (follows language switches).
  function tr(key, fallback) {
    const s = (typeof t === 'function') ? t(key) : null;
    return (s && s !== key) ? s : fallback;
  }

  // Map a token name (e.g. var(--wb-blue)) to its companion soft-bg token for tinting.
  const CHIP = {
    blue: { fg: 'var(--wb-blue)', bg: 'var(--wb-blue-bg)' },
    green: { fg: 'var(--wb-green)', bg: 'var(--wb-green-bg)' },
    red: { fg: 'var(--wb-red)', bg: 'var(--wb-red-bg)' },
    amber: { fg: 'var(--wb-amber)', bg: 'var(--wb-amber-bg)' },
    purple: { fg: 'var(--wb-purple)', bg: 'var(--wb-purple-bg)' },
    teal: { fg: 'var(--wb-teal)', bg: 'var(--wb-teal-bg)' },
    gray: { fg: 'var(--ink-2)', bg: 'rgba(120,130,150,.14)' },
    // Only the Khayt theme defines --wb-steel; elsewhere it falls back to gray.
    steel: { fg: 'var(--wb-steel, var(--ink-2))', bg: 'var(--wb-steel-bg, rgba(120,130,150,.14))' },
    // Job status chips: the shared status palette (styles.css --st-*), the
    // same in every theme. fg is the readable ink, dot the marker.
    'st-wait': { fg: 'var(--st-wait-ink)', bg: 'var(--st-wait-bg)', dot: 'var(--st-wait-dot)' },
    'st-move': { fg: 'var(--st-move-ink)', bg: 'var(--st-move-bg)', dot: 'var(--st-move-dot)' },
    'st-done': { fg: 'var(--st-done-ink)', bg: 'var(--st-done-bg)', dot: 'var(--st-done-dot)' },
    'st-late': { fg: 'var(--st-late-ink)', bg: 'var(--st-late-bg)', dot: 'var(--st-late-dot)' },
  };

  function chip(cls, label) {
    const c = CHIP[cls] || CHIP.gray;
    return `<span class="wb-chip" style="color:${c.fg};background:${c.bg}">`
      + `<span class="wb-cd" style="background:${c.dot || c.fg}"></span>${escapeHtml(label)}</span>`;
  }

  // Top-level `let clients` lives in the shared global lexical scope, not on
  // window — reach it via the bare identifier (guarded for safety).
  function findClient(id) {
    if (!id || typeof clients === 'undefined' || !Array.isArray(clients)) return null;
    return clients.find((c) => c.id === id) || null;
  }

  // A queue status's chip: the shared status palette (steel waiting, amber
  // printing, green done, red late), the same in every theme and on the Mac
  // and iPhone. Themes used to bucket statuses into their own colours, so
  // Printing was blue here, green in Khayt and amber elsewhere.
  function statusChipClass(status) {
    const tone = (typeof statusToneOf === 'function') ? statusToneOf(status) : 'wait';
    return 'st-' + tone;
  }

  /* =========================================================
     Today (C3, Figma 299:151 frames D–F; approved by Turki, Dec 14)

     The one layout every app shows: the greeting and Needs attention first;
     then two weighted cards, Money (owed, how many jobs are past their payment
     date, Chase) and Machines (each running job's progress and end time); then
     Today's work beside Due this week. Low filament shows only inside Needs
     attention, and net income is not on Today.

     No money or queue rule is decided here. "Past its payment date" is
     lib/receivables.js `aged()` (the rule held to overdue-invoices-vectors.json),
     a late job is lib/attention.js, and a machine's state is its machineState.
     ========================================================= */

  /** A count word: `key_<plural form>` when the language has one, else `key`. */
  function counted(key, n, vars) {
    const all = Object.assign({ n }, vars || {});
    let form = 'other';
    try {
      form = new Intl.PluralRules(localeTag()).select(n);
    } catch (e) { form = n === 1 ? 'one' : 'other'; }
    const formKey = `${key}_${form}`;
    const s = (typeof t === 'function') ? t(formKey, all) : null;
    if (s && s !== formKey) return s;
    return (typeof t === 'function') ? t(key, all) : key;
  }

  function greeting(hour) {
    if (hour < 12) return tr('dash.today_morning', 'Good morning.');
    if (hour < 18) return tr('dash.today_afternoon', 'Good afternoon.');
    return tr('dash.today_evening', 'Good evening.');
  }

  function may(area, action) {
    return typeof operatorCan !== 'function' || operatorCan(area, action);
  }

  function hasPhone(order) {
    const c = findClient(order && order.clientId);
    return !!(c && String(c.phone || '').trim());
  }

  /** One row of Needs attention: a dot, what it is, a line under it, and the one action that clears it. */
  function attnLine(row) {
    const act = row.action
      ? `<button type="button" class="td-attn-act" ${row.action.attrs}>${escapeHtml(row.action.label)}</button>`
      : '';
    return `<li class="td-attn-row is-${row.tone}">
      <span class="td-dot" aria-hidden="true"></span>
      <div class="td-attn-text"><div class="td-attn-title">${escapeHtml(row.title)}</div>${row.sub ? `<div class="td-attn-sub">${escapeHtml(row.sub)}</div>` : ''}</div>
      ${act}
    </li>`;
  }

  const openJob = (id) => ({ label: tr('common.open', 'Open'), attrs: `data-act="edit-log" data-id="${escapeHtml(id)}"` });

  /** What the attention engine found, in the words for each kind. */
  function attentionRows(items) {
    return items.map((a) => {
      if (a.kind === 'machine') {
        return { tone: 'late', title: t(a.state === 'error' ? 'dash.attn_error' : 'dash.attn_offline', { name: a.name }), sub: '' };
      }
      if (a.kind === 'nozzle') return { tone: 'move', title: t('dash.attn_nozzle', { name: a.name }), sub: '' };
      if (a.kind === 'stock') {
        const name = [a.name, a.variant].filter(Boolean).join(' ') || tr('inv.material', 'Material');
        return {
          tone: 'move',
          title: t('dash.attn_low', { name }),
          sub: `${Math.round(a.grams)} ${a.unit || 'g'} · ${tr('dash.wb_reorder_point', 'reorder point')}`,
          action: { label: tr('dash.reorder', 'Reorder'), attrs: 'data-act="reorder-suggest"' },
        };
      }
      if (a.kind === 'portal_mismatch') {
        return { tone: 'move', title: t('dash.attn_mismatch', { name: a.name || a.id, paid: a.paidIn, job: a.currency || '?' }), sub: '', action: openJob(a.id) };
      }
      if (a.kind === 'bnpl_unapplied') {
        return { tone: 'move', title: bnplAttentionText(a), sub: '', action: openJob(a.id) };
      }
      if (a.kind === 'zatca_currency') {
        return { tone: 'move', title: t('dash.attn_zatca_currency', { name: a.name || a.id, currency: a.currency }), sub: '', action: openJob(a.id) };
      }
      if (a.kind === 'store_over') return { tone: 'move', title: storeOverText(a), sub: '', action: openJob(a.id) };
      if (a.kind === 'approval_held') return { tone: 'move', title: `${a.name || a.id}: ${a.line}`, sub: '', action: openJob(a.id) };
      if (a.kind === 'portal') return { tone: 'move', title: t('dash.attn_portal', { name: a.name || a.id }), sub: '', action: openJob(a.id) };
      // An order past the day it was promised: delivery, not payment.
      return {
        tone: 'move',
        title: t('dash.attn_overdue', { name: a.name || tr('inv.walk_in', 'Walk-in') }),
        sub: tr('oe.due_overdue', 'Overdue by {n}d').replace('{n}', a.daysLate),
        action: openJob(a.id),
      };
    });
  }

  /** The machine's state as the attention engine reads it, so Today cannot call a printer live while the list says offline. */
  function machineRead(m, order) {
    const cache = (typeof machineStatusCache !== 'undefined' && machineStatusCache) ? machineStatusCache[m.id] : null;
    const A = global.KhaytAttention;
    let state = A && typeof A.machineState === 'function' ? A.machineState(m, cache) : 'unknown';
    let pct = null;
    if (state === 'printing' && cache) pct = Math.min(100, Math.max(0, Math.round(+cache.progress || 0)));
    // One missed poll is not a fault (lib/attention.js rule 1): a machine that was printing keeps its last
    // reading and says it is reconnecting, rather than turning idle or offline.
    if (state === 'reconnecting') {
      const wasPrinting = (cache && /print/i.test(String(cache.state || ''))) || !!order;
      const last = cache && Number.isFinite(+cache.progress) && /print/i.test(String(cache.state || ''))
        ? Math.min(100, Math.max(0, Math.round(+cache.progress))) : jobProgress(order);
      return { state: wasPrinting ? 'reconnecting' : 'idle', pct: wasPrinting ? last : null, ends: '' };
    }
    // No telemetry, but a job marked printing on it: the time-based estimate.
    if (state !== 'printing' && state !== 'offline' && state !== 'error' && order) {
      state = 'printing';
      pct = jobProgress(order);
    }
    const ends = state === 'printing' && cache && cache.timeRemaining && typeof KhaytEndsAtView !== 'undefined'
      ? KhaytEndsAtView.endsAtFor(cache) : '';
    return { state, pct, ends };
  }

  // Time-based progress estimate for a printing order (same math as the legacy floor).
  function jobProgress(order) {
    if (!order || order.status !== 'printing' || !(+order.printTime > 0)) return null;
    const start = new Date(order.printingStartedAt || order.timerStart || Date.now()).getTime();
    return Math.min(99, Math.max(0, Math.round((Date.now() - start) / (order.printTime * 3600000) * 100)));
  }

  function workRow(order, chipHtml, sub) {
    const title = order.project || tr('inv.walk_in', 'Walk-in');
    return `<li class="td-row is-openable" data-order-id="${escapeHtml(order.id)}" tabindex="0" role="button">
      <div class="td-row-text"><div class="td-row-title">${escapeHtml(title)}</div>${sub ? `<div class="td-row-sub">${escapeHtml(sub)}</div>` : ''}</div>
      <span class="td-row-tail">${chipHtml}</span>
    </li>`;
  }

  function dayWord(ymd, todayYmd, tomorrowYmd) {
    if (ymd === todayYmd) return tr('dash.chip_today', 'Today');
    if (ymd === tomorrowYmd) return tr('dash.chip_tomorrow', 'Tomorrow');
    const d = new Date(ymd + 'T00:00:00');
    return d.toLocaleDateString(localeTag(), { weekday: 'short', day: 'numeric', month: 'short' });
  }

  function ymdOf(d) {
    return (typeof localDateStr === 'function') ? localDateStr(d)
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function renderDashboard(host) {
    if (!host || !isOn()) return false;

    const allLog = (typeof printLog !== 'undefined' && Array.isArray(printLog)) ? printLog : [];
    const allMach = (typeof machines !== 'undefined' && Array.isArray(machines)) ? machines : [];
    // Location-scoped, as the attention bar always was: Today never interrupts
    // you about a shop you are not looking at.
    const log = typeof orderMatchesActiveLocation === 'function' ? allLog.filter(orderMatchesActiveLocation) : allLog;
    const mach = typeof machineMatchesActiveLocation === 'function' ? allMach.filter(machineMatchesActiveLocation) : allMach;
    const inv = (typeof inventory !== 'undefined' && Array.isArray(inventory)) ? inventory : [];
    const cfg = (typeof settings !== 'undefined') ? settings : {};
    const biz = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(cfg.mode) : cfg.mode !== 'enthusiast';
    const showMoney = biz && may('analytics', 'view');
    const mayChase = showMoney && may('invoicing', 'edit');
    const now = new Date();
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    const todayYmd = ymdOf(today);
    const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowYmd = ymdOf(tomorrow);
    const weekEnd = new Date(today); weekEnd.setDate(weekEnd.getDate() + 6);
    const weekEndYmd = ymdOf(weekEnd);

    /* ---- Owed, and what is past its payment date (lib/receivables.js) ---- */
    const R = global.KhaytReceivables;
    const aged = showMoney && R && typeof R.aged === 'function'
      ? R.aged(log, {
        settings: cfg, clients: (typeof clients !== 'undefined' ? clients : []), orders: allLog, now,
        currencies: (typeof KhaytCurrencies !== 'undefined' && KhaytCurrencies.CURRENCIES) || undefined,
        language: (typeof i18n !== 'undefined' && i18n.current) || 'en',
      })
      : { rows: [], total: 0 };
    const byId = new Map(log.map((o) => [o.id, o]));
    // A plan has a row per instalment: one job past its date is one job, at its oldest row.
    const pastById = new Map();
    for (const r of aged.rows) {
      if (!r.overdue) continue;
      const seen = pastById.get(r.id);
      if (!seen || r.days > seen.days) pastById.set(r.id, r);
    }
    const past = [...pastById.values()].sort((a, b) => (b.days - a.days) || String(a.id).localeCompare(String(b.id)));
    const owers = new Set(aged.rows.filter((r) => r.owed > 0).map((r) => {
      const o = byId.get(r.id);
      return (o && o.clientId) || `name:${r.client}`;
    }));

    /* ---- Needs attention ---- */
    // Through the shared facts, as every theme reads it, so Today cannot call a
    // job late (or a printer down) where another screen does not. The money
    // signals the engine takes from the desktop alone (an online payment left
    // unrecorded, a Tabby/Tamara payment held, a customer page not updated) are
    // the same lists the legacy dashboard handed it, added in the same words.
    const F = global.KhaytDashboardFacts;
    const attn = F && typeof F.dashboardFacts === 'function'
      ? F.dashboardFacts({
        orders: log, machines: mach,
        statusCache: (typeof machineStatusCache !== 'undefined' && machineStatusCache) || {},
        settings: cfg, now: Date.now(),
        attention: global.KhaytAttention,
        nozzleWear: global.KhaytNozzleWear,
        // Filament is on Today only when it runs low, and only here.
        inventory: inv,
        deduction: global.KhaytOrderDeduction,
        units: global.KhaytInventoryUnits,
        tiers: (typeof KhaytTiers !== 'undefined') ? KhaytTiers : undefined,
      }).attn
      : { count: 0, items: [] };
    // A hobbyist takes no payments: these six are money, so they are a business's only.
    const extra = !biz ? [] : [
      ...(typeof portalMismatchesOf === 'function' ? portalMismatchesOf(log) : [])
        .map((m) => ({ severity: 'warn', kind: 'portal_mismatch', id: m.order.id, name: m.order.project || '', paidIn: m.paidIn || '', currency: m.currency || '' })),
      ...(typeof bnplUnappliedOf === 'function' ? bnplUnappliedOf(log) : [])
        .map((m) => ({ severity: 'warn', kind: 'bnpl_unapplied', id: m.order.id, name: m.order.project || '', provider: m.provider || 'tabby', amount: m.amount, currency: m.currency || '', bare: m.bare === true, ...(m.note ? { note: m.note, asked: m.asked } : {}) })),
      ...(typeof zatcaForeignOf === 'function' ? zatcaForeignOf(log) : [])
        .map((m) => ({ severity: 'warn', kind: 'zatca_currency', id: m.order.id, name: m.order.project || '', currency: m.currency })),
      ...(typeof storeOverOf === 'function' ? storeOverOf(log) : [])
        .map((m) => ({ ...m, severity: 'warn', kind: 'store_over', id: m.order.id, name: m.order.project || '' })),
      ...(typeof heldApprovalsOf === 'function' ? heldApprovalsOf(log) : [])
        .map((m) => ({ severity: 'warn', kind: 'approval_held', id: m.order.id, name: m.order.project || '', line: m.line })),
      ...((typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh.pagesNotUpdated) ? KhaytPortalRefresh.pagesNotUpdated(log) : [])
        .filter((o) => o && o.id).map((o) => ({ severity: 'warn', kind: 'portal', id: o.id, name: o.project || '' })),
    ];
    const crit = attn.items.filter((a) => a.severity === 'crit');
    const warn = [...attn.items.filter((a) => a.severity !== 'crit'), ...extra];
    const pastRows = past.map((r) => {
      const o = byId.get(r.id) || { id: r.id };
      const ref = (typeof jobRef === 'function') ? jobRef(o) : r.id;
      // aged() owes in the shop's own currency (orderOwedBase), so it is written in that, not the job's.
      const owed = typeof fmtPrice === 'function' ? fmtPrice(r.owed) : String(r.owed);
      let action = openJob(r.id);
      if (mayChase && hasPhone(o)) action = { label: tr('dash.remind', 'Remind'), attrs: `data-act="pay-remind" data-id="${escapeHtml(r.id)}"` };
      return { tone: 'late', title: counted('dash.attn_past_payment', r.days, { ref }), sub: [r.client, owed].filter(Boolean).join(' · '), action };
    });
    // Quotes nobody has answered (lib/quote-followup.js), business modes only.
    const quoteRows = (biz && typeof KhaytQuoteFollowUp !== 'undefined')
      ? KhaytQuoteFollowUp.selectQuotesDueForFollowUp(log, cfg, Date.now()).map((q) => {
        const c = findClient(q.clientId);
        return {
          tone: 'wait',
          title: t('dash.attn_quote', { ref: (typeof jobRef === 'function') ? jobRef(q) : q.id }),
          sub: [c ? localName(c) : '', q.project || ''].filter(Boolean).join(' · '),
          action: hasPhone(q)
            ? { label: tr('quote.followup_btn', 'Follow up'), attrs: `data-act="quote-followup" data-id="${escapeHtml(q.id)}"` }
            : openJob(q.id),
        };
      })
      : [];
    const rows = [...attentionRows(crit), ...pastRows, ...attentionRows(warn), ...quoteRows];
    const shownRows = rows.slice(0, 6);
    const hidden = rows.length - shownRows.length;
    const attnBody = shownRows.length
      ? shownRows.map(attnLine).join('')
        + (hidden > 0 ? `<li class="td-more">${escapeHtml(tr('cl.show_more', 'Show {n} more').replace('{n}', hidden))}</li>` : '')
      : `<li class="td-empty">${escapeHtml(tr('dash.attn_empty', 'Nothing needs you. Late invoices, finished plates, low spools and unanswered quotes show here.'))}</li>`;

    /* ---- Money card ---- */
    let moneyCard = '';
    if (showMoney) {
      // With the currency, as every other figure of money the shop reads (aged totals are in the shop's own).
      const total = typeof fmtPrice === 'function' ? fmtPrice(aged.total) : String(aged.total);
      const owedSub = aged.total > 0
        ? `${past.length ? `<span class="td-late">${escapeHtml(t('sm.money_past_payment', { n: past.length }))}</span><span class="td-sep"> · </span>` : ''}${escapeHtml(counted('dash.owed_customers', owers.size))}`
        : escapeHtml(tr('dash.nothing_owed', 'Nothing owed'));
      const chase = mayChase && past.length
        ? `<button type="button" class="btn sm td-chase" data-td="chase">${escapeHtml(t('dash.chase', { n: past.length }))}</button>` : '';
      const link = aged.total > 0
        ? `<button type="button" class="td-link" data-td="who-owes">${escapeHtml(tr('sm.money_who_owes', 'Who owes me'))}</button>`
        : `<button type="button" class="td-link" data-td="new-job">${escapeHtml(tr('dash.add_first_job', 'Add your first job'))}</button>`;
      moneyCard = `<section class="td-card td-money" aria-labelledby="tdMoneyH">
        <h3 class="td-eyebrow" id="tdMoneyH">${escapeHtml(tr('sm.money_owed', 'Owed to you'))}</h3>
        <div class="td-figure"><span dir="ltr">${escapeHtml(total)}</span></div>
        <div class="td-sub">${owedSub}</div>
        <div class="td-actions">${chase}${link}</div>
      </section>`;
    }

    /* ---- Machines card ---- */
    const printingOrders = log.filter((o) => o.status === 'printing');
    const counts = { printing: 0, idle: 0, offline: 0 };
    const running = [];
    for (const m of mach) {
      const order = printingOrders.find((o) => o.machineId === m.id || (o.parts || []).some((p) => p.machineId === m.id));
      const r = machineRead(m, order);
      if (r.state === 'printing' || r.state === 'reconnecting') {
        counts.printing += 1;
        running.push({ m, order, r });
      } else if (r.state === 'offline' || r.state === 'error') counts.offline += 1;
      else counts.idle += 1;
    }
    const runningRows = running.map(({ m, order, r }) => {
      const what = order ? (order.project || ((typeof jobRef === 'function') ? jobRef(order) : order.id)) : tr('dash.printing', 'Printing');
      const pct = r.pct == null ? null : r.pct;
      const tail = [pct == null ? '' : `${pct}%`, r.state === 'reconnecting' ? tr('mach.reconnecting', 'Reconnecting') : r.ends].filter(Boolean).join(' · ');
      return `<li class="td-run"${order ? ` data-order-id="${escapeHtml(order.id)}"` : ''}>
        <div class="td-run-line">
          <span class="td-run-what"><span class="td-run-job">${escapeHtml(what)}</span><span class="td-run-mach"> · ${escapeHtml(m.name || '')}</span></span>
          <span class="td-run-tail">${escapeHtml(tail)}</span>
        </div>
        <div class="td-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"${pct == null ? '' : ` aria-valuenow="${pct}"`} aria-label="${escapeHtml(what)}"><i style="inline-size:${pct == null ? 0 : Math.max(2, pct)}%"></i></div>
      </li>`;
    }).join('');
    const machBody = !mach.length
      ? `<p class="td-empty">${escapeHtml(tr('dash.machines_empty', 'Each running job shows here with its progress and the time it ends.'))}</p>
         <div class="td-actions"><button type="button" class="td-link" data-td="add-printer">${escapeHtml(tr('dash.connect_printer', 'Connect a printer'))}</button></div>`
      : (runningRows ? `<ul class="td-runs">${runningRows}</ul>`
        : `<p class="td-empty">${escapeHtml(tr('dash.machines_none_running', 'Nothing is printing right now.'))}</p>`);
    // Only the counts there are: "3 printing · 1 idle", never "0 offline" beside a printer that is fine.
    const machHead = mach.length
      ? ['printing', 'idle', 'offline'].filter((k) => counts[k] > 0).map((k) => t('dash.machines_' + k, { n: counts[k] })).join(' · ')
      : tr('dash.no_machines', 'No printers yet');
    const machCard = `<section class="td-card td-machines" aria-labelledby="tdMachH">
      <div class="td-card-head"><h3 class="td-eyebrow" id="tdMachH">${escapeHtml(tr('dash.machines', 'Machines'))}</h3><span class="td-meta">${escapeHtml(machHead)}</span></div>
      ${machBody}
    </section>`;

    /* ---- Today's work, and Due this week ---- */
    const ACTIVE = ['pending', 'post', 'qc', 'on_hold'];
    const open = log.filter((o) => KhaytOrderStatus.isOpen(o) && o.status !== 'cancelled' && o.status !== 'quote');
    const work = open
      .filter((o) => ACTIVE.includes(o.status))
      .sort((a, b) => (a.dueDate || '~').localeCompare(b.dueDate || '~'))
      .slice(0, 6);
    const workRows = work.map((o) => {
      const m = o.machineId ? mach.find((x) => x.id === o.machineId) : null;
      const c = biz ? findClient(o.clientId) : null;
      return workRow(o, chip(statusChipClass(o.status), tr('queue.' + o.status, o.status)), [m && m.name, c && localName(c)].filter(Boolean).join(' · '));
    }).join('');
    const due = open
      .filter((o) => o.dueDate && o.dueDate >= todayYmd && o.dueDate <= weekEndYmd)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || String(a.id).localeCompare(String(b.id)))
      .slice(0, 6);
    const dueRows = due.map((o) => {
      const c = biz ? findClient(o.clientId) : null;
      const sub = [c && localName(c), o.status === 'pending' ? tr('dash.not_started', 'not started') : ''].filter(Boolean).join(' · ');
      return workRow(o, chip(o.dueDate === todayYmd ? 'st-move' : 'st-wait', dayWord(o.dueDate, todayYmd, tomorrowYmd)), sub);
    }).join('');
    const list = (id, title, n, body, empty) => `<section class="td-card td-list" aria-labelledby="${id}">
      <div class="td-card-head"><h3 class="td-title" id="${id}">${escapeHtml(title)} <span class="td-count">${n}</span></h3></div>
      ${body ? `<ul class="td-rows">${body}</ul>` : `<p class="td-empty">${escapeHtml(empty)}</p>`}
    </section>`;

    /* ---- Compose ---- */
    const dateLine = now.toLocaleDateString(localeTag(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const needs = rows.length ? counted('dash.today_needs', rows.length) : tr('dash.today_clear', 'Nothing needs you right now.');
    host.innerHTML = `<div class="td-today">
      <header class="td-head">
        <h2 class="td-greeting">${escapeHtml(greeting(now.getHours()))}</h2>
        <p class="td-date">${escapeHtml(dateLine)} · ${escapeHtml(needs)}</p>
      </header>

      <section class="td-card td-attn" aria-labelledby="tdAttnH">
        <div class="td-card-head"><h3 class="td-title" id="tdAttnH">${escapeHtml(tr('dash.needs_attention', 'Needs attention'))} <span class="td-count">${rows.length}</span></h3></div>
        <ul class="td-attn-list">${attnBody}</ul>
      </section>

      <div class="td-cards${moneyCard ? '' : ' is-single'}">${moneyCard}${machCard}</div>

      <div class="td-cols">
        ${list('tdWorkH', tr('dash.wb_todays_work', "Today's work"), work.length, workRows, tr('dash.work_empty', 'No work today. A job you add with a due date or a machine shows here.'))}
        ${list('tdDueH', tr('dash.due_this_week', 'Due this week'), due.length, dueRows, tr('dash.due_empty', 'Nothing due this week.'))}
      </div>
    </div>`;

    // Open the job behind a row. Delegated on the host (which this render just
    // replaced), so listeners cannot accumulate across re-renders. The row
    // buttons (Remind, Follow up, Open, Reorder) are wire-events.js's delegated
    // #dashboardContent actions, the ones the old dashboard used.
    const openRow = (el) => {
      const id = el && el.dataset.orderId;
      if (id && typeof openJobPage === 'function') openJobPage(id);
    };
    host.onclick = (e) => {
      const btn = e.target.closest('[data-td]');
      if (btn) {
        const act = btn.dataset.td;
        if (act === 'chase' || act === 'who-owes') {
          // Chase: exactly the jobs past their payment date, the n on the button. Who owes me: every
          // job with money still owed, part paid included. Each row carries its reminder; opening the
          // list sends nothing.
          const pay = act === 'chase' ? 'past_payment' : 'owes';
          if (typeof showJobsByPayment === 'function') showJobsByPayment(pay);
          else if (typeof switchTab === 'function') switchTab('logs-tab');
        } else if (act === 'new-job' && typeof openNewJobSheet === 'function') openNewJobSheet();
        else if (act === 'add-printer' && typeof openMachineEditor === 'function') openMachineEditor(null);
        return;
      }
      if (e.target.closest('[data-act]')) return;
      const li = e.target.closest('li.is-openable, li.td-run[data-order-id]');
      if (li) openRow(li);
    };
    host.onkeydown = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const li = e.target.closest('li.is-openable');
      if (!li) return;
      e.preventDefault();
      openRow(li);
    };

    if (typeof i18n !== 'undefined' && i18n.apply) i18n.apply(host);
    return true;
  }

  global.KhaytWorkbench = {
    isOn,
    renderDashboard,
  };
})(typeof window !== 'undefined' ? window : globalThis);
