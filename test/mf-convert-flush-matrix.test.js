'use strict';
/**
 * The purge matrix is exactly n x n (bedready.io #147, #152; Nov 30). Missing: Snapmaker Orca
 * 2.4.x segfaults. Wrong size: upstream OrcaSlicer 2.5.1 refuses the file. A converted file for
 * an Orca target keeps the creator's value for every pair it has, the U1 reference's (else 280)
 * for the rest, 0 on the diagonal. Proved on both slicers by scripts/u1-convert-cli-check.mjs.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { writeZip } = require('../lib/zip-write');
const { openZip } = require('../lib/zip-read');
const { convert, fitFlushMatrix } = require('../lib/mf-convert');
const { U1_IDENTITY } = require('../lib/u1-identity');

const proj = (extra) => JSON.stringify(Object.assign({
  printer_model: 'Bambu Lab X1 Carbon', printer_settings_id: 'Bambu Lab X1 Carbon 0.4 nozzle', nozzle_diameter: ['0.4'],
  filament_colour: ['#FFFFFF', '#000000', '#FF0000'], filament_type: ['PLA', 'PLA', 'PLA'],
}, extra || {}));
const file = (p) => writeZip([
  { name: '3D/3dmodel.model', data: '<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1"/></resources></model>' },
  { name: 'Metadata/project_settings.config', data: p },
]);
const cfgOf = (r) => JSON.parse(openZip(r.buffer).file('Metadata/project_settings.config').toString('utf8'));
const REF = U1_IDENTITY.flush.matrix, RK = Math.round(Math.sqrt(REF.length));
const ref = (i, j) => REF[i * RK + j];

test('no matrix, U1: n x n from the U1 reference (0 on the diagonal), and the vector', () => {
  const r = convert(file(proj()), { targetId: 'snapmaker-u1' });
  const o = cfgOf(r);
  assert.deepEqual(o.flush_volumes_matrix, ['0', ref(0, 1), ref(0, 2), ref(1, 0), '0', ref(1, 2), ref(2, 0), ref(2, 1), '0']);
  assert.equal(o.flush_volumes_vector.length, 6);
  assert.equal(r.report.flushMatrixDefaulted, 3);
});

test('a matrix of another size becomes n x n, keeping every creator pair it has (upstream Orca 2.5.1 refuses anything else)', () => {
  const tuned = ['0', '111', '222', '333', '0', '444', '555', '666', '0'];
  assert.deepEqual(cfgOf(convert(file(proj({ flush_volumes_matrix: tuned })), { targetId: 'snapmaker-u1' })).flush_volumes_matrix, tuned, 'already 3x3: as it was');
  const twoBlocks = { filament_colour: ['a', 'b', 'c'], flush_volumes_matrix: tuned.concat(tuned.map(() => '9')) };
  fitFlushMatrix(twoBlocks, null);
  assert.deepEqual(twoBlocks.flush_volumes_matrix, tuned, 'one block per nozzle: the first');
  const small = { filament_colour: ['a', 'b', 'c'], flush_volumes_matrix: ['0', '123', '456', '0'] };
  assert.equal(fitFlushMatrix(small, { id: 'snapmaker-u1' }), true);
  assert.deepEqual(small.flush_volumes_matrix, ['0', '123', ref(0, 2), '456', '0', ref(1, 2), ref(2, 0), ref(2, 1), '0'], 'the creator\'s 2x2 kept, the new pairs the U1\'s');
  const off = { filament_colour: ['a', 'b'], flush_volumes_matrix: ['0', '1', '2', '3', '4'] };
  fitFlushMatrix(off, null);
  assert.deepEqual(off.flush_volumes_matrix, ['0', '280', '280', '0'], 'not a square at all: the untuned default');
});

test('a Bambu target is left to Bambu Studio', () => {
  const o = cfgOf(convert(file(proj()), { targetId: 'bambu-p1s' }));
  assert.equal(o.flush_volumes_matrix, undefined);
});
