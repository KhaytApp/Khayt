/**
 * Production queue: Kanban board, machine queues, drag-reorder, live printer status.
 */
(function (global) {
/* C2: chart text drawn in SVG reads its type role (renderer/css/design-scale.css) the way CSS
 * would, so the type-scale ratchet sees it; without the roles (tests, Bed Ready) the old size. */
const _kFs = (role, fallback) => {
  try {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--fs-${role}`));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch { return fallback; }
};
// Bed Ready swaps decorative emoji for its bespoke drafting glyphs (evaluated at render time);
/* `_kIco` = icon only, `_kIcoL` adds a trailing space before a label.
 *
 * Khayt used to keep the emoji here, exactly as printfiles.js did: the flavour's
 * own set or nothing, so every Khayt screen fell through to the glyph. It asks
 * the shared line icons first now (renderer/icons.js), which is what that file
 * has always said should happen. `emoji` is the last resort for a name neither
 * set draws, and is optional — a call with no emoji gets an empty string rather
 * than the word "undefined", which is what the old signature did. */
const _kBdr = (typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset.app === 'bedready');
function _kGlyph(name, emoji, size) {
  if (_kBdr && window.BedReadyIcons) return `<span class="br-ico">${window.BedReadyIcons.get(name, size || 15)}</span>`;
  const svg = (typeof window !== 'undefined' && window.KhaytIcons) ? window.KhaytIcons.icon(name, size || 15) : '';
  if (svg) return `<span class="pf-ico" aria-hidden="true">${svg}</span>`;
  return emoji || '';
}
function _kIco(name, emoji, size) { return _kGlyph(name, emoji, size); }
function _kIcoL(name, emoji, size) { const g = _kGlyph(name, emoji, size); return g ? (/^<span/.test(g) ? g : g + ' ') : ''; }
function _kStateClass(s) {
  const PA = (typeof KhaytPrinterActivity !== 'undefined') ? KhaytPrinterActivity : null;
  const st = PA ? PA.machineStatus({ printerApi: { type: 'polled' } }, { state: s.state, progress: s.progress }) : null;
  if (st && st.cls) {
    if (st.link !== 'online') return 'error';
    if (st.activity === 'printing' || st.activity === 'paused') return 'printing';
    if (st.activity === 'error') return 'error';
    return 'idle';
  }
  // A word no table knows: the old rule, exactly.
  const w = String(s.state || '').toLowerCase();
  return w.includes('print') ? 'printing' : w.includes('error') ? 'error' : 'idle';
}

function updateKanbanLiveStatus() {
  if (typeof renderNextUp === 'function' && document.getElementById('queue-tab')?.classList.contains('active')) renderNextUp();
  // The band reads the same poll: a print's time left moves its block every refresh.
  if (typeof renderMachineBand === 'function' && document.getElementById('queue-tab')?.classList.contains('active')) renderMachineBand();
  const cards = document.querySelectorAll('.printer-live-status[data-machine-id]');
  cards.forEach(el => {
    const mid = el.dataset.machineId;
    const s = machineStatusCache[mid];
    if (!s || s.error) {
      // A printer that moved gets the reason rather than the errno — see the
      // dashboard tile, which reads the same annotation from the same cache.
      const hint = (typeof KhaytPrinterRelocate !== 'undefined')
        ? KhaytPrinterRelocate.relocationHint(s) : null;
      const text = hint ? t('mach.moved_found', { host: hint.to }) : (s && s.error);
      el.innerHTML = text
        ? `<span style="color:var(--${hint ? 'warning' : 'danger'});font-size:var(--fs-eyebrow, 10px);">${_kIcoL('alert', '⚠', 12)}${escapeHtml(text)}</span>`
        : '';
      return;
    }
    const pct = Math.min(100, Math.max(0, Math.round(+s.progress || 0)));
    // The badge's colour from the one closed set (lib/printer-activity.js,
    // C2): a paused, preparing or homing printer is busy, never "idle"; a
    // failed one needs a person. The text stays the printer's own word.
    const stateClass = _kStateClass(s);
    const etaStr = s.timeRemaining ? (() => {
      const mins = Math.round(s.timeRemaining / 60);
      return mins > 60 ? t('board.hours_minutes', { h: Math.floor(mins/60), m: mins%60 }) : t('board.minutes', { m: mins });
    })() : null;
    // "· Ends 2:04 PM" after the time left, from the same figure (lib/ends-at.js).
    const ends = etaStr && typeof KhaytEndsAtView !== 'undefined' ? KhaytEndsAtView.endsAtFor(s) : '';
    el.innerHTML = `
      <div class="live-status-bar"><div class="live-progress" style="width:${pct}%"></div></div>
      <span class="live-state-badge ${escapeHtml(stateClass)}">${escapeHtml(s.state || '')}</span>
      <span style="font-size:var(--fs-eyebrow, 10px);color:var(--text-muted);">${pct}%</span>
      ${(s.tempNozzle || s.tempBed) ? `<span class="live-temp">${s.tempNozzle ? Math.round(s.tempNozzle) + '°' : '?'}/${s.tempBed ? Math.round(s.tempBed) + '°' : '?'}</span>` : ''}
      ${etaStr ? `<span class="live-eta">${escapeHtml(t('mach.api_eta'))}: ${escapeHtml(etaStr)}</span>` : ''}${ends ? ` <span class="live-eta live-ends">· ${escapeHtml(ends)}</span>` : ''}`;
  });
}

let _kanbanDraggingId = null;
let _kanbanTimerPrintingCount = -1;

// Manual drag-reorder position is scoped to the column it was set in: an order
// that moves to another column (e.g. a QC-fail requeued to pending) must not keep
// a low position and jump the new column's queue.
function kanbanQueuePos(o, col) {
  return o.queueCol === col && typeof o.queuePos === 'number' ? o.queuePos : 9999;
}

/**
 * Order the cards within one kanban column: priority level first (urgent > high >
 * normal), then the owner's manual drag order.
 *
 * The queuePos tiebreaker applies to EVERY column. It used to apply only to `pending`,
 * while the drop handler wrote queuePos/queueCol for whichever column the card was
 * dropped in — so a drag in the other five columns was persisted to disk and then
 * silently reverted on the next render.
 */
function sortColumnOrders(items, status) {
  return [...(items || [])].sort((a, b) => {
    const pd = prioritySortValue(a) - prioritySortValue(b);
    if (pd !== 0) return pd;
    return kanbanQueuePos(a, status) - kanbanQueuePos(b, status);
  });
}

/**
 * A drop is far easier to make by accident than a menu pick, and a move sends what that stage owes
 * AT ONCE: the customer's message, Telegram, the webhooks, and on Completed the filament and
 * packaging deduction. Undo puts the job and the stock back but cannot call a message back. So a
 * drag asks first, naming the job and the stage (#2928 review, Dec 3). Resolves true to move.
 * Where the app's own dialog is not loaded, the move goes ahead (Bed Ready sends no messages).
 */
function kanbanConfirmDragMove(id, status, container) {
  if (typeof confirmModal !== 'function') return Promise.resolve(true);
  const o = (typeof printLog !== 'undefined' ? printLog : []).find((x) => x && x.id === id);
  const head = container && typeof container.closest === 'function' ? container.closest('.kanban-col') : null;
  const label = head && head.querySelector ? head.querySelector('h3 [data-i18n]') : null;
  const stage = (label && label.textContent && label.textContent.trim()) || status;
  // The job as a person knows it: its name, else its number (jobRef), never its internal id.
  const job = (o && o.project) || (o && typeof jobRef === 'function' ? jobRef(o) : '') || '';
  return Promise.resolve(confirmModal(t('board.drag_confirm', { job, stage }), { okText: t('board.drag_move') }))
    .then((ok) => !!ok, () => false);
}

/** Is the card being dragged a job from a column other than `status`? */
function kanbanDragFromOtherColumn(status) {
  if (!_kanbanDraggingId) return false;
  const o = (typeof printLog !== 'undefined' ? printLog : []).find((x) => x && x.id === _kanbanDraggingId);
  return !!o && o.status !== status;
}

function setupKanbanDrag() {
  _kanbanDraggingId = null;
  const cols = ['pending', 'on_hold', 'printing', 'post', 'qc', 'completed'];
  cols.forEach(status => {
    const container = $('#list-' + status);
    if (!container) return;
    const cards = container.querySelectorAll('.kanban-card[draggable="true"]');
    cards.forEach(card => {
      card.addEventListener('dragstart', (e) => {
        _kanbanDraggingId = card.dataset.orderId;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', _kanbanDraggingId);
      });
      // CLICKING A CARD OPENS ITS JOB (UI review Dec 13), as a row in the list view does (queue-list.js):
      // never a click on a control inside it (Start, Pay, the timeline...), nor the click a drag ends on.
      card.addEventListener('click', (e) => {
        if (e.target.closest('button, a, input, select, textarea, label, summary')) return;
        if (card.classList.contains('dragging') || _kanbanDraggingId) return;
        if (typeof openJobPage === 'function') openJobPage(card.dataset.orderId);
      });
      // And from the keyboard: the card takes focus (tabindex), Enter or Space opens it.
      card.addEventListener('keydown', (e) => {
        if (e.target !== card || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        if (typeof openJobPage === 'function') openJobPage(card.dataset.orderId);
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        document.querySelectorAll('.kanban-col-drop').forEach((el) => el.classList.remove('kanban-col-drop'));
        container.querySelectorAll('.kanban-drop-indicator').forEach(el => el.remove());
        container.querySelectorAll('.kanban-drag-over').forEach(el => el.classList.remove('kanban-drag-over'));
        _kanbanDraggingId = null;
      });
    });

    container.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      container.querySelectorAll('.kanban-drop-indicator').forEach(el => el.remove());
      container.querySelectorAll('.kanban-drag-over').forEach(el => el.classList.remove('kanban-drag-over'));
      // From another column: the whole column is the target (a move to this stage), not a slot.
      if (kanbanDragFromOtherColumn(status)) { container.classList.add('kanban-col-drop'); return; }
      const target = e.target.closest('.kanban-card[draggable="true"]');
      if (!target || target.dataset.orderId === _kanbanDraggingId) return;
      target.classList.add('kanban-drag-over');
      const rect = target.getBoundingClientRect();
      const mid  = rect.top + rect.height / 2;
      const indicator = document.createElement('div');
      indicator.className = 'kanban-drop-indicator';
      if (e.clientY < mid) {
        target.parentNode.insertBefore(indicator, target);
      } else {
        target.parentNode.insertBefore(indicator, target.nextSibling);
      }
    });

    container.addEventListener('dragleave', (e) => {
      if (!container.contains(e.relatedTarget)) {
        container.classList.remove('kanban-col-drop');
        container.querySelectorAll('.kanban-drop-indicator').forEach(el => el.remove());
        container.querySelectorAll('.kanban-drag-over').forEach(el => el.classList.remove('kanban-drag-over'));
      }
    });

    container.addEventListener('drop', (e) => {
      e.preventDefault();
      container.querySelectorAll('.kanban-drop-indicator').forEach(el => el.remove());
      container.querySelectorAll('.kanban-drag-over').forEach(el => el.classList.remove('kanban-drag-over'));
      container.classList.remove('kanban-col-drop');
      if (!_kanbanDraggingId) return;
      // DROPPED ON ANOTHER COLUMN: the job moves to that stage, by the same path as the card's
      // menu (updateStatus: the stage rules, the actual time and grams on completing, Undo).
      // Dragging between columns did nothing before (feature review, Dec 3).
      if (kanbanDragFromOtherColumn(status)) {
        const id = _kanbanDraggingId;
        _kanbanDraggingId = null;
        kanbanConfirmDragMove(id, status, container).then((ok) => {
          if (ok && typeof updateStatus === 'function') updateStatus(id, status);
        });
        return;
      }
      const target = e.target.closest('.kanban-card[draggable="true"]');
      if (!target || target.dataset.orderId === _kanbanDraggingId) return;
      const colOrders = printLog.filter(o => o.status === status)
        .sort((a, b) => kanbanQueuePos(a, status) - kanbanQueuePos(b, status));
      const dragIdx   = colOrders.findIndex(o => o.id === _kanbanDraggingId);
      const targetIdx = colOrders.findIndex(o => o.id === target.dataset.orderId);
      if (dragIdx < 0 || targetIdx < 0) return;
      const rect = target.getBoundingClientRect();
      const insertBefore = e.clientY < rect.top + rect.height / 2;
      const reordered = colOrders.filter(o => o.id !== _kanbanDraggingId);
      const dragged = colOrders[dragIdx];
      const newIdx = reordered.findIndex(o => o.id === target.dataset.orderId);
      const insertAt = insertBefore ? newIdx : newIdx + 1;
      reordered.splice(insertAt, 0, dragged);
      // What each card held before, so a slipped drag is one Undo away (the
      // Mac's job moves take back the same way).
      const before = colOrders.map((o) => [o, o.queuePos, o.queueCol]);
      reordered.forEach((o, i) => { o.queuePos = i; o.queueCol = status; });
      saveAll();
      renderKanban();
      toast(t('kan.reordered'), 'success', 5000, {
        undo: () => {
          for (const [o, pos, col] of before) {
            if (pos === undefined) delete o.queuePos; else o.queuePos = pos;
            if (col === undefined) delete o.queueCol; else o.queueCol = col;
          }
          saveAll(); renderKanban();
        },
      });
    });
  });
}

function kanbanUrgencyScore(o) {
  const today0 = new Date(); today0.setHours(0,0,0,0);
  if (!o.dueDate) return 10000 + (+o.printTime || 0);
  const due = new Date(o.dueDate + 'T00:00:00');
  const diff = Math.round((due - today0) / 86400000);
  if (diff < 0)   return diff - 1000;  // overdue: most negative = most urgent
  if (diff === 0) return 0;
  if (diff <= 3)  return diff;
  return diff + (+o.printTime || 0) * 0.01;
}


function studioKanbanProgress(log) {
  if (log.status !== 'printing' || !(+log.printTime > 0)) return null;
  const start = new Date(log.printingStartedAt || log.timerStart || Date.now()).getTime();
  return Math.min(99, Math.round((Date.now() - start) / (+log.printTime * 3600000) * 100));
}

function studioKanbanDuePill(log, status) {
  if (!log.dueDate || status === 'completed' || status === 'delivered' || status === 'cancelled') return '';
  const today0 = new Date();
  today0.setHours(0, 0, 0, 0);
  const due = new Date(log.dueDate + 'T00:00:00');
  const diff = Math.round((due - today0) / 86400000);
  let label;
  let urgent = false;
  if (diff < 0) {
    label = t('dash.overdue') || 'Overdue';
    urgent = true;
  } else if (diff === 0) {
    label = t('oe.due_today') || 'Today';
    urgent = true;
  } else if (diff === 1) {
    label = t('kan.due_tomorrow') || 'Tomorrow';
  } else {
    label = due.toLocaleDateString(localeTag(), { month: 'short', day: 'numeric' });
  }
  return `<span class="khayt-due" style="color:${urgent ? 'var(--danger)' : 'var(--text-dim)'};background:${urgent ? 'var(--danger-soft)' : 'var(--surface-2)'}">${_kIcoL('clock', '🕐', 12)}${escapeHtml(label)}</span>`;
}

/* ── The Jobs board card (C4, Figma 302:151) ─────────────────────────────────
 * Name; customer and due (red when late); price and ONE chip (Owes, or Paid); machine and time; one
 * labelled next step. Printing cards add the bar and the timer's Pause. Everything the card's icon row
 * held moves into the ⋯ menu, as words, in groups: the job and its money; messages; the floor; the
 * queue; waste. The same actions with the same data-act, so the board's own handler still answers
 * them — nothing here decides a rule. Bed Ready draws its own card (below). */
function boardCounted(key, n) {
  let form = 'other';
  try { form = new Intl.PluralRules(localeTag()).select(n); } catch (e) { /* the plain key */ }
  const k = key + '_' + form;
  const v = t(k, { n });
  return v && v !== k ? v : t(key, { n });
}

function boardDue(log, status) {
  if (!log.dueDate || ['completed', 'shipped', 'delivered', 'cancelled'].includes(status)) return null;
  const today0 = new Date();
  today0.setHours(0, 0, 0, 0);
  const due = new Date(log.dueDate + 'T00:00:00');
  const diff = Math.round((due - today0) / 86400000);
  if (!Number.isFinite(diff)) return null;
  if (diff < 0) return { late: true, text: boardCounted('board.late', -diff) };
  if (diff === 0) return { text: t('board.due_today') };
  if (diff === 1) return { text: t('board.due_tomorrow') };
  const day = due.toLocaleDateString(localeTag(), diff < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
  return { text: t('board.due_on', { day }) };
}

function boardDuration(hours) {
  const mins = Math.round((+hours || 0) * 60);
  if (!(mins > 0)) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0) return m > 0 ? t('board.hours_minutes', { h, m }) : t('board.hours', { h });
  return t('board.minutes', { m });
}

/** The next step, the Pause, and the ⋯ menu's groups for one card. `c`: { biz, isPaid, bnpl, slice, isAsm, qIdx, shownLen }. */
function boardCardActions(log, column, c) {
  // `column` is the board column the card is drawn in (lib/order-status.js stageOf, where Delivered is its
  // own column), not the job's stored status.
  const I = (act, key, extra) => ({ act, label: t(key), extra: extra || '' });
  const done = column === 'completed' || column === 'shipped' || column === 'delivered';
  let next = null;
  if (column === 'pending') next = I('status', 'board.start_printing', ' data-to="printing"');
  else if (column === 'on_hold') next = I('status', 'ord.unhold_btn', ' data-to="pending"');
  else if (column === 'printing') next = I('status', 'board.mark_printed', ' data-to="post"');
  else if (column === 'post') next = I('status', 'ord.qc', ' data-to="qc"');
  else if (column === 'qc') next = I('qc-pass', 'ord.qc_pass');
  else if (column === 'completed' || column === 'shipped') next = I('mark-delivered', 'queue.mark_delivered');
  else if (column === 'delivered' && c.biz && !c.isPaid) next = I('pay', 'pay.mark_paid');
  let pause = null;
  if (column === 'printing' && (log.timerStart || log.printingStartedAt)) {
    pause = log.timerPausedAt
      ? { act: 'resume-timer', label: t('kan.resume_timer'), icon: 'play' }
      : { act: 'pause-timer', label: t('kan.pause_timer'), icon: 'pause' };
  }
  const job = [I('edit-log', 'board.open_job')];
  if (done && c.biz) {
    if (!c.isPaid && !(next && next.act === 'pay')) job.push(I('pay', 'pay.mark_paid'));
    job.push(I('invoice', 'queue.invoice'));
    if (c.bnpl) job.push(I('bnpl-pay', 'bnpl.payment_modal'));
  }
  if (column === 'qc') job.push(I('qc-fail', 'ord.qc_fail'));
  if (c.isAsm && (column === 'qc' || column === 'completed')) job.push(I('assembly', 'asm.title'));
  if (column === 'completed' && c.biz) job.push(I('mark-shipped', 'queue.mark_shipped'));
  if (done && c.biz) job.push(I('ship-order', 'ship.title'));
  job.push(I('order-timeline', 'ord.timeline'));
  const messages = [];
  if (c.biz) messages.push(I('wa-quick', 'queue.notify'));
  if (c.biz && log.clientId && ['pending', 'printing', 'post', 'qc'].includes(column)) messages.push(I('share-tracking-link', 'ord.status_page'));
  const floor = [];
  if (column === 'pending' && c.slice) floor.push(I('kanban-slice-print', 'slicer.send_title'));
  if (!done) floor.push(I('wo-kanban', 'wo.title'));
  floor.push(I('print-label', 'ord.label_btn'));
  floor.push(I('order-label', 'lbl.orders'));
  if (column === 'on_hold') floor.push(I('capture-failure-photo', 'board.failure_photo'));
  const queue = [];
  if (!done) {
    if (c.qIdx > 0) queue.push(I('q-up', 'queue.move_up'));
    if (c.qIdx >= 0 && c.qIdx < c.shownLen - 1) queue.push(I('q-down', 'queue.move_down'));
  }
  if (column === 'pending') queue.push(I('hold-order', 'ord.hold_btn'));
  const waste = (column === 'printing' || column === 'post' || done) ? [I('log-waste-card', 'waste.log_from_card')] : [];
  return { next, pause, groups: [job, messages, floor, queue, waste].filter((g) => g.length) };
}

function boardCardHtml(b) {
  const { log, status, _pl, pausedClass, cardClientAccent, topChip, postCheckHtml, resinCheckHtml,
    operatorBadge, kanbanSplitBadge, kanbanSubBadge, qcBadge, acts } = b;
  const esc = escapeHtml;
  const biz = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
  const name = log.project || jobRef(log);
  const client = log.clientId ? clientById(log.clientId) : null;
  const who = biz ? (client ? localName(client) : (log.client || '')) : '';
  const due = boardDue(log, status);
  const sep = '<span class="kc-sep" aria-hidden="true">·</span>';
  const meta = [who ? `<span class="kc-who">${esc(who)}</span>` : '', due ? `<span class="kc-due${due.late ? ' is-late' : ''}">${esc(due.text)}</span>` : '']
    .filter(Boolean).join(sep);

  // Price and one chip. What is owed is lib/order-money.js orderOwedRaw, in the job's own currency.
  let money = '';
  if (biz && priceIsTbd(log)) {
    // Nobody has set its price: no amount, and never "paid".
    money = `<div class="kc-money"><span class="kc-price is-tbd">${esc(priceTbdText())}</span></div>`;
  } else if (biz && +log.price > 0) {
    const ps = payStatus(log);
    let chip = '';
    if (ps === 'unpaid' || ps === 'partial') {
      const M = typeof KhaytOrderMoney !== 'undefined' ? KhaytOrderMoney : null;
      const owed = M && M.orderOwedRaw ? M.orderOwedRaw(log, { settings, clients, orders: printLog }) : 0;
      if (owed > 0) chip = `<span class="kc-chip is-owes">${esc(t('board.owes', { amount: fmtOrderPrice(owed, log) }))}</span>`;
    } else if (ps === 'paid') {
      chip = `<span class="kc-chip is-paid">${esc(t('pay.paid'))}</span>`;
    } else {
      chip = paymentBadge(log);
    }
    money = `<div class="kc-money"><span class="kc-price" dir="ltr">${esc(fmtJobPrice(log))}</span>${chip}</div>`;
  }

  // Machine and time. A printing card shows its bar and when it ends instead of the time.
  const machine = log.machineId ? machines.find((m) => m.id === log.machineId) : null;
  const unassigned = !machine && !['completed', 'shipped', 'delivered'].includes(status);
  const progress = studioKanbanProgress(log);
  const time = status === 'printing' ? '' : boardDuration(log.printTime);
  const where = [machine ? `<span>${esc(machine.name)}</span>` : (unassigned ? `<span class="kc-warn">${esc(t('dash.unassigned'))}</span>` : ''),
    time ? `<span class="kc-time">${esc(time)}</span>` : ''].filter(Boolean).join(sep);
  let bar = '';
  if (progress !== null) {
    const pausedMs = (log.timerPausedMs || 0) + (log.timerPausedAt ? Date.now() - new Date(log.timerPausedAt).getTime() : 0);
    const start = new Date(log.printingStartedAt || log.timerStart).getTime();
    const endsMs = start + (+log.printTime * 3600000) + pausedMs;
    const ends = Number.isFinite(endsMs) ? new Date(endsMs).toLocaleTimeString(localeTag(), { hour: 'numeric', minute: '2-digit' }) : '';
    bar = `<div class="kc-progress"><div class="kc-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><i style="width:${progress}%"></i></div>
      <span class="kc-progress-label">${progress}%${ends ? ` · ${esc(t('board.ends', { time: ends }))}` : ''}</span></div>`;
  }

  const badges = `${qcBadge || ''}${kanbanSplitBadge || ''}${kanbanSubBadge || ''}${operatorBadge || ''}`;
  const { next, pause, groups } = acts;
  const btn = (a, cls) => `<button type="button" class="${cls}" data-act="${a.act}" data-id="${esc(log.id)}"${a.extra}>${esc(a.label)}</button>`;
  const menu = groups.map((g) => g.map((a) => btn(a, '')).join('')).join('<div class="ovf-sep"></div>');
  const priBadge = _pl !== 'normal' ? priorityBadgeHtml(log) + ' ' : '';
  const live = (() => {
    if (status !== 'printing' || !machine?.printerApi?.type || machine.printerApi.type === 'none') return '';
    return `<div class="printer-live-status" data-machine-id="${esc(machine.id)}"></div>`;
  })();

  return `
    <div class="kanban-card kc${_pl === 'urgent' ? ' kanban-priority-urgent' : _pl === 'high' ? ' kanban-priority-high' : ''}${pausedClass}${cardClientAccent ? ' has-client-accent' : ''} is-openable" draggable="true" tabindex="0" data-order-id="${esc(log.id)}" style="${cardClientAccent}">
      ${topChip || ''}
      <div class="kc-name">${priBadge}${esc(name)}${log._isSplitParent ? ' <span class="pill">split</span>' : ''}</div>
      ${meta ? `<div class="kc-meta">${meta}</div>` : ''}
      ${money}
      ${where ? `<div class="kc-where">${where}</div>` : ''}
      ${bar}
      ${badges ? `<div class="kc-badges">${badges}</div>` : ''}
      ${status === 'on_hold' && log.holdReason ? `<div class="kc-hold">${esc(log.holdReason)}</div>` : ''}
      ${postCheckHtml || ''}${resinCheckHtml || ''}
      <div class="kc-actions">
        ${next ? btn(next, 'btn kc-next') : '<span class="kc-grow"></span>'}
        ${pause ? `<button type="button" class="btn kc-icon" data-act="${pause.act}" data-id="${esc(log.id)}" title="${esc(pause.label)}" aria-label="${esc(pause.label)}">${_kIco(pause.icon, '', 16)}</button>` : ''}
        <details class="ovf act-end kc-more">
          <summary class="btn kc-icon" role="button" aria-label="${esc(t('board.more_for', { name }))}" title="${esc(t('common.more'))}">${_kIco('more', '', 16)}</summary>
          <div class="ovf-menu">${menu}</div>
        </details>
      </div>
      ${live}
    </div>`;
}

/** A quote on the board (C4): the job card's shape, with Approve as its one step. Rejecting sits under
 *  the rule in the menu, as it did, where it cannot be hit on the way to Approve. */
function boardQuoteCardHtml(q) {
  const esc = escapeHtml;
  const name = q.project || jobRef(q);
  const client = q.clientId ? clientById(q.clientId) : null;
  const who = client ? localName(client) : (q.client || '');
  let expiry = '';
  if (q.quoteExpiresAt) {
    const today0 = new Date(); today0.setHours(0, 0, 0, 0);
    const n = Math.round((new Date(q.quoteExpiresAt + 'T00:00:00') - today0) / 86400000);
    if (Number.isFinite(n)) expiry = n < 0 ? `<span class="kc-due is-late">${esc(t('quote.expired'))}</span>` : `<span class="kc-due">${esc(t('quote.expires_in', { n }))}</span>`;
  }
  const sep = '<span class="kc-sep" aria-hidden="true">·</span>';
  const meta = [who ? `<span class="kc-who">${esc(who)}</span>` : '', expiry].filter(Boolean).join(sep);
  const machine = q.machineId ? machines.find((m) => m.id === q.machineId) : null;
  const time = boardDuration(q.printTime);
  const where = [machine ? `<span>${esc(machine.name)}</span>` : '', time ? `<span class="kc-time">${esc(time)}</span>` : ''].filter(Boolean).join(sep);
  const item = (act, label, cls) => `<button type="button"${cls ? ` class="${cls}"` : ''} data-act="${act}" data-id="${esc(q.id)}">${esc(label)}</button>`;
  return `
    <div class="kanban-card kc is-quote is-openable" tabindex="0" data-order-id="${esc(q.id)}">
      <div class="kc-name">${getPriorityLevel(q) !== 'normal' ? priorityBadgeHtml(q) + ' ' : ''}${esc(name)}</div>
      ${meta ? `<div class="kc-meta">${meta}</div>` : ''}
      ${priceIsTbd(q) ? `<div class="kc-money"><span class="kc-price is-tbd">${esc(priceTbdText())}</span></div>`
    : +q.price > 0 ? `<div class="kc-money"><span class="kc-price" dir="ltr">${esc(fmtJobPrice(q))}</span></div>` : ''}
      ${where ? `<div class="kc-where">${where}</div>` : ''}
      <div class="kc-actions">
        ${item('approve-quote', t('quote.approve').replace(/\s*[→←]\s*$/, ''), 'btn kc-next')}
        <details class="ovf act-end kc-more">
          <summary class="btn kc-icon" role="button" aria-label="${esc(t('board.more_for', { name }))}" title="${esc(t('common.more'))}">${_kIco('more', '', 16)}</summary>
          <div class="ovf-menu">${item('edit-log', t('board.open_job'))}${item('quote-approval-link', t('ord.quote_approval_link'))}${item('share-quote', t('quote.share_pdf'))}<div class="ovf-sep"></div>${item('reject-quote', t('quote.reject'), 'danger')}</div>
        </details>
      </div>
    </div>`;
}

function renderStudioKanbanCard(b) {
  if (b.acts && !document.body.classList.contains('bedready-ui')) return boardCardHtml(b);
  const {
    log, status, _pl, pausedClass, cardClientAccent, partColourHtml, partsLabel,
    machineBadge, operatorBadge, kanbanSplitBadge, kanbanSubBadge, qcBadge,
    postCheckHtml, resinCheckHtml, timerBadge, etaBadge, actions, topChip,
  } = b;

  const useStudio = document.body.classList.contains('bedready-ui');
  // Enthusiast (hobbyist) mode has no commerce — hide client identity, sale price and payment state on cards.
  const biz = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
  const prioColor = { urgent: 'var(--danger)', high: 'var(--warn)', normal: 'var(--text-muted)' }[_pl] || 'var(--text-muted)';
  const client = log.clientId ? clientById(log.clientId) : null;
  const clientLine = biz ? (client ? localName(client) : (log.client || '')) : '';
  const part0 = (log.parts || [])[0];
  let swatchHex = '#6b7280';
  let swatchLabel = part0?.colour || shownMaterial(part0?.material) || '';
  if (part0?.filamentId) {
    const inv = inventory.find(i => i.id === part0.filamentId);
    if (inv?.color) swatchHex = inv.color;
    // The spool's colour by name when the part names none (never its code).
    if (!part0?.colour && inv && typeof spoolColourWord === 'function') {
      const word = spoolColourWord(inv);
      if (word) swatchLabel = [shownMaterial(part0?.material) || inv.material, word].filter(Boolean).join(' ');
    }
    if (!swatchLabel) swatchLabel = inv?.material || '';
  }
  const progress = studioKanbanProgress(log);
  const machine = log.machineId ? machines.find(m => m.id === log.machineId) : null;
  const machineName = machine ? machine.name : '';
  const duePill = studioKanbanDuePill(log, status);
  const unassignedPill = !log.machineId && status !== 'completed' && status !== 'delivered'
    ? `<span class="khayt-due" style="color:var(--warn);background:var(--warn-soft)">${escapeHtml(t('dash.unassigned') || 'Unassigned')}</span>`
    : '';
  const priBadge = _pl !== 'normal' ? priorityBadgeHtml(log) + ' ' : '';
  const splitSpan = log._isSplitParent
    ? ' <span class="pill" style="font-size:var(--fs-eyebrow, 10px)">split</span>' : '';

  const headBlock = useStudio
    ? `
      <div class="row between" style="align-items:center">
        <span class="mono" style="font-size:var(--fs-meta, 12px);font-weight:600;color:var(--text-dim)">${escapeHtml(jobRef(log))}</span>
        <span class="row gap6" style="align-items:center">
          <span class="dot" style="background:${prioColor};width:7px;height:7px" title="${escapeHtml(_pl)}"></span>
          <span class="khayt-kcard-grip" aria-hidden="true">⋮⋮</span>
        </span>
      </div>
      <strong class="khayt-kcard-title">${priBadge}${escapeHtml(log.project || jobRef(log))}${splitSpan}</strong>
      ${clientLine ? `<span class="khayt-kcard-client">${escapeHtml(clientLine)}</span>` : ''}
      <div class="row gap8 khayt-kcard-mat" style="margin-top:8px;align-items:center;flex-wrap:wrap">
        ${swatchLabel ? `<span class="khayt-swatch" aria-hidden="true" style="background:${safeCssColor(swatchHex)};box-shadow:0 0 0 1px var(--border-strong, rgba(127,127,127,0.6))"></span><span class="khayt-cname">${escapeHtml(swatchLabel)}</span>` : ''}
        <span class="grow"></span>
        <span class="pill" style="padding:2px 7px;font-size:var(--fs-eyebrow, 10.5px)">${escapeHtml(partsLabel)}</span>
      </div>`
    : `
      <h4>${priBadge}${escapeHtml(log.project)}${machineBadge}${operatorBadge}${kanbanSplitBadge}${kanbanSubBadge}${qcBadge}${splitSpan}</h4>`;

  const progressBlock = useStudio && progress !== null
    ? `<div class="khayt-kcard-progress">
        <div class="row between" style="margin-bottom:4px">
          <span class="mono" style="font-size:var(--fs-eyebrow, 10px);color:var(--text-muted)">${escapeHtml(machineName || '—')}</span>
          <span class="mono" style="font-size:var(--fs-eyebrow, 10px);color:var(--ok)">${progress}%</span>
        </div>
        <div class="meter"><i style="width:${progress}%;background:var(--ok)"></i></div>
      </div>`
    : '';

  const metaBlock = useStudio
    ? `<hr class="thread" style="margin:11px 0 9px" />
      <div class="row between" style="align-items:center">
        <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted)">${log.printTime || 0} ${escapeHtml(t('common.hours'))}</span>
        ${biz ? `<span class="metric" style="font-size:var(--fs-meta, 12.5px)">${fmtJobPrice(log)}</span>` : ''}
      </div>
      <div class="row gap6 khayt-kcard-pills" style="margin-top:8px;flex-wrap:wrap">
        ${duePill}${unassignedPill}${biz && !priceIsTbd(log) ? paymentBadge(log) : ''}${timerBadge}${etaBadge}
      </div>
      ${machineBadge || operatorBadge || kanbanSplitBadge || kanbanSubBadge || qcBadge
        ? `<div class="khayt-kcard-badges">${machineBadge}${operatorBadge}${kanbanSplitBadge}${kanbanSubBadge}${qcBadge}</div>` : ''}`
    : `
      <div class="meta">
        ${biz ? `<span class="price">${fmtJobPrice(log)}</span><span>·</span>` : ''}
        <span>${log.printTime} ${escapeHtml(t('common.hours'))}</span><span>·</span>
        <span>${escapeHtml(partsLabel)}</span>
      </div>
      <div class="order-meta-row">${biz && !priceIsTbd(log) ? paymentBadge(log) : ''}${log.dueDate && !KhaytOrderStatus.isFinished(log) && log.status !== 'cancelled' ? ' ' + formatDueDateBadge(log.dueDate) : ''}${timerBadge}${etaBadge}</div>`;

  return `
    <div class="kanban-card khayt-kcard${_pl === 'urgent' ? ' kanban-priority-urgent' : _pl === 'high' ? ' kanban-priority-high' : ''}${pausedClass}${cardClientAccent ? ' has-client-accent' : ''} is-openable" draggable="true" tabindex="0" data-order-id="${log.id}" style="${cardClientAccent}">
      ${topChip || ''}
      ${headBlock}
      ${!useStudio && partColourHtml ? `<div style="margin-top:2px;">${partColourHtml}</div>` : ''}
      ${useStudio && partColourHtml ? `<div style="margin-top:4px">${partColourHtml}</div>` : ''}
      ${progressBlock}
      ${metaBlock}
      ${(() => { const refs = (log.parts || []).map(p => p.fileRef).filter(Boolean); return refs.length > 0 ? `<div class="part-file-ref" style="margin-top:4px;font-size:var(--fs-eyebrow, 11px)">${_kIcoL('clip', '📎', 12)}${escapeHtml(refs.join(', '))}</div>` : ''; })()}
      ${status === 'on_hold' && log.holdReason ? `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--warning);margin-top:6px">${_kIcoL('pause', '⏸', 12)}${escapeHtml(log.holdReason)}</div>` : ''}
      ${(log.tags && log.tags.length > 0) ? `<div class="kanban-tags">${renderTagChips(log.tags)}</div>` : ''}
      ${postCheckHtml}
      ${resinCheckHtml}
      ${log.parts && log.parts.length > 0 ? `
      <div class="part-status-list">
        ${log.parts.map((p, i) => {
          const ps = p.partStatus || 'pending';
          return `<div class="part-status-row">
            <button type="button" class="part-status-dot ${escapeHtml(ps)}" data-act="toggle-part-status" data-order-id="${log.id}" data-part-index="${i}" title="${escapeHtml(t('kan.parts_status'))}" aria-label="${escapeHtml(t('kan.parts_status'))}: ${escapeHtml(ps)}"></button>
            <span class="part-status-name">${escapeHtml(p.name || 'Part ' + (i + 1))}</span>
            <span class="part-status-badge ${escapeHtml(ps)}">${escapeHtml(t('kan.part_' + ps) || ps)}</span>
          </div>`;
        }).join('')}
      </div>` : ''}
      ${(() => {
        if (!log.parts || log.parts.length <= 1) return '';
        const delivered = log.parts.filter(p => p.delivered).length;
        if (delivered === 0) return '';
        return `<div class="partial-delivery-badge">${escapeHtml(t('ord.parts_delivered', { done: delivered, total: log.parts.length }))}</div>`;
      })()}
      <div class="actions khayt-kcard-actions"><button class="btn small ghost" data-act="order-timeline" data-id="${log.id}" title="${escapeHtml(t('ord.timeline'))}" aria-label="${escapeHtml(t('ord.timeline'))}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg></button><button class="btn small ghost" data-act="order-label" data-id="${log.id}" title="${escapeHtml(t('lbl.print_order') || 'Print label')}" aria-label="${escapeHtml(t('lbl.print_order') || 'Print label')}">${_kIco('tag', '🏷')}</button>${actions}</div>
      ${(() => {
        if (status !== 'printing') return '';
        const mid = log.machineId;
        if (!mid) return '';
        const mach = machines.find(m => m.id === mid);
        if (!mach?.printerApi?.type || mach.printerApi.type === 'none') return '';
        return `<div class="printer-live-status" data-machine-id="${escapeHtml(mid)}"></div>`;
      })()}
    </div>`;
}

function studioKanbanDecorateColumns() {
  const stageColors = {
    pending: 'var(--info)', on_hold: 'var(--warn)', printing: 'var(--ok)',
    post: 'var(--accent)', qc: '#a78bfa', completed: 'var(--text-muted)',
    shipped: '#06b6d4', delivered: 'var(--ok)',
  };
  $$('.kanban-col[data-status]').forEach(col => {
    const status = col.dataset.status;
    col.classList.add('khayt-kcol');
    const list = col.querySelector('[id^="list-"]');
    if (list) list.classList.add('khayt-kcol-body');
    let bar = col.querySelector('.khayt-kbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'khayt-kbar';
      const head = col.querySelector('h3');
      if (head?.nextSibling) col.insertBefore(bar, head.nextSibling);
      else col.prepend(bar);
    }
    bar.style.background = stageColors[status] || 'var(--accent)';
    const countEl = col.querySelector('.count');
    if (countEl && !countEl.classList.contains('khayt-kcount')) {
      countEl.classList.add('khayt-kcount');
    }
  });
}

let _autoSchedRunning = false;

/** Apply auto-assignments silently (used mid-render when autoSchedule is on).
 *  Mutates orders + persists, but does NOT re-render (caller is rendering). */
function applyAutoSchedule() {
  if (typeof KhaytScheduling === 'undefined') return 0;
  const schedulable = printLog.filter(o => o && (o.status === 'pending' || o.status === 'queued') && !o.machineId);
  if (!schedulable.length) return 0;
  const { assignments } = KhaytScheduling.proposeSchedule(machines, schedulable, { now: Date.now() });
  let n = 0;
  for (const a of assignments) { const o = printLog.find(x => x.id === a.orderId); if (o) { o.machineId = a.machineId; n++; } }
  if (n) saveAll();
  return n;
}

/** One-click auto-assign (the 🪄 button): propose + apply immediately, then toast. */
function runAutoSchedule() {
  if (typeof KhaytScheduling === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  const schedulable = printLog.filter(o => o && (o.status === 'pending' || o.status === 'queued') && !o.machineId);
  if (!schedulable.length) { toast(t('sched.none_to_assign') || 'No unassigned orders', 'info'); return; }
  const { assignments, unassignable } = KhaytScheduling.proposeSchedule(machines, schedulable, { now: Date.now() });
  let n = 0;
  for (const a of assignments) { const o = printLog.find(x => x.id === a.orderId); if (o) { o.machineId = a.machineId; n++; } }
  if (n) { saveAll(); renderKanban(); }
  const skipped = (unassignable || []).length;
  toast((t('sched.applied') || 'Assigned') + ' (' + n + ')' + (skipped ? ' · ' + skipped + ' ' + (t('sched.skipped') || 'skipped') : ''), n ? 'success' : 'info');
}

/** Simple's four columns (lib/order-status.js SIMPLE_COLUMNS) and the column
 *  of the board each is drawn in. Quote is the "Awaiting approval" section,
 *  moved onto the board as its first column. */
const SIMPLE_BOARD_COLUMN = { queued: 'pending', printing: 'printing', ready: 'completed' };
/** The words a card's note uses for the stage Simple does not draw. */
const SIMPLE_NOTE_KEY = { on_hold: 'queue.on_hold', post: 'queue.post', qc: 'kan.col_qc', shipped: 'queue.shipped_col', delivered: 'queue.delivered_col' };
/** Column heading words in Simple, and in Professional (as index.html has them). */
const SIMPLE_BOARD_HEADS = { pending: ['sm.col_queued', 'queue.pending'], completed: ['sm.col_ready', 'queue.completed'] };
let _quotesHome = null;

/** Is the board drawn as Simple's four columns? Simple, the columns view (not
 *  the grouped list) and not Bed Ready's studio board. Sets the board up for
 *  it, or puts it back. */
function syncSimpleBoard(quoteCount) {
  const board = document.querySelector('.kanban');
  const quotesSec = document.getElementById('quotesSection');
  const on = !!board && settings.mode === 'simple'
    && typeof KhaytOrderStatus !== 'undefined' && typeof KhaytOrderStatus.simpleStageOf === 'function'
    && !document.body.classList.contains('bedready-ui')
    && !(window.KhaytQueueList?.isListView?.());
  if (!board) return false;
  board.classList.toggle('sm-board', on);
  for (const [status, [simpleKey, proKey]] of Object.entries(SIMPLE_BOARD_HEADS)) {
    const label = board.querySelector(`.kanban-col[data-status="${status}"] h3 [data-i18n]`);
    if (!label) continue;
    const key = on ? simpleKey : proKey;
    if (label.getAttribute('data-i18n') !== key) { label.setAttribute('data-i18n', key); label.textContent = t(key); }
  }
  const heading = quotesSec?.querySelector('.quotes-section-header [data-i18n]');
  // C4: on Khayt's board every shop's quotes are its first column, as on the Mac — not only a Simple
  // shop's. Bed Ready and the list view keep the section above the board.
  const quotesIn = on || (!!board && !document.body.classList.contains('bedready-ui') && !(window.KhaytQueueList?.isListView?.()));
  if (quotesIn && quotesSec && quotesSec.parentElement !== board) {
    _quotesHome = { parent: quotesSec.parentElement, next: quotesSec.nextSibling };
    board.insertBefore(quotesSec, board.querySelector('.kanban-col'));
  } else if (!quotesIn && quotesSec && quotesSec.parentElement === board && _quotesHome) {
    _quotesHome.parent.insertBefore(quotesSec, _quotesHome.next);
    _quotesHome = null;
  }
  if (quotesSec) {
    quotesSec.classList.toggle('sm-quote-col', on);
    quotesSec.classList.toggle('kanban-col', quotesIn);
  }
  if (heading) {
    const key = quotesIn ? 'sm.col_quote' : 'queue.quotes_awaiting';
    if (heading.getAttribute('data-i18n') !== key) { heading.setAttribute('data-i18n', key); heading.textContent = t(key); }
  }
  const empty = quotesSec?.querySelector('.sm-quote-empty');
  if (on && quotesSec && !quoteCount && !empty) {
    quotesSec.insertAdjacentHTML('beforeend', `<div class="empty-state sm-quote-empty" style="padding:20px 8px;">${escapeHtml(t('queue.empty'))}</div>`);
  } else if (empty && (!on || quoteCount)) empty.remove();
  return on;
}

// An attached model or G-code Slice & print may send — but never a machine
// file a stranger sent through the quote form (G-code, a sliced .gcode.3mf):
// it is kept with the quote for the shop to look at, not run on a printer
// (lib/quote-form-intake.js `offeredToPrinter`; the Mac holds these out of
// the library for the same reason).
function kanbanPrintable(f) {
  if (!f || !/\.(stl|3mf|obj|step|stp|gcode|gco|g|nc)$/i.test(f.filename || f.originalName || '')) return false;
  const Q = (typeof window !== 'undefined' && window.KhaytQuoteFormIntake) || null;
  return Q ? Q.offeredToPrinter(f) : !f.fromVisitor;
}

/**
 * The hours of print queued AHEAD of each Pending job, in one pass over the column (board speed,
 * Dec 3 review): → Map(job → hours). The same rule the card always drew:
 *  - a job whose parts are on more than one printer: the MOST queued ahead on any of them, where a
 *    job ahead counts on a printer it is assigned to or has a part on;
 *  - a job assigned to one printer: the jobs ahead assigned to that printer;
 *  - an unassigned job: the unassigned jobs ahead.
 */
function pendingHoursBefore(sorted) {
  const out = new Map();
  const own = new Map();     // printer → hours of jobs ahead ASSIGNED to it
  const touch = new Map();   // printer → hours of jobs ahead assigned to it OR with a part on it
  let unassigned = 0;
  for (const o of sorted || []) {
    if (!o) continue;
    const mids = [...new Set((o.parts || []).map(p => p && p.machineId).filter(Boolean))];
    let hrs;
    if (mids.length > 1) hrs = Math.max(...mids.map(mid => touch.get(mid) || 0));
    else if (o.machineId) hrs = own.get(o.machineId) || 0;
    else hrs = unassigned;
    out.set(o, hrs);
    const h = +o.printTime || 0;
    if (o.machineId) own.set(o.machineId, (own.get(o.machineId) || 0) + h);
    else unassigned += h;
    const touched = new Set(mids);
    if (o.machineId) touched.add(o.machineId);
    for (const mid of touched) touch.set(mid, (touch.get(mid) || 0) + h);
  }
  return out;
}

function renderKanban() {
  // Auto-assign mode: silently place queued jobs before drawing the board.
  // The guard prevents re-entrancy (applyAutoSchedule → saveAll never re-renders).
  if (settings.autoSchedule && !_autoSchedRunning) {
    _autoSchedRunning = true;
    try { applyAutoSchedule(); } finally { _autoSchedRunning = false; }
  }
  window.KhaytBedReadyUI?.syncQueueMachinePicker?.();
  // The grouped list is the default board; it renders inside .kanban so the
  // existing delegated actions reach it. Columns stay in the DOM, hidden by CSS.
  window.KhaytIcons?.hydrateIcons?.(document.getElementById('queue-tab'));
  window.KhaytQueueList?.renderQueueList?.();
  window.KhaytQueueList?.syncQueueViewToggle?.();
  renderWaitingList();
  updateWaitingBadge();
  renderLocationScopeBanner?.();
  const locMatch = typeof orderMatchesActiveLocation === 'function' ? orderMatchesActiveLocation : () => true;
  // --- Quotes awaiting approval ---
  const quotes = printLog.filter(o => o.status === 'quote' && locMatch(o));
  const quotesSec = $('#quotesSection');
  // Quotes are commerce — never shown in enthusiast (hobbyist) mode.
  const quotesBiz = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
  if (quotesSec && !quotesBiz) {
    quotesSec.style.display = 'none';
    const ql0 = $('#list-quote'); if (ql0) ql0.innerHTML = '';
  } else if (quotesSec) {
    if (window.KhaytBedReadyUI?.useHandoffScreens?.()) {
      quotesSec.style.display = '';
    } else {
      quotesSec.style.display = quotes.length > 0 ? '' : 'none';
    }
    const qCount = $('#count-quote');
    if (qCount) qCount.textContent = quotes.length;
    const qMeta = $('#meta-quote');
    if (qMeta) {
      qMeta.textContent = quotes.length
        ? `${t(quotes.length === 1 ? 'kan.orders_one' : 'kan.orders_many', { n: quotes.length })} · ${fmtJobsTotal(quotes)}` : '';
    }
    const ql = $('#list-quote');
    if (ql) {
      const boardQuotes = !document.body.classList.contains('bedready-ui');
      ql.innerHTML = quotes.map(q => {
        // Khayt's board draws a quote as a card (C4); Bed Ready keeps its row.
        if (boardQuotes) return boardQuoteCardHtml(q);
        const today0 = new Date(); today0.setHours(0,0,0,0);
        const expiresIn = q.quoteExpiresAt
          ? Math.round((new Date(q.quoteExpiresAt + 'T00:00:00') - today0) / 86400000)
          : null;
        const expiryHtml = expiresIn !== null
          ? (expiresIn < 0
            ? `<span class="due-badge overdue">${escapeHtml(t('quote.expired'))}</span>`
            : `<span class="due-badge ${expiresIn <= 2 ? 'due-soon' : 'due-ok'}">${escapeHtml(t('quote.expires_in', { n: expiresIn }))}</span>`)
          : '';
        return `
          <div class="quote-card">
            <div class="quote-main">
              <div class="quote-title">${getPriorityLevel(q) !== 'normal' ? priorityBadgeHtml(q) + ' ' : ''}${escapeHtml(q.project || jobRef(q))}</div>
              <div class="quote-meta">${escapeHtml(jobRef(q))} · ${fmtJobPrice(q)} ${expiryHtml}</div>
            </div>
            <!-- Approving is the answer this row is waiting for. Rejecting sat
                 next to it in red; it is under the rule in the menu now, where
                 it cannot be hit on the way to the other one. -->
            <div class="act quote-actions">
              <button class="btn small success" data-act="approve-quote" data-id="${q.id}">${_kIco('check')}${escapeHtml(t('quote.approve'))}</button>
              <details class="ovf act-end">
                <summary class="btn small ghost icon" role="button" aria-label="${escapeHtml(t('common.more') || 'More actions')}" title="${escapeHtml(t('common.more') || 'More actions')}">${_kIco('more', 16)}</summary>
                <div class="ovf-menu">
                  <button data-act="quote-approval-link" data-id="${q.id}">${_kIco('link')}${escapeHtml(t('ord.quote_approval_link'))}</button>
                  <button data-act="share-quote" data-id="${q.id}">${_kIco('share')}${escapeHtml(t('quote.share_pdf'))}</button>
                  <div class="ovf-sep"></div>
                  <button class="danger" data-act="reject-quote" data-id="${q.id}">${_kIco('cross')}${escapeHtml(t('quote.reject'))}</button>
                </div>
              </details>
            </div>
          </div>`;
      }).join('');
    }
  }

  window.KhaytBedReadyUI?.syncQueueFolds?.();

  // S4 card 6: a Simple shop's board is four columns. Which column a job is
  // in is lib/order-status.js simpleStageOf; its finer stage is a note on the
  // card. Professional (and Bed Ready) keep all eight.
  const simpleBoard = syncSimpleBoard(quotes.length);
  const simpleInfo = new Map();

  // --- Production columns (exclude quotes) ---
  const kanTerm = (kanSearchTerm || '').toLowerCase().trim();
  const cols = { pending: [], on_hold: [], printing: [], post: [], qc: [], completed: [], shipped: [], delivered: [] };
  printLog.filter(o => {
    if (o.status === 'quote') return false;
    if (!locMatch(o)) return false;
    if (kanTerm) {
      const client = o.clientId ? clientById(o.clientId) : null;
      const hay = [o.project, o.id, o.client, client?.nameEn, client?.nameAr, client?.phone].join(' ').toLowerCase();
      if (!hay.includes(kanTerm)) return false;
    }
    if (window.KhaytBedReadyUI?.orderMatchesStudioQueueFilter?.(o) === false) return false;
    return true;
  }).forEach(o => {
    // Which column a job is in is lib/order-status.js's answer now — the rule
    // that "delivered" is a completed job carrying a deliveredAt lived only in
    // this loop, and the Mac app's board, reading `status` alone, filed every
    // handed-over job under Completed.
    const stage = (typeof KhaytOrderStatus !== 'undefined')
      ? KhaytOrderStatus.stageOf(o)
      : (o.status === 'completed' && o.deliveredAt ? 'delivered' : o.status);
    if (simpleBoard) {
      const sm = KhaytOrderStatus.simpleStageOf(o);
      if (sm && SIMPLE_BOARD_COLUMN[sm.column]) {
        simpleInfo.set(o.id, sm);
        cols[SIMPLE_BOARD_COLUMN[sm.column]].push(sm.stage === 'split' ? { ...o, _isSplitParent: true } : o);
        return;
      }
    }
    if (cols[stage]) {
      cols[stage].push(o);
    } else if (o.status === 'split') {
      // Split parent orders shown in pending column with a visual indicator
      cols.pending.push({ ...o, _isSplitParent: true });
    }
  });

  // Apply collapse toggles to columns
  $$('.kanban-col[data-status]').forEach(col => {
    const st = col.dataset.status;
    const isCollapsed = kanbanCollapsed.has(st);
    col.classList.toggle('kanban-col-collapsed', isCollapsed);
    // Add/update collapse button in h3
    let collapseBtn = col.querySelector('.kan-col-collapse-btn');
    if (!collapseBtn) {
      collapseBtn = document.createElement('button');
      collapseBtn.className = 'kan-col-collapse-btn btn ghost small';
      // Hardcoded English previously, and the glyph was the accessible name. Both fixed:
      // a translated label, with aria-expanded carrying the state.
      const collapseLabel = t('queue.collapse_column') || 'Collapse / expand column';
      collapseBtn.title = collapseLabel;
      collapseBtn.setAttribute('aria-label', collapseLabel);
      collapseBtn.style.cssText = 'padding:1px 5px;font-size:var(--fs-eyebrow, 11px);margin-inline-start:4px;';
      col.querySelector('h3')?.appendChild(collapseBtn);
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (kanbanCollapsed.has(st)) kanbanCollapsed.delete(st);
        else kanbanCollapsed.add(st);
        settings.kanbanCollapsed = [...kanbanCollapsed];
        saveAll();
        renderKanban();
      });
    }
    // ▶ is horizontal so it must mirror in RTL; ▼ is vertical and must not.
    collapseBtn.innerHTML = `<span aria-hidden="true"${isCollapsed ? ' class="dir-glyph-inline"' : ''}>${isCollapsed ? '▶' : '▼'}</span>`;
    collapseBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
  });

  Object.entries(cols).forEach(([status, items]) => {
    let sorted = sortColumnOrders(items, status);
    if (kanbanSortByPriority) sorted = sorted.slice().sort((a, b) => kanbanUrgencyScore(a) - kanbanUrgencyScore(b));
    // Simple's Ready column keeps every finished, shipped and delivered job,
    // so it is drawn newest first and capped (lib/order-status.js
    // simpleColumnJobs). The count and totals are the whole column's.
    // `sorted` stays the whole column (count, WIP, totals); `shown` is what is drawn.
    let readyMore = 0;
    let shown = sorted;
    const columnKey = status; // a column, not a job's status: Ready holds finished, shipped and delivered
    if (simpleBoard && columnKey === 'completed') {
      const r = KhaytOrderStatus.simpleColumnJobs(items, 'ready');
      shown = r.jobs;
      readyMore = r.more;
    }
    const countEl = $('#count-' + status);
    if (countEl) countEl.textContent = sorted.length;

    // WIP limit warning
    const wipLimit = (settings.wipLimits || {})[status] || 0;
    const colEl = $(`.kanban-col[data-status="${status}"]`);
    if (colEl) {
      const overWip = wipLimit > 0 && sorted.length > wipLimit;
      colEl.classList.toggle('kanban-wip-over', overWip);
      const existingWipBadge = colEl.querySelector('.wip-badge');
      if (overWip && !existingWipBadge) {
        const wipBadge = document.createElement('span');
        wipBadge.className = 'wip-badge';
        wipBadge.style.cssText = 'font-size:var(--fs-eyebrow, 10.5px);padding:1px 6px;border-radius:var(--r-md, 10px);background:rgba(220,38,38,0.2);color:var(--danger);font-weight:600;margin-inline-start:4px;';
        wipBadge.textContent = `WIP: ${sorted.length}/${wipLimit}`;
        colEl.querySelector('h3')?.appendChild(wipBadge);
      } else if (overWip && existingWipBadge) {
        existingWipBadge.textContent = `WIP: ${sorted.length}/${wipLimit}`;
      } else if (!overWip && existingWipBadge) {
        existingWipBadge.remove();
      }
      if (document.body.classList.contains('bedready-ui')) {
        let foot = colEl.querySelector('.khayt-kcol-foot');
        if (!foot) {
          foot = document.createElement('div');
          foot.className = 'khayt-kcol-foot';
          colEl.appendChild(foot);
        }
        // At each job's SAVED rate; a job with none is left out and the total says so.
        const totalValFoot = fmtJobsTotal(sorted);
        // Enthusiast/maker mode has no commerce — omit the per-column money total.
        const showColMoney = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
        foot.innerHTML = `<span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted)">${escapeHtml(t(sorted.length === 1 ? 'kan.orders_one' : 'kan.orders_many', { n: sorted.length }))}</span>${showColMoney ? ` <span class="metric" style="font-size:var(--fs-meta, 11.5px);color:var(--text-dim)">${escapeHtml(totalValFoot)}</span>` : ''}`;
      }
    }

    // Column totals meta line
    const totalHrs = sorted.reduce((s, o) => s + (+o.printTime || 0), 0);
    const totalVal = fmtJobsTotal(sorted);   // saved rates; partial when a job has none
    const metaEl = $('#meta-' + status);
    if (metaEl) {
      const showMetaMoney = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
      // C4: a column's line says what it holds — "3 jobs · 2,315.00 SAR" — labelled, not bare figures.
      const jobsWord = t(sorted.length === 1 ? 'kan.orders_one' : 'kan.orders_many', { n: sorted.length });
      metaEl.textContent = sorted.length === 0 ? ''
        : document.body.classList.contains('bedready-ui')
          ? (showMetaMoney ? `${totalHrs.toFixed(1)} ${t('common.hours')} · ${totalVal}` : `${totalHrs.toFixed(1)} ${t('common.hours')}`)
          : (showMetaMoney ? `${jobsWord} · ${totalVal}` : jobsWord);
    }

    const container = $('#list-' + status);
    // Skip card rendering for collapsed columns
    if (kanbanCollapsed.has(status)) {
      container.style.display = 'none';
      return;
    }
    container.style.display = '';
    if (shown.length === 0) {
      container.innerHTML = `<div class="empty-state" style="padding:20px 8px;">${escapeHtml(t('queue.empty'))}</div>`;
      return;
    }
    const colStatus = status;
    // Where each card sits, and (Pending) the hours queued ahead of it, worked out ONCE for the
    // column: `indexOf` and a re-summed prefix per card made a 2,000-job Pending column O(n²).
    const posOf = new Map(shown.map((o, i) => [o, i]));
    const etaBefore = status === 'pending' ? pendingHoursBefore(sorted) : null;
    container.innerHTML = shown.map(log => {
      // In Simple a card keeps its own stage's actions (Resume for a job on
      // hold, QC pass in QC) though it sits in one of the four columns.
      const simpleCard = simpleInfo.get(log.id);
      const status = (simpleCard && simpleCard.stage !== 'split' ? simpleCard.stage : null) || colStatus;
      // On hold is a chip at the top of the card, not a small note: the job
      // sits under Queued, and one paused mid-print is looked for under
      // Printing. The other stages are a note beside the name.
      const onHold = simpleCard && simpleCard.note === 'on_hold';
      const simpleNote = simpleCard && simpleCard.note && !onHold
        ? `<span class="sm-stage-note" data-note="${escapeHtml(simpleCard.note)}">${escapeHtml(t(SIMPLE_NOTE_KEY[simpleCard.note]))}</span>`
        : '';
      const simpleTopChip = onHold
        ? `<div class="sm-hold-chip" data-mid-print="${simpleCard.midPrint ? 'true' : 'false'}">${_kIcoL('pause', '⏸', 12)}${escapeHtml(t(simpleCard.midPrint ? 'sm.note_mid_print' : 'queue.on_hold'))}</div>`
        : '';
      let actions = '';
      // Enthusiast (hobbyist) mode = no commerce: hide customer-notify, invoice, payment and BNPL actions.
      const biz = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
      const notifyBtn = biz ? `<button class="btn small ghost" data-act="wa-quick" data-id="${log.id}" title="${escapeHtml(t('queue.notify'))}" aria-label="${escapeHtml(t('queue.notify'))}"><span aria-hidden="true">📲</span></button>` : '';
      const woBtn = `<button class="btn small ghost" data-act="wo-kanban" data-id="${log.id}" title="${escapeHtml(t('wo.title'))}">WO</button>`;
      // Tracking link button — shown on all active cards that have a client
      const trackBtn = (biz && log.clientId)
        ? `<button class="btn small ghost" data-act="share-tracking-link" data-id="${log.id}" title="${escapeHtml(t('ord.status_page') || 'Share tracking link')}" aria-label="${escapeHtml(t('ord.status_page') || 'Share tracking link')}"><span aria-hidden="true">🔗</span></button>`
        : '';
      const labelBtn = `<button class="btn small ghost" data-act="print-label" data-id="${log.id}" title="${escapeHtml(t('ord.label_btn') || 'Print Label')}" style="padding:2px 6px;font-size:var(--fs-meta, 12px);">${_kIco('tag', '🏷')}</button>`;
      // BOM assemblies get an Assembly action (per-part QC + the assembled gate) — it is
      // how such an order becomes completable, so surface it during QC and at completion.
      const isAsm = Array.isArray(log.components) && log.components.length > 0;
      const asmBtn = isAsm ? `<button class="btn small ghost" data-act="assembly" data-id="${log.id}" title="${escapeHtml(t('asm.title') || 'Assembly')}" aria-label="${escapeHtml(t('asm.title') || 'Assembly')}"><span aria-hidden="true">🧩</span></button>` : '';
      // Slice & print: order on a machine with a printer API + an attached model/G-code.
      const printMachine = log.machineId ? machines.find(m => m.id === log.machineId) : null;
      const hasPrintFile = (log.attachedFiles || []).some(kanbanPrintable);
      const sliceBtn = (printMachine && printMachine.printerApi && printMachine.printerApi.type && printMachine.printerApi.type !== 'none' && hasPrintFile)
        ? `<button class="btn small ghost" data-act="kanban-slice-print" data-id="${log.id}" title="${escapeHtml(t('slicer.send_title') || 'Slice & print')}">${_kIco('printer', '🖨')}</button>`
        : '';
      // Manual ordering is available in EVERY column, not just pending: dragging works
      // everywhere, so the keyboard-accessible equivalent must too. Without this, the
      // other five columns could only be reordered with a mouse.
      const qIdx = posOf.has(log) ? posOf.get(log) : -1;
      const queueControls = `<span class="queue-pos-ctrl">
        ${qIdx > 0 ? `<button data-act="q-up" data-id="${log.id}" title="${escapeHtml(t('queue.move_up'))}" aria-label="${escapeHtml(t('queue.move_up'))}"><span aria-hidden="true">▲</span></button>` : ''}
        ${qIdx < shown.length - 1 ? `<button data-act="q-down" data-id="${log.id}" title="${escapeHtml(t('queue.move_down'))}" aria-label="${escapeHtml(t('queue.move_down'))}"><span aria-hidden="true">▼</span></button>` : ''}
      </span>`;
      if (status === 'pending') {
        // Feature 1: Per-machine ETA (pendingHoursBefore: one pass over the column, not one per card).
        const hrsBefore = (etaBefore && etaBefore.get(log)) || 0;
        const estStart = hrsBefore > 0 ? `<span class="est-start-badge">${escapeHtml(t('queue.est_start'))}: +${escapeHtml(t('board.hours', { h: hrsBefore.toFixed(1) }))}</span>` : '';
        const holdBtn = `<button class="btn small ghost" data-act="hold-order" data-id="${log.id}" title="${escapeHtml(t('ord.hold_btn'))}" style="color:var(--warning);">${_kIco('pause', '⏸')}</button>`;
        actions = `${queueControls}<button class="btn small primary" data-act="status" data-id="${log.id}" data-to="printing">${escapeHtml(t('queue.start'))}</button>${holdBtn}${estStart}${sliceBtn}${woBtn}${notifyBtn}${trackBtn}${labelBtn}`;
      }
      if (status === 'on_hold') {
        const holdReason = log.holdReason ? `<div style="font-size:var(--fs-eyebrow, 11px); color:var(--warning); margin-top:2px;">${_kIcoL('pause', '⏸', 12)}${escapeHtml(log.holdReason)}</div>` : '';
        const failPhotoBtn = `<button class="btn small ghost" data-act="capture-failure-photo" data-id="${log.id}" title="Capture failure photo">${_kIco('camera', '📷')}</button>`;
        actions = `${queueControls}<button class="btn small primary" data-act="status" data-id="${log.id}" data-to="pending">${escapeHtml(t('ord.unhold_btn'))}</button>${woBtn}${notifyBtn}${labelBtn}${failPhotoBtn}`;
      }
      if (status === 'printing') {
        const wasteBtn = `<button class="btn ghost small" data-act="log-waste-card" data-id="${log.id}" title="${escapeHtml(t('waste.log_from_card'))}">${_kIco('trash', '🗑')}</button>`;
        actions = `${queueControls}<button class="btn small" data-act="status" data-id="${log.id}" data-to="post">${escapeHtml(t('queue.to_post'))}</button>${woBtn}${notifyBtn}${trackBtn}${wasteBtn}${labelBtn}`;
      }
      // Feature 2 (this batch): Post column → QC column instead of directly completing
      if (status === 'post') {
        const wasteBtn = `<button class="btn ghost small" data-act="log-waste-card" data-id="${log.id}" title="${escapeHtml(t('waste.log_from_card'))}">${_kIco('trash', '🗑')}</button>`;
        actions = `${queueControls}<button class="btn small primary" data-act="status" data-id="${log.id}" data-to="qc">${_kIcoL('clipboard', '📋')}${escapeHtml(t('ord.qc'))}</button>${woBtn}${notifyBtn}${trackBtn}${wasteBtn}${labelBtn}`;
      }
      // Feature 2 (this batch): QC column — pass or fail buttons
      if (status === 'qc') {
        actions = `${queueControls}${asmBtn}<button class="btn small success" data-act="qc-pass" data-id="${log.id}">${_kIcoL('check', '✅')}${escapeHtml(t('ord.qc_pass'))}</button>
          <button class="btn small danger" data-act="qc-fail" data-id="${log.id}" style="margin-inline-start:4px;">${_kIcoL('cross', '❌')}${escapeHtml(t('ord.qc_fail'))}</button>${woBtn}${notifyBtn}${trackBtn}${labelBtn}`;
      }
      // Never on a voided or fully credited invoice: no payment link for an invoice that is not one (the
      // Mac hides it too; lib/bnpl-requests.js checkoutArgs refuses it).
      const bnplBtn = (biz && !log.voidedAt && !log.creditedAt && (settings.bnpl?.tabby?.enabled || settings.bnpl?.tamara?.enabled || settings.bnpl?.stripe?.enabled))
        ? `<button class="btn small ghost" data-act="bnpl-pay" data-simple-pro="paymentPlans" data-id="${log.id}" title="${escapeHtml(t('bnpl.payment_modal'))}" aria-label="${escapeHtml(t('bnpl.payment_modal'))}"><span aria-hidden="true">💳</span></button>`
        : '';
      // Shipping is orthogonal to print status — a "Ship" action off the completed/delivered
      // state (label reflects current shipping status once shipped).
      const shipBtn = biz ? `<button class="btn ghost small" data-act="ship-order" data-id="${log.id}" title="${escapeHtml(t('ship.title') || 'Ship order')}">${_kIco('box', '📦')} ${escapeHtml(log.shippingStatus ? (t('ship.st.' + log.shippingStatus) || log.shippingStatus) : (t('ship.ship') || 'Ship'))}</button>` : '';
      if (status === 'completed') {
        // Out the door but not yet arrived. Shipped is a stamp on a completed
        // job, exactly as delivered is — see lib/order-status.js.
        // Business only, like the Ship action beside it: a shop posting
        // parcels has a use for "in the post"; someone printing for themselves
        // hands the thing over.
        const shippedBtn = biz ? `<button class="btn small" data-act="mark-shipped" data-id="${log.id}">${escapeHtml(t('queue.mark_shipped'))}</button>` : '';
        const deliverBtn = `<button class="btn small success" data-act="mark-delivered" data-id="${log.id}">${escapeHtml(t('queue.mark_delivered'))}</button>`;
        const wasteBtn = `<button class="btn ghost small" data-act="log-waste-card" data-id="${log.id}" title="${escapeHtml(t('waste.log_from_card'))}">${_kIco('trash', '🗑')}</button>`;
        const isPaidCard = payStatus(log) === 'paid';
        const payBtn = (biz && !isPaidCard && !priceIsTbd(log)) ? `<button class="btn small primary" data-act="pay" data-id="${log.id}" title="${escapeHtml(t('pay.mark_paid'))}">💳 ${escapeHtml(t('pay.mark_paid'))}</button>` : '';
        const invoiceBtn = biz ? `<button class="btn small" data-act="invoice" data-id="${log.id}">${escapeHtml(t('queue.invoice'))}</button>` : '';
        actions = `${invoiceBtn}${payBtn}${bnplBtn}${shippedBtn}${deliverBtn}${shipBtn}${asmBtn}${wasteBtn}${notifyBtn}${labelBtn}`;
      }
      if (status === 'shipped') {
        const deliverBtn = `<button class="btn small success" data-act="mark-delivered" data-id="${log.id}">${escapeHtml(t('queue.mark_delivered'))}</button>`;
        const isPaidCard = payStatus(log) === 'paid';
        const payBtn = (biz && !isPaidCard && !priceIsTbd(log)) ? `<button class="btn small primary" data-act="pay" data-id="${log.id}" title="${escapeHtml(t('pay.mark_paid'))}">💳 ${escapeHtml(t('pay.mark_paid'))}</button>` : '';
        const wasteBtn = `<button class="btn ghost small" data-act="log-waste-card" data-id="${log.id}" title="${escapeHtml(t('waste.log_from_card'))}">${_kIco('trash', '🗑')}</button>`;
        const invoiceBtn = biz ? `<button class="btn small" data-act="invoice" data-id="${log.id}">${escapeHtml(t('queue.invoice'))}</button>` : '';
        actions = `${invoiceBtn}${payBtn}${bnplBtn}${deliverBtn}${shipBtn}${wasteBtn}${notifyBtn}${labelBtn}`;
      }
      if (status === 'delivered') {
        const isPaidCard = payStatus(log) === 'paid';
        const payBtn = (biz && !isPaidCard && !priceIsTbd(log)) ? `<button class="btn small primary" data-act="pay" data-id="${log.id}" title="${escapeHtml(t('pay.mark_paid'))}">💳 ${escapeHtml(t('pay.mark_paid'))}</button>` : '';
        const wasteBtn = `<button class="btn ghost small" data-act="log-waste-card" data-id="${log.id}" title="${escapeHtml(t('waste.log_from_card'))}">${_kIco('trash', '🗑')}</button>`;
        const invoiceBtn = biz ? `<button class="btn small" data-act="invoice" data-id="${log.id}">${escapeHtml(t('queue.invoice'))}</button>` : '';
        actions = `${invoiceBtn}${payBtn}${bnplBtn}${shipBtn}${wasteBtn}${notifyBtn}${labelBtn}`;
      }
      const partCount = log.parts ? log.parts.length : 1;
      const partsLabel = partCount === 1 ? t('queue.parts_count_1') : t('queue.parts_count', { n: partCount });
      // Feature 1: Multi-machine badge logic
      const partMachineIds = [...new Set((log.parts || []).map(p => p.machineId).filter(Boolean))];
      const isMultiMachine = partMachineIds.length > 1;
      let machineBadge = '';
      if (isMultiMachine) {
        machineBadge = partMachineIds.map(mid => {
          const m = machines.find(x => x.id === mid);
          return m ? `<span class="machine-badge${m.isOffline ? ' mach-offline' : ''}" style="background:${safeCssColor(m.color)};">${_kIcoL('printer', '🖨', 12)}${escapeHtml(m.name)}</span>` : '';
        }).join('') + `<span class="multi-machine-badge" data-multi-machine="true" style="font-size:var(--fs-eyebrow, 10px); background:rgba(91,156,240,0.15); color:var(--primary); padding:1px 6px; border-radius:3px; margin-inline-start:2px;">${escapeHtml(t('kan.multi_machine', { n: partMachineIds.length }))}</span>`;
      } else {
        const machine = log.machineId ? machines.find(m => m.id === log.machineId) : null;
        machineBadge = machine
          ? `<span class="machine-badge${machine.isOffline ? ' mach-offline' : ''}" style="background:${safeCssColor(machine.color)};">${machine.isOffline ? _kIcoL('alert', '⚠', 12) : ''}${escapeHtml(machine.name)}</span>`
          : '';
      }
      let timerBadge = '';
      if (status === 'printing' && (log.timerStart || log.printingStartedAt)) {
        const startIso = log.timerStart || log.printingStartedAt;
        const isPaused = !!log.timerPausedAt;
        const pausedMs = (log.timerPausedMs || 0) + (isPaused ? Date.now() - new Date(log.timerPausedAt).getTime() : 0);
        const elapsed = Math.floor((Date.now() - new Date(startIso).getTime() - pausedMs) / 60000);
        const hrs = Math.floor(elapsed / 60);
        const mins = elapsed % 60;
        const elapsedStr = hrs > 0 ? t('board.hours_minutes', { h: hrs, m: mins }) : t('board.minutes', { m: mins });
        const expected = +log.printTime * 60;
        const isOver = !isPaused && elapsed > expected;
        const pauseBtnAct = isPaused ? 'resume-timer' : 'pause-timer';
        const pauseBtnIcon = isPaused ? _kIco('play', '▶') : _kIco('pause', '⏸');
        timerBadge = `<span class="elapsed-timer timer-badge${isOver ? ' timer-over' : ''}${isPaused ? ' timer-paused' : ''}" data-started="${escapeHtml(startIso)}" data-paused-ms="${pausedMs}" data-is-paused="${isPaused}">${isPaused ? _kIcoL('pause', '⏸', 12) : _kIcoL('clock', '⏱', 12)}${escapeHtml(elapsedStr)}${isOver ? ' ' + _kIco('alert', '⚠', 12) : ''}</span><button class="btn small ghost timer-pause-btn" data-act="${pauseBtnAct}" data-id="${log.id}" style="font-size:var(--fs-eyebrow, 11px);padding:1px 6px;margin-inline-start:2px;" title="${isPaused ? escapeHtml(t('kan.resume_timer') || 'Resume timer') : escapeHtml(t('kan.pause_timer') || 'Pause timer')}">${pauseBtnIcon}</button>`;
      }
      // Post-processing checklist (shown only in 'post' column)
      let postCheckHtml = '';
      if (status === 'post' && settings.postChecklist && settings.postChecklist.length > 0) {
        const checks = log.postChecks || {};
        const doneCount = settings.postChecklist.filter(ch => checks[ch.id]).length;
        postCheckHtml = `
          <div class="post-checklist">
            <div class="post-checklist-header">
              <span>${escapeHtml(t('post.checklist'))}</span>
              <span class="post-check-count">${doneCount}/${settings.postChecklist.length}</span>
            </div>
            ${settings.postChecklist.map(ch => `
              <label class="post-check-item${checks[ch.id] ? ' done' : ''}">
                <input type="checkbox" class="post-check-cb" data-order="${log.id}" data-check="${ch.id}" ${checks[ch.id] ? 'checked' : ''}>
                <span>${escapeHtml(ch.label)}</span>
              </label>`).join('')}
          </div>`;
      }
      // Feature 3 (new batch): Resin post-processing checklist
      let resinCheckHtml = '';
      if (status === 'post' && log.isResin) {
        const rp = log.resinPost || {};
        resinCheckHtml = `
          <div class="resin-checklist">
            <button type="button" class="resin-step ${rp.washDurationMins ? 'done' : ''}" data-act="resin-log-wash" data-id="${log.id}">
              ${_kIcoL('droplet', '🧴', 13)}${escapeHtml(t('resin.wash'))} ${rp.washDurationMins ? `✓ ${rp.washDurationMins}min` : '— tap to log'}
            </button>
            <button type="button" class="resin-step ${rp.cureDurationMins ? 'done' : ''}" data-act="resin-log-cure" data-id="${log.id}">
              ${_kIcoL('sun', '☀️', 13)}${escapeHtml(t('resin.cure'))} ${rp.cureDurationMins ? `✓ ${rp.cureDurationMins}min` : '— tap to log'}
            </button>
            <button type="button" class="resin-step" data-act="resin-complete" data-id="${log.id}">
              ${_kIcoL('check', '✅', 13)}${escapeHtml(t('resin.complete_post'))}
            </button>
          </div>`;
      }
      // QW3: Est. completion badge for printing cards
      let etaBadge = '';
      if (status === 'printing' && log.printingStartedAt && +log.printTime > 0) {
        // Push the estimated finish out by paused time, matching the elapsed-timer
        // badge — otherwise a paused print shows "Overdue" while the timer reads fine.
        const _isPaused = !!log.timerPausedAt;
        const _pausedMs = (log.timerPausedMs || 0) + (_isPaused ? Date.now() - new Date(log.timerPausedAt).getTime() : 0);
        const etaMs = new Date(log.printingStartedAt).getTime() + (+log.printTime * 3600000) + _pausedMs;
        const nowMs = Date.now();
        const diffH = (etaMs - nowMs) / 3600000;
        const etaDate = new Date(etaMs);
        const timeStr = etaDate.toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' });
        let etaLabel;
        if (diffH < -0.5) {
          etaLabel = `<span style="color:var(--danger);">${_kIcoL('alert', '⚠', 12)}${escapeHtml(t('queue.overdue') || 'Overdue')}</span>`;
        } else {
          const today0 = new Date(); today0.setHours(0,0,0,0);
          const etaDay0 = new Date(etaDate); etaDay0.setHours(0,0,0,0);
          const dayDiff = Math.round((etaDay0 - today0) / 86400000);
          const dayLabel = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : etaDate.toLocaleDateString(localeTag(), { weekday: 'short', month: 'short', day: 'numeric' });
          etaLabel = `${escapeHtml(dayLabel)} ${escapeHtml(timeStr)}`;
        }
        etaBadge = `<span class="eta-badge">${_kIcoL('flag', '🏁', 12)}${etaLabel}</span>`;
      }
      const _pl = getPriorityLevel(log);
      const kanbanOperator = log.operatorId ? operators.find(o => o.id === log.operatorId) : null;
      const operatorBadge = kanbanOperator ? `<span class="operator-badge">${_kBdr ? '' : _kIcoL('user', '', 12)}${escapeHtml(kanbanOperator.name)}</span>` : '';
      // Split/sub-order badges
      const kanbanSplitBadge = log.splitInto && log.splitInto.length > 0 ? `<span class="split-badge">${_kBdr ? '' : _kIcoL('split', '', 12)}${escapeHtml(t('ord.split_badge', { n: log.splitInto.length }))}</span>` : '';
      const kanbanSubBadge = log.parentOrderId
        ? `<span class="sub-order-badge">↳ #${escapeHtml(jobRef(log.parentOrderId))}</span>`
        : log.reprintOf
          ? `<span class="sub-order-badge">↳ ${escapeHtml(t('qc.reprint_of') || 'reprint of')} #${escapeHtml(jobRef(log.reprintOf))}</span>`
          : '';
      // A store order line nothing in the catalogue matched — the way to pick
      // its product (lib/store-order-job.js keeps it on the job for this).
      // Business only: a store order is a sale, and Bed Ready has no catalogue to pick from.
      const _storeBiz = (typeof KhaytTiers !== 'undefined') ? KhaytTiers.showsBusiness(settings.mode) : settings.mode !== 'enthusiast';
      const _unplaced = (_storeBiz && typeof KhaytStoreOrderJob !== 'undefined') ? KhaytStoreOrderJob.unmatched(log).length : 0;
      const storeLinesBadge = _unplaced
        ? `<button type="button" class="sub-order-badge" style="cursor:pointer;" data-act="store-lines" data-id="${escapeHtml(log.id)}" title="${escapeHtml(t('store.pick_title'))}">${escapeHtml(t('store.unmatched_badge', { n: _unplaced }))} · <u>${escapeHtml(t('store.pick_short'))}</u></button>`
        : '';
      const reprintedBadge = Array.isArray(log.reprintedInto) && log.reprintedInto.length
        ? `<span class="sub-order-badge">↪ ${escapeHtml(t('qc.reprinted_as'))} #${escapeHtml(jobRef(log.reprintedInto[log.reprintedInto.length - 1]))}</span>`
        : '';
      // QC badge — reflects qcStatus (pass / fail / awaiting), with inspector
      // initials when an inspector is required. Derives from legacy fields too.
      const _qcSt = (typeof qcStatusOf === 'function') ? qcStatusOf(log) : (log.qcPassedAt ? 'pass' : null);
      const _qcInsp = ((settings.qc && settings.qc.requireInspector) && log.inspector && typeof inspectorInitials === 'function')
        ? ' ' + inspectorInitials(log.inspector) : '';
      const qcBadge = _qcSt === 'pass'
        ? `<span class="qc-badge qc-pass">${_kIcoL('check', '✅', 12)}${escapeHtml(t('ord.qc_passed'))}${escapeHtml(_qcInsp)}</span>`
        : _qcSt === 'fail'
          ? `<span class="qc-badge qc-fail">${_kIcoL('alert', '❌', 12)}${escapeHtml(t('qc.failed') || 'QC failed')}${escapeHtml(_qcInsp)}</span>`
          : _qcSt === 'pending'
            ? `<span class="qc-badge qc-await">${_kIcoL('clock', '⏳', 12)}${escapeHtml(t('qc.awaiting') || 'Awaiting QC')}</span>`
            : '';
      // Feature 8 (this batch): paused overlay on pending cards
      const pausedClass = (settings.productionPaused && status === 'pending') ? ' kanban-paused-overlay' : '';
      // Feature 1 (this batch): colour chips on parts
      const partColourHtml = (log.parts || []).filter(p => p.colour).map(p =>
        `<span class="part-colour-chip">${escapeHtml(p.colour)}</span>`
      ).join('');
      // Client accent colour on card left border
      const cardClient = log.clientId ? clientById(log.clientId) : null;
      // The client's colour is DECORATION; the inline-start border is reserved
      // for CONDITION (.kanban-priority-urgent paints a 4px red stripe there).
      // Inline styles beat the stylesheet, so setting the border here silently
      // erased the urgent stripe on any card whose client had a colour set —
      // decoration overwriting a condition, exactly backwards. The colour now
      // rides a custom property and is drawn as a dot on the opposite corner.
      const cardClientAccent = cardClient?.color
        ? `--kcard-client:${safeCssColor(cardClient.color)};`
        : '';
      return renderStudioKanbanCard({
        log, status, _pl, pausedClass, cardClientAccent, partColourHtml, partsLabel,
        machineBadge, operatorBadge, kanbanSplitBadge, kanbanSubBadge: kanbanSubBadge + reprintedBadge,
        qcBadge: simpleNote + qcBadge + storeLinesBadge,
        postCheckHtml, resinCheckHtml, timerBadge, etaBadge, actions, topChip: simpleTopChip,
        acts: document.body.classList.contains('bedready-ui') ? null : boardCardActions(log, status, {
          biz, isPaid: payStatus(log) === 'paid' || priceIsTbd(log), bnpl: !!bnplBtn, slice: !!sliceBtn, isAsm, qIdx, shownLen: shown.length,
        }),
      });
    }).join('');
    if (readyMore > 0) {
      container.insertAdjacentHTML('beforeend', `<p class="sm-col-more">${escapeHtml(t('sm.col_more', { n: readyMore }))}</p>`);
    }
  });

  // Feature 2 (new batch): Populate live status on rendered cards
  updateKanbanLiveStatus();
  updateTabBadges();

  // Feature 3 (new batch): FEP film alert — fire once per threshold crossing, not on every render
  (() => {
    if (typeof KhaytTiers === 'undefined' || !KhaytTiers.isProMode(settings.mode)) return;
    if (!renderKanban._fepAlerted) renderKanban._fepAlerted = new Map();
    const resinCompleted = printLog.filter(o => o.isResin && KhaytOrderStatus.isFinished(o));
    activeMachines().forEach(m => {
      const count = resinCompleted.filter(o => o.machineId === m.id).length;
      const threshold = Math.floor(count / 50) * 50;
      const lastAlerted = renderKanban._fepAlerted.get(m.id) || 0;
      if (threshold > 0 && threshold > lastAlerted) {
        renderKanban._fepAlerted.set(m.id, threshold);
        toast(`${m.name}: ${t('resin.fep_alert')}`, 'warning', 6000);
      }
    });
  })();

  studioKanbanDecorateColumns();

  // Feature 1 (new): Drag-and-drop reorder within kanban columns
  setupKanbanDrag();

  // Feature 8: Live elapsed timer — update badge text every 60 s without full re-render
  const printingNow = printLog.filter(o => o.status === 'printing').length;
  if (printingNow !== _kanbanTimerPrintingCount) {
    _kanbanTimerPrintingCount = printingNow;
    clearInterval(window._elapsedTimerInterval);
    if (printingNow > 0) {
      window._elapsedTimerInterval = setInterval(() => {
        document.querySelectorAll('.elapsed-timer[data-started]').forEach(el => {
          if (el.dataset.isPaused === 'true') return;
          const started = new Date(el.dataset.started);
          const pausedMs = +(el.dataset.pausedMs || 0);
          const totalMs = Date.now() - started - pausedMs;
          const mins = Math.floor(totalMs / 60000);
          const h = Math.floor(mins / 60), m = mins % 60;
          const timeStr = h > 0 ? t('board.hours_minutes', { h, m }) : t('board.minutes', { m });
          el.textContent = `${_kBdr ? '' : '⏱ '}${timeStr}`;
        });
      }, 60000);
    }
  }
  if ($('#calendarView')?.style.display !== 'none') renderCalendarView();
  updateNotifBadge();
}

