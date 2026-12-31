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
 * Unlinking takes the folder's models out of the library and forgets the folder here; in a shop
 * that syncs they are only hidden on this computer, for another may use them (lib `unlinked`).
 * The files themselves are never touched. Figma frames 316:151 (card), 316:190 (link answers), 316:215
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

  // Linked models this computer doesn't show, in a shop that syncs (lib/linked-folders.js `hide`): in the book, not
  // in this library. Main says which computer this is a moment after the start; until then nothing is hidden.
  const meId = () => (state.computer && state.computer.id) || '';
  const hiddenRows = () => ((typeof settings !== 'undefined' && settings && settings.printLibrary) || {}).forgottenHere;
  const hiddenList = () => (LF() && meId() ? LF().hiddenHere(hiddenRows(), meId()) : []);
  let asking = false;
  function askWho(all) {
    if (asking || meId() || !((Array.isArray(hiddenRows()) && hiddenRows().length) || all.some((r) => r && r.externalPath))) return;
    asking = true;
    refresh().then(() => { if (hiddenList().length && typeof renderPrintFiles === 'function') renderPrintFiles(); }).catch(() => {});
  }
  /** The records this computer's library shows. The same list when nothing is hidden. */
  function shown(list) {
    const all = Array.isArray(list) ? list : [];
    askWho(all);
    const h = hiddenList();
    if (!h.length) return all;
    const gone = new Set(h);
    return all.filter((r) => !(r && gone.has(r.id)));
  }
  /** Delete only hides this one: the shop syncs. "Show again" at the end of the library, or linking its folder, undoes it. */
  const canHide = (rec) => !!(rec && (rec.externalPath || rec.archiveMember) && LF() && meId()
    && LF().syncs(typeof settings !== 'undefined' && settings ? settings.cloud : null));
  const writeHidden = (rows) => { settings.printLibrary = Object.assign({}, settings.printLibrary, { forgottenHere: rows }); };
  function hide(list) {
    writeHidden(LF().hide(hiddenRows(), list, meId()));
    if (typeof saveAll === 'function') saveAll();
  }
  /** Everything hidden here shows again, or only `some`. */
  function showHidden(some) {
    if (!hiddenList().length) return;
    writeHidden(LF().showAll(hiddenRows(), meId(), some));
    if (typeof saveAll === 'function') saveAll();
    if (typeof renderPrintFiles === 'function') renderPrintFiles();
  }
  /** The line at the end of the library: how many models of the book this computer doesn't show. */
  function hiddenLineHtml() {
    const h = new Set(hiddenList());
    const n = h.size && typeof printFiles !== 'undefined' && Array.isArray(printFiles) ? printFiles.filter((r) => r && h.has(r.id)).length : 0;
    if (!n) return '';
    return String(html`<div class="lf-hidden-line"><span>${tr('plib.hidden_here', { n: count(n) })}</span>
      <button type="button" class="btn ghost small" data-act="pf-show-hidden">${tr('plib.hidden_show')}</button></div>`);
  }
  /** A folder linked here again shows its models again: under its own path, or another computer's found in it. */
  function showAgain(folder) {
    if (!hiddenList().length || !LF()) return;
    const recs = (typeof printFiles !== 'undefined' && Array.isArray(printFiles) ? printFiles : []).filter(Boolean)
      .flatMap((r) => [{ id: r.id, path: r.externalPath }, { id: r.id, path: state.located && state.located[r.id] }]);
    const next = LF().showAgain(hiddenRows(), recs, folder, platform(), meId());
    if (LF().hiddenHere(next, meId()).length === hiddenList().length) return;
    writeHidden(next);
    if (typeof saveAll === 'function') saveAll();
    if (typeof renderPrintFiles === 'function') renderPrintFiles();
  }

  const recordsUnder = (folder) => shown(typeof printFiles !== 'undefined' ? printFiles : [])
    .filter((r) => r && typeof r.externalPath === 'string' && LF() && LF().under(r.externalPath, folder, platform()));
  const locatedUnder = (folder) => Object.entries(state.located || {}).filter(([id]) => !hiddenList().includes(id)).map(([, p]) => p)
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
      ${sortRowHtml()}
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
    showAgain(pick.path);
    await scan([pick.path]);
    await refresh();         // another computer's records found in it are known now
    showAgain(pick.path);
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
    // Read when it's done: the shop may have signed in while the question stood there.
    const now = () => {
      const all = (typeof printFiles !== 'undefined' && Array.isArray(printFiles) ? printFiles : []).filter(Boolean);
      const found = all.filter((r) => state.located && state.located[r.id]).map((r) => ({ id: r.id, path: state.located[r.id], found: true }));
      return LF().unlinked(all.map((r) => ({ id: r.id, path: r.externalPath })).concat(found), folder, platform(),
        typeof settings !== 'undefined' && settings ? settings.cloud : null, hiddenList(), ownPaths().filter((p) => !same(p, folder) && confirmedHere(p)));
    };
    const go = async () => {
      const { leave, hide: away } = now();
      if (away.length) writeHidden(LF().hide(hiddenRows(), away, meId()));
      const ids = new Set(leave);
      if (ids.size && typeof printFiles !== 'undefined' && Array.isArray(printFiles)) {
        // Out of the library only: the records go, the files stay where they are.
        printFiles = printFiles.filter((r) => !(r && ids.has(r.id)));
      }
      writeOwn(ownPaths().filter((p) => !same(p, folder)));
      try { await hub().linkedForget(folder); } catch (_) { /* forgotten at the next start */ }
      note = { kind: 'ok', text: away.length ? tr('plib.linked_unlinked_stay', { n: String(away.length) }) : tr('plib.linked_unlinked', { n: String(ids.size) }) };
      if (typeof renderPrintFiles === 'function') renderPrintFiles();
      await renderCard();
    };
    if (scanning) { note = { kind: 'bad', text: tr('plib.linked_unlink_busy') }; draw(); return; }
    if (typeof openFormModal !== 'function') { go(); return; }
    const ask = now();
    openFormModal({
      title: tr('plib.linked_unlink'), sizeLg: false, saveLabel: tr('plib.linked_unlink'),
      bodyHtml: String(html`<p>${tr(ask.hide.length ? 'plib.linked_unlink_ask_stay' : 'plib.linked_unlink_ask', { path: folder, n: String(ask.hide.length || ask.leave.length) })}</p>`),
      async onSave() { await go(); },
    });
  }

  /**
   * A record for a model found in a linked folder: the Mac's shape (LibraryImport.record),
   * with the marker the Mac writes on a model indexed in place: `autoGroup` (the group the APP
   * gave, here none) and `autoName`, so "Sort linked folders" on either app can tell it from one
   * the shop filed or renamed (lib/linked-regroup.js).
   */
  function recordFor(f) {
    const ext = String(f.name || '').split('.').pop().toLowerCase();
    const now = Date.now();
    const name = String(f.name || 'Untitled').replace(/\.[^.]+$/, '') || 'Untitled';
    return {
      id: (typeof uid === 'function' ? uid('PF') : 'PF' + now.toString(36)),
      name, autoGroup: '', autoName: name,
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

  // ── Sort linked folders (D7 step 2, part C) ───────────────────────────────
  //
  // The Mac's "Sort linked folders…": main lists the models and pictures in THIS computer's
  // confirmed folders (names only), lib/linked-regroup.js sorts each folder into prints — the
  // assistant answers already in the book laid over, never asked here — and the sheet says what
  // would change before anything moves. Apply refiles through the same rule as the Mac (a group
  // the shop chose stays), judged again on the book as it is at that moment. Pressed by hand
  // only: nothing refiles at launch. Then the prints' pictures (C2c, below). Figma CEN1–CEN4 (AR CAR1–4).

  const RG = () => global.KhaytLinkedRegroup || null;
  let sortBusy = false;
  let sortedLine = null;    // the after-Apply line on the card

  /** A count in a sentence, in the language's plural form (`key_one`, `_two`, … else `key`). */
  function counted(key, n) {
    let form = 'other';
    try {
      const tag = typeof localeTag === 'function' ? localeTag()
        : (typeof i18n !== 'undefined' && i18n && i18n.current) || 'en';
      form = new Intl.PluralRules(tag).select(n);
    } catch (_) { /* the plain key */ }
    const k = key + '_' + form;
    const v = tr(k, { n: count(n) });
    return v && v !== k ? v : tr(key, { n: count(n) });
  }

  function sortRowHtml() {
    if (!RG() || !state.here.length) return html``;
    return html`<div class="lf-sort">
      ${sortedLine ? html`<div class="lf-sort-done" role="status">${sortedLine}</div>` : ''}
      <div class="lf-sort-row">
        <div class="lf-sort-text"><div class="lf-sort-title">${tr('plib.sort_title')}</div>
          <div class="lf-sort-help">${tr('plib.sort_help')}</div></div>
        <button type="button" class="btn" data-lf="sort" ${scanning || sortBusy ? html`disabled` : ''}>${tr('plib.sort_button')}</button>
      </div></div>`;
  }

  /**
   * What the sheet shows, from main's listing and the book as it is now. Pure.
   * @param {{ platform?: string, folders: Array<{root, models, images, births}> }} walk
   * @param {{ printFiles: object[], settings: object }} book
   */
  function sortPreview(walk, book) {
    const R = RG();
    const plat = (walk && walk.platform) || platform();
    const list = ((walk && walk.folders) || []).map((f) => ({
      root: f.root, platform: plat, sizes: f.sizes || {},
      plan: R.sortedPlan({ models: f.models || [], images: f.images || [], births: f.births || {} },
        (book && book.settings) || {}, { root: f.root, platform: plat }),
    }));
    // The records v4.15 indexed before the marker are the app's, as Apply will write them.
    const recs = R.repair((book && book.printFiles) || [], list.map((w) => w.root), plat).rows;
    const c = R.counts(recs, list);
    const loose = { total: 0, grouped: 0, prints: 0 };
    for (const w of list) {
      loose.total += w.plan.models.filter((r) => !r.includes('/')).length;
      for (const k of Object.keys(w.plan.loose)) { loose.grouped += w.plan.loose[k].members.length; loose.prints += 1; }
    }
    return Object.assign({ list, rows: R.rows(list), loose, empty: !(c.moved || c.renamed || c.tagged) }, c);
  }

  function sortWorkingHtml(found) {
    return html`<div class="lf-sheet">
      <div class="lf-sheet-working">${tr('plib.linked_scanning')}</div>
      <div class="lf-bar is-walking"><span style="width:0%"></span></div>
      <div class="lf-sheet-sub lf-sort-sofar">${tr('plib.sort_so_far', { n: count(found) })}</div>
    </div>`;
  }

  function sortSheetHtml(p) {
    const summary = html`<div class="lf-sheet-summary">${tr('plib.sort_summary', { prints: count(p.rows.length), collections: count(p.collections) })}</div>`;
    if (p.empty) return html`<div class="lf-sheet">${summary}<p class="lf-sheet-line">${tr('plib.sort_nothing')}</p></div>`;
    const lines = [html`<div>${tr('plib.sort_moved', { n: count(p.moved) })}</div>`];
    if (p.loose.total > 0) lines.push(html`<div>${tr('plib.sort_loose', { n: count(p.loose.grouped), total: count(p.loose.total), prints: count(p.loose.prints) })}</div>`);
    if (p.renamed > 0) lines.push(html`<div>${tr('plib.sort_renamed', { n: count(p.renamed) })}</div>`);
    if (p.tagged > 0) lines.push(html`<div>${tr('plib.sort_tagged', { n: count(p.tagged) })}</div>`);
    if (p.kept > 0) lines.push(html`<div class="is-muted">${tr('plib.sort_kept', { n: count(p.kept) })}</div>`);
    const prints = p.rows.map((r) => html`<li class="lf-sheet-print">
      <span class="lf-sheet-thumb" aria-hidden="true"></span>
      <span class="lf-sheet-name"><bdi>${r.name}</bdi>${r.from ? html`<span class="lf-sheet-from">${tr('plib.sort_from', { name: r.from })}</span>` : ''}</span>
      <span class="lf-sheet-count">${tr('plib.sort_models', { n: count(r.models) })}</span>
    </li>`);
    return html`<div class="lf-sheet">${summary}
      <div class="lf-sheet-lines">${lines}</div>
      <p class="lf-sheet-note">${tr('plib.sort_here_note')}</p>
      <ul class="lf-sheet-prints">${prints}</ul>
    </div>`;
  }

  /**
   * Apply: judged again on the book as it is now (a group the shop changed a moment ago is the
   * shop's), the v4.15 records marked, one save. Returns how many records were refiled.
   */
  /**
   * The Mac's permitted("inventory", "edit") before applyLinkedSort refiles anything: null when this
   * operator may, else what the Mac says — "Sign in first." with the lock on and nobody signed in
   * (needsSignIn), otherwise "Your access level does not allow this." The preview reads only, so it
   * is open to everyone, as on the Mac.
   */
  function applyRefusal() {
    if (typeof operatorCan !== 'function' || operatorCan('inventory', 'edit')) return null;
    const s = typeof settings !== 'undefined' && settings ? settings : {};
    return tr(s.operatorLockEnabled && !s.activeOperatorId ? 'plib.lock_sign_in_first' : 'plib.lock_not_allowed');
  }

  function applySort(p) {
    const R = RG();
    if (!R || !p || typeof printFiles === 'undefined' || !Array.isArray(printFiles)) return 0;
    if (applyRefusal()) return 0;
    const plat = (p.list[0] && p.list[0].platform) || platform();
    const fixed = R.repair(printFiles, p.list.map((w) => w.root), plat);
    let changes = [];
    for (const w of p.list) changes = changes.concat(R.changes(fixed.rows, w.plan, { root: w.root, platform: w.platform }));
    const book = { printFiles: fixed.rows, settings: typeof settings !== 'undefined' ? settings : {} };
    R.apply(changes, book);
    // Edited records carry the time, as every library edit does, so sync carries them.
    const touched = new Set(changes.map((c) => c.id).concat(fixed.repaired));
    const now = Date.now();
    printFiles = book.printFiles.map((o) => (o && touched.has(o.id) ? Object.assign({}, o, { updatedAt: now }) : o));
    sortedLine = counted('plib.sort_done', changes.length);
    if (touched.size && typeof saveAll === 'function') saveAll();
    if (typeof renderPrintFiles === 'function') renderPrintFiles();
    return changes.length;
  }

  // ── The prints' pictures (C2c): the Mac's Shop.fetchPrintPictures ─────────────────────────────
  //
  // lib/print-photos.js decides, before a byte is read, what this pass fetches (at most 40). Each
  // picture is read through main's checked reader (hub:printlib-load-image: this computer's own
  // linked folders, PNG/JPEG/WebP, no links), made upright on white here, and then:
  //   - a group's picture is written by main into the library's group-pictures/ (C2b's writer:
  //     re-encoded, a new name, never over a file) and named in the settings, never over one the
  //     shop chose;
  //   - a print of one model, or a model with a picture of its own name, gets it as its photo
  //     (480 px, as LibraryPhoto), never over a photo it has or one the shop took off.
  // The prints settled are remembered (settings.printLibrary.printPhotos, shared with the Mac) and
  // not looked at again. A group picture that turned out not to be needed stays in group-pictures/:
  // the desktop deletes nothing (Dev Hub for Turki, Dec 20); the Mac's settle clears it.
  const PP = () => global.KhaytPrintPhotos || null;
  const GC = () => global.KhaytGroupCover || null;
  /** What this computer's checked reader will read: hub:printlib-load-image takes these only. */
  const READABLE_PICTURE = /\.(png|jpe?g|webp)$/i;
  const MODEL_SIDE = 480, MODEL_QUALITY = 0.82, GROUP_SIDE = 600, GROUP_QUALITY = 0.85;

  /** A data URL as a Blob, for the decoder. */
  function blobOf(dataUrl) {
    const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(dataUrl || ''));
    if (!m) return null;
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] });
  }

  /** One linked picture, read by main and made a JPEG here. → Uint8Array | null */
  async function jpegOf(file, side, quality) {
    const h = hub(), PF = global.KhaytPrintFiles;
    if (!h || typeof h.printLibLoadImage !== 'function' || !PF || typeof PF.pictureJpeg !== 'function') return null;
    let url = null;
    try { url = await h.printLibLoadImage(file); } catch (_) { url = null; }
    const blob = url ? blobOf(url) : null;
    return blob ? PF.pictureJpeg(blob, side, quality) : null;
  }

  function dataUrlOf(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return 'data:image/jpeg;base64,' + btoa(bin);
  }

  /**
   * The pass, after Apply. Returns how many pictures went on. Writes the book once, judged again on
   * the book as it is after the pictures were read.
   */
  async function sortPictures(p) {
    const P = PP(), G = GC(), h = hub();
    if (!P || !G || !h || !p || !Array.isArray(p.list) || typeof printFiles === 'undefined' || !Array.isArray(printFiles)) return 0;
    if (typeof h.printLibGroupPictureWrite !== 'function' || typeof h.printLibLoadImage !== 'function') return 0;
    // The Mac's applyLinkedSort asks permitted("inventory", "edit"), as Set Group Picture… does here.
    if (typeof operatorCan === 'function' && !operatorCan('inventory', 'edit')) return 0;
    const book = () => ({ printFiles, settings: typeof settings !== 'undefined' && settings ? settings : {} });
    const sizes = new Map();
    for (const w of p.list) for (const rel of Object.keys(w.sizes || {})) sizes.set(P.at(w.root, rel, w.platform).normalize('NFC'), w.sizes[rel]);
    const size = (file) => (READABLE_PICTURE.test(file) ? sizes.get(String(file).normalize('NFC')) || 0 : 0);
    const jobs = P.jobs(p.list, P.looked(book().settings), Infinity);
    if (!jobs.length) return 0;
    const plat = (p.list[0] && p.list[0].platform) || platform();
    const photoless = new Set(), indexed = new Set();
    for (const o of printFiles) {
      if (!o || typeof o.externalPath !== 'string' || !o.externalPath) continue;
      const at = P.standard(o.externalPath, plat);
      indexed.add(at);
      if (!o.userPhoto && o.userPhotoRemoved !== true) photoless.add(at);
    }
    const steps = P.pass(jobs, new Set(Object.keys(G.covers(book().settings))), new Set(G.groupPaths(printFiles)),
      photoless, indexed, P.PER_PASS, (c) => P.pick(c, size));
    if (!steps.length) return 0;
    const groupPictures = [];
    const modelPhotos = new Map();
    const done = [];
    for (const one of steps) {
      const step = Object.assign({}, one);
      if (step.group && step.groupPick) {
        const bytes = await jpegOf(step.groupPick, GROUP_SIDE, GROUP_QUALITY);
        let r = null;
        try { r = bytes ? await h.printLibGroupPictureWrite({ path: step.group, bytes }) : null; } catch (_) { r = null; }
        if (r && r.ok === true && typeof r.rel === 'string') groupPictures.push([step.group, r.rel]);
        else step.settled = false;
      }
      const photos = [];
      if (step.only && step.onlyPick) photos.push([step.only, step.onlyPick]);
      for (const model of Object.keys(step.models || {}).sort()) photos.push([model, step.models[model]]);
      for (const [model, file] of photos) {
        const bytes = await jpegOf(file, MODEL_SIDE, MODEL_QUALITY);
        if (bytes) modelPhotos.set(model.normalize('NFC'), dataUrlOf(bytes));
      }
      done.push(step);
    }
    // The write: judged again on the book as it is now.
    let put = 0;
    let changedRows = false;
    const now = Date.now();
    printFiles = printFiles.map((o) => {
      if (!o || typeof o.externalPath !== 'string' || !o.externalPath) return o;
      const uri = modelPhotos.get(P.standard(o.externalPath, plat).normalize('NFC'));
      if (!uri || o.userPhoto || o.userPhotoRemoved === true) return o;
      put += 1;
      changedRows = true;
      return Object.assign({}, o, { userPhoto: uri, updatedAt: now });
    });
    let s = book().settings;
    const notWorn = new Set();
    for (const [group, rel] of groupPictures) {
      const has = G.covers(s)[String(group).normalize('NFC')];
      const live = G.groupPaths(printFiles).some((g) => G.isUnder(g, group));
      if (has || !live) {
        // Nobody wears it. It stays in group-pictures/: the desktop deletes nothing.
        if (!has) notWorn.add(group);
        continue;
      }
      const r = G.setCover({ settings: s, printFiles }, group, { image: rel });
      if (r.changed) { s = r.settings; put += 1; }
    }
    s = P.markLooked(s, P.settled(done, notWorn));
    const target = typeof settings !== 'undefined' && settings ? settings : null;
    let changedSettings = false;
    if (target && s !== target) {
      for (const k of [G.KEY, 'printLibrary']) {
        if (Object.prototype.hasOwnProperty.call(s, k) && s[k] !== target[k]) { target[k] = s[k]; changedSettings = true; }
      }
    }
    if ((changedRows || changedSettings) && typeof saveAll === 'function') saveAll();
    if (put > 0 && typeof renderPrintFiles === 'function') renderPrintFiles();
    return put;
  }

  /** After Apply, the Mac's lines: how many were refiled (unless only pictures went on), then the pictures. */
  function sortDoneLine(n, pictures) {
    const lines = [];
    if (n > 0 || pictures === 0) lines.push(counted('plib.sort_done', n));
    if (pictures > 0) lines.push(tr('plib.sort_pictures_added', { n: count(pictures) }));
    return lines.join(' ');
  }

  async function openSort() {
    const h = hub();
    if (!h || !RG() || typeof h.linkedSortWalk !== 'function' || sortBusy || scanning) return;
    if (typeof openFormModal !== 'function') return;
    sortBusy = true;
    sortedLine = null;
    draw();
    let modal = null, closed = false, preview = null;
    const applyBtn = () => modal && modal.querySelector('[data-act="save"]');
    openFormModal({
      title: tr('plib.sort_title'), sizeLg: false, saveLabel: tr('plib.sort_apply'),
      bodyHtml: String(sortWorkingHtml(0)),
      onMount(m) { modal = m; const b = applyBtn(); if (b) b.disabled = true; },
      // Cancel while it is still looking stops the listing; after, it changes nothing.
      onClose() { closed = true; if (!preview) stop(); },
      async onSave() {
        if (!preview || preview.empty) return false;
        const refused = applyRefusal();
        if (refused) {
          // Nothing refiled: the sheet closes and the card says why, as the Mac's moveProblem does.
          sortedLine = null;
          note = { kind: 'bad', text: refused };
          await renderCard();
          return true;
        }
        const n = applySort(preview);
        sortBusy = true;
        draw();
        let pictures = 0;
        try { pictures = await sortPictures(preview); } catch (_) { pictures = 0; } finally { sortBusy = false; }
        sortedLine = sortDoneLine(n, pictures);
        await renderCard();
        return true;
      },
    });
    const off = typeof h.onLinkedScanProgress === 'function' ? h.onLinkedScanProgress((p) => {
      if (!p || p.phase !== 'list' || !modal) return;
      const el = modal.querySelector('.lf-sort-sofar');
      if (el) el.textContent = tr('plib.sort_so_far', { n: count(p.done) });
    }) : null;
    let r;
    try { r = await h.linkedSortWalk(); } catch (_) { r = { ok: false, reason: 'failed' }; }
    if (off) off();
    sortBusy = false;
    draw();
    if (closed) return;
    const body = modal && modal.querySelector('.modal-body');
    if (!r || !r.ok || r.stopped) {
      if (body) body.innerHTML = html`<div class="lf-sheet"><p class="lf-sheet-line is-bad" role="status">${tr('plib.linked_failed')}</p></div>`;
      return;
    }
    preview = sortPreview(r, { printFiles: Array.isArray(printFiles) ? printFiles : [], settings: typeof settings !== 'undefined' ? settings : {} });
    if (body) body.innerHTML = html`${sortSheetHtml(preview)}`;
    const b = applyBtn();
    if (b) b.disabled = preview.empty;
  }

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
      case 'sort': openSort(); break;
      default: break;
    }
  }
  if (typeof document !== 'undefined') document.addEventListener('click', onClick);

  const pub = { renderCard, refresh, shown, canHide, hide, showHidden, hiddenLineHtml, isHere, pathHere, whereLines, badgeHtml, recordFor, cardHtml, link, confirmEntry, unlink, scan,
    openSort, sortPreview, sortSheetHtml, applySort, applyRefusal, sortPictures, sortDoneLine, counted, _setState: (s) => { state = s; }, _setNote: (n) => { note = n; }, _setScanning: (s) => { scanning = s; } };
  global.KhaytLinkedUI = pub;
  if (typeof module !== 'undefined' && module.exports) module.exports = pub;
})(typeof globalThis !== 'undefined' ? globalThis : this);
