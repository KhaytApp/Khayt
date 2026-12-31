/**
 * Notification centre, tab badges, due-date desktop alerts, stale order detection.
 */
(function (global) {
// The html`` tag escapes every value; a script tag in the app, required under Node.
const HT = () => global.KhaytHtml || require('../lib/html-tag.js');

function getStaleOrders() {
  const thresholds = settings.staleHours || { printing: 48, post: 24, qc: 12, pending: 72 };
  const now = Date.now();
  return printLog.filter(o => {
    if (KhaytOrderStatus.isFinished(o) || o.status === 'quote' || o.status === 'on_hold') return false;
    const threshold = thresholds[o.status];
    if (!threshold) return false;
    // Find the last status change time
    let lastAt = null;
    if (o.statusHistory && o.statusHistory.length > 0) {
      lastAt = o.statusHistory[o.statusHistory.length - 1].at;
    } else if (o.status === 'printing' && o.printingStartedAt) {
      lastAt = o.printingStartedAt;
    } else if (o.date) {
      lastAt = o.date + 'T00:00:00.000Z';
    }
    if (!lastAt) return false;
    const hoursAgo = (now - new Date(lastAt).getTime()) / 3600000;
    return hoursAgo >= threshold;
  }).sort((a, b) => {
    // Most stale first
    const getLastAt = o => {
      if (o.statusHistory?.length) return o.statusHistory[o.statusHistory.length - 1].at;
      return o.printingStartedAt || o.date + 'T00:00:00Z' || '';
    };
    return getLastAt(a).localeCompare(getLastAt(b));
  });
}

/* ============================================================
   Notification Centre
   ============================================================ */
function buildNotifications() {
  const alerts = [];
  const today = new Date(); today.setHours(0,0,0,0);

  // Enthusiast (hobbyist) mode has no commerce — skip quote/payment/recurring-order
  // alerts. Personal alerts (overdue jobs, low stock, maintenance, stalls) still fire.
  const biz = (typeof KhaytTiers !== 'undefined' && typeof settings !== 'undefined')
    ? KhaytTiers.showsBusiness(settings.mode)
    : (typeof settings === 'undefined' || settings.mode !== 'enthusiast');

  const dismissed = settings.dismissedNotifs || {};
  const now = new Date().toISOString();
  function isDismissed(key) {
    const until = dismissed[key];
    if (!until) return false;
    if (until === 'forever') return true;
    return until > now;
  }
  /* The first `max` of a list, and one row that counts the rest: snoozed ones are left out before
     the cut, so snoozing one brings the next one in, and the count is true. `keys` is what that
     last row stands for, for "Snooze all" and for what is new. */
  function firstOf(list, keyOf, max, make) {
    const open = list.filter((x) => !isDismissed(keyOf(x)));
    const rows = open.slice(0, max).map((x) => Object.assign({ key: keyOf(x) }, make(x)));
    alerts.push(...rows);
    const rest = open.slice(max);
    if (rest.length) alerts.push({ type: rows[0].type, icon: rows[0].icon, title: '', body: t('dash.more_n', { n: rest.length }), n: rest.length, keys: rest.map(keyOf), action: rows[0].action });
  }

  // 1. Overdue orders
  const overdue = printLog.filter(o =>
    o.dueDate && KhaytOrderStatus.isOpen(o) &&
    new Date(o.dueDate + 'T00:00:00') < today
  ).sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));   // the longest late first: only eight show
  // `name` and `sub` are the refined look's two lines; the other looks read `title` and `body`.
  const customerOf = (o) => { const c = biz && o.clientId ? clients.find((x) => x && x.id === o.clientId) : null; return c ? localName(c) : (biz && o.client) || ''; };
  firstOf(overdue, (o) => 'overdue:' + o.id, 8, (o) => ({
    type: 'overdue', icon: '🔴',
    title: t('notif.overdue') || 'Overdue',
    body:  o.project || jobRef(o),
    sub:   [customerOf(o), counted('dash.days_late', Math.round((today - new Date(o.dueDate + 'T00:00:00')) / 86400000))].filter(Boolean).join(' · '),
    action() { switchTab('queue-tab'); }
  }));

  // 2. Expiring quotes (≤ 2 days) — commerce only.
  if (biz) {
    const expiringQuotes = printLog
      .filter(o => o.status === 'quote' && o.quoteExpiresAt)
      .filter(o => Math.round((new Date(o.quoteExpiresAt + 'T00:00:00') - today) / 86400000) <= 2);
    firstOf(expiringQuotes, (o) => 'quote:' + o.id, 5, (o) => {
      const d = Math.round((new Date(o.quoteExpiresAt + 'T00:00:00') - today) / 86400000);
      return {
        type: 'quote', icon: '📋',
        title: t('notif.quote_expiring') || 'Quote expiring',
        body:  `${o.project || jobRef(o)} — ${d <= 0 ? (t('oe.due_overdue', {n: Math.abs(d)}) || 'expired') : d + 'd left'}`,
        action() { switchTab('logs-tab'); }
      };
    });
  }

  // 3. Low stock spools
  const lowSpools = inventory.filter(i =>
    i.weight <= (i.reorderPoint ?? settings.lowStockThreshold ?? 200)
  );
  firstOf(lowSpools, (spool) => 'stock:' + spool.id, 6, (spool) => ({
    type: 'stock', icon: '🧵',
    title: t('notif.low_stock') || 'Low stock',
    body:  `${spool.material} — ${Math.round(spool.weight)}g remaining`,
    action() { switchTab('inventory-tab'); }
  }));

  // 4. Machines due for service
  for (const m of machines) {
    const svc = machineServiceStatus(m);
    if (svc.due || svc.warning) {
      const key = 'service:' + m.id;
      if (!isDismissed(key)) {
        alerts.push({
          key, stage: svc.due ? 'due' : 'soon',
          type: 'service', icon: '🔧',
          title: svc.due ? (t('notif.service_due') || 'Service due') : (t('notif.service_soon') || 'Service soon'),
          body:  m.name,
          name:  m.name, sub: svc.due ? t('notif.service_due') : t('notif.service_soon'),
          action() { switchTab('settings-tab'); }
        });
      }
    }
  }

  // 4b. Recurring maintenance tasks due/overdue (hours- or date-based)
  if (typeof KhaytMaintenance !== 'undefined' && Array.isArray(machMaintTasks) && machMaintTasks.length) {
    const hoursByMachine = {};
    for (const m of machines) hoursByMachine[m.id] = machineHoursMeter(m.id);
    const machineName = (id) => (machines.find(m => m.id === id) || {}).name || '';
    // `machines` as the 4th argument: a retired (or deleted) printer's tasks are not due.
    for (const task of KhaytMaintenance.dueTasks(machMaintTasks, hoursByMachine, Date.now(), machines)) {
      const key = 'mtask:' + task.id;
      if (isDismissed(key)) continue;
      const overdue = KhaytMaintenance.statusWord(task) === 'overdue';
      alerts.push({
        key, stage: overdue ? 'overdue' : 'due',
        type: 'service', icon: '🔧',
        title: (overdue ? (t('notif.maint_overdue') || 'Maintenance overdue')
                        : (t('notif.maint_due') || 'Maintenance due')) + ': ' + (task.name || ''),
        body: machineName(task.machineId),
        name: task.name || t('notif.maint_due'), sub: [machineName(task.machineId), overdue ? t('notif.maint_overdue') : t('notif.maint_due')].filter(Boolean).join(' · '),
        action() { switchTab('settings-tab'); },
      });
    }
  }

  // 4c. Recurring-order subscriptions due (robust date logic via lib/subscriptions,
  // over the existing per-client recurring config — reminder only, operator fulfils).
  if (biz && typeof KhaytSubscriptions !== 'undefined' && Array.isArray(clients)) {
    const subView = clients
      .filter(c => c.recurring && c.recurring.enabled && !c.recurring.paused && c.recurring.nextDue)
      .map(c => ({ id: c.id, status: 'active', interval: c.recurring.interval || 'monthly', nextRunAt: c.recurring.nextDue, _name: c.name }));
    for (const sub of KhaytSubscriptions.selectDueSubscriptions(subView, Date.now())) {
      const key = 'recurdue:' + sub.id;
      if (isDismissed(key)) continue;
      alerts.push({
        key, type: 'service', icon: '🔁',
        title: t('notif.recurring_due') || 'Recurring order due',
        body: sub._name || '',
        name: sub._name || t('notif.recurring_due'), sub: sub._name ? t('notif.recurring_due') : '',
        action() { switchTab('clients-tab'); },
      });
    }
  }

  // 4d. Installment payments due/overdue (per-order plans; existing instalments + lib).
  if (biz && typeof KhaytPaymentPlan !== 'undefined') {
    const today = Date.now();
    for (const o of printLog) {
      if (!o || !Array.isArray(o.instalments) || !o.instalments.length) continue;
      if (typeof payStatus === 'function' && payStatus(o) === 'paid') continue;
      // The rows still owed (lib/payment-plan.js dueRows over allocate): a row
      // already paid for by money recorded outside the plan is never chased.
      // With the shop's settings and the book (money fuzz p2): a job settled another way is not chased.
      const due = KhaytPaymentPlan.dueRows(o, today, { settings, orders: printLog, clients: typeof clients !== 'undefined' ? clients : [] });
      if (!due.length) continue;
      const key = 'instdue:' + o.id;
      if (isDismissed(key)) continue;
      alerts.push({
        key, stage: String(due.length), type: 'overdue', pay: true, icon: '💸',
        name: o.orderName || o.project || jobRef(o), sub: customerOf(o),
        title: t('notif.installment_due') || 'Installment due',
        body: (o.orderName || o.project || jobRef(o)) + ' · ' + due.length,
        action() { switchTab('logs-tab'); },
      });
    }
  }

  // 5. Stale orders (uses existing helper)
  firstOf(typeof getStaleOrders === 'function' ? getStaleOrders() : [], (o) => 'stale:' + o.id, 5, (o) => ({
    type: 'stale', icon: '⚠️',
    title: t('notif.stale_order') || 'Order stalled',
    body:  `${o.project || jobRef(o)} — ${t('queue.' + o.status) || o.status}`,
    name:  o.project || jobRef(o), sub: [customerOf(o), t('queue.' + o.status) || o.status].filter(Boolean).join(' · '),
    action() { switchTab('queue-tab'); }
  }));

  // 6. Consumables low stock
  const lowCons = consumables.filter(c => c.minStock > 0 && c.stock <= c.minStock);
  firstOf(lowCons, (c) => 'cons:' + (c.id || c.name), 4, (c) => ({
    type: 'stock', icon: '📦',
    title: t('notif.low_consumable') || 'Low consumable',
    body:  `${c.name} — ${c.stock} ${c.unit || ''}`,
    action() { switchTab('inventory-tab'); }
  }));

  // 7. Recurring order reminders — commerce only.
  if (biz) clients.filter(c => c.recurring?.enabled && c.recurring?.intervalDays).forEach(c => {
    const lastOrder = printLog.filter(o => o.clientId === c.id)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0];
    if (!lastOrder) return;
    const daysSince = Math.floor((Date.now() - new Date(lastOrder.date).getTime()) / 86400000);
    const due = daysSince >= c.recurring.intervalDays;
    if (!due) return;
    const key = 'recurring:' + c.id;
    if (isDismissed(key)) return;
    alerts.push({
      key,
      type: 'recurring',
      icon: '🔄',
      title: t('notif.group_recurring') || 'Recurring Orders',
      body: t('notif.recurring_due_body', { name: localName(c), days: daysSince }),
      dismissKey: key,
      clientId: c.id,
      action() { logClientFilter = c.id; switchTab('queue-tab'); logPrint && logPrint(); }
    });
  });

  return alerts;
}

