/**
 * Calculator / build workspace: quote cart, presets, filament picker, quote templates.
 */
const CURRENT_BUILD_KEY = 'hub_current_build_v1';

// In-memory only — the current quote workspace
let currentBuild = [];
let currentBuildFromProductId = null;
let currentClientId = null;
let currentExtraLines = [];
// The most recent quote, so renderExtraLines() can show what a % row actually
// adds without recomputing the base — a second computation is how a breakdown
// stops agreeing with the total above it. Set by updateGrandTotal().
let lastQuote = null;
// Extra material rows for the current part being configured
let currentExtraMaterials = [];
// The calculator's own example is no longer in the form (formIsExample): somebody typed, or something filled it.
let calcExampleOver = false;
function endExample() { calcExampleOver = true; }
// Multicolour and bought-in pieces for the part in the form (from a tester's
// report; the shapes are the Mac's, #1743). Extra colour lines beyond the main
// filament: [{filamentId, grams}]. Purge grams shared over the colours by
// weight. Consumables per printed piece: [{consumableId, qty}].
let currentColourLines = [];
let currentPurgeGrams = 0;
let currentConsumableLines = [];
// BOM: non-printed components + assembly count carried from a product into the order.
let currentComponents = [];
// A product's labour and packaging, ONCE, at the order level (lib/product-
// pricing.js productJobParts): never a part. Shop currency. Set when a product
// with its own rates is added, or a once-labour job is copied; passed to
// newOrder as labourCost / packagingCost.
let currentFixedCosts = { labourCost: 0, packagingCost: 0 };
/** The product's labour and packaging carried once (order-level), costed and
 *  marked up in the cart as the saved job prices them (newOrder's labourCost /
 *  packagingCost). updateGrandTotal reads it through a typeof guard. */
function onceFixedCost() {
  return Math.max(0, +currentFixedCosts.labourCost || 0) + Math.max(0, +currentFixedCosts.packagingCost || 0);
}
/**
 * The once-costs follow the parts they came with. Each product added (and a
 * duplicated or reprinted once-job) is a GROUP: its parts carry the group's
 * key (`onceGroup`, stripped before newOrder) and `currentFixedCosts.groups`
 * holds its labour and packaging. A group whose last part leaves the cart
 * takes its costs with it: removing a product's parts and logging a manual
 * part sent the product's 79.75 anyway (money review of #2581, HIGH).
 */
function syncFixedCosts() {
  const f = currentFixedCosts || {};
  const groups = f.groups && typeof f.groups === 'object' ? f.groups : null;
  if (groups) {
    const live = new Set((currentBuild || []).map((p) => p && p.onceGroup).filter(Boolean));
    const kept = {}; let lab = 0, pkg = 0;
    for (const key of Object.keys(groups)) {
      if (!live.has(key)) continue;
      kept[key] = groups[key]; lab += +groups[key].labourCost || 0; pkg += +groups[key].packagingCost || 0;
    }
    currentFixedCosts = { labourCost: +lab.toFixed(4), packagingCost: +pkg.toFixed(4), groups: kept };
  } else if (!(currentBuild || []).some((p) => p && p.orderLevelCosts === true)) {
    currentFixedCosts = { labourCost: 0, packagingCost: 0 };
  }
}
let currentAssemblyQty = 1;

// Feature 5: Price tiers for the current part being configured
let currentPriceTiers = [];

/* ============================================================
   Electricity tariff auto-fill (Calculator → "📍 Auto")
   Approximate commercial/SME rates in LOCAL currency per kWh — starting values
   only; users adjust to their actual bill (rates vary by tier/region/season).
   There is no free global electricity-price API, so this is a maintained table.
   ============================================================ */
const ELEC_TARIFFS = {
  SA: { name: 'Saudi Arabia',         rate: 0.18,  currency: 'SAR' },
  AE: { name: 'United Arab Emirates', rate: 0.38,  currency: 'AED' },
  QA: { name: 'Qatar',                rate: 0.13,  currency: 'QAR' },
  KW: { name: 'Kuwait',               rate: 0.025, currency: 'KWD' },
  BH: { name: 'Bahrain',              rate: 0.016, currency: 'BHD' },
  OM: { name: 'Oman',                 rate: 0.024, currency: 'OMR' },
  EG: { name: 'Egypt',                rate: 1.65,  currency: 'EGP' },
  JO: { name: 'Jordan',               rate: 0.10,  currency: 'JOD' },
  IQ: { name: 'Iraq',                 rate: 72,    currency: 'IQD' },
  MA: { name: 'Morocco',              rate: 1.20,  currency: 'MAD' },
  TN: { name: 'Tunisia',              rate: 0.30,  currency: 'TND' },
  DZ: { name: 'Algeria',              rate: 4.50,  currency: 'DZD' },
  TR: { name: 'Türkiye',              rate: 2.60,  currency: 'TRY' },
  US: { name: 'United States',        rate: 0.13,  currency: 'USD' },
  CA: { name: 'Canada',               rate: 0.14,  currency: 'CAD' },
  GB: { name: 'United Kingdom',       rate: 0.25,  currency: 'GBP' },
  DE: { name: 'Germany',              rate: 0.22,  currency: 'EUR' },
  FR: { name: 'France',               rate: 0.18,  currency: 'EUR' },
  IN: { name: 'India',                rate: 8.0,   currency: 'INR' },
  CN: { name: 'China',                rate: 0.65,  currency: 'CNY' },
  JP: { name: 'Japan',                rate: 22,    currency: 'JPY' },
  AU: { name: 'Australia',            rate: 0.30,  currency: 'AUD' },
  BR: { name: 'Brazil',               rate: 0.80,  currency: 'BRL' },
  ZA: { name: 'South Africa',         rate: 2.50,  currency: 'ZAR' },
  NG: { name: 'Nigeria',              rate: 70,    currency: 'NGN' },
};

// Best-effort base-currency → default country, to preselect the picker.
const CURRENCY_DEFAULT_COUNTRY = {
  SAR: 'SA', AED: 'AE', QAR: 'QA', KWD: 'KW', BHD: 'BH', OMR: 'OM', EGP: 'EG',
  JOD: 'JO', IQD: 'IQ', MAD: 'MA', TND: 'TN', DZD: 'DZ', TRY: 'TR', USD: 'US',
  CAD: 'CA', GBP: 'GB', EUR: 'DE', INR: 'IN', CNY: 'CN', JPY: 'JP', AUD: 'AU',
  BRL: 'BR', ZAR: 'ZA', NGN: 'NG',
};

/** Resolve a country's tariff into the shop's base currency when possible. */
function electricityRateForCountry(countryCode) {
  const tar = ELEC_TARIFFS[countryCode];
  if (!tar) return null;
  const base = (typeof settings !== 'undefined' && settings.currency) || 'SAR';
  if (tar.currency === base) return { rate: tar.rate, currency: base, converted: false };
  const xr = (settings.exchangeRates || {})[tar.currency];
  if (xr && xr > 0) {
    return { rate: +(tar.rate * xr).toFixed(3), currency: base, converted: true, from: tar.currency };
  }
  // No exchange rate set — hand back the local value flagged so the UI can warn.
  return { rate: tar.rate, currency: tar.currency, converted: false, noConvert: true };
}

/** The shop's default rates: Khayt's, with the shop's own electricity price
 *  (settings.elecRate) applied. lib/print-rates.js, the rule the Mac uses. */
function shopRateDefaults() {
  const s = (typeof settings !== 'undefined' && settings) || {};
  return (typeof KhaytPrintRates !== 'undefined')
    ? KhaytPrintRates.defaultsFor(s)
    : { wearRate: 0.75, powerDraw: 150, elecRate: 0.18, prepTime: 0.25, postTime: 0.5, laborRate: 90, failureRate: 10 };
}

/** What a new job's part is costed at: the preset marked "Use for new jobs", else the shop's default rates. */
function newJobPresetRow() {
  return (typeof KhaytPrintRates !== 'undefined' && typeof printers !== 'undefined') ? KhaytPrintRates.newJobPreset(printers) : null;
}
function newJobRates() {
  const preset = newJobPresetRow();
  return preset ? KhaytPrintRates.ratesFor({ settings: (typeof settings !== 'undefined' && settings) || {}, preset }) : shopRateDefaults();
}
const RATE_FIELDS = ['wearRate', 'powerDraw', 'elecRate', 'prepTime', 'postTime', 'laborRate', 'failureRate'];
/**
 * THE CALCULATOR FOLLOWS THE PRESET FOR NEW JOBS: it opens on it, and takes one marked or changed since (here
 * or on another computer) while nothing is being worked on. With parts in the cart, figures typed or a rate
 * changed by hand it stays as it is, and a line says the rates have changed. Someone who picked another preset
 * is left alone. `calcFollows`: what it took last, { id, rates }, and `shown`, the preset the list still showed
 * when its mark was switched off here.
 */
let calcFollows = null;
function followNewJobPreset() {
  const select = $('#printerPreset'), line = $('#newJobsStale');
  if (!select || typeof KhaytPrintRates === 'undefined') return;
  const row = newJobPresetRow(), next = { id: row ? row.id : '', rates: newJobRates() };
  const was = calcFollows;
  if (!was || (!was.id && !next.id)) {
    calcFollows = was && was.shown ? { ...next, shown: was.shown } : next;
    if (!row || select.value) return;
  } else {
    if (JSON.stringify([was.id, was.rates]) === JSON.stringify([next.id, next.rates])) { if (line) line.hidden = true; return; }
    if (select.value !== (was.shown || was.id)) { calcFollows = { id: null }; if (line) line.hidden = true; return; }   // their own choice
    const clean = !currentBuild.length && !formHasPendingPart() && !String($('#partName')?.value || '').trim()
      && !$('#btnAddPart')?.dataset?.editing && RATE_FIELDS.every((k) => String($('#' + k)?.value ?? '') === String(was.rates[k]));
    if (!clean) { if (line) line.hidden = false; return; }
    calcFollows = next;
  }
  if (line) line.hidden = true;
  select.value = next.id;
  if (row) applyPreset(row.id);
  else { for (const k of RATE_FIELDS) $('#' + k).value = next.rates[k]; updateGrandTotal(); }
  updateDeletePresetBtn();
}

/**
 * Put the shop's electricity price in the calculator, unless someone has typed
 * their own there. `prevDefault` is what the field would have held before (the
 * old shop price, or Khayt's 0.18 on first load): a field still showing it, or
 * empty, follows the shop's price; anything else was typed and is kept.
 */
