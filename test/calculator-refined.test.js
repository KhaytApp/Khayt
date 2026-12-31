'use strict';
/**
 * Calculator, the refined look (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 442:151, approved by Turki on Dec 25).
 * The tests follow the table of ~/Khayt-proposals/desktop-refined-look/where-is-it-now.md: every line the
 * old page had is still there, in the place the drawings give it. Drives the real renderer/build.js,
 * machines.js and calculator-view.js over the real renderer/index.html.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const MODULES = ['../lib/html-tag.js', '../renderer/format.js', '../renderer/currency.js', '../renderer/app-helpers.js', '../renderer/icons.js', '../lib/money-rounding.js',
  '../lib/pricing.js', '../lib/lan-server.js', '../lib/calculator-cost.js', '../lib/depreciation.js', '../lib/pnl-report.js', '../lib/working-week.js', '../lib/overhead-rate.js', '../lib/order-new.js', '../lib/inventory-units.js', '../lib/spool-edit.js'].filter((m) => fs.existsSync(path.join(__dirname, m)));
const FRESH = ['../renderer/calculator-view.js', '../renderer/machines.js'];
// build.js keeps the quote in progress in its own top-level lets, which every page script shares: as globals here too.
const BUILD = fs.readFileSync(path.join(__dirname, '../renderer/build.js'), 'utf8').replace(/^(?:let|const) /gm, 'var ');

const PLA = { id: 'F', material: 'PLA Black', color: '#111111', cost: 75, weight: 1000 };
const RESIN = { id: 'R', material: 'Grey Resin', materialType: 'resin', color: '#888888', cost: 120, weight: 900 };
const X1 = { id: 'M1', name: 'X1 Carbon', wattage: 200 }, K1 = { id: 'M2', name: 'K1 Max' };

function page(state = {}, { lang, open } = {}) {
  const dom = setupDom();
  const i18n = dom.loadI18n();
  if (lang) { delete require.cache[require.resolve(`../renderer/locales/${lang}.js`)]; require(`../renderer/locales/${lang}.js`); i18n.set(lang); }
  if (open) localStorage.setItem('khayt.calculator.open', JSON.stringify(open));
  for (const m of MODULES) require(m);
  const said = [];
  dom.seedState({ activeLocation: null, inventory: [PLA, RESIN], machines: [X1, K1], printers: [], templates: [], consumables: [], printLog: [], clients: [], products: [],
    ...state,
    settings: { currency: 'SAR', mode: 'business', ...state.settings } });
  Object.assign(globalThis, { activeMachines: () => globalThis.machines, toast: (m) => said.push(m), saveAll() {}, handleFilamentChange() {} });
  Element.prototype.scrollIntoView = () => {};
  globalThis.Option = window.Option;
  for (const m of FRESH) { delete require.cache[require.resolve(m)]; const got = require(m); if (m !== FRESH[0]) Object.assign(globalThis, got); }
  (0, eval)(BUILD);
  Object.assign(globalThis, state, { deleteCurrentPreset() { said.push('delete preset ' + globalThis.document.getElementById('printerPreset').value); },
    scheduleBuildDraftSave() {}, renderCartBanner() {}, updateFailureRateHint() {}, updateDeletePresetBtn() {} });
  window.KhaytCalculatorView = globalThis.KhaytCalculatorView;
  const doc = globalThis.document, $ = (s) => doc.querySelector(s);
  $('#filamentSelect').innerHTML = globalThis.inventory.map((i) => `<option value="${i.id}">${i.material}</option>`).join('');
  $('#calculator-tab').querySelectorAll('[data-i18n]').forEach((e) => { e.textContent = t(e.dataset.i18n); });
  globalThis.KhaytCalculatorView.wire();
  globalThis.renderMachineDropdown();
  const redraw = () => globalThis.updateGrandTotal();
  const set = (o) => { for (const [k, v] of Object.entries(o)) $('#' + k).value = v; redraw(); };
  const text = (e) => { e = typeof e === 'string' ? $(e) : e; return e ? e.textContent.replace(/[\u2068\u2069]/g, '').replace(/\s+/g, ' ').trim() : null; };
  set({ filamentSelect: 'F', partName: 'Arm', partQty: 1, printWeight: 120, supportWeight: 8, printTime: 4, spoolCost: 75, spoolWeight: 1000, prepTime: 0.25, postTime: 0.25,
    laborRate: 40, wearRate: 0.75, powerDraw: 150, elecRate: 0.18, failureRate: 10, margin: 150 });
  const lines = (sel) => Object.fromEntries([...doc.querySelectorAll(`${sel} > div`)].map((d) => [text(d.children[0]), text(d.children[1]).replace(/ SAR$/, '')]));
  const change = (sel, v) => { $(sel).value = v; $(sel).dispatchEvent(new window.Event('change', { bubbles: true })); };
  return { dom, doc, $, said, set, redraw, text, lines, change, group: (id) => [text(`#${id} [data-cv-hint]`), text(`#${id} [data-cv-amount]`)] };
}
function on(name, state, opts, body) {
  test(name, async () => { const p = page(state, opts); try { await body(p); } finally { p.dom.teardown(); } });
}

// The table: what the old page had → the block the drawings put it in.
const PLACES = {
  '.cv-part': ['calcTechSeg', 'modelDrop', 'stlFileInput', 'btnEstimateStl', 'btnSliceQuote', 'stlEstimateNote', 'calcPlatePick', 'calcPlateSelect', 'partPrintFile', 'partSetup', 'partLinkHint',
    'partName', 'partQty', 'filamentSelect', 'filColorDot', 'partMachineId', 'printerModel', 'printWeight', 'supportWeight', 'printTime', 'newJobsStale'],
  '#calcMore': ['calcPresetList', 'btnSavePreset', 'calcJobTplList', 'btnSaveJobTemplate', 'calcQuoteTplList', 'btnSaveTpl', 'newJobsRow', 'newJobsSwitch', 'btnAiQuote'],
  '#resinFieldsRow': ['resinProfileSelect', 'resinLayers', 'resinLayerHeight', 'resinExposure', 'resinBaseLayers', 'resinBaseExposure', 'btnComputeResinTime', 'btnSaveResinProfile', 'btnDeleteResinProfile'],
  '#calcGMaterial': ['spoolIdPicker', 'spoolCost', 'spoolWeight'],
  '#calcGLabour': ['prepTime', 'postTime', 'laborRate'],
  '#calcGPower': ['wearRate', 'powerDraw', 'elecRate', 'btnElecAuto'],
  '#calcGFailure': ['failureRate', 'failureRateHint'],
  '#calcGColours': ['partColour', 'purgeGrams', 'colourLinesList', 'extraMaterialsList', 'consumableLinesList', 'btnAddColourLine', 'btnAddExtraMaterial', 'btnAddConsumableLine'],
  '#calcGExtras': ['discountPct', 'shippingCost', 'platformFeeSelect', 'priceRoundStep', 'priceRoundMode', 'extraLinesList', 'btnAddExtraLine', 'ppPresetSelect', 'btnAddPpPreset', 'btnCalcVolume', 'priceTiersList', 'btnAddPriceTier'],
  '#calcGJob': ['calcClientRef', 'calcCurrency', 'depositAmount', 'calcRushFee', 'rushFeeChip', 'machineAssign'],
  '#calcGNotes': ['layerHeight', 'infill', 'printProfile', 'partFileRef', 'partNote'],
  '.cv-price': ['finalPrice', 'calcSums', 'calcCosts', 'buildTableBody', 'margin', 'priceOverride', 'btnAiPrice', 'clientInput', 'clientSuggestions', 'btnSaveQuote', 'btnSaveAsQuote', 'btnAddPart',
    'calcFromProductLine', 'calcClearProductPrice', 'marginWarning', 'minOrderWarning', 'discountLine', 'priceTiersStrip', 'cartFromCatalogBanner', 'calcNoCostLine', 'calcComponentsLine', 'priceComputedLine', 'priceCurrencyLine'],
};
on('every control of the old page is in the place the table gives it, once', {}, {}, ({ doc, $ }) => {
  for (const [place, ids] of Object.entries(PLACES)) for (const id of ids) {
    assert.equal(doc.querySelectorAll('#' + id).length, 1, id);
    assert.ok($(place).contains($('#' + id)), `${id} in ${place}`);
  }
  // A control put into the hidden corner would pass the lines above: only the lists' state holders live there.
  for (const h of doc.querySelectorAll('#calculator-tab div[hidden]')) for (const e of h.querySelectorAll('input, button, select')) {
    if (['printerPreset', 'jobTemplateSelect', 'quoteTplSelect'].includes(e.id)) continue;
    assert.ok(/^(calcFileRow|calcLibraryRow|calcSetupField|calcOtherPrinter|calcSpoolField|calcJobPrinter|volumePricingDetails|calcParts)$/.test(h.id), `${e.id} is hidden in ${h.id || 'a nameless box'}`);
  }
  for (const f of doc.querySelectorAll('#calculator-tab :is(input:not([type=file]):not([type=checkbox]), select)')) if (!f.closest('div[hidden]:not([id])') && f.id && !/Lines|Tiers/.test(f.id)) {
    assert.ok(doc.querySelector(`#calculator-tab label[for="${f.id}"]`) || f.getAttribute('aria-label'), `${f.id} has no name`);
  }
});

on('the groups say what is in them and what it costs; the price card adds up to the price', {}, {}, ({ group, lines, text }) => {
  assert.deepEqual(group('calcGMaterial'), ['128 g at 75.00 for 1,000 g', '9.60 SAR']);
  assert.deepEqual(group('calcGLabour'), ['Preparation and finishing, 0.5 hrs', '20.00 SAR']);
  assert.deepEqual(group('calcGPower'), ['Wear 3.00, electricity 0.11', '3.11 SAR']);
  assert.deepEqual(group('calcGFailure'), ['10%', '3.27 SAR']);
  assert.deepEqual(group('calcGColours'), ['None', '0.00 SAR']);
  assert.deepEqual(group('calcGExtras'), ['None', '0.00 SAR']);
  // The drawing's own figures.
  assert.equal(text('#finalPrice'), '89.95');
  assert.deepEqual(lines('#calcSums'), { Cost: '35.98', Profit: '53.97', Margin: '60%' });
  assert.deepEqual(lines('#calcCosts'), { Material: '9.60', Labor: '20.00', 'Printer and power': '3.11', 'Failure buffer': '3.27' });
});

on('several: the group counts the whole quantity and says so', {}, {}, ({ set, group, lines }) => {
  set({ partQty: 4 });
  assert.deepEqual(group('calcGMaterial'), ['4 × 128 g at 75.00 for 1,000 g', '38.40 SAR']);
  assert.deepEqual(group('calcGLabour'), ['Preparation and finishing, 1.25 hrs', '50.00 SAR']);
  assert.equal(lines('#calcCosts').Material, '38.40');
});

on('what has no line of its own is still in the cost: shipping', {}, {}, ({ set, group, lines }) => {
  set({ shippingCost: 15, discountPct: 10 });
  assert.equal(lines('#calcCosts')['Other costs'], '15.00');
  assert.match(group('calcGExtras')[0], /^Discount 10%, Shipping cost$/);
  const s = lines('#calcSums');
  assert.equal(+s.Cost, 50.98, 'and Cost has it');
});

const part = (name, qty, more) => ({ id: name, name, qty, material: 'PLA Black', filamentId: 'F', printWeight: 100, supportWeight: 0, spoolCost: 100, spoolWeight: 1000, printTime: 2, wearRate: 0,
  powerDraw: 0, elecRate: 0, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0, baseCost: 10, ...more });

on('parts of the job stand above the price, the one in the form last; the cost lines are for all of them', { currentBuild: [part('Lid', 2, { machineId: 'M1', partNote: 'sand it' }), part('Clip', 1)] }, {}, ({ doc, text, lines, $, group }) => {
  const rows = [...doc.querySelectorAll('#buildTableBody > li')].map((r) => text(r));
  assert.deepEqual(rows, ['Lid × 2 PLA Black, 2 hrs, X1 Carbon sand it', 'Clip PLA Black, 2 hrs', 'ArmIn the form now, counted in the price']);
  assert.equal($('#calcParts').hidden, false);
  assert.equal($('#calcAllParts').hidden, false, '"All parts" says why Material is not the one on the left');
  assert.equal(lines('#calcCosts').Material, '39.60', '2 × 10 + 10 + 9.60');
  assert.equal(group('calcGMaterial')[1], '9.60 SAR');
  assert.deepEqual([...doc.querySelectorAll('#buildTableBody button')].map((b) => [b.dataset.act, b.dataset.idx]), [['edit-part', '0'], ['remove-part', '0'], ['edit-part', '1'], ['remove-part', '1']]);
});

on('an empty form beside added parts costs nothing yet: no amounts on the left', { currentBuild: [part('Lid', 1)] }, {}, ({ set, group, text }) => {
  set({ printWeight: '', supportWeight: '', printTime: '' });
  for (const g of ['calcGMaterial', 'calcGLabour', 'calcGPower', 'calcGFailure', 'calcGColours']) assert.deepEqual(group(g), ['', ''], g);
  assert.notEqual(group('calcGExtras')[1], '', 'shipping and discount are the job\'s');
  assert.equal(text('#calcPartsLabel'), 'Parts in this job (1)');
  assert.doesNotMatch(text('#buildTableBody'), /In the form/);
});

// Money (Dev Hub, Dec 25): the price must not move when the part goes from the form into the job.
for (const [what, extra] of [['a printer', { partMachineId: 'M1' }], ['no printer', { partMachineId: '' }], ['resin', { filamentSelect: 'R', spoolCost: 120, supportWeight: 6 }], ['no margin', { margin: 0 }]]) {
  for (const partQty of [1, 2, 7]) {
    for (const mode of ['', 'after others', 'packaging', 'overhead', 'volume price', 'more colours']) {
      on(`${partQty} with ${what}${mode ? ', ' + mode : ''}: the same price in the form and once added`, { currentBuild: mode === 'after others' ? [part('Lid', 1), part('Clip', 3)] : [],
        settings: mode === 'packaging' ? { defaultPackagingCost: 5 } : mode === 'overhead' ? { fixedCosts: [{ name: 'Rent', amount: 900 }], overheadPerHour: { enabled: true, monthlyHours: 100 } } : {} }, {}, ({ set, text, lines, redraw }) => {
        set({ partQty, prepTime: 0.4, postTime: 0.1, laborRate: 90, ...extra });
        if (mode === 'volume price') globalThis.currentPriceTiers = [{ minQty: 1, pricePerUnit: 33 }];
        if (mode === 'more colours') globalThis.currentPurgeGrams = 15;
        redraw();
        const before = [text('#finalPrice'), lines('#calcSums'), lines('#calcCosts')], was = globalThis.currentBuild.length;
        assert.ok(parseFloat(before[0]) > 0);
        if (mode === 'overhead') assert.ok(parseFloat(before[2]['Overhead']) > 0, JSON.stringify(before[2]));
        globalThis.addPart(); redraw();
        assert.equal(globalThis.currentBuild.length, was + 1);
        assert.deepEqual([text('#finalPrice'), lines('#calcSums'), lines('#calcCosts')], before);
      });
    }
  }
}

const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
on('the language changes with Resin chosen, and with filament: every name and unit follows, both ways', {}, {}, ({ set, text, doc }) => {
  const nameOf = (k) => globalThis.KhaytCalculatorView.split(globalThis.t(k)).name;
  for (const l of LANGS.slice(1)) { delete require.cache[require.resolve(`../renderer/locales/${l}.js`)]; require(`../renderer/locales/${l}.js`); }
  const look = (l, resin) => {
    globalThis.i18n.set(l);
    globalThis.updateResinFieldsVisibility();   // as initialRender and a new filament do, after the drawing
    const u = resin ? { ar: 'مل' }[l] || 'mL' : globalThis.t('common.grams');
    assert.deepEqual(['#calcFilamentLabel', '#calcWeightLabel', '#calcSupportLabel', '#calcSpoolLabel'].map(text),
      resin ? [globalThis.t('queue.filter_resin'), globalThis.t('calc.print_volume'), globalThis.t('calc.support_volume'), nameOf('inv.spool_size_ml')]
        : ['calc.part.filament', 'calc.print_weight', 'calc.support_weight', 'calc.part.spool_wt'].map((k) => globalThis.t(k)), l);
    for (const id of ['printWeight', 'supportWeight', 'spoolWeight']) assert.equal(text(doc.getElementById(id).nextElementSibling), u, `${l} ${id}`);
    // Number and unit stay together, whatever the sentence around them runs like.
    const small = doc.querySelector('#calcGMaterial [data-cv-hint]').textContent;
    assert.ok(small.includes(`\u2068128 ${u}\u2069`) && small.includes(`\u20681,000 ${u}\u2069`), `${l}: ${small}`);
  };
  for (const id of ['R', 'F']) {
    set({ filamentSelect: id });
    for (const l of [...LANGS, ...LANGS.slice().reverse()]) look(l, id === 'R');
  }
});

on('one part: no list, no "All parts"', {}, {}, ({ $ }) => {
  assert.equal($('#calcParts').hidden, true);
  assert.equal($('#calcAllParts').hidden, true);
});

on('Printer on the part is the job\'s printer; two printers leave the choice in Job details', {}, {}, ({ $, change, redraw }) => {
  change('#partMachineId', 'M1');
  assert.equal($('#machineAssign').value, 'M1');
  assert.equal($('#calcJobPrinter').hidden, true);
  globalThis.currentBuild.push(part('Lid', 1, { machineId: 'M2' }));
  redraw();
  assert.equal($('#calcJobPrinter').hidden, false);
  assert.equal($('#machineAssign').value, 'M1', 'the choice made stays');
  $('#machineAssign').value = 'M2'; redraw();
  assert.equal($('#machineAssign').value, 'M2', 'and a new one is not taken back');
  // A product's parts name no printer: the one chosen in the form is the job's.
  globalThis.currentBuild = [part('Lid', 1), part('Clip', 1)];
  $('#printWeight').value = ''; $('#printTime').value = '';
  change('#partMachineId', 'M1');
  assert.deepEqual([$('#machineAssign').value, $('#calcJobPrinter').hidden], ['M1', true]);
});

on('"Another printer…" asks for its name and is never a printer of the shop', {}, {}, ({ $, change }) => {
  assert.equal($('#partMachineId').options[$('#partMachineId').options.length - 1].textContent, 'Another printer…');
  assert.equal($('#machineAssign').querySelector('[value="__other"]'), null);
  change('#partMachineId', '__other');
  assert.equal($('#partMachineId').value, '', 'nothing a part could be saved with');
  assert.equal($('#calcOtherPrinter').hidden, false);
  change('#partMachineId', 'M1');
  assert.equal($('#calcOtherPrinter').hidden, true);
});

on('Resin: the switch takes the first resin, mL and volume instead of weight; without one it says so', {}, {}, ({ $, said, text, doc }) => {
  $('#filamentSelect').addEventListener('change', () => globalThis.updateGrandTotal());
  $('[data-calc-tech="resin"]').click();
  assert.equal($('#filamentSelect').value, 'R');
  assert.equal($('[data-calc-tech="resin"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual([text('#calcFilamentLabel'), text('#calcWeightLabel'), text('#calcSupportLabel')], ['Resin', 'Print volume', 'Support volume']);
  assert.ok([...doc.querySelectorAll('#calculator-tab .cv-material-unit')].every((e) => e.textContent === 'mL'));
  $('[data-calc-tech="fdm"]').click();
  assert.deepEqual([$('#filamentSelect').value, text('#calcWeightLabel')], ['F', 'Print weight']);
  globalThis.inventory = [PLA];
  $('[data-calc-tech="resin"]').click();
  assert.equal($('#filamentSelect').value, 'F', 'nothing changes');
  assert.match(said.at(-1), /^There is no resin in Inventory yet/);
});

on('a chosen file takes the drop zone\'s place; what it can do depends on its kind', {}, {}, ({ $, text }) => {
  const V = globalThis.KhaytCalculatorView;
  const shown = () => [$('#calcDropRow').hidden, $('#calcFileRow').hidden, $('#btnEstimateStl').hidden, $('#btnSliceQuote').hidden];
  V.file({ name: 'arm <b>.3MF', size: 5033165 });
  assert.deepEqual(shown(), [true, false, false, false]);
  assert.ok($('#calcFileRow').contains($('#btnCalcLibrary')), 'the library is still one click away');
  assert.deepEqual([text('#calcFileName'), text('#calcFileSize')], ['arm <b>.3MF', '4.8 MB']);
  V.file({ name: 'arm.STEP', size: 10 });
  assert.deepEqual(shown(), [true, false, true, false], 'only a slicer reads STEP');
  V.file({ name: 'arm.gcode', size: 10 });
  assert.deepEqual(shown(), [true, false, true, true], 'G-code says its own figures');
  $('#btnCalcFileClear').click();
  assert.deepEqual(shown().slice(0, 2), [false, true]);
  assert.ok($('#calcDropRow').contains($('#btnCalcLibrary')));
  assert.equal(V.theFile(), null);
  assert.equal($('#printWeight').value, '120', 'the figures stay');
});

on('another file in its place brings its own name; the first one\'s figures and guessed model go, what a person typed stays', {}, {}, ({ $, doc }) => {
  const V = globalThis.KhaytCalculatorView, F = (name) => ({ name, size: 10 });
  const form = () => ['partFileRef', 'printWeight', 'printTime', 'partPrintFile'].map((id) => $('#' + id).value);
  const type = (id, v) => { $('#' + id).value = v; $('#' + id).dispatchEvent(new window.Event('input', { bubbles: true })); };
  // As wire-events.js fills it: the input event first, then said to be Khayt's.
  const fill = (g, h) => { type('printWeight', g); type('printTime', h); V.wroteForm({ printWeight: g, printTime: h }); };
  const clear = () => doc.dispatchEvent(new window.CustomEvent('khayt:calc-file-cleared'));
  const fresh = () => { doc.dispatchEvent(new window.CustomEvent('khayt:calc-part-added')); for (const id of ['partFileRef', 'printWeight', 'printTime', 'partPrintFile']) $('#' + id).value = ''; };
  $('#partPrintFile').innerHTML = '<option value=""></option><option value="PF1">Lid</option>';
  $('#partFileRef').value = '';
  V.file(F('first.stl')); assert.deepEqual(form().slice(0, 3), ['first.stl', '120', '4'], 'figures no file brought stay');
  fresh();
  V.file(F('lid_v1.3mf')); fill('42', '3');
  $('#partPrintFile').value = 'PF1'; V.wroteForm({ partPrintFile: 'PF1' });
  clear(); V.file(F('lid_v2.3mf'));
  assert.deepEqual(form(), ['lid_v2.3mf', '', '', '']);
  fill('50', '4'); clear(); V.file(F('lid.STEP'));
  assert.deepEqual(form(), ['lid.STEP', '', '', ''], 'nothing in a STEP says these');
  fill('51', '5'); type('printWeight', '55'); type('partFileRef', 'Lid for Ahmed'); $('#partPrintFile').value = 'PF1';
  clear(); V.file(F('other.stl'));
  assert.deepEqual(form(), ['Lid for Ahmed', '55', '', 'PF1'], 'typed or chosen by a person');
  fresh(); type('partFileRef', 'mine.stl'); V.file(F('x.stl')); assert.equal(form()[0], 'mine.stl');
  // The same file estimated again changes nothing.
  fresh(); const one = F('one.stl'); V.file(one); fill('9', '1'); V.file(one); assert.deepEqual(form().slice(0, 3), ['one.stl', '9', '1']);
  // A saved part opened again: its file's name and figures are those of the file that goes.
  fresh(); $('#btnAddPart').dataset.editing = '1'; Object.assign($('#partFileRef'), { value: 'lid_v1.3mf' }); $('#printWeight').value = '42'; $('#printTime').value = '3'; type('printTime', '7');
  V.file(F('lid.step')); assert.deepEqual(form().slice(0, 3), ['lid.step', '', '7']);
  delete $('#btnAddPart').dataset.editing;
});

on('the "⋯" lists: choosing uses it, deleting asks for that one and leaves the chosen one chosen', {}, {}, async ({ $, doc, said }) => {
  $('#printerPreset').innerHTML = '<option value=""></option><option value="A">Workshop</option><option value="B">Garage &amp; co</option>';
  const used = []; $('#printerPreset').addEventListener('change', (e) => used.push(e.target.value));
  $('#calcMore').open = true; $('#calcMore').dispatchEvent(new window.Event('toggle'));
  assert.deepEqual([...doc.querySelectorAll('#calcPresetList [data-cv-use]')].map((b) => b.textContent.trim()), ['Workshop', 'Garage & co']);
  $('#calcPresetList [data-cv-use="A"]').click();
  assert.deepEqual(used, ['A']);
  $('#calcPresetList [data-cv-del="B"]').click();
  await new Promise((r) => setTimeout(r));
  assert.equal(said.at(-1), 'delete preset B');
  assert.equal($('#printerPreset').value, 'A');
  assert.match(doc.querySelector('#calcJobTplList').textContent, /Nothing saved yet/);
});

on('groups left open are open again on this computer; Volume pricing opens once for a quote that has tiers', { currentPriceTiers: [{ id: 'T', minQty: 5, pricePerUnit: 9 }] }, { open: ['calcGLabour'] }, ({ $, redraw }) => {
  assert.equal($('#calcGLabour').open, true);
  assert.equal($('#calcGMaterial').open, false);
  assert.equal($('#volumePricingDetails').hidden, false);
  $('#btnCalcVolume').click(); redraw();
  assert.equal($('#volumePricingDetails').hidden, true, 'and stays closed when closed');
});

on('a name and a unit: the name above the field, the unit in it, in every script', {}, {}, () => {
  const { split } = globalThis.KhaytCalculatorView;
  assert.deepEqual(split('Exposure (s/layer)'), { name: 'Exposure', unit: 's/layer' });
  assert.deepEqual(split('露光時間（秒/レイヤー）'), { name: '露光時間', unit: '秒/レイヤー' });
  assert.deepEqual(split('+ Add fee'), { name: 'Add fee', unit: '' });
  for (const l of fs.readdirSync(path.join(__dirname, '../renderer/locales'))) {
    const s = fs.readFileSync(path.join(__dirname, '../renderer/locales', l), 'utf8');
    for (const k of ['calc.layer_height', 'calc.resin.layer_height', 'calc.resin.exposure', 'calc.purge', 'calc.infill']) {
      const said = new RegExp(`"${k.replace(/\./g, '\\.')}":\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(s);
      if (said) assert.ok(split(JSON.parse(said[1])).unit, `${l} ${k}: ${said[1]}`);
    }
  }
});

on('Arabic: the words of the drawing', {}, { lang: 'ar' }, ({ lines, group, text }) => {
  assert.deepEqual(Object.keys(lines('#calcSums')), ['التكلفة', 'الربح', 'الهامش']);
  assert.equal(group('calcGColours')[0], 'لا يوجد');
  assert.equal(text('#calcGPower .iv-fold-title'), 'الطابعة والكهرباء');
});
