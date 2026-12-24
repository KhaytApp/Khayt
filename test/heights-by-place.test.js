'use strict';
/**
 * Variable layer heights that name objects by id (Snapmaker Orca 2.4.1 and later). Every other slicer
 * reads the number as a place, so Khayt writes places (lib/mf-convert.js heightsByPlace) or stops.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/no-installed-slicer');
const { convert, convertMembers, heightsByPlace } = require('../lib/mf-convert');
const { withoutExecutedKeys } = require('../lib/main/orca-project');
const { openZip } = require('../lib/zip-read');
const { writeZip } = require('../lib/zip-write');

for (const v of require('./fixtures/heights-by-place-vectors.json')) {
  test(`heights by place: ${v.name}`, () => assert.deepEqual(heightsByPlace(v.text, v.model), v.expect));
}

const MESH = '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="10"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>';
const MODEL = `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model">${MESH}</object><object id="2" type="model">${MESH}</object></resources><build><item objectid="2"/><item objectid="1"/></build></model>`;
/** Object 1 stands second on the plate, object 2 first: read as places, the two profiles change objects. */
const members = (ids = [1, 2]) => [
  { name: '3D/3dmodel.model', data: Buffer.from(MODEL) },
  { name: 'Metadata/project_settings.config', data: Buffer.from(JSON.stringify({ printer_model: 'Snapmaker U1', layer_height: 0.2, filament_colour: ['#FF0000'] })) },
  { name: 'Metadata/layer_heights_profile.txt', data: Buffer.from(`layer_heights_profile_format_version=2\nobject_id=${ids[0]}|0;0.1;10;0.1\nobject_id=${ids[1]}|0;0.3;10;0.3\n`) },
];
const PLACES = 'object_id=2|0;0.1;10;0.1\nobject_id=1|0;0.3;10;0.3\n';
/** One number for two objects, each in a file of its own. */
const TWICE = members().map((m) => (/3dmodel/.test(m.name) ? { ...m, data: Buffer.from(MODEL.replace('<item objectid="2"/>', '<item objectid="1" p:path="/3D/b.model"/>')) } : m));
const heights = (buf) => openZip(buf).file('Metadata/layer_heights_profile.txt').toString('utf8');

for (const targetId of ['snapmaker-u1', 'bambu-p1s']) {
  test(`converting for ${targetId} keeps each object's own heights`, () => {
    const r = convert(writeZip(members()), { targetId });
    assert.equal(r.ok, true, r.error);
    assert.equal(heights(r.buffer), PLACES);
    assert.equal(convert(writeZip(TWICE), { targetId }).code, 'unclear_heights');
    const gone = convert(writeZip(members([7, 8])), { targetId });
    assert.equal(openZip(gone.buffer).file('Metadata/layer_heights_profile.txt'), null, 'no line left: no file');
    const said = (z) => z.report.notices.some((n) => n.code === 'heights_left_out');
    assert.deepEqual([said(gone), said(r)], [true, false], 'and that is said');
  });
}

/** Which object's heights each slicer uses, as its bbs_3mf.cpp reads the file: { object id: heights }. */
function readAs(slicer, text) {
  const build = ['2', '1']; // MODEL's
  const byId = slicer === 'Snapmaker Orca 2.4.1' && /^layer_heights_profile_format_version=([2-9]|\d\d)/.test(text);
  const out = {};
  for (const [, n, heights] of text.matchAll(/^object_id=(\d+)\|(.*)$/gm)) {
    const id = byId ? n : build[Number(n) - 1];
    if (id) out[id] = heights;
  }
  return out;
}
test('what Khayt writes is right in Snapmaker Orca 2.4.0 and older (places), and in 2.4.1 and newer (ids, but only with the version line)', () => {
  const right = { 1: '0;0.1;10;0.1', 2: '0;0.3;10;0.3' };
  const came = members()[2].data.toString('utf8');
  assert.deepEqual(readAs('Snapmaker Orca 2.4.1', came), right);
  assert.notDeepEqual(readAs('Snapmaker Orca 2.4.0', came), right, 'the file as it came: the objects swap heights');
  const ours = heights(convert(writeZip(members()), { targetId: 'snapmaker-u1' }).buffer);
  assert.doesNotMatch(ours, /format_version/);
  for (const slicer of ['Snapmaker Orca 2.4.0', 'Snapmaker Orca 2.4.1', 'Bambu Studio']) assert.deepEqual(readAs(slicer, ours), right, slicer);
});

test('the Mac hands over only the build list of a large model', () => {
  const ms = members();
  ms[0] = { name: ms[0].name, build: /<build>.*<\/build>/.exec(MODEL)[0] };
  const r = convertMembers(ms, { targetId: 'bambu-p1s' });
  if (r.ok) assert.equal(String(r.members.find((m) => /layer_heights/.test(m.name)).data), PLACES);
  else assert.notEqual(r.code, 'unclear_heights');
});

test('the copy a slicer is given has them by place; the shop\'s file is not touched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-heights-'));
  try {
    const modelPath = path.join(dir, 'a.3mf'), outPath = path.join(dir, 'b.3mf');
    const src = writeZip(members());
    fs.writeFileSync(modelPath, src);
    const r = withoutExecutedKeys({ modelPath, outPath });
    assert.deepEqual([r.ok, r.path], [true, outPath]);
    assert.equal(heights(fs.readFileSync(outPath)), PLACES);
    assert.ok(fs.readFileSync(modelPath).equals(src));
    fs.writeFileSync(modelPath, writeZip(TWICE));
    const no = withoutExecutedKeys({ modelPath, outPath });
    assert.deepEqual([no.ok, no.said], [false, [{ key: 'conv.unclear_heights' }]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
