'use strict';
/**
 * THE USB PRINTER SCREENS (item 103 (a); Figma 270:151 A0, A, A2, B, C, D). The window's face of
 * renderer/marlin-usb.js: the preview switch, the printer form's "USB cable" section, Khayt's port sheet,
 * the "may restart" question and the card's states. Read-only throughout (#3229).
 *
 * OFF UNLESS THE SHOP TURNED IT ON: everything here asks enabled() (settings.usbPrinters === true) first.
 * main asks the same switch on its own (lib/main/serial-permission.js), so a bug here cannot reach a port.
 *
 * WHERE IT LIVES ON A PRINTER: machine.usb = { baudRate }, NOT printerApi. printerApi is what the network
 * side reads (polling, sending, auto-dispatch, the phone's hasPrinterApi), and none of it may think a USB
 * printer is a network one.
 *
 * TEXT FROM THE DEVICE (firmware name, machine type, the printer's error) and port names are only ever
 * values in html`…`, which escapes them: they show as text, never as markup.
 *
 * Pure of globals: init(env) is handed the document, the switch, t(), the hub API, navigator.serial,
 * confirmModal and its clock, so test/marlin-usb-ui.test.js drives it in jsdom against the practice printer.
 */
(function (global) {
  const H = global.KhaytHtml || (typeof require === 'function' ? require('../lib/html-tag.js') : null);
  const Usb = global.KhaytMarlinUsb || (typeof require === 'function' ? require('./marlin-usb.js') : null);
  const { html } = H;

  const QUIET_CHECK_S = 30;

  /** The machine's speed, kept on the printer: one of BAUD_RATES, else the default. */
  function baudOf(machine) {
    const b = machine && machine.usb && Number(machine.usb.baudRate);
    return Usb.BAUD_RATES.includes(b) ? b : Usb.DEFAULT_BAUD;
  }

  /** The printer form's "USB cable" section (frame A). Nothing at all while the preview is off. */
  function formHtml(draft, t, on) {
    if (!on) return html``;
    const has = !!(draft && draft.usb);
    const baud = baudOf(draft);
    return html`<div class="usb-form" style="margin-top:18px; padding-top:14px; border-top:1px solid var(--border-soft);">
      <label class="usb-form-on" style="display:flex; gap:8px; align-items:center; margin:0; font-weight:600;">
        <input type="checkbox" id="machUsbOn"${has ? html` checked` : ''}> ${t('usb.form_on')}
      </label>
      <p class="muted" style="font-size:11.5px; margin:6px 0 0; line-height:1.45;">${t('usb.form_note')}</p>
      <div class="usb-form-speed" style="margin-top:8px;">
        <label for="machUsbBaud" style="margin-top:0;">${t('usb.speed')}</label>
        <select id="machUsbBaud" style="font-size:12.5px;">
          ${Usb.BAUD_RATES.map((b) => html`<option value="${b}"${b === baud ? html` selected` : ''}>${b}</option>`)}
        </select>
        <div class="muted" style="font-size:11px; margin-top:4px;">${t('usb.speed_hint')}</div>
      </div>
    </div>`;
  }

  /**
   * The form's answer for machine.usb: { baudRate } when ticked, null when not. While the preview is off
   * the section is not drawn, and whatever the printer had is KEPT (`prev`): turning the preview off
   * hides USB, it does not forget it.
   */
  function readForm(root, prev, on) {
    if (!on || !root) return prev || null;
    const box = root.querySelector('#machUsbOn');
    if (!box) return prev || null;
    if (!box.checked) return null;
    const b = Number((root.querySelector('#machUsbBaud') || {}).value);
    return { baudRate: Usb.BAUD_RATES.includes(b) ? b : Usb.DEFAULT_BAUD };
  }

  const fmtTemp = (p) => (p ? `${Math.round(p.current)} / ${Math.round(p.target)} °C` : '');
  const fmtPos = (p) => (p ? ['X', 'Y', 'Z'].filter((k) => typeof p[k.toLowerCase()] === 'number').map((k) => `${k} ${p[k.toLowerCase()].toFixed(k === 'Z' ? 2 : 1)}`).join(' · ') : '');
  const fmtMB = (b) => (typeof b === 'number' ? (b / 1048576).toFixed(1) + ' MB' : '');

  function ago(t, ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 90 ? t('usb.ago_s', { n: String(s) }) : t('usb.ago_min', { n: String(Math.round(s / 60)) });
  }

  /**
   * One USB printer's card body (frames C and D), from the connector's view. `seen` is when it was last
   * heard (kept by the caller across a disconnect, for "Last seen"); `tag` is the app's language
   * (localeTag()), so the time reads as the rest of the app does.
   */
  function cardHtml(view, machine, t, now, seen, tag) {
    const v = view || { phase: 'idle', state: null };
    const s = v.state;
    const fw = s && s.firmware;
    const meta = [t('usb.cable'), fw && fw.name ? [fw.name, fw.version].filter(Boolean).join(' ') : t('usb.not_identified'), fw && fw.machineType].filter(Boolean).join(' · ');
    const row = (label, value) => (value ? html`<div class="usb-row"><span class="usb-k">${label}</span><span class="usb-v">${value}</span></div>` : '');
    const btn = (act, label, primary) => html`<button type="button" class="btn small${primary ? ' primary' : ' ghost'}" data-usb-act="${act}" data-id="${machine.id}">${label}</button>`;
    const box = (status, tone, body, extra, actions) => html`<div class="usb-card usb-${tone}" data-usb-status="${status}">
      <div class="usb-meta">${meta}</div>
      <div class="usb-status">${body.title}</div>
      ${extra}
      ${body.note ? html`<p class="usb-note">${body.note}</p>` : ''}
      <div class="usb-actions">${actions}</div>
    </div>`;

    if (v.phase === 'picking' || v.phase === 'asking' || v.phase === 'opening') {
      return box(v.phase, 'wait', { title: t('usb.s_connecting'), note: '' }, '', '');
    }
    const status = s ? s.status : 'idle';
    if (!s || v.phase === 'idle') {
      const after = s && status === 'disconnected';
      const extra = after && seen ? row(t('usb.last_seen'), new Date(seen).toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' })) : '';
      return box(after ? 'disconnected' : 'idle', after ? 'off' : 'idle',
        { title: after ? t('usb.s_disconnected') : t('usb.s_idle'), note: after ? t('usb.d_disconnected') : t('usb.d_idle') },
        extra, btn('connect', after ? t('usb.connect_again') : t('usb.connect'), true));
    }
    const temps = s.temps;
    const tempRows = temps ? [
      ...(temps.hotends || []).map((h, i, all) => row(all.length > 1 ? t('usb.nozzle_n', { n: String(h.index + 1) }) : t('usb.nozzle'), fmtTemp(h))),
      row(t('usb.bed'), fmtTemp(temps.bed)),
    ] : [];
    const sd = s.sd;
    const off = btn('disconnect', t('usb.disconnect'), false);
    // No "who are you" answer, and the line is garbled or nothing came back in time: the speed is the
    // likely cause, so say so (Dev Hub Dec 11). Khayt never tries another speed on its own.
    const speedHint = !fw || !fw.name ? ((s.garbled > 0 || s.timeouts > 0) ? html`<p class="usb-note usb-speed">${t('usb.check_speed', { baud: String(baudOf(machine)) })}</p>` : '') : '';
    switch (status) {
      case 'connecting':
        return box(status, 'wait', { title: t('usb.s_connecting'), note: t('usb.d_connecting') }, speedHint, off);
      case 'rebooted':
        return box(status, 'wait', { title: t('usb.s_rebooted'), note: t('usb.d_rebooted') }, '', off);
      case 'busy':
        return box(status, 'busy', { title: t('usb.s_busy'), note: t('usb.d_busy') }, tempRows, off);
      case 'runout':
        return box(status, 'warn', { title: t('usb.s_runout'), note: t('usb.d_runout') },
          sd && typeof sd.percent === 'number' ? row(t('usb.card'), t('usb.paused_at', { pct: String(Math.floor(sd.percent)) })) : '', off);
      case 'halted':
        return box(status, 'bad', { title: t('usb.s_halted'), note: t('usb.d_halted') }, row(t('usb.said'), s.lastError || ''), off);
      case 'not_responding':
        return box(status, 'warn', { title: t('usb.s_stale'), note: t('usb.d_stale', { n: String(QUIET_CHECK_S) }) },
          s.lastLineAt != null ? row(t('usb.last_heard'), ago(t, now - s.lastLineAt)) : '', off);
      default: {
        const printing = sd && sd.printing;
        const title = printing && typeof sd.percent === 'number' ? t('usb.s_printing', { pct: String(Math.floor(sd.percent)) }) : t('usb.s_ready');
        return box(status, 'ok', { title, note: t('usb.readonly') }, [
          ...tempRows,
          row(t('usb.head'), fmtPos(s.position)),
          printing && typeof sd.byte === 'number' && typeof sd.total === 'number' ? row(t('usb.card'), t('usb.card_of', { done: fmtMB(sd.byte), total: fmtMB(sd.total) })) : '',
          speedHint,
        ], off);
      }
    }
  }

  /** Khayt's port sheet (frame A2): the ports by their own names, as text. → the picked portId, or ''. */
  function sheetHtml(ports, t) {
    const list = Array.isArray(ports) ? ports : [];
    return html`<div class="modal usb-sheet" role="dialog" aria-modal="true" aria-labelledby="usbSheetTitle">
      <h3 id="usbSheetTitle">${t('usb.pick_title')}</h3>
      ${list.length ? html`<fieldset class="usb-ports"><legend>${t('usb.pick_list')}</legend>
        ${list.map((p, i) => html`<label class="usb-port"><input type="radio" name="usbPort" value="${p.portId}"${i === 0 ? html` checked` : ''}> <span>${p.name || p.portId}</span></label>`)}
      </fieldset>` : html`<p class="usb-none">${t('usb.pick_none')}</p>`}
      <div class="btn-row">
        <button type="button" class="btn ghost" data-act="cancel">${t('common.cancel')}</button>
        ${list.length ? html`<button type="button" class="btn primary" data-act="use">${t('usb.pick_use')}</button>` : ''}
      </div>
    </div>`;
  }

  function init(env) {
    const e = env || {};
    const doc = e.document;
    const t = e.t || ((k) => k);
    const on = () => { try { return e.enabled() === true; } catch (err) { return false; } };
    const now = e.now || (() => Date.now());
    const tagOf = () => { try { return typeof e.localeTag === 'function' ? e.localeTag() : undefined; } catch (err) { return undefined; } };
    const connectors = new Map();   // machine id → connector
    const seen = new Map();         // machine id → when last heard (for "Last seen")
    let picking = 0;                // connectors waiting on the port sheet

    /** frame B, before every open. Cancel is the default button; Escape and a click outside are Cancel. */
    // A yes counts only if the preview is still on when it is given.
    async function ask() {
      const yes = await e.confirmModal(t('usb.ask_body'), { title: t('usb.ask_title'), okText: t('usb.ask_ok'), cancelText: t('common.cancel'), focusCancel: true });
      return yes === true && on();
    }

    function connectorFor(id) {
      let c = connectors.get(id);
      if (!c) {
        c = Usb.createConnector(Object.assign({ serial: e.serial, ask, now, enabled: on }, e.connectorEnv || {}));
        c.onChange((v) => {
          if (v.state && v.state.lastLineAt != null) seen.set(id, v.state.lastLineAt);
          paint(id);
        });
        connectors.set(id, c);
      }
      return c;
    }

    function paint(id) {
      if (!doc) return;
      const machine = (e.machines() || []).find((m) => m && m.id === id);
      for (const el of doc.querySelectorAll('[data-usb-card]')) {
        if (el.getAttribute('data-usb-card') !== id) continue;
        if (!machine || !machine.usb || !on()) { el.innerHTML = ''; continue; }
        const c = connectors.get(id);
        const view = c ? { phase: c.phase, state: c.session ? c.session.state : null } : null;
        el.innerHTML = html`${cardHtml(view, machine, t, now(), seen.get(id), tagOf())}`;
      }
    }

    /** Every USB card on screen, after the machines list is drawn. */
    function paintAll() {
      // The preview switched off: every port is closed and given up (forget), not just hidden, so this
      // window keeps no grant for it (#3272 review: a port Electron granted for the session is out of main's reach).
      if (!on()) for (const c of connectors.values()) if (c.phase !== 'idle' || c.port) c.forget();
      if (!doc) return;
      for (const el of doc.querySelectorAll('[data-usb-card]')) paint(el.getAttribute('data-usb-card'));
    }

    async function connect(id) {
      if (!on()) return { ok: false, reason: 'off' };
      const machine = (e.machines() || []).find((m) => m && m.id === id);
      if (!machine || !machine.usb) return { ok: false, reason: 'not_usb' };
      const c = connectorFor(id);
      // Connect again: the port this window already has, so no sheet. The question is still asked.
      const again = c.session && c.session.state.status === 'disconnected' ? c.port : null;
      if (!again) picking++;
      let r;
      try { r = await c.connect({ port: again || undefined, baudRate: baudOf(machine) }); } finally { if (!again) picking--; }
      if (!r.ok && r.reason !== 'cancelled' && r.reason !== 'no_port' && r.reason !== 'off' && e.toast) e.toast(t(r.reason === 'open_failed' ? 'usb.err_open' : 'usb.err_serial'), 'error');
      paint(id);
      return r;
    }

    function disconnect(id) {
      const c = connectors.get(id);
      if (c) c.disconnect();
      paint(id);
    }

    /**
     * main's select-serial-port, sent to this window as serial:choose. The sheet is shown only while the
     * shop is connecting a printer here; otherwise, or with the preview off, the answer is '' at once.
     */
    function onChoose(ports, nonce) {
      const answer = (id) => { try { e.hub.serialChosen(nonce, typeof id === 'string' ? id : ''); } catch (err) { /* main times out */ } };
      if (!on() || picking <= 0 || !doc || !e.appendStackedModal) { answer(''); return null; }
      const overlay = e.appendStackedModal(String(sheetHtml(ports, t)));
      let done = false;
      const finish = (id) => {
        if (done) return;
        done = true;
        doc.removeEventListener('keydown', esc, true);
        overlay.remove();
        answer(id);
      };
      const esc = (ev) => { if (ev.key === 'Escape') finish(''); };
      doc.addEventListener('keydown', esc, true);
      const use = overlay.querySelector('[data-act="use"]');
      if (use) use.addEventListener('click', () => { const r = overlay.querySelector('input[name="usbPort"]:checked'); finish(r ? r.value : ''); });
      overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => finish(''));
      overlay.addEventListener('click', (ev) => { if (ev.target === overlay) finish(''); });
      return overlay;
    }

    if (e.hub && typeof e.hub.onSerialChoose === 'function') e.hub.onSerialChoose(onChoose);
    if (doc) {
      doc.addEventListener('click', (ev) => {
        const b = ev.target && ev.target.closest ? ev.target.closest('[data-usb-act]') : null;
        if (!b) return;
        const id = b.getAttribute('data-id');
        if (b.getAttribute('data-usb-act') === 'connect') connect(id);
        else if (b.getAttribute('data-usb-act') === 'disconnect') disconnect(id);
      });
    }

    return { connect, disconnect, paint, paintAll, onChoose, enabled: on, get connectors() { return connectors; } };
  }

  const api = Object.freeze({ init, formHtml, readForm, cardHtml, sheetHtml, baudOf });
  global.KhaytMarlinUsbUi = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
