'use strict';
/**
 * Swaps by height with a raft (the pause comes layers early) or object by object (the slicers leave it
 * out): refused and not offered (lib/mf-convert.js swapHeightsMoved).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { convert, analyzeColorBands } = require('../lib/mf-convert');
const { bandSwapEligible, getProfile } = require('../lib/printer-profiles');
const { encodeSolidPaint } = require('../lib/mf-mesh');
const { writeZip } = require('../lib/zip-write');

const COLOURS = ['#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF'];
const tags = (o) => Object.entries(o).map(([k, v]) => `<metadata key="${k}" value="${v}"/>`).join('');
function file(v, extra = []) {
  const mesh = () => {
    const vs = [], ts = [];
    for (let i = 0; i < v.bands; i++) {
      const z = i * 10, b = i * 3;
      vs.push(`<vertex x="0" y="0" z="${z}"/><vertex x="10" y="0" z="${z}"/><vertex x="0" y="0" z="${z + 10}"/>`);
      ts.push(`<triangle v1="${b}" v2="${b + 1}" v3="${b + 2}" paint_color="${encodeSolidPaint(i + 1)}"/>`);
    }
    return `<mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh>`;
  };
  const ids = v.plates.length ? v.plates.flatMap((p) => p.objects) : v.objects.map((_, i) => i + 1);
  const objects = v.objects.map((o, i) => `<object id="${i + 1}"><metadata key="extruder" value="1"/>${tags(o)}<part id="${i + 1}" subtype="normal_part"></part></object>`);
  const seen = {};
  const plates = v.plates.map(({ objects: on, ...own }, i) => `<plate>${tags({ plater_id: i + 1, ...own })}${on.map((id) => {
    seen[id] = seen[id] === undefined ? 0 : seen[id] + 1;
    return `<model_instance>${tags({ object_id: id, instance_id: seen[id] })}</model_instance>`;
  }).join('')}</plate>`);
  return writeZip([
    { name: '3D/3dmodel.model', data: `<?xml version="1.0"?><model unit="millimeter"><resources>${v.objects.map((_, i) => `<object id="${i + 1}" type="model">${mesh()}</object>`).join('')}</resources><build>${ids.map((id, i) => `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${i * 20} 0 0"/>`).join('')}</build></model>` },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Snapmaker U1', layer_height: 0.2, filament_colour: COLOURS.slice(0, 5), ...v.project }) },
    { name: 'Metadata/model_settings.config', data: `<config>${objects.join('')}${plates.join('')}</config>` },
    ...extra,
  ]);
}

for (const v of require('./fixtures/band-swap-moved-vectors.json').cases) {
  test(`swaps by height: ${v.name}`, () => {
    const buf = file(v);
    const bands = analyzeColorBands(buf);
    assert.deepEqual([bands.banded, bands.blocked, bands.swaps], [true, v.blocked, v.bands - 4]);
    assert.equal(bandSwapEligible('orca', getProfile('snapmaker-u1'), COLOURS.length, bands), !v.blocked);
    const r = convert(buf, { targetId: 'snapmaker-u1', bandSwap: true });
    if (v.blocked) assert.deepEqual([r.ok, r.code, r.buffer], [false, v.blocked, undefined]);
    else assert.deepEqual([r.ok, r.report.bandSwap], [true, true]);
    assert.equal(convert(buf, { targetId: 'snapmaker-u1' }).ok, true, 'without the option it converts');
  });
}

test('one head prints every band with a swap: the same two reasons hold there', () => {
  const v = { bands: 4, objects: [{}, {}], plates: [], project: { print_sequence: 'by object' } };
  assert.equal(analyzeColorBands(file(v), { heads: 1 }).blocked, 'band_by_object');
  assert.equal(analyzeColorBands(file({ ...v, project: { raft_layers: '1' } }), { heads: 1 }).blocked, 'band_raft');
  assert.equal(analyzeColorBands(file({ ...v, project: {} }), { heads: 1 }).blocked, null);
});

test("PrusaSlicer's own names for the two settings", () => {
  const v = { bands: 4, objects: [{}, {}], plates: [], project: {} };
  const prusa = (text) => file(v, [{ name: 'Metadata/Slic3r_PE.config', data: text }]);
  assert.equal(analyzeColorBands(prusa('; complete_objects = 1\n; raft_layers = 0\n'), { heads: 1 }).blocked, 'band_by_object');
  assert.equal(analyzeColorBands(prusa('; complete_objects = 0\n; raft_layers = 2\n'), { heads: 1 }).blocked, 'band_raft');
  assert.equal(analyzeColorBands(prusa('; complete_objects = 0\n; raft_layers = 0\n'), { heads: 1 }).blocked, null);
});

test("a file's own pause on such a plate: with a swap nothing is converted, so no message says it stops", () => {
  const own = [{ name: 'Metadata/custom_gcode_per_layer.xml', data: '<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="5" type="1" extruder="1" color="" extra="" gcode="M400"/><mode value="MultiAsSingle"/></plate></custom_gcodes_per_layer>' }];
  const v = { objects: [{}], plates: [{ objects: [1] }], project: { print_sequence: 'by object' } };
  const r = convert(file({ ...v, bands: 5 }, own), { targetId: 'snapmaker-u1', bandSwap: true, leaveOutStops: true });
  assert.deepEqual([r.ok, r.code], [false, 'band_by_object']);
  // No swap to add: the file's own pause goes along as it was, without a word about it.
  const none = convert(file({ ...v, bands: 4 }, own), { targetId: 'snapmaker-u1', bandSwap: true });
  assert.equal(none.ok, true);
  assert.deepEqual((none.report.notices || []).map((n) => n.code).filter((c) => /stop|swap/.test(c)), []);
});
