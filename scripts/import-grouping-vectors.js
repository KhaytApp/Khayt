#!/usr/bin/env node
/**
 * Writes test/fixtures/import-grouping-vectors.json: each case's files (names
 * and sizes only) and the EXACT plan lib/import-grouping.js makes of them,
 * plus model counts under given choices and choice keys.
 *
 * The desktop's node test and the Mac's Swift port (ImportGrouping.swift)
 * both read the fixture, so the two apps import a folder the same way — the
 * parity is the vectors, not a shared runtime (Turki, Dec 4: "Mac should have
 * Mac code").
 *
 *   node scripts/import-grouping-vectors.js        rewrite the fixture
 *
 * Re-run it only when the RULE changes on purpose; the node test fails if the
 * lib and the fixture disagree.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const G = require('../lib/import-grouping.js');

const f = (p, size = 100000) => ({ path: p, size });
const city = 'city-streets-30-unique-pieces-model_files';
const charm = [];
for (const p of ['tongue', 'nail1', 'nail2', 'leg_cut', 'arm_left', 'arm_right', 'head', 'tail_flame', 'body_front', 'body_back'])
  charm.push(f(`Life Size Charmander/STLs/Charmander_${p}.stl`));

const CASES = [
  { name: '1 · one print, a few parts, flat folder', files: [
    f('Mystery_machine_Scooby_Doo_Multi_color/GOODesign_Mystery-machine_Underbody.3mf'),
    f('Mystery_machine_Scooby_Doo_Multi_color/GOODesign_Mystery-machine_Tire.stl')] },
  { name: '2 · one big print: parts in STLs/, renders, a short note, a long text', files: [...charm,
    f('Life Size Charmander/Renders/front.jpg'), f('Life Size Charmander/Renders/side.jpg'),
    f('Life Size Charmander/We updated the STLs.txt', 2048), f('Life Size Charmander/Assembly guide.pdf', 840000)] },
  { name: '2b · a note over 8 KB is left in the folder', files: [
    f('Gojo/head.stl'), f('Gojo/body.stl'), f('Gojo/readme.txt', 9000)] },
  { name: '3 · a collection: each subfolder one print with its parts', files: [
    f(`${city}/A2CDL_Straight/A2CDL_Straight_body.stl`), f(`${city}/A2CDL_Straight/A2CDL_Straight_complete.stl`),
    f(`${city}/C1TDL_Small_X_Crossroad/C1TDL_Small_X_Crossroad_body.stl`),
    f(`${city}/C1TDL_Small_X_Crossroad/C1TDL_Small_X_Crossroad_line_1.stl`),
    f(`${city}/C1TDL_Small_X_Crossroad/C1TDL_Small_X_Crossroad_complete.stl`),
    f(`${city}/instructions.pdf`, 2100000)] },
  { name: '4 · a kit: numbered parts of one machine', files: [
    f('MainParts_stls/obj_22_GuideRail.stp.stl'), f('MainParts_stls/obj_29_LevelingKnob_0.2.stp.stl'),
    f('MainParts_stls/obj_3_Base.stp.stl'), f('MainParts_stls/obj_7_Spindle.stp.stl')] },
  { name: '5 · a catalogue of accessories', files: [
    f('Gridcube Accessories /Hinged Grid Cube/Hinged_Grid_Cube.stl'),
    f('Gridcube Accessories /Paint Storage/Paint_Storage_Rack.stl'),
    f('Gridcube Accessories /Pegboard/Pegboard.stl')] },
  { name: '5b · a folder named like a pack: unsure', files: [
    f('Keychain Pack/falcon.stl'), f('Keychain Pack/camel.stl'), f('Keychain Pack/palm.stl'), f('Keychain Pack/dallah.stl')],
    counts: [{ choices: {}, n: 4 }, { choices: { 'Keychain Pack': 'combine' }, n: 1 }] },
  { name: '6 · a zip, unpacked by the app', files: [
    f('Satoru Gojo Stls/head.stl'), f('Satoru Gojo Stls/body.stl'), f('Satoru Gojo Stls/hair_a.stl'), f('Satoru Gojo Stls/hair_b.stl')] },
  { name: '6b · the zip inside its named folder', files: [
    f('Satoru_Gojo_Chibi/Satoru Gojo Stls/head.stl'), f('Satoru_Gojo_Chibi/Satoru Gojo Stls/body.stl'),
    f('Satoru_Gojo_Chibi/Satoru Gojo Stls/hair_a.stl')] },
  { name: 'variants: the same print in versions', files: [
    f('Dragon/dragon_v1.stl'), f('Dragon/dragon_v2.stl'), f('Dragon/dragon_presupported.stl')] },
  { name: 'loose files in Downloads', files: [
    f('Downloads/benchy.stl'), f('Downloads/calibration_cube.stl'), f('Downloads/vase.3mf')] },
  { name: 'one loose file: no review', files: [f('Downloads/benchy.stl')] },
  { name: 'many unrelated files in a named folder: unsure', files: Array.from({ length: 45 },
    (_, i) => f(`Big Folder/${['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india'][i % 9]}${i}.stl`)) },
  { name: 'Arabic-Indic digits are not \\d to JS: one print in parts, not two versions', files: [
    f('تنين/تنين ١.stl'), f('تنين/تنين ٢.stl')] },
  { name: 'a folder named only in Arabic-Indic digits names something', files: [
    f('٢٠٢٤/head.stl'), f('٢٠٢٤/body.stl')] },
  { name: 'Arabic-Indic digits in a leading number and a site id stay', files: [
    f('٠١ - قلعة-١٢٣٤٥٦٧/برج.stl'), f('٠١ - قلعة-١٢٣٤٥٦٧/سور.stl')] },
  { name: 'a case-only tie sorts lowercase first, as localeCompare does', files: [
    f('Kit/Part.stl'), f('Kit/part.stl'), f('Kit/PART.stl')] },
  { name: 'Windows paths with backslashes and leading slashes', files: [
    f('\\\\Gift Box\\lid.stl'), f('/Gift Box\\base.stl'), f('Gift Box\\note.txt', 120)] },
  { name: 'sizes that are not numbers', files: [
    f('Lamp/shade.stl', 'abc'), f('Lamp/base.stl', null), f('Lamp/readme.txt', '200'), f('Lamp/long.txt', 'x')] },
  { name: 'U+FEFF counts as space to JS, U+0085 does not', files: [
    f('\ufeffFrog\ufeff/leg.stl'), f('\ufeffFrog\ufeff/body.stl'), f('Toad\u0085/leg.stl'), f('Toad\u0085/body.stl')] },
  { name: 'decorated folder names are cleaned', files: [
    f('[FDM] 01 - Dragon+Rider-1234567/Dragon_body.stl'), f('[FDM] 01 - Dragon+Rider-1234567/Dragon_wing_left.stl')] },
];

const KEYS = [
  { root: '/Users/x/Downloads/Gojo', names: ['head.stl', 'body.stl'] },
  { root: '/Users/x/Downloads/Gojo', names: ['body.stl', 'head.stl', 'hair.stl'] },
  { root: '', names: [] },
  { root: '/Users/x/تنزيلات/قلعة', names: ['برج.stl'] },
];

function build() {
  return {
    note: 'Generated by scripts/import-grouping-vectors.js from lib/import-grouping.js. Read by test/import-grouping.test.js and the Mac\'s ImportGroupingVectorTests.',
    cases: CASES.map((c) => {
      const plan = G.plan(c.files);
      const out = { name: c.name, files: c.files, plan };
      if (c.counts) out.counts = c.counts.map((k) => ({ choices: k.choices, n: G.modelCount(plan, k.choices) }));
      return out;
    }),
    choiceKeys: KEYS.map((k) => ({ ...k, key: G.choiceKey(k.root, k.names) })),
  };
}

if (require.main === module) {
  const file = path.join(__dirname, '..', 'test/fixtures/import-grouping-vectors.json');
  fs.writeFileSync(file, JSON.stringify(build(), null, 1) + '\n');
  console.log('wrote', path.relative(process.cwd(), file));
}
module.exports = { build };
