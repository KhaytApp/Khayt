'use strict';
/**
 * The file's own pauses and colour changes, next to the pauses a colour-band swap adds
 * (lib/swap-pauses.js mergeOwnStops). A slicer keeps ONE stop per layer, the last one it reads, so two
 * on the same layer have to become one here, and what goes has to be said.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { mergeOwnStops, layerReach, ownLayerHeights } = require('../lib/swap-pauses');
const { convert, analyzeColorBands } = require('../lib/mf-convert');
const { encodeSolidPaint } = require('../lib/mf-mesh');
const { openZip } = require('../lib/zip-read');
const { writeZip } = require('../lib/zip-write');

for (const v of require('./fixtures/own-stops-vectors.json')) {
  test(`own stops: ${v.name}`, () => {
    assert.deepEqual(mergeOwnStops(v.plan, v.own, v.plates, v.layerHeight, v.maxLayerHeight && Number(v.maxLayerHeight)), v.expect); // JSON has no Infinity: "Infinity"
  });
}

for (const v of require('./fixtures/layer-reach-vectors.json')) {
  test(`layer reach: ${v.name}`, () => assert.equal(layerReach(v.made, v.printed, v.span), v.expect));
}

test('the heights a project gives of its own: profile, ranges and an object\'s setting', () => {
  const of = (...files) => ownLayerHeights(files.map(([name, text]) => ({ name, text })));
  const profile = 'Metadata/layer_heights_profile.txt', ranges = 'Metadata/layer_config_ranges.xml', settings = 'Metadata/model_settings.config';
  assert.equal(of(['3D/3dmodel.model', null]), undefined, 'none');
  assert.deepEqual(of([profile, 'object_id=1|0;0.2;5;0.08;10;0.28;\n']), [0.08, 0.28]);
  assert.deepEqual(of([profile, '\uFEFFlayer_heights_profile_format_version=2\r\nobject_id=7|0;0.12\r\n']), [0.12, 0.12]);
  assert.deepEqual(of([ranges, '<range><option opt_key="layer_height">0.1</option></range>'], [settings, "<metadata key='layer_height' value='0.24'/>"]), [0.1, 0.24]);
  for (const bad of ['object_id=1|x\n', 'object_id=1|0;0.2;5\n', 'object_id=1|\n', 'object_id=1|0;0\n', 'hello\n']) assert.equal(of([profile, bad]), null, bad);
  assert.equal(of([profile, null]), null, 'the host holds the file but didn\'t pass its text');
});

/** Five colours stacked 10 mm each: one manual swap on four heads, on the first layer above 40 mm. */
function banded(own, model, more = [], colours = 5) {
  const verts = [], tris = [];
  Array.from({ length: colours }, (_, i) => i + 1).forEach((s, i) => {
    const z0 = i * 10, b = i * 3;
    verts.push(`<vertex x="0" y="0" z="${z0}"/>`, `<vertex x="10" y="0" z="${z0}"/>`, `<vertex x="0" y="0" z="${z0 + 10}"/>`);
    tris.push(`<triangle v1="${b}" v2="${b + 1}" v3="${b + 2}" paint_color="${encodeSolidPaint(s)}"/>`);
  });
  return writeZip([
    { name: '3D/3dmodel.model', data: `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>` },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: model, layer_height: 0.2, filament_colour: ['#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF', '#808080', '#800000', '#008000'].slice(0, colours) }) },
    ...(own ? [{ name: 'Metadata/custom_gcode_per_layer.xml', data: `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n<plate>\n<plate_info id="1"/>\n${own}\n<mode value="MultiExtruder"/>\n</plate>\n</custom_gcodes_per_layer>\n` }] : []),
    ...more,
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

test('uneven layers: a stop near a swap may share its layer, so it is asked about', () => {
  const typed = '<layer top_z="39.95" type="4" extruder="1" color="" extra="M117 HI" gcode="M117 HI"/>'; // the swap is at about 40.2
  const go = (height) => convert(banded(typed, 'Snapmaker U1', [{ name: 'Metadata/layer_heights_profile.txt', data: `object_id=1|0;${height};50;${height}\n` }]), { targetId: 'snapmaker-u1', bandSwap: true });
  assert.equal(go(0.2).ok, true, 'farther than the tallest layer: both stay');
  const tall = go(0.32);
  assert.deepEqual([tall.ok, tall.code, tall.vars], [false, 'stop_lost_ask', { z: '39.95' }]);
});

