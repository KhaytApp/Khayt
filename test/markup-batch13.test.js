'use strict';
/**
 * Markup batch 13: renderer/converter.js draws through html`` (lib/html-tag.js).
 *
 * Every value the 3MF converter shows comes from a file someone sent the shop (printer model,
 * filament names, plate names) or from the slicer catalogue, so each is drawn here from hostile
 * synthetic values: the sheet must show them as written and never as markup. The pieces the
 * conversion had to rebuild by hand are pinned one by one: the Full Spectrum and ColorMix
 * recipes (a swatch is markup, the ' + ' between them text), the target list (a local named
 * `html` shadowed the tag), the filament options (two pieces added together), and the swap
 * plan (its values were escaped twice).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/no-installed-slicer');
const { setupDom } = require('./helpers/dom.js');

const root = path.join(__dirname, '..');
const H = '<b>&"\'x</b>';
const dom = setupDom();
dom.loadI18n();
const g = globalThis;
for (const f of fs.readdirSync(path.join(root, 'lib'))) { if (f.endsWith('.js')) { try { require(path.join(root, 'lib', f)); } catch (_) { /* not every lib file loads here */ } } }
for (const f of ['renderer/format.js', 'renderer/util.js', 'renderer/app-helpers.js']) { try { require(path.join(root, f)); } catch (_) { /* optional */ } }
const mf = require('../lib/mf-convert');
const { buildMultiPlate3mf } = require('./helpers/multi-plate-3mf');

const analysisOf = (patch) => {
  const a = JSON.parse(JSON.stringify(mf.analyze(buildMultiPlate3mf())));
  a.meta.printerModel = 'Model' + H;
  for (let k = 4; k < 7; k++) a.filaments.push({ index: k, color: ['#00AA00', '#AA00AA', '#FFAA00'][k - 4], type: 'PLA' });
  a.filaments[0].color = '#FFF" onmouseover="x';
  a.platePalettes.forEach((p) => { p.name = 'Plate' + H; });
  return Object.assign(a, patch || {});
};
dom.seedState({
  settings: {
    currency: 'SAR',
    customPrinters: [{ id: 'cp1', name: 'Custom' + H, bed: { x: 200, y: 200 }, maxColors: 4, flavour: 'generic', nozzle: 0.4 }],
    convPresets: [],
  },
  inventory: [{ id: 'I1', material: 'Mat' + H, color: '#FFFFFF', weight: 500 }],
});
g.saveAll = () => {};
g.toast = () => {};
g.mountMeshViewer = () => ({ setBed() {}, setPlate() {}, hasLiveColor: () => false, palette: () => null, recolor() {}, toggleSpin: () => true, toggleWire: () => true, reset() {}, setView() {} });
const sheets = [];
const mountErrors = [];
g.openFormModal = (o) => {
  const d = document.createElement('div'); d.className = 'overlay'; d.innerHTML = String(o.bodyHtml); document.body.appendChild(d);
  sheets.push(d);
  try { if (o.onMount) o.onMount(d); } catch (e) { mountErrors.push(e.message); }
  return d;
};
const ok = (x) => async () => Object.assign({ ok: true }, x);
const HUB = {
  mfAnalyze: async () => analysisOf(),
  mfPlates: async () => ({ ok: false }),
  convertMesh: async () => ({ ok: false }),
  orcaFilaments: ok({ available: true, filaments: [{ name: 'Orca' + H, type: 'PLA' }], processes: [{ name: 'Proc' + H, layer: 0.2 }], defaultProcess: null }),
  fsPlan: ok({ available: true, heads: [{ hex: '#FFFFFF' }, { hex: '#000000' }, { hex: '#FF0000' }, { hex: '#0000FF' }],
    mixes: [{ srcHex: '#00AA00', ids: [1, 2], weights: [60, 40], deltaE: 3 }] }),
  prusaPlan: ok({ available: true, colours: ['#FFFFFF', '#000000'], toolsUsed: [1, 2], types: ['PLA' + H, 'PETG'], srcColours: ['#FFFFFF', '#777777'],
    map: [0, 2], tools: 2, blends: [{ hex: '#777777', components: [{ tool: 1, ratio: 0.5 }, { tool: 2, ratio: 0.5 }] }], warnings: ['Warn' + H] }),
  mfBands: ok({ available: true, banded: true, manualSwaps: 1, colorCount: 3, customGcodeXml: '<x/>', instructions: [{ z: 1.2, toolhead: 1, toColour: '#123456', toSlot: 2 }] }),
};
g.hubAPI = g.window.hubAPI = new Proxy(HUB, { get: (t, k) => t[k] || (async () => ({ ok: false })) });
for (const k of Object.keys(g)) { if (/^Khayt/.test(k) && !(k in g.window)) g.window[k] = g[k]; }
const C = require('../renderer/converter.js');
const P = g.KhaytPrinterProfiles;
const settle = (n) => new Promise((r) => { let i = 0; const f = () => (++i >= (n || 8) ? r() : setTimeout(f, 0)); f(); });

