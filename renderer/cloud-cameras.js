'use strict';
/**
 * Settings › Khayt Cloud › "Cameras away from the shop": the switch "Use this computer for
 * cameras" (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 403:151, frames A–G, approved by Dev Hub for
 * Turki on Dec 21; the Mac's 386:151 with this computer's words).
 *
 * Main decides everything (lib/main/cloud-camera-uploader.js, its rules lib/camera-upload.js);
 * this draws its `state()` and hands the owner's switch back. Shown once Khayt Cloud is
 * unlocked for the book's own shop and the role may hold the place (`shown`). The switch is
 * the owner's; for anyone else it is shown dimmed with the line that says who chooses (D).
 * Bed Ready never loads this file, so the row is never there.
 */
(function (global) {
  const api = () => global.hubAPI || null;
  function tr(k, vars) { return typeof t === 'function' ? t(k, vars) : k; }

  /** In the shop's language; Arabic keeps Latin digits (localeTag's -u-nu-latn). */
  function when(iso) {
    const d = new Date(iso);
    if (!iso || !Number.isFinite(d.getTime())) return '—';
    const tag = typeof localeTag === 'function' ? localeTag() : 'en-US';
    try { return d.toLocaleString(tag, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (_) { return iso.slice(0, 16); }
  }

  /** The line under the switch, for who is looking and who holds the place (the Mac's caption). */
  function caption(s) {
    if (!s.owner) return s.on ? tr('cloud.cam_up_member_on') : tr('cloud.cam_up_member_off');
    const h = s.holder;
    if (h && h.kind === 'this') return tr('cloud.cam_up_this');
    if (h && h.kind === 'another') return tr('cloud.cam_up_another', { since: when(h.since) });
    if (h && h.kind === 'nobody' && s.on) return tr('cloud.cam_up_nobody_auto');
    return tr('cloud.cam_up_nobody');
  }

  const PROBLEMS = {
    owner_only: () => tr('cloud.cam_up_owner_only'),
    taken: () => tr('cloud.cam_up_taken'),
    sign_in: () => tr('cloud.cam_up_sign_in'),
    offline: () => tr('cloud.cam_up_offline'),
    failed: () => tr('cloud.cam_up_failed'),
  };

  /** The row from a state, through html`` (lib/html-tag.js), which escapes every value. */
  function rowHtml(s) {
    const h = global.html;
    if (!s || !s.shown || typeof h !== 'function') return h ? h`` : '';
    const may = s.owner && !s.changing && s.known;
    const problem = s.problem && PROBLEMS[s.problem] ? PROBLEMS[s.problem]() : '';
    const sending = s.sending && s.sending.length ? tr('cloud.cam_up_sending', { machines: s.sending.join(', ') }) : '';
    return h`<div class="cloud-cameras">
      <h4 class="cloud-cameras-title">${tr('cloud.cam_up_title')}</h4>
      <div class="cloud-cameras-card${s.owner ? '' : ' dim'}">
        <div class="cloud-cameras-head">
          <button type="button" class="iu-switch${s.on ? ' on' : ''}" role="switch" aria-checked="${s.on ? 'true' : 'false'}" aria-labelledby="cloudCamerasLabel" data-cloud-cameras ${may ? '' : 'disabled'}><span class="iu-knob"></span></button>
          <span id="cloudCamerasLabel">${tr('cloud.cam_up_switch')}</span>
        </div>
        <p class="cloud-cameras-caption">${caption(s)}</p>
        ${sending ? h`<p class="cloud-cameras-sending">${sending}</p>` : ''}
        ${problem ? h`<p class="cloud-cameras-problem" role="status">${problem}</p>` : ''}
      </div>
    </div>`;
  }

  let listening = false;
  let shownIn = null;

  /**
   * Draws the row. `ask` (only when the row is opened) asks Khayt Cloud who holds the place;
   * every other redraw, a 'changed' from main included, reads main's state with no network,
   * or a redraw would ask, the answer would say 'changed', and so on (Fable H1, #3531).
   */
  async function draw(el, ask) {
    const a = api();
    if (!a || !a.cloudCamerasState || !el || !el.isConnected) return;
    let s = null;
    try { s = await (ask && a.cloudCamerasRefresh ? a.cloudCamerasRefresh() : a.cloudCamerasState()); } catch (_) { s = null; }
    if (!el.isConnected) return;
    el.innerHTML = html`${rowHtml(s)}`;
    const sw = el.querySelector('[data-cloud-cameras]');
    if (sw) {
      sw.addEventListener('click', async () => {
        if (sw.disabled) return;
        sw.disabled = true;
        const want = sw.getAttribute('aria-checked') !== 'true';
        try { await a.cloudCamerasSet(want); } catch (_) { /* the state says */ }
        draw(el);
      });
    }
  }

  /** After renderCloudSettings: draw the row, and again whenever main says it changed. */
  function wire(root) {
    const el = root && root.querySelector ? root.querySelector('#cloudCamerasRow') : null;
    shownIn = el;
    if (!el) return;
    draw(el, true);
    const a = api();
    if (!listening && a && a.onCloudCamerasChanged) {
      listening = true;
      a.onCloudCamerasChanged(() => { if (shownIn && shownIn.isConnected) draw(shownIn); });
    }
  }

  global.KhaytCloudCameras = { wire, rowHtml, caption };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.KhaytCloudCameras;
})(typeof globalThis !== 'undefined' ? globalThis : window);
