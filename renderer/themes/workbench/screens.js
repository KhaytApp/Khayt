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
  function isOn() {
    return typeof document !== 'undefined'
      && document.body.classList.contains('khayt-workbench');
  }

  // Translate with graceful English fallback (follows language switches).
  function tr(key, fallback) {
    const s = (typeof t === 'function') ? t(key) : null;
    return (s && s !== key) ? s : fallback;
  }

  // Top-level `let clients` lives in the shared global lexical scope, not on
  // window — reach it via the bare identifier (guarded for safety).
  function findClient(id) {
    if (!id || typeof clients === 'undefined' || !Array.isArray(clients)) return null;
    return clients.find((c) => c.id === id) || null;
  }

  /* =========================================================
     Today (refined look, Figma 442:151 frames 442:438, 442:1217, 442:585; approved by Turki, Dec 25)

     Three figures in one card (late jobs, overdue payments, printers that need someone), then
     Today's work, one list in the one job order, beside Needs you: one line per customer or thing.

     No money or queue rule is decided here. "Overdue" for a payment is lib/receivables.js `aged()`
     (held to overdue-invoices-vectors.json), the order of the work and what is late in it is
     lib/job-order.js, what a printer needs is lib/printer-needs.js, a machine's state is
     lib/attention.js machineState, and which reminders are due is lib/payment-reminder.js.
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

  function may(area, action) {
    return typeof operatorCan !== 'function' || operatorCan(area, action);
  }

  function hasPhone(order) {
    const c = findClient(order && order.clientId);
    return !!(c && String(c.phone || '').trim());
  }

  const refOf = (o) => ((typeof jobRef === 'function') ? jobRef(o) : o.id);

  /** An amount as every other figure of money reads, the number large and the currency beside it. */
  function moneyHtml(n) {
    const s = typeof fmtPrice === 'function' ? fmtPrice(n) : String(n);
    const m = /^(\D*?)(-?\d[\d.,\u066b\u066c]*|-?[\u0660-\u0669][\u0660-\u0669.,\u066b\u066c]*)(\D*)$/.exec(s);
    if (!m) return `<span class="td-money" dir="ltr">${escapeHtml(s)}</span>`;
    const cur = (x) => (x.trim() ? `<span class="td-cur">${escapeHtml(x.trim())}</span>` : '');
    return `<span class="td-money" dir="ltr">${cur(m[1])}<b>${escapeHtml(m[2])}</b>${cur(m[3])}</span>`;
  }

  /** One line of Needs you: a dot, what it is, a line under it, and the one action that clears it. */
  function needLine(row) {
    const act = row.action
      ? `<button type="button" class="td-act" ${row.action.attrs}>${escapeHtml(row.action.label)}</button>` : '';
    const more = row.later ? `<button type="button" class="td-act is-quiet" data-rd-later="${escapeHtml(row.later)}">${escapeHtml(tr('dash.reminder_later', 'Not now'))}</button>` : '';
    return `<li class="td-need is-${row.tone}">
      <span class="td-dot" aria-hidden="true"></span>
      <div class="td-need-text"><div class="td-need-title"><bdi>${escapeHtml(row.title)}</bdi>${row.amount == null ? '' : `<span class="td-sep"> · </span>${moneyHtml(row.amount)}`}</div>${row.sub ? `<div class="td-need-sub">${escapeHtml(row.sub)}</div>` : ''}</div>
      ${more}${act}${row.jobs ? `<ul class="td-need-jobs">${row.jobs.map(needLine).join('')}</ul>` : ''}
    </li>`;
  }

  const openJob = (id) => ({ label: tr('common.open', 'Open'), attrs: `data-act="edit-log" data-id="${escapeHtml(id)}"` });
  const goTo = (tab) => ({ label: tr('common.open', 'Open'), attrs: `data-td="tab" data-tab="${tab}"` });

  /** A print the printer reported and Khayt couldn't put on a job, in the words every theme uses. */
  function printUnsureText(a) {
    const kind = { print_started: 'started', print_done: 'done' }[a.event] || 'stopped';
    return t(`dash.attn_print_${kind}${a.held ? '_held' : a.jobs === 1 ? '_one' : ''}`, {
      name: a.name || a.id, n: a.jobs, job: a.job, file: a.file,
      stage: t(a.event === 'print_started' ? 'queue.printing' : 'queue.on_hold'),
    });
  }

  /** What the attention engine found on a job or a spool, in the words for each kind. */
  function thingRow(a) {
    if (a.kind === 'stock') {
      const name = [a.name, a.variant].filter(Boolean).join(' ') || tr('inv.material', 'Material');
      return {
        tone: 'move', title: name, sub: t('dash.running_low', { left: `${Math.round(a.grams)} ${!a.unit || a.unit === 'g' ? tr('common.grams', 'g') : a.unit}` }),
        action: { label: tr('dash.reorder', 'Reorder'), attrs: 'data-act="reorder-suggest"' },
      };
    }
    const job = { tone: 'move', sub: '', action: openJob(a.id) };
    if (a.kind === 'portal_mismatch') return { ...job, title: t('dash.attn_mismatch', { name: a.name || a.id, paid: a.paidIn, job: a.currency || '?' }) };
    if (a.kind === 'bnpl_unapplied') return { ...job, title: bnplAttentionText(a) };
    if (a.kind === 'zatca_currency') return { ...job, title: t('dash.attn_zatca_currency', { name: a.name || a.id, currency: a.currency }) };
    if (a.kind === 'store_over') return { ...job, title: storeOverText(a) };
    if (a.kind === 'approval_held') return { ...job, title: `${a.name || a.id}: ${a.line}` };
    if (a.kind === 'portal') return { ...job, title: t('dash.attn_portal', { name: a.name || a.id }) };
    return null;   // a late job is in the first figure and at the top of the work; a machine is a printer's line
  }

  /* ---- What each printer needs, from main (lib/printer-needs.js) ---- */
  let printerNeeds = {};
  let needsSeq = 0;
  /** Asks main again after every drawing, and draws once more only when the answer changed. */
  function refreshPrinterNeeds(host) {
    if (!global.hubAPI || typeof global.hubAPI.printerNeeds !== 'function') return;
    const seq = ++needsSeq;
    Promise.resolve(global.hubAPI.printerNeeds()).then((got) => {
      const next = got && typeof got === 'object' ? got : {};
      if (seq !== needsSeq || JSON.stringify(next) === JSON.stringify(printerNeeds)) return;
      printerNeeds = next;
      if (isOn() && host.isConnected && !host.contains(document.activeElement)) renderDashboard(host);
    }).catch(() => { /* the last answer stands */ });
  }

  /** Why one printer needs somebody, the most urgent first: [{ text, crit }]. */
  function reasonsOf(m, found) {
    const need = printerNeeds[m.id] || {};
    const out = [];
    const state = found.find((a) => a.kind === 'machine');
    if (state && state.state !== 'error') out.push({ text: tr('dash.printer_offline', 'Offline'), crit: true });
    const problems = (Array.isArray(need.problems) ? need.problems : []).filter((p) => p && p.severity !== 'info');
    for (const p of problems) {
      const own = ['printer-exception', 'printer-error', 'printer-attention'].includes(p.code) && p.message;
      const what = own ? t('needs.printer_says', { message: String(p.message) }) : tr('needs.problem.' + p.code, p.code);
      out.push({ text: !own && Number.isInteger(p.head) ? t('needs.on_tool', { what, n: String(p.head + 1) }) : what, crit: p.severity !== 'common' });
    }
    if (state && state.state === 'error' && !problems.length) out.push({ text: tr('needs.problem.printer-error', 'Printer error'), crit: true });
    // A bed the window has already said is clear is not shown again while main catches up with the save.
    const cleared = Date.parse(String(m.bedClearedAt || ''));
    for (const w of Array.isArray(need.waiting) ? need.waiting : []) {
      if (!w || !['print-to-take-off', 'bed-to-clear'].includes(w.reason) || (Number.isFinite(cleared) && Number(w.since) < cleared)) continue;
      out.push({ text: tr('dash.wait.' + w.reason, w.reason), crit: false });
    }
    if (found.some((a) => a.kind === 'nozzle')) out.push({ text: tr('dash.nozzle_due', 'Nozzle due for replacement'), crit: false });
    for (const a of found) if (a.kind === 'print_unsure') out.push({ text: printUnsureText(a), crit: false, queue: true });
    return out;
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

  function dayWord(ymd) {
    const d = new Date(ymd + 'T00:00:00');
    return d.toLocaleDateString(localeTag(), { weekday: 'short', day: 'numeric', month: 'short' });
  }

  const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);

  /** One job of Today's work: title and level, number · customer · printer, where it stands, and when it is due or ends. */
  function workRow(place, today, read, sub) {
    const o = place.order;
    const level = place.level === 'normal' ? '' : `<span class="td-level">${escapeHtml(tr('ord.priority_' + place.level, place.level))}</span>`;
    const tone = (typeof statusToneOf === 'function') ? statusToneOf(o.status || 'pending') : 'wait';
    const word = tr('queue.' + (o.status || 'pending'), o.status || 'pending');
    const live = read && read.pct != null;
    const stands = live
      ? `<span class="td-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${read.pct}" aria-label="${escapeHtml(word)}"><i style="inline-size:${Math.max(2, read.pct)}%"></i></span><span class="td-pct">${read.pct}%</span>`
      : `<span class="td-dot" aria-hidden="true"></span><span>${escapeHtml(read && read.state === 'reconnecting' ? tr('mach.reconnecting', 'Reconnecting') : word)}</span>`;
    // A late job, or one due today, keeps that mark in front of the time its print ends.
    const mark = place.due && place.due < today ? `<span class="is-late">${escapeHtml(counted('dash.days_late', daysBetween(place.due, today)))}</span>`
      : place.due === today ? `<span class="is-today">${escapeHtml(tr('oe.due_today', 'Due today'))}</span>` : '';
    const ends = read ? (live && read.state === 'reconnecting' ? tr('mach.reconnecting', 'Reconnecting') : read.ends) : '';
    const when = mark + (ends ? `<span>${escapeHtml(ends)}</span>` : (!mark && place.due ? `<span>${escapeHtml(dayWord(place.due))}</span>` : ''));
    return `<li class="td-row is-openable" data-order-id="${escapeHtml(o.id)}" tabindex="0" role="button">
      <div class="td-row-text"><div class="td-row-title"><bdi>${escapeHtml(o.project || tr('inv.walk_in', 'Walk-in'))}</bdi>${level}</div><div class="td-row-sub">${sub.map((x) => `<bdi>${escapeHtml(x)}</bdi>`).join(' · ')}</div></div>
      <span class="td-stands is-${tone}">${stands}</span>
      <span class="td-when">${when}</span>
    </li>`;
  }

  /** Which customer a job's money is asked from: the record, else the typed name, else that job alone. */
  const customerKey = (o, name) => (o.clientId ? `id:${o.clientId}` : name ? `name:${name}` : `job:${o.id}`);

  const WORK_SHOWN = 10;
  const NEEDS_SHOWN = 8;
  const openCustomers = new Set();   // the customers whose jobs are open in Needs you
  let allNeeds = false;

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
    const J = global.KhaytJobOrder;
    const todayYmd = J.dayAt(now.getTime());
    const byId = new Map(log.map((o) => [o.id, o]));

    /* ---- Owed, and what is past its payment date (lib/receivables.js) ---- */
    const R = global.KhaytReceivables;
    const aged = showMoney && R && typeof R.aged === 'function'
      ? R.aged(log, {
        settings: cfg, clients: (typeof clients !== 'undefined' ? clients : []), orders: allLog, now,
        currencies: (typeof KhaytCurrencies !== 'undefined' && KhaytCurrencies.CURRENCIES) || undefined,
        language: (typeof i18n !== 'undefined' && i18n.current) || 'en',
      })
      : { rows: [], total: 0 };
    // One line per customer. A plan has a row per instalment: one job past its date is one job, at its oldest row.
    const customers = new Map();
    const owers = new Set();
    let pastTotal = 0;
    const pastJobs = new Set();
    for (const r of aged.rows) {
      const o = byId.get(r.id) || { id: r.id };
      const key = customerKey(o, r.client);
      if (r.owed > 0) owers.add(key);
      if (!r.overdue) continue;
      const c = customers.get(key) || { key, name: r.client || o.project || refOf(o), owed: 0, days: 0, jobs: new Map() };
      const job = c.jobs.get(r.id) || { order: o, owed: 0, days: 0 };
      job.owed += r.owed; job.days = Math.max(job.days, r.days);
      c.owed += r.owed; c.days = Math.max(c.days, r.days);
      c.jobs.set(r.id, job); customers.set(key, c);
      pastJobs.add(r.id); pastTotal += r.owed;
    }

    /* ---- What needs somebody ---- */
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
        .map((m) => ({ kind: 'portal_mismatch', id: m.order.id, name: m.order.project || '', paidIn: m.paidIn || '', currency: m.currency || '' })),
      ...(typeof bnplUnappliedOf === 'function' ? bnplUnappliedOf(log) : [])
        .map((m) => ({ kind: 'bnpl_unapplied', id: m.order.id, name: m.order.project || '', provider: m.provider || 'tabby', amount: m.amount, currency: m.currency || '', bare: m.bare === true, ...(m.note ? { note: m.note, asked: m.asked } : {}) })),
      ...(typeof zatcaForeignOf === 'function' ? zatcaForeignOf(log) : [])
        .map((m) => ({ kind: 'zatca_currency', id: m.order.id, name: m.order.project || '', currency: m.currency })),
      ...(typeof storeOverOf === 'function' ? storeOverOf(log) : [])
        .map((m) => ({ ...m, kind: 'store_over', id: m.order.id, name: m.order.project || '' })),
      ...(typeof heldApprovalsOf === 'function' ? heldApprovalsOf(log) : [])
        .map((m) => ({ kind: 'approval_held', id: m.order.id, name: m.order.project || '', line: m.line })),
      ...((typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh.pagesNotUpdated) ? KhaytPortalRefresh.pagesNotUpdated(log) : [])
        .filter((o) => o && o.id).map((o) => ({ kind: 'portal', id: o.id, name: o.project || '' })),
    ];

    const printerRows = mach.map((m) => {
      const why = reasonsOf(m, attn.items.filter((a) => ['machine', 'nozzle', 'print_unsure'].includes(a.kind) && a.id === m.id));
      if (!why.length) return null;
      const crit = why.some((w) => w.crit);
      return { tone: crit ? 'late' : 'move', title: m.name || m.id, sub: why.map((w) => w.text).join(' · '),
        action: goTo(why.every((w) => w.queue) ? 'queue-tab' : 'machines-tab') };
    }).filter(Boolean).sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'late' ? -1 : 1));

    const overdueText = (n, days) => counted('dash.jobs_overdue', n, { age: counted('dash.overdue_age', days) });
    const jobRow = (j) => ({
      tone: 'late', title: refOf(j.order), amount: j.owed, sub: [j.order.project, t('dash.overdue_by', { age: counted('dash.overdue_age', j.days) })].filter(Boolean).join(' · '),
      action: mayChase && hasPhone(j.order) ? { label: tr('dash.remind', 'Remind'), attrs: `data-act="pay-remind" data-id="${escapeHtml(j.order.id)}"` } : openJob(j.order.id),
    });
    const customerRows = [...customers.values()].sort((a, b) => (b.owed - a.owed) || (b.days - a.days)).map((c) => {
      const jobs = [...c.jobs.values()].sort((a, b) => b.days - a.days);
      const row = { tone: 'late', title: c.name, amount: c.owed, sub: overdueText(jobs.length, c.days) };
      if (jobs.length === 1) return { ...row, action: jobRow(jobs[0]).action };
      // A reminder is about ONE job, so a customer with several opens to them; nothing is sent by opening.
      const open = openCustomers.has(c.key);
      const remind = mayChase && jobs.some((j) => hasPhone(j.order));
      return { ...row, jobs: open ? jobs.map(jobRow) : null, action: {
        label: open ? tr('common.close', 'Close') : remind ? tr('dash.remind_which', 'Remind…') : tr('common.open', 'Open'),
        attrs: `data-td="customer" data-key="${escapeHtml(c.key)}" aria-expanded="${open}"` } };
    });
    // A reminder due for a payment that isn't overdue by its own date (the shop's grace days are shorter than its terms).
    const dueRows = (mayChase && typeof remindersDueNow === 'function' ? remindersDueNow() : [])
      .filter((o) => !pastJobs.has(o.id) && byId.has(o.id)).map((o) => {
        const c = findClient(o.clientId);
        return { tone: 'wait', title: c ? localName(c) : (o.project || refOf(o)), amount: typeof orderOwedBase === 'function' ? orderOwedBase(o) : 0,
          sub: [tr('dash.reminder_due', 'Payment reminder due'), refOf(o)].join(' · '), later: o.id,
          action: { label: tr('dash.remind', 'Remind'), attrs: `data-rd-send="${escapeHtml(o.id)}"` } };
      });
    // Quotes nobody has answered (lib/quote-followup.js), business modes only.
    const quoteRows = (biz && typeof KhaytQuoteFollowUp !== 'undefined')
      ? KhaytQuoteFollowUp.selectQuotesDueForFollowUp(log, cfg, Date.now()).map((q) => {
        const c = findClient(q.clientId);
        return {
          tone: 'wait',
          title: t('dash.attn_quote', { ref: refOf(q) }),
          sub: [c ? localName(c) : '', q.project || ''].filter(Boolean).join(' · '),
          action: hasPhone(q)
            ? { label: tr('quote.followup_btn', 'Follow up'), attrs: `data-act="quote-followup" data-id="${escapeHtml(q.id)}"` }
            : openJob(q.id),
        };
      })
      : [];
    const things = [...extra, ...attn.items.filter((a) => !['machine', 'nozzle', 'print_unsure', 'order'].includes(a.kind))].map(thingRow).filter(Boolean);
    const needs = [...printerRows, ...customerRows, ...dueRows, ...things, ...quoteRows];
    const shown = allNeeds ? needs : needs.slice(0, NEEDS_SHOWN);
    const needsBody = needs.length
      ? shown.map(needLine).join('') + (needs.length > shown.length
        ? `<li class="td-more"><button type="button" class="td-link" data-td="all-needs">${escapeHtml(tr('cl.show_more', 'Show {n} more').replace('{n}', needs.length - shown.length))}</button></li>` : '')
      : `<li class="td-empty">${escapeHtml(tr('dash.attn_empty', 'Nothing needs you. Late payments, stopped printers, low spools and unanswered quotes show here.'))}</li>`;

    /* ---- Today's work: every open job, in the one order (lib/job-order.js) ---- */
    const places = J.ordered(log, { now: now.getTime() });
    const machineOf = (o) => mach.find((m) => J.isGivenTo(o, m, mach) || (o.parts || []).some((p) => p && p.machineId === m.id));
    const printing = log.filter((o) => o.status === 'printing');
    const reads = new Map(mach.map((m) => {
      const order = printing.find((o) => machineOf(o) === m);
      return [m.id, { order, read: machineRead(m, order) }];
    }));
    const readFor = (o) => {
      if (o.status !== 'printing') return null;
      const m = machineOf(o);
      const r = m && reads.get(m.id);
      return r && r.order === o && ['printing', 'reconnecting'].includes(r.read.state) ? r.read : { state: 'printing', pct: jobProgress(o), ends: '' };
    };
    const workRows = places.slice(0, WORK_SHOWN).map((p) => {
      const o = p.order;
      const m = machineOf(o);
      const c = biz ? findClient(o.clientId) : null;
      return workRow(p, todayYmd, readFor(o), [refOf(o), biz && (c ? localName(c) : o.client), m ? m.name : ''].filter(Boolean));
    }).join('');
    const workMore = places.length > WORK_SHOWN
      ? `<div class="td-more"><button type="button" class="td-link" data-td="tab" data-tab="queue-tab">${escapeHtml(tr('cl.show_more', 'Show {n} more').replace('{n}', places.length - WORK_SHOWN))}</button></div>` : '';

    /* ---- The three figures ---- */
    const link = (act, label, attrs) => `<button type="button" class="td-link" data-td="${act}"${attrs || ''}>${escapeHtml(label)}</button>`;
    const figure = (id, title, links, value, tone, sub) => `<div class="td-fig" role="group" aria-labelledby="${id}">
        <div class="td-fig-head"><h3 class="td-fig-title" id="${id}">${escapeHtml(title)}</h3><span class="td-links">${links}</span></div>
        <div class="td-figure${tone ? ` is-${tone}` : ''}">${value}</div>
        <div class="td-sub">${sub}</div>
      </div>`;

    const late = places.filter((p) => p.group === 'late');
    const figures = [figure('tdLateH', tr('dash.late_jobs', 'Late jobs'), '', String(late.length), late.length ? 'late' : '',
      late.length
        ? `<button type="button" class="td-plain" data-act="edit-log" data-id="${escapeHtml(late[0].order.id)}"><bdi>${escapeHtml(late[0].order.project || refOf(late[0].order))}</bdi> · ${escapeHtml(counted('dash.days_late', daysBetween(late[0].due, todayYmd)))}</button>`
        : escapeHtml(tr('dash.none_late', 'No job is late')))];

    if (showMoney) {
      const who = t('dash.overdue_who', { jobs: counted('dash.pstat_jobs_n', pastJobs.size), customers: counted('dash.customers_n', customers.size) });
      figures.push(figure('tdMoneyH', tr('dash.overdue_payments', 'Overdue payments'),
        aged.total > 0 ? link('who-owes', tr('sm.money_who_owes', 'Who owes me')) : link('new-job', tr('dash.add_first_job', 'Add your first job')),
        moneyHtml(pastTotal), '',
        pastJobs.size ? `<button type="button" class="td-plain" data-td="overdue">${escapeHtml(who)}</button>`
          : escapeHtml(aged.total > 0 ? `${tr('dash.none_overdue', 'Nothing overdue')} · ${counted('dash.owed_customers', owers.size)}` : tr('dash.nothing_owed', 'Nothing owed'))));
    }

    const counts = { printing: 0, idle: 0, offline: 0 };
    for (const { read } of reads.values()) {
      if (read.state === 'printing' || read.state === 'reconnecting') counts.printing += 1;
      else if (read.state === 'offline' || read.state === 'error') counts.offline += 1;
      else counts.idle += 1;
    }
    // Only the counts there are: "3 printing, 1 idle", never "0 offline" beside a printer that is fine.
    const states = ['printing', 'idle', 'offline'].filter((k) => counts[k] > 0).map((k) => t('dash.machines_' + k, { n: counts[k] })).join(' · ');
    const first = printerRows[0];
    figures.push(figure('tdMachH', tr('dash.printers_need', 'Printers that need someone'),
      mach.length ? link('tab', states, ' data-tab="machines-tab"') : link('add-printer', tr('dash.connect_printer', 'Connect a printer')),
      String(printerRows.length), printerRows.length ? 'move' : '',
      !mach.length ? escapeHtml(tr('dash.no_machines', 'No printers yet'))
        : first ? `<bdi>${escapeHtml(first.title)}</bdi> · ${escapeHtml(first.sub)}` : escapeHtml(tr('dash.none_need', 'No printer needs anyone'))));

    /* ---- Compose ---- */
    host.innerHTML = `<div class="td-today">
      <section class="td-card td-figures is-${figures.length}">${figures.join('')}</section>
      <div class="td-cols">
        <section class="td-card td-work" aria-labelledby="tdWorkH">
          <h3 class="td-title" id="tdWorkH">${escapeHtml(tr('dash.wb_todays_work', "Today's work"))} <span class="td-count">${places.length}</span></h3>
          ${workRows ? `<ul class="td-rows">${workRows}</ul>${workMore}` : `<p class="td-empty">${escapeHtml(tr('dash.work_empty', 'No jobs waiting. New jobs show here until they are done.'))}</p>`}
        </section>
        <section class="td-card td-needs" aria-labelledby="tdNeedsH">
          <h3 class="td-title" id="tdNeedsH">${escapeHtml(tr('dash.needs_you', 'Needs you'))} <span class="td-count">${needs.length}</span></h3>
          <ul class="td-need-list">${needsBody}</ul>
        </section>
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
    /** Draw again and keep the keyboard where it was. */
    const again = (sel) => { renderDashboard(host); const el = host.querySelector(sel); if (el) el.focus(); };
    host.onclick = (e) => {
      const btn = e.target.closest('[data-td]');
      if (btn) {
        const act = btn.dataset.td;
        if (act === 'overdue' || act === 'who-owes') {
          // Exactly the jobs past their payment date, or every job with money still owed, part paid
          // included. Each row carries its reminder; opening the list sends nothing.
          const pay = act === 'overdue' ? 'past_payment' : 'owes';
          if (typeof showJobsByPayment === 'function') showJobsByPayment(pay);
        } else if (act === 'tab' && typeof switchTab === 'function') switchTab(btn.dataset.tab);
        else if (act === 'customer') {
          const key = btn.dataset.key;
          if (!openCustomers.delete(key)) openCustomers.add(key);
          again(`[data-td="customer"][data-key="${global.CSS && CSS.escape ? CSS.escape(key) : key}"]`);
        } else if (act === 'all-needs') { allNeeds = true; again('.td-need-list button'); }
        else if (act === 'new-job' && typeof openNewJobSheet === 'function') openNewJobSheet();
        else if (act === 'add-printer' && typeof openMachineEditor === 'function') openMachineEditor(null);
        return;
      }
      if (e.target.closest('[data-act], [data-rd-send], [data-rd-later]')) return;
      const li = e.target.closest('li.is-openable');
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
    refreshPrinterNeeds(host);
    return true;
  }

  global.KhaytWorkbench = {
    isOn,
    renderDashboard,
  };
})(typeof window !== 'undefined' ? window : globalThis);
