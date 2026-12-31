'use strict';
/**
 * A file without a start code never goes to a printer, whoever made it (Dev Hub, Dec 24 2026). 4.17.1 could
 * slice for a Bambu Lab with only Bambu Studio's basic one, send it and start it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
for (const f of ['color-mix', 'loaded-colours', 'print-fit', 'printer-upload', 'gcode-parse', 'printer-activity', 'auto-dispatch']) require('../lib/' + f + '.js');
const SP = require('../lib/slicer-project.js');
const SC = require('../lib/send-checks.js');
const F = require('../lib/main/send-facts.js');
const { writeZip } = require('../lib/zip-write.js');
const V = require('./fixtures/file-start-vectors.json');

for (const c of V.starts) test(`starts: ${c.why}`, () => assert.equal(SP.fileStart(c.gcode), c.start));
for (const c of V.rule) {
  test(`rule: ${c.why}`, () => {
    const r = SC.sendRule(c), hit = r.blocked.filter((f) => f.code === 'no-start-code');
    assert.deepEqual(hit, c.stopped ? [{ code: 'no-start-code', severity: 'block', start: c.file.startCode }] : []);
    if (c.stopped) assert.deepEqual([r.send, r.start], [false, false]);
  });
}
test('the shared file is what its script writes', () => { execFileSync(process.execPath, [path.join(__dirname, '../scripts/write-file-start-vectors.js'), '--check']); });

test('a real file on the disk, a plate in a 3MF and one too long to read whole all say it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const faulty = V.starts.find((c) => c.start === 'bare').gcode;
  const put = (n, d) => { const p = path.join(dir, n); fs.writeFileSync(p, d); return p; };
  assert.equal((await F.readFacts(put('a.gcode', faulty))).startCode, 'bare');
  const plate = writeZip([{ name: '3D/3dmodel.model', data: '<model/>' }, { name: 'Metadata/plate_1.gcode', data: faulty }]);
  assert.equal((await F.readFacts(put('a.gcode.3mf', plate))).startCode, 'bare');
  const long = Buffer.alloc(F.WHOLE_MAX + 5, 'G1 X1 Y1 E9\n');
  assert.equal((await F.readFacts(put('long.gcode', long))).startCode, 'none');
  // Its first extrusion isn't in the part that was read: nothing is said, though the end holds one.
  const late = Buffer.concat([Buffer.alloc(F.WHOLE_MAX, 'G1 X1 Y1\n'), Buffer.from('G1 X1 Y1 E9\n')]);
  assert.equal((await F.readFacts(put('late.gcode', late))).startCode, null);
  const r = await F.sendJudge({ name: 'P1S', printerModelName: 'Bambu Lab P1S', printerApi: { type: 'bambu' } }, 'a.gcode', { route: 'window', seen: true })(Buffer.from(faulty), true);
  assert.ok(r.refuse.some((f) => f.code === 'no-start-code'), 'asked again of the very bytes that go');
});

test('Khayt\'s own slice: the start code it put in is the one that came out', () => {
  const own = 'M104 S{first_layer_temperature[0]}\nG28 ; home\n\nSTART "A"';
  // As the slicers repeat it: on one line, quotes escaped.
  const file = (v) => `G28\n; machine_start_gcode = ${v}\n`;
  assert.equal(SP.startCodeKept({ machine_start_gcode: own }, file('M104 S{first_layer_temperature[0]}\\nG28 ; home\\n\\nSTART \\"A\\"')), true);
  assert.equal(SP.startCodeKept({ machine_start_gcode: [own] }, file('G28 ; home all axes\\nG1 Z5 F5000 ; lift nozzle\\n')), false);
  assert.equal(SP.startCodeKept({ machine_start_gcode: own }, 'G28\n'), false, 'the slicer says nothing about it');
  assert.equal(SP.startCodeKept({ machine_start_gcode: '' }, 'G28\n'), true, 'none was put in');
  assert.equal(SP.startCodeKept(null, 'G28\n'), true);
});

test('a project for a Bambu Lab with only the start code all of them share has none of its own', () => {
  const generic = /machine_start_gcode = (.*)/.exec(V.starts.find((c) => c.start === 'generic').gcode)[1];
  assert.equal(generic.replace(/\\n/g, '\n').length, 577);
  assert.equal(SP.startCodeProblem({ printer_model: 'Bambu Lab P1S', machine_start_gcode: generic.replace(/\\n/g, '\n') }), 'missing');
  assert.equal(SP.startCodeProblem({ printer_model: 'Bambu Lab P1S', machine_start_gcode: generic.replace(/\\n/g, '\n') + '\nG4 S1' }), null);
});
