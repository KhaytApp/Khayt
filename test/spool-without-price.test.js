'use strict';
/**
 * A spool the book has no price for wrote a filament price of 0 on the part, which reads as free filament:
 * nothing was named, and the job sold without its material (Dev Hub, Dec 24). Now it writes none.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
for (const m of ['tax', 'spool-edit', 'pricing', 'calculator-cost', 'order-money', 'print-rates', 'part-from-print-file']) require(`../lib/${m}.js`);
const PR = globalThis.KhaytPrintRates;
const V = require('./fixtures/spool-price-vectors.json');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('what a spool writes on a part, and which spools have no price, by the shared vectors', () => {
  for (const c of V.spools) assert.deepEqual(PR.spoolPrice(c.spool, c.settings), c.want, c.why);
  for (const c of V.parts) assert.deepEqual(PR.unpricedSpools(c.parts, { inventory: V.inventory, settings: {} }), c.want, c.why);
});

const opened = [];
after(() => { for (const w of opened) w.close(); });
const INV = [
  { id: 'P', material: 'PLA priced', cost: 100, spoolWeight: 1000, weight: 900 },
  { id: 'N', material: 'PLA unpriced', cost: 0, spoolWeight: 1000, weight: 900 },
];
function sheet(job, mode = 'business') {
  const dom = new JSDOM('<!doctype html><div id="modalMount"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  w.eval(`var settings = { currency: "SAR", mode: "${mode}" }, printLog = ${JSON.stringify(job ? [job] : [])}, clients = [], inventory = ${JSON.stringify(INV)}, machines = [], products = [], expenses = [], consumables = [];`);
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.i18n = { current: 'en', t: w.t };
  w.shownMaterial = require('../lib/invoice-document.js').shownMaterial;
  w.escapeHtml = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) };
  w.toast = () => {}; w.localeTag = () => 'en-US'; w.saved = 0; w.saveAll = () => { w.saved++; };
  let n = 0; w.uid = (p) => `${p}-${n++}`; w.localName = (x) => (x && x.name) || '';
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  const libs = (read('renderer/index.html').match(/src="\.\.\/lib\/[^"]+\.js"/g) || []).map((m) => m.slice(8, -1));
  for (const f of libs) { try { w.eval(read(f.replace('../', ''))); } catch (e) { /* a lib this sheet never reaches */ } }
  for (const f of ['renderer/format.js', 'renderer/currency.js', 'renderer/shell.js', 'renderer/job-sheet.js']) w.eval(read(f));
  w.toast = (m) => { w.toasts = (w.toasts || []).concat(String(m)); };
  w.openJobSheet(job ? job.id : null);
  const q = (k) => w.document.querySelector(`[data-js="${k}"]`);
  const set = (k, v) => { q(k).value = String(v); q(k).dispatchEvent(new w.Event('input', { bubbles: true })); };
  return { w, q, set, refused: () => w.document.querySelector('.js-refused'), save: () => w.document.querySelector('#modalMount [data-act="save"]') };
}
const addPart = (s, spool) => { s.set('pName', 'Lamp'); s.q('pFil').value = spool; s.set('pGrams', 50); s.set('pHours', 3); s.q('pAdd').click(); };

test('a new job from a spool without a price waits, names the part and the spool, and a typed price takes it', () => {
  const s = sheet();
  addPart(s, 'N');
  assert.equal(s.save().disabled, true);
  assert.equal(s.refused().textContent, 'calc.spool_no_price {"spools":"PLA unpriced","parts":"Lamp"}');
  s.set('price', 0);
  assert.equal(s.save().disabled, false, 'a typed 0 is a price');
  const p = sheet();
  addPart(p, 'P');
  assert.equal(p.save().disabled, false);
});

test('a job\'s part moved to such a spool does not keep the old spool\'s price, nor drop out of the total', () => {
  const part = { id: 'A', name: 'Lamp', qty: 1, filamentId: 'P', material: 'PLA priced', spoolCost: 100, spoolWeight: 1000, printWeight: 50, printTime: 3, unitCost: 40, baseCost: 40 };
  const s = sheet({ id: 'J', project: 'Lamp', status: 'pending', price: 52, marginPct: 30, parts: [part] });
  s.w.document.querySelector('[data-js-edit="0"]').click();
  s.q('pFil').value = 'N';
  s.q('pAdd').click();
  assert.match(s.refused().textContent, /^calc\.spool_no_price /);
  assert.equal(s.save().disabled, true);
  assert.equal(s.w.eval('printLog[0].price'), 52);
  s.set('price', 80);
  assert.equal(s.save().disabled, false);
  s.save().click();
  return new Promise((r) => setTimeout(r, 20)).then(() => {
    const o = s.w.eval('JSON.parse(JSON.stringify(printLog[0]))');
    assert.equal(o.price, 80);
    assert.deepEqual([o.parts[0].filamentId, o.parts[0].spoolCost, o.parts[0].baseCost], ['N', null, null]);
  });
});

