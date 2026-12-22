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
  /** Commands only Bambu firmware takes, with the arguments only Bambu writes (Raise3D has an M1002). */
  const BAMBU_COMMAND = /^\s*(?:M1002\s+(?:gcode_claim_action|judge_flag|set_flag|set_gcode_claim_speed_level)|M971\s+S\d|M622\s+J\d|M620\s+S)/m;
  /** Macros only the Snapmaker U1 has. */
  const U1_COMMAND = /^\s*(?:SM_PRINT_\w+|DEFECT_DETECTION_START|ROUGHLY_CLEAN_NOZZLE\w*)\b/m;
  /** Names one Bambu's stock code carries for another that shares it. */
  const SHARED = { 'P1P': ['P1S'], 'X1 CARBON': ['X1', 'X1C'], 'X1': ['X1C'], 'X1E': ['X1', 'X1C'], 'H2D PRO': ['H2DP', 'H2D'] };

  /**
   * Why Khayt must not slice a project by command line, by the G-code it holds: null (nothing
   * wrong), 'missing' or 'foreign'.
   *  - missing: it names its printer but has no start code. The converter takes the old printer's
   *    G-code out (lib/mf-convert.js dropForeignGcode) and could find no other to put in. In the
   *    slicer's window it gets the printer's own; the command line writes a bare "G28" and leaves
   *    the filament changes out.
   *  - foreign: its printer G-code is another printer's: a file converted by an older Khayt, or
   *    by another tool. An A1's time-lapse code in a U1 file drives to X-48 on every layer.
   * Told by CONTENT, never by the names in the settings, which a converter writes. Only what is
   * certainly another printer's counts: a shop's own start code for its own printer is never
   * refused, and a start code that is there but empty is the shop's choice.
   * Vectors: test/fixtures/start-code-vectors.json.
   */
  function startCodeProblem(projectConfig) {
    const c = projectConfig && typeof projectConfig === 'object' && !Array.isArray(projectConfig) ? projectConfig : null;
    if (!c) return null;
    const model = String(c.printer_model || '').trim();
    const missing = c.machine_start_gcode == null && (!!model || String(c.printer_settings_id || '').trim() !== '') ? 'missing' : null;
    if (!model) return missing; // a preset's name alone may be the shop's own word
    const code = Object.keys(c).filter((k) => /_gcode$/i.test(k) && !/^filament_/i.test(k) && c[k] != null)
      .map((k) => [].concat(c[k]).join('\n').replace(/\\n/g, '\n')).join('\n');
    const own = /^Bambu Lab\s+(.*?)(?:\s+0\.\d+ nozzle)?$/i.exec(model);
    if (own) {
      const name = own[1].toUpperCase(), fits = [name].concat(SHARED[name] || []);
      for (const m of code.matchAll(BAMBU_HEADER)) if (!fits.includes(m[1].toUpperCase())) return 'foreign';
    } else if (code.search(BAMBU_HEADER) >= 0 || BAMBU_COMMAND.test(code)) return 'foreign';
    if (!/^Snapmaker\b/i.test(model) && U1_COMMAND.test(code)) return 'foreign';
    return missing;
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

  const api = { plan, startCodeProblem, towerOffBed, withoutExecuted, settingsMember, EXECUTED_KEYS, SETTINGS_MEMBERS, bedCentre, offsetFor, meshWriter, modelXml, num, configMember, stlProjectMembers, modelSettingsXml, buildObjectIds, CONFIG_MEMBER, MODEL_MEMBER, MODEL_SETTINGS_MEMBER, MODEL_HEAD, MODEL_TAIL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSlicerProject = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
