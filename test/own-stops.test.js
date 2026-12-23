'use strict';
/**
 * The file's own pauses and colour changes, next to the pauses a colour-band swap adds
 * (lib/swap-pauses.js mergeOwnStops). A slicer keeps ONE stop per layer, the last one it reads, so two
 * on the same layer have to become one here, and what goes has to be said.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { mergeOwnStops } = require('../lib/swap-pauses');
const { convert } = require('../lib/mf-convert');
const { encodeSolidPaint } = require('../lib/mf-mesh');
const { openZip } = require('../lib/zip-read');
const { writeZip } = require('../lib/zip-write');

for (const v of require('./fixtures/own-stops-vectors.json')) {
  test(`own stops: ${v.name}`, () => {
    assert.deepEqual(mergeOwnStops(v.plan, v.own, v.plates, v.layerHeight), v.expect);
  });
}

/** Five colours stacked 10 mm each: one manual swap on four heads, one layer below 40 mm. */
function banded(own, model) {
  const verts = [], tris = [];
  [1, 2, 3, 4, 5].forEach((s, i) => {
    const z0 = i * 10, b = i * 3;
    verts.push(`<vertex x="0" y="0" z="${z0}"/>`, `<vertex x="10" y="0" z="${z0}"/>`, `<vertex x="0" y="0" z="${z0 + 10}"/>`);
    tris.push(`<triangle v1="${b}" v2="${b + 1}" v3="${b + 2}" paint_color="${encodeSolidPaint(s)}"/>`);
  });
  return writeZip([
    { name: '3D/3dmodel.model', data: `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>` },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: model, layer_height: 0.2, filament_colour: ['#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF'] }) },
    ...(own ? [{ name: 'Metadata/custom_gcode_per_layer.xml', data: `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n<plate>\n<plate_info id="1"/>\n${own}\n<mode value="MultiExtruder"/>\n</plate>\n</custom_gcodes_per_layer>\n` }] : []),
  ]);
}
const swap = (own, model = 'Snapmaker U1', opts = {}) => {
  const r = convert(banded(own, model), { targetId: 'snapmaker-u1', bandSwap: true, ...opts });
  assert.equal(r.ok, true);
  assert.equal(r.report.bandSwap, true);
  const xml = openZip(r.buffer).file('Metadata/custom_gcode_per_layer.xml').toString('utf8');
  return { xml, stops: [...xml.matchAll(/<layer\b[^>]*>/g)].map((m) => m[0]), said: r.report.notices.map((n) => [n.code, n.vars.z]).filter(([c]) => /stop/.test(c)), warnings: r.report.warnings };
};
const z = (t) => Number(/top_z="([\d.]+)"/.exec(t)[1]);

test('a band swap keeps the pause the maker put in, in height order, and says so', () => {
  const plain = swap('');
  assert.deepEqual([plain.stops.length, plain.said], [1, []], 'nothing of its own: nothing to say');
  const r = swap('<layer top_z="5" type="1" extruder="1" color="" extra="Put the magnet in" gcode="M601"/>');
  assert.deepEqual(r.stops.map(z), [5, z(plain.stops[0])]);
  assert.match(r.stops[0], /extra="Put the magnet in"/);
  assert.deepEqual(r.said, [['own_stops_kept', undefined]]);
  assert.ok(r.warnings.some((w) => /own pauses and colour changes are kept/.test(w)));
});

test('two stops on one layer become one, and the report names the height', () => {
  const at = z(swap('').stops[0]);
  const joined = swap(`<layer top_z="${at}" type="1" extruder="1" color="" extra="Magnet" gcode="M601"/>`);
  assert.equal(joined.stops.length, 1);
  assert.match(joined.stops[0], /extra="Magnet" gcode="M600"/);
  assert.deepEqual(joined.said, [['stop_joined', String(at)]]);
  const typed = `<layer top_z="${at}" type="4" extruder="1" color="" extra="M106 S0" gcode="M106 S0"/>`;
  const ask = convert(banded(typed, 'Snapmaker U1'), { targetId: 'snapmaker-u1', bandSwap: true });
  assert.deepEqual([ask.ok, ask.code, ask.vars, ask.buffer], [false, 'stop_lost_ask', { z: String(at) }, undefined], 'asked before anything is written');
  const lost = swap(typed, 'Snapmaker U1', { leaveOutStops: true });
  assert.equal(lost.stops.length, 1);
  assert.match(lost.stops[0], /type="1"/, 'the filament change is the one that must stay');
  assert.deepEqual(lost.said, [['stop_lost', String(at)]]);
});

test('a colour change names the head its colour prints on now', () => {
  const r = swap('<layer top_z="5" type="0" extruder="5" color="#FF00FF" extra="" gcode="M600"/>');
  assert.match(r.stops[0], /type="0" extruder="1"/, 'filament 5 shares head 1');
});

test('another printer\'s typed code still goes, its pause stays', () => {
  const r = swap('<layer top_z="5" type="1" extruder="1" color="" extra="" gcode="M400 U1"/><layer top_z="7" type="4" extruder="1" color="" extra="M620" gcode="M620"/>', 'Bambu Lab X1 Carbon');
  assert.deepEqual(r.stops.length, 2);
  assert.doesNotMatch(r.xml, /M400|M620/);
});
