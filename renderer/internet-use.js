'use strict';
/**
 * Settings › General › Internet use: the "Make no internet calls" switch (P8
 * PR 5). Built to the frames Turki signed off on Nov 22 (Figma
 * 7Iqw0GcrLLRW7CLDEhTa1P page 111:1041: A switch on, B switch off, C updates
 * off for 30+ days, D the refusal messages).
 *
 *   - The shop's switch is `settings.network` in the book ({offline, keep,
 *     changedAt, changedBy}). Only the owner changes it under the staff lock;
 *     main's save guard puts back anyone else's change, and the window says so
 *     in its own words (err.refused_network).
 *   - "Also on this computer only" is main's network-local.json (stricter,
 *     never looser): hub:outbound-set-local.
 *   - One row per purpose from lib/outbound.js describe() through
 *     hub:outbound-describe, with this session's block counts. "Lookups" is
 *     the Mac's and the iPhone's only, so it is not listed here.
 *   - The Updates row turns red, and a banner shows on every screen, after 30
 *     days without a check while updates are blocked (D2: no one-time
 *     override; "Keep updates" is one tick away).
 *   - A person-started call the switch refuses is said in the shop's language
 *     with a way here (frame D).
 *   - Through Khayt Cloud (frames F1–F3 and G, signed off Nov 22): the row
 *     "Also tell my other computers through Khayt Cloud" (THIS computer's
 *     choice, main's network-switch-cloud.json; only the cloud owner turns it
 *     on), the switch's line saying whether the others were told, and above
 *     the switches the 7-day question, a newer change elsewhere (409) and a
 *     clock that may be behind. The 409's "Keep it on this computer only" is
 *     offered only when the person was turning the switch ON: this computer's
 *     own switch may be stricter than the shop, never looser (Turki, Nov 22). The preload reports every refused reply; it is
 *     said only when a person acted a moment before, so automatic calls never
 *     toast: they are counted on their row.
 */
(function (global) {

const DAY = 24 * 60 * 60 * 1000;
const STALE_DAYS = 30;
/** Frame A's order. 'lookups' is Mac and iPhone only. */
const ORDER = ['updates', 'install-count', 'crash-reports', 'usage-stats', 'cloud', 'storage', 'messaging', 'webhooks',
  'payments', 'storefront', 'ai', 'tax-authority', 'exchange-rates', 'makerrun', 'catalogues', 'tunnel', 'switch-sync', 'lan'];
/** Consequence lines, on these rows only (design §4.4) and only while the row is blocked. */
const CONSEQUENCE = ['updates', 'cloud', 'storage', 'messaging', 'payments', 'storefront'];

const tr = (k, p) => (typeof t === 'function' ? t(k, p) : k);
const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s == null ? '' : s))
  : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
