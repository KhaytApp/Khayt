'use strict';
/**
 * Swapping filament by height when supports, walls or infill have a filament of their own: if that
 * filament's head gets another spool, or no band prints with it, they come out in the wrong colour. The
 * conversion is refused and the option isn't offered (lib/mf-convert.js ownFilamentClash).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { convert, analyzeColorBands } = require('../lib/mf-convert');
const { bandSwapEligible, getProfile } = require('../lib/printer-profiles');
const { encodeSolidPaint } = require('../lib/mf-mesh');
const { writeZip } = require('../lib/zip-write');

const COLOURS = ['#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF'];
const tags = (o) => Object.entries(o).map(([k, v]) => `<metadata key="${k}" value="${v}"/>`).join('');
function file(v, settingsId = '1') {
  const vs = [], ts = [];
  v.bands.forEach((s, i) => {
    const z = i * 10, b = i * 3;
    vs.push(`<vertex x="0" y="0" z="${z}"/><vertex x="10" y="0" z="${z}"/><vertex x="0" y="0" z="${z + 10}"/>`);
    ts.push(`<triangle v1="${b}" v2="${b + 1}" v3="${b + 2}" paint_color="${encodeSolidPaint(s)}"/>`);
  });
  const range = Object.entries(v.range).map(([k, x]) => `<option opt_key="${k}">${x}</option>`).join('');
  return writeZip([
    { name: '3D/3dmodel.model', data: `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>` },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Snapmaker U1', layer_height: 0.2, filament_colour: COLOURS, ...v.project }) },
    { name: 'Metadata/model_settings.config', data: `<config><object id="${settingsId}"><metadata key="extruder" value="1"/>${tags(v.object)}<part id="1" subtype="normal_part">${tags(v.part)}</part></object></config>` },
    ...(range ? [{ name: 'Metadata/layer_config_ranges.xml', data: `<objects><object id="1"><range min_z="0" max_z="50">${range}</range></object></objects>` }] : []),
  ]);
}

for (const v of require('./fixtures/band-own-filament-vectors.json')) {
  test(`own filament by height: ${v.name}`, () => {
    const buf = file(v);
    const bands = analyzeColorBands(buf);
    assert.deepEqual([bands.banded, bands.blocked], [true, v.blocked ? 'band_own_filament' : null]);
    assert.equal(bandSwapEligible('orca', getProfile('snapmaker-u1'), COLOURS.length, bands), !v.blocked);
    assert.notEqual(analyzeColorBands(buf, { heads: 1 }).blocked, 'band_own_filament', 'one head: nothing else could print it');
    const r = convert(buf, { targetId: 'snapmaker-u1', bandSwap: true });
    if (v.blocked) assert.deepEqual([r.ok, r.code, r.buffer], [false, 'band_own_filament', undefined]);
    else assert.deepEqual([r.ok, r.report.bandSwap], [true, true]);
    assert.equal(convert(buf, { targetId: 'snapmaker-u1' }).ok, true, 'without the option it converts');
  });
}

test("an object's own settings replace the project's; an object the settings don't name uses the project's", () => {
  const v = { bands: [1, 2, 3, 4, 5], project: { enable_support: '1', raft_layers: '2', support_filament: '1' }, object: { enable_support: '0', raft_layers: '0' }, part: {}, range: {} };
  assert.equal(analyzeColorBands(file(v)).blocked, null);
  assert.equal(analyzeColorBands(file({ ...v, object: { enable_support: '0' } })).blocked, 'band_own_filament');
  assert.equal(analyzeColorBands(file(v, '7')).blocked, 'band_own_filament');
});