const noticeCount = (alerts) => alerts.reduce((n, a) => n + (a.n || 1), 0);

/** "5 days late", in the language's own plural. */
function counted(key, n) {
  let form = 'other';
  try { form = new Intl.PluralRules(i18n.current).select(n); } catch (_) { /* the plain text */ }
  const k = key + '_' + form, v = t(k, { n });
  return v && v !== k ? v : t(key, { n });
}
const noticesText = (n) => counted('notif.count', n);

/* What this computer has already shown in the open list. A key that is gone is dropped, so a notice
   that comes back is new again; a stage (service soon, then due) makes a known one new. */
const NOTIF_SEEN = 'khayt.notifSeen.v1';
const seenKeys = (alerts) => alerts.flatMap((a) => a.keys || [a.stage ? a.key + '/' + a.stage : a.key]);
function readSeen() {
  try { const v = JSON.parse(localStorage.getItem(NOTIF_SEEN)); return new Set(Array.isArray(v) ? v : []); } catch (_) { return new Set(); }
}
function writeSeen(keys) {
  try { localStorage.setItem(NOTIF_SEEN, JSON.stringify(keys)); } catch (_) { /* only the dot depends on it */ }
}

function updateNotifBadge() {
  const badge = $('#notifBadge');
  if (!badge) return;
  const alerts = buildNotifications(), count = noticeCount(alerts), keys = seenKeys(alerts);
  // The refined look has no number on the bar: a dot, and only when something new has come.
  const dot = document.body.classList.contains('khayt-workbench');
  const seen = readSeen(), known = keys.filter((k) => seen.has(k));
  if (known.length !== seen.size) writeSeen(known);
  const fresh = known.length < keys.length;
  badge.classList.toggle('is-dot', dot);
  badge.style.display = (dot ? fresh : count > 0) ? '' : 'none';
  badge.textContent = dot || !count ? '' : count > 99 ? '99+' : String(count);
  // The number is for the eye: the button says it.
  badge.setAttribute('aria-hidden', 'true');
  const said = [t('notif.title'), count ? noticesText(count) : t('notif.all_clear'), dot && fresh ? t('notif.has_new') : ''];
  $('#btnNotifBell')?.setAttribute('aria-label', said.filter(Boolean).join(t('notif.sep')));
}
if (typeof document !== 'undefined' && document.addEventListener) {
  // The name holds a count, so no `data-i18n-aria` writes it: this does.
  document.addEventListener('languagechange', () => { if (typeof settings !== 'undefined' && settings) updateNotifBadge(); });
}

