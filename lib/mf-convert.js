'use strict';
/**
 * 3MF converter engine (3.1) — the BedReady-style multi-printer tooling.
 *
 * A 3MF is a ZIP. This engine reads every member, rewrites ONLY the slicer metadata /
 * `Metadata/*.config` members, and repackages — the mesh (`3D/*.model`), relationships
 * (`_rels`, `[Content_Types].xml`) and thumbnails pass through byte-identical, so a
 * conversion can never corrupt geometry. Worst case a metadata field is imperfect and the
 * maker tweaks it in their slicer; the file always opens.
 *
 * Three operations (the maker picked all): retarget to a printer (re-profile: printer
 * model + bed + nozzle) combined with an optional colour→slot **remap**, and **normalize**
 * (strip vendor-locked metadata → a clean standard 3MF any slicer opens).
 *
 * Pure Node (Buffer + the zip read/write libs). Main-process only, no DOM.
 */
(function (global) {
  const zipRead = (typeof require === 'function') ? require('./zip-read') : global.KhaytZip;
  const zipWrite = (typeof require === 'function') ? require('./zip-write') : global.KhaytZipWrite;
  const profiles = (typeof require === 'function') ? require('./printer-profiles') : global.KhaytPrinterProfiles;
  const mfMesh = (typeof require === 'function') ? require('./mf-mesh')
    // `KhaytMfMesh` is what `mf-mesh.js` actually publishes. The old name
    // here was `mfMesh`, which nothing has ever defined: never wrong in
    // practice because both readers are main-process and take the
    // `require` branch, and wrong the moment the Mac app loaded this
    // into JavaScriptCore. The old name is NOT kept as a second chance —
    // a fallback that can only ever be undefined reads like an option.
    : global.KhaytMfMesh;
  const fullSpectrum = (typeof require === 'function') ? require('./full-spectrum') : global.fullSpectrum;
  const colorBands = (typeof require === 'function') ? require('./color-bands') : global.KhaytColorBands;
  const swapPauses = (typeof require === 'function') ? require('./swap-pauses') : global.KhaytSwapPauses;
  const printFit = (typeof require === 'function') ? require('./print-fit') : global.KhaytPrintFit;
  // Bambu/Orca → a PrusaSlicer project (ported from bedready.io). See prusaProjectBlock below.
  const prusaProject = (typeof require === 'function') ? require('./prusa-project') : global.KhaytPrusaProject;
  // The U1's own machine G-code, limits and idle heads, for a convert with no slicer installed to
  // read them from (the Mac's library Convert, in JavaScriptCore). See lib/u1-identity.js.
  const u1Identity = (typeof require === 'function') ? require('./u1-identity') : global.KhaytU1Identity;
  let orcaDb = null; // installed Snapmaker Orca profile DB (main-process only; absent in the renderer/browser)
  try { if (typeof require === 'function') orcaDb = require('./orca-db'); } catch (_) { orcaDb = null; }

  const CFG_BAMBU = /Metadata\/(project_settings|model_settings|slice_info)\.config$/i;
  const CFG_PRUSA = /Metadata\/(Slic3r_PE|Prusa_?Slicer)\.config$/i;
  const GEOMETRY = /(^3D\/|^_rels\/|\.rels$|\[Content_Types\]\.xml$|\.model$)/i;

  function normHex(s) {
    const m = /#?([0-9a-fA-F]{6})/.exec(String(s || ''));
    return m ? ('#' + m[1].toUpperCase()) : null;
  }

  // Zip-bomb defence: zip-read caps each member's inflated size, but a 3MF can hold many members.
  // Bound the CUMULATIVE inflated bytes (and the member count) so a multi-entry bomb can't OOM the
  // main process when a downloaded file is opened.
  //
  // 1 GiB was "far above any real multicolour 3MF" until a real one arrived: a 229 MB
  // Spider-Man poster whose 19 meshes inflate to 1168 MB. It fitted under the budget by
  // every measure a maker can see and still lost an object — 240 MB of geometry — to a
  // limit that dropped them without a word. 2 GiB clears that file with room, and
  // `truncated` below means the next one over the line says so instead of quietly
  // converting to less than it was handed.
  const MEMBERS_TOTAL_BUDGET = 2 * 1024 * 1024 * 1024;
  const MEMBERS_MAX_COUNT = 4096;

  const MESH_MEMBER = /\.model$/i;

  // Component-graph nodes one mesh walk may visit — the same ceiling lib/mf-mesh.js puts on the
  // preview's walk, and for the same hostile file. Read from there so the two cannot drift.
  const MAX_WALK_VISITS = (mfMesh && mfMesh.MAX_WALK_VISITS) || 4000000;
  // Triangles one extraction may BUILD after component instancing — mf-mesh's HARD_CAP, the
  // count past which it will not even decode a model. See the count in _extractCore.
  const MAX_BUILT_TRIANGLES = (mfMesh && mfMesh.HARD_CAP) || 30000000;

  /**
   * Read every member of a 3MF into { name, data:Buffer }. Returns [] on a bad file.
   *
   * Meshes are read LAST, and that ordering is the whole point. A 3MF's identity
   * lives in a handful of KB — project_settings.config, model_settings.config,
   * slice_info.config — while its bulk is .model geometry. Reading in archive
   * order meant a real 229 MB Orca project spent all 1 GiB of budget on meshes
   * and stopped at member 111 of 117, never reaching the configs sitting at 113
   * and 114. detectFlavour then saw no config member, returned 'generic',
   * extractFilaments found nothing, and a fully-coloured file converted to
   * nothing at all — with no error, because every step had behaved correctly on
   * the members it was given.
   *
   * The zip-bomb defence is exactly as strong. All that moves is who has first
   * claim on the budget: the few kilobytes that say what the file IS, before the
   * megabytes that say what shape it is.
   *
   * Two things the members carry besides their name:
   *
   *   `src`  the member as stored, still compressed. A repackage that doesn't
   *          rewrite a member copies these bytes instead of deflating them again
   *          (see zip-write) — on that Spider-Man file the difference is 106
   *          seconds of frozen main process against about three.
   *   `size` the uncompressed length from the central directory, known without
   *          inflating anything.
   *
   * Mesh `data` is a getter, so geometry is inflated only if something reads it.
   * Normalizing a 3MF never does — it keeps every mesh byte-for-byte — so the
   * gigabyte stays on disk. Config members are read eagerly and unconditionally:
   * they are kilobytes, and whether they PARSE is what detectFlavour answers.
   *
   * The returned array carries a non-enumerable `truncated` when the budget or the
   * member cap dropped anything, so callers can refuse rather than quietly convert
   * a partial model.
   */
  function readMembers(buf) {
    let zip;
    try { zip = zipRead.openZip(buf); } catch (_) { return tagTruncation([], null); }
    if (!zip || !zip.entries) return tagTruncation([], null);
    const out = [];
    let total = 0;
    let dropped = 0, droppedBytes = 0;
    const take = (wantMesh) => {
      for (const e of zip.entries) {
        if (MESH_MEMBER.test(e.name) !== wantMesh) continue;
        if (out.length >= MEMBERS_MAX_COUNT) { dropped++; droppedBytes += e.size || 0; continue; }
        // Budgeted on the DECLARED size, which costs nothing to read and is what
        // zip-read already caps each member's actual inflation against. Checked
        // BEFORE counting, and `continue` rather than `return`: one oversized
        // member must not close the door on every smaller one behind it.
        const declared = e.size > 0 ? e.size : e.compSize;
        if (total + declared > MEMBERS_TOTAL_BUDGET) { dropped++; droppedBytes += declared; continue; }

        const src = zip.rawOf(e);
        // ── A MEMBER THAT DECLARES NOTHING ──────────────────────────────────
        // The declared size is only a fair charge when zip-read holds the inflate to it.
        // It does for a member that declares a size (size + 1 KB), but one declaring
        // `size: 0` may inflate to zip-read's full per-member ceiling (MAX_INFLATED, 400
        // MB) while being charged its compressed size here — a kilobyte. A few hundred
        // such members in a small archive were "within budget" and could inflate to
        // terabytes the moment anything read their lazy `data`. So a deflated member
        // that declares nothing is read now, like a config, its inflate held to what is
        // left of the budget, and charged what it really inflated to — or, when it would
        // not fit, the whole allowance it was given, so a run of them cannot each cost
        // the full ceiling in work while costing the budget nothing.
        const undeclared = e.size === 0 && e.method === 8;
        if (undeclared) {
          const allowance = Math.min(zipRead.MAX_INFLATED || MEMBERS_TOTAL_BUDGET, MEMBERS_TOTAL_BUDGET - total);
          // readEntry caps an inflate at `size + 1 KB`; this asks it for the allowance.
          const data = allowance > 1024 ? zipRead.readEntry(buf, Object.assign({}, e, { size: allowance - 1024 })) : null;
          if (!data) {
            total += Math.max(0, allowance);
            // Past the budget it is a part left out, and the convert must say so. A member
            // that fails within zip-read's own ceiling is corrupt, and is skipped as before.
            if (allowance < (zipRead.MAX_INFLATED || 0)) { dropped++; droppedBytes += Math.max(0, allowance); }
            continue;
          }
          total += data.length;
          out.push({ name: e.name, size: data.length, data, src });
          continue;
        }
        if (wantMesh) {
          const member = { name: e.name, size: e.size, src };
          let cached;
          Object.defineProperty(member, 'data', {
            enumerable: true,
            configurable: true,
            get() {
              if (cached === undefined) cached = zip.entryData(e) || Buffer.alloc(0);
              return cached;
            },
          });
          total += declared;
          out.push(member);
        } else {
          const data = zip.entryData(e);
          if (!data) continue;
          // Charged on what it REALLY inflated to, and checked again: the check above
          // used the declared size, which for an undeclared member is not a bound.
          if (total + data.length > MEMBERS_TOTAL_BUDGET) { dropped++; droppedBytes += data.length; continue; }
          total += data.length;
          out.push({ name: e.name, size: data.length, data, src });
        }
      }
    };
    take(false);   // configs, thumbnails, rels — what the file is
    take(true);    // geometry, with whatever budget remains
    return tagTruncation(out, dropped ? { members: dropped, bytes: droppedBytes } : null);
  }

  /**
   * A member's uncompressed length without inflating it. Falls back to the buffer for
   * members built in memory (mf-write's meshTo3mf, the tests) that carry no `size`.
   */
  function memberSize(m) {
    if (!m) return 0;
    if (Number.isFinite(m.size)) return m.size;
    return m.data ? m.data.length : 0;
  }

  /** Record what a read had to leave behind, without changing the array everyone consumes. */
  function tagTruncation(arr, info) {
    Object.defineProperty(arr, 'truncated', { value: info, enumerable: false, configurable: true });
    return arr;
  }

  /* ── BOUNDED, LINEAR READS OF THE SLICER'S XML ─────────────────────────────
   *
   * `/<plate\b[\s\S]*?<\/plate>/gi` is quadratic on a file that opens many
   * `<plate ` tags and never closes them: each start scans to the end of the
   * text looking for a close that is not there. 350 KB of unclosed `<plate `
   * took 4.9 s (alpha.59 review). A crafted 3MF is something a shop is SENT,
   * so this reads blocks with indexOf-style scans that stop as soon as no
   * closing tag remains, and caps how many it takes.
   *
   * The caps are far above anything a slicer writes — a Bambu/Orca project
   * tops out at a few dozen plates and 16-32 filament slots — and exist only
   * so a hostile file cannot turn one import into minutes of work or a book
   * full of junk rows. */
  const MAX_PLATES = 256;
  const MAX_PLATE_FILAMENTS = 64;
  const MAX_PLATE_NAME = 80;
  // Sane ceilings for the slicer's figures: a kilometre of filament, 100 kg,
  // a print a year long. Anything past them is not a print, it is a file built
  // to make every total downstream Infinity.
  const MAX_GRAMS = 100000;
  const MAX_METERS = 1000000;
  const MAX_SECONDS = 365 * 24 * 3600;
  const MAX_PLATE_INDEX = 999999;

  /** A finite number in [0, max], or NaN when the text is not one. */
  function bounded(v, max) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    if (!Number.isFinite(n) || n < 0) return NaN;
    return Math.min(n, max);
  }

  /** `&amp;`, `&lt;`, `&#1575;`… → the characters they stand for. */
  function decodeXml(text) {
    return String(text == null ? '' : text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (whole, ent) => {
      const e = ent.toLowerCase();
      if (e === 'amp') return '&';
      if (e === 'lt') return '<';
      if (e === 'gt') return '>';
      if (e === 'quot') return '"';
      if (e === 'apos') return "'";
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return (code > 0 && code <= 0x10FFFF) ? String.fromCodePoint(code) : ''; } catch (_) { return ''; }
    });
  }

  /** An attribute value as a shop should see it: entities decoded, control
   *  characters out, trimmed and cut to `max` characters. */
  function cleanText(text, max) {
    // eslint-disable-next-line no-control-regex
    const s = decodeXml(text).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return Array.from(s).slice(0, max).join('');
  }

  /**
   * Every `<tag …>…</tag>` block in `text`, in order, at most `max` of them.
   * Linear: one pass for the opening tags, and the search for each close
   * starts where the last one ended — when no close is left, it stops.
   */
  function tagBlocks(text, tag, max) {
    const out = [];
    if (!text) return out;
    const open = new RegExp('<' + tag + '(?![\\w:-])', 'gi');
    const close = new RegExp('</' + tag + '\\s*>', 'gi');
    let m;
    while (out.length < max && (m = open.exec(text))) {
      close.lastIndex = m.index + 1;
      const c = close.exec(text);
      if (!c) break;
      out.push(text.slice(m.index, c.index + c[0].length));
      open.lastIndex = c.index + c[0].length;
    }
    return out;
  }

  /** The opening `<tag …>` tags in `text`, at most `max`. `[^<>]*` keeps each
   *  try to the tag's own length, so a run of unclosed `<filament ` is linear. */
  function openTags(text, tag, max) {
    const out = [];
    if (!text) return out;
    const re = new RegExp('<' + tag + '\\b[^<>]*>', 'gi');
    let m;
    while (out.length < max && (m = re.exec(text))) out.push(m[0]);
    return out;
  }

  /** One attribute of one tag, raw (entities still encoded). */
  function attr(tag, name) {
    const m = new RegExp('\\s' + name + '="([^"]*)"', 'i').exec(tag);
    return m ? m[1] : null;
  }

  function memberText(members, re) {
    const m = members.find((x) => re.test(x.name));
    // `data == null` is a member a host passed by NAME rather than by content
    // (see `centrePlates`). Not there and too big to hand over are the
    // same answer to "what does this file say": nothing we can read.
    return m && m.data != null ? m.data.toString('utf8') : null;
  }

  const HEIGHTS = /(^|\/)Metadata\/layer_heights_profile\.txt$/i;
  const UNCLEAR_HEIGHTS = 'Khayt can\u2019t tell which object the variable layer heights in this file belong to, so it stopped. Open the file in the slicer it came from.';

  /**
   * layer_heights_profile.txt with each object named by its place in the build. Snapmaker Orca 2.4.1 and
   * later says `layer_heights_profile_format_version=2` first and names the 3MF object's id instead;
   * Bambu Studio, OrcaSlicer, Creality Print and older Snapmaker Orca read that id as a place, so the
   * heights land on another object. Without the line every one of them reads places, the new one too.
   * @param {string} text
   * @param {string} model the root model, or just its <build>
   * A line for an object that isn't on the plates goes, as Snapmaker Orca skips it.
   * @returns {{text:string}|{unclear:true}} unclear: two objects have the id, the build can't be read, or a
   *   later format. '' when no line is left.
   */
  function heightsByPlace(text, model) {
    const head = /^\uFEFF?\s*layer_heights_profile_format_version=(\d+)[^\n]*\n?/.exec(text);
    if (!head || Number(head[1]) < 2) return { text };
    // A later format may mean something else again.
    if (Number(head[1]) > 2) return { unclear: true };
    const build = (/<build\b[^>]*>([\s\S]*?)<\/build>/.exec(model) || [])[1] || '';
    const objects = new Set(), places = new Map();
    for (const [item] of build.matchAll(/<item\b[^>]*>/g)) {
      const id = (/\bobjectid=["'](\d+)["']/.exec(item) || [])[1], file = (/\bpath=["']([^"']*)["']/.exec(item) || [])[1] || '';
      if (!id || objects.has(`${id} ${file}`)) continue;
      objects.add(`${id} ${file}`);
      places.set(Number(id), places.has(Number(id)) ? null : objects.size);
    }
    // Nothing read from the build: whose heights these are can't be known, and dropping them would say nothing.
    if ([...places.values()].includes(null) || (!places.size && /^object_id=/m.test(text))) return { unclear: true };
    let left = 0;
    const out = text.slice(head[0].length).split('\n').flatMap((line) => {
      const m = /^object_id=(\d+)(\|[\s\S]*)$/.exec(line);
      if (!m) return [line];
      if (!places.has(Number(m[1]))) return [];
      left++;
      return [`object_id=${places.get(Number(m[1]))}${m[2]}`];
    }).join('\n');
    return { text: left ? out : '' };
  }

  function detectFlavour(members) {
    const names = members.map((m) => m.name);
    if (names.some((n) => CFG_BAMBU.test(n))) {
      // Bambu vs Orca share the config family; slice_info's header hints at Orca.
      const si = memberText(members, /slice_info\.config$/i) || '';
      return /orca/i.test(si) ? 'orca' : 'bambu';
    }
    if (names.some((n) => CFG_PRUSA.test(n))) return 'prusa';
    return 'generic';
  }

  /** Lenient JSON parse of a *.config member (Bambu/Orca project settings). */
  function tryJson(text) {
    if (!text) return null;
    try { return JSON.parse(text); } catch (_) { return null; }
  }

  /**
   * One `key = value` out of a PrusaSlicer config, or null.
   *
   * ── THE `; ` IN FRONT OF EVERY LINE ──────────────────────────────────────
   *
   * PrusaSlicer writes `Metadata/Slic3r_PE.config` with its whole settings block
   * commented out — every line is `; printer_model = MK4S`, not
   * `printer_model = MK4S`. The readers and writers here were anchored at the
   * line start on the bare key, so on a real Prusa file they matched nothing at
   * all: the source printer, nozzle and bed came back empty, and a Prusa→Prusa
   * retarget rewrote nothing while still listing `printer_model` and `bed_shape`
   * under "fields changed". Found by bedready.io (src/lib/convert.ts iniValue),
   * which this is ported from.
   *
   * The rest of the pattern is that file's too, for the reasons it gives: `[ \t]`
   * rather than `\s` so nothing can cross a line break (an EMPTY value then
   * captured the next line), `(\S.*)` so an empty value is no match, and only a
   * `;` and spaces allowed before the key, so `physical_printer_settings_id` is
   * never read as `printer_settings_id`. The uncommented form still reads — a
   * hand-written or older config has no `;`.
   */
  function iniValue(ini, key) {
    const m = new RegExp('^[ \\t]*;?[ \\t]*' + key + '[ \\t]*=[ \\t]*(\\S[^\\r\\n]*)$', 'im').exec(String(ini || ''));
    return m ? m[1].trim() : null;
  }

  /**
   * Rewrite one key in a PrusaSlicer config, KEEPING whatever prefix the line had —
   * `; ` on a real file, nothing on a bare one — so the rewritten file is the same
   * dialect it came in as. `value` may be a function of the old value. Returns
   * `{ text, hit }`; `hit` is false when the key is not there, so a caller reports a
   * field as changed only when it was.
   */
  function iniSet(text, key, value) {
    let hit = false;
    const re = new RegExp('^([ \\t]*;?[ \\t]*' + key + '[ \\t]*=)[ \\t]*([^\\r\\n]*)$', 'im');
    const out = text.replace(re, (_all, pre, old) => {
      hit = true;
      return pre + ' ' + (typeof value === 'function' ? value(old.trim()) : value);
    });
    return { text: out, hit };
  }

  /** Ordered filament colours from whatever config the file carries. */
  function extractFilaments(members) {
    let list = [];
    // Bambu/Orca JSON project settings.
    const projText = memberText(members, /project_settings\.config$/i)
      || memberText(members, /model_settings\.config$/i);
    const proj = tryJson(projText);
    if (proj && Array.isArray(proj.filament_colour)) {
      list = proj.filament_colour.map((c, i) => ({ index: i, color: normHex(c) })).filter((f) => f.color);
    }
    if (!list.length) {
      // Bambu/Orca slice_info.config — <filament id="1" color="#hex" used_g="..">.
      const slice = memberText(members, /slice_info\.config$/i);
      if (slice) {
        const out = [];
        // One entry per filament SLOT. A multi-plate file lists slot 1 once
        // per plate; listing every tag made a two-plate, two-colour project
        // read as four filaments.
        const slots = new Set();
        for (const tag of openTags(slice, 'filament', MAX_PLATES * MAX_PLATE_FILAMENTS)) {
          const id = attr(tag, 'id');
          if (id != null && slots.has(id)) continue;
          if (id != null) slots.add(id);
          const color = normHex(attr(tag, 'colou?r'));
          if (color) out.push({ index: out.length, color });
          if (out.length >= MAX_PLATE_FILAMENTS) break;
        }
        if (out.length) list = out;
      }
    }
    if (!list.length) {
      // PrusaSlicer: filament_colour = #a;#b;#c
      const prusa = memberText(members, CFG_PRUSA);
      if (prusa) {
        const line = iniValue(prusa, 'filament_colou?r');
        if (line) {
          list = line.split(/[;,]/).map((s) => normHex(s)).filter(Boolean)
            .map((color, i) => ({ index: i, color }));
        }
      }
    }
    // PrusaSlicer "Full Spectrum" (ColorMix): the real palette is the physical bases PLUS the virtual
    // (mixed) colours in *_full_spectrum.json; filament_colour only carries the bases, so the mixed states
    // (5+) would otherwise be invisible to conversion + Full-Spectrum planning. Prefer the FS palette when
    // it's strictly longer — mirrors the preview reader (lib/mf-mesh.js).
    if (mfMesh && mfMesh.fullSpectrumFromMembers) {
      const fsPal = mfMesh.fullSpectrumFromMembers(members).palette;
      if (fsPal && fsPal.length > list.length) {
        list = fsPal.map((color, i) => ({ index: i, color: normHex(color) })).filter((f) => f.color);
      }
    }
    return list;
  }

  /** What a PrusaSlicer project says about whose settings it holds (printer-profiles prusaSettingsOf), or null. */
  function prusaFacts(members) {
    const text = detectFlavour(members) === 'prusa' ? memberText(members, CFG_PRUSA) : null;
    if (text == null) return null;
    const get = (k) => (iniValue(text, k) || '').trim().replace(/^"|"$/g, '');
    const start = get('start_gcode').replace(/\\n/g, '\n').trim();
    const check = /M862\.3\s+P\s*\\?"?([\w.]+)/.exec(start); // a [placeholder] is not a name
    return {
      model: get('printer_model'), preset: get('printer_settings_id'),
      notes: [...get('printer_notes').matchAll(/PRINTER_MODEL_([\w.]+)/g)].map((m) => m[1].replace(/\\n.*$/, '')),
      check: check ? check[1] : null,
      tools: get('nozzle_diameter') ? get('nozzle_diameter').split(',').length : 0,
      // PrusaSlicer's bare default stands where a file had none.
      hasStart: !!start && !/^G28 ; home all axes\s*\n\s*G1 Z5 F5000\b/.test(start),
      hasParts: members.some((m) => /Slic3r_PE_model\.config$/i.test(m.name)),
    };
  }

  /** Height ranges with only what belongs to the model: which filament, and how thick a layer. */
  function modelRangesOnly(xml) {
    return xml.replace(/[ \t]*<option\s+opt_key="(?!(?:extruder|layer_height)")[^"]*"\s*(?:\/>|>[^<]*<\/option>)[ \t]*\r?\n?/g, '');
  }

  /**
   * Best-effort source metadata for the pre-convert summary: original printer, bed, nozzle,
   * layer height, per-filament grams, total grams and print time. Never throws — a field we
   * can't find is simply omitted.
   */
  // SPOOL MATCH: per-filament material names (filament_type), when they line up with the palette.
  function filamentTypes(members, n) {
    const proj = tryJson(memberText(members, /project_settings\.config$/i));
    let t = proj && Array.isArray(proj.filament_type) ? proj.filament_type : null;
    if (!t) {
      const prusa = memberText(members, CFG_PRUSA);
      const line = prusa ? iniValue(prusa, 'filament_type') : null;
      if (line) t = line.split(';').map((x) => x.trim().replace(/^"|"$/g, ''));
    }
    return t && t.length === n ? t.map((x) => String(x || '')) : null;
  }

  function extractMeta(members) {
    const meta = { printerModel: null, nozzle: null, layerHeight: null, bed: null, grams: [], totalGrams: 0, printMinutes: null };
    const projText = memberText(members, /project_settings\.config$/i) || memberText(members, /model_settings\.config$/i);
    const proj = tryJson(projText);
    if (proj) {
      meta.printerModel = proj.printer_model || proj.printer_settings_id || null;
      const nz = proj.nozzle_diameter;
      meta.nozzle = Array.isArray(nz) ? Number(nz[0]) : (Number(nz) || null);
      meta.layerHeight = Number(proj.layer_height) || null;
      const pa = proj.printable_area; // ["0x0","256x0","256x256","0x256"]
      if (Array.isArray(pa) && pa.length >= 3) {
        let mx = 0, my = 0;
        for (const s of pa) { const c = /(-?[\d.]+)x(-?[\d.]+)/.exec(String(s)); if (c) { mx = Math.max(mx, +c[1]); my = Math.max(my, +c[2]); } }
        if (mx && my) meta.bed = { x: Math.round(mx), y: Math.round(my) };
      }
    }
    const slice = memberText(members, /slice_info\.config$/i);
    let plateGrams = null;
    if (slice) {
      for (const tag of openTags(slice, 'filament', MAX_PLATES * MAX_PLATE_FILAMENTS)) {
        const g = bounded(attr(tag, 'used_g'), MAX_GRAMS);
        if (!isNaN(g)) meta.grams.push(g);
      }
      if (!meta.printerModel) { const pm = /(?:printer_model_id|Printer Model)"?\s*(?:=|value=)?\s*"?([^"<>]+)"?/i.exec(slice); if (pm) meta.printerModel = pm[1].trim(); }
      // Bambu/Orca write this as <metadata key="prediction" value="7200"/>, so the
      // number is in a SEPARATE attribute from the name. Matching `prediction=`
      // never fired on a real file — grams came through and the time silently did
      // not. The bare-attribute form is kept as a fallback for older writers.
      //
      // EVERY PLATE, NOT THE FIRST. A multi-plate file writes one <plate> block
      // each, with its own prediction and its own filaments. The time used to be
      // the first plate's while the grams above were every plate's, so
      // model-intake priced a two-plate file at one plate's hours against two
      // plates' filament (found on a real Bambu/Orca file by the Mac session,
      // whose KhaytEngine.slicerFigures reads plates the same way).
      const predOf = (t) => {
        const pt = /key="prediction"\s+value="(\d+)"/i.exec(t) || /\bprediction="(\d+)"/i.exec(t);
        if (!pt) return null;
        const v = bounded(pt[1], MAX_SECONDS);
        return isNaN(v) ? null : v;
      };
      const plateBlocks = tagBlocks(slice, 'plate', MAX_PLATES);
      if (plateBlocks.length) {
        let secs = 0, timed = false, rawGrams = 0;
        const plates = [];
        // The shop's own plate names live in model_settings.config, keyed by
        // `plater_id` — the same number slice_info writes as the plate's
        // `index`. Absent (an exported plate, a non-Bambu writer) is no name.
        const names = plateNames(members);
        // Per filament SLOT across every plate: slot 1 on plate 2 is the same
        // spool as slot 1 on plate 1, so the project's own use of each spool is
        // the sum — what a shop needs to know it has enough of each colour.
        const bySlot = new Map();
        // A plate index is a small whole number the slicer counts from 1. One
        // that is not (1e20, a repeat) is replaced by the next free one, so a
        // crafted file cannot hand the apps a number no Int holds or two
        // plates the screen cannot tell apart.
        const usedIndex = new Set();
        plateBlocks.forEach((pb, i) => {
          const s = predOf(pb);
          if (s != null) { secs += s; timed = true; }
          let g = 0;
          const filaments = [];
          for (const tag of openTags(pb, 'filament', MAX_PLATE_FILAMENTS)) {
            const v = bounded(attr(tag, 'used_g'), MAX_GRAMS);
            if (!isNaN(v)) g += v;
            const m = bounded(attr(tag, 'used_m'), MAX_METERS);
            const id = cleanText(attr(tag, 'id'), 16) || String(filaments.length + 1);
            const f = {
              id,
              type: cleanText(attr(tag, 'type'), 40) || null,
              color: cleanText(attr(tag, 'colou?r'), 16) || null,
              grams: isNaN(v) ? 0 : Math.round(v * 100) / 100,
              meters: isNaN(m) ? 0 : Math.round(m * 100) / 100,
            };
            filaments.push(f);
            const had = bySlot.get(id);
            if (had) { had.grams += f.grams; had.meters += f.meters; }
            else if (bySlot.size < MAX_PLATE_FILAMENTS) bySlot.set(id, { ...f });
          }
          if (!g) {
            const w = /key="weight"\s+value="([\d.]+)"/i.exec(pb);
            const wv = w ? bounded(w[1], MAX_GRAMS) : NaN;
            if (!isNaN(wv)) g = wv;
          }
          g = Math.min(g, MAX_GRAMS);
          rawGrams += g;
          const idx = /key="index"\s+value="(\d{1,9})"/i.exec(pb);
          const ft = filaments.find((f) => f.type);
          let index = idx ? +idx[1] : i + 1;
          if (!(index >= 1 && index <= MAX_PLATE_INDEX) || usedIndex.has(index)) {
            index = i + 1;
            while (usedIndex.has(index)) index += 1;
          }
          usedIndex.add(index);
          plates.push({
            index,
            name: names.get(index) || null,
            printTimeMins: s != null ? Math.round(s / 60) : null,
            filamentGrams: Math.round(g * 10) / 10,
            filamentType: ft ? ft.type : null,
            filaments,
          });
        });
        if (timed) meta.printMinutes = Math.round(secs / 60);
        if (plates.length >= 2) meta.plates = plates;
        if (bySlot.size) {
          meta.filaments = [...bySlot.values()].map((f) => ({
            ...f, grams: Math.round(f.grams * 100) / 100, meters: Math.round(f.meters * 100) / 100,
          }));
        }
        // The grams, too, are the plates' own — including a plate that reports
        // only its weight — so the two figures always describe the same print.
        // Summed before rounding: 34.75 + 32.75 is 67.5, where the plates'
        // own 0.1 g figures (34.8 + 32.8) would have made it 67.6.
        plateGrams = rawGrams;
      } else {
        const s = predOf(slice);
        if (s != null) meta.printMinutes = Math.round(s / 60);
      }
    }
    const prusa = memberText(members, CFG_PRUSA);
    if (prusa) {
      // iniValue, not a bare `^key =`: a real PrusaSlicer file comments every line out
      // (`; printer_model = MK4S`), and the bare form found nothing in one.
      if (!meta.printerModel) { const p = iniValue(prusa, 'printer_model'); if (p) meta.printerModel = p; }
      if (!meta.nozzle) { const nz = /^[\d.]+/.exec(iniValue(prusa, 'nozzle_diameter') || ''); if (nz) meta.nozzle = +nz[0]; }
      if (!meta.layerHeight) { const lh = /^[\d.]+/.exec(iniValue(prusa, 'layer_height') || ''); if (lh) meta.layerHeight = +lh[0]; }
      if (!meta.bed) { const bs = iniValue(prusa, 'bed_shape'); if (bs) { const pts = bs.split(',').map((s) => s.split('x').map(Number)); const xs = pts.map((p) => p[0]).filter(Number.isFinite), ys = pts.map((p) => p[1]).filter(Number.isFinite); if (xs.length && ys.length) meta.bed = { x: Math.round(Math.max(...xs)), y: Math.round(Math.max(...ys)) }; } }
    }
    meta.totalGrams = Math.round((plateGrams != null && plateGrams > 0 ? plateGrams : meta.grams.reduce((a, b) => a + b, 0)) * 10) / 10;
    return meta;
  }

  const UNIT_MM = { micron: 0.001, micrometer: 0.001, millimeter: 1, centimeter: 10, meter: 1000, inch: 25.4, foot: 304.8 };
  const parseT = (s) => { const t = String(s || '').trim().split(/\s+/).map(Number); return (t.length === 12 && t.every(Number.isFinite)) ? t : null; };
  const cornersOf = (b) => { const o = []; for (const X of [b.mnx, b.mxx]) for (const Y of [b.mny, b.mxy]) for (const Z of [b.mnz, b.mxz]) o.push([X, Y, Z]); return o; };
  const applyT = (p, t) => t ? [p[0] * t[0] + p[1] * t[3] + p[2] * t[6] + t[9], p[0] * t[1] + p[1] * t[4] + p[2] * t[7] + t[10], p[0] * t[2] + p[1] * t[5] + p[2] * t[8] + t[11]] : p;
  const bboxOf = (pts) => { let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity; for (const p of pts) { if (p[0] < x0) x0 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[2] < z0) z0 = p[2]; if (p[0] > x1) x1 = p[0]; if (p[1] > y1) y1 = p[1]; if (p[2] > z1) z1 = p[2]; } return { mnx: x0, mny: y0, mnz: z0, mxx: x1, mxy: y1, mxz: z1 }; };

  /**
   * Overall model footprint (mm) from the mesh — the union of every build item's transformed
   * object bounding box, honouring the file's declared unit and resolving <component>-composed
   * assemblies recursively. Best-effort and safe-by-default: returns null (→ no fit verdict shown)
   * whenever geometry can't be fully resolved, so the bed-fit check never reports a false "Fits".
   */
  function computeBounds(members) {
    const norm = (p) => String(p || '').replace(/^\/+/, '').toLowerCase();
    // Parse EVERY .model member: Bambu/Orca "split" 3MFs keep geometry in 3D/Objects/*.model
    // referenced by p:path from the root, so a single-member read resolved to null (→ no fit
    // verdict). Objects are keyed "<normpath>#<id>" so cross-file <component> refs resolve;
    // the root is the member carrying the <build> block. Mirrors _extractCore's keying.
    // `size` is the declared length, so an oversized mesh is skipped without being
    // inflated first — the filter used to read m.data and pay for every member it
    // then threw away.
    const modelMembers = members.filter((m) => /\.model$/i.test(m.name) && memberSize(m) <= 48 * 1024 * 1024);
    if (!modelMembers.length) return null;

    const objs = {};
    let rootKey = null, rootText = '', scale = 1, firstKey = null, firstScale = 1;
    for (const mm of modelMembers) {
      let text;
      try { text = mm.data.toString('utf8'); } catch (_) { continue; } // over V8's string limit — skip, don't fail all
      const fkey = norm(mm.name);
      const fscale = UNIT_MM[((/<model\b[^>]*\bunit="([^"]+)"/i.exec(text) || [])[1] || 'millimeter').toLowerCase()] || 1;
      if (!firstKey) { firstKey = fkey; firstScale = fscale; }
      if (!rootKey && /<build\b[^>]*>[\s\S]*?<item\b/i.test(text)) { rootKey = fkey; rootText = text; scale = fscale; }
      const objRe = /<object\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/object>/g; let om;
      while ((om = objRe.exec(text))) {
        const block = om[2];
        const comps = [];
        const cRe = /<component\b([^>]*?)\/?>/g; let cm;
        while ((cm = cRe.exec(block))) {
          const ref = (/\bobjectid="([^"]+)"/i.exec(cm[1]) || [])[1];
          if (!ref) continue;
          const pp = (/\b(?:p:)?path="([^"]+)"/i.exec(cm[1]) || [])[1];
          comps.push({ ref, path: pp ? norm(pp) : fkey, t: parseT((/transform="([^"]+)"/i.exec(cm[1]) || [])[1]) });
        }
        const vRe = /<vertex\b([^>]*?)\/?>/g; let vm;
        let mnx = Infinity, mny = Infinity, mnz = Infinity, mxx = -Infinity, mxy = -Infinity, mxz = -Infinity, has = false;
        while ((vm = vRe.exec(block))) { const va = vm[1]; const x = parseFloat((/\bx=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]), y = parseFloat((/\by=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]), z = parseFloat((/\bz=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]); if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue; has = true; if (x < mnx) mnx = x; if (y < mny) mny = y; if (z < mnz) mnz = z; if (x > mxx) mxx = x; if (y > mxy) mxy = y; if (z > mxz) mxz = z; }
        objs[fkey + '#' + om[1]] = { verts: has ? { mnx, mny, mnz, mxx, mxy, mxz } : null, comps };
      }
    }
    if (!Object.keys(objs).length) return null;
    if (!rootKey) { rootKey = firstKey; rootText = ''; scale = firstScale; } // no <build> → resolve every object

    // Resolve an object's bbox in its own local space (memoized, cycle-guarded). Returns null if
    // any referenced component can't be resolved — the caller then bails rather than under-count.
    const memo = {};
    function resolve(key, seen) {
      if (memo[key]) return memo[key];
      const o = objs[key];
      if (!o || (seen && seen.has(key))) return null;
      const pts = [];
      if (o.verts) pts.push(...cornersOf(o.verts));
      for (const c of o.comps) {
        const child = resolve(c.path + '#' + c.ref, new Set(seen || []).add(key));
        if (!child) return null;
        for (const p of cornersOf(child)) pts.push(applyT(p, c.t));
      }
      if (!pts.length) return null;
      return (memo[key] = bboxOf(pts));
    }

    const buildBlock = (/<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(rootText || '') || [])[1];
    const items = [];
    if (buildBlock) { const itRe = /<item\b[^>]*>/g; let im; while ((im = itRe.exec(buildBlock))) items.push(im[0]); }
    // Per plate, for the reason measureMesh gives: a footprint drawn round
    // every plate at once is the layout, and `fitWarnings` was telling a shop
    // its 80 mm part would not go on a 256 mm bed because plate two sat 300 mm
    // to the right of plate one.
    const byPlate = new Map();
    const push = (k, p) => { let a = byPlate.get(k); if (!a) byPlate.set(k, (a = [])); a.push(p); };
    if (items.length) {
      const onPlate = plateOf(members);
      for (const it of items) {
        const oid = (/objectid="([^"]+)"/i.exec(it) || [])[1];
        const b = resolve(rootKey + '#' + oid, null);
        if (!b) return null; // an unresolvable item → don't trust the footprint
        const t = parseT((/transform="([^"]+)"/i.exec(it) || [])[1]);
        for (const p of cornersOf(b)) push(onPlate.get(String(oid)) || 1, applyT(p, t));
      }
    } else {
      for (const key in objs) { const b = resolve(key, null); if (b) for (const p of cornersOf(b)) push(1, p); }
    }
    if (!byPlate.size) return null;
    const boxes = new Map();
    for (const [k, pts] of byPlate) { const g = bboxOf(pts); boxes.set(k, { minX: g.mnx, minY: g.mny, minZ: g.mnz, maxX: g.mxx, maxY: g.mxy, maxZ: g.mxz }); }
    const g = largestPlate(boxes);
    return { x: Math.round((g.maxX - g.minX) * scale * 10) / 10, y: Math.round((g.maxY - g.minY) * scale * 10) / 10, z: Math.round((g.maxZ - g.minZ) * scale * 10) / 10 };
  }

  /**
   * Extract the model's triangle soup in global mm coordinates — vertices resolved through
   * each object's triangles, <component> assemblies (recursively) and the build items'
   * transforms, scaled by the file's declared unit. Used to write a 3MF back out to STL.
   * Returns null when geometry can't be fully resolved or the mesh is too large to scan.
   */
  // Core mesh reader. Parses EVERY .model member (Bambu/Orca "split" 3MFs keep geometry in
  // 3D/Objects/*.model referenced via p:path), keys objects "<normpath>#<id>", follows
  // components / build items. When wantPaint, also captures each triangle's per-facet paint
  // code (Bambu/Orca paint_color, Prusa mmu_segmentation) in emit order for true multicolour.
  function _extractCore(members, wantPaint, opts) {
    const norm = (p) => String(p || '').replace(/^\/+/, '').toLowerCase();
    // Cap per-member size only near V8's max string length (~512M chars) — a detailed model can
    // keep its whole mesh in one big 3D/Objects/*.model part, and dropping it left us with just
    // the component-reference root (no vertices) → an empty mesh. 480MB comfortably clears the
    // largest real files while staying under the toString() limit.
    const modelMembers = members.filter((m) => /\.model$/i.test(m.name) && memberSize(m) <= 480 * 1024 * 1024);
    if (!modelMembers.length) return null;
    // Preview thinning: a multi-million-triangle model only needs a representative slice on
    // screen. Rather than build every triangle as a nested array (gigabytes, seconds of stall,
    // and OOM in the main process) then decimate, count facets up front and keep only every
    // Nth during the parse. opts.maxTris caps the built mesh; without it we keep everything
    // (the STL-export path needs the full mesh). thinned flags that geometry was sampled.
    const maxTris = (opts && opts.maxTris > 0) ? opts.maxTris : 0;
    let stride = 1;
    if (maxTris) {
      let total = 0; const needle = Buffer.from('<triangle');
      for (const mm of modelMembers) { let i = 0; const b = mm.data; while ((i = b.indexOf(needle, i)) !== -1) { total++; i += needle.length; } }
      if (total > maxTris) stride = Math.ceil(total / maxTris);
    }
    const thinned = stride > 1;
    let gTri = 0; // running facet counter across all objects, for uniform stride sampling
    const paintRe = /\b(?:paint_color|(?:slic3r(?:pe)?:)?mmu_segmentation)="([^"]+)"/i;
    const objs = {};
    // Only the root file's text (the one with the <build> block) is needed after parsing; keeping
    // every file's text would double-hold a 200MB+ geometry part. Each non-root text is dropped as
    // its loop iteration ends so peak memory is ~one big file at a time.
    let rootKey = null, rootText = '', scale = 1, firstKey = null, firstScale = 1;
    for (const mm of modelMembers) {
      let text;
      try { text = mm.data.toString('utf8'); } catch (_) { continue; } // over V8's string limit — skip, don't fail all
      const fkey = norm(mm.name);
      const fscale = UNIT_MM[((/<model\b[^>]*\bunit="([^"]+)"/i.exec(text) || [])[1] || 'millimeter').toLowerCase()] || 1;
      if (!firstKey) { firstKey = fkey; firstScale = fscale; }
      if (!rootKey && /<build\b[^>]*>[\s\S]*?<item\b/i.test(text)) { rootKey = fkey; rootText = text; scale = fscale; }
      const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g; let om;
      while ((om = objRe.exec(text))) {
        const id = (/\bid="([^"]+)"/i.exec(om[1]) || [])[1];
        if (!id) continue;
        const block = om[2];
        const verts = [];
        // Robust float parse: accepts scientific notation incl. negative exponents (1.5e-3),
        // single OR double quotes, in any x/y/z order — a single unparsed vertex would corrupt
        // every triangle that indexes it and collapse the whole mesh, so this must be forgiving.
        const vRe = /<vertex\b([^>]*?)\/?>/g; let vm;
        while ((vm = vRe.exec(block))) {
          const va = vm[1];
          const x = parseFloat((/\bx=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]);
          const y = parseFloat((/\by=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]);
          const z = parseFloat((/\bz=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]);
          // null (not [0,0,0]) for an unparseable vertex: keeps index alignment while letting the
          // a&&b&&c guards drop any triangle that references it — otherwise it spikes to the origin.
          verts.push((Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) ? [x, y, z] : null);
        }
        const tris = [];
        const paint = wantPaint ? [] : null;
        // `[^>]*?` (not `[^>/]*`) so an attribute value containing a "/" — some slicers put
        // one in paint/segmentation data — doesn't truncate the match and silently drop facets.
        const tRe = /<triangle\b([^>]*?)\/?>/g; let tm;
        while ((tm = tRe.exec(block))) {
          if (stride > 1 && (gTri++ % stride) !== 0) continue; // keep only every Nth facet
          const a = tm[1];
          const v1 = (/\bv1=["']?(\d+)/.exec(a) || [])[1], v2 = (/\bv2=["']?(\d+)/.exec(a) || [])[1], v3 = (/\bv3=["']?(\d+)/.exec(a) || [])[1];
          if (v1 == null || v2 == null || v3 == null) continue;
          tris.push([+v1, +v2, +v3]);
          if (wantPaint) { const pm = paintRe.exec(a); paint.push(pm ? pm[1] : null); }
        }
        const comps = [];
        const cRe = /<component\b([^>]*?)\/?>/g; let cm;
        while ((cm = cRe.exec(block))) {
          const ref = (/\bobjectid="([^"]+)"/i.exec(cm[1]) || [])[1];
          if (!ref) continue;
          const pp = (/\b(?:p:)?path="([^"]+)"/i.exec(cm[1]) || [])[1];
          comps.push({ ref, path: pp ? norm(pp) : fkey, t: parseT((/transform="([^"]+)"/i.exec(cm[1]) || [])[1]) });
        }
        objs[fkey + '#' + id] = { verts, tris, paint, comps };
      }
    }
    if (!Object.keys(objs).length) return null;
    if (!rootKey) { rootKey = firstKey; scale = firstScale; } // no <build> block → resolve every object

    const memo = {};
    function resolve(key, seen) {
      if (memo[key]) return memo[key];
      const o = objs[key];
      if (!o || (seen && seen.has(key))) return null;
      const geo = [], pnt = [];
      for (let i = 0; i < o.tris.length; i++) {
        const t = o.tris[i], a = o.verts[t[0]], b = o.verts[t[1]], c = o.verts[t[2]];
        if (a && b && c) { geo.push([a, b, c]); if (wantPaint) pnt.push(o.paint ? o.paint[i] : null); }
      }
      for (const cp of o.comps) {
        const child = resolve(cp.path + '#' + cp.ref, new Set(seen || []).add(key));
        if (child) for (let i = 0; i < child.geo.length; i++) { geo.push(child.geo[i].map((p) => applyT(p, cp.t))); if (wantPaint) pnt.push(child.pnt[i]); }
      }
      return (memo[key] = { geo, pnt });
    }

    const buildBlock = (/<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(rootText || '') || [])[1];
    const items = [];
    if (buildBlock) { const itRe = /<item\b([^>]*?)\/?>/g; let im; while ((im = itRe.exec(buildBlock))) items.push(im[1]); }
    // COUNT BEFORE BUILDING. resolve() memoises each object, but its OUTPUT still multiplies:
    // an object referencing the next one twice, thirty levels deep over one triangle, is 2^30
    // triangles of nested arrays, and the process dies of memory long before it finishes. The
    // same count, memoised as numbers, costs one pass over the objects — so a model that would
    // come out past the ceiling mf-mesh already treats as impractical to even decode is refused
    // here, before anything is built. Below the ceiling nothing changes.
    const tally = {};
    const countOf = (key, depth) => {
      if (tally[key] != null) return tally[key];
      const o = objs[key];
      if (!o || depth > 64) return 0;
      tally[key] = 0; // a cycle counts as nothing, as resolve() drops it
      let n = o.tris.length;
      for (const cp of o.comps) n += countOf(cp.path + '#' + cp.ref, depth + 1);
      return (tally[key] = n);
    };
    let produced = 0;
    if (items.length) {
      for (const it of items) {
        const oid = (/\bobjectid="([^"]+)"/i.exec(it) || [])[1];
        const pp = (/\b(?:p:)?path="([^"]+)"/i.exec(it) || [])[1];
        if (oid) produced += countOf((pp ? norm(pp) : rootKey) + '#' + oid, 0);
      }
    } else {
      for (const k in objs) produced += countOf(k, 0);
    }
    if (produced > MAX_BUILT_TRIANGLES) return null;

    const soup = [], paintOut = [], objOut = [];
    // `oid` — the top-level (build-item) object id each facet belongs to, so the preview can
    // group triangles into build plates. Only tracked when wantPaint (the rich-preview path).
    const emit = (tri, code, t, oid) => { soup.push(tri.map((p) => { const q = applyT(p, t); return [q[0] * scale, q[1] * scale, q[2] * scale]; })); if (wantPaint) { paintOut.push(code); objOut.push(oid || null); } };
    if (items.length) {
      for (const it of items) {
        const oid = (/\bobjectid="([^"]+)"/i.exec(it) || [])[1];
        if (!oid) continue;
        const pp = (/\b(?:p:)?path="([^"]+)"/i.exec(it) || [])[1];
        const r = resolve((pp ? norm(pp) : rootKey) + '#' + oid, null);
        if (!r) continue; // skip an unresolved item rather than drop the whole mesh
        const t = parseT((/transform="([^"]+)"/i.exec(it) || [])[1]);
        for (let i = 0; i < r.geo.length; i++) emit(r.geo[i], wantPaint ? r.pnt[i] : null, t, oid);
      }
    } else {
      for (const k in objs) { const r = resolve(k, null); const oid = k.split('#')[1]; if (r) for (let i = 0; i < r.geo.length; i++) emit(r.geo[i], wantPaint ? r.pnt[i] : null, null, oid); }
    }
    // Last resort: the build/component graph resolved to nothing (unusual references, a broken
    // p:path, a build item pointing at a missing id…) but we DID parse real meshes. Render their
    // raw triangles untransformed rather than give up — a navigable model beats a flat image.
    if (!soup.length) {
      for (const k in objs) {
        const o = objs[k], oid = k.split('#')[1];
        for (let i = 0; i < o.tris.length; i++) {
          const t = o.tris[i], a = o.verts[t[0]], b = o.verts[t[1]], c = o.verts[t[2]];
          if (a && b && c) emit([a, b, c], wantPaint && o.paint ? o.paint[i] : null, null, oid);
        }
      }
    }
    if (!soup.length) return null;
    return wantPaint ? { triangles: soup, paint: paintOut, objIds: objOut, thinned } : soup;
  }

  /**
   * The shop's name for each plate, by `plater_id`, from a Bambu/Orca
   * Metadata/model_settings.config. Only names someone actually typed — an
   * empty `plater_name` is no name. Empty map when the file carries none.
   */
  function plateNames(members) {
    const out = new Map();
    const text = memberText(members, /model_settings\.config$/i);
    if (!text) return out;
    for (const block of tagBlocks(text, 'plate', MAX_PLATES)) {
      let id = null, name = '';
      for (const tag of openTags(block, 'metadata', 4096)) {
        const key = attr(tag, 'key');
        if (key === 'plater_id' && id == null) {
          const v = /^\d{1,9}$/.test(attr(tag, 'value') || '') ? +attr(tag, 'value') : NaN;
          if (v >= 1 && v <= MAX_PLATE_INDEX) id = v;
        } else if (key === 'plater_name' && !name) {
          name = cleanText(attr(tag, 'value'), MAX_PLATE_NAME);
        }
      }
      if (id != null && name) out.set(id, name);
    }
    return out;
  }

  /** Every `plater_id` in model_settings.config, in file order; [] when it carries none. */
  function plateIds(members) {
    const text = memberText(members, /model_settings\.config$/i);
    if (!text) return [];
    const out = [];
    for (const block of tagBlocks(text, 'plate', MAX_PLATES)) {
      for (const tag of openTags(block, 'metadata', 4096)) {
        if (attr(tag, 'key') !== 'plater_id') continue;
        const v = /^\d{1,9}$/.test(attr(tag, 'value') || '') ? +attr(tag, 'value') : NaN;
        if (v >= 1 && v <= MAX_PLATE_INDEX && out.indexOf(v) < 0) out.push(v);
        break;
      }
    }
    return out;
  }

  /**
   * The swap plan's custom_gcode_per_layer.xml, with its one <plate> block repeated for every
   * plate. swap-pauses writes plate 1 only; detectColorBandsForMesh returns a plan for a
   * multi-plate file only when every plate agrees on it, so each plate takes the same pauses —
   * but a plate with no block of its own prints with none, its upper bands in the wrong colour.
   */
  function pausesForEveryPlate(xml, ids) {
    if (!xml || ids.length < 2) return xml;
    const m = /<plate>[\s\S]*?<\/plate>/.exec(xml);
    if (!m) return xml;
    const blocks = ids.map((id) => m[0].replace(/<plate_info id="\d+"\/>/, `<plate_info id="${id}"/>`)).join('\n  ');
    return xml.slice(0, m.index) + blocks + xml.slice(m.index + m[0].length);
  }

  // Build-plate assignments from a Bambu/Orca Metadata/model_settings.config: one entry per
  // <plate>, listing the object ids it holds (from its <model_instance> object_id metadata).
  // Lets the preview offer a per-plate view. Returns [] for single-plate / non-Bambu files.
  function extractPlates(members) {
    const text = memberText(members, /model_settings\.config$/i);
    if (!text) return [];
    const plates = [];
    for (const block of tagBlocks(text, 'plate', MAX_PLATES)) {
      let name = null;
      const ids = [];
      for (const tag of openTags(block, 'metadata', 65536)) {
        const key = attr(tag, 'key');
        if ((key === 'plater_name' || key === 'name') && name == null) name = cleanText(attr(tag, 'value'), MAX_PLATE_NAME) || null;
        else if (key === 'object_id') { const v = attr(tag, 'value'); if (v) ids.push(v); }
      }
      const objectIds = Array.from(new Set(ids));
      if (objectIds.length) plates.push({ name, objectIds });
    }
    return plates;
  }

  /**
   * Which plate each build-item object sits on, 1-based, in the order the
   * slicer wrote the `<plate>` blocks. Empty for a file with no plate
   * structure — a plain 3MF is one plate, and every object is on it.
   *
   * On top of extractPlates rather than beside it, and by BLOCK ORDER rather
   * than the `plater_id` value on purpose: the Mac app numbers plates the same
   * way, and the two apps write the same geometryKey into the same record.
   * Which plate is "plate 2" never matters; which objects share a plate does.
   */
  function plateOf(members) {
    const out = new Map();
    extractPlates(members).forEach((pl, i) => {
      for (const id of pl.objectIds) if (!out.has(String(id))) out.set(String(id), i + 1);
    });
    return out;
  }

  /**
   * The plate whose footprint is largest — the one that decides whether a
   * file can be printed at all. Ties go to the lowest plate number, so two
   * readers walking the same file pick the same plate.
   * @param {Map<number, {minX,minY,minZ,maxX,maxY,maxZ}>} boxes
   */
  function largestPlate(boxes) {
    let best = null, bestKey = Infinity, bestArea = -1;
    for (const [k, b] of boxes) {
      const area = (b.maxX - b.minX) * (b.maxY - b.minY);
      if (area > bestArea || (area === bestArea && k < bestKey)) { best = b; bestKey = k; bestArea = area; }
    }
    return best;
  }

  /**
   * Which filaments each PLATE actually uses.
   *
   * `filament_colour` in project_settings.config is file-wide, so a multi-plate project
   * reports one palette for everything in it — and the converter recommended the same four
   * spools for every plate. On a real 18-plate poster those plates are different designs:
   * some are white/amber/green, others red/blue/black, and no single plate uses more than
   * five. Loading one global set means loading spools a plate never touches.
   *
   * It also changes the verdict. File-wide that project reads as six colours and therefore
   * a Full-Spectrum job; per plate almost all of it fits four heads and prints outright.
   *
   * @returns {Array<{index, name, colorIndices:number[], colors:string[], sampled:boolean}>}
   *   empty when the file has no plate structure or the mesh cannot be read.
   */
  function platePalettes(members) {
    if (!mfMesh || !mfMesh.extractMeshFromMembers) return [];
    let mesh = null;
    try { mesh = mfMesh.extractMeshFromMembers(members); } catch (_) { return []; }
    if (!mesh || !mesh.faceState || !Array.isArray(mesh.parts) || !Array.isArray(mesh.plates)) return [];

    const pal = Array.isArray(mesh.palette) ? mesh.palette : [];
    const faces = mesh.faceState;
    // A thinned mesh can miss a colour that covers very few faces, so say so rather than
    // let a caller present a sampled answer as the whole truth.
    const sampled = !!mesh.sampled;

    return mesh.plates.map((plate, i) => {
      const used = new Set();
      for (const pi of (plate.partIndices || [])) {
        const part = mesh.parts[pi];
        if (!part) continue;
        // The part's own slots, read over every triangle with a painted face's state 0 taken as
        // THIS part's filament (lib/mf-mesh.js). Reading faceState here mapped state 0 to slot 1
        // whatever the part was set to, and saw only the faces the preview kept.
        if (Array.isArray(part.slots)) {
          for (const n of part.slots) used.add(Math.min(n - 1, Math.max(0, pal.length - 1)));
          continue;
        }
        for (let f = part.start; f < part.end && f < faces.length; f++) {
          const st = faces[f];
          used.add(st >= 1 ? Math.min(st - 1, Math.max(0, pal.length - 1)) : 0);
        }
      }
      const colorIndices = [...used].sort((a, b) => a - b);
      return {
        index: i,
        name: plate.name || null,
        colorIndices,
        colors: colorIndices.map((k) => pal[k]).filter(Boolean),
        sampled,
      };
    });
  }

  /**
   * How many facets a 3MF holds, WITHOUT building any of them.
   *
   * A byte scan for `<triangle`, which is what _extractCore already does to work
   * out its preview stride — lifted out because the cost of reading a 3MF's mesh
   * is per triangle, and a caller deciding whether it can afford one should be
   * able to ask before it commits. Measured on real files, a geometry-only 3MF
   * costs ~68x its own size in heap once the nested arrays exist: 27.8 MB in,
   * 1,886 MB out. Bytes are a poor proxy for that; facets are the actual unit.
   */
  function countTriangles(members) {
    const modelMembers = (members || []).filter((m) => /\.model$/i.test(m.name) && memberSize(m) <= 480 * 1024 * 1024);
    let total = 0;
    const needle = Buffer.from('<triangle');
    for (const mm of modelMembers) {
      let i = 0; const b = mm.data;
      if (!b) continue;
      while ((i = b.indexOf(needle, i)) !== -1) { total++; i += needle.length; }
    }
    return total;
  }

  /**
   * Volume, area, bounding box and facet count for a 3MF's mesh — WITHOUT ever
   * holding the mesh.
   *
   * _extractCore is the right shape for what it is for: the converter, the STL
   * export and the preview all need the triangles themselves. Measuring does
   * not, and going through that path to get four numbers is what made a real
   * model unreadable. It materialises twice — `resolve()` memoises each object's
   * geometry as nested `[[x,y,z],…]`, then `emit()` builds a second transformed
   * copy in `soup` — so a 229 MB / 13.2M-facet poster wants about 10 GB.
   *
   * This walks the same graph, in the same order, applying the same transforms
   * in the same sequence, and folds each triangle into a running total as it
   * goes. Per object it holds vertices in a Float64Array and triangle indices in
   * a Uint32Array: for that same poster, ~330 MB of typed arrays instead of ten
   * gigabytes of small objects.
   *
   * Float64, not Float32, on purpose. The vertices come out of parseFloat as
   * doubles and narrowing them would move the last digits of every volume — the
   * numbers here are asserted EQUAL to accumulateTriangles(extractTriangles(…)),
   * not merely close, and the order of the adds is preserved to keep them so.
   *
   * Returns null when there is no mesh to measure, exactly as _extractCore does,
   * so the caller's "no geometry" branch is unchanged.
   *
   * `perItem`: instead, each build item's own [x0, y0, x1, y1] in mm, in the build's order; null for one
   * with no mesh. For centrePlates.
   */
  function measureMesh(members, perItem) {
    const norm = (p) => String(p || '').replace(/^\/+/, '').toLowerCase();
    const modelMembers = (members || []).filter((m) => /\.model$/i.test(m.name) && memberSize(m) <= 480 * 1024 * 1024);
    if (!modelMembers.length) return null;

    // Counting first so each array is allocated once at its final size. A grown
    // array reallocates and copies, which for 13M facets is the cost this whole
    // function exists to avoid.
    const countOf = (str, needle) => {
      let n = 0, i = 0;
      while ((i = str.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
      return n;
    };

    const objs = {};
    let rootKey = null, rootText = '', scale = 1, firstKey = null, firstScale = 1;
    for (const mm of modelMembers) {
      let text;
      try { text = mm.data.toString('utf8'); } catch (_) { continue; }
      const fkey = norm(mm.name);
      const fscale = UNIT_MM[((/<model\b[^>]*\bunit="([^"]+)"/i.exec(text) || [])[1] || 'millimeter').toLowerCase()] || 1;
      if (!firstKey) { firstKey = fkey; firstScale = fscale; }
      if (!rootKey && /<build\b[^>]*>[\s\S]*?<item\b/i.test(text)) { rootKey = fkey; rootText = text; scale = fscale; }
      const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g; let om;
      while ((om = objRe.exec(text))) {
        const id = (/\bid="([^"]+)"/i.exec(om[1]) || [])[1];
        if (!id) continue;
        const block = om[2];

        const nv = countOf(block, '<vertex');
        const verts = new Float64Array(nv * 3);
        // A vertex that will not parse is dropped rather than snapped to the
        // origin, which would spike every triangle indexing it. The mask keeps
        // index alignment while letting the guard below skip those facets —
        // same contract as the `null` _extractCore pushes.
        const vok = new Uint8Array(nv);
        /* One regex for the whole vertex where the attributes are in the usual
         * order, three only where they are not. Every writer in the wild emits
         * x, y, z in that order, and the general form costs three exec()s and
         * three match arrays per vertex — fourteen million of each on a real
         * poster, which was most of the time this function spent. The slow path
         * is kept because the order is not guaranteed and a mis-parsed vertex
         * corrupts every triangle indexing it. */
        const vFast = /<vertex\b[^>]*?\bx=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)["']?\s+y=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)["']?\s+z=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/g;
        const vRe = /<vertex\b([^>]*?)\/?>/g; let vm, vi = 0;
        while ((vm = vRe.exec(block)) && vi < nv) {
          vFast.lastIndex = vm.index;
          const fm = vFast.exec(block);
          let x, y, z;
          if (fm && fm.index === vm.index) {
            x = +fm[1]; y = +fm[2]; z = +fm[3];
          } else {
            const va = vm[1];
            x = parseFloat((/\bx=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]);
            y = parseFloat((/\by=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]);
            z = parseFloat((/\bz=["']?(-?[\d.]+(?:[eE][+-]?\d+)?)/.exec(va) || [])[1]);
          }
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            verts[vi * 3] = x; verts[vi * 3 + 1] = y; verts[vi * 3 + 2] = z; vok[vi] = 1;
          }
          vi++;
        }

        const nt = countOf(block, '<triangle');
        const tris = new Uint32Array(nt * 3);
        const tFast = /<triangle\b[^>]*?\bv1=["']?(\d+)["']?\s+v2=["']?(\d+)["']?\s+v3=["']?(\d+)/g;
        const tRe = /<triangle\b([^>]*?)\/?>/g; let tm, ti = 0;
        while ((tm = tRe.exec(block)) && ti < nt) {
          tFast.lastIndex = tm.index;
          const fm = tFast.exec(block);
          let v1, v2, v3;
          if (fm && fm.index === tm.index) {
            v1 = fm[1]; v2 = fm[2]; v3 = fm[3];
          } else {
            const a = tm[1];
            v1 = (/\bv1=["']?(\d+)/.exec(a) || [])[1]; v2 = (/\bv2=["']?(\d+)/.exec(a) || [])[1]; v3 = (/\bv3=["']?(\d+)/.exec(a) || [])[1];
          }
          if (v1 == null || v2 == null || v3 == null) continue;
          tris[ti * 3] = +v1; tris[ti * 3 + 1] = +v2; tris[ti * 3 + 2] = +v3;
          ti++;
        }

        const comps = [];
        const cRe = /<component\b([^>]*?)\/?>/g; let cm;
        while ((cm = cRe.exec(block))) {
          const ref = (/\bobjectid="([^"]+)"/i.exec(cm[1]) || [])[1];
          if (!ref) continue;
          const pp = (/\b(?:p:)?path="([^"]+)"/i.exec(cm[1]) || [])[1];
          comps.push({ ref, path: pp ? norm(pp) : fkey, t: parseT((/transform="([^"]+)"/i.exec(cm[1]) || [])[1]) });
        }
        objs[fkey + '#' + id] = { verts, vok, nv: vi, tris, nt: ti, comps };
      }
    }
    if (!Object.keys(objs).length) return null;
    if (!rootKey) { rootKey = firstKey; scale = firstScale; }

    let vol6 = 0, area2 = 0, count = 0;

    /* A BOX PER PLATE, NOT ONE BOX ROUND THE LOT.
     *
     * Reported from the Mac app, and true of this reader too: "it is
     * calculating the print plate size as all the plates combined if there is
     * more than one". A slicer lays plates out side by side in one coordinate
     * space, and a box drawn round everything in <build> is the layout, not
     * the model. Measured on the shop's own two-plate file: plate 1 is
     * 77 x 170 x 9, plate 2 is 80 x 80 x 26, and the combined box was
     * 295 x 170 x 26 — the 295 being the distance between the plates, a figure
     * no part of the file has. Handed to print-fit, that says a model whose
     * widest plate is 80 mm will not go on a 256 mm bed.
     *
     * So the bbox is the LARGEST plate's. The count, the volume and the area
     * stay totals — every plate's material is printed — which is why those
     * three matched between the two apps all along and the box did not.
     *
     * The Mac app (Mesh.swift measure3MF) applies exactly this rule, and the
     * records the two write for one file are compared by test. */
    const plateBoxes = new Map();
    let plate = 1;
    const boxOf = (k) => {
      let b = plateBoxes.get(k);
      if (!b) { b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity }; plateBoxes.set(k, b); }
      return b;
    };

    /* The same sums as lib/obj-parse.js accumulate() and lib/stl-parse.js, in
     * the same order — a 3MF's volume must not depend on which reader saw it. */
    const fold = (ax, ay, az, bx, by, bz, cx, cy, cz) => {
      count++;
      vol6 += ax * (by * cz - bz * cy)
            - ay * (bx * cz - bz * cx)
            + az * (bx * cy - by * cx);
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      area2 += Math.sqrt(nx * nx + ny * ny + nz * nz);
      const b = boxOf(plate);
      if (ax < b.minX) b.minX = ax; if (ax > b.maxX) b.maxX = ax;
      if (ay < b.minY) b.minY = ay; if (ay > b.maxY) b.maxY = ay;
      if (az < b.minZ) b.minZ = az; if (az > b.maxZ) b.maxZ = az;
      if (bx < b.minX) b.minX = bx; if (bx > b.maxX) b.maxX = bx;
      if (by < b.minY) b.minY = by; if (by > b.maxY) b.maxY = by;
      if (bz < b.minZ) b.minZ = bz; if (bz > b.maxZ) b.maxZ = bz;
      if (cx < b.minX) b.minX = cx; if (cx > b.maxX) b.maxX = cx;
      if (cy < b.minY) b.minY = cy; if (cy > b.maxY) b.maxY = cy;
      if (cz < b.minZ) b.minZ = cz; if (cz > b.maxZ) b.maxZ = cz;
    };

    /* `chain` is the transforms to apply IN ORDER, innermost first, because
     * that is the order _extractCore applies them: resolve() transforms a
     * child's geometry by the component's matrix as the recursion unwinds, and
     * emit() applies the build item's matrix last. Composing them into one
     * matrix would be cheaper and would round differently, so it is not done. */
    // Written into a reused nine-slot buffer rather than returned as an array:
    // three points per facet times thirteen million facets is forty million
    // short-lived arrays, which is the allocation this function exists to avoid.
    const P = new Float64Array(9);
    const place = (i3, verts, chain, slot) => {
      let x = verts[i3], y = verts[i3 + 1], z = verts[i3 + 2];
      for (let k = 0; k < chain.length; k++) {
        const t = chain[k];
        if (!t) continue;
        const nx2 = x * t[0] + y * t[3] + z * t[6] + t[9];
        const ny2 = x * t[1] + y * t[4] + z * t[7] + t[10];
        const nz2 = x * t[2] + y * t[5] + z * t[8] + t[11];
        x = nx2; y = ny2; z = nz2;
      }
      P[slot] = x * scale; P[slot + 1] = y * scale; P[slot + 2] = z * scale;
    };

    // A total visit budget, for the reason lib/mf-mesh.js `walk` gives: `seen` stops a cycle
    // but not fan-out, and a component graph that doubles per level is 2^depth visits in a few
    // hundred bytes (24 levels took over five seconds here). Past the budget the measurement is
    // abandoned — null, "could not measure", the same answer as a model with no geometry.
    let visits = 0, overBudget = false;
    const walk = (key, chain, seen) => {
      if (overBudget) return false;
      if (++visits > MAX_WALK_VISITS) { overBudget = true; return false; }
      const o = objs[key];
      if (!o || (seen && seen.has(key))) return false;
      for (let i = 0; i < o.nt; i++) {
        const i0 = o.tris[i * 3], i1 = o.tris[i * 3 + 1], i2 = o.tris[i * 3 + 2];
        if (i0 >= o.nv || i1 >= o.nv || i2 >= o.nv) continue;
        if (!o.vok[i0] || !o.vok[i1] || !o.vok[i2]) continue;
        place(i0 * 3, o.verts, chain, 0);
        place(i1 * 3, o.verts, chain, 3);
        place(i2 * 3, o.verts, chain, 6);
        fold(P[0], P[1], P[2], P[3], P[4], P[5], P[6], P[7], P[8]);
      }
      // No geometry memo on purpose: a component used twice is walked twice.
      // That trades CPU for the memory this function exists to not spend.
      const next = new Set(seen || []); next.add(key);
      for (const cp of o.comps) walk(cp.path + '#' + cp.ref, [cp.t].concat(chain), next);
      return true;
    };

    const buildBlock = (/<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(rootText || '') || [])[1];
    const items = [];
    if (buildBlock) { const itRe = /<item\b([^>]*?)\/?>/g; let im; while ((im = itRe.exec(buildBlock))) items.push(im[1]); }
    if (items.length) {
      const onPlate = plateOf(members);
      for (const [i, it] of items.entries()) {
        const oid = (/\bobjectid="([^"]+)"/i.exec(it) || [])[1];
        if (!oid) continue;
        const pp = (/\b(?:p:)?path="([^"]+)"/i.exec(it) || [])[1];
        // An item the slicer put on no plate is on plate one, which is also
        // where every item of a file with no plate structure lands.
        plate = perItem ? i : onPlate.get(String(oid)) || 1;
        walk((pp ? norm(pp) : rootKey) + '#' + oid, [parseT((/transform="([^"]+)"/i.exec(it) || [])[1])], null);
      }
    } else {
      for (const k in objs) walk(k, [null], null);
    }
    if (perItem) return overBudget ? null : items.map((_, i) => { const b = plateBoxes.get(i); return b ? [b.minX, b.minY, b.maxX, b.maxY] : null; });
    // Same last resort as _extractCore: the build/component graph resolved to
    // nothing but real meshes were parsed. Measure them untransformed rather
    // than report a model with no size.
    if (!count) {
      for (const k in objs) {
        const o = objs[k];
        for (let i = 0; i < o.nt; i++) {
          const i0 = o.tris[i * 3], i1 = o.tris[i * 3 + 1], i2 = o.tris[i * 3 + 2];
          if (i0 >= o.nv || i1 >= o.nv || i2 >= o.nv) continue;
          if (!o.vok[i0] || !o.vok[i1] || !o.vok[i2]) continue;
          place(i0 * 3, o.verts, [], 0);
          place(i1 * 3, o.verts, [], 3);
          place(i2 * 3, o.verts, [], 6);
          fold(P[0], P[1], P[2], P[3], P[4], P[5], P[6], P[7], P[8]);
        }
      }
    }
    if (overBudget || !count) return null;
    const b = largestPlate(plateBoxes);
    return {
      triangleCount: count,
      volumeMm3: Math.abs(vol6) / 6,
      areaMm2: area2 / 2,
      bbox: {
        x: b.maxX - b.minX, y: b.maxY - b.minY, z: b.maxZ - b.minZ,
        min: [b.minX, b.minY, b.minZ], max: [b.maxX, b.maxY, b.maxZ],
      },
      plates: plateBoxes.size,
    };
  }

  function extractTriangles(members, opts) { return _extractCore(members, false, opts); }
  // Like extractTriangles but returns { triangles, paint, objIds, thinned } — paint[i]/objIds[i]
  // align to triangles[i]. Powers the true-multicolour, multi-plate preview. Pass opts.maxTris to
  // thin huge meshes for the preview; omit it for a faithful full-mesh extraction (STL export).
  function extractTrianglesWithPaint(members, opts) { return _extractCore(members, true, opts); }

  // Bed-fit warnings for a retarget (footprint / height vs the target build volume).
  // WHETHER it fits is `print-fit.js`; the sentences are this file's. The
  // decision moved out because the Mac app and the phone need it and cannot
  // load this module — it is 1500 lines on top of Node's zlib — while the
  // question "will this go on my bed" is arithmetic on six numbers. The wording
  // below is unchanged, and `printFitWordingTests` holds it to that.
  function fitWarnings(bounds, target) {
    const w = [];
    if (!bounds || !target || !target.bed) return w;
    const b = target.bed;
    // Read at the call, not only at load: the native Mac bundles `print-fit` AFTER this module, so
    // at load its global was not there yet and every bed-fit warning was silently empty on the Mac.
    const pf = printFit || (typeof global !== 'undefined' && global.KhaytPrintFit) || null;
    const fit = pf ? pf.check(bounds, b) : null;
    if (!fit || !fit.known) return w;
    if (fit.footprint) w.push(`Model footprint ${bounds.x}×${bounds.y} mm is larger than ${target.name}'s bed ${b.x}×${b.y} mm — it may not fit. Rotate or rescale in your slicer.`);
    if (fit.height) w.push(`Model height ${bounds.z} mm exceeds ${target.name}'s ${b.z} mm max — it may not fit.`);
    return w;
  }

  /**
   * Analyze a 3MF: flavour, ordered filament colours (with grams where known), source printer
   * metadata and model footprint.
   * @returns {{ ok:boolean, flavour?:string, filaments?:Array, colorCount?:number, memberCount?:number, hasGeometry?:boolean, meta?:object, bounds?:object|null, error?:string }}
   */
  function analyze(buf) {
    return analyzeMembers(readMembers(buf));
  }

  /**
   * `analyze`, from members a host has already read — the native Mac, whose zip
   * is Swift's (see `convertMembers`). A mesh the host passed by NAME alone has
   * no bounds to give, so `bounds` is null for it and the host measures the
   * model itself.
   */
  function analyzeMembers(members) {
    if (!members.length) return { ok: false, error: 'Not a readable 3MF/ZIP file.' };
    const hasGeometry = members.some((m) => /\.model$/i.test(m.name));
    const filaments = extractFilaments(members);
    const meta = extractMeta(members);
    // By filament SLOT where slice_info names them (`id` is the 1-based slot),
    // summed over every plate. `meta.grams` is every <filament> tag in file
    // order, so on a two-plate project its third entry is plate 2's slot 1 —
    // matched by position it gave slot 3 plate 2's grams and slots 1-2 plate
    // 1's alone.
    if (Array.isArray(meta.filaments) && meta.filaments.length) {
      // The project's palette is in slot order (position i is slot i+1);
      // without one the list came from slice_info in the same first-seen slot
      // order as meta.filaments, so position matches position.
      const fromProject = Array.isArray((tryJson(memberText(members, /project_settings\.config$/i)
        || memberText(members, /model_settings\.config$/i)) || {}).filament_colour);
      const slot = new Map(meta.filaments.map((x) => [String(x.id), x.grams]));
      filaments.forEach((f, i) => {
        const g = fromProject ? slot.get(String(i + 1)) : (meta.filaments[i] || {}).grams;
        if (g != null) f.grams = g;
      });
    } else if (meta.grams.length) filaments.forEach((f, i) => { if (meta.grams[i] != null) f.grams = meta.grams[i]; });
    // SPOOL MATCH: each filament's material, so a PETG colour matched to a PLA spool is warned.
    const types = filamentTypes(members, filaments.length);
    if (types) filaments.forEach((f, i) => { if (types[i]) f.type = types[i]; });
    return {
      ok: true,
      flavour: detectFlavour(members),
      filaments,
      colorCount: filaments.length,
      memberCount: members.length,
      hasGeometry,
      meta,
      prusa: prusaFacts(members),
      // Non-null when the read had to leave parts behind, so the panel can say so up
      // front rather than letting the maker discover it from the convert that refuses.
      truncated: members.truncated || null,
      // Per-plate palettes: a multi-plate project's plates are often different designs
      // using different subsets, and one file-wide list cannot say that.
      platePalettes: hasGeometry ? platePalettes(members) : [],
      bounds: hasGeometry ? computeBounds(members) : null,
      // Variable layer height travels in one of two members (see applyVlhGuard). The
      // converter offers "keep the prime tower instead" only when the file has it.
      variableLayerHeight: members.some((m) => VLH_MEMBER.test(m.name)),
    };
  }

  // ── ONE VALUE PER FILAMENT ───────────────────────────────────────────────────────────────────
  //
  // Bambu Studio 2.x keeps a filament's values once per hot end ("Direct Drive Standard", "Direct
  // Drive High Flow"), filament after filament: `filament_self_index` ["1","1","2","2"] says whose
  // each one is and `filament_extruder_variant` names it. Snapmaker Orca 2.4 does the same with
  // `filament_flow_step_size` (how many each filament has) and `filament_flow_support` (their names).
  // Read by position, a PLA/PETG/TPU/PLA project at 220/245/230/215 came out 220/225/245/255: another
  // filament's temperature, and High Flow limits on a standard hot end. The rule and the key lists
  // are bedready.io's (#211, collapseFilamentVariants / collapseFlowVariants in src/lib/convert.ts):
  // Bambu Studio's and OrcaSlicer's filament_options_with_variant together, plus
  // initial_layer_fan_speed. By NAME: flush_volumes_vector is two per filament and has the same length.
  const FILAMENT_VARIANT_KEYS = [
    'activate_air_filtration', 'activate_air_filtration_during_print', 'activate_air_filtration_on_completion',
    'adaptive_pressure_advance', 'adaptive_pressure_advance_bridges', 'adaptive_pressure_advance_model',
    'adaptive_pressure_advance_overhangs', 'additional_cooling_fan_speed', 'complete_print_exhaust_fan_speed',
    'during_print_exhaust_fan_speed', 'enable_pressure_advance', 'fan_max_speed', 'fan_min_speed',
    'filament_adaptive_volumetric_speed', 'filament_bridge_speed', 'filament_cooling_before_tower',
    'filament_deretraction_speed', 'filament_enable_overhang_speed', 'filament_extruder_variant',
    'filament_flow_ratio', 'filament_flush_temp', 'filament_flush_temp_fast', 'filament_flush_volumetric_speed',
    'filament_ironing_flow', 'filament_ironing_inset', 'filament_ironing_spacing', 'filament_ironing_speed',
    'filament_long_retractions_when_cut', 'filament_max_external_volumetric_speed', 'filament_max_volumetric_speed',
    'filament_minimal_purge_on_wipe_tower', 'filament_multitool_ramming', 'filament_multitool_ramming_flow',
    'filament_multitool_ramming_volume', 'filament_overhang_1_4_speed', 'filament_overhang_2_4_speed',
    'filament_overhang_3_4_speed', 'filament_overhang_4_4_speed', 'filament_overhang_totally_speed',
    'filament_pre_cooling_temperature', 'filament_pre_cooling_temperature_nc', 'filament_preheat_temperature_delta',
    'filament_ramming_travel_time', 'filament_ramming_travel_time_nc', 'filament_ramming_volumetric_speed',
    'filament_ramming_volumetric_speed_nc', 'filament_retract_after_wipe', 'filament_retract_before_wipe',
    'filament_retract_length_nc', 'filament_retract_length_toolchange', 'filament_retract_lift_above',
    'filament_retract_lift_below', 'filament_retract_lift_enforce', 'filament_retract_restart_extra',
    'filament_retract_restart_extra_toolchange', 'filament_retract_when_changing_layer',
    'filament_retraction_distances_when_cut', 'filament_retraction_length', 'filament_retraction_minimum_travel',
    'filament_retraction_speed', 'filament_wipe', 'filament_wipe_distance', 'filament_z_hop', 'filament_z_hop_types',
    'initial_layer_fan_speed', 'long_retractions_when_ec', 'nozzle_temperature', 'nozzle_temperature_initial_layer',
    'nozzle_temperature_range_high', 'nozzle_temperature_range_low', 'override_process_overhang_speed',
    'pressure_advance', 'retraction_distances_when_ec', 'slow_down_min_speed', 'volumetric_speed_coefficients',
  ];
  const FILAMENT_FLOW_KEYS = [
    'filament_flow_ratio', 'enable_pressure_advance', 'pressure_advance', 'nozzle_temperature_initial_layer',
    'nozzle_temperature', 'filament_max_volumetric_speed', 'fan_min_speed', 'fan_max_speed',
    'additional_cooling_fan_speed', 'filament_retraction_length', 'filament_retraction_speed',
    'filament_deretraction_speed', 'filament_z_hop_types', 'filament_wipe_distance',
    'filament_retract_length_toolchange', 'filament_multitool_ramming', 'filament_multitool_ramming_volume',
    'filament_multitool_ramming_flow', 'filament_minimal_purge_on_wipe_tower',
  ];
  const PROCESS_FLOW_KEYS = [
    'outer_wall_speed', 'inner_wall_speed', 'sparse_infill_speed', 'internal_solid_infill_speed',
    'top_surface_speed', 'gap_infill_speed', 'bridge_speed', 'internal_bridge_speed', 'ironing_speed',
    'small_perimeter_speed', 'small_perimeter_threshold', 'support_speed', 'support_interface_speed',
    'initial_layer_speed', 'initial_layer_infill_speed', 'initial_layer_travel_speed', 'travel_speed',
    'slow_down_layers', 'overhang_1_4_speed', 'overhang_2_4_speed', 'overhang_3_4_speed', 'overhang_4_4_speed',
    'enable_overhang_speed', 'slowdown_for_curled_perimeters', 'default_acceleration', 'outer_wall_acceleration',
    'inner_wall_acceleration', 'top_surface_acceleration', 'initial_layer_acceleration', 'bridge_acceleration',
    'travel_acceleration', 'sparse_infill_acceleration', 'internal_solid_infill_acceleration',
    'accel_to_decel_enable', 'accel_to_decel_factor', 'default_jerk', 'outer_wall_jerk', 'inner_wall_jerk',
    'infill_jerk', 'top_surface_jerk', 'initial_layer_jerk', 'travel_jerk', 'default_junction_deviation',
    'max_volumetric_extrusion_rate_slope', 'max_volumetric_extrusion_rate_slope_segment_length',
    'extrusion_rate_smoothing_external_perimeter_only',
  ];
  const DIRECT_STANDARD = 'Direct Drive Standard';
  const FLOW_STANDARD = 'standard';
  const strings = (v) => (Array.isArray(v) ? v.map(String) : []);

  /** Snapmaker Orca 2.4's standard and high-flow values, reduced to the standard ones, in place. */
  function collapseFlow(o) {
    const sizes = strings(o.filament_flow_step_size).map((s) => Math.max(1, parseInt(s, 10) || 1));
    if (sizes.some((n) => n > 1)) {
      const total = sizes.reduce((a, b) => a + b, 0);
      const support = strings(o.filament_flow_support);
      const picks = [];
      let start = 0;
      for (const n of sizes) {
        // The first one when standard is not named, as Snapmaker Orca itself falls back.
        picks.push(start + Math.max(0, support.slice(start, start + n).indexOf(FLOW_STANDARD)));
        start += n;
      }
      for (const k of FILAMENT_FLOW_KEYS) if (Array.isArray(o[k]) && o[k].length === total) o[k] = picks.map((i) => o[k][i]);
      o.filament_flow_step_size = sizes.map(() => '1');
      o.filament_flow_support = sizes.map(() => FLOW_STANDARD);
      if (Array.isArray(o.filament_volume_type)) o.filament_volume_type = o.filament_volume_type.map(() => FLOW_STANDARD);
    }
    const proc = strings(o.process_flow_support);
    if (proc.length > 1) {
      const at = Math.max(0, proc.indexOf(FLOW_STANDARD));
      for (const k of PROCESS_FLOW_KEYS) if (Array.isArray(o[k]) && o[k].length === proc.length) o[k] = [o[k][at]];
      o.process_flow_support = [FLOW_STANDARD];
    }
  }

  /**
   * Which entry of the long lists is each filament's own: an index per filament; null when every
   * list already holds one per filament; 'unclear' when a list is longer and the file does not say
   * whose the extra values are.
   */
  function filamentPicks(o) {
    const n = Array.isArray(o.filament_colour) ? o.filament_colour.length : 0;
    if (!n) return null;
    const long = FILAMENT_VARIANT_KEYS.filter((k) => Array.isArray(o[k]) && o[k].length > n && k !== 'filament_extruder_variant').map((k) => o[k]);
    const self = strings(o.filament_self_index).map(Number);
    if (self.length <= n) {
      // Harmless when every entry is the same.
      return long.some((v) => v.some((x) => String(x) !== String(v[0]))) ? 'unclear' : null;
    }
    const names = strings(o.filament_extruder_variant);
    if (long.some((v) => v.length !== self.length) || self.some((f) => !Number.isInteger(f) || f < 1 || f > n)) return 'unclear';
    const picks = [];
    for (let f = 1; f <= n; f++) {
      const own = [];
      self.forEach((x, i) => { if (x === f) own.push(i); });
      if (own.length === 1) { picks.push(own[0]); continue; }
      if (names.length !== self.length) return 'unclear';
      // The same row twice is one row.
      const rows = own.filter((i, at) => !own.slice(0, at).some((j) => names[j] === names[i] && long.every((v) => String(v[j]) === String(v[i]))));
      const direct = rows.filter((i) => names[i] === DIRECT_STANDARD);
      const standard = rows.length === 1 ? rows : direct.length ? direct : rows.filter((i) => / Standard$/.test(names[i]));
      if (standard.length !== 1) return 'unclear';
      picks.push(standard[0]);
    }
    return picks;
  }

  /**
   * A project's settings with one value per filament (test/fixtures/filament-layout-vectors.json).
   * `{ config }`, the same object when there was nothing to do, or `{ unclear: true }`: a guess
   * would print a filament at another's temperature, so the caller must not write one.
   * `keepBambu`: only Snapmaker Orca's layout is reduced, which no other slicer reads.
   */
  function oneValuePerFilament(config, keepBambu) {
    const o = Object.assign({}, config);
    collapseFlow(o);
    const picks = keepBambu ? null : filamentPicks(o);
    if (picks === 'unclear') return { unclear: true };
    if (picks) {
      const total = o.filament_self_index.length;
      for (const k of FILAMENT_VARIANT_KEYS) if (Array.isArray(o[k]) && o[k].length === total) o[k] = picks.map((i) => o[k][i]);
      o.filament_self_index = picks.map((_, i) => String(i + 1));
    }
    return { config: Object.keys(o).some((k) => o[k] !== config[k]) ? o : config };
  }

  // ── WHAT A ONE-NOZZLE BAMBU LAB PRINTER'S SLICER NEEDS ─────────────────────────────────────────
  // Shared with bedready.io (its bambuCompat, PR 244): test/fixtures/bambu-filament-lists-vectors.json.

  /**
   * Does Bambu Studio take the settings of a project with these filaments? From 2.9.2 its window opens one
   * as bare shapes unless the two lists are equally long and cover every filament; a missing one counts as
   * one entry (check_project_config, PresetBundle.cpp at v02.09.02.65). Its command line doesn't check this.
   */
  function filamentListsCover(o) {
    const len = (k, without) => (Array.isArray(o[k]) ? o[k].length : without);
    const entries = len('filament_extruder_variant', 1);
    return entries === len('filament_self_index', 1) && entries >= len('filament_colour', 0);
  }
  /** The two lists as Bambu Studio 2.x saves them, for settings that hold one entry per filament. */
  function nameFilamentEntries(o) {
    if (filamentListsCover(o)) return false;
    const n = filamentCount(o);   // some projects name no colours
    o.filament_extruder_variant = new Array(n).fill(DIRECT_STANDARD);
    o.filament_self_index = Array.from({ length: n }, (_, i) => String(i + 1));
    return true;
  }
  /**
   * Orca writes 1 on these, for the whole project, for "the object's own filament"; Bambu Studio 2.9
   * reads any number as "print it all with that one", so a file of four colours came out in one. 0 is
   * Bambu's word for the object's own. On an object or a part a number is a choice in both, and stays.
   */
  const BAMBU_OWN_FILAMENT = ['wall_filament', 'sparse_infill_filament', 'solid_infill_filament'];
  /** The patterns Bambu Studio 2.9 takes at 100% sparse infill; it refuses the whole file over any other. */
  const BAMBU_SOLID_PATTERNS = new Set(['concentric', 'zig-zag', 'monotonic', 'monotonicline', 'globalmonotonicline', 'alignedrectilinear', 'hilbertcurve', 'archimedeanchords', 'octagramspiral']);
  /**
   * ORCASLICER'S WORDS for settings Bambu Studio has too (s_keys_map_* in both PrintConfig.cpp: OrcaSlicer
   * 2.5.4, Bambu Studio 2.9.2; bedready.io's table). Studio puts its default in the place of a word it
   * doesn't know: an infill became cubic, organic supports the default ones.
   */
  const STUDIO_WORDS = (() => {
    const pattern = { rectilinear: 'zig-zag', 'lateral-lattice': '2dlattice' };
    return {
      sparse_infill_pattern: pattern, top_surface_pattern: pattern, bottom_surface_pattern: pattern,
      internal_solid_infill_pattern: pattern, ironing_pattern: pattern, support_ironing_pattern: pattern,
      ensure_vertical_shell_thickness: { none: 'disabled', ensure_moderate: 'partial', ensure_all: 'enabled' },
      support_style: { organic: 'tree_organic' },
      brim_type: { painted: 'brim_ears' },
    };
  })();
  /** Those Studio has nothing for, with the nearest it has. The person is told. */
  const STUDIO_CLOSEST = (() => {
    const solid = { contourconcentric: 'concentric', spiralinset: 'concentric', onewayrectilinear: 'zig-zag', wave: 'zig-zag', wavezigzag: 'zig-zag', auto: 'zig-zag', same: 'zig-zag' };
    return {
      sparse_infill_pattern: { ...solid, quartercubic: 'cubic', 'lateral-honeycomb': '2dlattice', tpmsd: 'gyroid', tpmsfk: 'gyroid' },
      top_surface_pattern: solid, bottom_surface_pattern: solid, internal_solid_infill_pattern: solid, ironing_pattern: solid, support_ironing_pattern: solid,
      ensure_vertical_shell_thickness: { ensure_critical_only: 'partial' },
      support_interface_pattern: { spiralinset: 'concentric' },
      seam_position: { aligned_back: 'back' },
      fuzzy_skin: { hole: 'none' },   // Studio's others would roughen the outside too
      fuzzy_skin_noise_type: { ripple: 'classic' },
      brim_type: { leading_edge_only: 'outer_only' },
    };
  })();
  /** Settings with another name. Studio has one filament for all walls and one for all solid layers: the side that shows decides. */
  const STUDIO_NAMES = {
    outer_wall_filament_id: 'wall_filament', sparse_infill_filament_id: 'sparse_infill_filament', top_surface_filament_id: 'solid_infill_filament',
    lateral_lattice_angle_1: 'sparse_infill_lattice_angle_1', lateral_lattice_angle_2: 'sparse_infill_lattice_angle_2',
  };
  const HIDDEN_SIDES = { inner_wall_filament_id: 'outer_wall_filament_id', internal_solid_filament_id: 'top_surface_filament_id', bottom_surface_filament_id: 'top_surface_filament_id' };
  /**
   * One owner's settings (`o`: key → value) under Studio's names and in its words, in place. Adds
   * 'closest_setting' to `say` when something only has a near match. `ears`: the file isn't Studio's own;
   * in OrcaSlicer "brim_ears" places them itself, in Studio they are the painted ones.
   */
  function inStudioWords(o, say, ears) {
    for (const [k, shown] of Object.entries(HIDDEN_SIDES)) {
      if (o[k] == null) continue;
      if (Number(o[k]) !== Number(o[shown] == null ? 0 : o[shown])) say.add('closest_setting');
      delete o[k];
    }
    for (const [from, to] of Object.entries(STUDIO_NAMES)) if (o[from] != null) { o[to] = o[from]; delete o[from]; }
    for (const k of Object.keys(Object.assign({}, STUDIO_WORDS, STUDIO_CLOSEST))) {
      if (o[k] == null) continue;
      const word = (v) => {
        const near = ears && k === 'brim_type' && v === 'brim_ears' ? 'auto_brim' : (STUDIO_CLOSEST[k] || {})[v];
        if (near) say.add('closest_setting');
        return near || (STUDIO_WORDS[k] || {})[v] || v;
      };
      o[k] = Array.isArray(o[k]) ? o[k].map(word) : word(o[k]);
    }
    if (Array.isArray(o.different_settings_to_system)) {
      o.different_settings_to_system = o.different_settings_to_system.map((v) => [...new Set(String(v == null ? '' : v).split(';')
        .filter((k) => !(k in HIDDEN_SIDES)).map((k) => STUDIO_NAMES[k] || k))].join(';'));
    }
    return o;
  }
  /**
   * Settings in Bambu Studio's meaning, of a project, an object, a part or a height range (`o`: key →
   * value). Orca may give a line width as a percentage of the nozzle, Bambu reads millimetres.
   */
  function orcaValuesInBambu(o, nozzle) {
    inStudioWords(o, new Set());
    for (const k of Object.keys(o)) {
      if (!/(^|_)line_width$/.test(k)) continue;
      const mm = (v) => { const m = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(String(v)); return m ? String(Math.round(m[1] * nozzle * 10) / 1000) : v; };
      o[k] = Array.isArray(o[k]) ? o[k].map(mm) : mm(o[k]);
    }
    if (/^\s*100(\.0+)?\s*%?\s*$/.test(String(o.sparse_infill_density)) && o.sparse_infill_pattern != null && !BAMBU_SOLID_PATTERNS.has(String(o.sparse_infill_pattern))) o.sparse_infill_pattern = 'zig-zag';
    return o;
  }
  /**
   * An Orca family project's settings in Bambu Studio's meaning; true when something changed. `chosen`:
   * the file is Bambu Studio's own, so a number in it was chosen there. The U1 keeps its idle heads warm
   * (ooze_prevention), which a printer with one nozzle refuses beside a prime tower.
   */
  function inBambuWords(o, chosen, say, ears) {
    const before = JSON.stringify(o);
    // OrcaSlicer 2.5's own names for them come after this: there a 1 is a choice, and 0 the object's own.
    if (!chosen) for (const k of BAMBU_OWN_FILAMENT) if (o[k] != null) o[k] = '0';
    inStudioWords(o, say, ears);
    if (o.ooze_prevention != null && !/^(0|false)$/i.test(String(o.ooze_prevention))) o.ooze_prevention = '0';
    return before !== JSON.stringify(o);
  }
  /** The names, words, widths and patterns of objects, parts and height ranges, in their XML. */
  function xmlInBambuWords(text, nozzle, say, ears) {
    const ONE = /<metadata\b[^>]*\bkey="([^"]+)"[^>]*\bvalue="([^"]*)"[^>]*>|<option\b[^>]*\bopt_key="([^"]+)"[^>]*>([^<]*)<\/option>/g;
    // One owner at a time: a part's infill pattern is judged by that part's own density.
    return text.replace(/<(object|part|range)\b[^>]*>[\s\S]*?(?=<\/(?:object|part|range)>|<part\b)/g, (block) => {
      const o = {};
      for (const m of block.matchAll(ONE)) o[m[1] || m[3]] = m[1] ? m[2] : m[4];
      const was = JSON.stringify(o);
      if (JSON.stringify(orcaValuesInBambu(inStudioWords(o, say, ears), nozzle)) === was) return block;
      return block.replace(ONE, (all, a, _v, b) => {
        const key = a || b, to = STUDIO_NAMES[key] || key;
        if (key in HIDDEN_SIDES) return '';
        const named = to === key ? all : all.replace(`key="${key}"`, `key="${to}"`);
        return a ? named.replace(/(\bvalue=")[^"]*/, (_, pre) => pre + o[to]) : named.replace(/>[^<]*</, () => `>${o[to]}<`);
      });
    });
  }
  /**
   * Is a filament number in this project a choice? Only when Bambu Studio 2.4.0 or later certainly wrote it: until then
   * 1 was its default for the object's own too. OrcaSlicer signs as Bambu Studio as well, up to 2.3.1
   * as "BambuStudio-2.3.0" and later with a tag of its own beside it; Bambu's own number has four parts.
   */
  function chosenInBambuStudio(members, model) {
    const v = studioVersion(members);
    return !!v && (v[0] > 2 || (v[0] === 2 && v[1] >= 4)) && /^Bambu ?Lab\b/i.test(String(model || '').trim());
  }
  /** Bambu Studio's own version on a file it saved, [major, minor], else null: OrcaSlicer signs with that name too, with three parts or its own tag beside it. */
  function studioVersion(members) {
    const root = members.find((m) => /(^|\/)3D\/3dmodel\.model$/i.test(m.name) && m.data != null);
    const head = root ? root.data.slice(0, 65536).toString('utf8') : '', app = APPLICATION_RE.exec(head);
    const v = app && /^BambuStudio-(\d+)\.(\d+)\.\d+\.\d+$/.exec(app[2].trim());
    return v && !/<metadata\b[^>]*?\sname\s*=\s*["']OrcaSlicer["']/i.test(head) ? [+v[1], +v[2]] : null;
  }

  // ── MOVING A FILAMENT MEANS MOVING EVERYTHING THAT BELONGS TO IT ─────────────────────────────
  //
  // A slot map, a merge, Full Spectrum and band-swap all move filaments between positions. Each
  // position's colour, material, temperatures and fan settings belong together — and so do the
  // settings that NAME a filament by its number (support_filament = 2) and the purge matrix
  // indexed by filament pairs. Reindexing only `^filament_` keys left nozzle_temperature, the
  // plate temperatures and the fans in source order (after a 6→4 merge nozzle_temperature still
  // had six entries), so a slot printed one filament's colour at another's temperature.
  //
  // Which arrays are per-filament is decided by NAME, never by length alone: printable_area has
  // four corners and a four-filament file has four filaments, and a length test once turned the
  // bed into a bow-tie. On a toolchanger the per-EXTRUDER arrays (nozzle_diameter, retraction,
  // z-hop, extruder_offset) have the same length again; those stay with the physical head and
  // are deliberately absent here. Names from Orca / Bambu Studio's filament option set, as they
  // appear in a real U1 export (bedready.io's u1-profile.json).
  const PER_FILAMENT_JSON = new Set([
    'activate_air_filtration', 'activate_chamber_temp_control', 'adaptive_pressure_advance',
    'adaptive_pressure_advance_bridges', 'adaptive_pressure_advance_model', 'adaptive_pressure_advance_overhangs',
    'additional_cooling_fan_speed', 'chamber_temperature', 'chamber_temperatures', 'close_fan_the_first_x_layers',
    'complete_print_exhaust_fan_speed', 'cool_plate_temp', 'cool_plate_temp_initial_layer', 'default_filament_colour',
    'dont_slow_down_outer_wall', 'during_print_exhaust_fan_speed', 'enable_overhang_bridge_fan', 'enable_pressure_advance',
    'eng_plate_temp', 'eng_plate_temp_initial_layer', 'fan_cooling_layer_time', 'fan_max_speed', 'fan_min_speed',
    'full_fan_speed_layer', 'graphic_effect_plate_temp', 'graphic_effect_plate_temp_initial_layer', 'hot_plate_temp',
    'hot_plate_temp_initial_layer', 'idle_temperature', 'internal_bridge_fan_speed', 'ironing_fan_speed',
    'nozzle_temperature', 'nozzle_temperature_initial_layer', 'nozzle_temperature_range_high', 'nozzle_temperature_range_low',
    'overhang_fan_speed', 'overhang_fan_threshold', 'pellet_flow_coefficient', 'pressure_advance',
    'reduce_fan_stop_start_freq', 'required_nozzle_HRC', 'slow_down_for_layer_cooling', 'slow_down_layer_time',
    'slow_down_min_speed', 'supertack_plate_temp', 'supertack_plate_temp_initial_layer',
    'support_material_interface_fan_speed', 'temperature_vitrification', 'textured_cool_plate_temp',
    'textured_cool_plate_temp_initial_layer', 'textured_plate_temp', 'textured_plate_temp_initial_layer',
  ]);
  for (const k of FILAMENT_VARIANT_KEYS) PER_FILAMENT_JSON.add(k);
  const isPerFilamentJson = (k) => /^filament_/i.test(k) || PER_FILAMENT_JSON.has(k);
  // Settings whose VALUE is a 1-based filament number; 0 means "the default" and stays 0.
  const FILAMENT_INDEX_JSON = ['support_filament', 'support_interface_filament', 'wipe_tower_filament',
    'wall_filament', 'sparse_infill_filament', 'solid_infill_filament',
    // OrcaSlicer 2.5's own: one for each kind of wall and surface.
    'outer_wall_filament_id', 'inner_wall_filament_id', 'sparse_infill_filament_id', 'internal_solid_filament_id',
    'top_surface_filament_id', 'bottom_surface_filament_id', 'brim_filament_id'];
  const FILAMENT_INDEX_PRUSA = ['perimeter_extruder', 'infill_extruder', 'solid_infill_extruder',
    'support_material_extruder', 'support_material_interface_extruder', 'wipe_tower_extruder'];
  // The same, as per-object / per-part metadata in model_settings.config and Slic3r_PE_model.config.
  const FILAMENT_INDEX_META = new Set(['extruder'].concat(FILAMENT_INDEX_JSON, FILAMENT_INDEX_PRUSA));

  /**
   * Output position → source position for a slot map: slot map[i] takes source i, and a slot
   * nobody maps to keeps its own. Everything that reindexes
   * under a slot map goes through this, so the colour and its settings cannot part company.
   */
  function srcOfSlotMap(map, n, prefer) {
    const src = [];
    for (let j = 0; j < n; j++) src.push(j);
    map.forEach((t, i) => { if (Number.isInteger(t) && t >= 0 && t < n) src[t] = i; });
    // Several colours sharing one slot: the slot holds ONE filament's colour, material and
    // temperatures. Left to the order above it was whichever colour came last — red PLA could
    // print on a dark-red PETG's settings. `prefer` names the one to keep (slotPreference).
    if (Array.isArray(prefer)) prefer.forEach((i, t) => { if (Number.isInteger(i) && t < n && map[i] === t) src[t] = i; });
    return src;
  }

  /**
   * For each slot more than one colour was sent to, the colour closest to the spool loaded
   * there (spool match passes `slotSpools`); with no spool known, the first colour sent there,
   * as a maker reading the table top-down expects. Undefined for every other slot.
   */
  function slotPreference(map, colours, slotSpools) {
    if (!Array.isArray(map)) return null;
    const rgb = (h) => { const x = normHex(h); return x ? [1, 3, 5].map((k) => parseInt(x.slice(k, k + 2), 16)) : null; };
    const out = [];
    const best = [];
    map.forEach((t, i) => {
      if (!Number.isInteger(t) || t < 0) return;
      const spool = Array.isArray(slotSpools) && slotSpools[t] && rgb(slotSpools[t].colour);
      const c = rgb(colours && colours[i]);
      const d = spool && c ? (spool[0] - c[0]) ** 2 + (spool[1] - c[1]) ** 2 + (spool[2] - c[2]) ** 2 : 0;
      if (out[t] === undefined || d < best[t]) { out[t] = i; best[t] = d; }
    });
    return out;
  }

  /** A 1-based filament number through a 0-based source→slot map. 0 and unknowns stay. */
  function remapIndexValue(v, map) {
    const k = parseInt(v, 10);
    if (!(k >= 1 && k <= map.length) || !Number.isInteger(map[k - 1])) return v;
    const nv = map[k - 1] + 1;
    return typeof v === 'number' ? nv : String(nv);
  }

  // ── PURGE TABLES ─────────────────────────────────────────────────────────────────────────────
  const PURGE_DEFAULT = '280'; // what Orca writes for an untuned pair
  /** How many nozzles, so purge tables and multipliers, the target's slicer counts: the H2D has two (a shop's own profile by its model name).
   *  The U1 has four hot ends and ONE table (Snapmaker Orca reads one table and one multiplier). */
  const purgeTablesOf = (target) => (target && isBambu(target) ? nozzlesOf(target) : 1);
  const isBambu = (target) => target.flavour === 'bambu' || /^bambu/i.test(String(target.printerModel || '').trim()) || profiles.targetKind(target) === 'two';
  /**
   * How many nozzles a target's own preset has: from the profile, else from the installed slicer's
   * preset, else, for a Bambu nobody has the preset of here, by its name, as the shop wrote it.
   */
  function nozzlesOf(target) {
    const said = profiles.nozzleCount(target);
    if (said > 0) return said;
    let preset = null;
    try { preset = orcaDb && orcaDb.machineSettings(target.orcaMachine || target.printerSettingsId); } catch (_) { preset = null; }
    if (preset && Array.isArray(preset.nozzle_diameter) && preset.nozzle_diameter.length) return preset.nozzle_diameter.length;
    return profiles.targetKind(target) === 'two' ? 2 : 1;
  }
  /** A Bambu with several nozzles, which Khayt can't write the settings of yet (profiles.twoNozzlesReady). */
  const heldTarget = (target) => profiles.twoNozzlesReady !== true && purgeTablesOf(target) > 1;

  /**
   * THE PURGE TABLES FOLLOW THE TARGET'S NOZZLES. flush_volumes_matrix holds one n x n table per
   * nozzle and flush_multiplier one value per table. Bambu Studio and OrcaSlicer divide the list by
   * the number of multipliers without checking: with a wrong count they refuse to export, or resize
   * the list with the wrong width, which leaves pairs of filaments with NO purge between them.
   * Two tables into one give the larger volume of each pair; one into two is written twice.
   * Which part of a source list is whose, in this order: as many tables as multipliers (the U1 has
   * four nozzles and one table), else one table; a wider table (an older U1 file's 7 x 7 for four
   * filaments) is read from its top left, as the slicers do; then any whole number of tables.
   * What no reading explains gets PURGE_DEFAULT, and `defaulted` says so: the maker is told. So does
   * a 0 between two filaments of another colour or material: they would print into each other.
   * Run BEFORE anything moves the filaments: the source's order is what makes the list readable.
   * @returns {{changed: boolean, defaulted: boolean}}
   */
  function fitPurgeTables(obj, target) {
    const cols = Array.isArray(obj.filament_colour) ? obj.filament_colour : (Array.isArray(obj.filament_type) ? obj.filament_type : []);
    const n = cols.length, want = purgeTablesOf(target);
    const res = { changed: false, defaulted: false };
    if (!n) return res;
    const src = Array.isArray(obj.flush_volumes_matrix) && obj.flush_volumes_matrix.length ? obj.flush_volumes_matrix : null;
    const good = (v) => v != null && String(v).trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
    const mults = [].concat(obj.flush_multiplier == null ? [] : obj.flush_multiplier).length;
    if (src) {
      const said = mults || (Array.isArray(obj.nozzle_diameter) && !/^Snapmaker\b/.test(String(obj.printer_model || '')) ? obj.nozzle_diameter.length : 1);
      const width = (b) => { const k = Math.round(Math.sqrt(src.length / b)); return k * k * b === src.length ? k : 0; };
      let b = 0, k = 0;
      for (const fits of [(w) => w === n, (w) => w > n]) {
        for (const c of [said, 1]) if (!b && fits(width(c))) { b = c; k = width(c); }
      }
      if (!b && src.length % (n * n) === 0) { b = src.length / (n * n); k = n; }
      if (!b) for (const c of [said, 1]) if (!b && width(c)) { b = c; k = width(c); }
      const at = (z, i, j) => (b && i < k && j < k ? src[z * k * k + i * k + j] : null);
      const types = Array.isArray(obj.filament_type) ? obj.filament_type : [];
      const word = (v) => String(v == null ? '' : v).trim().toLowerCase();
      const same = (i, j) => i === j || (!!word(types[i]) && word(types[i]) === word(types[j])
        && Array.isArray(obj.filament_colour) && word(cols[i]) === word(cols[j]));
      const pair = (z, i, j) => {
        const from = b === want ? [z] : Array.from({ length: b || 1 }, (_, x) => x);
        const own = from.map((x) => at(x, i, j)).filter((v) => good(v) && (Number(v) > 0 || same(i, j)));
        if (own.length === from.length) return own.reduce((a, v) => (Number(v) > Number(a) ? v : a));
        if (i === j) return '0';
        res.defaulted = true;
        return own.reduce((a, v) => (Number(v) > Number(a) ? v : a), PURGE_DEFAULT);
      };
      const out = [];
      for (let z = 0; z < want; z++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push(pair(z, i, j));
      if (out.length !== src.length || out.some((v, x) => v !== src[x])) { obj.flush_volumes_matrix = out; res.changed = true; }
      const vec = obj.flush_volumes_vector;
      if (Array.isArray(vec) && vec.length !== 2 * n) {
        obj.flush_volumes_vector = Array.from({ length: 2 * n }, (_, x) => (good(vec[x]) ? vec[x] : '140'));
        res.changed = true;
      }
    }
    for (const key of ['flush_multiplier', 'flush_multiplier_fast']) {
      const cur = obj[key];
      if (cur == null && !(want > 1 && src && key === 'flush_multiplier')) continue; // the slicer's own
      const list = [].concat(cur == null ? [] : cur);
      if (list.length === want || (!Array.isArray(cur) && want === 1)) continue;
      const own = list.filter(good);
      const top = own.length ? own.reduce((a, v) => (Number(v) > Number(a) ? v : a)) : '1';
      obj[key] = new Array(want).fill(String(top));
      res.changed = true;
    }
    return res;
  }

  /** The file is for another printer than the target. A target that names no printer is another one. */
  const otherPrinter = (obj, target) => !target.printerModel || String(obj.printer_model || '') !== target.printerModel;

  /**
   * The nozzles themselves, on another printer than the file's: for a Bambu target as many
   * nozzle_diameter entries as it has, and its flow types all Standard. Bambu Studio picks the
   * speeds by extruder_nozzle_stats before nozzle_volume_type, so the two always say the same.
   * An Orca target's nozzles are its own (a shop's profile with four tools keeps four). `flow`: a
   * High Flow choice was lost, which the maker is told.
   * @returns {{changed: boolean, flow: boolean}}
   */
  function fitNozzles(obj, target) {
    if (!otherPrinter(obj, target)) return { changed: false, flow: false };
    const seen = () => JSON.stringify([obj.nozzle_diameter, obj.nozzle_volume_type, obj.extruder_nozzle_stats]);
    const before = seen(), bambu = target.flavour === 'bambu', want = purgeTablesOf(target);
    const flow = /high flow|high_flow|hybrid/i.test(before);
    if (bambu && (Array.isArray(obj.nozzle_diameter) ? obj.nozzle_diameter.length !== want : obj.nozzle_diameter != null && want > 1)) {
      obj.nozzle_diameter = new Array(want).fill([].concat(obj.nozzle_diameter)[0]);
    }
    if (!isU1Target(target)) {
      for (const [k, v] of [['nozzle_volume_type', 'Standard'], ['extruder_nozzle_stats', 'Standard#1']]) {
        if (obj[k] != null) obj[k] = new Array(bambu ? want : [].concat(obj[k]).length).fill(v);
      }
    }
    // Two nozzles left in these on a printer with one and Bambu Studio 2.9 crashes as it slices
    // (Dec 24 2026: an H2-family file taken to a U1 and then to a P1S).
    if (bambu && want === 1) {
      for (const [k, v] of [['physical_extruder_map', '0'], ['extruder_max_nozzle_count', '1'], ['extruder_nozzle_stats_new', 'Standard#1']]) {
        if (Array.isArray(obj[k]) && obj[k].length > 1) obj[k] = [v];
      }
      if (obj.master_extruder_id != null) obj.master_extruder_id = Array.isArray(obj.master_extruder_id) ? ['1'] : '1';
    }
    return { changed: seen() !== before, flow };
  }

  // ── G-CODE OF ANOTHER PRINTER ────────────────────────────────────────────────────────────────
  // One is a switch, not code: emit_machine_limits_to_gcode. It goes with the rest so that it takes
  // the new printer's value, or the slicer's own (on) when no profile says; it is never blank.
  const GCODE_KEY = /_gcode$/i;
  /** A setting of the printer's entry in different_settings_to_system, never of a filament's. */
  const PRINTER_KEY = /^(?:machine_|printer_|printable_|extruder_|nozzle_(?:diameter|type|volume|height|hrc)|retract|deretract|wipe|z_hop|bed_(?:exclude|mesh|custom)|gcode_flavor|scan_first|time_lapse|change_filament|layer_change|before_layer|thumbnails|single_extruder|support_(?:chamber|air|multi)|auxiliary_fan$)/;
  /** The filaments a project has, by whichever of its lists says so: some files carry no colours. */
  function filamentCount(obj) {
    for (const k of ['filament_colour', 'filament_settings_id', 'filament_type', 'filament_ids', 'filament_start_gcode', 'filament_end_gcode']) {
      if (Array.isArray(obj[k]) && obj[k].length) return obj[k].length;
    }
    return 1;
  }
  /**
   * different_settings_to_system with its n + 2 entries: [print, filament 1..n, printer]. The slicers
   * read it by position. A short list that ends in the printer's entry is filled up BEFORE it, any
   * other short one at the end, as the slicers do.
   */
  function changedSlots(list, n) {
    const d = (Array.isArray(list) ? list : []).map((v) => String(v == null ? '' : v));
    if (d.length === n + 2) return d;
    const last = d.length > 1 && (d.length > n + 2 || d[d.length - 1].split(';').some((k) => PRINTER_KEY.test(k.trim()))) ? d.pop() : '';
    const out = d.slice(0, n + 1);
    while (out.length < n + 1) out.push('');
    return out.concat(last);
  }
  /**
   * THE FILAMENTS' START AND END G-CODE, BLANK AND DECLARED, one entry per filament. Blank alone is
   * not enough: OrcaSlicer writes back the code of the preset the file names, which is still the old
   * printer's, unless the file says these two were changed (Dec 22 2026: 195 lines of a P1S's fan and
   * air filter code in a U1's print). No other G-code key is ever declared.
   */
  function declareFilamentGcode(obj) {
    const n = filamentCount(obj), keys = ['filament_start_gcode', 'filament_end_gcode'];
    for (const k of keys) obj[k] = new Array(n).fill('');
    obj.different_settings_to_system = changedSlots(obj.different_settings_to_system, n).map((entry, i) => (i < 1 || i > n ? entry
      : [...new Set(entry.split(';').map((k) => k.trim()).filter(Boolean).concat(keys))].join(';')));
  }

  /**
   * NO G-CODE OF THE SOURCE'S PRINTER GOES TO ANOTHER ONE. Start, end, tool change, layer change,
   * time-lapse, wrapping detection, pause and every *_gcode key this converter has never heard of
   * are taken out here, before the target's own are written (the installed slicer's preset, the
   * U1's identity). What the target doesn't bring stays out: the slicer uses its own default. An
   * A1's time-lapse code left in a U1 file was sliced into it by the command line: "G1 X-48.2" on
   * every layer (Dec 22 2026). The keys are never declared as the user's own either
   * (different_settings_to_system), or the slicer would keep them over the target's preset.
   * The filaments' G-code too (Bambu's M106 P3, M142), also between two models of one make:
   * blank, one entry per filament, and declared (declareFilamentGcode).
   * Nothing is touched for the file's own printer. `own`: the maker had written code of their own.
   * @returns {{changed: boolean, own: boolean}}
   */
  function dropForeignGcode(obj, target) {
    const res = { changed: false, own: false };
    if (!otherPrinter(obj, target)) return res;
    const goes = (k) => GCODE_KEY.test(k);
    // In shape first: every step after this moves the entries by position.
    const d = Array.isArray(obj.different_settings_to_system) ? changedSlots(obj.different_settings_to_system, filamentCount(obj)) : [];
    const split = (entry) => String(entry == null ? '' : entry).split(';').map((k) => k.trim()).filter(Boolean);
    const declared = new Set(d.flatMap(split));
    for (const k of Object.keys(obj)) {
      if (!goes(k)) continue;
      const text = [].concat(obj[k] == null ? [] : obj[k]).map((v) => String(v).trim()).filter(Boolean);
      if (declared.has(k) && text.some((v) => !/^[01]$/.test(v))) res.own = true;
      if (/^filament_/i.test(k) && Array.isArray(obj[k])) {
        if (obj[k].some((v) => v !== '')) { obj[k] = obj[k].map(() => ''); res.changed = true; }
      } else { delete obj[k]; res.changed = true; }
    }
    if ([...declared].some(goes) || (d.length && d.length !== obj.different_settings_to_system.length)) {
      obj.different_settings_to_system = d.map((entry) => split(entry).filter((k) => !goes(k)).join(';'));
      res.changed = true;
    }
    return res;
  }

  /**
   * THE OLD PRINTER'S OWN PRESET IS NOT THE NEW ONE'S PARENT. A file saved with the maker's own copy of a
   * printer names what it came from (`inherits`, the last entry of `inherits_group`) and what was changed
   * in it (the last entry of `different_settings_to_system`). Left in, Bambu Studio takes the new
   * printer's settings for a changed preset and keeps the file's, where the start code is a bare G28,
   * instead of its own (read in its source, Dec 24 2026). The print and filament entries stay.
   */
  function dropPrinterParent(obj) {
    const n = filamentCount(obj);
    let changed = false;
    if (obj.inherits) { obj.inherits = ''; changed = true; }
    for (const [k, list] of [['inherits_group', obj.inherits_group], ['different_settings_to_system', obj.different_settings_to_system]]) {
      if (!Array.isArray(list) || !list.length) continue;
      const v = k === 'inherits_group' ? (list.length === n + 2 ? list.slice() : new Array(n + 2).fill('')) : changedSlots(list, n);
      v[v.length - 1] = '';
      if (JSON.stringify(v) !== JSON.stringify(list)) { obj[k] = v; changed = true; }
    }
    return changed;
  }

  /**
   * The same for everything else in the file that is another printer's, for a project going to
   * another model:
   *  - its finished slice (Metadata/plate_1.gcode, its md5 and the list naming them): left in, it
   *    could be sent as if it were the new printer's;
   *  - its own preset embedded in the project (Metadata/machine_settings_1.config). The maker's
   *    filament and process presets stay, without the G-code: blank on a filament, where one that
   *    inherits would otherwise bring its parent's back;
   *  - G-code typed in at a height (custom_gcode_per_layer.xml, type 4) and a pause's own text.
   *    The pauses and colour changes themselves stay.
   * `own`: a filament preset of theirs, built on another, held code. `heights`: where typed code was.
   * @returns {{members: Array, own: boolean, heights: string[]}}
   */
  function dropForeignMembers(members, proj, target) {
    const res = { members, own: false, heights: [] };
    if (!otherPrinter(proj, target)) return res;
    const goes = /(^|\/)Metadata\/(?:machine_settings_\d+\.config|plate_\d+\.gcode(?:\.md5)?)$/i;
    res.members = members.filter((m) => !goes.test(m.name)).map((m) => {
      if (m.data == null) return m;
      if (/(^|\/)Metadata\/_rels\/model_settings\.config\.rels$/i.test(m.name)) {
        const was = m.data.toString('utf8'), now = was.replace(/[ \t]*<Relationship\b[^>]*\.gcode"[^>]*\/>\r?\n?/g, '');
        return now === was ? m : { name: m.name, data: now };
      }
      if (/custom_gcode_per_layer\.xml$/i.test(m.name)) {
        const was = m.data.toString('utf8');
        const now = was.replace(/<layer\b(?:"[^"]*"|[^">])*>/g, (tag) => {
          const type = (/\btype="(\d+)"/.exec(tag) || [])[1];
          if (type === '1') return tag.replace(/(\bgcode=")[^"]*"/, '$1"');
          if (type !== '4') return tag;
          const z = Number((/\btop_z="([\d.]+)"/.exec(tag) || [])[1]);
          if (isFinite(z)) res.heights.push(String(Math.round(z * 100) / 100));
          return '';
        });
        return now === was ? m : { name: m.name, data: now };
      }
      const kind = ((/(^|\/)Metadata\/(filament|process)_settings_\d+\.config$/i.exec(m.name) || [])[2] || '').toLowerCase();
      const cfg = kind ? tryJson(m.data.toString('utf8')) : null;
      if (!cfg || !Object.keys(cfg).some((k) => GCODE_KEY.test(k))) return m;
      for (const k of Object.keys(cfg)) {
        if (!GCODE_KEY.test(k)) continue;
        if (kind !== 'filament' || !/^filament_/i.test(k)) { delete cfg[k]; continue; }
        if (cfg.inherits && [].concat(cfg[k]).some((v) => String(v == null ? '' : v).trim())) res.own = true;
        cfg[k] = Array.isArray(cfg[k]) ? cfg[k].map(() => '') : '';
      }
      return { name: m.name, data: JSON.stringify(cfg, null, 4) };
    });
    return res;
  }

  /**
   * The old slice's figures out of a converted file: its time, weight, printer and grams would be
   * read as the new printer's. The colours, types and objects stay. Last, as the conversion itself
   * still counts with the grams.
   */
  function dropOldFigures(members) {
    return members.map((m) => {
      if (m.data == null) return m;
      const slice = /(^|\/)Metadata\/slice_info\.config$/i.test(m.name);
      if (!slice && !/(^|\/)Metadata\/model_settings\.config$/i.test(m.name)) return m;
      const was = m.data.toString('utf8');
      const now = slice
        ? was.replace(/[ \t]*<metadata\b[^>]*\bkey="(?:prediction|weight|printer_model_id|nozzle_diameters|first_layer_time|outside)"[^>]*\/>\r?\n?/g, '')
          .replace(/<filament\b[^>]*>/g, (tag) => tag.replace(/\s+used_(?:g|m|cm3)="[^"]*"/g, ''))
        : was.replace(/(<metadata\b[^>]*\bkey="gcode_file"\s+value=")[^"]*"/g, '$1"');
      return now === was ? m : { name: m.name, data: now };
    });
  }

  /** An n×n matrix (or e stacked ones), flattened, reindexed on both axes. Null if not that shape. */
  function reshapeSquare(arr, srcOf, n) {
    const blk = n * n;
    if (!arr.length || arr.length % blk) return null;
    const out = [];
    for (let b = 0; b < arr.length / blk; b++) {
      for (const i of srcOf) for (const j of srcOf) out.push(arr[b * blk + i * n + j]);
    }
    return out;
  }

  /** A per-filament list of PAIRS (Bambu's flush_volumes_vector: unload, load per filament). */
  function reshapePairs(arr, srcOf, n) {
    if (arr.length !== 2 * n) return null;
    const out = [];
    for (const i of srcOf) out.push(arr[2 * i], arr[2 * i + 1]);
    return out;
  }

  /**
   * Reindex a Bambu/Orca JSON config from `n` source filaments to `srcOf.length` output ones:
   * every named per-filament array of length n, the flush matrix and vector, the per-filament
   * entries of different_settings_to_system / inherits_group ([print, f1..fn, printer]), and —
   * when `idxMap` is given — every setting whose value is a filament number. Returns how many
   * keys moved.
   */
  function reindexFilamentJson(obj, srcOf, n, idxMap) {
    let changed = 0;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (!Array.isArray(v)) continue;
      let next = null;
      if (isPerFilamentJson(k) && v.length === n) next = srcOf.map((i) => (v[i] != null ? v[i] : v[0]));
      else if (k === 'flush_volumes_matrix') next = reshapeSquare(v, srcOf, n);
      else if (k === 'flush_volumes_vector') next = reshapePairs(v, srcOf, n);
      else if ((k === 'different_settings_to_system' || k === 'inherits_group') && v.length === n + 2) {
        next = [v[0]].concat(srcOf.map((i) => v[i + 1]), [v[n + 1]]);
      }
      if (next) { obj[k] = next; changed++; }
    }
    // It NUMBERS the filaments, so it starts over rather than moving with them: Bambu Studio finds a
    // filament's values by it.
    if (Array.isArray(obj.filament_self_index) && obj.filament_self_index.length === srcOf.length) {
      obj.filament_self_index = srcOf.map((_, i) => String(i + 1));
    }
    if (idxMap) {
      for (const k of FILAMENT_INDEX_JSON) {
        if (!(k in obj)) continue;
        const before = JSON.stringify(obj[k]);
        obj[k] = Array.isArray(obj[k]) ? obj[k].map((x) => remapIndexValue(x, idxMap)) : remapIndexValue(obj[k], idxMap);
        if (before !== JSON.stringify(obj[k])) changed++;
      }
    }
    return changed;
  }

  /**
   * A paint plan's source → slot map restricted to PHYSICAL filaments: Full Spectrum maps the
   * colours it mixes to virtual slots past the heads, which an object may print in but a
   * support or wall filament setting may not. Those go to the head with the largest share of
   * the mix; `clamped` lists the source indices that were moved that way. A band-swap plan is
   * all heads already, so it comes back unchanged.
   */
  function physicalIndexMap(plan) {
    const heads = plan.physical ? plan.physical.length : Infinity;
    const clamped = new Set();
    const map = plan.map.map((t, i) => {
      if (t < heads) return t;
      clamped.add(i);
      const e = (plan.extras || []).find((x) => x.src === i);
      if (!e || !e.recipe || !e.recipe.ids || !e.recipe.ids.length) return 0;
      let best = 0;
      e.recipe.weights.forEach((w, k) => { if (w > e.recipe.weights[best]) best = k; });
      return Math.min(heads - 1, Math.max(0, e.recipe.ids[best] - 1));
    });
    return { map, clamped };
  }

  /**
   * True when a per-filament setting still holds k>1 values per filament: oneValuePerFilament could
   * not tell whose they are. Rather than reindex filament_colour and leave those behind, a slot map
   * or merge refuses. A setting the slicers keep per hot end counts at ANY longer length (six
   * filaments, eleven values) unless its values are all the same; of the rest, whose lists may hold something else (filament_nozzle_map),
   * only k × n.
   */
  function hasVariantArrays(obj, n) {
    if (!(n >= 2)) return false;
    return Object.keys(obj).some((k) => isPerFilamentJson(k) && Array.isArray(obj[k]) && obj[k].length > n
      && (obj[k].length % n === 0 || (FILAMENT_VARIANT_KEYS.includes(k) && obj[k].some((v) => String(v) !== String(obj[k][0])))));
  }

  /**
   * Remap every filament-number metadata (`extruder`, `support_filament`, Prusa's
   * `perimeter_extruder`…) in model_settings.config / Slic3r_PE_model.config XML, and the
   * `extruder` of colour changes and layer ranges, through a 0-based source→slot map.
   */
  function remapIndexText(text, map, extruderMap) {
    // `extruderMap`, when given, is for the objects' own `extruder` alone — under Full Spectrum
    // an object may print in a mixed (virtual) filament, while a support filament may not.
    return text
      .replace(/(key="([A-Za-z_]+)"\s+value=")(\d+)(")/g, (all, pre, key, num, post) =>
        (FILAMENT_INDEX_META.has(key) ? pre + remapIndexValue(num, key === 'extruder' && extruderMap ? extruderMap : map) + post : all))
      .replace(/(<(?:code|layer)\b[^>]*\bextruder=")(\d+)(")/g, (_a, pre, num, post) => pre + remapIndexValue(num, map) + post)
      .replace(/(opt_key="([A-Za-z_]+)"\s*>)(\d+)(<)/g, (all, pre, key, num, post) => (FILAMENT_INDEX_META.has(key) ? pre + remapIndexValue(num, map) + post : all));
  }

  // PrusaSlicer's per-filament options (its "filament" option set; one value per extruder in a
  // project) plus extruder_colour, which is what PrusaSlicer shows a painted region in. The
  // physical extruder's own options — nozzle_diameter, retract_*, extruder_offset, wipe — stay.
  const PER_FILAMENT_PRUSA = new Set([
    'temperature', 'first_layer_temperature', 'bed_temperature', 'first_layer_bed_temperature', 'idle_temperature',
    'chamber_temperature', 'chamber_minimal_temperature', 'fan_always_on', 'cooling', 'min_fan_speed', 'max_fan_speed',
    'bridge_fan_speed', 'disable_fan_first_layers', 'full_fan_speed_layer', 'fan_below_layer_time',
    'slowdown_below_layer_time', 'min_print_speed', 'start_filament_gcode', 'end_filament_gcode', 'extrusion_multiplier',
    'enable_dynamic_fan_speeds', 'overhang_fan_speed_0', 'overhang_fan_speed_1', 'overhang_fan_speed_2',
    'overhang_fan_speed_3', 'compatible_printers_condition_cummulative', 'compatible_prints_condition_cummulative',
    'inherits_cummulative', 'extruder_colour',
  ]);
  const isPerFilamentPrusa = (k) => /^filament_/i.test(k) || PER_FILAMENT_PRUSA.has(k);

  /**
   * Split a PrusaSlicer vector value into its raw tokens, or null when it cannot be done safely.
   *
   * A string vector is `;`-separated and PrusaSlicer quotes an entry only when it has to: an
   * empty entry is written bare, so `"Prusament PETG";;;;` is five entries and `"A";` is two.
   * Each entry is either a quoted string (backslash escapes, `;` allowed inside — G-code) or
   * bare text up to the next `;`; empty entries count, trailing ones included. Without quotes
   * or `;` it is a numeric/bool vector, `,`-separated. Tokens keep their exact text so a rejoin
   * changes nothing but the order.
   */
  function splitIniVector(raw) {
    const v = raw.trim();
    if (v.indexOf('"') < 0 && v.indexOf(';') < 0) return { parts: v.split(','), sep: ',' };
    const parts = [];
    let i = 0;
    for (;;) {
      let j = i;
      if (v[i] === '"') {
        j = i + 1;
        while (j < v.length && v[j] !== '"') j += v[j] === '\\' ? 2 : 1;
        if (j >= v.length) return null; // an unterminated quote
        j++;
        if (j < v.length && v[j] !== ';') return null; // text after a closing quote
      } else {
        while (j < v.length && v[j] !== ';') { if (v[j] === '"') return null; j++; }
      }
      parts.push(v.slice(i, j));
      if (j >= v.length) break;
      i = j + 1; // past the ';' — and an entry follows it, even an empty last one
    }
    return { parts, sep: ';' };
  }

  /**
   * Reindex a PrusaSlicer config the same way. `ok` is false — and the text must then be left
   * alone — when a per-filament value holds a number of entries other than 1 (one value for all)
   * or n, because then there is no way to move it with its colour. Wiping volumes are reshaped
   * like Bambu's flush matrix, and the *_extruder settings follow `idxMap`.
   */
  function reindexPrusaConfig(text, srcOf, n, idxMap) {
    let bad = null;
    const out = text.replace(/^([ \t]*;?[ \t]*)([A-Za-z0-9_]+)([ \t]*=[ \t]*)([^\r\n]*)$/gm, (all, pre, key, eq, val) => {
      if (bad) return all;
      if (key === 'wiping_volumes_matrix' || key === 'wiping_volumes_extruders') {
        const a = val.trim().split(',');
        const r = key === 'wiping_volumes_matrix' ? reshapeSquare(a, srcOf, n) : reshapePairs(a, srcOf, n);
        return r ? pre + key + eq + r.join(',') : all;
      }
      if (idxMap && FILAMENT_INDEX_PRUSA.includes(key)) return pre + key + eq + remapIndexValue(val.trim(), idxMap);
      if (!isPerFilamentPrusa(key) || !val.trim()) return all;
      const sp = splitIniVector(val);
      if (!sp) { bad = key; return all; }
      if (sp.parts.length === 1) return all; // one value applies to every filament — nothing to move
      if (sp.parts.length !== n) { bad = key; return all; }
      return pre + key + eq + srcOf.map((i) => sp.parts[i]).join(sp.sep);
    });
    return bad ? { ok: false, bad, text } : { ok: true, text: out };
  }

  /** Parse the max X/Y of a printable_area polygon (["0x0","256x0",…]) → { x, y } bed size, or null. */
  function bedFromPrintableArea(area) {
    if (!Array.isArray(area) || !area.length) return null;
    let x = 0, y = 0;
    for (const s of area) { const p = String(s).split('x').map(Number); if (p.length === 2 && isFinite(p[0]) && isFinite(p[1])) { x = Math.max(x, p[0]); y = Math.max(y, p[1]); } }
    return x && y ? { x, y } : null;
  }

  // ── WHERE A PROJECT STANDS ON ANOTHER PRINTER'S BED ──────────────────────────────────────────────
  //
  // An A1 mini project kept its old coordinates on a U1 and lay front left on a 270 mm bed (Turki, Dec 23
  // 2026). Now each plate's objects and its prime tower move TOGETHER by the difference between the two
  // beds' centres: the author's layout stays, in the middle of the new bed. Only when all of it fits
  // there; a plate that doesn't stays where it was on its plate, and the maker is told.
  // planCentring decides (test/fixtures/bed-centring-vectors.json), centrePlates writes it.

  /** Orca's column count for n plates (PartPlate.hpp compute_colum_count). */
  function plateColumns(n) {
    const v = Math.sqrt(n), r = Math.round(v);
    return v > r ? r + 1 : r;
  }

  /** Does a target say how wide, deep and high it prints? */
  function knowsBed(t) {
    const b = t.bed || {}, n = (v) => Number(v) > 0;
    return (!!areaBox(t.printableArea) || (n(b.x) && n(b.y))) && (n(t.printableHeight) || n(b.z));
  }

  /** A printable_area polygon's box and points, or null: a U1's bed runs from 0.5,1 to 270.5,271. */
  function areaBox(area) {
    const pts = (Array.isArray(area) ? area : []).map((s) => String(s).split('x').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
    if (pts.length < 3) return null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const b = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), pts };
    return b.x1 > b.x0 && b.y1 > b.y0 ? b : null;
  }

  /**
   * A preset's own bed_exclude_area for planCentring. Rectangles that don't meet are four points each, as
   * the slicers read them; anything else is one outline, whatever its number of points: a Kobra 3's is
   * the bed's edge and then a ring inside it, ten points, and read by fours it was the whole bed.
   */
  function excludedAreas(list) {
    const pts = [].concat(list || []).map((v) => String(v).split('x').map(Number)).filter((q) => q.length === 2 && q.every(Number.isFinite));
    if (pts.length < 3) return [];
    const boxes = [];
    for (let i = 0; i < pts.length; i += 4) {
      const q = pts.slice(i, i + 4), xs = q.map((v) => v[0]), ys = q.map((v) => v[1]);
      const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      const square = q.length === 4 && b[2] > b[0] && b[3] > b[1] && q.every(([x, y], n) => (x === b[0] || x === b[2]) && (y === b[1] || y === b[3])
        && (x === q[(n + 1) % 4][0]) !== (y === q[(n + 1) % 4][1]));
      if (!square || boxes.some((o) => o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1])) return [pts];
      boxes.push(b);
    }
    return boxes;
  }

  /** Does the box reach into an excluded area: [x0, y0, x1, y1], or an outline's points (even-odd). */
  function reachesInto(area, [x0, y0, x1, y1]) {
    if (!Array.isArray(area[0])) return x0 < area[2] && x1 > area[0] && y0 < area[3] && y1 > area[1];
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    let inside = false;
    for (let i = 0; i < area.length; i++) {
      const [ax, ay] = area[i], [bx, by] = area[(i + 1) % area.length];
      // The piece of this edge that is strictly inside the box (Liang-Barsky).
      let lo = 0, hi = 1, out = false;
      for (const [d, a, min, max] of [[bx - ax, ax, x0, x1], [by - ay, ay, y0, y1]]) {
        if (!d) { if (a <= min || a >= max) out = true; continue; }
        lo = Math.max(lo, Math.min((min - a) / d, (max - a) / d));
        hi = Math.min(hi, Math.max((min - a) / d, (max - a) / d));
      }
      if (!out && hi - lo > 1e-9) return true;
      if ((ay > cy) !== (by > cy) && cx < ax + ((cy - ay) * (bx - ax)) / (by - ay)) inside = !inside;
    }
    return inside;
  }

  /** A setting's number: some files hold one in a list, some as a string. */
  function numberOf(v, d) { const n = parseFloat([].concat(v)[0]); return isFinite(n) ? n : d; }

  /**
   * How much room the prime tower takes: its width, its depth (estimated, the slicer works it out: as
   * deep as wide with ribs, from the purge volume without) and what stands out on every side.
   * `bambu`: a Bambu target, whose towers have ribs by the old key; the Orca family reads only
   * wipe_tower_wall_type, a rectangle when unset.
   */
  function towerSize(obj, bambu) {
    const width = numberOf(obj.prime_tower_width, 35);
    const rib = obj.wipe_tower_wall_type != null ? String(obj.wipe_tower_wall_type) === 'rib' : !!bambu && String(obj.prime_tower_rib_wall) === '1';
    const edge = Math.max(0, numberOf(obj.prime_tower_brim_width, 3)) + (rib ? Math.max(0, numberOf(obj.wipe_tower_extra_rib_length, 8)) : 0) + 1;
    const colours = Array.isArray(obj.filament_colour) ? obj.filament_colour.length : 1;
    const layer = numberOf(obj.layer_height, 0.2) || 0.2;
    const purge = (1.5 * (colours - 1) * numberOf(obj.prime_volume, 45)) / (width * layer) + 5;
    return { width, depth: rib ? Math.max(width, purge) : purge, edge };
  }

  /** The bed a prime tower standing at x, y covers, turned as the file turns it. `t`: towerSize's. */
  function towerBoxAt(cfg, t, x, y) {
    const turn = (numberOf(cfg.wipe_tower_rotation_angle, 0) * Math.PI) / 180;
    const c = [[-t.edge, -t.edge], [t.width + t.edge, -t.edge], [t.width + t.edge, t.depth + t.edge], [-t.edge, t.depth + t.edge]]
      .map(([a, b]) => [x + a * Math.cos(turn) - b * Math.sin(turn), y + a * Math.sin(turn) + b * Math.cos(turn)]);
    return [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))];
  }

  /** Does the file print a prime tower: the switch on, and a second filament. */
  function printsTower(cfg) {
    return String([].concat(cfg.enable_prime_tower)[0]) === '1' && Array.isArray(cfg.filament_colour) && cfg.filament_colour.length > 1;
  }

  /**
   * Which plates move to the middle of the new bed, and where every tower goes.
   *
   * @param {object} o
   *   cfg       the project's settings; printable_area is already the NEW bed
   *   from      the old bed's printable_area
   *   excluded  on the new bed: a box [x0, y0, x1, y1] or an outline [[x, y], …] each (excludedAreas)
   *   bambu     a Bambu target (towerSize)
   *   boxes     per plate the objects' box on ITS OWN plate on the old bed, [x0, y0, x1, y1]; [] for an
   *             empty plate, null when it couldn't be measured
   *   parked    the boxes of parts on no plate and off every bed, where they lie in the file; may be left out
   * @returns {null | {shift:[dx, dy], shifts:[dx, dy][], moved:boolean[], why:(''|'object'|'tower'|'unread'|'beside')[], tower:null|{x:[], y:[]}, parked:null|[dx, dy]}}
   *   null: the same bed, or one that can't be read; nothing moves. `tower` has one place per plate;
   *   `shift` is the way to the middle, `shifts` what each plate moves by on its own plate. 'beside': a
   *   plate that doesn't fit and would lie in another plate's room is laid out beside all plates.
   *   `parked` is what the parked parts move by, all alike, from where they lie in the file.
   */
  function planCentring(o) {
    const src = areaBox(o.from), dst = areaBox(o.cfg.printable_area);
    if (!src || !dst) return null;
    const size = (b) => [b.x1 - b.x0, b.y1 - b.y0];
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const dx = r3((dst.x0 + dst.x1 - src.x0 - src.x1) / 2), dy = r3((dst.y0 + dst.y1 - src.y0 - src.y1) / 2);
    // The same bed: its size, and its place within a few mm (a U1's starts at 0.5, 1). One of the same size
    // that counts from its middle is another bed: 0, 0 is an X1 Carbon's front left corner.
    if (size(src).every((v, i) => Math.abs(v - size(dst)[i]) <= 0.5) && Math.hypot(dx, dy) <= 3) return null;
    // Inside a bed that isn't a rectangle (a delta's), every corner is asked: they are all convex.
    const inBed = (x, y) => {
      if (dst.pts.length <= 4) return true;
      let sign = 0;
      return dst.pts.every((p, i) => {
        const q = dst.pts[(i + 1) % dst.pts.length], c = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
        if (Math.abs(c) < 1e-3) return true;
        if (!sign) sign = Math.sign(c);
        return Math.sign(c) === sign;
      });
    };
    const E = 0.01;
    const fitsAt = ([x0, y0, x1, y1], [dx, dy]) => x0 + dx >= dst.x0 - E && y0 + dy >= dst.y0 - E && x1 + dx <= dst.x1 + E && y1 + dy <= dst.y1 + E
      && !(o.excluded || []).some((e) => reachesInto(e, [x0 + dx + E, y0 + dy + E, x1 + dx - E, y1 + dy - E]))
      && [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].every(([x, y]) => inBed(x + dx, y + dy));
    // The whole old bed lies in the new one: whatever stood on it does too, so nothing needs measuring.
    // So does a shorter shift the same way, down to none, when it fits there without any.
    const bedBox = [src.x0, src.y0, src.x1, src.y1];
    const all = fitsAt(bedBox, [dx, dy]);

    // A place per plate, the first for a plate that has none, as the slicers read them; 15,220 when the
    // file names no place at all (their default). One that wasn't on the old bed is no place to keep.
    const cfg = o.cfg, n = o.boxes.length;
    const list = (v, d) => { const a = [].concat(v == null || v === '' ? d : v).map(Number); return Array.from({ length: n }, (_, i) => (isFinite(a[i]) ? a[i] : a[0])); };
    const tx = list(cfg.wipe_tower_x, 15), ty = list(cfg.wipe_tower_y, 220);
    const named = cfg.wipe_tower_x != null && cfg.wipe_tower_y != null;
    const t = towerSize(cfg, o.bambu);
    const prints = printsTower(cfg);
    const towerBox = (x, y) => towerBoxAt(cfg, t, x, y);
    const wasOn = (x, y) => x >= src.x0 && y >= src.y0 && x <= src.x1 && y <= src.y1;
    // A brim the maker asked for stands out all round; the slicer's own choice ("auto") can't be known here.
    const brim = /^outer/.test(String(cfg.brim_type || '')) ? Math.max(0, numberOf(cfg.brim_width, 0)) : 0;

    // How far a plate goes: to the middle, or as far that way as its printed tower stays on the bed. A
    // P1S tower at y 221 just fits a U1 and at 229 prints past its edge; the plate stops with it, so
    // the layout stays whole. A tower that hangs over anyway is not helped by moving: that way none.
    const short = (k) => {
      if (!prints || !wasOn(tx[k], ty[k])) return [dx, dy];
      const b = towerBox(tx[k], ty[k]);
      return [[dx, dst.x0 - b[0], dst.x1 - b[2]], [dy, dst.y0 - b[1], dst.y1 - b[3]]].map(([d, lo, hi]) => {
        const to = Math.min(Math.max(d, lo), hi); // back from the middle, just enough
        return lo > hi || to * d < 0 ? 0 : r3(Math.abs(to) > Math.abs(d) ? d : to);
      });
    };
    const shifts = o.boxes.map((b, k) => short(k));
    const why = o.boxes.map((b, k) => {
      if (all && fitsAt(bedBox, shifts[k])) return '';
      if (!b) return 'unread';
      if (b.length && !fitsAt([b[0] - brim, b[1] - brim, b[2] + brim, b[3] + brim], shifts[k])) return 'object';
      // On a bigger bed a tower that hangs over did so where it stood: no reason to leave the plate there.
      return b.length && !all && prints && wasOn(tx[k], ty[k]) && !fitsAt(towerBox(tx[k], ty[k]), shifts[k]) ? 'tower' : '';
    });
    // THE PLATES' ROOMS. On a smaller bed the plates stand closer together, so a plate that keeps its place
    // can reach into the next one's: 270 to 180, a part at 205..265 lay across a plate that begins at 216.
    // A plate's room is its bed and half the gap round it, and at the edge of the grid all there is
    // outside. Rooms never meet, so parts that keep to theirs don't either. One that doesn't is laid out
    // to the right of everything.
    const cols = plateColumns(Math.max(n, 1)), rows = Math.ceil(n / cols), [W, D] = size(dst).map((v) => Math.trunc(v));
    const origin = (k) => [(k % cols) * 1.2 * W, -Math.floor(k / cols) * 1.2 * D];
    const wide = o.boxes.map((b) => (b && b.length ? [b[0] - brim, b[1] - brim, b[2] + brim, b[3] + brim] : null));
    const keepsRoom = (b, k) => {
      const c = k % cols, r = Math.floor(k / cols);
      return (c === 0 || b[0] >= dst.x0 - 0.1 * W) && (c === cols - 1 || b[2] <= dst.x1 + 0.1 * W)
        && (r === rows - 1 || b[1] >= dst.y0 - 0.1 * D) && (r === 0 || b[3] <= dst.y1 + 0.1 * D);
    };
    // One that couldn't be measured may reach over too, and nobody can say: then no plate moves at all.
    if (n > 1 && why.some((w, k) => w === 'unread' && !keepsRoom(bedBox, k))) why.forEach((w, k) => { if (o.boxes[k] == null || o.boxes[k].length) why[k] = w || 'unread'; });
    else if (n > 1) why.forEach((w, k) => { if (w && wide[k] && !keepsRoom(wide[k], k)) why[k] = 'beside'; });
    const moved = why.map((w, k) => !w && !!(shifts[k][0] || shifts[k][1]));
    shifts.forEach((v, k) => { if (!moved[k]) shifts[k] = [0, 0]; });
    let right = dst.x1 + (cols - 1) * 1.2 * W;
    wide.forEach((b, k) => { if (b && why[k] !== 'beside') right = Math.max(right, origin(k)[0] + shifts[k][0] + b[2]); });
    wide.forEach((b, k) => {
      if (why[k] !== 'beside') return;
      const [ox, oy] = origin(k);
      shifts[k] = [r3(right + 0.2 * W - ox - b[0]), r3(dst.y0 - oy - b[1])];
      right += 0.2 * W + b[2] - b[0];
    });
    const lying = o.parked || [];
    const parked = lying.length ? [r3(right + 0.2 * W - Math.min(...lying.map((b) => b[0]))), r3(dst.y0 - Math.min(...lying.map((b) => b[1])))] : null;
    // A tower that isn't printed never holds a plate back, and isn't carried off the bed with it either.
    const goes = (k) => moved[k] && wasOn(tx[k], ty[k]) && (named || prints) && (prints || fitsAt(towerBox(tx[k], ty[k]), shifts[k]));
    const tower = moved.some((_, k) => goes(k))
      ? { x: tx.map((v, k) => (goes(k) ? r3(v + shifts[k][0]) : v)), y: ty.map((v, k) => (goes(k) ? r3(v + shifts[k][1]) : v)) } : null;
    return { shift: [dx, dy], shifts, moved, why, tower, parked };
  }

  /**
   * The prime tower back onto a SMALLER bed, on every plate. Its place is kept from the source, and
   * no slicer refuses one that hangs over the edge: an H2D project's tower at X 215, 60 mm wide,
   * printed to X 278 on a U1 whose bed ends at 270.5 (Dec 22 2026). Moved only as far as it takes.
   * One that then meets an object is refused by the slicer ("gcode path conflicts").
   * No further: a tower moved for nothing can land on an object. For the plates planCentring leaves.
   * `srcArea`: the source's own printable_area. `bambu`: as in towerSize.
   */
  function fitPrimeTower(obj, srcArea, bambu) {
    const src = bedFromPrintableArea(srcArea), dst = bedFromPrintableArea(obj.printable_area);
    if (!src || !dst) return false;
    const pts = obj.printable_area.map((s) => String(s).split('x').map(Number));
    const { width, depth, edge } = towerSize(obj, bambu);
    let moved = false;
    for (const [key, axis, size] of [['wipe_tower_x', 0, width], ['wipe_tower_y', 1, depth]]) {
      if (obj[key] == null || !(axis ? dst.y < src.y : dst.x < src.x)) continue;
      const lo = Math.min(...pts.map((q) => q[axis])) + edge, hi = Math.max(...pts.map((q) => q[axis])) - size - edge;
      const at = (v) => {
        const n = parseFloat(v);
        if (!isFinite(n) || n <= hi) return v;
        moved = true;
        return String(Math.round(Math.max(lo, hi) * 1000) / 1000);
      };
      obj[key] = Array.isArray(obj[key]) ? obj[key].map(at) : at(obj[key]);
    }
    return moved;
  }

  /**
   * Put a converted project's plates on the new bed (planCentring), and write it: the build items, the
   * towers, and the first-layer boxes in Metadata/plate_N.json. Heights, paint, pauses, modifiers and
   * the assembly view are positions IN an object or of their own, and are not touched.
   *
   * THE GRID. Orca and Bambu Studio lay plate k (0-based, plater_id − 1) at (col × w × 1.2,
   * −row × d × 1.2), in cols = compute_colum_count(plates) columns, where w and d are the printable
   * area's own width and depth in whole mm (PartPlate.cpp compute_shape_position, plate_stride_x;
   * Plater.cpp set_bed_shape → reset_size(int, int)): 270 on a U1, not its far edge at 270.5. An item's
   * place ON its plate is its position minus that origin, so it moves by its plate's origin AND the
   * shift; wipe_tower_x/y are plate-relative and take the shift alone (bedready.io #146: a guessed gap
   * put plate 4's parts into its tower). Items are matched per object INSTANCE: object_id +
   * instance_id = the n-th <item> of that object. An item on no plate's list goes with the plate it stands on;
   * one that stands on none is parked, and stays off every bed: moved with a plate it landed on a bigger
   * one and could be printed.
   *
   * THE ONE MEMBER A HOST MAY NOT HAND OVER. The root `.model` is the mesh, up to four hundred
   * megabytes, and the native Mac passes a member over four megabytes by NAME. So the layout can
   * arrive on its own: `root.build` is the `<build>…</build>` block, lifted out by the host; given the
   * block we return the block, and the host splices it back. When the new bed is smaller the objects
   * must be measured too: such a host may give `root.boxes`, one [x0, y0, x1, y1] in mm per <item>, in
   * order, as placed in the file, null for one it can't measure, and `root.unit`, the <model> tag's own
   * word (none = millimetre). Without the boxes the plate stays, and that is said.
   *
   * Changes `out` in place. `srcCfg`: the project's settings as they came.
   */
  function centrePlates(out, target, srcCfg, report) {
    const at = out.findIndex((m) => /project_settings\.config$/i.test(m.name) && m.data != null);
    const cfg = at >= 0 ? tryJson(out[at].data.toString('utf8')) : null;
    if (!cfg || !srcCfg) return;
    const bambu = target.flavour === 'bambu';
    const before = JSON.stringify([cfg.wipe_tower_x, cfg.wipe_tower_y]);
    const done = () => {
      fitPrimeTower(cfg, srcCfg.printable_area, bambu);
      if (JSON.stringify([cfg.wipe_tower_x, cfg.wipe_tower_y]) === before) return;
      out[at] = { name: out[at].name, data: JSON.stringify(cfg, null, 4) };
      report.fieldsChanged.push('wipe_tower_x');
    };
    const src = areaBox(srcCfg.printable_area), dst = areaBox(cfg.printable_area);
    if (!src || !dst || !planCentring({ cfg, from: srcCfg.printable_area, boxes: [] })) return done();

    const ri = out.findIndex((m) => /3D\/3dmodel\.model$/i.test(m.name));
    if (ri < 0) return done();
    const root = out[ri];
    const whole = root.data == null ? null : root.data.toString('utf8');
    const rootTxt = whole != null ? whole : (root.build == null ? null : String(root.build));
    if (rootTxt == null) {
      // Not a crash and not silence: the file converts, and the shop is told
      // the plates were left where the source slicer put them.
      report.warnings.push('Multi-plate layout was left as it was — this app could not read the file\'s object layout, so plates may sit off-centre on a different bed size. Open the converted file in your slicer and re-arrange the plates.');
      return done();
    }
    const buildBlock = (rootTxt.match(/<build[\s\S]*?<\/build>/) || [])[0];
    if (!buildBlock) return done();

    const msc = out.find((m) => /model_settings\.config$/i.test(m.name) && m.data != null);
    const plates = [];
    for (const [block] of (msc ? msc.data.toString('utf8') : '').matchAll(/<plate>[\s\S]*?<\/plate>/g)) {
      const idM = /key="plater_id"\s+value="(\d+)"/.exec(block);
      if (!idM) continue;
      const inst = [];
      for (const m of block.matchAll(/<model_instance>([\s\S]*?)<\/model_instance>/g)) {
        const o = /key="object_id"\s+value="(\d+)"/.exec(m[1]);
        const n = /key="instance_id"\s+value="(\d+)"/.exec(m[1]);
        if (o) inst.push(`${o[1]}#${n ? n[1] : '0'}`);
      }
      plates.push({ k: Math.max(0, parseInt(idM[1], 10) - 1), inst });
    }
    // One plate is the first, whatever number it carries: the slicer numbers it 1.
    if (plates.length < 2) plates.splice(0, plates.length, { k: 0, inst: plates.length ? plates[0].inst : [] });
    const count = Math.max(plates.length, ...plates.map((p) => p.k + 1)), cols = plateColumns(count);
    const cell = (b, k) => [(k % cols) * 1.2 * Math.trunc(b.x1 - b.x0), -Math.floor(k / cols) * 1.2 * Math.trunc(b.y1 - b.y0)];
    const plateOfItem = new Map();
    for (const p of plates) for (const key of p.inst) plateOfItem.set(key, p.k);

    // Every item: its plate, and what it takes on it. The transform is in the file's own unit.
    const word = whole == null ? root.unit : (/<model\b[^>]*\bunit="([^"]+)"/i.exec(whole) || [])[1];
    const unit = UNIT_MM[String(word || 'millimeter').toLowerCase()];
    const say = (code, left) => {
      if (!left.length) return;
      const note = profiles.fileNotice(`${code}:${left.join(', ')}`);
      report.notices.push(note);
      report.warnings.push(note.text);
    };
    if (!unit) { say('layout_unread', plates.map((p) => p.k + 1)); return done(); }
    const seen = new Map();
    const items = (buildBlock.match(/<item\b[^>]*>/g) || []).map((it) => {
      const id = (/\bobjectid="([^"]+)"/.exec(it) || [])[1], nth = seen.get(id) || 0;
      seen.set(id, nth + 1);
      const v = ((/\btransform="([^"]+)"/.exec(it) || [])[1] || '').trim().split(/\s+/).map(Number);
      let k = plateOfItem.get(`${id}#${nth}`);
      if (k == null) {
        const c = Math.floor(((v[9] || 0) * unit) / (1.2 * (src.x1 - src.x0))), r = Math.floor((src.y1 - (v[10] || 0) * unit) / (1.2 * (src.y1 - src.y0)));
        k = Math.min(count - 1, Math.max(0, Math.min(cols - 1, c)) + cols * Math.max(0, r));
      }
      return { k, off: /\bprintable="0"/.test(it), listed: plateOfItem.has(`${id}#${nth}`), at: [(v[9] || 0) * unit, (v[10] || 0) * unit] };
    });
    let sizes = null; // measured only when planCentring has to know
    const measure = () => {
      if (sizes) return;
      const mesh = out.filter((m) => /\.model$/i.test(m.name));
      sizes = Array.isArray(root.boxes) ? root.boxes : (mesh.every((m) => m.data != null) ? measureMesh(out, true) : null) || [];
    };
    const onABed = (b) => Array.from({ length: count }, (_, k) => cell(src, k))
      .some(([ox, oy]) => b[0] <= src.x1 + ox && b[2] >= src.x0 + ox && b[1] <= src.y1 + oy && b[3] >= src.y0 + oy);
    // Parked: not on any old bed, whatever a plate's list says; the slicers go by where a part lies. A
    // listed one is only measured when its origin is off, and trusted when it can't be. Not measured and
    // on no list: its origin, and a bed's size round it.
    const parked = [];
    items.forEach((it, i) => {
      const [x, y] = it.at;
      if (it.listed && onABed([x, y, x, y])) return;
      measure();
      const known = Array.isArray(sizes[i]), b = known ? sizes[i] : [x, y, x, y];
      if ((it.listed && !known) || onABed(b)) return;
      it.parked = true;
      it.guessed = !known;
      const w = src.x1 - src.x0, d = src.y1 - src.y0;
      parked.push(known ? b : [x - w, y - d, x + w, y + d]);
    });
    const boxOf = (k) => {
      const mine = items.map((it, i) => (it.k === k && !it.off && !it.parked ? i : -1)).filter((i) => i >= 0);
      if (!mine.length) return [];
      measure();
      if (mine.some((i) => !Array.isArray(sizes[i]))) return null;
      const [ox, oy] = cell(src, k);
      return [Math.min(...mine.map((i) => sizes[i][0])) - ox, Math.min(...mine.map((i) => sizes[i][1])) - oy,
        Math.max(...mine.map((i) => sizes[i][2])) - ox, Math.max(...mine.map((i) => sizes[i][3])) - oy];
    };
    // The new printer's own excluded area when the installed slicer's preset brought one, else the table.
    const own = JSON.stringify(cfg.bed_exclude_area) !== JSON.stringify(srcCfg.bed_exclude_area) && [].concat(cfg.bed_exclude_area || []).length;
    const excluded = [];
    if (own) excluded.push(...excludedAreas(cfg.bed_exclude_area));
    else excluded.push(...excludedAreas(target.bedExclude));

    const ask = (boxes) => planCentring({ cfg, from: srcCfg.printable_area, excluded, bambu, boxes, parked });
    let plan = ask(Array.from({ length: count }, () => null));
    if (plan.why.some(Boolean)) plan = ask(Array.from({ length: count }, (_, k) => boxOf(k)));

    const r6 = (x) => String(Math.round(x * 1e6) / 1e6);
    let nth = 0, changed = 0;
    const newBuild = buildBlock.replace(/<item\b[^>]*>/g, (it) => {
      const { k, parked: aside } = items[nth++], a = cell(src, k), b = cell(dst, k);
      const d = [0, 1].map((i) => (aside ? plan.parked[i] : b[i] - a[i] + plan.shifts[k][i]) / unit);
      if (!d[0] && !d[1]) return it;
      const put = (v) => { v[9] = r6(parseFloat(v[9]) + d[0]); v[10] = r6(parseFloat(v[10]) + d[1]); changed++; return v.join(' '); };
      // An item without a transform stands at the origin.
      if (!/\btransform="/.test(it)) return it.replace(/\s*\/?>$/, (end) => ` transform="${put('1 0 0 0 1 0 0 0 1 0 0 0'.split(' '))}"${end}`);
      return it.replace(/(\btransform=")([^"]+)(")/, (m, open, t, close) => {
        const v = t.trim().split(/\s+/);
        return v.length < 12 ? m : open + put(v) + close;
      });
    });
    if (changed) {
      out[ri] = whole != null ? { name: root.name, data: whole.replace(buildBlock, () => newBuild) } : { name: root.name, buildBlock: newBuild };
      report.platesRetiled = changed;
      report.fieldsChanged.push('plate_layout');
    }
    if (plan.tower) {
      // One place for all plates stays one, unless they now differ.
      for (const [key, v] of [['wipe_tower_x', plan.tower.x], ['wipe_tower_y', plan.tower.y]]) {
        const had = cfg[key], one = v.every((x) => x === v[0]) && !(Array.isArray(had) && had.length > 1);
        cfg[key] = one ? (Array.isArray(had) || had == null ? [String(v[0])] : String(v[0])) : v.map(String);
      }
    }
    done();
    for (let i = 0; i < out.length; i++) {
      const p = /(?:^|\/)Metadata\/plate_(\d+)\.json$/i.exec(out[i].name), k = p && (count > 1 ? p[1] - 1 : 0);
      const j = p && (plan.moved[k] || plan.why[k] === 'beside') && out[i].data != null ? tryJson(out[i].data.toString('utf8')) : null;
      if (!j) continue;
      const by = (b) => (Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) ? b.map((v, n) => v + plan.shifts[k][n % 2]) : b);
      if (j.bbox_all) j.bbox_all = by(j.bbox_all);
      if (Array.isArray(j.bbox_objects)) for (const b of j.bbox_objects) if (b && b.bbox) b.bbox = by(b.bbox);
      out[i] = { name: out[i].name, data: JSON.stringify(j) };
    }
    const used = (k) => items.some((it) => it.k === k && !it.parked);
    // A tower the file itself put beside the bed, still beside it on the new one.
    const size = towerSize(cfg, bambu), place = (key, k) => { const a = [].concat(cfg[key]).map(Number); return isFinite(a[k]) ? a[k] : a[0]; };
    const beside = !printsTower(cfg) || cfg.wipe_tower_x == null || cfg.wipe_tower_y == null ? [] : plan.moved.map((_, k) => {
      // With the generous estimate: two real 4-colour towers at y 220 ended at 260 and at 278 on a bed
      // that ends at 271, and nothing in the file tells them apart.
      const b = towerBoxAt(cfg, size, place('wipe_tower_x', k), place('wipe_tower_y', k));
      return used(k) && !plan.why[k] && (b[0] < dst.x0 || b[1] < dst.y0 || b[2] > dst.x1 || b[3] > dst.y1) ? k + 1 : 0;
    }).filter(Boolean);
    report.centred = { shift: plan.shift, plates: plan.moved.map((m, k) => (m && used(k) ? k + 1 : 0)).filter(Boolean) };
    // A plate that stopped short of the middle, for its tower.
    if (plan.shifts.some((v, k) => plan.moved[k] && String(v) !== String(plan.shift))) report.centred.shifts = plan.shifts;
    const stayed = (...codes) => plan.why.map((w, k) => (codes.includes(w) && used(k) ? k + 1 : 0)).filter(Boolean);
    say('layout_kept', stayed('object', 'tower'));
    say('layout_beside', stayed('beside'));
    // A part put aside without being measured may have stood on a plate: that one is named too.
    say('layout_unread', [...new Set([...stayed('unread'), ...items.filter((it) => it.guessed).map((it) => it.k + 1)])].sort((a, b) => a - b));
    say('tower_beside', beside);
  }

  /**
   * Tally per-filament (1-based paint state) usage across the model. Sources it from the shared mesh
   * reader (lib/mf-mesh.js), which resolves EVERY face's state — per-triangle paint_color, per-<part>
   * object colouring (idToExtr), and the base extruder — so an OBJECT-ENCODED multicolour file (coloured
   * per part, with zero paint_color in the mesh) tallies its colours correctly. A raw paint_color scan
   * (the previous implementation, kept as the fallback) reports zero usage for those files, which silently
   * breaks Full-Spectrum head selection. The mesh reader samples very large models to a preview budget,
   * but usage is a RELATIVE weight (most-used → physical head), so a representative sample is sufficient.
   */
  /*
   * USAGE IS PAINTED AREA, NOT A TRIANGLE COUNT (Dev Hub, Nov 30; the user's lightbox). A colour's
   * share of the model is the area of the faces printed in it. Counting triangles inverted it for
   * the shapes where it matters most: the lightbox's black body is 716 big triangles and
   * 143,302 mm2, the dark-brown face 41,484 small ones and 47,833 mm2, so "merge the least used"
   * merged the BODY into the face and let light through it. `usage.measure` says how it was
   * measured: 'area' from the mesh, 'triangles' from the raw paint_color scan (no geometry, so the
   * area is not knowable), the caller tells the shop when a merge could not use the area.
   */
  function tallyPaintUsage(members, n) {
    const usage = new Array(n).fill(0);
    if (mfMesh && mfMesh.extractMeshFromMembers) {
      try {
        const mesh = mfMesh.extractMeshFromMembers(members);
        const fs = mesh && mesh.faceState;
        const P = mesh && mesh.positions;
        if (fs && fs.length) {
          const hasGeometry = P && P.length >= fs.length * 9;
          for (let i = 0; i < fs.length; i++) {
            const s = fs[i];
            if (!(s >= 1 && s <= n)) continue;
            if (!hasGeometry) { usage[s - 1] += 1; continue; }
            const o = i * 9;
            const ax = P[o + 3] - P[o], ay = P[o + 4] - P[o + 1], az = P[o + 5] - P[o + 2];
            const bx = P[o + 6] - P[o], by = P[o + 7] - P[o + 1], bz = P[o + 8] - P[o + 2];
            const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
            const a = 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
            if (Number.isFinite(a)) usage[s - 1] += a;
          }
          // A file coloured per PART (no paint anywhere) is measured by VOLUME, as BedReady measures
          // it (#156). Each face's signed tetrahedron goes to the colour that face prints in: summed
          // over a closed part that is the part's volume, whatever the origin, so an object of many
          // parts in several colours (the lightbox picture: 237 parts on 1-4) splits correctly. A
          // painted file stays on area: paint covers surfaces, not volumes.
          const painted = members.some((m) => /\.model$/i.test(m.name) && m.data != null && /(?:paint_color|mmu_segmentation)="/.test(m.data.toString('utf8')));
          // Not on a SAMPLED mesh (over 4M triangles the reader keeps every k-th face): a sample of a
          // closed surface is not closed, so its signed volume means nothing. Area scales with the sample.
          if (hasGeometry && !painted && !mesh.sampled) {
            const vol = new Array(n).fill(0);
            for (let i = 0; i < fs.length; i++) {
              const s = fs[i];
              if (!(s >= 1 && s <= n)) continue;
              const o = i * 9;
              const v = (P[o] * (P[o + 4] * P[o + 8] - P[o + 5] * P[o + 7]) - P[o + 1] * (P[o + 3] * P[o + 8] - P[o + 5] * P[o + 6]) + P[o + 2] * (P[o + 3] * P[o + 7] - P[o + 4] * P[o + 6])) / 6;
              if (Number.isFinite(v)) vol[s - 1] += v;
            }
            for (let k = 0; k < n; k++) vol[k] = Math.abs(vol[k]);
            if (vol.some((x) => x > 0)) { vol.measure = 'volume'; return vol; }
          }
          // Only trust the mesh tally if it actually saw painted/assigned faces; otherwise fall through.
          if (usage.some((u) => u > 0)) { usage.measure = hasGeometry ? 'area' : 'triangles'; return usage; }
        }
      } catch (_) { /* fall back to the raw scan below */ }
    }
    // Fallback: raw paint_color scan (per-triangle codes only).
    if (mfMesh && mfMesh.dominantState) {
      for (const m of members) {
        if (!/\.model$/i.test(m.name) || m.data == null) continue;
        const text = m.data.toString('utf8');
        const re = /paint_color="([0-9A-Fa-f]+)"/g; let mm;
        while ((mm = re.exec(text))) { const s = mfMesh.dominantState(mm[1]); if (s >= 1 && s <= n) usage[s - 1] += 1; }
      }
    }
    usage.measure = usage.some((u) => u > 0) ? 'triangles' : 'none';
    return usage;
  }

  /**
   * Full Spectrum planning: keep 4 filaments physical, reproduce the rest as dithered mixes.
   * Only viable for a Snapmaker-Orca target (mixed_filament_definitions is Orca's feature) when the
   * source carries a palette and more colours than the target's 4 slots. Returns a plan or null.
   */
  function planFS(members, filaments, target, opts) {
    if (!opts || !opts.fullSpectrum) return null;
    if (!fullSpectrum || !fullSpectrum.planFullSpectrum) return null;
    // Mixed-filament dithering is a specific hardware feature (Snapmaker U1), NOT every Orca-flavour
    // printer — single-extruder Orca-family machines (Sovol/QIDI/Creality/…) cannot mix.
    if (!target.supportsMixedFilament) return null;
    if (!(target.maxColors >= 2) || filaments.length <= target.maxColors) return null;
    const colors = filaments.map((f) => f.color).filter(Boolean);
    if (colors.length !== filaments.length) return null;     // need every colour known to mix safely
    const usage = tallyPaintUsage(members, colors.length);
    const physical = Array.isArray(opts.fsPhysical) && opts.fsPhysical.length === target.maxColors ? opts.fsPhysical : undefined;
    const physicalHex = Array.isArray(opts.fsPhysicalHex) ? opts.fsPhysicalHex : undefined;
    return fullSpectrum.planFullSpectrum(colors, usage, { physical, physicalHex, maxPhysical: target.maxColors });
  }

  /** Rewrite paint_color / mmu_segmentation codes in a .model member through a colour plan (FS or band-swap). */
  function remapModelPaint(text, plan) {
    return text.replace(/(paint_color|mmu_segmentation)="([0-9A-Fa-f]+)"/g,
      (_m, attr, code) => `${attr}="${fullSpectrum.remapPaintCode(code, plan.stateMap)}"`);
  }

  /** The layers a project prints with (mm): its own height, the first one, and `span`, see ownLayerHeights. */
  function printedLayers(members) {
    const c = tryJson(memberText(members, /project_settings\.config$/i) || '') || {};
    const mm = (k) => { const v = parseFloat([].concat(c[k])[0]); return v > 0 ? v : undefined; };
    const meta = extractMeta(members);
    return {
      layerHeight: mm('layer_height') || (meta && meta.layerHeight) || undefined, firstLayer: mm('initial_layer_print_height'),
      span: swapPauses.ownLayerHeights(members.map((m) => ({ name: m.name, text: m.data != null ? m.data.toString('utf8') : null }))),
    };
  }

  /**
   * Band-swap planning (alternative to Full Spectrum): when a painted file is cleanly VERTICALLY
   * colour-banded, keep EVERY colour exactly by mapping each onto one of the target's physical heads and
   * inserting an M600 pause for each colour beyond the head count — no mixing, no dropped colours. Only for
   * a swap-capable target (Snapmaker U1) when `opts.bandSwap` is set and the model is banded with >1 band.
   * Mirrors the web reference (convert.ts band-swap branch). Returns a plan or null.
   */
  function planBandSwap(members, filaments, target, opts) {
    if (!opts || !opts.bandSwap) return null;
    if (!colorBands || !swapPauses || !mfMesh || !mfMesh.extractMeshFromMembers) return null;
    if (!target.supportsMixedFilament) return null; // swap-capable head layout (U1)
    const pal = filaments.map((f) => f.color).filter(Boolean);
    if (pal.length !== filaments.length) return null; // need every colour known to map safely
    let mesh;
    try { mesh = mfMesh.extractMeshFromMembers(members); } catch (_) { return null; }
    if (!mesh || !mesh.faceState || !mesh.faceState.length) return null;
    const baseState = mesh.baseState >= 1 ? mesh.baseState : 1;
    // Per plate, not per file: plates all stand at z=0, and slicing them together either hides a
    // real banding or — worse — returns one plate's swap heights for all of them, which this then
    // writes into the output as pauses. See lib/color-bands.js detectColorBandsForMesh.
    const bp = colorBands.detectColorBandsForMesh(mesh, baseState);
    if (!bp.banded || bp.bands.length <= 1) return null;
    const { layerHeight, firstLayer, span } = printedLayers(members);
    const pauseGcode = opts.pauseGcode || 'M600';
    const planFor = (l) => swapPauses.buildBandSwapPlan(bp.bands, pal, pauseGcode, l.layerHeight, baseState, undefined, { firstLayer: l.firstLayer, span: l.span, strays: bp.strays });
    const swap = planFor({ layerHeight, firstLayer, span });
    const headOf = swap.headOf; // Map(state → 0-based head)
    const blocked = ownFilamentClash(members, headOf, swap.instructions) ? 'band_own_filament' : swapHeightsMoved(members, swap.instructions);
    if (blocked) return { blocked };
    const heads = Math.min(target.maxColors && target.maxColors >= 1 ? target.maxColors : 4, 4);
    const baseHead = (headOf.has(baseState) ? headOf.get(baseState) : 0) + 1; // unpainted faces print here
    const stateMap = (s) => (s === 0 ? baseHead : (headOf.has(s) ? headOf.get(s) + 1 : 1));
    const firstOnHead = (h) => { for (const [st, hd] of headOf) if (hd === h) return st; return 1; };
    const headSrcIdx = [], headColors = [];
    for (let h = 0; h < heads; h++) { const st = firstOnHead(h); headSrcIdx.push(st - 1); headColors.push(normHex(pal[st - 1]) || '#FFFFFF'); }
    // config extruder refs (1-based source slot) → head (0-based); parallels fsPlan.map.
    const map = pal.map((_, i) => (headOf.has(i + 1) ? headOf.get(i + 1) : 0));
    return { stateMap, map, headColors, headSrcIdx, heads, baseHead, bands: bp.bands, instructions: swap.instructions, layerHeight,
      // The pauses for the layers the converted file prints with: another nozzle or preset changes them.
      pausesFor: planFor };
  }

  /**
   * Whether supports, walls or infill printed with a filament of their own would come out in the wrong
   * colour under a band-swap plan: that filament's head gets another spool partway, or no band prints with
   * it, so it has no head at all. A head that keeps its spool is fine.
   *
   * Sliced by Bed Ready, Dec 24 2026 (Snapmaker Orca and OrcaSlicer, painted parts): support keeps its head
   * to the top. The project's own wall and infill filaments give way to the paint, an object's don't always
   * (Snapmaker Orca printed one band's infill with the object's), so only the object's count.
   *
   * Supports also print with the switch off: `enforce_support_layers` above 0 prints that many layers of
   * them, `raft_layers` above 0 a raft in the support filament (both slicers, project or object). Painted
   * enforcers alone print none. For each key the object's own value replaces the project's, 0 included.
   */
  function ownFilamentClash(members, headOf, instructions) {
    const swapped = new Set(instructions.map((i) => i.toolhead - 1));
    // Its head has to start with it, not only be the one it is sent to.
    const starts = new Map();
    for (const [slot, head] of headOf) if (!starts.has(head)) starts.set(head, slot);
    const bad = (v) => { const n = parseInt(v, 10); return n > 0 && (!headOf.has(n) || starts.get(headOf.get(n)) !== n || swapped.has(headOf.get(n))); };
    const SUPPORT = ['support_filament', 'support_interface_filament'];
    const PART = FILAMENT_INDEX_JSON.filter((k) => !SUPPORT.includes(k) && k !== 'wipe_tower_filament');
    const proj = tryJson(memberText(members, /project_settings\.config$/i)) || {};
    const one = (k) => { const v = proj[k]; return Array.isArray(v) ? v[0] : v; };
    const isOn = (v) => String(v) === '1' || v === true;
    /** Would supports print in a wrong colour, reading each setting with `get`? */
    const supportsBad = (get) => (isOn(get('enable_support')) || parseInt(get('enforce_support_layers'), 10) > 0 || parseInt(get('raft_layers'), 10) > 0)
      && SUPPORT.some((k) => bad(get(k)));
    const meta = (xml) => new Map([...xml.matchAll(/<metadata\b[^>]*>/g)].map(([tag]) => [
      (/\bkey="([^"]*)"/.exec(tag) || [])[1], (/\bvalue="([^"]*)"/.exec(tag) || [])[1]]));
    const settings = memberText(members, /model_settings\.config$/i) || '';
    // An object the settings don't name prints by the project's.
    const blocks = [...settings.matchAll(/<object\b[\s\S]*?<\/object>/g)].map(([b]) => b);
    const named = new Set(blocks.map((b) => (/^<object\b[^>]*\bid="([^"]*)"/.exec(b) || [])[1]));
    const built = [...(memberText(members, /(^|\/)3dmodel\.model$/i) || '').matchAll(/<item\b[^>]*\bobjectid="([^"]*)"/g)].map((m) => m[1]);
    if ((!built.length || built.some((id) => !named.has(id))) && supportsBad(one)) return true;
    for (const block of blocks) {
      // The object's own settings, then each part's.
      const own = meta(block.replace(/<part\b[\s\S]*?<\/part>/g, ''));
      if (supportsBad((k) => (own.has(k) ? own.get(k) : one(k)))) return true;
      const parts = [own, ...[...block.matchAll(/<part\b[\s\S]*?<\/part>/g)].map(([p]) => meta(p))];
      if (parts.some((m) => PART.some((k) => bad(m.get(k))))) return true;
    }
    // Settings for a height range of an object count as the object's.
    const ranges = memberText(members, /layer_config_ranges\.xml$/i) || '';
    return [...ranges.matchAll(/<option\b[^>]*\bopt_key="([^"]*)"[^>]*>([^<]*)</g)].some(([, k, v]) => PART.includes(k) && bad(v));
  }
  const BAND_HEIGHTS_UNREAD = 'Khayt can\u2019t read the layer heights in this file, so it can\u2019t place filament swaps by height. Convert it without them.';
  /** Why a band-swap plan is refused, by the code of its sentence. */
  const BAND_BLOCKED = {
    band_own_filament: 'Filament swaps by height aren\u2019t possible for this file: its supports, walls or infill use a filament of their own and would come out in the wrong colour.',
    band_raft: 'With a raft, filament swaps by height would come at the wrong height. Remove the raft in your slicer, save the file and add it again, or convert it without the swaps.',
    band_by_object: 'Slicers leave out filament swaps by height when a plate prints object by object. Set it to print by layer in your slicer, save the file and add it again, or convert it without the swaps.',
  };

  /**
   * Whether swaps by height would come at the wrong moment or not at all: 'band_raft', 'band_by_object' or
   * null. Neither matters without a swap.
   *
   * Sliced by Bed Ready, Dec 24 2026 (Snapmaker Orca and OrcaSlicer): with a raft the pause's height counts
   * from the bed while the colours rise with the object, so it came five layers early. On a plate printed
   * object by object no pause is written at all, with a single object too. The object's own raft and the
   * plate's own order replace the project's.
   */
  function swapHeightsMoved(members, instructions) {
    if (!instructions.length) return null;
    const proj = tryJson(memberText(members, /project_settings\.config$/i)) || {};
    const prusa = memberText(members, CFG_PRUSA) || '';
    const own = (k) => (new RegExp(`^;?\\s*${k}\\s*=\\s*(.*)$`, 'm').exec(prusa) || [])[1];
    const project = (k) => (proj[k] != null ? [].concat(proj[k])[0] : own(k));
    const value = (xml, k) => {
      for (const [tag] of xml.matchAll(/<metadata\b[^>]*>/g)) if ((/\bkey="([^"]*)"/.exec(tag) || [])[1] === k) return (/\bvalue="([^"]*)"/.exec(tag) || [])[1];
      return undefined;
    };
    const settings = memberText(members, /(model_settings|Slic3r_PE_model)\.config$/i) || '';
    const objects = new Map([...settings.matchAll(/<object\b[\s\S]*?<\/object>/g)].map(([b]) => [(/^<object\b[^>]*\bid="([^"]*)"/.exec(b) || [])[1], b]));
    const built = [...(memberText(members, /(^|\/)3dmodel\.model$/i) || '').matchAll(/<item\b[^>]*>/g)].map(([t]) => t).filter((t) => !/\bprintable="0"/.test(t));
    const layers = (id) => { const v = objects.has(id) ? value(objects.get(id).replace(/<part\b[\s\S]*?<\/part>/g, ''), 'raft_layers') : undefined; return parseInt(v !== undefined ? v : project('raft_layers'), 10); };
    const ids = built.length ? built.map((t) => (/\bobjectid="([^"]*)"/.exec(t) || [])[1]) : [...objects.keys(), undefined];
    const byObject = (v) => /object/i.test(String(v));
    const whole = byObject(project('print_sequence')) || own('complete_objects') === '1';
    const plates = [...settings.matchAll(/<plate\b[\s\S]*?<\/plate>/g)].map(([b]) => b);
    const used = plates.filter((b) => /<model_instance\b/.test(b));
    const orders = (used.length ? used : plates.length ? plates : ['']).map((b) => value(b, 'print_sequence'));
    if (orders.some((o) => (/object|layer/i.test(o || '') ? byObject(o) : whole))) return 'band_by_object';
    return ids.some((id) => layers(id) > 0) ? 'band_raft' : null;
  }

  /**
   * Apply a band-swap plan to a project_settings.config object: reduce every per-filament array to the
   * physical heads (reindex to the head's loaded source slot) and stamp the head colours. No mixed-filament
   * keys (that's Full Spectrum) — the M600 custom_gcode member carries the swaps instead.
   */
  function applyBandSwapConfig(obj, plan, srcCount, report) {
    // Per-filament settings by NAME (see reindexFilamentJson): a length test alone once matched
    // printable_area's four corners on a four-filament model and turned the bed into a bow-tie.
    // Filament numbers (support_filament…) follow each colour to its head, like the paint.
    reindexFilamentJson(obj, plan.headSrcIdx, srcCount, plan.map);
    obj.filament_colour = plan.headColors.slice();
    if (report) {
      report.bandSwap = true;
      report.bandSwaps = plan.instructions.length;
      report.fieldsChanged.push('filament_colour', 'custom_gcode_per_layer');
    }
  }

  /**
   * How a merged colour is written in the warning: its everyday name and filament number
   * ("Tan (filament 3)"), or the number alone when the colour sits between two names. Never the
   * hex (Turki, Nov 27; lib/colour-name.js). Read at call time: the Mac bundles colour-name.
   */
  function mergeColourWords(hex, filament) {
    const cn = (typeof require === 'function') ? require('./colour-name') : global.KhaytColourName;
    let name = null;
    try { name = cn && cn.colourName ? cn.colourName(hex, 'en') : null; } catch (_) { name = null; }
    return name ? `${name} (filament ${filament})` : `filament ${filament}`;
  }

  /**
   * The merge plan for "Merge to the nearest {n} slots", or null when it does not apply: not
   * asked for, another colour plan or a manual slot map already owns the colours, the file fits,
   * a colour is unknown, or the file is not the Bambu/Orca JSON dialect this can reindex.
   * Usage comes from the same mesh tally Full Spectrum uses, so the most-painted colours keep
   * their own slot; with no usage at all it falls back to merging the nearest pair.
   */
  function planMerge(members, filaments, target, opts, otherPlan, flavour) {
    if (!opts || !(opts.mergeToSlots || Array.isArray(opts.plateColours)) || otherPlan) return null;
    if (!fullSpectrum || !fullSpectrum.reduceColors) return null;
    if (profiles.configFamily(flavour) !== 'bbl' || profiles.configFamily(target.flavour) !== 'bbl') return null;
    const slots = target.maxColors;
    if (!(slots >= 1) || filaments.length <= slots) return null;
    const colors = filaments.map((f) => f.color);
    if (colors.some((c) => !c)) return null;
    // The palette must be the config's own: a palette read from slice_info or a full-spectrum
    // JSON is a different length from the arrays this would reindex, and merging it would leave
    // the config's colours, temperatures and paint describing different filaments.
    const proj = tryJson(memberText(members, /project_settings\.config$/i));
    if (!proj || !Array.isArray(proj.filament_colour) || proj.filament_colour.length !== colors.length) return null;
    // ── ONE PLATE'S OWN COLOURS (lib/plate-split.js) ────────────────────────────────
    // "Split into plates" hands over the filaments ONE plate of the project prints with
    // (0-based, read off its paint, objects and parts). Those take slots 1..k in the order
    // the project numbers them and every other filament folds into slot 1 — nothing on this
    // plate prints in them, so where they go changes no colour. A plate with more colours of
    // its own than the printer has slots is merged to the nearest ones, among ITS colours
    // only, the way "Merge to the nearest {n} slots" merges a whole file. Either way it is a
    // merge plan, so the config, paint and extruders all move through the path below.
    if (Array.isArray(opts.plateColours)) {
      const used = [...new Set(opts.plateColours.filter((i) => Number.isInteger(i) && i >= 0 && i < colors.length))].sort((a, b) => a - b);
      if (!used.length) return null;
      let groupOf = used.map((_, j) => j), reps = used.slice();
      if (used.length > slots) {
        const usage = tallyPaintUsage(members, colors.length);
        const own = used.map((i) => usage[i]);
        const r = fullSpectrum.reduceColors(used.map((i) => colors[i]), own.some((u) => u > 0) ? own : undefined, undefined, slots);
        groupOf = r.map.map((g) => Math.min(g, slots - 1));
        reps = r.reps.map((j) => used[j]);
      }
      const map = colors.map(() => 0);
      used.forEach((i, j) => { map[i] = groupOf[j]; });
      const pm = explicitSpoolMerge({ map, reps }, colors.length, slots);
      return pm ? { map: pm.map, colors: pm.reps.map((i) => normHex(colors[i])), slotSrc: pm.reps,
        plate: { used: used.slice(), merged: used.length > slots } } : null;
    }
    // ── end ONE PLATE'S OWN COLOURS ──
    // ── SPOOL MATCH (lib/spool-match.js) ─────────────────────────────────────────────
    // "Match to loaded spools" hands over its own groups: each colour onto the loaded spool
    // that looks most like it, and per slot the source whose settings it keeps. The rest of
    // the merge (config, paint, extruders, all-or-nothing) is this same path, unchanged.
    if (opts.spoolMerge) {
      const sm = explicitSpoolMerge(opts.spoolMerge, colors.length, slots);
      return sm ? { map: sm.map, colors: sm.reps.map((i) => normHex(colors[i])), slotSrc: sm.reps, spool: true } : null;
    }
    // ── end SPOOL MATCH ──
    const usage = tallyPaintUsage(members, colors.length);
    const r = fullSpectrum.reduceColors(colors, usage.some((u) => u > 0) ? usage : undefined, undefined, slots);
    // One group per slot; the clamp is belt and braces, as in the reference.
    const map = r.map.map((g) => Math.min(g, slots - 1));
    // Each slot keeps the colour of the source that survived into it — and so its temperatures,
    // fans and material too. (It used to take the lowest-numbered member's settings, which is not
    // the colour it kept whenever a higher-numbered colour survived.)
    const slotSrc = r.reps.slice();
    // What was merged into what, for the shop to see (the convert sheet names it), and how the
    // usage that chose it was measured.
    // `fromFilament`/`intoFilament` are the source's 1-based filament numbers; the hexes are for a
    // swatch, never for the words a shop reads (lib/colour-name.js).
    const merges = colors.map((c, i) => (slotSrc.includes(i) ? null : { from: normHex(c), into: normHex(colors[slotSrc[map[i]]]),
      fromFilament: i + 1, intoFilament: slotSrc[map[i]] + 1 })).filter(Boolean);
    return { map, colors: slotSrc.map((i) => normHex(colors[i])), slotSrc, merges, measure: usage.measure || 'none' };
  }

  // ── SPOOL MATCH (lib/spool-match.js) ─────────────────────────────────────────────────
  /**
   * A spool-match merge, checked rather than trusted: `map` sends each of the n colours to a
   * 0-based slot below the target's slot count, and `reps[s]` names the colour whose settings
   * slot s keeps — one that maps to s, or any colour for a slot nothing maps to (an empty
   * spool between two loaded ones). Anything else is not a merge this can write: null.
   */
  function explicitSpoolMerge(sm, n, slots) {
    const map = sm && sm.map, reps = sm && sm.reps;
    if (!Array.isArray(map) || map.length !== n || !Array.isArray(reps)) return null;
    if (map.some((t) => !Number.isInteger(t) || t < 0 || t >= slots)) return null;
    const k = Math.max(...map) + 1;
    if (reps.length !== k) return null;
    for (let s = 0; s < k; s++) {
      const r = reps[s];
      if (!Number.isInteger(r) || r < 0 || r >= n) return null;
      if (map.includes(s) && map[r] !== s) return null;
    }
    return { map: map.slice(), reps: reps.slice() };
  }
  // ── end SPOOL MATCH ──

  /**
   * Apply a merge plan to project_settings.config: every per-filament array goes from the source
   * count to the slot count (each slot taking its first member's value), and the merged colours
   * are stamped. Per-filament arrays only, for the reason applyBandSwapConfig gives.
   */
  function applyMergeConfig(obj, plan, srcCount, report) {
    reindexFilamentJson(obj, plan.slotSrc, srcCount, plan.map);
    obj.filament_colour = plan.colors.slice();
    if (report) {
      report.colorsMerged = { from: srcCount, to: plan.colors.length };
      if (Array.isArray(plan.merges)) {
        report.colorsMerged.merges = plan.merges.slice();
        report.colorsMerged.measure = plan.measure;
      }
      report.fieldsChanged.push('filament_colour');
    }
  }

  /**
   * Turn a source Bambu/Orca project_settings.config into a Full Spectrum U1 config: keep only the 4
   * physical filaments (reindex every per-filament array to them), stamp the loaded head colours, and
   * add the mixed_filament_definitions + dithering keys that realise the extra colours as mixes.
   */
  function applyFullSpectrumConfig(obj, plan, srcCount, report, opts) {
    opts = opts || {};
    const keep = plan.physical; // 0-based source indices, length = slots
    // Per-filament settings by name, as above, and filament numbers through the physical map:
    // a support or wall filament that Full Spectrum turned into a mix has no filament of its
    // own any more, so it goes to the head that carries most of that mix — and the maker is told.
    const phys = physicalIndexMap(plan);
    const mixedRefs = FILAMENT_INDEX_JSON.filter((k) => [].concat(obj[k]).some((v) => phys.clamped.has(parseInt(v, 10) - 1)));
    reindexFilamentJson(obj, keep, srcCount, phys.map);
    if (mixedRefs.length && report) {
      report.warnings.push(`Full Spectrum mixes a colour that ${mixedRefs.join(', ')} used, so ${mixedRefs.length === 1 ? 'it now uses' : 'they now use'} the head that carries most of that mix. Check those settings in your slicer.`);
    }
    obj.filament_colour = plan.physicalHex.slice();
    obj.mixed_filament_definitions = fullSpectrum.serializeMixedDefs(plan.mixDefs);
    for (const [k, val] of Object.entries(fullSpectrum.MIXED_DITHERING_DEFAULTS)) obj[k] = val;

    // The rest is bedready.io's withMixes (src/lib/convert.ts), learned from real mixed prints.
    //
    // "Subdivide Mix Layer" (dithering_local_z_mode): on by default — the U1 splits each layer
    // into thinner sub-layers inside mixed areas for smoother blends — and off on request, for
    // fewer tool changes and less purge.
    if (opts.fsSubdivide === false) { obj.dithering_local_z_mode = '0'; obj.dithering_local_z_infill = '0'; }
    // A fixed mixed-colour layer height re-slices the painted mixed zones at that height. It is
    // the fixed-step pipeline, which excludes the adaptive one, so Subdivide goes off with it.
    const mlh = Number(opts.fsMixedLayerHeight);
    if (mlh > 0) {
      obj.dithering_z_step_size = String(mlh);
      obj.dithering_step_painted_zones_only = '1';
      obj.dithering_local_z_mode = '0';
      obj.dithering_local_z_infill = '0';
    }
    // Mixed zones lay two filaments down in alternating thin layers, run hotter and fuse supports
    // more readily, so support interfaces get extra clearance. A floor only — a creator's larger
    // gap is kept. (0.35 because a real print still fused at 0.3.)
    if (!(parseFloat(obj.support_top_z_distance) >= 0.35)) obj.support_top_z_distance = '0.35';
    if (!(parseFloat(obj.support_bottom_z_distance) >= 0.25)) obj.support_bottom_z_distance = '0.25';
    // A mix swaps filament every dither step, which is a lot of purge. flush_into_* on dumped it
    // into the model and the supports right beside the painted features — the ooze seen on real
    // mixed prints. Off, the purge goes to the tower.
    obj.flush_into_objects = '0';
    obj.flush_into_infill = '0';
    obj.flush_into_support = '0';
    // ── AND MAKE ORCA KEEP ALL OF IT ──────────────────────────────────────────────────────
    // When print_settings_id names a system preset, Orca rebuilds that preset on import and
    // re-applies ONLY the keys listed in different_settings_to_system — everything else here,
    // the mix definitions included, silently reverted to stock. lib/hueforge-3mf.js already pins
    // its own keys for exactly this reason; this did not. Index 0 is the print-preset list (all of
    // these are print-scoped), the array is filament count + 2 long, and whatever the source had
    // declared there is kept. The per-filament entries are cleared, not carried: the filaments
    // were just reindexed to the physical heads, so the source's positions no longer line up.
    const pins = ['mixed_filament_definitions'].concat(Object.keys(fullSpectrum.MIXED_DITHERING_DEFAULTS),
      ['support_top_z_distance', 'support_bottom_z_distance', 'flush_into_objects', 'flush_into_infill', 'flush_into_support']);
    if (mlh > 0) pins.push('dithering_z_step_size');
    const prev = Array.isArray(obj.different_settings_to_system) ? obj.different_settings_to_system : [];
    const printDiffs = [...new Set(String(prev[0] || '').split(';').filter(Boolean).concat(pins))].sort();
    const dss = new Array(obj.filament_colour.length + 2).fill('');
    dss[0] = printDiffs.join(';');
    obj.different_settings_to_system = dss;
    if (report) {
      report.fullSpectrum = true;
      report.fullSpectrumMixes = plan.mixDefs.length;
      report.fieldsChanged.push('mixed_filament_definitions');
    }
  }

  // Bambu-flavour enum strings that Snapmaker Orca doesn't recognise (it silently "replaces" them and
  // warns on open). Normalise them to Orca's accepted values so the converted file loads clean. Mirrors
  // the web app's U1_VALUE_REMAP; keys hold string→string maps applied to scalars or per-object arrays.
  const ORCA_VALUE_REMAP = {
    ensure_vertical_shell_thickness: { disabled: 'none', enabled: 'ensure_all', partial: 'ensure_all' },
    support_style: { tree_organic: 'default' },
  };

  // Snapmaker Orca 2.4 reads nozzle_volume_type as one flow type per extruder, spelled
  // `standard` / `high_flow`. Bambu Studio 2.x writes `Standard` / `High Flow` (and `Hybrid`,
  // `TPU High Flow` on its own hot ends), which 2.4 "replaces" with nothing and warns about on
  // every open. Checked against Snapmaker Orca 2.4.0's binary and its own saved U1 projects.
  // Every entry becomes `standard`, what a new U1 project has: the source printer's hot end
  // says nothing about the U1's, and `high_flow` would switch the U1 to its high-flow process
  // values. Only for Snapmaker Orca: mainline Orca keeps Bambu's spelling.
  const SNAPMAKER_ORCA_VALUE_REMAP = {
    nozzle_volume_type: { Standard: 'standard', 'High Flow': 'standard', Hybrid: 'standard', 'TPU High Flow': 'standard', high_flow: 'standard' },
  };

  // Bambu Studio 2.x writes values below Orca's ranges: `0` for "the object's own filament"
  // on the per-feature filament keys, and `-1` for "auto" on two others. Orca refuses the
  // whole file's values as invalid ("Invalid values found in the 3mf"); each is set to the
  // value Orca itself writes for the same meaning (PrintConfig.cpp defaults, as a clean
  // Snapmaker Orca 2.4.0 U1 project has them).
  const ORCA_RANGE_FLOOR = {
    wall_filament: { min: 1, to: '1' },
    sparse_infill_filament: { min: 1, to: '1' },
    solid_infill_filament: { min: 1, to: '1' },
    tree_support_wall_count: { min: 0, to: '0' },
    raft_first_layer_expansion: { min: 0, to: '2' },
    // An H2D, H2C or X2D project's own -1 (automatic): Snapmaker Orca's command line stops on it.
    // The U1's own processes have 5.
    prime_tower_brim_width: { min: 0, to: '3', snapmaker: '5' },
  };

  /**
   * Point each filament slot at a real Orca filament preset so the slicer stops flagging the source's
   * foreign preset (e.g. "Bambu PLA Basic @BBL X1C") as customized. Defaults every slot to the universal
   * "Generic <TYPE>" preset (what a clean U1 export uses); `opts.filaments[i]` (from the UI's per-slot
   * Orca-DB picker) overrides a slot with a specific preset name + type. Operates on the resolved
   * per-filament arrays already trimmed to the target's slots.
   */
  function applyOrcaFilaments(obj, opts, report) {
    const types = Array.isArray(obj.filament_type) ? obj.filament_type : null;
    const cols = Array.isArray(obj.filament_colour) ? obj.filament_colour : null;
    const count = (types && types.length) || (cols && cols.length) || 0;
    if (!count) return;
    const picks = Array.isArray(opts.filaments) ? opts.filaments : [];
    const ids = [], newTypes = [];
    for (let i = 0; i < count; i++) {
      const pick = picks[i] && picks[i].name ? picks[i] : null;
      const type = (pick && pick.type) || (types && types[i]) || 'PLA';
      ids.push(pick ? pick.name : `Generic ${type}`);
      newTypes.push(type);
    }
    obj.filament_settings_id = ids;
    obj.filament_type = newTypes;
    if (report) { report.fieldsChanged.push('filament_settings_id'); report.filamentPresets = ids.slice(); }
  }

  // Keys we set explicitly / manage elsewhere — never overwritten by the machine/process overlay.
  const U1_OVERLAY_SKIP = new Set(['printer_settings_id', 'print_settings_id', 'name', 'inherits',
    'printer_model', 'mixed_filament_definitions',
    // Where the project's towers stand is the project's, whatever a preset says (centrePlates moves them).
    'wipe_tower_x', 'wipe_tower_y', 'wipe_tower_rotation_angle']);

  /**
   * Make the converted file's PRINTER + PROCESS settings genuinely native to the target printer by
   * overlaying the resolved machine profile (real start/end/tool-change G-code, flavour, build volume,
   * tool clearances) and a matching process preset (layer height, walls, speeds…) read from the maker's
   * INSTALLED Orca-family slicer. This is what stops the slicer's "please confirm this G-code is safe"
   * prompt — the embedded G-code is then the printer's own, not the source's. Works for any target that
   * names an `orcaMachine` (the built-in U1, or a printer picked from the slicer's catalogue). Filament
   * keys are left to applyOrcaFilaments; Full Spectrum keys are applied afterwards so they win. No-op
   * when the DB is absent or the machine isn't found (falls back to the plain reprofile).
   */
  function applyOrcaNative(obj, opts, target, report) {
    if (!orcaDb) return;
    const machineName = target.orcaMachine;
    if (!machineName) return;
    const machine = orcaDb.machineSettings(machineName);
    if (!machine || !Object.keys(machine).length) return; // slicer not installed → keep plain reprofile
    const procName = (opts && opts.process) || target.process || orcaDb.defaultProcessFor(machineName);
    const proc = procName ? orcaDb.resolvePreset('process', procName) : {};
    const overlay = (settings) => {
      for (const k of Object.keys(settings)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (U1_OVERLAY_SKIP.has(k) || k.indexOf('filament_') === 0) continue;
        // A filament NUMBER names one of this file's filaments (support in filament 6); the
        // preset's default (0) would silently move supports and walls onto another filament.
        if (FILAMENT_INDEX_JSON.includes(k)) continue;
        obj[k] = settings[k];
      }
    };
    overlay(machine);
    overlay(proc);
    obj.printer_settings_id = machineName;
    if (machine.printer_model) obj.printer_model = machine.printer_model;
    if (procName) { obj.print_settings_id = procName; if (report) report.processPreset = procName; }
    if (report) { report.fieldsChanged.push('printer_gcode', 'process_settings'); report.u1Native = true; }
    // What was overlaid, for the nozzle refit: a resolved PROCESS preset brings widths and layer
    // heights already made for the target nozzle; the machine alone brings only its limits. It
    // used to answer "yes" either way, so a machine without a process preset skipped the refit
    // and kept the source nozzle's widths.
    return proc && Object.keys(proc).length ? 'process' : 'machine';
  }

  /** Is the target the Snapmaker U1 (the built-in profile, or a U1 picked from the slicer's catalogue)? */
  function isU1Target(target) {
    return !!target && (target.id === 'snapmaker-u1'
      || /^Snapmaker U1\b/i.test(String(target.orcaMachine || target.printerSettingsId || '')));
  }

  /**
   * THE CONVERTED FILE NAMES ITS NEW PRINTER, ALL THE WAY (ported from bedready.io #137 and #138,
   * Nov 26; Turki's Business Card -> U1, Nov 30). After the re-profile and the installed slicer's
   * overlay, on project_settings:
   *
   *   - print_compatible_printers: the PROCESS preset's list of printers it may run on. A Bambu
   *     source names its own machines (X1C, X1, P1S, X1E), and Snapmaker Orca refuses to slice a
   *     process not compatible with the printer: the 2.4.1 CLI stops with "process not compatible
   *     with printer", exit 239. It names the target's own preset (the printer_settings_id just
   *     written), or is dropped when there is none. upward_compatible_machine: the U1's own (empty
   *     list), else dropped.
   *   - For the U1 with no installed slicer overlaid (`native` false: the Mac's Convert, or a
   *     computer without Snapmaker Orca): Snapmaker Orca 2.4.1's own machine G-code and limits
   *     (lib/u1-identity.js). A Bambu file kept the X1's start G-code.
   *   - For the U1, from a single-nozzle source: the U1's idle heads (ooze_prevention 1, standby
   *     -150, idle 0). The source's 0 / -5 are its slicer's defaults, not a choice: they left three
   *     parked heads hot, and 2.4.1's tool change relies on the preheat. A multi-nozzle source made
   *     a real choice for its idle heads, so it is kept. idle_temperature follows the output's
   *     filament count.
   */
  function applyPrinterIdentity(obj, target, native, sourceNozzles, report) {
    const id = typeof obj.printer_settings_id === 'string' ? obj.printer_settings_id : '';
    if (id) obj.print_compatible_printers = [id];
    else delete obj.print_compatible_printers;
    const u1 = isU1Target(target) && u1Identity && u1Identity.U1_IDENTITY;
    const copy = (v) => JSON.parse(JSON.stringify(v));
    if (u1) obj.upward_compatible_machine = copy(u1.upwardCompatibleMachine);
    else delete obj.upward_compatible_machine;
    if (report) report.fieldsChanged.push('print_compatible_printers');
    if (!u1) return;
    if (!native) {
      for (const k of Object.keys(u1.machine)) obj[k] = copy(u1.machine[k]);
      if (report) report.fieldsChanged.push('printer_gcode');
    } else {
      // What the installed preset doesn't name (time-lapse) is the U1's own too: blank.
      for (const k of Object.keys(u1.machine)) if (GCODE_KEY.test(k) && obj[k] == null) obj[k] = copy(u1.machine[k]);
    }
    if (sourceNozzles <= 1) {
      for (const k of Object.keys(u1.idle)) {
        const ref = u1.idle[k], cur = obj[k];
        obj[k] = Array.isArray(ref) && Array.isArray(cur) ? cur.map((_, i) => (ref[i] !== undefined ? ref[i] : ref[0])) : copy(ref);
      }
      if (report) report.fieldsChanged.push('idle_heads');
    }
    applyU1NozzleEnvelope(obj, report);
  }

  /*
   * THE U1'S NOZZLE ENVELOPE, 190-300 °C (bedready.io #161): the lowest and highest over the U1
   * reference and every Snapmaker U1 material preset (PA-CF's default is 290; PC goes to 290; the
   * preset ranges reach 300). The converter KEEPS the creator's temperatures, so each slot declares
   * the whole envelope as its range: a creator's 250 °C PLA or 290 °C PA-CF never sits outside its
   * own declared range (the U1 identity's 190/240 is PLA's, the template's: it used to be written
   * over every slot). A kept temperature above 300 is set to 300, the hottest the U1 runs, and said.
   * The image tools write their own material range (PLA 190-240) and are not changed by this.
   */
  const U1_NOZZLE_LOW = 190, U1_NOZZLE_HIGH = 300;

  function applyU1NozzleEnvelope(obj, report) {
    const n = Array.isArray(obj.filament_colour) ? obj.filament_colour.length
      : Array.isArray(obj.nozzle_temperature) ? obj.nozzle_temperature.length : 0;
    if (!n) return;
    obj.nozzle_temperature_range_low = new Array(n).fill(String(U1_NOZZLE_LOW));
    obj.nozzle_temperature_range_high = new Array(n).fill(String(U1_NOZZLE_HIGH));
    const capped = [];
    for (const k of ['nozzle_temperature', 'nozzle_temperature_initial_layer']) {
      if (!Array.isArray(obj[k])) continue;
      obj[k] = obj[k].map((v, i) => {
        const t = Number(v);
        if (Number.isFinite(t) && t > U1_NOZZLE_HIGH) { capped.push(`filament ${i + 1}: ${t} °C`); return String(U1_NOZZLE_HIGH); }
        return v;
      });
    }
    if (report) {
      report.fieldsChanged.push('nozzle_temperature_range');
      if (capped.length) {
        report.fieldsChanged.push('nozzle_temperature');
        report.warnings.push(`Nozzle temperature set to ${U1_NOZZLE_HIGH} °C, the hottest the Snapmaker U1 runs (${[...new Set(capped)].join(', ')}). Check the filament can print at it.`);
      }
    }
  }

  // ── BAMBU TEXT STAYS EDITABLE IN ORCA ────────────────────────────────────────────────────────
  // Bambu Studio keeps an editable text part as <text_info text font_name font_size thickness
  // surface_type bold italic boldness skew style_name …/> inside its <part> in
  // Metadata/model_settings.config. OrcaSlicer and Snapmaker Orca DISCARD text_info on import (the
  // handler in src/libslic3r/Format/bbs_3mf.cpp is commented out, "TODO: Orca: support legacy text
  // info", in Snapmaker Orca 2.4.1 and upstream main), so the text arrived as a plain mesh: Turki's
  // Business Card, Nov 30. Orca's own pair, <slic3rpe:shape> + <slic3rpe:text>, is written in the
  // same part right AFTER text_info (before it, Orca logs "Both text_info and text_configuration
  // found"); text_info stays, for Bambu Studio. The shape's transform is Orca's create_fix: the
  // centre of the part mesh's bounding box, in the mesh's own coordinates (identity instead makes
  // the text jump when edited). Ported from bedready.io #145 (addOrcaEditableText); found by the
  // BedReady lane, proved on the Snapmaker Orca 2.4.1 CLI (0 editable texts before, 18 after).
  // Everything is found with indexOf over the file, never a regex over a whole file.
  const ORCA_TEXT_TAG = 'slic3rpe:text';

  /** Attributes of ONE small XML start tag (never a whole file). */
  function tagAttrs(tag) {
    const out = {};
    const re = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
    let m;
    while ((m = re.exec(tag))) out[m[1]] = m[2];
    return out;
  }

  /** The text from `<tag id="id"` to its `</tag>`, by indexOf. */
  function elementById(xml, tag, id) {
    for (const q of ['"', "'"]) {
      const start = xml.indexOf(`<${tag} id=${q}${id}${q}`);
      if (start < 0) continue;
      const end = xml.indexOf(`</${tag}>`, start);
      return xml.slice(start, end < 0 ? undefined : end);
    }
    return null;
  }

  /** Centre of a mesh's bounding box, scanning `<vertex x= y= z=` by indexOf. */
  function meshCentre(objectXml) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let i = 0, n = 0;
    for (;;) {
      i = objectXml.indexOf('<vertex', i);
      if (i < 0) break;
      const close = objectXml.indexOf('>', i);
      if (close < 0) break;
      const a = tagAttrs(objectXml.slice(i, close + 1));
      const v = [parseFloat(a.x), parseFloat(a.y), parseFloat(a.z)];
      if (v.every(Number.isFinite)) {
        for (let k = 0; k < 3; k++) { if (v[k] < lo[k]) lo[k] = v[k]; if (v[k] > hi[k]) hi[k] = v[k]; }
        n++;
      }
      i = close + 1;
    }
    return n ? [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) : null;
  }

  /** Where a model_settings object's part keeps its mesh: the component's object file, else the main model. */
  function partMeshXml(textOf, mainXml, objectId, partId) {
    const obj = elementById(mainXml, 'object', objectId);
    let file = mainXml;
    if (obj) {
      const j = obj.indexOf(`objectid="${partId}"`);
      if (j >= 0) {
        const s0 = obj.lastIndexOf('<component', j), s1 = obj.indexOf('>', j);
        const a = tagAttrs(obj.slice(s0, s1 + 1));
        const path = (a['p:path'] || a.path || '').replace(/^\//, '');
        if (path) { const t = textOf(path); if (t != null) file = t; }
      }
    }
    return elementById(file, 'object', partId);
  }

  const fmt6 = (x) => String(Math.round(x * 1e6) / 1e6);

  /** One part's Orca text pair, from its Bambu text_info attributes. */
  function orcaTextPair(info, centre) {
    const surface = parseInt(info.surface_type != null ? info.surface_type : (info.is_surface_text != null ? info.is_surface_text : '0'), 10) || 0;
    const shape = ['<slic3rpe:shape scale="1"', `depth="${info.thickness != null ? info.thickness : '1'}"`,
      surface ? 'use_surface="1"' : '', `transform="1 0 0 0 1 0 0 0 1 ${(centre || [0, 0, 0]).map(fmt6).join(' ')}"`, '/>']
      .filter(Boolean).join(' ');
    const font = info.font_name != null ? info.font_name : '';
    const boldness = parseFloat(info.boldness != null ? info.boldness : '0'), skew = parseFloat(info.skew != null ? info.skew : '0');
    const text = [
      `<${ORCA_TEXT_TAG} text="${info.text != null ? info.text : ''}"`, // already XML-escaped in the source attribute
      `style_name="${info.style_name != null ? info.style_name : ''}"`,
      `font_descriptor="${font}" font_descriptor_type="undefined"`,
      `line_height="${info.font_size != null ? info.font_size : '10'}"`,
      Math.abs(boldness) > 1e-6 ? `boldness="${info.boldness}"` : '',
      Math.abs(skew) > 1e-6 ? `skew="${info.skew}"` : '',
      surface === 3 ? 'per_glyph="1"' : '', // Bambu's per-character surface text
      'horizontal="center" vertical="middle"',
      font ? `family="${font}"` : '',
      info.italic === '1' ? 'style="italic"' : '',
      info.bold === '1' ? 'weight="bold"' : '',
      '/>',
    ].filter(Boolean).join(' ');
    return `${shape}\n      ${text}`;
  }

  /**
   * Every Bambu text part in a model_settings.config gains Orca's editable-text pair. Parts that
   * already carry slic3rpe:text are left alone. `textOf(path)`: a member's text, or null (a mesh
   * passed by name: then the transform is the identity, and the text still becomes editable).
   */
  function addOrcaEditableText(settingsXml, textOf) {
    if (settingsXml.indexOf('<text_info') < 0) return { xml: settingsXml, count: 0 };
    const mainXml = textOf('3D/3dmodel.model') || '';
    let out = '', i = 0, count = 0;
    for (;;) {
      const t = settingsXml.indexOf('<text_info', i);
      if (t < 0) break;
      const tEnd = settingsXml.indexOf('>', t);
      if (tEnd < 0) break;
      const partStart = settingsXml.lastIndexOf('<part ', t);
      const objStart = settingsXml.lastIndexOf('<object ', t);
      const partEnd = settingsXml.indexOf('</part>', t);
      const partTag = partStart >= 0 ? settingsXml.slice(partStart, settingsXml.indexOf('>', partStart) + 1) : '';
      const objectId = objStart >= 0 ? (tagAttrs(settingsXml.slice(objStart, settingsXml.indexOf('>', objStart) + 1)).id || '') : '';
      const partId = tagAttrs(partTag).id || '';
      const already = partEnd >= 0 && partStart >= 0 && settingsXml.slice(partStart, partEnd).indexOf(`<${ORCA_TEXT_TAG}`) >= 0;
      out += settingsXml.slice(i, tEnd + 1);
      if (!already && partId) {
        const mesh = mainXml ? partMeshXml(textOf, mainXml, objectId, partId) : null;
        out += '\n      ' + orcaTextPair(tagAttrs(settingsXml.slice(t, tEnd + 1)), mesh ? meshCentre(mesh) : null);
        count++;
      }
      i = tEnd + 1;
    }
    return { xml: out + settingsXml.slice(i), count };
  }

  /**
   * THE PURGE MATRIX IS EXACTLY n x n (bedready.io #147, #152; Nov 30). flush_volumes_matrix holds
   * one purge volume per (from, to) pair of the file's n filaments, flush_volumes_vector 2n values.
   *   - MISSING: Snapmaker Orca 2.4.1/2.4.2 SEGFAULT slicing a multi-filament project without one.
   *   - WRONG SIZE: upstream OrcaSlicer 2.5.1 REFUSES the file ("Flush volumes matrix do not match
   *     to the correct size!"); Snapmaker Orca tolerates it.
   * So an Orca target always gets exactly n x n: 0 on the diagonal; the creator's own value for a
   * pair the file's matrix already has (the earlier re-index put it in the output's filament
   * order); for any other pair the U1 reference's (on the U1), else 280, what Orca writes for an
   * untuned pair. fitPurgeTables has already made one table of a two-nozzle source's. The vector keeps its own values and is filled to 2n (the U1's, else 140).
   * Returns whether anything changed.
   */
  function fitFlushMatrix(obj, target, report) {
    const cols = Array.isArray(obj.filament_colour) ? obj.filament_colour : (Array.isArray(obj.filament_type) ? obj.filament_type : null);
    const n = cols ? cols.length : 0;
    if (n < 1) return false;
    const before = JSON.stringify([obj.flush_volumes_matrix, obj.flush_volumes_vector]);
    const m = Array.isArray(obj.flush_volumes_matrix) ? obj.flush_volumes_matrix : [];
    const vecOk = Array.isArray(obj.flush_volumes_vector) && obj.flush_volumes_vector.length === 2 * n;
    if (m.length === n * n && vecOk) return false;      // already exactly right: kept, every value
    let own = null;                                     // { k, get(i, j) } in the output's order
    if (m.length && m.length % (n * n) === 0) own = { k: n, get: (i, j) => m[i * n + j] };
    else if (m.length) {
      const k = Math.round(Math.sqrt(m.length));
      if (k * k === m.length) own = { k, get: (i, j) => m[i * k + j] };
    }
    const u1 = isU1Target(target) && TEMPLATE_FLUSH();
    const ref = u1 && Array.isArray(u1.m) ? (() => { const k = Math.round(Math.sqrt(u1.m.length)); return k * k === u1.m.length ? { k, get: (i, j) => u1.m[i * k + j] } : null; })() : null;
    const out = [];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (own && own.k === n) { out.push(String(own.get(i, j))); continue; }   // the right size: as it is
        if (i === j) { out.push('0'); continue; }
        if (own && i < own.k && j < own.k && own.get(i, j) != null) out.push(String(own.get(i, j)));
        else if (ref && i < ref.k && j < ref.k) out.push(String(ref.get(i, j)));
        else out.push('280');
      }
    }
    obj.flush_volumes_matrix = out;
    const v = Array.isArray(obj.flush_volumes_vector) ? obj.flush_volumes_vector.map(String) : [];
    const refV = u1 && Array.isArray(u1.v) ? u1.v.map(String) : [];
    obj.flush_volumes_vector = Array.from({ length: 2 * n }, (_, x) => (v[x] != null ? v[x] : (refV[x] != null ? refV[x] : '140')));
    const changed = JSON.stringify([obj.flush_volumes_matrix, obj.flush_volumes_vector]) !== before;
    if (changed && report) {
      report.fieldsChanged.push('flush_volumes_matrix');
      if (!m.length) report.flushMatrixDefaulted = n; else report.flushMatrixResized = { from: m.length, to: n * n };
    }
    return changed;
  }
  /**
   * NEVER DECLARE THE U1'S MACHINE G-CODE AS THE USER'S OWN (Dev Hub, Nov 30; bedready.io #153).
   * Orca rebuilds a project's system printer preset on import and re-applies only the keys listed
   * in different_settings_to_system. Declared, the 2.4.2 start G-code would be kept by upstream
   * OrcaSlicer 2.5.1, which cannot parse its Snapmaker-only chamber_cooling_mode ("Not a variable
   * name"); undeclared, Snapmaker Orca rebuilds the same values from its own preset and upstream
   * Orca uses its own bundled U1 sequence. The values are still written into the config. A
   * source that declared its own start G-code (a customised Bambu printer) does not carry that
   * through either. Returns whether anything was removed.
   */
  const U1_NEVER_DECLARED = ['machine_start_gcode', 'change_filament_gcode', 'nozzle_type', 'machine_end_gcode'];
  function undeclareU1Machine(obj) {
    const d = obj.different_settings_to_system;
    if (!Array.isArray(d)) return false;
    let removed = false;
    obj.different_settings_to_system = d.map((entry) => {
      const keys = String(entry == null ? '' : entry).split(';').filter(Boolean);
      const kept = keys.filter((k) => U1_NEVER_DECLARED.indexOf(k) < 0);
      if (kept.length !== keys.length) removed = true;
      return kept.join(';');
    });
    return removed;
  }

  /** The U1 reference's purge matrix and vector (lib/u1-identity.js), or null. */
  function TEMPLATE_FLUSH() {
    const I = u1Identity && u1Identity.U1_IDENTITY;
    return I && I.flush ? { m: I.flush.matrix, v: I.flush.vector } : null;
  }
  // Kept for the tests and the hosts that called it: the same rule.
  const ensureFlushMatrix = (obj, report) => fitFlushMatrix(obj, null, report);

  // ── WHO WROTE THE FILE ───────────────────────────────────────────────────────────────────────
  // Snapmaker Orca, like mainline OrcaSlicer and Bambu Studio, imports a 3MF as a full project —
  // colours, painting, plates, object assignments — only when the root model's
  // <metadata name="Application"> starts with a producer it trusts. Anything else ("Creality_Print
  // V6…", Cura, …) loads as "geometry data only", every colour dropped, even when the configs this
  // converter just wrote are perfect. Rewriting the producer to an OrcaSlicer- string makes Orca
  // trust the project. Ported from bedready.io (forceOrcaGenerator, verified there against
  // OrcaSlicer/CrealityPrint Format/bbs_3mf.cpp).
  const ORCA_GENERATOR = 'OrcaSlicer-2.1.1';
  // Snapmaker Orca 2.4 signs its own saves `Snapmaker_Orca-2.4.0`, with the underscore.
  const TRUSTED_GENERATORS = /^(BambuStudio-|OrcaSlicer-|SnapmakerOrca-|Snapmaker_Orca-)/;
  const APPLICATION_RE = /(<metadata\s+name="Application"[^>]*>)([^<]*)(<\/metadata>)/;

  /**
   * The root model with an Orca-trusted producer, as `{ text, from }`, or null when it already
   * has one, has none, or never crossed into this process (a host passing the mesh by name). Only
   * the head of the file is searched — the producer sits in the opening metadata — so a large
   * mesh is not turned into one enormous string just to be told it is fine.
   */
  function forceOrcaGenerator(member) {
    if (!member || member.data == null) return null;
    const head = typeof member.data === 'string' ? member.data.slice(0, 65536)
      : member.data.subarray(0, 65536).toString('utf8');
    const m = APPLICATION_RE.exec(head);
    if (!m || TRUSTED_GENERATORS.test(m[2].trim())) return null;
    let text;
    try { text = member.data.toString('utf8'); } catch (_) { return null; } // past V8's string limit: leave it
    return { text: text.replace(APPLICATION_RE, (_a, open, _old, close) => open + ORCA_GENERATOR + close), from: m[2].trim() };
  }

  // Bambu Studio trusts fewer: only "BambuStudio-…". From any other producer it reads the shapes and drops
  // the settings and the filaments (Dec 24 2026: a U1 file signed SnapmakerOrca came out in one filament).
  // An older number, so that it doesn't warn of a file from a newer release. As bedready.io.
  const BAMBU_GENERATOR = 'BambuStudio-02.01.01.52';
  function forceBambuGenerator(member) {
    if (!member || member.data == null) return null;
    const head = member.data.slice(0, 65536).toString('utf8'), m = APPLICATION_RE.exec(head);
    if (m && /^BambuStudio-/.test(m[2].trim())) return null;
    let text;
    try { text = member.data.toString('utf8'); } catch (_) { return null; } // past V8's string limit: leave it
    return { text: m ? text.replace(APPLICATION_RE, (_a, open, _old, close) => open + BAMBU_GENERATOR + close)
      : text.replace(/<model\b[^>]*>/, (tag) => `${tag}<metadata name="Application">${BAMBU_GENERATOR}</metadata>`), from: m ? m[2].trim() : '' };
  }

  // ── VARIABLE LAYER HEIGHT ON THE U1 ─────────────────────────────────────────────────────────
  /**
   * A layer_config_ranges.xml without each range's own layer height: the ranges and their other
   * options (the extruder a by-height colour swap needs) stay. bedready.io dropRangeLayerHeights.
   */
  function dropRangeLayerHeights(xml) {
    return xml.replace(/[ \t]*<option\s+opt_key="layer_height"\s*>[^<]*<\/option>[ \t]*\r?\n?/g, '');
  }

  /** The two members variable layer height travels in (Bambu/Orca and PrusaSlicer alike). */
  const VLH_MEMBER = /(^|\/)(layer_config_ranges\.xml|layer_heights_profile\.txt)$/i;
  /** A Snapmaker-Orca target: the built-in U1, or a profile resolved from its machine catalogue. */
  function isSnapmakerOrca(target) {
    return target.flavour === 'orca' && (!!target.supportsMixedFilament || /snapmaker/i.test(String(target.orcaMachine || target.printerModel || '')));
  }

  /**
   * Pin print-preset keys in different_settings_to_system[0] so Orca KEEPS these overrides on
   * import instead of rebuilding the named system preset and reverting them, merged with whatever
   * the file already declared. Format: a (filament count + 2) array, index 0 the print-preset list.
   * Ported from bedready.io pinProcessKeys.
   */
  function pinProcessKeys(obj, keys) {
    if (!keys.length) return;
    const filCount = Array.isArray(obj.filament_colour) ? obj.filament_colour.length : 4;
    const prev = Array.isArray(obj.different_settings_to_system) ? obj.different_settings_to_system : [];
    const merged = [...new Set(String(prev[0] || '').split(';').filter(Boolean).concat(keys))].sort();
    const dss = new Array(Math.max(filCount + 2, prev.length)).fill('');
    for (let i = 1; i < prev.length; i++) dss[i] = prev[i] || '';
    dss[0] = merged.join(';');
    obj.different_settings_to_system = dss;
  }

  /**
   * Snapmaker Orca refuses to slice variable layer height with a prime tower or tree supports, so a
   * VLH file converted for it came out unsliceable. Tower off, tree → normal (keeping the
   * (auto)/(manual) suffix), both pinned or Orca puts the tower straight back on import. The VLH
   * profile itself is kept. `keepPrimeTowerVlh` skips this. Ported from bedready.io applyVlhGuard.
   * `vlhGuard: 'keep-prime-tower'` asks for the reverse instead — tower and supports kept, the VLH
   * profile dropped and the ranges' layer heights stripped (convertMembers, `vlhDropped`), and the
   * report says so. `vlhGuard: 'keep-layers'` is this guard, and wins over `keepPrimeTowerVlh`.
   */
  function applyVlhGuard(obj, report) {
    const pins = [];
    if (String(obj.enable_prime_tower) !== '0') { obj.enable_prime_tower = '0'; pins.push('enable_prime_tower'); }
    if (typeof obj.support_type === 'string' && obj.support_type.startsWith('tree')) {
      obj.support_type = obj.support_type.replace(/^tree/, 'normal');
      pins.push('support_type');
    }
    if (!pins.length) return;
    pinProcessKeys(obj, pins);
    if (report) {
      report.vlhGuard = true;
      report.fieldsChanged.push(...pins);
      report.warnings.push('This model uses variable layer height, which Snapmaker Orca cannot slice with a prime tower or tree supports — the prime tower was turned off and tree supports switched to normal.');
    }
  }

  // ── NOZZLE REFIT ─────────────────────────────────────────────────────────────────────────────
  // A retarget writes the target's nozzle_diameter, but line widths and layer heights are process
  // settings and arrive from the source untouched. So a 0.6-nozzle file converted for a 0.4 printer
  // claimed a 0.4 nozzle while asking for 0.63 mm extrusions — silently. Ported from bedready.io's
  // applyNozzleFit (src/lib/convert.ts): scale the nozzle-dependent values by target/source, and
  // hold layer height inside 20–80% of the new nozzle (the band its reference profile declares).
  // A matched nozzle changes nothing, a percentage is already nozzle-relative and is left alone,
  // and 0 (Prusa's "auto") stays auto. Not applied when the installed slicer's own process preset
  // was overlaid — that preset is already for the target nozzle.
  const NOZZLE_FIT_KEYS = ['line_width', 'initial_layer_line_width', 'inner_wall_line_width', 'outer_wall_line_width',
    'internal_solid_infill_line_width', 'sparse_infill_line_width', 'support_line_width',
    'top_surface_line_width', 'layer_height', 'initial_layer_print_height'];
  const NOZZLE_FIT_KEYS_PRUSA = ['extrusion_width', 'first_layer_extrusion_width', 'perimeter_extrusion_width',
    'external_perimeter_extrusion_width', 'infill_extrusion_width', 'solid_infill_extrusion_width',
    'top_infill_extrusion_width', 'support_material_extrusion_width', 'layer_height', 'first_layer_height'];
  // The per-extruder machine limits move with the nozzle by the same ratio, keeping the source's
  // own proportion (bedready reads them off its reference profile; this has none to read).
  const NOZZLE_LIMIT_KEYS = ['max_layer_height', 'min_layer_height'];
  const LAYER_KEYS = new Set(['layer_height', 'initial_layer_print_height', 'first_layer_height']);
  const LAYER_MIN_RATIO = 0.2, LAYER_MAX_RATIO = 0.8;

  /** The first nozzle a config declares — a list per extruder, uniform in practice — or NaN. */
  function nozzleNumber(v) {
    return parseFloat(String(Array.isArray(v) ? v[0] : v).split(/[,;]/)[0]);
  }

  /**
   * One refitted value, or null for "leave it". `s` is the value as written; the result keeps
   * the string-or-number form it came in.
   */
  function refitValue(key, s, from, to) {
    if (s == null || Array.isArray(s)) return null;
    const str = String(s);
    if (str.includes('%')) return null;
    const n = parseFloat(str);
    if (!Number.isFinite(n) || n <= 0) return null;
    let next = Math.round(n * (to / from) * 100) / 100;
    if (LAYER_KEYS.has(key)) next = Math.min(+(to * LAYER_MAX_RATIO).toFixed(2), Math.max(+(to * LAYER_MIN_RATIO).toFixed(2), next));
    return next === n ? null : next;
  }

  /** Refit a Bambu/Orca JSON config in place from nozzle `from` to `to`. */
  function applyNozzleFit(obj, from, to, report, fitOpts) {
    if (!(from > 0) || !(to > 0) || Math.abs(from - to) < 0.001) return;
    const limits = !fitOpts || fitOpts.limits !== false;
    const note = (k, a, b) => { if (report) { (report.nozzleFit = report.nozzleFit || []).push({ key: k, from: String(a), to: String(b) }); report.fieldsChanged.push(k); } };
    for (const k of NOZZLE_FIT_KEYS) {
      const next = refitValue(k, obj[k], from, to);
      if (next == null) continue;
      note(k, obj[k], next);
      obj[k] = typeof obj[k] === 'string' ? String(next) : next;
    }
    for (const k of limits ? NOZZLE_LIMIT_KEYS : []) {
      if (!(k in obj)) continue;
      const fit = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? (typeof v === 'string' ? String(Math.round(n * (to / from) * 100) / 100) : Math.round(n * (to / from) * 100) / 100) : v; };
      const before = JSON.stringify(obj[k]);
      obj[k] = Array.isArray(obj[k]) ? obj[k].map(fit) : fit(obj[k]);
      if (before !== JSON.stringify(obj[k])) note(k, before, JSON.stringify(obj[k]));
    }
  }

  /** The same refit on a PrusaSlicer config's text, keeping each line's prefix. */
  function applyNozzleFitIni(text, from, to, report) {
    if (!(from > 0) || !(to > 0) || Math.abs(from - to) < 0.001) return text;
    for (const k of NOZZLE_FIT_KEYS_PRUSA) {
      const r = iniSet(text, k, (old) => {
        const next = refitValue(k, old, from, to);
        if (next == null) return old;
        if (report) { (report.nozzleFit = report.nozzleFit || []).push({ key: k, from: old, to: String(next) }); report.fieldsChanged.push(k); }
        return String(next);
      });
      text = r.text;
    }
    // The per-extruder limits too, entry by entry and by the same ratio — a 0.6 profile's 0.45 mm
    // ceiling is not a 0.4 nozzle's. `0` (no limit) stays.
    for (const k of NOZZLE_LIMIT_KEYS) {
      text = iniSet(text, k, (old) => {
        const next = old.split(',').map((v) => { const x = parseFloat(v); return Number.isFinite(x) && x > 0 ? String(Math.round(x * (to / from) * 100) / 100) : v.trim(); }).join(',');
        if (next !== old && report) { (report.nozzleFit = report.nozzleFit || []).push({ key: k, from: old, to: next }); report.fieldsChanged.push(k); }
        return next;
      }).text;
    }
    return text;
  }

  /** Rewrite known Bambu→Orca-incompatible enum values in a project_settings.config object in place. */
  function applyOrcaValueSafety(obj, report, snapmaker) {
    let changed = 0;
    const apply = (k, fix) => {
      if (!(k in obj)) return;
      const before = JSON.stringify(obj[k]);
      obj[k] = Array.isArray(obj[k]) ? obj[k].map(fix) : fix(obj[k]);
      if (before !== JSON.stringify(obj[k])) { changed++; if (report) report.fieldsChanged.push(k); }
    };
    const remaps = snapmaker ? [ORCA_VALUE_REMAP, SNAPMAKER_ORCA_VALUE_REMAP] : [ORCA_VALUE_REMAP];
    for (const table of remaps) {
      for (const k of Object.keys(table)) apply(k, (v) => (typeof v === 'string' && v in table[k] ? table[k][v] : v));
    }
    for (const k of Object.keys(ORCA_RANGE_FLOOR)) {
      const { min } = ORCA_RANGE_FLOOR[k];
      const to = (snapmaker && ORCA_RANGE_FLOOR[k].snapmaker) || ORCA_RANGE_FLOOR[k].to;
      apply(k, (v) => {
        const x = typeof v === 'number' ? v : (typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN);
        return Number.isFinite(x) && x < min ? to : v;
      });
    }
    return changed;
  }

  // ── SPOOL MATCH: GROW THE FILAMENT LIST TO THE SLOTS THE SPOOLS ARE IN ─────────────────
  //
  // A slot map past the file's own filaments is refused because growing every per-filament
  // array would mean inventing a filament. "Match to loaded spools" is the one caller that
  // knows what is in those slots, so it may ask for the growth (growToSlots: the printer's
  // slot count, slotSpools: [{ colour, material }] per slot). Each new slot is a FULL copy of
  // one source filament — the one mapped to it, else the first — made with the same
  // reindexers a slot map uses (srcOf longer than n), so the purge matrix, the pairs vector,
  // different_settings_to_system / inherits_group and Prusa's wiping volumes and per-extruder
  // vectors all grow with it. Then the ordinary slot map runs on the grown file, strictly:
  // every refusal it can make (mesh by name, settings that will not split, paint that will
  // not re-encode) still refuses. Only the new slots' colours become the spools'; a spool of
  // another material family keeps the copied filament's type and says so.
  //
  // Returns null — and the caller carries on as before — when no growth is asked for, the
  // map fits already, it points past the printer's slots, the palette is not the config's,
  // or the config holds k×n per-variant arrays: each of those keeps its existing refusal.
  // PrusaSlicer's per-extruder options (PrintConfig.cpp, the extruder option keys): one value per
  // extruder, which on an MMU project is one per filament. Named, never matched by pattern — a
  // `travel_.*` pattern once caught travel_speed, a single printer value, and turned it into a vector.
  const PER_EXTRUDER_PRUSA = new Set([
    'nozzle_diameter', 'nozzle_high_flow', 'extruder_offset', 'min_layer_height', 'max_layer_height',
    'retract_length', 'retract_lift', 'retract_lift_above', 'retract_lift_below', 'retract_speed',
    'deretract_speed', 'retract_restart_extra', 'retract_before_travel', 'retract_layer_change',
    'retract_length_toolchange', 'retract_restart_extra_toolchange', 'retract_before_wipe', 'wipe',
    'travel_ramping_lift', 'travel_max_lift', 'travel_slope', 'travel_lift_before_obstacle',
    'default_filament_profile',
  ]);
  // Vectors of STRINGS, which PrusaSlicer separates with ';' (numbers and bools use ','). A grown
  // single value has no separator in it to copy, so the type decides.
  const STRING_VECTOR_PRUSA = new Set([
    'extruder_colour', 'filament_colour', 'filament_type', 'filament_settings_id', 'filament_vendor',
    'filament_notes', 'filament_ramming_parameters', 'filament_custom_variables', 'start_filament_gcode',
    'end_filament_gcode', 'compatible_printers_condition_cummulative', 'compatible_prints_condition_cummulative',
    'inherits_cummulative', 'default_filament_profile',
  ]);
  // Colour and material vectors never hold a comma, so one written with commas was mis-separated.
  const NO_COMMA_PRUSA = new Set(['extruder_colour', 'filament_colour', 'filament_type']);
  function growPrusaConfig(text, srcOf, n) {
    let bad = null;
    const out = text.replace(/^([ \t]*;?[ \t]*)([A-Za-z0-9_]+)([ \t]*=[ \t]*)([^\r\n]*)$/gm, (all, pre, key, eq, val) => {
      if (bad) return all;
      if (key === 'wiping_volumes_matrix' || key === 'wiping_volumes_extruders') {
        const a = val.trim().split(',');
        const r = key === 'wiping_volumes_matrix' ? reshapeSquare(a, srcOf, n) : reshapePairs(a, srcOf, n);
        if (!r) { bad = key; return all; }
        return pre + key + eq + r.join(',');
      }
      const perFil = isPerFilamentPrusa(key);
      if ((!perFil && !PER_EXTRUDER_PRUSA.has(key)) || !val.trim()) return all;
      const sp = splitIniVector(val);
      if (!sp) { if (perFil) bad = key; return all; }
      const sep = STRING_VECTOR_PRUSA.has(key) ? ';' : (sp.parts.length > 1 ? sp.sep : ',');
      if (sp.parts.length === n) return pre + key + eq + srcOf.map((i) => sp.parts[i]).join(sep);
      if (sp.parts.length === 1) return all; // one value for every filament / the one extruder
      if (perFil) bad = key;
      return all;
    });
    return bad ? { ok: false, bad } : { ok: true, text: out };
  }

  /**
   * The first per-filament or per-extruder vector in a PrusaSlicer config that does not hold one
   * value or exactly one per filament, or a colour/material vector separated with commas — a
   * project PrusaSlicer would read with a different extruder count per option. Null when sound.
   */
  function prusaVectorProblem(text) {
    const fc = iniValue(text, 'filament_colou?r');
    const fsp = fc ? splitIniVector(fc) : null;
    const m = fsp ? fsp.parts.length : 0;
    if (!m) return null;
    let bad = null;
    for (const mm of text.matchAll(/^[ \t]*;?[ \t]*([A-Za-z0-9_]+)[ \t]*=[ \t]*([^\r\n]*)$/gm)) {
      const key = mm[1], val = mm[2].trim();
      if (!val) continue;
      if (NO_COMMA_PRUSA.has(key) && val.indexOf(',') >= 0 && val.indexOf(';') < 0 && val.indexOf('"') < 0) { bad = key; break; }
      if (key === 'wiping_volumes_matrix' && m > 1 && val.split(',').length !== m * m) { bad = key; break; }
      if (key === 'wiping_volumes_extruders' && m > 1 && val.split(',').length !== 2 * m) { bad = key; break; }
      if (!isPerFilamentPrusa(key) && !PER_EXTRUDER_PRUSA.has(key)) continue;
      const sp = splitIniVector(val);
      if (!sp || (sp.parts.length !== 1 && sp.parts.length !== m)) { bad = key; break; }
    }
    return bad;
  }

  function setIniEntries(text, key, entries) {
    const re = new RegExp('^([ \\t]*;?[ \\t]*' + key + '[ \\t]*=[ \\t]*)([^\\r\\n]*)$', 'm');
    return text.replace(re, (all, head, val) => {
      const sp = splitIniVector(val);
      if (!sp) return all;
      for (const [j, v] of entries) if (j < sp.parts.length) sp.parts[j] = v;
      return head + sp.parts.join(sp.sep);
    });
  }

  function growForSpools(members, opts, flavour) {
    const map = opts.slotMap;
    const filaments = extractFilaments(members);
    const n = filaments.length;
    const limit = Number(opts.growToSlots);
    if (!Array.isArray(map) || map.length !== n || !n || map.some((t) => !Number.isInteger(t) || t < 0)) return null;
    const top = Math.max(...map);
    if (top < n || !(top < limit)) return null;
    const m = top + 1;
    const srcOf = [];
    for (let j = 0; j < m; j++) {
      if (j < n) { srcOf.push(j); continue; }
      const i = map.indexOf(j);
      srcOf.push(i >= 0 ? i : 0);
    }
    const fam = (x) => {
      const u = String(x || '').toUpperCase();
      const f = ['PETG', 'PCTG', 'PLA', 'ABS', 'ASA', 'TPU', 'PET', 'PVA', 'HIPS', 'PC', 'PA', 'PP'].find((k) => new RegExp('(^|[^A-Z])' + k + '($|[^A-Z])').test(u));
      return f || '';
    };
    const spools = Array.isArray(opts.slotSpools) ? opts.slotSpools : [];
    const newColour = (j) => normHex(spools[j] && (spools[j].colour || spools[j].color || spools[j].hex));
    let grownMembers = null, family = profiles.configFamily(flavour), copiedTypes = null;
    if (family === 'bbl') {
      const pm = members.find((mm) => /project_settings\.config$/i.test(mm.name));
      const proj = pm && pm.data != null ? tryJson(pm.data.toString('utf8')) : null;
      if (!proj || !Array.isArray(proj.filament_colour) || proj.filament_colour.length !== n) return null;
      if (hasVariantArrays(proj, n)) return null;
      reindexFilamentJson(proj, srcOf, n);
      if (!Array.isArray(proj.filament_colour) || proj.filament_colour.length !== m) return null;
      copiedTypes = Array.isArray(proj.filament_type) ? proj.filament_type.slice() : null;
      grownMembers = members.map((mm) => (mm === pm ? { name: mm.name, data: JSON.stringify(proj) } : mm));
    } else if (family === 'prusa') {
      const pm = members.find((mm) => CFG_PRUSA.test(mm.name));
      if (!pm || pm.data == null) return null;
      const g = growPrusaConfig(pm.data.toString('utf8'), srcOf, n);
      if (!g.ok) return null;
      const tl = iniValue(g.text, 'filament_type');
      copiedTypes = tl ? (splitIniVector(tl) || { parts: [] }).parts.map((x) => x.replace(/^"|"$/g, '')) : null;
      grownMembers = members.map((mm) => (mm === pm ? { name: mm.name, data: g.text } : mm));
    } else return null;
    if (extractFilaments(grownMembers).length !== m) return null;

    const ext = map.slice();
    for (let j = n; j < m; j++) ext.push(j);
    const inner = convertMembers(grownMembers, Object.assign({}, opts, { slotMap: ext, growToSlots: null, slotSpools: null, spoolStrict: true }));
    if (!inner.ok) return inner;

    // The new slots take the colour of the spool loaded in them.
    const stamps = [], typeWarn = [];
    for (let j = n; j < m; j++) {
      const c = newColour(j);
      if (c) stamps.push([j, c]);
      const sf = fam(spools[j] && spools[j].material), cf = fam(copiedTypes && copiedTypes[j]);
      if (sf && cf && sf !== cf) typeWarn.push(`slot ${j + 1} holds ${sf} but takes ${cf} settings from filament ${srcOf[j] + 1}`);
    }
    const out = inner.members.map((mm) => {
      if (!stamps.length || mm.data == null) return mm;
      if (family === 'bbl' && /project_settings\.config$/i.test(mm.name)) {
        const o = tryJson(mm.data.toString('utf8'));
        if (!o || !Array.isArray(o.filament_colour)) return mm;
        for (const [j, c] of stamps) if (j < o.filament_colour.length) o.filament_colour[j] = c;
        return { name: mm.name, data: JSON.stringify(o) };
      }
      if (family === 'prusa' && CFG_PRUSA.test(mm.name)) {
        let t = mm.data.toString('utf8');
        t = setIniEntries(t, 'filament_colour', stamps);
        t = setIniEntries(t, 'extruder_colour', stamps);
        return { name: mm.name, data: t };
      }
      return mm;
    });
    const report = inner.report;
    report.colorsGrown = { from: n, to: m };
    report.warnings.push(`Added slot${m - n === 1 ? '' : 's'} ${Array.from({ length: m - n }, (_, k) => n + k + 1).join(', ')} for the spools loaded there: each copies one of the file's filaments, in the loaded spool's colour.`);
    if (typeWarn.length) report.warnings.push(`Check the material: ${typeWarn.join('; ')}.`);
    return { ok: true, members: out, report };
  }
  // ── end SPOOL MATCH ──

  /**
   * Convert a 3MF for a target printer.
   * @param {Buffer} buf source 3MF
   * @param {{ targetId:string, mode?:('retarget'|'normalize'), slotMap?:number[], targetProfile?:object }} opts
   *        targetProfile — an explicit profile (e.g. a user-defined printer) used instead of
   *        the built-in registry lookup, so custom printers convert without server-side state.
   * @returns {{ ok:boolean, buffer?:Buffer, report?:object, error?:string }}
   */
  /**
   * The conversion itself: members in, members out.
   *
   * ── WHY THIS IS SEPARATE FROM `convert` ───────────────────────────────────
   *
   * Everything above and below it is ZIP work, and zip work is where this
   * module stops being portable: `zip-read` and `zip-write` are built on Node's
   * `zlib`, which does not exist in JavaScriptCore. So the native Mac app — the
   * one place a shop might convert a file without Electron running — could not
   * load this file at all, and the DECISIONS in it are not the part that needs
   * Node. They are string and JSON work on a handful of small config members.
   *
   * So the reading and the writing stay in `convert`, which is what a Node
   * caller wants, and this half takes the members already read and answers with
   * the members to write. A host that has its own zip — Swift's, in the Mac
   * app's case — can do the two ends itself and ask this the question in the
   * middle. Nothing here has changed; it has only been given a door.
   *
   * @param {Array} members from `readMembers`
   * @returns {{ok: true, members: Array, report: object} | {ok: false, error: string}}
   */
  function convertMembers(members, opts = {}) {
    if (!members.length) return { ok: false, error: 'Not a readable 3MF/ZIP file.' };
    // Refuse rather than write a file that is quietly less than the one handed over.
    // A convert that drops one of nineteen meshes still opens, still slices and still
    // prints — as something other than the model the maker chose.
    //
    // Checked before the no-geometry test on purpose: when the dropped members ARE the
    // geometry, "too large" is the true diagnosis and "has no model geometry" is a
    // description of the damage rather than its cause.
    if (members.truncated) {
      const mb = Math.round(members.truncated.bytes / (1024 * 1024));
      // `code` lets the converter UI say this in the maker's language and point at
      // its plate picker (lib/plates.js), which splits a plate out without reading
      // the rest of the project.
      return {
        ok: false,
        code: 'too_large',
        error: `This 3MF is too large to convert in one piece — ${members.truncated.members} part(s)`
          + (mb >= 1 ? `, about ${mb} MB,` : '') + ' would be left out. '
          + 'If it has several plates, pick one in the converter\'s plate list to convert or save it on its own.',
      };
    }
    if (!members.some((m) => /\.model$/i.test(m.name))) {
      return { ok: false, error: 'This 3MF has no model geometry to convert.' };
    }
    const flavour = detectFlavour(members);
    const custom = opts.targetProfile && typeof opts.targetProfile === 'object' && opts.targetProfile.id
      ? profiles.customProfile(opts.targetProfile) : null;
    const target = custom || profiles.getProfile(opts.targetId) || profiles.GENERIC;
    const mode = opts.mode === 'normalize' || target.id === profiles.GENERIC.id ? 'normalize' : 'retarget';
    // One value per filament before anything reads or moves them (see oneValuePerFilament). A Bambu
    // printer's slicer reads its own long lists, so those stay whole there while no filament moves
    // (Snapmaker Orca's never do), and an unclear one is left as it is: the slot map and the merge
    // below refuse it on their own (hasVariantArrays). The purge tables (fitPurgeTables), the nozzles
    // (fitNozzles) and another printer's G-code (dropForeignGcode) too.
    // What the maker is told of all this, by code (printer-profiles fileNotice); growForSpools
    // starts the conversion again with the file already put right, so it is carried in `opts`.
    const say = new Set(Array.isArray(opts.saidBefore) ? opts.saidBefore : []);
    // Whatever the target, a PrusaSlicer one too: nothing of the old printer's that could run.
    const from = mode === 'retarget' ? tryJson((memberText(members, /(^|\/)project_settings\.config$/i) || '')) : null;
    const foreign = !!from && otherPrinter(from, target);
    if (mode === 'retarget' && heldTarget(target) && (!from || foreign)) {
      return { ok: false, code: 'two_nozzles', error: 'Khayt can\u2019t convert to this printer yet. Open the file in Bambu Studio and choose your printer there.' };
    }
    // The new printer's bed must be known: the old printer's would stay in the file (Dec 24 2026).
    if (foreign && !knowsBed(target)) {
      return { ok: false, code: 'bed_unknown', vars: { printer: target.name }, error: `Khayt doesn\u2019t know how large the bed of ${target.name} is, or how high it prints, so nothing was converted. Add the printer again under My printers with its bed size and height, or pick it in your slicer.` };
    }
    if (foreign) {
      const rest = dropForeignMembers(members, from, target);
      members = rest.members;
      if (rest.own) say.add('own_gcode');
      if (rest.heights.length) say.add('height_gcode:' + [...new Set(rest.heights)].join(', '));
    }
    if (mode === 'retarget') {
      const at = members.findIndex((m) => HEIGHTS.test(m.name) && m.data != null);
      const root = at >= 0 ? members.find((m) => /(^|\/)3D\/3dmodel\.model$/i.test(m.name)) : null;
      const was = at >= 0 ? members[at].data.toString('utf8') : '';
      const r = heightsByPlace(was, root ? root.build || (root.data != null ? root.data.toString('utf8') : '') : '');
      if (r.unclear) return { ok: false, code: 'unclear_heights', error: UNCLEAR_HEIGHTS };
      if (was.trim() && !r.text) say.add('heights_left_out');
      if (r.text !== was) { // an empty one is an error to the slicers
        members = members.flatMap((m, i) => (i !== at ? [m] : r.text ? [{ name: m.name, data: r.text }] : []));
      }
    }
    if (mode === 'retarget' && (target.flavour === 'orca' || target.flavour === 'bambu')) {
      const at = members.findIndex((m) => /project_settings\.config$/i.test(m.name) && m.data != null);
      const proj = at >= 0 ? tryJson(members[at].data.toString('utf8')) : null;
      const count = proj && Array.isArray(proj.filament_colour) ? proj.filament_colour.length : 0;
      const moves = (Array.isArray(opts.slotMap) && opts.slotMap.some((s, i) => s !== i))
        || ((opts.mergeToSlots || Array.isArray(opts.plateColours)) && target.maxColors >= 1 && count > target.maxColors); // as planMerge
      // A Bambu's slicer reads its own long lists, unless its window would refuse them as they are.
      // And unless it can't tell whose each row is: it asks filament_self_index only in a project that names
      // extruder_variant_list, else its window gave a filament other values than its own (looked at on 2.9.2, Dec 24 2026).
      const told = !!proj && ((Array.isArray(proj.extruder_variant_list) && proj.extruder_variant_list.length > 0) || !(Array.isArray(proj.filament_self_index) && proj.filament_self_index.length > count));
      const bambu = target.flavour === 'bambu', covered = told && filamentListsCover(proj), keepLists = bambu && !moves && covered;
      // Refused on the file as it came, before anything below changes it.
      if (count && oneValuePerFilament(proj, keepLists).unclear && !(bambu && covered)) {
        return {
          ok: false,
          code: 'unclear_filaments',
          error: 'This file lists more temperatures than filaments and doesn\u2019t say which belongs to which, so nothing was converted. Open the original file in the slicer it came from, save it again, and convert the new file.',
        };
      }
      if (proj) {
        // Before any filament moves: a number that means "its own" must not follow its filament to another slot.
        const chosen = chosenInBambuStudio(members, proj.printer_model), oneNozzle = bambu && !heldTarget(target);
        const words = oneNozzle && inBambuWords(proj, chosen, say, !studioVersion(members));
        const purge = fitPurgeTables(proj, target);
        const nozzles = fitNozzles(proj, target);
        const gcode = dropForeignGcode(proj, target);
        if (gcode.own) say.add('own_gcode');
        const linked = foreign && oneNozzle && dropPrinterParent(proj);
        // An empty list says nothing, and Bambu Studio's own files don't have one: the key goes.
        const bare = bambu && Array.isArray(proj.extruder_variant_list) && !proj.extruder_variant_list.length && delete proj.extruder_variant_list;
        if (nozzles.flow) say.add('flow_standard');
        if (purge.defaulted) say.add('purge_default');
        // The new printer's own filament code (its side fan, its air filter) isn't known here. The U1's is blank.
        if (foreign && !isU1Target(target)) say.add('filament_again');
        if (words || nozzles.changed || gcode.changed || purge.changed || linked || bare) {
          members = members.slice();
          members[at] = { name: members[at].name, data: JSON.stringify(proj, null, 4) };
        }
      }
      if (proj && bambu && !heldTarget(target)) {
        const nozzle = Number(target.nozzle) || parseFloat([].concat(proj.nozzle_diameter)[0]) || 0.4, ears = !studioVersion(members);
        members = members.map((m) => {
          if (!/(model_settings\.config|layer_config_ranges\.xml)$/i.test(m.name) || m.data == null) return m;
          const was = m.data.toString('utf8');
          const now = xmlInBambuWords(was, nozzle, say, ears);
          return now === was ? m : { name: m.name, data: now };
        });
      }
      if (count) {
        const one = oneValuePerFilament(proj, keepLists);
        if (one.config && one.config !== proj) {
          members = members.slice();
          members[at] = { name: members[at].name, data: JSON.stringify(one.config, null, 4) };
        }
      }
    }
    // Another Prusa's settings are left out of the file (printer-profiles prusaNotices).
    const notices = mode === 'retarget' && flavour === 'prusa' ? profiles.prusaNotices(prusaFacts(members), target) : [];
    // SPOOL MATCH: a loaded spool in a slot past the file's own filaments — see growForSpools.
    // Nothing to grow when the settings are left out: the filaments are picked in PrusaSlicer.
    // Not for a Bambu/Orca → PrusaSlicer project: that writes its own config, and its plan already
    // takes any slot below the tool count, the spool colours included (prusa-project plan).
    if (mode === 'retarget' && opts.growToSlots && !notices.length && !(prusaProject && prusaProject.applies(flavour, target, members))) {
      const grown = growForSpools(members, say.size ? Object.assign({}, opts, { saidBefore: [...say] }) : opts, flavour);
      if (grown) return grown;
    }
    const filaments = extractFilaments(members);
    const report = { flavour, target: target.id, targetName: target.name, mode, fieldsChanged: [], colorsRemapped: 0, warnings: [], notices: [] };
    for (const code of say) {
      const note = profiles.fileNotice(code);
      report.notices.push(note);
      report.warnings.push(note.text);
    }

    // The members themselves, not copies of their bytes: an entry that survives to the
    // end untouched still carries its `src`, and gets copied across still compressed.
    // Rewrites below replace the element with a plain { name, data }, which loses `src`
    // exactly when it should — the bytes no longer match what the source held.
    let out = members.slice();

    if (mode === 'normalize') {
      // Drop vendor-locked slicer configs; keep geometry, rels, content-types, thumbnails.
      const before = out.length;
      out = out.filter((m) => GEOMETRY.test(m.name) || /thumbnail.*\.png$/i.test(m.name) || /\.png$/i.test(m.name));
      report.fieldsChanged.push(`stripped ${before - out.length} slicer config member(s)`);
      if (target.id !== profiles.GENERIC.id) report.warnings.push('Normalized to a generic 3MF (target-specific settings not written).');
    } else if (prusaProject && prusaProject.applies(flavour, target, members)) {
      return prusaProjectBlock(members, target, opts, report);
    } else {
      // Retarget: rewrite the JSON/text settings for the target printer + optional remap.
      const n = filaments.length;
      let slotMap = Array.isArray(opts.slotMap) && opts.slotMap.length === n ? opts.slotMap : null;
      const slotPrefer = () => slotPreference(slotMap, filaments.map((f) => f.color), opts.slotSpools);
      // A slot past the file's own filaments has no colour, material or temperature to give it —
      // the picker offers the printer's slots, which can outnumber the file's colours. Moving paint
      // there wrote states and extruders past the end of filament_colour; growing every
      // per-filament array to fit would mean inventing a filament. Nothing is moved instead, and
      // the maker is told to place it in the slicer.
      // With the settings left out there is no palette to run past, only the printer's own tools.
      const slots = notices.length ? Math.max(n, target.maxColors || 0) : n;
      if (slotMap && slotMap.some((t) => !Number.isInteger(t) || t < 0 || t >= slots)) {
        const far = Math.max(...slotMap.filter(Number.isInteger)) + 1;
        report.warnings.push(`The colour assignment uses slot ${far}, but this file has only ${n} filament${n === 1 ? '' : 's'}, so colours were left in their original slots. Reassign them in your slicer.`);
        slotMap = null;
      }
      // PrusaSlicer's config can only move as a whole: every per-filament value has to split into
      // exactly one entry per filament. Worked out before anything is rewritten, so a config that
      // cannot move leaves the paint where it is too.
      let prusaReindexed = null;
      // Another printer's settings are left out, so there is nothing of theirs to move.
      if (notices.length) {
        report.settingsLeftOut = true;
        report.notices.push(...notices);
        report.warnings.push(...notices.map((x) => x.text));
        out = out.filter((m) => !CFG_PRUSA.test(m.name) && !/Prusa_Slicer_wipe_tower_information\.xml$/i.test(m.name))
          .map((m) => {
            if (!/layer_config_ranges\.xml$/i.test(m.name) || m.data == null) return m;
            const before = m.data.toString('utf8'), after = modelRangesOnly(before);
            return after === before ? m : { name: m.name, data: after };
          });
      } else if (slotMap && flavour === 'prusa') {
        const r = reindexPrusaConfig(memberText(members, CFG_PRUSA) || '', srcOfSlotMap(slotMap, n, slotPrefer()), n, slotMap);
        if (r.ok) prusaReindexed = r.text;
        else {
          report.warnings.push(`Colours were left in their original slots: this PrusaSlicer project's "${r.bad}" setting could not be matched to its ${n} filaments. Reassign the colours in PrusaSlicer.`);
          slotMap = null;
        }
      }

      // Band-swap: a cleanly vertically-banded painted model keeps ALL colours exactly by mapping each to a
      // physical head + M600 pauses (opt-in, U1 only). When active it supersedes Full Spectrum — the two are
      // mutually-exclusive colour strategies. Computed first so we skip the (expensive) FS mesh tally when
      // band-swap wins.
      const bandPlan = planBandSwap(members, filaments, target, opts);
      if (bandPlan && bandPlan.blocked) return { ok: false, code: bandPlan.blocked, error: BAND_BLOCKED[bandPlan.blocked] };
      // Full Spectrum: >4 colours → 4 physical heads + dithered mixes (Snapmaker Orca). When active it
      // fully owns the colour mapping (paint codes + config), so it supersedes the plain slotMap remap.
      const fsPlan = bandPlan ? null : planFS(members, filaments, target, opts);
      // The active paint plan (band-swap or Full Spectrum) — both expose stateMap + map with the same shape.
      const paintPlan = bandPlan || fsPlan;

      // "Merge to the nearest {n} slots" (opts.mergeToSlots): more colours than the target has
      // slots, and no mixing or swapping asked for. Folds the least-used colours into their
      // nearest-looking neighbour until they fit (fullSpectrum.reduceColors, ported from
      // bedready.io). Only for a same-family Bambu/Orca file — the JSON config is the one this
      // can reindex — and never under a manual slot map, which is the maker's own decision.
      let mergePlan = planMerge(members, filaments, target, opts, paintPlan || slotMap, flavour);

      // ── THE PLAIN COLOUR → SLOT MAP REACHES THE PAINT TOO ─────────────────────────────
      // A slot map used to reorder the filament_* arrays and nothing else. On a PAINTED model
      // the colours live in the mesh — each triangle's paint code names a filament by number —
      // and on an object-coloured one in each object's `extruder`. Neither was touched, so the
      // palette moved and the paint still pointed at the old numbers: every colour landed on
      // somebody else's slot. bedready.io's retargetThreeMF remaps all three with one map
      // (remapPaintCode / remapExtruders / stateMap, its #39); so does this now. 0 is "the
      // object's own filament" and stays 0 — the object's extruder is remapped instead.
      let plainMap = paintPlan ? null : (mergePlan ? mergePlan.map : slotMap);
      // Variable layer height travels as one of these two members; see applyVlhGuard.
      const hasVLH = members.some((mm) => VLH_MEMBER.test(mm.name));
      // The reverse of applyVlhGuard, asked for by name (`vlhGuard: 'keep-prime-tower'`; the
      // default, 'keep-layers', is the guard itself). The same key and the same three steps as
      // bedready.io (#94, src/lib/convert.ts): the tower and tree supports are left as the
      // source had them, layer_heights_profile.txt is dropped, and layer_config_ranges.xml
      // keeps its ranges and their filaments — HueForge and by-height colour files swap
      // filament there — losing only each range's own layer_height. Set where the guard would
      // have run, so it applies to exactly the files the guard does.
      let vlhDropped = false;

      // ── ALL OF THE PAINT MOVES, OR NONE OF IT ─────────────────────────────────────────
      // The mesh's paint, each object's extruder and the colour changes are rewritten together
      // or not at all, and decided BEFORE anything is written: a file whose model_settings moved
      // while its mesh could not (a host passing the mesh by name, a paint code that would not
      // re-encode, a palette that is not the config's) says two different things about the same
      // object.
      //
      // And when they cannot move, NOTHING moves — the config included. Reindexing the palette
      // and its temperatures while an object stays on extruder 1 prints that object in another
      // filament's colour at another filament's temperature (red PLA at 220 became green PETG at
      // 250), which is worse than not reassigning at all. The one safe exception is a file shown
      // to have no paint: then the config and the objects' extruders move together. A mesh that
      // never crossed into this process cannot be shown to have none, so that is refused too.
      let paintRewrites = null, paintBlocked = null;
      if (plainMap && plainMap.some((t, i) => t !== i)) {
        const proj = tryJson(memberText(members, /project_settings\.config$/i));
        const projCount = proj && Array.isArray(proj.filament_colour) ? proj.filament_colour.length : null;
        if (flavour !== 'prusa' && projCount !== n) paintBlocked = 'palette';
        else if (proj && hasVariantArrays(proj, n)) paintBlocked = 'variants';
        else if (members.some((mm) => /\.model$/i.test(mm.name) && mm.data == null)) paintBlocked = 'mesh';
        else {
          const stateMap = (st) => (st >= 1 && st <= n ? plainMap[st - 1] + 1 : st);
          paintRewrites = new Map();
          try {
            for (const mm of members) {
              if (!/\.model$/i.test(mm.name)) continue;
              const text = mm.data.toString('utf8');
              // Unpainted geometry is left as it was, still compressed — byte-identical.
              if (/(paint_color|mmu_segmentation)="/.test(text)) paintRewrites.set(mm.name, remapModelPaint(text, { stateMap }));
            }
          } catch (_) { paintBlocked = 'encode'; paintRewrites = null; } // a slot past the paint encoding, or text past V8's limit
        }
      }
      // A merge cannot leave the paint behind: states past the new slot count would point at
      // nothing. So a merge whose paint cannot move does not happen at all.
      let mergeDropped = false, slotMapDropped = false;
      if (paintBlocked && mergePlan) { mergePlan = null; plainMap = null; mergeDropped = true; }
      if (paintBlocked && slotMap) { slotMap = null; prusaReindexed = null; plainMap = null; slotMapDropped = true; }
      const plainMoves = !!paintRewrites;

      // Re-profiling only makes sense within one config family (Bambu/Orca share a JSON
      // dialect; Prusa is separate). Across families we can't produce a coherent file by
      // rewriting metadata, so we keep the colour remap but DON'T write a foreign printer
      // model into the source's config — and tell the maker to use Generic instead.
      const srcFamily = profiles.configFamily(flavour);
      const tgtFamily = profiles.configFamily(target.flavour);
      const reprofile = srcFamily !== 'generic' && srcFamily === tgtFamily;
      report.reprofile = reprofile;
      if (!reprofile && srcFamily !== 'generic') {
        report.crossFamily = true;
        report.warnings.push(`${target.name} uses a different slicer format than this file (${flavour} → ${target.flavour}). Colours were remapped, but printer settings weren't rewritten — convert to "Generic 3MF" and pick ${target.name} in your slicer instead.`);
      }

      out = out.map((m) => {
        // Band-swap / Full Spectrum: rewrite the paint codec in the mesh so each colour points at its
        // physical head (band-swap) or mixed/virtual slot (FS), and remap the XML part→extruder refs the same way.
        if (paintPlan && /\.model$/i.test(m.name)) {
          return { name: m.name, data: remapModelPaint(m.data.toString('utf8'), paintPlan) };
        }
        if (paintPlan && /model_settings\.config$/i.test(m.name) && !tryJson(m.data.toString('utf8'))) {
          // Bambu model_settings.config is XML: <metadata key="extruder" value="N"/> (1-based).
          // Each object's extruder through the plan (a mixed filament is a valid object colour);
          // its support / wall filament numbers through the plan's PHYSICAL map.
          const text = remapIndexText(m.data.toString('utf8'), physicalIndexMap(paintPlan).map, paintPlan.map);
          return { name: m.name, data: text };
        }
        if (plainMoves && paintRewrites.has(m.name)) return { name: m.name, data: paintRewrites.get(m.name) };
        if (plainMoves && m.data != null && (/custom_gcode_per_(layer|print_z)\.xml$/i.test(m.name) || /layer_config_ranges\.xml$/i.test(m.name)
          || (/(model_settings|Slic3r_PE_model)\.config$/i.test(m.name) && !tryJson(m.data.toString('utf8'))))) {
          // Bambu model_settings.config / Prusa Slic3r_PE_model.config are XML: each object's and
          // part's extruder and filament settings (1-based) follow the same map, and so do the
          // colour changes and layer ranges that name an extruder.
          const before = m.data.toString('utf8'), after = remapIndexText(before, plainMap);
          return after === before ? m : { name: m.name, data: after };
        }
        if (/project_settings\.config$/i.test(m.name) || /model_settings\.config$/i.test(m.name)) {
          const text = m.data.toString('utf8');
          const obj = tryJson(text);
          if (obj) {
            // The source's own nozzle, read before the re-profile below overwrites it.
            const srcNozzle = nozzleNumber(obj.nozzle_diameter);
            // And how many it has: the installed slicer's overlay replaces nozzle_diameter with the target's.
            const srcNozzles = Array.isArray(obj.nozzle_diameter) ? obj.nozzle_diameter.length : (obj.nozzle_diameter == null ? 0 : 1);
            // Re-profile fields (same-family only).
            if (reprofile) {
              if (target.printerModel) { obj.printer_model = target.printerModel; report.fieldsChanged.push('printer_model'); }
              // Use the printer's EXACT library preset name (e.g. "Snapmaker U1 (0.4 nozzle)") so the
              // slicer matches it to an installed printer instead of flagging a "customized" preset.
              if (target.printerSettingsId || target.printerModel) obj.printer_settings_id = target.printerSettingsId || target.printerModel;
              if (target.nozzle) obj.nozzle_diameter = Array.isArray(obj.nozzle_diameter) ? obj.nozzle_diameter.map(() => String(target.nozzle)) : String(target.nozzle);
              // Prefer the printer's exact build-plate polygon when the profile carries it (keeps the
              // plate layout correct); otherwise derive a rectangle from the bed size.
              if (target.printableArea) {
                obj.printable_area = target.printableArea.slice();
                report.fieldsChanged.push('printable_area');
                const high = target.printableHeight || (target.bed && target.bed.z);
                if (high) { obj.printable_height = String(high); report.fieldsChanged.push('printable_height'); }
              } else if (target.bed) {
                const { x, y, z } = target.bed;
                obj.printable_area = [`0x0`, `${x}x0`, `${x}x${y}`, `0x${y}`];
                report.fieldsChanged.push('printable_area');
                if (z) { obj.printable_height = String(z); report.fieldsChanged.push('printable_height'); }
              }
              // Where it can't print is the new printer's too: a P1S's front-left corner is none of an A1's.
              if (foreign) {
                const none = !target.bedExclude, had = [].concat(obj.bed_exclude_area || []).length > 0;
                if (!none || had) obj.bed_exclude_area = none ? [] : target.bedExclude.slice();
              }
            }
            // Overlay the real machine + process settings (from the installed slicer) so the printer
            // G-code and print settings are native — runs before Full Spectrum so mix keys win.
            const native = /project_settings\.config$/i.test(m.name) && target.flavour === 'orca' && applyOrcaNative(obj, opts, target, report);
            // The process's printer list, the U1's own G-code and idle heads (bedready.io #137, #138).
            if (reprofile && /project_settings\.config$/i.test(m.name) && (target.flavour === 'orca' || target.flavour === 'bambu')) {
              applyPrinterIdentity(obj, target, !!native, srcNozzles, report);
            }
            // Widths and layer heights follow a changed nozzle — unless the installed slicer's
            // process preset was just overlaid, which is already the target nozzle's own.
            if (reprofile && native !== 'process' && target.nozzle && /project_settings\.config$/i.test(m.name)) {
              // With the machine overlaid, max/min_layer_height are already the target machine's own.
              applyNozzleFit(obj, srcNozzle, Number(target.nozzle), report, { limits: native !== 'machine' });
            }
            // Band-swap / Full Spectrum own the colour mapping (only meaningful on project_settings, which
            // holds the filament palette + mixed-filament keys); otherwise apply the plain colour→slot remap.
            if (bandPlan && /project_settings\.config$/i.test(m.name)) {
              applyBandSwapConfig(obj, bandPlan, n, report);
            } else if (fsPlan && /project_settings\.config$/i.test(m.name)) {
              applyFullSpectrumConfig(obj, fsPlan, n, report, opts);
            } else if (mergePlan && /project_settings\.config$/i.test(m.name)) {
              applyMergeConfig(obj, mergePlan, n, report);
            } else if (slotMap && !paintPlan) {
              // Every per-filament setting and every filament number moves with its colour.
              report.colorsRemapped += reindexFilamentJson(obj, srcOfSlotMap(slotMap, n, slotPrefer()), n, slotMap);
            }
            // Snapmaker Orca rejects a few Bambu enum spellings — normalise them so it opens clean.
            if (/project_settings\.config$/i.test(m.name) && target.flavour === 'orca') {
              applyOrcaValueSafety(obj, report, isSnapmakerOrca(target));
              applyOrcaFilaments(obj, opts, report); // real Orca filament presets (+ per-slot picks)
              if (hasVLH && isSnapmakerOrca(target)) {
                if (opts.vlhGuard === 'keep-prime-tower') vlhDropped = true;
                else if (opts.vlhGuard === 'keep-layers' || !opts.keepPrimeTowerVlh) applyVlhGuard(obj, report);
              }
            }
            return { name: m.name, data: JSON.stringify(obj, null, 4) };
          }
          return m;
        }
        if (/slice_info\.config$/i.test(m.name) && slotMap) {
          // Renumber/reorder <filament id=".." color=".."> by the slot map (text-level).
          const text = m.data.toString('utf8');
          const tags = [];
          const re = /<filament\b[^>]*>/g; let mm;
          while ((mm = re.exec(text))) tags.push(mm[0]);
          if (tags.length === n) {
            const reordered = srcOfSlotMap(slotMap, n, slotPrefer()).map((j) => tags[j]).map((tag, i) =>
              tag.replace(/id="\d+"/i, `id="${i + 1}"`));
            let k = 0;
            const next = text.replace(/<filament\b[^>]*>/g, () => reordered[k++] || '');
            report.colorsRemapped += 1;
            return { name: m.name, data: next };
          }
          return m;
        }
        if (CFG_PRUSA.test(m.name)) {
          let text = m.data.toString('utf8');
          // iniSet keeps each line's own prefix: PrusaSlicer writes `; key = value`, and a
          // writer anchored on the bare key changed nothing in a real file while every one
          // of these fields was still reported as rewritten. A field is reported only when
          // the line was really there to rewrite.
          const set = (key, value, field) => {
            const r = iniSet(text, key, value);
            text = r.text;
            if (r.hit && field) report.fieldsChanged.push(field);
            return r.hit;
          };
          if (reprofile) {
            if (target.printerModel) set('printer_model', target.printerModel, 'printer_model');
            // The exact preset name and its variant, when the profile carries them — for the
            // reason the Bambu branch writes printer_settings_id: PrusaSlicer matches a project to
            // an installed printer by name, and a stale "Original Prusa MK3S" keeps the old one.
            if (target.printerSettingsId) set('printer_settings_id', target.printerSettingsId, 'printer_settings_id');
            if (target.printerVariant) set('printer_variant', target.printerVariant, 'printer_variant');
            // One value PER EXTRUDER, as many as the line already had: PrusaSlicer counts a
            // project's extruders from this list, so writing a single `0.4` over an MMU's
            // `0.4,0.4,0.4,0.4,0.4` would quietly turn a five-colour project into one.
            if (target.nozzle) {
              const srcNozzle = nozzleNumber(iniValue(text, 'nozzle_diameter'));
              set('nozzle_diameter', (old) => (old ? old.split(',').map(() => target.nozzle).join(',') : String(target.nozzle)), 'nozzle_diameter');
              text = applyNozzleFitIni(text, srcNozzle, Number(target.nozzle), report);
            }
            if (target.bed) {
              const { x, y, z } = target.bed;
              set('bed_shape', `0x0,${x}x0,${x}x${y},0x${y}`, 'bed_shape');
              if (z) set('max_print_height', String(z), 'max_print_height');
            }
          }
          if (slotMap && prusaReindexed != null) {
            // Every per-filament option, extruder_colour, the wiping volumes and the *_extruder
            // settings, together (reindexPrusaConfig). Checked on the source up front; the
            // re-profile above touched only printer and process keys, so it still holds here.
            const r = reindexPrusaConfig(text, srcOfSlotMap(slotMap, n, slotPrefer()), n, slotMap);
            if (r.ok && r.text !== text) { text = r.text; report.colorsRemapped += 1; }
          }
          return { name: m.name, data: text };
        }
        return m;
      });

      if (vlhDropped) {
        const PROFILE = /(^|\/)layer_heights_profile\.txt$/i, RANGES = /(^|\/)layer_config_ranges\.xml$/i;
        const gone = [];
        out = out.filter((mm) => { if (!PROFILE.test(mm.name)) return true; gone.push(mm.name); return false; });
        out = out.map((mm) => {
          if (!RANGES.test(mm.name) || mm.data == null) return mm;
          const before = mm.data.toString('utf8'), after = dropRangeLayerHeights(before);
          if (after === before) return mm;
          gone.push(mm.name + ' (layer_height)');
          return { name: mm.name, data: after };
        });
        report.vlhDropped = gone;
        report.fieldsChanged.push('variable_layer_height');
        report.warnings.push('This model uses variable layer height, which Snapmaker Orca cannot slice with a prime tower or tree supports. As asked, the prime tower and supports were kept and the variable layer height was removed: the model prints at its own layer height throughout. Height ranges keep their other settings, filament changes included.');
      }

      // A foreign producer string makes Orca load geometry only — see forceOrcaGenerator.
      const signs = target.flavour === 'orca' ? forceOrcaGenerator : target.flavour === 'bambu' && !heldTarget(target) ? forceBambuGenerator : null;
      if (reprofile && signs) {
        const ri = out.findIndex((mm) => /(^|\/)3D\/3dmodel\.model$/i.test(mm.name));
        const fixed = ri >= 0 ? signs(out[ri]) : null;
        if (fixed) {
          // With what the host measured of it (`boxes`, `unit`): the centring below asks for them.
          const { name, boxes, unit } = out[ri];
          out[ri] = Array.isArray(boxes) ? { name, data: fixed.text, boxes, unit } : { name, data: fixed.text };
          report.producerRewritten = fixed.from;
          report.fieldsChanged.push('Application');
        }
      }

      // The last word: on the filaments, after they were merged, moved or grown, and on the widths, now
      // that the nozzle is the target's.
      if (reprofile && target.flavour === 'bambu' && !heldTarget(target)) {
        const at = out.findIndex((mm) => /(^|\/)project_settings\.config$/i.test(mm.name));
        const cfg = at >= 0 && out[at].data != null ? tryJson(out[at].data.toString('utf8')) : null;
        if (cfg) {
          const was = JSON.stringify(cfg);
          nameFilamentEntries(cfg);
          orcaValuesInBambu(cfg, parseFloat([].concat(cfg.nozzle_diameter)[0]) || 0.4);
          if (JSON.stringify(cfg) !== was) out[at] = { name: out[at].name, data: JSON.stringify(cfg, null, 4) };
        }
      }

      // The plates and their towers onto the new bed. Last: the bed, the tower's width and its brim are
      // the target's by now.
      if (reprofile) {
        const was = members.find((mm) => /project_settings\.config$/i.test(mm.name));
        centrePlates(out, target, was && was.data != null ? tryJson(was.data.toString('utf8')) : null, report);
      }

      // Band-swap: the M600 pauses at each manual-swap height, next to the pauses and colour changes the
      // file came with (its colour changes follow each colour to its head).
      if (bandPlan) {
        const STOPS = /Metadata\/custom_gcode_per_layer\.xml$/i;
        const own = memberText(out, STOPS), hasOwn = !!own && /<layer\b/.test(own);
        // The layers it was made with and the ones it will print with: another nozzle or preset changes
        // them, and a height profile, ranges or an object's own height make them uneven.
        const made = printedLayers(members), printed = printedLayers(out), span = printed.span;
        const plan = bandPlan.pausesFor(printed);
        bandPlan.instructions = plan.instructions;
        // A pause that may land on any layer is worse than none: also with a single swap.
        if (span === null && plan.instructions.length) return { ok: false, code: 'band_heights_unread', error: BAND_HEIGHTS_UNREAD };
        const moved = swapHeightsMoved(out, plan.instructions); // the target's own settings are in by now
        if (moved) return { ok: false, code: moved, error: BAND_BLOCKED[moved] };
        // Seen before anything is saved: the host asks, and converts again with `leaveOutStops`.
        if (span === null && hasOwn && !opts.leaveOutStops) {
          return { ok: false, code: 'stops_unread_ask', vars: {}, error: 'Khayt can\u2019t read the layer heights in this file, so it can\u2019t tell whether the file\u2019s own pauses and colour changes fall on the same layer as a filament change. They would all be left out of the converted file.' };
        }
        const stops = swapPauses.mergeOwnStops(plan.customGcodeXml, span === null || !hasOwn ? null : remapIndexText(own, bandPlan.map), plateIds(members),
          printed.layerHeight || bandPlan.layerHeight, span === null ? Infinity : swapPauses.layerReach(made, printed, span));
        if (stops.lost.length && !opts.leaveOutStops) {
          const z = stops.lost.join(', ');
          return { ok: false, code: 'stop_lost_ask', vars: { z }, error: `A colour change or G-code in this file falls on or right next to the layer of a filament change. A layer can hold only one, so it would be left out of the converted file. Height: ${z} mm.` };
        }
        out = out.filter((m) => !STOPS.test(m.name));
        out.push({ name: 'Metadata/custom_gcode_per_layer.xml', data: stops.xml });
        const tell = [];
        if (stops.kept && bandPlan.instructions.length) tell.push('own_stops_kept');
        if (stops.joined.length) tell.push('stop_joined:' + stops.joined.join(', '));
        if (stops.lost.length) tell.push('stop_lost:' + stops.lost.join(', '));
        if (span === null && hasOwn) tell.push('stops_left_out');
        if (stops.close) tell.push('swaps_close:' + stops.close.join(', '));
        if (stops.unplaced) tell.push('stops_no_plate');
        if (plan.wrong.length) tell.push('swap_colour_off:' + plan.wrong.join(', '));
        if (span && plan.instructions.length && swapPauses.layerReach(printed, printed, span)) tell.push('swaps_uneven');
        for (const code of tell) {
          const note = profiles.fileNotice(code);
          report.notices.push(note);
          report.warnings.push(note.text);
        }
      }

      if (flavour === 'generic') report.warnings.push('Source slicer not recognized — geometry preserved, but no colour/printer settings were found to rewrite.');
      if (bandPlan) {
        const sw = bandPlan.instructions.length;
        report.warnings.push(`Colour-banded model: kept all ${n} colours exactly by mapping them onto ${bandPlan.heads} heads` +
          (sw ? ` with ${sw} manual filament swap(s) — M600 pauses were added at the swap heights. Load the head colours shown and swap the spool when ${target.name} pauses.` : ' — no manual swaps needed (fits the heads).'));
      } else if (fsPlan) {
        report.warnings.push(`Full Spectrum: kept ${target.maxColors} filaments physical and reproduced ${n - target.maxColors} extra colour(s) as ${fsPlan.mixDefs.length} dithered mix(es). Load the ${target.maxColors} head colours shown; ${target.name} prints the rest by mixing.`);
      } else if (mergePlan && mergePlan.plate) { // ONE PLATE'S OWN COLOURS
        const k = mergePlan.plate.used.length;
        report.plateColours = { used: mergePlan.plate.used.map((i) => i + 1), slots: mergePlan.colors.slice(), merged: mergePlan.plate.merged };
        report.warnings.push(mergePlan.plate.merged
          ? `This plate uses ${k} colours of its own, more than the ${mergePlan.colors.length} slots of ${target.name}: the least-used now print in the closest-looking slot. Check the colours in your slicer before printing.`
          : `This plate uses ${k} of the project's ${n} colours, now in slot${k === 1 ? '' : 's'} 1${k > 1 ? `–${k}` : ''} of ${target.name}. Load those spools for this plate.`);
      } else if (mergePlan && mergePlan.spool) { // SPOOL MATCH
        report.warnings.push(`Matched ${n} colours to the spools loaded in ${mergePlan.colors.length} slot${mergePlan.colors.length === 1 ? '' : 's'} of ${target.name}. Check the colours in your slicer before printing.`);
      } else if (mergePlan) {
        // Named: which colour went into which, and how "least used" was measured (by printed area;
        // by colour alone when the model could not be measured). The convert sheet shows the pairs.
        const named = Array.isArray(mergePlan.merges) && mergePlan.merges.length
          ? ` ${mergePlan.merges.map((x) => `${mergeColourWords(x.from, x.fromFilament)} now prints as ${mergeColourWords(x.into, x.intoFilament)}`).join('; ')}.` : '';
        const how = mergePlan.measure === 'area' || mergePlan.measure === 'volume' ? `the colours used least, by printed ${mergePlan.measure}, print in the closest-looking colour kept`
          : mergePlan.measure === 'triangles'
            ? 'the colours used least, by how many triangles they cover (the model is too large to measure), print in the closest-looking colour kept'
            : 'chosen by colour alone, because this app could not measure how much of the model each colour covers';
        report.warnings.push(`Merged ${n} colours into ${mergePlan.colors.length} for ${target.name}: ${how}.${named} Check that a colour you need on its own was kept.`);
      } else if (target.maxColors && n > target.maxColors) {
        report.warnings.push(`Source uses ${n} colours but ${target.name} supports ${target.maxColors}. Extra colours will need manual mapping in your slicer.`);
      }
      if (paintBlocked) {
        // Why, in words that fit a file whether it is painted or coloured per object.
        const why = {
          mesh: 'this app could not read the model to move its colours with them',
          palette: 'the file\'s colour list does not match its filament settings',
          variants: 'this file keeps several values per filament (one per nozzle type), which this converter does not reorder yet',
          encode: 'the model\'s colour data could not be rewritten for the new slots',
        }[paintBlocked];
        if (mergeDropped) report.warnings.push(`Colours were not merged: ${why}. ${target.name} supports ${target.maxColors} colours — map the extra ones in your slicer.`);
        if (slotMapDropped) report.warnings.push(`Colours were left in their original slots: ${why}. Reassign them in your slicer${paintBlocked === 'mesh' ? ', or convert the file in Khayt' : ''}.`);
      }
      // ── SPOOL MATCH: a match the maker asked for applies whole, or nothing is written ──
      // Every reason above that leaves the colours where they were (a slot past the file's
      // filaments, a Prusa setting that would not split, paint that could not move, a file
      // whose palette is not its config's) still leaves a file — which is right for a hand-made
      // slot map and wrong for "print with what's loaded", where the maker would load the
      // spools the screen showed and print the colours in the wrong slots. So that request
      // (spoolStrict) is refused, with the converter's own reasons, and the screen shows them.
      if (opts.spoolStrict && !paintPlan) {
        const askedMerge = !!opts.spoolMerge;
        const askedMap = Array.isArray(opts.slotMap) && opts.slotMap.some((t, i) => t !== i);
        if ((askedMerge && !mergePlan) || (!askedMerge && askedMap && !slotMap)) {
          return { ok: false, refused: 'spool-match', warnings: report.warnings.slice(),
            error: `The spool match was not applied, so nothing was converted. ${report.warnings.join(' ')}`.trim() };
        }
      }
      // ── end SPOOL MATCH ──
      const bounds = computeBounds(members);
      if (bounds) { report.bounds = bounds; for (const w of fitWarnings(bounds, target)) report.warnings.push(w); }
      report.fieldsChanged = [...new Set(report.fieldsChanged)];
      // A purge matrix of exactly n x n (see fitFlushMatrix), and the U1's machine G-code never
      // declared as the user's own (see undeclareU1Machine), on the final config.
      if (target.flavour === 'orca') {
        out = out.map((m) => {
          if (!/(^|\/)project_settings\.config$/i.test(m.name) || m.data == null) return m;
          const o = tryJson(typeof m.data === 'string' ? m.data : m.data.toString('utf8'));
          if (!o) return m;
          const fitted = fitFlushMatrix(o, target, report);
          const undeclared = isU1Target(target) && undeclareU1Machine(o);
          return fitted || undeclared ? { name: m.name, data: JSON.stringify(o) } : m;
        });
      }
      if (foreign && (target.flavour === 'orca' || target.flavour === 'bambu')) {
        out = out.map((m) => {
          const o = /(^|\/)project_settings\.config$/i.test(m.name) && m.data != null ? tryJson(m.data.toString('utf8')) : null;
          if (!o) return m;
          declareFilamentGcode(o);
          // The slicers list what is declared in a "Modified G-code" window, from the second filament on
          // (PresetBundle::validate_presets). It can't go: without it OrcaSlicer writes the old printer's
          // code back, and with the U1's own filament named instead it refused 3 of 13 real files ("machine_start_gcode
          // Parsing error", Dec 23 2026). So the maker is told it is expected.
          if (filamentCount(o) > 1 && !report.notices.some((n) => n.code === 'gcode_expected')) {
            const note = profiles.fileNotice('gcode_expected');
            report.notices.push(note);
            report.warnings.push(note.text);
          }
          return { name: m.name, data: JSON.stringify(o, null, 4) };
        });
      }
      // Bambu text editable in an Orca-family slicer (see addOrcaEditableText). After every other
      // rewrite of model_settings.config, on the text it ends up with. Bambu targets read text_info.
      if (flavour === 'bambu' && target.flavour === 'orca') {
        const byName = new Map(out.map((m) => [String(m.name).replace(/^\//, '').toLowerCase(), m]));
        const textOf = (name) => {
          const m = byName.get(String(name).replace(/^\//, '').toLowerCase());
          return m && m.data != null ? (typeof m.data === 'string' ? m.data : m.data.toString('utf8')) : null;
        };
        out = out.map((m) => {
          if (!/(^|\/)model_settings\.config$/i.test(m.name) || m.data == null) return m;
          const r = addOrcaEditableText(textOf(m.name), textOf);
          if (!r.count) return m;
          report.editableText = r.count;
          return { name: m.name, data: r.xml };
        });
      }
    }

    return { ok: true, members: foreign ? dropOldFigures(out) : out, report };
  }

  // ── BAMBU/ORCA → A PRUSASLICER PROJECT ───────────────────────────────────────────────────────
  // A Bambu/Orca source aimed at a Prusa whose exact preset name is known is no longer "a different
  // slicer format, use Generic": lib/prusa-project.js writes a PrusaSlicer project with the paint on
  // the right tools (and ColorMix blends on the INDX). Self-contained so the rest of the retarget
  // path is untouched; it refuses rather than write a project whose colours and paint disagree.
  function prusaProjectCtx(members) {
    return {
      tallyUsage: (k) => tallyPaintUsage(members, k),
      plateCount: (() => { try { return (extractPlates(members) || []).length; } catch (_) { return 0; } })(),
    };
  }
  function prusaProjectBlock(members, target, opts, report) {
    const r = prusaProject.convertMembers(members, target, opts, prusaProjectCtx(members));
    if (!r.ok) return opts.spoolStrict ? Object.assign({ refused: 'spool-match' }, r) : r;
    Object.assign(report, r.report, { reprofile: false, warnings: report.warnings.concat(r.report.warnings) });
    const bounds = computeBounds(members);
    if (bounds) { report.bounds = bounds; for (const w of fitWarnings(bounds, target)) report.warnings.push(w); }
    return { ok: true, members: r.members, report };
  }

  /**
   * The Prusa project plan for the converter's preview: tools used, merges, blends and warnings, or
   * why it cannot be done. `{ available:false }` when the source/target pair is not this path.
   */
  function prusaPreview(buf, opts = {}) {
    const members = readMembers(buf);
    if (!members.length) return { available: false };
    const custom = opts.targetProfile && typeof opts.targetProfile === 'object' && opts.targetProfile.id
      ? profiles.customProfile(opts.targetProfile) : null;
    const target = custom || profiles.getProfile(opts.targetId) || profiles.GENERIC;
    if (!prusaProject || !prusaProject.applies(detectFlavour(members), target, members)) return { available: false };
    const p = prusaProject.plan(members, target, opts, prusaProjectCtx(members));
    if (!p.ok) return { available: true, ok: false, error: p.error, targetName: target.name };
    return {
      available: true, ok: true, targetName: target.name, tools: p.tools, colours: p.colours, types: p.types,
      srcColours: p.srcColours, map: p.map, blends: p.blends, predicted: p.predicted, toolsUsed: p.toolsUsed,
      merged: p.merged, colorMix: p.colorMix, colorMixCapable: !!target.prusaColorMix, warnings: p.warnings,
    };
  }

  function convert(buf, opts = {}) {
    const members = readMembers(buf);
    const planned = convertMembers(members, opts);
    if (!planned.ok) return planned;
    const { members: out, report } = planned;
    // A PrusaSlicer config this conversion rewrote must still hold one value (or one per filament)
    // in every per-filament and per-extruder option, colours separated the way PrusaSlicer reads
    // them. A file that fails that is not "converted with a warning"; it is not written.
    {
      const outCfg = out.find((m) => CFG_PRUSA.test(m.name) && m.data != null);
      const t = outCfg ? (typeof outCfg.data === 'string' ? outCfg.data : outCfg.data.toString('utf8')) : null;
      const bad = t != null && t !== memberText(members, CFG_PRUSA) ? prusaVectorProblem(t) : null;
      if (bad) return { ok: false, error: `The PrusaSlicer settings this conversion would write do not agree with each other ("${bad}" does not hold one value per filament), so nothing was converted.` };
    }
    // The self-check below needs the target and the source's colours. The
    // target is worked out the SAME WAY the conversion did, not looked up by
    // the id in the report: a caller can hand in a whole custom profile, and
    // `getProfile` does not know about one — it would fall back to GENERIC and
    // check the colour count against the wrong `maxColors`. Nothing in the
    // suite covers that combination, which is exactly why it is written out.
    const custom = opts.targetProfile && typeof opts.targetProfile === 'object' && opts.targetProfile.id
      ? profiles.customProfile(opts.targetProfile) : null;
    const target = custom || profiles.getProfile(opts.targetId) || profiles.GENERIC;
    const filaments = extractFilaments(members);
    const mode = report.mode;

    const zipped = zipWrite.writeZip(out.map((m) => (m.src ? { name: m.name, raw: m.src } : { name: m.name, data: m.data })));
    if (!zipped) return { ok: false, error: 'Failed to repackage the 3MF.' };

    // Output self-check: re-open the file we just wrote and confirm it still parses with its
    // geometry (and, on a retarget, its colours) intact — cheap insurance behind the "it
    // always opens" guarantee. A failure is surfaced as a warning, not a hard error.
    try {
      const back = analyze(zipped);
      // Full Spectrum / band-swap reduce the palette to the physical heads (FS mixes are virtual; band-swap
      // folds colours onto heads), so the round-trip colour count is the target's slot count, not the source's.
      const expectColours = report.prusaProject ? report.prusaProject.tools // one colour per tool
        : (report.fullSpectrum || report.bandSwap) ? (target.maxColors || filaments.length)
        : report.colorsMerged ? report.colorsMerged.to
        : report.colorsGrown ? report.colorsGrown.to : filaments.length; // colorsGrown: SPOOL MATCH
      const coloursOk = mode === 'normalize' || report.settingsLeftOut ? true : back.colorCount === expectColours;
      report.verified = !!(back && back.ok && back.hasGeometry && coloursOk);
    } catch (_) { report.verified = false; }
    if (report.verified === false) report.warnings.push('The converted file could not be re-validated — open it in your slicer to check before printing.');

    return { ok: true, buffer: zipped, report };
  }

  /**
   * Preview a Full Spectrum plan for the UI: which filaments load physically and how each extra colour
   * is reproduced as a mix. Returns { available:false } when FS doesn't apply (≤ slots, no palette,
   * non-Orca target). Pure read — no file is written.
   */
  function fsPreview(buf, opts = {}) {
    return fsPreviewMembers(readMembers(buf), opts);
  }

  /** `fsPreview`, from members already read (the Mac's own zip; see `convertMembers`). */
  function fsPreviewMembers(members, opts = {}) {
    if (!members.length) return { available: false };
    const custom = opts.targetProfile && typeof opts.targetProfile === 'object' && opts.targetProfile.id
      ? profiles.customProfile(opts.targetProfile) : null;
    const target = custom || profiles.getProfile(opts.targetId) || profiles.GENERIC;
    const filaments = extractFilaments(members);
    if (!target.supportsMixedFilament || !(target.maxColors >= 2) || filaments.length <= target.maxColors) {
      return { available: false, colours: filaments.length, slots: target.maxColors || null };
    }
    const plan = planFS(members, filaments, target, { fullSpectrum: true, fsPhysical: opts.fsPhysical, fsPhysicalHex: opts.fsPhysicalHex });
    if (!plan) return { available: false, colours: filaments.length, slots: target.maxColors };
    const heads = plan.physical.map((srcI, k) => ({ slot: k + 1, srcIndex: srcI, hex: plan.physicalHex[k] }));
    const mixes = plan.extras.map((e) => ({
      srcHex: e.srcHex, resultHex: e.resultHex, deltaE: Math.round(e.deltaE * 10) / 10,
      ids: e.recipe.ids, weights: e.recipe.weights, kind: e.recipe.kind,
    }));
    return { available: true, slots: target.maxColors, colours: filaments.length, targetName: target.name, heads, mixes };
  }

  /**
   * Read-only analysis: is this a cleanly VERTICALLY colour-banded model that a swap-capable printer
   * (e.g. the Snapmaker U1) can print with EXACT colours via manual filament-swap pauses — instead of
   * Full-Spectrum mixing? Extracts the painted mesh through the shared reader (object/part colouring +
   * paint codes resolved), runs the band detector, and — when banded with more colours than heads —
   * builds the swap plan (pause heights + a ready custom_gcode_per_layer.xml). Pure; writes nothing.
   * @param {Buffer} buf source 3MF
   * @param {{ heads?:number, pauseGcode?:string }} [opts] heads = physical toolheads (default 4)
   * @returns {{ available:boolean, banded?:boolean, reason?:string, colorCount?:number, bands?:object[],
   *            manualSwaps?:number, changeHeights?:number[], instructions?:object[], customGcodeXml?:string,
   *            purity?:number, palette?:string[] }}
   */
  function analyzeColorBands(buf, opts = {}) {
    if (!colorBands || !mfMesh || !mfMesh.extractMeshFromMembers) return { available: false };
    return analyzeColorBandsMembers(readMembers(buf), opts);
  }

  /** `analyzeColorBands`, from members already read (the Mac's own zip; see `convertMembers`). */
  function analyzeColorBandsMembers(members, opts = {}) {
    if (!colorBands || !mfMesh || !mfMesh.extractMeshFromMembers) return { available: false };
    if (!members.length) return { available: false };
    let mesh;
    try { mesh = mfMesh.extractMeshFromMembers(members); } catch (_) { return { available: false }; }
    if (!mesh || !mesh.faceState || !mesh.faceState.length) return { available: false };
    const baseState = mesh.baseState >= 1 ? mesh.baseState : 1;
    // Per plate — see planBandSwap; for the heads the plan below is for (which plates can share a swap).
    const plan = colorBands.detectColorBandsForMesh(mesh, baseState, opts.heads && opts.heads > 0 ? { heads: opts.heads } : undefined);
    const palette = Array.isArray(mesh.palette) ? mesh.palette.slice() : [];
    const base = {
      available: true,
      banded: plan.banded,
      reason: plan.reason,
      colorCount: plan.colorCount,
      bands: plan.bands,
      manualSwaps: plan.manualSwaps,
      changeHeights: plan.changeHeights,
      purity: Math.round(plan.purity * 1000) / 1000,
      sampled: !!mesh.sampled,
      palette,
    };
    if (!plan.banded || !swapPauses || !swapPauses.buildBandSwapPlan) return base;
    // Layer height (mm) for pause placement — from the source project settings when available.
    const { layerHeight, firstLayer, span } = printedLayers(members);
    const pauseGcode = opts.pauseGcode || 'M600';
    // heads = physical toolheads (default 4 = U1). heads:1 → a single-extruder M600 plan: a swap at every
    // colour change, so any pause-capable printer can print a vertically-banded multicolour file.
    const heads = opts.heads && opts.heads > 0 ? opts.heads : undefined;
    const swap = swapPauses.buildBandSwapPlan(plan.bands, palette, pauseGcode, layerHeight, baseState, heads, { firstLayer, span, strays: plan.strays });
    return Object.assign(base, {
      heads: heads || swapPauses.N_PHYSICAL,
      swaps: swap.instructions.length,
      manualSwaps: swap.instructions.length,
      // Why it can't be offered: the code of its sentence, the one `convert` refuses with. One head prints
      // everything in one colour at a time, so a filament of its own is no reason there.
      blocked: span === null && swap.instructions.length ? 'band_heights_unread'
        : heads !== 1 && ownFilamentClash(members, swap.headOf, swap.instructions) ? 'band_own_filament' : swapHeightsMoved(members, swap.instructions),
      instructions: swap.instructions,
      customGcodeXml: pausesForEveryPlate(swap.customGcodeXml, plateIds(members)),
      headOf: [...swap.headOf.entries()].map(([state, head]) => ({ state, head })),
    });
  }

  const api = { heightsByPlace, UNCLEAR_HEIGHTS, analyze, analyzeMembers, convert, convertMembers, addOrcaEditableText, ensureFlushMatrix, fitFlushMatrix, fitPurgeTables, fitNozzles, dropForeignGcode, dropForeignMembers, dropOldFigures, fitPrimeTower, planCentring, excludedAreas, undeclareU1Machine, U1_NEVER_DECLARED, fsPreview, fsPreviewMembers, prusaPreview, analyzeColorBands, analyzeColorBandsMembers, readMembers, detectFlavour, extractFilaments, extractMeta, computeBounds, countTriangles, measureMesh, extractTriangles, extractTrianglesWithPaint, extractPlates, plateOf, platePalettes, fitWarnings, oneValuePerFilament, filamentListsCover, UNIT_MM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof globalThis !== 'undefined') global.KhaytMfConvert = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
