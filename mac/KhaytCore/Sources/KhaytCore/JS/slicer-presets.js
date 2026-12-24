'use strict';
/**
 * The printer, process and filament an Orca/Bambu-family slicer needs to slice a BARE model.
 *
 * ── WHY ───────────────────────────────────────────────────────────────────
 *
 * A project 3MF carries its own settings and slices with `--slice 0`. A bare
 * model — an STL, an OBJ, a 3MF with only a mesh in it — does not, and the
 * forks then fall back to built-in defaults that fail their own validation
 * ("Relative extruder addressing requires resetting the extruder position at
 * each layer… Add G92 E0 to layer_gcode", Snapmaker Orca, exit 205). Bambu
 * Studio slices it but weighs it at 0.00 g. So a customer's STL could not be
 * quoted from a slicer at all (#1778, after #1737).
 *
 * The answer the shop would give is "the printer I last used in that slicer".
 * Every fork records it in its app config (`presets.machine`); Bambu Studio
 * also records the process and the filaments. What a fork does not record,
 * the machine preset names (`default_print_profile`, `default_filament_profile`)
 * — but those names are not always real files (Snapmaker's U1 names
 * "0.20 Standard @…" where the file is "0.20mm Standard @…"), and the CLI
 * refuses a process whose `compatible_printers` does not list the machine
 * ("process not compatible with printer"). So a candidate is accepted on the
 * same test the slicer applies, and the declared default only breaks ties.
 *
 * Presets are flattened along `inherits` (child wins) and handed to the CLI as
 * `--load-settings "machine.json;process.json" --load-filaments "filament.json"`.
 *
 * ── SHAPE ─────────────────────────────────────────────────────────────────
 *
 * Pure: the filesystem arrives as `io` ({ readText(p), listDir(p), isFile(p),
 * join(...parts) }), so the Mac app can drive the same rules with its own
 * file access, and tests can hand it a tree in memory.
 */
