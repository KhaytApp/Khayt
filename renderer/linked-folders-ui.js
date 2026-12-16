'use strict';
/*
 * Folders indexed where they are (parity item 7, PR 2): the Settings › Library card, the scan,
 * and what the library tile and its file paths need to know about a linked model.
 *
 * The rules are not here. Which entries of `settings.printLibrary.linked` are this computer's,
 * and how the list is rewritten, is lib/linked-folders.js (KhaytLinkedFolders), shared with the
 * Mac. Which folders this computer may READ is main's alone (lib/main/linked-folders.js): an
 * entry counts here only once it was picked in this computer's own folder window, so a book
 * restored or synced from another computer can never point the app at a folder of its choosing.
 * The renderer asks (`linkedState`) and never tells.
 *
 * Unlinking takes the folder's models out of the library and forgets the folder here; the files
 * themselves are never touched. Figma frames 316:151 (card), 316:190 (link answers), 316:215
 * (scan), 316:239 (tile); Arabic 317:164/202/226/249.
 */
(function (global) {
  const hub = () => (typeof window !== 'undefined' && window.hubAPI) || null;
  const LF = () => global.KhaytLinkedFolders || null;
  const tr = (k, v) => (typeof t === 'function' ? t(k, v) : k);
  // A count as the frames print it, grouped (2,140) in every language.
  const count = (n) => Number(n || 0).toLocaleString('en-US');
  // Every value escaped unless it is itself markup (lib/html-tag.js).
  const html = (strings, ...values) => global.KhaytHtml.html(strings, ...values);

  // What main says: this computer, its CONFIRMED folders, and other computers' records found here.
  let state = { computer: null, here: [], located: {} };
  let note = null;          // the last answer to show under the card: { kind: 'bad'|'ok', text }
  let scanning = null;      // { done, total, found } while a scan runs
  let unsubscribe = null;

  async function refresh() {
    const h = hub();
    if (!h || typeof h.linkedState !== 'function') return state;
    try {
      const s = await h.linkedState();
      if (s && s.computer) state = { computer: s.computer, here: Array.isArray(s.here) ? s.here : [], located: s.located || {} };
    } catch (_) { /* keep what we had */ }
    return state;
  }

  const rows = () => {
    const pl = (typeof settings !== 'undefined' && settings && settings.printLibrary) || {};
    return Array.isArray(pl.linked) ? pl.linked : [];
  };
  const platform = () => (state.computer && state.computer.platform) || 'mac';
  const same = (a, b) => !!(LF() && LF().under(a, b, platform()) && LF().under(b, a, platform()));
  const ownPaths = () => (LF() && state.computer ? LF().own(rows(), state.computer.id, platform()) : []);
  const confirmedHere = (p) => state.here.some((h) => same(h, p));

  /** A record's file is in one of THIS computer's confirmed folders. */
  function isHere(rec) {
    const p = rec && typeof rec.externalPath === 'string' ? rec.externalPath : '';
    return !!(p && LF() && LF().linkedHere(p, state.here, platform()));
  }

  /** Where this computer reads a linked record's file: its own path, or where a scan found it. */
  function pathHere(rec) {
    if (!rec) return null;
    if (isHere(rec)) return rec.externalPath;
    const loc = state.located && state.located[rec.id];
    return typeof loc === 'string' && loc ? loc : null;
  }

  /** The entry of another computer a record's path sits under, or null. */
  function otherEntryOf(rec) {
    const L = LF(); const p = rec && rec.externalPath;
    if (!L || typeof p !== 'string' || !p) return null;
    const mineId = state.computer && state.computer.id;
    for (const row of rows()) {
      if (row && typeof row === 'object' && row.computer === mineId) continue;
      const root = L.rootOf(row);
      if (!root) continue;
      const plat = /^([A-Za-z]:[\\/]|\\\\)/.test(root) ? 'win' : (typeof row === 'string' ? 'mac' : 'mac');
      if (L.under(p, root, plat)) return row;
    }
    return null;
  }
  const labelOf = (row) => (row && typeof row === 'object' && row.label) || tr('plib.linked_another');

  /** The tile's lines: where it is here, and where another computer has it. */
  function whereLines(rec) {
    if (!rec || !rec.externalPath) return [];
    const lines = [];
    const here = pathHere(rec);
    if (here) lines.push({ label: tr('plib.linked_where_label'), path: here });
    if (!isHere(rec)) {
      const other = otherEntryOf(rec);
      lines.push({ label: tr('plib.linked_also_label', { computer: labelOf(other) }), path: rec.externalPath });
    }
    return lines;
  }

  /** The small "Linked" badge on a library tile, with where it is as its tooltip. */
  function badgeHtml(rec) {
    if (!rec || !rec.externalPath) return '';
    const tip = whereLines(rec).map((l) => `${l.label} ${l.path}`).join('\n');
    return String(html`<span class="lf-badge" title="${tip}">${tr('plib.linked_badge')}</span>`);
  }

  // ── The card ──────────────────────────────────────────────────────────────

  const recordsUnder = (folder) => (typeof printFiles !== 'undefined' && Array.isArray(printFiles) ? printFiles : [])
    .filter((r) => r && typeof r.externalPath === 'string' && LF() && LF().under(r.externalPath, folder, platform()));
  const locatedUnder = (folder) => Object.values(state.located || {})
    .filter((p) => typeof p === 'string' && LF() && LF().under(p, folder, platform())).length;
  const firstOtherLabel = () => {
    const mineId = state.computer && state.computer.id;
    const o = rows().find((r) => !(r && typeof r === 'object' && r.computer === mineId) && LF() && LF().rootOf(r));
    return labelOf(o);
  };

  function pathHtml(p) {
    // A path is read left to right in every language: its own LTR line on an Arabic page.
    return html`<div class="lf-path" dir="ltr"><bdi>${p}</bdi></div>`;
  }

  function ownRowHtml(root, label) {
    const ok = confirmedHere(root);
    const shared = locatedUnder(root);
    const n = recordsUnder(root).length + shared;
    const meta = !ok ? tr('plib.linked_confirm_note')
      : shared ? tr('plib.linked_one_set', { n: count(n), computer: firstOtherLabel() })
        : tr('plib.linked_models', { n: count(n) });
    return html`<div class="lf-row" data-path="${root}">
      <div class="lf-row-head">${pathHtml(root)}
        <div class="lf-actions">${ok
          ? html`<button type="button" class="btn" data-lf="rescan" ${scanning ? html`disabled` : ''}>${tr('plib.linked_rescan')}</button>`
          : html`<button type="button" class="btn" data-lf="confirm">${tr('plib.linked_confirm')}</button>`}
          <button type="button" class="btn" data-lf="unlink" ${scanning ? html`disabled` : ''}>${tr('plib.linked_unlink')}</button>
        </div></div>
      <div class="lf-who">${tr('plib.linked_this_computer', { label: label || tr('plib.linked_another') })}</div>
      <div class="lf-meta">${meta}</div>
    </div>`;
  }

  function otherRowHtml(root, row) {
    const who = labelOf(row);
    return html`<div class="lf-row is-other">
      <div class="lf-row-head">${pathHtml(root)}<span class="lf-chip">${tr('plib.linked_another')}</span></div>
      <div class="lf-who">${who}</div>
      <div class="lf-meta">${tr('plib.linked_elsewhere', { computer: who })}</div>
    </div>`;
  }

  function cardHtml() {
    const L = LF();
    if (!L || !state.computer) return html``;
    const mineId = state.computer.id;
    const rowsHtml = [];
    for (const row of rows()) {
      const root = L.rootOf(row);
      if (!root) continue;
      rowsHtml.push(L.mine(row, mineId, platform()) !== null ? ownRowHtml(root, state.computer.label || '') : otherRowHtml(root, row));
    }
    const example = platform() === 'win' ? 'E:\\      \\\\NAS\\prints' : '/Volumes/NAS      /mnt/prints';
    return html`<div class="settings-section-head">${tr('plib.linked_title')}</div>
      <p class="settings-panel-hint lf-hint">${tr('plib.linked_hint')}</p>
      <div class="lf-list">${rowsHtml}</div>
      ${scanning ? scanHtml() : ''}
      <div class="lf-link"><button type="button" class="btn primary" data-lf="link" ${scanning ? html`disabled` : ''}>${tr('plib.linked_link')}</button></div>
      <p class="lf-drive">${tr('plib.linked_drive_note')}</p>
      <div class="lf-drive-ex" dir="ltr">${example}</div>
      ${note ? html`<div class="lf-note ${note.kind === 'bad' ? 'is-bad' : ''}" role="status">${note.text}${note.sub ? html`<div class="lf-note-sub">${note.sub}</div>` : ''}</div>` : ''}`;
  }

  function scanHtml() {
    const s = scanning;
    const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0;
    return html`<div class="lf-scan">
      <div class="lf-scan-title">${tr('plib.linked_scanning')}</div>
      <div class="lf-scan-sub">${tr('plib.linked_so_far', { n: count(s.found) })}</div>
      <div class="lf-bar${s.total ? '' : ' is-walking'}"><span style="width:${pct}%"></span></div>
      <div class="lf-scan-stop"><button type="button" class="btn" data-lf="stop">${tr('plib.linked_stop')}</button></div>
    </div>`;
  }

  async function renderCard() {
    const box = typeof document !== 'undefined' && document.getElementById('plibLinkedCard');
    if (!box) return;
    const h = hub();
    if (!h || typeof h.linkedState !== 'function' || !LF()) { box.style.display = 'none'; return; }
    await refresh();
    box.style.display = '';
    box.innerHTML = html`${cardHtml()}`;
  }

  function draw() {
    const box = typeof document !== 'undefined' && document.getElementById('plibLinkedCard');
    if (box) box.innerHTML = html`${cardHtml()}`;
  }

  function writeOwn(paths) {
    const L = LF();
    const next = L.written(rows(), state.computer.id, state.computer.label || '', paths, platform());
    settings.printLibrary = Object.assign({}, settings.printLibrary, { linked: next });
    if (typeof saveAll === 'function') saveAll();
  }

  const REFUSAL = {
    inside: 'plib.linked_not_vault', around: 'plib.linked_holds_library', system: 'plib.linked_system',
    already: 'plib.linked_already', unreadable: 'plib.linked_unreadable',
  };

  async function link() {
    const h = hub(); if (!h) return;
    let pick;
    try { pick = await h.linkedPick(); } catch (_) { pick = { ok: false, reason: 'unreadable' }; }
    if (!pick) return;                                        // cancelled
    if (!pick.ok) { note = { kind: 'bad', text: tr(REFUSAL[pick.reason] || 'plib.linked_unreadable') }; await renderCard(); return; }
    const own = ownPaths();
    if (!own.some((p) => same(p, pick.path))) writeOwn(own.concat([pick.path]));
    note = { kind: 'ok', text: tr('plib.linked_ok') };
    await renderCard();
    await scan([pick.path]);
  }

  /** An entry this computer wrote before but never confirmed here: picked again, it is read. */
  async function confirmEntry(folder) {
    const h = hub(); if (!h) return;
    let pick;
    try { pick = await h.linkedPick(); } catch (_) { pick = { ok: false, reason: 'unreadable' }; }
    if (!pick) return;
    if (!pick.ok) {
      // Already confirmed is the answer wanted when it is the same folder.
      if (!(pick.reason === 'already')) { note = { kind: 'bad', text: tr(REFUSAL[pick.reason] || 'plib.linked_unreadable') }; await renderCard(); return; }
    }
    // A different folder picked: it is linked as a folder of its own; the old entry stays unconfirmed.
    if (pick.ok && !same(pick.path, folder)) {
      const own = ownPaths();
      if (!own.some((p) => same(p, pick.path))) writeOwn(own.concat([pick.path]));
    }
    note = { kind: 'ok', text: tr('plib.linked_ok') };
    await renderCard();
    await scan([pick.ok ? pick.path : folder]);
  }

  function unlink(folder) {
    const recs = recordsUnder(folder);
    const go = async () => {
      const ids = new Set(recs.map((r) => r.id));
      if (ids.size && typeof printFiles !== 'undefined' && Array.isArray(printFiles)) {
        // Out of the library only: the records go, the files stay where they are.
        printFiles = printFiles.filter((r) => !(r && ids.has(r.id)));
      }
      writeOwn(ownPaths().filter((p) => !same(p, folder)));
      try { await hub().linkedForget(folder); } catch (_) { /* forgotten at the next start */ }
      note = { kind: 'ok', text: tr('plib.linked_unlinked', { n: String(ids.size) }) };
      if (typeof renderPrintFiles === 'function') renderPrintFiles();
      await renderCard();
    };
    if (scanning) { note = { kind: 'bad', text: tr('plib.linked_unlink_busy') }; draw(); return; }
    if (typeof openFormModal !== 'function') { go(); return; }
    openFormModal({
      title: tr('plib.linked_unlink'), sizeLg: false, saveLabel: tr('plib.linked_unlink'),
      bodyHtml: String(html`<p>${tr('plib.linked_unlink_ask', { path: folder, n: String(recs.length) })}</p>`),
      async onSave() { await go(); },
    });
  }

  /** A record for a model found in a linked folder: the Mac's shape (LibraryImport.record). */
  function recordFor(f) {
    const ext = String(f.name || '').split('.').pop().toLowerCase();
    const now = Date.now();
    return {
      id: (typeof uid === 'function' ? uid('PF') : 'PF' + now.toString(36)),
      name: String(f.name || 'Untitled').replace(/\.[^.]+$/, '') || 'Untitled',
      originalName: f.name, createdAt: now, updatedAt: new Date(now).toISOString(),
      sourceFile: { filename: f.name, originalName: f.name, size: f.size || 0, ext, kind: /^(stl|3mf|obj)$/.test(ext) ? 'model' : 'gcode' },
      parsed: {}, externalPath: f.path, colors: [], swapCount: 0,
      thumb: null, thumbSource: null, userPhoto: null, slicerProfileId: null, testedNotes: '',
      tags: [], group: '', folder: '', material: '', favorite: false,
      contentHash: f.contentHash || null, geometryKey: null,
    };
  }

  async function scan(only) {
    const h = hub(); if (!h || scanning) return;
    scanning = { done: 0, total: 0, found: 0 };
    if (!unsubscribe && typeof h.onLinkedScanProgress === 'function') {
      unsubscribe = h.onLinkedScanProgress((p) => {
        if (!scanning || !p) return;
        if (p.phase === 'walk') { scanning.found = p.done; scanning.total = 0; }
        else { scanning.done = p.done; scanning.total = p.total; scanning.found = Math.max(scanning.found, p.total); }
        const bar = document.querySelector('#plibLinkedCard .lf-scan');
        if (bar) bar.outerHTML = html`${scanHtml()}`;
      });
    }
    draw();
    let r;
    try { r = await h.linkedScan(Array.isArray(only) ? { only } : {}); } catch (_) { r = { ok: false, reason: 'failed' }; }
    scanning = null;
    if (!r || !r.ok) {
      note = { kind: 'bad', text: tr(r && r.reason === 'busy' ? 'plib.linked_unlink_busy' : 'plib.linked_failed') };
      await renderCard(); return;
    }
    const recs = (r.found || []).map(recordFor);
    if (recs.length) {
      if (!Array.isArray(printFiles)) printFiles = [];
      printFiles.unshift(...recs);
      if (typeof saveAll === 'function') saveAll();
      if (typeof renderPrintFiles === 'function') renderPrintFiles();
    }
    const n = recs.length;
    if (r.stopped) note = { kind: 'ok', text: tr('plib.linked_stopped', { n: count(n) }) };
    else if (!n && !r.same) note = { kind: 'ok', text: tr('plib.linked_up_to_date') };
    else {
      note = { kind: 'ok', text: tr('plib.linked_scanned', { n: count(n + (r.same || 0)), same: count(r.same || 0) }) };
      if (r.same) note.sub = tr('plib.linked_same_sub', { same: count(r.same), computer: firstOtherLabel() });
    }
    await renderCard();
    // Measured and pictured where they are, one at a time, after the card has answered.
    const enrich = global.KhaytPrintFiles && global.KhaytPrintFiles.enrichPrintFile;
    if (typeof enrich === 'function') {
      for (const rec of recs) { try { await enrich(rec, rec.externalPath); } catch (_) { /* the next look reads it */ } }
    }
  }

  async function stop() { try { await hub().linkedScanStop(); } catch (_) { /* nothing running */ } }

  function onClick(e) {
    const b = e.target && e.target.closest && e.target.closest('#plibLinkedCard [data-lf]');
    if (!b || b.disabled) return;
    const row = b.closest('[data-path]');
    const folder = row ? row.getAttribute('data-path') : '';
    switch (b.getAttribute('data-lf')) {
      case 'link': link(); break;
      case 'confirm': confirmEntry(folder); break;
      case 'rescan': note = null; scan([folder]); break;
      case 'unlink': unlink(folder); break;
      case 'stop': stop(); break;
      default: break;
    }
  }
  if (typeof document !== 'undefined') document.addEventListener('click', onClick);

  const pub = { renderCard, refresh, isHere, pathHere, whereLines, badgeHtml, recordFor, cardHtml, link, confirmEntry, unlink, scan, _setState: (s) => { state = s; }, _setNote: (n) => { note = n; }, _setScanning: (s) => { scanning = s; } };
  global.KhaytLinkedUI = pub;
  if (typeof module !== 'undefined' && module.exports) module.exports = pub;
})(typeof globalThis !== 'undefined' ? globalThis : this);
