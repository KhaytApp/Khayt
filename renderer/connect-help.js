/**
 * "Phone can't connect?" (Dec 3 review: "Windows firewall and discovery problems are never
 * explained"; Figma 217:151, signed off by Dev Hub).
 *
 *  A · Windows only, once per computer: just before the shop connection first opens to the
 *      network, a notice that Windows is about to ask, and what to tick (`beforeOpening`).
 *  B · The Pair a phone / Pair a slicer dialog, after NO_PHONE_MS with nothing asking: a note that
 *      nothing has reached this computer, and the link (`noneYetHtml`). The desktop cannot see a
 *      device that never reaches it, so the wait is the only signal it has.
 *  C · The steps (`openHelp`), from that note, Settings › Paired phones and Accept files from
 *      slicers: the firewall (Windows, macOS or other), a different Wi-Fi (guest network, client
 *      isolation) and a VPN.
 *
 * Khayt never scans the network and never changes a firewall rule. The one button opens Windows'
 * own panel with a fixed command (main.js hub:open-firewall-settings).
 */
(function (global) {
'use strict';

const NO_PHONE_MS = 60 * 1000;
const SEEN_KEY = 'khayt.firewallNoticeSeen.v1';

const tr = (k, p) => (typeof global.t === 'function' ? global.t(k, p) : k);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 'win32', 'darwin', 'linux'… as the preload says it, else read off the document's class. */
function platform() {
  const p = global.hubAPI && global.hubAPI.platform;
  if (typeof p === 'string' && p) return p;
  const cl = global.document && global.document.documentElement && global.document.documentElement.classList;
  if (cl) for (const k of ['win32', 'darwin', 'linux']) if (cl.contains('platform-' + k)) return k;
  return '';
}

function store() { try { return global.localStorage || null; } catch (_) { return null; } }
function seen() { const s = store(); try { return !!(s && s.getItem(SEEN_KEY)); } catch (_) { return false; } }
function markSeen() { const s = store(); try { if (s) s.setItem(SEEN_KEY, '1'); } catch (_) { /* private mode: asked again next time */ } }

/**
 * Whether the notice is due: Windows, not seen on this computer, and NOT the start at launch.
 * A server that starts at launch has started before, so Windows asked then; that start only
 * records the notice as seen, so a shop updating Khayt is not told about a question already
 * answered.
 */
function noticeDue(opts) {
  if (platform() !== 'win32' || seen()) return false;
  if (opts && opts.boot) { markSeen(); return false; }
  return true;
}

function overlayFor(id) {
  const doc = global.document;
  let el = doc.getElementById(id);
  if (el) el.remove();
  el = doc.createElement('div');
  el.id = id;
  el.className = 'modal-backdrop confirm-modal-overlay';
  el.style.zIndex = '10050';
  (doc.getElementById('modalMount') || doc.body).appendChild(el);
  return el;
}

/** A · the notice. Resolves when the shop presses Continue (or closes it: the server still opens). */
function firewallNotice() {
  return new Promise((resolve) => {
    const ov = overlayFor('firewallNoticeOverlay');
    const steps = ['fwn.step1', 'fwn.step2', 'fwn.step3'].map((k, i) => `<li><span class="cc-n" dir="ltr">${i + 1}</span><span>${esc(tr(k))}</span></li>`).join('');
    ov.innerHTML = `<div class="modal modal-form cc-dialog" role="dialog" aria-modal="true" aria-labelledby="fwnTitle" style="max-width:560px;">
      <div class="modal-header"><h3 id="fwnTitle">${esc(tr('fwn.title'))}</h3></div>
      <div class="modal-body">
        <p class="cc-p">${esc(tr('fwn.body'))}</p>
        <ol class="cc-steps">${steps}</ol>
        <p class="cc-muted">${esc(tr('fwn.cancel_note', { path: [tr('nav.settings'), tr('lan.phones_title'), tr('cc.link')].join(' › ') }))}</p>
      </div>
      <div class="modal-footer"><span style="flex:1"></span><button type="button" class="btn primary" data-cc-act="continue">${esc(tr('fwn.continue'))}</button></div>
    </div>`;
    const done = () => { ov.remove(); resolve(); };
    ov.querySelector('[data-cc-act="continue"]').addEventListener('click', done);
    ov.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(); });
    const b = ov.querySelector('[data-cc-act="continue"]'); if (b && b.focus) b.focus();
  });
}

/** Called by startLanServer before the server opens to the network. */
async function beforeOpening(opts) {
  if (!noticeDue(opts)) return;
  markSeen();   // once, even if the window closes mid-notice
  await firewallNotice();
}