function seedCalcElecRate(prevDefault) {
  const input = typeof document !== 'undefined' && document.getElementById('elecRate');
  if (!input) return;
  const prev = prevDefault != null ? prevDefault : 0.18;
  const cur = String(input.value).trim();
  if (cur !== '' && Number(cur) !== Number(prev)) return;
  input.value = shopRateDefaults().elecRate;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** "📍 Auto": ask the user for their country, then fill an electricity field —
 *  the calculator's (#elecRate) unless another is named (Settings uses it). */
function openElecRatePicker(target) {
  const fieldSel = typeof target === 'string' ? target : '#elecRate';
  const base = (typeof settings !== 'undefined' && settings.currency) || 'SAR';
  const defCountry = CURRENCY_DEFAULT_COUNTRY[base] || 'SA';
  const opts = Object.entries(ELEC_TARIFFS)
    .sort((a, b) => a[1].name.localeCompare(b[1].name))
    .map(([code, tar]) => `<option value="${escapeHtml(code)}"${code === defCountry ? ' selected' : ''}>${escapeHtml(tar.name)}</option>`)
    .join('');
  const renderPreview = (r) => {
    if (!r) return '';
    if (r.noConvert) {
      return (t('calc.elec_preview_local') || '≈ {rate} {cur}/kWh — no {cur}→{base} rate set; value kept in {cur}. Fetch exchange rates in Settings to convert.')
        .replace(/{rate}/g, r.rate).replace(/{cur}/g, r.currency).replace(/{base}/g, base);
    }
    return (t('calc.elec_preview') || '≈ {rate} {base}/kWh').replace('{rate}', r.rate).replace('{base}', r.currency)
      + (r.converted ? ` (${(t('calc.elec_converted') || 'converted from {from}').replace('{from}', r.from)})` : '');
  };
  openFormModal({
    title: t('calc.elec_pick_title') || 'Auto-fill electricity rate',
    sizeLg: false,
    saveLabel: t('calc.elec_fill') || 'Fill rate',
    bodyHtml: `
      <p style="font-size:12.5px;color:var(--text-muted);margin:0 0 10px;">
        ${escapeHtml(t('calc.elec_pick_hint') || 'Pick your country to fill a typical commercial electricity rate. These are approximate starting values — adjust to match your actual bill.')}
      </p>
      <label style="font-size:12px;font-weight:600;">${escapeHtml(t('calc.elec_country') || 'Country / location')}</label>
      <select id="elecCountrySel" style="width:100%;margin-top:4px;">${opts}</select>
      <p id="elecPickPreview" style="font-size:12px;color:var(--text-muted);margin:10px 0 0;"></p>`,
    onMount() {
      const sel = $('#elecCountrySel');
      const prev = $('#elecPickPreview');
      if (!sel || !prev) return;
      const upd = () => { prev.textContent = renderPreview(electricityRateForCountry(sel.value)); };
      sel.addEventListener('change', upd);
      upd();
    },
    onSave() {
      const sel = $('#elecCountrySel');
      const r = sel && electricityRateForCountry(sel.value);
      if (!r) return true;
      const input = $(fieldSel);
      if (input) {
        input.value = r.rate;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const cc = ELEC_TARIFFS[sel.value];
      toast((t('calc.elec_filled') || 'Electricity set to {rate} {cur}/kWh ({country})')
        .replace('{rate}', r.rate).replace('{cur}', r.currency).replace('{country}', cc ? cc.name : sel.value),
        r.noConvert ? 'warning' : 'success', 4000);
      return true;
    },
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('btnElecAuto')?.addEventListener('click', () => openElecRatePicker('#elecRate'));
    document.getElementById('btnSetElecAuto')?.addEventListener('click', () => openElecRatePicker('#set_elecRate'));
  }, { once: true });
}

// Restore in-progress build from previous session (browser only)
(function restoreCurrentBuild() {
  if (typeof loadJSON !== 'function' || typeof document === 'undefined') return;
  const saved = loadJSON(CURRENT_BUILD_KEY, null);
  if (saved && Array.isArray(saved.parts) && saved.parts.length > 0) {
    currentBuild = saved.parts;
    currentBuildFromProductId = saved.productId || null;
    currentClientId = saved.clientId || null;
    currentExtraLines = saved.extraLines || [];
    currentFixedCosts = saved.fixedCosts && typeof saved.fixedCosts === 'object'
      ? Object.assign({ labourCost: +saved.fixedCosts.labourCost || 0, packagingCost: +saved.fixedCosts.packagingCost || 0 },
        saved.fixedCosts.groups && typeof saved.fixedCosts.groups === 'object' ? { groups: saved.fixedCosts.groups } : {})
      : { labourCost: 0, packagingCost: 0 };
    // Show toast after DOM ready
    document.addEventListener('DOMContentLoaded', () => {
      setTimeout(() => toast(t('calc.draft_restored'), 'info', 3000), 600);
    }, { once: true });
    // Restore calculator form state after DOM is ready
    if (saved.formState) {
      document.addEventListener('DOMContentLoaded', () => {
        const fs = saved.formState;
        if ($('#margin') && fs.margin)             $('#margin').value       = fs.margin;
        if ($('#spoolCost') && fs.spoolCost != null) $('#spoolCost').value  = fs.spoolCost;   // blank is "no price"
        if ($('#spoolWeight') && fs.spoolWeight)   $('#spoolWeight').value  = fs.spoolWeight;
        if ($('#partQty') && fs.partQty)           $('#partQty').value      = fs.partQty;
        if ($('#partName') && fs.partName)         $('#partName').value     = fs.partName;
        if ($('#printWeight') && fs.printWeight)   $('#printWeight').value  = fs.printWeight;
        if ($('#printTime') && fs.printTime)       $('#printTime').value    = fs.printTime;
        if (fs.typed) endExample();
        if ($('#resinLayers') && fs.resinLayers)           $('#resinLayers').value           = fs.resinLayers;
        if ($('#resinLayerHeight') && fs.resinLayerHeight) $('#resinLayerHeight').value       = fs.resinLayerHeight;
        if ($('#resinExposure') && fs.resinExposure)       $('#resinExposure').value          = fs.resinExposure;
        if ($('#resinBaseLayers') && fs.resinBaseLayers)   $('#resinBaseLayers').value        = fs.resinBaseLayers;
        if ($('#resinBaseExposure') && fs.resinBaseExposure) $('#resinBaseExposure').value    = fs.resinBaseExposure;
        updateResinFieldsVisibility();
        // filamentSelect needs to be restored after the select is populated
        if (fs.filamentId) {
          setTimeout(() => {
            if ($('#filamentSelect')) $('#filamentSelect').value = fs.filamentId;
            updateResinFieldsVisibility();
          }, 100);
        }
      }, { once: true });
    }
  }
})();

function saveBuildDraft() {
  if (currentBuild.length === 0) {
    localStorage.removeItem(CURRENT_BUILD_KEY);
    return;
  }
  saveJSON(CURRENT_BUILD_KEY, {
    parts:      currentBuild,
    productId:  currentBuildFromProductId,
    clientId:   currentClientId,
    extraLines: currentExtraLines,
    fixedCosts: currentFixedCosts,
    savedAt:    new Date().toISOString(),
    // Persist calculator form state
    formState: {
      margin:      $('#margin')?.value || '',
      filamentId:  $('#filamentSelect')?.value || '',
      spoolCost:   $('#spoolCost')?.value || '',
      spoolWeight: $('#spoolWeight')?.value || '',
      partQty:     $('#partQty')?.value || '1',
      // 150 g typed by a person is still theirs after a restart; an emptied form comes back as the example.
      typed: calcExampleOver && !!($('#printWeight')?.value || $('#printTime')?.value),
      partName:    $('#partName')?.value || '',
      printWeight: $('#printWeight')?.value || '',
      printTime:   $('#printTime')?.value || '',
      resinLayers:       $('#resinLayers')?.value || '',
      resinLayerHeight:  $('#resinLayerHeight')?.value || '0.05',
      resinExposure:     $('#resinExposure')?.value || '',
      resinBaseLayers:   $('#resinBaseLayers')?.value || '',
      resinBaseExposure: $('#resinBaseExposure')?.value || '',
    },
  });
}
(function (global) {
/* ============================================================
   Calculator
   ============================================================ */
// The failure allowance the shop's own history suggests for a machine and a
// material — lib/failure-rate.js, the rule the Mac's FailureHint asks: failed
// attempts ÷ attempts over the last 90 days, most specific scope with enough
// evidence first. Returns that module's answer, or null when it is not loaded
// or there is no history at all.
function suggestedFailureRate(machineId, material) {
  const FR = (typeof KhaytFailureRate !== 'undefined') ? KhaytFailureRate : null;
  if (!FR) return null;
  const today = localDateStr();
  const s = FR.suggest({ orders: printLog, wasteLog }, { today, machineId: machineId || '', material: material || '' });
  return s && s.attempts > 0 ? s : null;
}

/**
 * The suggestion beside the failure field, with "Use this" — never applied on
 * its own: a price that moved because the app decided the shop fails more
 * often than it thought is a price nobody can explain to a customer.
 */
function updateFailureRateHint() {
  const hint = $('#failureRateHint');
  if (!hint) return;
  const machineId = $('#partMachineId')?.value || '';
  const filamentSel = $('#filamentSelect');
  const material = filamentSel?.options[filamentSel.selectedIndex]?.dataset?.material ||
    (filamentSel?.value ? (inventory.find(i => i.id === filamentSel.value)?.material || '') : '');
  const s = suggestedFailureRate(machineId, material);
  if (!s) { hint.innerHTML = ''; return; }
  if (!s.enough || s.pct == null) {
    hint.innerHTML = `<span style="color:var(--text-muted);">${escapeHtml(t(s.attempts === 1 ? 'calc.fail_too_few_one' : 'calc.fail_too_few', { n: s.attempts, min: s.minSample }))}</span>`;
    return;
  }
  const pct = s.pct;
  const field = $('#failureRate');
  const current = field ? parseFloat(field.value) : NaN;
  const offer = !Number.isFinite(current) || Math.abs(current - pct) > 0.05;
  hint.innerHTML = `
    <span>${escapeHtml(t('calc.fail_suggest', { pct: String(pct), n: s.attempts }))}</span>
    ${offer ? `<button type="button" class="btn small ghost" id="btnUseFailureRate" style="margin-inline-start:6px;">${escapeHtml(t('calc.fail_use'))}</button>` : ''}
    <div style="color:var(--text-muted);font-size:10.5px;">${escapeHtml(t('calc.fail_scope_' + s.scope))}</div>`;
  hint.querySelector('#btnUseFailureRate')?.addEventListener('click', () => {
    if (!field) return;
    field.value = String(pct);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    updateFailureRateHint();
  });
}

/* computePartBaseCost, getActivePriceTier, computePartBreakdown — lib/calculator-cost.js */

/**
 * The colours, purge and consumables on the form, applied to a part-shaped
 * object, the same way for the live price, the total and the saved part.
 *
 * With extra colour lines the part becomes the blended shape lib already
 * prices and deducts (`part.colours` [{filamentId, hex, grams, cost}], with a
 * pre-summed spoolCost/spoolWeight): the main filament at the form's spool
 * price, each extra line at its own spool's, and the purge shared over them by
 * weight. With one filament the purge is charged as support weight.
 */
function applyPartExtras(snap) {
  const shelf = (typeof consumables !== 'undefined' && Array.isArray(consumables)) ? consumables : [];
  snap.consumables = currentConsumableLines.filter((c) => c.consumableId && +c.qty > 0).map((c) => {
    const row = shelf.find((x) => x && x.id === c.consumableId);
    return { consumableId: c.consumableId, qty: +c.qty, unitCost: row ? (+row.cost || 0) : (+c.unitCost || 0), name: row ? (row.name || '') : (c.name || '') };
  });
  const purge = Math.max(0, +currentPurgeGrams || 0);
  const lines = currentColourLines.filter((l) => l.filamentId && +l.grams > 0);
  if (!lines.length) {
    if (purge) snap.supportWeight = Math.max(0, +snap.supportWeight || 0) + purge;
    return snap;
  }
  const inv = Array.isArray(inventory) ? inventory : [];
  const mainSpool = inv.find((i) => i.id === snap.filamentId);
  const parts = [{
    filamentId: snap.filamentId || '', hex: (mainSpool && mainSpool.color) || '',
    grams: Math.max(0, +snap.printWeight || 0),
    perGram: Math.max(0, +snap.spoolCost || 0) / Math.max(1, +snap.spoolWeight || 1),
  }].concat(lines.map((l) => {
    const it = inv.find((i) => i.id === l.filamentId);
    return { filamentId: l.filamentId, hex: (it && it.color) || '', grams: +l.grams, perGram: it ? KhaytPrintRates.gramPrice(it, settings) : 0 };
  })).filter((c) => c.grams > 0);
  const total = parts.reduce((t, c) => t + c.grams, 0);
  const colours = parts.map((c) => {
    const g = c.grams + (total > 0 ? purge * c.grams / total : 0);
    return { filamentId: c.filamentId, hex: c.hex, grams: Math.round(g * 10) / 10, cost: c.perGram * g };
  });
  // The first colour's own price, for editPart: `spoolCost` becomes the colours' sum.
  if (snap.spoolCost != null) Object.assign(snap, { mainSpoolCost: +snap.spoolCost, mainSpoolWeight: Math.max(1, +snap.spoolWeight || 1) });
  snap.colours = colours;
  snap.spoolCost = colours.reduce((t, c) => t + c.cost, 0);
  snap.spoolWeight = Math.max(1, colours.reduce((t, c) => t + c.grams, 0));
  snap.printWeight = colours.reduce((t, c) => t + c.grams, 0);
  return snap;
}

/**
 * The part in the form, when it came from Edit on a part whose labour and
 * packaging are on the ORDER (`orderLevelCosts`, a product's once-costs, in
 * its `onceGroup`): null otherwise. editPart writes it on the Add button
 * beside the part's id and place; addPart puts both back on the part. Rebuilt
 * from the form without them, an edited part was costed with labour and
 * packaging again (91.36 for 11.61) while the order still carried them, and
 * lost its group (money review of #2581, HIGH).
 */
function editingOnce() {
  const btn = (typeof document !== 'undefined') ? document.getElementById('btnAddPart') : null;
  if (!btn || !btn.dataset || !btn.dataset.editing || btn.dataset.editingOnce !== '1') return null;
  return { orderLevelCosts: true, onceGroup: btn.dataset.editingOnceGroup || undefined };
}

/**
 * Whether the part in the form carries `orderLevelCosts`: one being edited
 * from a marked part (editingOnce), or a hand part when the shared rule says
 * so (KhaytOrderMoney.addedPartMark on the cart's once-costs; false since
 * Turki, Nov 19). Read by calculateLivePartCost, so the part is COSTED as it
 * is stored: marking it after costing kept its labour (money review, #2581).
 */
function formPartMarked() {
  if (editingOnce()) return true;
  const Mo = (typeof KhaytOrderMoney !== 'undefined') ? KhaytOrderMoney : null;
  return !!(Mo && Mo.addedPartMark && Mo.addedPartMark(currentFixedCosts));
}

/**
 * Whether the part in the form is costed the new way, prep once for its line
 * and post per piece (`labourPerLine`, KhaytOrderMoney.lineLabour): a NEW
 * part always; a part being edited only if it already was. An older part
 * keeps the old sum through Edit → Update (money review of #2586, MED 3).
 */
function formPerLine() {
  const btn = (typeof document !== 'undefined') ? document.getElementById('btnAddPart') : null;
  if (btn && btn.dataset && btn.dataset.editing) return btn.dataset.editingPerLine === '1';
  return true;
}

/**
 * The part in the form, as every sum on this page costs it. One shape for all:
 * the total built its own, without the labour rule (`labourPerLine`), so with a
 * quantity above 1 the price fell when the part was added to the job.
 */
function formPart() {
  return {
    qty:           $('#partQty')?.value || 1,
    filamentId:    $('#filamentSelect')?.value || '',
    spoolCost:     $('#spoolCost').value,
    spoolWeight:   $('#spoolWeight').value,
    printWeight:   $('#printWeight').value,
    supportWeight: $('#supportWeight')?.value || 0,
    printTime:     $('#printTime').value,
    wearRate:      $('#wearRate').value,
    powerDraw:     $('#powerDraw').value,
    elecRate:      $('#elecRate').value,
    prepTime:      $('#prepTime').value,
    postTime:      $('#postTime').value,
    laborRate:     $('#laborRate').value,
    failureRate:   $('#failureRate').value,
    extraMaterials: currentExtraMaterials.filter(m => m.material && m.weight > 0),
    orderLevelCosts: formPartMarked() ? true : undefined,
    labourPerLine: formPerLine() ? true : undefined,
  };
}

function calculateLivePartCost() {
  // Snapshot the DOM into a part-shaped object and reuse the pure helper.
  // qty and filamentId MUST be included or the live preview disagrees with the cart:
  // packaging is divided by qty (so a 20-unit part previewed at 17.00 and landed in the
  // cart at 7.50), and filamentId selects the resin per-kg cost branch, so a resin part
  // silently changed price on being added.
  return computePartBaseCost(applyPartExtras(formPart()));
}

/** AI price assist: recommend a margin from the shop's realized history for the
 *  selected material, grounded in comparable completed jobs. Deterministic
 *  baseline; an AI rationale is layered on when AI assist is enabled. */
async function aiSuggestPrice() {
  if (typeof KhaytAiPrice === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  const fsel = $('#filamentSelect');
  const material = fsel?.options?.[fsel.selectedIndex]?.text || '';
  // `settings` so the comparables are net of tax. Without it an inclusive-VAT
  // shop is shown the margin on money it never kept, and this screen exists to
  // recommend a margin from exactly these numbers.
  const comps = KhaytAiPrice.buildComparables(printLog, { material, settings, now: Date.now() });
  if (!comps.count) { toast(t('ai.price_no_history') || 'Not enough priced history yet', 'error'); return; }

  // Current job cost + specs (mirrors updateGrandTotal).
  const qty = Math.max(1, Math.round(num($('#partQty').value, 1)));
  // Plus the product's components, which the saved job prices (as updateGrandTotal).
  let compCost = 0;
  if (Array.isArray(currentComponents) && currentComponents.length && typeof KhaytOrderNew !== 'undefined') {
    try { compCost = +KhaytOrderNew.componentsCost(currentComponents, currentAssemblyQty, (typeof consumables !== 'undefined' ? consumables : undefined)) || 0; } catch (e) { compCost = 0; }
  }
  const cost = (currentBuild.length
    ? currentBuild.reduce((s, p) => s + (+p.baseCost || 0), 0)
    : calculateLivePartCost() * qty) + compCost;
  // + a product's labour and packaging, once (order-level, as the saved job prices them).
  const costOnce = cost + (typeof onceFixedCost === 'function' ? onceFixedCost() : 0);
  const grams = currentBuild.length
    ? currentBuild.reduce((s, p) => s + ((+p.printWeight || 0) + (+p.supportWeight || 0)) * (+p.qty || 1), 0)
    : ((clampPositive($('#printWeight').value) + num($('#supportWeight')?.value, 0)) * qty);
  const hours = currentBuild.length
    ? currentBuild.reduce((s, p) => s + (+p.printTime || 0) * (+p.qty || 1), 0)
    : clampPositive($('#printTime').value) * qty;
  const cur = (typeof currencySymbol === 'function') ? currencySymbol() : '';

  // Default to the deterministic suggestion (median realized margin).
  let reco = { suggestedMargin: comps.suggestedMargin, suggestedPrice: costOnce > 0 ? Math.round((costOnce / (1 - comps.suggestedMargin / 100)) * 100) / 100 : null, rationale: '' };

  const ai = settings.ai || {};
  // Per-feature consent, not just the master switch — see lib/ai-privacy.js.
  const useAi = !!(ai.apiKey && window.KhaytAiPrivacy.isFeatureEnabled(ai, 'price'));
  if (useAi) {
    const status = toast(t('ai.price_thinking') || 'Analyzing your pricing history…', 'info', 8000);
    try {
      const system = KhaytAiPrice.buildPriceSystem({ shopName: shopField('biz') || 'Khayt', lang: settings.lang });
      const request = KhaytAiPrice.buildPriceRequest(comps, { material, grams, hours, cost: costOnce, currency: cur });
      const r = await khaytAiExtract({ apiKey: ai.apiKey, model: ai.model || 'claude-opus-5-6', task: 'price', system, request, schema: KhaytAiPrice.PRICE_SCHEMA });
      if (r && r.ok) reco = KhaytAiPrice.pickPrice(r, reco) || reco;
    } catch (_) { /* fall back to deterministic */ }
  }

  const basisLabel = comps.basis === 'material'
    ? (t('ai.price_basis_material') || 'similar {material} jobs').replace('{material}', comps.material || material)
    : (t('ai.price_basis_all') || 'your priced jobs');
  const line = (t('ai.price_summary') || '{count} {basis}: median margin {med}% (range {min}–{max}%)')
    .replace('{count}', comps.count).replace('{basis}', basisLabel)
    .replace('{med}', comps.medianMarginPct).replace('{min}', comps.minMarginPct).replace('{max}', comps.maxMarginPct);

  openFormModal({
    title: t('ai.price_title') || 'AI price suggestion',
    saveLabel: t('ai.price_apply') || 'Apply margin',
    bodyHtml: `
      <p style="font-size:13px;margin:0 0 8px;">${escapeHtml(line)}</p>
      ${reco.rationale ? `<p style="font-size:13px;color:var(--text-muted);margin:0 0 10px;">${escapeHtml(reco.rationale)}</p>` : ''}
      <div style="display:flex;gap:16px;align-items:baseline;">
        <div><div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t('calc.quote.margin') || 'Target margin')}</div><div style="font-size:22px;font-weight:700;">${escapeHtml(String(reco.suggestedMargin))}%</div></div>
        ${reco.suggestedPrice != null ? `<div><div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t('ai.price_suggested') || 'Suggested price')}</div><div style="font-size:22px;font-weight:700;">${escapeHtml(fmtMoney(reco.suggestedPrice))}</div></div>` : ''}
      </div>`,
    onSave() {
      // The field is a MARKUP on cost (lib/pricing.js); the advice is a margin
      // on price. Typed as-is, 30% earned 23.1% — not the suggested price above.
      const m = $('#margin');
      const markup = KhaytAiPrice.markupFromMargin(reco.suggestedMargin);
      if (m && markup != null) { m.value = String(markup); updateGrandTotal(); }
      toast(t('ai.price_applied') || 'Margin applied', 'success');
      return true;
    },
  });
}

/** Populate the quote currency selector (once): "Auto" + every known currency. */
function populateCalcCurrency() {
  const sel = $('#calcCurrency');
  if (!sel || sel.options.length) return;
  const base = settings.currency || 'SAR';
  const auto = (t('calc.currency_auto') || 'Auto') + (base ? ` (${base})` : '');
  const opts = [`<option value="">${escapeHtml(auto)}</option>`];
  for (const [code, cur] of Object.entries(CURRENCIES || {})) {
    opts.push(`<option value="${escapeHtml(code)}">${escapeHtml(cur.label || code)}</option>`);
  }
  sel.innerHTML = opts.join('');
}

/**
 * The shop's fixed costs per print hour, as a quote here is charged them —
 * `lib/overhead-rate.js` over this book's settings, machines and log. 0 unless
 * the shop turned the line on in Settings, which is every shop until it does:
 * the price of a job is then exactly what it always was.
 *
 * The SAME figure goes to the price on screen (`updateGrandTotal`) and to the
 * job it is saved as (`logPrint` → `lib/order-new.js`), so the two agree.
 */
//
// CACHED. The rule measures every machine's recent hours over the whole log,
// and this runs on every keystroke in the calculator. The answer changes only
// when the day, the setting, the fixed costs, the machines or the log do, so
// it is kept under a key made of those (cheap: a few small fields and the
// log's length) and is also dropped explicitly by `clearOverheadCache` when
// Settings, a machine or a new job is saved.
let overheadCache = null;

function clearOverheadCache() { overheadCache = null; }

function shopOverheadPerHour() {
  const o = (typeof settings !== 'undefined' && settings) ? settings.overheadPerHour : null;
  // Not resolved at all while off: the rule walks the log, and an opt-in that
  // nobody opted into should cost the calculator nothing per keystroke.
  if (!o || o.enabled !== true || typeof KhaytOverheadRate === 'undefined') return 0;
  const fleet = (typeof machines !== 'undefined' && Array.isArray(machines)) ? machines : [];
  const log = (typeof printLog !== 'undefined' && Array.isArray(printLog)) ? printLog : [];
  const today = (typeof localDateStr === 'function') ? localDateStr(new Date()) : '';
  const key = JSON.stringify([today, o, settings.fixedCosts || [], log.length,
    fleet.map((m) => m && [m.id, m.status, m.targetHoursPerDay, m.depreciation && m.depreciation.monthlyHours])]);
  if (overheadCache && overheadCache.key === key) return overheadCache.value;
  const value = KhaytOverheadRate.perHour({ settings, machines: fleet, orders: log, today });
  overheadCache = { key, value };
  return value;
}

function updateGrandTotal() {
  populateCalcCurrency();
  // A price that came with a product says so, and can be cleared (inventory.js).
  const productPrice = typeof catalogPriceActive === 'function' && catalogPriceActive();
  const fromProductLine = $('#calcFromProductLine');
  if (fromProductLine) {
    const ended = !productPrice && typeof catalogPriceHasEnded === 'function' && catalogPriceHasEnded();
    fromProductLine.style.display = productPrice || ended ? 'block' : 'none';
    const said = $('#calcProductPriceText');
    if (said) said.textContent = t(ended ? 'calc.price_product_ended' : 'calc.price_from_product');
    const clear = $('#calcClearProductPrice');
    if (clear) clear.style.display = ended ? 'none' : '';
    if (clear) clear.onclick = () => { clearCatalogPrice(); updateGrandTotal(); };
  }
  const snap = formPart();
  const bare = { ...snap, extraMaterials: [] };   // the plain part, for the refined Calculator's own lines
  applyPartExtras(snap);
  const bd = computePartBreakdown(snap);
  const liveBase = bd.material + bd.machine + bd.labor + bd.buffer;
  const qty = Math.max(1, Math.round(num($('#partQty').value, 1)));
  // Enthusiast (hobbyist) mode prices nothing: no margin, discount, fees or
  // selling price — the "total" is pure cost. Business modes are unchanged.
  const biz = (typeof KhaytTiers !== 'undefined')
    ? KhaytTiers.showsBusiness(settings.mode)
    : (settings.mode !== 'enthusiast');
  const margin = biz ? clampPositive($('#margin').value) : 0;
  // Apply price tier if one matches current qty. Selection lives in lib/pricing.js
  // so the LAN quote endpoint resolves tiers the same way this screen does.
  const activeTier = KhaytPricing.activePriceTier(currentPriceTiers, qty);
  // The shop's fixed costs by the print hour (0 while off). A cost, so it is
  // marked up with the rest; a price tier replaces cost-plus and so ignores it.
  // Not under a price tier: a tier IS the price, and the saved job charges a
  // tiered part no overhead either (KhaytOrderNew.overheadHours).
  // None on a catalogue product's job: one product, one price (overheadHours).
  const fromProduct = typeof currentBuildFromProductId !== 'undefined' && !!currentBuildFromProductId;
  const overheadRate = fromProduct ? 0 : shopOverheadPerHour();
  const liveOverhead = activeTier ? 0 : overheadRate * clampPositive(snap.printTime);
  const liveUnitPrice = activeTier
    ? activeTier.pricePerUnit
    : (liveBase + liveOverhead) * (1 + margin / 100);
  $('#partLivePrice').textContent = fmtMoney(liveUnitPrice * qty);

  // Cost breakdown chips
  const bdEl = $('#costBreakdown');
  if (bdEl) {
    const items = [
      { key: 'calc.bd.material', val: bd.material },
      { key: 'calc.bd.machine',  val: bd.machine  },
      { key: 'calc.bd.labor',    val: bd.labor    },
      { key: 'calc.bd.buffer',   val: bd.buffer   },
      { key: 'calc.bd.overhead', val: liveOverhead },
    ].filter(x => x.val >= 0.01);
    if (items.length > 0) {
      bdEl.innerHTML = items.map(x =>
        `<span class="bd-item"><span class="bd-label">${escapeHtml(t(x.key))}</span> <b>${fmtMoney(x.val)}</b></span>`
      ).join('');
      bdEl.style.display = 'flex';
    } else {
      bdEl.style.display = 'none';
    }
  }

  // The cart in two halves. A part the customer has agreed a price for
  // (`agreedPrice`, from lib/price-agreements.js) is charged that figure and
  // not marked up; the rest is cost plus margin. `totalCost` is every part's
  // cost, agreed or not — the margin readout below measures against it.
  const isAgreed = (p) => p.agreedPrice !== undefined && p.agreedPrice !== null && p.agreedPrice !== ''
    && Number.isFinite(+p.agreedPrice) && +p.agreedPrice >= 0;
  let totalBase = 0;
  let totalCost = 0;
  let agreedAmount = 0;
  // The part in the form counts too, live. The total used to be the cart's
  // saved costs alone, so with anything in the cart, changing labour, time or
  // filament moved only the small part price, and a part being edited (taken
  // out of the cart by editPart) vanished from the total until Update. A
  // tester read that as "the total never changes".
  let pendingBase = 0;
  if (currentBuild.length > 0) {
    // What a volume-priced part costs, not the pre-margin price it is stored with (snapshotPartFromFormRaw).
    totalCost = currentBuild.reduce((s, p) => s + (KhaytPricing.activePriceTier(p.priceTiers || [], p.qty) && +p.unitCost > 0
      ? +p.unitCost * Math.max(1, +p.qty || 1) : (+p.baseCost || 0)), 0);
    totalBase = currentBuild.reduce((s, p) => s + (isAgreed(p) ? 0 : (+p.baseCost || 0)), 0);
    agreedAmount = currentBuild.reduce((s, p) => s + (isAgreed(p) ? +p.agreedPrice * Math.max(1, +p.qty || 1) : 0), 0);
    if (formHasPendingPart()) {
      // As addPart would store it: a price tier is held as its pre-margin cost.
      pendingBase = activeTier
        ? (margin > 0 ? activeTier.pricePerUnit * qty / (1 + margin / 100) : activeTier.pricePerUnit * qty)
        : liveBase * qty;
      totalCost += liveBase * qty;
      totalBase += pendingBase;
    }
  } else {
    totalBase = liveBase * qty;
    totalCost = totalBase;
  }
  // A product's non-printed components (magnets, hardware), priced at cost
  // plus margin as the saved job prices them (lib/order-new.js, #1745). The
  // cart left them out, so a job from such a product showed X here and was
  // saved at X + components marked up. Same rule the Mac's job sheet uses.
  let componentsBase = 0;
  if (Array.isArray(currentComponents) && currentComponents.length && typeof KhaytOrderNew !== 'undefined') {
    try {
      componentsBase = +KhaytOrderNew.componentsCost(currentComponents, currentAssemblyQty,
        (typeof consumables !== 'undefined' && Array.isArray(consumables)) ? consumables : undefined) || 0;
    } catch (e) { componentsBase = 0; }
    totalBase += componentsBase;
    totalCost += componentsBase;
  }
  // Priced only on the costed share of the parts, as newOrder prices it
  // (KhaytOrderNew.costedShare); the cost counts it whole.
  const onceFixed = typeof onceFixedCost === 'function' ? onceFixedCost() : 0;
  totalBase += onceFixed * (onceFixed > 0 && typeof KhaytOrderNew !== 'undefined' && KhaytOrderNew.costedShare ? KhaytOrderNew.costedShare(currentBuild) : 1);
  totalCost += onceFixed;
  const compLine = $('#calcComponentsLine');
  if (compLine) {
    compLine.style.display = componentsBase > 0 ? 'inline' : 'none';
    if (componentsBase > 0) compLine.textContent = t('calc.components_included', { amount: fmtMoney(componentsBase) }) || `Includes components ${fmtMoney(componentsBase)}`;
  }
  // The last word on the total: round it to a step, or type it. Same words and
  // steps as a product's price; see lib/pricing.js.
  const roundStep = biz ? Math.max(0, num($('#priceRoundStep')?.value, 0)) : 0;
  const priceRound = roundStep > 0 ? { step: roundStep, mode: $('#priceRoundMode')?.value || 'nearest' } : null;
  const overrideRaw = biz ? ($('#priceOverride')?.value ?? '') : '';
  const priceOverride = String(overrideRaw).trim() === '' ? null : Math.max(0, num(overrideRaw, 0));
  const discountPct = biz ? Math.min(100, Math.max(0, num($('#discountPct').value, 0))) : 0;
  const shippingCost = biz ? Math.max(0, num($('#shippingCost')?.value, 0)) : 0;
  const rushEnabled = biz && !!$('#calcRushFee')?.checked;
  const rushPct = rushEnabled ? num(settings.rushFeePct, 25) : 0;
  // The maths now lives in lib/pricing.js, so a quote from the phone can reach
  // the same number this screen shows. Extracted verbatim — the order of
  // operations (rush AFTER the discount; shipping and extras after both) is
  // baked into quotes already sent, and test/pricing.test.js pins the extracted
  // form against the original expressions over 4,000 randomised cases.
  //
  // A price tier applies only to a single live part, never to a multi-line cart:
  // that rule stays here, with the code that knows what a cart is.
  // The hours the overhead is charged on: the cart's cost-plus parts (an
  // agreed part carries its agreed price and nothing else — the same rule
  // lib/order-new.js prices the saved job by), plus the part still in the form.
  const liveHours = activeTier ? 0 : clampPositive(snap.printTime) * qty;
  let overheadHours = 0;
  if (overheadRate > 0) {
    if (currentBuild.length > 0) {
      overheadHours = (typeof KhaytOrderNew !== 'undefined' && KhaytOrderNew.overheadHours)
        ? KhaytOrderNew.overheadHours(currentBuild) : 0;
      if (pendingBase > 0) overheadHours += liveHours;
    } else {
      overheadHours = liveHours;
    }
  }
  const _q = KhaytPricing.quoteTotal({
    baseCost: totalBase,
    overheadPerHour: overheadRate,
    printHours: overheadHours,
    agreedAmount,
    qty,
    margin,
    priceTier: currentBuild.length === 0 ? activeTier : null,
    priceRound,
    priceOverride,
    discountPct,
    rushEnabled,
    rushPct,
    shippingCost,
    extraLines: biz ? currentExtraLines : [],
    business: biz,
  });
  const priceBeforeDiscount = _q.priceBeforeDiscount;
  const discountAmt = _q.discountAmount;
  const subAfterDiscount = _q.subtotal;
  const rushFeeAmt = _q.rushFee;
  const finalPrice = _q.total;
  lastQuote = _q;
  // Update the resolved money on percentage rows without touching the inputs:
  // renderExtraLines() rebuilds them, which would steal focus mid-keystroke.
  if (typeof KhaytPricing !== 'undefined' && KhaytPricing.resolveExtraLines) {
    const resolved = KhaytPricing.resolveExtraLines(currentExtraLines, _q.extrasBase || 0, _q.feeBase);
    document.querySelectorAll('#extraLinesList .extra-line-row').forEach((row, i) => {
      const span = row.querySelector('.el-resolved');
      if (span && resolved[i]) span.textContent = fmtMoney(resolved[i].amount);
    });
  }
  const pendingNote = $('#calcPendingNote');
  if (pendingNote) pendingNote.style.display = pendingBase > 0 ? 'inline' : 'none';
  // A part with no cost: the rest of the cart, or labour alone, is no price,
  // and nothing worked out from it is shown either.
  const free = typeof freeReprintInCart === 'function' && freeReprintInCart();
  const noCost = priceOverride === null && !free ? uncostedInCart() : [];
  const noCostLine = $('#calcNoCostLine');
  if (noCostLine) {
    noCostLine.style.display = noCost.length ? 'inline' : 'none';
    noCostLine.textContent = noCost.length ? noCostText(noCost) : '';
  }
  const finalEl = $('#finalPrice');
  if (finalEl) {
    if (!finalEl.getAttribute('aria-live')) finalEl.setAttribute('aria-live', 'polite');
    finalEl.textContent = noCost.length ? '—' : fmtMoney(finalPrice);
  }
  // What the arithmetic said, beside what the customer is asked for — so a
  // rounded or typed total never passes for a calculated one.
  const computedLine = $('#priceComputedLine');
  if (computedLine) {
    if (_q.priceSource && _q.priceSource !== 'base' && Math.abs(_q.computedTotal - finalPrice) >= 0.005) {
      const said = _q.priceSource === 'override'
        ? (t('pe.price_is_override') || 'Your own price')
        : (t('pe.price_is_rounded') || 'Rounded from');
      computedLine.textContent = `${said} · ${t('pe.price_is_base') || 'Calculated'} ${fmtMoney(_q.computedTotal)}`;
      computedLine.style.display = 'inline';
    } else {
      computedLine.style.display = 'none';
    }
  }
  // The job is saved in the quote's or the client's currency, converted at the
  // rate in Settings (lib/order-new.js jobCurrency). Everything above is in
  // the shop's; this says what the customer will actually be asked for. The
  // same pricing call, with the shop-currency inputs divided by the rate — a
  // typed price is already in the job's currency, and rounding happens there.
  const curLine = $('#priceCurrencyLine');
  if (curLine) {
    const base = settings.currency || 'SAR';
    const N = (typeof KhaytOrderNew !== 'undefined') ? KhaytOrderNew : null;
    const picked = $('#calcCurrency')?.value || '';
    const clientId = (typeof currentClientId !== 'undefined') ? currentClientId : null;
    const book = (typeof clients !== 'undefined' && Array.isArray(clients)) ? clients : [];
    let wanted = picked;
    if (!wanted && clientId) wanted = (book.find(c => c && c.id === clientId) || {}).currency || '';
    const jc = (biz && N && N.jobCurrency && wanted && wanted !== base)
      ? N.jobCurrency({ currency: picked, clientId }, settings, book)
      : null;
    if (noCost.length) {
      curLine.style.display = 'none';
    } else if (jc && jc.fx !== 1) {
      const fx = jc.fx;
      const conv = KhaytPricing.quoteTotal({
        baseCost: totalBase / fx,
        overheadPerHour: overheadRate / fx,
        printHours: overheadHours,
        agreedAmount: agreedAmount / fx,
        qty,
        margin,
        priceTier: null,
        priceRound,
        priceOverride,
        discountPct,
        rushEnabled,
        rushPct,
        shippingCost: shippingCost / fx,
        extraLines: (currentExtraLines || []).map(l => (l && !KhaytPricing.isPercentLine(l)
          ? Object.assign({}, l, { amount: (+l.amount || 0) / fx }) : l)),
        business: biz,
      });
      const amount = (typeof fmtMoneyIn === 'function') ? fmtMoneyIn(conv.total, jc.currency) : `${conv.total.toFixed(2)} ${jc.currency}`;
      curLine.textContent = t('calc.saved_in_currency', { amount, code: jc.currency, rate: fx, base });
      curLine.style.display = 'inline';
    } else if (jc && jc.currency === base) {
      // A currency was wanted but Settings has no rate for it: the job is
      // saved in the shop's own, and the shop should know before it quotes.
      curLine.textContent = t('calc.no_rate_for_currency', { code: wanted, base });
      curLine.style.display = 'inline';
    } else {
      curLine.style.display = 'none';
    }
  }
  // In enthusiast mode the "Project total" is really the cost — relabel it.
  const totalLabel = document.querySelector('.total-display .label');
  if (totalLabel) totalLabel.textContent = biz
    ? (t('calc.quote.total') || 'Project total')
    : (t('calc.total_cost') || 'Total cost');

  let bdForChart = bd;
  let breakdownScope = 'live';
  if (currentBuild.length > 0) {
    bdForChart = currentBuild.reduce((acc, part) => {
      const partBd = computePartBreakdown(part);
      const q = Math.max(1, +part.qty || 1);
      acc.material += partBd.material * q;
      acc.machine += partBd.machine * q;
      acc.labor += partBd.labor * q;
      acc.buffer += partBd.buffer * q;
      return acc;
    }, { material: 0, machine: 0, labor: 0, buffer: 0 });
    breakdownScope = 'cart';
  }
  window.KhaytBedReadyUI?.updateCalcBreakdown?.(bdForChart, {
    currency: settings.currency,
    margin,
    finalPrice,
    breakdownScope,
  });

  // The refined Calculator (calculator-view.js): the same figures, written out. `cost` is what the
  // margin below is measured against.
  if (globalThis.KhaytCalculatorView?.here?.()) {
    const named = (id) => { const it = inventory.find((i) => i.id === id); return it ? it.material : ''; };
    globalThis.KhaytCalculatorView.draw({
      bd, bare, bareBd: computePartBreakdown(bare), qty, quote: _q, finalPrice, discountPct, overhead: _q.overhead || 0, noCost: noCost.length > 0,
      pending: currentBuild.length > 0 && formHasPendingPart(),
      all: currentBuild.length ? bdForChart : { material: bd.material * qty, machine: bd.machine * qty, labor: bd.labor * qty, buffer: bd.buffer * qty },
      cost: totalCost + (_q.overhead || 0) + shippingCost + finalPrice * (_q.feePct || 0) / 100,
      packaging: Math.max(0, computePartBreakdown({ ...bare, spoolCost: 0 }).material) * qty,
      purge: currentPurgeGrams, tiers: !!activeTier,
      extraNames: currentColourLines.filter((l) => l.filamentId && +l.grams > 0).map((l) => named(l.filamentId))
        .concat(currentExtraMaterials.filter((m) => m.material && m.weight > 0).map((m) => m.material), (snap.consumables || []).map((c) => c.name)),
      extraLabels: (currentExtraLines || []).map((l) => l && l.label).filter(Boolean),
    });
  }

  const discountLine = $('#discountLine');
  if (discountLine) {
    if (discountPct > 0) {
      discountLine.textContent = `−${fmtMoney(discountAmt)} (${discountPct}%)`;
      discountLine.style.display = 'inline';
    } else {
      discountLine.style.display = 'none';
    }
  }

  // Rush fee chip
  const rushChip = $('#rushFeeChip');
  if (rushChip) {
    if (rushEnabled && rushFeeAmt > 0) {
      rushChip.textContent = `⚡ ${t('calc.rush_fee')}: +${rushPct}% (${fmtMoney(rushFeeAmt)})`;
      rushChip.style.display = 'inline-block';
    } else {
      rushChip.style.display = 'none';
    }
  }

  // Min-margin warning + live margin display
  const marginWarn = $('#marginWarning');
  // Extra charges are FEES billed to the customer ("Extra charges" / "+ Add fee") — pure
  // revenue with no matching cost. They were added to finalPrice AND subtracted here as
  // cost, so adding a 100 fee to a 30%-margin job dropped the displayed margin to 17.6%
  // when it should rise to 58.8%. Shipping is deliberately still counted on both sides:
  // the shop bills it and pays the carrier, so it should not inflate margin.
  // The overhead line is a cost the price has to cover, so the margin is
  // measured after it (0 while it is off).
  // A marketplace FEE line (a % line carrying a platformId, or `fee: true`) is
  // the exception to "pure revenue": the platform keeps it, taken of whatever
  // the customer finally pays — so the margin is measured after it, at its
  // share of the final price. `feePct` counts fee lines only (lib/pricing.js);
  // the shop's own % surcharge is its money and stays in the margin.
  const pctFeesKept = finalPrice * (_q.feePct || 0) / 100;
  const actualMarginPct = finalPrice > 0 ? ((finalPrice - (totalCost + (_q.overhead || 0) + shippingCost + pctFeesKept)) / finalPrice) * 100 : margin;
  if (marginWarn) {
    const minPct = num(settings.minMarginPct, 0);
    // One tone for the whole line (styles.css .margin-warning): steel when the
    // margin is healthy, amber when thin, red only when the job loses money.
    const marginTone = marginToneOf(actualMarginPct, minPct);
    // Fees too high to build into the price: said beside the margin, because
    // the shop keeps less than the quote reads as.
    const feeTooHigh = _q.feeWarning === 'fees-too-high'
      ? ` — <span style="color:var(--danger);">${escapeHtml(t('calc.fee_pct_too_high', { pct: +(_q.feePct || 0).toFixed(2) }))}</span>` : '';
    const marginDisplay = `<span style="font-weight:600;">${actualMarginPct.toFixed(0)}% margin</span>${feeTooHigh}`;
    marginWarn.className = 'margin-warning' + (marginTone === 'ok' ? '' : ' is-' + marginTone);
    if (noCost.length) {
      marginWarn.style.display = 'none';
    } else if (minPct > 0 && actualMarginPct < minPct) {
      marginWarn.innerHTML = `${marginDisplay} — ${escapeHtml(t('calc.margin_warn', { min: minPct.toFixed(0), actual: actualMarginPct.toFixed(0) }))}`;
      marginWarn.style.display = 'block';
    } else if (totalBase > 0 || feeTooHigh) {
      marginWarn.innerHTML = marginDisplay;
      marginWarn.style.display = 'block';
    } else {
      marginWarn.style.display = 'none';
    }
  }

  // Min order amount warning
  const minOrderWarn = $('#minOrderWarning');
  if (minOrderWarn) {
    const minAmt = num(settings.minOrderAmount, 0);
    if (minAmt > 0 && finalPrice < minAmt && !noCost.length) {
      minOrderWarn.textContent = t('calc.min_order_warn', { min: fmtMoney(minAmt) });
      minOrderWarn.style.display = 'block';
    } else {
      minOrderWarn.style.display = 'none';
    }
  }
}

function snapshotPartFromForm() {
  return applyPartExtras(snapshotPartFromFormRaw());
}

function snapshotPartFromFormRaw() {
  const filamentSelect = $('#filamentSelect');
  const opt = filamentSelect.options[filamentSelect.selectedIndex];
  const qty = Math.max(1, Math.round(num($('#partQty').value, 1)));
  const unitCost = calculateLivePartCost();
  return {
    name:          $('#partName').value.trim() || t('calc.part.name_ph'),
    colour:        ($('#partColour')?.value || '').trim(),
    partNote:      ($('#partNote')?.value || '').trim(),
    material:      opt?.dataset?.material ?? (opt?.text || ''),   // not the text: that carries the low-stock sign
    filamentId:    filamentSelect.value,
    spoolCost:     clampPositive($('#spoolCost').value),
    spoolWeight:   Math.max(1, num($('#spoolWeight').value, 1)),
    printWeight:   clampPositive($('#printWeight').value),
    supportWeight: Math.max(0, num($('#supportWeight')?.value, 0)),
    printTime:     clampPositive($('#printTime').value),
    wearRate:    clampPositive($('#wearRate').value),
    powerDraw:   clampPositive($('#powerDraw').value),
    elecRate:    clampPositive($('#elecRate').value),
    prepTime:    clampPositive($('#prepTime').value),
    postTime:    clampPositive($('#postTime').value),
    laborRate:   clampPositive($('#laborRate').value),
    failureRate: clampPositive($('#failureRate').value),
    qty,
    unitCost,
    baseCost:    (() => {
      // Feature 5: If a price tier applies, baseCost is the tier total (already includes margin)
      // divided by margin factor so the quote flow doesn't double-apply margin
      const tiers = currentPriceTiers.filter(ti => ti.minQty > 0 && ti.pricePerUnit > 0);
      if (tiers.length > 0) {
        const sorted = [...tiers].sort((a, b) => a.minQty - b.minQty);
        const tier = [...sorted].reverse().find(ti => qty >= ti.minQty);
        if (tier) {
          const marginPct = Math.max(0, num($('#margin').value, 0));
          const tierTotal = +tier.pricePerUnit * qty;
          // Store as baseCost such that baseCost * (1 + margin/100) ≈ tierTotal
          return marginPct > 0 ? tierTotal / (1 + marginPct / 100) : tierTotal;
        }
      }
      return unitCost * qty;
    })(),
    layerHeight: num($('#layerHeight')?.value, 0) || null,
    infill:      num($('#infill')?.value, 0) || null,
    profile:     ($('#printProfile')?.value || '').trim() || null,
    machineId:   $('#partMachineId')?.value || null,
    fileRef:     ($('#partFileRef')?.value || '').trim() || '',
    // The link that lets a finished job teach the file it printed: which model,
    // and which of its setups. See lib/order-file-link.js.
    printFileId: $('#partPrintFile')?.value || null,
    setupId:     $('#partSetup')?.value || null,
    extraMaterials: currentExtraMaterials.filter(m => m.material && m.weight > 0).map(m => ({ ...m })),
    priceTiers:  currentPriceTiers.filter(ti => ti.minQty > 0 && ti.pricePerUnit > 0).map(ti => ({ ...ti })),
    spoolId:     $('#spoolIdPicker')?.value || null,
    // The lines as typed, so editing the part brings them back.
    mainWeight:   clampPositive($('#printWeight').value),
    colourLines:  currentColourLines.filter((l) => l.filamentId && +l.grams > 0).map((l) => ({ ...l })),
    purgeGrams:   Math.max(0, +currentPurgeGrams || 0),
  };
}

/**
 * Is there a part in the form that is not in the cart? A weight or a time typed
 * (addPart clears both), so true for a new part being filled in AND for a part
 * being edited, which editPart takes OUT of the cart while it is in the form.
 */
function formHasPendingPart() {
  const example = formIsExample();   // asked every time: seeing other values there once ends it
  return (clampPositive($('#printWeight')?.value) > 0 || clampPositive($('#printTime')?.value) > 0)
    && !(currentBuild.length > 0 && example);
}

/**
 * The form still holds the page's own example (150 g, 5.5 h) and nobody has touched it. Beside parts that came
 * from elsewhere, a copied job's or a product's, it is no part: copying a job of 16.00 right after the start
 * saved 198.65, with a second part named after the box's hint. In an empty cart it counts, as it always did.
 *
 * It ends for good, until the next start, once anything is typed in these fields (the same figures too), or they
 * have held anything else (a file, an emptied form): 150 g and 5.5 h typed by a person are a part. Choosing a
 * printer or a spool doesn't end it: the page chooses those itself, and neither says there is a second part.
 */
const EXAMPLE_FIELDS = ['printWeight', 'printTime', 'supportWeight', 'partQty', 'partName', 'partFileRef'];
if (typeof document !== 'undefined' && document.addEventListener) {
  for (const kind of ['input', 'change']) document.addEventListener(kind, (e) => { if (EXAMPLE_FIELDS.includes(e.target?.id)) endExample(); }, true);
}
function formIsExample() {
  if (calcExampleOver || !$('#printWeight')?.defaultValue) return false;
  const own = (id) => { const el = $('#' + id); return !el || el.value === el.defaultValue; };
  const shown = !$('#btnAddPart')?.dataset?.editing && EXAMPLE_FIELDS.every(own)
    && ![currentExtraMaterials, currentColourLines, currentConsumableLines, currentPriceTiers].some((l) => l.length > 0);
  if (!shown) endExample();
  return shown;
}

/**
 * The part being edited came from a copied job with no cost (order-flows.js
 * duplicateOrder) and still costs nothing: neither figure, or no rates to work
 * them out by.
 */
function uncostedInForm() {
  const btn = $('#btnAddPart');
  // Chosen from a spool without a price: everything but the filament would be the price.
  if (unknownFilamentInForm() && !KhaytPricing.activePriceTier(currentPriceTiers, Math.max(1, num($('#partQty')?.value, 1)))) return true;
  return !!(btn && btn.dataset && btn.dataset.editing && btn.dataset.editingUncosted === '1')
    && !(formHasPendingPart() && ((calculateLivePartCost() > 0 && !filamentPriceBlank()) || !!KhaytPricing.activePriceTier(currentPriceTiers, Math.max(1, num($('#partQty')?.value, 1)))));
}
/**
 * The spools in the form that the book has no price for, or null when what the filament costs is known: a
 * typed price is one, 0 too. Cost-only mode (hobbyist) has no price to get wrong.
 */
function unknownFilamentInForm() {
  if (!(clampPositive($('#printWeight')?.value) > 0)) return null;
  if (typeof KhaytTiers !== 'undefined' && !KhaytTiers.showsBusiness(settings.mode)) return null;
  const spools = KhaytPrintRates.unpricedSpools([{
    filamentId: $('#filamentSelect')?.value || '', spoolCost: filamentPriceBlank() ? null : 1, colourLines: currentColourLines,
  }], { inventory, settings });
  return filamentPriceBlank() || spools.length ? spools : null;
}
/** A weight in the form and nothing typed for what its filament costs (0 is something). */
function filamentPriceBlank() {
  return clampPositive($('#printWeight')?.value) > 0 && String($('#spoolCost')?.value ?? '').trim() === '';
}

/**
 * The cart's parts with no cost, by name, the one in the form included: while
 * there is one, the cart has no price of its own. A price agreed with the
 * client (their price list) is one.
 */
function uncostedInCart() {
  const names = currentBuild.map((p, i) => (p && p.uncosted === true && KhaytPartFromPrintFile.uncosted([p]).length ? KhaytPartFromPrintFile.nameOf(p, i) : null)).filter(Boolean);
  if (uncostedInForm()) names.push(($('#partName')?.value || '').trim() || t('calc.part.name_ph'));
  return names;
}

/** Why the cart has no price: the parts, and the spools without a price when that is the reason. */
function noCostText(names) {
  const spools = KhaytPrintRates.unpricedSpools(currentBuild.filter((p) => p && p.uncosted === true), { inventory, settings });
  for (const s of (uncostedInForm() && unknownFilamentInForm()) || []) if (!spools.includes(s)) spools.push(s);
  return spools.length ? t('calc.spool_no_price', { spools: spools.join(', '), parts: names.join(', ') }) : t('calc.no_part_cost', { parts: names.join(', ') });
}

function addPart() {
  const printWeight = clampPositive($('#printWeight').value);
  const printTime = clampPositive($('#printTime').value);
  // One with no cost goes back as it was: still named, still without a price.
  const stillUncosted = uncostedInForm(), noFilament = stillUncosted && !!unknownFilamentInForm();
  if (printWeight <= 0 && printTime <= 0 && !stillUncosted) {
    toast(t('calc.quote.empty'), 'error');
    return;
  }
  const part = snapshotPartFromForm();
  if (stillUncosted) { part.uncosted = true; delete part.unitCost; delete part.baseCost; if (noFilament || filamentPriceBlank()) delete part.spoolCost; if (filamentPriceBlank()) delete part.mainSpoolCost; }
  // Its once-costs mark and group, as it had them (editingOnce).
  // Marked as it was costed (formPartMarked); an edited part keeps its group.
  const once = editingOnce();
  if (formPartMarked()) part.orderLevelCosts = true;
  if (formPerLine()) part.labourPerLine = true; else delete part.labourPerLine;
  if (once && once.onceGroup) part.onceGroup = once.onceGroup;
  // A part coming back from the form after Edit is the SAME part: it keeps
  // its id and its place in the cart. It was given a new id at the end,
  // so nothing that pointed at it (lib/part-ids.js, a part sheet, a file
  // link) found it again (beta.40 review, Nov 17).
  const editBtn = $('#btnAddPart');
  const keptId = editBtn && editBtn.dataset.editing ? editBtn.dataset.editingId : '';
  const keptAt = editBtn && editBtn.dataset.editing ? parseInt(editBtn.dataset.editingAt, 10) : NaN;
  part.id = keptId || uid('PRT');
  if (Number.isInteger(keptAt) && keptAt >= 0 && keptAt <= currentBuild.length) currentBuild.splice(keptAt, 0, part);
  else currentBuild.push(part);

  $('#partName').value = '';
  if ($('#partColour')) $('#partColour').value = '';
  if ($('#partNote'))   $('#partNote').value   = '';
  if ($('#supportWeight')) $('#supportWeight').value = '';
  $('#printWeight').value = '';
  $('#printTime').value = '';
  $('#partQty').value = '1';
  if ($('#layerHeight'))  $('#layerHeight').value  = '';
  if ($('#infill'))       $('#infill').value        = '';
  if ($('#printProfile')) $('#printProfile').value  = '';
  // The attached file was NOT cleared, so it silently carried over onto the next part —
  // the second item in a multi-part order ended up referencing the first item's model.
  if ($('#partFileRef')) $('#partFileRef').value = '';
  // Same reason the file reference is cleared: a second part in one order must
  // not silently inherit the first part's model and settings.
  // The estimate note belongs to the part that just left the form. wireEvents()
  // owns it, and forgets the model it was derived from when it hears this.
  //
  // Announced BEFORE the pickers are cleared, not after. Clearing #partPrintFile
  // fires a `change`, and wireEvents recomputes the estimate on that — so with
  // the order reversed the estimate was recomputed into a form that was in the
  // middle of being emptied, refilling the weight of the part that had just
  // left. Forget the model first, and the change that follows finds nothing.
  try { document.dispatchEvent(new CustomEvent('khayt:calc-part-added')); } catch (e) { /* non-fatal */ }
  if ($('#partPrintFile')) { $('#partPrintFile').value = ''; $('#partPrintFile').dispatchEvent(new Event('change', { bubbles: true })); }
  currentExtraMaterials = [];
  currentPriceTiers = [];
  currentColourLines = [];
  currentPurgeGrams = 0;
  currentConsumableLines = [];
  renderExtraMaterials();
  renderColourLines();
  renderConsumableLines();
  renderPriceTiers();
  const addBtn = $('#btnAddPart');
  if (addBtn && addBtn.dataset.editing) {
    addBtn.textContent = globalThis.KhaytCalculatorView?.here?.() ? t('calc.add_another') : t('calc.quote.add_part');
    delete addBtn.dataset.editing;
    delete addBtn.dataset.editingId;
    delete addBtn.dataset.editingAt;
    delete addBtn.dataset.editingOnce;
    delete addBtn.dataset.editingOnceGroup;
    delete addBtn.dataset.editingPerLine;
    delete addBtn.dataset.editingUncosted;
  }
  renderBuild();
  saveBuildDraft();
}

function removePart(index) {
  currentBuild.splice(index, 1);
  syncFixedCosts();
  renderBuild();
  saveBuildDraft();
}

function editPart(index) {
  const part = currentBuild[index];
  if (!part) return;

  // Restore form fields from the saved part snapshot
  $('#partName').value      = part.name;
  $('#partQty').value       = part.qty || 1;
  $('#printWeight').value   = part.printWeight || '';
  $('#printTime').value     = part.printTime || '';
  // A 0 was typed, and stays; no price is blank, or the spool's once the book has one.
  $('#spoolCost').value     = part.spoolCost ?? KhaytPrintRates.spoolPrice(inventory.find((i) => i.id === part.filamentId) || {}, settings).spoolCost ?? '';
  $('#spoolWeight').value   = part.spoolWeight || '';
  $('#wearRate').value      = part.wearRate || '';
  $('#powerDraw').value     = part.powerDraw || '';
  $('#elecRate').value      = part.elecRate || '';
  $('#prepTime').value      = part.prepTime || '';
  $('#postTime').value      = part.postTime || '';
  $('#laborRate').value     = part.laborRate || '';
  $('#failureRate').value   = part.failureRate || '';

  if (part.filamentId) {
    const sel = $('#filamentSelect');
    const opt = Array.from(sel.options).find(o => o.value === part.filamentId);
    if (opt) sel.value = part.filamentId;
  }
  const partMachSel = $('#partMachineId');
  if (partMachSel) partMachSel.value = part.machineId || '';

  // These were stored by the cart but never restored, so editing a line silently
  // discarded them. supportWeight is a COST DRIVER — re-adding the part re-priced it
  // lower — and the rest (colour, note, layer height, infill, profile, file, spool) were
  // simply lost. `material` and `baseCost` are deliberately absent: both are derived on
  // save from the filament selection.
  const setVal = (sel, v) => { const el = $(sel); if (el) el.value = (v ?? ''); };
  setVal('#supportWeight', part.supportWeight || '');
  setVal('#partColour',    part.colour || '');
  setVal('#partNote',      part.partNote || '');
  setVal('#layerHeight',   part.layerHeight || '');
  setVal('#infill',        part.infill || '');
  setVal('#printProfile',  part.profile || '');
  setVal('#partFileRef',   part.fileRef || '');
  if ($('#partPrintFile')) {
    const pick = $('#partPrintFile');
    pick.value = part.printFileId || '';
    // A model this computer hides is not in the list; the part that names it keeps it.
    const kept = part.printFileId && pick.value !== part.printFileId && typeof printFiles !== 'undefined'
      ? (printFiles || []).find((f) => f && f.id === part.printFileId) : null;
    if (kept) { pick.add(new Option(kept.name || kept.originalName || kept.id, kept.id)); pick.value = kept.id; }
    $('#partPrintFile').dispatchEvent(new Event('change', { bubbles: true }));
    if ($('#partSetup')) $('#partSetup').value = part.setupId || '';
  }
  setVal('#spoolIdPicker', part.spoolId || '');

  // Restore extra materials
  currentExtraMaterials = (part.extraMaterials || []).map(m => ({ ...m }));
  renderExtraMaterials();
  // Colours, purge and consumables. A blended part shows its MAIN grams in the
  // weight field (its printWeight is the blended total).
  currentColourLines = (part.colourLines || []).map((l) => ({ ...l }));
  currentPurgeGrams = +part.purgeGrams || 0;
  if (part.mainWeight != null && currentColourLines.length) {
    $('#printWeight').value = part.mainWeight || '';
    // Its first colour's price, not the blend's, which priced it anew at every edit. A part saved before
    // this was kept says it in its colours.
    const main = (part.colours || [])[0];
    if (part.mainSpoolCost != null) {
      $('#spoolCost').value = part.mainSpoolCost;
      $('#spoolWeight').value = part.mainSpoolWeight || '';
    } else if (part.spoolCost != null && main && main.filamentId === (part.filamentId || '') && main.grams > 0) {
      $('#spoolCost').value = +(main.cost / main.grams * 1000).toFixed(2);
      $('#spoolWeight').value = 1000;
    }
  }
  if (part.purgeGrams && !currentColourLines.length) {
    // One filament: the purge was charged as support, so take it back out.
    $('#supportWeight') && ($('#supportWeight').value = Math.max(0, (+part.supportWeight || 0) - (+part.purgeGrams || 0)) || '');
  }
  currentConsumableLines = (part.consumables || []).map((c) => ({ consumableId: c.consumableId, qty: c.qty, unitCost: c.unitCost, name: c.name }));
  renderColourLines();
  renderConsumableLines();

  // Feature 5: Restore price tiers
  currentPriceTiers = (part.priceTiers || []).map(ti => ({ ...ti }));
  renderPriceTiers();

  // Marked as being edited BEFORE the cart renders: its pending total costs
  // the form through calculateLivePartCost, which reads editingOnce().
  { const b = $('#btnAddPart');
    if (b) { b.dataset.editing = '1';
      if (part.orderLevelCosts === true) b.dataset.editingOnce = '1'; else delete b.dataset.editingOnce;
      if (part.onceGroup) b.dataset.editingOnceGroup = String(part.onceGroup); else delete b.dataset.editingOnceGroup;
      if (part.labourPerLine === true) b.dataset.editingPerLine = '1'; else delete b.dataset.editingPerLine;
      if (part.uncosted === true) b.dataset.editingUncosted = '1'; else delete b.dataset.editingUncosted; } }
  currentBuild.splice(index, 1);
  renderBuild();
  calculateLivePartCost();
  updateFailureRateHint();

  // Scroll form into view and highlight the add button
  const addBtn = $('#btnAddPart');
  if (addBtn) {
    addBtn.textContent = globalThis.KhaytCalculatorView?.here?.() ? t('calc.update_part') : t('calc.cart.update');
    addBtn.dataset.editing = '1';
    // The part's id and place, so Update puts back the same part (addPart).
    if (part.id) addBtn.dataset.editingId = String(part.id); else delete addBtn.dataset.editingId;
    addBtn.dataset.editingAt = String(index);
    // Its once-costs mark and group (editingOnce): Update gives them back.
    if (part.orderLevelCosts === true) addBtn.dataset.editingOnce = '1'; else delete addBtn.dataset.editingOnce;
    if (part.onceGroup) addBtn.dataset.editingOnceGroup = String(part.onceGroup); else delete addBtn.dataset.editingOnceGroup;
    if (part.labourPerLine === true) addBtn.dataset.editingPerLine = '1'; else delete addBtn.dataset.editingPerLine;
    addBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function renderBuild() {
  const tbody = $('#buildTableBody');
  if (globalThis.KhaytCalculatorView?.here?.()) {
    // Its parts are drawn with the price (updateGrandTotal, below).
  } else if (currentBuild.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" class="empty" style="text-align:center;padding:14px;color:var(--text-muted);font-size:12.5px;">${escapeHtml(t('calc.quote.empty'))}</td></tr>`;
  } else {
    tbody.innerHTML = currentBuild.map((part, i) => {
      const psHint = [
        part.layerHeight ? `${part.layerHeight}mm` : '',
        part.infill      ? `${part.infill}%`        : '',
        part.profile     || ''
      ].filter(Boolean).join(' · ');
      const partMachine = part.machineId ? machines.find(m => m.id === part.machineId) : null;
      // Feature 5: Check if a price tier is applied
      let tierBadge = '';
      if (part.priceTiers && part.priceTiers.length > 0 && part.qty > 0) {
        const sorted = [...part.priceTiers].sort((a, b) => a.minQty - b.minQty);
        const tier = [...sorted].reverse().find(ti => +part.qty >= +ti.minQty);
        if (tier) {
          tierBadge = `<span class="tier-applied-badge">${escapeHtml(t('calc.tier_applied', { n: tier.minQty }))}</span>`;
        }
      }
      return `
      <tr>
        <td>
          <strong>${escapeHtml(part.name)}</strong>
          ${partMachine ? `<span class="machine-badge" style="background:${safeCssColor(partMachine.color)}; font-size:10px; padding:1px 6px; vertical-align:middle; margin-inline-start:4px;">${escapeHtml(partMachine.name)}</span>` : ''}
          ${tierBadge}
          ${(part.agreedPrice !== undefined && part.agreedPrice !== null && part.agreedPrice !== '' && Number.isFinite(+part.agreedPrice))
            ? `<span class="tier-applied-badge">${escapeHtml(t('ce.pl_autofill'))} · ${fmtMoney(+part.agreedPrice)}</span>` : ''}
          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">${escapeHtml(shownMaterial(part.material))}</div>
          ${(part.extraMaterials || []).filter(m => m.material).map(m =>
            `<div style="font-size:11px; color:var(--text-muted); margin-inline-start:8px;">+ ${escapeHtml(m.material)} ${m.weight ? m.weight + 'g' : ''}</div>`
          ).join('')}
          ${psHint ? `<div style="font-size:10.5px; color:var(--text-muted); margin-top:1px; font-style:italic;">${escapeHtml(psHint)}</div>` : ''}
          ${part.fileRef ? `<div class="part-file-ref">📎 ${escapeHtml(part.fileRef)}</div>` : ''}
          ${part.colour ? `<div style="font-size:11px;color:var(--text-muted);margin-top:1px;">🎨 ${escapeHtml(part.colour)}</div>` : ''}
          ${part.partNote ? `<div style="font-size:11px;color:var(--text-dim);margin-top:1px;font-style:italic;">📝 ${escapeHtml(part.partNote)}</div>` : ''}
        </td>
        <td style="text-align: end; font-variant-numeric: tabular-nums; white-space:nowrap;">
          ${part.printTime} ${escapeHtml(t('common.hours'))}
          ${(part.qty && part.qty > 1) ? `<span style="color:var(--primary); margin-inline-start:4px;">×${part.qty}</span>` : ''}
        </td>
        <td style="text-align: end; white-space: nowrap;">
          <button class="btn small" data-act="edit-part" data-idx="${i}" title="${escapeHtml(t('calc.cart.edit'))}" style="margin-inline-end:4px;" aria-label="${escapeHtml(t('calc.cart.edit'))}"><span aria-hidden="true">✎</span></button>
          <button class="btn danger small" data-act="remove-part" data-idx="${i}" title="${escapeHtml(t('common.delete'))}" aria-label="${escapeHtml(t('common.delete'))}"><span aria-hidden="true">×</span></button>
        </td>
      </tr>`;
    }).join('');
  }
  renderCartBanner();
  updateGrandTotal();
  updateResinFieldsVisibility();
}

/* ── Extra charges (custom invoice line items) ─────────────── */
function renderExtraLines() {
  const el = $('#extraLinesList');
  if (!el) return;
  if (currentExtraLines.length === 0) { el.innerHTML = ''; updateGrandTotal(); return; }
  // A marketplace fee is a percentage; a packaging charge is a number. The unit
  // picker is per row because a quote routinely needs both at once.
  //
  // The resolved money for a % row is read from lib/pricing.js rather than
  // worked out here — a second computation in the view is how a breakdown ends
  // up disagreeing with the total printed above it.
  const q = lastQuote || {};
  const rows = (typeof KhaytPricing !== 'undefined' && KhaytPricing.resolveExtraLines)
    ? KhaytPricing.resolveExtraLines(currentExtraLines, q.extrasBase || 0, q.feeBase)
    : currentExtraLines.map((l) => ({ pct: null, amount: +l.amount || 0 }));
  el.innerHTML = currentExtraLines.map((line, i) => {
    const isPct = (typeof KhaytPricing !== 'undefined' && KhaytPricing.isPercentLine)
      ? KhaytPricing.isPercentLine(line) : false;
    const shown = isPct ? (line.pct || '') : (line.amount || '');
    // The money a % row actually adds, beside the percentage — the same shape
    // the rush chip already uses ("+25% (SAR 12.50)").
    const resolved = isPct && rows[i] && rows[i].amount > 0
      ? `<span class="el-resolved" style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;">${escapeHtml(fmtMoney(rows[i].amount))}</span>` : '';
    // A % row is the shop's own surcharge unless it says it is a platform's fee
    // (lib/pricing.js isFeeLine): only a fee is grossed up into the price and
    // taken off the margin. A line added from a platform's schedule carries a
    // platformId and is a fee by definition, so its box is ticked and fixed.
    const isPlatform = isPct && !!line.platformId;
    const feeBox = isPct ? `
      <label class="el-fee-wrap" title="${escapeHtml(t('calc.extra_is_fee_hint'))}" style="display:inline-flex;align-items:center;gap:3px;font-size:11.5px;white-space:nowrap;">
        <input type="checkbox" class="el-fee" data-eli="${i}" ${isPlatform || line.fee === true ? 'checked' : ''} ${isPlatform ? 'disabled' : ''}>
        ${escapeHtml(t('calc.extra_is_fee'))}
      </label>` : '';
    return `
    <div class="extra-line-row">
      <input type="text" class="el-label" value="${escapeHtml(line.label)}" placeholder="${escapeHtml(t('calc.extra_label_ph'))}" style="flex:1; min-width:0;">
      <input type="number" class="el-amount" value="${shown}" min="0" step="0.01" placeholder="${isPct ? '0.0' : '0.00'}" style="width:80px;">
      <select class="el-unit" style="width:62px; font-size:12.5px;" aria-label="${escapeHtml(t('calc.extra_unit') || 'Fee type')}">
        <option value="amt" ${isPct ? '' : 'selected'}>${escapeHtml(currencySymbol())}</option>
        <option value="pct" ${isPct ? 'selected' : ''}>%</option>
      </select>
      ${feeBox}
      ${resolved}
      <button class="btn danger small el-rm" data-eli="${i}" aria-label="Remove" title="Remove">×</button>
    </div>`; }).join('');
  el.querySelectorAll('.el-label').forEach((inp, i) => {
    inp.addEventListener('input', () => { currentExtraLines[i].label = inp.value; updateGrandTotal(); });
  });
  el.querySelectorAll('.el-amount').forEach((inp, i) => {
    inp.addEventListener('input', () => {
      const v = Math.max(0, +inp.value || 0);
      const line = currentExtraLines[i];
      // Write to whichever field this row IS. Writing both would double-charge:
      // pricing ignores a percentage row's amount, but a later edit could flip
      // the row back to fixed and resurrect a number nobody typed.
      if (KhaytPricing.isPercentLine(line)) { line.pct = v; delete line.amount; }
      else { line.amount = v; delete line.pct; }
      updateGrandTotal();
    });
  });
  el.querySelectorAll('.el-unit').forEach((sel, i) => {
    sel.addEventListener('change', () => {
      const line = currentExtraLines[i];
      // Carry the typed number across, and clear the other field so the row can
      // never hold both.
      const v = Math.max(0, +(KhaytPricing.isPercentLine(line) ? line.pct : line.amount) || 0);
      if (sel.value === 'pct') { line.pct = v; delete line.amount; }
      else { line.amount = v; delete line.pct; }
      renderExtraLines();
    });
  });
  el.querySelectorAll('.el-fee').forEach((box) => {
    box.addEventListener('change', () => {
      const line = currentExtraLines[+box.dataset.eli];
      // Absent rather than false when off, so an untouched surcharge stays the
      // record it always was.
      if (box.checked) line.fee = true; else delete line.fee;
      updateGrandTotal();
    });
  });
  el.querySelectorAll('.el-rm').forEach(btn => {
    btn.addEventListener('click', () => { currentExtraLines.splice(+btn.dataset.eli, 1); renderExtraLines(); });
  });
  updateGrandTotal();
}

/* ── Extra materials for current part (Feature 8) ─────────────── */
/** The extra colour lines: a spool and its grams each, plus the shared purge. */
function renderColourLines() {
  const el = $('#colourLinesList');
  if (!el) return;
  const inv = Array.isArray(inventory) ? inventory : [];
  const label = (it) => [it.material, it.colourVariant].filter(Boolean).join(' — ') || it.id;
  el.innerHTML = currentColourLines.map((l, i) => `
    <div class="colour-line-row" style="display:flex; gap:6px; align-items:center; margin-bottom:4px;">
      <span class="cs-swatch" style="background:${safeCssColor((inv.find((it) => it.id === l.filamentId) || {}).color, 'transparent')};width:14px;height:14px;border-radius:3px;flex:none;"></span>
      <select class="cl-spool" data-cli="${i}" style="flex:2; font-size:12.5px;">
        <option value="">${escapeHtml(t('calc.colour_spool') || 'Spool')}</option>
        ${inv.map((it) => `<option value="${escapeHtml(it.id)}"${it.id === l.filamentId ? ' selected' : ''}>${escapeHtml(label(it))}</option>`).join('')}
      </select>
      <input type="number" class="cl-grams" data-cli="${i}" value="${l.grams || ''}" min="0" step="0.1" placeholder="g" style="width:80px; font-size:12.5px;">
      <button class="btn danger small cl-rm" data-cli="${i}" aria-label="${escapeHtml(t('common.remove') || 'Remove')}" title="${escapeHtml(t('common.remove') || 'Remove')}">×</button>
    </div>`).join('');
  el.querySelectorAll('.cl-spool').forEach((sel) => sel.addEventListener('change', () => {
    currentColourLines[+sel.dataset.cli].filamentId = sel.value; renderColourLines(); updateGrandTotal();
  }));
  el.querySelectorAll('.cl-grams').forEach((inp) => inp.addEventListener('input', () => {
    currentColourLines[+inp.dataset.cli].grams = Math.max(0, +inp.value || 0); updateGrandTotal();
  }));
  el.querySelectorAll('.cl-rm').forEach((b) => b.addEventListener('click', () => {
    currentColourLines.splice(+b.dataset.cli, 1); renderColourLines(); updateGrandTotal();
  }));
  const purge = $('#purgeGrams');
  if (purge && document.activeElement !== purge) purge.value = currentPurgeGrams || '';
}

/** Bought-in pieces per printed part: magnets, inserts, screws. */
function renderConsumableLines() {
  const el = $('#consumableLinesList');
  if (!el) return;
  const shelf = (typeof consumables !== 'undefined' && Array.isArray(consumables)) ? consumables : [];
  el.innerHTML = currentConsumableLines.map((c, i) => `
    <div class="consumable-line-row" style="display:flex; gap:6px; align-items:center; margin-bottom:4px;">
      <select class="cn-item" data-cni="${i}" style="flex:2; font-size:12.5px;">
        <option value="">${escapeHtml(t('calc.consumable_pick') || 'Consumable')}</option>
        ${shelf.map((x) => `<option value="${escapeHtml(x.id)}"${x.id === c.consumableId ? ' selected' : ''}>${escapeHtml(x.name || x.id)}</option>`).join('')}
      </select>
      <input type="number" class="cn-qty" data-cni="${i}" value="${c.qty || ''}" min="0" step="1" placeholder="${escapeHtml(t('calc.consumable_qty') || 'Per piece')}" style="width:80px; font-size:12.5px;">
      <button class="btn danger small cn-rm" data-cni="${i}" aria-label="${escapeHtml(t('common.remove') || 'Remove')}" title="${escapeHtml(t('common.remove') || 'Remove')}">×</button>
    </div>`).join('');
  el.querySelectorAll('.cn-item').forEach((sel) => sel.addEventListener('change', () => {
    currentConsumableLines[+sel.dataset.cni].consumableId = sel.value; updateGrandTotal();
  }));
  el.querySelectorAll('.cn-qty').forEach((inp) => inp.addEventListener('input', () => {
    currentConsumableLines[+inp.dataset.cni].qty = Math.max(0, +inp.value || 0); updateGrandTotal();
  }));
  el.querySelectorAll('.cn-rm').forEach((b) => b.addEventListener('click', () => {
    currentConsumableLines.splice(+b.dataset.cni, 1); renderConsumableLines(); updateGrandTotal();
  }));
}

function renderExtraMaterials() {
  const el = $('#extraMaterialsList');
  if (!el) return;
  if (currentExtraMaterials.length === 0) { el.innerHTML = ''; return; }
  el.innerHTML = currentExtraMaterials.map((m, i) => {
    const matOptions = inventory.map(item =>
      `<option value="${escapeHtml(item.material)}" ${m.material === item.material ? 'selected' : ''}>${escapeHtml(item.material)}</option>`
    ).join('');
    return `<div class="extra-mat-row" data-emi="${i}" style="display:flex; gap:6px; align-items:center; margin-bottom:4px;">
      <select class="em-material" style="flex:2; font-size:12.5px;">
        <option value="">${escapeHtml(t('calc.extra_mat_name'))}</option>
        ${matOptions}
      </select>
      <input type="number" class="em-weight" value="${m.weight || ''}" min="0" step="1" placeholder="${escapeHtml(t('calc.extra_mat_weight'))}" style="width:80px; font-size:12.5px;">
      <button class="btn danger small em-rm" data-emi="${i}" aria-label="Remove" title="Remove">×</button>
    </div>`;
  }).join('');
  el.querySelectorAll('.em-material').forEach((sel, i) => {
    sel.value = currentExtraMaterials[i].material || '';
    sel.addEventListener('change', () => {
      currentExtraMaterials[i].material = sel.value;
      updateGrandTotal();
    });
  });
  el.querySelectorAll('.em-weight').forEach((inp, i) => {
    inp.addEventListener('input', () => {
      currentExtraMaterials[i].weight = Math.max(0, +inp.value || 0);
      updateGrandTotal();
    });
  });
  el.querySelectorAll('.em-rm').forEach(btn => {
    btn.addEventListener('click', () => {
      currentExtraMaterials.splice(+btn.dataset.emi, 1);
      renderExtraMaterials();
      updateGrandTotal();
    });
  });
}

/* Feature 5: Price tiers renderer */
function renderPriceTiers() {
  const el = $('#priceTiersList');
  if (!el) return;
  if (currentPriceTiers.length === 0) {
    el.innerHTML = `<p style="font-size:12px; color:var(--text-muted); margin:4px 0;">${escapeHtml(t('calc.no_price_tiers') || 'No volume tiers — click + Add tier for quantity pricing')}</p>`;
    return;
  }
  el.innerHTML = `<div style="display:grid; grid-template-columns:1fr 1fr auto; gap:4px; align-items:center; font-size:12px; color:var(--text-muted); margin-bottom:2px;">
    <span>${escapeHtml(t('calc.tier_min_qty'))}</span>
    <span>${escapeHtml(t('calc.tier_price'))} (${currencySymbol()})</span>
    <span></span>
  </div>` +
  currentPriceTiers.map((tier, i) => `
    <div class="price-tier-row" data-ti="${i}" style="display:grid; grid-template-columns:1fr 1fr auto; gap:4px; margin-bottom:4px; align-items:center;">
      <input type="number" class="pt-minqty" value="${tier.minQty || 1}" min="1" step="1" style="font-size:12.5px;">
      <input type="number" class="pt-price" value="${tier.pricePerUnit || ''}" min="0" step="0.01" style="font-size:12.5px;" placeholder="0.00">
      <button class="btn danger small pt-rm" data-ti="${i}" aria-label="Remove" title="Remove">×</button>
    </div>`).join('');
  el.querySelectorAll('.pt-minqty').forEach((inp, i) => {
    inp.addEventListener('input', () => { currentPriceTiers[i].minQty = Math.max(1, +inp.value || 1); updateGrandTotal(); });
  });
  el.querySelectorAll('.pt-price').forEach((inp, i) => {
    inp.addEventListener('input', () => { currentPriceTiers[i].pricePerUnit = Math.max(0, +inp.value || 0); updateGrandTotal(); });
  });
  el.querySelectorAll('.pt-rm').forEach(btn => {
    btn.addEventListener('click', () => { currentPriceTiers.splice(+btn.dataset.ti, 1); renderPriceTiers(); updateGrandTotal(); });
  });
}

function renderCartBanner() {
  const banner = $('#cartFromCatalogBanner');
  if (currentBuildFromProductId) {
    const p = products.find(x => x.id === currentBuildFromProductId);
    if (p) {
      banner.style.display = 'flex';
      banner.innerHTML = `
        <span>${escapeHtml(t('calc.quote.from_catalog', { name: localName(p) }))}</span>
        <button class="x" data-act="clear-banner" aria-label="Clear" title="Clear">×</button>`;
      banner.querySelector('[data-act="clear-banner"]').addEventListener('click', () => {
        currentBuildFromProductId = null;
        renderCartBanner();
      });
      return;
    }
  }
  banner.style.display = 'none';
}

/* ============================================================
   Printer Presets
   ============================================================ */
function renderPrinterPresets() {
  const select = $('#printerPreset');
  const prev = select.value;
  const forNew = newJobPresetRow();
  const html = [
    `<option value="">${escapeHtml(t('calc.machine.no_preset'))}</option>`,
    ...printers.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p === forNew ? t('calc.new_jobs_option', { name: p.name }) : p.name)}</option>`)
  ].join('');
  if (select.dataset.drawn !== html) { select.innerHTML = html; select.dataset.drawn = html; }   // run after every sync: an open list stays open
  if (printers.find(p => p.id === prev)) select.value = prev;
  updateDeletePresetBtn();
  newJobPresetNews(forNew);
  followNewJobPreset();
}

/**
 * SAID ONCE, on each computer: another preset is for new jobs now, or none is any more (deleted or switched off
 * on another computer, or its mark lost to an edit made there before it arrived). Settings don't sync, so
 * each computer remembers the last one itself.
 */
const NEW_JOBS_KEY = 'khayt.newJobPreset';
function rememberNewJobPreset(row) {
  try { if (row) localStorage.setItem(NEW_JOBS_KEY, JSON.stringify({ id: row.id, name: String(row.name || '') })); else localStorage.removeItem(NEW_JOBS_KEY); } catch (_) { /* no storage: nothing to say later */ }
}
function newJobPresetNews(now) {
  let was = null;
  let kept;
  try { kept = localStorage.getItem(NEW_JOBS_KEY); } catch (_) { return; }
  try { was = JSON.parse(kept); } catch (_) { /* unreadable: nothing remembered */ }
  if (!was || typeof was !== 'object') was = null;
  if (!was && !now) return;
  rememberNewJobPreset(now);
  if (was && now && was.id === now.id) return;
  if (!now) toast(t('calc.new_jobs_gone', { name: was.name }), 'info', 9000);
  else toast(t('calc.new_jobs_changed', { name: now.name || '', old: was ? was.name : t('js.khayt_rates') }), 'info', 9000);
}
/** After a sync: one mark only (lib/print-rates.js tidyNewJobs), then the list, the news and the calculator. */
function newJobPresetsMerged() {
  const rows = KhaytPrintRates.tidyNewJobs(printers);
  if (rows.length) printers = printers.map(p => rows.find(r => r.id === p.id) || p);
  renderPrinterPresets();
}

/** The "Use for new jobs" switch, for the preset chosen. */
function toggleNewJobPreset(on) {
  const id = $('#printerPreset').value;
  const rows = id ? KhaytPrintRates.markNewJobs(printers, on ? id : null, Date.now()) : [];
  if (!rows.length) return;
  printers = printers.map(p => rows.find(r => r.id === p.id) || p);
  rememberNewJobPreset(newJobPresetRow());   // done here, so nothing to announce
  // The form holds what the shop chose; switched off, it still shows that preset (`shown`).
  calcFollows = { id: on ? id : '', rates: newJobRates(), ...(on ? {} : { shown: id }) };
  saveAll();
  renderPrinterPresets();
}

function updateDeletePresetBtn() {
  const btn = $('#btnDeletePreset');
  const id = $('#printerPreset').value;
  shownPreset = id;
  if (btn) btn.style.display = id ? 'inline-flex' : 'none';
  // The switch belongs to the preset chosen (Figma 419:152).
  const row = $('#newJobsRow');
  if (row) { row.hidden = !id; $('#newJobsSwitch').checked = !!id && (newJobPresetRow() || {}).id === id; }
}

function applyPreset(presetId) {
  const p = printers.find(x => x.id === presetId);
  if (!p) return;
  if (p.name) $('#printerModel').value = p.name;
  // As every other road reads it (lib/print-rates.js ratesFor): a rate the preset doesn't say is the shop's
  // own price or Khayt's default, not what the field held before.
  const rates = KhaytPrintRates.ratesFor({ settings: (typeof settings !== 'undefined' && settings) || {}, preset: p });
  for (const k of RATE_FIELDS) $('#' + k).value = rates[k];
  typedRates.clear();
  updateGrandTotal();
}

/** The form holds preset `id`'s rates, saved or chosen here: when it is the one for new jobs, nothing has changed. */
function takeNewJobRates(id) {
  if ((newJobPresetRow() || {}).id === id) calcFollows = { id, rates: newJobRates() };
}

/** The rates typed since the last preset or opening, and the preset the list showed before a pick. */
const typedRates = new Map();
let shownPreset = '';
function noteTypedRate(field, value) { typedRates.set(field, String(value)); }
/**
 * A PRESET CHOSEN IN THE LIST (Dev Hub Dec 24): it replaces every rate. When one the user typed goes with them,
 * said, with Undo: all seven rates, the printer's name and the preset as they were. Nothing typed is lost: quiet.
 */
function pickPreset(presetId) {
  const p = printers.find(x => x.id === presetId);
  if (!p) return;
  const el = (k) => $('#' + k);
  const was = { rates: RATE_FIELDS.map((k) => [k, el(k).value]), name: $('#printerModel').value, preset: shownPreset, follows: calcFollows, typed: [...typedRates] };
  applyPreset(presetId);
  takeNewJobRates(presetId);
  const lost = was.typed.some(([k, v]) => { const before = was.rates.find((r) => r[0] === k)[1]; return v.trim() !== '' && v === before && Number(v) !== Number(el(k).value); });
  if (!lost) return;
  toast(t('calc.typed_rates_replaced', { name: p.name }), 'info', 9000, { undo: () => {
    for (const [k, v] of was.rates) el(k).value = v;
    $('#printerModel').value = was.name;
    $('#printerPreset').value = was.preset;
    calcFollows = was.follows;
    typedRates.clear(); for (const [k, v] of was.typed) typedRates.set(k, v);
    updateDeletePresetBtn();
    updateGrandTotal();
  } });
}

// Auto-fill the calculator's printer fields from an assigned machine. A machine
// carries the printer identity (name/model) and the printer-specific cost inputs
// it knows — power draw (from the printer catalog) and wear (its depreciation, or
// the flat rate). Shop-wide rates (labour, failure,
// electricity) stay as they are; a preset can still override everything.
function applyMachineToCalculator(machineId) {
  const m = (typeof machines !== 'undefined' ? machines : []).find(x => x && x.id === machineId);
  if (!m) return;
  const nameEl = $('#printerModel');
  if (nameEl) nameEl.value = m.printerModelName || m.name || '';
  if (m.powerDraw != null && m.powerDraw !== '') { const el = $('#powerDraw'); if (el) el.value = m.powerDraw; }
  // Its depreciation's rate where it has one (renderer/machines.js
  // machineWearRate), the flat figure otherwise — as the Mac quotes it.
  const wear = (typeof machineWearRate === 'function') ? machineWearRate(m)
    : ((m.wearRate != null && m.wearRate !== '') ? m.wearRate : null);
  if (wear != null) { const el = $('#wearRate');  if (el) el.value = wear; }
  if (typeof updateGrandTotal === 'function') updateGrandTotal();
}

function saveCurrentAsPreset() {
  const defaultName = $('#printerModel').value.trim();
  openFormModal({
    title: t('calc.machine.save_preset'),
    sizeLg: false,
    saveLabel: t('common.save'),
    bodyHtml: `
      <label>${escapeHtml(t('calc.machine.preset'))}</label>
      <input type="text" id="_presetNameInput" value="${escapeHtml(defaultName)}"
             placeholder="${escapeHtml(t('calc.machine.preset_name_ph'))}">
    `,
    onMount(modal) { focusUnlessMoved(modal, modal.querySelector('#_presetNameInput'), 40); },
    async onSave(modal) {
      const name = modal.querySelector('#_presetNameInput').value.trim();
      if (!name) { toast(t('tpl.need_name'), 'error'); return false; }
      const existingIdx = printers.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
      const preset = {
        ...(existingIdx >= 0 ? printers[existingIdx] : {}),   // what it says besides its rates (newJobsAt) stays
        id:          existingIdx >= 0 ? printers[existingIdx].id : uid('PRNTR'),
        name,
        wearRate:    num($('#wearRate').value,    0.75),
        powerDraw:   num($('#powerDraw').value,   150),
        elecRate:    num($('#elecRate').value,     shopRateDefaults().elecRate),
        laborRate:   num($('#laborRate').value,    90),
        failureRate: num($('#failureRate').value,  10),
        prepTime:    num($('#prepTime').value,     0.25),
        postTime:    num($('#postTime').value,     0.5),
      };
      if (existingIdx >= 0) printers[existingIdx] = preset;
      else printers.push(preset);
      typedRates.clear();   // saved with it
      takeNewJobRates(preset.id);
      saveAll();
      renderPrinterPresets();
      $('#printerPreset').value = preset.id;
      updateDeletePresetBtn();
      toast(t('calc.machine.preset_saved'), 'success');
      return true;
    }
  });
}

async function deleteCurrentPreset() {
  const val = $('#printerPreset').value;
  if (!val) return;
  const forNew = (newJobPresetRow() || {}).id === val;
  const ok = await confirmModal(t('common.delete') + '?' + (forNew ? '\n\n' + t('calc.new_jobs_delete') : ''), { danger: true });
  if (!ok) return;
  printers = printers.filter(p => p.id !== val);
  if (forNew) {   // said in the question: no older mark takes over
    for (const row of KhaytPrintRates.markNewJobs(printers, null, Date.now())) printers = printers.map(p => (p.id === row.id ? row : p));
    rememberNewJobPreset(null);
    calcFollows = null;
  }
  saveAll();
  renderPrinterPresets();
  toast(t('calc.machine.preset_deleted'), 'success');
}

/* ============================================================
   Job Templates — save/load full job configs
   ============================================================ */
function renderJobTemplateSelect() {
  const sel = $('#jobTemplateSelect');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = [
    `<option value="">${escapeHtml(t('tpl.job_no_tpl') || 'No template')}</option>`,
    ...(settings.jobTemplates || []).map(tpl =>
      `<option value="${escapeHtml(tpl.id)}">${escapeHtml(tpl.name)}</option>`)
  ].join('');
  if ((settings.jobTemplates || []).find(t => t.id === prev)) sel.value = prev;
  const delBtn = $('#btnDeleteJobTemplate');
  if (delBtn) delBtn.style.display = sel.value ? 'inline-flex' : 'none';
}

function applyJobTemplate(tplId) {
  const tpl = (settings.jobTemplates || []).find(t => t.id === tplId);
  if (!tpl) return;
  if (tpl.margin      !== undefined && $('#margin'))      $('#margin').value      = tpl.margin;
  if (tpl.spoolCost   !== undefined && $('#spoolCost'))   $('#spoolCost').value   = tpl.spoolCost;
  if (tpl.spoolWeight !== undefined && $('#spoolWeight')) $('#spoolWeight').value = tpl.spoolWeight;
  endExample();   // the template's figures, whatever they are
  if (tpl.printWeight !== undefined && $('#printWeight')) $('#printWeight').value = tpl.printWeight;
  if (tpl.printTime   !== undefined && $('#printTime'))   $('#printTime').value   = tpl.printTime;
  if (tpl.wearRate    !== undefined && $('#wearRate'))    $('#wearRate').value    = tpl.wearRate;
  if (tpl.powerDraw   !== undefined && $('#powerDraw'))   $('#powerDraw').value   = tpl.powerDraw;
  if (tpl.elecRate    !== undefined && $('#elecRate'))    $('#elecRate').value    = tpl.elecRate;
  if (tpl.laborRate   !== undefined && $('#laborRate'))   $('#laborRate').value   = tpl.laborRate;
  if (tpl.filamentId  !== undefined && $('#filamentSelect')) {
    $('#filamentSelect').value = tpl.filamentId;
    $('#filamentSelect').dispatchEvent(new Event('change'));
  }
  updateGrandTotal();
  toast(t('tpl.job_applied') || `Template "${tpl.name}" applied`, 'success', 2500);
}

function saveCurrentAsJobTemplate() {
  openFormModal({
    title: t('tpl.job_save') || 'Save Job Template',
    sizeLg: false,
    saveLabel: t('common.save'),
    bodyHtml: `
      <label>${escapeHtml(t('tpl.job_name') || 'Template name')}</label>
      <input type="text" id="_jobTplNameInput" placeholder="${escapeHtml(t('tpl.job_name_ph') || 'e.g. Large PLA Print')}">
      <label style="margin-top:12px; font-size:11.5px; color:var(--text-muted);">${escapeHtml(t('tpl.job_captures') || 'Captures: margin, spool cost/weight, print weight, time, machine rates, material')}</label>`,
    onMount(modal) { focusUnlessMoved(modal, modal.querySelector('#_jobTplNameInput'), 40); },
    onSave(modal) {
      const name = (modal.querySelector('#_jobTplNameInput')?.value || '').trim();
      if (!name) { toast(t('tpl.need_name') || 'Name required', 'error'); return false; }
      if (!settings.jobTemplates) settings.jobTemplates = [];
      const existingIdx = settings.jobTemplates.findIndex(t => t.name.toLowerCase() === name.toLowerCase());
      const tpl = {
        id:          existingIdx >= 0 ? settings.jobTemplates[existingIdx].id : uid('JTPL'),
        name,
        margin:      $('#margin')?.value || '',
        spoolCost:   $('#spoolCost')?.value || '',
        spoolWeight: $('#spoolWeight')?.value || '',
        printWeight: $('#printWeight')?.value || '',
        printTime:   $('#printTime')?.value || '',
        wearRate:    $('#wearRate')?.value || '',
        powerDraw:   $('#powerDraw')?.value || '',
        elecRate:    $('#elecRate')?.value || '',
        laborRate:   $('#laborRate')?.value || '',
        filamentId:  $('#filamentSelect')?.value || '',
        savedAt:     new Date().toISOString(),
      };
      if (existingIdx >= 0) settings.jobTemplates[existingIdx] = tpl;
      else settings.jobTemplates.push(tpl);
      saveAll();
      renderJobTemplateSelect();
      $('#jobTemplateSelect').value = tpl.id;
      const delBtn = $('#btnDeleteJobTemplate');
      if (delBtn) delBtn.style.display = 'inline-flex';
      toast(t('tpl.job_saved') || `Template "${name}" saved`, 'success');
      return true;
    }
  });
}

async function deleteCurrentJobTemplate() {
  const sel = $('#jobTemplateSelect');
  if (!sel?.value) return;
  const ok = await confirmModal(t('common.delete') + '?', { danger: true });
  if (!ok) return;
  if (!settings.jobTemplates) return;
  settings.jobTemplates = settings.jobTemplates.filter(t => t.id !== sel.value);
  saveAll();
  renderJobTemplateSelect();
  toast(t('tpl.job_deleted') || 'Template deleted', 'success');
}

/* ============================================================
   Resin Exposure Profile Presets
   ============================================================ */
function renderResinProfiles() {
  const sel = $('#resinProfileSelect');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = [
    `<option value="">${escapeHtml(t('resin.no_profile') || 'No profile')}</option>`,
    ...(settings.resinProfiles || []).map(p =>
      `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
  ].join('');
  if ((settings.resinProfiles || []).find(p => p.id === prev)) sel.value = prev;
  const delBtn = $('#btnDeleteResinProfile');
  if (delBtn) delBtn.style.display = sel.value ? 'inline-flex' : 'none';
}

function applyResinProfile(profileId) {
  const profile = (settings.resinProfiles || []).find(p => p.id === profileId);
  if (!profile) return;
  if (profile.layers      !== undefined && $('#resinLayers'))      $('#resinLayers').value      = profile.layers;
  if (profile.layerHeight !== undefined && $('#resinLayerHeight')) $('#resinLayerHeight').value = profile.layerHeight;
  if (profile.exposure    !== undefined && $('#resinExposure'))    $('#resinExposure').value    = profile.exposure;
  if (profile.baseLayers  !== undefined && $('#resinBaseLayers'))  $('#resinBaseLayers').value  = profile.baseLayers;
  if (profile.baseExposure!== undefined && $('#resinBaseExposure'))$('#resinBaseExposure').value= profile.baseExposure;
  toast(t('resin.profile_applied') || `Profile "${profile.name}" applied`, 'success', 2000);
}

function saveCurrentAsResinProfile() {
  openFormModal({
    title: t('resin.save_profile') || 'Save Resin Profile',
    sizeLg: false,
    saveLabel: t('common.save'),
    bodyHtml: `
      <label>${escapeHtml(t('resin.profile_name') || 'Profile name')}</label>
      <input type="text" id="_resinProfileNameInput" placeholder="${escapeHtml(t('resin.profile_name_ph') || 'e.g. Elegoo Standard 0.05mm')}">
      <div style="margin-top:10px; font-size:11.5px; color:var(--text-muted);">
        ${escapeHtml(t('resin.profile_captures') || 'Captures: layer count, height, exposure times, base settings')}
      </div>`,
    onMount(modal) { focusUnlessMoved(modal, modal.querySelector('#_resinProfileNameInput'), 40); },
    onSave(modal) {
      const name = (modal.querySelector('#_resinProfileNameInput')?.value || '').trim();
      if (!name) { toast(t('tpl.need_name') || 'Name required', 'error'); return false; }
      if (!settings.resinProfiles) settings.resinProfiles = [];
      const existingIdx = settings.resinProfiles.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
      const profile = {
        id:           existingIdx >= 0 ? settings.resinProfiles[existingIdx].id : uid('RSNP'),
        name,
        layers:       $('#resinLayers')?.value      || '',
        layerHeight:  $('#resinLayerHeight')?.value || '0.05',
        exposure:     $('#resinExposure')?.value    || '',
        baseLayers:   $('#resinBaseLayers')?.value  || '',
        baseExposure: $('#resinBaseExposure')?.value|| '',
        savedAt:      new Date().toISOString(),
      };
      if (existingIdx >= 0) settings.resinProfiles[existingIdx] = profile;
      else settings.resinProfiles.push(profile);
      saveAll();
      renderResinProfiles();
      $('#resinProfileSelect').value = profile.id;
      const delBtn = $('#btnDeleteResinProfile');
      if (delBtn) delBtn.style.display = 'inline-flex';
      toast(t('resin.profile_saved') || `Profile "${name}" saved`, 'success');
      return true;
    }
  });
}

async function deleteCurrentResinProfile() {
  const sel = $('#resinProfileSelect');
  if (!sel?.value) return;
  const ok = await confirmModal(t('common.delete') + '?', { danger: true });
  if (!ok) return;
  if (!settings.resinProfiles) return;
  settings.resinProfiles = settings.resinProfiles.filter(p => p.id !== sel.value);
  saveAll();
  renderResinProfiles();
  toast(t('resin.profile_deleted') || 'Profile deleted', 'success');
}
/* ============================================================
   Quote Templates
   ============================================================ */
function renderQuoteTemplates() {
  const sel = $('#quoteTplSelect');
  const prev = sel.value;
  sel.innerHTML = [
    `<option value="">${escapeHtml(t('calc.tpl.none'))}</option>`,
    ...templates.map(tpl => `<option value="${escapeHtml(tpl.id)}">${escapeHtml(tpl.name)}</option>`)
  ].join('');
  if (templates.find(tpl => tpl.id === prev)) sel.value = prev;
  updateDeleteTplBtn();
}

function updateDeleteTplBtn() {
  const btn = $('#btnDeleteTpl');
  if (btn) btn.style.display = $('#quoteTplSelect').value ? 'inline-flex' : 'none';
}

async function loadQuoteTemplate() {
  const id = $('#quoteTplSelect').value;
  const tpl = templates.find(t => t.id === id);
  if (!tpl) { toast(t('calc.tpl.none'), 'error'); return; }
  if (currentBuild.length > 0) {
    const ok = await confirmModal(
      t('calc.tpl.overwrite_confirm') || 'Loading this template will replace your current build. Continue?',
      { danger: true, okText: t('calc.tpl.overwrite_ok') || 'Load template' }
    );
    if (!ok) return;
  }
  currentBuild = tpl.build.map(p => ({ ...p }));
  if ($('#btnAddPart')) delete $('#btnAddPart').dataset.editingUncosted;
  if (tpl.margin != null) $('#margin').value = tpl.margin;
  renderBuild();
  toast(t('calc.tpl.loaded'), 'success');
}

function saveQuoteTemplate() {
  // The part in the form is part of what the shop sees totalled; keep it.
  if (formHasPendingPart() || uncostedInForm()) addPart();
  if (currentBuild.length === 0) { toast(t('calc.tpl.empty'), 'error'); return; }
  openFormModal({
    title:     t('calc.tpl.save_title'),
    saveLabel: t('common.save'),
    bodyHtml:  `<label>${escapeHtml(t('calc.tpl.name_label'))}</label>
                <input type="text" id="tplNameInput" placeholder="${escapeHtml(t('calc.tpl.name_ph'))}" style="margin-top:6px;">`,
    onMount(modal) { modal.querySelector('#tplNameInput').focus(); },
    onSave() {
      const name = document.getElementById('tplNameInput').value.trim();
      if (!name) { toast(t('calc.tpl.name_ph'), 'error'); return false; }
      templates.push({
        id: uid('TPL'),
        name,
        build:  currentBuild.map(p => ({ ...p })),
        margin: clampPositive($('#margin').value)
      });
      saveAll();
      renderQuoteTemplates();
      toast(t('calc.tpl.saved'), 'success');
      return true;
    }
  });
}

async function deleteQuoteTemplate() {
  const id = $('#quoteTplSelect').value;
  if (!id) return;
  const ok = await confirmModal(t('common.delete') + '?', { danger: true });
  if (!ok) return;
  templates = templates.filter(tpl => tpl.id !== id);
  saveAll();
  renderQuoteTemplates();
  toast(t('calc.tpl.deleted'), 'success');
}
/**
 * What a spool costs a JOB, which is not what it cost the shop.
 *
 * A registered shop reclaims the tax it paid on the roll, so the tax is not
 * part of what a print consumes and charging it to the job would understate
 * every margin quoted from this form. A spool with no tax recorded — which is
 * every spool bought before Khayt asked — costs what it cost.
 */
function spoolCostBasis(item) {
  const profile = (typeof KhaytTax !== 'undefined' && typeof settings !== 'undefined')
    ? KhaytTax.profileFromSettings(settings) : null;
  const reclaims = !!(profile && profile.rates && profile.rates.length);
  return (typeof KhaytSpoolEdit !== 'undefined' && KhaytSpoolEdit.netCost)
    ? KhaytSpoolEdit.netCost(item, reclaims)
    : (+item.cost || 0);
}

function populateFilamentDropdown() {
  const select = $('#filamentSelect');
  const previous = select.value;
  /* THE SPOOL'S SIZE, NOT WHAT IS LEFT OF IT.
   *
   * `item.weight` is REMAINING grams — the inventory editor labels it
   * "Remaining (g)" and every completed job decrements it (inventory.js:1871,
   * :2146). The calculator's field says "Spool weight (g)" and computes
   * `(spoolCost / spoolWeight) x grams`, so quoting off a partly-used spool
   * valued the material at whatever fraction was left:
   *
   *     full spool (1000 g)   material  9.00   <- correct
   *     250 g left            material 36.00   <- 4x
   *     50 g left             material 180.00  <- 20x
   *
   * …for the same 100 g part off the same SAR 90 kilo. The shop over-quotes,
   * and its own margin report shows a cost that never existed.
   *
   * Every other cost site already divides by the spool SIZE — inventory.js:1251,
   * inventory.js:1673 (whose comment says "dividing by the *remaining* weight
   * valued every partly-used spool at full purchase cost") and
   * lib/po-audit.js:64. This dropdown was the one feeding it the wrong number. */
  select.innerHTML = inventory.map(item => `
    <option value="${item.id}" data-cost="${spoolCostBasis(item) || ''}" data-weight="${Math.max(1, +item.spoolWeight || 1000)}" data-color="${escapeHtml(item.color || '#888888')}" data-material="${escapeHtml(item.material || '')}">
      ${escapeHtml(item.material)}${item.weight <= (item.reorderPoint ?? settings.lowStockThreshold) ? '  ⚠' : ''}
    </option>`).join('');
  if (inventory.find(i => i.id === previous)) {
    select.value = previous;
  }
  updateFilamentColorDot();
}

function updateFilamentColorDot() {
  const select = $('#filamentSelect');
  const dot    = $('#filColorDot');
  if (!select || !dot) return;
  const opt = select.options[select.selectedIndex];
  dot.style.background = opt?.dataset.color || '#888888';
}

function handleFilamentChange() {
  const select = $('#filamentSelect');
  const opt = select.options[select.selectedIndex];
  if (opt) {
    // A spool without a price empties the field: 0 there would mean free filament.
    if (opt.value) $('#spoolCost').value = opt.dataset.cost || '';
    if (opt.dataset.weight) $('#spoolWeight').value = opt.dataset.weight;
    updateGrandTotal();
  }
  updateFilamentColorDot();
  // Feature 4: Show print settings recommendation below filament select
  const item = select.value ? inventory.find(i => i.id === select.value) : null;
  let tipEl = $('#filamentPrintSettingsTip');
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = 'filamentPrintSettingsTip';
    tipEl.style.cssText = 'font-size:11.5px; color:var(--primary); margin-top:4px; padding:4px 8px; background:rgba(91,156,240,0.08); border-radius:4px; display:none;';
    select.parentNode?.insertBefore(tipEl, select.nextSibling) || select.after(tipEl);
  }
  if (item && (item.printTemp || item.bedTemp)) {
    const parts = [];
    if (item.printTemp) parts.push(`Print: ${item.printTemp}°C`);
    if (item.bedTemp)   parts.push(`Bed: ${item.bedTemp}°C`);
    if (item.maxSpeed)  parts.push(`Max: ${item.maxSpeed}mm/s`);
    tipEl.textContent = `🌡 ${escapeHtml(t('inv.print_settings'))}: ${parts.join(' / ')}`;
    tipEl.style.display = 'block';
  } else {
    tipEl.style.display = 'none';
  }

  // Feature 3: Populate spool picker if visible
  updateSpoolPicker();

  // Show/hide resin-specific fields
  updateResinFieldsVisibility();

  // Feature 5 (colour library): populate datalist for part colour field
  const colourDL = $('#partColourList');
  if (colourDL) {
    const item = $('#filamentSelect').value ? inventory.find(i => i.id === $('#filamentSelect').value) : null;
    const matKey = item ? item.material : null;
    const colours = matKey ? (settings.filamentColours?.[matKey] || []) : [];
    colourDL.innerHTML = colours.map(c => `<option value="${escapeHtml(c)}">`).join('');
  }
}

function updateSpoolPicker() {
  const sel = $('#filamentSelect');
  const spoolPicker = $('#spoolIdPicker');
  if (!spoolPicker) return;
  // Always show this specific spool plus others of same material type
  const selectedItem = sel.value ? inventory.find(i => i.id === sel.value) : null;
  if (!selectedItem) { spoolPicker.style.display = 'none'; return; }
  const sameMaterial = inventory.filter(i => i.material === selectedItem.material);
  spoolPicker.innerHTML = `<option value="">${escapeHtml(t('oe.select_spool'))}</option>` +
    sameMaterial.map(s => `<option value="${s.id}"${s.id === sel.value ? ' selected' : ''}>${escapeHtml(s.material)} — ${Math.round(s.weight)}g</option>`).join('');
  spoolPicker.style.display = sameMaterial.length > 0 ? '' : 'none';
}

function updateResinFieldsVisibility() {
  const fid = $('#filamentSelect')?.value;
  const isResin = fid ? (inventory.find(i => i.id === fid)?.materialType === 'resin') : false;
  const resinRow = $('#resinFieldsRow');
  if (resinRow) resinRow.style.display = isResin ? '' : 'none';
  renderResinProfiles();
  // Swap the printWeight label unit
  const pwUnitEl = $('#printWeightUnit');
  if (pwUnitEl && !globalThis.KhaytCalculatorView?.here?.()) pwUnitEl.textContent = isResin ? 'mL' : (t('common.grams') || 'g');
}

  /**
   * AI assist (BYO Anthropic key, opt-in): describe a job in plain language; the
   * model fills the calculator form (the calculator still computes the price).
   * Fails safe — any error leaves the manual form untouched. On first use without
   * a key, prompts to paste one (stored encrypted, like other secrets).
   */
  async function aiQuoteAssist() {
    const ai = settings.ai || {};
    if (!ai.apiKey || !window.KhaytAiPrivacy.isFeatureEnabled(ai, 'quote')) {
      openFormModal({
        title: t('calc.ai_setup_title') || 'Set up AI assist',
        saveLabel: t('common.save') || 'Save',
        bodyHtml: `
          <p style="font-size:13px;color:var(--text-muted);">${escapeHtml(t('calc.ai_byok_note') || 'Uses your own Anthropic API key. Sent only to Anthropic; stored encrypted on this device.')}</p>
          <label>${escapeHtml(t('calc.ai_key') || 'Anthropic API key')}</label>
          <input type="password" id="aiKeyInput" value="${escapeHtml(secretInputValue(ai.apiKey))}" placeholder="sk-ant-...">
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px;">
            <button type="button" class="btn small ghost" id="aiTestBtn">🔌 ${escapeHtml(t('calc.ai_test') || 'Test connection')}</button>
            <span id="aiTestResult" style="font-size:12.5px;"></span>
          </div>`,
        onMount(modal) {
          modal.querySelector('#aiTestBtn')?.addEventListener('click', async () => {
            const res = modal.querySelector('#aiTestResult');
            const typed = modal.querySelector('#aiKeyInput').value.trim();
            const key = typed || settings.ai?.apiKey || ai.apiKey || '';
            if (!key) { res.textContent = '✗ ' + (t('calc.ai_need_key') || 'Enter an API key'); res.style.color = 'var(--danger)'; return; }
            res.textContent = t('calc.ai_testing') || 'Testing…'; res.style.color = 'var(--text-muted)';
            try {
              const r = await khaytAiExtract({
                apiKey: key,
                model: (settings.ai && settings.ai.model) || 'claude-opus-5-6',
                task: 'quote',
                system: KhaytAiQuote.buildSystemContext(inventory),
                request: 'Estimate: one small 20mm PLA calibration cube.',
                schema: KhaytAiQuote.EXTRACTION_SCHEMA,
              });
              if (r && r.ok && r.draft) { res.textContent = '✓ ' + (t('calc.ai_test_ok') || 'Connection works'); res.style.color = 'var(--success)'; }
              else { res.textContent = '✗ ' + ((r && r.error) || 'failed'); res.style.color = 'var(--danger)'; }
            } catch (e) { res.textContent = '✗ ' + (e.message || e); res.style.color = 'var(--danger)'; }
          });
        },
        onSave(modal) {
          const typed = modal.querySelector('#aiKeyInput').value.trim();
          if (!typed && !ai.apiKey) { toast(t('calc.ai_need_key') || 'Enter an API key', 'error'); return false; }
          settings.ai = Object.assign({ model: 'claude-opus-5-6' }, settings.ai, { enabled: true, apiKey: secretInputSave(ai.apiKey, typed) });
          saveAll();
          toast(t('common.save') || 'Saved', 'success');
          return true;
        },
      });
      return;
    }
    openFormModal({
      title: t('calc.ai_quote') || 'AI quote',
      saveLabel: t('calc.ai_estimate') || 'Estimate',
      bodyHtml: `
        <label>${escapeHtml(t('calc.ai_describe') || 'Describe the job')}</label>
        <textarea id="aiDesc" rows="3" placeholder="${escapeHtml(t('calc.ai_desc_ph') || 'e.g. 50 keychains in blue PLA, ~15g each, by Thursday')}"></textarea>`,
      async onSave(modal) {
        const desc = modal.querySelector('#aiDesc').value.trim();
        if (!desc) { toast(t('calc.ai_need_desc') || 'Describe the job', 'error'); return false; }
        toast(t('calc.ai_thinking') || 'Estimating…', 'info');
        try {
          const transport = async (p) => {
            const r = await khaytAiExtract({ apiKey: settings.ai.apiKey, model: settings.ai.model, task: 'quote', system: p.system, request: p.request, schema: p.schema });
            if (!r || !r.ok) throw new Error((r && r.error) || 'AI error');
            return r.draft;
          };
          const client = KhaytAiQuote.createAiQuoteClient({ transport, model: settings.ai.model });
          const draft = await client.extract(desc, { materials: inventory });
          const { part, assumptions } = KhaytAiQuote.draftToPart(draft, { inventory, defaults: newJobRates() });
          // No /60 any more: `draftToPart` returns HOURS, like every other
          // part in the app. It used to hand back the model's minutes in a
          // field named `printTime`, and this line was the only thing standing
          // between that and a ninety-minute job quoted as ninety hours.
          if (part.printTime && $('#printTime')) $('#printTime').value = part.printTime.toFixed(2);
          endExample();
          if (part.printWeight && $('#printWeight')) $('#printWeight').value = part.printWeight.toFixed(1);
          if (typeof updateGrandTotal === 'function') updateGrandTotal();
          const note = assumptions.length ? '\n• ' + assumptions.join('\n• ') : '';
          toast((t('calc.ai_filled') || 'Form filled — review before sending') + note, 'success', 8000);
        } catch (e) {
          toast((t('calc.ai_failed') || 'AI estimate failed — fill manually') + ': ' + (e.message || e), 'error', 6000);
        }
        return true; // close either way; manual form remains usable (fail-safe)
      },
    });
  }

  /** AI shop assistant — ask questions grounded in the shop's own data. */
  async function openAiAssistant() {
    const ai = settings.ai || {};
    if (!ai.apiKey || !window.KhaytAiPrivacy.isFeatureEnabled(ai, 'assistant')) { toast(t('ai.assistant_need_key') || 'Enable AI assist (with your API key) in Settings first', 'error'); return; }
    if (typeof KhaytAiAssistant === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
    const ctx = KhaytAiAssistant.buildShopContext(collectStoreCollections(), { now: Date.now(), currency: (typeof currencySymbol === 'function' ? currencySymbol() : '') });
    const sugg = [
      t('ai.assistant_q1') || 'How much is outstanding?',
      t('ai.assistant_q2') || 'What is overdue or due soon?',
      t('ai.assistant_q3') || 'Which materials should I reorder?',
      t('ai.assistant_q4') || 'How does revenue compare to last month?',
    ];
    const convo = []; // [{ q, a }] — conversation memory for follow-ups
    const renderTranscript = (modal) => {
      const log = modal.querySelector('#aiChatLog');
      if (!convo.length) { log.innerHTML = `<p style="font-size:11.5px;color:var(--text-muted);margin:0;">${escapeHtml(t('ai.assistant_hint') || 'Answers come from your shop data — it won’t invent numbers.')}</p>`; return; }
      log.innerHTML = convo.map((turn) => `
        <div style="display:flex;justify-content:flex-end;margin:6px 0;"><div style="background:var(--primary);color:#fff;border-radius:12px 12px 2px 12px;padding:7px 11px;font-size:13px;max-width:85%;">${escapeHtml(turn.q)}</div></div>
        <div style="display:flex;justify-content:flex-start;margin:6px 0;"><div style="background:var(--surface-2);border:1px solid var(--border-soft);border-radius:12px 12px 12px 2px;padding:7px 11px;font-size:13.5px;max-width:85%;white-space:pre-wrap;">${escapeHtml(turn.a)}</div></div>`).join('');
      log.scrollTop = log.scrollHeight;
    };
    openFormModal({
      title: t('ai.assistant_title') || 'Ask Khayt AI',
      saveLabel: t('ai.assistant_ask') || 'Ask',
      bodyHtml: `
        <div id="aiChatLog" style="max-height:320px;overflow-y:auto;margin-bottom:10px;padding-inline-end:4px;"></div>
        <input type="text" id="aiAskQ" placeholder="${escapeHtml(t('ai.assistant_ph') || 'Ask about orders, revenue, stock…')}">
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
          ${sugg.map((s) => `<button type="button" class="btn ghost small aiSug" data-q="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('')}
        </div>`,
      onMount(modal) {
        renderTranscript(modal);
        modal.querySelectorAll('.aiSug').forEach((b) => b.addEventListener('click', () => { modal.querySelector('#aiAskQ').value = b.dataset.q; }));
        focusUnlessMoved(modal, modal.querySelector('#aiAskQ'), 40);
      },
      async onSave(modal) {
        if (modal._aiBusy) return false; // one request at a time
        const input = modal.querySelector('#aiAskQ');
        const q = input.value.trim();
        const log = modal.querySelector('#aiChatLog');
        if (!q) { toast(t('ai.assistant_need_q') || 'Type a question first.', 'error'); return false; }
        modal._aiBusy = true;
        const saveBtn = modal.querySelector('.modal-save'); if (saveBtn) saveBtn.disabled = true;
        // Optimistically show the question + a thinking placeholder.
        convo.push({ q, a: t('ai.assistant_thinking') || 'Thinking…' });
        renderTranscript(modal); input.value = '';
        const turn = convo[convo.length - 1];
        try {
          const r = await khaytAiExtract({
            apiKey: ai.apiKey, model: ai.model || 'claude-opus-5-6', task: 'assistant',
            system: KhaytAiAssistant.buildAssistantSystem({ shopName: shopField('biz') || 'Khayt', lang: settings.lang }),
            request: KhaytAiAssistant.buildAssistantRequest(ctx, q, convo.slice(0, -1)),
            schema: KhaytAiAssistant.ASSISTANT_SCHEMA,
          });
          turn.a = (r && r.ok && r.draft) ? KhaytAiAssistant.pickAnswer(r.draft) : ('✗ ' + ((r && r.error) || 'AI request failed'));
        } catch (e) { turn.a = '✗ ' + (e.message || e); }
        modal._aiBusy = false;
        if (saveBtn) saveBtn.disabled = false;
        renderTranscript(modal);
        return false; // keep open for follow-up questions
      },
    });
  }

  const api = {
    formHasPendingPart,
    formIsExample,          // inventory.js cartBefore: an untouched example is no part of the cart
    uncostedInForm,     // order-flows.js Log: a copied part with no cost (duplicateOrder)
    uncostedInCart,
    noCostText,
    syncFixedCosts,     // order-flows.js Log: drop once-cost groups with no part left (#2581)
    renderColourLines,
    renderConsumableLines,
    applyPartExtras,
    shopRateDefaults,
    seedCalcElecRate,
    saveBuildDraft,
    aiQuoteAssist,
    aiSuggestPrice,
    openAiAssistant,
    suggestedFailureRate,
    updateFailureRateHint,
    calculateLivePartCost,
    updateGrandTotal,
    // The overhead the calculator charges, so the job it saves charges the same
    // (renderer/order-flows.js logPrint).
    shopOverheadPerHour,
    clearOverheadCache,
    snapshotPartFromForm,
    addPart,
    removePart,
    editPart,
    renderBuild,
    renderExtraLines,
    renderExtraMaterials,
    renderPriceTiers,
    renderCartBanner,
    renderPrinterPresets,
    newJobPresetRow,
    followNewJobPreset,
    newJobPresetsMerged,
    toggleNewJobPreset,
    updateDeletePresetBtn,
    applyPreset, pickPreset, noteTypedRate, RATE_FIELDS,
    applyMachineToCalculator,
    saveCurrentAsPreset,
    deleteCurrentPreset,
    renderJobTemplateSelect,
    applyJobTemplate,
    saveCurrentAsJobTemplate,
    deleteCurrentJobTemplate,
    renderResinProfiles,
    applyResinProfile,
    saveCurrentAsResinProfile,
    deleteCurrentResinProfile,
    renderQuoteTemplates,
    updateDeleteTplBtn,
    loadQuoteTemplate,
    saveQuoteTemplate,
    deleteQuoteTemplate,
    populateFilamentDropdown,
    spoolCostBasis,
    updateFilamentColorDot,
    handleFilamentChange,
    updateSpoolPicker,
    updateResinFieldsVisibility,
  };

  Object.assign(global, api);
  global.KhaytBuild = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
