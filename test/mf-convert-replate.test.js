'use strict';
/**
 * Multi-plate files keep every part's place on its plate on a different bed (bedready.io #146;
 * Turki's Business Card plate 4, "gcode path conflicts found between WipeTower and BCNFC (1).stl").
 * Orca's grid: plate k (0-based) at (col x bed_w x 1.2, -row x bed_d x 1.2), cols =
 * compute_colum_count(plates). Proved on the real CLI by slicing the Business Card (all 7 plates).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { writeZip } = require('../lib/zip-write');
const { openZip } = require('../lib/zip-read');
const { convert } = require('../lib/mf-convert');

const W = 256, U1 = 270;
// Seven plates, Orca's 3 columns; object k+1 sits at (40, 60) on plate k, and plate 4 (k=3) has two
// instances of one object, the second at (200, 60).
function sevenPlates() {
  const origin = (k) => [(k % 3) * W * 1.2, -Math.floor(k / 3) * W * 1.2];
  const items = [], plates = [], objs = [];
  for (let k = 0; k < 7; k++) {
    const id = k + 1, [ox, oy] = origin(k);
    objs.push(`<object id="${id}" type="model"/>`);
    items.push(`<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${ox + 40} ${oy + 60} 0" printable="1"/>`);
    let inst = `<model_instance><metadata key="object_id" value="${id}"/><metadata key="instance_id" value="0"/></model_instance>`;
    if (k === 3) {
      items.push(`<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${ox + 200} ${oy + 60} 0" printable="1"/>`);
      inst += `<model_instance><metadata key="object_id" value="${id}"/><metadata key="instance_id" value="1"/></model_instance>`;
    }
    plates.push(`<plate><metadata key="plater_id" value="${id}"/>${inst}</plate>`);
  }
  return writeZip([
    { name: '3D/3dmodel.model', data: `<?xml version="1.0"?><model unit="millimeter"><resources>${objs.join('')}</resources><build>${items.join('')}</build></model>` },
    { name: 'Metadata/model_settings.config', data: `<?xml version="1.0"?><config>${plates.join('')}</config>` },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Bambu Lab X1 Carbon', printable_area: ['0x0', '256x0', '256x256', '0x256'], nozzle_diameter: ['0.4'], filament_colour: ['#FFFFFF'], filament_type: ['PLA'] }) },
  ]);
}
const itemsOf = (buf) => [...openZip(buf).file('3D/3dmodel.model').toString('utf8').matchAll(/<item objectid="(\d+)" transform="([^"]+)"/g)]
  .map((m) => ({ id: +m[1], x: +m[2].split(' ')[9], y: +m[2].split(' ')[10] }));

test('seven plates on the U1: every plate goes to the middle of the bigger bed, Orca\'s 3-column grid', () => {
  const r = convert(sevenPlates(), { targetId: 'snapmaker-u1' });
  const got = itemsOf(r.buffer);
  const seen = {};
  for (const it of got) {
    const k = it.id - 1, col = k % 3, row = Math.floor(k / 3);
    const nth = seen[it.id] = (seen[it.id] || 0) + 1;
    const want = [nth === 2 ? 200 : 40, 60];
    // relative to the U1 plate's origin: as on the Bambu bed, moved by the difference of the centres
    // (128,128 to 135.5,136; Turki, Dec 23 2026)
    assert.ok(Math.abs(it.x - col * U1 * 1.2 - want[0] - 7.5) < 1e-6, `plate ${k + 1} x (${it.x})`);
    assert.ok(Math.abs(it.y + row * U1 * 1.2 - want[1] - 8) < 1e-6, `plate ${k + 1} y (${it.y})`);
  }
  assert.equal(got.length, 8);
  assert.equal(r.report.platesRetiled, 8, 'every item moved');
  assert.deepEqual(r.report.centred, { shift: [7.5, 8], plates: [1, 2, 3, 4, 5, 6, 7] });
});

test('the same bed, or a single plate: nothing moves', () => {
  const same = convert(sevenPlates(), { targetId: 'bambu-x1c' });
  assert.equal(same.report.platesRetiled, undefined);
});
