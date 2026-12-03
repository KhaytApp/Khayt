/**
 * "Materials on your quote form" — Settings › Sales channels › Quote form (khayt-cloud #237 point 6;
 * Figma 7Iqw0GcrLLRW7CLDEhTa1P page 160:151 frame F; signed off by Dev Hub, Dec 3).
 *
 * The shop ticks up to eight materials from its Inventory, and the colours of each it will print. The
 * choice is saved as settings.lanApi.intakeQuote.offers = [{ material, colors: [name] }] and the quote
 * sheet publishes it (lib/quote-sheet.js offersFrom): a colour only while a spool of it has filament
 * left, each material priced at the dearest per kg of its chosen colours. Names and colours only ever
 * reach the customer.
 */
(function (global) {
  const MAX = 8;
  const low = (s) => String(s || '').trim().toLowerCase();
  const tr = (k, p) => (typeof t === 'function' ? t(k, p) : k);
  const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s));
  const QS = () => global.KhaytQuoteSheet;
  const CN = () => global.KhaytColourName;

  /** The colour a spool shows as: its own name, else an everyday name for its hex in the shop's language. */
  function colourOf(spool) {
    const lang = (global.i18n && global.i18n.current) || 'en';
    return QS() && QS().colourOf ? QS().colourOf(spool, { colourName: (hex) => (CN() ? CN().colourName(hex, lang) : null) }) : String(spool.colourVariant || spool.color || '');
  }

  /** Inventory grouped by material: [{ material, spools, colours: [{ name, hex, inStock }] }]. */
  function materials() {
    const inv = (typeof inventory !== 'undefined' && Array.isArray(inventory)) ? inventory : [];
    const by = new Map();
    for (const sp of inv) {
      if (!sp || !String(sp.material || '').trim()) continue;
      const key = low(sp.material);
      if (!by.has(key)) by.set(key, { material: String(sp.material).trim(), spools: [], colours: new Map() });
      const g = by.get(key);
      g.spools.push(sp);
      const name = colourOf(sp);
      if (!name) continue;
      const c = g.colours.get(low(name)) || { name, hex: /^#[0-9a-f]{6}$/i.test(String(sp.color || '')) ? sp.color : '', inStock: false };
      if (+sp.weight > 0) c.inStock = true;
      g.colours.set(low(name), c);
    }
    return Array.from(by.values()).map((g) => ({ material: g.material, spools: g.spools, colours: Array.from(g.colours.values()) }))
      .sort((a, b) => a.material.localeCompare(b.material));
  }

  /** The saved choice, as a map material → Set of colour names (lower-case). */
  function saved() {
    const cfg = (typeof settings !== 'undefined' && settings.lanApi && settings.lanApi.intakeQuote) || {};
    const m = new Map();
    for (const o of Array.isArray(cfg.offers) ? cfg.offers : []) {
      if (o && typeof o.material === 'string') m.set(low(o.material), new Set((o.colors || []).map(low)));
    }
    return m;
  }

  let draft = null;   // Map material(lower) → Set(colour lower), while the shop edits

  /** The price basis shown for a material: the dearest per kg of the chosen colours in stock (lib/quote-sheet.js). */
  function basisLine(g, chosen) {
    const SE = global.KhaytSpoolEdit;
    const reclaims = !!(global.KhaytTax && settings && (global.KhaytTax.profileFromSettings(settings).rates || []).length);
    const cost = (i) => ((SE && SE.netCost && i.cost != null) ? SE.netCost(i, reclaims) : (+i.cost || 0));
    const kg = (i) => (+i.spoolWeight || 1000) / 1000;
    const inStock = g.spools.filter((i) => +i.weight > 0);
    const pool = chosen && chosen.size ? inStock.filter((i) => chosen.has(low(colourOf(i)))) : [];
    const n = tr(inStock.length === 1 ? 'qfm.spools_one' : 'qfm.spools_many', { n: inStock.length });
    if (!chosen || !chosen.size) return n + ' · ' + tr('qfm.not_on_form');
    if (!pool.length) return n + ' · ' + tr('qfm.none_in_stock');
    const per = Math.max(...pool.map((i) => cost(i) / kg(i)));
    const money = typeof fmtMoney === 'function' ? fmtMoney(per) : per.toFixed(2);
    // Isolated left-to-right, so Arabic around "SAR 92.00" cannot reorder it.
    return n + ' · ' + tr('qfm.priced_from', { price: '\u2066' + money + '\u2069' });
  }

  function html() {
    const groups = materials();
    if (!draft) draft = saved();
    const chosenCount = Array.from(draft.values()).filter((s) => s.size).length;
    const full = chosenCount >= MAX;
    if (!groups.length) {
      return `<div class="qfm-head"><h3 class="settings-card-title">${esc(tr('qfm.title'))}</h3></div>
        <p class="settings-hint">${esc(tr('qfm.empty'))}</p>
        <button type="button" class="btn small" data-qfm="inventory">${esc(tr('qfm.open_inventory'))}</button>`;
    }
    const rows = groups.map((g) => {
      const key = low(g.material);
      const chosen = draft.get(key);
      const on = !!(chosen && chosen.size);
      const chips = g.colours.map((c) => {
        const sel = on && chosen.has(low(c.name));
        return `<button type="button" class="qfm-chip${sel ? ' is-on' : ''}" data-qfm="colour" data-m="${esc(key)}" data-c="${esc(c.name)}"
          aria-pressed="${sel ? 'true' : 'false'}"${c.inStock ? '' : ' disabled title="' + esc(tr('qfm.out_of_stock')) + '"'}>
          <span class="qfm-swatch" style="background:${esc(c.hex || '#BBBBBB')}"></span>${esc(c.name)}</button>`;
      }).join('');
      return `<div class="qfm-row${on ? '' : ' is-off'}">
        <label class="qfm-check"><input type="checkbox" data-qfm="material" data-m="${esc(key)}"${on ? ' checked' : ''}${!on && full ? ' disabled' : ''}>
          <span class="qfm-name">${esc(g.material)}</span></label>
        <span class="qfm-sub">${esc(basisLine(g, chosen))}</span>
        <div class="qfm-chips">${chips}</div></div>`;
    }).join('');
    return `<div class="qfm-head"><h3 class="settings-card-title">${esc(tr('qfm.title'))}</h3>
        <span class="qfm-count">${esc(tr('qfm.count', { n: chosenCount, max: MAX }))}</span></div>
      <p class="settings-hint">${esc(tr('qfm.hint'))}</p>
      ${rows}
      <p class="settings-hint">${esc(tr('qfm.other_note'))}</p>
      <button type="button" class="btn primary small" data-qfm="save">${esc(tr('qfe.save'))}</button>`;
  }

  function render() {
    const host = document.getElementById('quoteFormMaterialsSection');
    if (!host) return;
    host.innerHTML = html();
  }

  /** The draft as the setting it saves: materials with at least one colour, at most eight, in Inventory's names. */
  function toSetting() {
    const groups = materials();
    const out = [];
    for (const g of groups) {
      const chosen = draft.get(low(g.material));
      if (!chosen || !chosen.size) continue;
      const colors = g.colours.filter((c) => chosen.has(low(c.name))).map((c) => c.name);
      if (colors.length) out.push({ material: g.material, colors });
      if (out.length >= MAX) break;
    }
    return out;
  }

  async function save() {
    if (typeof settings === 'undefined') return;
    const lan = settings.lanApi || (settings.lanApi = {});
    lan.intakeQuote = Object.assign({}, lan.intakeQuote || {}, { offers: toSetting() });
    if (typeof saveAll === 'function') saveAll();
    // The sheet is built from the book on disk: written first, then published.
    if (typeof flushSave === 'function') { try { await flushSave(); } catch (_) { /* the publish says */ } }
    try { if (global.hubAPI && global.hubAPI.quoteSheetPublish) await global.hubAPI.quoteSheetPublish(); } catch (_) { /* status shows it */ }
    if (typeof toast === 'function') toast(tr('qfm.saved'), 'success', 2500);
    draft = null;
    render();
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('#quoteFormMaterialsSection [data-qfm]');
    if (!el) return;
    const act = el.getAttribute('data-qfm');
    if (act === 'save') { save(); return; }
    if (act === 'inventory') { if (typeof switchTab === 'function') switchTab('inventory'); return; }
    if (act === 'colour') {
      const key = el.getAttribute('data-m');
      const name = low(el.getAttribute('data-c'));
      const set = draft.get(key) || new Set();
      if (set.has(name)) set.delete(name);
      else {
        const count = Array.from(draft.values()).filter((s) => s.size).length;
        if (!set.size && count >= MAX) return;   // an eighth material is the last
        set.add(name);
      }
      draft.set(key, set);
      render();
    }
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('#quoteFormMaterialsSection [data-qfm="material"]');
    if (!el) return;
    const key = el.getAttribute('data-m');
    if (el.checked) {
      // Ticking a material takes every colour of it in stock; untick a colour to leave it off.
      const g = materials().find((x) => low(x.material) === key);
      draft.set(key, new Set((g ? g.colours.filter((c) => c.inStock) : []).map((c) => low(c.name))));
    } else draft.set(key, new Set());
    render();
  });

  global.renderQuoteFormMaterials = render;
  global.KhaytQuoteFormMaterials = { materials, toSetting: () => { if (!draft) draft = saved(); return toSetting(); }, html: () => html(), _draft: () => draft, _reset: () => { draft = null; } };
})(typeof globalThis !== 'undefined' ? globalThis : window);