test('a part with a weight and no spool chosen is named too, beside one whose spool has no price', () => {
  const s = sheet();
  addPart(s, '');
  assert.equal(s.save().disabled, true);
  assert.equal(s.refused().textContent, 'js.no_spool_price {"parts":"Lamp"}');
  addPart(s, 'N');
  assert.match(s.refused().textContent, /^calc\.spool_no_price .* js\.no_spool_price /);
  s.set('price', 30);
  assert.equal(s.save().disabled, false);
  for (const l of ['en', 'ar', 'fr', 'de', 'es', 'ja', 'zh', 'tr', 'pt-BR']) assert.match(read(`renderer/locales/${l}.js`), /"js\.no_spool_price": "[^"]*\{parts\}/, l);
});

test('a hobbyist, who sells nothing, is not stopped', () => {
  const s = sheet(null, 'enthusiast');
  addPart(s, 'N');
  assert.equal(s.save().disabled, false);
});

test('the calculator, the product editor, the planner and a web request ask the same rule', () => {
  const src = (f) => read(`renderer/${f}.js`);
  assert.match(src('build'), /data-cost="\$\{spoolCostBasis\(item\) \|\| ''\}"/);
  assert.match(src('build'), /\$\('#spoolCost'\)\.value = opt\.dataset\.cost \|\| '';/);
  assert.match(src('inventory'), /if \(f === 'filamentId'\) \{ delete draft\.parts\[pi\]\.spoolCost;/);
  const save = src('inventory').indexOf('if (unknown && !(existing');
  assert.ok(save > 0 && save < src('inventory').indexOf('window.hubAPI.saveProductImage(draft.id'), 'before anything is written');
  assert.match(src('color-planner'), /unpricedSpools\(\[part\]/);
  assert.match(src('integrations'), /withoutMaterialPrice\(\[part\]\)\.length\) return part;/);
  for (const l of ['en', 'ar', 'fr', 'de', 'es', 'ja', 'zh', 'tr', 'pt-BR']) assert.match(src(`locales/${l}`), /"calc\.spool_no_price": "(?=[^"]*\{spools\})(?=[^"]*\{parts\})/, l);
});

/** The calculator's own functions over a small form. */
test('the calculator: a spool without a price names the part; a typed 0 does not; a priced one after it is costed', () => {
  const vm = require('node:vm');
  const b = read('renderer/build.js');
  const slice = (n) => { const at = b.indexOf(`\nfunction ${n}(`); assert.ok(at > 0, n); return b.slice(at + 1, b.indexOf('\n}\n', at) + 3); };
  const els = {};
  const box = { $: (s) => (els[s] = els[s] || { value: '', dataset: {} }), t: (k, v) => k + JSON.stringify(v), num: (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d),
    clampPositive: (v) => Math.max(0, parseFloat(v) || 0), currentPriceTiers: [], currentColourLines: [], currentBuild: [], inventory: INV, settings: { mode: 'business' },
    KhaytPricing: globalThis.KhaytPricing, KhaytPrintRates: PR, KhaytPartFromPrintFile: globalThis.KhaytPartFromPrintFile, KhaytTiers: { showsBusiness: (m) => m !== 'enthusiast' }, calculateLivePartCost: () => 20 };
  vm.runInNewContext(['uncostedInForm', 'filamentPriceBlank', 'unknownFilamentInForm', 'noCostText', 'uncostedInCart', 'formHasPendingPart'].map(slice).join('\n') + '\nthis.names = uncostedInCart; this.why = noCostText;', box);
  box.$('#partName').value = 'Lamp'; box.$('#printWeight').value = '50'; box.$('#filamentSelect').value = 'N';
  assert.deepEqual([...box.names()], ['Lamp']);
  assert.equal(box.why(['Lamp']), 'calc.spool_no_price{"spools":"PLA unpriced","parts":"Lamp"}');
  box.$('#spoolCost').value = '0';
  assert.deepEqual([...box.names()], []);
  box.$('#spoolCost').value = '100'; box.$('#filamentSelect').value = 'P';
  assert.deepEqual([...box.names()], []);
  box.currentColourLines = [{ filamentId: 'N', grams: 12 }];
  assert.deepEqual([...box.names()], ['Lamp'], 'a second colour from such a spool');
  box.settings.mode = 'enthusiast';
  assert.deepEqual([...box.names()], []);
});
