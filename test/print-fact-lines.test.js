'use strict';
/**
 * "How it prints" on the desktop (parity item 6; Figma 190:151): lib/print-fact-lines.js says the
 * Mac's PrintFactLines lines, the worker reads a 3MF's own settings, and the Edit print file
 * dialog shows them.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../lib/print-fact-lines');
const J = require('../lib/mf-jobs');
const { writeZip } = require('../lib/zip-write');
const os = require('node:os');

const w = (k) => '<' + k + '>';
const counting = (n, k) => (n === 1 ? '<' + k + '_one>' : n + ' <' + k + '>');
const show = (facts) => L.lines(facts, w, counting).map((l) => `${l.label}=${l.value}${l.dim ? ' (dim)' : ''}`);

test('the Mac\'s lines, in its order, its dimming and its words', () => {
  assert.deepEqual(show({ printer: 'Snapmaker U1', layerHeight: 0.2, nozzle: 0.4, nozzleVaries: false, materials: ['PLA', 'PETG'],
    infill: '15%', infillVaries: false, support: true, supportStyle: 'tree(auto)', objects: 4 }), [
    '<conv.src_printer>=Snapmaker U1', '<calc.layer_height>=0.2', '<conv.cp_nozzle>=0.4', '<plib.material>=PLA · PETG',
    '<plib.facts_infill>=15%', '<doc.supports>=tree(auto)', '<plib.facts_on_plate>=4 <plib.facts_objects> (dim)']);
  assert.deepEqual(show({ printer: null, layerHeight: 0.15, nozzle: 0.4, nozzleVaries: true, materials: [], infill: null, infillVaries: true, support: false, objects: 1 }), [
    '<calc.layer_height>=0.15', '<conv.cp_nozzle>=<plib.facts_mixed_nozzles> (dim)', '<plib.facts_infill>=<plib.facts_varies> (dim)', '<doc.supports>=<common.none> (dim)'],
    'one object on the plate is not said');
  assert.deepEqual(show({ support: true, supportStyle: null, materials: [] }), ['<doc.supports>=✓']);
  assert.deepEqual(L.lines(null, w, counting), []);
  assert.deepEqual(L.lines({ materials: [], objects: 1 }, w, counting), [], 'nothing said: no lines');
});

test('numbers the Mac\'s way: three decimals at most, trailing zeros dropped', () => {
  assert.deepEqual([0.2, 0.15, 0.4, 0.12, 1, 0.1234].map(L.number), ['0.2', '0.15', '0.4', '0.12', '1', '0.123']);
});

function threeMf(members) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-facts-'));
  const f = path.join(dir, 'm.3mf');
  fs.writeFileSync(f, writeZip(members));
  return f;
}
const MODEL = '<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>';

test('the worker reads the file\'s own settings; its materials are the slots it prints with, not every loaded spool', async () => {
  const f = threeMf([
    { name: '3D/3dmodel.model', data: MODEL },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Snapmaker U1', layer_height: '0.2', nozzle_diameter: ['0.4'],
      filament_type: ['PLA', 'PETG', 'TPU', 'PLA-CF'], sparse_infill_density: '15%', enable_support: '0' }) },
    { name: 'Metadata/model_settings.config', data: '<config><object id="1"><metadata key="extruder" value="2"/></object></config>' },
  ]);
  const r = await J.run('printFacts', { src: f, maxBytes: 10e6 });
  assert.equal(r.ok, true);
  assert.equal(r.facts.printer, 'Snapmaker U1');
  assert.deepEqual(r.facts.materials, ['PETG'], 'slot 2 only: not the four loaded');
  assert.equal(r.facts.support, false);
});

test('a 3MF with no slicer settings (a CAD export) says nothing: facts null', async () => {
  const r = await J.run('printFacts', { src: threeMf([{ name: '3D/3dmodel.model', data: MODEL }]), maxBytes: 10e6 });
  assert.deepEqual(r, { ok: true, facts: null });
});

test('the words in all nine languages, and the wiring', () => {
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    const T = globalThis.KhaytLocales[lang];
    for (const k of ['plib.facts_title', 'plib.facts_infill', 'plib.facts_varies', 'plib.facts_mixed_nozzles', 'plib.facts_on_plate',
      'plib.facts_none', 'plib.facts_objects', 'plib.facts_objects_one', 'plib.facts_reading', 'conv.src_printer', 'calc.layer_height',
      'conv.cp_nozzle', 'plib.material', 'doc.supports', 'common.none']) assert.ok(typeof T[k] === 'string' && T[k].trim(), `${lang} ${k}`);
    assert.match(T['plib.facts_objects'], /\{n\}/);
  }
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const h = main.slice(main.indexOf("ipcMain.handle('hub:printlib-facts'"), main.indexOf("ipcMain.handle('hub:printlib-facts'") + 700);
  assert.match(h, /if \(!printLibReadable\(safe\)\) return \{ ok: false \};/, 'confined to the library and this computer\'s linked folders');
  assert.ok(!/printLibRehydrate/.test(h), 'a tiered file is not downloaded just to show these lines');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), /printLibFacts: +\(fullPath\) +=> ipcRenderer\.invoke\('hub:printlib-facts', fullPath\)/);
  const pf = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'printfiles.js'), 'utf8');
  assert.match(pf, /<div id="pfFacts" class="pf-facts" hidden><\/div>`,\s*onMount\(modal\) \{\s*fillPrintFacts\(modal\.querySelector\('#pfFacts'\), rec\);/);
  for (const html of ['index.html', 'bedready.html']) {
    const s = fs.readFileSync(path.join(__dirname, '..', 'renderer', html), 'utf8');
    assert.match(s, /<script src="\.\.\/lib\/print-fact-lines\.js"><\/script>\s*<script src="printfiles\.js"><\/script>/, html);
  }
});