/* ── Next up: which job goes on which idle printer ─────────────────────────
 * The Mac's Next up panel (mac/…/NextUp.swift), asking the same rule —
 * lib/auto-dispatch.js. It PROPOSES: Send sets the job's machine and nothing
 * else, and a printer nobody has said is empty is shown as waiting, with the
 * one button that answers it, rather than quietly left out. */
// The rule answers in keys (ad.*); the desktop's words for them are nextup.*,
// because the Mac defines ad.* itself and reads these locale files too — a
// borrowed key must never shadow one it supplies (WordsTests). Listed here so
// each one is a literal t() call.
const NEXT_UP_WORDS = {
  'ad.next_in_queue': () => t('nextup.next_in_queue'), 'ad.same_material': () => t('nextup.same_material'),
  'ad.materials_unknown': () => t('nextup.materials_unknown'), 'ad.bed_not_clear': () => t('nextup.bed_not_clear'),
  'ad.bed_unknown': () => t('nextup.bed_unknown'), 'ad.busy': () => t('nextup.busy'),
  'ad.printer_error': () => t('nextup.printer_error'), 'ad.no_reading': () => t('nextup.no_reading'),
  'ad.no_printer': () => t('nextup.no_printer'), 'ad.under_service': () => t('nextup.under_service'),
  'ad.retired': () => t('nextup.retired'), 'ad.held': () => t('nextup.held'),
};
function nextUpWord(key) { const f = NEXT_UP_WORDS[key]; return f ? f() : key; }

