'use strict';
/**
 * Khayt's image-tool U1 projects (the layered HueForge print and the flat tiles) open in upstream
 * OrcaSlicer, not only Snapmaker Orca (bedready.io #159; OrcaSlicer 2.5.3). Upstream rebuilds the
 * U1 from its own profile only when (a) the 3MF's Application names a slicer it knows and (c) the
 * purge matrix is exactly n x n; otherwise it keeps Snapmaker Orca's start G-code and fails to
 * parse it ("Not a variable name"). The real slice is scripts/u1-convert-cli-check.mjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const H = require('../lib/hueforge-3mf');
const { openZip } = require('../lib/zip-read');

function box(x0, w, z1) {
  const v = [[x0, 0, 0], [x0 + w, 0, 0], [x0 + w, w, 0], [x0, w, 0], [x0, 0, z1], [x0 + w, 0, z1], [x0 + w, w, z1], [x0, w, z1]];
  return [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].map((t) => t.map((i) => v[i]));
}
const FIL = ['#000000', '#808080', '#C0C0C0', '#FFFFFF'];
const outputs = {
  layered: () => H.buildU1_3mf({ triangles: box(0, 40, 2.4), layerH: 0.12, filaments: FIL.map((hex) => ({ hex })),
    bands: FIL.map((hex, i) => ({ z0: i * 0.6, z1: (i + 1) * 0.6, head: i, hex })) }),
  flat: () => H.buildFlatU1_3mf({ parts: FIL.map((hex, i) => ({ triangles: box(i * 15, 10, 1), head: i, hex })), filaments: FIL.map((hex) => ({ hex })) }),
};

for (const [name, build] of Object.entries(outputs)) {
  test(`${name}: the Application names a slicer upstream knows, and the purge matrix is n x n`, () => {
    const z = openZip(build());
    const model = z.file('3D/3dmodel.model').toString('utf8');
    const app = /<metadata name="Application">([^<]*)<\/metadata>/.exec(model)[1];
    assert.match(app, /^(BambuStudio-|OrcaSlicer-|SnapmakerOrca-|Snapmaker_Orca-)/, app);
    const cfg = JSON.parse(z.file('Metadata/project_settings.config').toString('utf8'));
    const n = cfg.filament_colour.length;
    assert.equal(cfg.flush_volumes_matrix.length, n * n, `${n} filaments`);
    assert.equal(cfg.flush_volumes_vector.length, 2 * n);
    for (let i = 0; i < n; i++) assert.equal(Number(cfg.flush_volumes_matrix[i * n + i]), 0, 'no purge into itself');
    assert.ok(cfg.different_settings_to_system.some((s) => s), 'declares what it changed');
  });
}