function setNotifBellExpanded(open) {
  const bell = $('#btnNotifBell');
  if (bell) bell.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function openNotifPanel() {
  const panel = $('#notifPanel');
  if (!panel) return;
  if (panel.style.display !== 'none') {
    panel.style.display = 'none';
    setNotifBellExpanded(false);
    return;
  }

  const alerts = buildNotifications();
  writeSeen(seenKeys(alerts));
  updateNotifBadge();

  const html = HT().html;
  if (alerts.length === 0) {
    panel.innerHTML = html`<div style="padding:24px 16px;text-align:center;color:var(--text-muted);font-size:13px;">
      ${document.body.classList.contains('khayt-workbench') ? '' : '✅ '}${t('notif.all_clear') || 'All clear — no active alerts'}
    </div>`;
    panel.style.display = 'block';
    setNotifBellExpanded(true);
    return;
  }

  if (document.body.classList.contains('khayt-workbench')) { openRefinedList(panel, alerts); return; }

  // Group by type
  const groups = [
    { key: 'overdue',    label: t('notif.group_overdue')    || 'Overdue Orders' },
    { key: 'quote',      label: t('notif.group_quotes')     || 'Expiring Quotes' },
    { key: 'stock',      label: t('notif.group_stock')      || 'Low Stock' },
    { key: 'service',    label: t('notif.group_service')    || 'Machine Service' },
    { key: 'recurring',  label: t('notif.group_recurring')  || 'Recurring Orders' },
    { key: 'stale',   label: t('notif.group_stale')   || 'Stalled Orders' },
  ];

  // Alert titles and bodies are plain text; they are escaped here, once.
  const parts = [html`<div style="display:flex;align-items:baseline;gap:8px;padding:10px 14px 6px;font-size:13px;font-weight:700;border-bottom:1px solid var(--border-soft);">
    <span aria-hidden="true">🔔</span> ${t('notif.title') || 'Notifications'}
    <span style="margin-inline-start:auto;font-size:11px;font-weight:400;color:var(--text-muted);">${noticesText(noticeCount(alerts))}</span>
  </div>`];

  for (const g of groups) {
    const items = alerts.filter(a => a.type === g.key);
    if (items.length === 0) continue;
    parts.push(html`<div style="padding:6px 14px 2px;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);">${g.label}</div>`);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const newOrderBtn = item.type === 'recurring' && item.clientId
        ? html`<button type="button" class="btn small ghost notif-new-order-btn" data-client="${item.clientId}" style="font-size:11px;padding:2px 6px;margin-inline-end:4px;">${t('common.new_order') || 'New Order'}</button>`
        : '';
      parts.push(html`<div class="notif-row" data-notif-idx="${alerts.indexOf(item)}"
        style="display:flex;align-items:flex-start;gap:10px;padding:9px 14px;cursor:pointer;border-bottom:1px solid var(--border-soft);transition:background .1s;">
        <span style="font-size:15px;flex-shrink:0;margin-top:1px;">${String(item.icon || '')}</span>
        <div style="flex:1;overflow:hidden;">
          ${item.title ? html`<div style="font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px;">${item.title}</div>` : ''}
          <div style="font-size:12.5px;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${item.body}</div>
        </div>
        ${newOrderBtn}
        ${item.key ? html`<button type="button" class="btn small ghost notif-dismiss-btn" data-key="${item.key}" title="${t('notif.dismiss') || 'Snooze until tomorrow'}" style="font-size:11px;padding:2px 6px;margin-inline-end:4px;" aria-label="${t('notif.dismiss') || 'Snooze until tomorrow'}"><span aria-hidden="true">✕</span></button>` : ''}
        <span style="font-size:11px;color:var(--primary);flex-shrink:0;padding-top:2px;">${t('notif.go') || 'Go →'}</span>
      </div>`);
    }
  }

  parts.push(html`<div style="padding:8px 14px;border-top:1px solid var(--border-soft);text-align:center;">
    <button class="btn small ghost" id="notifDismissAll">${t('notif.dismiss_all') || 'Snooze all for today'}</button>
  </div>`);

  panel.innerHTML = html`${parts}`;
  panel.style.display = 'block';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', (t('notif.title') || 'Notifications') + t('notif.sep') + noticesText(noticeCount(alerts)));
  setNotifBellExpanded(true);

  // Attach click handlers
  panel.querySelectorAll('.notif-row').forEach(row => {
    const idx = parseInt(row.dataset.notifIdx, 10);
    row.addEventListener('mouseenter', () => row.style.background = 'var(--bg-elev)');
    row.addEventListener('mouseleave', () => row.style.background = '');
    row.addEventListener('click', () => {
      panel.style.display = 'none';
      setNotifBellExpanded(false);
      if (alerts[idx]) alerts[idx].action();
    });
  });

  panel.querySelectorAll('.notif-new-order-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      panel.style.display = 'none';
      logClientFilter = btn.dataset.client || '';
      switchTab('calculator-tab');
    });
  });

  panel.querySelectorAll('.notif-dismiss-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      snooze([btn.dataset.key]);
      panel.style.display = 'none';   // it is a toggle: the list stays open, without this row
      openNotifPanel();
    });
  });

  panel.querySelector('#notifDismissAll')?.addEventListener('click', () => {
    snooze(alerts.flatMap((a) => a.keys || [a.key]));
    panel.style.display = 'none';
  });
}