/** What each machine printed last — the best signal Khayt has of what is loaded. */
function nextUpLastMaterial() {
  const seen = {};
  for (const o of printLog) {
    if (!o || !o.machineId) continue;
    const done = o.completedAt || o.deliveredAt;
    if (!done) continue;
    const material = (o.parts || []).map(p => p && p.material).find(Boolean);
    if (!material) continue;
    if (seen[o.machineId] && seen[o.machineId].at >= done) continue;
    seen[o.machineId] = { at: done, material };
  }
  const out = {};
  for (const id in seen) out[id] = shownMaterial(seen[id].material);
  return out;
}

function nextUpPlan() {
  // Bed Ready loads the rule too, but its queue has no #nextUpPanel.
  const AD = typeof KhaytAutoDispatch !== 'undefined' ? KhaytAutoDispatch : null;
  if (!AD) return null;
  const locM = typeof machineMatchesActiveLocation === 'function' ? machineMatchesActiveLocation : () => true;
  const locO = typeof orderMatchesActiveLocation === 'function' ? orderMatchesActiveLocation : () => true;
  const fleet = activeMachines().filter(locM);
  // A shop that has paused production is offered nothing: every machine is held.
  const paused = {};
  if (settings.productionPaused) for (const m of fleet) paused[m.id] = true;
  return AD.plan({
    orders: printLog.filter(o => o && !o.archived && locO(o)),
    machines: fleet,
    live: (typeof machineStatusCache !== 'undefined' ? machineStatusCache : {}) || {},
    lastMaterialByMachine: nextUpLastMaterial(),
    paused,
  });
}

