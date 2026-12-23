/**
 * A converted project stands in the middle of the new printer's bed (Turki, Dec 23 2026: an A1 mini
 * project lay front left on a U1). lib/mf-convert.js planCentring decides, over vectors Bed Ready, the
 * Mac and the phone share; centrePlates writes it, and that is what the made-up files here check.
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/no-installed-slicer');
const MF = require('../lib/mf-convert');
const PS = require('../lib/plate-split');
const { fileNotice } = require('../lib/printer-profiles');
const { out: written } = require('../scripts/write-bed-centring-vectors');

const bed = (x, y) => ['0x0', `${x}x0`, `${x}x${y}`, `0x${y}`];
/** A box of w x d x 10 mm round its own origin, `at` [[plate k, x, y, w, d], …] on a `W` mm bed. */
function project(W, at, settings = {}, extra = [], cols = MF_cols) {
  const plates = Math.max(...at.map((a) => a[0])) + 1, c = cols(plates);
  const objs = at.map(([, , , w, d], i) => {
    const v = [[-w / 2, -d / 2, 0], [w / 2, -d / 2, 0], [w / 2, d / 2, 10], [-w / 2, d / 2, 10]];
    return `<object id="${i + 1}" type="model"><mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="2" v3="3"/></triangles></mesh></object>`;
  });
  const items = at.map(([k, x, y], i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${(k % c) * W * 1.2 + x} ${-Math.floor(k / c) * W * 1.2 + y} 2.5" printable="1"/>`);
  const blocks = Array.from({ length: plates }, (_, k) => `<plate><metadata key="plater_id" value="${k + 1}"/>${at.map((a, i) => (a[0] === k ? `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/></model_instance>` : '')).join('')}</plate>`);
  return [
    { name: '3D/3dmodel.model', data: Buffer.from(`<?xml version="1.0"?><model unit="millimeter"><resources>${objs.join('')}</resources><build>${items.join('')}</build></model>`) },
    { name: 'Metadata/model_settings.config', data: Buffer.from(`<?xml version="1.0"?><config>${blocks.join('')}<assemble><assemble_item object_id="1" transform="1 0 0 0 1 0 0 0 1 5 6 7"/></assemble></config>`) },
    { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify({ printer_model: 'Bambu Lab A1 mini', printable_area: bed(W, W), nozzle_diameter: ['0.4'], enable_prime_tower: '1', filament_colour: ['#FFFFFF', '#000000'], filament_type: ['PLA', 'PLA'], prime_tower_width: '35', ...settings })) },
    ...extra,
  ];
}
function MF_cols(n) { const v = Math.sqrt(n), r = Math.round(v); return v > r ? r + 1 : r; }
const text = (r, re) => { const m = r.members.find((x) => re.test(x.name)); return String(m.data == null ? m.buildBlock : m.data); };
const xyz = (r) => [...text(r, /3dmodel\.model$/).matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => m[1].split(' ').slice(9).map(Number));
const cfg = (r) => JSON.parse(text(r, /project_settings\.config$/));
const codes = (r) => r.report.notices.map((n) => n.code + (n.vars && n.vars.z ? ':' + n.vars.z : '')).filter((c) => /^(layout|tower)/.test(c));
const go = (members, targetId = 'snapmaker-u1', opts = {}) => { const r = MF.convertMembers(members, { targetId, ...opts }); assert.equal(r.ok, true, r.error); return r; };

test('the vectors are what lib/mf-convert.js says today', () => {
  const onDisk = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/bed-centring-vectors.json'), 'utf8'));
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(written)), 'the rule changed: run node scripts/write-bed-centring-vectors.js; the ports move with it');
});

