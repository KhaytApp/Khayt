/**
 * Inventory, the refined look (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 442:151, approved by Turki on Dec 25):
 * the stock list first, one list of what runs short, and the rest folded below.
 *
 * Only Khayt's own page has it (index.html, `#invRunningShort`); Bed Ready keeps the page that
 * renderer/inventory.js draws, and both share every action (edit, adjust, draft an order).
 *
 * No stock rule is decided here. What runs short, and how much to order, is lib/reorder.js
 * `runningShort`; what open jobs need is `demandByItem` in the same file, so the line above the list,
 * the column "For open jobs" and Running short can't disagree about a spool.
 */
(function (global) {
  const { html, rawHtml } = global.KhaytHtml || require('../lib/html-tag.js');
  const el = (id) => document.getElementById(id);
  const R = () => global.KhaytReorder;
  const OPEN_KEY = 'khayt.inventory.open';
  const NAMES_SHOWN = 3;
  /** Runs out this soon: worth a word on the row even while it isn't on the list. */
  const SOON_DAYS = 30;

  // vouched: icons.js draws the shared line icon; app-helpers.js colourSwatchHtml is a safeCssColor swatch
  const icon = (name, size) => rawHtml(global.KhaytIcons ? global.KhaytIcons.icon(name, size) : '');
  const swatch = (item) => rawHtml(colourSwatchHtml(item.color, 16));

  const here = () => !!el('invRunningShort');

  /* ---- figures ---- */
  const unitKey = (item) => {
    const u = global.KhaytInventoryUnits ? global.KhaytInventoryUnits.unitOf(item) : 'g';
    return u === 'g' && item && item.materialType === 'resin' ? 'ml' : u;
  };
  const unitWord = (u) => (u === 'ml' ? 'mL' : u === 'sheet' ? t('inv.unit_sheets') : t('common.grams'));
  const amount = (n, u) => fmtCount(u === 'sheet' ? Math.round(n * 10) / 10 : Math.round(n));
  /** "360 g" as text, kept together inside a sentence of either direction. */
  const plain = (n, u) => `\u2068${amount(n, u)} ${unitWord(u)}\u2069`;
  const figure = (n, u, cls) => html`<span class="iv-num ${cls || ''}"><b>${amount(n, u)}</b> <small>${unitWord(u)}</small></span>`;
  const money = (n) => {
    const s = fmtPrice(n), m = /^(\D*?)(-?\d[\d.,\u066b\u066c]*|-?[\u0660-\u0669][\u0660-\u0669.,\u066b\u066c]*)(\D*)$/.exec(s);
    const cur = (x) => (x.trim() ? html`<small>${x.trim()}</small>` : '');
    return m ? html`<span class="iv-num">${cur(m[1])} <b dir="ltr">${m[2]}</b> ${cur(m[3])}</span>` : html`<span class="iv-num" dir="ltr">${s}</span>`;
  };

  const nameOf = (item) => item.material || item.name || t('inv.unknown_material');
  /** The colour's word, unless the name already says it ("PLA+ Black" says it in Arabic too). */
  const colourOf = (item) => {
    const c = spoolColourWord(item), said = nameOf(item).toLowerCase(), C = global.KhaytColourName;
    const plainName = C ? C.colourName(item.color, 'en') : '';
    return c && ![c, plainName].some((w) => w && said.includes(w.toLowerCase())) ? c : '';
  };
  /** Three names, then how many more. */
  const names = (list) => list.slice(0, NAMES_SHOWN).map((n) => `\u2068${n}\u2069`).join(', ')
    + (list.length > NAMES_SHOWN ? ' ' + t('plib.lh_more', { n: fmtCount(list.length - NAMES_SHOWN) }) : '');
  const pointOf = (item) => (global.KhaytInventoryUnits ? global.KhaytInventoryUnits.lowThreshold(item, settings)
    : (item.reorderPoint ?? settings.lowStockThreshold ?? 200));
  /** What one order of it is: its own size, a bottle, a sheet, else a 1 kg spool (lib/purchase-orders.js). */
  const sizeOf = (item) => (global.KhaytPurchaseOrders ? global.KhaytPurchaseOrders.draft({ item }).qty : 1000);

  const usage = () => ({ now: Date.now(), windowDays: 30, leadDays: 14, targetDays: 45, partGrams: partGramsConsumed });
  function shortRows(items) {
    return R().runningShort(items, printLog, { ...usage(), isLow: isLowStock, pointOf, sizeOf, purchaseOrders });
  }

  /* ---- the line above the list ---- */
  function drawWarning(demand) {
    const host = el('invShortLine');
    const short = demand.spools.filter((r) => r.shortG > 0);
    host.hidden = !short.length;
    if (!short.length) { host.innerHTML = ''; return; }
    const need = (r) => plain(Math.max(1, r.shortG), unitKey(r.item));
    const text = short.length === 1
      ? t('inv.jobs_short', { left: need(short[0]), name: `\u2068${nameOf(short[0].item)}\u2069` })
      : t('inv.jobs_short_list', { list: names(short.map((r) => `${nameOf(r.item)} ${need(r)}`)) });
    host.innerHTML = html`${icon('alert', 16)}<span>${text}</span>`;
  }

  /* ---- the totals under "Stock list" ---- */
  function drawTotals(items, short) {
    const host = el('invValuationSummary');
    if (!items.length) { host.innerHTML = ''; return; }
    const held = new Map();
    for (const i of items) { const u = unitKey(i); held.set(u, (held.get(u) || 0) + Math.max(0, +i.weight || 0)); }
    const worth = items.reduce((s, i) => s + global.KhaytInventoryList.valueOf(i), 0);
    const [before, after] = t('inv.worth').split('{amount}');
    const bits = [
      html`<span>${countPhrase('mcost.spools', items.length, fmtCount(items.length))}</span>`,
      ...['g', 'ml', 'sheet'].filter((u) => held.has(u)).map((u) => figure(held.get(u), u)),
      html`<span>${before}${money(worth)}${after || ''}</span>`,
      ...(short.length ? [html`<span class="iv-warn">${countPhrase('inv.short_n', short.length, fmtCount(short.length))}</span>`] : []),
    ];
    host.innerHTML = html`${bits.map((b, i) => html`${i ? html`<span class="iv-sep" aria-hidden="true">·</span>` : ''}${b}`)}`;
  }

  /* ---- one spool ---- */
  const act = (name, id, label, cls) => html`<button type="button" class="${cls || ''}" data-act="${name}" data-id="${id}">${label}</button>`;
  const SEP = html`<div class="ovf-sep"></div>`;

  /** Days since its last drying, for a material that takes up water: null when it doesn't, Infinity when never dried. */
  function dryDays(item) {
    const m = String(item.material || '').toLowerCase();
    if (!['nylon', 'pa', 'tpu', 'tpe', 'pva', 'petg'].some((h) => m.includes(h))) return null;
    const last = (item.dryingLog || []).map((d) => d.date || '').sort().pop();
    return last ? Math.max(0, Math.floor((Date.now() - new Date(last + 'T00:00:00').getTime()) / 86400000)) : Infinity;
  }

  /** The quiet line under the name, and what on it needs somebody (amber). */
  function under(item, ctx) {
    const bits = [item.brand, colourOf(item), item.materialType === 'resin' ? t('inv.type_resin') : '', item.lot,
      (ctx.places.find((l) => l.id === item.locationId) || {}).name];
    if (item.printTemp || item.bedTemp) bits.push([item.printTemp, item.bedTemp].filter(Boolean).map((x) => `${x}°C`).join(' / '));
    const warn = [];
    const days = ctx.runway[item.id] && ctx.runway[item.id].daysLeft;
    if (days != null && days <= SOON_DAYS && !(ctx.need.get(item.id) || {}).shortG) warn.push(countPhrase('inv.empty_in', Math.round(days)));
    const opened = item.openedAt || item.purchasedAt;
    const months = opened ? Math.floor((Date.now() - new Date(opened + 'T00:00:00').getTime()) / (30.44 * 86400000)) : 0;
    if (months >= 12) warn.push(countPhrase('inv.months_old', months)); else if (months >= 6) bits.push(countPhrase('inv.months_old', months));
    const dry = dryDays(item);
    if (dry != null && dry !== Infinity && dry > 7) warn.push(t('inv.dry_warn'));
    const text = bits.filter(Boolean).map((b) => html`<bdi>${b}</bdi>`).concat(warn.map((w) => html`<span class="iv-warn">${w}</span>`));
    return html`${text.map((b, i) => html`${i ? ' · ' : ''}${b}`)}`;
  }

  function rowMenu(item, ctx) {
    const dry = dryDays(item);
    const dryNote = dry == null ? '' : dry > 7 ? t('inv.dry_warn') : t('inv.dry_ok', { n: dry });
    const tests = ctx.tests.get(item.id) || 0;
    const note = (label, extra) => html`${label}${extra ? html`<small>${extra}</small>` : ''}`;
    return html`<details class="ovf act-end">
      <summary class="iv-more" role="button" aria-label="${t('common.more')}: ${nameOf(item)}" title="${t('common.more')}">${icon('more', 16)}</summary>
      <div class="ovf-menu">
        ${act('edit-inv', item.id, t('common.edit'))}
        ${act('adj-inv', item.id, t('inv.adjust_weight'))}
        ${ctx.places.length ? act('inv-transfer', item.id, t('inv.move_to')) : ''}
        ${SEP}
        ${act('inv-spool-history', item.id, t('inv.spool_history'))}
        ${(item.priceHistory || []).length ? act('inv-price-history', item.id, t('inv.price_history')) : ''}
        ${act('inv-test-print', item.id, note(t('inv.test_prints'), tests ? fmtCount(tests) : ''))}
        ${act('inv-dry-log', item.id, note(t('inv.dry_log'), dryNote))}
        ${act('inv-print-label', item.id, t('inv.print_label'))}
        ${SEP}
        ${act('del-inv', item.id, t('inv.bulk_delete'), 'danger')}
      </div></details>`;
  }

  function stockRow(item, ctx) {
    const UI = global.KhaytInventoryListUI;
    const u = unitKey(item), left = +item.weight || 0;
    const full = +item.spoolWeight > 0 ? +item.spoolWeight : (u === 'sheet' ? Math.max(left, 1) : 1000);
    const need = ctx.need.get(item.id), low = ctx.short.has(item.id);
    return html`<tr data-inv-id="${item.id}" class="${UI.selected.has(item.id) ? 'is-selected' : ''}">
      ${rawHtml(UI.checkCell(item))}
      <td><div class="iv-name">${swatch(item)}<div><strong><bdi>${nameOf(item)}</bdi></strong><div class="iv-sub">${under(item, ctx)}</div></div></div></td>
      <td><div class="iv-left ${low ? 'is-low' : ''}"><span class="iv-bar" aria-hidden="true"><i style="inline-size:${Math.max(0, Math.min(100, left / full * 100)).toFixed(1)}%"></i></span>${figure(left, u, low ? 'iv-warn' : '')}</div></td>
      <td class="iv-r">${need ? html`${figure(need.needG, u, need.shortG > 0 ? 'iv-warn' : '')} <span class="iv-sub">· ${countPhrase('dash.pstat_jobs_n', need.jobs, fmtCount(need.jobs))}</span>` : html`<span class="iv-sub">–</span>`}</td>
      <td class="iv-r iv-opt">${figure(pointOf(item), u)}</td>
      <td class="iv-r">${money(+item.cost || 0)}</td>
      <td class="iv-r">${rowMenu(item, ctx)}</td>
    </tr>`; // vouched: inventory-list-ui.js checkCell escapes the id and label
  }

  /* ---- Running short ---- */
  function supplierOf(item) { return (suppliers || []).find((s) => s.id === item.supplierId) || null; }

  function shortRow(s) {
    const item = s.item, u = unitKey(item), sup = supplierOf(item);
    const site = sup && sup.website ? safeHttpUrl(sup.website) : '';
    const bits = [
      item.brand ? html`<bdi>${item.brand}</bdi>` : '',
      sup ? html`<bdi>${sup.name}</bdi>` : t('inv.no_supplier'),
      sup && sup.leadDays ? `${t('sup.lead_time')}: ${countPhrase('maint.days_n', +sup.leadDays)}` : '',
      sup && sup.phone ? html`<a href="https://wa.me/${encodeURIComponent(sup.phone.replace(/\D/g, ''))}" target="_blank" rel="noopener noreferrer"><span dir="ltr">${sup.phone}</span></a>` : '',
      site ? html`<a href="${rawHtml(site)}" target="_blank" rel="noopener noreferrer">${t('sup.website')}</a>` : '',
      s.daysLeft != null && !s.shortG ? html`<span class="iv-warn">${countPhrase('inv.empty_in', s.daysLeft)}</span>` : '',
      s.ordered ? t('inv.on_order') : '',
    ].filter(Boolean);
    const fact = (label, fig) => html`<span class="iv-fact">${label} ${fig}</span>`;
    return html`<li class="iv-short" data-short-id="${item.id}">
      <div class="iv-name">${swatch(item)}<div><strong><bdi>${[nameOf(item), colourOf(item)].filter(Boolean).join(' · ')}</bdi></strong><div class="iv-sub">${bits.map((b, i) => html`${i ? ' · ' : ''}${b}`)}</div></div></div>
      ${fact(t('inv.left'), figure(s.weight, u, 'iv-warn'))}
      ${s.shortG > 0 ? fact(t('inv.open_jobs'), figure(s.committedG, u, 'iv-warn')) : fact(t('inv.point'), figure(s.pointG, u))}
      ${s.aboutG > 0 ? fact(t('inv.order_about'), html`${figure(s.aboutG, u)}${s.spools && u === 'g' ? html` (${countPhrase('mcost.spools', s.spools, fmtCount(s.spools))})` : ''}`) : ''}
      <button type="button" class="btn small" data-iv="reorder" data-id="${item.id}" data-qty="${s.orderG}" data-simple-pro="inventory">${t('inv.reorder')}</button>
    </li>`; // vouched: util.js safeHttpUrl returns the checked http(s) URL already escaped
  }

  function drawShort(rows) {
    el('invRunningShort').hidden = !rows.length;
    el('invShortCount').textContent = rows.length ? fmtCount(rows.length) : '';
    el('invShortRows').innerHTML = html`${rows.map(shortRow)}`;
  }

  /** Grams no spool can be blamed for: the jobs whose parts name none. */
  function drawUnchosen(demand) {
    const host = el('invUnchosen'), u = demand.unchosen;
    host.hidden = !u;
    host.textContent = u ? `${t('inv.no_spool_chosen')}: ${plain(u.needG, 'g')} · ${names(u.jobs.map((j) => j.project || j.id))}` : '';
  }

  /* ---- the folded cards ---- */
  function priceState() {
    const M = global.KhaytMaterialCost;
    if (!M || settings.mode === 'enthusiast') return null;
    let r;
    try { r = M.materialCost({ inventory, minimum: 2 }, {}); } catch (_) { return null; }
    const top = r && r.totals && r.totals.steepest;
    if (!top || top.changePct == null) return { text: t('inv.price_none') };
    const pct = Math.round(top.changePct);
    return pct > 0 ? { text: t('mcost.risen', { name: `\u2068${top.material}\u2069`, pct }), warn: pct >= 10 } : { text: t('inv.price_same') };
  }
  const WAITING = ['draft', 'ordered', 'partial'];
  const STATES = {
    invFoldPrice: priceState,
    invFoldOrders: () => {
      const bad = global.KhaytPoAudit ? global.KhaytPoAudit.findSuspectPurchaseOrders(purchaseOrders, inventory).length : 0;
      if (bad) return { text: t('inv.orders_check'), warn: true };
      const n = purchaseOrders.filter((po) => WAITING.includes(po.status)).length;
      return { text: n ? t('inv.orders_n', { n: fmtCount(n) }) : t('inv.orders_none') };
    },
    invFoldConsumables: () => {
      const low = consumables.filter((c) => c.minStock > 0 && c.stock <= c.minStock).length;
      if (low) return { text: `${fmtCount(consumables.length)} · ${countPhrase('inv.short_n', low, fmtCount(low))}`, warn: true };
      return { text: consumables.length ? fmtCount(consumables.length) : t('inv.none_yet') };
    },
    invFoldSuppliers: () => ({ text: suppliers.length ? fmtCount(suppliers.length) : t('inv.none_yet') }),
  };
  /** The short state beside each folded title: what a person would open it for. */
  function folds() {
    if (!here()) return;
    for (const id of Object.keys(STATES)) {
      const box = el(id), state = STATES[id]();
      box.hidden = !state;
      const line = box.querySelector('.iv-state');
      line.textContent = state ? state.text : '';
      line.classList.toggle('iv-warn', !!(state && state.warn));
    }
  }

  /** Which cards this computer left open. */
  function remembered() { try { return JSON.parse(global.localStorage.getItem(OPEN_KEY)) || []; } catch (_) { return []; } }
  function wire() {
    if (!here()) return;
    for (const id of Object.keys(STATES)) {
      const box = el(id);
      box.open = remembered().includes(id);
      box.addEventListener('toggle', () => {
        try { global.localStorage.setItem(OPEN_KEY, JSON.stringify(Object.keys(STATES).filter((k) => el(k).open))); } catch (_) { /* this computer only */ }
      });
    }
    el('btnInvAdd').addEventListener('click', () => (el('invAddPanel').hidden ? openAdd() : closeAdd()));
    el('btnInvAddClose').addEventListener('click', closeAdd);
    el('btnInvSelect').addEventListener('click', () => global.KhaytInventoryListUI.pick(true));
    el('btnInvDraftAll').addEventListener('click', () => batchGenPOs(shortRows(filterInventoryByLocation(inventory, activeLocation))));
    el('invShortRows').addEventListener('click', (e) => {
      const b = e.target.closest('[data-iv="reorder"]');
      if (b) openReorderModal(b.dataset.id, +b.dataset.qty);
    });
  }

  /** "Add spool": the form, above the list, until it is closed; several spools can go in one after another. */
  function openAdd() {
    el('invAddPanel').hidden = false;
    el('btnInvAdd').setAttribute('aria-expanded', 'true');
    el('invAddPanel').scrollIntoView({ block: 'nearest' });
    el('invMaterial').focus();
  }
  function closeAdd() {
    el('invAddPanel').hidden = true;
    el('btnInvAdd').setAttribute('aria-expanded', 'false');
    el('btnInvAdd').focus();
  }

  /** The whole screen but the folded lists' own rows. `term`: what the search holds. */
  function draw(term) {
    const items = filterInventoryByLocation(inventory, activeLocation);
    const shown = new Set(items.map((i) => i.id));
    const demand = R().demandByItem(printLog, inventory, { partGrams: partGramsConsumed, shows: (i) => shown.has(i.id) });
    const short = shortRows(items);
    drawWarning(demand);
    drawTotals(items, short);
    drawShort(short);
    drawUnchosen(demand);
    folds();
    const UI = global.KhaytInventoryListUI, body = document.querySelector('#inventoryTable tbody');
    const rows = UI.visible(items, term);
    UI.paintChrome(rows.length, items.length, term);
    const line = (text, button) => { body.innerHTML = html`<tr><td colspan="7" class="empty-state">${text} ${button}</td></tr>`; };
    if (!inventory.length) line(t('inv.empty'), html`<button type="button" class="btn small primary" data-act="focus-inv-material">${t('inv.add_spool')}</button>`);
    else if (!items.length) line(t('inv.empty_location'), '');
    else if (!rows.length) line(t('inv.no_match', { term: term.trim() }), html`<button type="button" class="btn small" data-inv-clear-search>${t('inv.clear_search')}</button>`);
    else {
      const tests = new Map();
      for (const tp of testPrints || []) if (tp && tp.spoolId) tests.set(tp.spoolId, (tests.get(tp.spoolId) || 0) + 1);
      const ctx = { need: new Map(demand.spools.map((r) => [r.id, r])), short: new Set(short.map((s) => s.id)), tests,
        runway: R().runwayByItem(items, printLog, usage()), places: locations || [] };
      body.innerHTML = html`${rows.map((i) => stockRow(i, ctx))}`;
    }
  }

  const api = { here, draw, folds, wire, openAdd };
  global.KhaytInventoryView = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
