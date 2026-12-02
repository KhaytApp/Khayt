'use strict';
/**
 * "Merge to the nearest n slots" keeps the colours that cover the most of the model, by PRINTED
 * AREA, not by triangle count (Dev Hub, Nov 30; a user's lightbox: its black body was 716 big
 * triangles over 143,302 mm2, its dark-brown face 41,484 small ones over 47,833 mm2, and counting
 * triangles merged the body into the face, letting light through). A synthetic fixture of the same
 * shape; the user's file is never copied.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { writeZip } = require('../lib/zip-write');
const MF = require('../lib/mf-convert');
const MESH = require('../lib/mf-mesh');

// A flat square of side `size` cut into `cells` x `cells` quads (2 triangles each), at (ox, oy),
// every triangle painted in filament `state` (paint_color, as a painted Bambu file has it).
function grid(size, cells, ox, oy, state) {
  const paint = ` paint_color="${MESH.encodeSolidPaint(state)}"`;
  const v = [], t = [], step = size / cells;
  for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) v.push(`<vertex x="${ox + i * step}" y="${oy + j * step}" z="0"/>`);
  const at = (i, j) => j * (cells + 1) + i;
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    t.push(`<triangle v1="${at(i, j)}" v2="${at(i + 1, j)}" v3="${at(i + 1, j + 1)}"${paint}/>`, `<triangle v1="${at(i, j)}" v2="${at(i + 1, j + 1)}" v3="${at(i, j + 1)}"${paint}/>`);
  }
  return `<mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh>`;
}
// Five objects, each its own colour (extruder 1..5): the BODY is big and coarse, the FACE small and fine.
const PARTS = [
  { name: 'black body', color: '#000000', mesh: grid(200, 2, 0, 0, 1) },        // 40000 mm2, 8 triangles
  { name: 'dark-brown face', color: '#26221F', mesh: grid(60, 40, 0, 210, 2) }, // 3600 mm2, 3200 triangles
  { name: 'rust', color: '#C5502E', mesh: grid(30, 6, 70, 210, 3) },            // 900 mm2
  { name: 'tan', color: '#D6944E', mesh: grid(10, 6, 110, 210, 4) },            // 100 mm2: the least
  { name: 'cream', color: '#EFEAD4', mesh: grid(30, 6, 130, 210, 5) },          // 900 mm2
];
function lightboxShaped() {
  const objs = PARTS.map((p, i) => `<object id="${i + 1}" type="model">${p.mesh}</object>`).join('');
  const items = PARTS.map((_, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1"/>`).join('');
  return writeZip([
    { name: '3D/3dmodel.model', data: `<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources>${objs}</resources><build>${items}</build></model>` },
    { name: 'Metadata/model_settings.config', data: `<?xml version="1.0"?><config>${PARTS.map((p, i) => `<object id="${i + 1}"><metadata key="name" value="${p.name}"/><metadata key="extruder" value="${i + 1}"/></object>`).join('')}<plate><metadata key="plater_id" value="1"/>${PARTS.map((_, i) => `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/></model_instance>`).join('')}</plate></config>` },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Bambu Lab X1 Carbon', printer_settings_id: 'Bambu Lab X1 Carbon 0.4 nozzle', nozzle_diameter: ['0.4'],
      filament_colour: PARTS.map((p) => p.color), filament_type: PARTS.map(() => 'PLA') }) },
  ]);
}

test('a big, coarse black body is KEPT; the colour covering the least area is the one merged, and named', () => {
  const r = MF.convert(lightboxShaped(), { targetId: 'snapmaker-u1', mergeToSlots: true });
  assert.ok(r.ok, r.error);
  const m = r.report.colorsMerged;
  assert.equal(m.measure, 'area');
  assert.deepEqual(m.merges.map((x) => x.from), ['#D6944E'], 'tan, the smallest area, is merged');
  assert.ok(!m.merges.some((x) => x.from === '#000000'), 'the black body is never merged into the face');
  const w = r.report.warnings.find((x) => /^Merged /.test(x)) || '';
  assert.match(w, /\(filament 4\) now prints as .*\(filament 3\)/);
  assert.match(w, /by printed area/);
  assert.doesNotMatch(w, /#[0-9a-f]{6}/i, 'the shop reads colour names, never a hex code');
});

test('when the model cannot be measured (the Mac\'s large mesh by name), nothing is merged at all, and the shop is told', () => {
  // No area means no way to know which colour matters most: the merge does not happen (it would
  // otherwise fall back to the nearest-looking pair, which can drop the colour covering the most).
  const members = MF.readMembers(lightboxShaped()).map((x) => (/3dmodel\.model$/.test(x.name) ? { name: x.name, size: 40 << 20 } : x));
  const r = MF.convertMembers(members, { targetId: 'snapmaker-u1', mergeToSlots: true });
  assert.equal(r.report.colorsMerged, undefined, 'no merge');
  assert.ok(r.report.warnings.some((w) => /not merged/i.test(w)), r.report.warnings.join(' | '));
});

// ── BedReady's golden, mirrored (scripts/slicer-golden.mjs u1-five-colours-keeps-body) ──────────
// Colour per OBJECT, no paint: one 80x80x30 box on extruder 5 (#000000) and 11 tiles of
// 10x10x0.6 (3 on 1, 3 on 2, 2 on 3, 3 on 4). By COUNT the body is 1 object and tan 2, so a count
// merges the body; by volume tan (2 tiles) is the least and folds into its nearest.
// `sidePaint`: a paint_color code put on the four sides (8 triangles), top and bottom left unpainted.
function box(x, y, w, d, h, sidePaint) {
  const v = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]]
    .map(([a, b, c]) => `<vertex x="${x + a}" y="${y + b}" z="${c}"/>`).join('');
  const t = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
    .map(([a, b, c], k) => `<triangle v1="${a}" v2="${b}" v3="${c}"${sidePaint && k >= 4 ? ` paint_color="${sidePaint}"` : ''}/>`).join('');
  return `<mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh>`;
}
const GOLD_COLOURS = ['#26221F', '#C5502E', '#D6944E', '#EFEAD4', '#000000'];
// BedReady's paint codes per state, checked against Khayt's own encoder below.
const GOLD_PAINT = { 1: '4', 2: '8', 3: '0C', 4: '1C', 5: '2C' };
function golden(painted) {
  const p = (ext) => (painted ? GOLD_PAINT[ext] : undefined);
  const objs = [{ ext: 5, mesh: box(0, 0, 80, 80, 30, p(5)) }];
  [1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4].forEach((ext, i) => objs.push({ ext, mesh: box(100 + (i % 4) * 15, (i >> 2) * 15, 10, 10, 0.6, p(ext)) }));
  return writeZip([
    { name: '3D/3dmodel.model', data: `<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources>${objs.map((o, i) => `<object id="${i + 1}" type="model">${o.mesh}</object>`).join('')}</resources><build>${objs.map((_, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1"/>`).join('')}</build></model>` },
    { name: 'Metadata/model_settings.config', data: `<?xml version="1.0"?><config>${objs.map((o, i) => `<object id="${i + 1}"><metadata key="name" value="o${i + 1}"/><metadata key="extruder" value="${o.ext}"/><part id="${i + 1}" subtype="normal_part"><metadata key="extruder" value="${o.ext}"/></part></object>`).join('')}</config>` },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Bambu Lab P1S', printer_settings_id: 'Bambu Lab P1S 0.4 nozzle', nozzle_diameter: ['0.4'],
      filament_colour: GOLD_COLOURS, filament_type: GOLD_COLOURS.map(() => 'PLA') }) },
  ]);
}

test('golden (shared with BedReady): colour per object, measured by volume, keeps #000000 and merges #D6944E', () => {
  const r = MF.convert(golden(), { targetId: 'snapmaker-u1', mergeToSlots: true });
  assert.ok(r.ok, r.error);
  assert.equal(r.report.colorsMerged.measure, 'volume');
  assert.deepEqual(r.report.colorsMerged.merges.map((x) => x.from), ['#D6944E']);
  const out = JSON.parse(MF.readMembers(r.buffer).find((m) => /project_settings\.config$/.test(m.name)).data.toString()).filament_colour.map((c) => c.toUpperCase());
  assert.ok(out.includes('#000000') && !out.includes('#D6944E'), out.join(' '));
});

// BedReady's u1-five-colours-painted-keeps-body: the same layout, sides painted. Any paint means
// AREA for every face (unpainted ones count for their part's extruder). By the old triangle count
// the body (8 painted triangles) merged away before tan (16).
test('golden (shared with BedReady), painted: measured by area, keeps #000000 and merges #D6944E', () => {
  for (const [st, code] of Object.entries(GOLD_PAINT)) assert.equal(MESH.encodeSolidPaint(Number(st)).toUpperCase(), code, `state ${st}`);
  const r = MF.convert(golden(true), { targetId: 'snapmaker-u1', mergeToSlots: true });
  assert.ok(r.ok, r.error);
  assert.equal(r.report.colorsMerged.measure, 'area');
  assert.deepEqual(r.report.colorsMerged.merges.map((x) => x.from), ['#D6944E']);
});
