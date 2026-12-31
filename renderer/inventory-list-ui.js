/**
 * Inventory: search, sort and bulk actions (Dec 3 review; Figma 7Iqw0GcrLLRW7CLDEhTa1P page 213:151,
 * signed off by Dev Hub). The rules are lib/inventory-list.js; this is the window's side.
 *
 * - The search finds material, colour, brand, location, lot and notes, and says how many match.
 * - Sort is remembered on this computer (localStorage).
 * - "⋯ › Select spools" puts a checkbox on every row (refined look, Dec 25); "Select N shown" ticks the
 *   rows the search shows, no others.
 * - Meanwhile the bulk bar stands where the totals do: Print labels (one document), Set reorder point,
 *   Move to location (each spool moved whole, through the rule the row's Move uses), Delete — which
 *   leaves a spool a job has reserved out unless "Also delete reserved spools" is ticked, and offers one
 *   Undo for the batch — and Clear, which puts the checkboxes away. One spool's Delete is unchanged.
 */
(function (global) {
  const LIST = () => global.KhaytInventoryList;
  const SORT_KEY = 'khayt.inventory.sort';
  const selected = new Set();
  let picking = false;
  let lastShown = [];
  let lastTerm = null;

  function sortKey() {
    try { const k = global.localStorage && global.localStorage.getItem(SORT_KEY); return LIST() && LIST().SORTS.indexOf(k) !== -1 ? k : 'material'; } catch (_) { return 'material'; }
  }
  function setSortKey(k) { try { global.localStorage && global.localStorage.setItem(SORT_KEY, k); } catch (_) { /* this computer only */ } }

  /** Who holds a spool: open jobs that name it (even unsliced) and printer heads it is loaded on (lib/inventory-list.js holdersOf). */
  function heldBy(spoolId) {
    return LIST() ? LIST().holdersOf(spoolId, {
      orders: typeof printLog !== 'undefined' && Array.isArray(printLog) ? printLog : [],
      machines: typeof machines !== 'undefined' && Array.isArray(machines) ? machines : [],
      isOpen: (o) => !!(global.KhaytOrderStatus && global.KhaytOrderStatus.isOpen(o)),
      jobRef: (o) => (typeof jobRef === 'function' ? jobRef(o) : o.id),
      headLabel: (h) => tr('inv.held_head', { n: Number(h) + 1 }),
    }) : [];
  }

  /**
   * The rows to show: `scoped` searched by `term`, in the remembered order. Remembers them, so
   * "Select N shown" means exactly these.
   */
  function visible(scoped, term) {
    const L = LIST();
    if (!L) return scoped;
    const locs = typeof locations !== 'undefined' ? locations : [];
    const found = L.search(scoped, term, { locations: locs });
    const shown = L.sort(found, sortKey(), { isLow: typeof isLowStock === 'function' ? isLowStock : null });
    lastShown = shown.map((i) => i.id);
    // A spool the search now hides is UNTICKED (#2950 read): with three PLA ticked and a search for
    // "petg", a bulk Delete must not reach the three no one can see.
    const t = String(term || '');
    if (lastTerm !== null && t !== lastTerm) { const seen = new Set(lastShown); for (const id of Array.from(selected)) if (!seen.has(id)) selected.delete(id); }
    lastTerm = t;
    return shown;
  }

  const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s));
  const tr = (k, p) => (typeof t === 'function' ? t(k, p) : k);

  function checkCell(item) {
    return `<td class="inv-check"><input type="checkbox" class="inv-row-check" data-inv-check="${esc(item.id)}"${selected.has(item.id) ? ' checked' : ''} aria-label="${esc(tr('inv.select_one', { name: item.material || item.id }))}"></td>`;
  }

  /** The toolbar's count ("1 of 5") and Sort menu, the select-all box, and the bulk bar. */
  function paintChrome(shownCount, totalCount, term) {
    const count = document.getElementById('invSearchCount');
    if (count) count.textContent = term && term.trim() ? tr('inv.match_count', { n: shownCount, total: totalCount }) : '';
    const sortSel = document.getElementById('invSort');
    if (sortSel && LIST()) {
      const k = sortKey();
      const lang = typeof i18n !== 'undefined' ? String(i18n.current) : '';
      if (sortSel.dataset.lang !== lang) sortSel.innerHTML = LIST().SORTS.map((s) => `<option value="${s}">${esc(tr('inv.sort_' + s))}</option>`).join('');
      sortSel.dataset.lang = lang;   // drawn again after a language switch
      sortSel.value = k;
    }
    const all = document.getElementById('invSelectAll');
    if (all) {
      const ticked = lastShown.filter((id) => selected.has(id)).length;
      all.checked = ticked > 0 && ticked === lastShown.length;
      all.indeterminate = ticked > 0 && ticked < lastShown.length;
      all.setAttribute('aria-label', tr('inv.select_shown', { n: lastShown.length }));
      all.title = tr('inv.select_shown', { n: lastShown.length });
    }
    const bar = document.getElementById('invBulkBar');
    if (!bar) return;
    // Spools that are gone (deleted elsewhere, a sync) leave the selection.
    const have = new Set((typeof inventory !== 'undefined' ? inventory : []).map((i) => i && i.id));
    for (const id of Array.from(selected)) if (!have.has(id)) selected.delete(id);
    const on = picking || selected.size > 0;
    const table = document.getElementById('inventoryTable'), totals = document.getElementById('invValuationSummary');
    if (table) table.classList.toggle('is-picking', on);
    if (totals) totals.hidden = on;
    bar.hidden = !on;
    if (!on) { bar.innerHTML = ''; return; }
    const { html } = global.KhaytHtml;
    const press = (act, key, cls) => html`<button type="button" class="iv-link ${cls || ''}" data-inv-bulk="${act}" ${selected.size || act === 'clear' ? '' : 'disabled'}>${tr(key)}</button>`;
    bar.innerHTML = html`<b class="inv-bulk-count" aria-live="polite">${tr('inv.bulk_selected', { n: selected.size })}</b>
      ${press('labels', 'inv.bulk_labels')}${press('reorder', 'inv.bulk_reorder')}${press('move', 'inv.bulk_move')}${press('delete', 'inv.bulk_delete', 'is-danger')}${press('clear', 'inv.bulk_clear', 'is-quiet')}`;
  }

  /** "Select spools": the checkboxes appear; Clear and Escape put them away. */
  function pick(on) {
    picking = !!on;
    if (!on) selected.clear();
    redraw();
    const first = on && document.querySelector('#inventoryTable [data-inv-check]');
    if (first) first.focus();
  }

  function redraw() { if (typeof renderInventory === 'function') renderInventory(); }

  /** What a bulk action acts on: ticked AND shown (and still in the book). */
  function ids() {
    const shown = new Set(lastShown);
    return Array.from(selected).filter((id) => shown.has(id) && (typeof inventory !== 'undefined' ? inventory : []).some((i) => i && i.id === id));
  }

  /** Move every ticked spool, whole, to one location (the rule the row's Transfer uses). */
  function bulkMove() {
    const locs = typeof locations !== 'undefined' ? locations : [];
    if (!locs.length) { toast(tr('inv.transfer_no_locations'), 'info'); return; }
    openFormModal({
      sizeLg: false,
      title: tr('inv.bulk_move_title', { n: ids().length }),
      saveLabel: tr('inv.transfer_confirm'),
      bodyHtml: `<label class="form-label" for="invBulkDest">${esc(tr('inv.bulk_move_to'))}</label>
        <select id="invBulkDest">${locs.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}</select>`,
      onSave(modal) {
        const dest = modal.querySelector('#invBulkDest').value || undefined;
        // Every spool decided FIRST (the rule is pure), then applied together, so a refusal or a
        // throw part-way leaves nothing half-moved (#2950 read). Skipped ones are said, with why.
        const plans = [];
        let skipped = 0;
        for (const id of ids()) {
          const item = inventory.find((i) => i.id === id);
          if (!item) continue;
          if ((item.locationId || undefined) === dest) continue;   // already there: nothing to move
          const out = global.KhaytSpoolEdit.transferStock(item, { dest, qty: Math.round(+item.weight || 0) }, { newId: uid('INV') });
          if (out.refused) { skipped++; continue; }
          plans.push({ item, next: out.spools[0] });
        }
        for (const { item, next } of plans) {
          for (const k of Object.keys(item)) if (!(k in next)) delete item[k];
          Object.assign(item, next);
        }
        if (plans.length && typeof saveAll === 'function') saveAll();
        redraw();
        toast(skipped ? tr('inv.bulk_moved_skipped', { n: plans.length, skipped }) : tr('inv.bulk_moved', { n: plans.length }), skipped ? 'warning' : 'success', 5000);
        return true;
      },
    });
  }

  /** One reorder point for every ticked spool. */
  function bulkReorder() {
    openFormModal({
      sizeLg: false,
      title: tr('inv.bulk_reorder_title', { n: ids().length }),
      saveLabel: tr('common.save'),
      bodyHtml: `<label class="form-label" for="invBulkReorder">${esc(tr('inv.bulk_reorder_label'))}</label>
        <input type="number" id="invBulkReorder" min="0" step="10" inputmode="numeric">`,
      onSave(modal) {
        const v = Math.round(+modal.querySelector('#invBulkReorder').value);
        if (!Number.isFinite(v) || v < 0) { toast(tr('inv.bulk_reorder_invalid'), 'error'); return false; }
        for (const id of ids()) { const item = inventory.find((i) => i.id === id); if (item) item.reorderPoint = v; }
        if (typeof saveAll === 'function') saveAll();
        redraw();
        toast(tr('inv.bulk_reorder_done', { n: ids().length }), 'success');
        return true;
      },
    });
  }

  /** Delete the ticked spools, reserved ones left out unless asked; one Undo for the batch. */
  function bulkDelete() {
    const L = LIST();
    const name = (id) => { const i = inventory.find((x) => x.id === id); return i ? [i.material, i.colourVariant].filter(Boolean).join(' ') || id : id; };
    const plan = (includeHeld) => L.bulkDeletePlan(inventory, ids(), { heldBy, includeHeld });
    const body = (p) => `<p class="inv-del-lead">${esc(tr('inv.bulk_delete_will', { n: p.remove.length, names: p.remove.map(name).join(', ') }))}</p>
      ${p.kept.length ? `<p class="inv-del-kept">${esc(tr('inv.bulk_delete_kept', { n: p.kept.length, list: p.kept.map((k) => name(k.id) + ' (' + k.jobs.join(', ') + ')').join('; ') }))}</p>` : ''}`;
    const first = plan(false);
    const anyHeld = first.kept.length > 0;
    openFormModal({
      sizeLg: false,
      title: tr('inv.bulk_delete_title', { n: first.remove.length }),
      saveLabel: tr('inv.bulk_delete_go', { n: first.remove.length }),
      bodyHtml: `<div id="invDelPlan">${body(first)}</div>
        ${anyHeld ? `<label class="inv-del-also"><input type="checkbox" id="invDelHeld"> ${esc(tr('inv.bulk_delete_also'))}</label>` : ''}`,
      onMount(modal) {
        const box = modal.querySelector('#invDelHeld');
        if (box) box.addEventListener('change', () => { modal.querySelector('#invDelPlan').innerHTML = body(plan(box.checked)); });
      },
      onSave(modal) {
        const box = modal.querySelector('#invDelHeld');
        const p = plan(!!(box && box.checked));
        if (!p.remove.length) return true;
        // Each with its place, so Undo puts them back where they were.
        const removed = p.remove.map((id) => ({ idx: inventory.findIndex((i) => i.id === id), item: inventory.find((i) => i.id === id) }))
          .filter((x) => x.item).sort((a, b) => a.idx - b.idx);
        inventory = inventory.filter((i) => p.remove.indexOf(i.id) === -1);
        for (const id of p.remove) selected.delete(id);
        if (typeof saveAll === 'function') saveAll();
        redraw();
        toast(tr('inv.bulk_deleted', { n: removed.length }), 'success', 7000, {
          undo: () => {
            for (const r of removed) inventory.splice(Math.min(Math.max(r.idx, 0), inventory.length), 0, r.item);
            if (typeof saveAll === 'function') saveAll();
            redraw();
          },
        });
        return true;
      },
    });
  }

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el && el.id === 'invSort') { setSortKey(el.value); redraw(); return; }
    if (el && el.id === 'invSelectAll') {
      // "Select N shown": the rows the search shows, no others.
      for (const id of lastShown) { if (el.checked) selected.add(id); else selected.delete(id); }
      redraw();
      return;
    }
    const check = el && el.closest && el.closest('[data-inv-check]');
    if (check) { const id = check.getAttribute('data-inv-check'); if (check.checked) selected.add(id); else selected.delete(id); redraw(); }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('[data-inv-clear-search]')) {
      const input = document.getElementById('invSearch');
      if (input) { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); }
      return;
    }
    const b = e.target.closest && e.target.closest('#invBulkBar [data-inv-bulk]');
    if (!b) return;
    const act = b.getAttribute('data-inv-bulk');
    if (act === 'clear') pick(false);
    else if (act === 'move') bulkMove();
    else if (act === 'labels') { if (typeof printSpoolLabels === 'function') printSpoolLabels(ids()); }
    else if (act === 'reorder') bulkReorder();
    else if (act === 'delete') bulkDelete();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !(picking || selected.size)) return;
    const tab = document.getElementById('inventory-tab');
    if (tab && tab.offsetParent === null) return;   // the Inventory tab is not on screen
    if (document.querySelector('.modal-backdrop')) return;   // a dialog's own Escape
    pick(false);
  });

  global.KhaytInventoryListUI = { visible, checkCell, paintChrome, pick, heldBy, selected, _lastShown: () => lastShown.slice() };
})(typeof globalThis !== 'undefined' ? globalThis : window);
