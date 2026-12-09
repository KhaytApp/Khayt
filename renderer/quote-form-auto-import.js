/**
 * Settings › Sales channels › Quote form › "Import requests as quotes
 * automatically": quote-form requests come in as quotes by themselves.
 *
 * The Mac's switch (QuoteFormEmbedSection.swift) and its pass
 * (WebStoreOrders.swift `recordPaidWebStoreOrders`, the quote-form half):
 *
 *   - OFF unless the shop asks, and a choice made PER COMPUTER (localStorage),
 *     as the Mac keeps it per Mac: two computers on one shop should not both
 *     be told to do it without either knowing.
 *   - While on: a first look 20 s after Khayt opens, then every two minutes.
 *   - Quote-form requests ONLY (`payload.source === 'quote-form'`). A store
 *     order is never imported by itself (lib/quote-form-intake.js `candidates`).
 *   - Each goes through the Import button's own path
 *     (renderer/integrations.js `takeIntakeAsQuote`): file downloaded and
 *     checked, the quote written and on disk, and only then the request
 *     deleted. Nothing is sent to the customer: a quote waits to be sent.
 *   - A request that fails is left in Order requests with its file and not
 *     tried again until Khayt restarts (the Mac's `webStoreGaveUp`); the reason
 *     shows under the switch. A delete that did not go through is NOT given up
 *     on: the next pass finds the quote already in the book and only deletes.
 */