/** No markup from a value, and no markup shown as text (a piece escaped twice, or as a string). */
function clean(el, what) {
  assert.equal(el.querySelector('[onmouseover]'), null, what + ': an attribute broke out');
  assert.ok(![...el.querySelectorAll('b')].some((b) => b.textContent === '&"\'x'), what + ': a value drew a <b>');
  for (const bad of ['&amp;', '&lt;', '&quot;', '<span', '<option', '<div', '<optgroup']) assert.ok(!el.textContent.includes(bad), what + ': shows ' + bad + ' as text');
}
async function sheetAt(targetId, analysis) {
  sheets.length = 0; mountErrors.length = 0;
  document.querySelectorAll('.overlay').forEach((o) => o.remove());
  if (analysis) HUB.mfAnalyze = async () => analysis; else HUB.mfAnalyze = async () => analysisOf();
  await C.openConverter({ path: '/p/f.3mf', name: 'File' + H + '.3mf' });
  await settle();
  const el = sheets[0];
  const sel = el.querySelector('#convTarget');
  if (targetId && sel.value !== targetId) { sel.value = targetId; sel.dispatchEvent(new window.Event('change')); await settle(); }
  return el;
}
const tick = async (el, id) => { const cb = el.querySelector('#' + id); assert.ok(cb, id + ' is offered'); cb.checked = true; cb.dispatchEvent(new window.Event('change')); await settle(); };

test('the convert sheet shows a hostile file as written: name, printer, plates, colours, stock (batch 13)', async () => {
  const el = await sheetAt('snapmaker-u1');
  clean(el, 'sheet');
  assert.deepEqual(mountErrors, []);
  assert.ok(el.querySelector('.conv-src-name').textContent.includes('File' + H + '.3mf'));
  assert.ok(el.textContent.includes('Model' + H) && el.textContent.includes('Plate' + H) && el.textContent.includes('Mat' + H));
  assert.ok(el.querySelectorAll('.conv-remap-row .cs-swatch').length >= 7, 'a swatch per colour, as markup');
  assert.ok(el.querySelector('.conv-stats .conv-stat'), 'the stats are drawn');
});

test('the target list is option groups, never text: a local `html` no longer shadows the tag (batch 13)', async () => {
  const el = await sheetAt();
  const sel = el.querySelector('#convTarget');
  assert.ok(sel.querySelectorAll('optgroup').length >= 3, 'groups as elements');
  assert.ok(sel.querySelectorAll('option').length > 10);
  assert.ok([...sel.options].some((o) => o.value === P.GENERIC.id), 'Generic is offered');
  clean(sel, 'targets');
});

