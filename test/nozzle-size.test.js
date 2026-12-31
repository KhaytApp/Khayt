'use strict';
/**
 * Which printer profile Khayt slices with (Dev Hub, Dec 24 2026): a printer that is named and not found,
 * or whose nozzle size nobody knows, is no slice. It was sliced for the printer used last instead.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path').posix;
const P = require('../lib/slicer-presets.js');

test('the shared cases: which nozzle size a profile may be chosen by', () => {
  const { cases } = require('./fixtures/nozzle-size-vectors.json');
  assert.ok(cases.length >= 21);
  for (const c of cases) {
    const want = c.size ? { size: c.size } : c.sizes ? { stop: c.stop, sizes: c.sizes } : { stop: c.stop };
    assert.deepEqual(P.nozzleSize(c.in), want, c.why);
  }
});

const M = (model, size, more) => Object.assign({ type: 'machine', printer_model: model, nozzle_diameter: [String(size)] }, more);
const FILES = {
  'app/Mmm/machine/Two Heads 0.4 + 0.6.json': Object.assign(M('Two Heads', 0.4), { nozzle_diameter: ['0.4', '0.6'] }),
  'app/Mmm/machine/Maker M 0.4 nozzle.json': M('Maker M', 0.4),
  'app/Mmm/machine/Maker M 0.6 nozzle.json': M('Maker M', 0.6),
  'app/Mmm/machine/Maker M Plus 0.8 nozzle.json': M('Maker M Plus', 0.8),
  'app/Mmm/machine/Maker M.json': { type: 'machine_model', nozzle_diameter: '0.4;0.6' },
  'app/Eee/machine/EC/Deep One 0.4 nozzle.json': M('Deep One', 0.4),
  'app/Lll/machine/Last Used 0.4 nozzle.json': M('Last Used', 0.4),
  'cfg/user/1/machine/Workshop printer.json': { inherits: 'Maker M 0.6 nozzle' },
};
const io = {
  join: path.join, readText: (p) => { if (!(p in FILES)) throw new Error('none'); return JSON.stringify(FILES[p]); }, isFile: (p) => p in FILES,
  listDir: (d) => [...new Set(Object.keys(FILES).filter((f) => f.startsWith(d + '/')).map((f) => f.slice(d.length + 1).split('/')[0]))],
};
const roots = { user: 'cfg/user', bundled: 'app' };
const pick = (from) => { const r = P.printerFor(io, roots, from); return r.ok === false ? [r.key, r.params] : [r.machine, r.source]; };

test('a profile for heads of different sizes: refused only for a size it has not', () => {
  const two = 'Two Heads 0.4 + 0.6';
  for (const nozzle of [undefined, 0.4, 0.6]) assert.deepEqual(pick({ jobPrinter: two, nozzle }), [two, 'job']);
  assert.deepEqual(pick({ jobPrinter: two, nozzle: 0.8 }), ['slicer.nozzle_differs', { printer: two, a: '0.4', b: '0.8' }]);
});

test('the job\'s printer: by its full name, or by its model and a size Khayt knows', () => {
  assert.deepEqual(pick({ jobPrinter: 'Maker M 0.6 nozzle', nozzle: 0.6 }), ['Maker M 0.6 nozzle', 'job']);
  assert.deepEqual(pick({ jobPrinter: 'Maker M', nozzle: 0.6 }), ['Maker M 0.6 nozzle', 'job']);
  assert.deepEqual(pick({ jobPrinter: 'maker m', nozzle: 0.4 }), ['Maker M 0.4 nozzle', 'job']);
  assert.deepEqual(pick({ jobPrinter: 'Deep One', nozzle: 0.4 }), ['Deep One 0.4 nozzle', 'job'], 'a maker that keeps its printers one folder deeper');
  assert.deepEqual(pick({ jobPrinter: 'Workshop printer' }), ['Workshop printer', 'job'], 'the shop\'s own preset');
});

test('no size, two sizes, no such printer: a no with its sentence, never the printer used last', () => {
  assert.deepEqual(pick({ jobPrinter: 'Maker M' }), ['slicer.nozzle_unknown', { printer: 'Maker M' }]);
  assert.deepEqual(pick({ jobPrinter: 'Maker M', nozzleDiffers: [0.4, 0.6] }), ['slicer.nozzle_differs', { printer: 'Maker M', a: '0.4', b: '0.6' }]);
  assert.deepEqual(pick({ jobPrinter: 'Maker M 0.4 nozzle', nozzle: 0.6 }), ['slicer.nozzle_differs', { printer: 'Maker M 0.4 nozzle', a: '0.4', b: '0.6' }]);
  assert.deepEqual(pick({ jobPrinter: 'Maker M', nozzle: 0.8 }), ['slicer.no_printer_profile', { printer: 'Maker M 0.8 mm' }], 'the Plus has one: another printer');
  assert.deepEqual(pick({ jobPrinter: 'MK4', nozzle: 0.4 }), ['slicer.no_printer_profile', { printer: 'MK4' }]);
});

test('a project\'s own printer the same way; nothing named is the printer used last', () => {
  assert.deepEqual(pick({ projectConfig: { printer_settings_id: 'Maker M 0.6 nozzle' } }), ['Maker M 0.6 nozzle', 'project']);
  // Somebody else's preset name, and a model and size this slicer has.
  assert.deepEqual(pick({ projectConfig: { printer_settings_id: 'Their M', printer_model: 'Maker M', nozzle_diameter: ['0.6'] } }), ['Maker M 0.6 nozzle', 'project']);
  assert.deepEqual(pick({ projectConfig: { printer_settings_id: 'Their X', printer_model: 'Maker X', nozzle_diameter: ['0.4'] } }), ['slicer.no_printer_profile', { printer: 'Their X' }]);
  assert.deepEqual(pick({}), [undefined, 'last-used']);
});

test('every no has its sentence in nine languages, with the same names in it', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'slicer-presets.js'), 'utf8');
  const keys = [...src.matchAll(/\bno\('([a-z-]+)'/g)].map((m) => 'slicer.' + m[1].replace(/-/g, '_')).concat('slicer.no_profiles');
  assert.ok(keys.length >= 7, keys.join());
  const load = (l) => { const w = {}; new Function('window', 'globalThis', require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'locales', l + '.js'), 'utf8'))(w, w); return JSON.stringify(w); };
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) { const text = load(l); for (const k of keys) assert.ok(text.includes(`"${k}":`), `${l} ${k}`); }
});
