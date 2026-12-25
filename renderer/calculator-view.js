/**
 * Calculator, the refined look (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 442:151, approved by Turki on Dec 25):
 * the part, its groups folded with their amount beside them, and the price always in view.
 *
 * Only Khayt's own page has it (index.html, `#calcSums`); Bed Ready keeps its own markup. No price is
 * worked out here: renderer/build.js updateGrandTotal hands over the figures it charges (`draw`), so the
 * lines beside the price and the price can't disagree. The left side is the part in the form, the price
 * card is the whole job: with several parts it says "All parts" above the cost lines.
 */
(function (global) {
  const { html, rawHtml } = global.KhaytHtml || require('../lib/html-tag.js');
  const el = (id) => document.getElementById(id);
  const val = (id) => { const e = el(id); return e ? String(e.value).trim() : ''; };
  const n = (x) => (Number.isFinite(+x) ? +x : 0);
  const OPEN_KEY = 'khayt.calculator.open';
  const GROUPS = ['calcGMaterial', 'calcGLabour', 'calcGPower', 'calcGFailure', 'calcGColours', 'calcGExtras', 'calcGJob', 'calcGNotes'];
  /** Less than this is nothing on a screen that writes two places. */
  const CENT = 0.005;

  // vouched: icons.js draws the shared line icon
  const icon = (name, size) => rawHtml(global.KhaytIcons ? global.KhaytIcons.icon(name, size) : '');
  const here = () => typeof document !== 'undefined' && !!el('calcSums');
  const num = (x) => String(Math.round(n(x) * 100) / 100);
  const money = (x) => html`<b dir="ltr">${fmtMoney(Math.abs(x) < CENT ? 0 : x)}</b> <small>${currencySymbol()}</small>`;
  const iso = (s) => `\u2068${s}\u2069`;

  const spool = () => { const id = val('filamentSelect'); return id ? inventory.find((i) => i.id === id) : null; };
  const isResin = () => { const s = spool(); return !!(s && s.materialType === 'resin'); };

  /** "Layer height (mm)" is a name and a unit: the name above the field, the unit inside it. */
  function split(text) {
    const m = /^\s*(?:\+\s*)?(.*?)\s*(?:[(（]([^()（）]*)[)）])?\s*$/.exec(String(text || ''));
    return { name: m ? m[1] : text, unit: (m && m[2]) || '' };
  }
  /** Resin's unit as Inventory writes it: "Volume (mL)". */
  const unit = () => (isResin() ? split(t('inv.volume_ml')).unit : t('common.grams'));
  /** These follow the material, so i18n.js leaves them alone (no data-i18n): it wrote the filament's words over resin's. */
  function labels() {
    document.querySelectorAll('#calculator-tab [data-cv-label]').forEach((e) => {
      const s = split(t(e.dataset.cvLabel));
      e.textContent = s.name;
      const small = s.unit && e.nextElementSibling && e.nextElementSibling.querySelector('small');
      if (small) small.textContent = s.unit;
    });
    const resin = isResin();
    el('calcFilamentLabel').textContent = t(resin ? 'queue.filter_resin' : 'calc.part.filament');
    el('calcWeightLabel').textContent = t(resin ? 'calc.print_volume' : 'calc.print_weight');
    el('calcSupportLabel').textContent = t(resin ? 'calc.support_volume' : 'calc.support_weight');
    el('calcSpoolLabel').textContent = resin ? split(t('inv.spool_size_ml')).name : t('calc.part.spool_wt');
    document.querySelectorAll('#calculator-tab .cv-material-unit').forEach((e) => { e.textContent = unit(); });
    document.querySelectorAll('#calcTechSeg [data-calc-tech]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.calcTech === 'resin') === resin)));
  }

  /* ---- the groups: what is in them, and what they cost ---- */
  function group(id, hint, amount, counted = true) {
    const box = el(id);
    box.querySelector('[data-cv-hint]').textContent = counted ? hint : '';
    const a = box.querySelector('[data-cv-amount]');
    if (a) a.innerHTML = counted ? html`${money(amount)}` : '';
  }
  const list = (bits) => bits.filter(Boolean).map(iso).join(', ');

  /** `f`: what updateGrandTotal charges for (build.js). Amounts here are for the part in the form, all of them. */
  function groups(f) {
    // With parts in the job and an empty form, what the part's own groups would cost is in no price: they say nothing then.
    const counted = f.pending || !currentBuild.length;
    const q = f.qty, times = q > 1 ? `${fmtCount(q)} × ` : '';
    // What the plain part costs, without its extra colours, materials and consumables: the rest is that group's.
    const bare = f.bareBd;
    const packaging = f.packaging || 0;
    const grams = n(f.bare.printWeight) + n(f.bare.supportWeight);
    const priced = val('spoolCost') !== '';
    group('calcGMaterial', !priced ? '' : t('calc.h_material', {
      amount: iso(`${times}${fmtCount(Math.round(grams * 10) / 10)} ${unit()}`), price: iso(fmtMoney(n(val('spoolCost')))),
      size: iso(`${fmtCount(Math.max(1, n(val('spoolWeight'))))} ${unit()}`) })
      + (packaging >= CENT ? ', ' + t('calc.h_packaging', { amount: iso(fmtMoney(packaging)) }) : ''), bare.material * q, counted);
    // The hours it charges: preparation is once for the line on some parts, on each piece on others.
    const rate = n(val('laborRate')), hrs = rate > 0 ? f.bd.labor * q / rate : (n(val('prepTime')) + n(val('postTime'))) * q;
    group('calcGLabour', t('calc.h_labour', { hours: iso(`${num(hrs)} ${t('common.hours')}`) }), f.bd.labor * q, counted);
    const hours = n(f.bare.printTime), wear = hours * n(f.bare.wearRate);
    group('calcGPower', t('calc.h_power', { wear: iso(fmtMoney(wear * q)), power: iso(fmtMoney(Math.max(0, f.bd.machine - wear) * q)) }), f.bd.machine * q, counted);
    group('calcGFailure', `${num(val('failureRate'))}%`, f.bd.buffer * q, counted);

    const names = f.extraNames.concat(n(f.purge) > 0 ? `${split(t('calc.purge')).name} ${iso(`${num(f.purge)} ${unit()}`)}` : '');
    group('calcGColours', list([val('partColour')].concat(names)) || t('calc.h_none'), (f.bd.material - bare.material) * q, counted);

    const x = f.quote, extra = n(x.extras) + n(x.shipping) - n(x.discountAmount);
    group('calcGExtras', list([
      f.discountPct > 0 ? `${t('calc.quote.discount')} ${num(f.discountPct)}%` : '',
      n(x.shipping) > 0 ? t('oe.shipping') : '', ...f.extraLabels,
      x.priceSource === 'rounded' ? `${t('pe.round_to')} ${val('priceRoundStep')}` : '',
      f.tiers ? t('calc.volume_pricing') : '']) || t('calc.h_none'), extra);
    group('calcGJob', list([val('calcClientRef'), val('calcCurrency'),
      n(val('depositAmount')) > 0 ? `${t('pay.deposit_label')} ${fmtMoney(n(val('depositAmount')))}` : '',
      el('calcRushFee').checked ? t('calc.rush_fee_label') : '']) || t('calc.h_job'));
    group('calcGNotes', list([n(val('layerHeight')) > 0 ? `${val('layerHeight')} mm` : '', val('infill') ? `${val('infill')}%` : '',
      val('printProfile'), val('partFileRef'), val('partNote')]) || t('calc.optional'));
    const layers = Math.round(n(val('resinLayers'))), mm = val('resinLayerHeight') || '0.05';
    el('resinFieldsRow').querySelector('[data-cv-hint]').textContent = layers > 0
      ? t('calc.h_resin', { n: iso(fmtCount(layers)), mm: iso(mm) }) : '';
  }

  /* ---- the price card ---- */
  const line = (label, v) => html`<div><dt>${label}</dt><dd>${v}</dd></div>`;
  function sums(f) {
    const unknown = f.noCost;
    const cost = f.cost, profit = f.finalPrice - cost;
    const dash = html`<b>—</b>`;
    el('calcSums').innerHTML = html`
      ${line(t('pe.cost'), unknown ? dash : money(cost))}
      ${line(t('calc.profit'), unknown ? dash : money(profit))}
      ${line(t('an.margin'), unknown || !(f.finalPrice > 0) ? dash : html`<b dir="ltr">${Math.round(profit / f.finalPrice * 100)}%</b>`)}`;
    const a = { ...f.all };
    if (f.pending) for (const k of ['material', 'machine', 'labor', 'buffer']) a[k] += f.bd[k] * f.qty;
    const known = a.material + a.machine + a.labor + a.buffer + f.overhead;
    // Components, a product's once-costs, shipping and marketplace fees: in the cost, in none of the lines above.
    const other = cost - known;
    el('calcCosts').innerHTML = html`
      ${line(t('calc.bd.material'), money(a.material))}
      ${line(t('calc.bd.labor'), money(a.labor))}
      ${line(t('calc.g_power'), money(a.machine))}
      ${line(t('calc.labor.failure'), money(a.buffer))}
      ${f.overhead >= CENT ? line(t('calc.bd.overhead'), money(f.overhead)) : ''}
      ${other >= CENT ? line(t('calc.other_costs'), money(other)) : ''}`;
    el('calcAllParts').hidden = !currentBuild.length;
  }

  /* ---- the parts of the job ---- */
  function partRow(p, i) {
    const machine = p.machineId ? machines.find((m) => m.id === p.machineId) : null;
    const tier = KhaytPricing.activePriceTier(p.priceTiers || [], Math.max(1, +p.qty || 1));
    const agreed = p.agreedPrice !== undefined && p.agreedPrice !== null && p.agreedPrice !== '' && Number.isFinite(+p.agreedPrice);
    const meta = [shownMaterial(p.material), n(p.printTime) > 0 ? `${num(p.printTime)} ${t('common.hours')}` : '', machine && machine.name];
    const more = [p.colour, ...(p.extraMaterials || []).filter((m) => m.material).map((m) => `+ ${m.material}${m.weight ? ` ${num(m.weight)} ${t('common.grams')}` : ''}`),
      p.layerHeight ? `${p.layerHeight} mm` : '', p.infill ? `${p.infill}%` : '', p.profile, p.fileRef, p.partNote,
      tier ? t('calc.tier_applied', { n: tier.minQty }) : '', agreed ? `${t('ce.pl_autofill')} · ${fmtMoney(+p.agreedPrice)}` : ''].filter(Boolean);
    const name = p.name || t('calc.part.name_ph');
    return html`<li><div class="cv-part-text"><strong><bdi>${name}</bdi>${p.qty > 1 ? html` <span dir="ltr">× ${fmtCount(p.qty)}</span>` : ''}</strong>
        <small>${meta.filter(Boolean).map(iso).join(', ')}</small>
        ${more.length ? html`<small title="${more.join(', ')}" class="cv-more">${more.map(iso).join(', ')}</small>` : ''}</div>
      <button type="button" class="iv-more" data-act="edit-part" data-idx="${i}" title="${t('calc.cart.edit')}" aria-label="${t('calc.cart.edit')}: ${name}">${icon('pencil', 15)}</button>
      <button type="button" class="iv-more" data-act="remove-part" data-idx="${i}" title="${t('pe.remove_part')}" aria-label="${t('pe.remove_part')}: ${name}">${icon('cross', 15)}</button></li>`;
  }
  function parts(pending) {
    el('calcParts').hidden = !currentBuild.length;
    // How many: a long list scrolls, and only this says that there is more below.
    el('calcPartsLabel').textContent = `${t('calc.parts_in_job')} (${fmtCount(currentBuild.length + (pending ? 1 : 0))})`;
    el('buildTableBody').innerHTML = html`${currentBuild.map(partRow)}
      ${currentBuild.length && pending ? html`<li class="is-form"><div class="cv-part-text"><strong><bdi>${val('partName') || t('calc.part.name_ph')}</bdi>${n(val('partQty')) > 1 ? html` <span dir="ltr">× ${fmtCount(n(val('partQty')))}</span>` : ''}</strong><small>${t('calc.in_form')}</small></div></li>` : ''}`;
  }

  /**
   * The job's printer follows "Printer" on its parts. Parts on different printers leave the choice open:
   * then, and only then, the job's own list is there (Job details).
   */
  function jobPrinter(pending) {
    const at = currentBuild.map((p) => p.machineId).filter(Boolean);
    // Parts that name none (a product's) go to the printer chosen in the form.
    if (pending || !at.length) at.push(val('partMachineId'));
    const several = new Set(at.filter(Boolean)).size > 1;
    el('calcJobPrinter').hidden = !several;
    const pick = el('machineAssign');
    if (!several) pick.value = at.find(Boolean) || ''; else if (!pick.value) pick.value = at.find(Boolean) || '';
  }

  /* ---- the "⋯" menu: the lists of what was saved ---- */
  const LISTS = [
    { host: 'calcPresetList', select: 'printerPreset', del: () => deleteCurrentPreset(), after: () => updateDeletePresetBtn() },
    { host: 'calcJobTplList', select: 'jobTemplateSelect', del: () => deleteCurrentJobTemplate(), after: () => {} },
    { host: 'calcQuoteTplList', select: 'quoteTplSelect', del: () => deleteQuoteTemplate(), after: () => {}, load: () => loadQuoteTemplate() },
  ];
  function lists() {
    for (const l of LISTS) {
      const pick = el(l.select), saved = [...pick.options].filter((o) => o.value);
      el(l.host).innerHTML = html`${saved.length ? saved.map((o) => html`<div class="cv-saved">
        <button type="button" data-cv-use="${o.value}">${o.textContent}${!l.load && pick.value === o.value ? icon('check', 14) : ''}</button>
        <button type="button" class="cv-del" data-cv-del="${o.value}" title="${t('common.delete')}" aria-label="${t('common.delete')}: ${o.textContent}">${icon('trash', 14)}</button></div>`)
        : html`<p>${t('calc.m_none')}</p>`}`;
    }
  }
  async function onList(e, l) {
    const b = e.target.closest('[data-cv-use],[data-cv-del]');
    if (!b) return;
    const pick = el(l.select);
    if (b.dataset.cvUse) {
      pick.value = b.dataset.cvUse;
      if (l.load) await l.load(); else pick.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    // The code deletes the one chosen; the one in use stays chosen when it is another, or the answer was no.
    const was = pick.value;
    pick.value = b.dataset.cvDel;
    await l.del();
    if ([...pick.options].some((o) => o.value === was)) pick.value = was;
    l.after();
  }

  /* ---- the file ---- */
  let chosen = null;
  const extOf = (name) => (String(name).split('.').pop() || '').toLowerCase();
  const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  /* What Khayt wrote into the form from a file or a model, and what a person typed: field → value. A value that is no
   * longer in its field (another part was opened) counts for nothing. */
  const wrote = new Map(), typed = new Map();
  const isFile = (name) => /\.(gcode|gco|3mf|stl|obj|step|stp)$/i.test(name);
  function wroteForm(values) { for (const [id, v] of Object.entries(values)) { wrote.set(id, v); typed.delete(id); } }
  /** Another file: the name, weight, time and model of the one before go; what a person typed stays. */
  function newFile(f) {
    const ref = el('partFileRef'), edited = !!el('btnAddPart').dataset.editing && isFile(ref.value);
    const byHand = (id) => typed.has(id) && typed.get(id) === val(id), ours = (id) => wrote.has(id) && wrote.get(id) === val(id);
    for (const id of ['printWeight', 'printTime']) if (ours(id) || (edited && !byHand(id))) el(id).value = '';
    if (!ref.value || ours('partFileRef') || (isFile(ref.value) && !byHand('partFileRef'))) { ref.value = f.name; wroteForm({ partFileRef: f.name }); }
    const model = el('partPrintFile');
    if (model.value && ours('partPrintFile')) {   // the model was only a guess from the file before
      if (currentConsumableLines.length && wrote.get('consumables') === JSON.stringify(currentConsumableLines)) { currentConsumableLines = []; renderConsumableLines(); }
      wrote.delete('partPrintFile'); model.value = ''; model.dispatchEvent(new Event('change', { bubbles: true }));
    }
    updateGrandTotal();
  }
  /** The file the figures come from: its row takes the place of the drop zone until it is removed. */
  function file(f) {
    if (!here()) return;
    if (f && f !== chosen) newFile(f);
    chosen = f || null;
    el('calcDropRow').hidden = !!chosen;
    el('calcFileRow').hidden = !chosen;
    // A part can have both: the file its figures come from, and the library model it is.
    el(chosen ? 'calcFileRow' : 'calcDropRow').appendChild(el('btnCalcLibrary'));
    if (!chosen) return;
    el('calcFileName').textContent = chosen.name;
    el('calcFileSize').textContent = size(chosen.size || 0);
    const ext = extOf(chosen.name), gcode = ext === 'gcode' || ext === 'gco', step = ext === 'step' || ext === 'stp';
    el('btnEstimateStl').hidden = gcode || step;   // G-code says its own figures; nothing but a slicer reads STEP
    el('btnSliceQuote').hidden = gcode;
  }
  const theFile = () => chosen;

  let shown = { tiers: false, linked: false };

  /** The whole screen. `f` comes from build.js updateGrandTotal. */
  function draw(f) {
    if (!here()) return;
    labels();
    groups(f);
    sums(f);
    parts(f.pending);
    jobPrinter(f.pending);
    el('priceRoundMode').hidden = !(n(val('priceRoundStep')) > 0);
    // A quote that brings tiers or a library model shows them once; after that the person opens and closes it.
    const tiers = currentPriceTiers.length > 0;
    if (tiers && !shown.tiers) volume(true);
    el('calcSpoolField').hidden = el('spoolIdPicker').style.display === 'none' || el('spoolIdPicker').options.length < 3;
    const linked = !!val('partPrintFile');
    if (linked && !shown.linked) library(true);
    shown = { tiers, linked };
    el('calcSetupField').hidden = !linked;
    if (el('calcMore').open) lists();
  }

  /** "Another printer…" ends the printers' list: a printer that isn't in Machines, by its name. */
  const OTHER = '__other';
  function printers() {
    if (!here()) return;
    const pick = el('partMachineId');
    if (![...pick.options].some((o) => o.value === OTHER)) pick.add(new Option(t('calc.other_printer'), OTHER));
  }
  function onPrinter() {
    const pick = el('partMachineId'), other = pick.value === OTHER;
    if (other) pick.value = '';   // no part is on a printer called that
    el('calcOtherPrinter').hidden = !other;
    if (other) { el('printerModel').focus(); el('printerModel').select(); }
    // Its name, power and wear, as "Assign to printer" filled them.
    if (pick.value && typeof applyMachineToCalculator === 'function') applyMachineToCalculator(pick.value); else updateGrandTotal();
  }

  function toggle(row, button, open) { el(row).hidden = !open; el(button).setAttribute('aria-expanded', String(open)); }
  const volume = (open) => toggle('volumePricingDetails', 'btnCalcVolume', open);
  const library = (open) => toggle('calcLibraryRow', 'btnCalcLibrary', open);

  function onTech(e) {
    const b = e.target.closest('[data-calc-tech]');
    if (!b) return;
    const resin = b.dataset.calcTech === 'resin', pick = el('filamentSelect');
    if (resin === isResin()) return;
    const first = [...pick.options].find((o) => { const i = inventory.find((x) => x.id === o.value); return i && (i.materialType === 'resin') === resin; });
    if (!first) { toast(t(resin ? 'calc.no_resin' : 'calc.no_filament'), 'info', 6000); return; }
    pick.value = first.value;
    pick.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** Which groups this computer left open. */
  function remembered() { try { return JSON.parse(global.localStorage.getItem(OPEN_KEY)) || []; } catch (_) { return []; } }

  /** Before wire-events.js binds the printers' own listeners, so "Another printer…" never reaches them. */
  function wire() {
    if (!here()) return;
    const open = remembered();
    for (const id of GROUPS) {
      el(id).open = open.includes(id);
      el(id).addEventListener('toggle', () => {
        try { global.localStorage.setItem(OPEN_KEY, JSON.stringify(GROUPS.filter((k) => el(k).open))); } catch (_) { /* this computer only */ }
      });
    }
    document.addEventListener('languagechange', () => updateGrandTotal());
    el('calcTechSeg').addEventListener('click', onTech);
    el('partMachineId').addEventListener('change', onPrinter);
    el('btnCalcVolume').addEventListener('click', () => volume(el('volumePricingDetails').hidden));
    el('btnCalcLibrary').addEventListener('click', () => { library(el('calcLibraryRow').hidden); if (!el('calcLibraryRow').hidden) el('partPrintFile').focus(); });
    el('btnCalcFileClear').addEventListener('click', () => { document.dispatchEvent(new CustomEvent('khayt:calc-file-cleared')); el('modelDrop').focus(); });
    for (const ev of ['khayt:calc-file-cleared', 'khayt:calc-part-added']) document.addEventListener(ev, () => file(null));
    document.addEventListener('khayt:calc-part-added', () => { wrote.clear(); typed.clear(); });
    el('partPrintFile').addEventListener('change', (e) => { if (e.isTrusted) wrote.delete('partPrintFile'); });   // a person's choice now
    for (const id of ['partFileRef', 'printWeight', 'printTime']) el(id).addEventListener('input', () => typed.set(id, val(id)));
    document.addEventListener('khayt:calc-part-added', () => { volume(false); library(false); });
    el('calcMore').addEventListener('toggle', (e) => { if (e.target === el('calcMore') && el('calcMore').open) { el('calcMore').querySelectorAll('.cv-sub').forEach((d) => { d.open = false; }); lists(); } });
    for (const l of LISTS) el(l.host).addEventListener('click', (e) => onList(e, l));
  }

  const api = { here, draw, wire, printers, file, theFile, wroteForm, split };
  global.KhaytCalculatorView = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
