/**
 * Settings › Online Store › "Quote form for your store" (desktop).
 *
 * The cloud's embeddable quote form (khayt-cloud #144): switch it on, list the
 * websites that may frame it, hide "Quotes by Khayt", and copy the link, the
 * frame or the script onto the shop's own store. The Mac's
 * QuoteFormEmbedSection.swift, on the desktop: the same states, the same
 * wording, and the same rules, from the shared lib/quote-form-embed.js
 * (`KhaytQuoteFormEmbed`). Every address comes from the cloud's `links`;
 * nothing here builds one.
 *
 * Saves itself, like the Mac: the switch saves as it is flipped, the website
 * list has its own Save, and the pane's Save button is not its business. A
 * save the cloud (or the local rule) refuses puts the switch back where the
 * cloud has it: flipped and refused, it looked on and was not.
 *
 * Main holds the token; the window asks `hubAPI.cloudEmbed`.
 * Not here (parity gap 9): the Mac's "Import requests as quotes
 * automatically". The desktop turns a request into a quote by hand.
 *
 * Figma: file 7Iqw0GcrLLRW7CLDEhTa1P, page "Sales channels · Quote form +
 * Customer records (desktop)", frames A (160:154), C (162:496), D (162:571).
 */
(function (global) {
  'use strict';

  const Q = () => global.KhaytQuoteFormEmbed;
  const ui = {
    pane: null,          // null (asking) | { kind: 'needs-cloud' | 'not-available' | 'problem' | 'shown', ... }
    enabled: false, originsText: '', lang: 'ar', theme: 'light',
    busy: false, problem: '', copied: '',
    hideFooter: false, footerBusy: false, footerProblem: '', footerOffered: true,
    asked: false,
  };

  const cloud = () => (typeof settings !== 'undefined' && settings && settings.cloud) || {};
  const connected = () => { const c = cloud(); return !!(c.url && c.shopId && c.token); };
  /** Who the cloud lets change the form: the owner or a manager, and the operator lock agrees. */
  function canChange() {
    const role = cloud().role || 'owner';
    if (role !== 'owner' && role !== 'manager') return false;
    return typeof operatorCan !== 'function' || operatorCan('cloud', 'edit');
  }

  function sentence(f) {
    if (!f) return '';
    switch (f.code) {
      case 'not-available': return t('qfe.not_available');
      case 'not-allowed': return t('qfe.managers_only');
      case 'unauthorised': return t('qfe.err_unauthorised');
      case 'bad-origin': return t('qfe.err_origin', { value: f.value || '' });
      case 'too-many': return t('qfe.err_too_many', { n: Q().MAX_ORIGINS });
      case 'malformed': return t('qfe.err_malformed');
      case 'plan-required': return t('qfe.err_plan_required');
      case 'bad-footer': return t('qfe.err_bad_footer');
      case 'http': return t('qfe.err_http', { code: String(f.status || '') });
      default: return t('cr.failed');
    }
  }

  /** "{n} file" / "{n} files". (Shown only when the cloud gives no maximum; with one it is "{n} of {max} files".) */
  function countFiles(n) {
    return n === 1 ? t('qfe.files_count_one', { n }) : t('qfe.files_count', { n });
  }

  /** In the units the form itself says ("up to 32 MB" is 32 MiB), as the Mac does. */
  function size(bytes) {
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = Number(bytes) || 0, i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 || v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + ' ' + u[i];
  }

  function filesLine(f) {
    const parts = [];
    if (Number.isFinite(f.count)) parts.push(Number.isFinite(f.maxCount) ? t('qfe.files_count_of', { n: f.count, max: f.maxCount }) : countFiles(f.count));
    if (Number.isFinite(f.bytes)) parts.push(Number.isFinite(f.maxBytes) ? size(f.bytes) + ' / ' + size(f.maxBytes) : size(f.bytes));
    if (Number.isFinite(f.maxFileBytes)) parts.push(t('qfe.files_each', { size: size(f.maxFileBytes) }));
    return parts.map((p) => '⁨' + p + '⁩').join(' · ');
  }

  const sw = (id, on, label, disabled) => `<button type="button" class="iu-switch${on ? ' on' : ''}" id="${id}" role="switch" aria-checked="${on}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"${disabled ? ' disabled' : ''}><span class="iu-knob"></span></button>`;
  const switchRow = (id, on, label, disabled) => `<div class="qfe-switch-row">${sw(id, on, label, disabled)}<label for="${id}" class="qfe-switch-label">${escapeHtml(label)}</label></div>`;
  const hint = (s, cls) => `<p class="settings-field-hint${cls ? ' ' + cls : ''}">${escapeHtml(s)}</p>`;
  const tidyNow = () => Q().tidy(ui.originsText);

  function changed(state) {
    const now = tidyNow();
    return ui.enabled !== state.enabled || now.length !== state.origins.length || now.some((o, i) => o !== state.origins[i]);
  }

  function snippet(id, title, text, hintText) {
    return `<div class="qfe-snippet">
      <div class="qfe-snippet-head"><span class="qfe-snippet-title">${escapeHtml(title)}</span>
        <button type="button" class="btn small" data-qfe="copy" data-qfe-snippet="${id}">${escapeHtml(ui.copied === text ? t('qfe.copied') : t('qfe.copy'))}</button></div>
      <pre class="qfe-code" dir="ltr" id="qfe_snip_${id}">${escapeHtml(text)}</pre>
      ${hint(hintText)}</div>`;
  }

  function shownHtml(state) {
    const may = canChange();
    const links = state.links || {};
    const out = [];
    // ── The form ──
    out.push(switchRow('qfe_enable', ui.enabled, t('qfe.enable'), !may || ui.busy));
    out.push(`<div class="qfe-row"><span class="settings-field-hint qfe-grow">${escapeHtml(t('qfe.where', { place: t('intake.requests') }))}</span>
      <button type="button" class="btn small" data-qfe="open-requests">${escapeHtml(t('qfe.open_requests'))}</button>
      ${links.page ? `<button type="button" class="btn small" data-qfe="preview">${escapeHtml(t('qfe.preview'))}</button>` : ''}</div>`);
    // In by themselves, as quotes: this computer's own switch, where the Mac
    // has it (renderer/quote-form-auto-import.js).
    if (typeof global.quoteFormAutoImportHtml === 'function') out.push(global.quoteFormAutoImportHtml());
    if (ui.footerOffered && Q().footerOffered(state)) {
      out.push(switchRow('qfe_footer', ui.hideFooter, t('qfe.hide_footer'), !may || ui.footerBusy));
      out.push(hint(t('qfe.hide_footer_hint')));
      if (ui.footerProblem) out.push(hint(ui.footerProblem, 'qfe-problem'));
    }
    if (state.priceAvailable === false) out.push(hint('⚠ ' + t('qfe.no_price'), 'qfe-warn'));
    if (state.keepsFiles === false) out.push(hint(t('qfe.no_files')));
    if (state.files) { const line = filesLine(state.files); if (line) out.push(`<div class="qfe-row"><span class="qfe-label">${escapeHtml(t('qfe.files'))}</span><span class="qfe-grow"></span><span class="qfe-value">${escapeHtml(line)}</span></div>`); }
    const m = state.month;
    if (m && (Number.isFinite(m.quotes) || Number.isFinite(m.requests))) {
      out.push(`<div class="qfe-row"><span class="qfe-label">${escapeHtml(t('qfe.month'))}</span><span class="qfe-grow"></span><span class="qfe-value">${escapeHtml(t('qfe.month_line', { quotes: m.quotes || 0, requests: m.requests || 0 }))}</span></div>`);
    }
    // ── Where it may be framed ──
    out.push(`<div class="qfe-block"><div class="qfe-block-title">${escapeHtml(t('qfe.origins'))}</div>`);
    if (may) out.push(`<textarea id="qfe_origins" class="qfe-origins" dir="ltr" rows="3" spellcheck="false" aria-label="${escapeHtml(t('qfe.origins'))}"${ui.busy ? ' disabled' : ''}>${escapeHtml(ui.originsText)}</textarea>`);
    else out.push(`<pre class="qfe-code" dir="ltr">${escapeHtml(state.origins.length ? state.origins.join('\n') : '—')}</pre>`);
    out.push(hint(t('qfe.origins_hint', { n: Q().MAX_ORIGINS })));
    out.push(`<div id="qfe_shared">${sharedHtml()}</div>`);
    if (may) {
      out.push(`<div class="qfe-row">${ui.problem ? `<span class="settings-field-hint qfe-problem qfe-grow" role="alert">${escapeHtml(ui.problem)}</span>` : '<span class="qfe-grow"></span>'}
        <button type="button" class="btn primary small" data-qfe="save"${ui.busy || !changed(state) ? ' disabled' : ''}>${escapeHtml(t('qfe.save'))}</button></div>`);
    } else out.push(hint(t('qfe.managers_only')));
    out.push('</div>');
    // ── On to a store, link first ──
    if (links.page || links.frame || links.script) {
      const shopId = cloud().shopId;
      out.push(`<div class="qfe-block"><div class="qfe-row qfe-picks">
        <label class="qfe-pick">${escapeHtml(t('qfe.lang'))}<select id="qfe_lang"><option value="ar"${ui.lang === 'ar' ? ' selected' : ''}>العربية</option><option value="en"${ui.lang === 'en' ? ' selected' : ''}>English</option></select></label>
        <label class="qfe-pick">${escapeHtml(t('qfe.theme'))}<select id="qfe_theme"><option value="light"${ui.theme === 'light' ? ' selected' : ''}>${escapeHtml(t('qfe.theme_light'))}</option><option value="dark"${ui.theme === 'dark' ? ' selected' : ''}>${escapeHtml(t('qfe.theme_dark'))}</option></select></label></div>`);
      if (links.page) out.push(snippet('link', t('qfe.link'), Q().page(links.page, ui.lang, ui.theme), t('qfe.link_hint')));
      if (links.frame) out.push(snippet('frame', t('qfe.frame'), Q().frame(links.frame, t('qfe.title'), ui.lang, ui.theme), t('qfe.frame_hint')));
      if (links.script && shopId) out.push(snippet('script', t('qfe.script'), Q().script(links.script, shopId, ui.lang, ui.theme), t('qfe.script_hint')));
      out.push('</div>');
    }
    return out.join('');
  }

  /** A platform's own address is every store on it: say so under the list. */
  function sharedHtml() {
    return Q().sharedPlatformOrigins(tidyNow()).map((o) => hint('⚠ ' + t('qfe.origins_shared', { origin: o }), 'qfe-warn')).join('');
  }

  function bodyHtml() {
    const p = ui.pane;
    if (!p) return '<p class="settings-field-hint">…</p>';
    if (p.kind === 'needs-cloud') return hint('☁︎ ' + t('qfe.needs_cloud'));
    if (p.kind === 'not-available') return hint('🕒 ' + t('qfe.not_available'));
    if (p.kind === 'problem') return `${hint(p.said, 'qfe-problem')}<button type="button" class="btn small" data-qfe="retry">${escapeHtml(t('qfe.try_again'))}</button>`;
    return shownHtml(p.state);
  }

  function render() {
    const el = document.getElementById('quoteFormEmbedSection');
    if (!el || !Q()) return;
    el.innerHTML = `<div class="settings-section-head">${escapeHtml(t('qfe.title'))}</div>${hint(t('qfe.desc'))}<div class="qfe-body">${bodyHtml()}</div>`;
  }

  function take(state) {
    ui.pane = { kind: 'shown', state };
    ui.enabled = state.enabled;
    ui.originsText = state.origins.join('\n');
    ui.hideFooter = !!(state.footer && state.footer.hide);
  }

  async function load() {
    if (!connected()) { ui.pane = { kind: 'needs-cloud' }; render(); return; }
    const c = cloud();
    const r = await global.hubAPI.cloudEmbed({ url: c.url, shopId: c.shopId, token: c.token, op: 'read' }).catch((e) => ({ ok: false, failure: { code: 'network', error: String(e) } }));
    if (r && r.ok) take(r.state);
    else if (r && r.failure && r.failure.code === 'not-available') ui.pane = { kind: 'not-available' };
    else ui.pane = { kind: 'problem', said: sentence(r && r.failure) };
    render();
  }

  /** Back to where the cloud has it. */
  function revertSwitch() { if (ui.pane && ui.pane.kind === 'shown') ui.enabled = ui.pane.state.enabled; }

  async function save() {
    ui.problem = '';
    const origins = tidyNow();
    // The cloud's rule, here first: the same sentence it would send back.
    const local = Q().problem(origins);
    if (local) { ui.problem = sentence(local); revertSwitch(); render(); return; }
    if (!connected()) { ui.problem = t('qfe.needs_cloud'); revertSwitch(); render(); return; }
    ui.busy = true; render();
    const c = cloud();
    const r = await global.hubAPI.cloudEmbed({ url: c.url, shopId: c.shopId, token: c.token, op: 'save', enabled: ui.enabled, origins }).catch((e) => ({ ok: false, failure: { code: 'network', error: String(e) } }));
    ui.busy = false;
    if (r && r.ok) { take(r.state); }
    else if (r && r.failure && r.failure.code === 'not-available') { ui.pane = { kind: 'not-available' }; }
    else { ui.problem = sentence(r && r.failure); revertSwitch(); }
    render();
  }

  async function saveFooter(hide) {
    ui.footerProblem = '';
    ui.footerBusy = true; render();
    const c = cloud();
    const r = await global.hubAPI.cloudEmbed({ url: c.url, shopId: c.shopId, token: c.token, op: 'footer', hideFooter: hide }).catch((e) => ({ ok: false, failure: { code: 'network', error: String(e) } }));
    ui.footerBusy = false;
    if (r && r.ok) {
      const keepText = ui.originsText, keepOn = ui.enabled;
      take(r.state);
      // A footer save must not throw away a website list being edited.
      ui.originsText = keepText; ui.enabled = keepOn;
    } else {
      // 404: the cloud does not offer it — the switch goes, quietly.
      if (r && r.failure && r.failure.code === 'not-available') ui.footerOffered = false;
      else ui.footerProblem = sentence(r && r.failure);
      ui.hideFooter = !!(ui.pane && ui.pane.state && ui.pane.state.footer && ui.pane.state.footer.hide);
    }
    render();
  }

  function onClick(e) {
    const root = document.getElementById('quoteFormEmbedSection');
    if (!root || !root.contains(e.target)) return;
    const swb = e.target.closest('#qfe_enable, #qfe_footer');
    if (swb && !swb.disabled && canChange()) {
      if (swb.id === 'qfe_enable') { ui.enabled = !ui.enabled; save(); }
      else { ui.hideFooter = !ui.hideFooter; saveFooter(ui.hideFooter); }
      return;
    }
    const b = e.target.closest('[data-qfe]');
    if (!b || b.disabled) return;
    const act = b.dataset.qfe;
    const state = ui.pane && ui.pane.state;
    if (act === 'retry') { ui.pane = null; render(); load(); }
    else if (act === 'save') save();
    else if (act === 'open-requests') { if (typeof openOrderRequestsModal === 'function') openOrderRequestsModal(); }
    else if (act === 'preview' && state && state.links && state.links.page) global.hubAPI.openExternal(Q().page(state.links.page, ui.lang, ui.theme));
    else if (act === 'copy') {
      const pre = document.getElementById('qfe_snip_' + b.dataset.qfeSnippet);
      const text = pre ? pre.textContent : '';
      Promise.resolve(global.KhaytUtil && global.KhaytUtil.copyText ? global.KhaytUtil.copyText(text) : false).then((ok) => {
        if (ok) { ui.copied = text; render(); } else toast(t('common.copy_failed'), 'error');
      });
    }
  }

  function onInput(e) {
    if (e.target && e.target.id === 'qfe_origins') {
      ui.originsText = e.target.value;
      const shared = document.getElementById('qfe_shared');
      if (shared) shared.innerHTML = sharedHtml();
      const save = document.querySelector('#quoteFormEmbedSection [data-qfe="save"]');
      if (save && ui.pane && ui.pane.state) save.disabled = ui.busy || !changed(ui.pane.state);
    }
  }

  function onChange(e) {
    if (!e.target) return;
    if (e.target.id === 'qfe_lang') { ui.lang = e.target.value === 'en' ? 'en' : 'ar'; ui.copied = ''; render(); }
    if (e.target.id === 'qfe_theme') { ui.theme = e.target.value === 'dark' ? 'dark' : 'light'; ui.copied = ''; render(); }
  }

  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('languagechange', () => render());

  /** Settings drew the pane: draw the card, and ask the cloud the first time (and after a reconnect). */
  function renderQuoteFormEmbedSettings() {
    if (!ui.asked) {
      ui.asked = true;
      // The form's language starts as the shop's own.
      ui.lang = ((global.i18n && global.i18n.current) || 'en') === 'ar' ? 'ar' : 'en';
      load();
    } else if (ui.pane && ui.pane.kind === 'needs-cloud' && connected()) load();
    render();
    // The materials the form offers, drawn with the page (renderer/quote-form-materials.js).
    if (typeof global.renderQuoteFormMaterials === 'function') global.renderQuoteFormMaterials();
  }

  Object.assign(global, { renderQuoteFormEmbedSettings, redrawQuoteFormEmbed: render, __quoteFormEmbedUi: ui });
})(typeof globalThis !== 'undefined' ? globalThis : window);