test('layer heights nobody can read: no swap by height, also with a single one', () => {
  for (const own of ['', '<layer top_z="5" type="1" extruder="1" color="" extra="Magnet" gcode="M601"/>']) {
    const src = banded(own, 'Snapmaker U1', [{ name: 'Metadata/layer_heights_profile.txt', data: 'object_id=1|x\n' }]);
    for (const leaveOutStops of [undefined, true]) {
      const r = convert(src, { targetId: 'snapmaker-u1', bandSwap: true, leaveOutStops });
      assert.deepEqual([r.ok, r.code, r.buffer], [false, 'band_heights_unread', undefined]);
    }
    for (const heads of [undefined, 1]) assert.equal(analyzeColorBands(src, { heads }).blocked, 'band_heights_unread', 'not offered either');
    assert.equal(convert(src, { targetId: 'snapmaker-u1' }).ok, true, 'without swaps it converts');
  }
});

test('nothing to swap: unread heights only cost the file its own stops, after a question', () => {
  const own = '<layer top_z="5" type="1" extruder="1" color="" extra="Magnet" gcode="M601"/>';
  const src = banded(own, 'Snapmaker U1', [{ name: 'Metadata/layer_heights_profile.txt', data: 'object_id=1|x\n' }], 4);
  const ask = convert(src, { targetId: 'snapmaker-u1', bandSwap: true });
  assert.deepEqual([ask.ok, ask.code, ask.buffer], [false, 'stops_unread_ask', undefined]);
  const r = convert(src, { targetId: 'snapmaker-u1', bandSwap: true, leaveOutStops: true });
  assert.ok(r.report.notices.some((n) => n.code === 'stops_left_out'));
});

test('stops in a block that names no plate are left out, and that is said', () => {
  const block = '<custom_gcodes_per_layer>\n<plate>\n<layer top_z="5" type="1" extruder="1" color="" extra="Magnet" gcode="M601"/>\n</plate>\n</custom_gcodes_per_layer>\n';
  const r = convert(banded('', 'Snapmaker U1', [{ name: 'Metadata/custom_gcode_per_layer.xml', data: block }]), { targetId: 'snapmaker-u1', bandSwap: true });
  assert.ok(r.report.notices.some((n) => n.code === 'stops_no_plate'));
  assert.doesNotMatch(openZip(r.buffer).file('Metadata/custom_gcode_per_layer.xml').toString('utf8'), /Magnet/);
});

test('the pause stands on the layers the converted file prints with; uneven ones are said', () => {
  const r = convert(banded('', 'Bambu Lab X1 Carbon'), { targetId: 'snapmaker-u1', bandSwap: true });
  const made = JSON.parse(openZip(r.buffer).file('Metadata/project_settings.config').toString('utf8'));
  const each = parseFloat(made.layer_height), first = parseFloat(made.initial_layer_print_height || each);
  const z = Number(/top_z="([^"]*)" type="1"/.exec(openZip(r.buffer).file('Metadata/custom_gcode_per_layer.xml').toString('utf8'))[1]);
  const n = (z - first) / each;
  assert.ok(Math.abs(n - Math.round(n)) < 1e-6, `${z} is the top of a layer`);
  assert.ok(z - each / 2 >= 40 && z - each / 2 < 40 + each, `${z} is the first layer above 40`);
  assert.ok(!r.report.notices.some((x) => x.code === 'swaps_uneven'));
  const uneven = convert(banded('', 'Snapmaker U1', [{ name: 'Metadata/layer_heights_profile.txt', data: 'object_id=1|0;0.12;50;0.28\n' }]), { targetId: 'snapmaker-u1', bandSwap: true });
  assert.ok(uneven.report.notices.some((x) => x.code === 'swaps_uneven'));
});
