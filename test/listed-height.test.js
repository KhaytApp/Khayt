'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const C = require('../lib/printer-catalog.js'), S = require('../lib/send-checks.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const V = require('./fixtures/listed-height-vectors.json');

test('the shared cases: which saved printers still have the old height, and what the button changes', () => {
  for (const c of V.printers) {
    const m = JSON.parse(JSON.stringify(c.machine));
    assert.deepEqual(C.listedHeight(m), c.want, c.why);
    assert.equal(C.useListedHeight(m), !!c.want, c.why);
    assert.deepEqual(m, c.want ? { ...c.machine, bed: c.after } : c.machine, c.why + ': the height only');
    assert.equal(C.listedHeight(m), null, c.why + ': the line is gone');
  }
  assert.equal(read('test/fixtures/listed-height-vectors.json'), require('../scripts/write-listed-height-vectors.js').text);
});

test('the shared cases: a file too high for the listed height', () => {
  for (const c of V.files) {
    const got = S.sendChecks({ name: 'a.gcode', bounds: c.bounds }, c.machine).find((f) => f.code === 'bed-height') || null;
    assert.deepEqual(got, c.want, c.why);
  }
  const c = V.files[0];
  for (const route of ['window', 'phone', 'auto']) {
    const r = S.sendRule({ route, file: { read: true, name: 'a.gcode', bounds: c.bounds }, machine: c.machine });
    assert.equal(r.send, false, route);
    assert.equal(r.blocked.find((f) => f.code === 'bed-height').listed, 250, route);
  }
});

test('"Use 250 mm" weakens nothing: a 253 mm file without outlines is stopped on every road, before and after', () => {
  const machine = { printerModel: 'bambu-p1s', bed: { x: 256, y: 256, z: 256 } };
  const go = () => ['window', 'phone', 'auto', 'own-slice'].map((route) => S.sendRule({ route, file: { read: true, name: 'a.gcode', bounds: { x: 50, y: 50, z: 253, source: 'toolpath' } }, machine }));
  const stopped = (r) => r.send === false && r.start === false && r.blocked.some((f) => f.code === 'bed-height');
  assert.ok(go().every(stopped));
  assert.equal(C.useListedHeight(machine), true);
  assert.equal(machine.bed.z, 250);
  assert.ok(go().every(stopped));
});

test('the send window names both heights and the printer', () => {
  const g = {}; new Function('globalThis', 'window', read('renderer/locales/en.js'))(g, g);
  const en = g.KhaytLocales.en;
  global.t = (k, v) => { let s = en[k] || k; for (const n of Object.keys(v || {})) s = s.split('{' + n + '}').join(String(v[n])); return s; };
  const View = require('../renderer/send-checks-dialog.js');
  const { bounds, machine, want } = V.files[0];
  const row = View.rows([want], { printer: 'Left P1S', bed: machine.bed, bounds }).find((r) => r.code === 'bed-height');
  assert.equal(row.title.replace(/<[^>]+>/g, ''), 'This model is 253 mm high. Bambu Lab lists 250 mm for Left P1S, and Khayt still has 256. Change it on the printer, or choose another printer.');
  assert.equal(row.kind, 'block');
});

test('the printer card has the line, and its button is wired', () => {
  assert.match(read('renderer/machines.js'), /\$\{listedHeightHtml\(m\)\}/);
  assert.match(read('renderer/wire-events.js'), /act === 'listed-height'\) takeListedHeight\(btn\.dataset\.id\)/);
});

test('a height stop says which height is saved and opens the printer, for whoever may change it', async () => {
  const { JSDOM } = require('jsdom');
  const words = {}; new Function('globalThis', 'window', read('renderer/locales/en.js'))(words, words);
  const en = words.KhaytLocales.en;
  const page = (more) => {
    const w = new JSDOM('<!doctype html><div id="m"></div>', { runScripts: 'outside-only' }).window, opened = [];
    Object.assign(w, { t: (k, v) => String(en[k] || k).replace(/\{(\w+)\}/g, (_, n) => String(v[n])), _escHandlerStack: [], openMachineEditor: (id) => opened.push(id),
      appendStackedModal: (h) => { const o = w.document.createElement('div'); o.innerHTML = h; w.document.getElementById('m').appendChild(o); return o; } }, more);
    for (const f of ['lib/print-fit.js', 'lib/printer-catalog.js', 'lib/send-checks.js', 'renderer/send-checks-dialog.js']) w.eval(read(f));
    return { w, opened, $: (q) => w.document.querySelector(q) };
  };
  const machine = { id: 'm1', name: 'Tall one', bed: { x: 300, y: 300, z: 30 } };
  const facts = (z) => ({ name: 'a.gcode', bounds: { x: 50, y: 50, z, source: 'toolpath' }, read: true, sliced: true });
  const p = page();
  const answer = p.w.openSendChecks({ machine, facts: facts(200), route: 'window' });
  assert.match(p.$('[data-sc-code="bed-height"]').textContent.replace(/\s+/g, ' '), /Khayt has a height of 30 mm saved for Tall one\. If that’s wrong, change it on the printer\. ?Edit Printer/);
  assert.equal(p.$('[data-act="send"]').disabled, true);
  p.$('[data-act="edit-printer"]').click();
  assert.equal(await answer, null, 'nothing is sent');
  assert.deepEqual(p.opened, ['m1']);
  const viewer = page({ operatorCan: () => false });
  viewer.w.openSendChecks({ machine, facts: facts(200), route: 'window' });
  assert.equal(viewer.$('[data-act="edit-printer"]'), null);
  assert.match(viewer.$('[data-sc-code="bed-height"]').textContent, /30 mm saved/);
  const fits = page();
  fits.w.openSendChecks({ machine, facts: facts(20), route: 'window' });
  assert.equal(fits.$('[data-act="edit-printer"]'), null);
});