/** Hidden until tomorrow, eight in the morning. */
function snooze(keys) {
  const until = new Date();
  until.setDate(until.getDate() + 1);
  until.setHours(8, 0, 0, 0);
  if (!settings.dismissedNotifs) settings.dismissedNotifs = {};
  for (const k of keys) settings.dismissedNotifs[k] = until.toISOString();
  saveAll();
  updateNotifBadge();
}

/**
 * The open list in the refined look (approved Dec 25): what it is about first, under it who and how late; Today's small dot
 * for a mark. Every row and every ✕ is a button, so the keyboard reaches them all.
 */
function openRefinedList(panel, alerts) {
  const html = HT().html;
  const groups = [
    ['dash.late_jobs', (a) => a.type === 'overdue' && !a.pay], ['notif.installment_due', (a) => a.pay], ['notif.group_quotes', (a) => a.type === 'quote'],
    ['notif.group_stock', (a) => a.type === 'stock'], ['notif.group_service', (a) => a.type === 'service'],
    ['notif.group_recurring', (a) => a.type === 'recurring'], ['notif.group_stale', (a) => a.type === 'stale'],
  ];
  const row = (a) => html`<li class="nl-row${a.type === 'overdue' ? ' is-late' : ''}">
    <span class="td-dot" aria-hidden="true"></span>
    <button type="button" class="nl-main" data-at="${alerts.indexOf(a)}"><bdi class="nl-name">${a.name || a.body}</bdi>${a.sub ? html`<span class="nl-sub">${a.sub}</span>` : ''}</button>
    ${a.type === 'recurring' && a.clientId ? html`<button type="button" class="nl-new" data-client="${a.clientId}">${t('common.new_order')}</button>` : ''}
    ${a.key ? html`<button type="button" class="nl-hide" data-key="${a.key}" title="${t('notif.dismiss')}" aria-label="${t('notif.dismiss') + t('notif.sep') + (a.name || a.body)}"><span aria-hidden="true">×</span></button>` : ''}
  </li>`;
  const parts = groups.map(([label, is]) => [label, alerts.filter(is)]).filter(([, list]) => list.length)
    .map(([label, list]) => html`<h3 class="nl-group">${t(label)}</h3><ul class="nl-rows">${list.map(row)}</ul>`);
  panel.innerHTML = html`<div class="nl"><div class="nl-head"><h2>${t('notif.title')}</h2><span>${noticesText(noticeCount(alerts))}</span></div>
    ${parts}<div class="nl-foot"><button type="button" id="notifDismissAll">${t('notif.dismiss_all')}</button></div></div>`;
  panel.style.display = 'block';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', t('notif.title') + t('notif.sep') + noticesText(noticeCount(alerts)));
  setNotifBellExpanded(true);
  const close = () => { panel.style.display = 'none'; setNotifBellExpanded(false); };
  panel.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); $('#btnNotifBell')?.focus(); } };
  panel.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    e.stopPropagation();   // the row may be gone by the time the page asks where the click was
    if (b.id === 'notifDismissAll') { snooze(alerts.flatMap((a) => a.keys || [a.key])); close(); $('#btnNotifBell')?.focus(); return; }
    if (b.dataset.client != null) { close(); logClientFilter = b.dataset.client; switchTab('calculator-tab'); return; }
    if (b.dataset.at != null) { close(); alerts[+b.dataset.at]?.action(); return; }
    const at = [...panel.querySelectorAll('.nl-hide')].indexOf(b), top = panel.scrollTop;
    snooze([b.dataset.key]);
    panel.style.display = 'none';
    openNotifPanel();   // the list stays open, without this row
    panel.scrollTop = top;
    const next = [...panel.querySelectorAll('.nl-hide')];
    (next[Math.min(at, next.length - 1)] || $('#btnNotifBell'))?.focus();
  };
}

