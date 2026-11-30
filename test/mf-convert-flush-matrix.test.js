'use strict';
/**
 * No purge matrix, no crash (Dev Hub, Nov 30): Snapmaker Orca 2.4.1 segfaults slicing a
 * multi-filament project with no flush_volumes_matrix. A converted file for an Orca target
 * gets Orca's own untuned default when it has none (or a malformed one); one it has is kept.
 * Proved on the real CLI by scripts/u1-convert-cli-check.mjs (case 3).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { writeZip } = require('../lib/zip-write');
const { openZip } = require('../lib/zip-read');
const { convert, ensureFlushMatrix } = require('../lib/mf-convert');

const proj = (extra) => JSON.stringify(Object.assign({
  printer_model: 'Bambu Lab X1 Carbon', printer_settings_id: 'Bambu Lab X1 Carbon 0.4 nozzle', nozzle_diameter: ['0.4'],
  filament_colour: ['#FFFFFF', '#000000', '#FF0000'], filament_type: ['PLA', 'PLA', 'PLA'],
}, extra || {}));
const file = (p) => writeZip([
  { name: '3D/3dmodel.model', data: '<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1"/></resources></model>' },
  { name: 'Metadata/project_settings.config', data: p },
]);
const cfgOf = (r) => JSON.parse(openZip(r.buffer).file('Metadata/project_settings.config').toString('utf8'));

test('no matrix: Orca\'s untuned default for the file\'s filaments (0 on the diagonal, 280 elsewhere), and the vector', () => {
  const r = convert(file(proj()), { targetId: 'snapmaker-u1' });
  const o = cfgOf(r);
  assert.deepEqual(o.flush_volumes_matrix, ['0', '280', '280', '280', '0', '280', '280', '280', '0']);
  assert.deepEqual(o.flush_volumes_vector, ['140', '140', '140', '140', '140', '140']);
  assert.equal(r.report.flushMatrixDefaulted, 3);
});

test('a matrix the file has is kept, whatever its length (only a missing one crashes 2.4.1)', () => {
  const tuned = ['0', '111', '222', '333', '0', '444', '555', '666', '0'];
  assert.deepEqual(cfgOf(convert(file(proj({ flush_volumes_matrix: tuned })), { targetId: 'snapmaker-u1' })).flush_volumes_matrix, tuned);
  const two = tuned.concat(tuned);
  const o = { filament_colour: ['a', 'b', 'c'], flush_volumes_matrix: two.slice() };
  assert.equal(ensureFlushMatrix(o), false);
  assert.deepEqual(o.flush_volumes_matrix, two, 'two nozzle blocks: kept');
  const tuned2 = ['0', '123', '456', '0'];
  const other = { filament_colour: ['a', 'b', 'c'], flush_volumes_matrix: tuned2.slice() };
  assert.equal(ensureFlushMatrix(other), false);
  assert.deepEqual(other.flush_volumes_matrix, tuned2, 'a 2x2 for three filaments slices on 2.4.1: the creator\'s values stay');
  const empty = { filament_colour: ['a', 'b'], flush_volumes_matrix: [] };
  assert.equal(ensureFlushMatrix(empty), true, 'an empty one is a missing one');
});

test('a Bambu target is left to Bambu Studio', () => {
  const o = cfgOf(convert(file(proj()), { targetId: 'bambu-p1s' }));
  assert.equal(o.flush_volumes_matrix, undefined);
});