const S = () => (typeof settings !== 'undefined' && settings) ? settings : {};
// Dates in the chosen language, the app's one rule (renderer/format.js localeTag).
const localeTag = () => (global.KhaytFormat && typeof global.KhaytFormat.localeTag === 'function' ? global.KhaytFormat.localeTag() : 'en-US');
const ms = (iso) => { const n = Date.parse(String(iso || '')); return Number.isFinite(n) ? n : null; };
const fmtDate = (iso) => { const n = ms(iso); return n === null ? '' : new Date(n).toLocaleDateString(localeTag(), { day: 'numeric', month: 'short', year: 'numeric' }); };
const fmtDay = (iso) => { const n = ms(iso); return n === null ? '' : new Date(n).toLocaleDateString(localeTag(), { day: 'numeric', month: 'short' }); };
const fmtTime = (iso) => { const n = ms(iso); return n === null ? '' : new Date(n).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' }); };

function network() {
  const n = S().network;
  return n && typeof n === 'object' && !Array.isArray(n) ? n : {};
}
/* The shop's switch as MAIN reads it from the saved book (hub:outbound-describe
 * `shop`), so the page never shows a change that a refused or failed save did
 * not keep (review of #2633). Before the first answer, the window's copy, read
 * as lib/outbound.js reads it: anything present but false is ON. */
function shopView() {
  if (_last && _last.shop) return _last.shop;
  const n = network();
  return { offline: n.offline !== undefined && n.offline !== null && n.offline !== false,
    keep: Array.isArray(n.keep) ? n.keep.filter((k) => typeof k === 'string') : [], changedAt: n.changedAt || null, changedBy: n.changedBy || null };
}
function shopOffline() { return !!shopView().offline; }
// switch-sync is kept by its own rule, never written into `keep` (review of #2645, L4).
function keptList() { return Array.isArray(shopView().keep) ? shopView().keep.filter((k) => k !== 'switch-sync') : []; }

/** Who may change it: the owner, or anyone while the staff lock is off (main decides; this only greys the controls). */
function mayChange() {
  if (!S().operatorLockEnabled) return true;
  return typeof currentOperatorRoleKey === 'function' && currentOperatorRoleKey() === 'owner';
}
function whoChanges() {
  if (!S().operatorLockEnabled) return null;
  const ops = typeof operators !== 'undefined' && Array.isArray(operators) ? operators : [];
  const op = ops.find((o) => o && o.id === S().activeOperatorId);
  return op && op.name ? String(op.name) : null;
}

/** Whether an integration is set up, where the book can say. Unknown is "set up": never hide a real call. */
function setUp(purpose, ctx) {
  const s = S();
  switch (purpose) {
    case 'webhooks': {
      const w = s.webhooks || {};
      const ev = s.eventWebhooks || {};
      return !!((w.enabled && Object.values(w.events || {}).some((u) => String(u || '').trim()))
        || (ev.enabled && Object.values(ev).some((u) => /^https:\/\//i.test(String(u || '')))));
    }
    case 'tax-authority': return typeof KhaytZatcaSubmit !== 'undefined' && KhaytZatcaSubmit.ZATCA_SENDING && !!(s.zatcaPhase2 && s.zatcaPhase2.enabled);
    case 'ai': return !!(s.ai && s.ai.enabled);
    case 'payments': { const b = s.bnpl || {}; return !!((b.tabby && b.tabby.enabled) || (b.tamara && b.tamara.enabled) || (b.stripe && b.stripe.enabled)); }
    case 'messaging': {
      const email = s.emailConfig && s.emailConfig.provider && s.emailConfig.provider !== 'none';
      const sms = s.smsConfig && s.smsConfig.provider && s.smsConfig.provider !== 'none';
      return !!(email || sms || (s.ntfy && s.ntfy.enabled) || (s.telegram && s.telegram.botToken && s.telegram.chatId) || (s.customSmtp && s.customSmtp.host));
    }
    // The library's own bucket or Drive, or off-site backups to one. A folder
    // (a USB disk, a NAS) is never an internet call (review of #2633).
    case 'storage': return !!((ctx && ctx.setup && ctx.setup.storageLibrary) || cloudBackups(ctx));
    case 'tunnel': return !!(s.lanApi && s.lanApi.enabled);
    default: return true;
  }
}

/** Off-site backups that go over the internet: on, to the bucket or Drive, and able to run. */
function cloudBackups(ctx) {
  const o = ctx && ctx.offsite;
  const st = o && o.settings;
  return !!(st && st.enabled === true && (st.destination === 'bucket' || st.destination === 'drive') && o.ready);
}

/** { key, tone } of a row's state: tone 'ok' green, 'off' grey, 'bad' red. */
/** A purpose's OWN switch is off (frame A shows it so even while the master switch blocks). */
function ownSwitchOff(row, ctx) {
  if (row.reason === 'opted-out') return true;
  const tel = S().telemetry || {};
  if (row.purpose === 'crash-reports') return tel.crashOptIn !== true;
  if (row.purpose === 'usage-stats') return tel.usageOptIn !== true;
  if (row.purpose === 'install-count') return !!(ctx && ctx.activeCount && ctx.activeCount.on === false);
  return false;
}

function stateOf(row, ctx) {
  if (row.purpose === 'lan') return { key: 'iu.st.always', tone: 'ok' };
  if (ownSwitchOff(row, ctx)) return { key: 'iu.st.own_switch', tone: 'off' };
  if (!setUp(row.purpose, ctx)) return { key: 'iu.st.not_set_up', tone: 'off' };
  if (row.allowed) return row.reason === 'kept' ? { key: 'iu.st.kept', tone: 'ok' } : { key: 'iu.st.allowed', tone: 'ok' };
  return { key: 'iu.st.blocked', tone: 'bad' };
}

/** Days since updates last reached the feed, or since the switch went on when they never have. */
function updatesStale(row, ctx) {
  if (!row || row.purpose !== 'updates' || row.allowed) return null;
  // The last check; else when the switch first refused one here; else when the
  // switch that blocks it (the shop's, or this computer's own) went on.
  const switchAt = row.reason === 'offline-here' ? (ctx && ctx.local && ctx.local.changedAt) : shopView().changedAt;
  const since = ms(ctx && ctx.updatesLastCheckedAt) || ms(ctx && ctx.updatesBlockedSince) || ms(switchAt);
  if (since === null) return null;
  const days = Math.floor((Date.now() - since) / DAY);
  return days >= STALE_DAYS ? days : null;
}

function consequence(row, ctx) {
  if (CONSEQUENCE.indexOf(row.purpose) === -1 || row.allowed || ownSwitchOff(row, ctx) || !setUp(row.purpose, ctx)) return '';
  if (row.purpose === 'updates') {
    const at = ctx && ctx.updatesLastCheckedAt;
    if (!at) return tr('iu.c.updates_never');
    const days = updatesStale(row, ctx);
    return days ? tr('iu.c.updates_days', { date: fmtDate(at), n: days }) : tr('iu.c.updates', { date: fmtDate(at) });
  }
  if (row.purpose === 'storage') {
    if (!cloudBackups(ctx)) return '';
    const last = ctx && ctx.offsite && ctx.offsite.status && ctx.offsite.status.lastAt;
    return last ? tr('iu.c.storage', { date: fmtDate(last) }) : tr('iu.c.storage_never');
  }
  return tr('iu.c.' + row.purpose);
}

function blockedLine(row) {
  if (!row.blockedCount) return '';
  return ' ' + tr(row.blockedCount === 1 ? 'iu.blocked_one' : 'iu.blocked_many', { n: row.blockedCount, at: fmtTime(row.lastBlockedAt) });
}

let _last = null;   // the last describe() answer, for the banner

async function load() {
  const api = global.hubAPI || {};
  let d = null, offsite = null, activeCount = null, ns = null;
  try { d = api.outboundDescribe ? await api.outboundDescribe() : null; } catch (_) { d = null; }
  try { offsite = api.offsiteGet ? await api.offsiteGet() : null; } catch (_) { offsite = null; }
  try { activeCount = api.activeCountGet ? await api.activeCountGet() : null; } catch (_) { activeCount = null; }
  try { ns = api.networkSwitchState ? await api.networkSwitchState() : null; } catch (_) { ns = null; }
  // What did not go (#2937 read): the outbox main keeps, given-up sends and those held for the
  // email settings (lib/lan-owed.js owedReport). Unreadable: the section is simply not drawn.
  let owed = null;
  try {
    const r = api.lanOwedList ? await api.lanOwedList() : null;
    const L = global.KhaytLanOwed;
    owed = r && Array.isArray(r.pending) && L && typeof L.owedReport === 'function' ? L.owedReport(r.pending) : null;
  } catch (_) { owed = null; }
  const nsOk = ns && typeof ns === 'object' ? ns : null;
  // A question from Khayt Cloud is still pointed to when the list of calls
  // could not be read (review of the banner): the banner reads `ns` alone.
  _last = d && Array.isArray(d.rows) ? Object.assign({}, d, { offsite, activeCount, ns: nsOk, owed })
    : (nsOk ? { rows: [], ns: nsOk, partial: true } : null);
  return _last;
}

function switchHtml(id, on, disabled, labelId) {
  return `<button type="button" class="iu-switch${on ? ' on' : ''}" id="${id}" role="switch" aria-checked="${on}" aria-labelledby="${labelId}"${disabled ? ' disabled' : ''}><span class="iu-knob"></span></button>`;
}

/* Frame G: what Khayt Cloud asks of this computer, in the shop's words.
 * Nothing here is applied, retried or undone without the person choosing;
 * the buttons are main's answerPending / answerConflict. */
function gCards(ns, can) {
  if (!ns || typeof ns !== 'object') return '';
  const out = [];
  const btn = (act, label, primary) => `<button type="button" class="btn${primary ? ' primary' : ''}" data-iu-g="${act}"${can ? '' : ' disabled'}>${esc(label)}</button>`;
  const p = ns.pending;
  if (p && p.offline === true) {
    const title = tr(p.changedBy ? 'iu.g.ask_title_by' : 'iu.g.ask_title', { date: fmtDate(p.changedAt), who: p.changedBy || '' });
    out.push(`<div class="card iu-g" data-iu-g-card="ask"><div class="iu-g-title">${esc(title)}</div>
      <div class="iu-sub">${esc(tr('iu.g.ask_body'))}</div>
      <div class="iu-g-btns">${btn('apply', tr('iu.g.apply'), true)}${btn('not-now', tr('iu.g.not_now'))}</div></div>`);
  }
  const c = ns.conflict;
  if (c) {
    const title = ms(c.at) !== null && ms(c.mine) !== null
      ? tr('iu.g.conflict_title', { theirs: fmtTime(c.at), mine: fmtTime(c.mine) })
      : tr('iu.g.conflict_title_plain');
    // A 409 alone does not say which way the other computer turned the
    // switch: with a clock behind, both may have turned it ON (Dev Hub, Nov
    // 22). A direction is named only when main READ the other value
    // (`theirs`) and it is the opposite of the person's; otherwise the general
    // sentence, with the clock hint. "Keep it on this computer only" only when
    // it really keeps this computer stricter: the person turned it ON here and
    // the other computer turned it OFF (Turki, Nov 22). Main refuses it otherwise.
    const turningOn = c.offline === true;
    const known = typeof c.theirs === 'boolean' && c.theirs !== turningOn;
    const kind = !known ? 'conflict' : (turningOn ? 'conflict-on' : 'conflict-off');
    const body = !known ? 'iu.g.conflict_general_body' : (turningOn ? 'iu.g.conflict_on_body' : 'iu.g.conflict_off_body');
    const keep = known && turningOn;
    out.push(`<div class="card iu-g" data-iu-g-card="${kind}"><div class="iu-g-title">${esc(title)}</div>
      <div class="iu-sub">${esc(tr(body))}</div>
      <div class="iu-g-btns">${btn('adopt', tr('iu.g.use_newer'), true)}${keep ? btn('keep', tr('iu.g.keep_here')) : ''}</div></div>`);
  }
  if (ns.clockBehind) {
    out.push(`<div class="card iu-g" data-iu-g-card="clock"><div class="iu-g-title">${esc(tr('iu.g.clock'))}</div></div>`);
  }
  // Frame H (signed off, Turki Nov 22): the "off" made here could not reach
  // Khayt Cloud because this computer's sign-in ended (a 401). Khayt keeps it
  // and sends it after the person signs in again; the button opens the Khayt
  // Cloud pane, where that happens. Not a switch change, so not greyed for a
  // non-owner: anyone may sign in.
  if (ns.signIn && ns.pendingOff) {
    const who = network().changedBy || '';
    const at = ns.pendingOffAt || network().changedAt || null;
    const body = tr(who ? 'iu.g.signin_body_by' : 'iu.g.signin_body', { who, time: at ? fmtTime(at) : '' });
    out.push(`<div class="card iu-g" data-iu-g-card="signin"><div class="iu-g-title">${esc(tr('iu.g.signin_title'))}</div>
      <div class="iu-sub">${esc(body)}</div>
      <div class="iu-g-btns"><button type="button" class="btn primary" data-iu-signin>${esc(tr('iu.g.signin_again'))}</button></div></div>`);
  }
  return out.join('');
}

/** What main said no to, in words: the staff lock, Khayt Cloud locked, the cloud owner, or anything else. */
function answerSay(r) {
  if (!r || r.ok) return;
  if (r.why === 'not_permitted') return refuseSay('not_permitted');
  if (r.why === 'locked') return toast('⚠ ' + tr('iu.share_locked'), 'error', 6000);
  if (r.why === 'role') return toast('⚠ ' + tr('iu.share_role'), 'error', 6000);
  // "Use the newer setting" with nothing held made its one GET and could not
  // read it: the question stays, and says why (Dev Hub, Nov 22).
  if (r.why === 'unreachable') return toast('⚠ ' + tr('iu.g.unreachable'), 'error', 8000);
  toast('⚠ ' + tr('iu.g.failed'), 'error', 6000);
}

function render(ctx) {
  const host = document.getElementById('internetUseBody');
  if (!host) return;
  // `partial`: only Khayt Cloud's state was read; the page still says it could not load.
  if (!ctx || ctx.partial) { host.innerHTML = `<p class="iu-muted">${esc(tr('iu.unavailable'))}</p>`; return; }
  const on = shopOffline();
  const here = !!(ctx.local && ctx.local.offline);
  const can = mayChange();
  const n = shopView();
  const ns = ctx.ns || null;
  // Told through Khayt Cloud: the switch the book holds came or went through
  // the cloud (main writes `via: 'cloud'` only for a value the cloud took).
  const told = on && network().via === 'cloud';
  let shopNote = tr(told ? 'iu.shop_hint_short' : 'iu.shop_hint');
  if (on) {
    const when = ms(n.changedAt) !== null ? tr(n.changedBy ? 'iu.turned_on_by' : 'iu.turned_on', { who: n.changedBy || '', day: fmtDay(n.changedAt), time: fmtTime(n.changedAt) }) : '';
    // F1: the others were not told; F2: told through Khayt Cloud at the switch's time.
    const tail = told ? tr('iu.tail_told', { time: fmtTime(n.changedAt) }) : tr('iu.tail_not_told');
    shopNote += ' ' + [when, tr('iu.tail_stopped'), tail].filter(Boolean).join(' ');
  } else {
    shopNote += ' ' + tr('iu.off_tail');
  }
  // "Also tell my other computers": this computer's choice. Turning it ON is
  // the cloud owner's; turning it off, anyone who may change the switch.
  const share = !!(ns && ns.share);
  const shareCan = can && !!(ns && ns.unlocked) && (share || !!ns.owner);
  let shareNote = tr(share ? 'iu.share_on_hint' : 'iu.share_off_hint');
  if (can && !(ns && ns.unlocked)) shareNote += ' ' + tr('iu.share_locked');
  else if (can && !share && ns && !ns.owner) shareNote += ' ' + tr('iu.share_role');
  const rows = ORDER.map((p) => ctx.rows.find((r) => r.purpose === p)).filter(Boolean);
  const showKeep = on;
  const head = gCards(ns, can) + `
    <div class="card iu-switches">
      <div class="iu-switch-row">
        ${switchHtml('iuShopSwitch', on, !can, 'iuShopLabel')}
        <div><div class="iu-label" id="iuShopLabel">${esc(tr('iu.shop_switch'))}</div>
        <div class="iu-sub">${esc(shopNote)}</div></div>
      </div>
      <div class="iu-switch-row" data-iu-share-row>
        ${switchHtml('iuShareSwitch', share, !shareCan, 'iuShareLabel')}
        <div><div class="iu-label" id="iuShareLabel">${esc(tr('iu.share_switch'))}</div>
        <div class="iu-sub">${esc(shareNote)}</div></div>
      </div>
      <div class="iu-switch-row">
        ${switchHtml('iuHereSwitch', here, !can, 'iuHereLabel')}
        <div><div class="iu-label" id="iuHereLabel">${esc(tr('iu.here_switch'))}</div>
        <div class="iu-sub">${esc(tr('iu.here_hint'))}</div></div>
      </div>
      ${can ? '' : `<p class="iu-sub iu-owner-only">${esc(tr('iu.owner_only'))}</p>`}
    </div>
    <div class="iu-section">${esc(tr('iu.section'))}</div>
    <div class="iu-cols${showKeep ? '' : ' no-keep'}"><span>${esc(tr('iu.col_what'))}</span><span>${esc(tr('iu.col_when'))}</span><span>${esc(tr('iu.col_state'))}</span>${showKeep ? `<span>${esc(tr('iu.col_keep'))}</span>` : ''}</div>`;
  const body = rows.map((row) => {
    const st = stateOf(row, ctx);
    const stale = updatesStale(row, ctx);
    const cons = consequence(row, ctx);
    const lanRow = row.purpose === 'lan';
    // switch-sync is kept by its own rule (lib/outbound.js switchSyncKept):
    // its tick is "not unticked", settings.network.dropSwitchSync, never `keep`.
    const syncRow = row.purpose === 'switch-sync';
    const ticked = syncRow ? network().dropSwitchSync !== true : keptList().indexOf(row.purpose) !== -1;
    const keepCell = showKeep && !lanRow
      ? `<label class="iu-keep"><input type="checkbox" data-iu-keep="${esc(row.purpose)}"${ticked ? ' checked' : ''}${can ? '' : ' disabled'}> ${esc(tr('iu.keep'))}</label>`
      : (showKeep ? '<span></span>' : '');
    return `<div class="iu-row${lanRow ? ' iu-lan' : ''}${stale ? ' iu-stale' : ''}${showKeep ? '' : ' no-keep'}" data-iu-row="${esc(row.purpose)}">
      <div class="iu-what"><div class="iu-name">${esc(tr('iu.p.' + row.purpose))}</div>
        <div class="iu-desc">${esc(tr('iu.d.' + row.purpose) + (lanRow ? '' : blockedLine(row)))}</div>
        ${cons ? `<div class="iu-cons${row.purpose === 'updates' ? ' iu-red' : ''}">${esc(cons)}</div>` : ''}</div>
      <div class="iu-when">${esc(tr(syncRow ? 'iu.every_15m' : (row.automatic ? 'iu.automatic' : 'iu.when_asked')))}</div>
      <div class="iu-state"><span class="iu-dot ${st.tone}"></span>${esc(tr(st.key))}</div>
      ${keepCell}
    </div>`;
  }).join('');
  host.innerHTML = head + `<div class="card iu-rows">${body}</div>` + owedHtml(ctx.owed);
  wire(host);
}

/** Who may press Send again: the owner or a manager, or anyone while the staff lock is off. */
function mayResend() {
  if (!S().operatorLockEnabled) return true;
  const role = typeof currentOperatorRoleKey === 'function' ? currentOperatorRoleKey() : '';
  return role === 'owner' || role === 'manager';
}

const OWED_CHANNEL = { email: 'iu.owed.ch_email', telegram: 'iu.owed.ch_telegram', customer_update: 'iu.owed.ch_whatsapp',
  webhook: 'iu.owed.ch_webhook', order_webhook: 'iu.owed.ch_webhook', republish_portal: 'iu.owed.ch_portal', export_status_page: 'iu.owed.ch_portal' };

/**
 * "Messages that didn't go" (#2937 read; Figma 111:1041 frame I): one banner for everything held on
 * the email settings, then a row per send given up, with Send again. Absent when there is neither.
 */
/** A server's own line, isolated left-to-right so Arabic text around it cannot reorder it. */
const ltr = (s) => (s ? '\u2066' + String(s) + '\u2069' : '');

function owedHtml(owed) {
  if (!owed || (!(owed.configHeld && owed.configHeld.count) && !(owed.failed && owed.failed.length))) return '';
  const book = typeof printLog !== 'undefined' && Array.isArray(printLog) ? printLog : [];
  const people = typeof clients !== 'undefined' && Array.isArray(clients) ? clients : [];
  const can = mayResend();
  let out = `<div class="iu-section" data-iu-owed>${esc(tr('iu.owed.section'))}</div>`;
  const held = owed.configHeld || {};
  if (held.count) {
    out += `<div class="card iu-owed-held" data-iu-owed-held>
      <div class="iu-label">${esc(tr(held.count === 1 ? 'iu.owed.held_one' : 'iu.owed.held_many', { n: held.count }))}</div>
      <div class="iu-sub">${esc(tr('iu.owed.held_hint', { error: ltr(held.error) }))}</div>
      <div class="iu-g-btns"><button type="button" class="btn small" data-iu-owed-settings>${esc(tr('iu.owed.open_email'))}</button>
      <button type="button" class="btn small ghost" data-iu-owed-retry>${esc(tr('iu.owed.try_now'))}</button></div></div>`;
  }
  const failed = owed.failed || [];
  if (failed.length) {
    const rows = failed.map((f) => {
      const o = book.find((x) => x && x.id === f.orderId);
      const c = o && o.clientId ? people.find((x) => x && x.id === o.clientId) : null;
      const who = c ? (typeof localName === 'function' ? localName(c) : (c.name || '')) : '';
      const job = o ? (o.project || (typeof jobRef === 'function' ? jobRef(o) : o.id)) : tr('iu.owed.job_gone');
      const what = [tr(OWED_CHANNEL[f.type] || 'iu.owed.ch_other'), f.status && typeof stageWord === 'function' ? stageWord(f.status) : (f.status || ''),
        f.at ? fmtDay(f.at) + ' ' + fmtTime(f.at) : ''].filter(Boolean).join(' · ');
      const why = f.reason === 'expired' ? tr('iu.owed.why_expired')
        : f.error ? tr('iu.owed.why_refused', { error: ltr(f.error) })
        : tr('iu.owed.why_status', { status: f.httpStatus || '' });
      return `<div class="iu-owed-row" data-iu-owed-row="${esc(f.id)}">
        <div class="iu-what">
          <div class="iu-name">${o ? `<a href="#" data-iu-owed-job="${esc(f.orderId)}">${esc([who, job].filter(Boolean).join(' · '))}</a>` : esc(job)}</div>
          <div class="iu-desc iu-mono">${esc(what)}</div>
          <div class="iu-cons iu-red">${esc(why)}</div></div>
        ${can ? `<button type="button" class="btn small" data-iu-owed-again="${esc(f.id)}">${esc(tr('iu.owed.send_again'))}</button>` : ''}
      </div>`;
    }).join('');
    out += `<div class="card iu-owed">
      <div class="iu-owed-head"><div class="iu-label">${esc(tr('iu.owed.given_up', { n: failed.length }))}</div>
      <div class="iu-sub">${esc(tr('iu.owed.given_up_hint'))}</div></div>${rows}</div>`;
  }
  return out;
}

function refuseSay(error) {
  if (error === 'not_permitted') toast('⚠ ' + tr('err.refused', { what: tr('err.refused_network') }), 'error', 9000);
  else if (error) toast('⚠ ' + String(error), 'error', 6000);
}

/** lib/network-switch.js stampAfter: max(now, newest seen + 1 ms). */
function stampNow(seen) {
  const NS = global.KhaytNetworkSwitch;
  const s = NS && typeof NS.stampAfter === 'function' ? NS.stampAfter(Date.now(), seen) : null;
  return s || new Date().toISOString();
}

/** Save the shop's switch through the window's ordinary save; main's guard decides. */
async function saveNetwork(patch) {
  const cur = shopView();
  const next = Object.assign({}, network(), { offline: !!cur.offline, keep: keptList() }, patch);
  // When and by whom are the SWITCH's: a Keep tick changes neither (review of
  // #2633: it re-dated "Turned on by" and reset the 30-day clock).
  const flipped = !!next.offline !== !!cur.offline;
  // Monotonic (decision A): never before a stamp this computer has seen, the
  // book's own or one heard from Khayt Cloud, whatever this clock says.
  if (flipped) { next.changedAt = stampNow([cur.changedAt, _last && _last.ns && _last.ns.highestSeen]); next.changedBy = whoChanges(); }
  else { next.changedAt = cur.changedAt || null; next.changedBy = cur.changedBy || null; }
  // Through Khayt Cloud (lib/main/network-switch-sync.js): turning it ON
  // tells the cloud FIRST, while this computer is still online (the last
  // call); only a value the cloud took makes this `via: 'cloud'`, which keeps
  // the 15-minute check while offline. Main decides whether to send at all
  // (the owner, this computer's option); it answers at once when it does not.
  if (flipped && next.offline) {
    let pub = null;
    try { pub = global.hubAPI && global.hubAPI.networkSwitchPublish ? await global.hubAPI.networkSwitchPublish({ offline: true, network: next }) : null; } catch (_) { pub = null; }
    next.via = pub && pub.ok && pub.via === 'cloud' ? 'cloud' : null;
  }
  settings.network = next;
  if (typeof saveAll === 'function') saveAll();
  if (typeof flushSave === 'function') { try { await flushSave(); } catch (_) { /* the refusal toast says it */ } }
  // Turning it OFF tells the cloud AFTER, as the first call back: main asks
  // first and sends offline:false if a value is published there, whatever
  // this computer's own option (contract rule 1).
  if (flipped && !next.offline && global.hubAPI && global.hubAPI.networkSwitchPublish) {
    // Main sends what the BOOK holds, never this copy: a refused save sends nothing.
    try { await global.hubAPI.networkSwitchPublish({ offline: false }); } catch (_) { /* main keeps the outcome */ }
  }
  // What main kept is what the window holds: a save that failed or was put
  // back must not wait in memory for the next save to carry it.
  const ctx = await load();
  if (ctx && ctx.shop) {
    const kept = ctx.shop;
    const same = !!kept.offline === !!next.offline && JSON.stringify((kept.keep || []).slice().sort()) === JSON.stringify((next.keep || []).slice().sort());
    if (!same) settings.network = Object.assign({}, network(), { offline: !!kept.offline, keep: kept.keep || [], changedAt: kept.changedAt, changedBy: kept.changedBy });
  }
}

function wire(host) {
  const openEmail = host.querySelector('[data-iu-owed-settings]');
  if (openEmail) openEmail.addEventListener('click', () => {
    if (typeof global.openSettingsSection === 'function') global.openSettingsSection('notify');
  });
  const retryHeld = host.querySelector('[data-iu-owed-retry]');
  if (retryHeld) retryHeld.addEventListener('click', async () => {
    retryHeld.disabled = true;   // one press, one try
    if (global.KhaytLanOwedDrain && global.KhaytLanOwedDrain.retryConfigHeld) global.KhaytLanOwedDrain.retryConfigHeld();
    if (typeof global.drainLanOwed === 'function') await global.drainLanOwed();
    await refresh();
  });
  host.querySelectorAll('[data-iu-owed-job]').forEach((a) => a.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (typeof global.openJobPage === 'function') global.openJobPage(a.getAttribute('data-iu-owed-job'));
  }));
  host.querySelectorAll('[data-iu-owed-again]').forEach((b) => b.addEventListener('click', async () => {
    if (!mayResend()) return refuseSay('not_permitted');
    b.disabled = true;   // one press, one try
    let r = null;
    try { r = await global.hubAPI.lanOwedSendAgain(b.getAttribute('data-iu-owed-again')); } catch (_) { r = { ok: false, error: 'error' }; }
    if (!r || !r.ok) { refuseSay(r && r.error); b.disabled = false; return; }
    toast(tr('iu.owed.sending'), 'info', 3000);
    if (typeof global.drainLanOwed === 'function') await global.drainLanOwed();
    await refresh();
  }));
  const shop = host.querySelector('#iuShopSwitch');
  if (shop) shop.addEventListener('click', async () => {
    if (!mayChange()) return refuseSay('not_permitted');
    const turnOn = !shopOffline();
    await saveNetwork({ offline: turnOn, keep: keptList() });
    await refresh();
  });
  const shareSw = host.querySelector('#iuShareSwitch');
  if (shareSw) shareSw.addEventListener('click', async () => {
    if (!mayChange()) return refuseSay('not_permitted');
    const turnOn = shareSw.getAttribute('aria-checked') !== 'true';
    let r = null;
    try { r = await global.hubAPI.networkSwitchShare(turnOn); } catch (_) { r = { ok: false, why: 'error' }; }
    answerSay(r);
    await refresh();
  });
  const signIn = host.querySelector('[data-iu-signin]');
  if (signIn) signIn.addEventListener('click', () => {
    if (typeof global.openSettingsSection === 'function') global.openSettingsSection('cloud');
  });
  host.querySelectorAll('[data-iu-g]').forEach((b) => b.addEventListener('click', async () => {
    if (!mayChange()) return refuseSay('not_permitted');
    const act = b.getAttribute('data-iu-g');
    host.querySelectorAll('[data-iu-g]').forEach((x) => { x.disabled = true; });   // one answer per press
    let r = null;
    try {
      if (act === 'apply' || act === 'not-now') r = await global.hubAPI.networkSwitchAnswer(act === 'apply');
      else r = await global.hubAPI.networkSwitchConflict(act === 'keep' ? 'keep' : 'adopt');
    } catch (_) { r = { ok: false, why: 'error' }; }
    answerSay(r);
    // What main applied reaches the window through hub:network-applied; the
    // page is drawn again from main's state either way.
    await refresh();
  }));
  const here = host.querySelector('#iuHereSwitch');
  if (here) here.addEventListener('click', async () => {
    const turnOn = here.getAttribute('aria-checked') !== 'true';
    let r = null;
    try { r = await global.hubAPI.outboundSetLocal({ offline: turnOn }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) refuseSay(r && r.error);
    await refresh();
  });
  host.querySelectorAll('[data-iu-keep]').forEach((box) => box.addEventListener('change', async () => {
    if (!mayChange()) { box.checked = !box.checked; return refuseSay('not_permitted'); }
    const p = box.getAttribute('data-iu-keep');
    if (p === 'switch-sync') { await saveNetwork({ dropSwitchSync: !box.checked }); await refresh(); return; }
    const keep = keptList().filter((k) => k !== p);
    if (box.checked) keep.push(p);
    await saveNetwork({ keep });
    await refresh();
  }));
}

/** What Khayt Cloud is waiting on, for the banner: 'ask' (the 7-day question), 'conflict' (a 409), or ''. */
function gWaiting(ctx) {
  const ns = ctx && ctx.ns;
  if (!ns || typeof ns !== 'object') return '';
  if (ns.conflict) return 'conflict';
  if (ns.pending && ns.pending.offline === true) return 'ask';
  return '';
}

/**
 * The banner on every screen. Frame C: updates blocked and not checked for
 * 30+ days. And (Turki, Nov 22) a question from Khayt Cloud or a clash that
 * is waiting on the Internet use page (frame G), pointed to from here with a
 * link to Settings › General › Internet use, no new screen: a question that
 * arrived while the person was elsewhere used to wait unseen. The answer is
 * only ever given on the page itself.
 */
function renderBanner(ctx) {
  const el = document.getElementById('updatesOffBanner');
  if (!el) return;
  const row = ctx && Array.isArray(ctx.rows) ? ctx.rows.find((r) => r.purpose === 'updates') : null;
  const days = updatesStale(row, ctx);
  const g = gWaiting(ctx);
  if (!days && !g) { el.style.display = 'none'; el.innerHTML = ''; el.dataset.iuHtml = ''; el.classList.remove('iu-banner-ask'); return; }
  const where = [tr('nav.settings'), tr('set.pane_general'), tr('iu.title')].join(' › ');
  const lines = [];
  if (g) {
    lines.push(`<div class="iu-banner-text" data-iu-banner-g="${g}">${esc(tr(g === 'ask' ? 'iu.banner_g_ask' : 'iu.banner_g_conflict'))}
      <a href="#" class="iu-banner-link" data-iu-banner="where">${esc(where)}</a></div>`);
  }
  if (days) {
    const why = row.reason === 'offline-here' ? tr('iu.banner_here') : tr('iu.banner_shop');
    lines.push(`<div class="iu-banner-text">${esc(tr('iu.banner', { n: days }) + ' ' + why)}</div>
    <div class="iu-banner-btns">
      ${row.reason === 'offline' && mayChange() ? `<button type="button" class="btn primary small" data-iu-banner="keep">${esc(tr('iu.keep_updates'))}</button>` : ''}
      <button type="button" class="btn small" data-iu-banner="open">${esc(tr('iu.open'))}</button>
    </div>`);
  }
  const html = lines.join('');
  // The same notice again is left as it is: it is role="alert", and writing
  // it anew made a screen reader read it out after every save (review).
  if (el.style.display !== 'none' && el.dataset.iuHtml === html) return;
  el.dataset.iuHtml = html;
  el.innerHTML = html;
  // A question alone is not a fault: the warning colours, not the red.
  el.classList.toggle('iu-banner-ask', !days);
  el.style.display = '';
  const k = el.querySelector('[data-iu-banner="keep"]');
  if (k) k.addEventListener('click', async () => {
    if (!mayChange()) return refuseSay('not_permitted');
    const keep = keptList().filter((x) => x !== 'updates');
    keep.push('updates');
    await saveNetwork({ keep });
    await refresh();
  });
  const o = el.querySelector('[data-iu-banner="open"]');
  if (o) o.addEventListener('click', open);
  const w = el.querySelector('[data-iu-banner="where"]');
  if (w) w.addEventListener('click', (e) => { e.preventDefault(); open(); });
}

/** The one line on the General pane that leads here. */
function renderEntry() {
  const el = document.getElementById('internetUseEntryState');
  if (!el) return;
  el.textContent = tr(shopOffline() ? 'iu.entry_on' : 'iu.entry_off');
}

async function refresh() {
  const ctx = await load();
  render(ctx);
  renderBanner(ctx);
  renderEntry();
}
/** After a refusal: at most once a second, and the list only while it is on screen. */
let _soon = null;
function refreshSoon() {
  if (_soon) return;
  _soon = setTimeout(async () => {
    _soon = null;
    const panel = document.getElementById('settings-panel-internet');
    const ctx = await load();
    if (panel && panel.classList.contains('active')) render(ctx);
    renderBanner(ctx);
  }, 1000);
}

function open() {
  const go = typeof openSettingsSection === 'function' ? openSettingsSection : (global.KhaytShell && global.KhaytShell.openSettingsSection);
  if (go) go('internet');
  refresh();
}

// ── Refusals (frame D) ───────────────────────────────────────────────────

const PURPOSE_IN_SENTENCE = (p) => {
  const k = 'iu.in.' + p;
  const s = tr(k);
  return s && s !== k ? s : tr('iu.in.unrouted');   // the belt's 'unrouted', or anything new
};

/** The words for one refusal, or '' for a shape that is not one. */
function refusalText(blocked) {
  if (!blocked || typeof blocked !== 'object') return '';
  const reason = String(blocked.reason || 'offline');
  const purpose = String(blocked.purpose || '');
  // Only the switch's own refusals are said as the switch: a purpose's own
  // opt-out, or an unknown purpose, is not "Khayt is set to make no internet
  // calls" (review of #2633).
  if (['offline', 'offline-here', 'lan-host-public', 'lan-host-missing', 'settings-unknown'].indexOf(reason) === -1) return '';
  if (reason === 'settings-unknown') return tr('outbound.blocked.settings-unknown');
  if (reason === 'offline-here') return tr('outbound.blocked.offline-here', { purpose: PURPOSE_IN_SENTENCE(purpose) });
  if (reason === 'lan-host-public' || reason === 'lan-host-missing') {
    return blocked.host ? tr('outbound.blocked.lan-host-public', { host: String(blocked.host) }) : tr('outbound.blocked.lan-host-missing');
  }
  return tr('outbound.blocked.offline', { purpose: PURPOSE_IN_SENTENCE(purpose) });
}

/* Only these hubAPI calls are a person's (a button they pressed). Everything
 * else that a refusal comes back from (a cloud push after a save, the email
 * digest, printer alerts, auto-submitted invoices) is automatic: counted on its
 * row, never toasted (design §4.5; review of #2633: "a person acted in the
 * last 8 s" alone toasted the cloud push every save triggers). */
const PERSON_STARTED = new Set([
  'fetchExchangeRates', 'aiExtract', 'checkForUpdates', 'startUpdateDownload',
  'makerrunBrowse', 'makerrunDesign', 'makerrunDownloadToLib', 'makerrunPublishCreate', 'makerrunPublishFile',
  'makerrunPublishImages', 'makerrunFindRecent', 'makerrunDelete',
  'orcaFilaManifest', 'orcaFilaInstall', 'connectorUpdate',
  'offsiteRun', 'printLibS3Test', 'gdriveConnect', 'vaultShare',
  'cloudCreateKeyset', 'cloudSignup', 'cloudLogin', 'cloudAcceptInvite', 'cloudMemberInvite', 'cloudMemberRemove', 'cloudMemberCameras',
  'cloudSetSlug', 'cloudPayLink', 'cloudEmbed', 'cloudCatalogPublish', 'cloudDeleteReview', 'cloudRequestReset', 'cloudResetPassword',
  'cloudRequestVerify', 'cloudVerifyEmail', 'cloudPublish', 'cloudUnpublish', 'cloudIntakeTakeFile', 'cloudPortalReply',
  'cloudSetPlan', 'cloudUnlock', 'cloudSnapshotGet', 'cloudAcceptRollback',
  'startTunnel', 'zatcaCompliance', 'zatcaProductionCsid',
  'bnplTabby', 'bnplTamara', 'bnplStripe', 'bnplCapture', 'sendWhatsappTemplate', 'webhookPost',
]);
/** A person acted a moment ago: a refusal now answers them. Automatic calls are counted, not toasted. */
let _lastInput = 0;
const PERSON_MS = 8000;
['pointerdown', 'keydown'].forEach((ev) => { try { global.addEventListener(ev, () => { _lastInput = Date.now(); }, true); } catch (_) { /* no window */ } });
const _saidAt = Object.create(null);

function sayBlocked(blocked, method) {
  if (!blocked || Date.now() - _lastInput > PERSON_MS) return false;
  if (method !== undefined && !PERSON_STARTED.has(String(method))) return false;
  const key = `${blocked.purpose}|${blocked.reason}`;
  if (_saidAt[key] && Date.now() - _saidAt[key] < 3000) return true;   // one press, one message
  _saidAt[key] = Date.now();
  const text = refusalText(blocked);
  if (!text) return false;
  const act = blocked.reason === 'settings-unknown' ? undefined : { label: tr('iu.open'), run: open };
  toast(text, 'error', 9000, act ? { action: act } : {});
  return true;
}

// The preload reports every refused reply it sees (preload.js reportBlocked).
try {
  global.addEventListener('khayt:outbound-blocked', (e) => {
    let b = null;
    try { b = JSON.parse(String(e && e.detail)); } catch (_) { b = null; }
    if (b && typeof b.purpose === 'string') { sayBlocked(b, typeof b.method === 'string' ? b.method : ''); refreshSoon(); }
  });
} catch (_) { /* no window */ }

// The entry on General, the way back, and the banner kept current.
function boot() {
  const openBtn = document.getElementById('btnOpenInternetUse');
  if (openBtn) openBtn.addEventListener('click', open);
  const back = document.getElementById('btnInternetUseBack');
  if (back) back.addEventListener('click', () => {
    const go = typeof openSettingsSection === 'function' ? openSettingsSection : (global.KhaytShell && global.KhaytShell.openSettingsSection);
    if (go) go('general');
  });
  // The page, the entry line and the banner follow a language change.
  document.addEventListener('languagechange', () => { refresh().catch(() => {}); });
  // A switch main applied from Khayt Cloud: the window takes it, so its next
  // save does not carry the older one (main refuses that anyway).
  if (global.hubAPI && typeof global.hubAPI.onNetworkApplied === 'function') {
    global.hubAPI.onNetworkApplied((n) => {
      if (!n || typeof settings === 'undefined' || !settings) return;
      settings.network = Object.assign({}, n);
      refresh().catch(() => {});
    });
  }
  // A question, a conflict or the clock line appeared or went (frame G).
  if (global.hubAPI && typeof global.hubAPI.onNetworkSwitchChanged === 'function') {
    global.hubAPI.onNetworkSwitchChanged(() => { refreshSoon(); });
  }
  // Hourly, so the 30-day banner appears on a computer left running.
  setInterval(() => { refresh().catch(() => {}); }, 60 * 60 * 1000);
}
try {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
} catch (_) { /* no document */ }

const api = { ORDER, STALE_DAYS, ownSwitchOff, refresh, render, renderBanner, gWaiting, open, refusalText, sayBlocked, stateOf, updatesStale, setUp, load, gCards, owedHtml };
global.KhaytInternetUse = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof window !== 'undefined' ? window : globalThis);