function updateTabBadges() {
  // Queue tab: count all active (non-completed, non-quote) orders
  const activeCount = printLog.filter(o => KhaytOrderStatus.isOpen(o)).length;
  const queueTabBtn = document.querySelector('.tab-btn[data-tab="queue-tab"]');
  if (queueTabBtn) {
    let badge = queueTabBtn.querySelector('.tab-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'tab-badge';
      badge.style.cssText = 'display:inline-block;min-width:16px;padding:0 4px;height:16px;line-height:16px;border-radius:8px;font-size:10px;font-weight:700;background:var(--primary);color:#fff;margin-inline-start:4px;text-align:center;vertical-align:middle;';
      queueTabBtn.appendChild(badge);
    }
    badge.textContent = activeCount > 0 ? String(activeCount) : '';
    badge.style.display = activeCount > 0 ? 'inline-block' : 'none';
  }
  // Overdue orders badge on logs tab
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const overdueCount = printLog.filter(o => o.dueDate && !KhaytOrderStatus.isFinished(o) && o.status !== 'cancelled' && new Date(o.dueDate + 'T00:00:00') < today).length;
  const logsTabBtn = document.querySelector('.tab-btn[data-tab="logs-tab"]');
  if (logsTabBtn) {
    let badge = logsTabBtn.querySelector('.tab-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'tab-badge';
      badge.style.cssText = 'display:inline-block;min-width:16px;padding:0 4px;height:16px;line-height:16px;border-radius:8px;font-size:10px;font-weight:700;background:var(--danger);color:#fff;margin-inline-start:4px;text-align:center;vertical-align:middle;';
      logsTabBtn.appendChild(badge);
    }
    badge.textContent = overdueCount > 0 ? String(overdueCount) : '';
    badge.style.display = overdueCount > 0 ? 'inline-block' : 'none';
  }
}


