/**
 * Settings › Online Store › "Customers on your web store" (desktop), and the
 * sender behind it.
 *
 * khayt-cloud's `/v1/shops/{id}/customers`: a PLAINTEXT copy of each customer
 * with an email (name, phone, and the jobs linked to them) for the shop's own
 * storefront. OFF by default. The Mac's CustomerRecords.swift, on the desktop:
 *
 *   - WHAT goes and WHEN is lib/customer-records.js (`build`, `next`), the
 *     same file the Mac runs; what each answer means is
 *     lib/customer-records-send.js. This file only carries it.
 *   - Asked every ten minutes (first after two). `next` answers put when the
 *     set changed since THIS computer last sent it, or when that send is a day
 *     old; delete once after the switch goes off; otherwise nothing.
 *   - What this computer last sent is kept per shop in localStorage, not in
 *     the book: a synced book would hand one computer's memory to another that
 *     never sent anything (as the Mac keeps it per Mac, in UserDefaults).
 *   - ONE send at a time. A send asked for while another is on its way is
 *     queued and merged, a person's intent winning over the loop's, so an
 *     older PUT can never land after an erase and put the customer back.
 *   - Only a person's press is `byPerson` (enable:true / ?scope=shop): the
 *     loop never undoes what a person decided on another computer.
 *   - An erase, a delete or its Undo sends at once (`customersChangedOnCloud`),
 *     even while the cloud asked for fewer sends.
 *
 * Figma: file 7Iqw0GcrLLRW7CLDEhTa1P, page "Sales channels · Quote form +
 * Customer records (desktop)", frames B (160:376), C (162:496), D (162:571).
 */
