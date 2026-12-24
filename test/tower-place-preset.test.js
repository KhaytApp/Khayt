'use strict';
/**
 * A printer or process preset never brings its own prime tower place into a project. A U1 profile that
 * names 13, 214.5 put the tower on a part that stood at the back left of its plate, and Snapmaker Orca
 * stopped: "gcode path conflicts found between WipeTower and p2" (found by Bed Ready, Dec 23 2026).
 * Against a made-up preset folder, whatever slicer this computer has.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../lib/orca-db');
const { convertMembers } = require('../lib/mf-convert');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-tower-preset-'));
after(() => { db.useRoots(null); fs.rmSync(root, { recursive: true, force: true }); });
const put = (kind, o) => { const f = path.join(root, 'Acme', kind, `${o.name}.json`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); };
const place = { wipe_tower_x: ['13'], wipe_tower_y: ['214.5'], wipe_tower_rotation_angle: '90' };
put('machine', { name: 'Acme U (0.4 nozzle)', printer_model: 'Acme U', nozzle_diameter: ['0.4'], printable_area: ['0x0', '270x0', '270x270', '0x270'], default_print_profile: '0.20 @Acme U', ...place });
put('process', { name: '0.20 @Acme U', wall_loops: '3', ...place });

test('the project keeps its tower places, moved with their plates, whatever the preset names', () => {
  db.useRoots([root]);
  const target = { id: 'acme-u', name: 'Acme U', flavour: 'orca', maxColors: 4, nozzle: 0.4, bed: { x: 270, y: 270, z: 270 }, printerModel: 'Acme U', printerSettingsId: 'Acme U (0.4 nozzle)', orcaMachine: 'Acme U (0.4 nozzle)' };
  const file = (more) => [
    { name: '3D/3dmodel.model', data: Buffer.from('<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"/></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 25 170 0"/></build></model>') },
    { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify({ printer_model: 'Bambu Lab A1 mini', printable_area: ['0x0', '180x0', '180x180', '0x180'], nozzle_diameter: ['0.4'], enable_prime_tower: '1', filament_colour: ['#FFFFFF', '#000000'], filament_type: ['PLA', 'PLA'], ...more })) },
  ];
  const go = (more) => {
    const r = convertMembers(file(more), { targetId: target.id, targetProfile: target });
    assert.equal(r.ok, true, r.error);
    const c = JSON.parse(String(r.members.find((m) => /project_settings/.test(m.name)).data));
    assert.equal(c.wall_loops, '3', 'the preset was laid over the project');
    return [c.wipe_tower_x, c.wipe_tower_y, c.wipe_tower_rotation_angle];
  };
  assert.deepEqual(go({ wipe_tower_x: ['100'], wipe_tower_y: ['40'] }), [['145'], ['85'], undefined]);
  assert.notDeepEqual(go({}).slice(0, 2), [['13'], ['214.5']], 'nor when the project names no place');
});