/* ============================================================
   Due-date desktop notifications
   ============================================================ */
async function checkDueDateNotifications() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'denied') return;
  if (Notification.permission === 'default') {
    await Notification.requestPermission();
  }
  if (Notification.permission !== 'granted') return;

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const active = printLog.filter(o => o.dueDate && !KhaytOrderStatus.isFinished(o) && o.status !== 'cancelled');

  const overdue = active.filter(o => new Date(o.dueDate + 'T00:00:00') < today);
  const dueToday = active.filter(o => {
    const d = new Date(o.dueDate + 'T00:00:00');
    return Math.round((d - today) / 86400000) === 0;
  });
  const dueTomorrow = active.filter(o => {
    const d = new Date(o.dueDate + 'T00:00:00');
    return Math.round((d - today) / 86400000) === 1;
  });

  const bizName = shopField('biz') || 'Khayt';

  if (overdue.length > 0) {
    new Notification(t('notif.overdue_title', { n: overdue.length }), {
      body: overdue.slice(0, 3).map(o => o.project || jobRef(o)).join(', ') + (overdue.length > 3 ? ` +${overdue.length - 3}` : ''),
      tag:  'hub-overdue'
    });
  }
  if (dueToday.length > 0) {
    new Notification(t('notif.due_today_title', { n: dueToday.length }), {
      body: dueToday.map(o => o.project || jobRef(o)).join(', '),
      tag:  'hub-due-today'
    });
  }
  if (dueTomorrow.length > 0) {
    new Notification(t('notif.due_tomorrow_title', { n: dueTomorrow.length }), {
      body: dueTomorrow.map(o => o.project || jobRef(o)).join(', '),
      tag:  'hub-due-tomorrow'
    });
  }

  // Expiring quotes (≤ 1 day remaining, not yet reminded this session)
  if (!checkDueDateNotifications._quotesReminded) checkDueDateNotifications._quotesReminded = new Set();
  const expiringQuotes = printLog.filter(o => {
    if (o.status !== 'quote' || !o.quoteExpiresAt) return false;
    const daysLeft = Math.round((new Date(o.quoteExpiresAt + 'T00:00:00') - today) / 86400000);
    return daysLeft <= 1;
  });
  for (const q of expiringQuotes) {
    if (checkDueDateNotifications._quotesReminded.has(q.id)) continue;
    checkDueDateNotifications._quotesReminded.add(q.id);
    const daysLeft = Math.round((new Date(q.quoteExpiresAt + 'T00:00:00') - today) / 86400000);
    const msg = daysLeft < 0
      ? `Quote ${jobRef(q)} for "${q.project}" expired ${Math.abs(daysLeft)} day(s) ago`
      : `Quote ${jobRef(q)} for "${q.project}" expires ${daysLeft === 0 ? 'today' : 'tomorrow'}`;
    toast(msg, 'warning', 6000);
  }
}





  const api = {
    getStaleOrders,
    buildNotifications,
    updateNotifBadge,
    openNotifPanel,
    updateTabBadges,
    checkDueDateNotifications,
  };

  Object.assign(global, api);
  global.KhaytNotifications = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
