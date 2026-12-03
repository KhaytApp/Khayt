'use strict';
/**
 * Bambu text stays editable in an Orca-family slicer (bedready.io #145, the BedReady lane's
 * finding for Turki's Business Card, Nov 30): Orca discards Bambu's <text_info>, so its own
 * <slic3rpe:shape> + <slic3rpe:text> pair is written right after it, the shape's transform the
 * centre of the part mesh's bounding box. Proved on the real CLI by scripts/u1-convert-cli-check.mjs.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/no-installed-slicer');
const { writeZip } = require('../lib/zip-write');
const { openZip } = require('../lib/zip-read');
const { convert, addOrcaEditableText } = require('../lib/mf-convert');

// The text part's mesh, in its own object file, spanning x 10..30, y -4..6, z 0..2: centre 20 1 1.
const TEXT_MESH = '<mesh><vertices><vertex x="10" y="-4" z="0"/><vertex x="30" y="-4" z="0"/><vertex x="30" y="6" z="0"/><vertex x="10" y="6" z="2"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="2" v3="3"/></triangles></mesh>';
const MAIN = '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0" printable="1"/></build></model>';
const OBJ = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="2" type="model">${TEXT_MESH}</object></resources><build/></model>`;
const TEXT_INFO = '<text_info text="Turki &amp; Co" font_name="HarmonyOS Sans SC" style_name="Bold" font_size="8" thickness="2" surface_type="0" bold="1" italic="0" boldness="0" skew="0"/>';
const SETTINGS = (inner = TEXT_INFO) => `<?xml version="1.0" encoding="UTF-8"?><config><object id="1"><metadata key="name" value="Card"/><metadata key="extruder" value="1"/><part id="2" subtype="normal_part"><metadata key="name" value="text"/>${inner}</part></object><plate><metadata key="plater_id" value="1"/></plate></config>`;
const file = (settings = SETTINGS()) => writeZip([
  { name: '3D/3dmodel.model', data: MAIN },
  { name: '3D/Objects/object_1.model', data: OBJ },
  { name: 'Metadata/model_settings.config', data: settings },
  { name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Bambu Lab X1 Carbon', printer_settings_id: 'Bambu Lab X1 Carbon 0.4 nozzle', nozzle_diameter: ['0.4'], filament_colour: ['#FFFFFF'], filament_type: ['PLA'] }) },
]);
const settingsOf = (r) => openZip(r.buffer).file('Metadata/model_settings.config').toString('utf8');

test('Bambu -> U1: each text part gains Orca\'s pair right AFTER text_info, centred on its own mesh', () => {
  const r = convert(file(), { targetId: 'snapmaker-u1' });
  const xml = settingsOf(r);
  const at = xml.indexOf('<text_info'), shape = xml.indexOf('<slic3rpe:shape'), text = xml.indexOf('<slic3rpe:text');
  assert.ok(at >= 0 && shape > at && text > shape, 'text_info kept, then shape, then text');
  assert.match(xml, /<slic3rpe:shape scale="1" depth="2" transform="1 0 0 0 1 0 0 0 1 20 1 1" \/>/);
  assert.match(xml, /<slic3rpe:text text="Turki &amp; Co" style_name="Bold" font_descriptor="HarmonyOS Sans SC" font_descriptor_type="undefined" line_height="8" horizontal="center" vertical="middle" family="HarmonyOS Sans SC" weight="bold" \/>/);
  assert.ok(xml.indexOf('</part>') > text, 'inside the same part');
  assert.equal(r.report.editableText, 1);
});

test('surface text, italics, boldness and skew carry over; per-glyph surface text says so', () => {
  const r = addOrcaEditableText(SETTINGS('<text_info text="A" font_name="F" font_size="5" thickness="1" surface_type="3" bold="0" italic="1" boldness="0.5" skew="0.2"/>'), () => null);
  assert.equal(r.count, 1);
  assert.match(r.xml, /use_surface="1"/);
  assert.match(r.xml, /boldness="0\.5" skew="0\.2" per_glyph="1"/);
  assert.match(r.xml, /style="italic"/);
  assert.doesNotMatch(r.xml, /weight="bold"/);
  assert.match(r.xml, /transform="1 0 0 0 1 0 0 0 1 0 0 0"/, 'no mesh to read: the identity, still editable');
});

test('a part that already has Orca\'s text is left alone; a Bambu target keeps text_info alone', () => {
  const both = SETTINGS(TEXT_INFO + '<slic3rpe:shape scale="1" depth="2" transform="1 0 0 0 1 0 0 0 1 0 0 0" /><slic3rpe:text text="x" />');
  assert.equal(addOrcaEditableText(both, () => null).count, 0);
  const bambu = settingsOf(convert(file(), { targetId: 'bambu-p1s' }));
  assert.doesNotMatch(bambu, /slic3rpe:/);
  assert.match(bambu, /<text_info /);
});

test('a file with no text is not touched', () => {
  const plain = SETTINGS('');
  assert.deepEqual(addOrcaEditableText(plain, () => null), { xml: plain, count: 0 });
});
