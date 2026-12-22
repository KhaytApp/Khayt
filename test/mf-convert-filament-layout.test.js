/**
 * One value per filament: Bambu Studio 2.x and Snapmaker Orca 2.4 write several, one per hot end,
 * and a converted file read by position gave one filament another's temperature (Dec 22).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { convertMembers, oneValuePerFilament } = require('../lib/mf-convert');
const { encodeSolidPaint } = require('../lib/mf-mesh');
const V = require('./fixtures/filament-layout-vectors.json').cases;
const FOUR = V[0].config;

for (const c of V) {
  test(`one value per filament: ${c.name}`, () => {
    const before = JSON.stringify(c.config);
    const r = oneValuePerFilament(c.config);
    assert.equal(JSON.stringify(c.config), before, 'the source is not changed');
    if (c.unclear) { assert.deepEqual(r, { unclear: true }); return; }
    assert.deepEqual(r.config, { ...c.config, ...c.expect });
  });
}

/** Triangles painted in these filament numbers. */
const mesh = (states) => '<model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>'
  + states.map((_, i) => `<vertex x="${i}" y="0" z="0"/><vertex x="${i + 1}" y="0" z="0"/><vertex x="${i}" y="1" z="0"/>`).join('')
  + '</vertices><triangles>' + states.map((s, i) => `<triangle v1="${i * 3}" v2="${i * 3 + 1}" v3="${i * 3 + 2}" paint_color="${encodeSolidPaint(s)}"/>`).join('')
  + '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>';
function to(config, opts) {
  const r = convertMembers([{ name: '3D/3dmodel.model', data: mesh(config.filament_colour.map((_, i) => i + 1)) },
    { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Bambu Lab X1 Carbon', ...config }) }], opts);
  return r.ok ? { ...r, cfg: JSON.parse(String(r.members.find((m) => /project_settings/.test(m.name)).data)) } : r;
}

for (const targetId of ['snapmaker-u1', 'creality-k2']) {
  test(`${targetId}: each filament gets its own temperature and flow limit`, () => {
    const { cfg } = to(FOUR, { targetId });
    assert.deepEqual(cfg.nozzle_temperature, ['220', '245', '230', '215']);
    assert.deepEqual(cfg.filament_max_volumetric_speed, ['21', '16', '3.6', '12']);
  });
}

test('slots swapped: the values move with their filament, and the numbering starts over', () => {
  for (const targetId of ['snapmaker-u1', 'bambu-p1s']) {
    const { cfg } = to(FOUR, { targetId, slotMap: [1, 0, 2, 3] });
    assert.deepEqual(cfg.filament_type, ['PETG', 'PLA', 'TPU', 'PLA'], targetId);
    assert.deepEqual(cfg.nozzle_temperature, ['245', '220', '230', '215'], targetId);
    assert.deepEqual(cfg.filament_self_index, ['1', '2', '3', '4'], targetId);
  }
});

test('another Bambu printer, nothing moved: its slicer reads the long lists itself, so they stay whole', () => {
  const { cfg } = to(FOUR, { targetId: 'bambu-p1s', slotMap: [0, 1, 2, 3], mergeToSlots: true });
  assert.deepEqual(cfg.nozzle_temperature, FOUR.nozzle_temperature);
  assert.deepEqual(cfg.filament_self_index, FOUR.filament_self_index);
});

/** Six filaments at 201..206 (High Flow 251..256). */
const SIX = {
  filament_colour: ['#FF0000', '#00AA00', '#0000FF', '#FFFF00', '#FF8000', '#101010'],
  filament_type: Array(6).fill('PLA'),
  filament_self_index: ['1', '1', '2', '2', '3', '3', '4', '4', '5', '5', '6', '6'],
  filament_extruder_variant: Array(6).fill(['Direct Drive Standard', 'Direct Drive High Flow']).flat(),
  nozzle_temperature: [1, 2, 3, 4, 5, 6].flatMap((i) => [String(200 + i), String(250 + i)]),
};
for (const how of ['fullSpectrum', 'mergeToSlots']) {
  test(`${how}: every head keeps the temperature of the filament it was given`, () => {
    const { cfg, report } = to(SIX, { targetId: 'snapmaker-u1', [how]: true });
    assert.ok(report.fullSpectrum || report.colorsMerged, 'it was reduced');
    assert.equal(cfg.nozzle_temperature.length, 4);
    cfg.filament_colour.forEach((c, i) => assert.equal(cfg.nozzle_temperature[i], String(201 + SIX.filament_colour.indexOf(c.toUpperCase())), `head ${i + 1}`));
  });
}

test('a file that does not say whose the values are: nothing is converted, whatever was asked', () => {
  const six = { ...SIX, filament_self_index: undefined };
  for (const opts of [{}, { fullSpectrum: true }, { bandSwap: true }, { mergeToSlots: true }]) {
    const r = to(six, { targetId: 'snapmaker-u1', ...opts });
    assert.deepEqual([r.ok, r.code, r.members], [false, 'unclear_filaments', undefined], JSON.stringify(opts));
  }
  // A Bambu printer reads the file itself; its colours are left where they were, and the maker is told.
  const kept = to(six, { targetId: 'bambu-p1s', slotMap: [1, 0, 2, 3, 4, 5] });
  assert.deepEqual(kept.cfg.filament_colour, SIX.filament_colour);
  assert.ok(kept.report.warnings.some((w) => /several values per filament/.test(w)));
});