test('an A1 mini project on a U1: model, tower and first-layer boxes go to the middle together', () => {
  const json = { name: 'Metadata/plate_1.json', data: Buffer.from(JSON.stringify({ bbox_all: [72, 47, 116, 105], bbox_objects: [{ name: 'a', bbox: [72, 47, 116, 105] }], version: 2 })) };
  const r = go(project(180, [[0, 94, 78, 43, 57]], { wipe_tower_x: ['20.9015'], wipe_tower_y: ['125.802'] }, [json]));
  assert.deepEqual(xyz(r), [[139.5, 124, 2.5]]);
  assert.deepEqual([cfg(r).wipe_tower_x, cfg(r).wipe_tower_y], [['66.402'], ['171.802']]);
  const boxes = JSON.parse(text(r, /plate_1\.json$/));
  assert.deepEqual([boxes.bbox_all, boxes.bbox_objects[0].bbox], [[117.5, 93, 161.5, 151], [117.5, 93, 161.5, 151]]);
  assert.match(text(r, /model_settings\.config$/), /<assemble_item object_id="1" transform="1 0 0 0 1 0 0 0 1 5 6 7"\/>/, 'the assembly view is not a place on the bed');
  assert.deepEqual([r.report.centred, codes(r)], [{ shift: [45.5, 46], plates: [1] }, []]);
});

test('several plates: each from its own corner on the old grid to its own on the new, a tower place each', () => {
  const r = go(project(180, [[0, 50, 60, 20, 20], [1, 50, 60, 20, 20], [2, 50, 60, 20, 20]], { wipe_tower_x: ['20'], wipe_tower_y: ['30'] }));
  // 3 plates: two columns; the U1's step is 270 x 1.2 = 324.
  assert.deepEqual(xyz(r), [[95.5, 106, 2.5], [419.5, 106, 2.5], [95.5, -218, 2.5]]);
  assert.deepEqual([cfg(r).wipe_tower_x, cfg(r).wipe_tower_y], [['65.5'], ['76']], 'one place for all stays one');
});

test('from a U1 to a smaller bed: measured, and what does not fit stays on its plate, said by number', () => {
  const at = [[0, 135, 135, 60, 60], [1, 60, 135, 60, 60]];
  const src = project(270, at, { printer_model: 'Bambu Lab H2S', wipe_tower_x: ['130', '130'], wipe_tower_y: ['60', '60'] });
  const r = go(src, 'bambu-a1-mini');
  // 270 to 180: 45 less each way; plate 2 would reach x = -15.
  assert.deepEqual(xyz(r), [[90, 90, 2.5], [60 + 180 * 1.2, 135, 2.5]]);
  assert.deepEqual(codes(r), ['layout_kept:2']);
  assert.equal(cfg(r).wipe_tower_x[0], '85');
  assert.deepEqual(r.report.centred.plates, [1]);
});

test('the corner an X1 Carbon cannot print on is not a place to move to', () => {
  const near = go(project(270, [[0, 30, 40, 40, 40]], { enable_prime_tower: '0' }), 'bambu-x1c');
  assert.deepEqual([xyz(near), codes(near)], [[[30, 40, 2.5]], ['layout_kept:1']]);
  const clear = go(project(270, [[0, 60, 60, 40, 40]], { enable_prime_tower: '0' }), 'bambu-x1c');
  assert.deepEqual([xyz(clear), codes(clear)], [[[53, 53, 2.5]], []]);
});

test('a host that keeps the mesh: a bigger bed needs no measuring; a smaller one says so, or takes the host\'s boxes', () => {
  const byName = (members, boxes) => members.map((m) => (/3dmodel\.model$/.test(m.name)
    ? { name: m.name, size: 1e8, build: String(m.data).match(/<build[\s\S]*<\/build>/)[0], ...(boxes ? { boxes } : {}) } : m));
  const up = project(180, [[0, 94, 78, 43, 57]]);
  assert.deepEqual(xyz(go(byName(up))), xyz(go(up)));
  const down = project(270, [[0, 135, 135, 60, 60]], { enable_prime_tower: '0' });
  const blind = go(byName(down), 'bambu-a1-mini');
  const mesh = blind.members.find((m) => /3dmodel\.model$/.test(m.name));
  assert.deepEqual([mesh.buildBlock, codes(blind)], [undefined, ['layout_unread:1']], 'nothing for the host to splice in');
  assert.deepEqual(xyz(go(byName(down, [[105, 105, 165, 165]]), 'bambu-a1-mini')), xyz(go(down, 'bambu-a1-mini')));
});

