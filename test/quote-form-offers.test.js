/**
 * khayt-cloud #237 points 6 and 7: the quote sheet publishes `offers` — the materials the shop picked
 * for its quote form ("Materials on your quote form", Figma 160:151 frame F) — and the import level
 * the publishing app works at. Dev Hub (Dec 3): a material is priced at the DEAREST per kg of its
 * chosen colours in stock, net of a reclaimed tax; the range covers the rest.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const QS = require('../lib/quote-sheet.js');

const ROOT = path.join(__dirname, '..');
const store = (offers, extra) => Object.assign({
  settings: { currency: 'SAR', lanApi: { intakeQuote: { enabled: true, filamentId: 'PLA-W', presetId: 'P1', offers } } },
  printers: [{ id: 'P1', wearRate: 1 }],
  inventory: [
    { id: 'PETG-R', material: 'PETG', colourVariant: 'Red', color: '#c8283c', cost: 92, spoolWeight: 1000, weight: 800 },
    { id: 'PETG-K', material: 'PETG', colourVariant: 'Black', color: '#1a1a1a', cost: 80, spoolWeight: 1000, weight: 500 },
    { id: 'PETG-B', material: 'PETG', colourVariant: 'Blue', color: '#2b5fb8', cost: 150, spoolWeight: 1000, weight: 0 },
    { id: 'PLA-W', material: 'PLA', colourVariant: 'White', color: '#f4f4f4', cost: 60, spoolWeight: 1000, weight: 900 },
    { id: 'NYL', material: 'Nylon CF', color: '#2f6b3a', cost: 260, spoolWeight: 1000, weight: 300 },
  ],
}, extra || {});

test('offers: a colour only while in stock; priced at the dearest per kg of the chosen colours in stock; costs only on the sheet', () => {
  const offers = QS.offersFrom(store([{ material: 'PETG', colors: ['Red', 'Black', 'Blue'] }]));
  assert.equal(offers.length, 1);
  const o = offers[0];
  assert.equal(o.name, 'PETG');
  assert.deepEqual(o.colors.map((c) => c.name), ['Red', 'Black'], 'Blue has no filament left: not offered');
  assert.equal(o.spoolCost, 92, 'the dearest of Red (92) and Black (80); Blue, out of stock, does not set it');
  assert.equal(o.spoolWeight, 1000);
  assert.deepEqual(o.colors[0], { name: 'Red', hex: '#C8283C' });
});

test('offers: a material with none of its chosen colours in stock is left out; at most eight; a colour with no name is named from its hex by the caller', () => {
  assert.deepEqual(QS.offersFrom(store([{ material: 'PETG', colors: ['Blue'] }])), []);
  const named = QS.offersFrom(store([{ material: 'Nylon CF', colors: ['Green'] }]), { colourName: () => 'Green' });
  assert.deepEqual(named[0].colors, [{ name: 'Green', hex: '#2F6B3A' }]);
  const noName = QS.offersFrom(store([{ material: 'Nylon CF', colors: ['#2f6b3a'] }]));
  assert.equal(noName[0].colors[0].name, '#2f6b3a', 'no namer given: the hex, as the spool has nothing else');
  const many = Array.from({ length: 12 }, (_, i) => ({ id: 'X' + i, material: 'M' + i, colourVariant: 'C', cost: 10, spoolWeight: 1000, weight: 10 }));
  const s = store(many.map((m) => ({ material: m.material, colors: ['C'] })), {});
  s.inventory = many;
  assert.equal(QS.offersFrom(s).length, 8);
});

test('the sheet carries offers when chosen, and claims an import level ONLY when the caller gives one (the Mac builds from this file too)', () => {
  const s = store([{ material: 'PETG', colors: ['Red'] }]);
  const mac = QS.build(s, { now: new Date('2026-12-03T10:00:00Z') });
  assert.equal(mac.intakeFileLevel, undefined, 'no level given: none claimed');
  assert.equal(mac.offers.length, 1);
  const desk = QS.build(s, { now: new Date('2026-12-03T10:00:00Z'), intakeFileLevel: QS.INTAKE_FILE_LEVEL });
  assert.equal(desk.intakeFileLevel, 4);
  assert.equal(QS.build(s, { intakeFileLevel: 9 }).intakeFileLevel, undefined, 'only 1–4');
  const none = QS.build(store(undefined), {});
  assert.equal(none.offers, undefined, 'no materials chosen: the sheet is as before');
  const pub = fs.readFileSync(path.join(ROOT, 'lib/main/quote-sheet-publish.js'), 'utf8');
  assert.match(pub, /intakeFileLevel: QuoteSheet\.INTAKE_FILE_LEVEL/, 'the desktop publishes level 4');
});

test('the picker: groups Inventory by material, and saves the ticked colours of at most eight materials', () => {
  const box = { console, Date, JSON, Math, Object, Array, String, Number, Boolean, Set, Map, Intl };
  box.globalThis = box; box.window = box;
  box.document = { addEventListener() {}, getElementById: () => null };
  box.t = (k, p) => k + (p ? JSON.stringify(p) : '');
  box.escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const s = store([{ material: 'PETG', colors: ['Red'] }]);
  box.settings = s.settings;
  box.inventory = s.inventory;
  box.KhaytQuoteSheet = QS;
  vm.createContext(box);
  // html`…` first, as index.html loads it (#128).
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'lib/html-tag.js'), 'utf8'), box);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/quote-form-materials.js'), 'utf8'), box);
  const M = box.KhaytQuoteFormMaterials;
  assert.deepEqual(M.materials().map((g) => g.material), ['Nylon CF', 'PETG', 'PLA']);
  assert.deepEqual(JSON.parse(JSON.stringify(M.toSetting())), [{ material: 'PETG', colors: ['Red'] }], 'the saved choice, as saved');
  const h = M.html();
  assert.match(h, /qfm\.count\{&quot;n&quot;:1,&quot;max&quot;:8\}/, 'escaped, as everything drawn');
  assert.match(h, /data-c="Blue"[^>]*disabled/, 'an out-of-stock colour cannot be ticked');
  assert.doesNotMatch(h, /<script/i);
});

test('Dismiss on a several-file request: a confirm naming every file, then level 4; one file stays at 3', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/integrations.js'), 'utf8');
  const d = src.slice(src.indexOf("querySelectorAll('[data-intake-dismiss]')"), src.indexOf("querySelectorAll('[data-intake-dismiss]')") + 2200);
  assert.match(d, /listed\.length > 1[\s\S]*confirmModal\(t\('intake\.dismiss_files_q'[\s\S]*dismissIntake\(btn\.dataset\.intakeDismiss, c, false, 4\)/);
  assert.match(d, /else \{[\s\S]*dismissIntake\(btn\.dataset\.intakeDismiss, c\);/);
  const en = fs.readFileSync(path.join(ROOT, 'renderer/locales/en.js'), 'utf8');
  assert.match(en, /"intake\.dismiss_files_q": "Dismiss this request\? This also deletes the customer's \{n\} model files from Khayt Cloud:\\n\{names\}"/);
});