(function (global) {
  'use strict';

  const CR = () => global.KhaytCustomerRecords;
  const SEND = () => global.KhaytCustomerRecordsSend;
  const FIRST_MS = 120 * 1000;
  const EVERY_MS = 600 * 1000;

  const st = { sending: false, queued: null, notBefore: 0, said: '', problem: false, busy: false };

  const cloud = () => (typeof settings !== 'undefined' && settings && settings.cloud) || {};
  const connected = () => { const c = cloud(); return !!(c.url && c.shopId && c.token); };
  /** The book's switch, as written (the pane's toggle). */
  const switchOn = () => !!(typeof settings !== 'undefined' && settings && settings.customerRecords && settings.customerRecords.enabled === true);

  // ── This computer's memory of its sends ──────────────────────────────────
  const memKey = (shopId) => 'khayt.customerRecords.sent.' + shopId;
  function memory(shopId) {
    try { const m = JSON.parse(global.localStorage.getItem(memKey(shopId)) || 'null'); return m && typeof m.fingerprint === 'string' ? m : null; } catch (_) { return null; }
  }
  function remember(m, shopId) {
    try { if (m) global.localStorage.setItem(memKey(shopId), JSON.stringify(m)); else global.localStorage.removeItem(memKey(shopId)); } catch (_) { /* private mode: it sends again next look */ }
  }

  /** SHA-256 of the body's canonical JSON: the same set always reads the same. */
  async function fingerprint(body) {
    const bytes = new TextEncoder().encode(SEND().canonical(body));
    const d = await global.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  const num = (n) => Number(n || 0).toLocaleString('en-US');   // Western digits, as the rest of the app

  function sentence(r) {
    switch (r && r.code) {
      case 'unauthorised': return t('cr.err_unauthorised');
      case 'read-only': return t('cr.err_read_only');
      case 'not-offered': return t('cr.err_not_offered');
      case 'too-large': return t('cr.err_too_large');
      case 'limited': return t('cr.err_limited');
      case 'http': return t('cr.err_http', { code: String(r.status || '') });
      default: return t('cr.failed') + (r && r.error && r.code === 'network' ? ' ' + r.error : '');
    }
  }

  /** The book's switch off, as the cloud says the shop decided on another computer. Sends nothing. */
  function switchOffHere(shopId) {
    settings.customerRecords = { enabled: false, changedAt: new Date().toISOString(), offElsewhere: true };
    if (typeof saveAll === 'function') saveAll();
    remember(null, shopId);
  }

  async function once(ask, now) {
    if (!CR() || !SEND()) return;
    if (!ask.urgent && st.notBefore && now < st.notBefore) return;
    if (!connected()) { st.said = ''; st.problem = false; return; }
    const c = cloud();
    const on = CR().enabled(settings);
    const mem = memory(c.shopId);
    // Off, and nothing of this computer's out there: the usual case, not worth reading every customer for.
    if (!on && !mem && !ask.delete) return;
    const built = CR().build(clients, printLog, settings);
    const fp = await fingerprint(built.body);
    const nowIso = new Date(now).toISOString();
    let action;
    if (ask.delete && !on) action = 'delete';
    else if (ask.byPerson && on) action = 'put';   // turned on by hand: sent now, which lifts an off made elsewhere
    else action = CR().next(on, fp, mem, nowIso);
    if (action === 'none') return;

    const send = (body, byPerson) => global.hubAPI.cloudCustomers({ url: c.url, shopId: c.shopId, token: c.token, body, byPerson })
      .catch((e) => ({ ok: false, code: 'network', error: String(e && e.message || e) }));
    const r = await send(action === 'put' ? built.body : null, ask.byPerson);
    if (r && r.ok) {
      // Switched off while this PUT was on its way: the switch's DELETE may have landed first, so this copy goes too.
      if (action === 'put' && !switchOn()) {
        await send(null, false);
        remember(null, c.shopId);
        st.said = t('cr.deleted'); st.problem = false;
        return;
      }
      remember(action === 'put' ? { fingerprint: fp, at: nowIso } : null, c.shopId);
      st.said = action === 'put' ? t('cr.published', { count: num(built.published) }) : t('cr.deleted');
      // Said, not hidden: a storefront missing a customer's old orders should have a reason the shop can read.
      const tr = built.trimmed || { orders: 0, people: 0 };
      if (action === 'put' && tr.orders + tr.people > 0) st.said += ' ' + t('cr.trimmed', { orders: num(tr.orders), people: num(tr.people) });
      st.problem = false;
      return;
    }
    const code = r && r.code;
    if (code === 'off-elsewhere') { switchOffHere(c.shopId); st.said = t('cr.off_elsewhere'); st.problem = false; return; }
    if (code === 'limited') { st.notBefore = now + 1000 * ((r && r.retryAfter) || 3600); return; }
    st.said = sentence(r); st.problem = true;
  }

  /**
   * One look: put, delete or nothing, as the shared rule decides. A call that
   * finds a send on its way is queued (merged) and run as soon as it lands.
   * `opts`: { delete, byPerson, urgent } — the loop passes none of them.
   */
  async function publishCustomerRecords(opts) {
    let ask = { delete: !!(opts && opts.delete), byPerson: !!(opts && opts.byPerson), urgent: !!(opts && opts.urgent) };
    if (st.sending) { st.queued = SEND() ? SEND().merge(st.queued, ask) : ask; return; }
    st.sending = true;
    try {
      for (;;) {
        try { await once(ask, Date.now()); } catch (e) { st.said = t('cr.failed') + ' ' + (e && e.message || e); st.problem = true; }
        if (!st.queued) break;
        ask = st.queued; st.queued = null;
      }
    } finally { st.sending = false; render(); }
  }

  /** The customer list changed by a person's hand (an erase, a delete, or the Undo of either): bring the copy into line now. */
  function customersChangedOnCloud() { return publishCustomerRecords({ urgent: true }); }

  /** Turn the copy on or off, at once; it saves itself (off deletes it straight away, never "in ten minutes"). */
  async function setCustomerRecords(on) {
    if (typeof operatorCan === 'function' && !operatorCan('settings', 'edit')) { st.said = t('cr.not_allowed'); st.problem = true; render(); return; }
    settings.customerRecords = { enabled: !!on, changedAt: new Date().toISOString() };
    if (typeof saveAll === 'function') saveAll();
    st.notBefore = 0;
    st.busy = true; render();
    try { await publishCustomerRecords({ delete: !on, byPerson: true }); } finally { st.busy = false; render(); }
  }

  // ── The card ─────────────────────────────────────────────────────────────
  function render() {
    const el = document.getElementById('customerRecordsSection');
    if (!el || !CR()) return;
    const on = switchOn();
    const ready = !!CR().READY;
    // Off may always be pressed: a book holding "on" from a build that allowed it must be able to take it back.
    const disabled = st.busy || (!ready && !on);
    let status = '';
    if (on && !connected()) status = `<p class="settings-field-hint">${escapeHtml(t('cr.needs_cloud'))}</p>`;
    else if (st.said) status = `<p class="settings-field-hint${st.problem ? ' qfe-problem' : ''}"${st.problem ? ' role="alert"' : ''}>${escapeHtml(st.said)}</p>`;
    el.innerHTML = `<div class="settings-section-head">${escapeHtml(t('cr.title'))}</div>
      <div class="qfe-switch-row"><button type="button" class="iu-switch${on ? ' on' : ''}" id="cr_enable" role="switch" aria-checked="${on}" aria-label="${escapeHtml(t('cr.enable'))}" title="${escapeHtml(t('cr.enable'))}"${disabled ? ' disabled' : ''}><span class="iu-knob"></span></button>
        <label for="cr_enable" class="qfe-switch-label">${escapeHtml(t('cr.enable'))}</label></div>
      <p class="settings-field-hint">${escapeHtml(t('cr.hint'))}</p>${status}`;
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('#cr_enable');
    if (!b || b.disabled) return;
    setCustomerRecords(!switchOn());
  });
  document.addEventListener('languagechange', () => render());

  // ── The loop: first look after two minutes, then every ten, while the window is open ──
  let started = false;
  function start() {
    if (started) return;
    started = true;
    setTimeout(function tick() {
      publishCustomerRecords().finally(() => setTimeout(tick, EVERY_MS));
    }, FIRST_MS);
  }
  if (typeof document !== 'undefined' && document.readyState !== 'loading') start();
  else if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', start);

  Object.assign(global, {
    renderCustomerRecordsSettings: render, publishCustomerRecords, customersChangedOnCloud, setCustomerRecords,
    __customerRecordsState: st,
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
