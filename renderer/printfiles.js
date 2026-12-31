'use strict';
/*
 * Print-File Library (3.1) — a standalone, order-independent catalogue of the maker's
 * STL / 3MF / gcode files, with a real preview thumbnail (embedded slicer thumbnail
 * for gcode/3MF, software-rendered for STL), an optional user photo, parsed metadata,
 * multicolour info, a "tested settings" note + slicer profile (the BedReady "design
 * library" idea), and one-click "open in slicer".
 *
 * Records live in the `printFiles` store collection; the model file + generated images
 * live under userData/print-files-vault/<id>/ (main-process handlers). Everything is
 * local — no network. Degrades gracefully in the web/LAN build (no window.hubAPI).
 */
(function (global) {
  const api = () => (typeof window !== 'undefined' && window.hubAPI) || null;
  const EXT_ICON_KHAYT = { stl: 'cube', obj: 'cube', '3mf': 'palette', gcode: 'doc', gco: 'doc' };
  /** What is worth handing to a slicer. The vault folder also holds thumb.jpg
   *  and sidecars, so "the first file in the directory" is not an answer. */
  const MODEL_EXT = /\.(stl|3mf|obj|gcode|gco)$/i;
  const EXT_ICON_NAME = { stl: 'cube', obj: 'cube', '3mf': 'colour', gcode: 'doc', gco: 'doc' };
  /* Bed Ready swaps in its bespoke drafting glyphs; KHAYT USED TO KEEP THE EMOJI,
   * and that is what a row of 🖨 🛠 🔎 🧊 🎨 🔄 🗑 was. renderer/icons.js has
   * said since it was written that a toolbar of emoji "breaks the rule twice:
   * the glyphs shout, and they render in whatever colour and metrics the OS
   * emoji font decides" — and it ends "never inline an emoji in markup that this
   * could cover". This markup was covered by nothing, because the fallback here
   * skipped straight past the shared set to the glyph.
   *
   * Order is deliberate: the flavour's own set first where there is one, then
   * the shared line icons, then the emoji — which now only shows up for a name
   * neither set draws. */
  const _BDR = (typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset.app === 'bedready');
  const _bi = (name, glyph, size) => {
    if (_BDR && window.BedReadyIcons) {
      return `<span class="pf-ico" aria-hidden="true">${window.BedReadyIcons.get(name, size || 15)}</span>`;
    }
    const svg = (typeof window !== 'undefined' && window.KhaytIcons)
      ? window.KhaytIcons.icon(name, size || 15) : '';
    if (svg) return `<span class="pf-ico" aria-hidden="true">${svg}</span>`;
    return glyph ? glyph + ' ' : '';
  };

  function fmtTime(mins) {
    if (mins == null || !isFinite(mins) || mins <= 0) return '';
    const h = Math.floor(mins / 60), m = Math.round(mins % 60);
    return h ? `${h}h ${m}m` : `${m}m`;
  }
  function fmtSize(bytes) {
    if (!bytes) return '';
    return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }
  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }
  // Downscale a data URL through a canvas so previews stay small in the synced store.
  function resizeDataUrl(dataUrl, maxDim, quality) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.round(img.width * ratio), h = Math.round(img.height * ratio);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        try { c.getContext('2d').drawImage(img, 0, 0, w, h); resolve(c.toDataURL('image/jpeg', quality || 0.82)); }
        catch (_) { resolve(dataUrl); }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  /* The library the grid is about: live models, or only the archived ones.
   * A model the Mac archived (archivedAt — by the shop, or because its vault
   * file was trashed) stays in the book but out of the grid, its counts and
   * its chips, as on the Mac (lib/library-archive.js). */
  /* …without the linked models deleted on this computer only (renderer/linked-folders-ui.js `shown`). */
  const mine = () => (global.KhaytLinkedUI ? global.KhaytLinkedUI.shown(printFiles) : (Array.isArray(printFiles) ? printFiles : []));
  const _LA = () => (typeof window !== 'undefined' && window.KhaytLibraryArchive) || null;
  function pool() {
    const all = mine();
    const la = _LA();
    return la ? la.pool(all, _archived) : all;
  }

  /* The search box matches FOLDED text, as the Mac's does (lib/search-text.js):
   * "احمد" finds "أحمد", "١٢" finds "12", a vowelled name is found unvowelled.
   * A model's folded text is kept until its words change, so a keystroke over
   * thousands of models does not fold them all again. */
  const _STX = () => (typeof window !== 'undefined' && window.KhaytSearchText) || null;
  const _hayMemo = new WeakMap();
  function hayOf(r) {
    const src = r.name + ' ' + (r.originalName || '') + ' ' + (r.tags || []).join(' ') + ' ' + (r.material || '');
    const hit = _hayMemo.get(r);
    if (hit && hit.src === src) return hit.folded;
    const ST = _STX();
    const folded = ST ? ST.fold(src) : src.toLowerCase();
    _hayMemo.set(r, { src, folded });
    return folded;
  }
  const foldQuery = (q) => { const s = (q || '').trim(); const ST = _STX(); return ST ? ST.fold(s) : s.toLowerCase(); };

  function filtered(query, countOnly) {
    const list = pool();
    const q = foldQuery(query);
    /* A focus (Library Health's Show, or Find Similar) is a list of ids in
     * THEIR order — the copies of one model stand together, the closest
     * match comes first — so it narrows too and keeps that order. */
    const focusOrder = _focus ? new Map(_focus.ids.map((id, i) => [id, i])) : null;
    let rows = focusOrder ? list.filter((r) => focusOrder.has(r.id)) : list;
    rows = q
      ? rows.filter((r) => hayOf(r).includes(q))
      : rows.slice();
    if (_tagFilter) rows = rows.filter((r) => (r.tags || []).some((tg) => tg.toLowerCase() === _tagFilter.toLowerCase()));
    /* Both axes narrow at once, deliberately: "the busts in the Saudi Kings"
     * is the question a library of hundreds is actually asked. */
    if (_folderFilter === UNFILED) rows = rows.filter((r) => !groupOf(r));
    else if (_folderFilter) rows = rows.filter((r) => groupOf(r).toLowerCase() === _folderFilter.toLowerCase());
    if (_catFilter === UNFILED) rows = rows.filter((r) => !categoryOf(r));
    else if (_catFilter) rows = rows.filter((r) => categoryOf(r).toLowerCase() === _catFilter.toLowerCase());
    const extras = extrasCtx('');
    if (extras) rows = rows.filter((r) => passesExtras(r, extras));
    if (countOnly) return rows; // a saved search's count: no order needed
    if (focusOrder) return rows.sort((a, b) => focusOrder.get(a.id) - focusOrder.get(b.id));
    return rows.sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  /**
   * Distinct groups or categories, with counts, and how many are in neither.
   *
   * Through lib/organise.js, which FOLDS THE SPELLINGS. This counted the exact
   * string, so a shop that had typed "Saudi Kings" once and "saudi kings" twice
   * saw two chips for one collection and each found part of it — the same drift
   * the tag work exists to stop, and worse here because a group is the thing you
   * reach for when you want the whole set.
   *
   * Sorted most-used first rather than alphabetically: with fifty groups the
   * ones a shop actually works in should not be below the fold.
   */
  /**
   * The chips for one axis, counted against everything EXCEPT that axis.
   *
   * These counted the whole library while the grid narrows on four axes at
   * once, so with Busts on, the group bar still offered "Saudi Kings 7" and
   * pressing it showed 2. A number on a button is a promise about what pressing
   * it gives you.
   *
   * Its OWN filter is excluded, or every chip but the active one would read 0
   * and the bar would collapse to a single choice the moment you used it. This
   * is what faceted search does everywhere: each facet counts against the
   * others.
   */
  function filedUnder(field) {
    const shared = _O();
    const read = field === 'category' ? categoryOf : groupOf;
    const pool = rowsExcept(field);
    const names = shared
      ? shared.counts(pool, field)
      : (() => {
          const m = new Map();
          for (const r of pool) { const v = read(r); if (v) m.set(v, (m.get(v) || 0) + 1); }
          return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        })();
    let unfiled = 0;
    for (const r of pool) if (!read(r)) unfiled++;
    return { names, unfiled, total: pool.length };
  }

  /** Everything the OTHER filters leave standing — the search box and the tag
   *  bar included, since both narrow the grid too. */
  function rowsExcept(field) {
    const list = pool();
    const q = foldQuery(_query);
    // Ranges, Fits and a built-in folder narrow every count (as on the Mac), each
    // but its own row: 'fits', 'ranges' (what the popover counts its unknowns over)
    // and 'smart' leave themselves out.
    const extras = extrasCtx(field);
    return list.filter((r) => {
      if (extras && !passesExtras(r, extras)) return false;
      if (q && !hayOf(r).includes(q)) return false;
      if (_tagFilter && !(r.tags || []).some((tg) => tg.toLowerCase() === _tagFilter.toLowerCase())) return false;
      if (field !== 'group') {
        if (_folderFilter === UNFILED) { if (groupOf(r)) return false; }
        else if (_folderFilter && groupOf(r).toLowerCase() !== _folderFilter.toLowerCase()) return false;
      }
      if (field !== 'category') {
        if (_catFilter === UNFILED) { if (categoryOf(r)) return false; }
        else if (_catFilter && categoryOf(r).toLowerCase() !== _catFilter.toLowerCase()) return false;
      }
      return true;
    });
  }

  /** Every tag the shop already uses, most-used first. The dialog offers these
   *  so a tag is REUSED rather than retyped — retyping is where "resin" and
   *  "Resin" come from. */
  function knownTags() {
    const shared = _T();
    if (shared) return shared.tagCounts(mine()).map(([label]) => label);
    return [...new Set((printFiles || []).flatMap((r) => (r.tags || []).map((x) => String(x).trim())).filter(Boolean))];
  }

  /**
   * Every group or category already in use, for the box to offer.
   *
   * Across the print files AND the catalogue, because a shop with "Saudi Kings"
   * on both screens has ONE collection. Offering only this screen's names is how
   * the same group gets typed twice and drifts.
   */
  function knownNames(field) {
    const shared = _O();
    const pool = (printFiles || []).concat(typeof products !== 'undefined' && Array.isArray(products) ? products : []);
    if (shared) return shared.known(pool, field);
    const read = field === 'category' ? categoryOf : groupOf;
    return [...new Set(pool.map(read).filter(Boolean))].sort();
  }

  const nameOptions = (field) =>
    knownNames(field).map((f) => `<option value="${escapeHtml(f)}"></option>`).join('');

  /**
   * A row of chips for one axis. Absent entirely when nothing is filed under it,
   * because an empty filter bar is a control that teaches the shop nothing.
   */
  function fileBarHtml(field) {
    const { names, unfiled, total } = filedUnder(field);
    if (!names.length) return '';
    const isCat = field === 'category';
    const act = isCat ? 'pf-cat' : 'pf-folder';
    const attr = isCat ? 'data-cat' : 'data-folder';
    const active = isCat ? _catFilter : _folderFilter;
    // A group chip wears its group's picture (C2); a category chip, All and Unfiled do not.
    const pictured = !isCat && !!_GC();
    const index = pictured ? groupIndex(names.map(([f]) => f)) : null;
    const covers = pictured ? _GC().covers(_settingsNow()) : null;
    const chip = (val, label, n, on) =>
      `<button type="button" class="pf-folderchip ${on ? 'on' : ''}${pictured && val && val !== UNFILED ? ' pf-folderchip-pic' : ''}" data-act="${act}"`
      + (val === UNFILED ? ' data-unfiled="1"' : ` ${attr}="${escapeHtml(val)}"`)
      + `>${pictured && val && val !== UNFILED ? groupPictureHtml(val, 'chip', index, covers) : ''}`
      + `${escapeHtml(label)}${n != null ? ` <span class="pf-tagchip-n">${n}</span>` : ''}</button>`;
    let html = chip('', t(isCat ? 'plib.all_cats' : 'plib.all_files') || 'All', total, !active);
    html += names.map(([f, n]) => chip(f, f, n, active && active.toLowerCase() === f.toLowerCase())).join('');
    if (unfiled) html += chip(UNFILED, t(isCat ? 'plib.uncategorised' : 'plib.unfiled') || 'Unfiled', unfiled, active === UNFILED);
    const label = t(isCat ? 'plib.filter_cats' : 'plib.filter_folders') || 'Filter';
    return `<div class="pf-folderbar" role="group" aria-label="${escapeHtml(label)}">${html}</div>`;
  }

  /* Distinct tags across all files, most-used first, for the filter bar.
   *
   * Through lib/tags.js, which folds the spellings. This keyed on the exact
   * string, so a shop that had typed "resin" and "Resin" saw TWO chips for one
   * idea and each found only its own share of the files — the drift the tag
   * work exists to stop. The chip now says the spelling used most and its count
   * is the real one. */
  const _T = () => (typeof window !== 'undefined' && window.KhaytTags) || null;
  /** lib/print-file-parts.js — a print may be several files (Spiderman is a
   *  head, two arms and a torso). Falls back to reading the record the old way
   *  so a build that has not loaded the module still shows the primary file. */
  const _P = () => (typeof window !== 'undefined' && window.KhaytPrintParts) || null;
  /** lib/organise.js — GROUPS (a set that belongs together: the Saudi Kings)
   *  and CATEGORIES (what a thing is: busts, functional parts). One vocabulary
   *  shared with the catalogue, and one spelling per name. `group` is the field
   *  that used to be called `folder`; nothing is migrated, both are written. */
  const _O = () => (typeof window !== 'undefined' && window.KhaytOrganise) || null;
  const groupOf = (rec) => (_O() ? _O().groupOf(rec) : String((rec && (rec.group || rec.folder)) || '').trim());
  const categoryOf = (rec) => (_O() ? _O().categoryOf(rec) : String((rec && rec.category) || '').trim());
  /** How many files a print has when its figures are the first one's alone (lib/part-from-print-file.js); else 0. */
  const severalFiles = (rec) => { const F = typeof window !== 'undefined' && window.KhaytPartFromPrintFile; return F ? F.severalFiles(rec) : 0; };
  const partsOf = (rec) => (_P() ? _P().partsOf(rec) : (rec && rec.sourceFile ? [rec.sourceFile] : []));
  /** lib/print-versions.js — big and small, coloured and plain: alternatives
   *  printed INSTEAD OF each other, each with its own time and weight. */
  const _V = () => (typeof window !== 'undefined' && window.KhaytPrintVersions) || null;
  function allTags() {
    const shared = _T();
    if (shared) return shared.tagCounts(pool());
    const counts = new Map();
    for (const r of pool()) for (const tg of (r.tags || [])) {
      const key = String(tg).trim();
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  /** "Archived N", only while the Mac has archived something. Pressed, the
   *  grid shows only the archived models, as the Mac's Archived filter does. */
  function archivedBarHtml() {
    const la = _LA();
    const n = la ? la.archivedCount(mine()) : 0;
    if (!n) return '';
    return `<div class="pf-folderbar" role="group" aria-label="${escapeHtml(t('plib.archived') || 'Archived')}">`
      + `<button type="button" class="pf-folderchip ${_archived ? 'on' : ''}" data-act="pf-archived" aria-pressed="${_archived}" title="${escapeHtml(t('plib.archived_hint') || '')}">`
      + `${escapeHtml(t('plib.archived') || 'Archived')} <span class="pf-tagchip-n">${n}</span></button></div>`;
  }

  function tagBarHtml() {
    const tags = allTags();
    if (!tags.length) return '';
    const chips = tags.map(([tg, n]) =>
      `<button type="button" class="pf-tagchip ${_tagFilter && _tagFilter.toLowerCase() === tg.toLowerCase() ? 'on' : ''}" data-act="pf-tag" data-tag="${escapeHtml(tg)}">${escapeHtml(tg)} <span class="pf-tagchip-n">${n}</span></button>`).join('');
    const clear = _tagFilter ? `<button type="button" class="pf-tagchip pf-tagclear" data-act="pf-tag-clear">✕ ${escapeHtml(t('plib.tag_clear') || 'Clear')}</button>` : '';
    return `<div class="pf-tagbar" role="group" aria-label="${escapeHtml(t('plib.filter_tags') || 'Filter by tag')}">${chips}${clear}</div>`;
  }

  /* Is there a cloud to sync to? Same test Settings uses. A sync button with
   * nowhere to send anything is worse than no button — it looks broken. */
  /**
   * Push the library to the cloud now.
   *
   * Sync already runs on a schedule; this is for the moment a shop has just
   * added files and wants them somewhere safe before closing the laptop —
   * asked for as "why do I need to sync by going to settings?". It says what
   * happened either way, because a silent button is indistinguishable from a
   * broken one.
   */
  async function syncLibraryNow() {
    const cs = _cloudSync();
    if (!cs) return;
    try {
      await cs.syncNow();
      toast(t('plib.synced') || 'Library synced to Khayt Cloud.', 'success');
    } catch (e) {
      console.error('library sync failed', e);
      toast((t('plib.sync_failed') || 'Could not sync') + (e && e.message ? ` — ${e.message}` : ''), 'error', 6000);
    }
  }

  /* An accessor, never a bare global. Bed Ready shares this screen and does not
   * ship cloud sync, so reading the name directly is a ReferenceError waiting
   * for whoever opens the library there — the same rule the rest of this file
   * already follows for its optional modules. */
  function _cloudSync() {
    return (typeof globalThis !== 'undefined' && globalThis.KhaytCloudSync) || null;
  }
  function _cloudOn() {
    const c = (typeof settings !== 'undefined' && settings && settings.cloud) || {};
    return !!(c.enabled && c.url && c.shopId && _cloudSync());
  }

  /* Pictures fetched from the vault, kept for the life of the window.
   *
   * Bounded, because the point of moving them out of the store was to stop
   * holding every picture in the library at once: a thousand thumbnails is
   * 14 MB whether it is the store holding them or this Map. Oldest out first —
   * a shop scrolls a library, it does not revisit at random. */
  const _thumbCache = new Map();
  /* Big enough to hold what is on screen, always.
   *
   * A fixed 300 was fine while the grid drew one screenful; with paging, a shop
   * who has grown the page to 600 has 600 cards wanting a picture against a
   * 300-entry cache, so EVERY repaint refetched the whole page from disk and the
   * arriving batch evicted the front of itself. Starring one file cost 300 disk
   * reads — the exact per-press cost paging exists to remove.
   *
   * It follows the page instead: a headroom of one page over what is painted, so
   * the entries evicted are ones that scrolled away. Each entry is a ~13 KB data
   * URL, so 1,000 is about 13 MB — the ceiling is there to stop a very long
   * session, not to ration a screen. */
  let THUMB_CACHE_MAX = 300;
  const THUMB_CACHE_CEILING = 1000;
  function growThumbCache(painted) {
    THUMB_CACHE_MAX = Math.min(THUMB_CACHE_CEILING, Math.max(300, painted + PAGE));
  }
  function cacheThumb(id, src) {
    if (_thumbCache.has(id)) _thumbCache.delete(id);
    _thumbCache.set(id, src);
    while (_thumbCache.size > THUMB_CACHE_MAX) _thumbCache.delete(_thumbCache.keys().next().value);
  }

  /** Fetch the pictures for the rows just drawn, in ONE call, and fill them in
   *  where they belong — patching the <img> rather than re-rendering, so the
   *  grid is not rebuilt for something as small as a picture arriving. */
  async function warmThumbs(rows) {
    const hub = api();
    if (!hub || !hub.printLibLoadThumbs) return;
    /* The gallery draws <figure class="pf-shot"> from `userPhoto`, not cards
     * from `thumbFile`. Warming there read up to a page of previews off disk,
     * found no `.pf-card` to patch, threw them away — and evicted the library's
     * cache entries on the way out. */
    if (_view === 'gallery') return;
    const wanted = (rows || [])
      .filter((r) => r && r.thumbFile && !r.thumb && !_thumbCache.has(r.id) && !_thumbUnavailable.has(r.id))
      .map((r) => ({ id: r.id, file: r.thumbFile }));
    if (!wanted.length) return;
    let got = null;
    try { got = await hub.printLibLoadThumbs(wanted); } catch (_) { return; }
    for (const [id, src] of Object.entries(got || {})) {
      cacheThumb(id, src);
      const img = document.querySelector(`.pf-card[data-id="${CSS.escape(id)}"] .pf-thumb`);
      if (img && img.tagName === 'IMG') img.src = safeImageSrc(src);
    }
    /* A preview the record names and the disk does not have. Previews live
     * beside the model now, not in the book, so a backup restored onto another
     * computer — or after a wipe — brings back records whose pictures stayed
     * behind, and each card sat on an empty <img> forever. The picture was only
     * ever made FROM the model file, so where the model is here it is made
     * again; where it is not, the card says so instead of showing a blank. */
    for (const w of wanted) {
      if (got && Object.prototype.hasOwnProperty.call(got, w.id)) continue;
      const rec = (printFiles || []).find((r) => r && r.id === w.id);
      if (rec && rec.thumbFile === w.file) rebuildThumb(rec);
    }
  }

  const _thumbRebuilding = new Set();
  /* Previews that could neither be read nor made again THIS session. The card
   * shows its icon, but the record keeps its thumbFile: a library folder or NAS
   * that is offline for a moment reads exactly like a lost preview, and
   * forgetting the name for good would orphan a thumb.jpg that comes back with
   * the share. Only a preview actually made again replaces it in the book. */
  const _thumbUnavailable = new Set();
  async function rebuildThumb(rec) {
    if (!rec || _thumbRebuilding.has(rec.id)) return;
    _thumbRebuilding.add(rec.id);
    try {
      const hub = api(); if (!hub) return;
      let made = false;
      const ext = String((rec.sourceFile && rec.sourceFile.ext) || '').toLowerCase();
      const full = rec.sourceFile ? await resolveModelPath(rec) : null;
      if (full) {
        if ((ext === 'gcode' || ext === 'gco' || ext === '3mf') && hub.extractThumbnail) {
          const th = await hub.extractThumbnail(full);
          if (th && th.pngBase64) made = await setThumb(rec, await resizeDataUrl('data:image/png;base64,' + th.pngBase64, 280, 0.82), 'embedded');
        } else if (ext === 'stl' && hub.printLibReadBytes && typeof KhaytStl !== 'undefined' && typeof KhaytStlThumb !== 'undefined') {
          const rb = await hub.printLibReadBytes(full);
          if (rb && rb.ok && rb.b64) {
            const g = KhaytStl.parseStl(base64ToArrayBuffer(rb.b64), { keepTriangles: true });
            if (g.triangles && g.triangles.length) {
              const r = KhaytStlThumb.renderStlThumbnail(g.triangles, { size: 300 });
              if (r.ok && r.dataUrl) made = await setThumb(rec, r.dataUrl, 'render');
            }
          }
        }
      }
      // Where the picture lives is this computer's business, not an edit to the
      // print, so updatedAt is left alone and nothing re-syncs over it.
      if (made) { _thumbUnavailable.delete(rec.id); saveAll(); }
      else _thumbUnavailable.add(rec.id);
      renderPrintFiles();
    } catch (_) { /* a card with the icon is fine; a thrown handler is not */ }
    finally { _thumbRebuilding.delete(rec.id); }
  }

  function thumbHtml(rec) {
    const src = rec.thumb || rec.userPhoto || _thumbCache.get(rec.id) || null;
    if (src) return `<img class="pf-thumb" src="${safeImageSrc(src)}" alt="" loading="lazy">`;
    /* Known to have a picture, just not fetched yet. An empty <img> holds the
     * card's shape so the grid does not jump when it arrives — a reflow of a
     * thousand cards is the thing this change is trying not to do. */
    if (rec.thumbFile && !_thumbUnavailable.has(rec.id)) return `<img class="pf-thumb" src="" alt="" loading="lazy">`;
    const ext = rec.sourceFile?.ext;
    const ico = (_BDR && window.BedReadyIcons)
      ? window.BedReadyIcons.get(EXT_ICON_NAME[ext] || 'cube', 44)
      : _bi(EXT_ICON_KHAYT[ext] || 'box', '', 44);
    /* Say WHY there is no picture.
     *
     * Khayt never renders a model to make one: it lifts the preview the slicer
     * already embedded (a PNG block in gcode, Metadata/*.png in a 3MF), and
     * renders STL separately. So a card with no preview means one of two quite
     * different things, and a bare box says neither — reported as "why in
     * printfile every file has a box as an image, isn't it supposed to load the
     * 3D file?"
     *
     * `sourceFile: null` is a record with no file on this computer at all —
     * every one built by importing a printer's job history, which carries names,
     * times and weights and no geometry. There is nothing to preview and never
     * was. The other case is a real file whose slicer embedded no thumbnail. */
    const why = rec.sourceFile
      ? (t('plib.no_preview') || 'This file has no preview embedded by the slicer.')
      : (t('plib.no_file') || 'No file on this computer — this record came from the printer\'s own history, so there is nothing to preview.');
    return `<div class="pf-thumb pf-thumb-icon" title="${escapeHtml(why)}">${ico}</div>`;
  }

  /* ── GROUP PICTURES (D7 step 2, C2; Figma 390:271–390:432) ──────────────────────────────────────
   *
   * A group chip, and the header of an open group, wear the group's picture by the Mac's rule
   * (lib/group-cover.js pick): the one chosen on the Mac (settings.libraryGroups[path].cover), else
   * the first of its models with a picture, in the library's order, else the plain mark. A chosen
   * picture FILE is read off this computer only (main: hub:printlib-group-pictures); one that is not
   * here is borrowed over, and nothing is ever downloaded for it. Pictures arrive after the bar is
   * drawn and are patched into it, as the cards' are. */
  const _GC = () => (typeof window !== 'undefined' && window.KhaytGroupCover) || null;
  const _groupPics = new Map();      // 'group-pictures/<leaf>' → data URL, or null: not on this computer
  const _groupThumbMissing = new Set(); // a model whose preview could not be read for a group's picture
  const _settingsNow = () => (typeof settings !== 'undefined' && settings) || {};

  function recHasPicture(r) {
    return !!(r && (r.thumb || r.userPhoto || _thumbCache.has(r.id)
      || (r.thumbFile && !_thumbUnavailable.has(r.id) && !_groupThumbMissing.has(r.id))));
  }
  const recPictureSrc = (r) => (r && (r.thumb || r.userPhoto || _thumbCache.get(r.id))) || null;

  /**
   * Each named group's models, in the library's order, walked once (each model counts towards every
   * level of its group path, as on the Mac). → { members: Map(name → [{ id, group, picture }]), byId }
   */
  function groupIndex(names) {
    const G = _GC();
    const want = new Map();
    for (const n of names) want.set(String(n).normalize('NFC'), n);
    const members = new Map();
    const byId = new Map();
    if (!G || !want.size) return { members, byId };
    for (const r of pool()) {
      const g = groupOf(r);
      if (!g) continue;
      const parts = g.normalize('NFC').split('/');
      let at = '';
      for (let i = 0; i < parts.length; i++) {
        at = i ? at + '/' + parts[i] : parts[i];
        const name = want.get(at);
        if (name === undefined) continue;
        if (!members.has(name)) members.set(name, []);
        members.get(name).push({ id: r.id, group: g, picture: recHasPicture(r) });
        byId.set(r.id, r);
      }
    }
    return { members, byId };
  }

  /** What a group wears now: { pick, src } (src null while a picture is on its way, or for none). */
  function groupPictureOf(name, index, covers) {
    const G = _GC();
    if (!G) return null;
    const cover = covers[String(name).normalize('NFC')] || null;
    const pick = G.pick(name, cover, index.members.get(name) || [], (rel) => !!_groupPics.get(rel));
    let src = null;
    if (pick.kind === 'image') src = _groupPics.get(pick.rel) || null;
    else if (pick.kind === 'model' || pick.kind === 'borrowed') src = recPictureSrc(index.byId.get(pick.id));
    return { pick, src };
  }

  /** The picture's box: an image, the plain mark (drawn by CSS), or an empty box of the same size while it loads. */
  function groupPictureHtml(name, size, index, covers) {
    const got = groupPictureOf(name, index, covers);
    if (!got) return '';
    const inner = got.src ? `<img src="${safeImageSrc(got.src)}" alt="">` : '';
    return `<span class="pf-gpic pf-gpic-${size}${got.pick.kind === 'none' ? ' pf-gpic-none' : ''}" data-gpath="${escapeHtml(name)}" aria-hidden="true">${inner}</span>`;
  }

  function hideGroupPicMenus() {
    for (const id of ['pfGroupPicModels', 'pfGroupPicMenu']) {
      try { const m = document.getElementById(id); if (m && m.matches(':popover-open')) m.hidePopover(); } catch (_) { /* no popover support */ }
    }
  }

  /** A count in the language's plural form (`key_one`, `_two`, … else `key`), as kanban.js does. */
  function countedWords(key, n) {
    let form = 'other';
    try {
      const tag = typeof localeTag === 'function' ? localeTag() : ((typeof i18n !== 'undefined' && i18n && i18n.current) || 'en');
      form = new Intl.PluralRules(tag).select(n);
    } catch (_) { /* the plain key */ }
    const k = key + '_' + form;
    const v = t(k, { n: String(n) });
    return v && v !== k ? v : t(key, { n: String(n) });
  }

  /** The open group's header, above its files: its picture, name, count and kind (the Mac's words). */
  function groupHeadHtml() {
    if (!_GC() || !_folderFilter || _folderFilter === UNFILED) return '';
    const name = _folderFilter;
    const n = pool().filter((r) => groupOf(r).toLowerCase() === name.toLowerCase()).length;
    if (!n) return '';
    const index = groupIndex([name]);
    const covers = _GC().covers(_settingsNow());
    const kind = _GC().kindOf(_settingsNow(), name) === 'collection' ? 'plib.group_kind_collection' : 'plib.group_kind_parts';
    return `<div class="pf-group-head">${groupPictureHtml(name, 'head', index, covers)}`
      + `<div class="pf-group-head-text"><div class="pf-group-head-name"><bdi>${escapeHtml(name)}</bdi></div>`
      + `<div class="pf-group-head-sub">${escapeHtml(countedWords('plib.group_models', n))} · ${escapeHtml(t(kind))}</div></div>`
      + groupPictureMenuHtml(name, covers) + `</div>`;
  }

  /* ── SETTING ONE (C2b; Figma 390:317 / 390:404) ────────────────────────────────────────────────
   *
   * The Mac's three items, in its words: Set Group Picture… (a picture file from this computer),
   * Use a Model's Picture (one of the group's models that has one, by title), Remove Group Picture
   * (back to the borrowed one). Written through lib/group-cover.js setCover, the Mac's round trip.
   * Nothing is deleted: a replaced picture stays in group-pictures/ (Dev Hub for Turki, Dec 20). */
  const mayEditGroups = () => !(typeof operatorCan === 'function') || operatorCan('inventory', 'edit');

  /** The group's models that can lend their picture, for the submenu. */
  function groupPictureCandidates(name) {
    const G = _GC();
    if (!G) return [];
    const models = pool().map((r) => ({ id: r.id, title: r.name || r.originalName || '', group: groupOf(r), picture: recHasPicture(r) }));
    return G.candidates(name, models, 20);
  }

  function groupPictureMenuHtml(name, covers) {
    const G = _GC();
    if (!G) return '';
    const can = mayEditGroups();
    const cover = covers[String(name).normalize('NFC')] || null;
    const models = groupPictureCandidates(name);
    const item = (act, label, on, extra) => `<button type="button" class="pf-sf-item" role="menuitem" data-act="${act}"${on ? '' : ' disabled'}${extra || ''}>${escapeHtml(label)}</button>`;
    return `<button type="button" class="btn ghost small pf-gp-btn" popovertarget="pfGroupPicMenu" aria-haspopup="menu">${escapeHtml(t('plib.group_picture'))} ▾</button>`
      + `<div id="pfGroupPicMenu" class="pf-ranges-pop pf-sf-menu pf-gp-menu" popover="auto" role="menu">`
      + item('pf-gp-set', t('plib.group_picture_set'), can)
      + item('pf-gp-models', t('plib.group_picture_use_model'), can && models.length > 0, ' popovertarget="pfGroupPicModels" aria-haspopup="menu"')
      + item('pf-gp-remove', t('plib.group_picture_remove'), can && !!cover)
      + `</div>`
      + `<div id="pfGroupPicModels" class="pf-ranges-pop pf-sf-menu pf-gp-menu" popover="auto" role="menu">`
      + models.map((m) => {
        const r = (printFiles || []).find((x) => x && x.id === m.id);
        const src = recPictureSrc(r);
        const on = !!(cover && cover.model === m.id);
        return `<button type="button" class="pf-sf-item pf-gp-model" role="menuitemradio" aria-checked="${on}" data-act="pf-gp-model" data-id="${escapeHtml(m.id)}">`
          + `<span class="pf-gp-tick" aria-hidden="true">${on ? _bi('check', '', 12) : ''}</span>`
          + `<span class="pf-gpic pf-gpic-row" aria-hidden="true">${src ? `<img src="${safeImageSrc(src)}" alt="">` : ''}</span>`
          + `<bdi>${escapeHtml(m.title)}</bdi></button>`;
      }).join('')
      + `</div>`;
  }

  /** Write one group's cover into settings (the Mac's setCover), save, and draw it. */
  function applyGroupCover(name, cover) {
    const G = _GC();
    if (!G || typeof settings === 'undefined' || !settings) return false;
    const r = G.setCover({ settings, printFiles }, name, cover);
    if (!r.changed) return false;
    if (Object.prototype.hasOwnProperty.call(r.settings, G.KEY)) settings[G.KEY] = r.settings[G.KEY];
    if (typeof saveAll === 'function') saveAll();
    renderPrintFiles();
    return true;
  }

  /** The Mac's limits for a picked file: 8 MB to read; written at most 600 px, JPEG 0.85, onto white. */
  const GP_MAX_SOURCE = 8 * 1024 * 1024;
  const GP_MAX_SIDE = 600;

  /** A picked file as an upright JPEG on white, at most 600 px. → Uint8Array, or null when it is not a picture. */
  const groupPictureJpeg = (file) => pictureJpeg(file, GP_MAX_SIDE, 0.85);

  /**
   * A picture (a File or Blob) as an upright JPEG on white, its longest side at most `maxSide`, at
   * `quality`. The Mac's two: a group picture 600 px at 0.85 (GroupPictures), a model's photo 480 px
   * at 0.82 (LibraryPhoto). → Uint8Array, or null when it is not a picture.
   */
  async function pictureJpeg(file, maxSide, quality) {
    let bmp = null;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) { return null; }
    try {
      const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, w, h);
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, 0, 0, w, h);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', quality));
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    } catch (_) { return null; } finally { try { bmp.close(); } catch (_) { /* gone */ } }
  }

  /** Set Group Picture…: pick a file, make it, have main write it, then name it in settings. */
  function chooseGroupPicture(name) {
    const hub = api();
    if (!hub || !hub.printLibGroupPictureWrite || !mayEditGroups()) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (file.size > GP_MAX_SOURCE) {
        toast(t('plib.group_picture_too_big', { n: String(Math.floor(file.size / 1048576)) }), 'error', 6000);
        return;
      }
      const bytes = await groupPictureJpeg(file);
      if (!bytes) { toast(t('plib.group_picture_unreadable'), 'error', 6000); return; }
      let r = null;
      try { r = await hub.printLibGroupPictureWrite({ path: name, bytes }); } catch (_) { r = null; }
      if (!r || r.ok !== true || typeof r.rel !== 'string') {
        toast(t(r && r.reason === 'not-an-image' ? 'plib.group_picture_unreadable' : 'plib.group_picture_failed'), 'error', 6000);
        return;
      }
      _groupPics.delete(r.rel);                       // read back from the library, as every picture is
      applyGroupCover(name, { image: r.rel });
    }, { once: true });
    input.click();
  }

  /**
   * After the list is drawn: fetch what the group boxes on screen are waiting for (the chosen picture
   * files, and the previews of the models they borrow from), then patch the boxes. A few rounds at
   * most: a borrowed preview that cannot be read moves the group on to its next model.
   */
  async function warmGroupPictures(round = 0) {
    const hub = api();
    const G = _GC();
    if (!G || !hub || round > 3) return;
    const boxes = [...document.querySelectorAll('#pfList .pf-gpic[data-gpath]')];
    if (!boxes.length) return;
    const names = [...new Set(boxes.map((b) => b.getAttribute('data-gpath')))];
    const covers = G.covers(_settingsNow());
    const rels = [];
    for (const name of names) {
      const c = covers[name.normalize('NFC')];
      if (c && c.image && !_groupPics.has(c.image)) rels.push(c.image);
    }
    let changed = false;
    if (rels.length && hub.printLibGroupPictures) {
      let got = null;
      try { got = await hub.printLibGroupPictures(rels); } catch (_) { got = null; }
      for (const rel of rels) _groupPics.set(rel, (got && typeof got[rel] === 'string') ? got[rel] : null);
      changed = true;
    }
    const index = groupIndex(names);
    const wanted = [];
    for (const name of names) {
      const p = groupPictureOf(name, index, covers);
      if (!p || p.src || (p.pick.kind !== 'model' && p.pick.kind !== 'borrowed')) continue;
      const r = index.byId.get(p.pick.id);
      if (r && r.thumbFile) wanted.push({ id: r.id, file: r.thumbFile });
    }
    if (wanted.length && hub.printLibLoadThumbs) {
      let got = null;
      try { got = await hub.printLibLoadThumbs(wanted); } catch (_) { got = null; }
      for (const w of wanted) {
        if (got && typeof got[w.id] === 'string') cacheThumb(w.id, got[w.id]);
        else _groupThumbMissing.add(w.id);
      }
      changed = true;
    }
    if (!changed) return;
    patchGroupPictures();
    if (wanted.length) warmGroupPictures(round + 1);
  }

  /** Redraw only the group boxes, from what is known now. */
  function patchGroupPictures() {
    const G = _GC();
    if (!G) return;
    const boxes = [...document.querySelectorAll('#pfList .pf-gpic[data-gpath]')];
    if (!boxes.length) return;
    const names = [...new Set(boxes.map((b) => b.getAttribute('data-gpath')))];
    const index = groupIndex(names);
    const covers = G.covers(_settingsNow());
    for (const b of boxes) {
      const got = groupPictureOf(b.getAttribute('data-gpath'), index, covers);
      if (!got) continue;
      b.classList.toggle('pf-gpic-none', got.pick.kind === 'none');
      if (!got.src) { b.replaceChildren(); continue; }
      const img = b.querySelector('img') || document.createElement('img');
      img.alt = '';
      img.src = safeImageSrc(got.src);
      if (!img.parentNode) b.replaceChildren(img);
    }
  }

  /** Whether a record's swap count is a slicer's, not a guess. A record written
   *  before `swapsKnown` counts when it was sliced, which a print time says. */
  function swapsKnown(rec) {
    if (rec.swapsKnown === true || rec.swapsKnown === false) return rec.swapsKnown;
    return !!(rec.parsed && +rec.parsed.printTimeMins > 0);
  }
  function colorDotsHtml(rec) {
    if (!Array.isArray(rec.colors) || !rec.colors.length) return '';
    const cols = rec.colors.slice(0, 8).map((c) => (severalFiles(rec) ? { ...c, grams: null } : c));
    // Bed Ready shows colours as CAD layer-index chips (real filament colour + index-coded hairline
    // + a mono L-number) instead of a rainbow of dots — the Cyanotype Draft "layer index" device.
    const dots = _BDR
      ? cols.map((c, i) => `<span class="pf-lchip" title="${escapeHtml(c.label || c.hex)}${c.grams ? ' · ' + c.grams + ' g' : ''}"><span class="pf-lchip-sw" style="background:${escapeHtml(c.hex)};border-color:var(--l${(i % 6) + 1})"></span><span class="pf-lchip-n">L${i + 1}</span></span>`).join('')
      : cols.map((c) => `<span class="pf-dot" title="${escapeHtml(c.label || c.hex)}${c.grams ? ' · ' + c.grams + ' g' : ''}" style="background:${escapeHtml(c.hex)}"></span>`).join('');
    // What the dots and the number MEAN, on hover and to a screen reader: new
    // shops read the swap number as a colour count (Turki, Nov 2026). The same
    // three sentences as the Mac card's.
    const known = swapsKnown(rec);
    const colourTip = t('plib.colours_tip', { n: rec.colors.length });
    const swapTip = known && rec.swapCount > 0 ? t('plib.swaps_tip', { n: rec.swapCount }) : '';
    const tip = colourTip + (known ? '' : ' ' + t('plib.swaps_unknown'));
    const swap = swapTip ? `<span class="pf-chip" title="${escapeHtml(swapTip)}">↔ ${rec.swapCount} ${escapeHtml(t('plib.swaps') || 'swaps')}</span>` : '';
    return `<div class="pf-colors" role="group" aria-label="${escapeHtml(tip + (swapTip ? ' ' + swapTip : ''))}"><span class="pf-colors-dots" title="${escapeHtml(tip)}">${dots}</span>${swap}</div>`;
  }

  /** What a parse says, as a record keeps it: the totals, and for a project of
   *  two or more plates each plate's own time and grams (#1742). */
  const PLATE_SCAN = 1;   // bump to re-read every 3MF once more
  function platesParsed(p) {
    const out = { printTimeMins: p.printTimeMins, filamentGrams: p.filamentGrams, filamentType: p.filamentType, slicer: p.slicer, plateScan: PLATE_SCAN };
    out.plates = Array.isArray(p.plates) && p.plates.length >= 2 ? p.plates : undefined;
    out.filaments = Array.isArray(p.filaments) && p.filaments.length ? p.filaments : undefined;
    return out;
  }

  /** "3 plates", opened to each plate's name, time and grams. */
  function platesHtml(rec) {
    const plates = rec.parsed && Array.isArray(rec.parsed.plates) ? rec.parsed.plates : [];
    if (plates.length < 2 || severalFiles(rec)) return '';
    const rows = plates.map((pl, i) => {
      const label = (t('plib.plate', { n: String(pl.index || i + 1) }) || `Plate ${pl.index || i + 1}`) + (pl.name ? ' · ' + pl.name : '');
      const bits = [fmtTime(pl.printTimeMins), pl.filamentGrams ? Math.round(pl.filamentGrams * 10) / 10 + ' g' : '', pl.filamentType || ''].filter(Boolean).join(' · ');
      return `<div class="pf-plate-row"><span>${escapeHtml(label)}</span><span class="pf-plate-figs">${escapeHtml(bits)}</span></div>`;
    }).join('');
    return `<details class="pf-plates"><summary>${escapeHtml(t('plib.plates_n', { n: String(plates.length) }) || `${plates.length} plates`)}</summary>${rows}</details>`;
  }

  /**
   * Re-read every 3MF imported before the plate readers learned to add plates
   * up (#1742): such a file's time and grams were the first plate's alone.
   * Once per session, one file at a time, after the library is on screen, and
   * marked so it is never read twice.
   */
  let _plateRescanDone = false;
  async function rescanOldPlates() {
    if (_plateRescanDone) return;
    _plateRescanDone = true;
    const hub = api(); if (!hub || !hub.parsePrintFile || !hub.printLibList) return;
    const stale = (printFiles || []).filter((r) => r && /^3mf$/i.test(String(r.sourceFile && r.sourceFile.ext || ''))
      && !(r.parsed && r.parsed.plateScan >= PLATE_SCAN));
    let changed = 0;
    for (const rec of stale) {
      try {
        const fullPath = await resolveModelPath(rec);
        if (!fullPath) continue;
        const p = await hub.parsePrintFile(fullPath);
        if (!p || p.ok === false) continue;
        rec.parsed = Object.assign({}, rec.parsed, platesParsed(p));
        changed++;
      } catch (_) { /* one unreadable file does not stop the rest */ }
    }
    if (changed) { saveAll(); renderPrintFiles(); }
  }

  const _RG = () => (typeof window !== 'undefined' && window.KhaytLibraryRanges) || null;
  const _FC = () => (typeof window !== 'undefined' && window.KhaytLibraryFitChips) || null;
  const _rangesNow = () => { if (!_ranges && _RG()) _ranges = _RG().empty(); return _ranges; };

  /** The 3D printers a model can go on — the health check's rule: FDM and resin,
   *  not retired. A laser or UV bed says nothing about a model. */
  function fitMachines() {
    return (typeof machines !== 'undefined' && Array.isArray(machines) ? machines : [])
      .filter((m) => m && m.id && !m.retiredAt && ['fdm', 'resin'].includes(String(m.kind || 'fdm').toLowerCase()));
  }

  /* ── Worked out once, not once per pass ──
   * A render asks the same questions many times: every facet row, the grid, the
   * selection prune, the bulk bar and each built-in's count run the filter again.
   * The Mac keeps these per change to the book (LibraryMemo, keyed on
   * bookRevision). Here:
   *   _pass()   a memo for ONE synchronous pass (a render and everything it
   *             calls), dropped at the next microtask, so the book cannot
   *             change under it: prices, print history, catalogue ids, and
   *             the printers with what is loaded on each.
   *   fitStates per model ACROSS renders, until the model's own fit inputs
   *             or the printers' change (compared by value, not by identity:
   *             the book is edited in place). */
  let _passMemo = null;
  function _pass() {
    if (!_passMemo) {
      _passMemo = {};
      const drop = () => { _passMemo = null; };
      if (typeof queueMicrotask === 'function') queueMicrotask(drop); else Promise.resolve().then(drop);
    }
    return _passMemo;
  }
  const _passed = (key, make) => { const m = _pass(); if (!(key in m)) m[key] = make(); return m[key]; };

  /** The 3D printers with what each has loaded, and one string that changes when any of it does. */
  function fitEnv() {
    return _passed('fitEnv', () => {
      const LC = (typeof KhaytLoadedColours !== 'undefined') ? KhaytLoadedColours : null;
      const cache = (typeof machineStatusCache !== 'undefined' && machineStatusCache) || {};
      const list = fitMachines().map((m) => ({
        id: m.id, name: m.name || '',
        bed: m.bed && typeof m.bed === 'object' ? KhaytPrinterCatalog.bedOf(m) : null,
        live: LC ? LC.normalizeLoaded((cache[m.id] || {}).loaded) : [],
      }));
      return { list, LC, sig: JSON.stringify(list.map((m) => [m.id, m.name, m.bed, m.live])) };
    });
  }
  /** What one model's fit is worked out from (lib/library-fit-chips state + lib/loaded-colours fit). */
  function fitInputs(rec) {
    const bb = rec.parsed && rec.parsed.bbox;
    const colours = Array.isArray(rec.colors) ? rec.colors.map((c) => (c && (c.hex || c.color)) || '').join(',') : '';
    return `${rec.geometryKey || ''}|${bb ? `${bb.x},${bb.y},${bb.z}` : ''}|${rec.material || ''}|${colours}`;
  }
  const _fitMemo = new WeakMap();

  /** One model on each printer: the Mac's ModelReadiness, bed and spools together. */
  function fitStates(rec) {
    const FC = _FC();
    if (!FC || !rec) return [];
    const env = fitEnv();
    const inputs = fitInputs(rec);
    const hit = _fitMemo.get(rec);
    if (hit && hit.env === env.sig && hit.inputs === inputs) return hit.states;
    const LH = _LH(); const LC = env.LC;
    const mesh = LH && LH.meshOf ? LH.meshOf(rec.geometryKey) : null;
    const bb = rec.parsed && rec.parsed.bbox;
    const bounds = mesh ? { x: mesh.x, y: mesh.y, z: mesh.z } : (bb && bb.x ? { x: bb.x, y: bb.y, z: bb.z } : null);
    const states = env.list.map((m) => {
      // Spools: only when the machine reports what is loaded AND the model lists its colours.
      let spoolsReady = null;
      if (LC && m.live.length) { const f = LC.fit(rec, m.live); if (f.known) spoolsReady = f.fits; }
      return { id: m.id, name: m.name, state: FC.state(bounds, m.bed, spoolsReady) };
    });
    _fitMemo.set(rec, { env: env.sig, inputs, states });
    return states;
  }

  /** The printer chips under a tile's facts (Figma 178:151): at most three, then "+N". */
  function fitChipsHtml(rec) {
    const FC = _FC();
    if (!FC) return '';
    const row = FC.leading(FC.row(fitStates(rec)), _fitsOn || null);
    if (row.tooBigEverywhere) return `<div class="pf-fit"><span class="pf-fit-chip big" title="${escapeHtml(t('plib.fit_too_big_says'))}">${escapeHtml(t('plib.fit_too_big'))}</span></div>`;
    if (!row.chips.length) return '';
    const { shown, more } = FC.visible(row, 3);
    // The hover names the whole machine and says what the chip means (the Mac's inspector words).
    const state = (c) => (c.tone === 'ready' ? (c.turned ? 'ready_turned' : 'ready') : c.tone === 'swap' ? 'needs_swap' : (c.turned ? 'fits_turned' : 'fits'));
    const tip = (c) => `${c.name}: ${t('plib.fit_state_' + state(c))}`;
    const all = row.chips.map(tip).join('\n');
    return `<div class="pf-fit">${shown.map((c) => `<span class="pf-fit-chip ${c.tone}" title="${escapeHtml(tip(c))}"><bdi>${escapeHtml(c.label)}</bdi>${c.turned ? ' <span aria-hidden="true">⟳</span>' : ''}</span>`).join('')}`
      + (more ? `<span class="pf-fit-chip fits" title="${escapeHtml(all)}">+${more}</span>` : '') + '</div>';
  }

  /** Does a model pass the Ranges and the Fits filter? */
  /**
   * What narrows beyond the bar's own axes — the ranges, Fits and a built-in
   * smart folder — worked out once per pass (null when none is on). `except`
   * leaves one out, so its own row counts against the others.
   */
  function extrasCtx(except) {
    const RG = _RG(); const SS = _SS();
    const ranges = except !== 'ranges' && !!(RG && RG.isActive(_rangesNow()));
    const fits = except !== 'fits' ? _fitsOn : '';
    const smart = except !== 'smart' && SS ? _smart : '';
    if (!ranges && !fits && !smart) return null;
    return {
      ranges, fits, smart,
      prices: ranges ? pricesNow() : null,
      today: ranges ? _todayStr() : '',
      hist: (ranges || smart === 'neverPrinted') ? printedMap() : null,
      cat: smart === 'inCatalogue' ? catalogueIds() : null,
    };
  }
  function passesExtras(rec, c) {
    const RG = _RG();
    if (c.ranges && !RG.matches(_rangesNow(), figuresFor(rec, c.prices, c.hist), c.today)) return false;
    if (c.fits) {
      const FC = _FC();
      const mine = fitStates(rec).find((f) => f.id === c.fits);
      if (!FC || !mine || !FC.shows(mine.state)) return false;
    }
    if (c.smart && !_SS().inBuiltIn(c.smart, smartFacts(rec, c.smart, c))) return false;
    return true;
  }
  /** Only the fact the open built-in asks about (fit states are the dear one). */
  function smartFacts(rec, flag, c) {
    if (flag === 'readyAnywhere') { const FC = _FC(); return { readyAnywhere: !!FC && fitStates(rec).some((f) => FC.canStart(f.state)) }; }
    if (flag === 'neverPrinted') return { printed: printedOf(rec, c.hist || printedMap()) > 0 };
    if (flag === 'noFigures') { const f = figuresFor(rec, null, null); return { hasFigures: !!f && (f.minutes != null || f.grams != null) }; }
    if (flag === 'inCatalogue') return { inCatalogue: (c.cat || catalogueIds()).has(rec.id) };
    return {};
  }
  /** Times printed as the Mac counts it: the larger of the record's counter and
   *  its finished jobs (lib/print-history.js, the Mac's LibraryFile.printCount). */
  const _PH = () => (typeof window !== 'undefined' && window.KhaytPrintHistory) || null;
  function printedMap() {
    return _passed('printed', () => {
      const PH = _PH();
      return PH ? PH.byFile(typeof printLog !== 'undefined' && Array.isArray(printLog) ? printLog : []) : {};
    });
  }
  function printedOf(rec, hist) {
    const PH = _PH();
    return PH ? PH.merge(rec, hist && hist[rec.id]).timesPrinted : (rec.timesPrinted || 0);
  }
  const catalogueIds = () => _passed('catalogue', () => (_SS() ? _SS().catalogueFileIds(typeof products !== 'undefined' ? products : []) : new Set()));
  function figuresFor(rec, prices, hist) {
    const RG = _RG();
    const dayOf = (v) => { const d = typeof v === 'number' ? new Date(v) : v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) && typeof localDateStr === 'function' ? localDateStr(d) : null; };
    const r = hist ? { ...rec, timesPrinted: printedOf(rec, hist) } : rec;
    return RG.figuresOf(r, { price: prices ? prices.get(rec.id) : null, dayOf });
  }
  /** The catalogue's price per model (the Mac's pricesByFile), once per render. */
  function pricesNow() { return _passed('prices', pricesNowUncached); }
  function pricesNowUncached() {
    const RG = _RG();
    const PP = (typeof window !== 'undefined' && window.KhaytProductPricing) || null;
    if (!RG || !PP || typeof PP.priceProduct !== 'function') return new Map();
    // The catalogue's own price rule (inventory.js productDefaultPricing), asked through the lib.
    const ctx = {
      inventory: typeof inventory !== 'undefined' ? inventory : [],
      settings: typeof settings !== 'undefined' ? settings : {},
      consumables: typeof consumables !== 'undefined' ? consumables : [],
    };
    return RG.pricesByFile(typeof products !== 'undefined' ? products : [], (p) => { const x = PP.priceProduct(p, ctx); return x && x.final; });
  }
  const _todayStr = () => (typeof localDateStr === 'function' ? localDateStr() : '');

  /** "Fits" row (one chip per printer, counted) and the Ranges button + popover. */
  // ── Smart folders and saved searches (parity item 8B, Figma 182:152) ──
  const _SS = () => (typeof window !== 'undefined' && window.KhaytLibrarySavedSearches) || null;
  const SF_ICON = { readyAnywhere: '✓', neverPrinted: '✦', noFigures: '?', inCatalogue: '🏷' };
  const SF_ICON_KHAYT = { readyAnywhere: 'check', neverPrinted: 'star', inCatalogue: 'tag' };
  /** A smart-folder mark: the shared line icon, or the typed one (Bed Ready, or no icon for it). */
  const sfIcon = (flag) => (!_BDR && SF_ICON_KHAYT[flag] && window.KhaytIcons && window.KhaytIcons.icon(SF_ICON_KHAYT[flag], 12))
    || escapeHtml(SF_ICON[flag] || '');
  const savedList = () => (_SS() ? _SS().all(typeof settings !== 'undefined' ? settings : {}) : []);
  /** The bar as a query's desktop half (lib queryOf's `bar`). The sidebar folder is not in a query, on either app. */
  function barNow() {
    const RG = _RG(); const r = _rangesNow();
    return {
      text: _query || '', tag: _tagFilter || '',
      category: _catFilter && _catFilter !== UNFILED ? _catFilter : '',
      uncategorised: _catFilter === UNFILED, unfiled: _folderFilter === UNFILED, archived: !!_archived,
      fitsOn: _fitsOn || '', ranges: RG && r && RG.isActive(r) ? RG.toJson(r) : null, smart: _smart || '',
    };
  }
  /** Put a query's desktop half on the bar — everything else off, as the Mac's openLibraryQuery. */
  function applyBar(bar) {
    const b = bar || {};
    _query = b.text || '';
    _tagFilter = b.tag || '';
    _catFilter = b.uncategorised ? UNFILED : (b.category || '');
    _folderFilter = b.unfiled ? UNFILED : '';
    _archived = !!b.archived;
    _fitsOn = b.fitsOn || '';
    _ranges = _RG() ? _RG().fromJson(b.ranges || null) : null;
    _smart = b.smart || '';
    _focus = null;
  }
  const _barState = () => ({ q: _query, tg: _tagFilter, cat: _catFilter, fo: _folderFilter, ar: _archived, fi: _fitsOn, rg: _ranges, sm: _smart, fc: _focus });
  const _barRestore = (x) => { _query = x.q; _tagFilter = x.tg; _catFilter = x.cat; _folderFilter = x.fo; _archived = x.ar; _fitsOn = x.fi; _ranges = x.rg; _smart = x.sm; _focus = x.fc; };
  /** How many a query would show, worked out with the grid's own filter. */
  function countFor(bar) {
    const was = _barState();
    try { applyBar(bar); return filtered(_query, true).length; } finally { _barRestore(was); }
  }
  /** Write the list back to the book: exactly the Mac's {id, name, query, createdAt}. */
  function writeSaved(list) {
    if (!list || typeof settings === 'undefined' || !settings) return false;
    settings[_SS().KEY] = _SS().encode(list);
    if (typeof saveAll === 'function') saveAll();
    return true;
  }
  const openSaved = () => (_openSearch ? savedList().find((x) => x.id === _openSearch) || null : null);
  /** The open search's query, if the bar has been changed since it was opened. */
  function openChanged() {
    const o = openSaved(); const SS = _SS();
    return !!(o && SS && !SS.sameQuery(SS.queryOf(barNow(), o.query), o.query));
  }
  function smartBarHtml() {
    const SS = _SS();
    if (!SS) return '';
    const list = savedList();
    const pool = rowsExcept('smart');
    const c = { hist: printedMap(), cat: catalogueIds() };
    const chip = (attrs, icon, label, n, on, extra = '') =>
      `<button type="button" class="pf-folderchip pf-sf-chip ${on ? 'on' : ''}${n === 0 ? ' pf-sf-zero' : ''}" ${attrs} aria-pressed="${on}">`
      + `<span class="pf-sf-ic" aria-hidden="true">${icon}</span><bdi>${escapeHtml(label)}</bdi>${n != null ? ` <span class="pf-tagchip-n">${n}</span>` : ''}${extra}</button>`;
    const builtIns = SS.BUILT_INS.map((b) => {
      const n = pool.filter((r) => SS.inBuiltIn(b.flag, smartFacts(r, b.flag, c))).length;
      return chip(`data-act="pf-smart" data-flag="${b.flag}" title="${escapeHtml(t('plib.sf_builtin_help'))}"`, sfIcon(b.flag), t(b.key), n, !_openSearch && _smart === b.flag);
    }).join('');
    const saved = list.map((x) => {
      const { bar } = SS.barOf(x.query);
      const on = _openSearch === x.id;
      return `<span class="pf-sf-saved${on ? ' on' : ''}">`
        + chip(`data-act="pf-ss-open" data-id="${escapeHtml(x.id)}"`, (!_BDR && window.KhaytIcons && window.KhaytIcons.icon('search', 12)) || '⏷', x.name, countFor(bar), on)
        + `<button type="button" class="pf-sf-more" data-act="pf-ss-menu" data-id="${escapeHtml(x.id)}" popovertarget="pfSearchMenu" aria-label="${escapeHtml(t('plib.sf_more', { name: x.name }))}" title="${escapeHtml(t('plib.sf_more', { name: x.name }))}">⋯</button></span>`;
    }).join('');
    const editing = _editSearch && list.find((x) => x.id === _editSearch);
    const update = editing && openChanged();
    const action = update
      ? `<button type="button" class="btn ghost small pf-sf-save" data-act="pf-ss-update" title="${escapeHtml(t('plib.sf_update_help', { name: editing.name }))}">${escapeHtml(t('plib.sf_update'))}</button>`
      : `<button type="button" class="btn ghost small pf-sf-save" data-act="pf-ss-save" popovertarget="pfSearchName" title="${escapeHtml(t('plib.sf_save_help'))}">${escapeHtml(t('plib.sf_save'))}</button>`;
    return `<div class="pf-folderbar pf-sfbar" role="group" aria-label="${escapeHtml(t('plib.sf_title'))}">`
      + `<span class="pf-fits-label">${escapeHtml(t('plib.sf_title'))}</span>${builtIns}`
      + (saved ? `<span class="pf-sf-sep" role="separator"></span>${saved}` : '')
      + `<span class="pf-fits-gap"></span>${action}</div>`
      + macOnlyNoteHtml() + searchPopoversHtml(list);
  }
  /** Figma 182:152 §4: a search saved on the Mac with filters this app does not have. */
  function macOnlyNoteHtml() {
    const o = openSaved(); const SS = _SS();
    if (!o || !SS) return '';
    const { macOnly, words } = SS.barOf(o.query);
    if (!macOnly.length) return '';
    const names = [...new Set(macOnly.map((k) => {
      // The Mac's search words (tag:dragon, printer:U1) are named as typed: "Search words (tag:dragon)".
      if (k === 'words') return `${t('plib.mo_words')} (${(words || []).join(' ')})`;
      const v = t('plib.mo_' + k); return v && v !== 'plib.mo_' + k ? v : t('plib.mo_other');
    }))];
    let list = names.join(', ');
    try { list = new Intl.ListFormat((typeof i18n !== 'undefined' && i18n.current) || 'en', { style: 'long', type: 'conjunction' }).format(names); } catch (_) { /* keep the plain join */ }
    return `<div class="pf-sf-maconly" role="note"><strong>${escapeHtml(t('plib.sf_mac_only_title'))}</strong>`
      + `<span>${escapeHtml(t('plib.sf_mac_only', { list }))}</span></div>`;
  }
  /** The name popover (Save Search… / Rename…) and a saved search's ⋯ menu (Figma §2, §3). */
  function searchPopoversHtml(list) {
    const target = _nameMode === 'rename' ? list.find((x) => x.id === _menuFor) : openSaved();
    const value = target ? target.name : '';
    const menuOf = list.find((x) => x.id === _menuFor);
    const item = (act, label, danger) => `<button type="button" class="pf-sf-item${danger ? ' danger' : ''}" data-act="${act}" data-id="${escapeHtml(_menuFor)}">${escapeHtml(label)}</button>`;
    return `<div id="pfSearchName" class="pf-ranges-pop pf-sf-pop" popover="auto" role="dialog" aria-label="${escapeHtml(t(_nameMode === 'rename' ? 'plib.sf_rename' : 'plib.sf_save'))}">`
      + `<label class="pf-sf-namelabel" for="pfSearchNameIn">${escapeHtml(t('plib.sf_name'))}</label>`
      + `<input id="pfSearchNameIn" class="pf-rng-in pf-sf-namein" type="text" maxlength="200" data-sfname="1" value="${escapeHtml(value)}" placeholder="${escapeHtml(t('plib.sf_name_prompt'))}" autocomplete="off">`
      + `<div class="pf-sf-warn" id="pfSearchNameWarn" aria-live="polite"></div>`
      + `<div class="pf-rng-foot"><span></span><span class="pf-sf-actions">`
      + `<button type="button" class="btn ghost small" popovertarget="pfSearchName" popovertargetaction="hide">${escapeHtml(t('plib.sf_cancel'))}</button>`
      + `<button type="button" class="btn primary small" data-act="pf-ss-name-ok">${escapeHtml(t('plib.sf_save_button'))}</button></span></div></div>`
      + `<div id="pfSearchMenu" class="pf-ranges-pop pf-sf-menu" popover="auto" role="menu">`
      + (menuOf ? item('pf-ss-rename', t('plib.sf_rename')) + item('pf-ss-edit', t('plib.sf_edit')) + item('pf-ss-dup', t('plib.sf_duplicate')) + item('pf-ss-del', t('plib.sf_delete'), true) : '')
      + `</div>`;
  }
  /** Under the name box: "Replaces the saved search with this name." (save), or the rename refusal. */
  function onSearchNameInput(e) {
    const el = e.target;
    if (!el || !el.dataset || !el.dataset.sfname) return;
    const SS = _SS(); const warn = document.getElementById('pfSearchNameWarn');
    if (!SS || !warn) return;
    const n = SS.clean(el.value).toLowerCase();
    const other = n && savedList().find((x) => x.name.toLowerCase() === n && !(_nameMode === 'rename' && x.id === _menuFor));
    warn.textContent = other ? t(_nameMode === 'rename' ? 'plib.sf_rename_taken' : 'plib.sf_replaces') : '';
    warn.classList.toggle('refuse', !!other && _nameMode === 'rename');
    // Not while an input method is composing: Enter there picks the kana or hanzi, not "Save".
    if (e.type === 'keydown' && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); nameOk(); }
  }
  const _nowIso = () => new Date().toISOString(); // the Mac's StoreWriter.iso: UTC, milliseconds, Z
  function nameOk() {
    const SS = _SS(); const el = document.getElementById('pfSearchNameIn');
    if (!SS || !el) return;
    const list = savedList();
    let next = null; let openId = _openSearch;
    if (_nameMode === 'rename') next = SS.renaming(_menuFor, el.value, list);
    else {
      // Saving under a name in use keeps that search's Mac-only filters (they stay for the Mac).
      const same = list.find((x) => x.name.toLowerCase() === SS.clean(el.value).toLowerCase());
      const id = SS.newId();
      next = SS.saving(el.value, SS.queryOf(barNow(), same ? same.query : null), list, id, _nowIso());
      if (next) openId = same ? same.id : id;
    }
    if (!next) { const w = document.getElementById('pfSearchNameWarn'); if (w && _nameMode === 'rename') { w.textContent = t('plib.sf_rename_taken'); w.classList.add('refuse'); } return; }
    writeSaved(next);
    _openSearch = openId; _editSearch = '';
    try { document.getElementById('pfSearchName').hidePopover(); } catch (_) {}
    renderList();
  }
  function openSearchById(id, editing) {
    const SS = _SS(); const x = savedList().find((s) => s.id === id);
    if (!SS || !x) return;
    if (_openSearch === id && !editing) { applyBar({}); _openSearch = ''; _editSearch = ''; }
    else { applyBar(SS.barOf(x.query).bar); _openSearch = id; _editSearch = editing ? id : ''; }
    resetPage();
    renderPrintFiles(); // the search box shows the search's words
  }
  async function onSearchAction(act, id) {
    const SS = _SS();
    if (!SS) return;
    const list = savedList();
    const x = list.find((s) => s.id === id);
    try { const m = document.getElementById('pfSearchMenu'); if (m && act !== 'pf-ss-menu') m.hidePopover(); } catch (_) {}
    switch (act) {
      case 'pf-smart': {
        const flag = id;
        const on = !_openSearch && _smart === flag;
        applyBar(on ? {} : { smart: flag }); _openSearch = ''; _editSearch = '';
        resetPage(); renderPrintFiles(); break;
      }
      case 'pf-ss-open': openSearchById(id, false); break;
      case 'pf-ss-edit': openSearchById(id, true); break;
      case 'pf-ss-menu': {
        // The menu is drawn for the search it belongs to, then opened (popovertarget toggles it).
        _menuFor = id;
        const m = document.getElementById('pfSearchMenu');
        if (m) m.outerHTML = searchPopoversHtml(list).replace(/^[\s\S]*?(<div id="pfSearchMenu")/, '$1');
        break;
      }
      case 'pf-ss-save': {
        _nameMode = 'save';
        const inp = document.getElementById('pfSearchNameIn');
        if (inp) { inp.value = openSaved() ? openSaved().name : ''; setTimeout(() => { inp.focus(); inp.select(); onSearchNameInput({ target: inp, type: 'input' }); }, 0); }
        break;
      }
      case 'pf-ss-rename': {
        if (!x) return;
        _nameMode = 'rename'; _menuFor = id;
        const pop = document.getElementById('pfSearchName'); const inp = document.getElementById('pfSearchNameIn');
        if (inp) inp.value = x.name;
        try { pop && pop.showPopover(); } catch (_) {}
        if (inp) setTimeout(() => { inp.focus(); inp.select(); onSearchNameInput({ target: inp, type: 'input' }); }, 0);
        break;
      }
      case 'pf-ss-name-ok': nameOk(); break;
      case 'pf-ss-update': {
        const o = list.find((s) => s.id === _editSearch);
        if (!o) return;
        const next = SS.replacing(o.id, SS.queryOf(barNow(), o.query), list);
        if (next && writeSaved(next)) { _openSearch = o.id; renderList(); }
        break;
      }
      case 'pf-ss-dup': {
        if (!x) return;
        const next = SS.duplicating(id, list, SS.newId(), _nowIso(), (name, n) => t('plib.sf_copy_name', { name, n: String(n) }));
        if (next && writeSaved(next)) renderList();
        break;
      }
      case 'pf-ss-del': {
        if (!x) return;
        const ok = typeof confirmModal === 'function'
          ? await confirmModal(t('plib.sf_delete_title', { name: x.name }) + '\n' + t('plib.sf_delete_note'), { danger: true })
          : false;
        if (!ok) return;
        const next = SS.deleting(id, savedList());
        if (next && writeSaved(next)) {
          if (_openSearch === id) _openSearch = '';
          if (_editSearch === id) _editSearch = '';
          renderList();
        }
        break;
      }
      default: break;
    }
  }

  function fitsBarHtml() {
    const RG = _RG(); const FC = _FC();
    if (!RG || !FC) return '';
    const ms = fitMachines();
    const r = _rangesNow();
    const n = RG.activeCount(r);
    const pool = rowsExcept('fits');
    const counts = new Map(ms.map((m) => [m.id, 0]));
    for (const rec of pool) for (const f of fitStates(rec)) if (FC.shows(f.state)) counts.set(f.id, (counts.get(f.id) || 0) + 1);
    const chip = (id, label, c, on) => `<button type="button" class="pf-folderchip ${on ? 'on' : ''}" data-act="pf-fits" data-id="${escapeHtml(id)}" aria-pressed="${on}"><bdi>${escapeHtml(label)}</bdi>${c != null ? ` <span class="pf-tagchip-n">${c}</span>` : ''}</button>`;
    const fits = ms.length
      ? `<span class="pf-fits-label">${escapeHtml(t('plib.fits'))}</span>` + chip('', t('plib.fits_any'), null, !_fitsOn)
        + ms.map((m) => chip(m.id, m.name || '', counts.get(m.id) || 0, _fitsOn === m.id)).join('')
      : '';
    const btn = `<button type="button" class="btn ghost small pf-ranges-btn${n ? ' state-on' : ''}" popovertarget="pfRangesPop" title="${escapeHtml(t('plib.ranges_help') + '\n' + t('plib.ranges_unknown_rule'))}">${escapeHtml(n ? t('plib.ranges_on', { n: String(n) }) : t('plib.ranges'))}</button>`;
    return `<div class="pf-folderbar pf-fitsbar" role="group" aria-label="${escapeHtml(t('plib.fits'))}">${fits}<span class="pf-fits-gap"></span>${btn}</div>`
      + rangesPopoverHtml(rowsExcept('ranges')) + rangesSummaryHtml();
  }

  /** The five ranges (Figma 178:151 §2): a min and a max each, the day added, and
   *  under each range that is on, how many it leaves out for want of a figure. */
  function rangesPopoverHtml(pool) {
    const RG = _RG(); const r = _rangesNow();
    const prices = pricesNow(); const today = _todayStr();
    const hist = printedMap();
    const figs = (pool || []).map((rec) => figuresFor(rec, prices, hist));
    const cur = (typeof settings !== 'undefined' && settings && settings.currency) || '';
    const show = (v, scale) => (v == null ? '' : String(Math.round((v / scale) * 100) / 100));
    const row = (k, label, scale) => {
      const b = r[k] || {};
      const unk = RG.unknownCount(r, k, figs);
      return `<label class="pf-rng-label" for="pfRng-${k}-min">${escapeHtml(label)}</label>`
        + `<input id="pfRng-${k}-min" class="pf-rng-in" inputmode="decimal" dir="ltr" data-rng="${k}" data-end="min" data-scale="${scale}" value="${escapeHtml(show(b.min, scale))}" aria-label="${escapeHtml(label + ' · ' + t('plib.ranges_min'))}">`
        + `<input class="pf-rng-in" inputmode="decimal" dir="ltr" data-rng="${k}" data-end="max" data-scale="${scale}" value="${escapeHtml(show(b.max, scale))}" aria-label="${escapeHtml(label + ' · ' + t('plib.ranges_max'))}">`
        + (unk ? `<span></span><span class="pf-rng-unk">ⓘ ${escapeHtml(t('plib.ranges_unknown_n', { n: String(unk) }))}</span>` : '');
    };
    const a = r.added || {};
    const preset = a.lastDays === 7 ? '7' : a.lastDays === 30 ? '30' : a.lastDays === 90 ? '90' : (a.from || a.to) ? 'between' : '';
    const unkAdded = RG.unknownCount(r, 'added', figs);
    void today;
    return `<div id="pfRangesPop" class="pf-ranges-pop" popover="auto" role="dialog" aria-label="${escapeHtml(t('plib.ranges'))}">
      <div class="pf-rng-grid">
        <span></span><span class="pf-rng-head">${escapeHtml(t('plib.ranges_min'))}</span><span class="pf-rng-head">${escapeHtml(t('plib.ranges_max'))}</span>
        ${row('minutes', t('plib.ranges_time'), 60)}
        ${row('grams', t('plib.ranges_grams'), 1)}
        ${row('price', t('plib.ranges_price', { currency: cur }), 1)}
        ${row('timesPrinted', t('plib.ranges_printed'), 1)}
        <label class="pf-rng-label" for="pfRngAdded">${escapeHtml(t('plib.ranges_added'))}</label>
        <select id="pfRngAdded" class="pf-rng-sel" data-rng="added">
          <option value=""${preset === '' ? ' selected' : ''}>${escapeHtml(t('plib.ranges_any_time'))}</option>
          <option value="7"${preset === '7' ? ' selected' : ''}>${escapeHtml(t('plib.ranges_last_7'))}</option>
          <option value="30"${preset === '30' ? ' selected' : ''}>${escapeHtml(t('plib.ranges_last_30'))}</option>
          <option value="90"${preset === '90' ? ' selected' : ''}>${escapeHtml(t('plib.ranges_last_90'))}</option>
          <option value="between"${preset === 'between' ? ' selected' : ''}>${escapeHtml(t('plib.ranges_between'))}</option>
        </select>
        ${preset === 'between' ? `<span></span><input type="date" class="pf-rng-in" data-rng="added-from" value="${escapeHtml(a.from || '')}" aria-label="${escapeHtml(t('plib.ranges_from'))}"><input type="date" class="pf-rng-in" data-rng="added-to" value="${escapeHtml(a.to || '')}" aria-label="${escapeHtml(t('plib.ranges_to'))}">` : ''}
        ${unkAdded ? `<span></span><span class="pf-rng-unk">ⓘ ${escapeHtml(t('plib.ranges_unknown_date_n', { n: String(unkAdded) }))}</span>` : ''}
      </div>
      <div class="pf-rng-foot"><span>${escapeHtml(t('plib.ranges_unknown_rule'))}</span>
        <button type="button" class="btn ghost small" data-act="pf-ranges-clear"${RG.isActive(r) ? '' : ' disabled'}>${escapeHtml(t('plib.ranges_clear'))}</button></div>
    </div>`;
  }

  /** "Print time 0–2 h · Filament ≤ 80 g", under the bar while any range is on. */
  function rangesSummaryHtml() {
    const RG = _RG(); const r = _rangesNow();
    if (!RG.isActive(r)) return '';
    // Each range as its own label and figures: "Print time (h) 0–2", "Filament (g) ≤ 80".
    const fmt = (b, scale) => {
      const lo = b.min != null ? Math.round((b.min / scale) * 100) / 100 : null;
      const hi = b.max != null ? Math.round((b.max / scale) * 100) / 100 : null;
      return lo != null && hi != null ? `${Math.min(lo, hi)}–${Math.max(lo, hi)}` : lo != null ? `≥ ${lo}` : `≤ ${hi}`;
    };
    const cur = (typeof settings !== 'undefined' && settings && settings.currency) || '';
    const parts = [];
    if (RG.boundActive(r.minutes)) parts.push(t('plib.ranges_time') + ' ' + fmt(r.minutes, 60));
    if (RG.boundActive(r.grams)) parts.push(t('plib.ranges_grams') + ' ' + fmt(r.grams, 1));
    if (RG.boundActive(r.price)) parts.push(t('plib.ranges_price', { currency: cur }) + ' ' + fmt(r.price, 1));
    if (RG.boundActive(r.timesPrinted)) parts.push(t('plib.ranges_printed') + ' ' + fmt(r.timesPrinted, 1));
    if (RG.daysActive(r.added)) { const sp = RG.daysSpan(r.added, _todayStr()); parts.push(t('plib.ranges_added') + ' ' + [sp.from, sp.to].filter(Boolean).join(' – ')); }
    return `<div class="pf-rng-summary">${parts.map((x) => `<bdi>${escapeHtml(x.trim())}</bdi>`).join(' · ')}</div>`;
  }

  /** A typed range field, a date or the preset: the Mac's RangeNumber.parse, then redraw. */
  function onRangeChange(e) {
    const el = e.target;
    if (!el || !el.dataset || !el.dataset.rng) return;
    const RG = _RG(); const r = _rangesNow();
    if (!RG || !r) return;
    const k = el.dataset.rng;
    if (k === 'added') {
      const v = el.value;
      r.added = v === '' ? { from: null, to: null, lastDays: null }
        : v === 'between' ? { from: r.added.from || null, to: r.added.to || _todayStr(), lastDays: null }
        : { from: null, to: null, lastDays: Number(v) };
    } else if (k === 'added-from' || k === 'added-to') {
      r.added = { ...r.added, lastDays: null, [k === 'added-from' ? 'from' : 'to']: /^\d{4}-\d{2}-\d{2}$/.test(el.value) ? el.value : null };
    } else if (RG.KEYS.includes(k)) {
      const n = RG.parseNumber(el.value);
      const scale = Number(el.dataset.scale) || 1;
      r[k] = { ...(r[k] || {}), [el.dataset.end === 'min' ? 'min' : 'max']: n == null ? null : n * scale };
    } else return;
    resetPage();
    const pop = document.getElementById('pfRangesPop');
    const wasOpen = !!(pop && pop.matches && pop.matches(':popover-open'));
    renderList();
    if (wasOpen) { const again = document.getElementById('pfRangesPop'); try { again && again.showPopover(); } catch (_) {} }
  }

  function metaChips(rec) {
    const p = rec.parsed || {};
    const chips = [];
    const ext = rec.sourceFile?.ext; if (ext) chips.push(ext.toUpperCase());
    const several = severalFiles(rec);   // the first file's time and grams are not the print's
    const tm = several ? '' : fmtTime(p.printTimeMins); if (tm) chips.push({ ico: 'clock', text: tm });
    if (p.filamentGrams && !several) chips.push({ ico: 'spool', text: Math.round(p.filamentGrams) + ' g' });
    if (p.slicer) chips.push(escapeHtml(p.slicer));
    if (p.bbox && p.bbox.x) chips.push(`${Math.round(p.bbox.x)}×${Math.round(p.bbox.y)}×${Math.round(p.bbox.z)} mm`);
    /* The size of the PRINT, not of its first file. A four-part Spiderman that
     * said "42 MB" because that is what the head weighs would be describing a
     * quarter of what you are about to print. */
    const sz = fmtSize(_P() ? _P().totalSize(rec) : rec.sourceFile?.size); if (sz) chips.push(sz);
    /* No "7 files" chip: partsListHtml() below says it on the same condition,
     * and says it as something you can open. The card carried both, one inert
     * line under the other. */
    return chips.map((c) => (c && typeof c === 'object'
      ? `<span class="pf-chip">${_BDR ? '' : _bi(c.ico, '', 12)}${escapeHtml(String(c.text))}</span>`
      : `<span class="pf-chip">${escapeHtml(String(c))}</span>`)).join('');
  }

  /**
   * The files this print is made of, when there is more than one.
   *
   * Collapsed. A Spiderman kit is a dozen STLs, and a dozen rows on every card
   * would bury the print under its own parts — the row of chips already says
   * "12 files", and this is where you go when that number is the thing you want
   * to act on.
   *
   * The primary is marked rather than hidden: it is the file the card speaks
   * for — its icon, its extension, what "Convert" and "View in 3D" resolve to —
   * so which part holds that job has to be visible and has to be changeable.
   */
  function partsListHtml(rec) {
    const parts = partsOf(rec);
    if (parts.length < 2) return '';
    const primaryLabel = t('plib.part_primary') || 'Main file';
    return `<details class="pf-parts">
      <summary>${_bi('doc', '📄')}${escapeHtml(t('plib.n_files', { n: String(parts.length) }) || `${parts.length} files`)}</summary>
      <div class="pf-part-list"><div class="hint">${escapeHtml(t('pf.several_files', { n: String(parts.length) }))}</div>${parts.map((f, i) => `
        <div class="pf-part${i === 0 ? ' is-primary' : ''}">
          <span class="pf-part-name" title="${escapeHtml(f.originalName || f.filename)}">${escapeHtml(f.originalName || f.filename)}</span>
          ${i === 0 ? `<span class="pf-part-tag">${escapeHtml(primaryLabel)}</span>` : ''}
          <span class="pf-part-size">${escapeHtml(fmtSize(f.size) || '')}</span>
          <button class="btn small ghost icon" data-act="pf-part-open" data-id="${escapeHtml(rec.id)}" data-fn="${escapeHtml(f.filename)}" aria-label="${escapeHtml(t('plib.open_slicer') || 'Open in slicer')}" title="${escapeHtml(t('plib.open_slicer') || 'Open in slicer')}">${_bi('printer', '🖨')}</button>
          ${i === 0 ? '' : `<button class="btn small ghost icon" data-act="pf-part-primary" data-id="${escapeHtml(rec.id)}" data-fn="${escapeHtml(f.filename)}" aria-label="${escapeHtml(t('plib.make_primary') || 'Make this the main file')}" title="${escapeHtml(t('plib.make_primary') || 'Make this the main file')}">${_bi('target', '◎')}</button>`}
          <button class="btn small ghost danger icon" data-act="pf-part-del" data-id="${escapeHtml(rec.id)}" data-fn="${escapeHtml(f.filename)}" aria-label="${escapeHtml(t('plib.remove_part') || 'Remove this file from the print')}" title="${escapeHtml(t('plib.remove_part') || 'Remove this file from the print')}">${_bi('trash', '🗑')}</button>
        </div>`).join('')}</div>
    </details>`;
  }

  /**
   * The bar that appears once selecting is on.
   *
   * The selection only ever holds what is shown: narrowing the filter, the
   * search or the view drops whatever it hides (pruneSelectionToShown). It used
   * to be kept across filter changes so "the busts, then also the minis" could
   * be gathered, and that is how the Mac deleted 34 models nobody meant to: a
   * Delete over files that were not on screen. The maintainer's decision
   * (2026-10-01): both apps refuse that.
   */
  /* ── Khayt Vault share links (lib/main/vault-links.js) ────────────────
   * The Mac's "Share by Private Link…" and its Share links sheet. Offered only
   * when the library is kept in the vault, Khayt Cloud is unlocked and the
   * cloud answers for the vault; a model with no vault copy is refused by name. */
  let _vaultLinksOn = false;
  async function refreshVaultLinksOn() {
    const was = _vaultLinksOn;
    try { const r = await window.hubAPI?.vaultLinksStatus?.(); _vaultLinksOn = !!(r && r.ok && r.available); }
    catch (_) { _vaultLinksOn = false; }
    if (was !== _vaultLinksOn && _selectMode) renderBulkBar();
  }
  function vlError(r) {
    const reason = (r && r.reason) || '';
    const map = {
      'no-links': 'vl.err_no_links', 'links-full': 'vl.err_links_full', 'links-disabled': 'vl.err_links_off',
      'no-vault': 'vl.err_vault_off', 'vault-off': 'vl.err_vault_off', 'not-in-vault': 'vl.err_not_in_vault',
      'not-shareable': 'vl.err_not_in_vault', 'unknown-items': 'vl.err_not_in_vault', 'downloads-cap': 'vl.err_downloads_cap',
      'signin': 'vl.err_signin', 'incomplete': 'vl.err_incomplete', 'unknown-grant': 'vl.err_unknown_grant',
      'not-allowed': 'vl.err_not_allowed', 'weak-password': 'vl.password_rule',
    };
    if (reason === 'locked') return t('offsite.needs_unlock');
    if (r && r.status === 401) return t('vl.err_signin');
    const key = map[reason] || 'vl.err_generic';
    const names = r && Array.isArray(r.names) && r.names.length ? ` (${r.names.slice(0, 5).join(', ')}${r.names.length > 5 ? '…' : ''})` : '';
    return t(key, { n: (r && r.limit) || '' }) + names;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast(t('vl.copy_link') + ' ✓', 'success'); }
    catch (_) { toast(text, 'info', 12000); }
  }

  /** Back the selected models up into the vault now (lib/main/vault-backup.js):
   *  the Mac's library backup, to the same vault objects. */
  async function vaultBackupSelected() {
    const ids = [..._selected];
    if (!ids.length || !window.hubAPI?.vaultBackup) return;
    toast(t('vb.back_up') + '…', 'info');
    const r = await window.hubAPI.vaultBackup(ids).catch((e) => ({ ok: false, error: e.message }));
    if (!r || (!r.done && !r.failed)) { toast(vlError(r), 'error', 9000); return; }
    const done = (r.done || []).length, failed = (r.failed || []).length;
    toast(t('vb.done', { n: done, total: done + failed }), failed ? 'warning' : 'success', 7000);
    if (failed) toast(t('vb.some_failed', { n: failed }), 'error', 9000);
  }

  function vaultShareSelected() {
    const ids = [..._selected];
    if (!ids.length) return;
    const days = [1, 7, 30, 90];
    openFormModal({
      title: t('vl.share_title'),
      saveLabel: t('vl.create'),
      bodyHtml: `
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="vlLimit" style="width:auto;margin:0;" checked> ${escapeHtml(t('vl.limit_downloads'))}
          <input type="number" id="vlMax" min="1" max="1000" value="5" style="width:80px;margin-inline-start:8px;"></label>
        <label style="display:flex;gap:8px;align-items:center;margin-top:6px;"><input type="checkbox" id="vlPerFile" style="width:auto;margin:0;"> ${escapeHtml(t('vl.per_file'))}</label>
        <p style="font-size:11.5px;color:var(--text-muted);margin:4px 0 10px;">${escapeHtml(t('vl.downloads_explain'))}</p>
        <label>${escapeHtml(t('vl.ends'))}</label>
        <select id="vlEnds">${days.map((d) => `<option value="${d}" ${d === 7 ? 'selected' : ''}>${escapeHtml(t('vl.after_days', { n: d }))}</option>`).join('')}
          <option value="0">${escapeHtml(t('vl.no_end'))}</option></select>
        <label style="display:flex;gap:8px;align-items:center;margin-top:10px;"><input type="checkbox" id="vlUsePw" style="width:auto;margin:0;"> ${escapeHtml(t('vl.use_password'))}</label>
        <input type="password" id="vlPw" placeholder="${escapeHtml(t('vl.password_ph'))}" autocomplete="new-password" style="margin-top:6px;" disabled>
        <p style="font-size:11.5px;color:var(--text-muted);margin:4px 0 0;">${escapeHtml(t('vl.password_rule'))} ${escapeHtml(t('vl.password_explain'))}</p>
        <input type="text" id="vlNote" maxlength="500" placeholder="${escapeHtml(t('vl.note_ph'))}" style="margin-top:10px;">
        <p style="font-size:11.5px;color:var(--text-muted);margin:4px 0 0;">${escapeHtml(t('vl.note_explain'))}</p>`,
      onMount(modal) {
        const use = modal.querySelector('#vlUsePw'), pw = modal.querySelector('#vlPw');
        use.addEventListener('change', () => { pw.disabled = !use.checked; if (use.checked) pw.focus(); });
        modal.querySelector('#vlLimit').addEventListener('change', (e) => { modal.querySelector('#vlMax').disabled = !e.target.checked; modal.querySelector('#vlPerFile').disabled = !e.target.checked; });
      },
      async onSave(modal) {
        const limit = modal.querySelector('#vlLimit').checked;
        const days = Number(modal.querySelector('#vlEnds').value) || 0;
        const options = {
          maxDownloads: limit ? Math.max(1, Math.floor(Number(modal.querySelector('#vlMax').value) || 5)) : undefined,
          perFile: limit && modal.querySelector('#vlPerFile').checked ? true : undefined,
          expiresAt: days ? new Date(Date.now() + days * 86400000).toISOString() : undefined,
          password: modal.querySelector('#vlUsePw').checked ? (modal.querySelector('#vlPw').value || '') : null,
          note: modal.querySelector('#vlNote').value.trim() || undefined,
        };
        if (options.password !== null && [...options.password.normalize('NFC')].length < 10) { toast(t('vl.password_rule'), 'error'); return false; }
        const r = await window.hubAPI.vaultShare({ recordIds: ids, options }).catch((e) => ({ ok: false, error: e.message }));
        if (!r || !r.ok) { toast(vlError(r), 'error', 9000); return false; }
        showVaultLinkMade(r, options.password !== null);
        return true;
      },
    });
  }

  function showVaultLinkMade(r, hasPassword) {
    openFormModal({
      title: t('vl.share_title'),
      saveLabel: t('vl.copy_link'),
      bodyHtml: `<input type="text" readonly value="${escapeHtml(r.url)}" style="width:100%;font-family:monospace;font-size:12px;" onfocus="this.select()">
        ${hasPassword ? `<p style="font-size:12px;margin:8px 0 0;">${escapeHtml(t('vl.password_separately'))}</p>` : ''}`,
      onSave() { copyText(r.url); return true; },
    });
  }

  async function openVaultLinks() {
    const r = await window.hubAPI.vaultLinks().catch((e) => ({ ok: false, error: e.message }));
    if (!r || !r.ok) { toast(vlError(r), 'error', 9000); return; }
    const fmt = (iso) => { try { return new Date(iso).toLocaleDateString(localeTag()); } catch (_) { return iso; } };
    const stateKey = { ok: 'vl.state_ok', disabled: 'vl.state_disabled', revoked: 'vl.state_revoked', expired: 'vl.state_expired', 'used-up': 'vl.state_used_up', incomplete: 'vl.state_incomplete' };
    const rows = (r.grants || []).map((g) => {
      const limits = g.limits || {};
      const used = Number(g.used) || 0;
      const usage = limits.maxDownloads ? t('vl.used_left', { used, left: Math.max(0, limits.maxDownloads - used) }) : t('vl.used_no_limit', { used });
      const ends = g.state === 'revoked' && g.revokedAt ? t('vl.revoked_on', { date: fmt(g.revokedAt) })
        : (g.expiresAt ? t('vl.ends_on', { date: fmt(g.expiresAt) }) : (limits.validForSec ? t('vl.ends_after_open') : t('vl.no_end')));
      const live = g.state === 'ok';
      return `<div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-bottom:8px;" data-grant="${escapeHtml(g.grantId)}">
        <div style="display:flex;gap:8px;align-items:center;"><strong style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml((g.names || []).join(', ') || g.grantId)}</strong>
          <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(t(stateKey[g.state] || 'vl.state_unknown'))}</span></div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${escapeHtml(usage)} · ${escapeHtml(ends)}${g.password ? ' · ' + escapeHtml(t('vl.has_password')) : ''}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          ${live && g.copyable ? `<button class="btn small" data-vl="copy">${escapeHtml(t('vl.copy_link'))}</button>` : ''}
          ${live && limits.maxDownloads ? `<button class="btn small ghost" data-vl="add">${escapeHtml(t('vl.add_downloads', { n: 5 }))}</button>` : ''}
          ${live && g.expiresAt ? `<button class="btn small ghost" data-vl="extend">${escapeHtml(t('vl.extend_days', { n: 7 }))}</button>` : ''}
          ${g.state !== 'revoked' ? `<button class="btn small ghost danger" data-vl="revoke">${escapeHtml(t('vl.revoke'))}</button>` : ''}
        </div></div>`;
    }).join('');
    openFormModal({
      title: t('vl.links_title'),
      sizeLg: true,
      saveLabel: t('vl.refresh'),
      bodyHtml: rows || `<p style="color:var(--text-muted);">${escapeHtml(t('vl.none'))}</p>`,
      onMount(modal) {
        modal.addEventListener('click', async (e) => {
          const b = e.target.closest('[data-vl]'); if (!b) return;
          const card = b.closest('[data-grant]'); const id = card && card.dataset.grant;
          const g = (r.grants || []).find((x) => x.grantId === id); if (!g) return;
          if (b.dataset.vl === 'copy') {
            const u = await window.hubAPI.vaultLinkUrl(id);
            if (u && u.ok) copyText(u.url); else toast(vlError(u), 'error');
            return;
          }
          if (b.dataset.vl === 'revoke' && !(await confirmModal(t('vl.revoke_title') + '\n' + t('vl.revoke_explain'), { danger: true }))) return;
          const change = b.dataset.vl === 'revoke' ? { action: 'revoke' }
            : b.dataset.vl === 'add' ? { action: 'add', value: 5 }
            : { action: 'extend', value: new Date(Math.max(Date.parse(g.expiresAt) || Date.now(), Date.now()) + 7 * 86400000).toISOString() };
          b.disabled = true;
          const done = await window.hubAPI.vaultLinkChange({ grantId: id, ...change }).catch((err) => ({ ok: false, error: err.message }));
          if (!done || !done.ok) { toast(vlError(done), 'error', 9000); b.disabled = false; return; }
          modal.querySelector('[data-act="cancel"]')?.click();
          openVaultLinks();
        });
      },
      onSave() { openVaultLinks(); return true; },
    });
  }

  function bulkBarHtml() {
    /* Not in the gallery. Its figures have no checkbox and no picked state, so
     * the bar was floating over photos it could not mark — while still offering
     * Delete for a selection nobody could see. */
    if (!_selectMode || _view === 'gallery') return '';
    const n = _selected.size;
    const shown = filtered(_query);
    const allShown = shown.length > 0 && shown.every((r) => _selected.has(r.id));
    const has = n > 0;
    return `<div class="pf-bulk" role="group" aria-label="${escapeHtml(t('plib.bulk_label') || 'Work on several files')}">
      <span class="pf-bulk-n">${escapeHtml(t('plib.n_selected', { n: String(n) }) || `${n} selected`)}</span>
      <button class="btn small ghost" data-act="pf-pick-all">${escapeHtml(
        (allShown ? t('plib.pick_none_shown') : t('plib.pick_all_shown', { n: String(shown.length) }))
        || (allShown ? 'Clear these' : `Select all ${shown.length} shown`))}</button>
      <span class="pf-bulk-sep"></span>
      <button class="btn small ghost" data-act="pf-bulk-group" ${has ? '' : 'disabled'}>${_bi('folder', '🗂')}${escapeHtml(t('plib.group') || 'Group')}</button>
      <button class="btn small ghost" data-act="pf-bulk-cat" ${has ? '' : 'disabled'}>${_bi('board', '▦')}${escapeHtml(t('plib.category') || 'Category')}</button>
      <button class="btn small ghost" data-act="pf-bulk-tag" ${has ? '' : 'disabled'}>${escapeHtml(t('plib.tags_short') || 'Tags')}</button>
      ${_vaultLinksOn ? `<button class="btn small ghost" data-act="pf-bulk-vault-backup" ${has ? '' : 'disabled'}>${escapeHtml(t('vb.back_up'))}</button>
      <button class="btn small ghost" data-act="pf-bulk-share" ${has ? '' : 'disabled'}>${escapeHtml(t('vl.share_title'))}…</button>
      <button class="btn small ghost" data-act="pf-vault-links">${escapeHtml(t('vl.links_title'))}</button>` : ''}
      <button class="btn small ghost danger" data-act="pf-bulk-del" ${has ? '' : 'disabled'}>${_bi('trash', '🗑')}${escapeHtml(t('common.delete') || 'Delete')}</button>
      <span class="act-end"></span>
      <button class="btn small" data-act="pf-select-off">${escapeHtml(t('common.done') || 'Done')}</button>
    </div>`;
  }

  /** The held records, in library order, skipping any that have since gone. */
  const selectedRecords = () => (printFiles || []).filter((r) => _selected.has(r.id));

  function renderBulkBar() {
    const host = document.getElementById('pfBulk');
    if (host) host.innerHTML = bulkBarHtml();
  }

  /**
   * Toggle one card WITHOUT redrawing the grid.
   *
   * A full redraw is 41 ms at a thousand cards and 79 ms at two thousand, and
   * selecting twenty files would pay it twenty times. Only the one card and the
   * bar change, so this stays instant however big the library is.
   */
  function togglePick(id) {
    if (_selected.has(id)) _selected.delete(id); else _selected.add(id);
    const card = document.querySelector(`.pf-card[data-id="${CSS.escape(id)}"]`);
    if (card) {
      const on = _selected.has(id);
      card.classList.toggle('is-picked', on);
      const box = card.querySelector('[data-act="pf-pick"]');
      if (box) { box.checked = on; box.setAttribute('aria-checked', String(on)); }
    }
    renderBulkBar();
  }

  /* "Shown" means every record the filter matches, NOT the page that happens to
   * be painted. A shop that narrows to seven hundred kings and presses this is
   * asking for seven hundred, and the bar's count says seven hundred. */
  function pickAllShown() {
    const shown = filtered(_query);
    const allShown = shown.length > 0 && shown.every((r) => _selected.has(r.id));
    for (const r of shown) { if (allShown) _selected.delete(r.id); else _selected.add(r.id); }
    renderList();
    renderBulkBar();
  }

  function setSelectMode(on) {
    _selectMode = on;
    if (on) refreshVaultLinksOn();  // Khayt Cloud may have been unlocked since
    if (!on) _selected.clear();
    renderPrintFiles();
  }

  /**
   * File everything selected under one name.
   *
   * Through lib/organise.js, so the name lands in the spelling the shop already
   * uses — the whole point of doing two hundred at once is that they end up
   * identical, and two hundred records each carrying whatever was typed that
   * time is the drift this exists to stop.
   *
   * An empty box CLEARS the field on all of them. That is a real thing to want
   * ("take these out of the group") and the dialog says so rather than leaving
   * a shop guessing whether blank means "clear" or "leave alone".
   */
  function bulkFile(field) {
    const recs = selectedRecords();
    if (!recs.length) return;
    const isCat = field === 'category';
    const known = knownNames(field);
    openFormModal({
      title: (isCat ? t('plib.bulk_cat_title') : t('plib.bulk_group_title')) || 'Set for the selected files',
      sizeLg: false, saveLabel: t('common.save') || 'Save',
      bodyHtml: `
        <p class="pf-pick-hint">${escapeHtml((t('plib.bulk_count', { n: String(recs.length) }) || `${recs.length} files selected.`))}</p>
        <label>${escapeHtml((isCat ? t('plib.category') : t('plib.group')) || 'Name')}</label>
        <input type="text" id="pfBulkName" list="pfBulkList" maxlength="60" value=""
               placeholder="${escapeHtml((isCat ? t('plib.category_ph') : t('plib.group_ph')) || '')}">
        <datalist id="pfBulkList">${known.map((n) => `<option value="${escapeHtml(n)}"></option>`).join('')}</datalist>
        <p class="pf-pick-hint" style="margin-top:8px;">${escapeHtml(t('plib.bulk_clear_hint') || 'Leave it empty to take these files out of it.')}</p>`,
      onSave(modal) {
        const value = modal.querySelector('#pfBulkName').value || '';
        const O = _O();
        const kn = { group: knownNames('group'), category: knownNames('category') };
        for (const rec of recs) {
          Object.assign(rec, O ? O.assign(rec, { [field]: value }, kn)
            : (isCat ? { category: value.trim() } : { group: value.trim(), folder: value.trim() }));
          rec.updatedAt = Date.now();
        }
        saveAll();
        renderPrintFiles();
        toast(t('plib.bulk_filed', { n: String(recs.length) }) || `${recs.length} files updated`, 'success');
      },
    });
  }

  /**
   * Add or remove a tag across the selection.
   *
   * Two separate actions rather than one box that replaces everything: tags are
   * a list, and a bulk edit that REPLACED them would quietly throw away whatever
   * each file already carried. Adding is the safe, common case.
   */
  function bulkTag() {
    const recs = selectedRecords();
    if (!recs.length) return;
    const known = knownTags();
    openFormModal({
      title: t('plib.bulk_tag_title') || 'Tags for the selected files',
      sizeLg: false, saveLabel: t('common.save') || 'Save',
      bodyHtml: `
        <p class="pf-pick-hint">${escapeHtml((t('plib.bulk_count', { n: String(recs.length) }) || `${recs.length} files selected.`))}</p>
        <label>${escapeHtml(t('plib.tags') || 'Tags (comma separated)')}</label>
        <input type="text" id="pfBulkTags" value="" placeholder="${escapeHtml(known.slice(0, 3).join(', '))}">
        <div class="pf-tagpicks">${known.slice(0, 24).map((tg) => `<button type="button" class="pf-tag" data-bulktag="${escapeHtml(tg)}">${escapeHtml(tg)}</button>`).join('')}</div>
        <div class="seg" style="margin-top:10px;" role="group" aria-label="${escapeHtml(t('plib.bulk_tag_mode') || 'Add or remove')}">
          <button type="button" class="btn small state-on" id="pfTagAdd" aria-pressed="true">${escapeHtml(t('plib.bulk_tag_add') || 'Add to these files')}</button>
          <button type="button" class="btn small" id="pfTagRemove" aria-pressed="false">${escapeHtml(t('plib.bulk_tag_remove') || 'Remove from these files')}</button>
        </div>`,
      onMount(modal) {
        const input = modal.querySelector('#pfBulkTags');
        modal.querySelectorAll('[data-bulktag]').forEach((chip) => chip.addEventListener('click', () => {
          const cur = input.value.split(',').map((x) => x.trim()).filter(Boolean);
          const k = String(chip.dataset.bulktag).toLowerCase();
          const next = cur.some((x) => x.toLowerCase() === k)
            ? cur.filter((x) => x.toLowerCase() !== k)
            : cur.concat(chip.dataset.bulktag);
          input.value = next.join(', ');
          chip.classList.toggle('on');
        }));
        const add = modal.querySelector('#pfTagAdd'), rem = modal.querySelector('#pfTagRemove');
        const mode = (removing) => {
          add.classList.toggle('state-on', !removing); add.setAttribute('aria-pressed', String(!removing));
          rem.classList.toggle('state-on', removing); rem.setAttribute('aria-pressed', String(removing));
          modal.dataset.removing = removing ? '1' : '';
        };
        add.addEventListener('click', () => mode(false));
        rem.addEventListener('click', () => mode(true));
      },
      onSave(modal) {
        const T = _T();
        const typed = T ? T.normaliseTags(modal.querySelector('#pfBulkTags').value, known)
          : modal.querySelector('#pfBulkTags').value.split(',').map((x) => x.trim()).filter(Boolean);
        if (!typed.length) return false;              // nothing to do; keep the dialog open
        const removing = !!modal.dataset.removing;
        const keys = new Set(typed.map((x) => String(x).toLowerCase()));
        for (const rec of recs) {
          const have = Array.isArray(rec.tags) ? rec.tags : [];
          rec.tags = removing
            ? have.filter((x) => !keys.has(String(x).toLowerCase()))
            // Through normaliseTags so the ADDED tag adopts the shop's spelling
            // and a file that already carries it does not gain a second copy.
            : (T ? T.normaliseTags(have.concat(typed), known) : have.concat(typed.filter((x) => !have.some((y) => String(y).toLowerCase() === String(x).toLowerCase()))));
          rec.updatedAt = Date.now();
        }
        saveAll();
        renderPrintFiles();
        toast((removing ? t('plib.bulk_untagged', { n: String(recs.length) }) : t('plib.bulk_tagged', { n: String(recs.length) }))
          || `${recs.length} files updated`, 'success');
      },
    });
  }

  /**
   * Delete everything selected, and its files.
   *
   * The count is in the sentence and in the button, because "Delete" over a
   * selection the shop can no longer see all of is the most expensive mistake
   * this screen can make. Deleting reports what actually went: a file that could
   * not be removed from disk must not read as gone.
   */
  function bulkDelete() {
    // Never over a file that is not on screen (see bulkBarHtml). Pruning makes
    // this unreachable from the UI; it stays as the last line, because this is
    // the one action here that cannot be taken back from inside Khayt.
    const shownIds = new Set(filtered(_query).map((r) => r.id));
    const recs = selectedRecords();
    if (!recs.length) return;
    const offscreen = recs.filter((r) => !shownIds.has(r.id));
    if (offscreen.length) {
      const names = offscreen.slice(0, 5).map((r) => r.name || r.originalName || r.id).join(', ');
      toast((t('plib.bulk_del_offscreen', { n: String(offscreen.length), names })
        || `Nothing was deleted: ${offscreen.length} selected files are not shown (${names}). Show them, or select again.`), 'error', 9000);
      return;
    }
    // Models linked on another computer are never deleted from here (lib/library-health.js
    // linkedElsewhere): nothing is deleted, as for a selection partly off screen.
    // …but in a shop that syncs it can be hidden here (askToHide).
    const LU = global.KhaytLinkedUI;
    const away = recs.filter(isLinkedElsewhere);
    const hideable = away.filter((r) => LU && LU.canHide(r));
    const stuck = away.filter((r) => !hideable.includes(r));
    if (stuck.length) { explainLinkedElsewhere(stuck, recs.length); return; }
    const rest = recs.filter((r) => !away.includes(r));
    const del = () => { if (rest.length) askWhereToDelete(rest).then((asked) => { if (!asked) bulkDeletePlain(rest); }); };
    if (hideable.length) askToHide(hideable, del); else del();
  }

  /**
   * Deleting a linked model in a shop that syncs: its record stays, for another computer may link the same
   * file (settings never sync, so neither sees the other's link). Only this computer stops showing it.
   */
  function askToHide(recs, then) {
    const names = `<ul class="pf-del-list">${recs.slice(0, 8).map((r) => `<li>${escapeHtml(r.name || r.originalName || r.id)}</li>`).join('')}
        ${recs.length > 8 ? `<li class="pf-del-more">${escapeHtml(t('plib.and_n_more', { n: String(recs.length - 8) }))}</li>` : ''}</ul>`;
    openFormModal({
      title: t('plib.linked_hide_title'), sizeLg: false, saveLabel: t('plib.linked_hide_btn'),
      bodyHtml: `<p>${escapeHtml(t('plib.linked_hide_ask', { n: String(recs.length) }))}</p>${names}`,
      onSave() {
        const ids = recs.map((r) => r.id);
        global.KhaytLinkedUI.hide(ids);
        ids.forEach((id) => _selected.delete(id));
        renderPrintFiles();
        toast(t('plib.linked_hidden', { n: String(ids.length) }), 'success', 9000);
        // The question about the others opens once this window has closed.
        if (then) setTimeout(then, 0);
      },
    });
  }

  function bulkDeletePlain(recs) {
    const n = recs.length;
    openFormModal({
      title: t('plib.bulk_del_title') || 'Delete the selected files',
      sizeLg: false,
      saveLabel: (t('plib.bulk_del_btn', { n: String(n) }) || `Delete ${n} files`),
      bodyHtml: `<p>${escapeHtml((t('plib.bulk_del_confirm', { n: String(n) })
        || `Remove ${n} print files and everything they hold on disk? This cannot be undone.`))}</p>

        <ul class="pf-del-list">${recs.slice(0, 8).map((r) => `<li>${escapeHtml(r.name || r.originalName || r.id)}</li>`).join('')}
        ${n > 8 ? `<li class="pf-del-more">${escapeHtml(t('plib.and_n_more', { n: String(n - 8) }) || `…and ${n - 8} more`)}</li>` : ''}</ul>`,
      async onSave() {
        const hub = api();
        let allGone = true, removed = 0;
        for (const rec of recs) {
          if (hub && hub.printLibList && hub.printLibDelete) {
            try {
              const files = await hub.printLibList(rec.id);
              for (const f of (files || [])) if ((await hub.printLibDelete(f.fullPath)) === false) allGone = false;
            } catch (e) { console.error('printLibDelete:', e); allGone = false; }
          }
          removed++;
        }
        const ids = new Set(recs.map((r) => r.id));
        printFiles = (printFiles || []).filter((r) => !ids.has(r.id));
        _selected.clear();
        saveAll();
        renderPrintFiles();
        if (allGone) toast(t('plib.bulk_deleted', { n: String(removed) }) || `${removed} files deleted`, 'success');
        else toast((t('plib.delete_partial') || 'Removed from the library, but some files could not be deleted from disk'), 'error', 7000);
      },
    });
  }

  /* Bed Ready's MakerRun panel (renderer/bedready-makerrun.js), through an
   * accessor: Khayt does not load it, so the menu item simply is not drawn
   * there, and nothing here reads the global bare. */
  function _MR() {
    const m = (typeof window !== 'undefined' && window.BedReadyMakerRun) || null;
    return m && typeof m.publish === 'function' ? m : null;
  }

  /* The duplicate index for ONE render's cards (matchesFor). Built from the
   * library as it is at this render and dropped after it, so nothing outside
   * the render (a dialog, a later edit) can read a stale one. */
  let _dupMatch = null;
  function cardsWithOneIndex(recs) {
    const mi = MI();
    _dupMatch = mi && typeof mi.matcher === 'function' ? mi.matcher(printFiles || []) : null;
    try { return recs.map(cardHtml).join(''); } finally { _dupMatch = null; }
  }

  function cardHtml(rec) {
    const prof = rec.slicerProfileId && (slicerProfiles || []).find((s) => s.id === rec.slicerProfileId);
    return `
      <div class="pf-card${_selectMode && _selected.has(rec.id) ? ' is-picked' : ''}" data-id="${escapeHtml(rec.id)}">
        <!-- Not wrapped in a <label>: a label click forwards a SECOND click to
             the input, so the handler ran twice and the card never changed. The
             box is sized in CSS to be a real target instead. -->
        ${_selectMode ? `<input type="checkbox" class="pf-pick" data-act="pf-pick" data-id="${escapeHtml(rec.id)}"${_selected.has(rec.id) ? ' checked' : ''} title="${escapeHtml(t('plib.pick') || 'Select this file')}" aria-label="${escapeHtml(t('plib.pick') || 'Select this file')}">` : ''}
        <button class="pf-fav ${rec.favorite ? 'on' : ''}" data-act="pf-fav" data-id="${escapeHtml(rec.id)}" title="${escapeHtml(t('plib.favorite') || 'Favorite')}">${rec.favorite ? '★' : '☆'}</button>
        ${thumbHtml(rec)}
        <div class="pf-body">
          <div class="pf-name" title="${escapeHtml(rec.originalName || rec.name)}">${escapeHtml(rec.name || rec.originalName || 'Untitled')}</div>
          <div class="pf-chips">${metaChips(rec)}</div>
          ${fitChipsHtml(rec)}
          ${global.KhaytLinkedUI ? global.KhaytLinkedUI.badgeHtml(rec) : ''}
          ${platesHtml(rec)}
          ${partsListHtml(rec)}
          ${colorDotsHtml(rec)}
          ${prof ? `<div class="pf-prof">${_bi('nozzle', '🛠')}${escapeHtml(prof.name)}</div>` : ''}
          ${rec.testedNotes ? `<div class="pf-notes">${escapeHtml(rec.testedNotes)}</div>` : ''}
          ${(() => {
            /* Where this print is filed, and what it is. Both are buttons that
             * FILTER — the fastest way to "show me the rest of the Saudi Kings"
             * is the chip on the king you are already looking at. */
            const g = groupOf(rec), c = categoryOf(rec);
            const tags = Array.isArray(rec.tags) ? rec.tags : [];
            if (!g && !c && !tags.length) return '';
            const chip = (act, attr, val, icon, title, on) =>
              `<button type="button" class="pf-folder ${on ? 'on' : ''}" data-act="${act}" ${attr}="${escapeHtml(val)}" title="${escapeHtml(title)}">${icon}${escapeHtml(val)}</button>`;
            return '<div class="pf-tags">'
              + (g ? chip('pf-folder', 'data-folder', g, _bi('folder', '🗂'), t('plib.group') || 'Group',
                          _folderFilter && _folderFilter.toLowerCase() === g.toLowerCase()) : '')
              + (c ? chip('pf-cat', 'data-cat', c, _bi('board', '▦'), t('plib.category') || 'Category',
                          _catFilter && _catFilter.toLowerCase() === c.toLowerCase()) : '')
              + tags.map((tg) => `<button type="button" class="pf-tag ${_tagFilter && _tagFilter.toLowerCase() === String(tg).toLowerCase() ? 'on' : ''}" data-act="pf-tag" data-tag="${escapeHtml(tg)}">${escapeHtml(tg)}</button>`).join('')
              + '</div>';
          })()}
          ${duplicateLine(rec)}
          ${recommendedLine(rec)}
          ${(rec.timesPrinted || rec.timesFailed) ? `<div class="pf-history" title="${escapeHtml(t('plib.history_title') || 'Print history')}">${_bi('printer', '🖨')}${(rec.timesPrinted || 0)}× ${escapeHtml(t('plib.printed') || 'printed')}${rec.timesFailed ? ` · ${rec.timesFailed} ${escapeHtml(t('plib.failed') || 'failed')}` : ''}${rec.lastPrinted ? ` · ${escapeHtml(t('plib.last') || 'last')} ${escapeHtml(fmtPfDate(rec.lastPrinted))}` : ''}</div>` : ''}
          ${(() => {
            /* The versions of this print, as a row of choices. Picking one
             * changes what the card describes — its files, and the time and
             * weight it is quoted from — because that is what a version IS. */
            const V = _V();
            if (!V || !V.hasVersions(rec)) return '';
            const active = V.activeVersion(rec);
            return `<div class="pf-versions" role="group" aria-label="${escapeHtml(t('plib.versions') || 'Versions')}">`
              + V.versionsOf(rec).map((v, i) => {
                  const label = v.name || (t('plib.version_n', { n: String(i + 1) }) || `Version ${i + 1}`);
                  const on = active && String(active.id) === String(v.id);
                  return `<button type="button" class="pf-verchip ${on ? 'on' : ''}" data-act="pf-version" data-id="${escapeHtml(rec.id)}" data-ver="${escapeHtml(v.id)}" aria-pressed="${on ? 'true' : 'false'}">${escapeHtml(label)}</button>`;
                }).join('')
              + '</div>';
          })()}
          ${Array.isArray(rec.converted) && rec.converted.length && !(_V() && _V().hasVersions(rec)) ? `<div class="pf-converted">${rec.converted.map((c) => `
            <div class="pf-conv-row">
              <span class="pf-conv-name" title="${escapeHtml(c.filename)}">${_bi('convert', '🔄')}${escapeHtml(c.targetName || c.targetId || (t('conv.convert_short') || 'Converted'))}</span>
              <button class="btn small ghost icon" data-act="pf-conv-open" data-id="${escapeHtml(rec.id)}" data-fn="${escapeHtml(c.filename)}" title="${escapeHtml(t('plib.open_slicer') || 'Open in slicer')}">${_bi('printer', '🖨')}</button>
              <button class="btn small ghost danger icon" data-act="pf-conv-del" data-id="${escapeHtml(rec.id)}" data-fn="${escapeHtml(c.filename)}" aria-label="${escapeHtml(t('common.delete') || 'Delete')}" title="${escapeHtml(t('common.delete') || 'Delete')}">${_bi('trash', '🗑')}</button>
            </div>`).join('')}</div>` : ''}
        </div>
        <!-- ONE ROW SHAPE, WHATEVER THIS FILE CAN DO.
             Ten buttons wrapped here, and two cards side by side wrapped at
             different points, so nothing lined up across the grid and one card
             ended with a lone bin on a row of its own. What a record can do now
             changes the MENU; the row is always: the thing you came to do, the
             two things you do after every print, and everything else. -->
        <div class="act">
          <button class="btn small primary" data-act="pf-slice" data-id="${escapeHtml(rec.id)}">${_bi('printer', '🖨')}${escapeHtml(t('plib.open_slicer') || 'Open in slicer')}</button>
          <button class="btn small ghost icon" data-act="pf-log-print" data-id="${escapeHtml(rec.id)}" aria-label="${escapeHtml(t('plib.log_print') || 'Log a successful print')}" title="${escapeHtml(t('plib.log_print') || 'Log a successful print')}">${_bi('check', '✓')}</button>
          <button class="btn small ghost icon" data-act="pf-log-fail" data-id="${escapeHtml(rec.id)}" aria-label="${escapeHtml(t('plib.log_fail') || 'Log a failed print')}" title="${escapeHtml(t('plib.log_fail') || 'Log a failed print')}">${_bi('cross', '✗')}</button>
          <details class="ovf act-end">
            <summary class="btn small ghost icon" role="button" aria-label="${escapeHtml(t('common.more') || 'More actions')}" title="${escapeHtml(t('common.more') || 'More actions')}">${_bi('more', '⋯', 16)}</summary>
            <div class="ovf-menu">
              <button data-act="pf-setups" data-id="${escapeHtml(rec.id)}">${_bi('nozzle', '🛠')}${escapeHtml(t('setup.title') || 'Settings that worked')}</button>
              ${typeof openModelViewer === 'function' && /^(stl|3mf)$/i.test(rec.sourceFile?.ext || '') ? `<button data-act="pf-view3d" data-id="${escapeHtml(rec.id)}">${_bi('cube', '🧊')}${escapeHtml(t('plib.view3d') || 'View in 3D')}</button>` : ''}
              ${!rec.geometryKey ? `<button data-act="pf-identify" data-id="${escapeHtml(rec.id)}" title="${escapeHtml(t('plib.identify_hint') || 'Let Khayt recognise this model when you print it again')}">${_bi('search', '🔎')}${escapeHtml(t('plib.identify') || 'Identify')}</button>` : ''}
              ${_SIM() ? `<button data-act="pf-similar" data-id="${escapeHtml(rec.id)}" title="${escapeHtml(t('plib.sim_help'))}">${_bi('search', '🔎')}${escapeHtml(t('plib.sim_find'))}</button>` : ''}
              ${Array.isArray(rec.colors) && rec.colors.filter((c) => c && c.hex).length > 1 ? `<button data-act="pf-plan" data-id="${escapeHtml(rec.id)}">${_bi('palette', '🎨')}${escapeHtml(t('plan.title') || 'Plan colours')}</button>` : ''}
              ${rec.sourceFile?.ext === '3mf' ? `<button data-act="pf-convert" data-id="${escapeHtml(rec.id)}">${_bi('convert', '🔄')}${escapeHtml(t('conv.convert_short') || 'Convert')}</button>` : ''}
              <button data-act="pf-add-parts" data-id="${escapeHtml(rec.id)}" title="${escapeHtml(t('plib.add_parts_hint') || 'A print can be several files — a head, two arms, a torso')}">${_bi('plus', '＋')}${escapeHtml(t('plib.add_parts') || 'Add files to this print')}</button>
              <button data-act="pf-edit" data-id="${escapeHtml(rec.id)}">${_bi('pencil', '✏')}${escapeHtml(t('common.edit') || 'Edit')}</button>
              ${_MR() && rec.sourceFile ? `<button data-act="pf-mr-publish" data-id="${escapeHtml(rec.id)}">${_bi('cloud', '☁')}${escapeHtml(t('mr.publish_menu'))}</button>` : ''}
              <!-- Under a rule and last: delete used to sit one button along
                   from "Open in slicer". -->
              <div class="ovf-sep"></div>
              <button class="danger" data-act="pf-del" data-id="${escapeHtml(rec.id)}">${_bi('trash', '🗑')}${escapeHtml(t('common.delete') || 'Delete')}</button>
            </div>
          </details>
        </div>
      </div>`;
  }

  let _query = '';
  let _tagFilter = ''; // active tag filter (empty = all)
  let _archived = false; // true = only the models archived on the Mac
  /* "In neither" is its OWN ATTRIBUTE, not a magic value in the name attribute.
   *
   * This was `'\u0000unfiled'`, written into `data-folder` — and the HTML
   * tokenizer replaces U+0000 in an attribute value with U+FFFD, so what came
   * back off `dataset` was `'\uFFFDunfiled'` and never equalled the sentinel it
   * was compared against. The Unfiled chip set a filter matching no group,
   * normalizeFilters quietly reset it, and the grid redrew identical to All. It
   * has never worked, and adding a Category axis doubled it into two dead chips.
   *
   * Verified in a real parser: `fffd,75,6e,66,69,6c,65,64`.
   *
   * A separate attribute cannot collide with a name and cannot be mangled. The
   * value still travels in code, where a string is a string. */
  const UNFILED = '\u2400unfiled';   // in code only; never written to markup
  let _folderFilter = ''; // '' = all, UNFILED = no group, else group name
  let _catFilter = '';    // the other axis; the two narrow together
  /* Ranges and Fits (parity item 8A, Figma 7Iqw0GcrLLRW7CLDEhTa1P 178:151): the
   * Mac's LibraryQuery.Ranges and its Fits <machine>, through lib/library-ranges.js
   * and lib/library-fit-chips.js — never a second rule here. */
  let _ranges = null;     // KhaytLibraryRanges.empty() once the lib is loaded
  let _fitsOn = '';       // a machine id: only the tiles that carry its chip
  /* Smart folders and saved searches (parity item 8B, Figma 182:152): the Mac's
   * LibrarySmartFolder and LibrarySavedSearch through lib/library-saved-searches.js,
   * kept in settings.librarySavedSearches in the Mac's shape (settings do not sync;
   * the shape is shared so a book opened by the other app keeps its searches). */
  let _smart = '';        // a built-in's query flag (readyAnywhere | neverPrinted | noFigures | inCatalogue), or ''
  let _openSearch = '';   // the saved search on screen, by id
  let _editSearch = '';   // the one "Edit Search" opened: Update Search writes the bar back into it
  let _menuFor = '';      // the saved search whose ⋯ menu is open
  let _nameMode = 'save'; // what the name popover does: 'save' | 'rename'
  /** Two filter values meaning the same thing. UNFILED compares exactly; a name
   *  compares the way the rest of this file compares names. */
  const sameFilter = (a, b) => (a === UNFILED || b === UNFILED)
    ? a === b
    : String(a || '').toLowerCase() === String(b || '').toLowerCase();
  /* ── WORKING ON MANY FILES AT ONCE ────────────────────────────────────────
   * Groups and categories are worth nothing at scale without this: filing two
   * hundred kings one dialog at a time is not filing them. Selection is by
   * RECORD ID and survives the filter changing, deliberately — the way you
   * select a big set is to narrow to part of it, take all of that, narrow to
   * the next part, and take that too. The bar always says how many are held,
   * including the ones no longer on screen. */
  let _selectMode = false;
  const _selected = new Set();
  /* ── HOW MANY CARDS ARE ACTUALLY DRAWN ────────────────────────────────────
   * Measured, not guessed: painting every card takes 95 ms at 400 records and
   * 701 ms at 3,415 — and that is paid on every filter press, every star, and
   * every round of the thumbnail migration. Nearly a second of frozen window
   * for a library the size of a real one.
   *
   * So a page is drawn and the rest arrives as you reach it. The number is not
   * a limit on anything: search and the filters narrow the WHOLE library first
   * (0.2-1.0 ms per thousand), and it is the painting that costs. */
  const PAGE = 120;
  let _page = PAGE;
  let _view = 'library'; // 'library' | 'gallery'

  // Finished-prints gallery: a photo-forward showcase of every print file you've
  // added a photo to, with its material, tested settings and print tally. A local
  // personal portfolio — nothing to sell, just what you've made and how.
  /**
   * What the list is showing right now, whichever view is on.
   *
   * ONE definition. The gallery filtered `printFiles` for a photo while
   * showMore asked `filtered(_query)` how much there was, so the two could
   * disagree about what "the rest" even is — and a paged list where the page and
   * the count are computed in different places is a bug waiting for whoever
   * adds the third view.
   */
  function visibleRows() {
    return _view === 'gallery'
      ? pool().filter((r) => r.userPhoto)
      : filtered(_query);
  }

  function galleryHtml() {
    const shots = visibleRows();
    if (!shots.length) {
      return `<div class="pf-empty">${escapeHtml(t('plib.gallery_empty') || 'No print photos yet — add a photo to a print file to start your gallery.')}</div>`;
    }
    /* Paged like the library, and for a sharper reason: every figure here holds
     * a FULL PHOTO, not a 320px preview. Drawing a thousand of them at once is
     * a thousand images decoded before anything appears. */
    const painted = shots.slice(0, _page);
    const more = shots.length - painted.length;
    const tail = more > 0 ? `<div class="pf-more" id="pfMore">
        <button class="btn ghost small" data-act="pf-more">${escapeHtml(t('plib.show_more', { n: String(Math.min(more, PAGE)) }))}</button>
        <span class="pf-more-n">${escapeHtml(t('plib.n_of_m', { n: String(painted.length), m: String(shots.length) }))}</span>
      </div>` : '';
    return `<div class="pf-gallery">${painted.map((r) => `
      <figure class="pf-shot" data-act="pf-edit" data-id="${escapeHtml(r.id)}" title="${escapeHtml(t('common.edit') || 'Edit')}">
        <img src="${safeImageSrc(r.userPhoto)}" alt="${escapeHtml(r.name || '')}" loading="lazy">
        <figcaption>
          <div class="pf-shot-name">${escapeHtml(r.name || r.originalName || 'Untitled')}</div>
          <div class="pf-shot-meta">
            ${r.material ? `<span>${escapeHtml(r.material)}</span>` : ''}
            ${(r.timesPrinted || r.timesFailed) ? `<span>${_bi('printer', '🖨')}${(r.timesPrinted || 0)}×${r.timesFailed ? ` · ${r.timesFailed} ${escapeHtml(t('plib.failed') || 'failed')}` : ''}</span>` : ''}
          </div>
          ${r.testedNotes ? `<div class="pf-shot-notes">${escapeHtml(r.testedNotes)}</div>` : ''}
        </figcaption>
      </figure>`).join('')}</div>${tail}`;
  }

  // Inner HTML of the results area only (grid / gallery / empty state). Kept separate from the
  // header + search box so a keystroke re-renders just the list, leaving the <input> — and its
  // caret — untouched.
  // Drop a folder/tag filter that no longer matches any file (e.g. its last file was re-foldered or
  // deleted) so the grid can't get stuck on an empty, unclearable filter.
  function normalizeFilters() {
    // The last archived model brought back (or gone) leaves no Archived view to stand in.
    const la = _LA();
    if (_archived && !(la && la.archivedCount(printFiles) > 0)) _archived = false;
    const list = pool();
    if (_folderFilter === UNFILED) { if (!list.some((r) => !groupOf(r))) _folderFilter = ''; }
    else if (_folderFilter && !list.some((r) => groupOf(r).toLowerCase() === _folderFilter.toLowerCase())) _folderFilter = '';
    if (_catFilter === UNFILED) { if (!list.some((r) => !categoryOf(r))) _catFilter = ''; }
    else if (_catFilter && !list.some((r) => categoryOf(r).toLowerCase() === _catFilter.toLowerCase())) _catFilter = '';
    if (_tagFilter && !list.some((r) => (r.tags || []).some((tg) => tg.toLowerCase() === _tagFilter.toLowerCase()))) _tagFilter = '';
  }

  function listInnerHtml() {
    normalizeFilters();
    const hasHub = !!(api() && api().printLibPick);
    const isGallery = _view === 'gallery';
    const rows = visibleRows();
    const total = pool().length;
    if (!hasHub) return `<div class="pf-empty">${escapeHtml(t('plib.desktop_only') || 'The print-file library is available in the desktop app.')}</div>`;
    // Linked models this computer doesn't show: said at the end, with the way back (renderer/linked-folders-ui.js).
    const LU = global.KhaytLinkedUI;
    const hiddenLine = LU && LU.hiddenLineHtml ? LU.hiddenLineHtml() : '';
    if (isGallery) return galleryHtml() + hiddenLine;
    if (_healthOpen) return healthHtml();
    const painted = rows.slice(0, _page);
    const more = rows.length - painted.length;
    const grid = rows.length
      ? `<div class="pf-grid">${cardsWithOneIndex(painted)}</div>`
        + (more > 0 ? `<div class="pf-more" id="pfMore">
             <button class="btn ghost small" data-act="pf-more">${escapeHtml(t('plib.show_more', { n: String(Math.min(more, PAGE)) }))}</button>
             <span class="pf-more-n">${escapeHtml(t('plib.n_of_m', { n: String(painted.length), m: String(rows.length) }))}</span>
           </div>` : '')
      : `<div class="pf-empty">${escapeHtml(total ? ((_tagFilter || _folderFilter || _catFilter || _fitsOn || _smart || (_RG() && _RG().isActive(_rangesNow()))) ? (t('plib.no_filter_match') || 'No files match this filter.') : (t('plib.no_match') || 'No files match your search.')) : (t('plib.empty') || 'No print files yet. Add your first STL, 3MF or G-code file.'))}</div>`;
    return focusBarHtml() + smartBarHtml() + archivedBarHtml() + fileBarHtml('group') + fileBarHtml('category') + tagBarHtml() + fitsBarHtml() + groupHeadHtml() + grid + hiddenLine;
  }

  /** Drop from the selection whatever the current filter, search or view
   *  hides. Called after every redraw of the list, so a selection can never
   *  hold a file the shop cannot see. */
  function pruneSelectionToShown() {
    if (!_selected.size) return;
    const shown = new Set(filtered(_query).map((r) => r.id));
    for (const id of [..._selected]) if (!shown.has(id)) _selected.delete(id);
  }

  function renderList() {
    _passMemo = null; // a fresh pass: a click handler may have just changed the book
    const list = document.getElementById('pfList');
    if (list) list.innerHTML = listInnerHtml();
    pruneSelectionToShown();
    // The pictures for WHAT WAS JUST DRAWN. This asked for every match — 3,415
    // thumbnails off disk to fill in 120 cards, on every keystroke.
    warmThumbs(visibleRows().slice(0, _page));
    warmGroupPictures();
    watchForMore();
    /* The bar lives OUTSIDE #pfList, so narrowing the grid left its count
     * speaking for the old filter: "Select all 3,415 shown" over seven kings,
     * and "Clear these" when none of the seven were held. The count being
     * trustworthy is the entire reason that bar says a number. */
    renderBulkBar();
  }

  /* Growing the page as you reach the bottom, so nothing needs pressing. The
   * button stays: an observer that never fires (no layout, a hidden tab) must
   * not be the only way to see the rest of a library. */
  let _moreObserver = null;
  function watchForMore() {
    if (_moreObserver) { _moreObserver.disconnect(); _moreObserver = null; }
    const sentinel = document.getElementById('pfMore');
    if (!sentinel || typeof IntersectionObserver !== 'function') return;
    _moreObserver = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) showMore();
    }, { rootMargin: '600px' });
    _moreObserver.observe(sentinel);
  }

  function showMore() {
    if (_page >= visibleRows().length) return;
    _page += PAGE;
    /* The cache has to hold what is PAINTED, or every repaint re-reads the
     * whole page off disk and the batch evicts the front of itself as it lands.
     * At 600 painted cards against a 300-entry cache, starring one file re-read
     * 300 thumbnails — the cost paging exists to remove. */
    growThumbCache(_page);
    renderList();
  }

  /** Back to one page. Every filter, search or view change starts at the top. */
  function resetPage() { _page = PAGE; growThumbCache(PAGE); }

  /* ── A RECORD'S COLOURS ARE THE PRINT'S, NOT THE PRINTER'S ──────────────
   *
   * Until reader 2 an unsliced 3MF's colours were project_settings'
   * filament_colour: the spools LOADED when it was saved, four on a U1
   * whatever the model needs (vegueta22: 8 shown, 5 printed). The rule now
   * names only the slots the print uses (lib/thumbnail-extract.js), and the
   * records the old one wrote are read again where their file is here —
   * once a session, one at a time, in the converter's worker.
   *
   * One rule for every app: KhaytThumb (lib/thumbnail-extract.js) names the
   * current reader and puts a read on a record. A read that cannot name the
   * slots stamps the record and leaves its colours: a re-read never empties
   * what was there, and keeps a slice's grams where the colour is still there.
   * The Mac runs the same copy (test/thumbnail-apply-colours.test.js). */
  const Thumb = () => (typeof KhaytThumb !== 'undefined' ? KhaytThumb : null);
  const coloursStale = (rec) => { const T = Thumb(); return !!T && T.coloursStale(rec); };
  const applyColours = (rec, r) => { const T = Thumb(); return !!T && T.applyColours(rec, r).changed; };
  let _coloursSweep = null;
  function sweepColours() {
    const hub = api();
    if (_coloursSweep || !hub || !hub.printColours) return;
    _coloursSweep = (async () => {
      const stale = (printFiles || []).filter((r) => r && r.sourceFile && r.sourceFile.ext === '3mf' && coloursStale(r));
      let changed = 0;
      for (const rec of stale) {
        let full = null;
        try { full = await resolveModelPath(rec); } catch (_) { full = null; }
        if (!full) continue; // not on this computer: read when it is
        let r = null;
        try { r = await hub.printColours(full); } catch (_) { r = null; }
        if (!r || !r.ok) continue;
        // What a file is printed in is not an edit to the print: updatedAt stays.
        if (applyColours(rec, r)) { changed++; if (changed % 25 === 0) saveAll(); }
        await new Promise((res) => setTimeout(res, 20));
      }
      if (changed) { saveAll(); renderPrintFiles(); }
    })().catch(() => {});
  }

  function renderPrintFiles() {
    _passMemo = null; // a fresh pass: the book may have changed since the last one
    if (!_coloursSweep) setTimeout(sweepColours, 5000);
    if (!renderPrintFiles._vlAsked) { renderPrintFiles._vlAsked = true; refreshVaultLinksOn(); }
    // Older multi-plate 3MFs get their corrected totals, once, after the library shows.
    if (!_plateRescanDone) setTimeout(rescanOldPlates, 3000);
    const el = document.getElementById('printfiles-tab');
    if (!el) return;
    wirePfDrop();
    const hasHub = !!(api() && api().printLibPick);
    const isGallery = _view === 'gallery';
    /* THE LIST IS BUILT FIRST, AND SITS SECOND.
     *
     * listInnerHtml() runs normalizeFilters(), which drops a filter that no
     * longer matches anything. Inlined in the template below, the bar was built
     * in source order — against the filter that was about to be dropped. Clear
     * the group of every selected file and it read "Select all 0 shown" over a
     * grid of the whole library, and the first press of that button did nothing,
     * because pickAllShown re-read the same stale filter. The second press
     * worked.
     *
     * The bar still renders above the grid; only the ORDER OF EVALUATION moved. */
    const listHtml = listInnerHtml();
    pruneSelectionToShown();
    const bulkBar = bulkBarHtml();
    el.innerHTML = `
      <div class="pf-wrap">
        <div class="pf-head">
          <div>
            <h2 class="pf-title">${escapeHtml(t('tab.printfiles') || 'Print Files')}</h2>
            <p class="pf-sub">${escapeHtml(t('plib.subtitle') || 'Your STL, 3MF and G-code library — previews, tested settings, open in your slicer.')}</p>
          </div>
          <div class="pf-head-actions">
            <div class="pf-view-toggle" role="group" aria-label="${escapeHtml(t('plib.view') || 'View')}">
              <button class="pf-view-btn ${isGallery ? '' : 'on'}" data-act="pf-view-library" aria-pressed="${!isGallery}">${escapeHtml(t('plib.view_library') || 'Library')}</button>
              <button class="pf-view-btn ${isGallery ? 'on' : ''}" data-act="pf-view-gallery" aria-pressed="${isGallery}">${escapeHtml(t('plib.view_gallery') || 'Gallery')}</button>
            </div>
            ${isGallery ? '' : `<input type="search" id="pfSearch" class="pf-search" placeholder="${escapeHtml(t('common.search') || 'Search')}" value="${escapeHtml(_query)}" aria-label="${escapeHtml(t('common.search') || 'Search')}">`}
            ${isGallery ? '' : `<button class="btn ghost${_selectMode ? ' state-on' : ''}" data-act="pf-select-toggle" aria-pressed="${_selectMode}" title="${escapeHtml(t('plib.select_hint') || 'Work on several files at once — group, categorise, tag or delete them together')}">${_bi('check', '✓')}${escapeHtml(t('plib.select') || 'Select')}</button>`}
            ${isGallery || !_LH() ? '' : `<button class="btn ghost${_healthOpen ? ' state-on' : ''}" data-act="pf-health" aria-pressed="${_healthOpen}">${_bi('check', '✓')}${escapeHtml(t('plib.lh_title'))}</button>${duplicatesButton()}`}
            ${typeof openCalibration === 'function' ? `<button class="btn ghost" data-act="pf-calibrate">${_bi('target', '🎯')}${escapeHtml(t('plib.calibrate') || 'Calibrate')}</button>` : ''}
            ${_cloudOn() ? `<button class="btn ghost" data-act="pf-sync" title="${escapeHtml(t('plib.sync_hint') || 'Push this library to Khayt Cloud now, instead of waiting for the next automatic sync.')}">${_bi('cloud', '☁')}${escapeHtml(t('plib.sync') || 'Sync')}</button>` : ''}
            <button class="btn primary" data-act="pf-add" ${hasHub ? '' : 'disabled'} title="${escapeHtml(t('plib.add_multi_hint') || 'Add one or more files — select several at once')}">＋ ${escapeHtml(t('plib.add') || 'Add file')}</button>
          </div>
        </div>
        <div id="pfBulk">${bulkBar}</div>
        <div id="pfList">${listHtml}</div>
      </div>`;

    el.onclick = onClick;
    el.onchange = onRangeChange;
    el.oninput = onSearchNameInput;
    el.onkeydown = onSearchNameInput;
    const search = document.getElementById('pfSearch');
    /* DEBOUNCED, because a keystroke re-renders the whole grid.
     *
     * Filtering is not the cost — measured at 0.2-1.0 ms over a thousand
     * records. Putting the result in the DOM is: 41 ms at a thousand cards,
     * 79 ms at two thousand, and it was paid on EVERY keystroke with nothing
     * between. The worst case is not typing but backspacing to empty, which
     * re-renders every card in the library each time a character goes.
     *
     * 120 ms is under the ~150 ms at which a pause starts to feel like lag, and
     * long enough that an ordinary typing speed renders once at the end rather
     * than once per letter. */
    if (search) {
      let _searchTimer = null;
      search.oninput = (e) => {
        _query = e.target.value;
        if (_searchTimer) clearTimeout(_searchTimer);
        _searchTimer = setTimeout(() => { _searchTimer = null; resetPage(); renderList(); }, 120);
      };
    }
    /* This builds the tab's markup itself rather than going through renderList,
     * so the two things renderList does AFTER writing the DOM have to happen
     * here too. They did not: on a fresh render the pictures were never fetched
     * and the observer that grows the page was never attached, so the first
     * screen a shop sees had thumbnails that filled in only after some other
     * action and a list that stopped at 120 until the button was pressed.
     *
     * Found by looking at a screenshot — the E2E pressed the button, which
     * works, and never scrolled. */
    warmThumbs(visibleRows().slice(0, _page));
    warmGroupPictures();
    watchForMore();
  }

  /* ── LIBRARY HEALTH AND FIND SIMILAR ─────────────────────────────────────
   *
   * Ports of the Mac's (LibraryHealthView / Shop+LibraryHealth, and
   * Shop+LibrarySimilar). The rules are lib/library-health.js and
   * lib/library-similar.js — JavaScript twins of the Mac's Swift — and this
   * is only the facts in and the doors out. Every fix is a door the library
   * already has: Show is a filter, Measure is Identify's re-read, Make
   * Previews is the import's own thumbnail work, Locate is Identify's file
   * picker. Nothing is merged and nothing is removed from here.
   *
   * The disk is asked ASYNC and a few at a time: one hub:printlib-list per
   * model, eight in flight, never on render. A library of thousands is
   * checked when the panel is opened or Check Again is pressed, and the
   * grid keeps working meanwhile. */
  const _LH = () => (typeof window !== 'undefined' && window.KhaytLibraryHealth) || null;
  const _SIM = () => (typeof window !== 'undefined' && window.KhaytLibrarySimilar) || null;
  let _focus = null;        // {ids, label, note}: a Health group or a Find Similar on the grid
  let _healthOpen = false;
  let _healthGroups = null; // null while checking
  let _healthRun = 0;
  let _healthBusy = '';     // the kind a Measure / Make Previews is working through
  // The duplicate check: models never hashed, read in the background, one at a
  // time. Planned by lib/library-hash-plan.js from what the health check saw.
  const _HP = () => (typeof window !== 'undefined' && window.KhaytLibraryHashPlan) || null;
  const _healthSizes = new Map();   // id -> bytes on disk, from the health check
  let _hashPlan = null;             // { todo, later, skipped } or null
  let _hashRun = null;              // { done, total, stop } while a run is going

  const HEALTH_TEXT = {
    deletedByPlan: ['plib.lh_missing', 'plib.lh_missing_says'],
    missing: ['plib.lh_missing', 'plib.lh_missing_says'],
    unreachable: ['plib.lh_unreachable', 'plib.lh_unreachable_says'],
    onlineUnmeasured: ['plib.lh_online', 'plib.lh_online_says'],
    noFigures: ['plib.lh_no_figures', 'plib.lh_no_figures_says'],
    noPicture: ['plib.lh_no_picture', 'plib.lh_no_picture_says'],
    sameFile: ['plib.lh_same_file', 'plib.lh_same_file_says'],
    looksSame: ['plib.lh_looks_same', 'plib.lh_looks_same_says'],
    tooBig: ['plib.lh_too_big', 'plib.lh_too_big_says'],
    unorganised: ['plib.lh_unorganised', 'plib.lh_unorganised_says'],
    orphanProducts: ['plib.lh_orphans', 'plib.lh_orphans_says'],
  };
  const HEALTH_LIST_MAX = 8;
  const DRAWABLE = /^(stl|3mf|gcode|gco)$/i;

  function focusBarHtml() {
    if (!_focus) return '';
    const note = _focus.note ? `<p class="pf-focus-note">${escapeHtml(t(_focus.note))}</p>` : '';
    return `<div class="pf-folderbar pf-focusbar" role="group">`
      + `<span class="pf-folderchip on" id="pfFocusChip">${escapeHtml(_focus.label)} <span class="pf-tagchip-n">${_focus.ids.length}</span></span>`
      + `<button type="button" class="pf-tagchip pf-tagclear" data-act="pf-focus-clear">✕ ${escapeHtml(t('common.clear'))}</button>`
      + `</div>${note}`;
  }

  /** Put a list of ids on the grid, with every other narrowing off — the
   *  question is "these", not "these, within whatever was on before". */
  function setFocus(ids, label, note) {
    _focus = { ids, label, note: note || '' };
    _healthOpen = false;
    _query = ''; _tagFilter = ''; _folderFilter = ''; _catFilter = ''; _archived = false;
    // ...and the Fits row, the Ranges and any smart folder or saved search: "these 12"
    // means all 12, not the 3 of them a folder left open would let through.
    _fitsOn = ''; _ranges = null; _smart = ''; _openSearch = ''; _editSearch = '';
    resetPage();
    renderPrintFiles();
  }

  function findSimilar(id) {
    const S = _SIM(); if (!S) return;
    const la = _LA();
    const all = mine().filter(Boolean).map((r) => ({
      id: r.id, title: r.name || r.originalName || '', group: groupOf(r), tags: r.tags || [],
      contentHash: r.contentHash || null, geometryKey: r.geometryKey || null,
      archived: !!(la && la.isArchived(r)),
    }));
    const me = all.find((m) => m.id === id); if (!me) return;
    const matches = S.ranked(me, all);
    if (!matches.length) { toast(t('plib.sim_none', { name: me.title }), 'info'); return; }
    // An archived model is not on the grid; its matches are.
    setFocus((me.archived ? [] : [me.id]).concat(matches.map((m) => m.id)),
      t('plib.sim_chip', { name: me.title }),
      matches.some((m) => m.mirrorCaveat) ? 'plib.lh_mirror_note' : '');
  }

  // Set by "Duplicates · n" and a card's "Compare →": Health scrolls to its duplicate sections.
  let _healthFocus = null;
  function openHealth() { _healthOpen = true; renderPrintFiles(); checkHealth(); }
  function closeHealth() { stopHashCheck(); _healthOpen = false; _healthFocus = null; _healthRun++; renderPrintFiles(); }

  /** Where each model's bytes are: here, online (tiered or the Mac's marker),
   *  missing, or unreachable when the library folder itself is not there —
   *  an unplugged share is not a reason to call a thousand models gone. */
  async function healthPresence(recs) {
    const hub = api();
    const out = new Map();
    if (!hub || !hub.printLibList) { for (const r of recs) out.set(r.id, 'unknown'); return out; }
    let reachable = true;
    try {
      const st = hub.printLibStatus ? await hub.printLibStatus() : null;
      if (st && st.ok === false && (st.reason === 'missing' || st.reason === 'not-a-directory')) reachable = false;
    } catch (_) { /* asked again per model below */ }
    let next = 0;
    async function worker() {
      while (next < recs.length) {
        const r = recs[next++];
        // A file in a folder linked on another computer is not missing: it was never here.
        if (_LH() && _LH().linkedElsewhere(r)) { out.set(r.id, 'elsewhere'); continue; }
        const fn = r.sourceFile && r.sourceFile.filename;
        // No file named at all (made from a printer's history): nothing to be missing.
        if (!fn) { out.set(r.id, 'web'); continue; }
        if (!reachable) { out.set(r.id, 'unreachable'); continue; }
        let files = null;
        try { files = await hub.printLibList(r.id); } catch (_) { files = null; }
        if (!Array.isArray(files)) { out.set(r.id, 'unknown'); continue; }
        const f = files.find((x) => x && x.filename === fn);
        out.set(r.id, !f ? 'missing' : (f.online || f.tiered) ? 'online' : 'here');
        if (f && Number(f.size) > 0) _healthSizes.set(r.id, Number(f.size));
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, recs.length) }, worker));
    return out;
  }

  async function checkHealth() {
    const H = _LH(); if (!H) return;
    const run = ++_healthRun;
    _healthGroups = null;
    if (_healthOpen) renderList();
    const la = _LA();
    const recs = mine().filter((r) => r && r.id);
    // Archived models are put aside by the rule; their disk is not asked.
    const presence = await healthPresence(recs.filter((r) => !(la && la.isArchived(r))));
    if (run !== _healthRun) return;   // closed, or checked again, meanwhile
    const models = recs.map((r) => {
      const p = severalFiles(r) ? {} : r.parsed || {};
      const ext = String((r.sourceFile && r.sourceFile.ext) || '');
      return {
        id: r.id, title: r.name || r.originalName || '', presence: presence.get(r.id) || 'unknown',
        contentHash: r.contentHash || null, geometryKey: r.geometryKey || null,
        slicedMinutes: Number(p.printTimeMins) || null, slicedGrams: Number(p.filamentGrams) || null,
        tags: r.tags || [], category: categoryOf(r), archived: !!(la && la.isArchived(r)),
        notDuplicateOf: Array.isArray(r.notDuplicateOf) ? r.notDuplicateOf : [],
        hasPicture: DRAWABLE.test(ext)
          ? !!(r.thumb || r.userPhoto || (r.thumbFile && !_thumbUnavailable.has(r.id)))
          : undefined,
      };
    });
    const ms = (typeof machines !== 'undefined' && Array.isArray(machines)) ? machines : [];
    const ps = (typeof products !== 'undefined' && Array.isArray(products)) ? products : [];
    const HP = _HP();
    _hashPlan = HP ? HP.plan(recs.map((r) => ({
      id: r.id, filename: r.sourceFile && r.sourceFile.filename, size: _healthSizes.get(r.id),
      presence: presence.get(r.id), contentHash: r.contentHash || null,
      archived: !!(la && la.isArchived(r)), linked: !!(r.externalPath || r.archiveMember),
      // createdAt is a number on the desktop and an ISO string from the Mac.
      addedAt: (typeof r.createdAt === 'number' ? r.createdAt : Date.parse(r.createdAt)) || 0,
    }))) : null;
    _healthGroups = H.groups(models,
      ms.filter((m) => m && !m.retiredAt).map((m) => ({ id: m.id, kind: m.kind, bed: KhaytPrinterCatalog.bedOf(m) })),
      H.productFacts(ps));
    if (_healthOpen) { renderList(); scrollToDuplicates(); }
  }

  const recById = (id) => (printFiles || []).find((r) => r && r.id === id);
  const healthGroup = (kind) => (_healthGroups || []).find((g) => g.kind === kind);

  function healthHtml() {
    const head = `<div class="pf-health-head">
        <div><h3 class="pf-health-title">${escapeHtml(t('plib.lh_title'))}</h3>
        <p class="pf-sub">${escapeHtml(t('plib.lh_intro'))}</p></div>
        <div class="pf-health-actions">
          <button class="btn ghost small" data-act="pf-health-again" ${_healthGroups ? '' : 'disabled'}>${escapeHtml(t('plib.lh_check_again'))}</button>
          <button class="btn ghost small" data-act="pf-health-back">${escapeHtml(t('plib.lh_back'))}</button>
        </div></div>`;
    const hashLine = hashLineHtml();
    if (_healthGroups && hashLine) return `<div class="pf-health" id="pfHealth">${head}${hashLine}${_healthGroups.map(healthGroupHtml).join('')}</div>`;
    if (!_healthGroups) return `<div class="pf-health" id="pfHealth">${head}<div class="pf-empty" id="pfHealthChecking">${escapeHtml(t('plib.lh_checking'))}</div></div>`;
    if (!_healthGroups.length) return `<div class="pf-health" id="pfHealth">${head}<div class="pf-empty" id="pfHealthGood">${escapeHtml(t('plib.lh_all_good'))}</div></div>`;
    return `<div class="pf-health" id="pfHealth">${head}${_healthGroups.map(healthGroupHtml).join('')}</div>`;
  }

  /** "N models have never been checked for duplicates", with Check them /
   *  Stop. Reads and writes nothing until pressed. */
  function hashLineHtml() {
    if (_hashRun) {
      return `<div class="pf-hash-line" id="pfHashLine" role="status">`
        + `<span>${escapeHtml(t('plib.lh_hash_running', { done: String(_hashRun.done), n: String(_hashRun.total) }))}</span>`
        + `<button class="btn ghost small" data-act="pf-hash-stop">${escapeHtml(t('plib.lh_hash_stop'))}</button></div>`;
    }
    if (!_hashPlan || !_hashPlan.todo.length) return '';
    const n = _hashPlan.todo.length + _hashPlan.later;
    return `<div class="pf-hash-line" id="pfHashLine">`
      + `<span>${escapeHtml(t('plib.lh_hash_line', { n: String(n) }))}</span>`
      + `<button class="btn small" data-act="pf-hash-go">${escapeHtml(t('plib.lh_hash_go'))}</button></div>`;
  }

  /** Hash what the plan says, newest first, one file at a time. Writes ONLY
   *  contentHash (lib/library-hash-plan.js patchFor), saving as it goes, so a
   *  Stop or a quit loses at most the file being read and the next run picks
   *  up the rest. Never deletes, merges or moves anything. */
  async function runHashCheck() {
    const HP = _HP(); const hub = api();
    if (!HP || !hub || !hub.printLibHash || _hashRun || !_hashPlan) return;
    const todo = _hashPlan.todo.slice();
    const run = { done: 0, total: todo.length, stop: false };
    _hashRun = run; renderList();
    let unsaved = 0;
    try {
      for (const item of todo) {
        if (run.stop) break;
        let read = null;
        try { read = await hub.printLibHash(item.id, item.filename); } catch (_) { read = null; }
        if (run.stop) break;
        const rec = recById(item.id);
        const patch = read && read.ok ? HP.patchFor(rec, { contentHash: read.contentHash, filename: item.filename }) : null;
        if (patch) {
          rec.contentHash = patch.contentHash;
          rec.updatedAt = Date.now();
          if (++unsaved >= 10) { saveAll(); unsaved = 0; }
        }
        run.done++;
        if (_healthOpen) renderList();
      }
    } finally {
      if (unsaved) saveAll();
      _hashRun = null;
    }
    await checkHealth();
  }

  function stopHashCheck() {
    if (!_hashRun) return;
    _hashRun.stop = true;
    const hub = api();
    if (hub && hub.printLibHashStop) hub.printLibHashStop().catch(() => {});
  }

  function healthGroupHtml(g) {
    const [titleKey, saysKey] = HEALTH_TEXT[g.kind] || [g.kind, ''];
    const k = escapeHtml(g.kind);
    let items;
    if (g.kind === 'orphanProducts') {
      const ps = (typeof products !== 'undefined' && Array.isArray(products)) ? products : [];
      items = g.productIds.map((pid) => {
        const p = ps.find((x) => x && x.id === pid);
        return `<li>${escapeHtml((p && p.name) || pid)}</li>`;
      });
    } else {
      const dup = g.kind === 'sameFile' || g.kind === 'looksSame';
      const focusId = dup && _healthFocus ? _healthFocus.id : null;
      items = (dup ? focusedFirst(g) : g.modelIds).map((id) => {
        const r = recById(id);
        const name = (r && (r.name || r.originalName)) || id;
        const btn = g.kind === 'missing'
          ? `<button class="btn ghost small" data-act="pf-health-locate" data-id="${escapeHtml(id)}">${escapeHtml(t('plib.lh_locate'))}</button>`
          : `<button class="btn ghost small" data-act="pf-health-open" data-id="${escapeHtml(id)}">${escapeHtml(t('common.edit'))}</button>`;
        return `<li data-id="${escapeHtml(id)}"${focusId && id === focusId ? ' class="is-focus"' : ''}><span class="pf-hg-name">${escapeHtml(name)}</span>${btn}</li>`;
      });
    }
    const more = items.length > HEALTH_LIST_MAX
      ? `<li class="pf-hg-more">${escapeHtml(t('plib.lh_more', { n: String(items.length - HEALTH_LIST_MAX) }))}</li>` : '';
    const busy = _healthBusy === g.kind;
    const acts = [];
    if (g.kind !== 'orphanProducts') acts.push(`<button class="btn small" data-act="pf-health-show" data-kind="${k}">${escapeHtml(t('plib.lh_show'))}</button>`);
    if (g.kind === 'noFigures') acts.push(`<button class="btn small" data-act="pf-health-measure" data-kind="${k}" ${busy ? 'disabled' : ''}>${escapeHtml(t('plib.lh_measure'))}</button>`);
    if (g.kind === 'noPicture') acts.push(`<button class="btn small" data-act="pf-health-previews" data-kind="${k}" ${busy ? 'disabled' : ''}>${escapeHtml(t('plib.lh_make_previews'))}</button>`);
    if (g.kind === 'orphanProducts') acts.push(`<button class="btn small" data-act="pf-health-catalogue">${escapeHtml(t('plib.lh_catalogue'))}</button>`);
    return `<section class="pf-hg" data-kind="${k}">
        <div class="pf-hg-head"><h4 class="pf-hg-title">${escapeHtml(t(titleKey))}</h4><span class="pf-tagchip-n pf-hg-n">${g.count}</span></div>
        ${saysKey ? `<p class="pf-hg-says">${escapeHtml(t(saysKey))}</p>` : ''}
        ${g.kind === 'looksSame' ? `<p class="pf-hg-says">${escapeHtml(t('plib.lh_mirror_note'))}</p>` : ''}
        <ul class="pf-hg-list">${items.slice(0, HEALTH_LIST_MAX).join('')}${more}</ul>
        <div class="pf-hg-act">${acts.join('')}</div>
      </section>`;
  }

  function showHealthGroup(kind) {
    const g = healthGroup(kind); if (!g) return;
    const [titleKey] = HEALTH_TEXT[kind] || [kind];
    setFocus(g.modelIds.slice(), t(titleKey), kind === 'looksSame' ? 'plib.lh_mirror_note' : '');
  }

  /** Measure (re-read each file) or Make Previews (draw each again), one
   *  model at a time, then check again. The import's own work, not a copy. */
  async function healthFixEach(kind, what) {
    const g = healthGroup(kind); if (!g || _healthBusy) return;
    _healthBusy = kind; renderList();
    try {
      for (const id of g.modelIds) {
        const rec = recById(id); if (!rec) continue;
        // The picture only: rebuildThumb is the card's own way back to a preview.
        if (what === 'preview') { await rebuildThumb(rec); continue; }
        const full = await resolveModelPath(rec);
        if (!full) continue;
        if (what === 'measure') rec.geometryKey = null;   // a stale key is worse than none
        await enrichPrintFile(rec, full);
      }
    } finally { _healthBusy = ''; }
    await checkHealth();
  }

  /** A missing model: the shop points at its file, through Identify's picker. */
  async function healthLocate(id) {
    await identifyPrintFile(id);
    if (_healthOpen) await checkHealth();
  }

  function onClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    switch (btn.dataset.act) {
      case 'pf-add':   addPrintFile(); break;
      case 'pf-sync':  syncLibraryNow(); break;
      case 'pf-calibrate': if (typeof openCalibration === 'function') openCalibration(); break;
      case 'pf-slice': openInSlicer(id); break;
      case 'pf-view3d': view3d(id); break;
      case 'pf-edit':  editPrintFile(id); break;
      case 'pf-gp-set': hideGroupPicMenus(); if (_folderFilter && _folderFilter !== UNFILED) chooseGroupPicture(_folderFilter); break;
      case 'pf-gp-model': hideGroupPicMenus(); if (_folderFilter && _folderFilter !== UNFILED && mayEditGroups()) applyGroupCover(_folderFilter, { model: id }); break;
      case 'pf-gp-remove': hideGroupPicMenus(); if (_folderFilter && _folderFilter !== UNFILED && mayEditGroups()) applyGroupCover(_folderFilter, null); break;
      case 'pf-mr-publish': { const mr = _MR(); if (mr) mr.publish(id); break; }
      case 'pf-del':   deletePrintFile(id); break;
      case 'pf-fav':   toggleFav(id); break;
      case 'pf-version': {
        const V = _V(); const r = (printFiles || []).find((x) => x.id === id);
        if (V && r) { Object.assign(r, V.selectVersion(r, btn.dataset.ver)); r.updatedAt = Date.now(); saveAll(); renderPrintFiles(); }
        break;
      }
      case 'pf-plan':  { const r = (printFiles || []).find((x) => x.id === id); if (r && typeof openColorPlanner === 'function') openColorPlanner(r); break; }
      case 'pf-convert': convertPrintFile(id); break;
      case 'pf-add-parts': addPartsToPrint(id); break;
      case 'pf-part-open': openPart(id, btn.dataset.fn); break;
      case 'pf-part-primary': makePartPrimary(id, btn.dataset.fn); break;
      case 'pf-part-del': removePartFromPrint(id, btn.dataset.fn); break;
      case 'pf-conv-open': openConvertedInSlicer(id, btn.dataset.fn); break;
      case 'pf-conv-del':  deleteConverted(id, btn.dataset.fn); break;
      case 'pf-setups': openSetups(id); break;
      case 'pf-identify': identifyPrintFile(id); break;
      case 'pf-similar': findSimilar(id); break;
      case 'pf-focus-clear': _focus = null; resetPage(); renderList(); break;
      case 'pf-health': if (_healthOpen) closeHealth(); else openHealth(); break;
      case 'pf-dups': openDuplicates(null); break;
      case 'pf-dup-compare': e.stopPropagation(); openDuplicates(id); break;
      case 'pf-health-back': closeHealth(); break;
      case 'pf-health-again': checkHealth(); break;
      case 'pf-hash-go': runHashCheck(); break;
      case 'pf-hash-stop': stopHashCheck(); break;
      case 'pf-health-show': showHealthGroup(btn.dataset.kind); break;
      case 'pf-health-measure': healthFixEach(btn.dataset.kind, 'measure'); break;
      case 'pf-health-previews': healthFixEach(btn.dataset.kind, 'preview'); break;
      case 'pf-health-locate': healthLocate(id); break;
      case 'pf-health-open': editPrintFile(id); break;
      case 'pf-health-catalogue': if (window.KhaytShell && window.KhaytShell.switchTab) window.KhaytShell.switchTab('catalog-tab'); break;
      case 'pf-log-print': logPrint(id, true); break;
      case 'pf-log-fail':  logPrint(id, false); break;
      case 'pf-pick': togglePick(id); break;
      case 'pf-pick-all': pickAllShown(); break;
      case 'pf-select-toggle': setSelectMode(!_selectMode); break;
      case 'pf-select-off': setSelectMode(false); break;
      case 'pf-bulk-group': bulkFile('group'); break;
      case 'pf-bulk-cat': bulkFile('category'); break;
      case 'pf-bulk-tag': bulkTag(); break;
      case 'pf-bulk-del': bulkDelete(); break;
      case 'pf-bulk-share': vaultShareSelected(); break;
      case 'pf-bulk-vault-backup': vaultBackupSelected(); break;
      case 'pf-vault-links': openVaultLinks(); break;
      case 'pf-view-library': if (_view !== 'library') { _view = 'library'; resetPage(); renderPrintFiles(); } break;
      // Leaving the library drops the selection rather than carrying it
      // invisibly into a screen with no way to see or change it.
      case 'pf-view-gallery': if (_view !== 'gallery') { _view = 'gallery'; resetPage(); setSelectMode(false); } break;
      case 'pf-more': showMore(); break;
      /* Every narrowing starts at the top again: a shop that has scrolled deep
       * into one group and then picks another is asking a new question. */
      case 'pf-smart': onSearchAction('pf-smart', btn.dataset.flag || ''); break;
      case 'pf-ss-open': case 'pf-ss-edit': case 'pf-ss-menu': case 'pf-ss-save': case 'pf-ss-rename':
      case 'pf-ss-name-ok': case 'pf-ss-update': case 'pf-ss-dup': case 'pf-ss-del':
        onSearchAction(btn.dataset.act, btn.dataset.id || ''); break;
      case 'pf-fits': { const id = btn.dataset.id || ''; _fitsOn = (_fitsOn === id) ? '' : id; resetPage(); renderList(); break; }
      case 'pf-ranges-clear': { if (_RG()) _ranges = _RG().empty(); resetPage(); renderList(); break; }
      case 'pf-tag': { const tg = btn.dataset.tag || ''; _tagFilter = (_tagFilter.toLowerCase() === tg.toLowerCase()) ? '' : tg; resetPage(); renderList(); break; }
      case 'pf-tag-clear': _tagFilter = ''; resetPage(); renderList(); break;
      case 'pf-show-hidden': global.KhaytLinkedUI.showHidden(); break;
      case 'pf-archived': _archived = !_archived; resetPage(); renderList(); break;
      /* `data-unfiled` rather than a value, and case-folded like every other
       * comparison here: the bar's chip carries the spelling used MOST while a
       * card's carries that record's own, so a strict === meant pressing the lit
       * chip on a "saudi kings" card did not clear a filter set from the
       * "Saudi Kings" bar — it replaced it, and the filter looked stuck. */
      case 'pf-folder': {
        const fv = btn.dataset.unfiled ? UNFILED : (btn.dataset.folder || '');
        _folderFilter = sameFilter(_folderFilter, fv) ? '' : fv;
        resetPage(); renderList(); break;
      }
      case 'pf-cat': {
        const cv = btn.dataset.unfiled ? UNFILED : (btn.dataset.cat || '');
        _catFilter = sameFilter(_catFilter, cv) ? '' : cv;
        resetPage(); renderList(); break;
      }
    }
  }

  // Short, locale-aware date for the print-history line.
  function fmtPfDate(iso) {
    try { return new Date(iso).toLocaleDateString(localeTag(), { month: 'short', day: 'numeric' }); }
    catch (e) { return String(iso || '').slice(0, 10); }
  }

  /* ---- Do we already have this? (R6) ------------------------------------
   * A repeat customer sends the same bracket they sent in March. Without this
   * it becomes a second library entry with none of the first one's history —
   * and the shop re-slices a part it already has a known-good setup and a
   * measured cost for.
   *
   * Identical bytes is a certainty. Identical geometry is a hint, and is worded
   * as one: presenting the second as the first would eventually merge two
   * different customers' parts.
   * ---------------------------------------------------------------------- */
  const MI = () => (typeof globalThis !== 'undefined' && globalThis.KhaytModelIdentity) || null;

  function matchesFor(rec) {
    const mi = MI();
    if (!mi || !rec) return { exact: [], similar: [] };
    // While one render draws its cards, the library is indexed ONCE for all of
    // them (lib/model-identity.js matcher): asking findMatches per card read
    // every record for every card, ~18 ms of a 40 ms search keystroke at 16k
    // models (desktop hang plan D, Nov 30). The same answer either way.
    if (_dupMatch) return _dupMatch(rec);
    return mi.findMatches(printFiles || [], rec);
  }

  function warnIfAlreadyHave(rec) {
    const { exact } = matchesFor(rec);
    if (!exact.length) return;
    const twin = exact[0];
    openFormModal({
      title: t('dup.title') || 'You already have this file',
      saveLabel: t('dup.open') || 'Open the one I have',
      sizeLg: false,
      bodyHtml: `
        <p style="margin:0 0 10px;">${escapeHtml(
          (t('dup.body') || 'This is byte-for-byte the same file as “{name}”, added {when}.')
            .replace('{name}', twin.name || twin.originalName || '')
            .replace('{when}', twin.createdAt ? fmtPfDate(new Date(twin.createdAt).toISOString()) : ''))}</p>
        <p style="margin:0 0 12px;font-size:13px;color:var(--text-muted);">${escapeHtml(
          t('dup.why') || 'The one you already have carries its print history and the settings that worked for it. The new copy carries none of that.')}</p>
        <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;">
          <input type="checkbox" id="dupRemove" checked style="width:auto;margin:3px 0 0;">
          <span style="font-weight:400;">${escapeHtml(t('dup.remove') || 'Remove the copy I just added')}</span>
        </label>`,
      onSave(modal) {
        // Removing is the default but never automatic — a shop may genuinely
        // want two entries for the same bytes (two customers, two jobs).
        if (modal.querySelector('#dupRemove')?.checked) {
          const at = (printFiles || []).findIndex((x) => x.id === rec.id);
          if (at !== -1) printFiles.splice(at, 1);
          _selected.delete(rec.id);   // every removal, not just the ones you asked for
          saveAll();
        }
        renderPrintFiles();
        return true;
      },
    });
  }

  /** A line on the card when this file has a twin, or something close to one. */
  function duplicateLine(rec) {
    const { exact, similar } = matchesFor(rec);
    // "Compare →" opens Library Health on this card's group (Mac file page 44, frame F): one place to
    // compare copies, whichever way the shop came in.
    const compare = _LH() ? ` · <button type="button" class="pf-dup-compare" data-act="pf-dup-compare" data-id="${escapeHtml(rec.id)}">${escapeHtml(t('plib.dups_compare'))}</button>` : '';
    if (exact.length) {
      return `<div class="pf-dup" style="font-size:11px;color:var(--warn,#b45309);">${escapeHtml(
        (t('dup.badge') || 'Same file as “{name}”').replace('{name}', exact[0].name || exact[0].originalName || ''))}${compare}</div>`;
    }
    if (similar.length) {
      // Deliberately hedged. This is a hint, not a fact.
      return `<div class="pf-dup" style="font-size:11px;color:var(--text-muted);">${escapeHtml(
        (t('dup.similar') || 'Looks like “{name}”').replace('{name}', similar[0].name || similar[0].originalName || ''))}${compare}</div>`;
    }
    return '';
  }

  /* ---- Find duplicates where people look (Mac file page 44, frame F) ---------
   * "Duplicates · n" beside Library Health while the library holds copies: n is what Health's
   * Same file and Looks the same sections count (lib/library-health.js duplicates, on the same
   * models), so the two never disagree. It does not need the disk: copies are told by content hash
   * and shape. Click: Health opens on those sections, the first group at the top.
   * -------------------------------------------------------------------- */
  /** The fields lib/library-health.js reads to tell copies apart, for one record. */
  function dupModelOf(r, la) {
    return { id: r.id, contentHash: r.contentHash || null, geometryKey: r.geometryKey || null,
      notDuplicateOf: Array.isArray(r.notDuplicateOf) ? r.notDuplicateOf : [], archived: !!(la && la.isArchived(r)) };
  }
  function duplicateCount() {
    const H = _LH(); if (!H || typeof H.duplicates !== 'function') return 0;
    const la = _LA();
    const live = mine().filter((r) => r && r.id).map((r) => dupModelOf(r, la)).filter((m) => !m.archived);
    const d = H.duplicates(live);
    return d.sameFile.flat().length + d.looksSame.flat().length;
  }
  function duplicatesButton() {
    const n = duplicateCount();
    if (!n) return '';
    return `<button class="btn ghost pf-dups-btn" data-act="pf-dups" title="${escapeHtml(t('plib.dups_hint'))}">${escapeHtml(t('plib.dups'))}<span class="pf-dups-n">${escapeHtml(String(n))}</span></button>`;
  }
  /** Open Library Health on its duplicate sections; `id`: a card whose group comes first, marked. */
  function openDuplicates(id) {
    _healthFocus = { id: id || null };
    if (_healthOpen) { renderList(); scrollToDuplicates(); return; }
    openHealth();
  }
  function scrollToDuplicates() {
    if (!_healthFocus) return;
    const root = document.getElementById('pfHealth');
    if (!root) return;
    const mark = _healthFocus.id ? root.querySelector(`.pf-hg[data-kind="sameFile"] li[data-id="${CSS.escape(_healthFocus.id)}"], .pf-hg[data-kind="looksSame"] li[data-id="${CSS.escape(_healthFocus.id)}"]`) : null;
    const target = mark || root.querySelector('.pf-hg[data-kind="sameFile"], .pf-hg[data-kind="looksSame"]');
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  /** The model ids of a duplicate section, the focused card's cluster first. */
  function focusedFirst(g) {
    const id = _healthFocus && _healthFocus.id;
    if (!id || !Array.isArray(g.clusters) || !g.clusters.length) return g.modelIds;
    const at = g.clusters.findIndex((c) => c.includes(id));
    if (at < 0) return g.modelIds;
    return [g.clusters[at]].concat(g.clusters.filter((_, i) => i !== at)).flat();
  }

  /* ---- Settings that worked (R4) ---------------------------------------
   * A file's print tally said it had worked, never with WHAT. A setup is one
   * combination of machine, material and the two numbers that decide most
   * outcomes, plus its own record. The rules — what counts as trustworthy, and
   * which one to reach for — live in lib/print-setups.js so they can be tested.
   * -------------------------------------------------------------------- */
  const PS = () => (typeof globalThis !== 'undefined' && globalThis.KhaytPrintSetups) || null;

  function setupsOf(rec) {
    return Array.isArray(rec && rec.setups) ? rec.setups : [];
  }

  function machineNameFor(setup) {
    const m = (typeof machines !== 'undefined' ? machines : []).find((x) => x && x.id === (setup && setup.machineId));
    return (m && m.name) || (setup && setup.machineName) || '';
  }

  const STATUS_LABEL = {
    'known-good': () => t('setup.known_good') || 'Known good',
    'needs-test': () => t('setup.needs_test') || 'Needs testing',
    failed:       () => t('setup.failed') || 'Failed',
  };
  const STATUS_COLOR = {
    'known-good': 'var(--ok,#159d68)',
    'needs-test': 'var(--warn,#b45309)',
    failed:       'var(--danger,#e0492f)',
  };

  function statusBadge(setup) {
    const ps = PS(); if (!ps) return '';
    const st = ps.statusOf(setup);
    const label = (STATUS_LABEL[st] || (() => st))();
    return `<span style="font-size:11px;font-weight:600;color:${STATUS_COLOR[st] || 'inherit'};">${escapeHtml(label)}</span>`;
  }

  /** The one-line "use this" hint on a file's card. */
  function recommendedLine(rec) {
    const ps = PS(); if (!ps) return '';
    const setups = setupsOf(rec);
    if (!setups.length) return '';
    const best = ps.recommendSetup(setups);
    if (!best) {
      // Every recorded setup has failed. Saying nothing here would leave a shop
      // to rediscover that by wasting another spool.
      return `<div class="pf-setup" style="font-size:11px;color:var(--danger,#e0492f);">${escapeHtml(
        t('setup.none_good') || 'No setup has worked yet')}</div>`;
    }
    const desc = ps.describeSetup(best, machineNameFor(best)) || (best.name || '');
    const okN = best.ok || 0;
    const tail = okN
      ? ` · ${okN}× ${escapeHtml(t('plib.printed') || 'printed')}${best.failed ? ` · ${best.failed} ${escapeHtml(t('plib.failed') || 'failed')}` : ''}`
      : ` · ${escapeHtml(t('setup.untried') || 'not tried yet')}`;
    return `<div class="pf-setup" style="font-size:11px;color:var(--text-muted);">${statusBadge(best)} ${escapeHtml(desc)}${tail}</div>`;
  }

  function setupRowHtml(rec, setup) {
    const ps = PS();
    const desc = ps.describeSetup(setup, machineNameFor(setup)) || (setup.name || '—');
    return `<div style="display:flex;align-items:center;gap:8px;padding:8px;border:1px solid var(--border);border-radius:var(--radius);margin-bottom:6px;">
      <div style="flex:1;min-width:0;">
        <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(setup.name || desc || '—')}</div>
        <div style="font-size:11px;color:var(--text-muted);">${statusBadge(setup)} · ${escapeHtml(desc)} · ${setup.ok || 0}✓ ${setup.failed || 0}✗</div>
        ${setup.notes ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escapeHtml(setup.notes)}</div>` : ''}
      </div>
      <button class="btn small ghost" data-sact="ok" data-sid="${escapeHtml(setup.id)}" title="${escapeHtml(t('setup.log_ok') || 'Log a good print')}">✓</button>
      <button class="btn small ghost" data-sact="fail" data-sid="${escapeHtml(setup.id)}" title="${escapeHtml(t('setup.log_fail') || 'Log a failure')}">✗</button>
      <button class="btn small ghost" data-sact="edit" data-sid="${escapeHtml(setup.id)}" title="${escapeHtml(t('common.edit') || 'Edit')}" aria-label="${escapeHtml(t('common.edit') || 'Edit')}">${_bi('pencil', '✎')}</button>
      <button class="btn small ghost danger" data-sact="del" data-sid="${escapeHtml(setup.id)}" title="${escapeHtml(t('common.delete') || 'Delete')}" aria-label="${escapeHtml(t('common.delete') || 'Delete')}">${_bi('trash', '🗑')}</button>
    </div>`;
  }

  function openSetups(id) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    const ps = PS(); if (!ps) return;
    if (!Array.isArray(rec.setups)) rec.setups = [];

    const body = () => {
      const list = rec.setups.length
        ? rec.setups.map((su) => setupRowHtml(rec, su)).join('')
        : `<p style="color:var(--text-muted);font-size:13px;margin:12px 0;">${escapeHtml(
            t('setup.empty') || 'No setups recorded yet. Add the settings you printed this with, then log how it went.')}</p>`;
      return `<div id="pfSetupList">${list}</div>
        <button class="btn small" data-sact="add" style="margin-top:6px;">${escapeHtml(t('setup.add') || '＋ Add a setup')}</button>`;
    };

    openFormModal({
      title: t('setup.title') || 'Settings that worked',
      sizeLg: true,
      noSave: true,
      bodyHtml: body(),
      onMount(modal) {
        const redraw = () => {
          const host = modal.querySelector('#pfSetupList');
          if (host) host.innerHTML = rec.setups.length
            ? rec.setups.map((su) => setupRowHtml(rec, su)).join('')
            : `<p style="color:var(--text-muted);font-size:13px;margin:12px 0;">${escapeHtml(
                t('setup.empty') || 'No setups recorded yet. Add the settings you printed this with, then log how it went.')}</p>`;
          saveAll();
          renderPrintFiles();
        };
        modal.addEventListener('click', (e) => {
          const b = e.target.closest('[data-sact]'); if (!b) return;
          const sid = b.dataset.sid;
          const at = rec.setups.findIndex((x) => x.id === sid);
          if (b.dataset.sact === 'add') { editSetup(rec, null, redraw); return; }
          if (at === -1) return;
          if (b.dataset.sact === 'ok')   { rec.setups[at] = ps.recordOutcome(rec.setups[at], true,  new Date().toISOString()); redraw(); return; }
          if (b.dataset.sact === 'fail') { rec.setups[at] = ps.recordOutcome(rec.setups[at], false, new Date().toISOString()); redraw(); return; }
          if (b.dataset.sact === 'edit') { editSetup(rec, rec.setups[at], redraw); return; }
          if (b.dataset.sact === 'del')  { rec.setups.splice(at, 1); redraw(); }
        });
      },
    });
  }

  function editSetup(rec, existing, done) {
    const ps = PS(); if (!ps) return;
    const su = existing || {};
    const machineOpts = (typeof activeMachines === 'function' ? activeMachines(su.machineId) : []).map((m) =>
      `<option value="${escapeHtml(m.id)}"${su.machineId === m.id ? ' selected' : ''}>${escapeHtml(m.name || m.id)}</option>`).join('');
    const statusOpts = ['', 'known-good', 'needs-test', 'failed'].map((v) =>
      `<option value="${v}"${(su.status || '') === v ? ' selected' : ''}>${escapeHtml(
        v ? (STATUS_LABEL[v] || (() => v))() : (t('setup.status_auto') || 'From the record'))}</option>`).join('');

    openFormModal({
      title: existing ? (t('setup.edit') || 'Edit setup') : (t('setup.add_title') || 'Add a setup'),
      saveLabel: t('common.save') || 'Save',
      bodyHtml: `
        <label>${escapeHtml(t('setup.name') || 'Name')}</label>
        <input type="text" id="suName" value="${escapeHtml(su.name || '')}" placeholder="${escapeHtml(t('setup.name_ph') || 'e.g. Draft on the MK4')}">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;">
          <div>
            <label>${escapeHtml(t('setup.machine') || 'Printer')}</label>
            <select id="suMachine"><option value="">— ${escapeHtml(t('common.none') || 'None')} —</option>${machineOpts}</select>
          </div>
          <div>
            <label>${escapeHtml(t('plib.material') || 'Material')}</label>
            <input type="text" id="suMaterial" value="${escapeHtml(su.material || '')}">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-top:10px;">
          <div>
            <label>${escapeHtml(t('setup.colour') || 'Colour')}</label>
            <input type="text" id="suColour" value="${escapeHtml(su.colour || '')}">
          </div>
          <div>
            <label>${escapeHtml(t('setup.layer') || 'Layer height (mm)')}</label>
            <input type="number" id="suLayer" step="0.01" min="0" value="${su.layerHeightMm || ''}">
          </div>
          <div>
            <label>${escapeHtml(t('setup.nozzle') || 'Nozzle (mm)')}</label>
            <input type="number" id="suNozzle" step="0.1" min="0" value="${su.nozzleMm || ''}">
          </div>
        </div>
        <label style="margin-top:10px;">${escapeHtml(t('setup.status') || 'Verdict')}</label>
        <select id="suStatus">${statusOpts}</select>
        <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">${escapeHtml(
          t('setup.status_hint') || 'Leave on "From the record" and Khayt works it out from how the prints went.')}</div>
        <label style="margin-top:10px;">${escapeHtml(t('setup.notes') || 'Notes')}</label>
        <textarea id="suNotes" rows="2">${escapeHtml(su.notes || '')}</textarea>`,
      onSave(modal) {
        const numOf = (sel) => {
          const v = parseFloat(modal.querySelector(sel)?.value);
          return Number.isFinite(v) && v > 0 ? v : 0;
        };
        const next = Object.assign({}, su, {
          id: su.id || (typeof uid === 'function' ? uid('SETUP') : `SETUP-${Date.now().toString(36)}`),
          createdAt: su.createdAt || new Date().toISOString(),
          name: modal.querySelector('#suName')?.value.trim() || '',
          machineId: modal.querySelector('#suMachine')?.value || '',
          material: modal.querySelector('#suMaterial')?.value.trim() || '',
          colour: modal.querySelector('#suColour')?.value.trim() || '',
          layerHeightMm: numOf('#suLayer'),
          nozzleMm: numOf('#suNozzle'),
          status: modal.querySelector('#suStatus')?.value || null,
          notes: modal.querySelector('#suNotes')?.value.trim() || '',
          ok: su.ok || 0,
          failed: su.failed || 0,
        });
        if (!Array.isArray(rec.setups)) rec.setups = [];
        const at = rec.setups.findIndex((x) => x.id === next.id);
        if (at === -1) rec.setups.push(next); else rec.setups[at] = next;
        saveAll();
        if (typeof done === 'function') done();
        // Reopen the list the shop came from, rather than dropping them back to
        // the grid having lost their place. Deferred because we are INSIDE
        // onSave: openFormModal empties the shared #modalMount as it closes, so
        // a modal opened synchronously here is destroyed a moment later. This
        // codebase has shipped that bug before.
        setTimeout(() => openSetups(rec.id), 0);
        return true;
      },
    });
  }

  // Print journal: a self-contained tally of successful/failed prints per file
  // (no queue linkage needed). Increments the counter, stamps the date, saves.
  function logPrint(id, ok) {
    const rec = (printFiles || []).find((x) => x.id === id);
    if (!rec) return;
    if (ok) {
      rec.timesPrinted = (rec.timesPrinted || 0) + 1;
      rec.lastPrinted = new Date().toISOString();
      toast(t('plib.logged_print') || 'Logged a print ✓', 'success');
    } else {
      rec.timesFailed = (rec.timesFailed || 0) + 1;
      toast(t('plib.logged_fail') || 'Logged a failed print', 'info');
    }
    saveAll();
    renderPrintFiles();
  }

  /**
   * ingestPicked, but it cannot take the rest of the drop down with it.
   *
   * It is the one un-guarded call in addDroppedFiles' loop, and it does real
   * work — saveAll(), a re-render, and warnIfAlreadyHave() which OPENS A MODAL.
   * A throw from any of those aborted the whole drop: the files already copied
   * kept no records, the archive's temp folder was never cleaned up, and the
   * rejection was unhandled because the drop listener has no .catch.
   *
   * Every other per-item call in that loop is guarded. This one now is too:
   * one file failing costs that file.
   */
  function ingestSafely(id, picked, opts) {
    try { return ingestPicked(id, picked, opts); }
    catch (e) { console.error('ingest failed for', picked && picked.originalName, e); return null; }
  }

  // Build + persist a record from a copied-in file (shape from printLibPick / printLibCopyPath).
  //
  // `opts.name` overrides the name taken from the file — an archive imported as
  // ONE print is called after the archive, not after whichever of its twelve
  // files happened to be extracted first.
  // `opts.parts` are the rest of the files this print is made of, already copied
  // into the same record's vault.
  function ingestPicked(id, picked, opts) {
    const o = opts || {};
    const ext = (picked.ext || '').toLowerCase();
    const rec = {
      id,
      name: o.name || (picked.originalName || 'Untitled').replace(/\.[^.]+$/, ''),
      originalName: picked.originalName,
      createdAt: Date.now(), updatedAt: Date.now(),
      sourceFile: { filename: picked.filename, originalName: picked.originalName, size: picked.size, ext, kind: /^(stl|3mf|obj)$/.test(ext) ? 'model' : 'gcode' },
      parsed: {}, colors: [], swapCount: 0,
      thumb: null, thumbSource: null, userPhoto: null,
      slicerProfileId: null, testedNotes: '', tags: [], folder: '', material: '', favorite: false,
      // Identity, so a file the shop already has is recognised rather than
      // becoming a second entry with none of the first one's history.
      contentHash: picked.contentHash || null, geometryKey: null,
    };
    if (o.parts && o.parts.length && _P()) Object.assign(rec, _P().addParts(rec, o.parts));
    if (!Array.isArray(printFiles)) printFiles = [];
    printFiles.unshift(rec);
    saveAll();
    renderPrintFiles();
    // The hash is known now; the geometry key only after parsing.
    warnIfAlreadyHave(rec);
    enrichPrintFile(rec, picked.fullPath);
    return rec;
  }

  /**
   * Work out what an existing entry is, after the fact.
   *
   * Identity was only ever computed while CREATING a record, so an entry that
   * arrived without one could never gain one: dropping the model into the
   * calculator does not touch the library, and editing an entry does not look at
   * its file. Entries reconstructed from print history, and every 3MF imported
   * before the line above existed, were therefore permanently unrecognisable —
   * and an unrecognisable entry is one the calculator can never link a part to,
   * which is what keeps per-file calibration out of reach.
   *
   * Two cases, one action:
   *   the entry already has a file  -> re-read it; nothing to ask the shop
   *   the entry has no file at all  -> ask for one, copy it into the entry's own
   *                                    vault, then read it
   */
  async function identifyPrintFile(id) {
    const hub = api(); if (!hub) return;
    const rec = (printFiles || []).find((r) => r && r.id === id);
    if (!rec) return;

    let fullPath = await resolveModelPath(rec);
    if (!fullPath) {
      if (!hub.printLibPick) return;
      let picked;
      try { picked = await hub.printLibPick(id); } catch (err) { toast(String(err.message || err), 'error'); return; }
      if (!picked) return;                       // cancelled
      const ext = (picked.ext || '').toLowerCase();
      rec.sourceFile = {
        filename: picked.filename, originalName: picked.originalName,
        size: picked.size, ext, kind: /^(stl|3mf|obj)$/.test(ext) ? 'model' : 'gcode',
      };
      if (!rec.originalName) rec.originalName = picked.originalName;
      rec.contentHash = picked.contentHash || null;
      fullPath = picked.fullPath;
    }
    // Cleared rather than kept: whatever is on the record describes some earlier
    // file, and a stale key is worse than none — it would match the wrong model.
    rec.geometryKey = null;
    rec.updatedAt = Date.now();
    saveAll();
    renderPrintFiles();
    await enrichPrintFile(rec, fullPath);
    toast(rec.geometryKey
      ? (t('plib.identified') || 'Khayt can recognise this model now')
      : (t('plib.identify_failed') || 'Read the file, but could not measure a shape from it'),
      rec.geometryKey ? 'success' : 'warning');
  }

  /** Remove the temp folder an archive was unpacked into. The ONE place that
   *  does it: every way an import ends has to come through here, or temp
   *  folders pile up for as long as the app is open. */
  async function cleanupZip(dir) {
    const hub = api();
    if (!hub || !hub.printLibUnpackCleanup || !dir) return;
    try { await hub.printLibUnpackCleanup(dir); } catch (_) { /* best effort */ }
  }

  /**
   * Persist a change to a print's parts.
   *
   * The record mirrors its ACTIVE VERSION, so `rec.files` changing is that
   * version changing — and without writing it back, the next press of a version
   * chip called `mirror()` and restored the frozen snapshot: parts added since
   * disappeared, and a part that had been removed AND deleted from disk came
   * back as a row that opens nothing.
   *
   * Every path that touches `rec.files` goes through here.
   */
  function partsChanged(rec) {
    const V = _V();
    if (V && V.syncActive) Object.assign(rec, V.syncActive(rec));
    rec.updatedAt = Date.now();
    saveAll();
  }

  /** The `sourceFile`/`files[]` descriptor for a file the main process copied in. */
  function fileDescriptor(copied) {
    const ext = String(copied.ext || '').toLowerCase();
    return {
      filename: copied.filename,
      originalName: copied.originalName,
      size: copied.size,
      ext,
      kind: /^(stl|3mf|obj)$/.test(ext) ? 'model' : 'gcode',
    };
  }

  /**
   * Add more files to a print that already exists.
   *
   * The library could only ever make a NEW entry per file, so the way to record
   * a Spiderman was twelve entries with nothing tying them together. This is
   * the other direction: the files land in THIS record's own vault folder, and
   * the record grows a part.
   *
   * A zip is offered here too — a pack downloaded for a print you already have.
   */
  async function addPartsToPrint(id) {
    const hub = api(); if (!hub || !hub.printLibCopyPath) return;
    const rec = (printFiles || []).find((r) => r && r.id === id); if (!rec) return;
    const P = _P(); if (!P) return;

    let paths = [];
    if (hub.printLibPickMulti) {
      let res;
      try { res = await hub.printLibPickMulti(); } catch (err) { toast(String(err.message || err), 'error'); return; }
      if (!res || !res.ok || !Array.isArray(res.paths) || !res.paths.length) return;
      paths = res.paths;
    } else if (hub.printLibPick) {
      let picked;
      try { picked = await hub.printLibPick(id); } catch (err) { toast(String(err.message || err), 'error'); return; }
      if (!picked) return;
      Object.assign(rec, P.addParts(rec, fileDescriptor(picked)));
      partsChanged(rec);
      renderPrintFiles();
      toast(t('plib.parts_added', { n: '1' }) || '1 file added to this print', 'success');
      return;
    } else return;

    // An archive chosen here is unpacked INTO this print — every model in it
    // becomes a part of it. No question to ask: you chose the print it belongs
    // to before you chose the archive.
    //
    // Copied and cleaned up one archive at a time rather than collecting the
    // temp folders to delete afterwards, so there is no list to forget to drain.
    const added = [];
    let bad = 0;
    const copyInto = async (pth) => {
      let r; try { r = await hub.printLibCopyPath(id, pth); } catch (_) { r = null; }
      if (!r || !r.ok) { bad++; return; }
      added.push(fileDescriptor(r));
    };
    for (const pth of paths) {
      if (/\.zip$/i.test(String(pth)) && hub.printLibUnpackZip) {
        let z; try { z = await hub.printLibUnpackZip(pth); } catch (_) { z = null; }
        if (!z || !z.ok) { toast((z && z.error) || (t('plib.zip_empty') || 'No print files in that archive.'), 'error'); continue; }
        for (const f of z.files) await copyInto(f.path);
        await cleanupZip(z.dir);
        continue;
      }
      await copyInto(pth);
    }

    if (!added.length) { toast(t('plib.drop_bad') || 'Drop STL, 3MF, OBJ or G-code files.', 'error'); return; }
    Object.assign(rec, P.addParts(rec, added));
    partsChanged(rec);
    renderPrintFiles();
    toast(t('plib.parts_added', { n: String(added.length) }) || `${added.length} files added to this print`, 'success');
    // Said separately: a count that quietly swallowed the rejects would read as
    // "all of them came in".
    if (bad) toast(`${bad} ${t('plib.parts_rejected') || 'were not print files and were skipped'}`, 'info');
  }

  /** Open ONE part of a multi-part print, rather than the whole thing. */
  async function openPart(id, filename) {
    const hub = api(); if (!hub || !hub.printLibList) return;
    let files = [];
    try { files = await hub.printLibList(id); } catch (_) { files = []; }
    const f = (files || []).find((x) => x.filename === filename);
    if (!f) { toast(t('plib.file_missing') || 'File is missing.', 'error'); return; }
    openInSlicer(id, f.fullPath);
  }

  /**
   * Make a different part the file the card speaks for.
   *
   * The record's numbers — print time, weight, colours, the picture — were read
   * off the OLD primary, and they describe that file and no other. So the new
   * primary is re-read here rather than left with the previous part's figures
   * under a new name, which would be a card quietly lying about what it holds.
   */
  async function makePartPrimary(id, filename) {
    const rec = (printFiles || []).find((r) => r && r.id === id); if (!rec) return;
    const P = _P(); if (!P) return;
    Object.assign(rec, P.makePrimary(rec, filename));
    /* WHAT THE OLD PRIMARY SAID IS DROPPED, not left to be half-overwritten.
     *
     * This said the record was "re-read", and enrichPrintFile does not do that:
     * its STL branch merges only triangleCount/volumeMm3/bbox onto whatever
     * `parsed` already held, and never touches `colors`. So promoting a plain
     * STL inside a print whose primary was a five-colour 3MF left the card
     * showing five colour dots, "12 swaps", "6h 0m" and "120 g" — the previous
     * file's figures under the new file's name, which is exactly the card
     * quietly lying that this exists to prevent.
     *
     * Cleared first and re-read after: a print whose main file is an STL HAS no
     * slicer time, so showing nothing is right and showing the 3MF's is not. */
    rec.parsed = {};
    rec.colors = [];
    rec.swapCount = 0;
    partsChanged(rec);
    renderPrintFiles();
    const full = await resolveModelPath(rec);
    if (full) await enrichPrintFile(rec, full);
    renderPrintFiles();
  }

  /** Take a file out of a print — and off the disk, since nothing else holds it. */
  function removePartFromPrint(id, filename) {
    const rec = (printFiles || []).find((r) => r && r.id === id); if (!rec) return;
    const P = _P(); if (!P) return;
    const part = P.partsOf(rec).find((f) => String(f.filename) === String(filename));
    openFormModal({
      title: t('plib.remove_part') || 'Remove this file from the print',
      sizeLg: false, saveLabel: t('common.delete') || 'Delete',
      bodyHtml: `<p>${escapeHtml((t('plib.remove_part_confirm') || 'Remove "{name}" from this print and delete it? The rest of the print is untouched.')
        .replace('{name}', (part && (part.originalName || part.filename)) || filename))}</p>`,
      async onSave() {
        const hub = api();
        let gone = true;
        if (hub && hub.printLibList && hub.printLibDelete) {
          try {
            const files = await hub.printLibList(id);
            const f = (files || []).find((x) => x.filename === filename);
            if (f && (await hub.printLibDelete(f.fullPath)) === false) gone = false;
          } catch (e) { console.error('printLibDelete:', e); gone = false; }
        }
        // The record forgets the part either way: leaving it listed when the file
        // is gone gives a card a row that opens nothing. What differs is what the
        // shop is told.
        const wasPrimary = String(P.primaryOf(rec) && P.primaryOf(rec).filename) === String(filename);
        Object.assign(rec, P.removePart(rec, filename));
        if (wasPrimary) { rec.parsed = {}; rec.colors = []; rec.swapCount = 0; }
        partsChanged(rec);
        renderPrintFiles();
        if (!gone) toast((t('plib.delete_partial') || 'Removed from the library, but some files could not be deleted from disk'), 'error', 7000);
        if (wasPrimary) {
          const full = await resolveModelPath(rec);
          if (full) { await enrichPrintFile(rec, full); renderPrintFiles(); }
        }
      },
    });
  }

  async function addPrintFile() {
    const hub = api(); if (!hub) return;
    // Prefer the multi-select picker (bulk import); each file is copied into its own record's vault via
    // the same path-ingest as drag-and-drop. Fall back to the single picker on an older main process.
    if (hub.printLibPickMulti) {
      let res;
      try { res = await hub.printLibPickMulti(); } catch (err) { toast(String(err.message || err), 'error'); return; }
      if (!res || !res.ok || !Array.isArray(res.paths) || !res.paths.length) return;
      await addDroppedFiles(res.paths);
      return;
    }
    if (!hub.printLibPick) return;
    const id = uid('PF');
    let picked;
    try { picked = await hub.printLibPick(id); } catch (err) { toast(String(err.message || err), 'error'); return; }
    if (!picked) return;
    ingestPicked(id, picked);
    toast(t('plib.added') || 'File added', 'success');
  }

  /**
   * Ask whether an archive is one print or many.
   *
   * Resolves to 'one', 'many', or null if the shop closed the question without
   * answering — which is a real answer here and means "import nothing", not
   * "pick one for me".
   *
   * @param {string} zipPath   full path of the archive, for its name
   * @param {number} n         print files found inside it
   * @param {number} howMany   archives in this drop, so the question can say
   *                           that the answer covers all of them
   */
  function askZipShape(zipPath, n, howMany) {
    const name = String(zipPath).split(/[\\/]/).pop();
    return new Promise((resolve) => {
      let choice = null;
      openFormModal({
        title: t('plib.zip_shape_title') || 'One print, or many?',
        sizeLg: false, noSave: true,
        bodyHtml: `
          <p class="pf-pick-hint">${escapeHtml((t('plib.zip_shape_q') || '"{name}" holds {n} print files.').replace('{name}', name).replace('{n}', String(n)))}</p>
          <div class="pf-zip-choices">
            <button type="button" class="btn pf-zip-pick" data-shape="one">
              <span class="pf-zip-pick-t">${escapeHtml((t('plib.zip_one') || 'One print, {n} parts').replace('{n}', String(n)))}</span>
              <span class="pf-zip-pick-d">${escapeHtml(t('plib.zip_one_d') || 'A model that comes in pieces — a head, two arms, a torso. One entry you open all of at once.')}</span>
            </button>
            <button type="button" class="btn pf-zip-pick" data-shape="many">
              <span class="pf-zip-pick-t">${escapeHtml((t('plib.zip_many') || '{n} separate prints').replace('{n}', String(n)))}</span>
              <span class="pf-zip-pick-d">${escapeHtml(t('plib.zip_many_d') || 'A pack of unrelated models. Each gets its own entry, its own tags and its own history.')}</span>
            </button>
          </div>
          ${howMany > 1 ? `<p class="pf-pick-hint">${escapeHtml((t('plib.zip_shape_all') || 'This answer is used for all {n} archives you dropped.').replace('{n}', String(howMany)))}</p>` : ''}`,
        onMount(modal) {
          modal.querySelectorAll('[data-shape]').forEach((b) => b.addEventListener('click', () => {
            choice = b.dataset.shape;
            modal.querySelector('[data-act="cancel"]').click();
          }));
        },
        onClose() { resolve(choice); },
      });
    });
  }

  // Import files dropped onto the library (each copied into its own record's vault). Skips anything the
  // main-process handler rejects (non-print extensions).
  async function addDroppedFiles(paths) {
    const hub = api(); if (!hub || !hub.printLibCopyPath) return;
    let added = 0, bad = 0, skipped = 0, truncated = false;
    // Asked at the first multi-file archive and then held for the whole drop.
    let zipShape = null;                                   // null | 'one' | 'many'
    const zipCount = paths.filter((x) => /\.zip$/i.test(String(x))).length;
    for (const p of paths) {
      // A .zip is a pack of models, not a model. It is unpacked to a temp
      // folder and each file then goes through the ORDINARY intake below, so a
      // six-part pack becomes six records exactly as if they had been unzipped
      // and dropped — and there is still only one path that ingests a file.
      if (/\.zip$/i.test(String(p)) && hub.printLibUnpackZip) {
        let z;
        try { z = await hub.printLibUnpackZip(p); } catch (_) { z = null; }
        if (!z || !z.ok) {
          bad++;
          if (z && z.empty) toast(z.error || (t('plib.zip_empty') || 'No print files in that archive.'), 'error');
          continue;
        }
        // AN ARCHIVE IS AMBIGUOUS AND ONLY THE SHOP KNOWS WHICH IT IS.
        //
        // A pack of twelve files is either twelve prints (a bundle of keychains)
        // or one print in twelve pieces (Spiderman). Both are ordinary; nothing
        // in the zip says which, and guessing gets it wrong half the time — in
        // one direction leaving eleven strays to delete, in the other a print
        // you cannot open in one go. So it is asked, ONCE for the whole drop:
        // somebody dropping four packs at once is dropping four of the same kind
        // of thing, and four dialogs to say so twice would be its own bug.
        if (z.files.length > 1 && zipShape == null) {
          zipShape = await askZipShape(String(p), z.files.length, zipCount);
          if (!zipShape) { skipped += z.files.length; await cleanupZip(z.dir); continue; }
        }
        if (z.files.length > 1 && zipShape === 'one') {
          const zid = uid('PF');
          const copied = [];
          for (const f of z.files) {
            let zr; try { zr = await hub.printLibCopyPath(zid, f.path); } catch (_) { zr = null; }
            if (!zr || !zr.ok) { skipped++; continue; }
            copied.push(zr);
          }
          if (copied.length) {
            // Named after the archive: "spider-man-pack", not "left-arm".
            const packName = String(p).split(/[\\/]/).pop().replace(/\.zip$/i, '');
            if (ingestSafely(zid, copied[0], { name: packName, parts: copied.slice(1).map(fileDescriptor) })) added++;
            else bad++;
          }
        } else {
          for (const f of z.files) {
            const zid = uid('PF');
            let zr;
            try { zr = await hub.printLibCopyPath(zid, f.path); } catch (_) { zr = null; }
            if (!zr || !zr.ok) { skipped++; continue; }
            if (ingestSafely(zid, zr)) added++; else bad++;
          }
        }
        skipped += (z.skipped || []).length + (z.failed || []).length;
        truncated = truncated || !!z.truncated;
        await cleanupZip(z.dir);
        continue;
      }
      const id = uid('PF');
      let r;
      try { r = await hub.printLibCopyPath(id, p); } catch (_) { bad++; continue; }
      if (!r || !r.ok) { bad++; continue; }
      if (ingestSafely(id, r)) added++; else bad++;
    }
    if (added) toast(added === 1 ? (t('plib.added') || 'File added') : `${added} ${t('plib.files_added') || 'files added'}`, 'success');
    else if (bad) toast(t('plib.drop_bad') || 'Drop STL, 3MF, OBJ or G-code files.', 'error');
    // Said out loud rather than folded into the success count: an archive that
    // was partly ignored must not read as "all of it came in".
    if (truncated) toast(t('plib.zip_truncated') || 'The archive was too large — not every file was imported.', 'error');
    else if (added && skipped) toast(`${skipped} ${t('plib.zip_skipped') || 'other files in the archive were skipped'}`, 'info');
  }

  /**
   * One file into the library through the ordinary intake (hub:printlib-copy-path,
   * then the same record every dropped file gets). The library entry already
   * holding these bytes (`sha256`, the content hash) is returned instead of a
   * second copy. Null when the file could not be taken. Used by Connected apps'
   * "From slicer" inbox (renderer/connected-apps.js).
   */
  async function addFromPath(srcPath, sha256) {
    const have = sha256 ? mine().find((r) => r && r.contentHash === sha256) : null;
    if (have) return have;
    // The same bytes in a model hidden here whose file this computer still reads: it shows again, no second one.
    const LU = global.KhaytLinkedUI;
    const away = sha256 && LU ? (printFiles || []).find((r) => r && r.contentHash === sha256 && r.externalPath && LU.pathHere(r)) : null;
    if (away) { LU.showHidden([away.id]); return away; }
    const hub = api(); if (!hub || !hub.printLibCopyPath) return null;
    const id = uid('PF');
    let r;
    try { r = await hub.printLibCopyPath(id, srcPath); } catch (_) { r = null; }
    if (!r || !r.ok) return null;
    return ingestSafely(id, r);
  }

  // Bind drag-and-drop once to the (persistent) tab element; renderPrintFiles only swaps its innerHTML.
  let _dropWired = false;
  function wirePfDrop() {
    if (_dropWired) return;
    const host = document.getElementById('printfiles-tab');
    if (!host) return;
    _dropWired = true;
    const hi = (on) => { const w = host.querySelector('.pf-wrap'); if (w) { w.style.outline = on ? '2px dashed var(--accent,#199e8f)' : ''; w.style.outlineOffset = on ? '6px' : ''; } };
    const over = (e) => { if (!(api() && api().printLibCopyPath)) return; e.preventDefault(); e.stopPropagation(); hi(true); };
    host.addEventListener('dragover', over);
    host.addEventListener('dragenter', over);
    host.addEventListener('dragleave', (e) => { e.preventDefault(); e.stopPropagation(); hi(false); });
    host.addEventListener('drop', async (e) => {
      e.preventDefault(); e.stopPropagation(); hi(false);
      const files = (e.dataTransfer && e.dataTransfer.files) ? Array.prototype.slice.call(e.dataTransfer.files) : [];
      const paths = (await Promise.all(files.map((f) => api().droppedFilePath(f)))).filter(Boolean);
      if (paths.length) addDroppedFiles(paths);
      else toast(t('plib.drop_no_path'), 'error');
    });
  }

  // ---- 3MF converter integration -------------------------------------------
  // A converted 3MF is written straight into the record's own vault folder (main
  // process), so it lives WITH the print file instead of a random export folder.

  /** Attach a just-converted file (already in this record's vault) to the record. */
  function attachConverted(recordId, meta) {
    const rec = (printFiles || []).find((r) => r.id === recordId); if (!rec) return;
    if (!Array.isArray(rec.converted)) rec.converted = [];
    rec.converted.unshift({
      filename: meta.filename, ext: (meta.ext || '3mf').toLowerCase(), size: meta.size || 0,
      targetId: meta.targetId || '', targetName: meta.targetName || '', createdAt: Date.now(),
    });
    rec.updatedAt = Date.now();
    saveAll();
    renderPrintFiles();
  }

  /** Create a NEW print-file record from a standalone conversion (bytes already in vaultId's folder). */
  async function importConvertedAsNew(meta) {
    const id = meta.vaultId;
    const ext = (meta.ext || '3mf').toLowerCase();
    const baseName = String(meta.sourceName || 'model').replace(/\.[^.]+$/, '');
    // displayName wins verbatim (e.g. a cloud-library design keeps its own title); otherwise fall back
    // to the converted-file naming ("Model → Target" / "Model (Converted)").
    const name = meta.displayName
      ? String(meta.displayName)
      : (meta.targetName ? `${baseName} → ${meta.targetName}` : `${baseName} (${t('conv.convert_short') || 'Converted'})`);
    const rec = {
      id, name, originalName: meta.filename,
      createdAt: Date.now(), updatedAt: Date.now(),
      sourceFile: { filename: meta.filename, originalName: meta.filename, size: meta.size || 0, ext, kind: 'model' },
      parsed: {}, colors: [], swapCount: 0,
      thumb: null, thumbSource: null, userPhoto: null,
      slicerProfileId: null, testedNotes: '', tags: [], folder: '', material: '', favorite: false, converted: [],
    };
    /* WHERE IT CAME FROM, recorded at the moment it is known. A design pulled
     * from MakerRun arrives with its page, its licence and its creator; asking
     * the shop to type those in later is asking for a blank. Each is taken only
     * in the shape the edit modal itself would write: a short string for the
     * source, a licence id the menu offers, and a small plain object. */
    if (typeof meta.source === 'string' && meta.source.trim()) rec.source = meta.source.trim().slice(0, 300);
    const _ML = (typeof window !== 'undefined' && window.KhaytModelLicence) || null;
    if (typeof meta.licence === 'string' && _ML && _ML.list().some((l) => l.id === meta.licence)) rec.licence = meta.licence;
    if (meta.makerrun && typeof meta.makerrun === 'object' && typeof meta.makerrun.slug === 'string') {
      rec.makerrun = {
        slug: meta.makerrun.slug.slice(0, 200),
        license: typeof meta.makerrun.license === 'string' ? meta.makerrun.license.slice(0, 120) : null,
        creator: typeof meta.makerrun.creator === 'string' ? meta.makerrun.creator.slice(0, 120) : null,
      };
    }
    if (!Array.isArray(printFiles)) printFiles = [];
    printFiles.unshift(rec);
    saveAll();
    renderPrintFiles();
    try {
      const hub = api();
      const files = hub && hub.printLibList ? await hub.printLibList(id) : [];
      const f = (files || []).find((x) => x.filename === meta.filename);
      if (f) enrichPrintFile(rec, f.fullPath);
    } catch (_) { /* thumbnail is best-effort */ }
    if (!meta.noSwitch && typeof switchTab === 'function') switchTab('printfiles-tab');
    return rec;
  }

  async function openConvertedInSlicer(id, filename) {
    const hub = api(); if (!hub || !hub.printLibList) return;
    const files = await hub.printLibList(id);
    const f = (files || []).find((x) => x.filename === filename);
    if (!f) { toast(t('plib.file_missing') || 'File is missing.', 'error'); return; }
    await openInSlicer(id, f.fullPath);
  }

  function deleteConverted(id, filename) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    const hub = api();
    (async () => {
      try {
        const files = hub && hub.printLibList ? await hub.printLibList(id) : [];
        const f = (files || []).find((x) => x.filename === filename);
        if (f && hub.printLibDelete) await hub.printLibDelete(f.fullPath);
      } catch (_) {}
      rec.converted = (rec.converted || []).filter((c) => c.filename !== filename);
      rec.updatedAt = Date.now();
      saveAll();
      renderPrintFiles();
    })();
  }

  /**
   * Put a freshly made thumbnail where thumbnails live now: the record's vault
   * folder, not the store. Falls back to the store if the write cannot be
   * verified — a picture in the store is a picture, and losing it to be tidy
   * would be a bad trade.
   */
  /** True when the record now carries the picture (on disk, or inline). */
  async function setThumb(rec, dataUrl, source) {
    if (!rec || !dataUrl) return false;
    rec.thumbSource = source;
    const hub = api();
    if (hub && hub.printLibSaveThumb) {
      let res = null;
      try { res = await hub.printLibSaveThumb(rec.id, dataUrl); } catch (_) { res = null; }
      if (res && res.ok && res.verified && res.filename) {
        rec.thumbFile = res.filename;
        delete rec.thumb;
        cacheThumb(rec.id, dataUrl);
        return true;
      }
    }
    rec.thumb = dataUrl;      // unverified, so it stays where it is known to be
    return true;
  }

  async function enrichPrintFile(rec, fullPath) {
    const hub = api(); if (!hub) return;
    // A record can legitimately have NO file: the library also holds entries
    // made from a printer's own history, where there is nothing on disk to
    // parse. Reading `.ext` off null threw a TypeError from OUTSIDE the try
    // below, so enrichment died before the thumbnail and geometry work that
    // does not need a file either.
    if (!rec || !rec.sourceFile) return;
    /* A converted file is an alternative to this print made for another
     * printer, which is what a version is — so the old list becomes the new one
     * rather than sitting beside it as a fourth vocabulary for one idea. Adds
     * nothing and selects nothing new; the original stays on show. */
    if (_V()) { const patch = _V().fromConverted(rec); if (patch && patch.versions) Object.assign(rec, patch); }
    const ext = rec.sourceFile.ext;
    let tooBig = false, noPicture = false, problem = '';
    try {
      if (ext === 'gcode' || ext === 'gco' || ext === '3mf') {
        if (hub.parsePrintFile) {
          const p = await hub.parsePrintFile(fullPath);
          /* A REFUSAL IS TRUTHY, and this treated it as an answer.
           *
           * Past the size ceiling the handler returns {ok:false, error, …} with
           * no numbers on it, so `if (p)` passed and every field was overwritten
           * with `undefined`: the file joined the library with no print time, no
           * weight, no material and no slicer, and nothing anywhere said why.
           * That is what "a big file can't be read" looks like from the shop's
           * side — the import LOOKS like it worked. */
          if (p && p.ok === false) {
            if (p.warnings && p.warnings.includes('too-large')) tooBig = true;
            // Not only the size ceiling: this handler also refuses a path
            // outside the directories it will read. That refusal was silent too.
            else problem = problem || p.error || '';
          }
          if (p && p.ok !== false) rec.parsed = Object.assign({}, rec.parsed, platesParsed(p));
          // A g-code file has no mesh, so it used to get no geometryKey at all —
          // and its contentHash changes on every re-slice, so the same model came
          // back a stranger and per-file calibration never reached MIN_JOBS. The
          // printed envelope survives re-slicing; see lib/gcode-geometry.js.
          const mi = MI();
          if (mi && p && p.ok !== false) {
            try {
              if (p.silhouette && mi.gcodeGeometryKey) {
                rec.geometryKey = mi.gcodeGeometryKey(p.silhouette);
              } else if (p.geometry) {
                // A 3MF carries a mesh, and the parse above already measured it —
                // the volume and triangle count were being shown to the shop and
                // then thrown away. Same key an STL gets, from the same numbers,
                // so a model imported as a 3MF and the same model imported as an
                // STL recognise each other.
                rec.geometryKey = mi.geometryKey(p.geometry);
              }
              // Which reader measured it, so a record from an older reader
              // is read again after a fault is fixed and this one is not.
              rec.geometryReader = mi.READER;
            } catch (_) { /* non-fatal */ }
          }
        }
        if (hub.extractThumbnail) {
          const th = await hub.extractThumbnail(fullPath);
          // An empty answer is ordinary — plenty of 3MFs carry no thumbnail —
          // so the refusal has to say it is one, or a big file looks like a
          // plain one. It costs the PICTURE and not the numbers, which is a
          // different sentence.
          if (th && th.tooLarge) noPicture = true;
          if (th) {
            if (th.coloursReader) applyColours(rec, { colors: th.colors, swapCount: th.swapCount, swapsKnown: th.swapsKnown, slotsKnown: th.slotsKnown, reader: th.coloursReader });
            else {
              if (Array.isArray(th.colors) && th.colors.length) rec.colors = th.colors;
              if (th.swapCount) rec.swapCount = th.swapCount;
            }
            if (th.pngBase64) await setThumb(rec, await resizeDataUrl('data:image/png;base64,' + th.pngBase64, 280, 0.82), 'embedded');
          }
        }
      }
      /* IDENTITY IS NOT A THUMBNAIL CONCERN, and must not be gated like one.
       *
       * geometry matching is the only key that still recognises a model after a
       * re-slice: contentHash hashes the bytes, and a slicer that writes its own
       * time estimate into the filename (SnapmakerOrca: `MBS_PLA_5h36m.gcode`)
       * changes fileRef too. So every condition this sits behind is a condition
       * on whether a model can be recognised at all.
       *
       * It used to sit behind `!rec.thumb && … && KhaytStlThumb` — a file that
       * already had a picture, or a build shipped without the thumbnail
       * RENDERER, silently got no key. Then, still behind the base64 round trip
       * and a keepTriangles parse IN THE PAGE, which is the expensive shape: a
       * model too big to DRAW got no volume, no bounding box and no key either,
       * and per-file calibration quietly fell back to the machine median for it.
       *
       * Measuring and drawing are different questions. The measurements come
       * from main now, off the file already on disk, with no bytes crossing
       * IPC — so a big STL is measured and simply not drawn. */
      if ((ext === 'stl' || ext === 'obj') && hub.parsePrintFile) {
        const p = await hub.parsePrintFile(fullPath);
        if (p && p.ok === false) {
          if (p.warnings && p.warnings.includes('too-large')) tooBig = true;
          else problem = problem || p.error || '';
        } else if (p && p.geometry) {
          rec.parsed = Object.assign({}, rec.parsed, {
            triangleCount: p.geometry.triangleCount,
            volumeMm3: p.geometry.volumeMm3,
            bbox: p.geometry.bbox,
          });
          // A weaker signal than the hash: the same mesh in a different
          // container. Never presented as certainty — see lib/model-identity.
          //
          // Through MI(), not the bare global. This file already guards every other use
          // that way, and this one did not: in an app that does not load model-identity
          // the bare name threw a ReferenceError straight into the catch below, so
          // geometryKey was never set and geometry matching silently did nothing. The
          // catch is for a malformed mesh, not for a missing module.
          const mi = MI();
          if (mi) { try { rec.geometryKey = mi.geometryKey(rec.parsed); rec.geometryReader = mi.READER; } catch (_) { /* non-fatal */ } }
        }
      }

      // The picture, and only the picture. Refused past the mesh budget, which
      // is a smaller number than the one above on purpose: a triangle list costs
      // about six times the file's own size, and by now the numbers are in.
      if (ext === 'stl' && !rec.thumb && hub.printLibReadBytes && KhaytStl && KhaytStlThumb) {
        // {ok, b64|reason}. This used to be a bare string or null, and `if (b64)`
        // skipped everything for all four reasons null could mean — including a
        // file that was merely big.
        const rb = await hub.printLibReadBytes(fullPath);
        if (rb && rb.ok === false && rb.reason === 'too-large') noPicture = true;
        if (rb && rb.ok && rb.b64) {
          try {
            const g = KhaytStl.parseStl(base64ToArrayBuffer(rb.b64), { keepTriangles: true });
            if (g.triangles && g.triangles.length) {
              const r = KhaytStlThumb.renderStlThumbnail(g.triangles, { size: 300 });
              if (r.ok && r.dataUrl) await setThumb(rec, r.dataUrl, 'render');
            }
          } catch (_) { /* obj / bad stl → icon fallback */ }
        }
      }
    } catch (_) { /* keep whatever we got */ }
    /* Said out loud, and the two sentences are not the same.
     *
     * The record is KEPT either way — the file is in the vault, it opens in a
     * slicer, it prints. `tooBig` means nothing could be read and the shop has
     * numbers to type. `noPicture` means it WAS read and only the preview is
     * missing, which is worth a quieter note and no work. Collapsing them would
     * tell a shop to go and type figures that are already on the card. */
    if (tooBig) toast(t('intake.too_large') || 'That file is too large for Khayt to read.', 'warning', 6000);
    else if (problem) toast(problem, 'warning', 6000);
    else if (noPicture) toast(t('plib.no_preview_large') || 'Too big to draw a preview — its measurements are in.', 'info', 5000);
    rec.updatedAt = Date.now();
    saveAll();
    renderPrintFiles();
  }

  async function resolveModelPath(rec) {
    // A linked model is read where it is: in this computer's own linked folder, or where a look
    // through one found another computer's copy (renderer/linked-folders-ui.js; main checks again).
    if (rec && rec.externalPath && global.KhaytLinkedUI) {
      const here = global.KhaytLinkedUI.pathHere(rec);
      if (here) return here;
    }
    const hub = api(); if (!hub || !hub.printLibList) return null;
    const files = await hub.printLibList(rec.id);
    if (!Array.isArray(files) || !files.length) return null;
    /* `rec.sourceFile` can be NULL — removePart() sets it so when the last part
     * goes, and thumb.jpg keeps the vault folder non-empty, so the guard above
     * does not catch it. Pressing Identify on such a record threw a TypeError
     * out of an async handler: no dialog, no toast, nothing happened. */
    const named = rec.sourceFile && files.find((f) => f.filename === rec.sourceFile.filename);
    const openable = named || files.find((f) => MODEL_EXT.test(String(f.filename || '')));
    if (openable) noteDownload([openable]);
    return openable ? openable.fullPath : null;
  }

  /** A model in cloud storage opens by downloading first, which takes a moment: say so. */
  function noteDownload(entries) {
    if ((entries || []).some((f) => f && f.tiered)) toast(t('plib.downloading'), 'info', 4000);
  }

  async function view3d(id) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    const hub = api();
    if (!hub || !hub.printLibMesh || typeof openModelViewer !== 'function') return;
    const full = await resolveModelPath(rec);
    if (!full) { toast(t('plib.view3d_nofile') || 'Model file not found.', 'error'); return; }
    let m;
    try { m = await hub.printLibMesh(full); } catch (_) { m = null; }
    if (!m || !m.ok || !m.verts) { toast(t('plib.view3d_nomesh') || 'No 3D geometry in that file.', 'error'); return; }
    openModelViewer({ verts: m.verts, count: m.count, bbox: m.bbox, colors: m.colors, triColors: m.triColors, triObj: m.triObj, triCode: m.triCode, palette: m.palette, plates: m.plates, volumeMm3: m.volumeMm3, name: rec.name || rec.sourceFile?.filename || '' });
  }

  /**
   * Every part of this print, as paths on disk, in the record's own order.
   *
   * Silently short: a part whose file is not in the vault is dropped rather
   * than turning the open into an error, because a print with eleven of its
   * twelve files is still worth opening. The COUNT comes back with the paths so
   * the toast can say eleven and not twelve.
   */
  async function resolvePartPaths(rec) {
    const hub = api(); if (!hub || !hub.printLibList) return [];
    let files = [];
    try { files = await hub.printLibList(rec.id); } catch (_) { files = []; }
    if (!Array.isArray(files) || !files.length) return [];
    const byName = new Map(files.map((f) => [String(f.filename), f]));
    const chosen = partsOf(rec).map((p) => byName.get(String(p.filename))).filter(Boolean);
    if (chosen.length) { noteDownload(chosen); return chosen.map((f) => f.fullPath); }
    /* A record whose parts name nothing on disk still opens what IS there —
     * the pre-`files[]` shape, where the old code took files[0].
     *
     * But hub:printlib-list returns EVERY file in the vault folder, and that
     * folder also holds the record's thumb.jpg and any converted 3MF. Taking
     * files[0] blind meant the fallback could hand the slicer a JPEG. Only a
     * model or a G-code is a thing to open. */
    const openable = files.find((f) => MODEL_EXT.test(String(f.filename || '')));
    if (openable) noteDownload([openable]);
    return openable ? [openable.fullPath] : [];
  }

  /**
   * Open a print in the slicer.
   *
   * `overrideFull` opens exactly one file and is what a converted file and a
   * single part use. Without it the WHOLE print opens — all four of Spiderman's
   * files in one slicer window, not just his head.
   */
  async function openInSlicer(id, overrideFull) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    const hub = api(); if (!hub || !hub.printLibOpenSlicer) return;
    const full = overrideFull ? [overrideFull] : await resolvePartPaths(rec);
    if (!full.length) { toast(t('plib.file_missing') || 'File is missing.', 'error'); return; }
    const slicers = (global.KhaytSlicers ? KhaytSlicers.listSlicers(settings) : []);
    // More than one slicer configured → let the maker pick which to launch.
    if (slicers.length > 1) {
      const preferId = rec.slicerId;
      openFormModal({
        title: t('slicer.pick_title') || 'Choose slicer',
        sizeLg: false, noSave: true,
        bodyHtml: `<p class="pf-pick-hint">${escapeHtml(t('slicer.pick_hint') || 'Open this file with which slicer?')}</p>
          <div class="pf-slicer-list">${slicers.map((s) => `<button type="button" class="btn pf-slicer-pick${s.id === preferId ? ' primary' : ''}" data-slicer-id="${escapeHtml(s.id)}">🖨 ${escapeHtml(s.name)}</button>`).join('')}</div>`,
        onMount(modal) {
          modal.querySelectorAll('[data-slicer-id]').forEach((b) => b.addEventListener('click', async () => {
            const s = slicers.find((x) => x.id === b.dataset.slicerId);
            modal.querySelector('[data-act="cancel"]')?.click();
            await doOpen(rec, full, s);
          }));
        },
      });
      return;
    }
    await doOpen(rec, full, (global.KhaytSlicers ? KhaytSlicers.defaultSlicer(settings) : null));
  }

  /** `full` is a LIST of paths — a print may be several files. */
  async function doOpen(rec, full, slicer) {
    const hub = api(); if (!hub || !hub.printLibOpenSlicer) return;
    const paths = Array.isArray(full) ? full : [full];
    const slicerPath = slicer ? slicer.path : ((settings.slicer && settings.slicer.path) || '');
    // Remember the maker's choice on the file so next time it's pre-highlighted.
    if (slicer && slicer.id && rec.slicerId !== slicer.id) { rec.slicerId = slicer.id; rec.updatedAt = Date.now(); saveAll(); }
    // One command with several arguments where the main process can take it, so
    // a twelve-part print is one slicer window. An older main process only knows
    // the single-path shape; it gets the primary, which is what it did before.
    const r = paths.length > 1 && hub.printLibOpenSlicerAll
      ? await hub.printLibOpenSlicerAll(paths, slicerPath)
      : await hub.printLibOpenSlicer(paths[0], slicerPath);
    if (!r || !r.ok) toast((r && r.error) || (t('plib.open_failed') || 'Could not open the file.'), 'error');
    else if (r.opened === 'slicer') toast(((r.count > 1 ? (t('plib.opened_slicer_n', { n: String(r.count) }) || `Opened ${r.count} files in your slicer.`) : (t('plib.opened_slicer') || 'Opened in your slicer.'))) + (slicer ? ` (${slicer.name})` : ''), 'success');
    else toast(t('plib.opened_os') || 'Opened. Set a slicer path in Settings → Printers to open there.', 'info', 4200);
  }

  async function convertPrintFile(id) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    if (typeof openConverter !== 'function') { toast(t('conv.desktop_only') || 'The converter is available in the desktop app.', 'error'); return; }
    const full = await resolveModelPath(rec);
    if (!full) { toast(t('plib.file_missing') || 'File is missing.', 'error'); return; }
    openConverter({ path: full, name: rec.originalName || rec.name || 'model.3mf', recordId: rec.id });
  }

  function toggleFav(id) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    rec.favorite = !rec.favorite; rec.updatedAt = Date.now();
    saveAll(); renderPrintFiles();
  }

  /** A record whose file is in a folder linked on ANOTHER computer (lib/library-health.js). */
  function isLinkedElsewhere(rec) {
    const H = _LH();
    return H ? H.linkedElsewhere(rec) : !!(rec && (rec.externalPath || rec.archiveMember));
  }

  /**
   * Why a model linked on another computer cannot be deleted here, with no button that
   * deletes. Its delete would not stick: the computer that linked it adds it back under a
   * new id, and whatever used the old one loses its model. Nothing is removed or hidden.
   */
  function explainLinkedElsewhere(away, selected) {
    const one = away.length === 1 && selected === 1;
    const name = (r) => r.name || r.originalName || r.id;
    // In THIS computer's own linked folder: unlinking the folder is how its models leave.
    const LU = global.KhaytLinkedUI;
    if (LU && away.every((r) => LU.isHere(r))) {
      openFormModal({ title: t('plib.elsewhere_title'), sizeLg: false, noSave: true,
        bodyHtml: `<p>${escapeHtml(t('plib.linked_here_no_delete'))}</p>` });
      return;
    }
    openFormModal({
      title: t('plib.elsewhere_title'),
      sizeLg: false, noSave: true,
      bodyHtml: (one
        ? `<p>${escapeHtml(t('plib.elsewhere_one', { name: name(away[0]) }))}</p>`
        : `<p>${escapeHtml(t('plib.elsewhere_some', { n: String(away.length) }))}</p>`
          + `<ul class="pf-del-list">${away.slice(0, 8).map((r) => `<li>${escapeHtml(name(r))}</li>`).join('')}</ul>`)
        + `<p>${escapeHtml(t('plib.elsewhere_why'))}</p>`,
    });
  }

  async function deletePrintFile(id) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    if (isLinkedElsewhere(rec)) {
      if (global.KhaytLinkedUI && global.KhaytLinkedUI.canHide(rec)) askToHide([rec]); else explainLinkedElsewhere([rec], 1);
      return;
    }
    // A model with an online copy is asked about where it should go (askWhereToDelete).
    if (await askWhereToDelete([rec])) return;
    openFormModal({
      title: t('plib.delete_title') || 'Delete print file',
      sizeLg: false, saveLabel: t('common.delete') || 'Delete',
      bodyHtml: `<p>${escapeHtml((t('plib.delete_confirm') || 'Remove "{name}" and its files? This cannot be undone.').replace('{name}', rec.name || rec.originalName || ''))}</p>`,
      async onSave() {
        const hub = api();
        // Track whether the files actually went. The record was removed and "File deleted"
        // toasted unconditionally, so a locked or permission-denied file vanished from the
        // library while remaining on disk.
        let allGone = true;
        if (hub && hub.printLibList && hub.printLibDelete) {
          try {
            const files = await hub.printLibList(id);
            for (const f of (files || [])) {
              if ((await hub.printLibDelete(f.fullPath)) === false) allGone = false;
            }
          } catch (e) { console.error('printLibDelete:', e); allGone = false; }
        }
        printFiles = (printFiles || []).filter((r) => r.id !== id);
        // …and out of the selection, or the bar counts a record that is gone.
        _selected.delete(id);
        saveAll(); renderPrintFiles();
        if (allGone) toast(t('plib.deleted') || 'File deleted', 'success');
        else toast((t('plib.delete_partial') || 'Removed from the library, but some files could not be deleted from disk'), 'error', 7000);
      },
    });
  }

  /* ── Where a deleted model goes ───────────────────────────────────────────
   * The Mac's delete question (#1828), on the desktop. A model whose copy in
   * the shop's bucket or Drive is proven the same bytes is, by default, only
   * removed from THIS computer: it stays in the library and opens again from
   * the cloud. "Delete completely" removes the online copy first, and a model
   * whose online delete fails keeps its record and files. A model that is only
   * on this computer is deleted only when the box for it is ticked. Without an
   * online copy anywhere, the plain Delete question is asked as before.
   * Returns false when it did not ask (the caller asks the plain question). */
  async function trashRecordFiles(hub, id) {
    let allGone = true;
    if (hub && hub.printLibList && hub.printLibDelete) {
      try {
        const files = await hub.printLibList(id);
        for (const f of (files || [])) if ((await hub.printLibDelete(f.fullPath)) === false) allGone = false;
      } catch (e) { console.error('printLibDelete:', e); allGone = false; }
    }
    return allGone;
  }

  async function askWhereToDelete(recs) {
    const hub = api();
    const T = (typeof window !== 'undefined' && window.KhaytPrintLibraryTier) || null;
    if (!hub || !hub.printLibDeletePlan || !hub.printLibRemoveLocal || !hub.printLibDeleteRemote || !T || !T.deleteChoice) return false;
    let plan = null;
    try { plan = await hub.printLibDeletePlan(recs.map((r) => r.id)); } catch (_) { plan = null; }
    if (!plan || !plan.ok || !plan.configured) return false;
    const choice = T.deleteChoice(plan.items);
    if (!choice.offer) return false;
    const byId = new Map(recs.map((r) => [r.id, r]));
    const nameOf = (id) => { const r = byId.get(id); return (r && (r.name || r.originalName)) || id; };
    const keepable = choice.keepable.filter((id) => byId.has(id));
    const localOnly = choice.localOnly.filter((id) => byId.has(id));
    const inPlace = (plan.items || []).some((i) => i && i.inPlace);
    const n = recs.length;
    const removeBtn = t('plib.del_remove_btn') || 'Remove from this computer';
    const completeBtn = t('plib.del_complete_btn') || 'Delete completely';
    const list = `<ul class="pf-del-list">${recs.slice(0, 8).map((r) => `<li>${escapeHtml(r.name || r.originalName || r.id)}</li>`).join('')}
        ${n > 8 ? `<li class="pf-del-more">${escapeHtml(t('plib.and_n_more', { n: String(n - 8) }) || `…and ${n - 8} more`)}</li>` : ''}</ul>`;
    openFormModal({
      title: n === 1 ? (t('plib.delete_title') || 'Delete print file') : (t('plib.bulk_del_title') || 'Delete the selected files'),
      sizeLg: false, saveLabel: removeBtn,
      bodyHtml: `${list}
        <div class="pf-del-choice" role="radiogroup">
          <label class="pf-del-opt"><input type="radio" name="pfDelHow" value="remove" checked>
            <span><strong>${escapeHtml(removeBtn)}</strong><br><small>${escapeHtml(t('plib.del_remove_hint') || 'Keeps the online copy; the model stays in the library and opens again from the cloud.')}</small></span></label>
          <label class="pf-del-opt"><input type="radio" name="pfDelHow" value="complete">
            <span><strong>${escapeHtml(completeBtn)}</strong><br><small>${escapeHtml(t('plib.del_complete_hint') || 'Deletes the online copy too and removes the model from the library. This cannot be undone.')}</small></span></label>
        </div>
        ${localOnly.length ? `<label class="pf-del-local" id="pfDelLocalRow"><input type="checkbox" id="pfDelLocal">
          ${escapeHtml(t('plib.del_local_only', { n: String(localOnly.length) }) || `Also delete the ${localOnly.length} models that are only on this computer, for good`)}</label>` : ''}
        ${inPlace ? `<p class="hint">${escapeHtml(t('plib.del_in_place') || 'Files of your own that the library points to are never deleted.')}</p>` : ''}`,
      onMount(modal) {
        const btn = modal.querySelector('[data-act="save"]');
        const row = modal.querySelector('#pfDelLocalRow');
        const sync = () => {
          const how = (modal.querySelector('input[name="pfDelHow"]:checked') || {}).value;
          if (btn) { btn.textContent = how === 'complete' ? completeBtn : removeBtn; btn.classList.toggle('danger', how === 'complete'); }
          if (row) row.hidden = how === 'complete';     // a complete delete takes them anyway
        };
        modal.querySelectorAll('input[name="pfDelHow"]').forEach((r) => r.addEventListener('change', sync));
        sync();
      },
      async onSave(modal) {
        const how = (modal.querySelector('input[name="pfDelHow"]:checked') || {}).value === 'complete' ? 'complete' : 'remove';
        const alsoLocal = !!(modal.querySelector('#pfDelLocal') || {}).checked;
        const gone = new Set();       // records leaving the library
        let removed = 0, partial = false;
        const kept = [], notDeleted = [];
        if (how === 'remove') {
          for (const id of keepable) {
            let r;
            try { r = await hub.printLibRemoveLocal(id); } catch (e) { r = { ok: false, error: String(e) }; }
            if (r && r.ok) { if (r.removed) removed += 1; if (r.kept && r.kept.length) kept.push(nameOf(id)); }
            else kept.push(nameOf(id));
          }
          if (alsoLocal) for (const id of localOnly) { if (!(await trashRecordFiles(hub, id))) partial = true; gone.add(id); }
        } else {
          for (const r of recs) {
            let out;
            try { out = await hub.printLibDeleteRemote(r.id); } catch (e) { out = { ok: false }; }
            // The online copy first: if it would not go, the model keeps its record and files.
            if (!out || !out.ok) { notDeleted.push(nameOf(r.id)); continue; }
            if (!(await trashRecordFiles(hub, r.id))) partial = true;
            gone.add(r.id);
          }
        }
        if (gone.size) {
          printFiles = (printFiles || []).filter((r) => !gone.has(r.id));
          for (const id of gone) _selected.delete(id);
        }
        saveAll(); renderPrintFiles();
        if (removed) toast(t('plib.del_removed', { n: String(removed) }) || `${removed} removed from this computer; still in the library, online`, 'success');
        if (gone.size) toast(t('plib.bulk_deleted', { n: String(gone.size) }) || `${gone.size} files deleted`, 'success');
        if (kept.length) toast((t('plib.del_kept', { n: String(kept.length), names: kept.slice(0, 5).join(', ') })
          || `${kept.length} kept on this computer: their online copy could not be confirmed (${kept.slice(0, 5).join(', ')})`), 'warning', 9000);
        if (notDeleted.length) toast((t('plib.del_remote_failed', { names: notDeleted.slice(0, 5).join(', ') })
          || `Not deleted: the online copy of ${notDeleted.slice(0, 5).join(', ')} could not be removed. Nothing of theirs was touched.`), 'error', 9000);
        if (partial) toast((t('plib.delete_partial') || 'Removed from the library, but some files could not be deleted from disk'), 'error', 7000);
      },
    });
    return true;
  }

  /**
   * "How it prints" in the Edit print file dialog: what the model's own slicer settings say
   * (main reads them: hub:printlib-facts → lib/print-facts.js), as the Mac's inspector lines
   * (lib/print-fact-lines.js). A 3MF with nothing in it says so; a model that is not a 3MF, or
   * is not on this computer (tiered off: it is not downloaded just for this), shows nothing.
   */
  async function fillPrintFacts(box, rec) {
    const hub = api();
    const L = globalThis.KhaytPrintFactLines;
    if (!box || !hub || !hub.printLibFacts || !hub.printLibList || !L) return;
    let files = null;
    try { files = await hub.printLibList(rec.id); } catch (_) { files = null; }
    const named = Array.isArray(files) && rec.sourceFile && files.find((f) => f.filename === rec.sourceFile.filename);
    const model = named || (Array.isArray(files) ? files.find((f) => /\.3mf$/i.test(String(f.filename || ''))) : null);
    if (!model || !/\.3mf$/i.test(String(model.filename || '')) || model.tiered) return;
    const head = `<div class="pf-facts-title">${escapeHtml(t('plib.facts_title'))}</div>`;
    box.hidden = false;
    box.innerHTML = head + `<div class="pf-facts-note">${escapeHtml(t('plib.facts_reading'))}</div>`;
    let r = null;
    try { r = await hub.printLibFacts(model.fullPath); } catch (_) { r = null; }
    if (!box.isConnected) return;   // the dialog was closed meanwhile
    if (!r || r.ok === false || r.notHere) { box.hidden = true; box.innerHTML = ''; return; }
    const counting = (n, key) => (n === 1 ? t(key + '_one') : t(key, { n }));
    const lines = L.lines(r.facts, (k) => t(k), counting);
    box.innerHTML = head + (lines.length
      ? lines.map((l) => `<div class="pf-facts-line${l.dim ? ' pf-facts-dim' : ''}" data-fact="${escapeHtml(l.key)}"><span class="pf-facts-label">${escapeHtml(l.label)}</span><span class="pf-facts-value">${escapeHtml(l.value)}</span></div>`).join('')
      : `<div class="pf-facts-note">${escapeHtml(t('plib.facts_none'))}</div>`);
  }

  function editPrintFile(id) {
    const rec = (printFiles || []).find((r) => r.id === id); if (!rec) return;
    const profOptions = (slicerProfiles || []).map((s) =>
      `<option value="${escapeHtml(s.id)}"${rec.slicerProfileId === s.id ? ' selected' : ''}>${escapeHtml(s.name)}</option>`).join('');
    const matOptions = [...new Set((inventory || []).map((i) => i.material).filter(Boolean))].map((m) =>
      `<option value="${escapeHtml(m)}"${rec.material === m ? ' selected' : ''}>${escapeHtml(m)}</option>`).join('');
    openFormModal({
      title: t('plib.edit_title') || 'Edit print file',
      saveLabel: t('common.save') || 'Save',
      bodyHtml: `
        <label>${escapeHtml(t('plib.name') || 'Name')}</label>
        <input type="text" id="pfName" value="${escapeHtml(rec.name || '')}">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;">
          <div>
            <label>${escapeHtml(t('plib.material') || 'Material')}</label>
            <input type="text" id="pfMaterial" list="pfMatList" value="${escapeHtml(rec.material || '')}">
            <datalist id="pfMatList">${matOptions}</datalist>
          </div>
          <div>
            <label>${escapeHtml(t('plib.slicer_profile') || 'Slicer profile')}</label>
            <select id="pfProfile"><option value="">— ${escapeHtml(t('common.none') || 'None')} —</option>${profOptions}</select>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;">
          <div>
            <!-- A SET THAT BELONGS TOGETHER. This box is the one that used to
                 say "Folder" and holds the same field; what changed is that the
                 name now means something on the catalogue too. -->
            <label>${escapeHtml(t('plib.group') || 'Group')}</label>
            <input type="text" id="pfFolder" list="pfFolderList" maxlength="60" value="${escapeHtml(groupOf(rec))}" placeholder="${escapeHtml(t('plib.group_ph') || 'e.g. Saudi Kings')}">
            <datalist id="pfFolderList">${nameOptions('group')}</datalist>
          </div>
          <div>
            <!-- WHAT THE THING IS. The question you ask when you do not know
                 what you want yet, which is what a library of hundreds does. -->
            <label>${escapeHtml(t('plib.category') || 'Category')}</label>
            <input type="text" id="pfCategory" list="pfCatList" maxlength="60" value="${escapeHtml(categoryOf(rec))}" placeholder="${escapeHtml(t('plib.category_ph') || 'e.g. Busts')}">
            <datalist id="pfCatList">${nameOptions('category')}</datalist>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr;gap:10px;margin-top:10px;">
          <div>
            <label>${escapeHtml(t('plib.tags') || 'Tags (comma separated)')}</label>
            <input type="text" id="pfTags" value="${escapeHtml((rec.tags || []).join(', '))}">
            <!-- A <datalist> cannot help here: it matches the WHOLE value of an
                 input, and this one holds a list. So the tags the shop already
                 uses are offered as chips instead — one press adds or removes
                 one, which is what keeps a library on one spelling per idea. -->
            ${(() => {
              const known = knownTags().slice(0, 24);
              if (!known.length) return '';
              const on = new Set((rec.tags || []).map((x) => String(x).trim().toLowerCase()));
              return `<div class="pf-tagpick" role="group" aria-label="${escapeHtml(t('plib.tags_reuse') || 'Tags you already use')}">`
                + known.map((tg) => `<button type="button" class="pf-tagchip ${on.has(tg.toLowerCase()) ? 'on' : ''}" data-tagpick="${escapeHtml(tg)}">${escapeHtml(tg)}</button>`).join('')
                + '</div>';
            })()}
          </div>
        </div>
        <!-- WHERE IT CAME FROM, AND WHAT MAY BE DONE WITH IT.
             A library holds work the shop made and models it downloaded, and
             they look identical in a grid. Most of what is on the model sites
             is Creative Commons and a good share of that is NonCommercial —
             the licence that makes selling a print of it a breach rather than
             a favour — and Khayt recorded neither fact. -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;">
          <div>
            <label>${escapeHtml(t('plib.source') || 'Source')}</label>
            <input type="text" id="pfSource" maxlength="300"
              value="${escapeHtml(rec.source || '')}"
              placeholder="${escapeHtml(t('plib.source_ph') || 'e.g. printables.com/model/… or your own design')}">
          </div>
          <div>
            <label>${escapeHtml(t('plib.licence') || 'Licence')}</label>
            <select id="pfLicence">
              <!-- "Not recorded" is the default and is NOT the same as "may not
                   be sold". A shop that has filled nothing in must not be told
                   it cannot sell its own work. -->
              <option value="">— ${escapeHtml(t('plib.licence_unknown') || 'Not recorded')} —</option>
              ${(window.KhaytModelLicence ? window.KhaytModelLicence.list() : []).map((l) =>
                `<option value="${escapeHtml(l.id)}"${rec.licence === l.id ? ' selected' : ''}>`
                + escapeHtml(t('plib.licence_' + l.id.replace(/-/g, '_')) || l.id)
                + `</option>`).join('')}
            </select>
          </div>
        </div>
        <label style="margin-top:10px;" for="pfLicenceNote">${escapeHtml(t('plib.licence_note'))}</label>
        <textarea id="pfLicenceNote" rows="2" dir="auto" maxlength="${(window.KhaytModelLicence && window.KhaytModelLicence.NOTE_MAX) || 500}"
          placeholder="${escapeHtml(t('plib.licence_note_ph'))}">${escapeHtml(rec.licenceNote || '')}</textarea>
        <label style="margin-top:10px;">${escapeHtml(t('plib.consumables_per_print') || 'Consumables per print')}</label>
        <div id="pfConsumables"></div>
        <button type="button" class="btn ghost small" id="pfAddConsumable" style="margin-top:4px;font-size:12px;">${escapeHtml(t('calc.add_consumable') || '+ Add consumable')}</button>
        <label style="margin-top:10px;">${escapeHtml(t('plib.tested_notes') || 'Tested settings / notes')}</label>
        <textarea id="pfNotes" rows="3">${escapeHtml(rec.testedNotes || '')}</textarea>
        <label style="margin-top:10px;">${escapeHtml(t('plib.photo') || 'Photo (optional)')}</label>
        <div style="display:flex;align-items:center;gap:10px;">
          <img id="pfPhotoPrev" src="${rec.userPhoto ? safeImageSrc(rec.userPhoto) : ''}" alt="" style="width:56px;height:56px;object-fit:cover;border-radius:8px;${rec.userPhoto ? '' : 'display:none;'}background:var(--bg-elev);">
          <input type="file" id="pfPhoto" accept="image/*" hidden>
          <button type="button" class="btn small" id="pfPhotoPick">${escapeHtml(t('oe.add_photo'))}</button>
          ${rec.userPhoto ? `<button type="button" class="btn small ghost" id="pfPhotoClear">${escapeHtml(t('common.remove') || 'Remove')}</button>` : ''}
        </div>
        <!-- How it prints: what the file itself says (lib/print-facts.js; Figma 190:151). Read-only. -->
        <div id="pfFacts" class="pf-facts" hidden></div>`,
      onMount(modal) {
        fillPrintFacts(modal.querySelector('#pfFacts'), rec);
        modal.querySelector('#pfPhotoPick').addEventListener('click', () => modal.querySelector('#pfPhoto').click());
        /* Clicking a chip edits the text box rather than a hidden model, so what
         * you see in the field is always what will be saved — and a tag typed by
         * hand and one added by chip end up in the same place. */
        const tagsInput = modal.querySelector('#pfTags');
        modal.querySelectorAll('[data-tagpick]').forEach((chip) => {
          chip.addEventListener('click', () => {
            const tag = chip.dataset.tagpick;
            const cur = _T() ? _T().normaliseTags(tagsInput.value, knownTags())
                             : tagsInput.value.split(',').map((x) => x.trim()).filter(Boolean);
            const k = String(tag).toLowerCase();
            const next = cur.some((x) => String(x).toLowerCase() === k)
              ? cur.filter((x) => String(x).toLowerCase() !== k)
              : cur.concat([tag]);
            tagsInput.value = next.join(', ');
            chip.classList.toggle('on');
          });
        });

        let stagedPhoto = rec.userPhoto || null;
        let cleared = false;
        const prev = modal.querySelector('#pfPhotoPrev');
        modal.querySelector('#pfPhoto').addEventListener('change', async (ev) => {
          const file = ev.target.files && ev.target.files[0]; if (!file) return;
          try { stagedPhoto = await resizeImage(file, 480, 0.82); cleared = false; if (prev) { prev.src = stagedPhoto; prev.style.display = ''; } }
          catch (_) { toast(t('plib.photo_failed') || 'Could not load image', 'error'); }
        });
        const clr = modal.querySelector('#pfPhotoClear');
        if (clr) clr.addEventListener('click', () => { stagedPhoto = null; cleared = true; if (prev) prev.style.display = 'none'; });
        modal._getPhoto = () => ({ stagedPhoto, cleared });

        // Consumables per print: magnets, inserts, screws one print of this
        // model uses. Carried into the calculator and into products from it.
        const shelf = (typeof consumables !== 'undefined' && Array.isArray(consumables)) ? consumables : [];
        let lines = (Array.isArray(rec.consumables) ? rec.consumables : []).map((c) => ({ ...c }));
        const box = modal.querySelector('#pfConsumables');
        const draw = () => {
          box.innerHTML = lines.map((c, i) => `
            <div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;">
              <select data-pfc="${i}" class="pfc-item" style="flex:2;font-size:12.5px;">
                <option value="">${escapeHtml(t('calc.consumable_pick') || 'Consumable')}</option>
                ${shelf.map((x) => `<option value="${escapeHtml(x.id)}"${x.id === c.consumableId ? ' selected' : ''}>${escapeHtml(x.name || x.id)}</option>`).join('')}
              </select>
              <input type="number" data-pfc="${i}" class="pfc-qty" value="${c.qty || ''}" min="0" step="1" style="width:80px;font-size:12.5px;" placeholder="${escapeHtml(t('calc.consumable_qty') || 'Per piece')}">
              <button type="button" class="btn danger small pfc-rm" data-pfc="${i}" aria-label="${escapeHtml(t('common.remove') || 'Remove')}" title="${escapeHtml(t('common.remove') || 'Remove')}">×</button>
            </div>`).join('');
          box.querySelectorAll('.pfc-item').forEach((s) => s.addEventListener('change', () => { lines[+s.dataset.pfc].consumableId = s.value; }));
          box.querySelectorAll('.pfc-qty').forEach((s) => s.addEventListener('input', () => { lines[+s.dataset.pfc].qty = Math.max(0, +s.value || 0); }));
          box.querySelectorAll('.pfc-rm').forEach((b) => b.addEventListener('click', () => { lines.splice(+b.dataset.pfc, 1); draw(); }));
        };
        draw();
        modal.querySelector('#pfAddConsumable').addEventListener('click', () => { lines.push({ consumableId: '', qty: 1 }); draw(); });
        modal._getConsumables = () => lines.filter((c) => c.consumableId && +c.qty > 0).map((c) => {
          const row = shelf.find((x) => x && x.id === c.consumableId);
          return { consumableId: c.consumableId, qty: +c.qty, unitCost: row ? (+row.cost || 0) : (+c.unitCost || 0), name: row ? (row.name || '') : (c.name || '') };
        });
      },
      onSave(modal) {
        const name = modal.querySelector('#pfName').value.trim();
        if (!name) { toast(t('plib.name_required') || 'Enter a name', 'error'); return false; }
        rec.name = name;
        if (modal._getConsumables) {
          const cons = modal._getConsumables();
          if (cons.length) rec.consumables = cons; else delete rec.consumables;
        }
        rec.material = modal.querySelector('#pfMaterial').value.trim();
        rec.slicerProfileId = modal.querySelector('#pfProfile').value || null;
        /* Reconciled against what the shop already uses, so typing "Resin" where
         * "resin" exists files it under the tag they already have rather than
         * inventing a second one. A genuinely new tag keeps the spelling typed —
         * see lib/tags.js for why this does not simply lower-case everything. */
        rec.tags = _T()
          ? _T().normaliseTags(modal.querySelector('#pfTags').value, knownTags())
          : modal.querySelector('#pfTags').value.split(',').map((s) => s.trim()).filter(Boolean);
        /* Through lib/organise.js, so a name that matches one already in use
         * ADOPTS ITS SPELLING. Typed straight onto the record, "saudi kings"
         * became a second collection holding part of the first — and a group is
         * exactly the thing you reach for when you want the whole set.
         *
         * `folder` is written alongside `group`; see lib/organise.js. */
        const _org = _O();
        const _patch = {
          group: (modal.querySelector('#pfFolder').value || ''),
          category: (modal.querySelector('#pfCategory').value || ''),
        };
        Object.assign(rec, _org
          ? _org.assign(rec, _patch, { group: knownNames('group'), category: knownNames('category') })
          : { group: _patch.group.trim(), folder: _patch.group.trim(), category: _patch.category.trim() });
        rec.testedNotes = modal.querySelector('#pfNotes').value.trim();
        rec.source = modal.querySelector('#pfSource').value.trim();
        rec.licence = modal.querySelector('#pfLicence').value;
        // '' rather than deleted, like the licence proof: an absent field is one
        // a sync merge can bring back from an older copy.
        rec.licenceNote = window.KhaytModelLicence
          ? window.KhaytModelLicence.capNote(modal.querySelector('#pfLicenceNote').value)
          : modal.querySelector('#pfLicenceNote').value.trim().slice(0, 500);
        const ph = modal._getPhoto ? modal._getPhoto() : null;
        // `userPhotoRemoved` tells the Mac not to put a picture it found in a
        // linked folder back on a model the shop cleared (Shop+LinkedSort.swift
        // reads `true` only). false, not deleted: an absent field is one a sync
        // merge can bring back from an older copy.
        if (ph) {
          if (ph.cleared) { rec.userPhoto = null; rec.userPhotoRemoved = true; }
          else if (ph.stagedPhoto) { rec.userPhoto = ph.stagedPhoto; if (rec.userPhotoRemoved) rec.userPhotoRemoved = false; }
        }
        rec.updatedAt = Date.now();
        saveAll(); renderPrintFiles();
        toast(t('plib.saved') || 'Saved', 'success');
      },
    });
  }

  // warnIfAlreadyHave is public because it is a real library operation — "is
  // this one we already have?" — that any future ingest path needs, not just
  // the picker. It is also the one branch here that DELETES a record, so it
  // is worth being able to drive end to end.
  /**
   * Move thumbnails out of the store, one record at a time, on proof.
   *
   * THE ONLY RULE THAT MATTERS: the in-store copy is dropped after the on-disk
   * one has been read back and compared, and never before. `printLibSaveThumb`
   * does the write and the read-back in a single main-process call for exactly
   * that reason — a verification the renderer had to ask for separately is one
   * a reload could land in the middle of.
   *
   * A record that fails keeps its picture where it is and is tried again next
   * launch. Nothing is deleted, ever: the worst case is a library that has not
   * shrunk yet.
   *
   * Paced deliberately. A shop with three thousand thumbnails is 40 MB of
   * base64 to rewrite, and doing it in one pass would freeze the window on the
   * launch after an update — which is exactly when somebody is least willing to
   * believe nothing is wrong.
   */
  let _migrating = false;
  async function migrateThumbsToDisk() {
    const hub = api();
    const TS = (typeof window !== 'undefined' && window.KhaytThumbStore) || null;
    if (_migrating || !TS || !hub || !hub.printLibSaveThumb) return;
    const plan = TS.planMigration(printFiles || []);
    if (!plan.length) return;
    _migrating = true;
    let moved = 0, sinceSave = 0;
    try {
      /* THE WHOLE LIBRARY, NOT FORTY OF IT.
       *
       * This did `plan.slice(0, 40)` — one slice per launch — because a round
       * was expensive: painting every card cost 701 ms at 3,415 records and was
       * paid on every round. So a shop with 3,415 files needed EIGHTY-SIX
       * launches to finish, and until it did, its data file stayed over the size
       * the store will save at. The thing this migration exists to fix stayed
       * broken for months of daily use.
       *
       * Painting is bounded now (a page, not the library), and the write itself
       * was never the cost: 0.8 ms per preview, measured. 3,415 of them is about
       * six seconds of background work, yielding to the window between each, and
       * the shop is under the cap when they next close the app instead of in
       * March.
       *
       * Saved every 400 so progress survives a quit half way; a crash before a
       * save leaves verified files on disk that the next run simply rewrites. */
      for (const item of plan) {
        const rec = (printFiles || []).find((r) => r.id === item.id);
        if (!rec || !TS.isDataUrl(rec.thumb)) continue;
        let res = null;
        try { res = await hub.printLibSaveThumb(rec.id, rec.thumb); } catch (_) { res = null; }
        const patch = TS.completeMigration(rec, res && res.ok ? res : null);
        if (!patch.migrated) continue;                 // keeps its picture, tried again next time
        cacheThumb(rec.id, rec.thumb);                 // so the card does not blink
        delete rec.thumb;
        rec.thumbFile = patch.thumbFile;
        moved++;
        sinceSave++;
        if (sinceSave >= 400) { sinceSave = 0; saveAll(); }
        await new Promise((r) => setTimeout(r, 0));    // let the window breathe
      }
    } finally { _migrating = false; }
    if (moved) { saveAll(); renderPrintFiles(); }
  }

  /* ── A model brought down from the bucket ──────────────────────────────────
   *
   * The Mac adopts models the shop put in its storage bucket by hand without
   * downloading them: a record with no hash, no measurements and no picture,
   * and a `.online` marker in its folder. Opening one here downloads it (main.js
   * `printLibBringDown`), and main says so. This reads it the way an import
   * does, as the Mac does after its own download (LibraryStorage.fillDownloaded).
   */

  /** The folder main.js keeps a record's files in (lib/print-library-location.js `itemDirName`). */
  function itemDirNameOf(id) {
    const base = String(id == null ? '' : id).trim().split(/[\\/]/).pop() || '';
    return base.replace(/[^a-zA-Z0-9_-]/g, '_') || 'unsorted';
  }

  async function onBroughtDown(d) {
    if (!d || !d.dirName || !d.filename) return;
    const rec = (printFiles || []).find((r) => r && itemDirNameOf(r.id) === d.dirName);
    if (!rec) return;
    const name = rec.name || rec.originalName || d.filename;
    // The record's own file: its size and hash are now known. A part of a
    // multi-file print is read for its picture and numbers the same way.
    if (rec.sourceFile && rec.sourceFile.filename === d.filename) {
      if (Number(d.size) > 0) rec.sourceFile.size = Number(d.size);
      if (d.contentHash) rec.contentHash = d.contentHash;
    }
    // The duplicate the bucket listing could not catch, caught now that the
    // bytes are here. Said, not acted on: which copy to keep is the shop's call.
    const twin = d.contentHash
      ? (printFiles || []).find((r) => r && r !== rec && r.contentHash === d.contentHash)
      : null;
    if (twin) {
      toast(t('plib.brought_down_dup', { name, other: twin.name || twin.originalName || '' }), 'warning', 7000);
    } else {
      toast(t('plib.brought_down', { name }), 'success', 4000);
    }
    await enrichPrintFile(rec, d.fullPath);   // saves and redraws
  }

  {
    const hub = api();
    if (hub && typeof hub.onPrintLibBroughtDown === 'function') hub.onPrintLibBroughtDown((d) => { onBroughtDown(d).catch(() => {}); });
  }

  const pub = { renderPrintFiles, enrichPrintFile, pictureJpeg, migrateThumbsToDisk, addPrintFile, addFromPath, openInSlicer, editPrintFile, deletePrintFile, attachConverted, importConvertedAsNew, warnIfAlreadyHave, identifyPrintFile, onBroughtDown };
  Object.assign(global, pub);
  global.KhaytPrintFiles = pub;
  if (typeof module !== 'undefined' && module.exports) module.exports = pub;
})(typeof globalThis !== 'undefined' ? globalThis : this);
