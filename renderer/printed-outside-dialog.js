/**
 * "Printed outside Khayt…" (Figma page 29, frame 6; the Mac's PrintedOutsideSheet, #2751).
 *
 * A job printed from the printer's own screen, or sent by a slicer, never went
 * through Khayt. The shop picks the printer and the print from that printer's
 * own history; Khayt keeps the printer on the job and, when the job has none
 * yet, that print's time-lapse as a link to the printer. Then, if asked, the
 * job is finished the ordinary way (updateStatus, which asks what it took).
 *
 * The rules are lib/printed-outside.js. The two reads are the main process's
 * (hub:printed-outside-list); the time-lapse record is worked out there too
 * from a fresh read (hub:printed-outside-record), so this window never builds
 * a camera file name. NOTHING IS SENT TO THE PRINTER.
 */
(function (global) {
  'use strict';

  const PO = () => global.KhaytPrintedOutside;
  /** A value placed inside a sentence keeps its own direction (U+2068…U+2069):
   *  "34 MB" or "SB Sphere Bolt · OUT-2" inside Arabic otherwise reorders. */
  const iso = (v) => (v ? `\u2068${v}\u2069` : '');

  /** "34 MB": a time-lapse is tens of MB, a whole number is enough. */
  const sizeText = (n) => {
    const b = Number(n);
    if (!Number.isFinite(b) || b <= 0) return '';
    return b >= 1048576 ? `${Math.max(1, Math.round(b / 1048576))} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
  };

  /** "today 22:58", "yesterday 16:40", or the date and time. */
  function whenText(endedS) {
    if (!Number.isFinite(endedS)) return '';
    const d = new Date(endedS * 1000);
    const tag = typeof localeTag === 'function' ? localeTag() : undefined;
    const time = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' }).format(d);
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - day0) / 86400000);
    if (days === 0 || days === -1) {
      const word = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(days, 'day');
      return `${word} ${time}`;
    }
    return new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
  }

  /** "18 min", "4 h 29 min". */
  function durationText(seconds) {
    if (!Number.isFinite(seconds)) return '';
    const tag = typeof localeTag === 'function' ? localeTag() : undefined;
    const mins = Math.max(1, Math.round(seconds / 60));
    const unit = (n, u) => new Intl.NumberFormat(tag, { style: 'unit', unit: u, unitDisplay: 'short' }).format(n);
    return mins < 60 ? unit(mins, 'minute') : `${unit(Math.floor(mins / 60), 'hour')} ${unit(mins % 60, 'minute')}`;
  }

  function statusLine(p) {
    const vars = { when: iso(whenText(p.endedAt)), time: iso(durationText(p.seconds)) };
    // Moonraker's word for how the PRINT ended, not a job's status.
    const key = ({ completed: 'pout.finished', cancelled: 'pout.cancelled' })[p.status] || 'pout.stopped';
    return t(key, vars).replace(/\s·\s$/, '');
  }

  function openPrintedOutside(orderId) {
    const order = printLog.find((o) => o.id === orderId);
    if (!order || !PO() || !PO().mayOffer(order, machines)) return;
    const printers = PO().historyPrinters(machines);
    const st = {
      machineId: (order.machineId && printers.some((m) => m.id === order.machineId)) ? order.machineId : printers[0].id,
      prints: null, error: '', chosen: '', keepLapse: true, finish: false, seq: 0,
    };
    const job = iso([order.project, order.jobNumber || order.id].filter(Boolean).join(' · '));
    const machineOf = (id) => printers.find((m) => m.id === id);

    const bodyHtml = `<div class="pout">
      <p class="pout-for">${escapeHtml(t('pout.for', { job }))}</p>
      <label class="pout-row"><span>${escapeHtml(t('pout.printer'))}</span>
        <select data-pout="machine">${printers.map((m) => `<option value="${escapeHtml(m.id)}"${m.id === st.machineId ? ' selected' : ''}>${escapeHtml(m.name || m.id)}</option>`).join('')}</select></label>
      <div data-pout="list" aria-live="polite"></div>
      <hr class="pout-rule">
      <div data-pout="lapseBox"></div>
      <label class="pout-check"><input type="checkbox" data-pout="finish"> <span>${escapeHtml(t('pout.mark_finished'))}</span></label>
      <p class="pout-note">${escapeHtml(t('pout.note'))}</p>
    </div>`;

    openFormModal({
      title: t('pout.title'),
      bodyHtml,
      saveLabel: t('pout.keep'),
      sizeLg: false,
      onMount(modal) {
        const q = (k) => modal.querySelector(`[data-pout="${k}"]`);
        const save = modal.querySelector('.modal-footer [data-act="save"]');
        const chosen = () => (st.prints || []).find((p) => p.id === st.chosen) || null;
        const drawLapse = () => {
          const p = chosen();
          const m = machineOf(st.machineId);
          // Offered only for a print with a time-lapse, on a job that has none yet.
          q('lapseBox').innerHTML = p && p.lapse && !order.printerTimelapse
            ? `<label class="pout-check"><input type="checkbox" data-pout="keepLapse"${st.keepLapse ? ' checked' : ''}>
                 <span>${escapeHtml(t('pout.keep_lapse'))}<small class="pout-hint">${escapeHtml(t('pout.keep_lapse_hint', { machine: iso((m && m.name) || '') }))}</small></span></label>`
            : '';
          save.disabled = !p;
        };
        const drawList = () => {
          const m = machineOf(st.machineId);
          const name = (m && m.name) || '';
          let html;
          if (st.prints === null && !st.error) html = `<p class="pout-muted">${escapeHtml(t('pout.reading', { machine: iso(name) }))}</p>`;
          else if (st.error) html = `<p class="pout-warn" role="alert">${escapeHtml(t('pout.unreadable', { machine: iso(name), why: st.error }))}</p>`;
          else if (!st.prints.length) html = `<p class="pout-muted">${escapeHtml(t('pout.empty', { machine: iso(name) }))}</p>`;
          else {
            html = `<div class="pout-eyebrow">${escapeHtml(t('pout.on', { machine: iso(name) }))}</div>
              <div class="pout-runs" role="radiogroup" aria-label="${escapeHtml(t('pout.on', { machine: iso(name) }))}">${st.prints.map((p) => `
              <label class="pout-run${p.id === st.chosen ? ' on' : ''}" data-pout-run="${escapeHtml(p.id)}">
                <input type="radio" name="poutRun" value="${escapeHtml(p.id)}"${p.id === st.chosen ? ' checked' : ''}>
                <span class="pout-run-text"><bdi class="pout-file">${escapeHtml(p.filename)}</bdi><span class="pout-sub">${escapeHtml(statusLine(p))}</span></span>
                ${p.lapse && sizeText(p.lapse.bytes) ? `<span class="pout-lapse">${escapeHtml(t('pout.lapse', { size: iso(sizeText(p.lapse.bytes)) }))}</span>` : (p.lapse ? `<span class="pout-lapse">${escapeHtml(t('pout.lapse', { size: '' }).replace(/\s·\s*$/, ''))}</span>` : '')}
              </label>`).join('')}</div>`;
          }
          q('list').innerHTML = html;
          drawLapse();
        };
        const load = async () => {
          const my = ++st.seq;
          st.prints = null; st.error = ''; st.chosen = '';
          drawList();
          const m = machineOf(st.machineId);
          let r;
          try { r = await window.hubAPI.printedOutsideList({ machine: m }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
          if (my !== st.seq) return;   // the shop chose another printer meanwhile
          if (r && r.ok) st.prints = Array.isArray(r.prints) ? r.prints : [];
          else st.error = (r && r.error) || '?';
          drawList();
        };
        q('machine').addEventListener('change', (e) => { st.machineId = e.target.value; load(); });
        modal.addEventListener('change', (e) => {
          if (e.target.name === 'poutRun') {
            st.chosen = e.target.value;
            modal.querySelectorAll('.pout-run').forEach((l) => l.classList.toggle('on', l.dataset.poutRun === st.chosen));
            drawLapse();
          }
          if (e.target.dataset.pout === 'keepLapse') st.keepLapse = e.target.checked;
          if (e.target.dataset.pout === 'finish') st.finish = e.target.checked;
        });
        save.disabled = true;
        load();
      },
      async onSave() {
        const p = (st.prints || []).find((x) => x.id === st.chosen);
        const m = machineOf(st.machineId);
        if (!p || !m) return false;
        const live = printLog.find((o) => o.id === orderId);
        if (!live) return true;
        let record = null;
        if (p.lapse && st.keepLapse && !live.printerTimelapse) {
          const r = await window.hubAPI.printedOutsideRecord({ machine: m, historyId: p.id });
          if (!r || !r.ok) { toast(t('pout.unreadable', { machine: m.name || '', why: (r && r.error) || '?' }), 'error', 6000); return false; }
          record = r.record || null;
        }
        // ONE write: the printer, and the time-lapse when the job has none.
        Object.assign(live, PO().kept(live, m.id, record));
        saveAll();
        if (typeof global.renderLogs === 'function') global.renderLogs();
        // Then, if asked, the ordinary finish: after this sheet has closed,
        // because finishing may ask what the job took in a sheet of its own.
        if (st.finish && !KhaytOrderStatus.isFinished(live) && typeof global.updateStatus === 'function') {
          setTimeout(() => global.updateStatus(orderId, 'completed'), 0);
        }
        return true;
      },
    });
  }

  Object.assign(global, { openPrintedOutside });
})(typeof window !== 'undefined' ? window : globalThis);
