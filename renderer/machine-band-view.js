/**
 * The next 48 hours on the machines, drawn: the Mac's band (MachineBand.swift) on the desktop's
 * Queue screen. Figma 170:151 (page "Queue · The next 48 hours on the machines").
 *
 * Nothing here decides anything. lib/machine-band.js is the rule (what is known, what is
 * projected, what is neither, and what the totals count); this file turns minutes into blocks.
 *
 *   liveReadings(machines, cache)   the printers' readings in the lib's shape, by the Mac's rule
 *                                   (Shop+Library.swift liveReadings): a reading only for a machine
 *                                   that is PRINTING; an error for one under service or not answering;
 *                                   nothing for one Khayt has no protocol for (planned by hand: free).
 *   bandHtml(band, opts)            the card, as SafeHtml (html``). Pure: the words and the locale are the caller's.
 *   renderMachineBand()             into #machineBand on the Queue screen.
 *
 * Blocks are placed with inset-inline-start, so in Arabic the band mirrors (now at the right
 * edge, time running leftward), as SwiftUI mirrors the Mac's. Times stay Western digits.
 */
(function (global) {
  'use strict';

  /** Polls a machine may miss before it is "not answering" rather than reconnecting (the Mac's grace). */
  const OFFLINE_AFTER = 3;
  /** Above this many machines the band goes compact (rows halve, blocks keep their name only). */
  const COMPACT_ABOVE = 4;

  function liveReadings(machines, cache, opts) {
    const MS = global.KhaytMachineStatus;
    const PC = global.KhaytPollCache;
    const serviceWord = (opts && opts.serviceWord) || 'Under service';
    const live = {};
    for (const m of (Array.isArray(machines) ? machines : [])) {
      if (!m || m.id == null) continue;
      if (MS && MS.isUnderService && MS.isUnderService(m)) { live[m.id] = { error: serviceWord }; continue; }
      const e = cache && cache[m.id];
      if (!e) continue;   // no protocol, or not set up: the shop plans it by hand (free)
      const heard = !!(e.state || e.progress != null || e.timeRemaining != null);
      const printing = PC && PC.isPrintingState ? PC.isPrintingState(e.state) : /^printing/i.test(String(e.state || ''));
      // Never heard from, or past the grace: not answering. A printer that HAS answered keeps its
      // last good reading for a couple of misses (PC.isOffline; the cache keeps state, progress and
      // time left through a failure), as the cards and the Mac do. One missed poll used to drop a
      // printing machine's reading, so its row went "not known" for that cycle (review, Dec 2).
      const offline = e.error && e.errorCode !== 'not-set-up'
        && (!heard || !PC || !PC.isOffline || PC.isOffline(e, OFFLINE_AFTER));
      if (printing && !offline) {
        const seen = { progress: Number(e.progress) || 0 };
        if (e.timeRemaining != null && Number.isFinite(Number(e.timeRemaining))) seen.timeRemaining = Number(e.timeRemaining);
        live[m.id] = seen;
        continue;
      }
      if (offline) live[m.id] = { error: String(e.error) };
    }
    return live;
  }

  /** Minutes as hours written the Mac's way: 42:00, 5:08. */
  function fmtH(minutes) {
    const m = Math.max(0, Math.round(Number(minutes) || 0));
    return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
  }

  // The escaping tag: every value below is shown as text (#128).
  const HT = () => global.KhaytHtml || require('../lib/html-tag.js');
  const pct = (minute, total) => (Math.max(0, Math.min(total, minute)) / total * 100).toFixed(3) + '%';

  /** "N machines", in the language's own plural (Arabic has one, two and few). */
  function machinesWord(n, t) {
    if (n === 1) return t('queue.band_machines_one', { n });
    if (n === 2) return t('queue.band_machines_two', { n });
    if (n >= 3 && n <= 10) return t('queue.band_machines_few', { n });
    return t('queue.band_machines', { n });
  }

  const STATE_KEY = { printing: 'queue.band_state_printing', queued: 'queue.band_state_queued', free: 'queue.band_state_free', offline: 'queue.band_state_offline', down: 'queue.band_state_down' };

  /** The band's one-line answer: "12:30 free across 3 machines", or why nothing can be timed. */
  function bandSummary(band, t) {
    const rows = (band && band.rows) || [];
    if (!rows.length) return '';
    if (!rows.some((r) => r.known)) {
      return t(rows.some((r) => r.state === 'offline') ? 'queue.band_none_answering' : 'queue.band_none');
    }
    const counted = band.countedMachines, silent = band.unknownMachines;
    return t('queue.band_free_across', { hours: fmtH(band.freeMinutes), machines: machinesWord(counted, t) })
      + (silent ? ' · ' + t('queue.band_over', { counted, silent }) : '');
  }

  /**
   * @param band  lib/machine-band.js band()
   * @param opts  { t(key, vars), localeTag, now (ms) }
   */
  function bandHtml(band, opts) {
    const html = HT().html;
    const t = opts.t;
    const rows = (band && band.rows) || [];
    if (!rows.length) return '';
    const total = band.minutes;
    const compact = rows.length > COMPACT_ABOVE;
    // Nothing on the band can be timed: say why rather than draw empty lanes.
    if (!rows.some((r) => r.known)) {
      const answering = rows.some((r) => r.state === 'offline');
      return html`<div class="mb-empty"><div class="mb-title">${t(answering ? 'queue.band_none_answering' : 'queue.band_none')}</div><div class="mb-muted">${t(answering ? 'queue.band_none_answering_why' : 'queue.band_none_why')}</div></div>`;
    }
    // Ticks on the clock: 18:00 · 00:00 · 06:00 · 12:00, every six hours from now.
    const now = new Date(band.from);
    const into = now.getHours() * 60 + now.getMinutes();
    const first = (360 - (into % 360)) % 360;
    const ticks = [];
    for (let m = first; m <= total; m += 360) {
      const at = new Date(band.from + m * 60000);
      ticks.push({ m, label: String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0') });
    }
    const tickLines = ticks.map((k) => html`<span class="mb-grid" style="inset-inline-start:${pct(k.m, total)}"></span>`);
    const ruler = ticks.map((k) => html`<span class="mb-tick" style="inset-inline-start:${pct(k.m, total)}">${k.label}</span>`);

    // One template per row and per block: SafeHtml joined with + is a plain string again.
    const rowHtml = rows.map((r) => {
      let lane;
      if (!r.known) {
        lane = html`<span class="mb-lane-note">${r.state === 'offline' ? t('queue.band_offline_note') : t('queue.band_cannot_ask')}</span>`;
      } else {
        lane = r.blocks.filter((b) => !b.beyond && b.minutes > 0).map((b) => {
          const name = b.kind === 'down' ? (b.title || t('queue.band_down')) : (b.title || t('queue.band_unnamed'));
          let sub = fmtH(b.endMinute - b.startMinute);
          if (b.kind === 'printing' && !b.clippedStart) sub = fmtH(b.endMinute - b.startMinute);
          if (b.kind === 'blocked' && b.shortfall) sub = t('queue.band_short', { grams: Math.round(b.shortfall.short), material: b.shortfall.material });
          else if (b.clippedEnd) sub = t('queue.band_past', { hours: fmtH(b.afterMinutes) });
          const tip = [name, b.kind === 'blocked' && b.shortfall ? t('queue.band_short', { grams: Math.round(b.shortfall.short), material: b.shortfall.material }) : fmtH((b.endsAt - b.startsAt) / 60000),
            b.clippedStart ? t('queue.band_before', { hours: fmtH(b.beforeMinutes) }) : '', b.clippedEnd ? t('queue.band_past', { hours: fmtH(b.afterMinutes) }) : ''].filter(Boolean).join(' · ');
          return html`<span class="mb-block mb-${b.kind}${b.projected ? ' mb-projected' : ''}${b.clippedEnd ? ' mb-runs-on' : ''}" title="${tip}" style="inset-inline-start:${pct(b.startMinute, total)};width:${pct(b.endMinute - b.startMinute, total)}"><span class="mb-block-name">${name}</span>${compact ? '' : html`<span class="mb-block-sub">${sub}</span>`}</span>`;
        });
      }
      const free = r.known
        ? html`<span class="mb-free${r.freeMinutes <= 0 ? ' mb-none-free' : ''}">${fmtH(r.freeMinutes)}</span>${compact ? '' : html`<span class="mb-muted mb-free-sub">${t('queue.band_free_in', { hours: band.hours })}</span>`}`
        : html`<span class="mb-free mb-faint">—</span>`;
      return html`<div class="mb-row${r.known ? '' : ' mb-unknown'}" data-machine-band="${r.machineId}"><div class="mb-name"><span class="mb-machine">${r.name}</span>${compact ? '' : html`<span class="mb-state mb-state-${r.state}">${t(STATE_KEY[r.state] || 'queue.band_state_free')}</span>`}</div><div class="mb-track">${tickLines}<span class="mb-now"></span>${lane}</div><div class="mb-free-col">${free}</div></div>`;
    });

    const sum = bandSummary(band, t);
    const key = [['printing', 'queue.band_printing'], ['queued mb-projected', 'queue.band_queued'], ['blocked', 'queue.band_blocked'], ['down', 'queue.band_down']]
      .map(([k, w]) => html`<span class="mb-key"><span class="mb-swatch mb-${k}"></span>${t(w)}</span>`);
    return html`<div class="mb-head"><span class="mb-title">${t('queue.band_title')}</span><span class="mb-muted">${t('queue.band_sub', { hours: band.hours })}</span></div><div class="mb-ruler"><div></div><div class="mb-ruler-track">${ruler}</div><div></div></div><div class="mb-rows${compact ? ' mb-compact' : ''}">${rowHtml}</div><div class="mb-sum">${sum}</div><div class="mb-keys">${key}</div>`;
  }

  function renderMachineBand() {
    const el = typeof document !== 'undefined' && document.getElementById('machineBand');
    const B = global.KhaytMachineBand;
    if (!el || !B || typeof B.band !== 'function') return;
    // printLog, inventory, machines and machineStatusCache are `let` globals of the window's
    // classic scripts: shared by name, but NOT properties of globalThis, so they are read bare
    // (found driving the app: read off globalThis the band saw no jobs and no readings at all).
    /* global printLog, inventory, machines, machineStatusCache, activeMachines */
    const all = typeof activeMachines === 'function' ? activeMachines() : (typeof machines !== 'undefined' ? machines : []);
    if (!all.length) { el.hidden = true; el.innerHTML = ''; return; }
    const t = typeof global.t === 'function' ? global.t : (k) => k;
    const cache = (typeof machineStatusCache === 'object' && machineStatusCache) || {};
    const band = B.band({
      machines: all.map((m) => ({ id: m.id, name: m.name || m.label || '', downtimeBlocks: m.downtimeBlocks })),
      orders: typeof printLog !== 'undefined' ? printLog : [], inventory: typeof inventory !== 'undefined' ? inventory : [],
      live: liveReadings(all, cache, { serviceWord: t('queue.band_state_down') }),
      now: Date.now(), hours: 48,
    });
    const html = HT().html;
    // C4 (Figma 302:151): on Khayt's board the band folds to one line, opened on demand, and stays as
    // it was left across the board's re-renders. Bed Ready keeps it open.
    if (typeof document !== 'undefined' && document.body && !document.body.classList.contains('bedready-ui')) {
      const wasOpen = !!el.querySelector('details.mb-fold[open]');
      const body = bandHtml(band, { t });
      el.innerHTML = html`<details class="mb-fold"${wasOpen ? html` open` : ''}><summary class="mb-fold-line"><span class="mb-fold-title">${t('board.timeline_line', { hours: band.hours })}</span><span class="mb-muted">${bandSummary(band, t)}</span><span class="mb-fold-show">${t('board.show_timeline')}</span><span class="mb-fold-hide">${t('board.hide_timeline')}</span></summary>${body}</details>`;
      el.hidden = false;
      return;
    }
    el.innerHTML = html`${bandHtml(band, { t })}`;
    el.hidden = false;
  }

  const api = { liveReadings, bandHtml, bandSummary, fmtH, machinesWord, renderMachineBand, OFFLINE_AFTER, COMPACT_ABOVE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytMachineBandView = api;
  global.renderMachineBand = renderMachineBand;
})(typeof globalThis !== 'undefined' ? globalThis : this);
