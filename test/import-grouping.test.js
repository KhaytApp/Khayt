/**
 * Import grouping (lib/import-grouping.js): the six shapes from Turki's own
 * Downloads (Dec 4 2026), names only. The Mac's own Swift port
 * (ImportPlanner.swift) is held to test/fixtures/import-grouping-vectors.json,
 * which the last test below keeps equal to what this rule makes.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('../lib/import-grouping.js');

const f = (path, size = 100000) => ({ path, size });
const byName = (r) => Object.fromEntries(r.groups.map((g) => [g.name, g]));

test('1 · one print, a few parts, flat folder → one model', () => {
  const r = G.plan([
    f('Mystery_machine_Scooby_Doo_Multi_color/GOODesign_Mystery-machine_Underbody.3mf'),
    f('Mystery_machine_Scooby_Doo_Multi_color/GOODesign_Mystery-machine_Tire.stl'),
  ]);
  assert.equal(r.groups.length, 1);
  const g = r.groups[0];
  assert.equal(g.kind, 'parts');
  assert.equal(g.confidence, 'sure');
  assert.equal(g.name, 'Mystery machine Scooby Doo Multi color');
  assert.equal(g.files.length, 2);
  assert.equal(g.groupPath, null);
  assert.equal(r.needsReview, true);
  assert.equal(r.modelCount, 1);
});

test('2 · one big print: parts in STLs/, renders, a short note, a long text → one model', () => {
  const files = [];
  for (const p of ['tongue', 'nail1', 'nail2', 'leg_cut', 'arm_left', 'arm_right', 'head', 'tail_flame', 'body_front', 'body_back'])
    files.push(f(`Life Size Charmander/STLs/Charmander_${p}.stl`));
  files.push(f('Life Size Charmander/Renders/front.jpg'), f('Life Size Charmander/Renders/side.jpg'));
  files.push(f('Life Size Charmander/We updated the STLs.txt', 2048));
  files.push(f('Life Size Charmander/Assembly guide.pdf', 840000));
  const r = G.plan(files);
  assert.equal(r.groups.length, 1);
  const g = r.groups[0];
  assert.equal(g.name, 'Life Size Charmander');
  assert.equal(g.kind, 'parts');
  assert.equal(g.confidence, 'sure');
  assert.equal(g.files.length, 10);
  assert.deepEqual(g.pictures, ['Life Size Charmander/Renders/front.jpg', 'Life Size Charmander/Renders/side.jpg']);
  assert.deepEqual(g.notes, ['Life Size Charmander/We updated the STLs.txt']);
  assert.deepEqual(g.leftInFolder, ['Life Size Charmander/Assembly guide.pdf']);
  assert.equal(r.modelCount, 1);
});

test('2b · a note over 8 KB is left in the folder, not appended', () => {
  const r = G.plan([
    f('Gojo/head.stl'), f('Gojo/body.stl'), f('Gojo/readme.txt', 9000),
  ]);
  assert.deepEqual(r.groups[0].notes, []);
  assert.deepEqual(r.groups[0].leftInFolder, ['Gojo/readme.txt']);
});

test('3 · a collection: each subfolder one print with its parts, the top folder the group', () => {
  const root = 'city-streets-30-unique-pieces-model_files';
  const r = G.plan([
    f(`${root}/A2CDL_Straight/A2CDL_Straight_body.stl`),
    f(`${root}/A2CDL_Straight/A2CDL_Straight_complete.stl`),
    f(`${root}/C1TDL_Small_X_Crossroad/C1TDL_Small_X_Crossroad_body.stl`),
    f(`${root}/C1TDL_Small_X_Crossroad/C1TDL_Small_X_Crossroad_line_1.stl`),
    f(`${root}/C1TDL_Small_X_Crossroad/C1TDL_Small_X_Crossroad_complete.stl`),
    f(`${root}/instructions.pdf`, 2100000),
  ]);
  const g = byName(r);
  assert.equal(r.groups.length, 2);
  for (const name of ['A2CDL Straight', 'C1TDL Small X Crossroad']) {
    assert.equal(g[name].kind, 'parts', name);
    assert.equal(g[name].groupPath, 'city streets 30 unique pieces', name);
  }
  assert.deepEqual(g['C1TDL Small X Crossroad'].whole, [`${root}/C1TDL_Small_X_Crossroad/C1TDL_Small_X_Crossroad_complete.stl`]);
  assert.deepEqual(r.leftInFolder, [`${root}/instructions.pdf`]);
  assert.equal(r.modelCount, 2);
});

test('4 · a kit: numbered parts of one machine → one model', () => {
  const r = G.plan([
    f('MainParts_stls/obj_22_GuideRail.stp.stl'),
    f('MainParts_stls/obj_29_LevelingKnob_0.2.stp.stl'),
    f('MainParts_stls/obj_3_Base.stp.stl'),
    f('MainParts_stls/obj_7_Spindle.stp.stl'),
  ]);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].kind, 'parts');
  assert.equal(r.groups[0].confidence, 'sure');
  assert.equal(r.groups[0].why, 'kit-numbers');
  assert.equal(r.groups[0].name, 'MainParts');
});

test('5 · a catalogue of accessories: one model per subfolder, grouped', () => {
  const root = 'Gridcube Accessories ';
  const r = G.plan([
    f(`${root}/Hinged Grid Cube/Hinged_Grid_Cube.stl`),
    f(`${root}/Paint Storage/Paint_Storage_Rack.stl`),
    f(`${root}/Pegboard/Pegboard.stl`),
  ]);
  assert.equal(r.groups.length, 3);
  for (const g of r.groups) {
    assert.equal(g.kind, 'single');
    assert.equal(g.groupPath, 'Gridcube Accessories');
  }
  assert.equal(r.needsReview, true);   // a collection is made
  assert.equal(r.modelCount, 3);
});

test('5b · a folder NAMED like a pack, files with no shared name: unsure, Keep separate by default', () => {
  const r = G.plan([
    f('Keychain Pack/falcon.stl'), f('Keychain Pack/camel.stl'), f('Keychain Pack/palm.stl'), f('Keychain Pack/dallah.stl'),
  ]);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].confidence, 'unsure');
  assert.equal(G.choiceOf(r.groups[0], {}), 'separate');
  assert.equal(r.modelCount, 4);
  assert.equal(G.modelCount(r, { [r.groups[0].key]: 'combine' }), 1);
});

test('6 · a zip, unpacked by the app: the same rules (parts without a shared stem are unsure)', () => {
  const r = G.plan([
    f('Satoru Gojo Stls/head.stl'), f('Satoru Gojo Stls/body.stl'), f('Satoru Gojo Stls/hair_a.stl'), f('Satoru Gojo Stls/hair_b.stl'),
  ]);
  assert.equal(r.groups.length, 1);
  const g = r.groups[0];
  assert.equal(g.kind, 'parts');
  // head, body, hair_a, hair_b: part words — one figure.
  assert.equal(g.confidence, 'sure');
  assert.equal(g.name, 'Satoru Gojo');
});

test('6b · the zip inside its named folder: the model takes the outer name, no collection of one', () => {
  const r = G.plan([
    f('Satoru_Gojo_Chibi/Satoru Gojo Stls/head.stl'), f('Satoru_Gojo_Chibi/Satoru Gojo Stls/body.stl'),
    f('Satoru_Gojo_Chibi/Satoru Gojo Stls/hair_a.stl'),
  ]);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].name, 'Satoru Gojo Chibi');
  assert.equal(r.groups[0].groupPath, null);
  assert.equal(r.modelCount, 1);
});

test('variants: the same print in versions → a stack of separate records', () => {
  const r = G.plan([f('Dragon/dragon_v1.stl'), f('Dragon/dragon_v2.stl'), f('Dragon/dragon_presupported.stl')]);
  assert.equal(r.groups[0].kind, 'variants');
  assert.equal(r.modelCount, 3);
});

test('loose files in Downloads stay separate, and need no review', () => {
  const r = G.plan([f('Downloads/benchy.stl'), f('Downloads/calibration_cube.stl'), f('Downloads/vase.3mf')]);
  assert.equal(r.groups.length, 3);
  for (const g of r.groups) assert.equal(g.kind, 'single');
  assert.equal(r.needsReview, false);
  assert.equal(r.modelCount, 3);
});

test('every folder one model: no review — imported as today (frame E)', () => {
  const r = G.plan([f('Downloads/benchy.stl')]);
  assert.equal(r.needsReview, false);
});

test('choiceKey: the folder and its file SET — order does not matter, a change does', () => {
  const a = G.choiceKey('/Users/x/Downloads/Gojo', ['head.stl', 'body.stl']);
  assert.equal(a, G.choiceKey('/Users/x/Downloads/Gojo', ['body.stl', 'head.stl']));
  assert.notEqual(a, G.choiceKey('/Users/x/Downloads/Gojo', ['body.stl', 'head.stl', 'hair.stl']));
  assert.notEqual(a, G.choiceKey('/Users/x/Downloads/Other', ['head.stl', 'body.stl']));
  assert.match(a, /^[0-9a-f]{8}$/);
});

test('2,318 files plan in well under a second', () => {
  const files = [];
  for (let i = 0; i < 2318; i++) files.push(f(`Downloads/pack ${i % 60}/sub ${i % 7}/model_${i}_part.stl`));
  const t = Date.now();
  G.plan(files);
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
});

// ── The shared vectors: the Mac's Swift ImportPlanner reads the same file ──────
test('the fixture is what the rule makes today (scripts/import-grouping-vectors.js)', () => {
  const { build } = require('../scripts/import-grouping-vectors.js');
  const onDisk = JSON.parse(require('node:fs').readFileSync(
    require('node:path').join(__dirname, 'fixtures/import-grouping-vectors.json'), 'utf8'));
  // A rule change without a regenerated fixture would leave the Mac proving
  // itself against yesterday's answers.
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(build())));
  assert.ok(onDisk.cases.length >= 14);
});
