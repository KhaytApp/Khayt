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

// Only a project that names extruder_variant_list has its long lists read by filament (Bambu Studio's window, 2.9.2, looked
// at on Dec 24 2026). Without it, entry N is filament N's: so one entry each.
const NAMED = (o) => ({ ...o, extruder_variant_list: ['Direct Drive Standard,Direct Drive High Flow'] });
test('another Bambu printer, nothing moved: with the list of variants the long lists stay whole, without it one entry each', () => {
  const opts = { targetId: 'bambu-p1s', slotMap: [0, 1, 2, 3], mergeToSlots: true }, kept = to(NAMED(FOUR), opts).cfg, one = to(FOUR, opts).cfg;
  assert.deepEqual([kept.nozzle_temperature, kept.filament_self_index], [FOUR.nozzle_temperature, FOUR.filament_self_index]);
  assert.deepEqual([one.nozzle_temperature.length, one.filament_self_index], [4, ['1', '2', '3', '4']]);
  assert.deepEqual(one.nozzle_temperature, to(FOUR, { targetId: 'snapmaker-u1' }).cfg.nozzle_temperature, 'its own, as for any other slicer');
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
  // For a Bambu printer too: its window wouldn't take these lists, and new ones would be a guess.
  assert.equal(to(six, { targetId: 'bambu-p1s' }).code, 'unclear_filaments');
  // Lists it does take, whose variants have no names to choose by: left where they were, and the maker is told.
  const same = { ...SIX, filament_extruder_variant: Array(12).fill('Direct Drive Standard') }, moved = { targetId: 'bambu-p1s', slotMap: [1, 0, 2, 3, 4, 5] };
  assert.equal(to(same, moved).code, 'unclear_filaments', 'without the list of variants its window reads them by position');
  const kept = to(NAMED(same), moved);
  assert.deepEqual(kept.cfg.filament_colour, SIX.filament_colour);
  assert.ok(kept.report.warnings.some((w) => /several values per filament/.test(w)));
});

test('a row that is there twice counts once; an empty list of variants is none', () => {
  const twice = { ...SIX, filament_extruder_variant: Array(12).fill('Direct Drive High Flow'), nozzle_temperature: SIX.filament_self_index.map((f) => String(200 + +f)) };
  const { cfg } = to(twice, { targetId: 'bambu-p1s' });
  assert.deepEqual(cfg.nozzle_temperature, ['201', '202', '203', '204', '205', '206']);
  assert.deepEqual(cfg.filament_self_index, ['1', '2', '3', '4', '5', '6']);
  // One value differs: which one is meant can't be told.
  assert.equal(to({ ...twice, nozzle_temperature: twice.nozzle_temperature.map((t, i) => (i === 1 ? '260' : t)) }, { targetId: 'bambu-p1s' }).code, 'unclear_filaments');
  assert.equal(to({ ...SIX, extruder_variant_list: [] }, { targetId: 'bambu-p1s' }).cfg.nozzle_temperature.length, 6);
  assert.equal(to({ ...SIX, extruder_variant_list: ['Direct Drive Standard'] }, { targetId: 'bambu-p1s' }).cfg.nozzle_temperature.length, 12);
});

test('Snapmaker Orca\'s own layout is reduced for a Bambu printer too, with nothing moved', () => {
  const flow = V.find((c) => /^Snapmaker Orca 2\.4/.test(c.name));
  const { cfg } = to(flow.config, { targetId: 'bambu-p1s' });
  assert.deepEqual(cfg.nozzle_temperature, ['220', '245']);
  assert.deepEqual(cfg.filament_max_volumetric_speed, ['20', '15']);
  assert.deepEqual(cfg.filament_flow_step_size, ['1', '1']);
});

/** Six filaments, eleven rows: the last one has no High Flow row. */
const ELEVEN = { ...SIX };
for (const k of ['filament_self_index', 'filament_extruder_variant', 'nozzle_temperature']) ELEVEN[k] = SIX[k].slice(0, 11);

test('split into plates for a Bambu printer: each slot keeps the temperature of its own colour', () => {
  const { cfg, report } = to(ELEVEN, { targetId: 'bambu-p1s', plateColours: [0, 1, 2, 3, 4, 5] });
  assert.ok(report.plateColours, 'the plate was reduced to four slots');
  assert.equal(cfg.filament_colour.length, 4);
  assert.deepEqual(cfg.filament_self_index, ['1', '2', '3', '4']);
  cfg.filament_colour.forEach((c, i) => assert.equal(cfg.nozzle_temperature[i], String(201 + SIX.filament_colour.indexOf(c.toUpperCase())), `slot ${i + 1}`));
});

test('eleven values that do not say whose they are: a Bambu printer\'s colours are not moved, split or merged', () => {
  // Lists Bambu Studio's window takes (long enough, equally long), but every entry has the same name.
  const unclear = { ...ELEVEN, filament_extruder_variant: Array(11).fill('Direct Drive Standard') };
  for (const opts of [{ slotMap: [1, 0, 2, 3, 4, 5] }, { plateColours: [0, 1, 2, 3, 4, 5] }, { mergeToSlots: true }]) {
    assert.equal(to(unclear, { targetId: 'bambu-p1s', ...opts }).code, 'unclear_filaments', 'without the list of variants');
    const { cfg, report } = to(NAMED(unclear), { targetId: 'bambu-p1s', ...opts });
    assert.deepEqual(cfg.filament_colour, SIX.filament_colour, JSON.stringify(opts));
    assert.deepEqual(cfg.nozzle_temperature, ELEVEN.nozzle_temperature);
    assert.ok(report.warnings.some((w) => /several values per filament/.test(w)), JSON.stringify(report.warnings));
  }
});

test('split into plates with room for every filament: nothing moves, so a Bambu printer keeps its long lists', () => {
  const { cfg } = to(NAMED(FOUR), { targetId: 'bambu-p1s', plateColours: [0, 2] });
  assert.deepEqual(cfg.nozzle_temperature, FOUR.nozzle_temperature);
  assert.equal(to(FOUR, { targetId: 'bambu-p1s', plateColours: [0, 2] }).cfg.nozzle_temperature.length, 4, 'one each without the list of variants');
});

test('longer lists that hold one value throughout do not stop a colour from moving', () => {
  const { cfg } = to({ filament_colour: ['#FF0000', '#00AA00', '#0000FF'], nozzle_temperature: Array(4).fill('220') }, { targetId: 'bambu-p1s', slotMap: [2, 1, 0] });
  assert.deepEqual(cfg.filament_colour, ['#0000FF', '#00AA00', '#FF0000']);
});

test('a longer list that is not a per-hot-end setting does not stop a colour from moving', () => {
  const { cfg } = to({ ...FOUR, filament_nozzle_map: ['0', '0', '0', '0', '0'] }, { targetId: 'bambu-p1s', slotMap: [1, 0, 2, 3] });
  assert.deepEqual(cfg.nozzle_temperature, ['245', '220', '230', '215']);
});