test('Full Spectrum: each mix is swatches and heads, " + " between them, as markup (batch 13)', async () => {
  const el = await sheetAt('snapmaker-u1');
  await tick(el, 'convFsOn');
  const mix = [...el.querySelectorAll('.conv-fs-mix')].find((m) => m.textContent.includes('60%'));
  assert.ok(mix, 'the mix is drawn');
  clean(mix, 'mix');
  assert.equal(mix.querySelectorAll('.cs-swatch').length, 3, 'the source and both heads as swatches');
  assert.match(mix.textContent, /60% #FFFFFF \(head 1\) \+ 40% #000000 \(head 2\)/);
});

test('the filament picker lists options as elements, Generic first, a hostile preset as written (batch 13)', async () => {
  const el = await sheetAt('snapmaker-u1');
  const s = el.querySelector('.conv-fil-sel');
  assert.ok(s, 'the picker is drawn');
  assert.equal(s.options[0].value, '', 'Generic (auto) first');
  assert.ok([...s.options].some((o) => o.value === 'Orca' + H && o.textContent === 'Orca' + H));
  assert.ok(s.querySelector('optgroup'), 'grouped by material');
  clean(el.querySelector('#convFilamentWrap'), 'filaments');
});

test('a PrusaSlicer project: tools, a ColorMix blend made of swatches, the warnings, as written (batch 13)', async () => {
  // The PrusaSlicer project path ships behind prusaProjectReady; on for this test only.
  const was = P.prusaProjectReady;
  P.prusaProjectReady = true;
  try {
  const target = P.listProfiles().find((p) => P.isPrusaProjectTarget('bambu', p) && p.prusaColorMix)
    || P.listProfiles().find((p) => P.isPrusaProjectTarget('bambu', p));
  assert.ok(target, 'a PrusaSlicer project target');
  const el = await sheetAt(target.id);
  const wrap = el.querySelector('#convPrusaWrap');
  await settle();
  assert.ok(wrap.querySelector('.conv-fs-plan'), 'the plan is drawn');
  clean(wrap, 'prusa');
  const blend = [...wrap.querySelectorAll('.conv-fs-mix')].find((m) => m.textContent.includes('50%'));
  assert.ok(blend, 'the blend row');
  assert.equal(blend.querySelectorAll('.cs-swatch').length, 4, 'source, blend and both tools as swatches');
  assert.match(blend.textContent, /50% Tool 1 \+ 50% Tool 2|50% .*1 \+ 50% .*2/);
  assert.ok(wrap.textContent.includes('Warn' + H) && wrap.textContent.includes('PLA' + H));
  } finally { P.prusaProjectReady = was; }
});

test('no stats box with nothing to say, and no approximate mark beside no colours (batch 13)', async () => {
  const bare = analysisOf({ meta: {}, bounds: null });
  const el = await sheetAt(null, bare);
  assert.equal(el.querySelector('.conv-stats'), null, 'an empty list of chips draws no box');
  HUB.mfAnalyze = async () => ({ ok: false, error: 'Bad' + H });
  HUB.mfPlates = ok({ plates: [{ index: 1, name: 'A' + H, objectCount: 1, colors: [], colorsApprox: true, splittable: true },
    { index: 2, name: 'B', objectCount: 1, colors: ['#123456'], colorsApprox: true, splittable: false }] });
  sheets.length = 0;
  try {
    await C.openConverter({ path: '/p/bad.3mf', name: 'Bad.3mf' });
    await settle();
    const pick = sheets[0];
    clean(pick, 'plate picker');
    const cards = pick.querySelectorAll('.conv-pp-card');
    assert.equal(cards.length, 2);
    assert.equal(cards[0].querySelector('.conv-pp-approx'), null, 'no colours, no ≈');
    assert.ok(cards[1].querySelector('.conv-pp-approx'), 'colours read from settings: ≈');
    assert.ok(pick.textContent.includes('Bad' + H) && pick.textContent.includes('A' + H));
  } finally { HUB.mfPlates = async () => ({ ok: false }); }
});

test('the colour-swap plan shows its values once escaped, never twice (batch 13)', async () => {
  C.renderConverter();
  assert.ok(document.getElementById('convSwapBtn'), 'the tab offers the swap plan');
  HUB.mfPick = ok({ path: '/p/s.3mf', name: 'S.3mf' });
  HUB.mfBands = ok({ available: true, banded: false, reason: 'Reason' + H });
  sheets.length = 0;
  document.getElementById('convSwapBtn').click();
  await settle(12);
  const el = sheets[sheets.length - 1];
  assert.ok(el, 'the plan opened');
  clean(el, 'swap plan');
  assert.ok(el.textContent.includes('Reason' + H), 'the reason as written');
  HUB.mfBands = ok({ available: true, banded: true, colorCount: 2, customGcodeXml: '<x/>', instructions: [{ z: 1.25, toolhead: 1, toColour: '#123456', toSlot: 2 }] });
  sheets.length = 0;
  document.getElementById('convSwapBtn').click();
  await settle(12);
  const plan = sheets[sheets.length - 1];
  clean(plan, 'swap steps');
  assert.ok(plan.textContent.includes('1.25 mm') && plan.textContent.includes('Swap to #123456'));
});

test('repo-wide: html`` is never used where a local `html` that is not the tag shadows it (batch 13)', () => {
  // converter.js targetOptions built its list in `let html = ''` and then called html`…` on it: a TypeError.
  const acorn = require('acorn'), walk = require('acorn-walk');
  const scan = (src) => {
    const ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true, allowHashBang: true });
    const isFn = (n) => /Function/.test(n.type);
    const isTagInit = (init) => {
      if (!init) return false;
      const txt = src.slice(init.start, init.end);
      return /KhaytHtml|html-tag/.test(txt) || (init.type === 'MemberExpression' && /\bhtml\b/.test(txt));
    };
    const shadows = new Set();
    walk.ancestor(ast, {
      VariableDeclarator(n, anc) {
        if (n.id.type !== 'Identifier' || n.id.name !== 'html' || isTagInit(n.init)) return;
        shadows.add([...anc].reverse().find((a) => isFn(a) || a.type === 'Program'));
      },
    });
    const found = [];
    walk.ancestor(ast, {
      TaggedTemplateExpression(n, anc) {
        if (n.tag.type === 'Identifier' && n.tag.name === 'html' && anc.some((a) => shadows.has(a))) found.push(n.loc.start.line);
      },
    });
    return found;
  };
  // It finds the shape that broke converter.js.
  assert.deepEqual(scan("function f(o) { let html = ''; html += html`<b>${o}</b>`; return html; }"), [1]);
  assert.deepEqual(scan("const { html } = global.KhaytHtml; function f(o) { return html`<b>${o}</b>`; }"), []);
  const files = [];
  (function list(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'locales') list(p); } else if (e.name.endsWith('.js')) files.push(p); } })(path.join(root, 'renderer'));
  const bad = [];
  for (const f of files) for (const l of scan(fs.readFileSync(f, 'utf8'))) bad.push(path.relative(root, f) + ':' + l);
  assert.deepEqual(bad, []);
});

test('converter.js vouches only for the two icon sets (batch 13)', () => {
  const src = fs.readFileSync(path.join(root, 'renderer/converter.js'), 'utf8');
  const raws = src.match(/rawHtml\([^)]*\)/g) || [];
  assert.deepEqual(raws, ['rawHtml(window.BedReadyIcons.get(name, size || 15)', 'rawHtml(svg)']);
  assert.ok(!/escapeHtml\(/.test(src), 'nothing escaped by hand inside the tag');
});
