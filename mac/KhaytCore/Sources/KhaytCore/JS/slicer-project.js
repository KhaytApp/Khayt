(function (global) {
  'use strict';
  /*
   * ── A MODEL WITH NO SETTINGS, SLICED BY AN ORCA FORK, AS A PROJECT ─────────
   *
   * Snapmaker Orca 2.4.1's command line segfaults whenever presets are handed
   * to it by flag: `--load-settings` alone, or with `--load-filaments`, its own
   * bundled presets included. Reproduced on Nov 27 2026 on a U1 STL (network
   * denied, copied --datadir): exit 139 in under a second, no G-code, every
   * time. The same three presets inside a project 3MF's
   * `Metadata/project_settings.config`, sliced with the plain `--slice 0`,
   * gave 4 MB of G-code in two seconds. A loose STL given beside a
   * settings-only 3MF is refused (exit 250), so the model has to go INSIDE.
   *
   * So a model that needs presets (lib/slicer-presets.js needsPresets) is
   * never sliced with preset flags. It becomes a project:
   *   - an STL: a new 3MF holding its mesh, standing on the printer's bed,
   *     plus the settings;
   *   - a 3MF with no project settings: the same file with
   *     `Metadata/project_settings.config` ADDED, every other member kept
   *     byte for byte (the creator's objects, plates and per-object settings);
   *   - anything else (OBJ, STEP…): no project can be made here, so the
   *     caller says so rather than crash the slicer.
   *
   * Pure and JavaScriptCore-safe. The caller reads and writes files and does
   * the zipping (Node's zlib on the desktop, ZipWrite on the Mac). The Mac
   * writes the mesh XML itself, streaming, so a 300 MB STL never crosses into
   * JavaScript; Parity tests hold its output to `modelXml` here.
   */

  const CONFIG_MEMBER = 'Metadata/project_settings.config';
  const MODEL_MEMBER = '3D/3dmodel.model';

  const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    + '</Types>';
  const RELS = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
    + '</Relationships>';
  const MODEL_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
    + '<resources>\n<object id="1" type="model">\n<mesh>\n';
  const MODEL_TAIL = '</mesh>\n</object>\n</resources>\n<build>\n<item objectid="1"/>\n</build>\n</model>\n';

  /**
   * The start of a model file as Bambu Studio must find it to use the settings beside it: from any file
   * not signed "BambuStudio-…" it takes the shapes and drops the settings, without a word, on its command
   * line too (2.9, Dec 24 2026). OrcaSlicer trusts that signature as well. `head`: the text up to and
   * past the <model> tag. Unchanged when the settings are for another maker's printer.
   */
  function signedForBambu(head, settingsJson) {
    let model = '';
    try { model = String(JSON.parse(settingsJson).printer_model || ''); } catch (_) { return head; }
    if (!/^Bambu ?Lab\b/i.test(model)) return head;
    const said = /(<metadata\s+name="Application"[^>]*>)([^<]*)(?=<\/metadata>)/.exec(head);
    if (said && /^BambuStudio-/.test(said[2].trim())) return head;
    const by = 'BambuStudio-02.01.01.52';
    return said ? head.slice(0, said.index) + said[1] + by + head.slice(said.index + said[0].length)
      : head.replace(/<model\b[^>]*>/, (tag) => `${tag}<metadata name="Application">${by}</metadata>`);
  }

  /**
   * What to slice instead of `modelPath`: 'stl' (build a project), 'add-config'
   * (a 3MF with no project settings: add them), 'replace-config' (a project
   * whose settings this slicer refuses — `foreign`, from slicer-presets.js
   * `foreignProject`: the same mesh, the slicer's own settings), 'as-is' (a
   * project that has its own settings), or 'unsupported' (no project can be
   * made from it).
   */
  function plan(modelPath, entries, foreign) {
    const p = String(modelPath || '').toLowerCase();
    if (/\.stl$/.test(p)) return 'stl';
    if (/\.3mf$/.test(p)) {
      const has = Array.isArray(entries) && entries.some((n) => /(^|\/)metadata\/project_settings\.config$/i.test(String(n)));
      if (!has) return 'add-config';
      return foreign === true ? 'replace-config' : 'as-is';
    }
    return 'unsupported';
  }

  /** The centre of the printer's printable area, from the machine preset; [x, y] mm. */
  function bedCentre(machine) {
    const area = machine && Array.isArray(machine.printable_area) ? machine.printable_area : [];
    const pts = area.map((s) => String(s).split('x').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
    if (!pts.length) return [128, 128];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  }

  /** A coordinate as the model XML writes it: at most 4 decimals, no trailing zeros, no "-0". */
  function num(v) {
    let s = (Math.round(v * 10000) / 10000).toFixed(4).replace(/\.?0+$/, '');
    if (s === '-0') s = '0';
    return s;
  }

  /**
   * How far to move a mesh so its footprint is centred on `centre` and its
   * lowest point is on the bed, from its bounding box ({min:[x,y,z], max:[x,y,z]},
   * as lib/stl-parse.js measures it without keeping triangles).
   */
  function offsetFor(bbox, centre) {
    const min = bbox && Array.isArray(bbox.min) ? bbox.min : [0, 0, 0];
    const max = bbox && Array.isArray(bbox.max) ? bbox.max : [0, 0, 0];
    const c = Array.isArray(centre) ? centre : [0, 0];
    return [c[0] - (min[0] + max[0]) / 2, c[1] - (min[1] + max[1]) / 2, -min[2]];
  }

  /**
   * A mesh writer fed one triangle at a time, so a binary STL can be STREAMED
   * (measure it first for `offset`, then feed it) rather than held as a list.
   * Shared vertices are written once (exact match after rounding); a triangle
   * that collapses to a line or a point after rounding is dropped, and adds no
   * vertex. `xml()` is the whole model member.
   */
  function meshWriter(offset) {
    const d = Array.isArray(offset) ? offset : [0, 0, 0];
    const index = new Map(); const verts = [];
    // Faces as one growing Int32Array, three indices each: a million-triangle
    // mesh is 12 MB here, not a million small arrays.
    let faces = new Int32Array(3 * 1024); let nf = 0;
    function key(x, y, z) { return num(x + d[0]) + ' ' + num(y + d[1]) + ' ' + num(z + d[2]); }
    return {
      add(ax, ay, az, bx, by, bz, cx, cy, cz) {
        const k = [key(ax, ay, az), key(bx, by, bz), key(cx, cy, cz)];
        if (k[0] === k[1] || k[1] === k[2] || k[0] === k[2]) return false;
        if (nf * 3 + 3 > faces.length) { const g = new Int32Array(faces.length * 2); g.set(faces); faces = g; }
        for (let j = 0; j < 3; j++) {
          let i = index.get(k[j]);
          if (i === undefined) { i = verts.length; index.set(k[j], i); verts.push(k[j]); }
          faces[nf * 3 + j] = i;
        }
        nf++;
        return true;
      },
      counts() { return { vertices: verts.length, triangles: nf }; },
      /**
       * The model member in pieces of about `size` lines each, in order, so a
       * million-triangle mesh is never one string: `emit(text)` writes each
       * piece to a file or a zip stream. The pieces joined are exactly `xml()`.
       */
      xmlChunks(emit, size) {
        const n = Number.isInteger(size) && size > 0 ? size : 4096;
        emit(MODEL_HEAD + '<vertices>\n');
        let buf = [];
        const flush = () => { if (buf.length) { emit(buf.join('')); buf = []; } };
        for (const s of verts) {
          const p = s.split(' ');
          buf.push('<vertex x="' + p[0] + '" y="' + p[1] + '" z="' + p[2] + '"/>\n');
          if (buf.length >= n) flush();
        }
        flush();
        emit('</vertices>\n<triangles>\n');
        for (let t = 0; t < nf; t++) {
          buf.push('<triangle v1="' + faces[3 * t] + '" v2="' + faces[3 * t + 1] + '" v3="' + faces[3 * t + 2] + '"/>\n');
          if (buf.length >= n) flush();
        }
        flush();
        emit('</triangles>\n' + MODEL_TAIL);
      },
      xml() {
        const out = [];
        this.xmlChunks((s) => out.push(s));
        return out.join('');
      },
    };
  }

  /** The model XML for a triangle list ([[a, b, c], …], each [x, y, z]), measured and centred here. Small meshes and tests. */
  function modelXml(triangles, centre) {
    const tris = Array.isArray(triangles) ? triangles : [];
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const t of tris) for (const v of t) for (let a = 0; a < 3; a++) { if (v[a] < min[a]) min[a] = v[a]; if (v[a] > max[a]) max[a] = v[a]; }
    const w = meshWriter(tris.length ? offsetFor({ min, max }, centre) : [0, 0, 0]);
    for (const t of tris) w.add(t[0][0], t[0][1], t[0][2], t[1][0], t[1][1], t[1][2], t[2][0], t[2][1], t[2][2]);
    return w.xml();
  }

  // ── WHOSE START CODE IS IT ─────────────────────────────────────────────────────────────────
  /** A Bambu's name as its own G-code writes it: ";===== machine: P1S-0.4 =====", ";==== H2D 2026…". */
  const BAMBU_HEADER = /^;\s*=+\s*(?:machine:\s*)?(A1 mini|A1|A2L|P1P|P1S|P2S|P3C|X1C|X1E|X1|X2D|H2DP|H2D|H2S|H2C|H3C)(?![A-Za-z0-9])/gim;
  /** Names one Bambu's stock code carries for another that shares it. */
  const SHARED = { 'P1P': ['P1S'], 'X1 CARBON': ['X1', 'X1C'], 'X1': ['X1C'], 'X1E': ['X1', 'X1C'], 'H2D PRO': ['H2DP', 'H2D'] };
  /** Those codes as the shop knows the printer. */
  const KNOWN = { 'A1 MINI': 'A1 mini', 'X1C': 'X1 Carbon', 'H2DP': 'H2D Pro' };
  /** At a line's start, after an {if …} of the slicer's if there is one. */
  const at = (re) => new RegExp('^[ \\t]*(?:\\{[^}\\n]*\\}[ \\t]*)?(?:' + re + ')', 'im');
  /**
   * Commands and macros only some printers' firmware takes, checked against every stock preset of
   * Bambu Studio, OrcaSlicer and Snapmaker Orca. `fits`: the printers they belong to, by model.
   * `only`: asked of these printers alone. `named`: a name any Klipper shop may use, so it counts
   * only when the project's process is still named for a printer it belongs to. `whose`: said to the shop.
   */
  const CODE_MARKS = [
    // The arguments too: Raise3D has an M1002 of its own.
    { re: at('M1002\\s+(?:gcode_claim_action|judge_flag|set_flag|set_gcode_claim_speed_level)|M971\\s+S\\d|M622\\s+J\\d|M620\\s+S'), fits: /^Bambu Lab\b/i, whose: 'Bambu Lab' },
    { re: at('M142\\s+P1\\b'), fits: /^(?:Bambu Lab|Tiertime)\b/i, whose: 'Bambu Lab' },
    { re: at('M400\\s+U1\\b'), only: /^Snapmaker U1\b/i, fits: /^$/, whose: 'Bambu Lab' },
    { re: at('G[01]\\s+X-48(?:\\.\\d+)?\\b'), only: /^(?:Bambu Lab|Snapmaker U1)\b/i, fits: /^Bambu Lab A1(?! mini)\b/i, whose: 'Bambu Lab A1' },
    { re: at('SM_PRINT_\\w+|DEFECT_DETECTION_START|ROUGHLY_CLEAN_NOZZLE\\w*'), fits: /^Snapmaker\b/i, whose: 'Snapmaker U1' },
    { re: at('G9111\\b'), fits: /^Anycubic\b/i, whose: 'Anycubic' },
    { re: at('TOOL_CHANGE_START\\b|DISABLE_ALL_SENSOR\\b|DISABLE_BOX_HEATER\\b|CLEAR_OOZE\\b'), fits: /^Qidi\b/i, whose: 'Qidi' },
    { re: at('START_PRINT\\s+EXTRUDER_TEMP='), fits: /^(?:Creality|Cubicon)\b/i, named: /\bCreality\b/i, whose: 'Creality' },
  ];

  /**
   * Whose printer `text`'s G-code was certainly written for, when that is not `model`: "Bambu Lab A1";
   * null when nothing in it is certainly another's. Also for a
   * FINISHED file, given its start and end: a header can name the right printer over another's code.
   * `named`: the names in the project's process settings, joined; '' for a finished file.
   */
  function codeOwner(text, model, named) {
    const m = String(model || '').trim();
    if (!m) return null;
    const code = String(text || '');
    const own = /^Bambu Lab\s+(.*?)(?:\s+0\.\d+ nozzle)?$/i.exec(m);
    const name = own ? own[1].toUpperCase() : null, fits = own ? [name].concat(SHARED[name] || []) : [];
    for (const h of code.matchAll(BAMBU_HEADER)) if (!fits.includes(h[1].toUpperCase())) return 'Bambu Lab ' + (KNOWN[h[1].toUpperCase()] || h[1].toUpperCase());
    const mark = CODE_MARKS.find((k) => !k.fits.test(m) && (!k.only || k.only.test(m)) && (!k.named || k.named.test(String(named || ''))) && k.re.test(code));
    return mark ? mark.whose : null;
  }
  const foreignCode = (text, model, named) => codeOwner(text, model, named) !== null;

  /**
   * A project for a Bambu with more than one nozzle, whose lists are too short for them: an older
   * Khayt converted it from a printer with one. Bambu Studio's window throws its settings away; its
   * command line does not. Real projects have one extruder_variant_list entry per nozzle, and every
   * nozzle's number in printer_extruder_id. One nozzle isn't judged here: the command
   * line slices it as the file says. The window can still drop a file's settings (from 2.9.2, when its two
   * filament lists are short: mf-convert.js filamentListsCover), which matters only to a person who opens it.
   */
  function nozzleListsWrong(c) {
    const model = String(c.printer_model || '');
    if (!/^Bambu Lab /.test(model)) return false;
    const len = (k) => (Array.isArray(c[k]) ? c[k].length : 0);
    const ids = new Set((Array.isArray(c.printer_extruder_id) ? c.printer_extruder_id : []).map(String));
    // By name, or, for a model nobody here knows, by its own lists. A long nozzle_diameter alone says nothing.
    const several = /^Bambu Lab (H2D|H2C|X2D)\b/.test(model) || (len('nozzle_diameter') > 1 && (len('extruder_variant_list') > 1 || ids.size > 1));
    const n = Math.max(len('nozzle_diameter'), 2);
    if (!several || !Object.keys(c).some((k) => /^(?:machine_|extruder_|printer_extruder_|nozzle_)/.test(k))) return false;
    return len('nozzle_diameter') !== n || len('extruder_variant_list') !== n || ids.size !== n;
  }

  // Start code one way: "\\n" written out or real, each line trimmed, no blank ones.
  const codeLines = (v) => [].concat(v == null ? [] : v).join('\n').replace(/\\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  // The same in the settings a slicer repeats in its file, on one line: quotes and backslashes are escaped there too.
  const repeatedLines = (v) => codeLines(String(v).replace(/^"([\s\S]*)"$/, '$1').replace(/\\(["\\nr])/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '' : c)));
  /** What Bambu Studio and PrusaSlicer write when no printer is chosen at all. */
  const BARE_START = 'G28 ; home all axes\nG1 Z5 F5000 ; lift nozzle';
  /**
   * The start code every Bambu Lab profile inherits and each one replaces (BambuStudio.app, BBL/machine/
   * fdm_machine_common.json): what a Bambu gets when its own is lost. It heats no bed and loads no filament.
   */
  const GENERIC_START = ['G0 Z20 F9000', 'G92 E0; G1 E-10 F1200', 'G28', 'M970 Q1 A10 B10 C130 K0', 'M970 Q1 A10 B131 C250 K1', 'M974 Q1 S1 P0',
    'M970 Q0 A10 B10 C130 H20 K0', 'M970 Q0 A10 B131 C250 K1', 'M974 Q0 S1 P0', 'M220 S100 ;Reset Feedrate', 'M221 S100 ;Reset Flowrate', 'G29 ;Home', 'G90;',
    'G92 E0 ;Reset Extruder', 'G1 Z2.0 F3000 ;Move Z Axis up', 'G1 X10.1 Y20 Z0.28 F5000.0 ;Move to start position', 'M109 S205;',
    'G1 X10.1 Y200.0 Z0.28 F1500.0 E15 ;Draw the first line', 'G1 X10.4 Y200.0 Z0.28 F5000.0 ;Move to side a little', 'G1 X10.4 Y20 Z0.28 F1500.0 E30 ;Draw the second line',
    'G92 E0 ;Reset Extruder', 'G1 X110 Y110 Z2.0 F3000 ;Move Z Axis up'].join('\n');
  const isGeneric = (v) => codeLines(v).join('\n') === GENERIC_START;

  // Commands that neither heat, home nor belong to a printer: slicers write them before any start code.
  const PLAIN = new Set('G0 G1 G2 G3 G4 G10 G11 G17 G18 G19 G20 G21 G53 G54 G60 G61 G90 G91 G92 M17 M18 M73 M82 M83 M84 M105 M106 M107 M110 M115 M117 M118 M201 M202 M203 M204 M205 M207 M208 M211 M220 M221 M400 M486 M572 M593 M900 SET_VELOCITY_LIMIT SET_PRESSURE_ADVANCE EXCLUDE_OBJECT_DEFINE EXCLUDE_OBJECT_START EXCLUDE_OBJECT_END'.split(' '));

  /**
   * How a finished G-code STARTS, whoever made it (Dev Hub, Dec 24 2026): up to its first extrusion.
   *  - none:    nothing before it heats, homes or calls a macro. A command nobody here knows counts as a macro.
   *  - bare:    exactly what Bambu Studio writes with no printer chosen (its own heating lines beside it).
   *  - generic: Bambu Lab's shared start code, of no Bambu Lab printer.
   *  - null:    it has a start, or no extrusion was found and nothing can be said.
   * `text`: the file from its beginning, as far as it was read. `rest`: its end, where some slicers keep their settings.
   * `sendRule` (lib/send-checks.js) says what each means for a printer. Vectors: test/fixtures/file-start-vectors.json.
   */
  const WORDS = { E: /E(-?\d*\.?\d+)/i, X: /X(-?\d*\.?\d+)/i, Y: /Y(-?\d*\.?\d+)/i, S: /S(-?\d*\.?\d+)/i, R: /R(-?\d*\.?\d+)/i };
  function fileStart(text, rest) {
    const code = String(text || ''), SAID = /^; machine_start_gcode =[ \t]*(.*)$/m;
    const kept = SAID.exec(code) || SAID.exec(String(rest || ''));
    const said = kept ? repeatedLines(kept[1]).join('\n') : null;
    if (said === GENERIC_START) return 'generic';
    const start = startOf(code);
    // The settings the slicer repeats say it outright: blank, or the basic one, whatever else is in the file
    // (a P1S file has an M981 of the print settings there, and heats by the slicer's own lines).
    return start === null && (said === '' || said === BARE_START) ? 'bare' : start;
  }
  function startOf(code) {
    let e = 0, relative = false, homes = 0, starts = false, own = false, from = 0, bare = false, last = '';
    while (from < code.length) {
      let to = code.indexOf('\n', from);
      if (to < 0) to = code.length;
      const line = code.slice(from, to).trim();
      from = to + 1;
      if (!line || line[0] === ';') continue;
      const said = line.split(';')[0].replace(/^[Nn]\d+\s+/, '').trim();
      if (!said) continue;
      // "G1X10", "g01 X10", "T0", "START_PRINT BED=60".
      const plain = /^([GMT])(\d+(?:\.\d+)?)(?![.\d])(?![A-Za-z_]{2})/i.exec(said), raw = plain ? plain[0] : said.split(/\s+/)[0];
      const cmd = plain ? plain[1].toUpperCase() + String(Number(plain[2])) : raw.toUpperCase();
      const args = said.slice(raw.length), at = (k) => { const m = WORDS[k].exec(args); return m ? Number(m[1]) : null; };
      if (/^G[123]$/.test(cmd)) {
        const amount = at('E');
        if (amount !== null) {
          const more = relative ? amount > 0 : amount > e;
          if (more && (at('X') !== null || at('Y') !== null)) return !starts ? 'none' : bare && !own && homes === 1 ? 'bare' : null;
          if (!relative) e = amount;
        }
        if (last === 'G28 ; home all axes' && line === 'G1 Z5 F5000 ; lift nozzle') bare = true;
      } else if (cmd === 'G92') { if (at('E') !== null) e = at('E'); }
      else if (cmd === 'M82') relative = false;
      else if (cmd === 'M83') relative = true;
      else if (cmd === 'G28') { starts = true; homes++; }
      else if (/^M(104|109|140|190)$/.test(cmd)) { if (!(at('S') === 0 || at('R') === 0)) starts = true; }
      else if (!PLAIN.has(cmd) && !/^T\d+$/.test(cmd)) { starts = true; own = true; }
      last = line;
    }
    return null;
  }

  /**
   * Is the start code Khayt put into the project the one the slicer worked with? It repeats its settings
   * at the end of the file with the placeholders as they were. False when it shows another, or none.
   * True also when the project had none to compare.
   */
  function startCodeKept(projectConfig, gcode) {
    const put = codeLines(projectConfig && projectConfig.machine_start_gcode).join('\n');
    if (!put) return true;
    const said = /^; machine_start_gcode = (.*)$/m.exec(String(gcode || ''));
    return !!said && repeatedLines(said[1]).join('\n') === put;
  }

  /**
   * Why Khayt must not slice a project by command line, by the G-code it holds: null (nothing
   * wrong), 'lists', 'missing' or 'foreign'.
   *  - lists: a Bambu with two nozzles whose settings are written for one (nozzleListsWrong).
   *  - missing: it names its printer but has no start code. The converter takes the old printer's
   *    G-code out (lib/mf-convert.js dropForeignGcode) and could find no other to put in. In the
   *    slicer's window it gets the printer's own; the command line writes a bare "G28" and leaves
   *    the filament changes out.
   *    A Bambu with only the start code all Bambus inherit has none of its own either (GENERIC_START).
   *  - foreign: any of its G-code, the filaments' too, is another printer's: a file converted by an
   *    older Khayt, or by another tool. An A1's time-lapse code in a U1 file drives to X-48 on
   *    every layer.
   * Told by CONTENT, never by the names in the settings alone, which a converter writes. Only what
   * is certainly another printer's counts: a shop's own start code for its own printer is never
   * refused, and a start code that is there but empty is the shop's choice.
   * Vectors: test/fixtures/start-code-vectors.json.
   */
  function startCodeProblem(projectConfig) {
    const c = projectConfig && typeof projectConfig === 'object' && !Array.isArray(projectConfig) ? projectConfig : null;
    if (!c) return null;
    const model = String(c.printer_model || '').trim();
    if (nozzleListsWrong(c)) return 'lists';
    // For a Bambu a blank one is missing too: Bambu Studio sliced such a project, named it for the printer,
    // and nothing asked (Dec 24 2026). Another maker's may be empty on purpose.
    const bambu = /^\s*Bambu ?Lab\b/i.test(model || String(c.printer_settings_id || ''));
    const none = c.machine_start_gcode == null || (bambu && ![].concat(c.machine_start_gcode).some((v) => String(v == null ? '' : v).replace(/\\n/g, '').trim()));
    const missing = (none || (bambu && isGeneric(c.machine_start_gcode))) && (!!model || String(c.printer_settings_id || '').trim() !== '') ? 'missing' : null;
    if (!model) return missing; // a preset's name alone may be the shop's own word
    const code = Object.keys(c).filter((k) => /_gcode$/i.test(k) && c[k] != null).map((k) => [].concat(c[k]).join('\n')).join('\n').replace(/\\n/g, '\n');
    const named = [c.print_settings_id, c.default_print_profile, c.print_compatible_printers].map((v) => [].concat(v == null ? [] : v).join(' ')).join(' ');
    return foreignCode(code, model, named) ? 'foreign' : missing;
  }

  const isStudio = (p) => /bambu[\s_-]*studio/i.test(String(p || '').replace(/\\/g, '/').split('/').pop());

  /**
   * Why Khayt must not have this sliced for a Bambu Lab printer: null, 'model' or 'project' (Dec 24 2026).
   *  - model: it has no settings of its own that count, so they would have to come from Khayt. Bambu
   *    Studio 2.9 keeps a printer's start code in templates Khayt doesn't read, and drops the settings of
   *    a file it didn't sign, both without a word: the G-code came out with a bare "G28", or with one
   *    start code for every Bambu. Who signed the file changes nothing here.
   *  - project: another program saved it, so Bambu Studio would drop its settings.
   * A shop's own arguments that load settings are its own choice.
   *
   * @param {{slicerPath: string, args?: string, needsSettings: boolean, printers?: string[], application?: string}} q
   *        `printers`: every name known for the printer it would be sliced for; `application`: the
   *        project's own signature.
   * Vectors: test/fixtures/bambu-slice-stop-vectors.json.
   */
  function bambuSliceStop(q) {
    const o = q && typeof q === 'object' ? q : {};
    const studio = isStudio(o.slicerPath);
    if (o.needsSettings !== true) return studio && !/^BambuStudio-/.test(String(o.application || '').trim()) ? 'project' : null;
    if (/--load-settings(?![A-Za-z0-9_-])/.test(String(o.args || ''))) return null;
    const bambu = (Array.isArray(o.printers) ? o.printers : []).some((n) => /^\s*Bambu ?Lab\b/i.test(String(n || '')));
    return studio || bambu ? 'model' : null;
  }

  /** What Bambu Studio's command line reads once per filament without looking whether it is there. */
  const STUDIO_LISTS = ['filament_prime_volume', 'filament_prime_volume_nc', 'filament_change_length', 'filament_change_length_nc', 'filament_adhesiveness_category'];
  /** Old names it reads as filament_prime_volume: their one value goes over the whole list, complete or not. */
  const STUDIO_OLD_NAMES = ['prime_volume', 'wiping_volume'];

  /**
   * A project that declares several filaments and lacks one of STUDIO_LISTS, or has it for fewer of them. Bambu
   * Studio's command line then builds the purge tower from whatever lies in memory: it hangs, refuses the plate,
   * or gives a wrong tower, and with it a wrong weight, time and price (2.9.2.65, Dec 25 2026). With two nozzles
   * or more it reads filament_printable the same way. Its window fills all of them and saves them, so opening and
   * saving the project once cures it. A project that still has one of STUDIO_OLD_NAMES is as unsafe with every list
   * complete: there at all is enough, whatever its value (null too). Only for Bambu Studio, and by the project alone, whatever the shop's own
   * arguments load. One value for all filaments is too short as well.
   *
   * @param {{slicerPath: string, projectConfig: object|null}} q
   * Vectors: test/fixtures/studio-lists-vectors.json.
   */
  function studioListsShort(q) {
    const o = q && typeof q === 'object' ? q : {}, c = o.projectConfig;
    if (!isStudio(o.slicerPath) || !c || typeof c !== 'object' || Array.isArray(c)) return false;
    const count = (k) => (Array.isArray(c[k]) ? c[k].length : 0);
    const declared = Math.max(count('filament_colour'), count('filament_type'), count('filament_settings_id'));
    const needed = count('nozzle_diameter') > 1 ? STUDIO_LISTS.concat('filament_printable') : STUDIO_LISTS;
    return declared > 1 && (STUDIO_OLD_NAMES.some((k) => Object.prototype.hasOwnProperty.call(c, k)) || needed.some((k) => count(k) < declared));
  }

  /**
   * Whether the prime tower in a finished slice PRINTS outside the bed the G-code itself names. No
   * slicer refuses that: only the window keeps the tower on the bed, and a project converted from a
   * bigger printer kept its place. `gcode`: a Buffer, or text. Unknown bed or no tower: false.
   * Vectors: test/fixtures/prime-tower-vectors.json.
   */
  function towerOffBed(gcode) {
    const isText = typeof gcode === 'string';
    const text = (a, b) => (isText ? gcode.slice(a, b) : gcode.subarray(a, b).toString('latin1'));
    const lineAt = (i) => { const e = gcode.indexOf('\n', i); return text(i, e < 0 ? gcode.length : e); };
    const at = gcode.indexOf('; printable_area = ');
    if (at < 0) return false;
    const pts = lineAt(at).slice(19).split(',').map((s) => s.trim().split('x').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
    if (pts.length < 3) return false;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), slack = 0.5;
    const box = [Math.min(...xs) - slack, Math.max(...xs) + slack, Math.min(...ys) - slack, Math.max(...ys) + slack];
    for (const [mark, any] of [[';TYPE:Prime tower', ';TYPE:'], ['; FEATURE: Prime tower', '; FEATURE: ']]) {
      for (let i = gcode.indexOf(mark); i >= 0;) {
        const next = gcode.indexOf(any, i + mark.length);
        for (const m of text(i, next < 0 ? gcode.length : next).matchAll(/^G[123] ([^;\n]*)/gm)) {
          const v = {};
          for (const w of m[1].matchAll(/([XYE])(-?\d*\.?\d+)/g)) v[w[1]] = Number(w[2]);
          if (!(v.E > 0)) continue;   // a wipe or a travel to a dock beside the bed prints nothing
          if (v.X < box[0] || v.X > box[1] || v.Y < box[2] || v.Y > box[3]) return true;
        }
        i = next < 0 ? -1 : gcode.indexOf(mark, next);
      }
    }
    return false;
  }

  /**
   * Which objects of a plate are not in its finished slice. Snapmaker Orca's command line leaves an
   * object that lies outside the bed out of the G-code and still reports success. Switched-off
   * objects do not count, nor do modifiers and support blockers, which are parts of an object.
   * The slicer's own labels are read: Bambu Studio's ids (identify_id), or a name and a number
   * ("; printing object Lid.stl id:0 copy 1", "EXCLUDE_OBJECT_DEFINE NAME=Lid_stl_id_0_copy_1").
   * Two objects of one name can share a label, so fewer labels than objects is then no proof.
   * @param {{gcode: Buffer|string, modelSettings: string, build: string, plate: number}} a
   * @returns {{left: number, names: string[], unsure: boolean}} left: certainly missing. unsure:
   *   it can't be told (labels switched off, or fewer than expected with nothing to say which).
   */
  function objectsLeftOut(a) {
    const o = a || {}, none = { left: 0, names: [], unsure: false };
    const xml = String(o.modelSettings || ''), g = o.gcode;
    const meta = (text, k) => (new RegExp(`key="${k}"\\s+value="([^"]*)"`).exec(text) || [])[1];
    const plain = (s) => String(s || '').replace(/&(lt|gt|quot|apos|amp);/g, (m, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]);
    const off = new Set(), nth = {}, items = [];
    for (const m of String(o.build || '').matchAll(/<item\b[^>]*>/g)) {
      const id = (/\bobjectid="(\d+)"/.exec(m[0]) || [])[1];
      if (!id) continue;
      nth[id] = (nth[id] || 0) + 1;
      if (/\bprintable="0"/.test(m[0])) off.add(`${id}#${nth[id] - 1}`); else items.push(id);
    }
    const plates = xml.match(/<plate>[\s\S]*?<\/plate>/g) || [];
    if (g == null) return none;
    if (!plates.length && items.length < 2) return none;
    const plate = plates.find((p) => Number(meta(p, 'plater_id')) === Number(o.plate || 1));
    if (plates.length && !plate) return none;
    const names = {};
    for (const m of xml.matchAll(/<object\s+id="(\d+)"[^>]*>([\s\S]*?)(?=<part\b|<\/object>)/g)) names[m[1]] = plain(meta(m[2], 'name'));
    const want = [], seen = new Set();
    for (const m of (plate || '').matchAll(/<model_instance>([\s\S]*?)<\/model_instance>/g)) {
      const id = meta(m[1], 'object_id'), key = `${id}#${meta(m[1], 'instance_id') || '0'}`;
      if (!id || off.has(key) || seen.has(key)) continue;
      seen.add(key);
      want.push({ id, name: names[id] || '', tag: meta(m[1], 'identify_id') || '' });
    }
    // One alone is never dropped quietly: with nothing to print the slicer stops.
    const expected = plate ? want.length : items.length;
    if (expected < 2) return none;

    const isText = typeof g === 'string';
    const lineAt = (i) => { const e = g.indexOf('\n', i); const to = e < 0 ? g.length : e; return isText ? g.slice(i, to) : g.subarray(i, to).toString('utf8'); };
    const all = (mark) => {
      const found = new Set();
      for (let i = g.indexOf(mark); i >= 0; i = g.indexOf(mark, i + mark.length)) found.add(lineAt(i + mark.length).trim());
      return [...found];
    };
    const ids = all('; model label id: ')[0];   // Bambu Studio's header: every object at once
    if (ids) {
      const have = ids.split(',').map((s) => s.trim()).filter(Boolean);
      if (have.length >= expected) return none;
      const known = want.length && want.every((w) => w.tag) && have.every((h) => want.some((w) => w.tag === h));
      const gone = known ? want.filter((w) => !have.includes(w.tag)) : [];
      return { left: gone.length || expected - have.length, names: [...new Set(gone.map((w) => w.name).filter(Boolean))], unsure: false };
    }
    // Letters and figures only: the slicer writes "Lid (2).stl" as "Lid__2__stl" in one of the two.
    const bare = (s) => s.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    let labels = all('EXCLUDE_OBJECT_DEFINE NAME=').map((l) => l.split(/\s/)[0]);
    if (!labels.length) labels = all('\n; printing object ');
    labels = [...new Set(labels)];
    if (!labels.length) return { left: 0, names: [], unsure: true };
    if (labels.length >= expected) return none;
    const unsure = { left: 0, names: [], unsure: true };
    if (!want.length || want.some((w) => !bare(w.name))) return unsure;
    const got = {}, asked = {};
    for (const l of labels) { const k = bare(l.replace(/[\s_]id[:_]\d+[\s_]copy[\s_]\d+$/, '')); got[k] = (got[k] || 0) + 1; }
    for (const w of want) { const k = bare(w.name); (asked[k] = asked[k] || { name: w.name, n: 0, of: new Set() }).n += 1; asked[k].of.add(w.id); }
    if (Object.keys(got).some((k) => !asked[k])) return unsure;
    const res = { left: 0, names: [], unsure: false };
    for (const [k, w] of Object.entries(asked)) {
      const short = w.n - (got[k] || 0);
      if (short <= 0) continue;
      if (got[k] && w.of.size > 1) { res.unsure = true; continue; }
      res.left += short; res.names.push(w.name);
    }
    return res;
  }

  /** The member that turns a plain 3MF into a project, given projectSettingsJson's text. */
  function configMember(settingsJson) {
    if (typeof settingsJson !== 'string' || !settingsJson.trim().startsWith('{')) throw new Error('configMember: settings JSON required');
    return { name: CONFIG_MEMBER, text: settingsJson };
  }

  /** Every member of a project built from a mesh, except the model XML's text (the caller's). */
  /**
   * The members of an STL's project. `modelSettings` (optional) is its
   * `Metadata/model_settings.config`: the object moved onto the head that
   * holds its filament (lib/head-map.js remapExtruders; P0, Nov 29).
   */
  function stlProjectMembers(settingsJson, modelSettings) {
    const out = [
      { name: '[Content_Types].xml', text: CONTENT_TYPES },
      { name: '_rels/.rels', text: RELS },
      { name: MODEL_MEMBER, text: null },
      configMember(settingsJson),
    ];
    if (typeof modelSettings === 'string' && modelSettings.trim()) out.push({ name: MODEL_SETTINGS_MEMBER, text: modelSettings });
    return out;
  }

  /** Which head each object prints from (`key="extruder"`, numbered from 1). */
  const MODEL_SETTINGS_MEMBER = 'Metadata/model_settings.config';

  /**
   * The objects of a project with no `model_settings.config`, each on head 1
   * (as the slicer reads it), for lib/head-map.js remapExtruders to move: an
   * STL project's one object, or a 3MF's build items. The Mac's
   * SlicerProject.modelSettings(objectIds:), byte for byte (proved there with
   * the CLI: an object given extruder 3 prints on T2; P0, Nov 29).
   */
  function modelSettingsXml(objectIds) {
    const ids = (Array.isArray(objectIds) && objectIds.length ? objectIds : ['1']).map(String);
    return '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'
      + ids.map((id) => `  <object id="${id.replace(/[^0-9A-Za-z_-]/g, '')}">\n    <metadata key="extruder" value="1"/>\n  </object>\n`).join('')
      + '</config>\n';
  }

  /** The objects a 3MF's build places (`<item objectid="N"`), in order, once each; ['1'] when none. */
  function buildObjectIds(modelXml) {
    const seen = [];
    for (const m of String(modelXml || '').matchAll(/<item\s[^>]*objectid="(\d+)"/g)) if (seen.indexOf(m[1]) < 0) seen.push(m[1]);
    return seen.length ? seen : ['1'];
  }

  /*
   * ── WHAT A SLICER WOULD RUN, TAKEN OUT BEFORE ANY COMMAND-LINE SLICE ──────
   *
   * A project's own settings can carry `post_process`: commands the slicer RUNS
   * when it exports G-code (the CVE-2023-47268 class). The slicer's window asks
   * before it runs a downloaded project's; its command line, run by Khayt, would
   * ask no one. So the settings a FILE brings (never the ones Khayt writes from
   * the shop's own presets) have every key in EXECUTED_KEYS blanked before any
   * slice: 'as-is' is "as-is minus what would be run" (security review, Dec 2;
   * the Mac's estimate path already drops the whole config, SlicerRun
   * keepOnlyTheModel). Two members carry settings a slicer reads: Orca and
   * Bambu Studio's JSON `project_settings.config`, PrusaSlicer's INI
   * `Slic3r_PE.config` ("; key = value"). A member that cannot be read is
   * refused, not passed on: the slicer might read what Khayt could not.
   */
  const EXECUTED_KEYS = ['post_process'];
  const SETTINGS_MEMBERS = [
    { name: CONFIG_MEMBER, kind: 'json' },
    { name: 'Metadata/Slic3r_PE.config', kind: 'ini' },
  ];

  function hasValue(v) {
    if (Array.isArray(v)) return v.some((x) => String(x == null ? '' : x).trim() !== '');
    return v != null && String(v).trim() !== '';
  }

  /** The settings member this name is, whatever its case, or null. */
  function settingsMember(name) {
    const n = String(name || '').toLowerCase();
    return SETTINGS_MEMBERS.find((m) => m.name.toLowerCase() === n) || null;
  }

  /**
   * One settings member's text with every executed key blanked.
   * `{ text, stripped: [keys] }`: `stripped` empty means nothing was run, and
   * `text` is the member unchanged. `{ refused: true }`: not readable as its kind.
   */
  function withoutExecuted(name, text) {
    const m = settingsMember(name);
    const raw = String(text == null ? '' : text);
    if (!m) return { text: raw, stripped: [] };
    if (m.kind === 'json') {
      let j;
      try { j = JSON.parse(raw.replace(/^﻿/, '')); } catch (_) { return { refused: true }; }
      if (!j || typeof j !== 'object' || Array.isArray(j)) return { refused: true };
      const stripped = [];
      for (const k of Object.keys(j)) {
        if (EXECUTED_KEYS.indexOf(k.toLowerCase()) < 0 || !hasValue(j[k])) continue;
        j[k] = Array.isArray(j[k]) ? [] : '';
        stripped.push(k);
      }
      return { text: stripped.length ? JSON.stringify(j, null, 4) + '\n' : raw, stripped };
    }
    // INI, PrusaSlicer's: "; key = value" (or "key = value"), one per line.
    const stripped = [];
    const out = raw.split(/(\r?\n)/).map((line) => {
      const hit = /^(\s*;?\s*)([A-Za-z0-9_]+)(\s*=\s*)(.*)$/.exec(line);
      if (!hit || EXECUTED_KEYS.indexOf(hit[2].toLowerCase()) < 0 || !hasValue(hit[4])) return line;
      stripped.push(hit[2]);
      return hit[1] + hit[2] + hit[3];
    }).join('');
    return { text: stripped.length ? out : raw, stripped };
  }

  const api = { plan, bambuSliceStop, isStudio, studioListsShort, signedForBambu, startCodeProblem, fileStart, startCodeKept, nozzleListsWrong, foreignCode, codeOwner, towerOffBed, objectsLeftOut, withoutExecuted, settingsMember, EXECUTED_KEYS, SETTINGS_MEMBERS, bedCentre, offsetFor, meshWriter, modelXml, num, configMember, stlProjectMembers, modelSettingsXml, buildObjectIds, CONFIG_MEMBER, MODEL_MEMBER, MODEL_SETTINGS_MEMBER, MODEL_HEAD, MODEL_TAIL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSlicerProject = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