(function (global) {
  'use strict';

  const KEY = 'khayt.quoteForm.autoImport';
  const I = () => global.KhaytQuoteFormIntake;
  const state = {
    gaveUp: new Set(),
    busy: false,
    last: null,       // { n, at } — the last pass that brought something in
    problems: [],     // [{ id, title, said }] — requests left for a person this session
    undeleted: new Set(), // requests made quotes whose delete did not go through yet
    timer: null,
  };

  function isOn() {
    try { return global.localStorage.getItem(KEY) === '1'; } catch { return false; }
  }

  /** Whoever may make orders may turn it on or off (the operator lock agrees). */
  function canChange() {
    return typeof operatorCan !== 'function' || operatorCan('orders', 'create');
  }

  function cloud() {
    const c = (typeof settings !== 'undefined' && settings && settings.cloud) || {};
    return (c.url && c.shopId && c.token) ? c : null;
  }

  function redraw() {
    if (typeof global.redrawQuoteFormEmbed === 'function') global.redrawQuoteFormEmbed();
  }

  function titleOf(it) {
    const p = (it && it.payload) || {};
    return String(p.title || (p.description || '').split('\n')[0] || it.id).slice(0, 80);
  }

  /**
   * One pass. Returns how many quotes it made. Never throws: a pass that
   * cannot reach the cloud tries again in two minutes, quietly.
   */
  async function pass() {
    const Q = I();
    if (!isOn() || state.busy || !Q) return 0;
    // The signed-in operator's role, as the Import button's: someone who may
    // not create orders makes none by leaving Khayt open. The pass waits; the
    // card says so, and it goes on when someone who may is signed in.
    if (!canChange()) { redraw(); return 0; }
    const c = cloud();
    if (!c || typeof global.takeIntakeAsQuote !== 'function' || !global.hubAPI || !global.hubAPI.cloudIntakeList) return 0;
    state.busy = true;
    let made = 0;
    try {
      let items = [];
      try {
        const r = await global.hubAPI.cloudIntakeList({ url: c.url, shopId: c.shopId, token: c.token });
        if (!r || !r.ok) return 0;
        items = r.items || [];
      } catch { return 0; }
      // A request kept earlier that is no longer waiting (imported or
      // dismissed by hand) stops being reported.
      const waiting = new Set(items.map((x) => x && x.id));
      state.problems = state.problems.filter((x) => waiting.has(x.id));
      for (const id of [...state.undeleted]) if (!waiting.has(id)) state.undeleted.delete(id);
      const inFlight = global.intakeInFlight instanceof Set ? global.intakeInFlight : new Set();
      for (const it of Q.candidates(items, state.gaveUp, inFlight)) {
        // Switched off part-way through a pass: stop at the next request.
        if (!isOn()) break;
        // Looked at again for EACH request, as the Mac's `where` clause is: the
        // Import button may have taken this one while an earlier one downloaded.
        // Its in-flight mark is the button's, and only the button clears it.
        if (inFlight.has(it.id) || state.gaveUp.has(it.id)) continue;
        inFlight.add(it.id);
        let r;
        try { r = await global.takeIntakeAsQuote(it, c, true); }
        catch (e) { console.error('[quote-form auto-import] the import threw', e); r = { ok: false, code: 'write', error: String((e && e.message) || e) }; }
        finally { inFlight.delete(it.id); }
        // Another computer is importing it, or already has, or the cloud could
        // not say who holds it: nothing to report, and not given up on — the
        // next pass finds it gone, free or answered.
        if (r && (r.code === 'claimed' || r.code === 'gone' || r.code === 'claim-error')) continue;
        if (!r || !r.ok) {
          // A number that could not be written (a refusing disk, #3178): NOTHING was made, so it is
          // said on the card but tried again on the next pass, not given up: the disk coming back
          // takes the request in by itself. Every other refusal is given up until pressed by hand.
          if (!(r && r.code === 'number')) state.gaveUp.add(it.id);
          const said = typeof global.intakeRefusalText === 'function' ? global.intakeRefusalText(r) : '';
          state.problems = state.problems.filter((x) => x.id !== it.id).concat([{ id: it.id, title: titleOf(it), said }]).slice(-3);
          continue;
        }
        if (r.drained === false) state.undeleted.add(it.id); else state.undeleted.delete(it.id);
        if (!r.already) made++;
      }
      if (made > 0) {
        state.last = { n: made, at: Date.now() };
        if (typeof renderLogs === 'function') { try { renderLogs(); } catch { /* the list redraws on its next visit */ } }
        if (typeof renderKanban === 'function') { try { renderKanban(); } catch { /* likewise */ } }
        if (typeof toast === 'function') toast(made === 1 ? t('qfe.auto_toast_one') : t('qfe.auto_toast', { n: made }), 'success', 6000);
      }
      return made;
    } finally {
      state.busy = false;
      redraw();
    }
  }

  function stop() {
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  }

  /** The next pass `ms` from now, then every two minutes while it stays on. */
  function schedule(ms) {
    stop();
    const Q = I();
    if (!isOn() || !Q) return;
    state.timer = setTimeout(async () => {
      state.timer = null;
      await pass();
      schedule(Q.PASS_EVERY_MS);
    }, ms);
  }

  function setOn(on) {
    try {
      if (on) global.localStorage.setItem(KEY, '1');
      else global.localStorage.removeItem(KEY);
    } catch { /* storage refused: the switch shows what is stored */ }
    if (isOn()) schedule(1000); else stop();
    redraw();
  }

  function timeOf(ms) {
    try { return new Date(ms).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' }); }
    catch { return new Date(ms).toISOString().slice(11, 16); }
  }

  /** The switch and its lines, for the quote-form card (renderer/quote-form-embed.js). */
  function quoteFormAutoImportHtml() {
    const on = isOn();
    const may = canChange();
    const label = t('qfe.auto_import');
    const out = [`<div class="qfe-switch-row"><button type="button" class="iu-switch${on ? ' on' : ''}" id="qfe_auto" role="switch" aria-checked="${on}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"${may ? '' : ' disabled'}><span class="iu-knob"></span></button><label for="qfe_auto" class="qfe-switch-label">${escapeHtml(label)}</label></div>`];
    const hint = (text, cls) => `<div class="settings-field-hint${cls ? ' ' + cls : ''}">${escapeHtml(text)}</div>`;
    out.push(hint(t('qfe.auto_import_hint')));
    if (!may) out.push(hint(t('qfe.auto_no_permission')));
    if (on && !may) out.push(hint('⚠ ' + t('qfe.auto_paused_role'), 'qfe-warn'));
    if (on && may) {
      if (state.last) {
        const line = state.last.n === 1 ? t('qfe.auto_last_one', { time: timeOf(state.last.at) }) : t('qfe.auto_last', { n: state.last.n, time: timeOf(state.last.at) });
        out.push(hint('✓ ' + line));
      } else if (!state.problems.length) out.push(hint(t('qfe.auto_every')));
      for (const p of state.problems) out.push(hint('⚠ ' + t('qfe.auto_kept', { title: p.title, why: p.said, place: t('intake.requests') }), 'qfe-warn'));
      if (state.undeleted.size) out.push(hint('⚠ ' + t('qfe.auto_not_deleted', { place: t('intake.requests') }), 'qfe-warn'));
    }
    return out.join('');
  }

  function onClick(e) {
    const b = e.target && e.target.closest && e.target.closest('#qfe_auto');
    if (!b || b.disabled || !canChange()) return;
    setOn(!isOn());
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('click', onClick);
    document.addEventListener('DOMContentLoaded', () => { const Q = I(); if (Q && isOn()) schedule(Q.PASS_FIRST_MS); });
  }

  /** A request deleted on Khayt Cloud by anyone here (the button, or a later pass): its warning goes now, not at the next pass. */
  function deleted(id) {
    if (state.undeleted.delete(id)) redraw();
  }

  Object.assign(global, {
    quoteFormAutoImportHtml,
    quoteFormAutoImportDeleted: deleted,
    quoteFormAutoImportPass: pass,
    __quoteFormAutoImport: { state, isOn, setOn, schedule, stop, KEY },
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