function renderNextUp() {
  const el = document.getElementById('nextUpPanel');
  if (!el) return;
  const plan = nextUpPlan();
  // Only machines with a printer linked can be dispatched to; a shop with no
  // linked printers gets no panel rather than a list of "No printer linked".
  const waiting = plan ? plan.waiting.filter(w => w.blocked !== 'ad.no_printer') : [];
  if (!plan || (!plan.proposals.length && !waiting.length)) { el.innerHTML = ''; el.hidden = true; return; }
  const mName = (id) => { const m = machines.find(x => x.id === id); return m ? m.name : id; };
  const rows = plan.proposals.map(p => {
    const o = printLog.find(x => x.id === p.orderId);
    const caveats = (p.caveats || []).map(c => `<div class="next-up-caveat">${_kIcoL('alert', '', 12)}${escapeHtml(nextUpWord(c))}</div>`).join('');
    return `<div class="next-up-row">
      <div class="next-up-main">
        <div><strong>${escapeHtml(o ? (o.project || jobRef(o)) : p.orderId)}</strong> <span class="next-up-arrow" aria-hidden="true">→</span> ${escapeHtml(mName(p.machineId))}</div>
        <div class="next-up-why">${escapeHtml(nextUpWord(p.reason))}</div>${caveats}
      </div>
      <button type="button" class="btn small" data-next-up-send="${escapeHtml(p.orderId)}" data-machine="${escapeHtml(p.machineId)}">${escapeHtml(t('queue.next_send'))}</button>
    </div>`;
  }).join('');
  const waits = waiting.map(w => `<div class="next-up-row next-up-waiting">
      <span class="next-up-machine">${escapeHtml(mName(w.machineId))}</span>
      <span class="next-up-why">${escapeHtml(nextUpWord(w.blocked))}</span>
      ${w.blocked.startsWith('ad.bed') ? `<button type="button" class="btn ghost small" data-bed-clear="${escapeHtml(w.machineId)}">${escapeHtml(t('queue.bed_cleared'))}</button>` : ''}
    </div>`).join('');
  el.hidden = false;
  el.innerHTML = `<h3 class="card-head sec-title" style="margin:0 0 8px;"><span class="swatch"></span>${escapeHtml(t('queue.next_up'))}</h3>${rows}${waits}`;
  if (!el.dataset.wired) {
    el.dataset.wired = '1';
    el.addEventListener('click', (ev) => {
      const send = ev.target.closest('[data-next-up-send]');
      if (send) {
        const o = printLog.find(x => x.id === send.dataset.nextUpSend);
        // Re-read at the click: a job given a machine by hand since the panel
        // was drawn keeps it (the Mac's accept() does the same inside its write).
        if (o && !o.machineId) { o.machineId = send.dataset.machine; saveAll(); }
        renderMachineQueues(); if (typeof renderKanban === 'function') renderKanban();
        return;
      }
      const bed = ev.target.closest('[data-bed-clear]');
      if (bed) {
        const m = machines.find(x => x.id === bed.dataset.bedClear);
        if (m) { m.bedClearedAt = new Date().toISOString(); saveAll(); }
        renderNextUp();
      }
    });
  }
}

