#!/usr/bin/env node
/**
 * A Bambu project converted to the Snapmaker U1 by lib/mf-convert.js, sliced by the REAL
 * Snapmaker Orca CLI (bedready.io #137/#138, ported Nov 30; Turki's Business Card report).
 *
 * Unit tests read the converter's output with our own parser. This asks Snapmaker Orca
 * itself, which refused these conversions with "process not compatible with printer"
 * (exit 239) while the process's printer list still named the X1C/X1/P1S/X1E.
 *
 * Run as the Mac's library Convert runs: no installed slicer read by the converter
 * (test/helpers/no-installed-slicer.js stubs lib/orca-db.js), so the U1's machine G-code
 * must come from lib/u1-identity.js.
 *
 *   node scripts/u1-convert-cli-check.mjs            exit 0 when every case slices
 *   ORCA_BIN=/path/to/Snapmaker_Orca node ...         another build
 *
 * Not part of npm test: it needs Snapmaker Orca installed and takes a minute.
 * The fixture is built here (a box), as bedready's slicer-golden does: no third-party model.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// KHAYT_U1_CHECK_NATIVE=1: the desktop's path instead (the installed slicer's presets overlaid).
if (process.env.KHAYT_U1_CHECK_NATIVE !== '1') require('../test/helpers/no-installed-slicer.js');
const { writeZip } = require('../lib/zip-write.js');
const { convert } = require('../lib/mf-convert.js');

const ORCA = process.env.ORCA_BIN || '/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca';
if (!existsSync(ORCA)) { console.error(`Snapmaker Orca not found at ${ORCA} (set ORCA_BIN)`); process.exit(2); }

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/></Types>';
const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';

function boxMesh([x0, y0, z0], [x1, y1, z1]) {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const t = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return `<mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${t.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh>`;
}

/** A two-object Bambu Studio project with the keys a real X1C export carries (the Business Card's). */
function bambuProject({ noFlush } = {}) {
  const objs = [{ at: [100, 120], extruder: 1 }, { at: [150, 120], extruder: 2 }];
  const model = '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources>'
    + objs.map((_, i) => `<object id="${i + 1}" type="model">${boxMesh([0, 0, 0], [20, 20, 6])}</object>`).join('')
    + '</resources><build>' + objs.map((o, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${o.at[0]} ${o.at[1]} 0" printable="1"/>`).join('') + '</build></model>';
  const settings = '<?xml version="1.0" encoding="UTF-8"?><config>' + objs.map((o, i) => `<object id="${i + 1}"><metadata key="name" value="box${i + 1}"/><metadata key="extruder" value="${o.extruder}"/></object>`).join('')
    + '<plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value=""/>' + objs.map((_, i) => `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/></model_instance>`).join('') + '</plate></config>';
  const cfg = {
    printer_model: 'Bambu Lab X1 Carbon', printer_settings_id: 'Bambu Lab X1 Carbon 0.4 nozzle',
    print_settings_id: '0.12mm High Quality @BBL X1C',
    print_compatible_printers: ['Bambu Lab X1 Carbon 0.4 nozzle', 'Bambu Lab X1 0.4 nozzle', 'Bambu Lab P1S 0.4 nozzle', 'Bambu Lab X1E 0.4 nozzle'],
    upward_compatible_machine: ['Bambu Lab P1S 0.4 nozzle', 'Bambu Lab X1E 0.4 nozzle'],
    machine_start_gcode: ';===== machine: X1 =========================\nM17 S\nM104 S[nozzle_temperature_initial_layer]\nG28\n',
    machine_end_gcode: ';===== X1 end\nM104 S0\n',
    printable_area: ['0x0', '256x0', '256x256', '0x256'], printable_height: '250',
    nozzle_diameter: ['0.4'], ooze_prevention: '0', standby_temperature_delta: '-5',
    layer_height: '0.12', filament_colour: ['#FFFFFF', '#000000'], filament_type: ['PLA', 'PLA'],
    filament_settings_id: ['Bambu PLA Basic @BBL X1C', 'Bambu PLA Basic @BBL X1C'],
    nozzle_temperature: ['220', '220'], hot_plate_temp: ['55', '55'],
    // Every real Bambu export carries the purge matrix (n x n). Without one, Snapmaker Orca 2.4.1
    // SEGFAULTS on a multi-filament project (found bisecting this fixture, Nov 30).
    flush_volumes_matrix: ['0', '280', '280', '0'], flush_volumes_vector: ['140', '140', '140', '140'],
  };
  if (noFlush) { delete cfg.flush_volumes_matrix; delete cfg.flush_volumes_vector; }
  return writeZip([
    { name: '[Content_Types].xml', data: CONTENT_TYPES }, { name: '_rels/.rels', data: ROOT_RELS },
    { name: '3D/3dmodel.model', data: model }, { name: 'Metadata/model_settings.config', data: settings },
    { name: 'Metadata/project_settings.config', data: JSON.stringify(cfg) },
  ]);
}

const dir = mkdtempSync(join(tmpdir(), 'khayt-u1-cli-'));
const r = convert(bambuProject(), { targetId: 'snapmaker-u1' });
const input = join(dir, 'business-card-like.3mf');
writeFileSync(input, r.buffer);
const s = spawnSync(ORCA, ['--allow-newer-file', '--slice', '1', '--outputdir', dir, input], { encoding: 'utf8', timeout: 10 * 60 * 1000 });
const log = `${s.stdout || ''}\n${s.stderr || ''}`;
const gcodePath = join(dir, 'plate_1.gcode');
const gcode = existsSync(gcodePath) ? readFileSync(gcodePath, 'utf8') : '';
const problems = [];
if (s.status !== 0) problems.push(`Snapmaker Orca exited ${s.status}${s.signal ? ' (' + s.signal + ')' : ''}`);
if (/not compatible|invalid values?/i.test(log)) problems.push('the slicer complained: ' + (log.match(/.*(not compatible|invalid value).*/i) || [''])[0].trim());
if (!gcode) problems.push('no G-code was written');
for (const mark of ['SET_PURIFIER_MODE', 'SM_PRINT_PREEXTRUDE_FILAMENT', 'WAIT_CHAMBER_TEMP', 'ROUGHLY_CLEAN_NOZZLE_WITH_DISCARD']) if (gcode && !gcode.includes(mark)) problems.push(`the G-code has no ${mark} (not the U1's 2.4.2 start)`);
if (gcode && /machine: X1/.test(gcode)) problems.push('the G-code still has the X1 start');
// ── CASE 2: Bambu text stays editable (bedready.io #145). Snapmaker Orca opens the converted
// file and saves it as its own 3MF (--export-3mf, which needs an ABSOLUTE --outputdir or it writes
// nothing); its model_settings then holds <slic3rpe:text> only for text it understood as editable.
function textProject() {
  const mesh = '<mesh><vertices><vertex x="10" y="-4" z="0"/><vertex x="30" y="-4" z="0"/><vertex x="30" y="6" z="0"/><vertex x="10" y="6" z="0"/><vertex x="10" y="-4" z="2"/><vertex x="30" y="-4" z="2"/><vertex x="30" y="6" z="2"/><vertex x="10" y="6" z="2"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/><triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/><triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/><triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/><triangle v1="3" v2="0" v3="4"/><triangle v1="3" v2="4" v3="7"/></triangles></mesh>';
  const main = '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0" printable="1"/></build></model>';
  const obj = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="2" type="model">${mesh}</object></resources><build/></model>`;
  const rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  const settings = '<?xml version="1.0" encoding="UTF-8"?><config><object id="1"><metadata key="name" value="Card"/><metadata key="extruder" value="1"/><part id="2" subtype="normal_part"><metadata key="name" value="Khayt"/><metadata key="extruder" value="1"/><text_info text="Khayt" font_name="Arial" style_name="Regular" font_size="8" thickness="2" surface_type="0" bold="0" italic="0" boldness="0" skew="0"/></part></object><plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value=""/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate></config>';
  const cfg = { printer_model: 'Bambu Lab X1 Carbon', printer_settings_id: 'Bambu Lab X1 Carbon 0.4 nozzle', print_settings_id: '0.20mm Standard @BBL X1C',
    print_compatible_printers: ['Bambu Lab X1 Carbon 0.4 nozzle'], nozzle_diameter: ['0.4'], filament_colour: ['#FFFFFF'], filament_type: ['PLA'],
    flush_volumes_matrix: ['0'], flush_volumes_vector: ['140', '140'] };
  return writeZip([
    { name: '[Content_Types].xml', data: CONTENT_TYPES }, { name: '_rels/.rels', data: ROOT_RELS },
    { name: '3D/3dmodel.model', data: main }, { name: '3D/_rels/3dmodel.model.rels', data: rels }, { name: '3D/Objects/object_1.model', data: obj },
    { name: 'Metadata/model_settings.config', data: settings }, { name: 'Metadata/project_settings.config', data: JSON.stringify(cfg) },
  ]);
}
const tdir = mkdtempSync(join(tmpdir(), 'khayt-u1-text-'));
const tin = join(tdir, 'text-in.3mf');
writeFileSync(tin, convert(textProject(), { targetId: 'snapmaker-u1' }).buffer);
const tx = spawnSync(ORCA, ['--allow-newer-file', '--outputdir', tdir, '--export-3mf', 'text-out.3mf', tin], { encoding: 'utf8', timeout: 10 * 60 * 1000 });
const tout = join(tdir, 'text-out.3mf');
const { openZip } = require('../lib/zip-read.js');
if (tx.status !== 0 || !existsSync(tout)) problems.push(`text case: Snapmaker Orca did not save the project (exit ${tx.status}${tx.signal ? ' ' + tx.signal : ''})`);
else {
  const ms = openZip(readFileSync(tout)).file('Metadata/model_settings.config');
  const n = ms ? (ms.toString('utf8').match(/<slic3rpe:text\b/g) || []).length : 0;
  if (n !== 1) problems.push(`text case: Snapmaker Orca kept ${n} editable text(s), expected 1 (it dropped the text)`);
}

// ── CASE 3: no purge matrix in the source (a file from elsewhere): Snapmaker Orca 2.4.1
// segfaulted on it; the converter now writes Orca's untuned default (ensureFlushMatrix).
const fdir = mkdtempSync(join(tmpdir(), 'khayt-u1-flush-'));
const fin = join(fdir, 'no-matrix.3mf');
writeFileSync(fin, convert(bambuProject({ noFlush: true }), { targetId: 'snapmaker-u1' }).buffer);
const fx = spawnSync(ORCA, ['--allow-newer-file', '--slice', '1', '--outputdir', fdir, fin], { encoding: 'utf8', timeout: 10 * 60 * 1000 });
if (fx.status !== 0 || !existsSync(join(fdir, 'plate_1.gcode'))) problems.push(`no-matrix case: Snapmaker Orca exited ${fx.status}${fx.signal ? ' (' + fx.signal + ')' : ''}, no G-code`);

// ── CASE 3b: the image tools' U1 projects (lib/hueforge-3mf.js: the layered HueForge print and
// the flat tiles) slice on Snapmaker Orca AND upstream OrcaSlicer when installed (bedready.io #159,
// 2.5.3: a generator upstream does not know, or a 7 x 7 purge matrix for 4 filaments, made it
// keep Snapmaker Orca's start G-code and fail "Not a variable name").
const H = require('../lib/hueforge-3mf.js');
const UPSTREAM_IMG = process.env.UPSTREAM_ORCA_BIN || '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer';
const imgBox = (x0, w, z1) => {
  const v = [[x0, 0, 0], [x0 + w, 0, 0], [x0 + w, w, 0], [x0, w, 0], [x0, 0, z1], [x0 + w, 0, z1], [x0 + w, w, z1], [x0, w, z1]];
  return [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].map((t) => t.map((i) => v[i]));
};
const IMG_FIL = ['#000000', '#808080', '#C0C0C0', '#FFFFFF'];
const images = {
  layered: H.buildU1_3mf({ triangles: imgBox(0, 40, 2.4), layerH: 0.12, filaments: IMG_FIL.map((hex) => ({ hex })),
    bands: IMG_FIL.map((hex, i) => ({ z0: i * 0.6, z1: (i + 1) * 0.6, head: i, hex })) }),
  flat: H.buildFlatU1_3mf({ parts: IMG_FIL.map((hex, i) => ({ triangles: imgBox(i * 15, 10, 1), head: i, hex })), filaments: IMG_FIL.map((hex) => ({ hex })) }),
};
const idir = mkdtempSync(join(tmpdir(), 'khayt-u1-image-'));
const imgSlicers = [['Snapmaker Orca', ORCA]].concat(existsSync(UPSTREAM_IMG) ? [['upstream OrcaSlicer', UPSTREAM_IMG]] : []);
for (const [name, buf] of Object.entries(images)) {
  if (!buf) { problems.push(`image ${name}: not built`); continue; }
  for (const [sn, bin] of imgSlicers) {
    const out = mkdtempSync(join(idir, `${name}-`));
    const f = join(out, `${name}.3mf`);
    writeFileSync(f, buf);
    const ix = spawnSync(bin, ['--allow-newer-file', '--slice', '1', '--outputdir', out, f], { encoding: 'utf8', timeout: 10 * 60 * 1000 });
    if (ix.status !== 0 || !existsSync(join(out, 'plate_1.gcode'))) {
      const why = ((ix.stdout || '') + (ix.stderr || '')).split('\n').filter((l) => /error|Not a variable/i.test(l)).slice(-1)[0] || '';
      problems.push(`image ${name} on ${sn}: exited ${ix.status}, no G-code ${why}`);
    }
  }
}

if (problems.length) {
  console.error(`u1-convert-cli-check: FAILED\n  - ${problems.join('\n  - ')}\n  input and log kept in ${dir}`);
  writeFileSync(join(dir, 'slicer.log'), log);
  process.exit(1);
}
console.log(`u1-convert-cli-check: ok (Snapmaker Orca sliced the converted Bambu project with the U1 2.4.2 start G-code, kept its text editable, sliced one with no purge matrix, and the image tools' projects on ${imgSlicers.map((s) => s[0]).join(" and ")}; ${dir}, ${tdir}, ${fdir}, ${idir})`);