/** B · the note for the pairing dialog, when nothing has asked for NO_PHONE_MS. '' before then. */
function noneYetHtml(openedAt, everAsked, kind, now) {
  if (everAsked || !openedAt) return '';
  if ((now == null ? Date.now() : now) - openedAt < NO_PHONE_MS) return '';
  const slicer = kind === 'slicer';
  return `<div class="cc-none-yet" role="status">
      <b>${esc(tr(slicer ? 'ca.pair_none_yet' : 'pp.none_yet'))}</b>
      <span>${esc(tr(slicer ? 'ca.pair_none_yet_sub' : 'pp.none_yet_sub'))}</span>
      <button type="button" class="cc-link" data-connect-help="${slicer ? 'slicer' : 'phone'}">${esc(tr(slicer ? 'cc.link_slicer' : 'cc.link'))} <span class="dir-glyph-inline" aria-hidden="true">→</span></button>
    </div>`;
}

/** The link, as Settings and Connected apps draw it. */
function linkHtml(kind) {
  const slicer = kind === 'slicer';
  return `<button type="button" class="cc-link" data-connect-help="${slicer ? 'slicer' : 'phone'}">${esc(tr(slicer ? 'cc.link_slicer' : 'cc.link'))}</button>`;
}

/** C's firewall step for the computer it is on. */
function firewallStepHtml(plat) {
  if (plat === 'win32') {
    return `<p>${esc(tr('cc.fw_win'))}</p>
      <div><button type="button" class="btn small" data-cc-act="firewall">${esc(tr('cc.fw_btn'))}</button></div>`;
  }
  if (plat === 'darwin') return `<p>${esc(tr('cc.fw_mac'))}</p>`;
  return `<p>${esc(tr('cc.fw_other'))}</p>`;
}

/** C · the steps. `kind`: 'phone' (default) or 'slicer'. `address`: host:port, when known. */
function helpHtml(kind, address, plat) {
  const slicer = kind === 'slicer';
  const addr = address ? `⁦${address}⁩` : '';
  const intro = addr ? tr(slicer ? 'cc.intro_slicer' : 'cc.intro', { address: addr }) : tr('cc.intro_plain');
  const cause = (n, head, body) => `<section class="cc-cause"><h4><span class="cc-n" dir="ltr">${n}</span> ${esc(tr(head))}</h4>${body}</section>`;
  return `<div class="modal modal-form cc-dialog" role="dialog" aria-modal="true" aria-labelledby="ccTitle" style="max-width:620px;">
    <div class="modal-header"><h3 id="ccTitle">${esc(tr(slicer ? 'cc.title_slicer' : 'cc.title'))}</h3></div>
    <div class="modal-body">
      <p class="cc-p">${esc(intro)}</p>
      ${cause(1, 'cc.fw_head', firewallStepHtml(plat))}
      ${cause(2, slicer ? 'cc.wifi_head_slicer' : 'cc.wifi_head', `<p>${esc(tr(slicer ? 'cc.wifi_body_slicer' : 'cc.wifi_body'))}</p>`)}
      ${cause(3, 'cc.vpn_head', `<p>${esc(tr(slicer ? 'cc.vpn_body_slicer' : 'cc.vpn_body'))}</p>`)}
      <p class="cc-muted">${esc(tr('cc.footer'))}</p>
    </div>
    <div class="modal-footer"><span style="flex:1"></span><button type="button" class="btn primary" data-cc-act="close">${esc(tr('common.close'))}</button></div>
  </div>`;
}

async function openHelp(kind) {
  let address = '';
  try {
    const u = global.hubAPI && global.hubAPI.getLanUrl ? await global.hubAPI.getLanUrl() : null;
    address = u && u.ok ? String(u.url || '').replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
  } catch (_) { address = ''; }
  const ov = overlayFor('connectHelpOverlay');
  ov.innerHTML = helpHtml(kind, address, platform());
  const close = () => ov.remove();
  ov.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cc-act]');
    if (!b) { if (e.target === ov) close(); return; }
    if (b.getAttribute('data-cc-act') === 'close') return close();
    if (b.getAttribute('data-cc-act') === 'firewall') {
      let r = null;
      try { r = global.hubAPI && global.hubAPI.openFirewallSettings ? await global.hubAPI.openFirewallSettings() : null; } catch (_) { r = null; }
      if (!r || !r.ok) { if (typeof global.toast === 'function') global.toast(tr('cc.fw_open_failed'), 'error', 7000); }
    }
  });
  ov.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  return ov;
}

// One listener for every link, wherever it is drawn (Settings, Connected apps, the pairing dialog).
if (global.document && global.document.addEventListener) {
  global.document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('[data-connect-help]');
    if (!b) return;
    e.preventDefault();
    openHelp(b.getAttribute('data-connect-help') === 'slicer' ? 'slicer' : 'phone');
  });
}

const api = { NO_PHONE_MS, SEEN_KEY, platform, noticeDue, beforeOpening, firewallNotice, noneYetHtml, linkHtml, helpHtml, openHelp };
global.KhaytConnectHelp = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