function renderMachineQueues() {
  renderNextUp();
  if (typeof renderMachineBand === 'function') renderMachineBand();
  const container = document.getElementById('machineQueuesContainer');
  if (!container) return;
  if (machines.length === 0) { container.innerHTML = `<div class="empty-state" style="padding:24px;">${escapeHtml(t('mach.empty'))}</div>`; return; }

  const today = localDateStr();
  const machList = typeof machineMatchesActiveLocation === 'function'
    ? activeMachines().filter(machineMatchesActiveLocation)
    : activeMachines();
  if (machList.length === 0) {
    container.innerHTML = `<div class="empty-state" style="padding:24px;">${escapeHtml(t('loc.no_machines'))}</div>`;
    return;
  }

  const locMatch = typeof orderMatchesActiveLocation === 'function' ? orderMatchesActiveLocation : () => true;

  const cards = machList.map(machine => {
    const activeOrder = printLog.find(o => locMatch(o) && o.status === 'printing' && (o.machineId === machine.id || o.machine === machine.name));
    const queue = printLog
      .filter(o => locMatch(o) && o.status === 'pending' && (o.machineId === machine.id || o.machine === machine.name))
      .sort((a, b) => prioritySortValue(a) - prioritySortValue(b))
      .slice(0, 5);

    let progressRingHtml = '';
    if (activeOrder && activeOrder.printingStartedAt && +activeOrder.printTime > 0) {
      const elapsed = (Date.now() - new Date(activeOrder.printingStartedAt).getTime()) / 3600000;
      const pct = Math.min(100, Math.round((elapsed / +activeOrder.printTime) * 100));
      const r = 20, c = 2 * Math.PI * r;
      const dash = (pct / 100) * c;
      progressRingHtml = `
        <svg width="48" height="48" style="flex-shrink:0;" viewBox="0 0 48 48">
          <circle cx="24" cy="24" r="${r}" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="4"/>
          <circle cx="24" cy="24" r="${r}" fill="none" stroke="var(--primary)" stroke-width="4"
            stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}"
            stroke-linecap="round" transform="rotate(-90 24 24)"/>
          <text x="24" y="28" text-anchor="middle" font-size="${_kFs('eyebrow', 10)}" fill="var(--text)">${pct}%</text>
        </svg>`;
    }

    const activeHtml = activeOrder
      ? `<div style="display:flex;align-items:center;gap:8px;background:rgba(91,156,240,0.12);border-radius:var(--r-sm, 6px);padding:6px 8px;margin-bottom:8px;">
          ${progressRingHtml}
          <div style="flex:1;min-width:0;">
            <div style="font-size:var(--fs-meta, 12px);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(activeOrder.project || activeOrder.id)}</div>
            <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(shownMaterial(activeOrder.material) || '')} · ${escapeHtml(t('board.hours', { h: (+activeOrder.printTime || 0).toFixed(1) }))}</div>
          </div>
        </div>`
      : `<div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);padding:6px 0;margin-bottom:8px;">— ${t('queue.idle') || 'Idle'} —</div>`;

    const queueHtml = queue.length > 0
      ? queue.map((o, i) => `
          <div style="display:flex;align-items:center;gap:6px;padding:3px 0;border-bottom:1px solid var(--border-soft);">
            <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);min-width:16px;">${i + 1}.</span>
            <span style="font-size:var(--fs-meta, 12px);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(o.project || jobRef(o))}</span>
            ${priorityBadgeHtml(o)}
          </div>`).join('')
      : `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${t('queue.no_pending') || 'No pending jobs'}</div>`;

    const machColor = safeCssColor(machine.color, '#5b9cf0');
    return `
      <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:var(--r-md, 10px);padding:12px;min-width:200px;max-width:280px;flex:1;">
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:10px;">
          <span style="width:10px;height:10px;border-radius:50%;background:${machColor};flex-shrink:0;"></span>
          <strong style="font-size:var(--fs-body, 13px);">${escapeHtml(machine.name)}</strong>
          ${machine.type ? `<span style="font-size:var(--fs-eyebrow, 10px);background:rgba(255,255,255,0.08);border-radius:var(--r-sm, 4px);padding:1px 5px;">${escapeHtml(machine.type)}</span>` : ''}
        </div>
        ${activeHtml}
        <div style="font-size:var(--fs-eyebrow, 11px);font-weight:600;color:var(--text-muted);margin-bottom:4px;">${escapeHtml(t('machineQueue'))}</div>
        ${queueHtml}
      </div>`;
  }).join('');

  container.innerHTML = `<div style="display:flex;gap:12px;flex-wrap:wrap;padding:12px 0;">${cards}</div>`;
}

  /**
   * Assistive print-farm scheduling: propose machine assignments for unassigned
   * orders via lib/scheduling.js (deterministic), show them for review, and
   * apply only on the operator's confirmation (no auto-moves).
   */
  /**
   * Colour-grouped running order, per machine — the Mac's SwapPlanning.
   * lib/swap-queue.js counts the spool changes between jobs for the order the
   * scheduler proposed and for a colour-grouped one, keeping every due date
   * and priority. Advisory: the order is what the window SHOWS; applying still
   * assigns printers only (the book has no queue position).
   */
  function swapJobOf(order) {
    const colours = [];
    for (const part of Array.isArray(order.parts) ? order.parts : []) {
      if (!part) continue;
      const file = part.printFileId ? printFiles.find((f) => f && f.id === part.printFileId) : null;
      const list = file && Array.isArray(file.colors) ? file.colors : [];
      if (list.length) {
        for (const c of list) { const hex = c && (typeof c === 'string' ? c : c.hex); if (hex) colours.push({ hex }); }
      } else if (/^#?[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(String(part.colour || ''))) {
        colours.push({ hex: part.colour });
      }
    }
    const firstMat = (Array.isArray(order.parts) ? order.parts : []).find((p) => p && p.material);
    const job = { id: order.id, colors: colours, material: firstMat ? firstMat.material : '',
      printTime: +order.printTime || 0, priority: order.priority === true };
    if (order.dueDate) job.dueDate = order.dueDate;
    if (order.priorityLevel) job.priorityLevel = order.priorityLevel;
    return job;
  }
  function swapPlansFor(assignments) {
    const SQ = (typeof KhaytSwapQueue !== 'undefined') ? KhaytSwapQueue : null;
    if (!SQ) return {};
    const byMachine = {};
    for (const a of assignments) (byMachine[a.machineId] = byMachine[a.machineId] || []).push(a);
    const minutes = SQ.swapMinutesFrom(settings);
    const out = {};
    for (const [mid, rows] of Object.entries(byMachine)) {
      rows.sort((a, b) => a.position - b.position);
      const jobs = rows.map((r) => printLog.find((o) => o && o.id === r.orderId)).filter(Boolean);
      if (jobs.length !== rows.length || !jobs.length) continue;
      const m = machines.find((x) => x.id === mid) || {};
      const live = (typeof machineStatusCache === 'object' && machineStatusCache && machineStatusCache[mid]) || {};
      const loaded = Array.isArray(live.loaded) && live.loaded.length ? live.loaded : (Array.isArray(m.loaded) ? m.loaded : []);
      const heads = +m.maxColors > 0 ? +m.maxColors : (loaded.length || 4);
      const start = Math.max(0, rows[0].projectedFinishMins - (+jobs[0].printTime || 0));
      try {
        out[mid] = SQ.plan(jobs.map(swapJobOf), { loaded, heads, swapMinutes: minutes, startHours: start, now: Date.now() });
      } catch (e) { console.warn('swap plan failed:', e && e.message); }
    }
    return out;
  }
  /** The scheduler's list with each machine's jobs in its grouped order (same slots). */
  function groupedAssignments(rows, plans) {
    const queues = {};
    const byMachine = {};
    for (const a of rows) (byMachine[a.machineId] = byMachine[a.machineId] || []).push(a);
    for (const [mid, list] of Object.entries(byMachine)) {
      list.sort((a, b) => a.position - b.position);
      const plan = plans[mid];
      if (!plan || !plan.changed) { queues[mid] = list; continue; }
      const ordered = plan.order.map((id) => list.find((r) => r.orderId === id)).filter(Boolean);
      queues[mid] = ordered.length === list.length ? ordered : list;
    }
    const next = {};
    return rows.map((row) => {
      const k = next[row.machineId] || 0;
      next[row.machineId] = k + 1;
      return (queues[row.machineId] || [])[k] || row;
    });
  }

  /**
   * Assistive print-farm scheduling: propose machine assignments for unassigned
   * orders via lib/scheduling.js (deterministic), show them for review, and
   * apply only on the operator's confirmation (no auto-moves).
   */
  function openScheduleSuggestions() {
    if (typeof KhaytScheduling === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
    const schedulable = printLog.filter(o => o && (o.status === 'pending' || o.status === 'queued') && !o.machineId);
    if (!schedulable.length) { toast(t('sched.none_to_assign') || 'No unassigned orders', 'info'); return; }
    const { assignments, unassignable } = KhaytScheduling.proposeSchedule(machines, schedulable, { now: Date.now() });
    const oName = (id) => { const o = printLog.find(x => x.id === id) || {}; return o.orderName || o.project || o.item || id; };
    const mName = (id) => { const m = machines.find(x => x.id === id) || {}; return m.name || id; };
    const plans = swapPlansFor(assignments);
    const saved = Object.values(plans).reduce((n, p) => n + (p.changed ? p.saved.swaps : 0), 0);
    const SQ = (typeof KhaytSwapQueue !== 'undefined') ? KhaytSwapQueue : null;
    const minutes = SQ ? SQ.swapMinutesFrom(settings) : 3;
    const rowsHtml = (grouped) => (grouped ? groupedAssignments(assignments, plans) : assignments).map(a => {
      const job = plans[a.machineId] && plans[a.machineId].jobs.find((j) => j.id === a.orderId);
      const n = job && job.known !== false ? (grouped ? job.swapsPlanned : job.swapsNow) : 0;
      return `
      <tr data-oid="${escapeHtml(a.orderId)}" data-mid="${escapeHtml(a.machineId)}">
        <td><strong>${escapeHtml(oName(a.orderId))}</strong></td>
        <td>→ ${escapeHtml(mName(a.machineId))}</td>
        <td class="swap-adds" style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);white-space:nowrap;">${n > 0 ? escapeHtml(t(n === 1 ? 'sched.swap_adds_one' : 'sched.swap_adds', { n })) : ''}</td>
        <td style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(a.reason || '')}</td>
      </tr>`;
    }).join('');
    const unrows = unassignable.map(u => `<li>${escapeHtml(oName(u.orderId))} — <span style="color:var(--text-muted);">${escapeHtml(u.reason || '')}</span></li>`).join('');
    const groupBox = saved > 0 ? `
        <div id="schedSwap" style="display:flex;flex-direction:column;gap:4px;margin-bottom:10px;">
          <label style="display:flex;align-items:center;gap:8px;font-weight:600;">
            <input type="checkbox" id="schedGroupColour" style="width:auto;margin:0;">
            <span>${escapeHtml(t('sched.swap_group'))}</span>
            <span style="font-weight:400;color:var(--text-muted);">${escapeHtml(t(saved === 1 ? 'sched.swap_saves_one' : 'sched.swap_saves', { n: saved, min: Math.round(saved * minutes) }))}</span>
          </label>
          <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${escapeHtml(t('sched.swap_estimate', { min: minutes }))}</div>
        </div>` : '';
    openFormModal({
      title: t('sched.suggest_title') || 'Suggested assignments',
      sizeLg: true,
      saveLabel: t('sched.apply') || 'Apply all',
      bodyHtml: `
        ${assignments.length ? `${groupBox}<div class="table-wrap"><table><tbody id="schedRows">${rowsHtml(false)}</tbody></table></div>`
          : `<p style="color:var(--text-muted);text-align:center;padding:10px 0;">${escapeHtml(t('sched.none') || 'No assignments proposed')}</p>`}
        ${unrows ? `<p style="margin-top:12px;font-weight:600;">${escapeHtml(t('sched.unassignable') || 'Could not assign')}</p><ul style="font-size:var(--fs-body, 13px);">${unrows}</ul>` : ''}`,
      onMount(modal) {
        modal.querySelector('#schedGroupColour')?.addEventListener('change', (e) => {
          const body = modal.querySelector('#schedRows');
          if (body) body.innerHTML = rowsHtml(e.target.checked);
        });
      },
      onSave() {
        let n = 0;
        for (const a of assignments) {
          const o = printLog.find(x => x.id === a.orderId);
          if (o) { o.machineId = a.machineId; n++; }
        }
        if (n) { saveAll(); if (typeof renderKanban === 'function') renderKanban(); }
        toast((t('sched.applied') || 'Assigned') + ' (' + n + ')', 'success');
        return true;
      },
    });
  }

  // Slice (or upload) an order's attached file and start it on its assigned printer.
  async function kanbanSlicePrint(orderId) {
    const order = printLog.find(o => o.id === orderId);
    if (!order) return;
    const machine = order.machineId ? machines.find(m => m.id === order.machineId) : null;
    if (!machine || !(machine.printerApi && machine.printerApi.type && machine.printerApi.type !== 'none')) { toast(t('slicer.no_printer') || 'Assign this order to a machine with a printer API first.', 'error'); return; }
    const file = (order.attachedFiles || []).find(kanbanPrintable);
    if (!file) return;
    // Sent as it is when it is already sliced and this printer runs it (a
    // .gcode.3mf to a Bambu); otherwise sliced first (lib/printer-upload.js).
    const isGcode = KhaytPrinterUpload.sendsAsIs(machine.printerApi && machine.printerApi.type, file.filename || file.originalName || '');
    const sl = settings.slicer || {};
    if (!isGcode && !sl.path) { toast(t('slicer.no_config'), 'error'); return; }
    // Checked before it goes, like the printer card's send: a model on what
    // was SLICED, a G-code on its own facts (renderer/send-checks-dialog.js
    // sendToPrinterChecked). This used to be a bare yes/no (P0, Nov 29).
    if (!isGcode) toast(t('slicer.slicing') || 'Slicing…', 'info');
    try {
      // The job's material, for a model that names none (the Mac's headTarget).
      const material = ((order.parts || []).map((p) => p && p.material).find((m) => typeof m === 'string' && m.trim())) || undefined;
      // The job itself too: the choice sheet shows it, and "Use for this job too" saves to it.
      const sent = await sendToPrinterChecked({ machine, model: !isGcode, orderFile: file.filename, material, order, slicer: { path: sl.path, args: sl.args } });
      if (!sent.ok) return;   // the shop closed the checks
      const r = sent.sent;
      toast(KhaytSendChecksView.sentText(machine, r), r.notStarted ? 'info' : 'success');
      // The print has started: a failure to note it must not read as a failed
      // send, or the shop sends it a second time.
      // `r.filename` is the name the file was given ON THE PRINTER
      // (khayt-<time>.gcode): the only name it says back when the print
      // ends, so it is what lets the per-head figures find this job
      // (printRuns[].sentAs, lib/printer-actuals.js actualsJob).
      try { recordPrintRun(order.id, machine.id, !!r.started, file.originalName || file.filename, r.filename); }
      catch (e) { console.warn('[kanban] could not record the print run', e); }
    } catch (e) { toast(e.refusal || `${t('slicer.fail')} ${sliceFailureText(e.said, explainRefusal(e.message))}`, 'error', e.refusal ? 10000 : undefined); }
  }

  // The job records the machine it was sent to (lib/print-runs.js), the same
  // fields the Mac writes, so either app can say where a job printed. Re-found
  // by id after the await: the order may have moved in the log meanwhile.
  function recordPrintRun(orderId, machineId, started, fileName, sentAs) {
    if (typeof KhaytPrintRuns === 'undefined') return;
    const order = printLog.find(o => o && o.id === orderId);
    const f = order && KhaytPrintRuns.fields(order, { machineId, at: new Date().toISOString(), started, file: fileName, sentAs });
    if (!f) return;
    order.machineId = f.machineId;
    order.printRuns = f.printRuns;
    if (f.plannedMachineId) order.plannedMachineId = f.plannedMachineId;
    else delete order.plannedMachineId;
    saveAll();
  }

  const api = {
    pendingHoursBefore,
    updateKanbanLiveStatus,
    kanbanSlicePrint,
    openScheduleSuggestions,
    runAutoSchedule,
    setupKanbanDrag,
    kanbanUrgencyScore,
    kanbanQueuePos,
    sortColumnOrders,
    studioKanbanProgress,
    studioKanbanDuePill,
    renderStudioKanbanCard,
    boardCardActions,
    boardQuoteCardHtml,
    studioKanbanDecorateColumns,
    renderKanban,
    renderMachineQueues,
  };

  Object.assign(global, api);
  global.KhaytKanban = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