(function (global) {
  const KINDS = ['machine', 'process', 'filament'];
  const MAX_INHERITS = 12;
  const PROTO = new Set(['__proto__', 'constructor', 'prototype']);

  /** A preset name is a bare file stem: no separators, no traversal. */
  function isSafeName(name) {
    const s = String(name || '');
    return !!s && s.length <= 200 && !/[\\/]/.test(s) && s.indexOf('..') < 0 && !/[\0]/.test(s);
  }

  /** An Orca/Bambu app config: JSON, sometimes followed by a "# MD5 checksum …" line. */
  function parseAppConfig(text) {
    const s = String(text || '');
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
  }

  /** What the slicer last used: { machine, process, filaments[] } (any may be empty). */
  function lastUsed(conf) {
    const p = (conf && conf.presets) || {};
    let fil = p.filaments;
    if (typeof fil === 'string') { try { fil = JSON.parse(fil); } catch (_) { fil = [fil]; } }
    return {
      machine: typeof p.machine === 'string' ? p.machine : '',
      process: typeof p.process === 'string' ? p.process : (typeof p.print === 'string' ? p.print : ''),
      filaments: Array.isArray(fil) ? fil.filter((x) => typeof x === 'string' && x) : [],
    };
  }

  /**
   * Every directory a preset of `kind` can sit in, most specific first: the
   * shop's own (user/<id>/<kind>), the slicer's synced copy (system/<Vendor>/<kind>),
   * then the app's bundled profiles (<Vendor>/<kind>). With `near`, a folder of these: that one first,
   * then the rest of its maker's. Elegoo, FlyingBear and InfiMech keep some printers one folder deeper.
   */
  function presetDirs(io, roots, kind, near) {
    const homes = [];
    const sub = (dir) => { try { return io.listDir(dir) || []; } catch (_) { return []; } };
    const add = (home) => homes.push([home].concat(sub(home).filter((n) => !/\./.test(n)).map((n) => io.join(home, n))));
    if (roots.user) for (const id of sub(roots.user)) add(io.join(roots.user, id, kind));
    for (const base of [roots.system, roots.bundled]) {
      if (!base) continue;
      for (const vendor of sub(base)) if (!/\.(opc|json)$/i.test(vendor)) add(io.join(base, vendor, kind));
    }
    const own = near ? homes.find((h) => h.indexOf(near) >= 0) : null;
    return (own ? [near].concat(own) : near ? [near] : []).concat(...homes);
  }

  function readPreset(io, file) {
    try {
      // Some vendor files start with a UTF-8 byte-order mark (Snapmaker's
      // fdm_process_common, which every U1 process inherits). JSON.parse
      // refuses it, and every U1 process then looked missing (#2485 found the
      // same in the converter's orca-db).
      const j = JSON.parse(String(io.readText(file)).replace(/^\uFEFF/, ''));
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
    } catch (_) { return null; }
  }

  /**
   * The file a preset name stands for: { own, dir }, or null. `near` is the folder of the preset that
   * asks for it, looked in first: nearly every maker ships its own "fdm_machine_common", and the first
   * one on the disk gave a Creality another maker's speed limits (Dec 24 2026).
   */
  function find(io, roots, kind, name, near) {
    if (!isSafeName(name)) return null;
    for (const dir of presetDirs(io, roots, kind, near)) {
      const f = io.join(dir, name + '.json');
      if (!io.isFile(f)) continue;
      const own = readPreset(io, f);
      if (own) return { own, dir };
    }
    return null;
  }

  /**
   * A preset by name, flattened; null when it, a parent or a template it needs is missing.
   *
   * In the slicer's own order (Bambu Studio, PresetBundle.cpp): the parent, then each template named in
   * `include`, one after another, then the preset's own values. Bambu Studio 2.9 keeps a printer's start,
   * end and filament-change code there, and Khayt, which read `inherits` alone, wrote one bare start code
   * for every Bambu. The slicer passes over a template it can't find; Khayt says no.
   */
  function resolve(io, roots, kind, name, seen, near) {
    const path = seen || new Set();
    if (path.has(name) || path.size >= MAX_INHERITS) return null;
    const at = find(io, roots, kind, name, near);
    if (!at) return null;
    const memo = io.flat && kind + '\n' + at.dir + '\n' + name;
    if (memo && io.flat.has(memo)) return io.flat.get(memo);
    const own = at.own;
    const on = new Set(path).add(name);
    const listed = own.include == null || own.include === '' ? [] : [].concat(own.include);
    let out = own.inherits ? resolve(io, roots, kind, String(own.inherits), on, at.dir) : {};
    if (out) out = Object.assign({}, out);
    for (const t of listed) {
      const inc = out && typeof t === 'string' ? resolve(io, roots, kind, t, on, at.dir) : null;
      if (out && !inc && io.gaps) io.gaps.add(name);
      out = inc ? Object.assign(out, withoutLabels(inc)) : null;
    }
    if (out) {
      for (const k of Object.keys(own)) if (!PROTO.has(k)) out[k] = own[k];
      delete out.inherits;
      delete out.include;
      out.name = name;
    } else if (io.gaps && own.inherits && io.gaps.has(String(own.inherits))) io.gaps.add(name);
    if (memo) io.flat.set(memo, out);
    return out;
  }

  /** What a template says about itself is not the preset's. */
  const LABELS = ['name', 'type', 'from', 'instantiation', 'setting_id', 'filament_id', 'description', 'version'];
  function withoutLabels(preset) {
    const out = Object.assign({}, preset);
    for (const k of LABELS) delete out[k];
    return out;
  }

  /** Names of every preset of `kind` this slicer can see, without reading them. */
  function listNames(io, roots, kind) {
    const names = new Set();
    for (const dir of presetDirs(io, roots, kind)) {
      let files = [];
      try { files = io.listDir(dir) || []; } catch (_) { continue; }
      for (const f of files) if (/\.json$/i.test(f)) names.add(f.replace(/\.json$/i, ''));
    }
    return [...names];
  }

  const asList = (v) => (Array.isArray(v) ? v : (typeof v === 'string' && v ? v.split(';') : []))
    .map((x) => String(x).trim()).filter(Boolean);

  /** The slicer's own compatibility test: an empty list means "any printer". */
  function compatibleWith(preset, machineName) {
    const list = asList(preset && preset.compatible_printers);
    return !list.length || list.indexOf(machineName) >= 0;
  }

  /**
   * The printer's own name and every name it inherits from, nearest first.
   * A shop's copy ("Baby U1 (0.4 nozzle)") inherits the vendor's printer
   * ("Snapmaker U1 (0.4 nozzle)"), and it is the vendor's name the vendor's
   * processes and filaments list.
   */
  function machineLineage(io, roots, name) {
    const out = [];
    let n = name, near;
    while (n && isSafeName(n) && out.indexOf(n) < 0 && out.length < MAX_INHERITS) {
      out.push(n);
      const at = find(io, roots, 'machine', n, near);
      near = at && at.dir;
      n = at && at.own.inherits ? String(at.own.inherits) : '';
    }
    return out;
  }

  /**
   * The slicer's PACKED profiles: OrcaSlicer 2.5 ships every vendor as one
   * `<Vendor>.opc` (magic "ZCRO"; OrcaSlicer's PresetCacheFormat), in the
   * app's profiles folder and in its system folder, with no loose JSON. Khayt
   * cannot read them yet, so a preset that lives (or inherits from one that
   * lives) only in a pack cannot be flattened. Found, so the shop is told THAT
   * rather than "could not be found".
   */
  function packs(io, roots) {
    const out = [];
    for (const base of [roots.system, roots.bundled]) {
      if (!base) continue;
      let names = [];
      try { names = io.listDir(base) || []; } catch (_) { continue; }
      for (const n of names) if (/\.opc$/i.test(n) && io.isFile(io.join(base, n))) out.push(io.join(base, n));
    }
    return out;
  }

  /** Whether a pack carries this preset name. Read as text: the names are plain UTF-8 in it. */
  function packCarries(io, files, name) {
    for (const f of files) {
      try { if (String(io.readText(f)).indexOf(name) >= 0) return true; } catch (_) { /* unreadable: not known */ }
    }
    return false;
  }

  // The same sentence is `slicer.packed_profiles` in every locale: a screen
  // that can translate says the key; `error` stays the English.
  const PACKED = 'This printer\'s settings are in the slicer\'s packed profiles (OrcaSlicer 2.5), which Khayt cannot read yet. '
    + 'Slice this file in the slicer itself, or choose your printer in Snapmaker Orca.';

  /**
   * How well a preset fits the printer: 2 when its compatible_printers names
   * the printer (or one it inherits from), 1 when the list is empty ("any
   * printer"), 0 when it names only others. An empty list is the vendor's
   * shorthand, not a promise: Snapmaker Orca's "0.20mm Standard @Rolohaun
   * Delta Flyer Refit" has one, and a U1 was given it (Nov 28).
   */
  function fit(preset, lineage) {
    const list = asList(preset && preset.compatible_printers);
    if (!list.length) return 1;
    return lineage.some((n) => list.indexOf(n) >= 0) ? 2 : 0;
  }

  /**
   * The first preset of `kind` the machine accepts, trying `wanted` names in order and then
   * every preset whose name carries the machine's "@tag" (or the machine name). `prefer` ranks
   * the fallback candidates. Never reads the whole tree: a fork ships thousands of presets.
   */
  function pick(io, roots, kind, machineName, wanted, tag, prefer, lineage, accept, near) {
    const names = lineage && lineage.length ? lineage : [machineName];
    const usable = listNames(io, roots, kind)
      .filter((n) => !/^fdm_|_old\b|template|\bbase$/i.test(n))
      .sort((a, b) => prefer(b) - prefer(a) || a.localeCompare(b));
    // Named for this machine first ("… @BBL H2D", "… @MyKlipper", or a
    // parent's tag)…
    const scoped = usable.filter((n) => (tag && n.indexOf(tag) >= 0) || names.some((m) => n.indexOf(m) >= 0));
    // …then anything else, bounded: a fork ships thousands. Vendors do not
    // always tag by the machine's own name: Snapmaker's U1 filaments are
    // "Generic PLA @U1".
    const rest = usable.slice(0, 300).filter((n) => scoped.indexOf(n) < 0);
    const order = wanted.filter(Boolean).concat(scoped.slice(0, 40), rest);
    // A preset that NAMES this printer wins over one that accepts "any
    // printer"; an "any printer" one is taken only when nothing names it.
    let loose = null;
    for (const n of order) {
      const p = resolve(io, roots, kind, n, undefined, near);
      if (!p && io.gaps.has(n) && wanted.indexOf(n) >= 0) io.broken = n;
      if (!p || (p.instantiation === 'false' && wanted.indexOf(n) < 0)) continue;
      if (accept && !accept(p)) continue;
      const f = fit(p, names);
      if (f === 2) return p;
      if (f === 1 && !loose) loose = p;
    }
    return loose;
  }

  /** "0.4 nozzle", "0,6 mm nozzle", "1 mm nozzle". A whole number without its unit counts heads ("2 nozzle"). */
  const NOZZLE_WORDS = /([0-9]+[.,][0-9]+)\s*(?:mm\s*)?nozzle\b|([0-9]+)\s*mm\s*nozzle\b/i;

  /**
   * WHICH NOZZLE SIZE Khayt may choose a profile by (Dev Hub, Dec 24 2026;
   * test/fixtures/nozzle-size-vectors.json, shared with the Mac): a shop with a 0.6 must never get a
   * 0.4's file from a guess. What the printer reports, the size in its full name and a stored size
   * other than 0.4 have to agree (PrusaLink's is only a menu setting, and a report can be old): a stored 0.4 alone is what the form fills in for a picked model, unless a person said
   * it (`stated`, lib/machine-edit.js nozzleStated). Only 0.1 to 2 mm is a nozzle ("Voron 2.4 nozzle kit" says none).
   *
   * @param {{ reported?: Array<number|null>, name?: string, stored?: number, stated?: boolean }} from
   * @returns {{ size:number } | { stop:'unknown' } | { stop:'disagree', sizes:number[] }}
   */
  function nozzleSize(from) {
    const f = from || {};
    const mm = (v) => { const n = Math.round(Number(v) * 100) / 100; return v != null && n >= 0.1 && n <= 2 ? n : null; };
    const said = [].concat(f.reported || []).map(mm).filter(Boolean);
    const m = NOZZLE_WORDS.exec(String(f.name || ''));
    const named = m ? mm((m[1] || m[2]).replace(',', '.')) : null;
    const typed = mm(f.stored) === 0.4 && f.stated !== true ? null : mm(f.stored);
    const all = [...new Set(said.concat([named, typed].filter(Boolean)))].sort((a, b) => a - b);
    if (!all.length) return { stop: 'unknown' };
    return all.length === 1 ? { size: all[0] } : { stop: 'disagree', sizes: all };
  }

  const plain = (v) => String(v == null ? '' : v).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const sizesOf = (preset) => asList(preset && preset.nozzle_diameter).map((v) => Math.round(Number(v) * 100) / 100).filter((n) => n > 0);
  const sizeOf = (preset) => sizesOf(preset)[0] || null;

  /** The printer presets of a model ("Bambu Lab P1S"), by the names that begin with it: [{ name, size }]. */
  function presetsOfModel(io, roots, model) {
    const want = plain(model);
    if (!want) return [];
    return listNames(io, roots, 'machine').filter((n) => plain(n).startsWith(want)).sort((a, b) => a.length - b.length || a.localeCompare(b))
      .map((name) => ({ name, p: resolve(io, roots, 'machine', name) }))
      .filter(({ p }) => p && p.instantiation !== 'false' && sizeOf(p) && plain(p.printer_model) === want)
      .map(({ name, p }) => ({ name, size: sizeOf(p) }));
  }

  /** A choice that can't be made, with its sentence (`key` in nine languages) and the names in it. */
  const no = (code, params, error) => ({ ok: false, code, key: 'slicer.' + code.replace(/-/g, '_'), params, error });
  const noPrinterProfile = (printer) => no('no-printer-profile', { printer },
    `Your slicer has no profile for "${printer}". In Edit printer, pick the printer's model from the list, or slice this file in your slicer.`);

  /**
   * WHICH PRINTER to slice for (Dev Hub, Nov 29 and Dec 24). It used to be only the printer last chosen
   * in the slicer, so a U1 project was sliced for an A1 when the A1 was the last one picked there. In order:
   *   1. the printer the job goes to: its preset by its full name, or by its model and a nozzle size
   *      Khayt KNOWS (nozzleSize) ("job");
   *   2. the project's own printer, the same way ("project");
   *   3. the printer last used in the slicer, only when neither names one ("last-used").
   * A printer that is named and not found, or whose nozzle size isn't known, is a no: never the one used last.
   *
   * @param {object} rawIo   see SHAPE
   * @param {object} roots   as choosePresets
   * @param {{ jobPrinter?: string, projectConfig?: object, nozzle?: number, nozzleDiffers?: number[] }} [from]
   *        nozzle: the size nozzleSize gave for the job's printer; left out when it isn't known
   * @returns {{ machine?: string, source: 'job'|'project'|'last-used' } | { ok:false, code, key, params, error }}
   */
  function printerFor(rawIo, roots, from) {
    const io = cachedIo(rawIo);
    const f = from || {};
    const differs = (printer, sizes) => no('nozzle-differs', { printer, a: String(sizes[0]), b: String(sizes[sizes.length - 1]) },
      `Khayt has two nozzle sizes for "${printer}": ${sizes[0]} mm and ${sizes[sizes.length - 1]} mm. Correct the printer in Edit printer, then slice again.`);
    const find = (name, size, source) => {
      const own = isSafeName(name) ? resolve(io, roots, 'machine', name) : null;
      // A model's own file (type machine_model) says which nozzles there are, not which one is in it.
      if (own && own.type !== 'machine_model') {
        // A profile for heads of different sizes is right for a printer that has one of them.
        const has = sizesOf(own);
        return size && has.length && !has.some((n) => Math.abs(n - size) < 0.001) ? differs(name, [Math.min(...has), size].sort((a, b) => a - b)) : { machine: name, source };
      }
      if (io.gaps.has(name)) return templateMissing(name);
      const model = name.replace(/[\s(]*(?:[0-9]+[.,][0-9]+\s*(?:mm\s*)?|[0-9]+\s*mm\s*)nozzle\)?\s*$/i, '');
      const all = presetsOfModel(io, roots, model);
      const packed = all.length ? [] : packs(io, roots);
      if (packed.length && packCarries(io, packed, name)) return { ok: false, code: 'packed-profiles', key: 'slicer.packed_profiles', error: PACKED };
      if (!all.length) return noPrinterProfile(name);
      if (!size) {
        const unknown = no('nozzle-unknown', { printer: name }, `Khayt doesn't know which nozzle "${name}" has, so it can't choose its profile. In Edit printer, pick the model that names the nozzle size, for example "0.4 nozzle".`);
        // The sizes this slicer has profiles for, 0.4 first, for the question that asks once. Only for
        // the job's own printer: nothing keeps an answer about a printer a project names.
        const sizes = Array.from(new Set(all.map((x) => x.size))).sort((a, b) => (b === 0.4) - (a === 0.4) || a - b);
        return source === 'job' ? Object.assign(unknown, { ask: 'nozzle', sizes }) : unknown;
      }
      const hit = all.find((x) => Math.abs(x.size - size) < 0.001);
      return hit ? { machine: hit.name, source } : noPrinterProfile(`${model} ${size} mm`);
    };
    const job = typeof f.jobPrinter === 'string' ? f.jobPrinter.trim() : '';
    if (job) {
      if (Array.isArray(f.nozzleDiffers) && f.nozzleDiffers.length > 1) return differs(job, f.nozzleDiffers);
      return find(job, Number(f.nozzle) || null, 'job');
    }
    const pc = f.projectConfig && typeof f.projectConfig === 'object' ? f.projectConfig : null;
    const said = pc ? [pc.printer_settings_id, pc.printer_model].map((v) => String([].concat(v == null ? '' : v)[0] || '').trim()).filter(Boolean) : [];
    if (!said.length) return { source: 'last-used' };
    const size = nozzleSize({ reported: asList(pc.nozzle_diameter) }).size;
    const first = find(said[0], null, 'project');
    if (first.machine) return first;
    const second = said[1] && find(said[1], size, 'project');
    return second && second.machine ? second : first;
  }

  /**
   * Machine, process and filament for a bare-model slice, or why not.
   *
   * @param {object} io        see SHAPE
   * @param {{ conf?:string, user?:string, system?:string, bundled?:string }} roots
   *        conf — the app config file's text; user/system/bundled — preset roots (any may be missing)
   * @param {{ machine?:string, process?:string, filament?:string,
   *           filaments?: Array<{type?:string, preset?:string}|null> }} [want] explicit names win.
   *        `filaments`, one entry per head slot (lib/head-map.js `slots`): a filament
   *        preset is picked for EACH, its own named preset first, then one of its
   *        material family; a null slot (no filament on that head) takes the first
   *        slot's preset, so the list is as long as the printer has heads.
   * @returns {{ ok:true, machine:object, process:object, filament:object, filaments?:object[] }
   *          | { ok:false, code:string, error:string }}
   */
  function choosePresets(rawIo, roots, want) {
    // Listings and file tests CACHED for this one choice. Every name resolved
    // re-listed every vendor folder: about 10,000 file-system calls per
    // customer upload against a real Snapmaker Orca install (alpha.61
    // review), each a crossing into Swift on the Mac. The tree does not change
    // in the time a choice takes.
    const io = cachedIo(rawIo);
    const w = want || {};
    const used = lastUsed(parseAppConfig(roots.conf));
    const machineName = w.machine || used.machine;
    if (!machineName) {
      return no('no-printer-chosen', {}, 'This slicer has no printer chosen yet. Open it once and pick your printer.');
    }
    const machine = resolve(io, roots, 'machine', machineName);
    if (!machine && io.gaps.has(machineName)) return templateMissing(machineName);
    const packed = packs(io, roots);
    if (!machine) {
      // The printer, or a printer it inherits from, is in a pack: say so.
      // machineLineage stops at the first name it could not read: that is
      // the printer itself, or the parent the shop's copy inherits from.
      const chain = machineLineage(io, roots, machineName);
      const missing = chain[chain.length - 1] || machineName;
      if (packed.length && packCarries(io, packed, missing)) return { ok: false, code: 'packed-profiles', key: 'slicer.packed_profiles', error: PACKED };
      return noPrinterProfile(machineName);
    }
    const dp = asList(machine.default_print_profile)[0] || '';
    const at = dp.indexOf('@');
    const tag = at >= 0 ? dp.slice(at) : '';
    const lineage = machineLineage(io, roots, machineName);
    const process = pick(io, roots, 'process', machineName, [w.process, used.process, dp], tag,
      (n) => (/\b0\.20\s*mm?\b|0\.20mm/i.test(n) ? 2 : 0) + (/standard/i.test(n) ? 1 : 0), lineage);
    if (io.broken) return templateMissing(io.broken);
    if (!process) {
      if (packed.length) return { ok: false, code: 'packed-profiles', key: 'slicer.packed_profiles', error: PACKED };
      return no('no-process-profile', { printer: machineName }, `No print profile in your slicer fits "${machineName}". Slice this file in your slicer.`);
    }
    const df = asList(machine.default_filament_profile);
    const LC = typeof require === 'function' ? require('./loaded-colours') : global.KhaytLoadedColours;
    const slots = Array.isArray(w.filaments) ? w.filaments : [];
    const asked = slots.some((x) => x && String(x.type || '').trim());
    // NEVER ANOTHER MATERIAL'S (Dec 24): the filament last used in the slicer and the printer's default
    // came first whatever the job or the head held, so a U1 printed PETG with PLA's settings. The
    // preset's own type decides, not its name; a support filament only when it is asked for by name.
    // The printer's maker first, then the slicer's general ones: a slicer ships hundreds of PETGs, and only so many are read.
    const near = makersFilaments(io, roots, lineage);
    const makers = new Set([...namesIn(io, roots, near), ...(roots.user ? listNames(io, { user: roots.user }, 'filament') : [])]);
    const home = (n) => (makers.has(n) ? 12 : /@System$/i.test(n) ? 10 : 0);
    const pickFor = (type, preset, byHand) => {
      // Chosen by hand after a refusal: that one or nothing, whatever its material.
      if (byHand) return handPreset(io, roots, byHand, lineage, near);
      // "Nylon 12" is PA12 where the maker has that type, else PA: the next name is tried only after a no.
      const raw = String(type || '').trim().toUpperCase(), wants = LC ? LC.kinds(raw) : [raw], before = special.length;
      for (const want of wants.length ? wants : ['']) {
        const got = pickOf(raw, want, preset);
        if (got) { special.length = before; return got; }
      }
      return null;
    };
    const pickOf = (raw, want, preset) => {
      const fits = (p) => {
        // A preset that names no type is PLA to the slicer (PrintConfig.cpp).
        const t = String(asList(p.filament_type)[0] || 'PLA').trim().toUpperCase();
        return ((want && t === want) || t === raw) && (p.name === preset || String(asList(p.filament_is_support)[0]) !== '1');
      };
      const named = new RegExp('(^|[^A-Z])' + (want || raw).replace(/[^A-Z0-9]/g, '.') + '($|[^A-Z-])');
      // Silk, wood, glow and the like print otherwise than their type: only the maker's default, the one last
      // used, or one whose word the material itself says. A high-speed one only when no plain one fits.
      // Then the brand the material names, then "Generic" before any other brand's own.
      const known = [preset, w.filament].concat(used.filaments, df).filter(Boolean);
      // Asked for by name, or the maker's own default: taken as it is. One only used last in the slicer is a
      // guess: a special one then needs its word in the material.
      const sure = [preset, w.filament].concat(df).filter(Boolean);
      // "PLA Carbon Black" is a colour: only a filled material asks for a filled preset.
      const word = /^(cf|gf)$/.test(specialWord(raw)) && !/-(CF|GF)$/.test(want) ? '' : specialWord(raw);
      const among = (allowed, only, not) => pick(io, roots, 'filament', machineName, only ? [] : known, tag,
        raw ? (n) => (named.test(n.toUpperCase()) ? 32 : 0) + (home(n) ? home(n) + (saysBrand(raw, n) ? 16 : 0) : 0) + (/generic/i.test(n) ? 8 : /basic/i.test(n) ? 0.5 : 0)
          : (n) => (/\bpla\b/i.test(n) ? 2 : 0) + (/generic|basic/i.test(n) ? 1 : 0), lineage, raw ? (p) => fits(p) && p.name !== not && ((!only && sure.indexOf(p.name) >= 0) || allowed(specialWord(p.name))) : null, near);
      // A soft TPU flows a third as fast as the usual one: asked for by its hardness, never the usual one.
      const own = /^\d\da$|^ams$/.test(word) ? (x) => x === word : (x) => !x || x === word;
      // The job says silk and one silk preset fits: that one, unless a preset is asked for by name. With
      // several, the usual order.
      const said = word && word !== 'fast' && !preset && among((x) => x === word, true);
      const other = said && among((x) => x === word, true, said.name);
      let got = said && !(other && fit(other, lineage) === fit(said, lineage)) ? said : among(own);
      if (raw && !got) got = among((x) => own(x) || (x === 'fast' && own('')));
      if (raw && !got) { const only = among(() => true); if (only && special.indexOf(only.name) < 0) special.push(only.name); }
      // An incomplete preset nobody asked for, last used or the default, doesn't stop another material's slice.
      if (raw && got && io.broken !== preset) io.broken = '';
      return got;
    };
    const special = [];
    // One per head slot (P0, Nov 29), or one for a printer that reports no heads
    // (lib/head-map.js needWithoutHeads). With no material said anywhere: the one last used.
    const filaments = slots.map((slot) => (slot ? pickFor(slot.type, slot.preset, slot.byHand) : null));
    const lost = slots.map((slot, i) => (slot && !filaments[i] && String(slot.type || slot.byHand || '').trim() ? { slot: i, material: String(slot.type || slot.byHand).trim() } : null)).filter(Boolean);
    const none = lost.length ? lost[0].slot : -1;
    if (none >= 0 && !packed.length && !io.broken) {
      const params = { material: lost[0].material, printer: machineName };
      // `missing`: every slot without one, for the list to choose from (filamentChoices). `special`: the
      // presets of that material Khayt doesn't take by itself, named so that a person can.
      return { ok: false, code: 'material-missing', key: 'slicer.no_material_profile', params, missing: lost, special,
        error: `The slicer has no ${params.material} profile that fits "${machineName}".` };
    }
    const filament = none >= 0 ? null : asked ? filaments.find(Boolean) : pickFor('', '');
    if (io.broken) return templateMissing(io.broken);
    if (!filament) {
      if (packed.length) return { ok: false, code: 'packed-profiles', key: 'slicer.packed_profiles', error: PACKED };
      return no('no-filament-profile', { printer: machineName }, `No filament profile in your slicer fits "${machineName}". Slice this file in your slicer.`);
    }
    if (!slots.length) return { ok: true, machine, process, filament };
    const first = filaments.find(Boolean) || filament;
    return { ok: true, machine, process, filament: first, filaments: filaments.map((f) => f || first) };
  }

  /**
   * What makes a filament preset special, by its name without the printer after "@": the word itself, 'fast'
   * for a high-speed one, '' for a plain one (Dev Hub, Dec 24 2026). Measured on 3,986 profiles of Snapmaker
   * Orca and Bambu Studio: fibre filled runs up to 320 °C and wants a hardened nozzle, foaming flows 0.7,
   * Tough PLA 245 °C against 220, soft TPU 3 mm³/s against 10, high-speed 18 to 35 against 12.
   */
  const SPECIAL = [
    ['support', /support/], ['foam', /\baero\b|\blw\b|light[ -]?weight|foam/],
    ['cf', /(?:^|[^a-z]|pla|pet|petg|abs|asa|pa|pc)cf\d*\b|\bcarbone?\b/], ['gf', /(?:^|[^a-z]|pla|pet|petg|abs|asa|pa|pc)gf\d*\b|\bglass\b/],
    ['esd', /\besd\b|conductive/], ['silk', /silk/], ['gradient', /gradient|rainbow|\bdual\b|\btri-?colou?r/], ['wood', /\bwood/], ['glow', /glow/],
    ['marble', /marble/], ['metal', /\bmetal/], ['galaxy', /galaxy/], ['matte', /\bmatte?\b/], ['translucent', /translucent/], ['tough', /\btough/],
  ];
  function specialWord(name) {
    const n = String(name || '').replace(/@.*$/, '').toLowerCase();
    const hit = SPECIAL.find((x) => x[1].test(n));
    if (hit) return hit[0];
    // A flexible one softer than the usual 95A, by its hardness, or made for a colour changer.
    if (/\b(?:tpu|tpe|flex)/.test(n)) {
      if (/\bams\b/.test(n)) return 'ams';
      const soft = /(?:^|\D)([4-9]\d) ?a\b/.exec(n);
      if (soft && Number(soft[1]) < 95) return soft[1] + 'a';
    }
    return /rapid|hyper|turbo|speed|\bhf\b|\bhs\b|high[ -]?flow/.test(n) ? 'fast' : '';
  }

  /** Does the material name this preset's brand ("eSUN PETG" and "eSUN PETG @U1")? The brand is its first word. */
  function saysBrand(material, name) {
    const brand = (/^[^\s@]+/.exec(String(name || '')) || [''])[0].toUpperCase();
    if (brand.length < 3 || brand === 'GENERIC' || (typeof require === 'function' ? require('./loaded-colours') : global.KhaytLoadedColours).kind(brand)) return false;
    return new RegExp('(^|[^A-Z0-9])' + brand.replace(/[^A-Z0-9]/g, '.') + '($|[^A-Z0-9])').test(String(material || '').toUpperCase());
  }

  /** The filament folder of the printer's maker: beside the first of its presets that isn't the person's own. */
  function makersFilaments(io, roots, lineage) {
    const home = lineage.map((n) => find(io, roots, 'machine', n)).filter(Boolean).map((a) => a.dir).find((d) => !(roots.user && d.indexOf(roots.user) === 0));
    return home ? home.replace(/([\\/])machine([\\/][^\\/]*)?$/, '$1filament') : undefined;
  }
  function namesIn(io, roots, folder) {
    if (!folder) return new Set();
    const under = (d) => d.indexOf(folder) === 0 || folder.indexOf(d) === 0;
    return new Set(listNames({ listDir: (d) => (under(d) ? io.listDir(d) : []), join: io.join }, roots, 'filament'));
  }

  /** The filament preset a person chose by name: null when it isn't there, or isn't for this printer. */
  function handPreset(io, roots, name, lineage, near) {
    const p = resolve(io, roots, 'filament', name, undefined, near);
    return p && p.instantiation !== 'false' && fit(p, lineage) ? p : null;
  }

  /**
   * WHAT A PERSON MAY CHOOSE after Khayt found no filament preset for a material (Dev Hub, Dec 24 2026;
   * test/fixtures/filament-by-hand-vectors.json, shared with the Mac). Only what fits this printer: the
   * maker's and the person's own first, then the slicer's general ones. Each with the material and the two
   * temperatures it would print with, so nobody chooses blind; null is "the preset doesn't say". `cold`:
   * it would leave the bed cold on this plate, and the slice would be refused (bedStaysCold).
   * @returns {Array<{ name, material, nozzle:number|null, bed:number|null, cold:boolean, fast:boolean, general:boolean }>}
   */
  function filamentChoices(rawIo, roots, machineName) {
    const io = cachedIo(rawIo);
    const machine = resolve(io, roots, 'machine', machineName);
    if (!machine) return [];
    const lineage = machineLineage(io, roots, machineName), near = makersFilaments(io, roots, lineage);
    const plate = plateFor(machine, modelOf(rawIo, roots, machine));
    const own = new Set([...namesIn(io, roots, near), ...(roots.user ? listNames(io, { user: roots.user }, 'filament') : [])]);
    const degrees = (v) => { const n = parseFloat(asList(v)[0]); return isFinite(n) ? n : null; };
    const out = [];
    for (const name of new Set([...own, ...listNames(io, roots, 'filament').filter((n) => /@System$/i.test(n) || lineage.some((m) => n.indexOf(m) >= 0))])) {
      const p = /^fdm_|template/i.test(name) ? null : handPreset(io, roots, name, lineage, near);
      if (!p) continue;
      out.push({ name, material: String(asList(p.filament_type)[0] || 'PLA').trim(), nozzle: degrees(p.nozzle_temperature), bed: degrees(p[PLATES[plate]]),
        cold: bedStaysCold(p, plate), fast: specialWord(name) === 'fast', general: fit(p, lineage) === 1 });
    }
    return out.sort((a, b) => a.general - b.general || a.material.localeCompare(b.material) || a.name.localeCompare(b.name));
  }

  /** Must the person confirm it? Only when Khayt can read the job's material and the chosen preset is another one. */
  function handChoiceDiffers(material, chosen) {
    const LC = typeof require === 'function' ? require('./loaded-colours') : global.KhaytLoadedColours;
    const job = LC ? LC.kind(material) : '';
    return !!job && (LC.kind(chosen) || String(chosen || '').trim().toUpperCase()) !== job;
  }

  /** Was the person's yes (`{ job, chosen }`, the pair it was shown for) to this pair? */
  function yesFor(sure, material, chosen) {
    const same = (a, b) => typeof a === 'string' && a.trim() !== '' && a.trim().toUpperCase() === String(b || '').trim().toUpperCase();
    return !!sure && typeof sure === 'object' && same(sure.job, material) && same(sure.chosen, chosen);
  }

  /** What the head in `slot` holds, when the send checks would stop a file sliced as `material` there; else null. */
  function headHolds(material, loaded, slot) {
    const SC = typeof require === 'function' ? require('./send-checks') : global.KhaytSendChecks;
    return SC && Array.isArray(loaded) && loaded.length ? SC.headHoldsOther(material, loaded, slot) : null;
  }

  /**
   * One list per slot without a preset, from `choices` (filamentChoices). `differs`: the person has to say yes to
   * it. `holds`: what the printer says is on that head, when the send checks would stop these settings for it: shown,
   * and not to be chosen (Dev Hub, Dec 24: a yes, a slice, and then no way to send it). `loaded`: what it reports.
   */
  function handLists(choices, missing, loaded) {
    return (Array.isArray(missing) ? missing : []).map((m) => ({ slot: m.slot, material: m.material,
      // Another material's settings come after the job's own, whatever their name: the window puts a line between them.
      choices: choices.map((c) => {
        const holds = headHolds(c.material, loaded, m.slot);
        return Object.assign({}, c, { differs: handChoiceDiffers(m.material, c.material) }, holds ? { holds } : {});
      }).sort((a, b) => a.differs - b.differs) }));
  }

  /**
   * The materials a person may answer with when nobody names one: those this printer has a warm profile
   * for, the usual ones first. A support material is no answer to what a part is printed in.
   */
  const USUAL = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU'];
  function materialsOf(choices) {
    const LC = typeof require === 'function' ? require('./loaded-colours') : global.KhaytLoadedColours;
    const kinds = (Array.isArray(choices) ? choices : []).filter((c) => !c.cold && specialWord(c.name) !== 'support').map((c) => (LC ? LC.kind(c.material) : '')).filter(Boolean);
    const at = (k) => (USUAL.indexOf(k) < 0 ? USUAL.length : USUAL.indexOf(k));
    return Array.from(new Set(kinds)).sort((a, b) => at(a) - at(b) || a.localeCompare(b));
  }

  /** A preset that names a template which isn't there, or can't be read: part of its values is unknown. */
  function templateMissing(name) {
    return { ok: false, code: 'template-missing', key: 'slicer.template_missing', params: { name },
      error: `The slicer's profile "${name}" is incomplete: a part it needs is missing or can't be read. Update or reinstall the slicer, or slice this file there.` };
  }

  /**
   * `io` with listDir and isFile remembered (a throw is remembered too), and each preset flattened once
   * (`flat`). `gaps`: presets a template was missing for; `broken`: one of them that was asked for by name.
   */
  function cachedIo(io) {
    const lists = new Map();
    const files = new Map();
    const sets = new Map();
    const cached = {
      flat: new Map(),
      gaps: new Set(),
      broken: '',
      readText: (p) => io.readText(p),
      join: io.join,
      listDir: (p) => {
        if (!lists.has(p)) {
          try { lists.set(p, { v: io.listDir(p) }); } catch (e) { lists.set(p, { e }); }
        }
        const r = lists.get(p);
        if (r.e) throw r.e;
        return r.v;
      },
      // Answered from the folder's (cached) listing first: a name that is
      // not in it is not a file, with no call at all. Only a name that IS
      // listed is asked — it could be a folder called "x.json".
      isFile: (p) => {
        if (files.has(p)) return files.get(p);
        const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
        let listed = true;
        if (cut > 0) {
          const dir = p.slice(0, cut);
          const base = p.slice(cut + 1);
          if (!sets.has(dir)) {
            let names = null;
            try { names = new Set(cached.listDir(dir) || []); } catch (_) { names = new Set(); }
            sets.set(dir, names);
          }
          listed = sets.get(dir).has(base);
        }
        const yes = listed && !!io.isFile(p);
        files.set(p, yes);
        return yes;
      },
    };
    return cached;
  }

  /** The file a preset is handed to the CLI as: flattened, typed, and complete in itself. */
  function presetFileJson(kind, preset) {
    if (KINDS.indexOf(kind) < 0) throw new Error('unknown preset kind');
    // "system", not "User": Bambu Studio's CLI judges a User process against the printer it
    // INHERITS from — gone once flattened — and refused every one ("run 3002: process not
    // compatible with printer"). A flattened preset is complete, which is what system means.
    const out = Object.assign({}, preset, { type: kind, from: 'system' });
    delete out.inherits;
    return JSON.stringify(out);
  }

  /**
   * THE PLATE A PROJECT SAYS IS ON THE PRINTER (Dec 24 2026). Without one the slicers' command lines take
   * their first, "Cool Plate": a U1 printed PLA at 35 °C and PETG, ABS and ASA with the bed off.
   * plateFor(machine, model): what the slicer's own window starts with for that printer, read in the
   * source of Bambu Studio 2.9, OrcaSlicer 2.5 and Snapmaker Orca 2.4.1 (Preset::get_default_bed_type):
   * the maker's default, in the profile or its model file, else by model id, else the High Temp Plate.
   */
  const PLATES = { 'Cool Plate': 'cool_plate_temp', 'Engineering Plate': 'eng_plate_temp', 'High Temp Plate': 'hot_plate_temp',
    'Textured PEI Plate': 'textured_plate_temp', 'Textured Cool Plate': 'textured_cool_plate_temp', 'Supertack Plate': 'supertack_plate_temp', '3D Effect Plate': 'effect_plate_temp' };
  const PLATE_OF_ID = { 'BL-P001': 'Cool Plate', 'BL-P002': 'Cool Plate', C13: 'Cool Plate', SM_U1: 'Textured PEI Plate' };
  function plateFor(machine, model) {
    for (const o of [machine, model]) {
      const v = String(asList(o && o.default_bed_type)[0] || '').trim();
      if (PLATES[v]) return v;
      if (/^[1-4]$/.test(v)) return Object.keys(PLATES)[v - 1];   // the older way of writing it; 5 and 6 differ between the slicers
    }
    return PLATE_OF_ID[String((model && model.model_id) || '')] || 'High Temp Plate';
  }
  /** The maker's file of a printer model (`type: machine_model`), beside its presets; null when there is none. */
  function modelOf(rawIo, roots, machine) {
    const name = String((machine && machine.printer_model) || '').trim();
    if (!name || /[\\/]/.test(name)) return null;
    for (const dir of presetDirs(rawIo, roots, 'machine')) {
      const o = readPreset(rawIo, rawIo.join(dir, name + '.json'));
      if (o && o.type === 'machine_model') return o;
    }
    return null;
  }
  /** Whether this filament would print on a cold `plate` though its own profile wants a warm one. */
  function bedStaysCold(filament, plate) {
    const at = (k) => (filament && filament[k] !== undefined ? Math.max(0, ...asList(filament[k]).map((v) => Number(v) || 0)) : null);
    const low = (k) => (filament && filament[k] !== undefined ? Math.min(...asList(filament[k]).map((v) => Number(v) || 0)) : null);
    if (!Object.values(PLATES).some((k) => at(k) > 0)) return false;
    const key = PLATES[plate];
    return !(low(key) > 0) || asList(filament[key + '_initial_layer']).some((v) => /^0+(\.0+)?$/.test(String(v).trim()));
  }

  /**
   * The three chosen presets as ONE project config: what a project 3MF carries in
   * `Metadata/project_settings.config`, so an Orca fork slices it with no preset flags.
   *
   * WHY NOT THE FLAGS. Snapmaker Orca 2.4.1's command line segfaults (SIGSEGV, in under a
   * second, no G-code) whenever presets are handed to it with `--load-settings` /
   * `--load-filaments`, its own bundled presets included. Reproduced on Nov 27 2026 with the
   * exact files `presetFileJson` writes; the same three presets merged into a project 3MF
   * sliced at once. Shops saw "signal 11" and blamed the slicer.
   *
   * Merged in the order a project reads them (printer, then print, then filament), without
   * each file's own `type` / `from` / `inherits` / `name`, and naming the presets used, as a
   * project saved by the slicer does.
   */
  function projectSettingsJson(machine, print, filament, opts) {
    const plate = opts && opts.plate ? String(opts.plate) : null;
    // A LIST of filament presets is one per head slot: their per-filament
    // values (every filament key is an array) are joined in slot order, and
    // `opts.colours` (one per slot) is what each slot is said to hold.
    const list = Array.isArray(filament) ? filament : null;
    const parts = { machine, process: print, filament: list ? list[0] : filament };
    for (const kind of KINDS) {
      if (!parts[kind] || typeof parts[kind] !== 'object' || Array.isArray(parts[kind])) {
        throw new Error('projectSettingsJson: a ' + kind + ' preset is required');
      }
    }
    const out = {};
    for (const kind of ['machine', 'process', 'filament']) {
      for (const [k, v] of Object.entries(parts[kind])) {
        if (k === 'type' || k === 'from' || k === 'inherits' || k === 'name') continue;
        out[k] = v;
      }
    }
    if (list && list.length > 1) {
      for (const k of Object.keys(parts.filament)) {
        if (k === 'type' || k === 'from' || k === 'inherits' || k === 'name') continue;
        if (!Array.isArray(parts.filament[k])) continue;
        out[k] = list.map((f) => (f && Array.isArray(f[k]) ? f[k] : parts.filament[k])[0]);
      }
    }
    const colours = opts && Array.isArray(opts.colours) ? opts.colours : null;
    if (colours && colours.length === (list ? list.length : 1)) {
      const was = Array.isArray(out.filament_colour) ? out.filament_colour : [];
      out.filament_colour = colours.map((c, i) => String(c || was[i] || '#FFFFFF'));
    }
    // Whose each value is. A preset doesn't say, and Bambu Studio refuses a project that names several
    // kinds of nozzle (extruder_variant_list) without it (2.9's command line, Dec 24 2026).
    const kinds = out.filament_extruder_variant, slots = list ? list.length : 1;
    if (/^Bambu ?Lab\b/i.test(String(out.printer_model || '')) && Array.isArray(kinds) && kinds.length && kinds.length % slots === 0 && !Array.isArray(out.filament_self_index)) {
      out.filament_self_index = kinds.map((_, i) => String(Math.floor(i / (kinds.length / slots)) + 1));
    }
    out.printer_settings_id = String(machine.name || '');
    out.print_settings_id = String(print.name || '');
    out.filament_settings_id = (list || [filament]).map((f) => String((f && f.name) || ''));
    out.from = 'project';
    if (plate) out.curr_bed_type = plate;
    return JSON.stringify(out, null, 1);
  }

  /**
   * Where an Orca/Bambu fork keeps its presets, from its executable path. Pure: the caller
   * passes platform, home and env, and checks which of the returned paths exist.
   *
   * The app-config folder is named after the app key, which on macOS is the executable's own
   * name (Contents/MacOS/OrcaSlicer, BambuStudio, Snapmaker_Orca, QIDIStudio…). On Windows and
   * Linux the executable is lower-case-dashed (orca-slicer, bambu-studio), so the key comes from
   * the family token instead. `configNames` lists every candidate; the caller takes the first
   * that exists.
   */
  function presetRoots(slicerPath, opts) {
    const o = opts || {};
    const plat = o.platform || 'darwin';
    const home = o.home || '';
    const env = o.env || {};
    const sep = plat === 'win32' ? '\\' : '/';
    const parts = String(slicerPath || '').split(/[\\/]/);
    const exe = (parts[parts.length - 1] || '').replace(/\.(exe|appimage)$/i, '');
    const join = (...xs) => xs.filter(Boolean).join(sep);
    const KEYS = [[/orca\s*slicer|orca-slicer/i, 'OrcaSlicer'], [/bambu/i, 'BambuStudio'], [/snapmaker/i, 'Snapmaker_Orca'],
      [/qidi/i, 'QIDIStudio'], [/elegoo/i, 'ElegooSlicer'], [/creality/i, 'CrealityPrint'], [/anycubic/i, 'AnycubicSlicerNext'],
      [/anker/i, 'AnkerMake Studio'], [/sovol/i, 'SovolSlicer']];
    const configNames = [];
    if (plat === 'darwin' && exe) configNames.push(exe);
    for (const [re, key] of KEYS) if (re.test(exe) && configNames.indexOf(key) < 0) configNames.push(key);
    const base = plat === 'darwin' ? join(home, 'Library', 'Application Support')
      : plat === 'win32' ? (env.APPDATA || join(home, 'AppData', 'Roaming'))
      : (env.XDG_CONFIG_HOME || join(home, '.config'));
    let bundled = '';
    const appAt = parts.findIndex((x) => /\.app$/i.test(x));
    if (plat === 'darwin' && appAt >= 0) bundled = parts.slice(0, appAt + 1).concat(['Contents', 'Resources', 'profiles']).join('/');
    else if (parts.length > 1) bundled = join(parts.slice(0, -1).join(sep), 'resources', 'profiles');
    return configNames.map((name) => {
      const dir = join(base, name);
      return { name, dir, confFile: join(dir, name + '.conf'), user: join(dir, 'user'), system: join(dir, 'system'), bundled };
    });
  }

  /**
   * Does this model need presets handed to it? Only a project that carries its own settings
   * slices without them. `entries` is the 3MF's member list (names), or null for other files.
   */
  function needsPresets(modelPath, entries, projectConfig) {
    if (!/\.3mf$/i.test(String(modelPath || ''))) return true;
    if (!(Array.isArray(entries) && entries.some((n) => /(^|\/)Metadata\/project_settings\.config$/i.test(String(n))))) return true;
    return foreignProject(projectConfig);
  }

  /**
   * A project the slicer will refuse as it stands: its process names the
   * printers it fits, and its own printer is not one of them. BambuStudio 2.8
   * saves a Snapmaker U1 project with "0.20mm Standard @BBL H2D" (for "Bambu
   * Lab H2D 0.4 nozzle"), and Snapmaker Orca's CLI stops with "process not
   * compatible with printer" — then on Bambu-only values it rejects
   * (Turki's U1 test, Nov 29). Such a project is sliced with the slicer's OWN
   * presets for its printer, as a 3MF with no settings is. `projectConfig` is
   * the parsed `Metadata/project_settings.config`; anything else is not foreign.
   */
  function foreignProject(projectConfig) {
    const c = projectConfig && typeof projectConfig === 'object' ? projectConfig : null;
    if (!c) return false;
    const fits = Array.isArray(c.print_compatible_printers) ? c.print_compatible_printers.map(String).filter(Boolean) : [];
    if (!fits.length) return false;
    const printer = String(c.printer_settings_id || '');
    return !!printer && fits.indexOf(printer) < 0;
  }

  const api = { specialWord, saysBrand, filamentChoices, handLists, materialsOf, headHolds, handChoiceDiffers, yesFor, PLATES, plateFor, modelOf, bedStaysCold, presetRoots, needsPresets, foreignProject, nozzleSize, printerFor, parseAppConfig, lastUsed, resolve, compatibleWith, choosePresets, presetFileJson, projectSettingsJson, isSafeName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSlicerPresets = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