test('the same bed size changes no item, no tower and says nothing', () => {
  const src = project(256, [[0, 40, 40, 20, 20], [1, 40, 40, 20, 20]], { wipe_tower_x: ['200'], wipe_tower_y: ['250'] });
  const r = go(src, 'bambu-x1c');
  assert.equal(text(r, /3dmodel\.model$/), String(src[0].data));
  assert.deepEqual([cfg(r).wipe_tower_x, cfg(r).wipe_tower_y, r.report.centred, codes(r)], [['200'], ['250'], undefined, []]);
});

test('one plate taken out: moved once, its own tower with it', () => {
  const src = project(180, [[0, 50, 60, 20, 20], [1, 70, 80, 20, 20]], { wipe_tower_x: ['20', '100'], wipe_tower_y: ['30', '110'] });
  const r = PS.convertPlateMembers(src, 2, { targetId: 'snapmaker-u1' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(xyz(r), [[115.5, 126, 2.5]]);
  assert.deepEqual([cfg(r).wipe_tower_x, cfg(r).wipe_tower_y], [['145.5'], ['156']]);
  assert.deepEqual(r.report.plate.recentred, [45.5, 46]);
});

test('the slicer\'s "Modified G-code" question is announced where it comes, from two filaments on', () => {
  const said = (r) => r.report.notices.some((n) => n.code === 'gcode_expected');
  assert.equal(said(go(project(180, [[0, 90, 90, 20, 20]]))), true);
  assert.equal(said(go(project(180, [[0, 90, 90, 20, 20]], { filament_colour: ['#FFFFFF'], filament_type: ['PLA'] }))), false, 'the slicers skip the first filament');
  assert.equal(said(go(project(180, [[0, 90, 90, 20, 20]]), 'bambu-a1-mini')), false, 'the file\'s own printer');
});

test('a tower beside the new bed is named, and every sentence is in nine languages', () => {
  const r = go(project(180, [[0, 94, 78, 43, 57]], { wipe_tower_x: ['400'], wipe_tower_y: ['20'] }));
  assert.deepEqual(codes(r), ['tower_beside:1']);
  // The slicers' own place, four colours: it may print past the U1's 271 mm, so the plate goes no nearer to that edge.
  const four = { filament_colour: ['#111111', '#222222', '#333333', '#444444'], filament_type: ['PLA', 'PLA', 'PLA', 'PLA'], wipe_tower_x: ['15'], wipe_tower_y: ['220'], wipe_tower_wall_type: 'rib', prime_tower_width: '30', prime_tower_brim_width: '5' };
  const near = go(project(256, [[0, 100, 100, 40, 40]], four));
  assert.deepEqual([codes(near), xyz(near), cfg(near).wipe_tower_y], [['tower_beside:1'], [[107.5, 100, 2.5]], ['220']]);
  for (const code of ['layout_kept', 'layout_unread', 'tower_beside', 'gcode_expected']) {
    assert.match(fileNotice(`${code}:{z}`).text, code === 'gcode_expected' ? /G-code/ : /\{z\}/);
    for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
      assert.match(fs.readFileSync(path.join(__dirname, `../renderer/locales/${l}.js`), 'utf8'), new RegExp(`"conv\\.${code}": ".*${code === 'gcode_expected' ? 'G-code' : '\\{z\\}'}`), `${l} ${code}`);
    }
  }
});

test('a converted project converted again stays where it is, to the letter', () => {
  const json = { name: 'Metadata/plate_1.json', data: Buffer.from(JSON.stringify({ bbox_all: [40, 50, 60, 70], bbox_objects: [] })) };
  const src = project(180, [[0, 50, 60, 20, 20], [1, 50, 60, 20, 20], [2, 50, 60, 20, 20]], { wipe_tower_x: ['20', '30', '40'], wipe_tower_y: ['30', '40', '50'] }, [json]);
  const once = go(src), twice = go(once.members);
  for (const re of [/3dmodel\.model$/, /plate_1\.json$/, /model_settings\.config$/]) assert.equal(text(twice, re), text(once, re), String(re));
  assert.deepEqual([cfg(twice).wipe_tower_x, cfg(twice).wipe_tower_y], [cfg(once).wipe_tower_x, cfg(once).wipe_tower_y]);
  assert.deepEqual([twice.report.centred, codes(twice)], [undefined, []]);
});
